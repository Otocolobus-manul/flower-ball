/**
 * §13 分量融合的固化断言。
 *
 * 这个文件回答一件事：**image2 那个四面体单元不需要硬编码，它是 `vertices/p3`
 * 这个平面三角形族在一个特定参数点上自己长出来的。**
 *
 * 于是 `SKELETON_SOLIDS` 里的 `tetrahedron` 从「一个另外实现的单元族」
 * 降格成一个**校验集**：融合推导出来的分量必须与它逐项吻合
 * （顶点数、棱数、度数、棱长、回路秩、外接半径）。
 */
import { describe, expect, it } from 'vitest';
import { createDefaultDocument, createFitDocument, validateDocument } from '../domain/document.ts';
import { buildCarrier } from '../kernel/carriers.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { skeletonSpec } from '../kernel/skeleton.ts';
import {
  componentDegrees, componentEdgeLengths, cycleBasis, fuseInstances, isRewriteFailure,
  nearestCoincidence, rewriteFusedDocument,
} from '../kernel/fusion.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import { linkingNumber } from '../kernel/linking.ts';
import { buildModel } from '../kernel/build.ts';
import type { PaperBallDocument } from '../domain/types.ts';
import { distance, length } from '../kernel/math.ts';
import {
  centerlineLoops, enumerateStructures, formDocument, linkingOfLoops, sampleCenterlines,
  snapToFusion,
} from '../generator/formSearch.ts';

/**
 * FIT 在 `vertices/p3` 族里的坐标。
 * - `s = 2√2/3`：四面体面三角形的外接半径 / 母体外接半径；
 * - `d = 1/3`：面到球心的距离 / 母体外接半径（面心方向就是对顶点的三次轴）；
 * - `φ`：把三角形的三个角转到十二面体顶点上。它依赖 `vertexAnchors` 的切向约定
 *   （指向下标最小的邻点），所以只能是一个实测值，不是一个漂亮的闭式。
 *
 * **一个周期里有两个解，而且它们就是 FIT 的两种手性**：φ_L + φ_R = 120°
 * （周期本身），两者关于周期中点 60° 对称。这里取与 `createFitDocument()`
 * 同手性的那个；另一个见 `FIT_POINT_MIRROR`。手性在这个族里因此不是
 * `handedness` 那个开关，而是相位方程的两个根——这也是「结构坐标 vs 连续坐标」
 * 那条线在实际形状上的一次体现。
 */
const FIT_POINT = { phaseDeg: 37.761244, sizeFactor: (2 * Math.SQRT2) / 3, distanceFactor: 1 / 3 };
const FIT_POINT_MIRROR = { ...FIT_POINT, phaseDeg: 120 - FIT_POINT.phaseDeg };

const TRIANGLES = enumerateStructures().find((s) => s.id === 'vertices/p3')!;

type Coords = { phaseDeg: number; sizeFactor: number; distanceFactor: number };

const docAt = (coords: Coords) => formDocument(createDefaultDocument(), TRIANGLES, coords, 5);

function instancesAt(coords: Coords) {
  const base = createDefaultDocument();
  const R = base.carrier.circumradiusMm;
  const carrier = buildCarrier(base.carrier.family, R);
  return { R, carrier, instances: buildPlacements(docAt(coords), carrier).instances };
}

const carrierAt48 = () => buildCarrier('dodecahedron', createDefaultDocument().carrier.circumradiusMm);

