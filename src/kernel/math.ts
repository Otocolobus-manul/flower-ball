/**
 * 最小几何数学层。内核不依赖 Three.js（见 01-architecture.md §5.2）。
 * 长度统一使用毫米，角度在内核内部使用弧度。
 */

export type Vec3 = readonly [number, number, number];
/** 行主序 3x3 矩阵：m[row * 3 + col] */
export type Mat3 = readonly number[];

export const DEG = Math.PI / 180;

export const v3 = (x: number, y: number, z: number): Vec3 => [x, y, z];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3): number => Math.sqrt(dot(a, a));
export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));

export function normalize(a: Vec3): Vec3 {
  const l = length(a);
  if (l < 1e-12) return [0, 0, 0];
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** 去掉 a 中沿 n（单位向量）的分量 */
export function projectOnPlane(a: Vec3, n: Vec3): Vec3 {
  const d = dot(a, n);
  return [a[0] - n[0] * d, a[1] - n[1] * d, a[2] - n[2] * d];
}

export const IDENTITY3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mat3Apply(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

/** 以列向量 (x, y, z) 组成的基矩阵 */
export function mat3FromBasis(x: Vec3, y: Vec3, z: Vec3): Mat3 {
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

/** Rodrigues 公式：绕单位轴旋转 angle 弧度 */
export function mat3FromAxisAngle(axis: Vec3, angle: number): Mat3 {
  const [x, y, z] = normalize(axis);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}

export function mat3Trace(m: Mat3): number {
  return m[0] + m[4] + m[8];
}

export function mat3MaxDiff(a: Mat3, b: Mat3): number {
  let d = 0;
  for (let i = 0; i < 9; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return d;
}

/**
 * 刚体变换 + 统一缩放。所有布置变换都用它表达，避免出现负缩放伪造的镜像
 * （手性由 handedness 显式表达，见 02-algorithms.md §3.4）。
 */
export interface Rigid {
  readonly r: Mat3;
  readonly t: Vec3;
  readonly s: number;
}

export const RIGID_IDENTITY: Rigid = { r: IDENTITY3, t: [0, 0, 0], s: 1 };

export function rigidApply(a: Rigid, p: Vec3): Vec3 {
  const rp = mat3Apply(a.r, [p[0] * a.s, p[1] * a.s, p[2] * a.s]);
  return [rp[0] + a.t[0], rp[1] + a.t[1], rp[2] + a.t[2]];
}

/** 只旋转，不平移、不缩放 —— 用于法向和切向 */
export function rigidApplyDir(a: Rigid, p: Vec3): Vec3 {
  return mat3Apply(a.r, p);
}

/** (a ∘ b)(p) = a(b(p)) */
export function rigidMul(a: Rigid, b: Rigid): Rigid {
  const rt = mat3Apply(a.r, scale(b.t, a.s));
  return {
    r: mat3Mul(a.r, b.r),
    t: add(rt, a.t),
    s: a.s * b.s,
  };
}

export function rigidFromFrame(origin: Vec3, x: Vec3, y: Vec3, z: Vec3): Rigid {
  return { r: mat3FromBasis(x, y, z), t: origin, s: 1 };
}

export function rigidRotation(m: Mat3): Rigid {
  return { r: m, t: [0, 0, 0], s: 1 };
}

export function rigidTranslation(t: Vec3): Rigid {
  return { r: IDENTITY3, t, s: 1 };
}

export function rigidScale(s: number): Rigid {
  return { r: IDENTITY3, t: [0, 0, 0], s };
}

/** 3x3 行列式；正交矩阵为 +1（旋转）或 -1（含反射） */
export function mat3Det(m: Mat3): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

/** 供渲染适配层使用：转成 Three.js 的列主序 4x4 数组 */
export function rigidToColumnMajor16(a: Rigid): number[] {
  const m = a.r;
  const s = a.s;
  return [
    m[0] * s, m[3] * s, m[6] * s, 0,
    m[1] * s, m[4] * s, m[7] * s, 0,
    m[2] * s, m[5] * s, m[8] * s, 0,
    a.t[0], a.t[1], a.t[2], 1,
  ];
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * 三次 smoothstep，用于交织位移窗口（02-algorithms.md §6.3）。
 * edge1 < edge0 时是**递减**斜坡（位移窗口就是这么用的：`smoothstep(halfWidth, 0, d)`），
 * 只有两个边界重合才退化成阶跃。
 */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface SegmentClosest {
  /** 段 A 上的参数 [0,1] */
  readonly ta: number;
  /** 段 B 上的参数 [0,1] */
  readonly tb: number;
  readonly pa: Vec3;
  readonly pb: Vec3;
  readonly distance: number;
}

/** 两条线段的最近点对（含平行退化处理） */
export function closestPointsBetweenSegments(
  a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3,
): SegmentClosest {
  const d1 = sub(a1, a0);
  const d2 = sub(b1, b0);
  const r = sub(a0, b0);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  const EPS = 1e-12;

  let s = 0;
  let t = 0;
  if (a <= EPS && e <= EPS) {
    s = 0;
    t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = clamp(f / e, 0, 1);
  } else {
    const c = dot(d1, r);
    if (e <= EPS) {
      t = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom > EPS ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  const pa = add(a0, scale(d1, s));
  const pb = add(b0, scale(d2, t));
  return { ta: s, tb: t, pa, pb, distance: distance(pa, pb) };
}
