/**
 * 交叉候选检测（02-algorithms.md §6.1）与非设计性接近的分离。
 * 「预定交叉是连接/交织，其他穿透才是碰撞」——两者分开返回，不混为 mesh collision。
 */
import type { UnitInstance } from './placement.ts';
import type { WeaveProgram } from '../domain/types.ts';
import {
  add, closestPointsBetweenSegments, cross, distance, dot, normalize, scale, sub,
  type Vec3,
} from './math.ts';

export interface PathSegment {
  readonly instanceIndex: number;
  readonly segIndex: number;
  readonly a: Vec3;
  readonly b: Vec3;
  readonly dir: Vec3;
  /** 段起点处的累计弧长 */
  readonly s0: number;
  readonly lengthMm: number;
}

export interface InstancePath {
  readonly instanceIndex: number;
  readonly instanceId: string;
  readonly segments: readonly PathSegment[];
  readonly totalLengthMm: number;
  readonly closed: boolean;
  readonly halfWidthMm: number;
  readonly thicknessMm: number;
}

export interface Crossing {
  readonly key: string;
  /** A 是稳定 ID 较小的一方 */
  readonly a: number;
  readonly b: number;
  readonly aSeg: number;
  readonly bSeg: number;
  /** 沿各自路径的弧长参数 */
  readonly sa: number;
  readonly sb: number;
  readonly pa: Vec3;
  readonly pb: Vec3;
  readonly distanceMm: number;
  readonly angleRad: number;
  /** 交叉局部分离方向，已对齐整体外向 */
  readonly normal: Vec3;
  /** 当前 A 相对 B 沿 normal 的有符号分离量 */
  readonly signedSeparationMm: number;
}

export type NearMissReason = 'too-parallel' | 'near-endpoint';

export interface NearMiss {
  readonly a: number;
  readonly b: number;
  readonly point: Vec3;
  readonly distanceMm: number;
  readonly reason: NearMissReason;
  readonly requiredMm: number;
}

export function buildInstancePaths(
  instances: readonly UnitInstance[],
  widthOf: (instanceIndex: number) => number,
  thicknessOf: (instanceIndex: number) => number,
): InstancePath[] {
  return instances.map((inst) => {
    const n = inst.points.length;
    const count = inst.closed ? n : n - 1;
    const segments: PathSegment[] = [];
    let s = 0;
    for (let i = 0; i < count; i++) {
      const a = inst.points[i];
      const b = inst.points[(i + 1) % n];
      const len = distance(a, b);
      segments.push({
        instanceIndex: inst.index,
        segIndex: i,
        a,
        b,
        dir: normalize(sub(b, a)),
        s0: s,
        lengthMm: len,
      });
      s += len;
    }
    return {
      instanceIndex: inst.index,
      instanceId: inst.id,
      segments,
      totalLengthMm: s,
      closed: inst.closed,
      halfWidthMm: widthOf(inst.index) / 2,
      thicknessMm: thicknessOf(inst.index),
    };
  });
}

interface Bucketed {
  readonly seg: PathSegment;
  readonly min: Vec3;
  readonly max: Vec3;
}

/** 均匀空间哈希 broad phase，避免实例增多时退化成 O(n²) */
function broadPhasePairs(items: readonly Bucketed[], cellSize: number): [number, number][] {
  const grid = new Map<string, number[]>();
  const keys: string[][] = [];
  items.forEach((item, idx) => {
    const own: string[] = [];
    const lo = item.min.map((c) => Math.floor(c / cellSize));
    const hi = item.max.map((c) => Math.floor(c / cellSize));
    for (let x = lo[0]; x <= hi[0]; x++) {
      for (let y = lo[1]; y <= hi[1]; y++) {
        for (let z = lo[2]; z <= hi[2]; z++) {
          const key = `${x}/${y}/${z}`;
          own.push(key);
          const bucket = grid.get(key);
          if (bucket) bucket.push(idx); else grid.set(key, [idx]);
        }
      }
    }
    keys.push(own);
  });

  const seen = new Set<number>();
  const pairs: [number, number][] = [];
  items.forEach((_, i) => {
    for (const key of keys[i]) {
      for (const j of grid.get(key) ?? []) {
        if (j <= i) continue;
        const code = i * items.length + j;
        if (seen.has(code)) continue;
        seen.add(code);
        pairs.push([i, j]);
      }
    }
  });
  return pairs;
}

export interface CrossingResult {
  readonly crossings: readonly Crossing[];
  readonly nearMisses: readonly NearMiss[];
  readonly minNonCrossingDistanceMm: number;
  readonly broadPhasePairs: number;
}