describe('§13 融合：四面体从平面三角形族里被推导出来', () => {
  it('20 个三角形在 FIT 点上融合成 5 个四面体骨架', () => {
    const { R, instances } = instancesAt(FIT_POINT);
    expect(instances).toHaveLength(20);

    const report = fuseInstances(instances);
    // 60 条边两两重合成 30 根共用杆
    expect(report.anyFusion).toBe(true);
    expect(report.mergedSegmentCount).toBe(30);
    expect(report.components).toHaveLength(5);
    expect(report.components.every((c) => c.fusedByCoincidence)).toBe(true);

    // 容差用掉了多少：残差全部来自 formDocument 对 edgeLengthMm 的 0.1 mm 量化
    expect(report.maxResidualMm).toBeLessThan(report.toleranceMm / 3);

    const spec = skeletonSpec({
      kind: 'polyhedral-skeleton', solid: 'tetrahedron', edgeLengthMm: 1,
    });
    for (const comp of report.components) {
      // 每个分量是 4 个三角形绑在一起
      expect(comp.memberIndices).toHaveLength(4);
      // 正四面体：4 顶点、6 棱、每个顶点 3 度
      expect(comp.vertices).toHaveLength(4);
      expect(comp.segments).toHaveLength(6);
      expect(componentDegrees(comp)).toEqual([3, 3, 3, 3]);
      expect(comp.mergedSegmentCount).toBe(6);
      // 回路秩 = E − V + 1 = 3
      expect(comp.cycles).toHaveLength(3);

      // 6 条棱等长，且与硬编码骨架的「棱长 / 外接半径」一致
      const lengths = componentEdgeLengths(comp);
      const edge = lengths[0];
      expect(lengths[5] - lengths[0]).toBeLessThan(0.05);
      const circumradius = comp.vertices.reduce((m, v) => Math.max(m, length(v)), 0);
      expect(edge / circumradius).toBeCloseTo(1 / spec.circumradiusPerEdge, 3);
      // 顶点落在母体外接球上（= 十二面体的顶点）
      expect(circumradius).toBeCloseTo(R, 1);
    }

    // 5 份合起来正好用掉 20 根三次轴，一根不多一根不少
    const allVertices = report.components.flatMap((c) => c.vertices);
    expect(allVertices).toHaveLength(20);
    const distinct = allVertices.filter(
      (v, i) => !allVertices.slice(0, i).some((w) => distance(v, w) < 0.5),
    );
    expect(distinct).toHaveLength(20);
  });

  it('融合出来的 5 个分量与 createFitDocument 的 30 根杆件是同一组几何', () => {
    const { carrier, instances } = instancesAt(FIT_POINT);
    const derived = fuseInstances(instances);
    const fit = buildPlacements(createFitDocument(), carrier).instances;
    expect(fit).toHaveLength(30);

    const derivedSegments = derived.components.flatMap(
      (c) => c.segments.map(([a, b]) => [c.vertices[a], c.vertices[b]] as const),
    );
    expect(derivedSegments).toHaveLength(30);

    // 每根推导出来的杆都能在 FIT 预设里找到同一根（端点无向匹配）
    let worst = 0;
    for (const [a, b] of derivedSegments) {
      const best = Math.min(...fit.map((s) => Math.min(
        Math.max(distance(a, s.points[0]), distance(b, s.points[1])),
        Math.max(distance(a, s.points[1]), distance(b, s.points[0])),
      )));
      worst = Math.max(worst, best);
    }
    // 残差来自 formDocument 的 0.1 mm 量化与 FIT 预设的 0.5 mm 边长取整
    expect(worst).toBeLessThan(0.2);
  });

  it('镜像相位给出另一手性：同样融合成 5 个四面体，但不是同一组杆件', () => {
    const { carrier, instances } = instancesAt(FIT_POINT_MIRROR);
    const report = fuseInstances(instances);
    // 结构完全一样
    expect(report.components).toHaveLength(5);
    expect(report.mergedSegmentCount).toBe(30);
    expect(report.components.every((c) => c.segments.length === 6)).toBe(true);

    // 但杆件不与右手 FIT 重合：两族共用同样的 30 个棱中点（都在二次轴上），
    // 每根杆绕各自那根轴转了个角度，所以中点对得上、端点对不上。
    const fit = buildPlacements(createFitDocument(), carrier).instances;
    const segments = report.components.flatMap(
      (c) => c.segments.map(([a, b]) => [c.vertices[a], c.vertices[b]] as const),
    );
    const endpointMiss = Math.max(...segments.map(([a, b]) => Math.min(...fit.map((s) => Math.min(
      Math.max(distance(a, s.points[0]), distance(b, s.points[1])),
      Math.max(distance(a, s.points[1]), distance(b, s.points[0])),
    )))));
    expect(endpointMiss).toBeGreaterThan(30);
  });

  it('分量之间真的互锁：跨分量的回路基上有非零 lk', () => {
    const { instances } = instancesAt(FIT_POINT);
    const { components } = fuseInstances(instances);
    for (let i = 0; i < components.length; i++) {
      let linked = 0;
      for (let j = 0; j < components.length; j++) {
        if (i === j) continue;
        const any = components[i].cycles.some((ca) => components[j].cycles.some((cb) => {
          const { value, degenerate } = linkingNumber(ca, cb);
          return !degenerate && value !== null && value !== 0;
        }));
        if (any) linked += 1;
      }
      // 五个四面体两两互锁
      expect(linked).toBe(4);
    }
  });
});

