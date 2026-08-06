/**
 * 坐标编辑与合法带的固化断言。
 *
 * 这个文件守两件事：
 * 1. `(φ, s, d)` 与文档存储单位（边长 / 径向偏移 / 层缩放）之间的换算是**可逆**的——
 *    读出来再写回去，几何逐字不变。不可逆的话滑块每动一下都会漂一点，
 *    而漂移在界面上完全看不出来。
 * 2. 合法带认得出 `docs/07-parameter-catalogue.md` 里那些点是合法的，
 *    也认得出 §5 那些确定不成立的点不合法。带要是把垃圾点标成绿的，
 *    它就比没有还糟——用户会信它。
 */
import { describe, expect, it } from 'vitest';
import {
  createCompoundDocument, createDefaultDocument, createRhombiDocument,
  createSpikedDocument, createStackedDocument,
} from '../domain/document.ts';
import { buildCarrier } from '../kernel/carriers.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { buildModel } from '../kernel/build.ts';
import {
  judge, readCoords, scanAxis, writeCoords, type LayerCoords,
} from '../generator/legality.ts';
import { sampleCenterlines } from '../generator/formSearch.ts';
import type { PaperBallDocument, StripFrameUnit } from '../domain/types.ts';

const carrierOf = (doc: PaperBallDocument) =>
  buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);

const pointsOf = (doc: PaperBallDocument) =>
  buildPlacements(doc, carrierOf(doc)).instances.map((i) => i.points);

describe('坐标换算：读出来再写回去，几何逐字不变', () => {
  for (const [name, make] of [
    ['默认花球（faces / 正五边形）', createDefaultDocument],
    ['尖角三角形（vertices / 一般多边形）', createSpikedDocument],
    ['菱形（edges / 一般多边形）', createRhombiDocument],
    ['二十摞三角形（多层，尺寸落在 layer.scale 上）', createStackedDocument],
  ] as const) {
    it(name, () => {
      const doc = make();
      const before = pointsOf(doc);
      const coords = readCoords(doc, 0, 0);
      expect(coords).not.toBeNull();
      const after = pointsOf(writeCoords(doc, 0, 0, coords!));
      expect(after).toHaveLength(before.length);
      for (const [i, loop] of after.entries()) {
        for (const [k, p] of loop.entries()) {
          for (let c = 0; c < 3; c++) expect(p[c]).toBeCloseTo(before[i][k][c], 6);
        }
      }
    });
  }

  it('多族文档：改一族的坐标不动另一族', () => {
    const doc = createCompoundDocument();
    const otherBefore = readCoords(doc, 1, 0)!;
    const coords = readCoords(doc, 0, 0)!;
    const next = writeCoords(doc, 0, 0, { ...coords, sizeFactor: coords.sizeFactor * 1.1 });
    expect(readCoords(next, 1, 0)).toEqual(otherBefore);
    expect(readCoords(next, 0, 0)!.sizeFactor).toBeCloseTo(coords.sizeFactor * 1.1, 6);
  });

  it('单层把尺寸写进单元路径（layer.scale 保持 1），多层写进 layer.scale', () => {
    const single = createDefaultDocument();
    const c1 = readCoords(single, 0, 0)!;
    const nextSingle = writeCoords(single, 0, 0, { ...c1, sizeFactor: c1.sizeFactor * 1.2 });
    expect(nextSingle.placements[0].layers[0].scale).toBe(1);
    expect(nextSingle.units[0].path).not.toEqual(single.units[0].path);

    const stacked = createStackedDocument();
    const c2 = readCoords(stacked, 0, 1)!;
    const nextStacked = writeCoords(stacked, 0, 1, { ...c2, sizeFactor: c2.sizeFactor * 1.2 });
    // 单元共享给三层，动它会把整摞一起放大——所以尺寸只能落在这一层的 scale 上
    expect(nextStacked.units[0].path).toEqual(stacked.units[0].path);
    expect(nextStacked.placements[0].layers[1].scale).toBeCloseTo(c2.sizeFactor * 1.2 * 80 / 50.2287, 2);
    // 同族其余层不受影响
    expect(nextStacked.placements[0].layers[0].scale).toBe(stacked.placements[0].layers[0].scale);
    expect(nextStacked.placements[0].layers[2].scale).toBe(stacked.placements[0].layers[2].scale);
  });

  it('d 的换算与 docs/07 §1 那张锚点半径表一致', () => {
    const doc = createDefaultDocument();
    const R = doc.carrier.circumradiusMm;
    // 默认花球 radialOffset = 0 且锚点是面心，所以 d = 内切半径/R
    expect(readCoords(doc, 0, 0)!.distanceFactor).toBeCloseTo(0.794654, 5);
    // d = 0 就是「单元平面过球心」：径向偏移 = −锚点半径
    const through = writeCoords(doc, 0, 0, { ...readCoords(doc, 0, 0)!, distanceFactor: 0 });
    expect(through.placements[0].layers[0].radialOffsetMm).toBeCloseTo(-0.794654 * R, 4);
  });
});

describe('合法带：目录里的点必须判成合法', () => {
  for (const [name, make] of [
    ['默认花球', createDefaultDocument],
    ['尖角三角形', createSpikedDocument],
    ['菱形', createRhombiDocument],
    ['二十摞三角形', createStackedDocument],
    ['五边形 + 三角形组合', createCompoundDocument],
  ] as const) {
    it(name, () => {
      const doc = make();
      const carrier = carrierOf(doc);
      const expected = buildModel(doc).metrics.instanceCount;
      const verdict = judge(doc, carrier, expected);
      expect(verdict.reason).toBeNull();
      expect(verdict.gapRatio).toBeGreaterThan(0);
    });
  }
});

