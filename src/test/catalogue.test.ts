/**
 * `docs/07-parameter-catalogue.md` 的固化断言。
 *
 * 那份文档的每一行都声称「这组参数真的能长出一个形状，实测指标是这些」。
 * 声称不值钱，所以每一个数在这里复核一遍：改动内核让下面的断言变红，
 * 就意味着某个形状的实测指标变了，文档必须同步更新。
 *
 * 与 `golden.test.ts` 的分工：金标准守的是**一份具体文档编译出来的实物尺寸**
 * （BOM、页数、步骤数），这里守的是**形状空间里的坐标与判据**
 * （φ / s / d、间距比、lk、分量数）——前者防的是尺寸被悄悄改掉，
 * 后者防的是「文档说这组参数能成立」变成一句谎话。
 */
import { describe, expect, it } from 'vitest';
import {
  createCompoundDocument, createDefaultDocument, createFitDocument, createPrismDocument,
  createRhombiDocument, createSpikedDocument, createStackedDocument,
} from '../domain/document.ts';
import { buildCarrier } from '../kernel/carriers.ts';
import { buildModel } from '../kernel/build.ts';
import { anchorsFor, type AnchorDomain } from '../kernel/anchors.ts';
import { buildUnitGeometry } from '../kernel/stripFrame.ts';
import { formatLinkingSpectrum } from '../kernel/linking.ts';
import {
  centerlineLoops, enumerateStructures, formDocument, linkingOfLoops, sampleCenterlines,
} from '../generator/formSearch.ts';
import type { PaperBallDocument } from '../domain/types.ts';

/** §1 的换算表：锚点半径 / R。UI 上「径向偏移 = d·R − 锚点半径」全靠它 */
const ANCHOR_RADIUS_RATIO: Record<Exclude<AnchorDomain, 'carrier'>, number> = {
  faces: 0.794654,
  vertices: 1,
  edges: 0.934172,
};

describe('§1 锚点半径换算表', () => {
  it('三个常数与十二面体的内切 / 外接 / 中半径一致', () => {
    const carrier = buildCarrier('dodecahedron', 1);
    for (const [domain, ratio] of Object.entries(ANCHOR_RADIUS_RATIO)) {
      const anchors = anchorsFor(carrier.mesh, domain as AnchorDomain);
      const first = Math.hypot(...anchors[0].origin);
      expect(first).toBeCloseTo(ratio, 6);
      // 同一个域里所有锚点等距（否则「锚点半径」这个说法就不成立）。
      // 比的是第一个锚点而不是文档里那个六位常数——后者是**四舍五入过的**，
      // 拿它当九位精度的基准只会测出自己的截断误差。
      for (const a of anchors) expect(Math.hypot(...a.origin)).toBeCloseTo(first, 9);
    }
    expect(anchorsFor(carrier.mesh, 'carrier')[0].origin).toEqual([0, 0, 0]);
  });

  it('锚点个数就是那三类对称轴的条数', () => {
    const carrier = buildCarrier('dodecahedron', 1);
    expect(anchorsFor(carrier.mesh, 'faces')).toHaveLength(12);
    expect(anchorsFor(carrier.mesh, 'vertices')).toHaveLength(20);
    expect(anchorsFor(carrier.mesh, 'edges')).toHaveLength(30);
  });
});

/** 一条目录行的实测量，与文档 §2 / §3 的字段一一对应 */
interface CatalogueRow {
  readonly coords: readonly { phaseDeg: number; s: number; d: number; edgeLengthMm: number }[];
  readonly instances: number;
  readonly components: number;
  readonly crossings: number;
  readonly minGapMm: number;
  readonly gapRatio: number;
  readonly minAtInterior: boolean;
  readonly foldMarginMm: number;
  readonly linking: string;
  readonly allLinked: boolean;
  readonly errorCodes: readonly string[];
}

function measure(doc: PaperBallDocument): CatalogueRow {
  const R = doc.carrier.circumradiusMm;
  const carrier = buildCarrier(doc.carrier.family, R);
  const model = buildModel(doc);
  const sample = sampleCenterlines(doc, carrier);
  const spectrum = linkingOfLoops(centerlineLoops(doc, carrier));

  const coords: CatalogueRow['coords'] = doc.placements.flatMap((p) => {
    const anchorR = p.anchorDomain === 'carrier'
      ? 0
      : ANCHOR_RADIUS_RATIO[p.anchorDomain] * R;
    return p.layers.map((l) => {
      const geo = buildUnitGeometry(doc.units.find((u) => u.id === l.unitId)!);
      return {
        phaseDeg: l.phaseDeg,
        s: (geo.circumradiusMm * l.scale) / R,
        d: (l.radialOffsetMm + anchorR) / R,
        edgeLengthMm: geo.edgeLengthMm,
      };
    });
  });

  return {
    coords,
    instances: model.metrics.instanceCount,
    components: model.fusion.components.length,
    crossings: model.metrics.crossingCount,
    minGapMm: sample.minGapMm,
    gapRatio: sample.gapRatio,
    minAtInterior: sample.minAtInterior,
    foldMarginMm: model.metrics.minCrossingFoldMarginMm,
    linking: formatLinkingSpectrum(spectrum),
    allLinked: spectrum.allLinked,
    errorCodes: model.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code),
  };
}

