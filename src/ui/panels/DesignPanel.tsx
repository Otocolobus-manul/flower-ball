import { useState } from 'react';
import { NumberField, Section, SelectField } from '../components/Field.tsx';
import { CoordSlider } from '../components/CoordSlider.tsx';
import { readCoords, writeCoords, type LayerCoords } from '../../generator/legality.ts';
import { snapToFusion, structureOfLayer } from '../../generator/formSearch.ts';
import {
  activeLayer, activePlacement, applyDocument, selectInstance, selectLayer, selectPlacement, useAppState,
} from '../store.ts';
import type {
  FramePath, Handedness, PaperBallDocument, PaperSize, PlacementProgram, SkeletalModuleUnit,
  SkeletonSolid, UnitProgram,
} from '../../domain/types.ts';
import { SKELETON_SOLIDS, isSkeletonPath } from '../../domain/types.ts';
import { newId } from '../../domain/document.ts';
import { CARRIER_FAMILIES, buildCarrier } from '../../kernel/carriers.ts';
import {
  ANCHOR_AXIS_ORDER, anchorsFor, compatibleSides, isOrbitFolded, type AnchorDomain,
} from '../../kernel/anchors.ts';
import {
  buildUnitGeometry, frameRotationalOrder, nominalEdgeLengthMm, rhombusAcuteDeg, rhombusPath,
  scaleFrameToEdgeLength, spikedPolygonParams, spikedPolygonPath, starPolygonParams,
  starPolygonPath, straightNotchSpikeRatio,
} from '../../kernel/stripFrame.ts';
import { scaleSkeletonPath, skeletonEdgeCount, skeletonEdgePerCircumradius } from '../../kernel/skeleton.ts';
import {
  foldPhasesDeg, prismAspect, prismCircumradiusMm, prismPath, prismShapeFrom, prismShapeOf,
} from '../../kernel/prism.ts';

/** 锚点域就是母体的一类对称轴（06-form-space.md §2） */
const ANCHOR_DOMAIN_CHOICES: readonly { value: AnchorDomain; label: string }[] = [
  { value: 'faces', label: '面心（5 次轴 · 12 个）' },
  { value: 'vertices', label: '顶点（3 次轴 · 20 个）' },
  { value: 'edges', label: '棱心（2 次轴 · 30 个）' },
  { value: 'carrier', label: '整块母体（单元自带对称性）' },
];

const SIDE_CHOICES = [3, 4, 5, 6, 7, 8, 9, 10] as const;

const SKELETON_LABELS: Readonly<Record<SkeletonSolid, string>> = {
  tetrahedron: '正四面体',
  cube: '立方体',
  octahedron: '正八面体',
  icosahedron: '正二十面体',
};

/**
 * 单元形态（06-form-space.md §10 / §14）。前四种都落在同一个 `FramePath` 上
 * ——正多边形是自己的类型，其余三种都是显式顶点的 `PolygonPath`，
 * 靠 `stripFrame.ts` 的反查函数认出来，文档里因此不必多存一个可能撒谎的标签。
 *
 * `prism` 是第五种，也是唯一一个不是平面框的：它是 `skeletal-module`，
 * 由 `prism.ts` 的 `prismShapeOf` 反查。同一条规则——形态是从几何**认**出来的，
 * 不是文档里存的一个标签。
 */
export type UnitShape = 'regular' | 'rhombus' | 'spiked' | 'star' | 'prism' | 'custom';

export function unitShapeOf(unit: UnitProgram): UnitShape {
  if (unit.family === 'skeletal-module') {
    return unit.path.kind === 'skeleton-graph' && prismShapeOf(unit.path) ? 'prism' : 'custom';
  }
  const path = unit.path;
  if (path.kind === 'regular-polygon') return 'regular';
  if (spikedPolygonParams(path)) return 'spiked';
  if (starPolygonParams(path)) return 'star';
  if (rhombusAcuteDeg(path) !== null) return 'rhombus';
  return 'custom';
}

/**
 * 换形态时保持标称边长不变，参数取该形态下的一个可用默认值。
 *
 * 「可用」= 在当前锚点域上折叠成每个锚点一份。正多边形的边数与尖角多边形的
 * 尖角数都直接等于旋转对称阶，所以两者共用 `compatibleSides` 那份清单。
 */