describe('合法带：垃圾点必须判成不合法', () => {
  it('边数与锚点轴不相容 → 轨道没折叠', () => {
    const doc = createDefaultDocument();
    // 正五边形放在 faces（C5）上是相容的；换成三角形就不是（3 不是 5 的倍数）
    const bad: PaperBallDocument = {
      ...doc,
      units: [{
        ...(doc.units[0] as StripFrameUnit),
        path: { kind: 'regular-polygon', sides: 3, edgeLengthMm: 51.5 },
      }],
    };
    const verdict = judge(bad, carrierOf(bad), 12);
    expect(verdict.reason).toBe('orbit');
    expect(verdict.instanceCount).toBe(60); // 每个面留下 5 份互相旋转的副本
  });

  /**
   * 这条用例原本写的是「s 拉大必然穿模」——**实测推翻了它**。
   * s = 2.6 上 12 个大五边形互不相交（异面直线一般位置下距离不为 0），
   * lk 谱是 `0:6, 1:60`，是一个货真价实的另一个结构，不是垃圾。
   * 真正会被否决的是**没有互锁**那一档，而它只有把 lk 算进来才看得见。
   */
  it('间距比最大的点可能根本不是结构：s = 0.5 上 lk 全为 0', () => {
    const doc = createDefaultDocument();
    const carrier = carrierOf(doc);
    const coords = readCoords(doc, 0, 0)!;
    const loose = writeCoords(doc, 0, 0, { ...coords, sizeFactor: 0.5 }, carrier);
    const verdict = judge(loose, carrier, 12);

    // 间距比比交付点（0.0750）大一倍多——只看它会把用户指到最差的选择上
    expect(verdict.gapRatio).toBeGreaterThan(0.18);
    expect(verdict.reason).toBe('unlinked');
    expect(verdict.allLinked).toBe(false);

    // 关掉 lk 这一档就看不见了
    expect(judge(loose, carrier, 12, { withLinking: false }).reason).toBeNull();
  });

  it('s 很大时是另一个结构而不是垃圾：lk 谱换了一张脸', () => {
    const doc = createDefaultDocument();
    const carrier = carrierOf(doc);
    const coords = readCoords(doc, 0, 0)!;
    const huge = writeCoords(doc, 0, 0, { ...coords, sizeFactor: 2.6 }, carrier);
    const verdict = judge(huge, carrier, 12);
    expect(verdict.reason).toBeNull();
    expect(verdict.allLinked).toBe(true);
  });
});

describe('scanAxis：一维扫描', () => {
  it('扫 s 轴：合法区是一段连续的带，当前点落在里面', () => {
    const doc = createDefaultDocument();
    const current = readCoords(doc, 0, 0)!;
    const samples = [...scanAxis(doc, 0, 0, 'sizeFactor', [0.3, 1.6], { steps: 26 })];
    expect(samples).toHaveLength(27);

    const legal = samples.filter((s) => s.reason === null);
    expect(legal.length).toBeGreaterThan(3);
    // 合法区包住当前尺寸
    expect(Math.min(...legal.map((s) => s.value))).toBeLessThan(current.sizeFactor);
    expect(Math.max(...legal.map((s) => s.value))).toBeGreaterThan(current.sizeFactor);
    // 小的一端出界：单元小到互相够不着，谁也锁不住谁
    expect(samples[0].reason).toBe('unlinked');
  });

  it('扫 d 轴：能扫到深 d 区，而且它是合法的（§13.6 那条旋钮）', () => {
    const doc = createDefaultDocument();
    const samples = [...scanAxis(doc, 0, 0, 'distanceFactor', [0, 1.3], { steps: 26 })];
    const deep = samples.filter((s) => s.value < 0.5 && s.reason === null);
    expect(deep.length).toBeGreaterThan(0);
  });

  it('单种子与全锚点给出同一条带', () => {
    const doc = createDefaultDocument();
    const fast = [...scanAxis(doc, 0, 0, 'phaseDeg', [0, 72], { steps: 8 })];
    const slow = [...scanAxis(doc, 0, 0, 'phaseDeg', [0, 72], { steps: 8, seedOnly: false })];
    expect(fast.map((s) => s.reason)).toEqual(slow.map((s) => s.reason));
    for (const [i, s] of fast.entries()) {
      expect(s.gapRatio).toBeCloseTo(slow[i].gapRatio, 9);
    }
  });

  it('扫描不改动传进来的文档', () => {
    const doc = createDefaultDocument();
    const snapshot = JSON.stringify(doc);
    [...scanAxis(doc, 0, 0, 'sizeFactor', [0.5, 1.2], { steps: 6 })];
    expect(JSON.stringify(doc)).toBe(snapshot);
  });

  it('带上每个点的 gapRatio 与直接量的一致', () => {
    const doc = createDefaultDocument();
    const carrier = carrierOf(doc);
    const current = readCoords(doc, 0, 0)!;
    const target: LayerCoords = { ...current, sizeFactor: 0.8 };
    // steps: 0 会被夹到 1（否则插值算出 0/0 = NaN，静默生成一个退化文档）
    const samples = [...scanAxis(doc, 0, 0, 'sizeFactor', [0.8, 0.8], { steps: 0 })];
    const direct = sampleCenterlines(
      writeCoords(
        { ...doc, placements: doc.placements.map((p) => ({ ...p, anchorFilter: [0] })) },
        0, 0, target,
      ),
      carrier,
    );
    expect(samples[0].gapRatio).toBeCloseTo(direct.gapRatio, 9);
  });
});