describe('§3 逐个形状：文档里的每一个数', () => {
  it('3.1 默认花球：12 个正五边形', () => {
    const r = measure(createDefaultDocument());
    expect(r.coords).toHaveLength(1);
    expect(r.coords[0].phaseDeg).toBe(0);
    expect(r.coords[0].s).toBeCloseTo(0.9127, 4);
    expect(r.coords[0].d).toBeCloseTo(0.7947, 4);
    expect(r.coords[0].edgeLengthMm).toBeCloseTo(51.5, 1);
    expect([r.instances, r.components, r.crossings]).toEqual([12, 12, 60]);
    expect(r.minGapMm).toBeCloseTo(3.86, 2);
    expect(r.gapRatio).toBeCloseTo(0.0750, 4);
    expect(r.minAtInterior).toBe(true);
    expect(r.foldMarginMm).toBeCloseTo(0.50, 2);
    expect(r.linking).toBe('-1:30,0:36');
    expect(r.allLinked).toBe(true);
    expect(r.errorCodes).toEqual([]);
  });

  it('3.2 五个互穿四面体（FIT）', () => {
    const doc = createFitDocument();
    const r = measure(doc);
    // carrier 锚点下相位与径向偏移必须为 0（§1 的那条注）
    expect(r.coords[0].phaseDeg).toBe(0);
    expect(r.coords[0].d).toBe(0);
    // 棱长 = R × 2√2/√3，取到 0.5 mm
    expect(r.coords[0].edgeLengthMm).toBeCloseTo(78.5, 1);
    expect(48 * (2 * Math.SQRT2) / Math.sqrt(3)).toBeCloseTo(78.3837, 3);
    expect([r.instances, r.components, r.crossings]).toEqual([30, 5, 60]);
    expect(r.minGapMm).toBeCloseTo(5.80, 2);
    expect(r.gapRatio).toBeCloseTo(0.0738, 4);
    expect(r.foldMarginMm).toBeCloseTo(1.93, 2);
    // 融合之前这里根本没有回路（30 条纸带全是开口的），lk 无从谈起
    expect(r.linking).toBe('-1:19,0:55,1:16');
    expect(r.allLinked).toBe(true);
    expect(r.errorCodes).toEqual([]);
    // §3.2 的那条警告：交织必须是「不交替」
    expect(doc.weave.mode).toBe('none');
    expect(doc.weave.crossingToleranceMm).toBe(6);
  });

  it('3.3 二十个尖角三角形：目前最好折的一档', () => {
    const r = measure(createSpikedDocument());
    expect(r.coords[0].phaseDeg).toBe(20);
    expect(r.coords[0].s).toBeCloseTo(0.8000, 4);
    expect(r.coords[0].d).toBeCloseTo(0.9750, 4);
    expect([r.instances, r.components, r.crossings]).toEqual([20, 20, 90]);
    expect(r.gapRatio).toBeCloseTo(0.1502, 4);
    expect(r.foldMarginMm).toBeCloseTo(1.79, 2);
    expect(r.linking).toBe('0:160,1:30');
    expect(r.allLinked).toBe(true);
    expect(r.errorCodes).toEqual([]);
    // 「第二名的两倍」这句话得站得住
    expect(r.gapRatio).toBeGreaterThan(2 * measure(createDefaultDocument()).gapRatio * 0.99);
  });

  it('3.4 三十个互穿菱形', () => {
    const r = measure(createRhombiDocument());
    expect(r.coords[0].phaseDeg).toBe(15);
    expect(r.coords[0].s).toBeCloseTo(1.3207, 4);
    expect(r.coords[0].d).toBeCloseTo(1.1000, 4);
    expect([r.instances, r.components, r.crossings]).toEqual([30, 30, 480]);
    expect(r.gapRatio).toBeCloseTo(0.0421, 4);
    expect(r.foldMarginMm).toBeCloseTo(0.75, 2);
    expect(r.linking).toBe('-1:30,0:315,1:90');
    expect(r.errorCodes).toEqual([]);
  });

  it('3.5 五边形 + 三角形组合（两族）', () => {
    const doc = createCompoundDocument();
    const r = measure(doc);
    expect(doc.carrier.circumradiusMm).toBe(80);
    expect(r.coords).toHaveLength(2);
    expect(r.coords.map((c) => c.phaseDeg)).toEqual([0, 110]);
    expect(r.coords[0].d).toBeCloseTo(0.7947, 4);
    expect(r.coords[1].d).toBeCloseTo(1.1000, 4);
    expect([r.instances, r.components, r.crossings]).toEqual([32, 32, 330]);
    expect(r.gapRatio).toBeCloseTo(0.0470, 4);
    expect(r.foldMarginMm).toBeCloseTo(0.67, 2);
    expect(r.errorCodes).toEqual([]);
    // 跨族 60 对回路 lk ≠ 0（每个五边形锁 5 个三角形、每个三角形锁 3 个五边形：
    // 12×5 = 20×3 = 60，正好是十二面体的面-顶点关联数）。
    // 注意别把它和 §2 那张表里的全局直方图混为一谈——后者的 `-1:120` 还含族内的对。
    expect(buildModel(doc).metrics.crossFamilyLinkedPairs).toBe(60);
    expect(r.linking).toBe('-1:120,0:376');
  });

  it('3.6 二十摞三角形（每摞三层）', () => {
    const r = measure(createStackedDocument());
    expect(r.coords).toHaveLength(3);
    expect(r.coords.map((c) => c.phaseDeg)).toEqual([90, 100, 110]);
    expect(r.coords.map((c) => +c.d.toFixed(2))).toEqual([0.73, 0.93, 1.13]);
    expect([r.instances, r.components, r.crossings]).toEqual([60, 60, 270]);
    expect(r.gapRatio).toBeCloseTo(0.0500, 4);
    expect(r.linking).toBe('-1:90,0:1680');
    expect(r.errorCodes).toEqual([]);
    // 60 个实例 = 60 个分量：同心层之间没有任何共用杆，也就没有交错
    expect(r.components).toBe(r.instances);
  });

  it('3.7 20 三角形融合成 5 四面体', () => {
    const structure = enumerateStructures().find((s) => s.id === 'vertices/p3')!;
    const doc = formDocument(createDefaultDocument(), structure, {
      phaseDeg: 37.761244, sizeFactor: (2 * Math.SQRT2) / 3, distanceFactor: 1 / 3,
    }, 5.5);
    const r = measure(doc);
    expect(r.coords[0].s).toBeCloseTo(0.9430, 4);
    expect(r.coords[0].d).toBeCloseTo(0.3333, 4);
    expect(r.coords[0].edgeLengthMm).toBeCloseTo(78.4, 1);
    // 文档 §3.7 的换算式：边长 = 2·s·R·sin(π/3)
    expect(2 * ((2 * Math.SQRT2) / 3) * 48 * Math.sin(Math.PI / 3)).toBeCloseTo(78.3837, 3);
    expect([r.instances, r.components]).toEqual([20, 5]);
    expect(r.minGapMm).toBeCloseTo(5.79, 2);
    expect(r.gapRatio).toBeCloseTo(0.0738, 4);
    expect(r.foldMarginMm).toBeCloseTo(0.33, 2);
    expect(r.allLinked).toBe(true);
    // 已知缺口：每根共用杆两条纸带，侵入量正好是一整个纸带宽
    expect(r.errorCodes).toEqual(['collision/non-design']);
    expect(buildModel(doc).clearance.violations
      .filter((v) => v.kind === 'non-design-overlap')
      .reduce((m, v) => Math.min(m, v.clearanceMm), 0)).toBeCloseTo(-5.5, 2);
  });

  it('3.8 六个互穿五棱柱', () => {
    const r = measure(createPrismDocument('penta6'));
    expect(r.coords).toHaveLength(1);
    // §4 的折叠相位，不是可调值；d = 0 是中平面过球心
    expect(r.coords[0].phaseDeg).toBe(0);
    expect(r.coords[0].s).toBeCloseTo(1.0, 6);
    // 只能比到 5 位：`measure` 用的是 §1 那张表里**四舍五入到 6 位**的锚点半径比，
    // 而文档里存的是全精度的那个数。差的正是截断误差，不是几何偏差
    // （`prism.test.ts` 用内核算出来的锚点半径比到 9 位）。
    expect(r.coords[0].d).toBeCloseTo(0, 5);
    // 一般骨架的「标称边长」取最长的一条：盖边 68.61 > 侧杆 27.85
    expect(r.coords[0].edgeLengthMm).toBeCloseTo(68.61, 2);
    expect([r.instances, r.components, r.crossings]).toEqual([90, 6, 120]);
    expect(r.minGapMm).toBeCloseTo(3.80, 2);
    expect(r.gapRatio).toBeCloseTo(0.0554, 4);
    expect(r.minAtInterior).toBe(true);
    expect(r.foldMarginMm).toBeCloseTo(0.86, 2);
    expect(r.linking).toBe('-2:3,-1:97,0:341,1:94,2:5');
    expect(r.allLinked).toBe(true);
    expect(r.errorCodes).toEqual([]);
  });

  it('3.9 十个互穿三棱柱', () => {
    const r = measure(createPrismDocument('tri10'));
    expect(r.coords[0].phaseDeg).toBe(30);
    expect(r.coords[0].s).toBeCloseTo(1.0, 6);
    expect(r.coords[0].d).toBeCloseTo(0, 9);
    expect(r.coords[0].edgeLengthMm).toBeCloseTo(95.92, 2);
    expect([r.instances, r.components, r.crossings]).toEqual([90, 10, 480]);
    expect(r.minGapMm).toBeCloseTo(4.46, 2);
    expect(r.gapRatio).toBeCloseTo(0.0465, 4);
    expect(r.minAtInterior).toBe(true);
    expect(r.foldMarginMm).toBeCloseTo(0.97, 2);
    expect(r.linking).toBe('-1:137,0:498,1:85');
    expect(r.allLinked).toBe(true);
    expect(r.errorCodes).toEqual([]);
  });

  it('3.2 与 3.7 是同一个形状：间距比一致，只是写法不同', () => {
    const structure = enumerateStructures().find((s) => s.id === 'vertices/p3')!;
    const fused = measure(formDocument(createDefaultDocument(), structure, {
      phaseDeg: 37.761244, sizeFactor: (2 * Math.SQRT2) / 3, distanceFactor: 1 / 3,
    }, 5.5));
    const preset = measure(createFitDocument());
    expect(fused.components).toBe(preset.components);
    expect(fused.gapRatio).toBeCloseTo(preset.gapRatio, 3);
  });
});

