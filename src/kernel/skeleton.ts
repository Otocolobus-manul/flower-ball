/**
 * `skeletal-module` 单元几何（02-algorithms.md §4.2）。
 *
 * 与 `strip-frame` 的本质区别：骨架不是平面闭合回路。
 * 四面体的每个顶点上有三条棱汇聚，纸带在这里**不能**用镜面平折拐弯
 * （平折只能在纸带自身平面内转向），所以每条棱是一条独立的直纸带，
 * 顶点靠端头折片互锁——实物 FIT 就是这样做的（30 条杆件）。
 *
 * 局部坐标系必须与母体坐标系一致：十二面体的 20 个顶点里含立方体
 * `(±1,±1,±1)`，取它的交错顶点就是内接的正四面体，
 * 因此这里的顶点方向直接用 `(1,1,1)` 那一组，缩放由 `edgeLengthMm` 决定。
 */
import type { PolyhedralSkeletonPath } from '../domain/types.ts';
import { normalize, scale, sub, add, length, type Vec3 } from './math.ts';

export interface SkeletonSpec {
  /** 单元局部坐标下的顶点 */
  readonly vertices: readonly Vec3[];
  /** 棱（顶点下标对） */
  readonly edges: readonly (readonly [number, number])[];
  /** 同一顶点上两条棱之间的夹角（弧度） */
  readonly vertexEdgeAngleRad: number;
  /** 外接半径 / 棱长 */
  readonly circumradiusPerEdge: number;
}

/** 正四面体：立方体 (±1,±1,±1) 的交错顶点，棱长 = 2√2 × 单位 */
const TETRAHEDRON_DIRECTIONS: readonly Vec3[] = [
  [1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1],
];

export function skeletonSpec(path: PolyhedralSkeletonPath): SkeletonSpec {
  if (path.solid !== 'tetrahedron') {
    throw new Error(`未支持的骨架: ${String(path.solid)}`);
  }
  // |(1,1,1) − (1,−1,−1)| = 2√2，于是缩放系数 = 棱长 / (2√2)
  const k = path.edgeLengthMm / (2 * Math.SQRT2);
  const vertices = TETRAHEDRON_DIRECTIONS.map<Vec3>((v) => scale(v, k));
  const edges: [number, number][] = [];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) edges.push([i, j]);
  return {
    vertices,
    edges,
    // 正四面体同一顶点上两条棱的夹角是 60°（面是正三角形）
    vertexEdgeAngleRad: Math.PI / 3,
    circumradiusPerEdge: Math.sqrt(3) / (2 * Math.SQRT2),
  };
}

/**
 * 棱的纸面法向：纸带山脊沿棱，两翼对称地张在「棱中点的径向」两侧，
 * 所以纸面法向取棱中点方向（它已经与棱正交：正四面体棱中点在坐标轴上）。
 * 一般骨架下仍显式做一次正交化，不依赖这个巧合。
 */
export function edgePlaneNormal(a: Vec3, b: Vec3): Vec3 {
  const dir = normalize(sub(b, a));
  const mid = scale(add(a, b), 0.5);
  const radial = sub(mid, scale(dir, mid[0] * dir[0] + mid[1] * dir[1] + mid[2] * dir[2]));
  if (length(radial) < 1e-9) {
    // 退化：棱过球心。取任一与棱正交的方向，折向的正负由 outwardFoldSign 决定。
    const axis: Vec3 = Math.abs(dir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    return normalize(sub(axis, scale(dir, axis[0] * dir[0] + axis[1] * dir[1] + axis[2] * dir[2])));
  }
  return normalize(radial);
}
