/**
 * 位移后的窄相复检（02-algorithms.md §6.3 末段与 §7）。
 * 「逻辑上有上下关系」不等于厚纸几何一定有净空，因此位移后必须重新测量。
 *
 * 这里使用中心线代理而不是三角网格窄相：M1 的纸带是零厚度中性面 + 预览厚度，
 * 代理距离足以给出可解释的提示；网格 BVH 按 04-roadmap.md 在 M2 达到瓶颈时引入。
 *
 * 分层拒绝：路径包围盒 → 段包围盒 → 精确最近点，避免实例增多时退化。
 */
import type { Crossing, InstancePath, PathSegment } from './crossings.ts';
import { closestPointsBetweenSegments, dot, lerp, normalize, sub, type Vec3 } from './math.ts';

/** 沿路径弧长取点（闭合路径按总长取模） */
export function pointAtArcLength(path: InstancePath, s: number): Vec3 {
  const total = path.totalLengthMm;
  let target = total > 0 ? ((s % total) + total) % total : 0;
  for (const seg of path.segments) {
    if (target <= seg.lengthMm || seg === path.segments[path.segments.length - 1]) {
      const t = seg.lengthMm > 0 ? Math.min(1, target / seg.lengthMm) : 0;
      return lerp(seg.a, seg.b, t);
    }
    target -= seg.lengthMm;
  }
  return path.segments[0].a;
}

export interface ClearanceViolation {
  readonly a: number;
  readonly b: number;
  readonly point: Vec3;
  /** 实际净空（负值表示纸面互相侵入） */
  readonly clearanceMm: number;
  readonly requiredMm: number;
  readonly kind: 'non-design-overlap' | 'crossing-too-tight';
}

export interface ClearanceReport {
  readonly minNonDesignClearanceMm: number;
  readonly minCrossingClearanceMm: number;
  readonly violations: readonly ClearanceViolation[];
  readonly checkedPairs: number;
  readonly rejectedPairs: number;
}

interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

function boxOfSegment(seg: PathSegment): Box {
  return {
    min: [Math.min(seg.a[0], seg.b[0]), Math.min(seg.a[1], seg.b[1]), Math.min(seg.a[2], seg.b[2])],
    max: [Math.max(seg.a[0], seg.b[0]), Math.max(seg.a[1], seg.b[1]), Math.max(seg.a[2], seg.b[2])],
  };
}

function unionBox(boxes: readonly Box[]): Box {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    for (let i = 0; i < 3; i++) {
      if (b.min[i] < min[i]) min[i] = b.min[i];
      if (b.max[i] > max[i]) max[i] = b.max[i];
    }
  }
  return { min, max };
}

function boxesApart(a: Box, b: Box, margin: number): boolean {
  for (let i = 0; i < 3; i++) {
    if (a.min[i] - b.max[i] > margin || b.min[i] - a.max[i] > margin) return true;
  }
  return false;
}

/** 已登记的设计性交叉按实例对索引，避免每次线性扫描 */
function indexCrossings(crossings: readonly Crossing[]): Map<string, { sa: number; sb: number }[]> {
  const map = new Map<string, { sa: number; sb: number }[]>();
  for (const c of crossings) {
    const key = `${c.a}|${c.b}`;
    const list = map.get(key);
    if (list) list.push({ sa: c.sa, sb: c.sb });
    else map.set(key, [{ sa: c.sa, sb: c.sb }]);
  }
  return map;
}

const squaredDistance = (a: Vec3, b: Vec3): number => {
  const d = sub(a, b);
  return dot(d, d);
};

/** 两条开口路径重合的端点（骨架的顶点节点）。闭合回路没有端点。 */
function sharedEndpoints(a: InstancePath, b: InstancePath, toleranceMm = 1e-3): Vec3[] {
  if (a.closed || b.closed) return [];
  const ends = (p: InstancePath): Vec3[] => [
    p.segments[0].a, p.segments[p.segments.length - 1].b,
  ];
  const out: Vec3[] = [];
  for (const pa of ends(a)) {
    for (const pb of ends(b)) {
      if (squaredDistance(pa, pb) <= toleranceMm * toleranceMm) out.push(pa);
    }
  }
  return out;
}

