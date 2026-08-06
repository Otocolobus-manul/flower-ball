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
import { createDefaultDocument, createFitDocument } from '../domain/document.ts';
import { buildCarrier } from '../kernel/carriers.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { skeletonSpec } from '../kernel/skeleton.ts';
import {
  componentDegrees, componentEdgeLengths, cycleBasis, fuseInstances,
} from '../kernel/fusion.ts';
import { linkingNumber } from '../kernel/linking.ts';
import { buildModel } from '../kernel/build.ts';
import type { PaperBallDocument } from '../domain/types.ts';
import { distance, length } from '../kernel/math.ts';
import {
  centerlineLoops, enumerateStructures, formDocument, linkingOfLoops, sampleCenterlines,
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
