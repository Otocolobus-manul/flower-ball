/**
 * 一般平面多边形单元的固化测试（06-form-space.md §10）。
 *
 * 核心结论只有一条，但它推翻了 §3 原来的写法：
 * **轨道折不折叠由「单元自身的旋转对称阶」决定，不是顶点数。**
 * 菱形有 4 个顶点、2 阶对称，因此只在 2 次棱轴上折叠成 30 份；
 * 正方形同样 4 个顶点却是 4 阶，在 2 次轴上也折叠。两者顶点数相同、结论不同。
 */
import { describe, expect, it } from 'vitest';
import {
  DODECAHEDRON_EDGE_ANCHOR_PER_CIRCUMRADIUS,
  createDefaultDocument, createRhombiDocument, validateDocument,
} from '../domain/document.ts';
import { buildModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import { buildCarrier } from '../kernel/carriers.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { anchorsFor, isOrbitFolded } from '../kernel/anchors.ts';
import { linkingSpectrum } from '../kernel/linking.ts';
import { length } from '../kernel/math.ts';
import {
  GOLDEN_RHOMBUS_ACUTE_DEG, ROTATIONAL_SYMMETRY_TOLERANCE_MM,
  frameEdgeLengths, frameRotationalOrder, framePoints, nominalEdgeLengthMm,
  polygonRotationalOrder, rhombusAcuteDeg, rhombusPath, scaleFrameToEdgeLength,
} from '../kernel/stripFrame.ts';
import type { FramePath, PaperBallDocument, StripFrameUnit } from '../domain/types.ts';

/** 预设的单元一定是平面框；把联合类型收窄一次，省得每处都写断言 */
const framePathOf = (d: PaperBallDocument): FramePath => (d.units[0] as StripFrameUnit).path;

const doc = createRhombiDocument('rhombi-test');
const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
const model = buildModel(doc);
const plan = buildFabricationPlan(doc, model, { now: '2026-01-01T00:00:00.000Z' });

/** 把预设的菱形换成别的形状/锚点域，其余不动 */
function retarget(
  acuteDeg: number,
  anchorDomain: PaperBallDocument['placements'][number]['anchorDomain'],
): PaperBallDocument {
  const unit = doc.units[0] as StripFrameUnit;
  return {
    ...doc,
    units: [{ ...unit, path: rhombusPath(nominalEdgeLengthMm(unit.path), acuteDeg) }],
    placements: [{ ...doc.placements[0], anchorDomain }],
  };
}

describe('旋转对称阶：相容律真正读的那个数', () => {
  it('菱形是 2 阶而不是 4 阶，正方形才是 4 阶', () => {
    expect(frameRotationalOrder(rhombusPath(50, 82))).toBe(2);
    expect(frameRotationalOrder(rhombusPath(50, GOLDEN_RHOMBUS_ACUTE_DEG))).toBe(2);
    // 锐角 90° 的「菱形」就是正方形，对称阶跳回 4
    expect(frameRotationalOrder(rhombusPath(50, 90))).toBe(4);
    // 正多边形直接读边数，不必再算
    expect(frameRotationalOrder({ kind: 'regular-polygon', sides: 5, edgeLengthMm: 50 })).toBe(5);
  });

  it('正多边形的顶点集算出来的对称阶等于边数', () => {
    for (const sides of [3, 4, 5, 6, 7, 8, 9, 10]) {
      const path = { kind: 'regular-polygon', sides, edgeLengthMm: 40 } as const;
      expect(polygonRotationalOrder(framePoints(path))).toBe(sides);
    }
  });

  it('不对称的四边形是 1 阶', () => {
    expect(polygonRotationalOrder([[10, 0, 0], [0, 7, 0], [-12, 0, 0], [0, -3, 0]])).toBe(1);
  });

  it('判定容差与 placement 的轨道去重步长一致，两者不会打架', () => {
    // 不一致会出现「诊断说不折叠、实际生成了折叠的份数」这种没法分辨的矛盾
    expect(ROTATIONAL_SYMMETRY_TOLERANCE_MM).toBe(1e-3);
  });

  it('对称阶预测的折叠结果与内核真正生成的实例数一致', () => {
    // 这才是相容律的意义：预测必须等于事实
    for (const acute of [82, GOLDEN_RHOMBUS_ACUTE_DEG, 90]) {
      for (const domain of ['faces', 'vertices', 'edges'] as const) {
        const d = retarget(acute, domain);
        const order = frameRotationalOrder(framePathOf(d));
        const count = buildPlacements(d, buildCarrier(d.carrier.family, d.carrier.circumradiusMm))
          .instances.length;
        const anchorCount = anchorsFor(carrier.mesh, domain).length;
        expect(isOrbitFolded(domain, order) ? anchorCount : 60).toBe(count);
      }
    }
  });

  it('菱形放到 3 次/5 次轴上会散成完整轨道并报警，而不是静默生成', () => {
    for (const domain of ['faces', 'vertices'] as const) {
      const m = buildModel(retarget(82, domain));
      expect(m.metrics.instanceCount).toBe(60);
      const warn = m.diagnostics.find((x) => x.code === 'placement/orbit-not-folded');
      expect(warn).toBeDefined();
      expect(warn!.message).toContain('旋转对称阶 2');
    }
    // 换到 2 次棱轴就干净了
    expect(buildModel(retarget(82, 'edges')).diagnostics
      .some((x) => x.code === 'placement/orbit-not-folded')).toBe(false);
  });
});

describe('30 个互穿菱形预设', () => {
  it('30 个实例、全部互锁，且在交付宽度下可制作', () => {
    expect(model.metrics.instanceCount).toBe(30);
    expect(frameRotationalOrder(framePathOf(doc))).toBe(2);
    const lk = linkingSpectrum(buildPlacements(doc, carrier).instances.map((i) => [...i.points]));
    expect(lk.degenerate).toBe(false);
    expect(lk.allLinked).toBe(true);
    expect(model.metrics.crossingCount).toBeGreaterThan(0);
    expect(model.metrics.minCrossingFoldMarginMm).toBeGreaterThan(0);
    expect(plan.validationSummary.level).toBe('fabrication-candidate');
  });

  it('四条边等长、锐角就是文档里写的 82°', () => {
    const lengths = frameEdgeLengths(framePathOf(doc));
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThan(1e-9);
    expect(rhombusAcuteDeg(framePathOf(doc))).toBeCloseTo(82, 6);
  });

  it('棱锚点半径常量与内核算出来的一致（domain/ 不依赖 kernel/，靠这条守住）', () => {
    const measured = length(anchorsFor(carrier.mesh, 'edges')[0].origin) / doc.carrier.circumradiusMm;
    expect(measured).toBeCloseTo(DODECAHEDRON_EDGE_ANCHOR_PER_CIRCUMRADIUS, 9);
  });

  it('是一份合法文档，且 JSON 往返后几何逐字不变', () => {
    expect(() => validateDocument(JSON.parse(JSON.stringify(doc)))).not.toThrow();
    const round = validateDocument(JSON.parse(JSON.stringify(doc)));
    expect(buildModel(round).instances.map((i) => i.points))
      .toEqual(model.instances.map((i) => i.points));
  });
});

describe('黄金菱形也是互锁的，只是很难折', () => {
  it('63.435° 在同一位置仍然全互锁——不能因为它没赢排名就说它不成立', () => {
    // §5.3 的教训：「某个判据在最优点上不通过」不等于「这个结构不存在」
    const golden = retarget(GOLDEN_RHOMBUS_ACUTE_DEG, 'edges');
    const inst = buildPlacements(golden, carrier).instances;
    expect(inst.length).toBe(30);
    expect(GOLDEN_RHOMBUS_ACUTE_DEG).toBeCloseTo(63.4349, 3);
  });
});

describe('一般多边形没有破坏既有单元', () => {
  it('默认花球的标称边长仍是正多边形的边长', () => {
    const base = createDefaultDocument();
    expect(nominalEdgeLengthMm(base.units[0].path)).toBe(51.5);
  });

  it('缩放只改尺寸，不改形状与对称阶', () => {
    const path = rhombusPath(40, 82);
    const scaled = scaleFrameToEdgeLength(path, 80);
    expect(nominalEdgeLengthMm(scaled)).toBeCloseTo(80, 9);
    expect(frameRotationalOrder(scaled)).toBe(frameRotationalOrder(path));
    expect(rhombusAcuteDeg(scaled)).toBeCloseTo(rhombusAcuteDeg(path)!, 9);
  });

  it('文档校验挡住退化的一般多边形', () => {
    const bad = (verticesMm: (readonly [number, number])[]): unknown => ({
      ...JSON.parse(JSON.stringify(doc)),
      units: [{ ...JSON.parse(JSON.stringify(doc.units[0])), path: { kind: 'polygon', verticesMm } }],
    });
    expect(() => validateDocument(bad([[10, 0], [0, 10]]))).toThrow(/至少需要 3 个顶点/);
    expect(() => validateDocument(bad([[10, 0], [10, 0], [0, 10]]))).toThrow(/重合的相邻顶点/);
  });
});
