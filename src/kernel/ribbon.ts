/**
 * 从中心线生成纸带（02-algorithms.md §4.4）。
 * 用 parallel transport 更新局部横向，避免 Frenet frame 在直线与拐点处翻转；
 * 闭环末端校正累计扭转；斜接超限自动倒角。
 *
 * 纸带截面不是一条直线段而是 V 形折槽（见 vfold.ts）：中心线是**脊线**，
 * 两翼各 w/2 宽、夹角为局部二面角 φ。φ = 180° 退化成旧的平纸带。
 */
import {
  add, cross, distance, dot, length, mat3Apply, mat3FromAxisAngle, normalize,
  scale, sub, type Vec3,
} from './math.ts';

export interface TransportResult {
  /** 每个路径顶点处的纸面法向（与切向正交） */
  readonly normals: readonly Vec3[];
  /** 闭环首尾 frame 的残余扭转角（弧度）。开放路径为 0。 */
  readonly closureTwistRad: number;
}

/**
 * 沿折线做平行输运。closed=true 时把残余扭转按弧长均匀分摊回去，
 * 使首尾 frame 连续；无法在容差内闭合时由调用方报错。
 */
export function parallelTransport(
  points: readonly Vec3[],
  closed: boolean,
  seedNormal?: Vec3,
): TransportResult {
  const n = points.length;
  if (n < 2) throw new Error('路径至少需要 2 个顶点');
  const tangents: Vec3[] = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const t = sub(points[(i + 1) % n], points[i]);
    if (length(t) < 1e-9) throw new Error(`路径段 ${i} 长度为零`);
    tangents.push(normalize(t));
  }

  let start = seedNormal ? normalize(seedNormal) : pickPerpendicular(tangents[0]);
  start = normalize(sub(start, scale(tangents[0], dot(start, tangents[0]))));

  // 每段一个法向，先沿段输运
  const segNormals: Vec3[] = [start];
  for (let i = 1; i < count; i++) {
    segNormals.push(transportAcross(tangents[i - 1], tangents[i], segNormals[i - 1]));
  }

  let closureTwistRad = 0;
  if (closed) {
    const wrapped = transportAcross(tangents[count - 1], tangents[0], segNormals[count - 1]);
    const binormal = cross(tangents[0], segNormals[0]);
    closureTwistRad = Math.atan2(dot(wrapped, binormal), dot(wrapped, segNormals[0]));
    // 按段号均匀分摊，抵消累计扭转
    for (let i = 0; i < count; i++) {
      const correction = (-closureTwistRad * i) / count;
      segNormals[i] = mat3Apply(mat3FromAxisAngle(tangents[i], correction), segNormals[i]);
    }
  }

  // 顶点法向取相邻段法向的平均（拐角处两侧一致）
  const normals: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    if (!closed && i === 0) { normals.push(segNormals[0]); continue; }
    if (!closed && i === n - 1) { normals.push(segNormals[count - 1]); continue; }
    const a = segNormals[(i - 1 + count) % count];
    const b = segNormals[i % count];
    const avg = add(a, b);
    normals.push(length(avg) < 1e-9 ? a : normalize(avg));
  }
  return { normals, closureTwistRad };
}

/**
 * 用 Newell 法估计折线所在平面的法向，作为 frame 的默认种子。
 *
 * 没有种子时 `pickPerpendicular` 会挑一个与首段正交的任意向量，
 * 平面回路因此得到一条绕自身轴倾斜任意角度的纸带（预览里表现为纸带互相穿插）。
 * 纸带框是平折出来的，纸面就在回路平面内，所以种子必须是回路法向。
 * 明显非平面的路径（法向退化）退回原来的任意种子。
 */
export function planeNormalOf(points: readonly Vec3[]): Vec3 | undefined {
  const n = points.length;
  if (n < 3) return undefined;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const normal: Vec3 = [nx, ny, nz];
  return length(normal) < 1e-9 ? undefined : normalize(normal);
}

