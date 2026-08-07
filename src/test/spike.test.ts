/**
 * 星形与尖角多边形的固化测试（06-form-space.md §10 第 1、2 条）。
 *
 * 这两条是同一个问题的两个答案：**平面上的「星」有两种画法，只有一种折得出来。**
 * - {p/q} 星形多边形自交，交点处两条纸带的标称分离量恰好是 0 → 只能停在预览；
 * - 尖角多边形（顶点交替落在内外两个半径上的简单闭合框）不自交 → 能折，
 *   而且在 5 mm 纸带下比默认花球还能做小球。
 */
import { describe, expect, it } from 'vitest';
import { createDefaultDocument, createSpikedDocument, validateDocument } from '../domain/document.ts';
import { buildModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import { buildCarrier } from '../kernel/carriers.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { anchorsFor, isOrbitFolded } from '../kernel/anchors.ts';
import { linkingSpectrum } from '../kernel/linking.ts';
import {
  frameEdgeLengths, framePlanarSelfIntersections, framePoints, frameRotationalOrder,
  interiorAngleRad, nominalEdgeLengthMm, polygonRotationalOrder, scaleFrameToEdgeLength,
  spikedPolygonParams, spikedPolygonPath, starPolygonParams, starPolygonPath,
  straightNotchSpikeRatio,
} from '../kernel/stripFrame.ts';
import { buildStripLayout } from '../fabrication/stripTemplate.ts';
import { cross, dot, normalize, sub, type Vec3 } from '../kernel/math.ts';
import type { FramePath, PaperBallDocument, StripFrameUnit } from '../domain/types.ts';

const framePathOf = (d: PaperBallDocument): FramePath => (d.units[0] as StripFrameUnit).path;

/** 把默认花球的单元换成给定路径，其余不动 */
function withPath(path: FramePath, anchorDomain: PaperBallDocument['placements'][number]['anchorDomain']): PaperBallDocument {
  const base = createDefaultDocument();
  const unit = base.units[0] as StripFrameUnit;
  return {
    ...base,
    units: [{ ...unit, path }],
    placements: [{ ...base.placements[0], anchorDomain }],
  };
}

/** 模板上每条折线的倾向：正表示折线随纸带前进方向前倾 */
function creaseLeans(doc: PaperBallDocument): number[] {
  const plan = buildFabricationPlan(doc, buildModel(doc), { now: '2026-01-01T00:00:00.000Z' });
  return plan.pieces[0].paths
    .filter((p) => p.role.startsWith('crease-') && p.points.length === 2)
    // 中心 V 折线是水平的（两端 y 相同），拐角折线才是斜的
    .filter((p) => Math.abs(p.points[0][1] - p.points[1][1]) > 1e-9)
    .map((p) => Math.sign(p.points[1][0] - p.points[0][0]));
}

describe('§10 第 1 条 {p/q} 星形：对称阶算得对，但它在平面上折不出来', () => {
  it('五角星是 5 阶旋转对称，而不是顶点序列移位假定的 1 阶', () => {
    // 旧写法假定「旋转 2π/k ⟺ 循环移位 n/k」，五角星的移位量是 3 不是 1，
    // 于是被判成 1 阶——而轨道去重照样折叠成 12 份，诊断与事实对不上
    expect(frameRotationalOrder(starPolygonPath(5, 2, 50))).toBe(5);
    expect(polygonRotationalOrder(framePoints(starPolygonPath(7, 3, 50)))).toBe(7);
    expect(polygonRotationalOrder(framePoints(starPolygonPath(8, 3, 50)))).toBe(8);
  });

  it('对称阶预测的折叠份数与内核真正生成的实例数一致', () => {
    for (const [p, q] of [[5, 2], [7, 2], [8, 3]] as const) {
      const doc = withPath(starPolygonPath(p, q, 40), 'faces');
      const order = frameRotationalOrder(framePathOf(doc));
      const anchorCount = anchorsFor(
        buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm).mesh, 'faces',
      ).length;
      const count = buildPlacements(
        doc, buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm),
      ).instances.length;
      expect(isOrbitFolded('faces', order) ? anchorCount : 60).toBe(count);
    }
  });

  it('顶点数与边长都是纸上的量：{5/2} 有 5 条等长的弦', () => {
    const path = starPolygonPath(5, 2, 50);
    expect(path.verticesMm).toHaveLength(5);
    const lengths = frameEdgeLengths(path);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThan(1e-9);
    expect(nominalEdgeLengthMm(path)).toBeCloseTo(50, 9);
    expect(starPolygonParams(path)).toEqual({ sides: 5, step: 2 });
  });

  it('gcd(p,q) > 1 的复合星形被拒绝，并指向「同族多层」这个既有做法', () => {
    // {6/2} 是两个三角形叠起来的，不是一条闭合路径。内核早就支持一族多层，
    // 给它一个新路径类型只会多出一种表达同一件事的写法
    expect(() => starPolygonPath(6, 2, 40)).toThrow(/复合星形/);
    expect(() => starPolygonPath(10, 4, 40)).toThrow(/复合星形/);
  });

  it('自交处标称分离量是 0：这是硬否决，不是「净空差一点」', () => {
    const path = starPolygonPath(5, 2, 50);
    expect(framePlanarSelfIntersections(path)).toBe(5);
    const model = buildModel(withPath(path, 'faces'));
    const diag = model.diagnostics.find((d) => d.code === 'unit/self-intersecting');
    expect(diag?.severity).toBe('error');
    expect(diag?.message).toContain('自交 5 处');
    expect(model.geometryLevel).toBe('preview-only');
  });

  it('正多边形、菱形、尖角多边形都不自交（否决只落在真正自交的那一类上）', () => {
    expect(framePlanarSelfIntersections({ kind: 'regular-polygon', sides: 5, edgeLengthMm: 50 })).toBe(0);
    expect(framePlanarSelfIntersections(spikedPolygonPath(3, 40, 3.5))).toBe(0);
    expect(buildModel(createDefaultDocument()).diagnostics
      .some((d) => d.code === 'unit/self-intersecting')).toBe(false);
  });
});

