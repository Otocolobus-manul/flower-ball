/**
 * 纸带沿长度方向的 V 形折——交叉处的避让机制（替代早期的「局部扭转」方案）。
 *
 * 实物里纸带不是平的：整条纸带沿中心线折成 V 形截面（二面角 φ），
 * 于是横截面从「宽 w 的平面」变成「离脊线最远 w/2·sin(φ/2)、深 w/2·cos(φ/2) 的折槽」。
 * 折向有两种策略（`VFoldOrientation`）：
 *
 * - `outward`（基础花球的折法）：整条纸带山脊统一朝外、全长不翻转。
 *   交叉处上方那条把折槽开口对着下方那条的山脊，所需间距是「上方的槽深在公共法向上的投影」。
 *   能不能穿过完全取决于标称几何本身的交叉间距——折向帮不上忙，不够就只能改参数。
 * - `per-crossing`：折向逐交叉翻转，上下两条各朝远离对方的一侧折开，山脊对着山脊，
 *   只需要一个纸厚的间隙；代价是纸带上出现许多 crimp 翻转点。
 *
 * 三个几何事实决定了这里的实现：
 *
 * 1. 所需分离量可以精确算：交叉处两条纸带局部都是直棱柱，
 *    「沿 n 平移多少才不相交」等于两个横截面在 n 上投影的支撑函数之和（见 requiredSeparationAlong）。
 *    平纸带（φ = 180°）的退化情形正好是 `半宽 × sin(二面角)`，也就是旧实现里必须用扭转抵消的那一项。
 * 2. 折向沿纸带是**分段常量**：`per-crossing` 下同一条纸带在相邻交叉处可能需要相反的折向，
 *    翻转发生在两处交叉之间的中点；`outward` 下整条纸带只有一个折向，没有翻转点。
 * 3. 平折拐角处纸带也必须摊平（镜面平折要把整幅宽度压平），所以拐角同样是「摊平点」。
 *
 * 与位移一样，模板仍是平面展开图；但 V 折不是预览特效——中心折线会画进模板，
 * 折向（与 `per-crossing` 下的翻转位置）写进装配步骤。
 */
import type { Crossing, InstancePath } from './crossings.ts';
import type { ParitySolution } from './parity.ts';
import { add, cross, dot, normalize, scale, smoothstep, type Vec3 } from './math.ts';

/** 摊平（φ = 180°）的二面角 */
export const FLAT_ANGLE_RAD = Math.PI;
/** 摊平过渡区的标称半宽（mm）。纸不可能在零长度内从 V 变平。 */
export const FLAT_HALF_WINDOW_MM = 2.5;
/** 折向翻转两侧的可用弧长下限（mm）。低于它认为翻转折不出来。 */
export const MIN_FLIP_ROOM_MM = 3;

export type FoldSign = 1 | -1;

/** 摊平点：拐角（平折）与折向翻转点 */
export interface FlatPoint {
  readonly atMm: number;
  readonly halfWindowMm: number;
  readonly kind: 'corner' | 'flip';
}

export interface InstanceFold {
  readonly instanceIndex: number;
  readonly totalLengthMm: number;
  /** 目标二面角（弧度），180° 表示不折 */
  readonly targetAngleRad: number;
  readonly halfWidthMm: number;
  /** s = 0 处的折向 */
  readonly startSign: FoldSign;
  /** 折向翻转的弧长位置，升序；数量必为偶数（闭环） */
  readonly flipsAtMm: readonly number[];
  readonly flatPoints: readonly FlatPoint[];
}

export interface FoldFlipConflict {
  readonly instanceIndex: number;
  readonly atMm: number;
  readonly roomMm: number;
  readonly crossingKeys: readonly [string, string];
}

export interface FoldResolution {
  readonly byInstance: ReadonlyMap<number, InstanceFold>;
  readonly flipCount: number;
  readonly conflicts: readonly FoldFlipConflict[];
  readonly minFlipRoomMm: number;
}

/** 横截面尺寸：脊线到自由边的横向投影与折槽深度 */
export function foldSectionSize(angleRad: number, halfWidthMm: number): {
  lateralMm: number;
  depthMm: number;
} {
  const half = angleRad / 2;
  return {
    lateralMm: halfWidthMm * Math.sin(half),
    depthMm: halfWidthMm * Math.cos(half),
  };
}