describe('§13 融合：不发生融合时逐字退化回旧口径', () => {
  it('默认花球的 12 个五边形各自成一个分量，回路就是它自己', () => {
    const doc = createDefaultDocument();
    const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
    const instances = buildPlacements(doc, carrier).instances;
    const report = fuseInstances(instances);

    expect(report.anyFusion).toBe(false);
    expect(report.mergedSegmentCount).toBe(0);
    expect(report.components).toHaveLength(instances.length);
    for (const [i, comp] of report.components.entries()) {
      expect(comp.fusedByCoincidence).toBe(false);
      expect(comp.memberIndices).toEqual([instances[i].index]);
      // 点序与环向逐字保留：否则 lk 谱会整体变号
      expect(comp.cycles).toHaveLength(1);
      expect(comp.cycles[0]).toEqual(instances[i].points);
    }
  });

  it('FIT 预设的 30 条棱按拷贝先验地分成 5 个分量（不靠检测）', () => {
    const doc = createFitDocument();
    const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
    const report = fuseInstances(buildPlacements(doc, carrier).instances);

    expect(report.components).toHaveLength(5);
    // 骨架单元的 6 条棱本来就是一个刚体，不是「重合并出来」的
    expect(report.anyFusion).toBe(false);
    expect(report.components.every((c) => c.fusedByCoincidence)).toBe(false);
    for (const comp of report.components) {
      expect(comp.memberIndices).toHaveLength(6);
      expect(comp.vertices).toHaveLength(4);
      expect(comp.segments).toHaveLength(6);
      // 开口纸带原来在 lk 上无定义；融合之后四面体有 3 条独立回路，互锁可判
      expect(comp.cycles).toHaveLength(3);
    }
  });
});

describe('§13 融合点从「判死」变成一类合法结构', () => {
  it('判据在融合后的分量上给出 FIT 真实的杆间距，而不是 0', () => {
    const sample = sampleCenterlines(docAt(FIT_POINT), carrierAt48());

    expect(sample.instanceCount).toBe(20);
    expect(sample.componentCount).toBe(5);
    expect(sample.fusedSegmentCount).toBe(30);

    // 按老口径（分量 = 实例）这里是 0：30 根共用杆各被数了两遍。
    // 按分量算才是四面体之间真正的最小距离——Hart 给的是「棱长 / 13.544」。
    expect(sample.minGapMm).toBeCloseTo(sample.edgeLengthMm / 13.544, 1);
    expect(sample.minAtInterior).toBe(true);
    // 这个分数把 FIT 放在 vertices/p3 族的第一档（§5.3 表里该族的最好点是 0.0745），
    // 也就是说它一直是这个族里最好折的构型之一，只是内核以前看不见它
    expect(sample.gapRatio).toBeGreaterThan(0.07);
  });

  it('lk 谱：跨分量互锁可判，同分量的相接回路不算退化', () => {
    const loops = centerlineLoops(docAt(FIT_POINT), carrierAt48());
    // 5 个四面体 × 3 条基本回路
    expect(loops).toHaveLength(15);
    expect(new Set(loops.map((l) => l.componentKey)).size).toBe(5);

    const spectrum = linkingOfLoops(loops);
    // 同一个四面体的三条回路两两共用棱，中心线相接：跳过而不是判退化
    expect(spectrum.degenerate).toBe(false);
    expect(spectrum.allLinked).toBe(true);
    expect(Math.min(...spectrum.linkedCount)).toBeGreaterThanOrEqual(3);
    // 直方图只统计跨分量的对：C(15,2) − 5×C(3,2) = 105 − 15 = 90
    expect(spectrum.histogram.reduce((n, [, k]) => n + k, 0)).toBe(90);
  });

  it('文档级诊断：说清楚「结构成立、但这份文档写法不对」', () => {
    const model = buildModel(docAt(FIT_POINT));
    const fused = model.diagnostics.find((d) => d.code === 'structure/components-fused');
    expect(fused).toBeDefined();
    expect(fused!.severity).toBe('warning');
    expect(fused!.message).toContain('刚性分量');
    // formDocument 写的是 mode: 'none'，所以这里**不该**出现交织那句提醒
    expect(fused!.hint).not.toContain('不交替');

    // 关键：**不能**再报「中心线相交、任何纸带宽度都做不出来」。
    // 重合与相交都表现为距离 0，但结论相反（§13）。
    expect(model.diagnostics.some((d) => d.code === 'collision/centerlines-intersect')).toBe(false);
  });

  it('不融合的文档一条 structure/components-fused 都不报', () => {
    for (const doc of [createDefaultDocument(), createFitDocument()]) {
      const model = buildModel(doc);
      expect(model.fusion.anyFusion).toBe(false);
      expect(model.diagnostics.some((d) => d.code === 'structure/components-fused')).toBe(false);
    }
  });
});