describe('§10 第 2 条 尖角多边形：能折的那种星', () => {
  it('2k 条边等长、旋转对称阶是尖角数 k 而不是顶点数 2k', () => {
    for (const k of [3, 4, 5, 6]) {
      const path = spikedPolygonPath(k, 40, 2.2);
      expect(path.verticesMm).toHaveLength(2 * k);
      const lengths = frameEdgeLengths(path);
      expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThan(1e-9);
      expect(nominalEdgeLengthMm(path)).toBeCloseTo(40, 9);
      expect(frameRotationalOrder(path)).toBe(k);
    }
  });

  it('尖角比跨过 1/cos(π/k) 时凹角才真的凹进去', () => {
    const k = 3;
    const threshold = straightNotchSpikeRatio(k);
    expect(threshold).toBeCloseTo(2, 9); // 1/cos60°
    // 凹角是顶点 1（尖角在偶数位）；内角超过 180° 时 interiorAngleRad 会折回，
    // 所以直接看它是不是在多边形内部：叉积的符号相对尖角处取反
    const notchIsReflex = (ratio: number): boolean => {
      const pts = framePoints(spikedPolygonPath(k, 40, ratio));
      const turnAt = (i: number): number => {
        const n = pts.length;
        const a = pts[(i - 1 + n) % n];
        const b = pts[i];
        const c = pts[(i + 1) % n];
        return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      };
      return Math.sign(turnAt(1)) !== Math.sign(turnAt(0));
    };
    expect(notchIsReflex(threshold - 0.2)).toBe(false);
    expect(notchIsReflex(threshold + 0.2)).toBe(true);
    // 拉直的那一点上三点共线：内角正好是 180°
    expect((interiorAngleRad(framePoints(spikedPolygonPath(k, 40, threshold)), 1) * 180) / Math.PI)
      .toBeCloseTo(180, 6);
  });

  it('参数往返：缩放只改尺寸，不改尖角数与尖角比', () => {
    const path = spikedPolygonPath(5, 30, 1.75);
    expect(spikedPolygonParams(path)).toEqual({ points: 5, spikeRatio: 1.75 });
    const scaled = scaleFrameToEdgeLength(path, 60);
    expect(nominalEdgeLengthMm(scaled)).toBeCloseTo(60, 9);
    expect(spikedPolygonParams(scaled)!.spikeRatio).toBeCloseTo(1.75, 9);
    expect(frameRotationalOrder(scaled)).toBe(5);
    // 别的形状不会被误认成尖角多边形
    expect(spikedPolygonParams(starPolygonPath(8, 3, 40))).toBeNull();
    expect(spikedPolygonParams({ kind: 'regular-polygon', sides: 6, edgeLengthMm: 40 })).toBeNull();
  });

  it('凹角把折线的倾向翻过来：正多边形交替倾斜，尖角多边形同向倾斜', () => {
    // 平折每次把纸带翻面 ⇒ 折线倾向交替；凹角本身又反一次号 ⇒ 两者相乘是常号。
    // 沿用旧的无符号折角会把凹角折成凸的，折出来是另一个形状。
    const regular = creaseLeans(createDefaultDocument());
    expect(regular).toHaveLength(5);
    expect(new Set(regular).size).toBe(2);

    const spiked = creaseLeans(createSpikedDocument('spiked-lean'));
    expect(spiked).toHaveLength(6);
    expect(new Set(spiked).size).toBe(1);
  });
});

