/**
 * Gauss linking number（06-form-space.md §5.1）。
 *
 * 折线上的 linking number 是**精确**的，不需要数值积分：取一个一般位置的投影方向，
 * 把两条回路之间的交叉按上下关系记 ±1 求和再除以 2 即可。
 *
 * 用途与限制（与 02-algorithms.md §6.4 一致）：
 * - `lk ≠ 0` **证明**两条回路不能在不相交的连续变形下分开——用来**确认**互锁；
 * - `lk = 0` **不能**反证未链接（Whitehead link 的 lk 就是 0），因此它不用来否定。
 *
 * 额外的副产品：同一对回路在几个不同投影方向下算出的 lk 必须一致。
 * 不一致说明两条中心线真的相交了（lk 在相交构型上无定义），
 * 于是它成了一个**不用建网格的退化检测器**，比净空检查便宜得多。
 */
import { closestPointsBetweenSegments, cross, dot, normalize, type Vec3 } from './math.ts';

/** 投影方向与某条弦几乎平行时判为退化 */
const PARALLEL_EPS = 1e-9;
/** 交叉点落在段端点上判为退化（一般位置的投影方向不会碰到） */
const PARAM_EPS = 1e-7;
/** 两条中心线在投影上重合、深度差小于该值时判为相交 */
const DEPTH_EPS = 1e-6;

/**
 * 默认投影方向：三个互不平行、且不落在十二面体任何对称轴上的一般位置方向。
 * 固定成常量而不是随机取，保证同一份文档每次算出同样的结果。
 */
export const DEFAULT_PROJECTION_DIRECTIONS: readonly Vec3[] = [
  normalize([0.3131, 0.5717, 0.7581]),
  normalize([-0.6421, 0.2313, 0.7307]),
  normalize([0.4817, -0.7129, 0.5093]),
];

