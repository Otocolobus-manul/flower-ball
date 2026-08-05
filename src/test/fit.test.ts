/**
 * Five Intersecting Tetrahedra 的性质测试。
 *
 * 这些量有外部对照：不同四面体的棱之间最小距离 = 棱长 / 13.544
 * （与串珠版 FIT 作者独立算出的 1:13.5441 一致，见
 * docs/03-research-and-implementations.md §1.1b），因此可以当金标准用。
 */
import { describe, expect, it } from 'vitest';
import { createFitDocument, documentFromJson, documentToJson } from '../domain/document.ts';
import { buildModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import { skeletonSpec } from '../kernel/skeleton.ts';
import { nominalEdgeLengthMm } from '../kernel/stripFrame.ts';
import { closestPointsBetweenSegments, distance, dot, normalize, DEG } from '../kernel/math.ts';
import { interpenetratingCrossings } from './interpenetration.ts';

const doc = createFitDocument();
const model = buildModel(doc);
const plan = buildFabricationPlan(doc, model, { now: '2026-01-01T00:00:00.000Z' });
const edgeLengthMm = nominalEdgeLengthMm(doc.units[0].path);

describe('FIT 骨架与轨道', () => {
  it('十二面体旋转群下的轨道是 5 个四面体、30 条棱', () => {
    expect(model.instances).toHaveLength(30);
    const groups = new Set(model.instances.map((i) => i.groupIndex));
    expect(groups.size).toBe(5);
    for (const g of groups) {
      expect(model.instances.filter((i) => i.groupIndex === g)).toHaveLength(6);
    }
  });

  it('每个四面体是闭合骨架：6 条棱、4 个顶点、每个顶点 3 条棱', () => {
    const struts = model.instances.filter((i) => i.groupIndex === 0);
    const key = (p: readonly number[]): string => p.map((c) => c.toFixed(3)).join(',');
    const byVertex = new Map<string, number>();
    for (const s of struts) {
      expect(s.closed).toBe(false);
      expect(s.points).toHaveLength(2);
      for (const p of s.points) byVertex.set(key(p), (byVertex.get(key(p)) ?? 0) + 1);
    }
    expect(byVertex.size).toBe(4);
    for (const n of byVertex.values()) expect(n).toBe(3);
  });

  it('顶点落在母体顶点上，棱长 = 外接半径 × 2√2/√3', () => {
    const spec = skeletonSpec(doc.units[0].path as never);
    const r = spec.vertices.map((v) => Math.hypot(...v));
    for (const x of r) expect(x).toBeCloseTo(edgeLengthMm * Math.sqrt(3) / (2 * Math.SQRT2), 9);
    // 默认预设按母体半径反算棱长，二者应当一致（取 0.5 mm 量化）
    expect(r[0]).toBeCloseTo(doc.carrier.circumradiusMm, 0);
  });

  it('不同四面体的棱之间最小距离 = 棱长 / 13.544（文献对照值）', () => {
    let min = Infinity;
    for (let i = 0; i < model.instances.length; i++) {
      for (let j = i + 1; j < model.instances.length; j++) {
        const a = model.instances[i];
        const b = model.instances[j];
        if (a.groupIndex === b.groupIndex) continue;
        const c = closestPointsBetweenSegments(a.points[0], a.points[1], b.points[0], b.points[1]);
        min = Math.min(min, c.distance);
      }
    }
    expect(edgeLengthMm / min).toBeCloseTo(13.544, 2);
  });
});

describe('FIT 的交织与折向', () => {
  it('每条棱有 4 处交叉，交叉角 66.1°', () => {
    expect(model.crossings).toHaveLength(60);
    const per = new Array<number>(model.instances.length).fill(0);
    for (const c of model.crossings) { per[c.a] += 1; per[c.b] += 1; }
    for (const n of per) expect(n).toBe(4);
    for (const c of model.crossings) expect(c.angleRad / DEG).toBeCloseTo(66.1, 1);
  });

  it('山脊统一朝外、整根杆没有翻转，位移为 0', () => {
    expect(model.fold.flipCount).toBe(0);
    for (const outline of model.outlines) {
      for (const st of outline.stations) {
        expect(dot(st.bisector, normalize(st.center))).toBeLessThan(0);
      }
    }
    expect(model.metrics.maxDisplacementMm).toBe(0);
  });

  it('标称几何本身就让开：折向余量为正，且交叉处没有互穿', () => {
    expect(model.metrics.minCrossingFoldMarginMm).toBeGreaterThan(0);
    expect(model.metrics.minNonDesignClearanceMm).toBeGreaterThan(0);
    expect(interpenetratingCrossings(model)).toBe(0);
  });

  it('纸带加宽到超过棱长/7 就让不开，并报 error', () => {
    const wide = buildModel({
      ...doc,
      units: [{ ...doc.units[0], strip: { ...doc.units[0].strip, widthMm: edgeLengthMm / 6 } }],
    });
    expect(wide.metrics.minCrossingFoldMarginMm).toBeLessThan(0);
    expect(wide.diagnostics.some((d) => d.code === 'vfold/outward-infeasible')).toBe(true);
  });
});

describe('FIT 的制作方案', () => {
  it('30 条直纸带：长度 = 棱长 + 两个折片，只有两条端头折线', () => {
    const total = plan.billOfMaterials.reduce((n, b) => n + b.quantity, 0);
    expect(total).toBe(30);
    const tab = (doc.units[0] as { joint: { tabLengthMm: number } }).joint.tabLengthMm;
    for (const b of plan.billOfMaterials) {
      expect(b.stripLengthMm).toBeCloseTo(edgeLengthMm + 2 * tab, 6);
      expect(b.creaseCount).toBe(2);
    }
  });

  it('端头折线是 60°：γ = (180° − 顶点棱夹角) / 2', () => {
    const piece = plan.pieces[0];
    const width = piece.widthMm;
    const creases = piece.paths.filter(
      (p) => p.role === 'crease-mountain' && Math.abs(p.points[1][1] - p.points[0][1]) > 1e-9,
    );
    expect(creases).toHaveLength(2);
    for (const c of creases) {
      const dx = c.points[1][0] - c.points[0][0];
      const dy = c.points[1][1] - c.points[0][1];
      expect(Math.abs(Math.atan2(dy, dx) / DEG)).toBeCloseTo(60, 1);
      expect(Math.abs(dy)).toBeCloseTo(width, 6);
    }
  });

  it('模板画出折片锁合区，并且没有胶粘区', () => {
    const roles = new Set(plan.pieces.flatMap((p) => p.paths.map((x) => x.role)));
    expect(roles.has('lock-area')).toBe(true);
    expect(roles.has('glue-area')).toBe(false);
  });

  it('装配步骤按四面体分组：摆位 + 顶点互锁', () => {
    const byAction = plan.assemblySteps.reduce<Record<string, number>>((acc, s) => {
      acc[s.action] = (acc[s.action] ?? 0) + 1;
      return acc;
    }, {});
    expect(byAction.prepare).toBe(1);
    expect(byAction.lock).toBe(5);
    expect((byAction.place ?? 0) + (byAction.thread ?? 0)).toBe(5);
    expect(byAction.glue).toBeUndefined();
    for (const step of plan.assemblySteps.filter((s) => s.action === 'lock')) {
      expect(step.involvedInstanceIds).toHaveLength(6);
    }
  });

  it('节点配方的未验证部分被显式写出来，等级不超过 fabrication-candidate', () => {
    expect(plan.validationSummary.level).toBe('fabrication-candidate');
    expect(plan.diagnostics.some((d) => d.message.includes('折片'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.message.includes('没有做力学模型'))).toBe(true);
  });

  it('文档可无损 JSON round-trip', () => {
    const again = documentFromJson(documentToJson(doc));
    expect(again).toEqual(doc);
    expect(buildModel(again).instances).toHaveLength(30);
  });
});

describe('carrier 锚点的约束', () => {
  it('相位或径向偏移不为 0 时拒绝文档（会破坏与母体的对齐）', () => {
    const shifted = {
      ...doc,
      placements: [{
        ...doc.placements[0],
        layers: [{ ...doc.placements[0].layers[0], radialOffsetMm: 3 }],
      }],
    };
    expect(() => documentFromJson(JSON.stringify(shifted))).toThrow();
  });
});

describe('骨架单元不进入有界生成器', () => {
  it('明确报错而不是乱采样', async () => {
    const { generateCandidates } = await import('../generator/bounded.ts');
    expect(() => generateCandidates(doc, { rootSeed: 'x', budget: 1 })).toThrow(/strip-frame/);
  });
});

describe('棱长与顶点距离', () => {
  it('同一四面体相邻棱共享端点', () => {
    const struts = model.instances.filter((i) => i.groupIndex === 1);
    let shared = 0;
    for (let i = 0; i < struts.length; i++) {
      for (let j = i + 1; j < struts.length; j++) {
        const ends = [
          distance(struts[i].points[0], struts[j].points[0]),
          distance(struts[i].points[0], struts[j].points[1]),
          distance(struts[i].points[1], struts[j].points[0]),
          distance(struts[i].points[1], struts[j].points[1]),
        ];
        if (Math.min(...ends) < 1e-6) shared += 1;
      }
    }
    // K4：15 个棱对中有 12 对相邻（每个顶点 3 对 × 4 个顶点）
    expect(shared).toBe(12);
  });
});