function convertFrame(path: FramePath, shape: UnitShape, domain: AnchorDomain): FramePath {
  const edgeLengthMm = nominalEdgeLengthMm(path);
  const folded = compatibleSides(domain, 3, 10)[0] ?? 5;
  switch (shape) {
    case 'rhombus':
      return rhombusPath(edgeLengthMm, 82);
    case 'spiked':
      return spikedPolygonPath(folded, edgeLengthMm, 2.4);
    case 'star':
      return starPolygonPath(5, 2, edgeLengthMm);
    case 'regular':
      return { kind: 'regular-polygon', sides: folded, edgeLengthMm };
    default:
      return path;
  }
}

/**
 * 换形态。跨 `strip-frame` / `skeletal-module` 时要同时改**单元与层**，
 * 所以它接整份文档而不是一条路径。
 *
 * 换到棱柱时必须一并把层摆到位（06-form-space.md §14）：中平面过球心
 * （`radialOffsetMm = −锚点半径`，即 d = 0）、相位落在 §4 的折叠相位上。
 * 少任何一个，轨道就从「锚点数/2」翻倍——用户看到的是一团必然互穿的东西，
 * 而原因藏在两个他还没听说过的坐标里。所以这两步由「换形态」负责，不留给用户去猜。
 *
 * 反方向（棱柱 → 平面框）**不动层**：d = 0 对平面框是合法的一档
 * （§4 的「六个五边形过心」正是它），把它悄悄改回去反而是意外。
 */
export function convertUnitShape(
  doc: PaperBallDocument,
  placementIndex: number,
  layerIndex: number,
  shape: UnitShape,
): PaperBallDocument {
  const placement = doc.placements[placementIndex];
  const layer = placement.layers[layerIndex];
  const unit = doc.units.find((u) => u.id === layer.unitId);
  if (!unit || shape === 'custom') return doc;
  const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
  const anchors = anchorsFor(carrier.mesh, placement.anchorDomain);
  const anchorR = anchors.length > 0 ? Math.hypot(...anchors[0].origin) : 0;
  const circumradiusMm = buildUnitGeometry(unit).circumradiusMm;

  if (shape === 'prism') {
    const sides = compatibleSides(placement.anchorDomain, 3, 10)[0] ?? 5;
    const next: SkeletalModuleUnit = {
      id: unit.id,
      family: 'skeletal-module',
      label: `${sides} 棱柱棱骨架`,
      // 长细比 1 只是一个中性的起点；哪个比值成立要靠滑块或形状搜索找
      path: prismPath(prismShapeFrom(sides, circumradiusMm, 1)),
      strip: unit.strip,
      joint: unit.family === 'skeletal-module'
        ? unit.joint
        : { kind: 'vertex-tab-lock', tabLengthMm: Math.max(8, Math.round(unit.strip.widthMm * 1.6)) },
      ports: unit.ports,
    };
    return {
      ...doc,
      units: doc.units.map((u) => (u.id === unit.id ? next : u)),
      placements: doc.placements.map((p, pi) => (pi !== placementIndex ? p : {
        ...p,
        layers: p.layers.map((l, li) => (li !== layerIndex ? l : {
          ...l,
          radialOffsetMm: -anchorR,
          phaseDeg: foldPhasesDeg(carrier, p.anchorDomain, sides)[0] ?? 0,
        })),
      })),
    };
  }

  // 目标是平面框。从棱柱过来时没有现成的 FramePath，按同样的外接半径造一个正多边形当种子。
  const seed: FramePath = unit.family === 'strip-frame'
    ? unit.path
    : {
      kind: 'regular-polygon',
      sides: compatibleSides(placement.anchorDomain, 3, 10)[0] ?? 5,
      edgeLengthMm: 2 * circumradiusMm * Math.sin(Math.PI / (compatibleSides(placement.anchorDomain, 3, 10)[0] ?? 5)),
    };
  const next: UnitProgram = {
    id: unit.id,
    family: 'strip-frame',
    label: unit.label,
    path: convertFrame(seed, shape, placement.anchorDomain),
    strip: unit.strip,
    ports: unit.ports,
  };
  return { ...doc, units: doc.units.map((u) => (u.id === unit.id ? next : u)) };
}

