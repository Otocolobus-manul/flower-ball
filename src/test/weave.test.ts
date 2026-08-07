/** 交织 parity 求解与位移的性质测试（02-algorithms.md §6、§12.1） */
import { describe, expect, it } from 'vitest';
import {
  buildAlternatingConstraints, solveParity, type ParityConstraint,
} from '../kernel/parity.ts';
import type { Crossing } from '../kernel/crossings.ts';
import type { WeaveProgram } from '../domain/types.ts';
import { createDefaultDocument } from '../domain/document.ts';
import { buildModel, type DerivedModel } from '../kernel/build.ts';
import { dot, normalize } from '../kernel/math.ts';
import { interpenetratingCrossings } from './interpenetration.ts';

/** 测试用的闭合路径描述（buildAlternatingConstraints 只关心下标与是否闭合） */
const closedPaths = (n: number): { instanceIndex: number; closed: boolean }[] =>
  Array.from({ length: n }, (_, i) => ({ instanceIndex: i, closed: true }));

const WEAVE: WeaveProgram = {
  mode: 'alternating',
  safetyGapMm: 0.4,
  crossingToleranceMm: 12,
  minCrossingAngleDeg: 12,
  endpointGuardMm: 1.5,
  overrides: [],
};

function fakeCrossing(key: string, a: number, b: number, sa: number, sb: number): Crossing {
  return {
    key, a, b, aSeg: 0, bSeg: 0, sa, sb,
    pa: [0, 0, 0], pb: [0, 0, 0], distanceMm: 1, angleRad: Math.PI / 2,
    normal: [0, 0, 1], signedSeparationMm: 0,
  };
}

describe('parity solver', () => {
  it('对任意树形约束必可解', () => {
    const crossings = [
      fakeCrossing('c0', 0, 1, 0, 0),
      fakeCrossing('c1', 0, 2, 10, 0),
      fakeCrossing('c2', 0, 3, 20, 0),
    ];
    const constraints: ParityConstraint[] = [
      { i: 0, j: 1, parity: 1, source: 't' },
      { i: 1, j: 2, parity: 1, source: 't' },
    ];
    const solution = solveParity(crossings, constraints, WEAVE);
    expect(solution.conflicts).toHaveLength(0);
    expect(solution.aOverB[0]).not.toBe(solution.aOverB[1]);
    expect(solution.aOverB[1]).not.toBe(solution.aOverB[2]);
  });

  it('矛盾环必须被报告并返回冲突链，而不是悄悄改结果', () => {
    const crossings = [
      fakeCrossing('c0', 0, 1, 0, 0),
      fakeCrossing('c1', 0, 2, 10, 0),
      fakeCrossing('c2', 0, 3, 20, 0),
    ];
    const constraints: ParityConstraint[] = [
      { i: 0, j: 1, parity: 1, source: 'loop' },
      { i: 1, j: 2, parity: 1, source: 'loop' },
      { i: 2, j: 0, parity: 1, source: 'loop' },
    ];
    const solution = solveParity(crossings, constraints, WEAVE);
    expect(solution.conflicts.length).toBeGreaterThan(0);
    expect(solution.conflicts[0].chain.length).toBeGreaterThanOrEqual(2);
    expect(solution.conflicts[0].chain).toContain('c0');
  });

  it('闭环上奇数个交叉一定无法严格交替', () => {
    const crossings = [
      fakeCrossing('c0', 0, 1, 0, 0),
      fakeCrossing('c1', 0, 2, 10, 5),
      fakeCrossing('c2', 0, 3, 20, 5),
    ];
    const constraints = buildAlternatingConstraints(crossings, closedPaths(4));
    const solution = solveParity(crossings, constraints, WEAVE);
    expect(solution.conflicts.length).toBeGreaterThan(0);
  });

  it('用户覆盖被当作硬约束固定', () => {
    const crossings = [fakeCrossing('c0', 0, 1, 0, 0), fakeCrossing('c1', 0, 1, 10, 10)];
    const constraints = buildAlternatingConstraints(crossings, closedPaths(2));
    const solution = solveParity(crossings, constraints, {
      ...WEAVE,
      overrides: [{ crossingKey: 'c0', aOverB: true }],
    });
    expect(solution.conflicts).toHaveLength(0);
    expect(solution.aOverB[0]).toBe(true);
    expect(solution.aOverB[1]).toBe(false);
  });

  it('互相矛盾的两个覆盖会被报告', () => {
    const crossings = [fakeCrossing('c0', 0, 1, 0, 0), fakeCrossing('c1', 0, 1, 10, 10)];
    const constraints = buildAlternatingConstraints(crossings, closedPaths(2));
    const solution = solveParity(crossings, constraints, {
      ...WEAVE,
      overrides: [
        { crossingKey: 'c0', aOverB: true },
        { crossingKey: 'c1', aOverB: true },
      ],
    });
    expect(solution.conflicts.length).toBeGreaterThan(0);
  });
});

function stationNear(model: DerivedModel, instanceIndex: number, s: number) {
  return model.outlines[instanceIndex].stations
    .reduce((best, x) => (Math.abs(x.s - s) < Math.abs(best.s - s) ? x : best));
}