describe('§13 UI 可达性：滑块上真的调得到融合点', () => {
  /**
   * 用**滑块能落到的整步值**手搭一份文档，而不是用 `formDocument` 的精确坐标：
   * 边长 step 0.5 → 78.5（精确值 78.383），相位 step 0.01 → 37.76，
   * 径向偏移 step 0.1、下限 −锚点半径 → −32.0（d = 1/3 在 R = 48 上正好是 −32）。
   *
   * 这条断言守的是「UI 上够得着」这件事本身：改小相位步长、放开径向偏移下限
   * 之前，这三个值里有两个是调不到的（旧下限 −30 挡住 −32，旧步长 0.5° 挡住 37.76）。
   */
  const uiReachable = (): PaperBallDocument => {
    const base = createDefaultDocument();
    const unit = base.units[0];
    if (unit.family !== 'strip-frame') throw new Error('默认文档的单元应当是 strip-frame');
    return {
      ...base,
      units: [{ ...unit, path: { kind: 'regular-polygon', sides: 3, edgeLengthMm: 78.5 } }],
      placements: [{
        ...base.placements[0],
        anchorDomain: 'vertices',
        layers: [{
          ...base.placements[0].layers[0],
          phaseDeg: 37.76,
          radialOffsetMm: -32,
          scale: 1,
        }],
      }],
    };
  };

  it('整步值仍然落在融合容差内：20 个三角形照样并成 5 个四面体', () => {
    const doc = uiReachable();
    const model = buildModel(doc);
    expect(model.metrics.instanceCount).toBe(20);
    expect(model.fusion.anyFusion).toBe(true);
    expect(model.fusion.components).toHaveLength(5);
    expect(model.fusion.mergedSegmentCount).toBe(30);
    // 整步值离精确点还有多远，以及容差还剩多少余量
    expect(model.fusion.maxResidualMm).toBeLessThan(model.fusion.toleranceMm);
    expect(model.diagnostics.some((d) => d.code === 'structure/components-fused')).toBe(true);
  });

  /**
   * 从 UI 一路调过来的文档会**继承默认花球的「交替上下」**，而融合出来的复合体
   * 上下关系由几何本身给定、没有自由度：parity 求解器解不开就放弃，位移随后把纸带
   * 推得满是 Z 字弯、闭环 frame 扭转上百度。屏幕上那一片乱**全部**来自这一个开关，
   * 与融合无关——但用户看到的只有几十条 parity 冲突加几十条 closure/twist，
   * 没有一条指向该改的地方。所以融合诊断要把这条线索接上。
   */
  it('交替上下是这类结构的死路：诊断必须指向那个开关，而不是留一堆 parity 冲突', () => {
    const alternating = buildModel(uiReachable());
    expect(alternating.parity.conflicts.length).toBeGreaterThan(100);
    expect(alternating.metrics.maxDisplacementMm).toBeGreaterThan(5);
    expect(alternating.diagnostics.filter((d) => d.code === 'closure/twist').length).toBe(20);
    const hint = alternating.diagnostics.find((d) => d.code === 'structure/components-fused')?.hint;
    expect(hint).toContain('不交替');

    // 关掉交织：这一整类归零，剩下的只有「每根共用杆两条纸带」那一个真问题
    const doc = uiReachable();
    const none = buildModel({ ...doc, weave: { ...doc.weave, mode: 'none' } });
    expect(none.parity.conflicts).toHaveLength(0);
    expect(none.metrics.maxDisplacementMm).toBe(0);
    expect(none.diagnostics.filter((d) => d.code === 'closure/twist')).toHaveLength(0);
    // 而结构本身是对的：不同四面体之间的净空与折向余量都是正的
    expect(none.metrics.minCrossingClearanceMm).toBeGreaterThan(0);
    expect(none.metrics.minCrossingFoldMarginMm).toBeGreaterThan(0);
    // 唯一剩下的错误：30 根共用杆各被画了两遍
    expect(none.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code))
      .toEqual(['collision/non-design']);
  });

  it('径向偏移的下限必须够到 d = 1/3：旧的 −30 mm 会把它挡在外面', () => {
    // 深 d 区是单元真正互穿的那一档（§13.6），d = 1/3 在 R = 48 上是 −32 mm
    const carrier = carrierAt48();
    const anchorRadiusMm = Math.hypot(...carrier.mesh.positions[0]);
    const needed = (1 / 3) * 48 - anchorRadiusMm;
    expect(needed).toBeCloseTo(-32, 6);
    expect(needed).toBeLessThan(-30);
    // 新下限 = −锚点半径（单元平面过球心），足够
    expect(needed).toBeGreaterThan(-anchorRadiusMm);
  });
});

