/**
 * 形状空间的固化测试（06-form-space.md）。
 *
 * 该文档里的表格原本是一次性脚本量出来的，没有进仓库——内核一改结论就会悄悄失效。
 * 这个文件把它们钉死：§3 的轨道折叠表、§4 的过心额外折叠、§5.1 的 lk 谱，
 * 都是**内核行为的断言**，不是搜索器的断言。改动 placement/anchors/symmetry
 * 而让这里变红，说明形状空间的结论变了，文档必须同步更新。
 */
import { describe, expect, it } from 'vitest';
import { buildCarrier } from '../kernel/carriers.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { buildModel } from '../kernel/build.ts';
import {
  ANCHOR_AXIS_ORDER, anchorsFor, compatibleSides, isOrbitFolded, type AnchorDomain,
} from '../kernel/anchors.ts';
import {
  formatLinkingSpectrum, linkingNumber, linkingNumberInDirection, linkingSpectrum,
} from '../kernel/linking.ts';
import {
  calibrateForm, enumerateStructures, formDocument, sampleCenterlines, searchCoords, searchForms,
} from '../generator/formSearch.ts';
import { createDefaultDocument } from '../domain/document.ts';
import { length, type Vec3 } from '../kernel/math.ts';
import type { PaperBallDocument } from '../domain/types.ts';

/** 全文与 06-form-space.md 一致：R = 48 mm 的十二面体 */
const R = 48;
const carrier = buildCarrier('dodecahedron', R);
const base = createDefaultDocument();

const anchorRadius = (domain: AnchorDomain): number =>
  length(anchorsFor(carrier.mesh, domain)[0].origin);

/** 按 (域, p, φ, s, d) 造一份文档；s、d 都相对母体外接半径归一化 */
function form(domain: AnchorDomain, sides: number, phaseDeg: number, s: number, d: number): PaperBallDocument {
  const structure = enumerateStructures({ domains: [domain], minSides: sides, maxSides: sides, includeUnfolded: true })[0];
  return formDocument(base, structure, { phaseDeg, sizeFactor: s, distanceFactor: d }, 5.5);
}

const instanceCount = (doc: PaperBallDocument): number =>
  buildPlacements(doc, carrier).instances.length;

const loopsOf = (doc: PaperBallDocument): Vec3[][] =>
  buildPlacements(doc, carrier).instances.map((i) => [...i.points]);

// ---------------------------------------------------------------------------

describe('§3 相容律：轨道何时折叠', () => {
  it('稳定子的阶必须整除边数，否则同一个锚点上留下 n 份副本', () => {
    // 06-form-space.md §3 的实测表，粗体（折叠）项在这里就是等于锚点数的项
    const expected: Record<AnchorDomain, Record<number, number>> = {
      faces: { 3: 60, 4: 60, 5: 12, 6: 60, 7: 60, 8: 60, 9: 60, 10: 12 },
      vertices: { 3: 20, 4: 60, 5: 60, 6: 20, 7: 60, 8: 60, 9: 20, 10: 60 },
      edges: { 3: 60, 4: 30, 5: 60, 6: 30, 7: 60, 8: 30, 9: 60, 10: 30 },
      carrier: {},
    };
    for (const domain of ['faces', 'vertices', 'edges'] as const) {
      const d = anchorRadius(domain) / R;
      for (let p = 3; p <= 10; p++) {
        expect(instanceCount(form(domain, p, 0, 0.9, d)), `${domain} p=${p}`)
          .toBe(expected[domain][p]);
      }
    }
  });

  it('实例数折叠 ⟺ isOrbitFolded，且折叠时等于锚点数', () => {
    for (const domain of ['faces', 'vertices', 'edges'] as const) {
      const d = anchorRadius(domain) / R;
      const anchors = anchorsFor(carrier.mesh, domain).length;
      for (let p = 3; p <= 10; p++) {
        const n = instanceCount(form(domain, p, 0, 0.9, d));
        expect(isOrbitFolded(domain, p), `${domain} p=${p}`).toBe(n === anchors);
      }
    }
  });

  it('相位不影响相容性：不相容就是不相容，换相位只是换一种乱法', () => {
    for (const phase of [0, 7, 23, 41]) {
      expect(instanceCount(form('faces', 3, phase, 0.9, anchorRadius('faces') / R))).toBe(60);
    }
  });

  it('轴阶与相容边数是文档 §2 的那张表', () => {
    expect(ANCHOR_AXIS_ORDER).toEqual({ faces: 5, vertices: 3, edges: 2, carrier: null });
    expect(compatibleSides('faces', 3, 10)).toEqual([5, 10]);
    expect(compatibleSides('vertices', 3, 10)).toEqual([3, 6, 9]);
    expect(compatibleSides('edges', 3, 10)).toEqual([4, 6, 8, 10]);
    // carrier 的稳定子由单元决定，没有统一的 n，一律视为相容
    expect(compatibleSides('carrier', 3, 6)).toEqual([3, 4, 5, 6]);
  });

  it('不相容的布置会给出 placement/orbit-not-folded 警告而不是静默生成', () => {
    const model = buildModel(form('faces', 3, 0, 0.9, anchorRadius('faces') / R));
    const d = model.diagnostics.find((x) => x.code === 'placement/orbit-not-folded');
    expect(d?.severity).toBe('warning');
    expect(d?.message).toContain('60');
    // 相容的默认花球不该带这条
    expect(buildModel(createDefaultDocument()).diagnostics.map((x) => x.code))
      .not.toContain('placement/orbit-not-folded');
  });
});

