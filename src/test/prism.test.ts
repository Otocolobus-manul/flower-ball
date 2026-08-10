/**
 * 棱柱单元（06-form-space.md §14）。
 *
 * 三件事各有各的守卫：
 * 1. **折叠相位的闭式**。`foldPhasesDeg` 是解出来的，不是扫出来的；
 *    §4 那张实测表（6 行）反过来就是它的验收集——闭式若错，那 6 行会全错。
 * 2. **`domain/` 的两份常量与 `kernel/` 一致**。预设里写死了面锚点半径比与折叠相位，
 *    因为 `domain/` 不依赖 `kernel/`；这里对着内核复核，防止两边悄悄漂移。
 * 3. **轨道大小是两个条件的乘积**。相容律（轴阶整除盖边数）给「每根轴一份」，
 *    中平面过球心 + 折叠相位再给一次减半。少任何一个，实例数都会翻倍。
 */
import { describe, expect, it } from 'vitest';
import { buildCarrier } from '../kernel/carriers.ts';
import { anchorsFor } from '../kernel/anchors.ts';
import { buildModel } from '../kernel/build.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { length } from '../kernel/math.ts';
import {
  foldPhasesDeg, perpendicularTwoFoldPhaseDeg, prismAspect, prismCircumradiusMm,
  prismPath, prismShapeFrom, prismShapeOf,
} from '../kernel/prism.ts';
import {
  DODECAHEDRON_FACE_ANCHOR_PER_CIRCUMRADIUS, PRISM_PRESETS,
  createDefaultDocument, createPrismDocument, validateDocument,
} from '../domain/document.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import {
  enumerateStructures, searchCoords, searchForms, structureOfLayer,
} from '../generator/formSearch.ts';
import { expectedInstancesOfDocument, readCoords, writeCoords } from '../generator/legality.ts';
import type { SkeletalModuleUnit } from '../domain/types.ts';

const carrier = buildCarrier('dodecahedron', 48);

const copyCount = (doc: Parameters<typeof buildModel>[0]): number =>
  new Set(buildModel(doc).instances.map((i) => i.groupIndex)).size;

describe('§4 的额外折叠有闭式：φ ≡ θ (mod 180°/m)', () => {
  it('与轴垂直的 2 次轴方位角只有三个值，与挑中哪一根无关', () => {
    expect(perpendicularTwoFoldPhaseDeg(carrier, 'faces')).toBeCloseTo(0, 9);
    expect(perpendicularTwoFoldPhaseDeg(carrier, 'vertices')).toBeCloseTo(30, 9);
    expect(perpendicularTwoFoldPhaseDeg(carrier, 'edges')).toBeCloseTo(0, 9);
    expect(perpendicularTwoFoldPhaseDeg(carrier, 'carrier')).toBeNull();
  });

  /**
   * 06-form-space.md §4 那张表是**扫相位实测**出来的（每个 (域, p) 扫一遍取实例数最小的相位）。
   * 闭式必须逐行复现它，否则说明推导错了——而错了之后棱柱的轨道会静默翻倍。
   */
  it('逐行复现 §4 的实测表', () => {
    const table: [Parameters<typeof foldPhasesDeg>[1], number, number[]][] = [
      ['faces', 5, [0, 36]],
      ['faces', 10, [0, 18]],
      ['vertices', 3, [30, 90]],
      ['vertices', 6, [0, 30]],
      ['edges', 4, [0, 45]],
      ['edges', 6, [0, 30]],
    ];
    for (const [domain, order, expected] of table) {
      const got = foldPhasesDeg(carrier, domain, order);
      expect(got.map((x) => Math.round(x * 1e6) / 1e6)).toEqual(expected);
    }
  });

  it('闭式说的折叠在内核里真的发生：12 个五边形过心并成 6 个', () => {
    const base = createDefaultDocument();
    const phase = foldPhasesDeg(carrier, 'faces', 5)[0];
    const anchorR = length(anchorsFor(carrier.mesh, 'faces')[0].origin);
    const at = (phaseDeg: number): number => buildPlacements({
      ...base,
      placements: base.placements.map((p) => ({
        ...p,
        layers: p.layers.map((l) => ({ ...l, phaseDeg, radialOffsetMm: -anchorR })),
      })),
    }, carrier).instances.length;
    expect(at(phase)).toBe(6);
    // 折叠相位之外就是一般相位那一档：12 份
    expect(at(phase + 7)).toBe(12);
  });
});

