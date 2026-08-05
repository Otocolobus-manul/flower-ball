/**
 * 锚点局部坐标系（02-algorithms.md §3）。
 * 布置算法只依赖 AnchorFrame = (origin, tangent, bitangent, normal)。
 */
import type { HalfEdgeMesh } from './halfedge.ts';
import {
  add, cross, dot, length, normalize, projectOnPlane, scale, sub, type Vec3,
} from './math.ts';

/**
 * `carrier` 是整块母体本身：唯一一个位于原点的单位坐标系。
 * 用于「单元已经按母体坐标系画好、只需要被对称群复制」的情形——
 * 例如内接在十二面体里的四面体（FIT）。
 */
export type AnchorDomain = 'faces' | 'edges' | 'vertices' | 'carrier';

export interface AnchorFrame {
  /** 稳定 ID，形如 `face:3` */
  readonly id: string;
  readonly domain: AnchorDomain;
  readonly index: number;
  readonly origin: Vec3;
  readonly tangent: Vec3;
  readonly bitangent: Vec3;
  readonly normal: Vec3;
}

function frame(id: string, domain: AnchorDomain, index: number, origin: Vec3, normalRaw: Vec3, tangentRaw: Vec3): AnchorFrame {
  const normal = normalize(normalRaw);
  let tangent = projectOnPlane(tangentRaw, normal);
  if (length(tangent) < 1e-9) {
    // 退化后备：取与法向最不平行的坐标轴
    const axis: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    tangent = projectOnPlane(axis, normal);
  }
  tangent = normalize(tangent);
  return { id, domain, index, origin, tangent, bitangent: cross(normal, tangent), normal };
}

export function faceAnchors(mesh: HalfEdgeMesh): AnchorFrame[] {
  return mesh.faces.map((f) => {
    // 规范边：按稳定顶点 ID 选择环上最小顶点及其后继
    let bestPos = 0;
    for (let i = 1; i < f.vertices.length; i++) {
      if (f.vertices[i] < f.vertices[bestPos]) bestPos = i;
    }
    const a = mesh.positions[f.vertices[bestPos]];
    const b = mesh.positions[f.vertices[(bestPos + 1) % f.vertices.length]];
    return frame(`face:${f.id}`, 'faces', f.id, f.centroid, f.normal, sub(b, a));
  });
}

export function edgeAnchors(mesh: HalfEdgeMesh): AnchorFrame[] {
  return mesh.edges.map((e) => {
    const heA = mesh.halfEdges[e.halfEdgeA];
    const v0i = heA.origin;
    const v1i = mesh.halfEdges[heA.next].origin;
    // 方向由稳定 ID 决定
    const [lo, hi] = v0i < v1i ? [v0i, v1i] : [v1i, v0i];
    const v0 = mesh.positions[lo];
    const v1 = mesh.positions[hi];
    const origin = scale(add(v0, v1), 0.5);
    const nA = mesh.faces[heA.face].normal;
    const nB = e.halfEdgeB === -1 ? nA : mesh.faces[mesh.halfEdges[e.halfEdgeB].face].normal;
    let normal = add(nA, nB);
    if (length(normal) < 1e-9) normal = normalize(origin); // 凹边/退化后备
    return frame(`edge:${e.id}`, 'edges', e.id, origin, normal, sub(v1, v0));
  });
}

export function vertexAnchors(mesh: HalfEdgeMesh): AnchorFrame[] {
  const incidentFaces: number[][] = mesh.positions.map(() => []);
  const incidentVerts: number[][] = mesh.positions.map(() => []);
  mesh.halfEdges.forEach((he) => {
    if (he.face >= 0) incidentFaces[he.origin].push(he.face);
    incidentVerts[he.origin].push(mesh.halfEdges[he.next].origin);
  });
  return mesh.positions.map((p, i) => {
    let n: Vec3 = [0, 0, 0];
    for (const f of incidentFaces[i]) n = add(n, mesh.faces[f].normal);
    if (length(n) < 1e-9) n = normalize(p);
    const neighbor = Math.min(...incidentVerts[i]);
    return frame(`vertex:${i}`, 'vertices', i, p, n, sub(mesh.positions[neighbor], p));
  });
}

/** 母体自身：原点上的单位坐标系，单元按母体坐标系直接落位 */
export function carrierAnchors(): AnchorFrame[] {
  return [frame('carrier:0', 'carrier', 0, [0, 0, 0], [0, 0, 1], [1, 0, 0])];
}

export function anchorsFor(mesh: HalfEdgeMesh, domain: AnchorDomain): AnchorFrame[] {
  switch (domain) {
    case 'faces': return faceAnchors(mesh);
    case 'edges': return edgeAnchors(mesh);
    case 'vertices': return vertexAnchors(mesh);
    case 'carrier': return carrierAnchors();
  }
}

/**
 * 锚点轴的阶 n（06-form-space.md §3）。
 *
 * 每个锚点域就是母体旋转群的一类对称轴，锚点上实例的稳定子是 `C_n`：
 * 面心 5 次轴、顶点 3 次轴、棱心 2 次轴。`carrier` 是整块母体本身，
 * 稳定子由单元自己决定，没有统一的 n，因此为 `null`。
 */
export const ANCHOR_AXIS_ORDER: Readonly<Record<AnchorDomain, number | null>> = {
  faces: 5,
  vertices: 3,
  edges: 2,
  carrier: null,
};

/**
 * 相容律：单元放到 n 次轴上时，轨道折叠成「每个锚点一份」
 * 当且仅当单元绕轴转 `360°/n` 后与自己重合，即 `n | m`，
 * 其中 **m 是单元自身绕该轴的旋转对称阶**。
 *
 * 对正 p 边形 m = p，于是退化成大家熟悉的 `n | p`。
 * 但这个参数**不是顶点数**：菱形有 4 个顶点而 m = 2，
 * 所以它只在 2 次棱轴上折叠成 30 份，放到 3 次或 5 次轴上都会散成完整轨道
 * （见 `stripFrame.ts` 的 `frameRotationalOrder`）。
 *
 * 不满足时不是非法，而是**另一种模式**：同一个锚点上留下 n 份互相旋转的副本，
 * 得到群的完整轨道（十二面体旋转群下是 60 份）。这类构型在当前尺寸域里必然自穿，
 * 所以必须由用户显式选择，而不是滑动边数时默默掉进去。
 */
export function isOrbitFolded(domain: AnchorDomain, rotationalOrder: number): boolean {
  const n = ANCHOR_AXIS_ORDER[domain];
  return n === null ? true : rotationalOrder % n === 0;
}

/**
 * 该锚点域下能折叠成干净轨道的**正多边形边数**（`min..max` 闭区间内）。
 * 一般多边形请直接用 `isOrbitFolded(domain, frameRotationalOrder(path))`——
 * 它的相容性由旋转对称阶决定，与边数无关。
 */
export function compatibleSides(domain: AnchorDomain, min = 3, max = 12): number[] {
  const out: number[] = [];
  for (let p = min; p <= max; p++) if (isOrbitFolded(domain, p)) out.push(p);
  return out;
}

/** 锚点框正交性检查，供性质测试使用。 */
export function anchorFrameError(a: AnchorFrame): number {
  return Math.max(
    Math.abs(length(a.tangent) - 1),
    Math.abs(length(a.normal) - 1),
    Math.abs(length(a.bitangent) - 1),
    Math.abs(dot(a.tangent, a.normal)),
    Math.abs(dot(a.tangent, a.bitangent)),
    Math.abs(dot(a.normal, a.bitangent)),
  );
}