describe('20 个尖角三角形预设', () => {
  const doc = createSpikedDocument('spiked-test');
  const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
  const model = buildModel(doc);
  const plan = buildFabricationPlan(doc, model, { now: '2026-01-01T00:00:00.000Z' });

  it('落在 3 次顶点轴上折叠成 20 份，且每个都与 3 个邻居互锁', () => {
    expect(spikedPolygonParams(framePathOf(doc))).toEqual({ points: 3, spikeRatio: 2.4 });
    expect(frameRotationalOrder(framePathOf(doc))).toBe(3);
    expect(model.metrics.instanceCount).toBe(20);
    const lk = linkingSpectrum(buildPlacements(doc, carrier).instances.map((i) => [...i.points]));
    expect(lk.degenerate).toBe(false);
    expect(lk.allLinked).toBe(true);
    expect(Math.min(...lk.linkedCount)).toBe(3);
  });

  it('在交付宽度下可制作，且每条纸带正好一片模板', () => {
    expect(model.metrics.crossingCount).toBeGreaterThan(0);
    expect(model.metrics.minCrossingFoldMarginMm).toBeGreaterThan(0);
    expect(plan.validationSummary.level).toBe('fabrication-candidate');
    expect(plan.pieces).toHaveLength(1);
  });

  it('比默认花球更能做小球——这是 §5.3 那张表上没有的一档', () => {
    // 同样 5 mm 的纸带下限，成品半径谁能做得更小。ballRadius 是中心线到球心的
    // 最大距离，母体半径 R 只是参数化基准，直接比 R 会把两种形状比错。
    const ballRadius = (d: PaperBallDocument): number => Math.max(
      ...buildPlacements(d, buildCarrier(d.carrier.family, d.carrier.circumradiusMm))
        .instances.flatMap((i) => i.points.map((p) => Math.hypot(p[0], p[1], p[2]))),
    );
    const maxWidth = (make: (w: number) => PaperBallDocument): number => {
      const blocking = new Set(['vfold/outward-infeasible', 'collision/non-design', 'closure/twist']);
      const ok = (w: number): boolean => !buildModel(make(w)).diagnostics
        .some((x) => x.severity === 'error' && blocking.has(x.code));
      let lo = 0.5;
      let hi = 20;
      for (let i = 0; i < 9; i++) {
        const mid = (lo + hi) / 2;
        if (ok(mid)) lo = mid; else hi = mid;
      }
      return lo;
    };
    const widen = (d: PaperBallDocument) => (w: number): PaperBallDocument => ({
      ...d,
      units: [{ ...(d.units[0] as StripFrameUnit), strip: { ...d.units[0].strip, widthMm: w } }],
    });
    const base = createDefaultDocument();
    const spikedMin = (ballRadius(doc) * 5) / maxWidth(widen(doc));
    const defaultMin = (ballRadius(base) * 5) / maxWidth(widen(base));
    expect(spikedMin).toBeLessThan(defaultMin);
    expect(spikedMin).toBeLessThan(40);
  });

  it('是一份合法文档，且 JSON 往返后几何逐字不变', () => {
    expect(() => validateDocument(JSON.parse(JSON.stringify(doc)))).not.toThrow();
    const round = validateDocument(JSON.parse(JSON.stringify(doc)));
    expect(buildModel(round).instances.map((i) => i.points))
      .toEqual(model.instances.map((i) => i.points));
  });
});