/** {p/q} 里 gcd(p,q) = 1 的那些 q：其余是复合星形，不是一条闭合路径 */
function starSteps(sides: number): number[] {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const out: number[] = [];
  for (let q = 2; q <= (sides - 1) / 2; q++) if (gcd(sides, q) === 1) out.push(q);
  return out;
}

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
  layerIndex: number,
  mutate: (layer: Layer) => Layer,
): PaperBallDocument {
  return withPlacement(doc, index, (p) => ({
    ...p,
    layers: p.layers.map((l, i) => (i === layerIndex ? mutate(l) : l)),
  }));
}

/**
 * 往当前族里再加一个同心层（06-form-space.md §12）。
 *
 * 新层复制选中的那层，然后沿径向推开一点、换一个色位——**不是**原样复制：
 * 两层完全重合在几何上是退化的（中心线距离 0），轨道去重会把它们并掉，
 * 加了层却什么都没发生，比报错还难查。推开的量取纸带宽的两倍，
 * 足够让新层在视口里看得见，剩下的交给用户调。
 */
function addLayer(doc: PaperBallDocument, index: number, from: Layer): PaperBallDocument {
  const unit = doc.units.find((u) => u.id === from.unitId);
  const nudge = unit ? unit.strip.widthMm * 2 : 10;
  return withPlacement(doc, index, (p) => ({
    ...p,
    layers: [...p.layers, {
      ...from,
      id: newId('layer'),
      radialOffsetMm: from.radialOffsetMm + nudge,
      colorIndex: (from.colorIndex + 1) % Math.max(1, doc.palette.length),
    }],
  }));
}