describe('棱柱路径：造与认只有一份真相', () => {
  it('prismPath / prismShapeOf 往返', () => {
    for (const sides of [3, 4, 5, 6, 8]) {
      const shape = prismShapeFrom(sides, 50, 0.73);
      const path = prismPath(shape);
      expect(path.verticesMm).toHaveLength(2 * sides);
      expect(path.edges).toHaveLength(3 * sides);
      const back = prismShapeOf(path);
      expect(back?.sides).toBe(sides);
      expect(back?.capRadiusMm).toBeCloseTo(shape.capRadiusMm, 9);
      expect(back?.capDistanceMm).toBeCloseTo(shape.capDistanceMm, 9);
      expect(prismCircumradiusMm(shape)).toBeCloseTo(50, 9);
      expect(prismAspect(shape)).toBeCloseTo(0.73, 9);
    }
  });

  it('每个顶点度数都是 3，图连通且没有重复棱', () => {
    const path = prismPath(prismShapeFrom(5, 48, 1.66));
    const degree = new Array<number>(path.verticesMm.length).fill(0);
    const seen = new Set<string>();
    for (const [a, b] of path.edges) {
      degree[a] += 1;
      degree[b] += 1;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    expect(degree.every((d) => d === 3)).toBe(true);
  });

  it('退化端被拒绝而不是造出一个坏骨架', () => {
    expect(() => prismPath({ sides: 2, capRadiusMm: 10, capDistanceMm: 5 })).toThrow();
    expect(() => prismPath({ sides: 5, capRadiusMm: 10, capDistanceMm: 0 })).toThrow();
    expect(() => prismPath({ sides: 5, capRadiusMm: 0, capDistanceMm: 5 })).toThrow();
  });

  it('不是棱柱的骨架不会被认成棱柱', () => {
    // 顶点数对、棱数对，但 0 号顶点不在 +X 上：相位被焊进了顶点表
    const p = prismPath(prismShapeFrom(4, 40, 1));
    const rotated = {
      ...p,
      verticesMm: p.verticesMm.map(([x, y, z]) => [y, -x, z] as const),
    };
    expect(prismShapeOf(rotated)).toBeNull();
    // 棱数不对
    expect(prismShapeOf({ ...p, edges: p.edges.slice(0, 5) })).toBeNull();
  });
});

describe('预设：domain/ 里写死的两份常量与内核一致', () => {
  it('面锚点半径比', () => {
    const measured = length(anchorsFor(carrier.mesh, 'faces')[0].origin) / 48;
    expect(measured).toBeCloseTo(DODECAHEDRON_FACE_ANCHOR_PER_CIRCUMRADIUS, 9);
    // 顶点锚点就是外接球本身，预设里直接写 1
    expect(length(anchorsFor(carrier.mesh, 'vertices')[0].origin) / 48).toBeCloseTo(1, 9);
  });

  it('预设里写死的相位就是解出来的折叠相位', () => {
    for (const preset of Object.values(PRISM_PRESETS)) {
      const phases = foldPhasesDeg(
        buildCarrier('dodecahedron', preset.circumradiusMm),
        preset.anchorDomain,
        preset.sides,
      );
      expect(phases.some((p) => Math.abs(p - preset.phaseDeg) < 1e-6)).toBe(true);
    }
  });

  it('预设的顶点表与 prismPath 逐点相同（含顺序）', () => {
    for (const id of ['penta6', 'tri10'] as const) {
      const preset = PRISM_PRESETS[id];
      const unit = createPrismDocument(id).units[0] as SkeletalModuleUnit;
      const expected = prismPath(prismShapeFrom(preset.sides, preset.circumradiusMm, preset.aspect));
      expect(unit.path).toEqual(expected);
    }
  });
});

describe('两个棱柱预设都走得完整条链路', () => {
  const cases = [
    { id: 'penta6' as const, copies: 6, strips: 90 },
    { id: 'tri10' as const, copies: 10, strips: 90 },
  ];

  for (const c of cases) {
    it(`${PRISM_PRESETS[c.id].name}：${c.copies} 份、${c.strips} 条纸带、几何过线`, () => {
      const doc = createPrismDocument(c.id);
      expect(() => validateDocument(JSON.parse(JSON.stringify(doc)))).not.toThrow();
      const model = buildModel(doc);
      expect(model.metrics.instanceCount).toBe(c.strips);
      expect(copyCount(doc)).toBe(c.copies);
      // 中心线不相交、纸带不互穿、山脊朝外折得开
      expect(model.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(model.metrics.minCrossingFoldMarginMm).toBeGreaterThan(0);
      expect(model.geometryLevel).toBe('geometry-checked');
      // 制作链路：每条纸带都有模板片，BOM 与实例逐项对得上
      const plan = buildFabricationPlan(doc, model);
      // BOM 逐项可追溯到实例：数量之和必须正好是纸带条数，一条不多一条不少
      expect(plan.billOfMaterials.reduce((n, b) => n + b.quantity, 0)).toBe(c.strips);
      expect(new Set(plan.billOfMaterials.flatMap((b) => b.instanceIds)).size).toBe(c.strips);
      expect(plan.pieces.length).toBeGreaterThan(0);
      expect(plan.assemblySteps.length).toBeGreaterThan(0);
      expect(plan.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    });
  }

  it('轨道大小是两个条件的乘积，缺一个就翻倍', () => {
    const doc = createPrismDocument('tri10');
    const shift = (patch: { phaseDeg?: number; radialOffsetMm?: number }) => ({
      ...doc,
      placements: doc.placements.map((p) => ({
        ...p, layers: p.layers.map((l) => ({ ...l, ...patch })),
      })),
    });
    // 离开折叠相位：对映的两个顶点轴给出两根不同的棱柱
    expect(copyCount(shift({ phaseDeg: 37 }))).toBe(20);
    // 中平面不过球心：同上，而且此时**任何**相位都折不回去
    expect(copyCount(shift({ radialOffsetMm: -40 }))).toBe(20);
  });

  it('相容律仍然管用：盖边数不被轴阶整除时轨道不再是「每根轴一份」', () => {
    // 4 棱柱放到 3 次顶点轴上（3 ∤ 4）：每根轴留下 3 份互相旋转的副本，
    // 20 × 3 = 60；中平面仍过球心，对映的两根轴照样两两重合，于是 30 而不是 60。
    // 两个因子是独立的——这正是枚举里 `folded` 与 `halved` 分成两项的理由。
    const doc = createPrismDocument('tri10');
    const unit = doc.units[0] as SkeletalModuleUnit;
    const four = {
      ...doc,
      units: [{ ...unit, path: prismPath(prismShapeFrom(4, 60, 0.41)) }],
    };
    expect(copyCount(four)).toBe(30);
    // 而 L1 根本不会枚举这个组合：3 ∤ 4
    expect(enumerateStructures({ kinds: ['prism'], domains: ['vertices'], minSides: 4, maxSides: 4 }))
      .toEqual([]);
  });
});

describe('棱柱进 L1 枚举', () => {
  it('只在相容的 (域, n) 上产生结构，每个 n 两个折叠相位', () => {
    const ids = enumerateStructures({ kinds: ['prism'], minSides: 3, maxSides: 6 })
      .map((s) => s.id);
    expect(ids).toEqual([
      'faces/prism5a', 'faces/prism5b',
      'vertices/prism3a', 'vertices/prism3b', 'vertices/prism6a', 'vertices/prism6b',
      'edges/prism4a', 'edges/prism4b', 'edges/prism6a', 'edges/prism6b',
    ]);
  });

  it('期望实例数 = 锚点数/2 × 3n，与内核数出来的一致', () => {
    const s = enumerateStructures({ kinds: ['prism'], minSides: 5, maxSides: 5 })[0];
    expect(s.anchorDomain).toBe('faces');
    expect(s.instancesPerLayer).toBe(90); // 12/2 × 15
    expect(s.pinned).toEqual({ phaseDeg: 0, sizeFactor: 1, distanceFactor: 0 });
    expect(buildModel(createPrismDocument('penta6')).metrics.instanceCount)
      .toBe(s.instancesPerLayer);
  });

  it('钉死的三条坐标不进粗扫：预算全落在长细比上', () => {
    const s = enumerateStructures({ kinds: ['prism'], minSides: 5, maxSides: 5 })[0];
    const found = searchCoords(createDefaultDocument(), s, { refineRounds: 0 });
    expect(found).not.toBeNull();
    // 48 个形状点，一个不多——三条被钉死的轴各自只取一个值
    expect(found!.evaluated).toBe(48);
    expect(found!.coords.phaseDeg).toBe(0);
    expect(found!.coords.sizeFactor).toBe(1);
    expect(found!.coords.distanceFactor).toBe(0);
  });

  it('L2 → L3 走通：五棱柱的两个折叠相位各标定出一个形状', () => {
    const result = searchForms(createDefaultDocument(), {
      kinds: ['prism'], domains: ['faces'], minSides: 5, maxSides: 5,
    });
    // 两个折叠解不是同一个形状的两种写法：签名不同，所以去重没有把它们并掉
    expect(result.candidates).toHaveLength(2);
    expect(new Set(result.candidates.map((c) => c.signature)).size).toBe(2);
    for (const c of result.candidates) {
      expect(c.metrics.instanceCount).toBe(90);
      expect(c.metrics.maxStripWidthMm).toBeGreaterThan(5);
      expect(c.metrics.minLinkedCount).toBeGreaterThan(0);
      // 交付文档能直接进内核与制作链路
      expect(() => validateDocument(JSON.parse(JSON.stringify(c.document)))).not.toThrow();
      expect(buildModel(c.document).metrics.instanceCount).toBe(90);
    }
  });

  /**
   * 04-roadmap.md M3 的退出门槛之一：「枚举器能复现文献里已知的形状」。
   * 两个棱柱预设的参数**就是**搜索找出来的，所以这一条在这里是可断言的，
   * 不是一句承诺——手调预设再声称搜索也能找到，是两回事。
   */
  it('搜索复现两个预设：长细比与轨道逐项对得上', () => {
    const found = searchForms(createDefaultDocument(), { kinds: ['prism'] });
    for (const [id, structureId] of [
      ['penta6', 'faces/prism5a'], ['tri10', 'vertices/prism3a'],
    ] as const) {
      const preset = PRISM_PRESETS[id];
      const c = found.candidates.find((x) => x.structure.id === structureId);
      expect(c, `搜索没有给出 ${structureId}`).toBeDefined();
      // 预设里写死的长细比就是搜索收敛到的那个值（预设取到 4 位小数）
      expect(c!.coords.shapeParam).toBeCloseTo(preset.aspect, 4);
      expect(c!.metrics.instanceCount).toBe(buildModel(createPrismDocument(id)).metrics.instanceCount);
      expect(c!.structure.pinned.phaseDeg).toBeCloseTo(preset.phaseDeg, 9);
    }
  });

  it('反查：预设文档认得回它自己那个结构', () => {
    const doc = createPrismDocument('penta6');
    const s = structureOfLayer(doc, 0, 0);
    expect(s?.id).toBe('faces/prism5a');
    // 拖到两个折叠解之间就不再是这两个结构中的任何一个，如实返回 null
    const off = {
      ...doc,
      placements: doc.placements.map((p) => ({
        ...p, layers: p.layers.map((l) => ({ ...l, phaseDeg: 11 })),
      })),
    };
    expect(structureOfLayer(off, 0, 0)).toBeNull();
  });
});

describe('坐标滑块对棱柱成立', () => {
  it('readCoords 读出 (φ, s, d) = (折叠相位, 1, 0)', () => {
    const doc = createPrismDocument('penta6');
    const coords = readCoords(doc, 0, 0)!;
    expect(coords.phaseDeg).toBeCloseTo(0, 9);
    expect(coords.sizeFactor).toBeCloseTo(1, 9);
    expect(coords.distanceFactor).toBeCloseTo(0, 9);
  });

  it('writeCoords 缩放的是顶点表，形状与轨道都不变', () => {
    const doc = createPrismDocument('penta6');
    const bigger = writeCoords(doc, 0, 0, { phaseDeg: 0, sizeFactor: 1.25, distanceFactor: 0 });
    const shape = prismShapeOf((bigger.units[0] as SkeletalModuleUnit).path as never)!;
    expect(prismCircumradiusMm(shape)).toBeCloseTo(1.25 * doc.carrier.circumradiusMm, 6);
    expect(prismAspect(shape)).toBeCloseTo(PRISM_PRESETS.penta6.aspect, 6);
    expect(copyCount(bigger)).toBe(6);
  });

  it('合法带的期望实例数把两个折叠因子都算进去了', () => {
    for (const id of ['penta6', 'tri10'] as const) {
      const doc = createPrismDocument(id);
      const c = buildCarrier('dodecahedron', doc.carrier.circumradiusMm);
      expect(expectedInstancesOfDocument(doc, c)).toBe(buildModel(doc).metrics.instanceCount);
    }
  });
});