describe('默认 golden path 的交织', () => {
  const doc = createDefaultDocument();
  const model = buildModel(doc);

  it('每个闭环上的交叉数为偶数且交替可解', () => {
    const perInstance = new Array<number>(model.instances.length).fill(0);
    for (const c of model.crossings) {
      perInstance[c.a] += 1;
      perInstance[c.b] += 1;
    }
    for (const n of perInstance) expect(n % 2).toBe(0);
    expect(model.parity.conflicts).toHaveLength(0);
  });

  it('沿每条路径的上下关系严格交替', () => {
    const perInstance = new Map<number, { s: number; over: boolean }[]>();
    model.crossings.forEach((c, i) => {
      const aOver = model.parity.aOverB[i];
      if (!perInstance.has(c.a)) perInstance.set(c.a, []);
      if (!perInstance.has(c.b)) perInstance.set(c.b, []);
      perInstance.get(c.a)!.push({ s: c.sa, over: aOver });
      perInstance.get(c.b)!.push({ s: c.sb, over: !aOver });
    });
    for (const list of perInstance.values()) {
      list.sort((x, y) => x.s - y.s);
      for (let i = 0; i < list.length; i++) {
        expect(list[i].over).not.toBe(list[(i + 1) % list.length].over);
      }
    }
  });

  it('交叉处两条纸带不互相穿插', () => {
    expect(interpenetratingCrossings(model)).toBe(0);
  });

  it('V 折让交叉更容易让开：同样几何下摊平（φ=180°）需要更大的分离量', () => {
    const flat = buildModel({
      ...doc,
      units: [{
        ...doc.units[0],
        strip: { ...doc.units[0].strip, vFold: { ...doc.units[0].strip.vFold, angleDeg: 180 } },
      }],
    });
    expect(flat.metrics.maxCrossingSeparationMm)
      .toBeGreaterThan(model.metrics.maxCrossingSeparationMm);
    expect(flat.metrics.minCrossingFoldMarginMm)
      .toBeLessThan(model.metrics.minCrossingFoldMarginMm);
  });

  it('交叉挤到让不开时「山脊朝外」是 error，预览只能靠位移撑开', () => {
    // 山脊朝外时所需间距随宽度线性增长：同样的骨架把纸带加宽到 9 mm 就让不开了
    const tight = buildModel({
      ...doc,
      units: [{
        ...doc.units[0],
        strip: { ...doc.units[0].strip, widthMm: 9 },
      }],
    });
    expect(tight.metrics.minCrossingFoldMarginMm).toBeLessThan(0);
    const codes = tight.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
    expect(codes).toContain('vfold/outward-infeasible');
    expect(tight.geometryLevel).toBe('preview-only');
    // 预览之所以看不出穿插，是因为交织位移把中心线撑开了——而位移不进模板，
    // 所以这个设计按模板做出来必然互穿，诊断必须是 error 而不是「看着没事」。
    expect(tight.metrics.maxDisplacementMm).toBeGreaterThan(0);
    expect(interpenetratingCrossings(tight)).toBe(0);
  });

  it('默认折向是「山脊统一朝外」：全长不翻转，两翼一律朝球心', () => {
    expect(doc.units[0].strip.vFold.orientation).toBe('outward');
    expect(model.fold.flipCount).toBe(0);
    for (const fold of model.fold.byInstance.values()) {
      expect(fold.flipsAtMm).toHaveLength(0);
      // 拐角是反折，不进 crimp 表；不翻转 ⇒ 这条纸带一个 crimp 都没有
      expect(fold.crimpPoints).toHaveLength(0);
    }
    // bisector 指向两翼一侧；山脊朝外即 bisector 朝球心
    for (const outline of model.outlines) {
      for (const st of outline.stations) {
        const radial = normalize(st.center);
        expect(dot(st.bisector, radial)).toBeLessThan(0);
      }
    }
  });

  it('标称几何本身就让开：每处交叉的折向余量为正', () => {
    expect(model.metrics.minCrossingFoldMarginMm).toBeGreaterThan(0);
    expect(model.metrics.maxDisplacementMm).toBe(0);
  });

  it('per-crossing 折向下每处交叉两侧都朝远离对方的一侧折开', () => {
    const crimped = buildModel({
      ...doc,
      units: [{
        ...doc.units[0],
        strip: { ...doc.units[0].strip, vFold: { ...doc.units[0].strip.vFold, orientation: 'per-crossing' } },
      }],
    });
    expect(crimped.fold.flipCount).toBeGreaterThan(0);
    crimped.crossings.forEach((c, index) => {
      const aOver = crimped.parity.aOverB[index];
      // c.normal 始终由下方指向上方，aOverB 决定哪一条在上
      const n = c.normal;
      const bisA = stationNear(crimped, c.a, c.sa).bisector;
      const bisB = stationNear(crimped, c.b, c.sb).bisector;
      const upper = aOver ? bisA : bisB;
      const lower = aOver ? bisB : bisA;
      expect(dot(upper, n)).toBeGreaterThan(0);
      expect(dot(lower, n)).toBeLessThan(0);
    });
  });

  it('mode=none 时不生成交替约束，也就没有冲突', () => {
    const plain = buildModel({ ...doc, weave: { ...doc.weave, mode: 'none' } });
    expect(plain.parity.conflicts).toHaveLength(0);
    expect(plain.weave.maxDisplacementMm).toBeGreaterThanOrEqual(0);
  });
});