/** 删层。最后一层不能删——一个没有层的族不会产生任何实例，只会是一条死数据。 */
function removeLayer(doc: PaperBallDocument, index: number, layerIndex: number): PaperBallDocument {
  return withPlacement(doc, index, (p) => (p.layers.length <= 1
    ? p
    : { ...p, layers: p.layers.filter((_, i) => i !== layerIndex) }));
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
  const selectedLayerId = useAppState((s) => s.selectedLayerId);
  const placementIndex = activePlacement(doc, selectedPlacementId);
  const placement = doc.placements[placementIndex];
  const layerIndex = activeLayer(placement, selectedLayerId);
  const layer = placement.layers[layerIndex];
  const unit = doc.units.find((u) => u.id === layer.unitId) ?? doc.units[0];
  const multiFamily = doc.placements.length > 1;
  const familyLinks = model?.compound.links ?? [];

  const axisOrder = ANCHOR_AXIS_ORDER[placement.anchorDomain];
  const anchors = anchorsFor(
    buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm).mesh,
    placement.anchorDomain,
  );
  const anchorCount = anchors.length;
  // 锚点半径：径向偏移 = d·R − 锚点半径，所以 −锚点半径 正好是「单元平面过球心」。
  // 滑块下限必须够到它——深 d 区（d ≈ 1/3）才是单元互穿的那一档（§13.6），
  // 写死 −30 mm 会在 R = 48 上把它挡在外面（需要 −32）。
  const anchorRadiusMm = anchors.length > 0
    ? Math.hypot(...anchors[0].origin)
    : doc.carrier.circumradiusMm;
  const foldedSides = compatibleSides(placement.anchorDomain, 3, 10);
  // (φ, s, d) 是形状空间里有意义的坐标（06-form-space.md §2），毫米值是它的派生读数。
  // 目录里那些扫描选出来的点全是用它们记的，直接照着填就行，不必先手算一遍。
  const coords = readCoords(doc, placementIndex, layerIndex);
  const setCoords = (next: LayerCoords, label: string): void => {
    applyDocument((d) => writeCoords(d, placementIndex, layerIndex, next), label);
  };
  // 相位周期是 360/（单元自身的旋转对称阶）：菱形转 180° 就回到自己，周期是 180° 不是 90°。
  // 棱柱绕自身中轴的对称阶就是盖边数，所以它与正多边形共用同一条式子。
  const skeleton = isSkeletonPath(unit.path) ? unit.path : null;
  const prism = skeleton?.kind === 'skeleton-graph' ? prismShapeOf(skeleton) : null;
  const frameOrder = prism ? prism.sides : skeleton ? 1 : frameRotationalOrder(unit.path as FramePath);
  const phasePeriodDeg = skeleton && !prism ? 360 : 360 / frameOrder;
  const frameShape = unitShapeOf(unit);
  const spikeParams = skeleton ? null : spikedPolygonParams(unit.path as FramePath);
  const starParams = skeleton ? null : starPolygonParams(unit.path as FramePath);
  // §4 的折叠相位：棱柱靠它把轨道减半，是这个结构成立的条件而不是一处微调
  const prismFoldPhases = prism
    ? foldPhasesDeg(
      buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm),
      placement.anchorDomain,
      prism.sides,
    )
    : [];
  // 相容律读的是旋转对称阶而不是顶点数（06-form-space.md §3），四种形态共用这句提示
  const orbitHint = `${frameOrder} 阶旋转对称 · `
    + (isOrbitFolded(placement.anchorDomain, frameOrder)
      ? `在当前 ${axisOrder} 次轴上折叠成 ${anchorCount} 份`
      : `与当前 ${axisOrder} 次轴不相容，会散成完整轨道 60 份`);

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
          ? '棱骨架：每条棱一条直纸带，顶点靠端头折片互锁。'
          : '平面闭合纸带框：正多边形、菱形、尖角多边形与 {p/q} 星形，都由同一组顶点表达。'}
      >
        <SelectField
          label="形态"
          value={frameShape}
          options={[
            { value: 'regular' as UnitShape, label: '正多边形（平面框）' },
            { value: 'rhombus' as UnitShape, label: '菱形（平面框）' },
            { value: 'spiked' as UnitShape, label: '尖角多边形（平面框）' },
            { value: 'star' as UnitShape, label: '{p/q} 星形（自交，仅预览）' },
            { value: 'prism' as UnitShape, label: 'n 棱柱（棱骨架）' },
            ...(frameShape === 'custom'
              ? [{ value: 'custom' as UnitShape, label: '自定义顶点 / 一般骨架' }]
              : []),
          ]}
          hint={'前四种是平面闭合框，换形态只换顶点、标称边长不变；'
            + '棱柱是 3D 棱骨架（2n 顶点、3n 条纸带），换过去时会一并把这一层摆到 '
            + '「中平面过球心 + 折叠相位」上——那两条是它成立的条件，不是微调'}
          onChange={(shape) => applyDocument(
            (d) => convertUnitShape(d, placementIndex, layerIndex, shape),
            '修改单元形态',
          )}
        />
        {prism && (
          <>
            <SelectField
              label="盖边数 n"
              value={prism.sides}
              options={SIDE_CHOICES.map((n) => ({
                value: n,
                label: isOrbitFolded(placement.anchorDomain, n)
                  ? `${n} 棱柱 · ${anchorCount / 2} 份 × ${3 * n} 条纸带`
                  : `${n} 棱柱 · 与 ${axisOrder} 次轴不相容（每根轴留 ${axisOrder} 份）`,
              }))}
              hint={`轴阶 ${axisOrder} 必须整除 n，否则同一根轴上留下 ${axisOrder} 份互相旋转的副本；`
                + '轨道再减半是因为中平面过球心时对映的两个锚点给出同一根棱柱'}
              onChange={(sides) => applyDocument((d) => {
                const next = prismShapeFrom(sides, prismCircumradiusMm(prism), prismAspect(prism));
                const phases = foldPhasesDeg(
                  buildCarrier(d.carrier.family, d.carrier.circumradiusMm),
                  placement.anchorDomain,
                  sides,
                );
                return withLayer(
                  withUnit(d, unit.id, (u) => (u.family === 'skeletal-module'
                    ? { ...u, label: `${sides} 棱柱棱骨架`, path: prismPath(next) }
                    : u)),
                  placementIndex,
                  layerIndex,
                  // 折叠相位随 n 变（周期 360/n），换边数不跟着挪就掉出折叠位
                  (l) => ({ ...l, phaseDeg: phases[0] ?? l.phaseDeg }),
                );
              }, '修改棱柱边数')}
            />
            <NumberField
              label="长细比 h / r"
              value={prismAspect(prism)}
              min={0.15}
              max={3}
              step={0.01}
              hint={`盖半径 ${prism.capRadiusMm.toFixed(1)} mm、半高 ${prism.capDistanceMm.toFixed(1)} mm；`
                + `盖边 ${(2 * prism.capRadiusMm * Math.sin(Math.PI / prism.sides)).toFixed(1)} mm、`
                + `侧杆 ${(2 * prism.capDistanceMm).toFixed(1)} mm。`
                + '它是棱柱唯一的形状自由度——整体大小由「尺寸 s」控制，两者互不影响'}
              onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => (
                u.family === 'skeletal-module'
                  ? { ...u, path: prismPath(prismShapeFrom(prism.sides, prismCircumradiusMm(prism), v)) }
                  : u)), '修改棱柱长细比')}
            />
            <p className="hint">
              {`棱柱 = 两片 ${prism.sides} 边形盖 + ${prism.sides} 根侧杆：`
                + `${2 * prism.sides} 个顶点、${3 * prism.sides} 条纸带、处处 3 价。`
                + `这根轴上的折叠相位是 ${prismFoldPhases.map((p) => `${p.toFixed(2)}°`).join(' 与 ')}`
                + '（周期 ' + phasePeriodDeg.toFixed(1) + '°）；相位落在别处时轨道翻倍，'
                + '在当前尺寸域里必然互穿。'}
            </p>
          </>
        )}
        {skeleton?.kind === 'skeleton-graph' && !prism && (
          <p className="hint">
            {`一般棱骨架：${skeleton.verticesMm.length} 个顶点、${skeleton.edges.length} 条棱，`
              + '顶点与棱由文档显式给出（多半是从融合结果写回来的）。'
              + '它没有"换一个柏拉图立体"这种编辑方式——形状就是那张表本身。'}
          </p>
        )}
        {skeleton?.kind === 'polyhedral-skeleton' && (
          <SelectField
            label="骨架"
            value={skeleton.solid}
            options={SKELETON_SOLIDS.map((solid) => ({
              value: solid,
              label: `${SKELETON_LABELS[solid]} · ${skeletonEdgeCount(solid)} 条棱`,
            }))}
            hint="四面体是唯一一个各拷贝的棱互不相交的：立方体与八面体在十二面体群下的棱两两相交（诊断会报 collision/centerlines-intersect），二十面体只有 1 份、根本不交织"
            onChange={(solid) => applyDocument((d) => withUnit(d, unit.id, (u) => (
              u.family === 'skeletal-module'
                ? {
                  ...u,
                  label: `${SKELETON_LABELS[solid]}棱骨架`,
                  path: {
                    ...u.path,
                    solid,
                    // 顶点仍落在母体外接球上：换骨架时按新的棱长/外接半径重算
                    edgeLengthMm: Math.round(
                      d.carrier.circumradiusMm * skeletonEdgePerCircumradius(solid) * 2,
                    ) / 2,
                  },
                }
                : u)), '更换骨架')}
          />
        )}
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
        {frameShape === 'rhombus' && unit.path.kind === 'polygon' && (
          <NumberField
            label="菱形锐角"
            unit="°"
            value={rhombusAcuteDeg(unit.path) ?? 0}
            min={20}
            max={90}
            step={0.5}
            hint={`${unit.path.verticesMm.length} 个顶点 · ${orbitHint}`}
            onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => (
              u.family === 'strip-frame' && u.path.kind === 'polygon'
                ? { ...u, path: rhombusPath(nominalEdgeLengthMm(u.path), v) }
                : u)), '修改菱形锐角')}
          />
        )}
        {frameShape === 'spiked' && spikeParams && (
          <>
            <SelectField
              label="尖角数"
              value={spikeParams.points}
              options={[3, 4, 5, 6, 8].map((k) => ({
                value: k,
                label: isOrbitFolded(placement.anchorDomain, k)
                  ? `${k} 个尖 · ${anchorCount} 份`
                  : `${k} 个尖 · 完整轨道 60 份（会自穿）`,
              }))}
              hint={`旋转对称阶等于尖角数（不是 ${spikeParams.points * 2} 个顶点数）：${orbitHint}`}
              onChange={(points) => applyDocument((d) => withUnit(d, unit.id, (u) => (
                u.family === 'strip-frame'
                  ? {
                    ...u,
                    label: `${points}尖角多边形纸带框`,
                    path: spikedPolygonPath(points, nominalEdgeLengthMm(u.path), spikeParams.spikeRatio),
                  }
                  : u)), '修改尖角数')}
            />
            <NumberField
              label="尖角比"
              value={spikeParams.spikeRatio}
              min={1}
              max={4}
              step={0.05}
              hint={`外半径 / 内半径；大于 ${straightNotchSpikeRatio(spikeParams.points).toFixed(2)} 后凹角才真的凹进去，`
                + '小于它只是一个钝角多边形'}
              onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => (
                u.family === 'strip-frame'
                  ? { ...u, path: spikedPolygonPath(spikeParams.points, nominalEdgeLengthMm(u.path), v) }
                  : u)), '修改尖角比')}
            />
          </>
        )}
        {frameShape === 'star' && starParams && (
          <>
            <SelectField
              label="星形 {p/q}"
              value={`${starParams.sides}/${starParams.step}`}
              options={SIDE_CHOICES.filter((p) => p >= 5).flatMap((p) => starSteps(p).map((q) => ({
                value: `${p}/${q}`,
                label: `{${p}/${q}}`,
              })))}
              hint={'p 是顶点数、q 是每次跨几个顶点；gcd(p,q) > 1 的复合星形不是一条闭合路径，'
                + '请改用同一族里的多层多边形'}
              onChange={(v) => {
                const [p, q] = v.split('/').map(Number);
                applyDocument((d) => withUnit(d, unit.id, (u) => (
                  u.family === 'strip-frame'
                    ? {
                      ...u,
                      label: `{${p}/${q}} 星形纸带框`,
                      path: starPolygonPath(p, q, nominalEdgeLengthMm(u.path)),
                    }
                    : u)), '修改星形');
              }}
            />
            <p className="hint">
              星形框在自身平面内自交 · {orbitHint}。
              交点处两条纸带的标称分离量是 0，山脊朝外时无论多窄都让不开，
              所以它只能停在预览（见诊断 unit/self-intersecting）——要尖角外观请用「尖角多边形」。
            </p>
          </>
        )}
        {frameShape === 'custom' && unit.path.kind === 'polygon' && (
          <p className="hint">
            自定义顶点（{unit.path.verticesMm.length} 个）· {orbitHint}。
            顶点只能由预设或导入的文档给出，面板上只提供整体缩放。
          </p>
        )}
        <NumberField
          label={unit.family === 'skeletal-module' ? '最长棱' : '边长'}
          unit="mm"
          value={nominalEdgeLengthMm(unit.path)}
          min={10}
          max={140}
          step={0.5}
          hint={unit.family === 'skeletal-module' && unit.path.kind === 'polyhedral-skeleton'
            ? `顶点落在母体外接球上时棱长 = 外接半径 × `
              + `${skeletonEdgePerCircumradius(unit.path.solid).toFixed(3)} = `
              + `${(doc.carrier.circumradiusMm * skeletonEdgePerCircumradius(unit.path.solid)).toFixed(1)} mm`
            : prism
              ? '一般骨架各棱不等长，这里读的是最长的一条（棱柱上是盖边或侧杆里更长的那个）；'
                + '拖它等于整体等比缩放，形状不变'
              : undefined}
          onChange={(v) => applyDocument((d) => withUnit(d, unit.id, (u) => {
            if (u.family !== 'skeletal-module') {
              // 一般多边形按比例缩放全部顶点，形状与旋转对称阶都不变
              return { ...u, path: scaleFrameToEdgeLength(u.path, v) };
            }
            const current = nominalEdgeLengthMm(u.path);
            // 一般骨架没有 `edgeLengthMm` 字段（各棱可以不等长），只能整体等比缩放。
            // 往 skeleton-graph 上写一个 edgeLengthMm 会造出一个谁也不读的字段。
            return {
              ...u,
              path: u.path.kind === 'polyhedral-skeleton'
                ? { ...u.path, edgeLengthMm: v }
                : scaleSkeletonPath(u.path, current > 0 ? v / current : 1),
            };
          }), '修改边长')}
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
        <div className="button-row wrap">
          {placement.layers.map((l, i) => (
            <button
              type="button"
              key={l.id}
              className={i === layerIndex ? 'primary' : ''}
              onClick={() => selectLayer(l.id)}
            >
              {`层 ${i + 1}`}
            </button>
          ))}
        </div>
        <div className="button-row wrap">
          <button
            type="button"
            onClick={() => applyDocument(
              (d) => addLayer(d, placementIndex, d.placements[placementIndex].layers[layerIndex]),
              '新增同心层',
            )}
          >
            新增同心层
          </button>
          <button
            type="button"
            className="ghost"
            disabled={placement.layers.length <= 1}
            onClick={() => {
              selectLayer(null);
              applyDocument((d) => removeLayer(d, placementIndex, layerIndex), '删除同心层');
            }}
          >
            删除本层
          </button>
        </div>
        {placement.layers.length > 1 && (
          <p className="hint">
            {`这一族在每根锚点轴上叠了 ${placement.layers.length} 层，`
              + `共 ${anchorCount * placement.layers.length} 个实例。`
              + '一摞层是互相套着的，它们之间 lk 恒为 0——诊断面板判「互锁」时'
              + '看的是每层与**捆外**单元的关系，不是同一摞内部的。'
              + '注意每多一层最小杆间距只会变小，球因此要做得更大。'}
          </p>
        )}
        {coords && placement.anchorDomain !== 'carrier' ? (
          <>
            <CoordSlider
              label="相位 φ"
              unit="°"
              value={coords.phaseDeg}
              min={0}
              max={phasePeriodDeg}
              // 0.01°：融合点（§13）落在相位上是一个精确值，例如 20 三角形并成
              // 5 个四面体是 φ ≈ 37.761°。步长 0.5° 时它既调不到、读数还会被截成 37.8。
              step={0.01}
              digits={2}
              doc={doc}
              placementIndex={placementIndex}
              layerIndex={layerIndex}
              axis="phaseDeg"
              hint={`周期 360/${frameOrder}（单元的旋转对称阶）= ${phasePeriodDeg.toFixed(1)}°；`
                + '同一尺寸下相位相反的两个点是互为镜像的两个形状，不是同一形状的微调'}
              onChange={(v) => setCoords({ ...coords, phaseDeg: v }, '修改相位')}
            />
            {prismFoldPhases.length > 0 && (
              <div className="field">
                <div className="button-row wrap">
                  {prismFoldPhases.map((p) => (
                    <button
                      type="button"
                      key={p}
                      className={Math.abs(coords.phaseDeg - p) < 1e-6 ? 'primary' : ''}
                      onClick={() => setCoords({ ...coords, phaseDeg: p }, '对齐到折叠相位')}
                    >
                      {`折叠相位 ${p.toFixed(2)}°`}
                    </button>
                  ))}
                </div>
                <small className="hint">
                  棱柱只在这两个相位上把轨道减半（§4）：与轴垂直的群 2 次轴此时正好是棱柱
                  自己的 2 次轴，轴两端的两个锚点给出同一根棱柱。别处的相位不是「差一点」，
                  是另一个结构——{anchorCount} 份而不是 {anchorCount / 2} 份。
                </small>
              </div>
            )}
            <CoordSlider
              label="尺寸 s"
              value={coords.sizeFactor}
              min={0.2}
              max={1.6}
              step={0.001}
              digits={4}
              derived={`边长 ${nominalEdgeLengthMm(unit.path).toFixed(1)} mm`}
              doc={doc}
              placementIndex={placementIndex}
              layerIndex={layerIndex}
              axis="sizeFactor"
              hint={'单元外接半径 / 母体外接半径。与母体大小无关，所以可以直接照着'
                + '「参数配置目录」填；毫米边长是它的派生读数'}
              onChange={(v) => setCoords({ ...coords, sizeFactor: v }, '修改尺寸')}
            />
            <CoordSlider
              label="轴距 d"
              value={coords.distanceFactor}
              min={0}
              max={1.4}
              step={0.001}
              digits={4}
              derived={`径向偏移 ${layer.radialOffsetMm.toFixed(1)} mm`}
              doc={doc}
              placementIndex={placementIndex}
              layerIndex={layerIndex}
              axis="distanceFactor"
              hint={prism
                ? '棱柱的 d 是**中平面**到球心的距离 / R，而它必须为 0：'
                  + '中平面一旦偏离球心，对映的两个锚点就不再给出同一根棱柱，轨道立刻翻倍。'
                  + '这不是一处可调参数，是这个结构成立的条件'
                : `单元平面到球心的距离 / R。0 = 过球心，${(anchorRadiusMm / doc.carrier.circumradiusMm).toFixed(3)} = 贴在锚点上，1 = 外接球。`
                  + '**d 才是「交错还是套着」的旋钮**：深 d 区（d ≈ 1/3）单元切进球心附近才谈得上互穿'}
              onChange={(v) => setCoords({ ...coords, distanceFactor: v }, '修改轴距')}
            />
            <SnapToFusionButton
              doc={doc}
              placementIndex={placementIndex}
              layerIndex={layerIndex}
              coords={coords}
            />
          </>
        ) : (
          <p className="hint">
            carrier 锚点是整块母体（锚点半径 0）：单元已经按母体坐标系画好，
            相位与径向偏移必须为 0，尺寸就是上面那个棱长。要调这三个坐标请换到面 / 顶点 / 棱锚点。
          </p>
        )}
        <SelectField
          label="手性"
          value={layer.handedness}
          options={[
            { value: 'right' as Handedness, label: '右手' },
            { value: 'left' as Handedness, label: '左手（镜像）' },
          ]}
          onChange={(handedness) => applyDocument((d) => withLayer(d, placementIndex, layerIndex, (l) => ({ ...l, handedness })), '修改手性')}
        />
        <SelectField
          label="层配色（相对族级起点）"
          value={layer.colorIndex}
          hint={placement.colorOffset > 0
            ? `实际色位 = 族级起点 #${placement.colorOffset} + 本层 #${layer.colorIndex}`
            : undefined}
          options={doc.palette.map((hex, i) => ({ value: i, label: `#${i} ${hex}` }))}
          onChange={(colorIndex) => applyDocument((d) => withLayer(d, placementIndex, layerIndex, (l) => ({ ...l, colorIndex })), '修改配色')}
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