/**
 * 弧长 s 处的折叠状态。
 *
 * - `angleRad` 只在**拐角**处回到 180°：镜面平折要把整幅宽度压平，纸带在那里确实是平的。
 * - `depthScale ∈ [-1, 1]` 表示折槽的有符号深度倍率。折向翻转不是「摊平再折回」，
 *   而是一个 crimp：两侧的 V 相同角度、开口相反，中间那一小段纸被折回自身，
 *   横向轮廓仍在 ±lateral 之内。所以翻转处让深度过零，而**不**让二面角回到 180°。
 */
export interface FoldState {
  readonly angleRad: number;
  readonly depthScale: number;
}

/** 由折叠状态得到截面的横向半宽与有符号深度 */
export function foldStateSection(state: FoldState, halfWidthMm: number): {
  lateralMm: number;
  signedDepthMm: number;
} {
  const { lateralMm, depthMm } = foldSectionSize(state.angleRad, halfWidthMm);
  return { lateralMm, signedDepthMm: depthMm * state.depthScale };
}

/**
 * 两个横截面沿 n 需要的分离量：A 在 +n 一侧时，
 * `max_i ⟨a_i, -n⟩ + max_j ⟨b_j, n⟩` 就是两条棱柱不相交所需的最小中心线间距
 * （Minkowski 差在 n 上的支撑函数；t_a、t_b 方向的分量对 n 的投影为 0，所以只剩这一维）。
 */
export function requiredSeparationAlong(
  sectionA: readonly Vec3[],
  sectionB: readonly Vec3[],
  n: Vec3,
  extraMm: number,
): number {
  const reach = (pts: readonly Vec3[], dir: Vec3): number => pts.reduce(
    (best, p) => Math.max(best, dot(p, dir)),
    -Infinity,
  );
  return reach(sectionA, scale(n, -1)) + reach(sectionB, n) + extraMm;
}

/** 环上两点的弧长距离 */
function cyclicDistance(a: number, b: number, total: number): number {
  const d = Math.abs(a - b);
  return total > 0 ? Math.min(d, total - d) : d;
}

/** 环上 a → b 的中点（按增长方向） */
function cyclicMidpoint(a: number, b: number, total: number): number {
  const forward = b >= a ? b - a : b - a + total;
  return (a + forward / 2) % total;
}

export function foldSignAt(fold: InstanceFold, s: number): FoldSign {
  const total = fold.totalLengthMm;
  const at = total > 0 ? ((s % total) + total) % total : s;
  let flips = 0;
  for (const f of fold.flipsAtMm) {
    if (f <= at) flips += 1;
  }
  return (flips % 2 === 0 ? fold.startSign : -fold.startSign) as FoldSign;
}

/** 弧长 s 处的二面角：拐角处摊平到 180°，离开过渡区后回到目标角 */
export function foldAngleAt(fold: InstanceFold, s: number): number {
  let weight = 1;
  for (const p of fold.flatPoints) {
    if (p.kind !== 'corner') continue;
    const d = cyclicDistance(s, p.atMm, fold.totalLengthMm);
    if (d >= p.halfWindowMm) continue;
    weight = Math.min(weight, smoothstep(0, p.halfWindowMm, d));
  }
  return FLAT_ANGLE_RAD - (FLAT_ANGLE_RAD - fold.targetAngleRad) * weight;
}

/** 弧长 s 处的有符号深度倍率：翻转点处过零，其余为 ±1 */
export function foldDepthScaleAt(fold: InstanceFold, s: number): number {
  let weight = 1;
  for (const p of fold.flatPoints) {
    if (p.kind !== 'flip') continue;
    const d = cyclicDistance(s, p.atMm, fold.totalLengthMm);
    if (d >= p.halfWindowMm) continue;
    weight = Math.min(weight, smoothstep(0, p.halfWindowMm, d));
  }
  return foldSignAt(fold, s) * weight;
}

export function foldStateAt(fold: InstanceFold, s: number): FoldState {
  return { angleRad: foldAngleAt(fold, s), depthScale: foldDepthScaleAt(fold, s) };
}

