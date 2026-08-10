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
  calibrateForm, enumerateStructures, formDocument, framePathFor, sampleCenterlines,
  searchCoords, searchForms, structureOfLayer,
} from '../generator/formSearch.ts';
import {
  buildUnitGeometry, frameRotationalOrder, straightNotchSpikeRatio,
} from '../kernel/stripFrame.ts';
import {
  createCompoundDocument, createDefaultDocument, createFitDocument,
  createRhombiDocument, createSpikedDocument, createStackedDocument,
} from '../domain/document.ts';
import { length, type Vec3 } from '../kernel/math.ts';
import type { PaperBallDocument, StripFrameUnit } from '../domain/types.ts';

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
    // 只看正多边形那一档时，枚举与形态引入之前逐字相同
    expect(enumerateStructures({ kinds: ['regular'] }).map((s) => s.id)).toEqual([
      'faces/p5', 'faces/p10',
      'vertices/p3', 'vertices/p6', 'vertices/p9',
      'edges/p4', 'edges/p6', 'edges/p8', 'edges/p10',
    ]);
    expect(enumerateStructures().every((s) => s.folded)).toBe(true);
    const all = enumerateStructures({ includeUnfolded: true, kinds: ['regular'] });
    expect(all).toHaveLength(3 * 8);
    expect(all.filter((s) => !s.folded).length).toBe(3 * 8 - 9);
  });

  /**
   * 相容律读的是**旋转对称阶**而不是顶点数（§3），三种形态因此各有各的相容集：
   * 正 p 边形阶 = p，k 尖角多边形阶 = k（顶点数 2k），菱形阶 = 2（顶点数 4）。
   * 菱形只在 2 次棱轴上折叠，这与交付的「三十个互穿菱形」预设一致。
   */
  it('L1 三种形态：尖角跟着尖角数相容，菱形只落在棱轴上', () => {
    const ids = enumerateStructures().map((s) => s.id);
    expect(ids.filter((id) => id.includes('spike'))).toEqual([
      'faces/spike5', 'faces/spike10',
      'vertices/spike3', 'vertices/spike6', 'vertices/spike9',
      'edges/spike4', 'edges/spike6', 'edges/spike8', 'edges/spike10',
    ]);
    expect(ids.filter((id) => id.includes('rhombus'))).toEqual(['edges/rhombus']);

    for (const s of enumerateStructures()) {
      // 相容律：轴阶整除旋转对称阶
      expect(s.rotationalOrder % (s.axisOrder ?? 1)).toBe(0);
      expect(s.phasePeriodDeg).toBeCloseTo(360 / s.rotationalOrder, 9);
      // 只有带形状参数的形态才有取值域，且缺省值落在域内
      if (s.unitKind === 'regular') expect(s.shapeRange).toBeNull();
      else {
        expect(s.shapeRange).not.toBeNull();
        expect(s.defaultShape!).toBeGreaterThanOrEqual(s.shapeRange![0]);
        expect(s.defaultShape!).toBeLessThanOrEqual(s.shapeRange![1]);
      }
    }
  });

  it('L1 形状参数的取值域避开退化点：尖角比 > 1、菱形锐角 ≠ 90°', () => {
    for (const s of enumerateStructures({ kinds: ['spiked'] })) {
      // 下界是「凹角被拉直」的那个比（1/cos(π/k)），恒 > 1：
      // 比 = 1 时 2k 个顶点落在同一半径上，成了正 2k 边形，阶从 k 跳到 2k
      expect(s.shapeRange![0]).toBeGreaterThan(1);
      expect(s.shapeRange![0]).toBeGreaterThan(straightNotchSpikeRatio(s.sides));
    }
    const rhombus = enumerateStructures({ kinds: ['rhombus'] })[0];
    // 90° 是正方形，阶从 2 跳到 4
    expect(rhombus.shapeRange![1]).toBeLessThan(90);
  });

  it('L1 形态进结构签名：3 尖角与正 3 边形不会被当成同一个结构', () => {
    const spiked = enumerateStructures({ kinds: ['spiked'] }).find((s) => s.id === 'vertices/spike3')!;
    const regular = enumerateStructures({ kinds: ['regular'] }).find((s) => s.id === 'vertices/p3')!;
    // 两者的 sides 与 rotationalOrder 都是 3，只有 frame 分得开它们
    expect(spiked.sides).toBe(regular.sides);
    expect(spiked.rotationalOrder).toBe(regular.rotationalOrder);
    expect(spiked.unitKind).not.toBe(regular.unitKind);
  });

  /**
   * 反查是枚举的逆向：界面上手调出来的设计要接进以结构为入口的算子
   * （`snapToFusion`）时需要它。走 `enumerateStructures` 本身而不是就地拼一个，
   * 于是结构的每个字段（相容律、相位周期、形状取值域）都与搜索里用的那份同源。
   */
  it('structureOfLayer 认得出每个预设落在哪个结构上', () => {
    expect(structureOfLayer(createDefaultDocument(), 0, 0)?.id).toBe('faces/p5');
    expect(structureOfLayer(createSpikedDocument(), 0, 0)?.id).toBe('vertices/spike3');
    expect(structureOfLayer(createRhombiDocument(), 0, 0)?.id).toBe('edges/rhombus');
    expect(structureOfLayer(createStackedDocument(), 0, 0)?.id).toBe('vertices/p3');
    // 多族文档逐族反查，各是各的
    expect(structureOfLayer(createCompoundDocument(), 0, 0)?.id).toBe('faces/p5');
    expect(structureOfLayer(createCompoundDocument(), 1, 0)?.id).toBe('vertices/p3');
    // 骨架单元不在这条枚举里：认不出来就返回 null，不硬凑一个
    expect(structureOfLayer(createFitDocument(), 0, 0)).toBeNull();

    // 反查出来的形状取值域要真的包住那个预设自己的形状参数
    const spiked = structureOfLayer(createSpikedDocument(), 0, 0)!;
    expect(spiked.shapeRange![0]).toBeLessThanOrEqual(2.4);
    expect(spiked.shapeRange![1]).toBeGreaterThanOrEqual(2.4);
    const rhombus = structureOfLayer(createRhombiDocument(), 0, 0)!;
    expect(rhombus.shapeRange![0]).toBeLessThanOrEqual(82);
    expect(rhombus.shapeRange![1]).toBeGreaterThanOrEqual(82);
  });

  it('framePathFor 造出来的路径外接半径正确，旋转对称阶与结构一致', () => {
    // 棱柱不在这里：它不是平面框（06-form-space.md §14），路径由 `prismPath` 造，
    // 同样的两项由 `prism.test.ts` 断言。`framePathFor` 对它显式抛错而不是硬凑一条路径。
    for (const s of enumerateStructures({ kinds: ['regular', 'spiked', 'rhombus'] })) {
      const path = framePathFor(s, 40, s.defaultShape);
      const geo = buildUnitGeometry({
        ...(base.units[0] as StripFrameUnit), path,
      });
      expect(geo.circumradiusMm).toBeCloseTo(40, 6);
      expect(frameRotationalOrder(path)).toBe(s.rotationalOrder);
    }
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

  /**
   * 把形态提成结构坐标之后，目录的头部整个换了人：**前八名全是尖角多边形**。
   * 这不是调参调出来的，是把 §10 第 2 条那一档接进搜索的直接后果——
   * 它一直在文档里写着「目前最好折的一个形状」，但搜索给不出来，只能手调。
   *
   * **一条被推翻的结论。** `sizeRange` 的上界原来是 1.15，那时目录里
   * `minCarrierRadiusMm` 最小的是正多边形，于是记下了「好折与能做小不是同一件事，
   * 要做小球仍选正多边形」。放开上界到 1.6 之后这条不成立了——
   * 尖角多边形的最优点大多落在 `s > 1.15`，被旧域**切掉了**，
   * 于是它们只能退到一个更差的点上，R_min 因此虚高。现在两项都是尖角领先。
   *
   * 教训不是「结论错了」，是**搜索域的边界会伪装成结论**：
   * 域内的最优点看上去就是最优点，没有任何东西提示它其实贴在墙上。
   */
  it('全流程给出的目录：尖角多边形在「好折」与「能做小」两项上都领先', () => {
    const { candidates, rejected } = searchForms(base);
    expect(candidates.length).toBeGreaterThanOrEqual(14);
    // 结果按 边长/最大宽 升序，越小越好折
    const order = candidates.map((c) => c.structure.id);
    expect(order.slice(0, 7).every((id) => id.includes('spike'))).toBe(true);
    expect(order[0]).toBe('faces/spike10');
    // 交付预设那个尖角三角形在目录里（linkingBudget 取 60 时它会被整个判没）
    expect(order).toContain('vertices/spike3');
    // R_min 最小的两个也是尖角
    const bySize = [...candidates].sort(
      (a, b) => a.metrics.minCarrierRadiusMm - b.metrics.minCarrierRadiusMm,
    );
    expect(bySize.slice(0, 2).every((c) => c.structure.unitKind === 'spiked')).toBe(true);
    // 最好的那个只要 R ≈ 22 mm——旧域（s ≤ 1.15）下同一个结构要 45 mm
    expect(bySize[0].metrics.minCarrierRadiusMm).toBeLessThan(30);
    // 而它确实用到了旧域外的尺寸
    expect(candidates.some((c) => c.coords.sizeFactor > 1.15)).toBe(true);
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

  /**
   * §5.3 记的是「30 正方形要 R ≈ 168 mm」——那是 `sizeRange` 上界还在 1.15 时量的。
   * 放开到 1.6 之后搜索找到 `s = 1.089` 的点，R_min 降到 79 mm。
   * 数变了，但这条用例守的东西没变：**尺寸后果要提前说**，
   * 而 30 正方形仍然是目录里最费球的几个之一（默认花球只要 36 mm）。
   */
  it('30 正方形要很大的球——尺寸后果必须提前说，而不是最后一步炸出来', () => {
    const { candidates } = searchForms(base, {
      domains: ['edges'], minSides: 4, maxSides: 4, kinds: ['regular'],
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].metrics.minCarrierRadiusMm).toBeGreaterThan(70);
    expect(candidates[0].metrics.edgePerWidth).toBeGreaterThan(20);
    // 比默认花球费得多：那是 36 mm
    const pentagon = searchForms(base, {
      domains: ['faces'], minSides: 5, maxSides: 5, kinds: ['regular'],
    }).candidates[0];
    expect(candidates[0].metrics.minCarrierRadiusMm)
      .toBeGreaterThan(pentagon.metrics.minCarrierRadiusMm * 2);
  }, 120000);

  it('搜索可取消，且取消后返回已经找到的部分', () => {
    let calls = 0;
    const { candidates } = searchForms(base, { shouldCancel: () => ++calls > 200 });
    // 完整目录是 16 个（三种形态）；取消必须让它停在半路
    expect(candidates.length).toBeLessThan(16);
  }, 60000);
});
