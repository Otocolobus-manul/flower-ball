import { NumberField, Section, SelectField } from '../components/Field.tsx';
import {
  activePlacement, applyDocument, selectInstance, selectPlacement, useAppState,
} from '../store.ts';
import type {
  Handedness, PaperBallDocument, PaperSize, PlacementProgram, UnitProgram,
} from '../../domain/types.ts';
import { newId } from '../../domain/document.ts';
import { CARRIER_FAMILIES, buildCarrier } from '../../kernel/carriers.ts';
import {
  ANCHOR_AXIS_ORDER, anchorsFor, compatibleSides, isOrbitFolded, type AnchorDomain,
} from '../../kernel/anchors.ts';
import {
  frameRotationalOrder, nominalEdgeLengthMm, rhombusAcuteDeg, rhombusPath,
  scaleFrameToEdgeLength,
} from '../../kernel/stripFrame.ts';

/** 锚点域就是母体的一类对称轴（06-form-space.md §2） */
const ANCHOR_DOMAIN_CHOICES: readonly { value: AnchorDomain; label: string }[] = [
  { value: 'faces', label: '面心（5 次轴 · 12 个）' },
  { value: 'vertices', label: '顶点（3 次轴 · 20 个）' },
  { value: 'edges', label: '棱心（2 次轴 · 30 个）' },
  { value: 'carrier', label: '整块母体（单元自带对称性）' },
];

const SIDE_CHOICES = [3, 4, 5, 6, 7, 8, 9, 10] as const;

type Layer = PlacementProgram['layers'][number];

/** 编辑当前族第一层引用的那个单元；多族时每族各有自己的单元 */
function withUnit(
  doc: PaperBallDocument,
  unitId: string,
  mutate: (unit: UnitProgram) => UnitProgram,
): PaperBallDocument {
  return { ...doc, units: doc.units.map((u) => (u.id === unitId ? mutate(u) : u)) };
}

function withPlacement(
  doc: PaperBallDocument,
  index: number,
  mutate: (placement: PlacementProgram) => PlacementProgram,
): PaperBallDocument {
  return { ...doc, placements: doc.placements.map((p, i) => (i === index ? mutate(p) : p)) };
}

function withLayer(
  doc: PaperBallDocument,
  index: number,
  mutate: (layer: Layer) => Layer,
): PaperBallDocument {
  return withPlacement(doc, index, (p) => ({
    ...p,
    layers: [mutate(p.layers[0]), ...p.layers.slice(1)],
  }));
}

/**
 * 新增一族（06-form-space.md §7）：复制当前族的单元另起一份，
 * 换到一个还没被别的族占用的锚点域上——两族放在同一个锚点域上只是同心层，
 * 那属于「同一族的多层」而不是组合。
 */
function addPlacement(doc: PaperBallDocument, from: PlacementProgram): PaperBallDocument {
  const used = new Set(doc.placements.map((p) => p.anchorDomain));
  const domain: AnchorDomain = (['vertices', 'edges', 'faces'] as const)
    .find((d) => !used.has(d)) ?? 'vertices';
  const sourceUnit = doc.units.find((u) => u.id === from.layers[0].unitId) ?? doc.units[0];
  const sides = compatibleSides(domain, 3, 10)[0] ?? 3;
  const unit: UnitProgram = sourceUnit.family === 'strip-frame'
    ? {
      ...sourceUnit,
      id: newId('unit'),
      label: `正${sides}边形纸带框`,
      path: {
        kind: 'regular-polygon',
        sides,
        edgeLengthMm: nominalEdgeLengthMm(sourceUnit.path),
      },
    }
    : { ...sourceUnit, id: newId('unit') };
  const index = doc.placements.length;
  return {
    ...doc,
    units: [...doc.units, unit],
    placements: [...doc.placements, {
      id: newId('placement'),
      label: `族 ${index + 1}`,
      anchorDomain: domain,
      symmetry: from.symmetry,
      anchorFilter: [],
      // 族级偏移错开调色板：内层一色、外层一色
      colorOffset: Math.min(index * 2, Math.max(0, doc.palette.length - 1)),
      layers: [{
        id: newId('layer'),
        unitId: unit.id,
        scale: 1,
        radialOffsetMm: 0,
        phaseDeg: 0,
        handedness: 'right',
        colorIndex: 0,
        colorPerGroup: false,
      }],
    }],
  };
}