interface FoldRequest {
  readonly atMm: number;
  readonly sign: FoldSign;
  readonly crossingKey: string;
}

/**
 * 每处交叉两侧的理想折向：上方那条朝远离下方的一侧折，下方那条朝相反侧折。
 * 折向用「纸面法向的符号」表达（bisector = sign × planeNormal）。
 *
 * 注意 `crossing.normal` 始终由下方指向上方（signedSeparation 就是按它定义的），
 * 与 aOverB 无关；aOverB 决定的是**哪一条**在上。
 */
export function idealFoldSigns(
  crossing: Crossing,
  aOverB: boolean,
  planeNormals: readonly Vec3[],
): { a: FoldSign; b: FoldSign } {
  const n = crossing.normal;
  // 朝 +n 折所需的符号
  const towardUp = (index: number): FoldSign => (dot(planeNormals[index] ?? [0, 0, 1], n) >= 0 ? 1 : -1);
  const flip = (s: FoldSign): FoldSign => (s === 1 ? -1 : 1);
  return {
    a: aOverB ? towardUp(crossing.a) : flip(towardUp(crossing.a)),
    b: aOverB ? flip(towardUp(crossing.b)) : towardUp(crossing.b),
  };
}

/**
 * 解出每条纸带的折向。
 *
 * `fixedSignOf` 返回非 null 时（`outward` 策略）该实例的折向被钉死：
 * 全长同一个符号、没有翻转点，交叉处的让开只能靠标称几何的间距。
 * 返回 null 时（`per-crossing`）按每处交叉的理想折向解出翻转点。
 */
/**
 * 「山脊朝外」对应的折向符号。
 *
 * 截面里两翼落在 `sign × planeNormal` 一侧、山脊在中心线上（见 sectionAtArcLength），
 * 所以山脊朝外 = 两翼朝内 = `sign × planeNormal` 指向球心。
 */
export function outwardFoldSign(planeNormal: Vec3, outwardDir: Vec3): FoldSign {
  return dot(planeNormal, outwardDir) >= 0 ? -1 : 1;
}

export function resolveFoldOrientation(
  paths: readonly InstancePath[],
  crossings: readonly Crossing[],
  parity: ParitySolution,
  planeNormals: readonly Vec3[],
  targetAngleRadOf: (instanceIndex: number) => number,
  halfWidthOf: (instanceIndex: number) => number,
  fixedSignOf: (instanceIndex: number) => FoldSign | null = () => null,
): FoldResolution {
  const requests = new Map<number, FoldRequest[]>();
  crossings.forEach((c, index) => {
    const signs = idealFoldSigns(c, parity.aOverB[index] ?? true, planeNormals);
    push(requests, c.a, { atMm: c.sa, sign: signs.a, crossingKey: c.key });
    push(requests, c.b, { atMm: c.sb, sign: signs.b, crossingKey: c.key });
  });

  const byInstance = new Map<number, InstanceFold>();
  const conflicts: FoldFlipConflict[] = [];
  let flipCount = 0;
  let minFlipRoomMm = Infinity;

  for (const path of paths) {
    const total = path.totalLengthMm;
    // 开口路径的 s = 0 是自由端而不是拐角：那里没有平折，不该摊平
    const corners = path.segments
      .filter((_, i) => path.closed || i > 0)
      .map((seg) => seg.s0);
    const fixedSign = fixedSignOf(path.instanceIndex);
    const list = fixedSign !== null
      ? []
      : [...(requests.get(path.instanceIndex) ?? [])].sort((a, b) => a.atMm - b.atMm);

    const flipsAtMm: number[] = [];
    const flatPoints: FlatPoint[] = [];
    let startSign: FoldSign = fixedSign ?? 1;

    if (list.length > 0) {
      for (let i = 0; i < list.length; i++) {
        const cur = list[i];
        const next = list[(i + 1) % list.length];
        if (list.length === 1 || cur.sign === next.sign) continue;
        const at = cyclicMidpoint(cur.atMm, next.atMm, total);
        const room = cyclicDistance(cur.atMm, next.atMm, total) / 2;
        flipsAtMm.push(at);
        minFlipRoomMm = Math.min(minFlipRoomMm, room);
        if (room < MIN_FLIP_ROOM_MM) {
          conflicts.push({
            instanceIndex: path.instanceIndex,
            atMm: at,
            roomMm: room,
            crossingKeys: [cur.crossingKey, next.crossingKey],
          });
        }
        flatPoints.push({
          atMm: at,
          halfWindowMm: Math.max(0.5, Math.min(FLAT_HALF_WINDOW_MM, room * 0.6)),
          kind: 'flip',
        });
      }
      flipsAtMm.sort((a, b) => a - b);
      // s = 0 处的折向：由第一个请求反推，跨过的翻转点各取一次反号
      const first = list[0];
      const passed = flipsAtMm.filter((f) => f <= first.atMm).length;
      startSign = (passed % 2 === 0 ? first.sign : -first.sign) as FoldSign;
    }

    // 拐角同样摊平：镜面平折要把整幅宽度压平
    for (const at of corners) {
      const nearest = list.reduce(
        (best, r) => Math.min(best, cyclicDistance(at, r.atMm, total)),
        Infinity,
      );
      flatPoints.push({
        atMm: at,
        halfWindowMm: Math.max(0.5, Math.min(FLAT_HALF_WINDOW_MM, nearest * 0.6)),
        kind: 'corner',
      });
    }

    flipCount += flipsAtMm.length;
    byInstance.set(path.instanceIndex, {
      instanceIndex: path.instanceIndex,
      totalLengthMm: total,
      targetAngleRad: targetAngleRadOf(path.instanceIndex),
      halfWidthMm: halfWidthOf(path.instanceIndex),
      startSign,
      flipsAtMm,
      flatPoints,
    });
  }

  return { byInstance, flipCount, conflicts, minFlipRoomMm };
}