describe('§4 过球心时的额外折叠', () => {
  /** 扫一个相位周期，返回 (最少实例数, 出现该最少值的相位集合) */
  function scanPhase(domain: AnchorDomain, p: number, steps = 24): { min: number; at: number[] } {
    const period = 360 / p;
    let min = Infinity;
    const counts: [number, number][] = [];
    for (let k = 0; k < steps; k++) {
      const phase = (period * k) / steps;
      const n = instanceCount(form(domain, p, phase, 0.9, 0));
      counts.push([phase, n]);
      min = Math.min(min, n);
    }
    return { min, at: counts.filter(([, n]) => n === min).map(([phase]) => phase) };
  }

  it('六个五边形、十个三角形、十五个正方形都在文档给出的相位上出现', () => {
    // [域, p, 一般相位实例数, 最少实例数, 出现的相位]
    const cases: [AnchorDomain, number, number, number, number[]][] = [
      ['faces', 5, 12, 6, [0, 36]],
      ['faces', 10, 12, 6, [0, 18]],
      ['vertices', 3, 20, 10, [30, 90]],
      ['vertices', 6, 20, 10, [0, 30]],
      ['edges', 4, 30, 15, [0, 45]],
      ['edges', 6, 30, 15, [0, 30]],
    ];
    for (const [domain, p, generic, min, at] of cases) {
      const scan = scanPhase(domain, p);
      expect(scan.min, `${domain} p=${p} 最少实例`).toBe(min);
      expect(scan.at, `${domain} p=${p} 相位`).toEqual(at);
      // 一般相位（避开上面这些特殊值）不折叠
      expect(instanceCount(form(domain, p, 360 / p / 5 + 1, 0.9, 0))).toBe(generic);
    }
  });
});

