/**
 * 形状空间枚举与搜索（06-form-space.md §8）。
 *
 * 与 `bounded.ts` 的分工：
 * - `bounded.ts` 在**一个已知结构**（面锚点 + 正五边形）里带 seed 地采样参数并修复；
 * - 本文件回答上一层的问题——「花球还能长成什么样」，即枚举结构坐标本身。
 *
 * 分三层，每层可单独调用与测试：
 *
 * ```text
 * L1 enumerateStructures  离散、可穷举：(对称群, 轴轨道, 单元, 手性)
 * L2 searchCoords         薄可行集，只用中心线，不建网格：(相位 φ, 尺寸 s, 轴距 d)
 * L3 calibrateForm        用现有内核判定与标定：w_max / R_min / lk 谱 / 交替可解性
 * ```
 *
 * L2 只需要 `buildPlacements`（中心线）就能算判据，比 `buildModel` 便宜一到两个数量级；
 * 只有通过 L2 的代表点才进入 L3。这与 02-algorithms.md §1 的 L0/L1/L2 精度分级一致。
 */
import {
  ANCHOR_AXIS_ORDER, anchorsFor, compatibleSides, isOrbitFolded, type AnchorDomain,
} from '../kernel/anchors.ts';
import { buildCarrier, type Carrier } from '../kernel/carriers.ts';
import { buildModel, type DerivedModel } from '../kernel/build.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { formatLinkingSpectrum, linkingSpectrum, type LinkingSpectrum } from '../kernel/linking.ts';
import { closestPointsBetweenSegments, distance, length, type Vec3 } from '../kernel/math.ts';
import type { SymmetryGroupId } from '../kernel/symmetry.ts';
import { touchDocument } from '../domain/document.ts';
import { quantize } from '../domain/rng.ts';
import type { PaperBallDocument, StripFrameUnit } from '../domain/types.ts';

export const FORM_SEARCH_VERSION = 'form-search-v1';

/** 生成阶段不让时间戳进入候选评估 */
const FIXED_TIMESTAMP = '1970-01-01T00:00:00.000Z';

// ---------------------------------------------------------------------------
// L1 结构坐标
// ---------------------------------------------------------------------------

/**
 * 一个**结构**：改动它就换了一个形状，而不是同一个形状的微调。
 *
 * 手性不单独枚举：正 p 边形的镜像等于把相位取反，而相位在 `[0, 360/p)` 上整周扫描，
 * 镜像对因此以两个不同的相位出现（§5.1 第 2 条：相位 0° 与 36° 的 lk 谱只差一个符号）。
 * 它们由 lk 谱的符号在结构签名里区分，不会被去重合并。
 */
export interface FormStructure {
  readonly id: string;
  readonly symmetry: SymmetryGroupId;
  readonly anchorDomain: AnchorDomain;
  readonly sides: number;
  /** 锚点轴的阶 n；`carrier` 为 null */
  readonly axisOrder: number | null;
  /** 轨道是否折叠成「每个锚点一份」（相容律 n | p） */
  readonly folded: boolean;
  readonly anchorCount: number;
  /** 相位周期（度）= 360/p */
  readonly phasePeriodDeg: number;
  readonly label: string;
}

export interface EnumerateOptions {
  readonly domains?: readonly AnchorDomain[];
  readonly minSides?: number;
  readonly maxSides?: number;
  /**
   * true 时把不相容的 (域, p) 也枚举出来，标记为「完整轨道模式」。
   * 默认关闭：这些构型在当前尺寸域里必然自穿，只有用户明确要才生成。
   */
  readonly includeUnfolded?: boolean;
  readonly carrierFamily?: PaperBallDocument['carrier']['family'];
}