function push(map: Map<number, FoldRequest[]>, key: number, value: FoldRequest): void {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

/** 某条纸带在弧长 s、切向 tangent 处的横截面（相对脊线，含折向与局部二面角） */
export function sectionAtArcLength(
  fold: InstanceFold,
  planeNormal: Vec3,
  tangent: Vec3,
  s: number,
): Vec3[] {
  const { lateralMm, signedDepthMm } = foldStateSection(foldStateAt(fold, s), fold.halfWidthMm);
  const lateral = normalize(cross(planeNormal, tangent));
  const deep = scale(planeNormal, signedDepthMm);
  return [
    add(scale(lateral, lateralMm), deep),
    [0, 0, 0],
    add(scale(lateral, -lateralMm), deep),
  ];
}

/**
 * 每处交叉所需的中心线分离量。`extraMm` 是纸厚与安全间隙之和。
 * 折向已经让开时这个值接近 extraMm；折向相反时会大到必须靠位移或改参数解决。
 */
export function crossingSeparations(
  paths: readonly InstancePath[],
  crossings: readonly Crossing[],
  parity: ParitySolution,
  folds: ReadonlyMap<number, InstanceFold>,
  planeNormals: readonly Vec3[],
  safetyGapMm: number,
): number[] {
  const pathByIndex: InstancePath[] = [];
  for (const p of paths) pathByIndex[p.instanceIndex] = p;

  return crossings.map((c, index) => {
    const aOver = parity.aOverB[index] ?? true;
    const pathA = pathByIndex[c.a];
    const pathB = pathByIndex[c.b];
    const extra = (pathA.thicknessMm + pathB.thicknessMm) / 2 + safetyGapMm;
    const foldA = folds.get(c.a);
    const foldB = folds.get(c.b);
    const dirA = pathA.segments[c.aSeg]?.dir;
    const dirB = pathB.segments[c.bSeg]?.dir;
    if (!foldA || !foldB || !dirA || !dirB) return extra;
    const sectionA = sectionAtArcLength(foldA, planeNormals[c.a], dirA, c.sa);
    const sectionB = sectionAtArcLength(foldB, planeNormals[c.b], dirB, c.sb);
    // c.normal 由下方指向上方；requiredSeparationAlong 的第一个截面是上方那条
    const required = aOver
      ? requiredSeparationAlong(sectionA, sectionB, c.normal, extra)
      : requiredSeparationAlong(sectionB, sectionA, c.normal, extra);
    return Math.max(extra, required);
  });
}