function pickPerpendicular(t: Vec3): Vec3 {
  const axis: Vec3 = Math.abs(t[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return normalize(cross(t, axis));
}

function transportAcross(tPrev: Vec3, tNext: Vec3, normal: Vec3): Vec3 {
  const axis = cross(tPrev, tNext);
  const sinA = length(axis);
  const cosA = dot(tPrev, tNext);
  if (sinA < 1e-12) {
    return cosA > 0 ? normal : normalize(sub(normal, scale(tNext, 2 * dot(normal, tNext))));
  }
  const rot = mat3FromAxisAngle(normalize(axis), Math.atan2(sinA, cosA));
  const moved = mat3Apply(rot, normal);
  return normalize(sub(moved, scale(tNext, dot(moved, tNext))));
}

/** 纸带的一个横截站位。center 是脊线（中心折线），left/right 是两条自由边。 */
export interface RibbonStation {
  readonly center: Vec3;
  readonly left: Vec3;
  readonly right: Vec3;
  /** 纸带所在回路的法向（parallel transport 结果），与折向无关 */
  readonly normal: Vec3;
  /** 由脊线指向 V 形开口 */
  readonly bisector: Vec3;
  /** 局部二面角（弧度），π 表示此处摊平 */
  readonly foldAngleRad: number;
  /** 沿中心线的累计弧长 */
  readonly s: number;
  /** 来源路径顶点索引 */
  readonly vertexIndex: number;
}

/** 弧长 → 该处的 V 折状态（见 vfold.ts） */
export interface FoldSampler {
  stateAt(s: number): { readonly angleRad: number; readonly depthScale: number };
}

export interface RibbonOutline {
  readonly stations: readonly RibbonStation[];
  readonly closed: boolean;
  readonly perimeterMm: number;
  readonly closureTwistRad: number;
  /** 触发倒角的拐角数量 */
  readonly beveledCorners: number;
}

/**
 * 生成纸带外形站位。拐角按 miter → bevel 处理：
 * 斜接长度超过 miterLimit × width 时插入两个站位倒角。
 * 斜接放大只作用于截面的**横向**分量，折槽深度不随拐角变化。
 */
export function buildRibbonOutline(
  points: readonly Vec3[],
  closed: boolean,
  widthMm: number,
  miterLimit: number,
  seedNormal?: Vec3,
  /** 弧长 → V 折状态；缺省时按摊平的平纸带处理 */
  fold?: FoldSampler,
): RibbonOutline {
  const n = points.length;
  const { normals, closureTwistRad } = parallelTransport(points, closed, seedNormal ?? planeNormalOf(points));
  const half = widthMm / 2;

  const dirAt = (i: number): Vec3 => normalize(sub(points[(i + 1) % n], points[i]));
  const stations: RibbonStation[] = [];
  let beveledCorners = 0;
  let s = 0;

  for (let i = 0; i < n; i++) {
    if (i > 0) s += distance(points[i - 1], points[i]);
    const hasIn = closed || i > 0;
    const hasOut = closed || i < n - 1;
    const dIn = hasIn ? dirAt((i - 1 + n) % n) : dirAt(i);
    const dOut = hasOut ? dirAt(i) : dirAt((i - 1 + n) % n);
    const normal = normals[i];
    const state = fold ? fold.stateAt(s) : { angleRad: Math.PI, depthScale: 1 };
    const angleRad = state.angleRad;
    const bisector = scale(normal, Math.sign(state.depthScale) || 1);
    const depthScale = Math.abs(state.depthScale);
    const lIn = normalize(cross(normal, dIn));
    const lOut = normalize(cross(normal, dOut));
    const bis = add(lIn, lOut);
    const bisLen = length(bis);

    if (bisLen < 1e-9) {
      // 180° 折返：直接倒角
      beveledCorners += 1;
      stations.push(station(points[i], lIn, half, half, normal, bisector, angleRad, depthScale, s, i));
      stations.push(station(points[i], lOut, half, half, normal, bisector, angleRad, depthScale, s, i));
      continue;
    }
    const m = scale(bis, 1 / bisLen);
    const cosHalf = dot(m, lIn);
    const miterScale = cosHalf > 1e-6 ? 1 / cosHalf : Infinity;
    if (miterScale * half > miterLimit * widthMm) {
      beveledCorners += 1;
      stations.push(station(points[i], lIn, half, half, normal, bisector, angleRad, depthScale, s, i));
      stations.push(station(points[i], lOut, half, half, normal, bisector, angleRad, depthScale, s, i));
    } else {
      stations.push(station(points[i], m, half * miterScale, half, normal, bisector, angleRad, depthScale, s, i));
    }
  }

  let perimeter = 0;
  for (let i = 0; i + 1 < n; i++) perimeter += distance(points[i], points[i + 1]);
  if (closed) perimeter += distance(points[n - 1], points[0]);

  return { stations, closed, perimeterMm: perimeter, closureTwistRad, beveledCorners };
}

function station(
  center: Vec3,
  leftDir: Vec3,
  offset: number,
  half: number,
  normal: Vec3,
  bisector: Vec3,
  foldAngleRad: number,
  depthScale: number,
  s: number,
  vertexIndex: number,
): RibbonStation {
  // 斜接放大只作用于横向：拐角处纸带在自身平面内变宽，折槽深度不变
  const lateralMm = offset * Math.sin(foldAngleRad / 2);
  const depthMm = half * Math.cos(foldAngleRad / 2) * depthScale;
  const deep = scale(bisector, depthMm);
  return {
    center,
    left: add(center, add(scale(leftDir, lateralMm), deep)),
    right: add(center, add(scale(leftDir, -lateralMm), deep)),
    normal,
    bisector,
    foldAngleRad,
    s,
    vertexIndex,
  };
}

export interface RibbonMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly triangleCount: number;
}

/**
 * 由站位生成带预览厚度的 V 形截面纸带。
 * 预览厚度只用于视觉与净空评估，模板始终使用零厚度中性面。
 *
 * 截面是 6 点闭合多边形：外侧 left → 脊 → right，内侧原路返回。
 * 摊平（φ = 180°）时脊点落在两边中点上，退化成旧的矩形截面。
 */
export function buildRibbonMesh(outline: RibbonOutline, thicknessMm: number): RibbonMesh {
  const { stations, closed } = outline;
  const half = thicknessMm / 2;
  const ringCount = stations.length;
  const positions: number[] = [];
  const indices: number[] = [];

  /** 每个站位 6 个截面点：外 left / 外脊 / 外 right / 内 right / 内脊 / 内 left */
  const cornersAt = (st: RibbonStation): Vec3[] => {
    const wingNormal = (edge: Vec3): Vec3 => {
      const u = normalize(sub(edge, st.center));
      const axis = cross(st.bisector, u);
      if (length(axis) < 1e-9) return st.bisector;
      const n = normalize(cross(normalize(axis), u));
      return dot(n, st.bisector) >= 0 ? n : scale(n, -1);
    };
    const nLeft = scale(wingNormal(st.left), half);
    const nRight = scale(wingNormal(st.right), half);
    // 脊线处按斜接抬高，保证两翼的厚度在折缝处对上
    const sinHalf = Math.max(Math.sin(st.foldAngleRad / 2), 0.2);
    const ridge = scale(st.bisector, half / sinHalf);
    return [
      sub(st.left, nLeft), sub(st.center, ridge), sub(st.right, nRight),
      add(st.right, nRight), add(st.center, ridge), add(st.left, nLeft),
    ];
  };

  // 正/反面与两侧侧壁各自独占顶点：共用顶点会把 0.25 mm 厚的侧壁法向平均进纸面，
  // 纸的边缘就糊成圆角。分开之后纸面沿长度方向仍是光滑的（折槽看得出来），
  // 但纸面与侧壁、纸面与折脊之间是硬边。
  const sectionCount = 6;
  const groups: [number, number][] = [];
  for (let k = 0; k < sectionCount; k++) groups.push([k, (k + 1) % sectionCount]);
  const segCount = closed ? ringCount : ringCount - 1;
  for (const [c0, c1] of groups) {
    const base = positions.length / 3;
    for (const st of stations) {
      const corners = cornersAt(st);
      for (const k of [c0, c1]) positions.push(corners[k][0], corners[k][1], corners[k][2]);
    }
    for (let i = 0; i < segCount; i++) {
      const a = base + i * 2;
      const b = base + ((i + 1) % ringCount) * 2;
      quad(indices, a + 0, b + 0, b + 1, a + 1);
    }
  }

  if (!closed) {
    // 两端的封口面同样独占顶点：外侧链与内侧链逐段配对成四边形
    for (const [st, flip] of [[stations[0], true], [stations[ringCount - 1], false]] as const) {
      const base = positions.length / 3;
      for (const c of cornersAt(st)) positions.push(c[0], c[1], c[2]);
      for (let i = 0; i < sectionCount / 2 - 1; i++) {
        const [a, b, c, d] = [base + i, base + i + 1, base + sectionCount - 2 - i, base + sectionCount - 1 - i];
        if (flip) quad(indices, a, d, c, b);
        else quad(indices, a, b, c, d);
      }
    }
  }

  const pos = new Float32Array(positions);
  const nrm = new Float32Array(positions.length);
  accumulateNormals(pos, indices, nrm);
  return {
    positions: pos,
    normals: nrm,
    indices: new Uint32Array(indices),
    triangleCount: indices.length / 3,
  };
}

function quad(out: number[], a: number, b: number, c: number, d: number): void {
  out.push(a, b, c, a, c, d);
}

function accumulateNormals(positions: Float32Array, indices: readonly number[], out: Float32Array): void {
  for (let i = 0; i < indices.length; i += 3) {
    const [ia, ib, ic] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const a: Vec3 = [positions[ia], positions[ia + 1], positions[ia + 2]];
    const b: Vec3 = [positions[ib], positions[ib + 1], positions[ib + 2]];
    const c: Vec3 = [positions[ic], positions[ic + 1], positions[ic + 2]];
    const nrm = cross(sub(b, a), sub(c, a));
    for (const idx of [ia, ib, ic]) {
      out[idx] += nrm[0];
      out[idx + 1] += nrm[1];
      out[idx + 2] += nrm[2];
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const v = normalize([out[i], out[i + 1], out[i + 2]]);
    out[i] = v[0];
    out[i + 1] = v[1];
    out[i + 2] = v[2];
  }
}
