/**
 * 定向半边网格（02-algorithms.md §2.1）。
 * 母体从第一天就走通用半边接口，避免十二面体规则被写进 UI 或制作模块。
 */
import {
  cross, normalize, scale, sub, add, dot, length, type Vec3,
} from './math.ts';

export interface HalfEdge {
  readonly id: number;
  /** 起点顶点索引 */
  readonly origin: number;
  /** 对偶半边索引；-1 表示边界 */
  twin: number;
  /** 同一面上的下一条半边 */
  next: number;
  /** 所属面索引；-1 表示边界环 */
  readonly face: number;
  /** 无向边索引 */
  edge: number;
}

export interface MeshFace {
  readonly id: number;
  readonly halfEdge: number;
  readonly normal: Vec3;
  readonly centroid: Vec3;
  readonly faceType: string;
  /** 按环序排列的顶点索引，便于测试与导出 */
  readonly vertices: readonly number[];
}

export interface MeshEdge {
  readonly id: number;
  readonly halfEdgeA: number;
  /** -1 表示边界边 */
  readonly halfEdgeB: number;
}

export interface HalfEdgeMesh {
  readonly positions: readonly Vec3[];
  readonly halfEdges: readonly HalfEdge[];
  readonly faces: readonly MeshFace[];
  readonly edges: readonly MeshEdge[];
  /** 每个顶点的一条出射半边 */
  readonly vertexHalfEdge: readonly number[];
}

/** 面顶点环（逆时针看向外侧）构建半边网格。 */
export function buildHalfEdgeMesh(
  positions: readonly Vec3[],
  faceLoops: readonly (readonly number[])[],
  faceType = 'face',
): HalfEdgeMesh {
  const halfEdges: HalfEdge[] = [];
  const faces: MeshFace[] = [];
  const edges: MeshEdge[] = [];
  const vertexHalfEdge = new Array<number>(positions.length).fill(-1);
  const directed = new Map<string, number>();

  faceLoops.forEach((loop, faceIndex) => {
    if (loop.length < 3) throw new Error(`face ${faceIndex} 少于 3 个顶点`);
    const first = halfEdges.length;
    for (let i = 0; i < loop.length; i++) {
      const origin = loop[i];
      const id = first + i;
      halfEdges.push({ id, origin, twin: -1, next: first + ((i + 1) % loop.length), face: faceIndex, edge: -1 });
      if (vertexHalfEdge[origin] === -1) vertexHalfEdge[origin] = id;
      const key = `${origin}->${loop[(i + 1) % loop.length]}`;
      if (directed.has(key)) throw new Error(`重复的有向边 ${key}，输入不是定向流形`);
      directed.set(key, id);
    }
    faces.push({
      id: faceIndex,
      halfEdge: first,
      normal: newellNormal(loop.map((v) => positions[v])),
      centroid: polygonCentroid(loop.map((v) => positions[v])),
      faceType,
      vertices: [...loop],
    });
  });

  for (const he of halfEdges) {
    if (he.edge !== -1) continue;
    const to = halfEdges[he.next].origin;
    const twinId = directed.get(`${to}->${he.origin}`);
    const edgeId = edges.length;
    if (twinId === undefined) {
      he.twin = -1;
      he.edge = edgeId;
      edges.push({ id: edgeId, halfEdgeA: he.id, halfEdgeB: -1 });
    } else {
      const twin = halfEdges[twinId];
      he.twin = twinId;
      twin.twin = he.id;
      he.edge = edgeId;
      twin.edge = edgeId;
      edges.push({ id: edgeId, halfEdgeA: he.id, halfEdgeB: twinId });
    }
  }

  return { positions, halfEdges, faces, edges, vertexHalfEdge };
}

/** Newell 法向：对非严格平面的面也稳定（02-algorithms.md §3.1） */
export function newellNormal(pts: readonly Vec3[]): Vec3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return normalize([nx, ny, nz]);
}

/** 面积加权质心；退化面回落到顶点平均 */
export function polygonCentroid(pts: readonly Vec3[]): Vec3 {
  const mean = pts.reduce<Vec3>((acc, p) => add(acc, p), [0, 0, 0]);
  const avg = scale(mean, 1 / pts.length);
  let area2 = 0;
  let acc: Vec3 = [0, 0, 0];
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = sub(pts[i], pts[0]);
    const b = sub(pts[i + 1], pts[0]);
    const w = length(cross(a, b));
    area2 += w;
    const tri = scale(add(add(pts[0], pts[i]), pts[i + 1]), 1 / 3);
    acc = add(acc, scale(tri, w));
  }
  if (area2 < 1e-12) return avg;
  return scale(acc, 1 / area2);
}

export interface MeshInvariantReport {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/**
 * 半边不变量检查（02-algorithms.md §2.1 与 §12.1）。
 * 供性质测试与母体导入使用；失败时不静默修复。
 */
export function checkMeshInvariants(mesh: HalfEdgeMesh): MeshInvariantReport {
  const problems: string[] = [];
  mesh.halfEdges.forEach((he) => {
    if (he.twin === -1) {
      problems.push(`半边 ${he.id} 没有 twin（存在边界）`);
      return;
    }
    const twin = mesh.halfEdges[he.twin];
    if (twin.twin !== he.id) problems.push(`twin.twin != self @ ${he.id}`);
    if (twin.origin !== mesh.halfEdges[he.next].origin) {
      problems.push(`twin 起点不一致 @ ${he.id}`);
    }
    if (twin.edge !== he.edge) problems.push(`twin 边索引不一致 @ ${he.id}`);
  });

  mesh.faces.forEach((face) => {
    const seen = new Set<number>();
    let cur = face.halfEdge;
    for (let i = 0; i <= mesh.halfEdges.length; i++) {
      if (seen.has(cur)) break;
      seen.add(cur);
      if (mesh.halfEdges[cur].face !== face.id) problems.push(`半边 ${cur} 面归属错误`);
      cur = mesh.halfEdges[cur].next;
      if (cur === face.halfEdge) break;
    }
    if (cur !== face.halfEdge) problems.push(`面 ${face.id} 的半边环未闭合`);
    if (seen.size !== face.vertices.length) problems.push(`面 ${face.id} 环长度异常`);
    // 面法向应朝外：质心方向与法向同侧（母体已平移到原点）
    if (dot(face.normal, face.centroid) <= 0) problems.push(`面 ${face.id} 法向未朝外`);
  });

  const v = mesh.positions.length;
  const e = mesh.edges.length;
  const f = mesh.faces.length;
  if (v - e + f !== 2) problems.push(`欧拉示性数 V-E+F=${v - e + f}，期望 2`);

  return { ok: problems.length === 0, problems };
}
