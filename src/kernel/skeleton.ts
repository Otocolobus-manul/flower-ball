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
import type { SkeletonPath, SkeletonSolid } from '../domain/types.ts';
import { dot, normalize, scale, sub, add, distance, length, type Vec3 } from './math.ts';

export interface SkeletonSpec {
  /** 单元局部坐标下的顶点 */
  readonly vertices: readonly Vec3[];
  /** 棱（顶点下标对） */
  readonly edges: readonly (readonly [number, number])[];
  /**
   * 同一顶点上两条**相邻**棱之间的最小夹角（弧度），整个骨架取全局最小值。
   * 柏拉图立体上处处相同，一般图上它只是个概括——逐端的真值在 `edgeEndAngleRad` 里。
   */
  readonly vertexEdgeAngleRad: number;
  /**
   * 逐棱、逐端的折片基准角：`edgeEndAngleRad[e] = [在 edges[e][0] 端, 在 edges[e][1] 端]`。
   *
   * 折片要贴到该端**相邻的某一条**棱上，所以取那个顶点上与本棱夹角**最小**的邻棱
   * ——最小的那条最难塞进去，按它折出来的折片对别的邻棱只会更松。
   * 正四面体上 12 个值全是 60°，于是模板退化回一个标量；
   * 一般图上它们不同，模板必须逐端给角，否则折片角是错的而模板看不出来。
   */
  readonly edgeEndAngleRad: readonly (readonly [number, number])[];
  /** 顶点上汇聚的最大棱数。折片互锁的配方是按 3 条写的，超过就只能给警告 */
  readonly vertexDegree: number;
  /** 逐顶点的度数，供诊断定位到具体是哪个顶点 */
  readonly vertexDegrees: readonly number[];
  /** 外接半径 / 最长棱长 */
  readonly circumradiusPerEdge: number;
  /** 各端折片角是否全部相同（在 `ANGLE_EPS` 内）：真时模板可以只用一个标量 */
  readonly uniformEndAngles: boolean;
}

/** 折片角视为「相同」的容差（弧度）；0.01° 量级，远小于模板的角度容差 */
const ANGLE_EPS = 2e-4;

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

/**
 * 由「顶点表 + 棱表」求全部派生量。`polyhedral-skeleton` 与 `skeleton-graph`
 * 共用这一段——前者的顶点表由 `solidVertices` 生成，后者直接由文档给出，
 * 于是「硬编码的四面体」与「推导出来的四面体」走的是同一条代码路径，
 * 两者一致就成了一件可断言的事而不是一句承诺。
 */
function specFromGraph(
  vertices: readonly Vec3[],
  edges: readonly (readonly [number, number])[],
): Omit<SkeletonSpec, 'vertices'> {
  if (edges.length === 0) throw new Error('骨架没有棱');

  // 每个顶点上的邻棱方向，按棱下标索引
  const incident: { edge: number; dir: Vec3 }[][] = vertices.map(() => []);
  edges.forEach(([a, b], e) => {
    incident[a].push({ edge: e, dir: normalize(sub(vertices[b], vertices[a])) });
    incident[b].push({ edge: e, dir: normalize(sub(vertices[a], vertices[b])) });
  });

  /** 该端与同顶点其余邻棱的最小夹角；顶点上只有这一条棱时没有可贴的邻棱 */
  const angleAt = (vertexIndex: number, edgeIndex: number): number => {
    const here = incident[vertexIndex].find((x) => x.edge === edgeIndex)!;
    let best = Math.PI;
    let found = false;
    for (const other of incident[vertexIndex]) {
      if (other.edge === edgeIndex) continue;
      found = true;
      best = Math.min(best, Math.acos(Math.max(-1, Math.min(1, dot(here.dir, other.dir)))));
    }
    // 悬空端：没有邻棱可贴，折片无从谈起。给 π（折片角 0），
    // 由文档校验与制作编译器去拒绝，而不是在这里抛。
    return found ? best : Math.PI;
  };

  const edgeEndAngleRad = edges.map<readonly [number, number]>(
    ([a, b], e) => [angleAt(a, e), angleAt(b, e)],
  );
  const flat = edgeEndAngleRad.flat();
  const vertexEdgeAngleRad = flat.reduce((m, x) => Math.min(m, x), Math.PI);
  const uniformEndAngles = flat.every((x) => Math.abs(x - flat[0]) < ANGLE_EPS);
  const vertexDegrees = incident.map((list) => list.length);
  const longestEdge = edges.reduce(
    (m, [a, b]) => Math.max(m, distance(vertices[a], vertices[b])), 0,
  );
  const circumradius = vertices.reduce((m, v) => Math.max(m, length(v)), 0);

  return {
    edges,
    vertexEdgeAngleRad,
    edgeEndAngleRad,
    vertexDegree: vertexDegrees.reduce((m, d) => Math.max(m, d), 0),
    vertexDegrees,
    circumradiusPerEdge: longestEdge > 0 ? circumradius / longestEdge : 0,
    uniformEndAngles,
  };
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
  const spec = { ...specFromGraph(unit, edges), unit };
  cache.set(solid, spec);
  return spec;
}

export function skeletonSpec(path: SkeletonPath): SkeletonSpec {
  if (path.kind === 'skeleton-graph') {
    const vertices = path.verticesMm.map<Vec3>((v) => [v[0], v[1], v[2]]);
    return { vertices, ...specFromGraph(vertices, path.edges) };
  }
  const spec = specAtUnitEdgeLength(path.solid);
  return {
    vertices: spec.unit.map<Vec3>((v) => scale(v, path.edgeLengthMm)),
    edges: spec.edges,
    vertexEdgeAngleRad: spec.vertexEdgeAngleRad,
    edgeEndAngleRad: spec.edgeEndAngleRad,
    vertexDegree: spec.vertexDegree,
    vertexDegrees: spec.vertexDegrees,
    circumradiusPerEdge: spec.circumradiusPerEdge,
    uniformEndAngles: spec.uniformEndAngles,
  };
}

/**
 * 按比例整体缩放骨架：形状、顶点度数、各端折片角都不变，只改大小。
 * 与 `scaleFrameToEdgeLength` 是同一件事的骨架版——坐标 `s` 落到单元路径上时要用它。
 */
export function scaleSkeletonPath(path: SkeletonPath, factor: number): SkeletonPath {
  if (path.kind === 'polyhedral-skeleton') {
    return { ...path, edgeLengthMm: path.edgeLengthMm * factor };
  }
  return {
    ...path,
    verticesMm: path.verticesMm.map(([x, y, z]) => [x * factor, y * factor, z * factor] as const),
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