/** 单次投影的结果：`null` 表示该方向下构型退化（相交或交叉落在端点上） */
export function linkingNumberInDirection(
  a: readonly Vec3[],
  b: readonly Vec3[],
  viewDir: Vec3,
): number | null {
  const w = normalize(viewDir);
  // 与 w 最不平行的坐标轴做辅助向量，得到右手系 (u, v, w)
  const aux: Vec3 = Math.abs(w[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(aux, w));
  const v = cross(w, u);

  const project = (pts: readonly Vec3[]): [number, number, number][] =>
    pts.map((p) => [dot(p, u), dot(p, v), dot(p, w)]);
  const pa = project(a);
  const pb = project(b);

  let signSum = 0;
  for (let i = 0; i < pa.length; i++) {
    const a0 = pa[i];
    const a1 = pa[(i + 1) % pa.length];
    const rx = a1[0] - a0[0];
    const ry = a1[1] - a0[1];
    for (let j = 0; j < pb.length; j++) {
      const b0 = pb[j];
      const b1 = pb[(j + 1) % pb.length];
      const sx = b1[0] - b0[0];
      const sy = b1[1] - b0[1];
      const denom = rx * sy - ry * sx;
      // 投影后平行：一般位置下不会发生，真发生时该方向不可用
      if (Math.abs(denom) < PARALLEL_EPS) continue;
      const qx = b0[0] - a0[0];
      const qy = b0[1] - a0[1];
      const t = (qx * sy - qy * sx) / denom;
      const s = (qx * ry - qy * rx) / denom;
      if (t < -PARAM_EPS || t > 1 + PARAM_EPS || s < -PARAM_EPS || s > 1 + PARAM_EPS) continue;
      // 交叉恰好落在端点上：这个方向下的计数不可靠
      if (t < PARAM_EPS || t > 1 - PARAM_EPS || s < PARAM_EPS || s > 1 - PARAM_EPS) return null;

      const depthA = a0[2] + t * (a1[2] - a0[2]);
      const depthB = b0[2] + s * (b1[2] - b0[2]);
      if (Math.abs(depthA - depthB) < DEPTH_EPS) return null; // 中心线相交
      // 上方那条的方向与下方那条的方向组成右手系时记 +1
      signSum += (depthA > depthB ? 1 : -1) * Math.sign(denom);
    }
  }
  // 跨分量交叉数必为偶数；奇数说明有交叉被端点/平行判据漏掉了
  if (signSum % 2 !== 0) return null;
  return signSum / 2;
}

export interface LinkingResult {
  /** 所有投影方向一致时的 linking number；退化或不一致时为 null */
  readonly value: number | null;
  /**
   * true 表示这对回路在某个方向下退化，或几个方向给出互相矛盾的结果——
   * 两者都意味着中心线相交，构型应当直接淘汰（§5.1 第 3 条）。
   */
  readonly degenerate: boolean;
}

/**
 * 多投影一致的 linking number。
 * 两条回路都必须是闭合折线（首点不重复）；开口路径上 lk 无定义。
 */
export function linkingNumber(
  a: readonly Vec3[],
  b: readonly Vec3[],
  directions: readonly Vec3[] = DEFAULT_PROJECTION_DIRECTIONS,
): LinkingResult {
  let agreed: number | null = null;
  for (const dir of directions) {
    const lk = linkingNumberInDirection(a, b, dir);
    if (lk === null) return { value: null, degenerate: true };
    if (agreed === null) agreed = lk;
    else if (agreed !== lk) return { value: null, degenerate: true };
  }
  return { value: agreed, degenerate: false };
}

export interface LinkingSpectrum {
  /** `lk` 值 → 出现的分量对数，按 lk 升序。直方图统计**全部**分量对，不看捆。 */
  readonly histogram: readonly (readonly [number, number])[];
  /** 每个分量与多少个**捆外**分量 lk ≠ 0（不分捆时就是「别的分量」） */
  readonly linkedCount: readonly number[];
  /** 存在至少一处中心线相交（多投影不一致） */
  readonly degenerate: boolean;
  /** 所有分量都至少与一个捆外分量互锁 */
  readonly allLinked: boolean;
}

/**
 * 整个复合体的 lk 谱。分量数是几十的量级、每条回路只有几个顶点，
 * 因此这里直接做 O(n²) 的全对计算，不引入 broad phase。
 *
 * 一发现退化就立刻返回：调用方（形状搜索）只需要「这个构型能不能要」这一位信息。
 *
 * ### 捆（bundle）
 *
 * `bundleKeys[i]` 把回路分组：**同一根锚点轴上的一摞同心层属于同一个捆**
 * （06-form-space.md §12）。一摞平行框是互相套着的，`lk` 恒为 0，
 * 但那不构成「它没锁进这个复合体」的证据——套在一起本来就算不出非零 lk。
 *
 * 因此判据放宽的**只有**捆内那一档：`linkedCount` 与 `allLinked` 只统计
 * **跨捆**的非零 lk，于是「每条回路都必须真的锁进这个复合体里」这条要求原样保留——
 * 一条谁也锁不住的浮层仍然会让 `allLinked` 为假。
 *
 * **它到目前为止没有救回任何构型。** 加这条时的预期是不分捆会把堆叠整片判死；
 * 实测 368 个堆叠点（vertices/p3 与 faces/p5，k = 2 和 3）两种算法逐点同结论，
 * 由 `stack.test.ts` 固化。留着是因为语义上对——捆内的 0 不该被读成否定证据——
 * 不是因为它解锁了什么。真正挡住堆叠的是另一条判据把平行段误判成贴角。
 *
 * 不传 `bundleKeys` 时每条回路自成一捆，结果与旧实现逐字相同。
 *
 * ### 捆与分量是两层，不能合并
 *
 * `componentKeys` 标的是**同一个刚体**（06-form-space.md §13 的融合分量）。
 * 一个四面体骨架的三条基本回路两两共用棱，中心线在顶点上相接——
 * lk 在相接的曲线上**按定义**就没有值，这不是构型退化。所以同分量的回路对
 * 直接跳过，不参与直方图、也不触发 `degenerate`。
 *
 * 捆（`bundleKeys`）比分量松：一摞同心层是三个**互不接触**的独立刚体，
 * 它们之间的 lk 算得出来、恒为 0，只是这个 0 不构成「没锁进复合体」的证据。
 * 所以捆只放宽 `allLinked` 的统计，不跳过计算——直方图里那些 0 是真实的观测。
 *
 * 把两者合并（同捆就跳过）会悄悄改掉堆叠文档的 lk 谱，
 * 而那个谱是 `structureSignature` 的一部分。
 */
export function linkingSpectrum(
  loops: readonly (readonly Vec3[])[],
  directions: readonly Vec3[] = DEFAULT_PROJECTION_DIRECTIONS,
  bundleKeys?: readonly string[],
  componentKeys?: readonly string[],
): LinkingSpectrum {
  const counts = new Map<number, number>();
  const linkedCount = new Array<number>(loops.length).fill(0);
  // 缺省：每条回路自成一捆/一个分量，于是「捆外」就是「别的分量」
  const bundleOf = (i: number): string => bundleKeys?.[i] ?? `#${i}`;
  const componentOf = (i: number): string => componentKeys?.[i] ?? `#${i}`;
  for (let i = 0; i < loops.length; i++) {
    for (let j = i + 1; j < loops.length; j++) {
      if (componentOf(i) === componentOf(j)) continue;
      const { value, degenerate } = linkingNumber(loops[i], loops[j], directions);
      if (degenerate || value === null) {
        return { histogram: [], linkedCount, degenerate: true, allLinked: false };
      }
      counts.set(value, (counts.get(value) ?? 0) + 1);
      if (value !== 0 && bundleOf(i) !== bundleOf(j)) {
        linkedCount[i] += 1;
        linkedCount[j] += 1;
      }
    }
  }
  return {
    histogram: [...counts.entries()].sort((x, y) => x[0] - y[0]),
    linkedCount,
    degenerate: false,
    allLinked: loops.length > 1 && linkedCount.every((c) => c > 0),
  };
}

/** 供签名与展示使用的紧凑写法，例如 `-1:30,0:36` */
export function formatLinkingSpectrum(spectrum: LinkingSpectrum): string {
  if (spectrum.degenerate) return 'degenerate';
  return spectrum.histogram.map(([lk, n]) => `${lk}:${n}`).join(',');
}

/** 两条闭合折线中心线之间的最小距离，用于调试与断言 */
export function polylineDistance(a: readonly Vec3[], b: readonly Vec3[]): number {
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      const c = closestPointsBetweenSegments(
        a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length],
      );
      if (c.distance < best) best = c.distance;
    }
  }
  return best;
}