describe('§13 回路基', () => {
  it('单个多边形的基本回路就是它自己', () => {
    const square = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] as const;
    const cycles = cycleBasis([...square], [[0, 1], [1, 2], [2, 3], [3, 0]]);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toHaveLength(4);
  });

  it('四面体图的回路秩是 3，每条基本回路是一个三角形', () => {
    const tetra = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]] as const;
    const cycles = cycleBasis([...tetra], [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]]);
    expect(cycles).toHaveLength(3);
    expect(cycles.map((c) => c.length)).toEqual([3, 3, 3]);
  });
});

describe('§13.7 写回：把融合结果变成一份不再画重的文档', () => {
  it('20 个三角形写回成 5 份四面体骨架，30 根杆各画一次', () => {
    const { instances } = instancesAt(FIT_POINT);
    const result = rewriteFusedDocument(docAt(FIT_POINT), instances);
    expect(isRewriteFailure(result)).toBe(false);
    if (isRewriteFailure(result)) return;

    expect(result.componentCount).toBe(5);
    // 60 条边 → 30 根杆：写回消掉了 30 条重复纸带
    expect(result.stripCount).toBe(30);
    expect(result.droppedStripCount).toBe(-10); // 20 个闭合框 → 30 条开口纸带
    expect(result.maxDeviationMm).toBeLessThan(0.05);
    // 轨道大小 = 群阶 / 稳定子阶 = 60 / 12 = 5。
    // 对称化是**必须**的一步而不是修饰：检测出来的顶点是聚类近似（这里差 0.02 mm），
    // 而轨道去重的签名步长是 1e-3 mm——不吸附的话稳定子那 12 个元素
    // 各给出一份略微不同的点集，一份都并不掉，轨道从 5 份炸成 60 份。
    expect(result.stabilizerOrder).toBe(12);
    expect(result.symmetrizeShiftMm).toBeGreaterThan(1e-3);
    expect(result.symmetrizeShiftMm).toBeLessThan(0.1);

    const unit = result.doc.units[0];
    expect(unit.family).toBe('skeletal-module');
    expect(unit.path.kind).toBe('skeleton-graph');
    if (unit.path.kind !== 'skeleton-graph') return;
    expect(unit.path.verticesMm).toHaveLength(4);
    expect(unit.path.edges).toHaveLength(6);
    // 写回的文档必须是一份合法文档
    expect(() => validateDocument(result.doc)).not.toThrow();

    // 写回后不再有重复纸带，融合检测因此归零
    const model = buildModel(result.doc);
    expect(model.fusion.anyFusion).toBe(false);
    expect(model.fusion.components).toHaveLength(5);
    expect(model.metrics.instanceCount).toBe(30);
    expect(model.diagnostics.some((d) => d.code === 'structure/components-fused')).toBe(false);
    // 那条 collision/non-design（30 对重叠、侵入一整个纸带宽）也没有了
    expect(model.diagnostics.some((d) => d.code === 'collision/non-design')).toBe(false);
  });

  it('写回结果与 FIT 预设是同一组杆件', () => {
    const { carrier, instances } = instancesAt(FIT_POINT);
    const result = rewriteFusedDocument(docAt(FIT_POINT), instances);
    if (isRewriteFailure(result)) throw new Error(result.error);

    const rewritten = buildPlacements(result.doc, carrier).instances;
    const fit = buildPlacements(createFitDocument(), carrier).instances;
    expect(rewritten).toHaveLength(30);
    expect(fit).toHaveLength(30);

    let worst = 0;
    for (const a of rewritten) {
      const best = Math.min(...fit.map((b) => Math.min(
        Math.max(distance(a.points[0], b.points[0]), distance(a.points[1], b.points[1])),
        Math.max(distance(a.points[0], b.points[1]), distance(a.points[1], b.points[0])),
      )));
      worst = Math.max(worst, best);
    }
    // 残差来自两边各自的量化（formDocument 0.1 mm、FIT 预设 0.5 mm 棱长取整）
    expect(worst).toBeLessThan(0.2);
  });

  it('写回的文档能走完制作链路：30 条纸带、5 种颜色', () => {
    const { instances } = instancesAt(FIT_POINT);
    const result = rewriteFusedDocument(docAt(FIT_POINT), instances);
    if (isRewriteFailure(result)) throw new Error(result.error);

    const model = buildModel(result.doc);
    const plan = buildFabricationPlan(result.doc, model, { now: '2026-01-01T00:00:00.000Z' });
    // BOM 不再翻倍：30 条纸带（写回前是 20 个框、每根杆两条纸带）
    expect(plan.billOfMaterials.reduce((n, b) => n + b.quantity, 0)).toBe(30);
    expect(new Set(model.instances.map((i) => i.colorIndex)).size).toBe(5);
    expect(plan.validationSummary.level).not.toBe('preview-only');
  });

  it('不融合的文档拒绝写回，而不是硬造一个单元出来', () => {
    const doc = createDefaultDocument();
    const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
    const result = rewriteFusedDocument(doc, buildPlacements(doc, carrier).instances);
    expect(isRewriteFailure(result)).toBe(true);
    if (!isRewriteFailure(result)) return;
    expect(result.error).toContain('不需要写回');
  });

  /**
   * 写回依赖一个几何事实：分量在对称群下构成**一条**轨道。
   * 它对 FIT 成立，但不是所有融合结果都成立——所以写回是「建完再验」的，
   * 而不是假设。这条用例把验证本身钉住：把群换成平凡群之后，
   * 「取一份复制一圈」只会得到 1 份，验证必须发现并拒绝。
   */
  it('分量不构成一条轨道时拒绝写回，并说出原因', () => {
    const { instances } = instancesAt(FIT_POINT);
    const doc = docAt(FIT_POINT);
    const crippled: PaperBallDocument = {
      ...doc,
      placements: doc.placements.map((p) => ({ ...p, symmetry: 'identity' as const })),
    };
    const result = rewriteFusedDocument(crippled, instances);
    expect(isRewriteFailure(result)).toBe(true);
    if (!isRewriteFailure(result)) return;
    expect(result.error).toContain('轨道');
  });
});

