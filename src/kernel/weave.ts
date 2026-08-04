/**
 * 把交织的拓扑顺序变成几何间隙（02-algorithms.md §6.3）。
 *
 * requiredSeparation 由 V 折截面决定（见 `vfold.ts` 的 `crossingSeparations`）：
 * 折向已经让开时它就是 (thicknessA + thicknessB) / 2 + safetyGap，
 * 折向仍朝着对方时还要加上折槽在公共法向上的投影。
 * 上层沿 +nCross、下层沿 -nCross 分配偏移，窗口用三次 smoothstep 平滑。
 * 窗口重叠时不做简单叠加：取权重最大的窗口，并把重叠情况作为「交叉过密」警告返回。
 *
 * 说明（与 01-architecture.md §9 的等级承诺一致）：位移只作用于 3D 预览与净空评估，
 * 模板仍使用零厚度标称中性面；位移量会作为诊断显示，超过阈值时提示人工确认。
 */
import type { WeaveProgram } from '../domain/types.ts';
import type { Crossing, InstancePath } from './crossings.ts';
import type { ParitySolution } from './parity.ts';
import { add, distance, dot, lerp, scale, smoothstep, sub, type Vec3 } from './math.ts';

export interface DisplacementWindow {
  readonly centerS: number;
  readonly halfWidthMm: number;
  readonly direction: Vec3;
  readonly amplitudeMm: number;
  readonly crossingKey: string;
}

export interface WeaveOverlapWarning {
  readonly instanceIndex: number;
  readonly crossingKeys: readonly [string, string];
  readonly gapMm: number;
  /** 该处需要的位移斜率（位移量 / 可用弧长），用于判断纸是否折得过急 */
  readonly slope: number;
}

/** 位移斜率超过该值才算「交叉过密」；纸带在数毫米内抬高零点几毫米是正常的 */
export const MAX_DISPLACEMENT_SLOPE = 0.1;

export interface WeaveResolution {
  /** 与 crossings 同序 */
  readonly requiredSeparationMm: readonly number[];
  readonly appliedDeltaMm: readonly number[];
  readonly windowsByInstance: ReadonlyMap<number, readonly DisplacementWindow[]>;
  readonly overlaps: readonly WeaveOverlapWarning[];
  readonly maxDisplacementMm: number;
}