describe('§5.1 Gauss linking number', () => {
  /** 半径 r 的多边形圆环，圆心 center，落在由 e1、e2 张成的平面上 */
  function ring(center: Vec3, e1: Vec3, e2: Vec3, r: number, n: number, phase = 0): Vec3[] {
    return Array.from({ length: n }, (_, k) => {
      const t = phase + (2 * Math.PI * k) / n;
      return [
        center[0] + r * (Math.cos(t) * e1[0] + Math.sin(t) * e2[0]),
        center[1] + r * (Math.cos(t) * e1[1] + Math.sin(t) * e2[1]),
        center[2] + r * (Math.cos(t) * e1[2] + Math.sin(t) * e2[2]),
      ] as Vec3;
    });
  }
  // 经典 Hopf link：xy 平面上的环，与穿过它的 xz 平面上的环（圆心落在前者的圆周上）
  const hopfA = ring([0, 0, 0], [1, 0, 0], [0, 1, 0], 10, 9);
  const hopfB = ring([10, 0, 0], [1, 0, 0], [0, 0, 1], 10, 7, 0.3);

  it('Hopf link 的 lk 是 ±1，两条分开的回路是 0', () => {
    expect(Math.abs(linkingNumber(hopfA, hopfB).value!)).toBe(1);
    const far = ring([100, 0, 0], [1, 0, 0], [0, 0, 1], 10, 7, 0.3);
    expect(linkingNumber(hopfA, far).value).toBe(0);
  });

  it('lk 与投影方向无关（这正是多投影一致性判据的依据）', () => {
    const dirs: Vec3[] = [[0.13, 0.71, 0.69], [-0.83, 0.21, 0.51], [0.44, -0.62, 0.65]];
    const values = dirs.map((d) => linkingNumberInDirection(hopfA, hopfB, d));
    expect(values[0]).not.toBeNull();
    expect(new Set(values).size).toBe(1);
  });

  it('默认花球与镜像手性的 lk 谱只差一个符号——它们是两个形状，不是一个', () => {
    const at0 = linkingSpectrum(loopsOf(form('faces', 5, 0, 0.913, 0.795)));
    const at36 = linkingSpectrum(loopsOf(form('faces', 5, 36, 0.90, 0.70)));
    expect(formatLinkingSpectrum(at0)).toBe('-1:30,0:36');
    expect(formatLinkingSpectrum(at36)).toBe('0:36,1:30');
    // 每个五边形与 5 个邻居互锁：它确实是一个链环，不是「摆在一起」
    expect(at0.linkedCount.every((c) => c === 5)).toBe(true);
    expect(at0.allLinked).toBe(true);
  });

  it('§5.1 的整张 lk 谱表', () => {
    const cases: [string, AnchorDomain, number, number, number, number, string, number][] = [
      // 标签, 域, p, φ, s, d, lk 谱, 每个分量被链接数
      ['6 五边形（过心）', 'faces', 5, 0, 0.60, 0, '-1:5,1:10', 5],
      ['20 三角形', 'vertices', 3, 20, 0.55, 0.80, '0:160,1:30', 3],
      ['10 三角形（过心）', 'vertices', 3, 90, 1.00, 0, '-1:21,1:24', 9],
      ['30 正方形', 'edges', 4, 22.5, 0.65, 0.60, '-1:60,0:315,1:60', 8],
    ];
    for (const [label, domain, p, phase, s, d, spectrum, linked] of cases) {
      const spec = linkingSpectrum(loopsOf(form(domain, p, phase, s, d)));
      expect(formatLinkingSpectrum(spec), label).toBe(spectrum);
      expect(spec.linkedCount.every((c) => c === linked), `${label} 被链接数`).toBe(true);
    }
  });

  it('相位 18° 处多投影互相矛盾：这是不用建网格的中心线相交检测器', () => {
    const spec = linkingSpectrum(loopsOf(form('faces', 5, 18, 0.913, 0.795)));
    expect(spec.degenerate).toBe(true);
    expect(formatLinkingSpectrum(spec)).toBe('degenerate');
  });
});

