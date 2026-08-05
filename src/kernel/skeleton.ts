/**
 * `skeletal-module` 单元几何（02-algorithms.md §4.2，06-form-space.md §10 第 3 条）。
 *
 * 与 `strip-frame` 的本质区别：骨架不是平面闭合回路。
 * 顶点上有多条棱汇聚，纸带在这里**不能**用镜面平折拐弯
 * （平折只能在纸带自身平面内转向），所以每条棱是一条独立的直纸带，
 * 顶点靠端头折片互锁——实物 FIT 就是这样做的（30 条杆件）。
 *
 * 局部坐标系必须与母体坐标系一致，否则群作用不会给出干净的轨道：
 * - 四面体 / 立方体：十二面体的 20 个顶点里含立方体 `(±1,±1,±1)`，
 *   取它的交错顶点就是内接正四面体，取全部 8 个就是内接立方体；
 * - 八面体：顶点落在三条互相垂直的 **2 次轴**（十二面体的棱心方向就含坐标轴）上；
 * - 二十面体：顶点落在十二面体的**面心方向**上，即母体的对偶。
 *
 * 棱表、顶点夹角与外接半径都从顶点坐标**算**出来而不是硬编码：
 * 与 `carriers.ts` 的 `facesFromNormals` 同一个理由——硬编码的表会撒谎，
 * 而这里撒谎的后果是折片折线角错了、顶点锁不上。
 */
import type { PolyhedralSkeletonPath, SkeletonSolid } from '../domain/types.ts';
import { dot, normalize, scale, sub, add, distance, length, type Vec3 } from './math.ts';

export interface SkeletonSpec {
  /** 单元局部坐标下的顶点 */
  readonly vertices: readonly Vec3[];
  /** 棱（顶点下标对） */
  readonly edges: readonly (readonly [number, number])[];
  /** 同一顶点上两条**相邻**棱之间的夹角（弧度） */
  readonly vertexEdgeAngleRad: number;
  /** 每个顶点上汇聚的棱数 */
  readonly vertexDegree: number;
  /** 外接半径 / 棱长 */
  readonly circumradiusPerEdge: number;
}

const PHI = (1 + Math.sqrt(5)) / 2;

/**
 * 各骨架的顶点方向（未归一化）。坐标系与 `carriers.ts` 的十二面体逐字一致，
 * 因此它们在十二面体旋转群下的轨道分别是 5 / 5 / 5 / 1 份，由测试守着。
 */
function solidVertices(solid: SkeletonSolid): Vec3[] {
  switch (solid) {
    case 'tetrahedron':
      // 立方体 (±1,±1,±1) 的交错顶点
      return [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
    case 'cube': {
      const out: Vec3[] = [];
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) out.push([x, y, z]);
      return out;
    }
    case 'octahedron':
      // 三条互相垂直的 2 次轴：十二面体的棱心方向含坐标轴
      return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    case 'icosahedron': {
      // 母体的对偶：顶点落在十二面体的 12 个面心方向上
      const out: Vec3[] = [];
      for (const a of [-1, 1]) for (const b of [-1, 1]) {
        out.push([0, a * PHI, b]);
        out.push([a, 0, b * PHI]);
        out.push([a * PHI, b, 0]);
      }
      return out;
    }
  }
}

/** 棱 = 距离等于最近邻距离的那些顶点对。凸正多面体上这与「面的边」等价。 */
function edgesFromVertices(vertices: readonly Vec3[], tolerance = 1e-9): [number, number][] {
  let shortest = Infinity;
  for (let i = 0; i < vertices.length; i++) {
    for (let j = i + 1; j < vertices.length; j++) {
      shortest = Math.min(shortest, distance(vertices[i], vertices[j]));
    }
  }
  const edges: [number, number][] = [];
  for (let i = 0; i < vertices.length; i++) {
    for (let j = i + 1; j < vertices.length; j++) {
      if (distance(vertices[i], vertices[j]) <= shortest * (1 + tolerance)) edges.push([i, j]);
    }
  }
  return edges;
}

const cache = new Map<SkeletonSolid, Omit<SkeletonSpec, 'vertices'> & { unit: Vec3[] }>();

function specAtUnitEdgeLength(solid: SkeletonSolid): Omit<SkeletonSpec, 'vertices'> & { unit: Vec3[] } {
  const cached = cache.get(solid);
  if (cached) return cached;
  const raw = solidVertices(solid);
  const edges = edgesFromVertices(raw);
  if (edges.length === 0) throw new Error(`骨架 ${solid} 没有棱`);
  const rawEdgeLength = distance(raw[edges[0][0]], raw[edges[0][1]]);
  // 归一化到棱长 1，之后乘以 edgeLengthMm 即可
  const unit = raw.map<Vec3>((v) => scale(v, 1 / rawEdgeLength));

  // 顶点 0 上两条相邻棱的最小夹角：折片要贴到相邻那条棱上，读的就是它
  const atVertex0 = edges.filter(([i, j]) => i === 0 || j === 0)
    .map(([i, j]) => normalize(sub(unit[i === 0 ? j : i], unit[0])));
  let vertexEdgeAngleRad = Math.PI;
  for (let i = 0; i < atVertex0.length; i++) {
    for (let j = i + 1; j < atVertex0.length; j++) {
      vertexEdgeAngleRad = Math.min(
        vertexEdgeAngleRad,
        Math.acos(Math.max(-1, Math.min(1, dot(atVertex0[i], atVertex0[j])))),
      );
    }
  }
  const spec = {
    edges,
    vertexEdgeAngleRad,
    vertexDegree: atVertex0.length,
    circumradiusPerEdge: length(unit[0]),
    unit,
  };
  cache.set(solid, spec);
  return spec;
}

export function skeletonSpec(path: PolyhedralSkeletonPath): SkeletonSpec {
  const spec = specAtUnitEdgeLength(path.solid);
  return {
    vertices: spec.unit.map<Vec3>((v) => scale(v, path.edgeLengthMm)),
    edges: spec.edges,
    vertexEdgeAngleRad: spec.vertexEdgeAngleRad,
    vertexDegree: spec.vertexDegree,
    circumradiusPerEdge: spec.circumradiusPerEdge,
  };
}

/** 该骨架的棱数（= 一份拷贝有几条纸带），供 UI 与文档说明使用 */
export function skeletonEdgeCount(solid: SkeletonSolid): number {
  return specAtUnitEdgeLength(solid).edges.length;
}

/** 棱长 / 外接半径：顶点要落在母体外接球上时用它换算 */
export function skeletonEdgePerCircumradius(solid: SkeletonSolid): number {
  return 1 / specAtUnitEdgeLength(solid).circumradiusPerEdge;
}

/**
 * 棱的纸面法向：纸带山脊沿棱，两翼对称地张在「棱中点的径向」两侧，
 * 所以纸面法向取棱中点方向（正四面体上它已经与棱正交）。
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