describe('尖角比落在「凹角拉直」上：报「这个拐角不存在」，而不是一个天文数字', () => {
  /**
   * UI 上的尖角比滑块下限是 1，所以手调**能**落到 `1/cos(π/k)` 上
   * （k = 3 时正好是 2.00，还是滑块步长 0.05 的整数倍——很容易撞上）。
   * 那里凹角的折角精确为 0，而模板的跨度判据是 `(w/2)/tan(γ)`：
   * 除以零，实测打印出 16191503888298770.0 mm。
   *
   * 那个数字说的不是「差多少」，是「除以零」。真正的事实是这个多边形
   * 少了 k 个拐角——2k 个顶点里有 k 个只是浮在边上的共线点。
   */
  const straight = straightNotchSpikeRatio(3);

  it('拉直比上的尖角三角形，三个凹角的折角精确为 0', () => {
    const pts = framePoints(spikedPolygonPath(3, 60, straight));
    const n = pts.length;
    const turns = pts.map((_, i) => {
      const a = normalize(sub(pts[(i + 1) % n], pts[i]));
      const b = normalize(sub(pts[(i + 2) % n], pts[(i + 1) % n]));
      return Math.atan2(dot(cross(a, b), [0, 0, 1] as Vec3), dot(a, b));
    });
    const flat = turns.filter((t) => Math.abs(t) < 1e-9);
    expect(flat).toHaveLength(3);
  });

  it('模板报的是「折角几乎是直的」，消息里没有天文数字', () => {
    const layout = buildStripLayout({
      segmentLengthsMm: Array.from({ length: 6 }, () => 60),
      // 凹角为 0、尖角为 2π/3：拉直比上的尖角三角形
      turnAnglesRad: [0, (2 * Math.PI) / 3, 0, (2 * Math.PI) / 3, 0, (2 * Math.PI) / 3],
      vFoldAngleRad: Math.PI,
      widthMm: 5,
      glueTabMm: 15,
      foldAllowanceMm: 0,
      spliceTabMm: 15,
      maxPieceLengthMm: 277,
    });
    expect(layout.errors).toHaveLength(1);
    expect(layout.errors[0]).toContain('几乎是直的');
    expect(layout.errors[0]).toContain('三点共线');
    // 关键：不再出现 (w/2)/tan(0) 那个数。任何超过 10 位的数字都是它。
    expect(layout.errors[0]).not.toMatch(/\d{10,}/);
  });

  it('正常的尖角比照常给出「需要多少 mm」那条消息', () => {
    // 尖角比 2.4（交付预设用的值）：凹角 −11°，跨度大但有限
    const layout = buildStripLayout({
      segmentLengthsMm: Array.from({ length: 6 }, () => 20),
      turnAnglesRad: [-0.1918, 2.2862, -0.1918, 2.2862, -0.1918, 2.2862],
      vFoldAngleRad: Math.PI,
      widthMm: 5,
      glueTabMm: 15,
      foldAllowanceMm: 0,
      spliceTabMm: 15,
      maxPieceLengthMm: 277,
    });
    expect(layout.errors[0]).toContain('折线在纸带内相交');
    expect(layout.errors[0]).not.toContain('几乎是直的');
    expect(layout.errors[0]).not.toMatch(/\d{10,}/);
  });
});