describe('§8 形状搜索', () => {
  it('L1 只枚举相容结构，includeUnfolded 才放完整轨道模式进来', () => {
    expect(enumerateStructures().map((s) => s.id)).toEqual([
      'faces/p5', 'faces/p10',
      'vertices/p3', 'vertices/p6', 'vertices/p9',
      'edges/p4', 'edges/p6', 'edges/p8', 'edges/p10',
    ]);
    expect(enumerateStructures().every((s) => s.folded)).toBe(true);
    const all = enumerateStructures({ includeUnfolded: true });
    expect(all).toHaveLength(3 * 8);
    expect(all.filter((s) => !s.folded).length).toBe(3 * 8 - 9);
  });

  it('L2 的种子锚点优化不改变结果：一个种子的群轨道就是完整轨道', () => {
    const structure = enumerateStructures({ domains: ['faces'], minSides: 5, maxSides: 5 })[0];
    const coords = { phaseDeg: 0, sizeFactor: 0.913, distanceFactor: 0.795 };
    const full = sampleCenterlines(formDocument(base, structure, coords, 5.5), carrier);
    const seeded = sampleCenterlines(formDocument(base, structure, coords, 5.5, [0]), carrier);
    expect(seeded).toEqual(full);
  });

  it('L2 淘汰「最紧一处贴在拐角上」的构型（20 六边形是摆放不是交织）', () => {
    // §5.3 最后一条：这类点的最近距离出现在拐角处，交叉数为 0
    const doc = form('vertices', 6, 7.5, 0.75, 1.114);
    const sample = sampleCenterlines(doc, carrier);
    expect(sample.minAtInterior).toBe(false);
  });

  it('L2 能在默认花球的结构里找到互锁且不自穿的代表点', () => {
    const structure = enumerateStructures({ domains: ['faces'], minSides: 5, maxSides: 5 })[0];
    const found = searchCoords(base, structure);
    expect(found).not.toBeNull();
    expect(found!.sample.instanceCount).toBe(12);
    expect(found!.sample.minAtInterior).toBe(true);
    expect(found!.linking.degenerate).toBe(false);
    expect(found!.linking.allLinked).toBe(true);
    // 每个五边形与 5 个邻居互锁，与 §5.1 的默认花球一致
    expect(found!.linking.linkedCount.every((c) => c === 5)).toBe(true);
  });

  it('L3 二分出的最大纸带宽把 12 五边形标在「好折」那一档（§5.3 读法）', () => {
    const structure = enumerateStructures({ domains: ['faces'], minSides: 5, maxSides: 5 })[0];
    const found = searchCoords(base, structure)!;
    const candidate = calibrateForm(base, structure, found.coords, found.linking, found.sample)!;
    expect(candidate).not.toBeNull();
    expect(candidate.metrics.instanceCount).toBe(12);
    expect(candidate.metrics.crossingCount).toBeGreaterThan(0);
    // 文档实测 12 五边形的 边长/最大宽 ≈ 7.9–8.0
    expect(candidate.metrics.edgePerWidth).toBeGreaterThan(6);
    expect(candidate.metrics.edgePerWidth).toBeLessThan(10);
    // R_min 与文档的 37–38 mm 同量级
    expect(candidate.metrics.minCarrierRadiusMm).toBeGreaterThan(25);
    expect(candidate.metrics.minCarrierRadiusMm).toBeLessThan(50);
    // 交付文档可以直接进 buildModel，且交织模式是几何给定的 none（§6）
    expect(candidate.document.weave.mode).toBe('none');
    expect(buildModel(candidate.document).metrics.instanceCount).toBe(12);
  });

  it('全流程给出的目录：12 五边形与 20 三角形排在最好折的两位', () => {
    const { candidates, rejected } = searchForms(base);
    expect(candidates.length).toBeGreaterThanOrEqual(4);
    // 结果按 边长/最大宽 升序，越小越好折
    const order = candidates.map((c) => c.structure.id);
    expect(order.slice(0, 2).sort()).toEqual(['faces/p5', 'vertices/p3']);
    for (let i = 1; i < candidates.length; i++) {
      expect(candidates[i].metrics.edgePerWidth)
        .toBeGreaterThanOrEqual(candidates[i - 1].metrics.edgePerWidth);
    }
    // 结构签名互不相同：去重用签名而不是参数
    expect(new Set(candidates.map((c) => c.signature)).size).toBe(candidates.length);
    // 每个候选都真的互锁且真的交织
    for (const c of candidates) {
      expect(c.metrics.minLinkedCount, c.structure.id).toBeGreaterThan(0);
      expect(c.metrics.crossingCount, c.structure.id).toBeGreaterThan(0);
    }
    // 「这个结构做不出来」也是结果的一部分
    expect(rejected.every((r) => r.reason.length > 0)).toBe(true);
  }, 120000);

  it('30 正方形要很大的球——尺寸后果必须提前说，而不是最后一步炸出来', () => {
    const { candidates } = searchForms(base, { domains: ['edges'], minSides: 4, maxSides: 4 });
    expect(candidates).toHaveLength(1);
    // §5.3：30 正方形在 5 mm 下限下需要 R ≈ 168 mm 的球
    expect(candidates[0].metrics.minCarrierRadiusMm).toBeGreaterThan(120);
    expect(candidates[0].metrics.edgePerWidth).toBeGreaterThan(20);
  }, 60000);

  it('搜索可取消，且取消后返回已经找到的部分', () => {
    let calls = 0;
    const { candidates } = searchForms(base, { shouldCancel: () => ++calls > 200 });
    expect(candidates.length).toBeLessThan(9);
  }, 60000);
});