describe('§13.8 吸附：把坐标往重合方向拉，找出融合点', () => {
  const STRUCTURE = enumerateStructures({ frames: ['regular'] })
    .find((s) => s.id === 'vertices/p3')!;

  it('目标函数在精确 FIT 点上确实趋于 0', () => {
    const { instances } = instancesAt(FIT_POINT);
    expect(nearestCoincidence(instances).residualRatio).toBeLessThan(1e-3);
  });

  /**
   * 这一条守的是一个**曾经把目标函数在目标处毁掉**的写法。
   *
   * `nearestCoincidence` 要跳过「同一个刚体内部」的段对。第一版拿
   * `fuseInstances` 检测出来的分量去跳——结果走到融合点时那些段刚好被合并进
   * 同一个分量，于是被跳过，函数转而报「下一近的那一对」：
   * 实测在精确 FIT 点上从 5e-4 跳到 0.437，景观在最低点长出一根尖刺。
   * 现在只跳先验的拷贝分组，函数在整个域上连续。
   */
  it('景观在 FIT 点附近是个干净的谷，最低点没有尖刺', () => {
    const R = createDefaultDocument().carrier.circumradiusMm;
    const carrier = buildCarrier('dodecahedron', R);
    const at = (dPhase: number): number => {
      const doc = formDocument(createDefaultDocument(), STRUCTURE, {
        ...FIT_POINT, phaseDeg: FIT_POINT.phaseDeg + dPhase,
      }, 5, [0]);
      return nearestCoincidence(buildPlacements(doc, carrier).instances).residualRatio;
    };
    const bottom = at(0);
    // 两侧单调上升，谷底最低——不是"谷底突然冒出一个大值"
    for (const d of [1, 2, 4, 8]) {
      expect(at(d)).toBeGreaterThan(bottom);
      expect(at(-d)).toBeGreaterThan(bottom);
      expect(at(d)).toBeGreaterThan(at(d / 2));
      expect(at(-d)).toBeGreaterThan(at(-d / 2));
    }
  });

  it('从附近的起点能吸到 FIT：20 个三角形并成 5 个分量、30 根共用杆', () => {
    const base = createDefaultDocument();
    for (const start of [
      { phaseDeg: 35, sizeFactor: 0.92, distanceFactor: 0.36 },
      { phaseDeg: 42, sizeFactor: 0.97, distanceFactor: 0.30 },
    ]) {
      const snapped = snapToFusion(base, STRUCTURE, start);
      expect(snapped, JSON.stringify(start)).not.toBeNull();
      expect(snapped!.componentCount).toBe(5);
      expect(snapped!.mergedSegmentCount).toBe(30);
      // 相位收得很紧；s 与 d 只需落进融合容差内，不必精确等于理想值
      expect(snapped!.coords.phaseDeg).toBeCloseTo(FIT_POINT.phaseDeg, 0);
    }
  });

  /**
   * 吸附与写回是配套的两步：吸附把坐标拉进**融合容差**内（残差 ~1e-3 段长），
   * 写回的 `symmetrizeComponent` 再把顶点吸到精确对称上。
   * 单独任何一步都不够——吸附给不出精确对称的顶点，
   * 写回则要求段已经落在容差内才认得出是同一根杆。
   */
  it('吸附之后能直接写回成 5 份四面体骨架', () => {
    const base = createDefaultDocument();
    const carrier = buildCarrier('dodecahedron', base.carrier.circumradiusMm);
    const snapped = snapToFusion(base, STRUCTURE, {
      phaseDeg: 35, sizeFactor: 0.92, distanceFactor: 0.36,
    });
    expect(snapped).not.toBeNull();

    const doc = formDocument(base, STRUCTURE, snapped!.coords, 5.5);
    const result = rewriteFusedDocument(doc, buildPlacements(doc, carrier).instances);
    expect(isRewriteFailure(result)).toBe(false);
    if (isRewriteFailure(result)) return;
    expect(result.componentCount).toBe(5);
    expect(result.stripCount).toBe(30);
    expect(result.stabilizerOrder).toBe(12);

    const model = buildModel(result.doc);
    expect(model.metrics.instanceCount).toBe(30);
    expect(model.fusion.anyFusion).toBe(false);
  });

  it('起点太远时返回 null，而不是硬吸到一个不相干的点', () => {
    const base = createDefaultDocument();
    // 局部下降：这个起点不在 FIT 的吸引域里
    expect(snapToFusion(base, STRUCTURE, {
      phaseDeg: 45, sizeFactor: 1.05, distanceFactor: 0.20,
    })).toBeNull();
  });

  /**
   * 域里不止 FIT 一个融合点。从交付的「20 三角形」代表点出发，
   * 下降会走到另一处：20 个三角形并成**一个**连通分量（而不是 5 个四面体）。
   * 记在这里是为了说明吸附找到的是「离起点最近的那个融合点」，
   * 不是「那个融合点」——它是局部算子，没有全局性可言。
   */
  it('不同起点吸到不同的融合点', () => {
    const base = createDefaultDocument();
    const other = snapToFusion(base, STRUCTURE, {
      phaseDeg: 20, sizeFactor: 0.63, distanceFactor: 0.93,
    });
    expect(other).not.toBeNull();
    expect(other!.mergedSegmentCount).toBe(30);
    expect(other!.componentCount).not.toBe(5);
  });
});