/** 删族时一并回收不再被任何族引用的单元，避免文档里堆积孤儿单元 */
function removePlacement(doc: PaperBallDocument, index: number): PaperBallDocument {
  const placements = doc.placements.filter((_, i) => i !== index);
  const referenced = new Set(placements.flatMap((p) => p.layers.map((l) => l.unitId)));
  const units = doc.units.filter((u) => referenced.has(u.id));
  return { ...doc, placements, units: units.length > 0 ? units : doc.units };
}

export function DesignPanel(): JSX.Element {
  const doc = useAppState((s) => s.doc);
  const model = useAppState((s) => s.model);
  const selectedInstanceId = useAppState((s) => s.selectedInstanceId);
  const selectedPlacementId = useAppState((s) => s.selectedPlacementId);
  const placementIndex = activePlacement(doc, selectedPlacementId);
  const placement = doc.placements[placementIndex];
  const layer = placement.layers[0];
  const unit = doc.units.find((u) => u.id === layer.unitId) ?? doc.units[0];
  const multiFamily = doc.placements.length > 1;
  const familyLinks = model?.compound.links ?? [];

  const axisOrder = ANCHOR_AXIS_ORDER[placement.anchorDomain];
  const anchorCount = anchorsFor(
    buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm).mesh,
    placement.anchorDomain,
  ).length;
  const foldedSides = compatibleSides(placement.anchorDomain, 3, 10);
  // 相位周期是 360/（单元自身的旋转对称阶）：菱形转 180° 就回到自己，周期是 180° 不是 90°
  const frameOrder = unit.path.kind === 'polyhedral-skeleton' ? 1 : frameRotationalOrder(unit.path);
  const phasePeriodDeg = unit.family === 'strip-frame' ? 360 / frameOrder : 360;

  const selectedIndex = model?.instances.find((i) => i.id === selectedInstanceId)?.index ?? null;
  const crossings = (model?.crossings ?? []).filter(
    (c) => selectedIndex === null || c.a === selectedIndex || c.b === selectedIndex,
  );
  const overrideKeys = new Set(doc.weave.overrides.map((o) => o.crossingKey));

  return (
    <div className="panel-scroll">
      <Section title="项目">
        <label className="field">
          <span className="field-label">名称</span>
          <input
            type="text"
            value={doc.name}
            onChange={(e) => applyDocument((d) => ({ ...d, name: e.target.value }), '重命名')}
          />
        </label>
        <label className="field">
          <span className="field-label">Seed</span>
          <input
            type="text"
            value={doc.seed}
            onChange={(e) => applyDocument((d) => ({ ...d, seed: e.target.value }), '修改 seed')}
          />
          <small>自动生成的候选由该 seed 派生，相同 seed 结果可复现。</small>
        </label>
      </Section>

      <Section title="母体骨架" note="M1 只内置十二面体；M2 扩展柏拉图多面体与棱柱。">
        <SelectField
          label="母体"
          value={doc.carrier.family}
          options={CARRIER_FAMILIES.map((c) => ({ value: c.id, label: `${c.label}（${c.faces} 面）` }))}
          onChange={(family) => applyDocument((d) => ({ ...d, carrier: { ...d.carrier, family } }), '更换母体')}
        />
        <NumberField
          label="外接半径"
          unit="mm"
          value={doc.carrier.circumradiusMm}
          min={30}
          max={160}
          step={1}
          onChange={(v) => applyDocument((d) => ({ ...d, carrier: { ...d.carrier, circumradiusMm: v } }), '调整母体半径')}
        />
      </Section>

      <Section
        title={unit.family === 'skeletal-module' ? '单元（skeletal-module）' : '单元（strip-frame）'}
        note={unit.family === 'skeletal-module'
          ? '多面体棱骨架：每条棱一条直纸带，顶点靠端头折片互锁。'
          : '正多边形或一般平面多边形（菱形等）纸带框；星形 {p/q} 与尖角造型未开放。'}
      >
        {unit.family === 'strip-frame' && unit.path.kind === 'regular-polygon' && (
          <SelectField
            label="边数"
            value={unit.path.sides}
            options={SIDE_CHOICES.map((p) => ({
              value: p,
              label: isOrbitFolded(placement.anchorDomain, p)
                ? `正 ${p} 边形 · ${anchorCount} 份`
                : `正 ${p} 边形 · 完整轨道 60 份（会自穿）`,
            }))}
            hint={foldedSides.length > 0
              // 边数滑块本身就是错的（06-form-space.md §3）：能不能收敛不由边数决定，
              // 而由「锚点轴的阶 n 是否整除 p」决定。所以这里先选轨道，再在相容的 p 里选，
              // 不相容的选项保留但明确标出后果。
              ? `当前锚点域是 ${axisOrder} 次轴，相容边数为 ${foldedSides.join(' / ')}；`
                + '其余边数会在同一个锚点上留下多份互相旋转的副本'
              : undefined}
            onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => (u.family === 'strip-frame' ? {
              ...u,
              label: `正${v}边形纸带框`,
              path: { kind: 'regular-polygon', sides: v, edgeLengthMm: nominalEdgeLengthMm(u.path) },
            } : u)), '修改边数')}
          />
        )}
        {unit.family === 'strip-frame' && unit.path.kind === 'polygon' && (
          <>
            <NumberField
              label="菱形锐角"
              unit="°"
              value={rhombusAcuteDeg(unit.path) ?? 0}
              min={20}
              max={90}
              step={0.5}
              hint={`${unit.path.verticesMm.length} 个顶点 · ${frameOrder} 阶旋转对称 · `
                + (isOrbitFolded(placement.anchorDomain, frameOrder)
                  ? `在当前 ${axisOrder} 次轴上折叠成 ${anchorCount} 份`
                  : `与当前 ${axisOrder} 次轴不相容，会散成完整轨道 60 份`)
                + '；相容律读的是旋转对称阶，不是顶点数'}
              onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => (
                u.family === 'strip-frame' && u.path.kind === 'polygon'
                  ? { ...u, path: rhombusPath(nominalEdgeLengthMm(u.path), v) }
                  : u)), '修改菱形锐角')}
            />
            <SelectField
              label="改回正多边形"
              value={0}
              options={[{ value: 0, label: '保持一般多边形' },
                ...SIDE_CHOICES.map((p) => ({ value: p, label: `换成正 ${p} 边形` }))]}
              onChange={(v) => {
                if (v === 0) return;
                applyDocument((d) => withUnit(d, unit.id, (u) => (u.family === 'strip-frame' ? {
                  ...u,
                  label: `正${v}边形纸带框`,
                  path: { kind: 'regular-polygon', sides: v, edgeLengthMm: nominalEdgeLengthMm(u.path) },
                } : u)), '改回正多边形');
              }}
            />
          </>
        )}
        <NumberField
          label={unit.family === 'skeletal-module' ? '棱长' : '边长'}
          unit="mm"
          value={nominalEdgeLengthMm(unit.path)}
          min={10}
          max={140}
          step={0.5}
          hint={unit.family === 'skeletal-module'
            ? `顶点落在母体顶点上时棱长 = 外接半径 × 1.633 = ${(doc.carrier.circumradiusMm * 1.63299).toFixed(1)} mm`
            : undefined}
          onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => (u.family === 'skeletal-module'
            ? { ...u, path: { ...u.path, edgeLengthMm: v } }
            // 一般多边形按比例缩放全部顶点，形状与旋转对称阶都不变
            : { ...u, path: scaleFrameToEdgeLength(u.path, v) })), '修改边长')}
        />
        {unit.family === 'skeletal-module' && (
          <NumberField
            label="端头折片"
            unit="mm"
            value={unit.joint.tabLengthMm}
            min={4}
            max={40}
            step={0.5}
            hint="折片塞进相邻纸带的 V 形槽锁住顶点；建议不短于 1.2 倍纸带宽"
            onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => (u.family === 'skeletal-module' ? {
              ...u, joint: { ...u.joint, tabLengthMm: v },
            } : u)), '修改端头折片')}
          />
        )}
        <NumberField
          label="纸带宽度"
          unit="mm"
          value={unit.strip.widthMm}
          min={2}
          max={30}
          step={0.5}
          hint={`材料下限 ${doc.fabrication.minStripWidthMm} mm`}
          onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => ({
            ...u, strip: { ...u.strip, widthMm: v },
          })), '修改纸带宽度')}
        />
        <NumberField
          label="V 折二面角"
          unit="°"
          value={unit.strip.vFold.angleDeg}
          min={20}
          max={180}
          step={5}
          hint="纸带沿中心线折成 V 形；角度越小折槽越深、横向越窄，交叉处越容易让开（180° = 不折）"
          onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => ({
            ...u, strip: { ...u.strip, vFold: { ...u.strip.vFold, angleDeg: v } },
          })), '修改 V 折二面角')}
        />
        <SelectField
          label="V 折折向"
          value={unit.strip.vFold.orientation}
          options={[
            { value: 'outward' as const, label: '山脊统一朝外（不翻转）' },
            { value: 'per-crossing' as const, label: '逐交叉翻转（crimp）' },
          ]}
          hint="朝外是基础花球的折法：整条纸带一个折向，交叉靠标称间距让开；逐交叉翻转所需间距最小，但纸带上会有很多翻转点"
          onChange={(orientation) => applyDocument((d) => withUnit(d, unit.id, (u) => ({
            ...u, strip: { ...u.strip, vFold: { ...u.strip.vFold, orientation } },
          })), '修改 V 折折向')}
        />
        <NumberField
          label="预览厚度"
          unit="mm"
          value={unit.strip.previewThicknessMm}
          min={0.05}
          max={1.5}
          step={0.05}
          hint="只用于显示与净空估计，模板始终使用零厚度中性面"
          onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => ({
            ...u, strip: { ...u.strip, previewThicknessMm: v },
          })), '修改预览厚度')}
        />
      </Section>

      <Section
        title="族（placement）"
        note="一条 placement 就是复合体里的一族：内层多边形框 + 外层三角形框是两族。跨族是否真的互锁由 linking number 判定，见诊断面板。"
      >
        <div className="button-row wrap">
          {doc.placements.map((p, i) => (
            <button
              type="button"
              key={p.id}
              className={i === placementIndex ? 'primary' : ''}
              onClick={() => selectPlacement(p.id)}
            >
              {p.label || `族 ${i + 1}`}
            </button>
          ))}
        </div>
        <div className="button-row wrap">
          <button
            type="button"
            onClick={() => applyDocument((d) => addPlacement(d, d.placements[placementIndex]), '新增族')}
          >
            新增族
          </button>
          <button
            type="button"
            className="ghost"
            disabled={!multiFamily}
            onClick={() => {
              selectPlacement(null);
              applyDocument((d) => removePlacement(d, placementIndex), '删除族');
            }}
          >
            删除本族
          </button>
        </div>
        <label className="field">
          <span className="field-label">族名</span>
          <input
            type="text"
            value={placement.label}
            onChange={(e) => applyDocument(
              (d) => withPlacement(d, placementIndex, (p) => ({ ...p, label: e.target.value })),
              '重命名族',
            )}
          />
        </label>
        <SelectField
          label="族级配色起点"
          value={placement.colorOffset}
          options={doc.palette.map((hex, i) => ({ value: i, label: `#${i} ${hex}` }))}
          hint="族内每层的配色下标都从这里起算：内层一色、外层一色是一个控制项，不用逐层数下标"
          onChange={(colorOffset) => applyDocument(
            (d) => withPlacement(d, placementIndex, (p) => ({ ...p, colorOffset })),
            '修改族级配色',
          )}
        />
        {familyLinks.length > 0 && (
          <div className="crossing-list">
            {familyLinks.map((link) => {
              const la = doc.placements.find((p) => p.id === link.a)?.label ?? link.a;
              const lb = doc.placements.find((p) => p.id === link.b)?.label ?? link.b;
              return (
                <div className="crossing-row" key={`${link.a}|${link.b}`}>
                  <code>{la} / {lb}</code>
                  <span>
                    {link.degenerate
                      ? '中心线相交'
                      : link.linkedPairs > 0
                        ? `互锁 ${link.linkedPairs}/${link.comparedPairs} 对`
                        : `未互锁（${link.crossingCount} 处交叉）`}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <Section
        title="布置与层"
        note="锚点域就是母体的一类对称轴；单元的轨道能否折叠由「轴的阶 n 是否整除边数 p」决定。"
      >
        <SelectField
          label="锚点域"
          value={placement.anchorDomain}
          options={ANCHOR_DOMAIN_CHOICES}
          hint={`${axisOrder ?? '—'} 次轴 · ${anchorCount} 个锚点`}
          onChange={(anchorDomain) => applyDocument(
            (d) => withPlacement(d, placementIndex, (p) => ({
              ...p,
              anchorDomain,
              // carrier 锚点是整块母体：相位与径向偏移会破坏单元与母体的对齐，
              // document.ts 的校验直接拒绝非零值，所以切换时一并归零。
              layers: anchorDomain === 'carrier'
                ? p.layers.map((l) => ({ ...l, phaseDeg: 0, radialOffsetMm: 0 }))
                : p.layers,
            })),
            '修改锚点域',
          )}
        />
        <SelectField
          label="对称群"
          value={placement.symmetry}
          options={[
            { value: 'icosahedral-rotation' as const, label: '十二面体旋转群（60 阶）' },
            { value: 'identity' as const, label: '不作用（逐锚点放置）' },
          ]}
          onChange={(symmetry) => applyDocument(
            (d) => withPlacement(d, placementIndex, (p) => ({ ...p, symmetry })),
            '修改对称群',
          )}
        />
        <NumberField
          label="相位"
          unit="°"
          value={layer.phaseDeg}
          min={0}
          max={phasePeriodDeg}
          step={0.5}
          hint={`绕锚点轴旋转，周期 360/${frameOrder}（单元的旋转对称阶）= ${phasePeriodDeg.toFixed(1)}°；`
            + '同一尺寸下相位相反的两个点是互为镜像的两个形状，不是同一形状的微调'}
          onChange={(v) => applyDocument((d) => withLayer(d, placementIndex, (l) => ({ ...l, phaseDeg: v })), '修改相位')}
        />
        <NumberField
          label="径向偏移"
          unit="mm"
          value={layer.radialOffsetMm}
          min={-30}
          max={40}
          step={0.5}
          onChange={(v) => applyDocument((d) => withLayer(d, placementIndex, (l) => ({ ...l, radialOffsetMm: v })), '修改径向偏移')}
        />
        <NumberField
          label="层缩放"
          value={layer.scale}
          min={0.4}
          max={1.8}
          step={0.01}
          hint="只缩放路径；纸带宽度是材料属性，不随之缩放"
          onChange={(v) => applyDocument((d) => withLayer(d, placementIndex, (l) => ({ ...l, scale: v })), '修改层缩放')}
        />
        <SelectField
          label="手性"
          value={layer.handedness}
          options={[
            { value: 'right' as Handedness, label: '右手' },
            { value: 'left' as Handedness, label: '左手（镜像）' },
          ]}
          onChange={(handedness) => applyDocument((d) => withLayer(d, placementIndex, (l) => ({ ...l, handedness })), '修改手性')}
        />
        <SelectField
          label="层配色（相对族级起点）"
          value={layer.colorIndex}
          hint={placement.colorOffset > 0
            ? `实际色位 = 族级起点 #${placement.colorOffset} + 本层 #${layer.colorIndex}`
            : undefined}
          options={doc.palette.map((hex, i) => ({ value: i, label: `#${i} ${hex}` }))}
          onChange={(colorIndex) => applyDocument((d) => withLayer(d, placementIndex, (l) => ({ ...l, colorIndex })), '修改配色')}
        />
      </Section>

      <Section title="交织" note="交替 parity 自动求解；此处的翻转会写入文档并覆盖自动结果。">
        <SelectField
          label="模式"
          value={doc.weave.mode}
          options={[
            { value: 'alternating' as const, label: '交替上下（alternating）' },
            { value: 'none' as const, label: '不交替（none）' },
          ]}
          onChange={(mode) => applyDocument((d) => ({ ...d, weave: { ...d.weave, mode } }), '修改交织模式')}
        />
        <NumberField
          label="安全间隙"
          unit="mm"
          value={doc.weave.safetyGapMm}
          min={0}
          max={4}
          step={0.1}
          onChange={(v) => applyDocument((d) => ({ ...d, weave: { ...d.weave, safetyGapMm: v } }), '修改安全间隙')}
        />
        <NumberField
          label="最小交叉角"
          unit="°"
          value={doc.weave.minCrossingAngleDeg}
          min={1}
          max={45}
          step={1}
          hint="小于该角度的接近视为贴靠/碰撞而不是交叉"
          onChange={(v) => applyDocument((d) => ({ ...d, weave: { ...d.weave, minCrossingAngleDeg: v } }), '修改最小交叉角')}
        />
        <NumberField
          label="端点保护"
          unit="mm"
          value={doc.weave.endpointGuardMm}
          min={0}
          max={20}
          step={0.5}
          onChange={(v) => applyDocument((d) => ({ ...d, weave: { ...d.weave, endpointGuardMm: v } }), '修改端点保护')}
        />

        <div className="crossing-list">
          <div className="crossing-list-head">
            <span>
              {selectedIndex === null
                ? `全部交叉 ${crossings.length}`
                : `${selectedInstanceId} 的交叉 ${crossings.length}`}
            </span>
            {selectedIndex !== null && (
              <button type="button" onClick={() => selectInstance(null)}>显示全部</button>
            )}
          </div>
          {crossings.slice(0, 40).map((c) => {
            const index = model!.crossings.indexOf(c);
            const aOver = model!.parity.aOverB[index];
            const overridden = overrideKeys.has(c.key);
            return (
              <div className={`crossing-row${overridden ? ' overridden' : ''}`} key={c.key}>
                <code>{model!.instances[c.a].id.slice(-7)} / {model!.instances[c.b].id.slice(-7)}</code>
                <span>{aOver ? 'A 在上' : 'B 在上'}</span>
                <button
                  type="button"
                  onClick={() => applyDocument((d) => {
                    const rest = d.weave.overrides.filter((o) => o.crossingKey !== c.key);
                    return {
                      ...d,
                      weave: {
                        ...d.weave,
                        overrides: [...rest, { crossingKey: c.key, aOverB: !aOver }],
                      },
                    };
                  }, '翻转交叉')}
                >
                  翻转
                </button>
                {overridden && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => applyDocument((d) => ({
                      ...d,
                      weave: {
                        ...d.weave,
                        overrides: d.weave.overrides.filter((o) => o.crossingKey !== c.key),
                      },
                    }), '取消覆盖')}
                  >
                    还原
                  </button>
                )}
              </div>
            );
          })}
          {crossings.length > 40 && <p className="hint">仅显示前 40 处，点选一个实例可筛选。</p>}
        </div>
      </Section>

      <Section title="制作配置（FabricationProfile）" note="这些值参与几何验证与模板生成，不只是导出排版选项。">
        <SelectField
          label="纸张"
          value={doc.fabrication.paper}
          options={[
            { value: 'A4' as PaperSize, label: 'A4 210×297' },
            { value: 'Letter' as PaperSize, label: 'Letter 215.9×279.4' },
          ]}
          onChange={(paper) => applyDocument((d) => ({ ...d, fabrication: { ...d.fabrication, paper } }), '修改纸张')}
        />
        <NumberField
          label="纸张厚度"
          unit="mm"
          value={doc.fabrication.paperThicknessMm}
          min={0.05}
          max={1}
          step={0.01}
          onChange={(v) => applyDocument((d) => ({ ...d, fabrication: { ...d.fabrication, paperThicknessMm: v } }), '修改纸张厚度')}
        />
        <NumberField
          label="最小纸带宽度"
          unit="mm"
          value={doc.fabrication.minStripWidthMm}
          min={2}
          max={20}
          step={0.5}
          onChange={(v) => applyDocument((d) => ({ ...d, fabrication: { ...d.fabrication, minStripWidthMm: v } }), '修改宽度下限')}
        />
        <NumberField
          label="折角补偿 foldAllowance"
          unit="mm"
          value={doc.fabrication.foldAllowanceMm}
          min={0}
          max={3}
          step={0.05}
          hint="厚纸折弯的经验补偿；实物测量后回写"
          onChange={(v) => applyDocument((d) => ({ ...d, fabrication: { ...d.fabrication, foldAllowanceMm: v } }), '修改折角补偿')}
        />
        <NumberField
          label="胶粘搭接长度"
          unit="mm"
          value={doc.fabrication.glueTabLengthMm}
          min={5}
          max={40}
          step={1}
          onChange={(v) => applyDocument((d) => ({ ...d, fabrication: { ...d.fabrication, glueTabLengthMm: v } }), '修改搭接长度')}
        />
        <NumberField
          label="页边距"
          unit="mm"
          value={doc.fabrication.pageMarginMm}
          min={3}
          max={25}
          step={1}
          onChange={(v) => applyDocument((d) => ({ ...d, fabrication: { ...d.fabrication, pageMarginMm: v } }), '修改页边距')}
        />
        <NumberField
          label="实测打印缩放"
          unit="%"
          value={doc.fabrication.measuredPrintScalePercent}
          min={90}
          max={110}
          step={0.1}
          hint="打印 100 mm 校准线后实测，导出时反向补偿"
          onChange={(v) => applyDocument((d) => ({ ...d, fabrication: { ...d.fabrication, measuredPrintScalePercent: v } }), '修改打印缩放')}
        />
        <label className="field">
          <span className="field-label">纸张与实物备注</span>
          <textarea
            rows={3}
            value={doc.fabrication.notes}
            onChange={(e) => applyDocument((d) => ({ ...d, fabrication: { ...d.fabrication, notes: e.target.value } }), '修改备注')}
          />
        </label>
      </Section>
    </div>
  );
}