export function resolveWeaveGeometry(
  paths: readonly InstancePath[],
  crossings: readonly Crossing[],
  solution: ParitySolution,
  weave: WeaveProgram,
  /** 与 crossings 同序的所需分离量（由 V 折截面算出） */
  separations: readonly number[],
): WeaveResolution {
  const pathByIndex: InstancePath[] = [];
  for (const p of paths) pathByIndex[p.instanceIndex] = p;

  const windows = new Map<number, DisplacementWindow[]>();
  const requiredSeparationMm: number[] = [];
  const appliedDeltaMm: number[] = [];
  let maxDisplacementMm = 0;

  crossings.forEach((c, index) => {
    const pathA = pathByIndex[c.a];
    const pathB = pathByIndex[c.b];
    const required = separations[index]
      ?? (pathA.thicknessMm + pathB.thicknessMm) / 2 + weave.safetyGapMm;
    requiredSeparationMm.push(required);

    const aOver = solution.aOverB[index] ?? true;
    // 目标有符号分离量：A 在上为 +required，否则 -required。
    // required 是**下限**不是等式：几何上已经在正确一侧且间距足够时不动它，
    // 否则会把本来分开的纸带反过来拽到一起，凭空制造变形。
    const current = c.signedSeparationMm;
    const target = aOver ? required : -required;
    const satisfied = aOver ? current >= required : current <= -required;
    const delta = satisfied ? 0 : target - current;
    appliedDeltaMm.push(delta);
    if (Math.abs(delta) < 1e-6) return;

    const half = delta / 2;
    pushWindow(windows, c.a, {
      centerS: c.sa,
      halfWidthMm: Math.max(pathA.halfWidthMm, 2),
      direction: c.normal,
      amplitudeMm: half,
      crossingKey: c.key,
    });
    pushWindow(windows, c.b, {
      centerS: c.sb,
      halfWidthMm: Math.max(pathB.halfWidthMm, 2),
      direction: c.normal,
      amplitudeMm: -half,
      crossingKey: c.key,
    });
    maxDisplacementMm = Math.max(maxDisplacementMm, Math.abs(half));
  });

  const overlaps: WeaveOverlapWarning[] = [];
  for (const [instanceIndex, list] of windows) {
    const total = pathByIndex[instanceIndex].totalLengthMm;
    const sorted = [...list].sort((a, b) => a.centerS - b.centerS);
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i];
      const next = sorted[(i + 1) % sorted.length];
      if (sorted.length < 2) break;
      let gap = next.centerS - cur.centerS;
      if (gap < 0) gap += total;
      const need = cur.halfWidthMm + next.halfWidthMm;
      if (gap >= need || gap <= 1e-6) continue;
      // 窗口重叠本身不是问题，纸带在几毫米内抬高零点几毫米完全可行；
      // 只有需要的位移斜率过大时才提示「交叉过密」。
      const slope = (Math.abs(cur.amplitudeMm) + Math.abs(next.amplitudeMm)) / gap;
      if (slope > MAX_DISPLACEMENT_SLOPE) {
        overlaps.push({
          instanceIndex,
          crossingKeys: [cur.crossingKey, next.crossingKey],
          gapMm: gap,
          slope,
        });
      }
    }
  }

  return { requiredSeparationMm, appliedDeltaMm, windowsByInstance: windows, overlaps, maxDisplacementMm };
}

function pushWindow(map: Map<number, DisplacementWindow[]>, key: number, w: DisplacementWindow): void {
  const list = map.get(key);
  if (list) list.push(w); else map.set(key, [w]);
}

/**
 * 对闭合折线重采样并施加位移场。原始顶点（折线角）保持为采样点，
 * 保证拐角位置与模板折线仍然一一对应。
 */
export function applyDisplacement(
  points: readonly Vec3[],
  closed: boolean,
  windows: readonly DisplacementWindow[],
  totalLengthMm: number,
  maxSampleSpacingMm = 3,
): Vec3[] {
  const n = points.length;
  const segCount = closed ? n : n - 1;
  const out: Vec3[] = [];
  let s = 0;
  for (let i = 0; i < segCount; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const len = distance(a, b);
    const steps = Math.max(1, Math.ceil(len / maxSampleSpacingMm));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const p = lerp(a, b, t);
      out.push(displace(p, s + t * len, windows, totalLengthMm));
    }
    s += len;
  }
  if (!closed) out.push(displace(points[n - 1], s, windows, totalLengthMm));
  return out;
}

function displace(p: Vec3, s: number, windows: readonly DisplacementWindow[], total: number): Vec3 {
  let bestWeight = 0;
  let best: DisplacementWindow | null = null;
  for (const w of windows) {
    let d = Math.abs(s - w.centerS);
    if (total > 0) d = Math.min(d, total - d);
    if (d >= w.halfWidthMm) continue;
    const weight = smoothstep(w.halfWidthMm, 0, d);
    if (weight > bestWeight) {
      bestWeight = weight;
      best = w;
    }
  }
  if (!best) return p;
  return add(p, scale(best.direction, best.amplitudeMm * bestWeight));
}

/** 位移后重新测量两条路径的最小距离，用于窄相复检。 */
export function minDistanceBetweenPolylines(a: readonly Vec3[], b: readonly Vec3[]): number {
  let min = Infinity;
  for (const pa of a) {
    for (const pb of b) {
      const d = dot(sub(pa, pb), sub(pa, pb));
      if (d < min) min = d;
    }
  }
  return Math.sqrt(min);
}