/**
 * 把坐标吸到最近的融合点（06-form-space.md §13.8）。
 *
 * 为什么它不能是「自动生成」里的一条：那条流水线的目标函数是 `max gapRatio`，
 * 而融合点上不同分量的距离恰好是 0——它是那个目标函数的**极小值**，
 * 搜索朝相反方向走。吸附走的是相反的目标（把「离整段重合还差多少」降到 0），
 * 两者合不成一趟扫描，所以它是一个**从当前参数出发**的局部算子，
 * 位置也就该在参数旁边而不是在搜索面板里。
 *
 * 吸不到时把原因写出来而不是静默不动：局部下降够不着是常态，
 * 用户需要知道是「这里没有」还是「离得太远」。
 */
function SnapToFusionButton(props: {
  doc: PaperBallDocument;
  placementIndex: number;
  layerIndex: number;
  coords: LayerCoords;
}): JSX.Element | null {
  const { doc, placementIndex, layerIndex, coords } = props;
  const [note, setNote] = useState<string | null>(null);
  const structure = structureOfLayer(doc, placementIndex, layerIndex);
  if (!structure) return null;
  // 三条坐标都被结构钉死时没有可下降的方向（棱柱就是这样）：融合点要么就在脚下，
  // 要么根本不在这个结构的域里。给一个永远返回 null 的按钮只会让人以为是自己没调对。
  if (Object.keys(structure.pinned).length > 0) return null;

  return (
    <div className="field">
      <div className="button-row">
        <button
          type="button"
          onClick={() => {
            const snapped = snapToFusion(doc, structure, {
              phaseDeg: coords.phaseDeg,
              sizeFactor: coords.sizeFactor,
              distanceFactor: coords.distanceFactor,
            });
            if (!snapped) {
              setNote('从当前参数下降不到融合点。它是局部算子——先把参数挪到附近再试，'
                + '这不代表这个结构没有融合点。');
              return;
            }
            setNote(`吸到了：${snapped.componentCount} 个刚性分量、`
              + `${snapped.mergedSegmentCount} 处段重合（${snapped.evaluated} 次评估）。`
              + '接下来到诊断面板点「写回」，把共用杆合并成一个多回路单元。');
            applyDocument(
              (d) => writeCoords(d, placementIndex, layerIndex, {
                phaseDeg: snapped.coords.phaseDeg,
                sizeFactor: snapped.coords.sizeFactor,
                distanceFactor: snapped.coords.distanceFactor,
              }),
              '吸附到融合点',
            );
          }}
        >
          吸附到融合点
        </button>
      </div>
      <small className="hint">
        {note ?? '把坐标往「不同单元的边整段重合」的方向拉：重合意味着实物上只有一根杆，'
          + '若干平面框会因此绑成一个刚体（20 个三角形 → 5 个四面体就是这么来的）。'}
      </small>
    </div>
  );
}
