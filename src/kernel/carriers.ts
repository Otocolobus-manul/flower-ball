/**
 * 母体骨架（Carrier）。
 * M1 只内置十二面体（ADR-002 / 04-roadmap.md §2），但构造流程是通用的：
 * 由「面法向集合 + 顶点集合」求面环，再交给通用半边网格。
 * M2 加入其余柏拉图多面体与棱柱时只需扩展 CARRIER_FAMILIES。
 */
import { buildHalfEdgeMesh, type HalfEdgeMesh } from './halfedge.ts';
import {
  cross, dot, length, normalize, projectOnPlane, scale, sub, type Vec3,
} from './math.ts';

export type CarrierFamily = 'dodecahedron';

export interface Carrier {
  readonly family: CarrierFamily;
  /** 外接球半径（顶点半径），毫米 */
  readonly circumradiusMm: number;
  /** 内切球半径（面心半径），毫米 */
  readonly inradiusMm: number;
  readonly mesh: HalfEdgeMesh;
}

const PHI = (1 + Math.sqrt(5)) / 2;

/** 生成十二面体的 20 个顶点与 12 个面法向（未归一化半径） */
function dodecahedronRawData(): { vertices: Vec3[]; normals: Vec3[] } {
  const vertices: Vec3[] = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) vertices.push([x, y, z]);
  const inv = 1 / PHI;
  for (const a of [-1, 1]) for (const b of [-1, 1]) {
    vertices.push([0, a * inv, b * PHI]);
    vertices.push([a * inv, b * PHI, 0]);
    vertices.push([a * PHI, 0, b * inv]);
  }

  // 面心方向是与该顶点集对偶的二十面体顶点方向。注意手性约定：
  // 必须取 (0,±φ,±1) 这一组循环，而不是 (0,±1,±φ)，否则与上面的顶点集不对偶。
  const normals: Vec3[] = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) {
    normals.push([0, a * PHI, b]);
    normals.push([a, 0, b * PHI]);
    normals.push([a * PHI, b, 0]);
  }
  return { vertices, normals };
}

const keyOf = (v: Vec3): string => v.map((c) => (Math.abs(c) < 1e-9 ? 0 : c).toFixed(6)).join(',');

/** 字典序比较，用于稳定 ID：保存重载后相位不会跳变（02-algorithms.md §3.1） */
function lexCompare(a: Vec3, b: Vec3): number {
  for (let i = 0; i < 3; i++) {
    const d = a[i] - b[i];
    if (Math.abs(d) > 1e-9) return d;
  }
  return 0;
}

/**
 * 由凸多面体的顶点集与面法向集求面环：
 * 属于某个面的顶点是在该法向上取得最大投影的那些顶点，再绕法向排序。
 * 比硬编码面索引表更不容易出错，也直接适用于后续柏拉图/棱柱母体。
 */
export function facesFromNormals(
  vertices: readonly Vec3[],
  normals: readonly Vec3[],
  tolerance = 1e-6,
): number[][] {
  return normals.map((rawN) => {
    const n = normalize(rawN);
    let best = -Infinity;
    for (const v of vertices) best = Math.max(best, dot(v, n));
    const onFace: number[] = [];
    vertices.forEach((v, i) => {
      if (Math.abs(dot(v, n) - best) <= tolerance * Math.max(1, Math.abs(best))) onFace.push(i);
    });
    if (onFace.length < 3) throw new Error('面上顶点少于 3 个，法向或顶点集不匹配');

    const centroid = scale(
      onFace.reduce<Vec3>((acc, i) => [acc[0] + vertices[i][0], acc[1] + vertices[i][1], acc[2] + vertices[i][2]], [0, 0, 0]),
      1 / onFace.length,
    );
    // 规范切向：取字典序最小的面顶点，保证排序起点稳定
    const seedIndex = [...onFace].sort((a, b) => lexCompare(vertices[a], vertices[b]))[0];
    const tangent = normalize(projectOnPlane(sub(vertices[seedIndex], centroid), n));
    const bitangent = cross(n, tangent);
    const angleOf = (i: number): number => {
      const d = sub(vertices[i], centroid);
      return Math.atan2(dot(d, bitangent), dot(d, tangent));
    };
    // 逆时针（从外侧看）排序
    const loop = [...onFace].sort((a, b) => angleOf(a) - angleOf(b));
    const start = loop.indexOf(seedIndex);
    return [...loop.slice(start), ...loop.slice(0, start)];
  });
}

/** 构建母体。positions 已平移到原点并按外接半径归一化，再乘以 radiusMm。 */
export function buildCarrier(family: CarrierFamily, circumradiusMm: number): Carrier {
  if (family !== 'dodecahedron') throw new Error(`未支持的母体族: ${String(family)}`);
  const { vertices, normals } = dodecahedronRawData();

  // 稳定顶点顺序
  const order = vertices.map((v, i) => ({ v, i })).sort((a, b) => lexCompare(a.v, b.v));
  const sortedVerts = order.map((o) => o.v);
  const remap = new Map<string, number>();
  sortedVerts.forEach((v, i) => remap.set(keyOf(v), i));

  // 稳定面顺序
  const sortedNormals = [...normals].sort(lexCompare);
  const loops = facesFromNormals(sortedVerts, sortedNormals);

  const circumradius = length(sortedVerts[0]);
  const k = circumradiusMm / circumradius;
  const positions = sortedVerts.map<Vec3>((v) => scale(v, k));
  const mesh = buildHalfEdgeMesh(positions, loops, 'pentagon');
  const inradius = length(mesh.faces[0].centroid);
  return { family, circumradiusMm, inradiusMm: inradius, mesh };
}

export const CARRIER_FAMILIES: readonly { id: CarrierFamily; label: string; faces: number }[] = [
  { id: 'dodecahedron', label: '正十二面体', faces: 12 },
];
