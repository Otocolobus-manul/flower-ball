/** 有界生成器的可复现性与硬约束（02-algorithms.md §8、§12.1） */
import { describe, expect, it } from 'vitest';
import { createDefaultDocument } from '../domain/document.ts';
import { generateCandidates } from '../generator/bounded.ts';
import { buildModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import { hashSeed, makeRng } from '../domain/rng.ts';

const base = createDefaultDocument();

describe('稳定 PRNG', () => {
  it('同一 seed 得到同一序列', () => {
    const a = makeRng('x', 1, 'stage');
    const b = makeRng('x', 1, 'stage');
    for (let i = 0; i < 8; i++) expect(a.next()).toBe(b.next());
  });

  it('不同 stage 得到不同序列', () => {
    expect(hashSeed('x', 1, 'a')).not.toBe(hashSeed('x', 1, 'b'));
  });
});

describe('候选生成', () => {
  const candidates = generateCandidates(base, { rootSeed: 'test-seed', budget: 8 });

  it('同一 seed、同一版本产生相同参数结果', () => {
    const again = generateCandidates(base, { rootSeed: 'test-seed', budget: 8 });
    expect(again.map((c) => JSON.stringify({
      units: c.document.units,
      layers: c.document.placements[0].layers,
      accepted: c.accepted,
    }))).toEqual(candidates.map((c) => JSON.stringify({
      units: c.document.units,
      layers: c.document.placements[0].layers,
      accepted: c.accepted,
    })));
  });

  it('候选之间互不依赖：单独生成第 k 个与批量生成一致', () => {
    const partial = generateCandidates(base, { rootSeed: 'test-seed', budget: 3 });
    expect(partial.map((c) => c.document.units[0].path))
      .toEqual(candidates.slice(0, 3).map((c) => c.document.units[0].path));
  });

  it('每个候选都记录来源、seed 与修复日志', () => {
    for (const c of candidates) {
      expect(c.document.provenance?.generator).toBe('bounded-v1');
      expect(c.document.provenance?.rootSeed).toBe('test-seed');
      expect(c.document.provenance?.candidateIndex).toBe(c.index);
      expect(c.document.provenance?.repairs).toEqual(c.repairs);
      expect(c.document.seed).toBe(`test-seed#${c.index}`);
    }
  });

  it('至少产出一个通过硬约束的候选，被淘汰的都有原因', () => {
    expect(candidates.some((c) => c.accepted)).toBe(true);
    for (const c of candidates) {
      if (!c.accepted) expect(c.rejectionReason && c.rejectionReason.length > 0).toBe(true);
    }
  });

  it('硬约束覆盖整条链路：被接受的候选在几何与制作两侧都无错误', () => {
    for (const c of candidates.filter((x) => x.accepted)) {
      const model = buildModel(c.document);
      expect(model.geometryLevel).toBe('geometry-checked');
      const plan = buildFabricationPlan(c.document, model, { now: 'x' });
      expect(plan.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    }
  });

  it('被淘汰的候选至少在某一侧存在错误', () => {
    for (const c of candidates.filter((x) => !x.accepted)) {
      const model = buildModel(c.document);
      const plan = buildFabricationPlan(c.document, model, { now: 'x' });
      expect(plan.diagnostics.some((d) => d.severity === 'error')).toBe(true);
    }
  });

  it('通过的候选可无损进入制作链路', () => {
    for (const c of candidates.filter((x) => x.accepted)) {
      const model = buildModel(c.document);
      const plan = buildFabricationPlan(c.document, model, { now: 'x' });
      expect(plan.billOfMaterials.length).toBeGreaterThan(0);
      expect(plan.assemblySteps.length).toBeGreaterThan(1);
      expect(plan.validationSummary.level).toBe('fabrication-candidate');
    }
  });

  it('生成任务可取消', () => {
    let calls = 0;
    const cancelled = generateCandidates(base, {
      rootSeed: 'test-seed',
      budget: 8,
      shouldCancel: () => (calls++ >= 2),
    });
    expect(cancelled.length).toBeLessThan(8);
  });
});