describe('§4 判读须知', () => {
  it('第 2 条：目录里每一个形状最紧的一处都落在段内部', () => {
    for (const doc of [
      createDefaultDocument(), createSpikedDocument(), createRhombiDocument(),
      createCompoundDocument(), createStackedDocument(), createFitDocument(),
      createPrismDocument('penta6'), createPrismDocument('tri10'),
    ]) {
      const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
      expect(sampleCenterlines(doc, carrier).minAtInterior).toBe(true);
    }
  });

  it('第 4 条：多回路分量的 lk 直方图依赖回路基，allLinked 不依赖', () => {
    const structure = enumerateStructures().find((s) => s.id === 'vertices/p3')!;
    const fused = measure(formDocument(createDefaultDocument(), structure, {
      phaseDeg: 37.761244, sizeFactor: (2 * Math.SQRT2) / 3, distanceFactor: 1 / 3,
    }, 5.5));
    const preset = measure(createFitDocument());
    // 同一个形状，直方图不同——一对从 0 挪到了 −1
    expect(fused.linking).toBe('-1:18,0:56,1:16');
    expect(preset.linking).toBe('-1:19,0:55,1:16');
    expect(fused.linking).not.toBe(preset.linking);
    // 而这两个量是一致的，读表要以它们为准
    expect(fused.allLinked).toBe(preset.allLinked);
    expect(fused.components).toBe(preset.components);
  });

  it('第 1 条：除默认花球外，alternating 都会留下 parity 冲突', () => {
    // 默认花球是唯一一个交替上下仍然无冲突的
    expect(createDefaultDocument().weave.mode).toBe('alternating');
    expect(buildModel(createDefaultDocument()).parity.conflicts).toHaveLength(0);
    // 其余预设都显式关掉了它
    for (const doc of [
      createFitDocument(), createRhombiDocument(), createSpikedDocument(),
      createCompoundDocument(), createStackedDocument(),
    ]) {
      expect(doc.weave.mode).toBe('none');
    }
    // 强行打开：FIT 上无解
    const forced = createFitDocument();
    const model = buildModel({ ...forced, weave: { ...forced.weave, mode: 'alternating' } });
    expect(model.parity.conflicts.length).toBeGreaterThan(0);
  });
});
