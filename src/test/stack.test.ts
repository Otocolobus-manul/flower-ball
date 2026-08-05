/**
 * 同心层堆叠的固化测试（06-form-space.md §12）。
 *
 * 这一档回答的是「多边形单元内部很空」：一根锚点轴上不是一片框，而是**一摞**，
 * 层间差一个固定的相位 / 轴距 / 缩放。内核早就支持多层（`placement.ts` 逐层建实例），
 * 挡住它的是两条判据和一处 UI 写死，这个文件盯的就是那两条判据：
 *
 * 1. `sampleCenterlines` 的「最紧一处落在段内部」必须能认出**平行段**的接触——
 *    平行时最近点不唯一，退化解落在端点上，会被误判成「贴角」。
 *    这一条是真正挡住堆叠的那个，与 §5.3 的 20 六边形误判同类；
 * 2. `linkingSpectrum` 的 `allLinked` 按**捆**算——一摞层互相套着，lk 恒为 0。
 *    改这条时预期它会解锁一批构型，**实测下来它一个点也没改变**（见下面的用例）。
 *    它留着是因为语义上对，不是因为它有用；把这件事写在测试里，
 *    免得下一个人从「有这个判据」推出「它当时救回了什么」。
 */
import { describe, expect, it } from 'vitest';
import {
  createDefaultDocument, createStackedDocument, documentFromJson, documentToJson, validateDocument,
} from '../domain/document.ts';
import { buildModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import { buildCarrier } from '../kernel/carriers.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { linkingSpectrum } from '../kernel/linking.ts';
import {
  calibrateForm, centerlineLoops, enumerateStructures, formDocument, linkingOfLoops,
  sampleCenterlines, searchCoords, searchStack, stackCount, stackLayerCoords,
} from '../generator/formSearch.ts';
import type { PaperBallDocument } from '../domain/types.ts';

const TRIANGLES = enumerateStructures({ domains: ['vertices'], minSides: 3, maxSides: 3 })[0];

/** 默认花球改一个外接半径，其余不动 */
function atRadius(circumradiusMm: number): PaperBallDocument {
  return { ...createDefaultDocument(), carrier: { family: 'dodecahedron', circumradiusMm } };
}

describe('§12 堆叠坐标：k = 1 时逐字退化回单层', () => {
  it('不带 stack 与 count = 1 产生同一份文档', () => {
    const base = atRadius(48);
    const coords = { phaseDeg: 20, sizeFactor: 0.63, distanceFactor: 0.93 };
    const plain = formDocument(base, TRIANGLES, coords, 5.5);
    const explicit = formDocument(
      base, TRIANGLES,
      { ...coords, stack: { count: 1, phaseStepDeg: 7, distanceStep: 0.3, scaleStep: 0.4 } },
      5.5,
    );
    // count = 1 时步长根本不该被读——一层没有「层间」可言
    expect(documentToJson(explicit)).toBe(documentToJson(plain));
    expect(plain.placements[0].layers).toHaveLength(1);
  });

  it('层参数以中心层对称展开：调层数不会把整摞往外推', () => {
    const coords = { phaseDeg: 100, sizeFactor: 0.63, distanceFactor: 0.93 };
    const stack = { phaseStepDeg: 10, distanceStep: 0.2, scaleStep: 0.12 };
    const three = stackLayerCoords({ ...coords, stack: { ...stack, count: 3 } });
    const five = stackLayerCoords({ ...coords, stack: { ...stack, count: 5 } });

    expect(three.map((l) => l.distanceFactor)).toEqual([0.73, 0.93, 1.13].map((x) => expect.closeTo(x, 9)));
    expect(three.map((l) => l.phaseDeg)).toEqual([90, 100, 110]);
    expect(three.map((l) => l.scale)).toEqual([0.88, 1, 1.12].map((x) => expect.closeTo(x, 9)));
    // 两摞的中心是同一个点：中间层逐字相同
    expect(five[2]).toEqual(three[1]);
    expect(stackCount({ ...coords, stack: { ...stack, count: 5 } })).toBe(5);
  });
});

describe('§12 互锁按捆算：语义修正，但实测没有改变过结论', () => {
  it('一摞层内部 lk 恒为 0，捆外每片各锁 3 个；对映的两摞不能并成一捆', () => {
    const base = atRadius(80);
    const carrier = buildCarrier('dodecahedron', 80);
    const doc = formDocument(base, TRIANGLES, {
      phaseDeg: 100,
      sizeFactor: 0.63,
      distanceFactor: 0.93,
      stack: { count: 3, phaseStepDeg: 10, distanceStep: 0.2, scaleStep: 0.12 },
    }, 5.5);
    const loops = centerlineLoops(doc, carrier);
    expect(loops).toHaveLength(60); // 20 根轴 × 3 层
    expect(new Set(loops.map((l) => l.bundleKey)).size).toBe(20);

    // 同一捆里的每一对：lk = 0（它们是互相套着的，不是链环）
    const oneBundle = loops.filter((l) => l.bundleKey === loops[0].bundleKey);
    expect(oneBundle).toHaveLength(3);
    const inside = linkingSpectrum(oneBundle.map((l) => l.points));
    expect(inside.histogram).toEqual([[0, 3]]);
    expect(inside.allLinked).toBe(false);

    // 每条回路都与捆外的 3 条互锁
    const spectrum = linkingOfLoops(loops);
    expect(spectrum.degenerate).toBe(false);
    expect(spectrum.allLinked).toBe(true);
    expect(Math.min(...spectrum.linkedCount)).toBe(3);
  });

  it('分捆只放宽捆内那一档，在扫过的域里没有改变过任何一个点的结论', () => {
    // 实测：vertices/p3 与 faces/p5 的 k = 2、3 共 368 个堆叠点，
    // 「分捆」与「不分捆」给出的 allLinked 逐点相同——0 个点是只有分捆才通过的。
    // 原因很直白：一摞层要是紧到能成为结构，每一层本来就都锁住了邻捆的东西；
    // 真的有一层谁也锁不住时，两种算法都会拒绝它（下一个用例）。
    //
    // 这一条记在这里是因为它推翻了改这个判据时的预期。分捆保留下来是因为
    // 「捆内 lk = 0 不构成未互锁的证据」本身是对的，而不是因为它解锁了堆叠——
    // 真正挡住堆叠的是平行段被误判成贴角（下一组用例）。
    const base = atRadius(80);
    const carrier = buildCarrier('dodecahedron', 80);
    for (const phaseStepDeg of [0, 10, 20]) {
      for (const distanceStep of [0.08, 0.155, 0.2]) {
        const doc = formDocument(base, TRIANGLES, {
          phaseDeg: 100,
          sizeFactor: 0.63,
          distanceFactor: 0.93,
          stack: { count: 3, phaseStepDeg, distanceStep, scaleStep: 0.12 },
        }, 5.5);
        const loops = centerlineLoops(doc, carrier);
        const bundled = linkingOfLoops(loops);
        const plain = linkingSpectrum(loops.map((l) => l.points));
        expect(bundled.allLinked).toBe(plain.allLinked);
      }
    }
  });

  it('放宽的只有捆内那一档：谁也锁不住的浮层仍然判不通过', () => {
    const base = atRadius(80);
    const carrier = buildCarrier('dodecahedron', 80);
    // 把一摞层整体推到很远的半径上，它们既不互锁也锁不住别人
    const doc = formDocument(base, TRIANGLES, {
      phaseDeg: 100,
      sizeFactor: 0.3,
      distanceFactor: 2.4,
      stack: { count: 3, phaseStepDeg: 10, distanceStep: 0.2, scaleStep: 0.12 },
    }, 5.5);
    const spectrum = linkingOfLoops(centerlineLoops(doc, carrier));
    expect(spectrum.allLinked).toBe(false);
  });

  it('不传 bundleKeys 时结果与旧实现逐字相同（单层文档不受影响）', () => {
    const carrier = buildCarrier('dodecahedron', 48);
    const loops = centerlineLoops(createDefaultDocument(), carrier);
    // 单层时每条回路自成一捆，两种算法必须给出同一个谱
    const withBundles = linkingOfLoops(loops);
    const without = linkingSpectrum(loops.map((l) => l.points));
    expect(withBundles.histogram).toEqual(without.histogram);
    expect(withBundles.linkedCount).toEqual(without.linkedCount);
    expect(withBundles.allLinked).toBe(without.allLinked);
  });
});

describe('§12 真正挡住堆叠的那条：平行段的接触不是「贴角」', () => {
  it('相位步长为 0 的一摞层处处平行，仍要判成段内部接触', () => {
    const base = atRadius(80);
    const carrier = buildCarrier('dodecahedron', 80);
    // Δφ = 0 ⇒ 各层只差平移与缩放，同名棱两两严格平行
    const doc = formDocument(base, TRIANGLES, {
      phaseDeg: 20,
      sizeFactor: 0.63,
      distanceFactor: 0.93,
      stack: { count: 3, phaseStepDeg: 0, distanceStep: 0.155, scaleStep: 0.12 },
    }, 5.5);
    const sample = sampleCenterlines(doc, carrier);
    expect(sample.instanceCount).toBe(60);
    expect(sample.minGapMm).toBeGreaterThan(0);
    // 这一条就是修好的判据：平行时 closestPointsBetweenSegments 会返回 ta = 0，
    // 沿用拐角保护带的话这里是 false，整类平行堆叠都会被静默淘汰
    expect(sample.minAtInterior).toBe(true);
  });
});

describe('§12 层数是输入，不是被优化的量', () => {
  it('最小杆间距随层数单调变小：搜索去优化 k 只会永远退回最小值', () => {
    const base = atRadius(48);
    const single = searchCoords(base, TRIANGLES);
    expect(single).not.toBeNull();
    const ratios = [1, 2, 3, 4].map((count) => {
      if (count === 1) return single!.sample.gapRatio;
      const found = searchStack(base, TRIANGLES, single!.coords, count);
      expect(found).not.toBeNull();
      return found!.sample.gapRatio;
    });
    for (let i = 1; i < ratios.length; i++) {
      expect(ratios[i]).toBeLessThan(ratios[i - 1]);
    }
  });

  it('searchStack 拒绝 k < 2：那不是堆叠，是调用方该直接用单层点', () => {
    const base = atRadius(48);
    const single = searchCoords(base, TRIANGLES)!;
    expect(searchStack(base, TRIANGLES, single.coords, 1)).toBeNull();
  });
});

describe('二十摞三角形预设（每摞三层）', () => {
  const doc = createStackedDocument('stacked-test');
  const model = buildModel(doc);

  it('是一份合法文档，且 JSON 往返后几何逐字不变', () => {
    expect(() => validateDocument(JSON.parse(documentToJson(doc)))).not.toThrow();
    const round = documentFromJson(documentToJson(doc));
    const a = buildPlacements(doc, buildCarrier('dodecahedron', doc.carrier.circumradiusMm));
    const b = buildPlacements(round, buildCarrier('dodecahedron', round.carrier.circumradiusMm));
    expect(b.instances.map((i) => i.points)).toEqual(a.instances.map((i) => i.points));
  });

  it('20 根三次轴 × 3 层 = 60 个实例，每片与捆外 3 片互锁', () => {
    expect(doc.placements[0].layers).toHaveLength(3);
    expect(model.metrics.instanceCount).toBe(60);
    expect(model.metrics.crossingCount).toBeGreaterThan(0);
    const spectrum = linkingOfLoops(
      centerlineLoops(doc, buildCarrier('dodecahedron', doc.carrier.circumradiusMm)),
    );
    expect(spectrum.degenerate).toBe(false);
    expect(spectrum.allLinked).toBe(true);
    expect(Math.min(...spectrum.linkedCount)).toBe(3);
  });

  it('无错误诊断，能编译出可打印的制作包', () => {
    expect(model.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(model.geometryLevel).toBe('geometry-checked');
    const plan = buildFabricationPlan(doc, model, { now: '2026-01-01T00:00:00.000Z' });
    expect(plan.validationSummary.level).toBe('fabrication-candidate');
    // 三层各一个尺寸，所以 BOM 至少有三种框
    expect(plan.billOfMaterials.length).toBeGreaterThanOrEqual(3);
    expect(plan.pieces.length).toBeGreaterThan(0);
  });

  it('堆叠要付的代价：它比单层需要大得多的球', () => {
    // 同一个结构的单层代表点在 R = 48 上就能标定，三层的 R_min 是它的近两倍。
    // 预设把母体放大到 80 mm 正是为了这个，与 §7.2 的组合预设是同一个教训。
    const base = atRadius(48);
    const single = searchCoords(base, TRIANGLES)!;
    const singleCal = calibrateForm(base, TRIANGLES, single.coords, single.linking, single.sample);
    const stacked = searchStack(base, TRIANGLES, single.coords, 3)!;
    const stackedCal = calibrateForm(base, TRIANGLES, stacked.coords, stacked.linking, stacked.sample);
    expect(singleCal).not.toBeNull();
    expect(stackedCal).not.toBeNull();
    expect(stackedCal!.metrics.minCarrierRadiusMm)
      .toBeGreaterThan(singleCal!.metrics.minCarrierRadiusMm * 1.5);
    expect(stackedCal!.metrics.minCarrierRadiusMm).toBeLessThan(doc.carrier.circumradiusMm);
  });
});
