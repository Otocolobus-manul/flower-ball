/**
 * 其余柏拉图棱骨架的固化测试（06-form-space.md §10 第 3 条）。
 *
 * 结论比预期的窄：**「把现成多面体的棱直接拿来当单元」在十二面体群下只对四面体成立。**
 * 立方体与八面体的 5 份拷贝之间棱两两**相交**（距离恰好 0，不是「净空差一点」），
 * 二十面体只有 1 份且互不相交（是骨架球，不是交织结构）。
 * 要拿到 Lang 目录里其余的成员，需要的是「一条一般位置的棱在群作用下的轨道」（§10 第 4 条），
 * 而不是再多加几个现成多面体。
 */
import { describe, expect, it } from 'vitest';
import { createFitDocument, validateDocument } from '../domain/document.ts';
import { SKELETON_SOLIDS } from '../domain/types.ts';
import { buildModel } from '../kernel/build.ts';
import { nominalEdgeLengthMm } from '../kernel/stripFrame.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import {
  skeletonEdgeCount, skeletonEdgePerCircumradius, skeletonSpec,
} from '../kernel/skeleton.ts';
import type { PaperBallDocument, SkeletalModuleUnit, SkeletonSolid } from '../domain/types.ts';

const R = 48;

/** 顶点落在母体外接球上的那一档尺寸，其余沿用 FIT 预设 */
function docFor(solid: SkeletonSolid, widthMm = 8): PaperBallDocument {
  const base = createFitDocument(`skeleton-${solid}`);
  const unit = base.units[0] as SkeletalModuleUnit;
  return {
    ...base,
    carrier: { family: 'dodecahedron', circumradiusMm: R },
    units: [{
      ...unit,
      path: {
        kind: 'polyhedral-skeleton',
        solid,
        edgeLengthMm: Math.round(R * skeletonEdgePerCircumradius(solid) * 2) / 2,
      },
      strip: { ...unit.strip, widthMm },
    }],
  };
}

const copyCount = (doc: PaperBallDocument): number =>
  new Set(buildModel(doc).instances.map((i) => i.groupIndex)).size;

describe('骨架规格由顶点坐标算出来，不硬编码', () => {
  it('四种骨架的顶点数、棱数、顶点度数与外接半径比', () => {
    const table = SKELETON_SOLIDS.map((solid) => {
      const spec = skeletonSpec({ kind: 'polyhedral-skeleton', solid, edgeLengthMm: 1 });
      return [solid, spec.vertices.length, spec.edges.length, spec.vertexDegree,
        Number(((spec.vertexEdgeAngleRad * 180) / Math.PI).toFixed(3))];
    });
    expect(table).toEqual([
      ['tetrahedron', 4, 6, 3, 60],
      ['cube', 8, 12, 3, 90],
      ['octahedron', 6, 12, 4, 60],
      ['icosahedron', 12, 30, 5, 60],
    ]);
    expect(SKELETON_SOLIDS.map(skeletonEdgeCount)).toEqual([6, 12, 12, 30]);
  });

  it('四面体的外接半径比仍是 √3/(2√2)：换成通用推导没有改动 FIT', () => {
    const spec = skeletonSpec({ kind: 'polyhedral-skeleton', solid: 'tetrahedron', edgeLengthMm: 1 });
    expect(spec.circumradiusPerEdge).toBeCloseTo(Math.sqrt(3) / (2 * Math.SQRT2), 12);
    expect(skeletonEdgePerCircumradius('tetrahedron')).toBeCloseTo(1.632993, 6);
    // 棱表顺序也没变：FIT 的模板与装配步骤依赖它
    expect(spec.edges).toEqual([[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]]);
  });

  it('文档校验对着同一份清单检查，别的骨架被拒绝', () => {
    for (const solid of SKELETON_SOLIDS) {
      expect(() => validateDocument(JSON.parse(JSON.stringify(docFor(solid))))).not.toThrow();
    }
    const bad = JSON.parse(JSON.stringify(docFor('cube')));
    bad.units[0].path.solid = 'dodecahedron';
    expect(() => validateDocument(bad)).toThrow(/未支持的骨架/);
  });
});

describe('轨道：十二面体群下每种骨架有几份', () => {
  it('四面体 5 份、立方体 5 份、八面体 5 份、二十面体 1 份', () => {
    // 前三个的稳定子都是 12 阶的四面体旋转子群（60/12 = 5）；
    // 二十面体与母体同群，稳定子就是整个群，只剩 1 份。
    expect(SKELETON_SOLIDS.map((s) => copyCount(docFor(s)))).toEqual([5, 5, 5, 1]);
    // 纸带条数 = 拷贝数 × 棱数
    expect(SKELETON_SOLIDS.map((s) => buildModel(docFor(s)).metrics.instanceCount))
      .toEqual([30, 60, 60, 30]);
  });
});

describe('只有四面体是交织结构', () => {
  it('立方体与八面体的不同拷贝棱**相交**：任何纸带宽度都做不出来', () => {
    for (const solid of ['cube', 'octahedron'] as const) {
      const model = buildModel(docFor(solid, 1));
      const diag = model.diagnostics.find((d) => d.code === 'collision/centerlines-intersect');
      expect(diag?.severity).toBe('error');
      // 不是「差一点」：真的有交叉的两条中心线距离为 0
      expect(Math.min(...model.crossings.filter((c) => c.a !== c.b).map((c) => c.distanceMm)))
        .toBeLessThan(1e-9);
      expect(model.geometryLevel).toBe('preview-only');
    }
  });

  it('四面体（FIT）不在此列，杆间距正是 Hart 记的棱长/13.5', () => {
    const model = buildModel(docFor('tetrahedron'));
    expect(model.diagnostics.some((d) => d.code === 'collision/centerlines-intersect')).toBe(false);
    const gap = Math.min(...model.crossings.map((c) => c.distanceMm));
    const edge = nominalEdgeLengthMm((docFor('tetrahedron').units[0] as SkeletalModuleUnit).path);
    expect(edge / gap).toBeCloseTo(13.54, 1);
  });

  it('二十面体只有 1 份且互不相交：它是骨架球，不是交织结构', () => {
    const model = buildModel(docFor('icosahedron'));
    expect(model.metrics.crossingCount).toBe(0);
    expect(model.diagnostics.some((d) => d.code === 'weave/no-crossings')).toBe(true);
  });
});

describe('顶点节点：折片配方只覆盖三条棱的情形', () => {
  it('八面体（4 条）与二十面体（5 条）会说出「配方是按 3 条写的」', () => {
    for (const solid of ['octahedron', 'icosahedron'] as const) {
      const doc = docFor(solid);
      const plan = buildFabricationPlan(doc, buildModel(doc), { now: '2026-01-01T00:00:00.000Z' });
      const spec = skeletonSpec({ kind: 'polyhedral-skeleton', solid, edgeLengthMm: 1 });
      expect(plan.diagnostics.some(
        (d) => d.message.includes(`顶点上有 ${spec.vertexDegree} 条纸带`),
      )).toBe(true);
    }
  });

  it('四面体与立方体都是 3 条，不触发这条警告', () => {
    for (const solid of ['tetrahedron', 'cube'] as const) {
      const doc = docFor(solid);
      const plan = buildFabricationPlan(doc, buildModel(doc), { now: '2026-01-01T00:00:00.000Z' });
      expect(plan.diagnostics.some((d) => d.message.includes('条纸带汇聚'))).toBe(false);
    }
  });
});