export function detectCrossings(
  paths: readonly InstancePath[],
  instances: readonly UnitInstance[],
  weave: WeaveProgram,
): CrossingResult {
  const items: Bucketed[] = [];
  let maxTol = 0;
  for (const p of paths) {
    for (const seg of p.segments) items.push({ seg, min: minOf(seg.a, seg.b), max: maxOf(seg.a, seg.b) });
    maxTol = Math.max(maxTol, weave.crossingToleranceMm, p.halfWidthMm * 2);
  }
  const inflated: Bucketed[] = items.map((it) => ({
    seg: it.seg,
    min: [it.min[0] - maxTol, it.min[1] - maxTol, it.min[2] - maxTol],
    max: [it.max[0] + maxTol, it.max[1] + maxTol, it.max[2] + maxTol],
  }));
  const cellSize = Math.max(maxTol * 2, 5);
  const pairs = broadPhasePairs(inflated, cellSize);
  const pathByIndex: InstancePath[] = [];
  for (const p of paths) pathByIndex[p.instanceIndex] = p;

  const minAngle = (weave.minCrossingAngleDeg * Math.PI) / 180;
  const crossings = new Map<string, Crossing>();
  const nearMisses: NearMiss[] = [];
  let minNonCrossing = Infinity;

  for (const [i, j] of pairs) {
    const sa = items[i].seg;
    const sb = items[j].seg;
    if (sa.instanceIndex === sb.instanceIndex) {
      const path = pathByIndex[sa.instanceIndex];
      const n = path.segments.length;
      const d = Math.abs(sa.segIndex - sb.segIndex);
      if (d <= 1 || (path.closed && d === n - 1)) continue; // 相邻段不算交叉
    }
    const pathA = pathByIndex[sa.instanceIndex];
    const pathB = pathByIndex[sb.instanceIndex];
    // 有效容差不应小于两条纸带的半宽之和：纸面已经重叠时必须算作交叉候选
    const tol = Math.max(weave.crossingToleranceMm, pathA.halfWidthMm + pathB.halfWidthMm);

    const closest = closestPointsBetweenSegments(sa.a, sa.b, sb.a, sb.b);
    if (closest.distance > tol) continue;

    const cosA = Math.abs(dot(sa.dir, sb.dir));
    const angle = Math.acos(Math.min(1, cosA));
    const guard = weave.endpointGuardMm;
    const distToEndA = Math.min(closest.ta, 1 - closest.ta) * sa.lengthMm;
    const distToEndB = Math.min(closest.tb, 1 - closest.tb) * sb.lengthMm;

    if (angle < minAngle) {
      minNonCrossing = Math.min(minNonCrossing, closest.distance);
      nearMisses.push({
        a: sa.instanceIndex, b: sb.instanceIndex, point: mid(closest.pa, closest.pb),
        distanceMm: closest.distance, reason: 'too-parallel',
        requiredMm: pathA.halfWidthMm + pathB.halfWidthMm,
      });
      continue;
    }
    if (distToEndA < guard || distToEndB < guard) {
      minNonCrossing = Math.min(minNonCrossing, closest.distance);
      nearMisses.push({
        a: sa.instanceIndex, b: sb.instanceIndex, point: mid(closest.pa, closest.pb),
        distanceMm: closest.distance, reason: 'near-endpoint',
        requiredMm: pathA.halfWidthMm + pathB.halfWidthMm,
      });
      continue;
    }

    const idA = instances[sa.instanceIndex].id;
    const idB = instances[sb.instanceIndex].id;
    const aFirst = idA < idB || (idA === idB && sa.segIndex < sb.segIndex);
    const first = aFirst ? sa : sb;
    const second = aFirst ? sb : sa;
    const tFirst = aFirst ? closest.ta : closest.tb;
    const tSecond = aFirst ? closest.tb : closest.ta;
    const pFirst = aFirst ? closest.pa : closest.pb;
    const pSecond = aFirst ? closest.pb : closest.pa;

    const sFirst = first.s0 + tFirst * first.lengthMm;
    const sSecond = second.s0 + tSecond * second.lengthMm;
    const key = `${instances[first.instanceIndex].id}@${sFirst.toFixed(1)}#${instances[second.instanceIndex].id}@${sSecond.toFixed(1)}`;

    let normal = normalize(cross(first.dir, second.dir));
    const outward = normalize(mid(pFirst, pSecond));
    if (dot(normal, outward) < 0) normal = scale(normal, -1);

    crossings.set(key, {
      key,
      a: first.instanceIndex,
      b: second.instanceIndex,
      aSeg: first.segIndex,
      bSeg: second.segIndex,
      sa: sFirst,
      sb: sSecond,
      pa: pFirst,
      pb: pSecond,
      distanceMm: closest.distance,
      angleRad: angle,
      normal,
      signedSeparationMm: dot(sub(pFirst, pSecond), normal),
    });
  }

  return {
    crossings: [...crossings.values()].sort((x, y) => (x.key < y.key ? -1 : 1)),
    nearMisses,
    minNonCrossingDistanceMm: minNonCrossing,
    broadPhasePairs: pairs.length,
  };
}

const minOf = (a: Vec3, b: Vec3): Vec3 => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
const maxOf = (a: Vec3, b: Vec3): Vec3 => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
const mid = (a: Vec3, b: Vec3): Vec3 => scale(add(a, b), 0.5);