export function measureClearance(
  paths: readonly InstancePath[],
  crossings: readonly Crossing[],
  requiredCrossingSeparationMm: readonly number[],
  windowMm = 12,
): ClearanceReport {
  const violations: ClearanceViolation[] = [];
  let minNonDesign = Infinity;
  let checkedPairs = 0;
  let rejectedPairs = 0;

  const segBoxes = paths.map((p) => p.segments.map(boxOfSegment));
  const pathBoxes = segBoxes.map(unionBox);
  const crossingIndex = indexCrossings(crossings);

  for (let i = 0; i < paths.length; i++) {
    for (let j = i + 1; j < paths.length; j++) {
      const pa = paths[i];
      const pb = paths[j];
      const required = pa.halfWidthMm + pb.halfWidthMm;
      const margin = required * 1.5;
      if (boxesApart(pathBoxes[i], pathBoxes[j], margin)) { rejectedPairs += 1; continue; }

      const designed = crossingIndex.get(`${pa.instanceIndex}|${pb.instanceIndex}`)
        ?? crossingIndex.get(`${pb.instanceIndex}|${pa.instanceIndex}`)?.map((c) => ({ sa: c.sb, sb: c.sa }))
        ?? [];
      // 共享端点是**设计性节点**（骨架单元的顶点），不是碰撞：
      // 那里两条纸带本来就靠在一起，靠折片互锁。
      const nodes = sharedEndpoints(pa, pb);

      for (let si = 0; si < pa.segments.length; si++) {
        for (let sj = 0; sj < pb.segments.length; sj++) {
          if (boxesApart(segBoxes[i][si], segBoxes[j][sj], margin)) { rejectedPairs += 1; continue; }
          const sa = pa.segments[si];
          const sb = pb.segments[sj];
          checkedPairs += 1;
          const closest = closestPointsBetweenSegments(sa.a, sa.b, sb.a, sb.b);
          if (closest.distance > margin) continue;
          const arcA = sa.s0 + closest.ta * sa.lengthMm;
          const arcB = sb.s0 + closest.tb * sb.lengthMm;
          const isDesigned = designed.some(
            (c) => Math.abs(c.sa - arcA) < windowMm && Math.abs(c.sb - arcB) < windowMm,
          );
          if (isDesigned) continue;
          // 节点附近两条纸带本来就贴在一起（它们在这里互锁），
          // 排除半径取与广相同一个 margin：出了这个范围才算真正的非设计接触。
          if (nodes.some((p) => squaredDistance(p, closest.pa) < margin * margin)) continue;
          const clearance = closest.distance - required;
          if (clearance < minNonDesign) minNonDesign = clearance;
          if (clearance < 0) {
            violations.push({
              a: pa.instanceIndex,
              b: pb.instanceIndex,
              point: closest.pa,
              clearanceMm: clearance,
              requiredMm: required,
              kind: 'non-design-overlap',
            });
          }
        }
      }
    }
  }

  const pathByIndex: InstancePath[] = [];
  for (const p of paths) pathByIndex[p.instanceIndex] = p;

  let minCrossing = Infinity;
  crossings.forEach((c, index) => {
    const required = requiredCrossingSeparationMm[index] ?? 0;
    const pa = pointAtArcLength(pathByIndex[c.a], c.sa);
    const pb = pointAtArcLength(pathByIndex[c.b], c.sb);
    const n = normalize(c.normal);
    const actual = Math.abs(dot(sub(pa, pb), n));
    const clearance = actual - required;
    if (clearance < minCrossing) minCrossing = clearance;
    if (clearance < 0) {
      violations.push({
        a: c.a, b: c.b, point: pa, clearanceMm: clearance, requiredMm: required,
        kind: 'crossing-too-tight',
      });
    }
  });

  return {
    minNonDesignClearanceMm: minNonDesign,
    minCrossingClearanceMm: minCrossing,
    violations,
    checkedPairs,
    rejectedPairs,
  };
}