/** L1：枚举结构坐标。离散且可穷举，不需要任何数值搜索。 */
export function enumerateStructures(options: EnumerateOptions = {}): FormStructure[] {
  const domains = options.domains ?? (['faces', 'vertices', 'edges'] as const);
  const minSides = options.minSides ?? 3;
  const maxSides = options.maxSides ?? 10;
  const carrier = buildCarrier(options.carrierFamily ?? 'dodecahedron', 1);

  const out: FormStructure[] = [];
  for (const anchorDomain of domains) {
    if (anchorDomain === 'carrier') continue; // 骨架单元的结构由单元自己决定，不在这条枚举里
    const axisOrder = ANCHOR_AXIS_ORDER[anchorDomain];
    const anchorCount = anchorsFor(carrier.mesh, anchorDomain).length;
    for (let sides = minSides; sides <= maxSides; sides++) {
      const folded = isOrbitFolded(anchorDomain, sides);
      if (!folded && !options.includeUnfolded) continue;
      out.push({
        id: `${anchorDomain}/p${sides}`,
        symmetry: 'icosahedral-rotation',
        anchorDomain,
        sides,
        axisOrder,
        folded,
        anchorCount,
        phasePeriodDeg: 360 / sides,
        label: folded
          ? `${anchorCount} 个正 ${sides} 边形（${anchorDomain}）`
          : `正 ${sides} 边形完整轨道（${anchorDomain}，不折叠）`,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// L2 连续坐标
// ---------------------------------------------------------------------------

/**
 * 连续坐标，全部相对母体外接半径 R 归一化，因此与球的绝对大小无关。
 * - `sizeFactor` s：单元外接半径 / R；
 * - `distanceFactor` d：单元平面到球心的距离 / R。`d = 锚点半径/R` 就是「贴在锚点上」，
 *   `d = 0` 是「过球心」。文档里存的是 `radialOffsetMm = d·R − 锚点半径`。
 */
export interface FormCoords {
  readonly phaseDeg: number;
  readonly sizeFactor: number;
  readonly distanceFactor: number;
}

/** 只由中心线得出的量：L2 的全部判据都建立在它上面 */
export interface CenterlineSample {
  readonly instanceCount: number;
  readonly edgeLengthMm: number;
  /**
   * 不同分量中心线之间的**全局**最小距离（mm）。它是这类结构唯一的可用净空来源，
   * 决定纸带最大宽度与球的最小尺寸（§5.2）。
   */
  readonly minGapMm: number;
  /**
   * 全局最近点是否落在两条段的内部。
   *
   * §5.3 最后一条：20 六边形在扫描里最优点的最近距离出现在**拐角**处，
   * 它是「摆放」不是交织。所以这里不是「忽略贴角的接触去看别处」，
   * 而是「最紧的一处必须落在段内部」——否则整个构型作废：
   * 纸带在拐角处贴死，标称间距再大也做不出来。
   */
  readonly minAtInterior: boolean;
  /** minGapMm / 边长：可制作尺度的无量纲指标，越大越好折（§5.2） */
  readonly gapRatio: number;
}

/** 拐角保护带：最近点落在离段端点这么近的地方就不算「杆间距」 */
export const CORNER_GUARD_MM = 1.5;

/**
 * 只跑布置、不建网格地取出中心线样本。
 * 这是 L2 的内循环，`buildModel` 的所有其余工作（纸带、V 折、模板）在这里都不做。
 */
export function sampleCenterlines(doc: PaperBallDocument, carrier: Carrier): CenterlineSample {
  const { instances } = buildPlacements(doc, carrier);
  const loops = instances.map((i) => i.points);
  const edgeLengthMm = loops.length > 0 && loops[0].length > 1
    ? distance(loops[0][0], loops[0][1])
    : 0;

  let minGap = Infinity;
  let minAtInterior = false;
  for (let i = 0; i < loops.length; i++) {
    for (let j = i + 1; j < loops.length; j++) {
      const a = loops[i];
      const b = loops[j];
      for (let p = 0; p < a.length; p++) {
        const a0 = a[p];
        const a1 = a[(p + 1) % a.length];
        const lenA = distance(a0, a1);
        for (let q = 0; q < b.length; q++) {
          const b0 = b[q];
          const b1 = b[(q + 1) % b.length];
          const c = closestPointsBetweenSegments(a0, a1, b0, b1);
          if (c.distance >= minGap) continue;
          minGap = c.distance;
          const lenB = distance(b0, b1);
          minAtInterior = Math.min(c.ta, 1 - c.ta) * lenA > CORNER_GUARD_MM
            && Math.min(c.tb, 1 - c.tb) * lenB > CORNER_GUARD_MM;
        }
      }
    }
  }
  return {
    instanceCount: instances.length,
    edgeLengthMm,
    minGapMm: minGap,
    minAtInterior,
    gapRatio: edgeLengthMm > 0 && Number.isFinite(minGap) ? minGap / edgeLengthMm : 0,
  };
}

/** 中心线闭合回路，供 lk 计算使用 */
export function centerlineLoops(doc: PaperBallDocument, carrier: Carrier): Vec3[][] {
  return buildPlacements(doc, carrier).instances
    .filter((i) => i.closed)
    .map((i) => [...i.points]);
}

export interface ScanOptions {
  /** 相位采样数，覆盖 [0, 360/p) 一个周期 */
  readonly phaseCount?: number;
  readonly sizeRange?: readonly [number, number];
  readonly sizeSteps?: number;
  readonly distanceRange?: readonly [number, number];
  readonly distanceSteps?: number;
  /**
   * 粗扫后按 gapRatio 降序最多对多少个点算 lk（lk 是全对计算，比间距贵得多）。
   * 这是预算不是名额：排在前面的点被 lk 判为退化时会继续往下找，
   * 而不是就此宣告这个结构无解。
   */
  readonly linkingBudget?: number;
  /** 坐标下降细化轮数；0 表示只要粗扫结果 */
  readonly refineRounds?: number;
  readonly shouldCancel?: () => boolean;
}

const DEFAULT_SCAN: Required<Omit<ScanOptions, 'shouldCancel'>> = {
  phaseCount: 6,
  sizeRange: [0.45, 1.15],
  sizeSteps: 8,
  distanceRange: [0, 1.3],
  distanceSteps: 8,
  linkingBudget: 60,
  refineRounds: 2,
};

export interface CoordsResult {
  readonly coords: FormCoords;
  readonly sample: CenterlineSample;
  readonly linking: LinkingSpectrum;
  /** 粗扫共评估了多少个参数点 */
  readonly evaluated: number;
}

/**
 * L2：在一个结构里求连续坐标。
 *
 * 判据（§8）：
 * 1. 实例数等于结构预期（折叠了的轨道不能因为退化相位再折一次，否则不是同一个形状）；
 * 2. 最紧一处落在段内部（不是贴角，§5.3 最后一条）；
 * 3. 中心线不相交——由**多投影 lk 一致性**判定，比净空检查便宜；
 * 4. 每个分量至少与一个别的分量 lk ≠ 0（真的互锁，不是套在外面）。
 *
 * 目标函数是 `最小杆间距 / 边长`：它同时决定纸带最大宽度和球的最小尺寸（§5.2）。
 * 返回 `null` 表示这个结构在给定域里没有可行点。
 */
export function searchCoords(
  base: PaperBallDocument,
  structure: FormStructure,
  options: ScanOptions = {},
): CoordsResult | null {
  const opt = { ...DEFAULT_SCAN, ...options };
  const carrier = buildCarrier(base.carrier.family, base.carrier.circumradiusMm);
  const expected = structure.folded ? structure.anchorCount : 60;

  /**
   * L2 的内循环文档只用**一个**种子锚点。
   * 旋转群在面/顶点/棱锚点上都是传递的，所以一个种子的群轨道就是完整轨道，
   * 实例结果与 `anchorFilter: []` 逐字相同，但 `buildPlacements` 里的
   * 「锚点数 × 群阶」双重循环缩成「1 × 群阶」，粗扫因此快一到两个数量级。
   * L3 用的是完整文档（空 filter），交付的文档不带这个优化。
   */
  const scanDoc = (coords: FormCoords): PaperBallDocument =>
    formDocument(base, structure, coords, base.units[0]?.strip.widthMm ?? 5.5, [0]);

  let evaluated = 0;
  const evaluate = (coords: FormCoords): CenterlineSample | null => {
    evaluated += 1;
    const sample = sampleCenterlines(scanDoc(coords), carrier);
    // 实例数不符：要么轨道没折叠，要么过心相位下又折了一半——都是别的形状
    if (sample.instanceCount !== expected) return null;
    if (!Number.isFinite(sample.minGapMm) || sample.minGapMm <= 0) return null;
    // 最紧一处贴在拐角上：纸带在那里贴死，标称间距再大也做不出来
    if (!sample.minAtInterior) return null;
    return sample;
  };

  // ---- 粗扫 ----
  const scanned: { coords: FormCoords; sample: CenterlineSample }[] = [];
  for (let pi = 0; pi < opt.phaseCount; pi++) {
    if (options.shouldCancel?.()) return null;
    const phaseDeg = (structure.phasePeriodDeg * pi) / opt.phaseCount;
    for (let si = 0; si < opt.sizeSteps; si++) {
      const sizeFactor = lerp1(opt.sizeRange[0], opt.sizeRange[1], si, opt.sizeSteps);
      for (let di = 0; di < opt.distanceSteps; di++) {
        const distanceFactor = lerp1(opt.distanceRange[0], opt.distanceRange[1], di, opt.distanceSteps);
        const coords = { phaseDeg, sizeFactor, distanceFactor };
        const sample = evaluate(coords);
        if (sample) scanned.push({ coords, sample });
      }
    }
  }
  if (scanned.length === 0) return null;

  // ---- lk 过滤：按 gapRatio 降序逐个算，第一个通过的就是粗扫最优 ----
  scanned.sort((a, b) => b.sample.gapRatio - a.sample.gapRatio);
  const linkingOf = (coords: FormCoords): LinkingSpectrum =>
    linkingSpectrum(centerlineLoops(scanDoc(coords), carrier));
  let best: CoordsResult | null = null;
  for (const entry of scanned.slice(0, opt.linkingBudget)) {
    if (options.shouldCancel?.()) break;
    const linking = linkingOf(entry.coords);
    // degenerate = 中心线相交；!allLinked = 有分量只是套在外面，不是这个复合体的一员
    if (linking.degenerate || !linking.allLinked) continue;
    best = { coords: entry.coords, sample: entry.sample, linking, evaluated };
    break;
  }
  if (!best) return null;

  // ---- 局部细化：坐标下降，每轮把步长减半 ----
  let refined = best;
  let stepPhase = structure.phasePeriodDeg / opt.phaseCount / 2;
  let stepSize = (opt.sizeRange[1] - opt.sizeRange[0]) / opt.sizeSteps / 2;
  let stepDist = (opt.distanceRange[1] - opt.distanceRange[0]) / opt.distanceSteps / 2;
  for (let round = 0; round < opt.refineRounds; round++) {
    if (options.shouldCancel?.()) break;
    const neighbours: FormCoords[] = [
      { ...refined.coords, phaseDeg: refined.coords.phaseDeg + stepPhase },
      { ...refined.coords, phaseDeg: refined.coords.phaseDeg - stepPhase },
      { ...refined.coords, sizeFactor: refined.coords.sizeFactor + stepSize },
      { ...refined.coords, sizeFactor: refined.coords.sizeFactor - stepSize },
      { ...refined.coords, distanceFactor: refined.coords.distanceFactor + stepDist },
      { ...refined.coords, distanceFactor: Math.max(0, refined.coords.distanceFactor - stepDist) },
    ];
    for (const coords of neighbours) {
      const sample = evaluate(coords);
      if (!sample || sample.gapRatio <= refined.sample.gapRatio) continue;
      const linking = linkingOf(coords);
      if (linking.degenerate || !linking.allLinked) continue;
      refined = { coords, sample, linking, evaluated };
    }
    stepPhase /= 2;
    stepSize /= 2;
    stepDist /= 2;
  }
  return { ...refined, evaluated };
}

// ---------------------------------------------------------------------------
// 文档构造
// ---------------------------------------------------------------------------

/** 锚点到球心的距离（faces = 内切半径，vertices = 外接半径，edges = 中棱半径） */
export function anchorRadiusMm(carrier: Carrier, domain: AnchorDomain): number {
  const anchors = anchorsFor(carrier.mesh, domain);
  return anchors.length > 0 ? length(anchors[0].origin) : 0;
}

/**
 * 把 (结构, 连续坐标, 纸带宽) 变成一份完整的 PaperBallDocument。
 *
 * 尺寸放在单元的 `edgeLengthMm` 里而不是 `layer.scale`：模板与 BOM 直接读边长，
 * 把倍数留在层缩放里会让「同一个边长有两种写法」。
 *
 * 只有边长量化（到 0.1 mm）：它是模板与 BOM 直接读的材料尺寸，且没有任何
 * 折叠退化依赖它。相位与径向偏移保持精确，理由见下面 layer 处的注释。
 * L2 与 L3 的每一次评估都经过这个函数，所以指标描述的始终是真正交付的那份几何。
 *
 * 交织模式固定为 `none`（§6：复合体的上下关系是几何给定的，没有自由度）；
 * 「是否存在一致的交替解」由 L3 作为形状的**特征**记录，不当合格线。
 */
export function formDocument(
  base: PaperBallDocument,
  structure: FormStructure,
  coords: FormCoords,
  widthMm: number,
  anchorFilter: readonly number[] = [],
): PaperBallDocument {
  const baseUnit = base.units[0];
  if (!baseUnit || baseUnit.family !== 'strip-frame' || baseUnit.path.kind !== 'regular-polygon') {
    throw new Error(
      '形状搜索需要一份正多边形 strip-frame 单元作为模板：'
      + '骨架单元的结构由单元自身决定，一般多边形的形状本身不是可穷举的离散坐标',
    );
  }
  const R = base.carrier.circumradiusMm;
  const carrier = buildCarrier(base.carrier.family, R);
  const anchorR = anchorRadiusMm(carrier, structure.anchorDomain);
  const circumradiusMm = coords.sizeFactor * R;
  // 量化到 0.1 mm：与 bounded.ts 一样，文档里不留一串没有意义的小数。
  // L2 与 L3 用的是同一个 formDocument，所以量化对搜索与标定是一致的，
  // 而细化步长（毫米量级）远大于量化步长，不会把坐标下降卡在平台上。
  const edgeLengthMm = quantize(2 * circumradiusMm * Math.sin(Math.PI / structure.sides), 0.1);

  const unit: StripFrameUnit = {
    ...baseUnit,
    id: 'unit_form',
    label: `正${structure.sides}边形纸带框`,
    path: { kind: 'regular-polygon', sides: structure.sides, edgeLengthMm },
    strip: { ...baseUnit.strip, widthMm },
  };
  return {
    ...base,
    id: `${base.id}_${structure.id.replace('/', '_')}`,
    name: `${structure.label} · φ${coords.phaseDeg.toFixed(1)}°`,
    createdAt: FIXED_TIMESTAMP,
    updatedAt: FIXED_TIMESTAMP,
    units: [unit],
    placements: [{
      id: 'placement_main',
      label: structure.label,
      colorOffset: 0,
      anchorDomain: structure.anchorDomain,
      symmetry: structure.symmetry,
      anchorFilter: [...anchorFilter],
      layers: [{
        id: 'layer_0',
        unitId: unit.id,
        scale: 1,
        // d 是「单元平面到球心的距离 / R」，文档存的是相对锚点的偏移。
        // 这两个值**不能**量化：§4 的额外折叠（12 个五边形过心并成 6 个）
        // 要求单元平面精确过球心、相位精确落在对称值上。四舍五入 0.1 mm
        // 就会把那个结构悄悄变成另一个结构——显示上的小数点由 UI 去截。
        radialOffsetMm: coords.distanceFactor * R - anchorR,
        phaseDeg: coords.phaseDeg,
        handedness: 'right',
        colorIndex: 0,
        colorPerGroup: false,
      }],
    }],
    weave: { ...base.weave, mode: 'none' },
    provenance: undefined,
  };
}

// ---------------------------------------------------------------------------
// L3 判定与标定
// ---------------------------------------------------------------------------

/** 阻断「这个宽度折得出来」的诊断码。材料下限不在其中——它正是我们要标定的对象。 */
const BLOCKING_CODES = new Set([
  'vfold/outward-infeasible',
  'collision/non-design',
  'closure/twist',
]);

function feasibleAtWidth(
  base: PaperBallDocument,
  structure: FormStructure,
  coords: FormCoords,
  widthMm: number,
): DerivedModel | null {
  const model = buildModel(formDocument(base, structure, coords, widthMm));
  const blocked = model.diagnostics.some(
    (d) => d.severity === 'error' && BLOCKING_CODES.has(d.code),
  );
  return blocked ? null : model;
}

export interface FormMetrics {
  readonly instanceCount: number;
  readonly crossingCount: number;
  readonly edgeLengthMm: number;
  readonly minGapMm: number;
  readonly gapRatio: number;
  /** lk 谱的紧凑写法，例如 `-1:30,0:36` */
  readonly linkingSpectrum: string;
  /** 每个分量被链接的分量数的最小值 */
  readonly minLinkedCount: number;
  /** 二分出来的可行纸带宽上限（mm）；没有可行宽度时为 0 */
  readonly maxStripWidthMm: number;
  /** 边长 / 最大宽：≈8 好折，>20 要么球很大要么纸带很窄（§5.3 读法） */
  readonly edgePerWidth: number;
  /** 纸带宽取材料下限时倒推的最小母体外接半径（mm） */
  readonly minCarrierRadiusMm: number;
  /** 是否存在一致的交替解。这是形状的**特征**，不是合格线（§6）。 */
  readonly alternatingFeasible: boolean;
}

export interface FormCandidate {
  readonly structure: FormStructure;
  readonly coords: FormCoords;
  /** 结构签名：去重用这个，不用参数（§8） */
  readonly signature: string;
  /** 可直接载入编辑器与制作链路的完整文档，纸带宽已取到可行上限的安全折扣 */
  readonly document: PaperBallDocument;
  readonly metrics: FormMetrics;
}

export interface CalibrateOptions {
  /** 二分的宽度上界（mm） */
  readonly maxWidthMm?: number;
  readonly iterations?: number;
  /** 落到文档里的宽度 = w_max × 这个折扣，留一点余量 */
  readonly widthSafetyFactor?: number;
}

/**
 * L3：用现有内核判定与标定，不新增任何几何真相。
 *
 * `w_max` 二分「山脊朝外可行」的最大纸带宽——Hart 说过 snug fit 没有已知闭式方法，
 * 数值求解是正解不是偷懒（§5.2）。`R_min` 由它线性倒推：一切尺寸随 R 线性缩放。
 */
export function calibrateForm(
  base: PaperBallDocument,
  structure: FormStructure,
  coords: FormCoords,
  linking: LinkingSpectrum,
  sample: CenterlineSample,
  options: CalibrateOptions = {},
): FormCandidate | null {
  const maxWidth = options.maxWidthMm ?? 20;
  const iterations = options.iterations ?? 9;
  const safety = options.widthSafetyFactor ?? 0.85;

  // 下界必须自己可行，否则这个形状在任何纸带宽度下都做不出来
  const probeWidth = 0.5;
  if (!feasibleAtWidth(base, structure, coords, probeWidth)) return null;

  let lo = probeWidth;
  let hi = maxWidth;
  for (let i = 0; i < iterations; i++) {
    const mid = (lo + hi) / 2;
    if (feasibleAtWidth(base, structure, coords, mid)) lo = mid;
    else hi = mid;
  }
  const maxStripWidthMm = lo;
  const docWidth = Math.max(base.fabrication.minStripWidthMm, maxStripWidthMm * safety);

  // 指标在**交付宽度**上量，而不是二分过程中的某个中间宽度
  const document = touchDocument(formDocument(base, structure, coords, docWidth));
  const model = buildModel(document);
  // 互锁（lk ≠ 0）说明拓扑上分不开，但纸带之间还可能远得互不相交——
  // 那是「摆放」不是交织（§5.3 第 3 条 / §6）。交叉数为 0 的构型在这里淘汰。
  if (model.metrics.crossingCount === 0) return null;

  // 交替可解性是特征不是合格线：单独构建一次，不影响交付文档的 weave.mode
  const alternatingFeasible = buildModel({
    ...document,
    weave: { ...base.weave, mode: 'alternating' as const },
  }).parity.conflicts.length === 0;

  const edgeLengthMm = sample.edgeLengthMm;
  const metrics: FormMetrics = {
    instanceCount: model.metrics.instanceCount,
    crossingCount: model.metrics.crossingCount,
    edgeLengthMm,
    minGapMm: sample.minGapMm,
    gapRatio: sample.gapRatio,
    linkingSpectrum: formatLinkingSpectrum(linking),
    minLinkedCount: linking.linkedCount.length > 0 ? Math.min(...linking.linkedCount) : 0,
    maxStripWidthMm,
    edgePerWidth: maxStripWidthMm > 0 ? edgeLengthMm / maxStripWidthMm : Infinity,
    minCarrierRadiusMm: maxStripWidthMm > 0
      ? (base.carrier.circumradiusMm * base.fabrication.minStripWidthMm) / maxStripWidthMm
      : Infinity,
    alternatingFeasible,
  };
  return {
    structure,
    coords,
    signature: structureSignature(structure, model, metrics),
    document,
    metrics,
  };
}

/**
 * 结构签名（§8）：`(实例数, 每分量交叉数直方图, lk 谱, 轨道类型, 手性)`。
 * 用它去重，而不是用参数——同一个形状可以由多组参数到达。
 * 镜像对的 lk 谱只差符号，因此会成对保留而不是被合并。
 */
export function structureSignature(
  structure: FormStructure,
  model: DerivedModel,
  metrics: FormMetrics,
): string {
  const perInstance = new Map<number, number>();
  for (const c of model.crossings) {
    perInstance.set(c.a, (perInstance.get(c.a) ?? 0) + 1);
    perInstance.set(c.b, (perInstance.get(c.b) ?? 0) + 1);
  }
  const hist = new Map<number, number>();
  for (let i = 0; i < model.metrics.instanceCount; i++) {
    const k = perInstance.get(i) ?? 0;
    hist.set(k, (hist.get(k) ?? 0) + 1);
  }
  const histText = [...hist.entries()].sort((a, b) => a[0] - b[0]).map(([k, n]) => `${k}x${n}`).join(',');
  return [
    `n=${model.metrics.instanceCount}`,
    `x=${histText}`,
    `lk=${metrics.linkingSpectrum}`,
    `orbit=${structure.anchorDomain}/${structure.folded ? 'folded' : 'full'}`,
    `p=${structure.sides}`,
  ].join('|');
}

// ---------------------------------------------------------------------------
// 端到端
// ---------------------------------------------------------------------------

export interface FormSearchOptions extends EnumerateOptions, ScanOptions, CalibrateOptions {
  readonly shouldCancel?: () => boolean;
  /** 每处理完一个结构调用一次，供 UI 显示进度 */
  readonly onProgress?: (done: number, total: number, structure: FormStructure) => void;
}

export interface FormRejection {
  readonly structure: FormStructure;
  readonly reason: string;
}

export interface FormSearchResult {
  readonly candidates: readonly FormCandidate[];
  /** 枚举到但没有留下来的结构，附原因。它和候选一样是结果的一部分——
   *  「这个结构做不出来」本身就是形状空间的信息，不该被静默丢掉。 */
  readonly rejected: readonly FormRejection[];
}

/** 处理一个结构：L2 → L3。抽出来是为了让 `searchForms` 能在结构之间让出事件循环。 */
function searchOneStructure(
  base: PaperBallDocument,
  structure: FormStructure,
  options: FormSearchOptions,
  seen: Set<string>,
): FormCandidate | FormRejection {
  // 淘汰理由必须说成「在扫过的域里没找到」而不是「这个结构不存在」（06-form-space.md §5.3）：
  // v0.2 就是因为把一个粗扫最优点的失败写成结构性结论，把 20 六边形整个排除掉了，
  // 而它其实是一个能标定的形状。所以这里把扫过的域一并写进理由。
  const scanned = scanDomainText(structure, options);
  const found = searchCoords(base, structure, options);
  if (!found) return { structure, reason: `在扫过的域里没找到既互锁又不自穿的点（${scanned}）` };
  const candidate = calibrateForm(
    base, structure, found.coords, found.linking, found.sample, options,
  );
  if (!candidate) {
    return {
      structure,
      reason: `代表点（${scanned}）在任何纸带宽度下都折不出来，或纸带之间根本不相交`
        + '（是「摆放」不是交织）；换一个代表点可能仍有解',
    };
  }
  if (seen.has(candidate.signature)) {
    return { structure, reason: `与已有形状同构：${candidate.signature}` };
  }
  seen.add(candidate.signature);
  return candidate;
}

const isCandidate = (x: FormCandidate | FormRejection): x is FormCandidate => 'signature' in x;

/** 淘汰理由里附上扫过的域，读的人才知道这是「没找到」还是「不存在」 */
function scanDomainText(structure: FormStructure, options: ScanOptions): string {
  const o = { ...DEFAULT_SCAN, ...options };
  return `φ∈[0,${structure.phasePeriodDeg.toFixed(0)})° ×${o.phaseCount}`
    + ` · s∈[${o.sizeRange[0]},${o.sizeRange[1]}] ×${o.sizeSteps}`
    + ` · d∈[${o.distanceRange[0]},${o.distanceRange[1]}] ×${o.distanceSteps}`;
}

/** L1 → L2 → L3 全流程（同步）。结果按「好折程度」（边长/最大宽，越小越好）排序。 */
export function searchForms(
  base: PaperBallDocument,
  options: FormSearchOptions = {},
): FormSearchResult {
  const structures = enumerateStructures(options);
  const candidates: FormCandidate[] = [];
  const rejected: FormRejection[] = [];
  const seen = new Set<string>();

  structures.forEach((structure, i) => {
    if (options.shouldCancel?.()) return;
    const result = searchOneStructure(base, structure, options, seen);
    if (isCandidate(result)) candidates.push(result); else rejected.push(result);
    options.onProgress?.(i + 1, structures.length, structure);
  });
  candidates.sort((a, b) => a.metrics.edgePerWidth - b.metrics.edgePerWidth);
  return { candidates, rejected };
}

/**
 * 逐结构让出事件循环的版本。整趟搜索是十几秒的量级（每个结构约 2 秒），
 * 同步跑会把主线程钉死，进度与取消也就无从谈起。
 * 迁移到 Worker 后这里换成 postMessage，调用方不用改。
 */
export async function searchFormsAsync(
  base: PaperBallDocument,
  options: FormSearchOptions = {},
): Promise<FormSearchResult> {
  const structures = enumerateStructures(options);
  const candidates: FormCandidate[] = [];
  const rejected: FormRejection[] = [];
  const seen = new Set<string>();

  for (const [i, structure] of structures.entries()) {
    if (options.shouldCancel?.()) break;
    // 让出一次：单个结构内部仍是同步的，颗粒度就是一个结构
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    const result = searchOneStructure(base, structure, options, seen);
    if (isCandidate(result)) candidates.push(result); else rejected.push(result);
    options.onProgress?.(i + 1, structures.length, structure);
  }
  candidates.sort((a, b) => a.metrics.edgePerWidth - b.metrics.edgePerWidth);
  return { candidates, rejected };
}

/** 该锚点域下相容的边数，供 UI 直接使用 */
export { compatibleSides };

function lerp1(lo: number, hi: number, i: number, steps: number): number {
  return steps <= 1 ? lo : lo + ((hi - lo) * i) / (steps - 1);
}
