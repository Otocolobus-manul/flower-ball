/**
 * 交叉处「纸带是否真的互穿」的独立判据（供 weave / fit 测试共用）。
 *
 * 故意不复用内核的分离量公式：直接拿 A 的横截面折线去打 B 的表面三角形，
 * 这样内核算错分离量时测试仍然能发现。
 */
import type { DerivedModel } from '../kernel/build.ts';
import { cross, distance, dot, sub, type Vec3 } from '../kernel/math.ts';

/** 交叉附近某条纸带的表面三角形（零厚度中性面：left–脊–right 两条带） */
export function surfaceNear(
  model: DerivedModel, instance: number, s: number, spanMm = 8,
): Vec3[][] {
  const stations = model.outlines[instance].stations;
  const total = model.nominalPaths[instance].totalLengthMm;
  const near = stations.filter((st) => {
    const d = Math.abs(st.s - s);
    return Math.min(d, total - d) <= spanMm;
  });
  const tris: Vec3[][] = [];
  for (let i = 0; i + 1 < near.length; i++) {
    const a = near[i];
    const b = near[i + 1];
    if (distance(a.center, b.center) > spanMm) continue; // 跨过环首尾的相邻对
    for (const [pa, pb] of [[a.left, a.center], [a.center, a.right]] as const) {
      const qa = pb === a.center ? b.left : b.center;
      const qb = pb === a.center ? b.center : b.right;
      tris.push([pa, pb, qb], [pa, qb, qa]);
    }
  }
  return tris;
}

/** 线段与三角形是否相交（Möller–Trumbore） */
export function segmentHitsTriangle(p: Vec3, q: Vec3, tri: Vec3[]): boolean {
  const dir = sub(q, p);
  const e1 = sub(tri[1], tri[0]);
  const e2 = sub(tri[2], tri[0]);
  const h = cross(dir, e2);
  const det = dot(e1, h);
  if (Math.abs(det) < 1e-12) return false;
  const inv = 1 / det;
  const s0 = sub(p, tri[0]);
  const u = dot(s0, h) * inv;
  if (u < 0 || u > 1) return false;
  const qv = cross(s0, e1);
  const v = dot(dir, qv) * inv;
  if (v < 0 || u + v > 1) return false;
  const t = dot(e2, qv) * inv;
  return t > 1e-9 && t < 1 - 1e-9;
}

/** 交叉处两条纸带互穿的处数 */
export function interpenetratingCrossings(model: DerivedModel): number {
  let count = 0;
  for (const c of model.crossings) {
    const trisB = surfaceNear(model, c.b, c.sb);
    const total = model.nominalPaths[c.a].totalLengthMm;
    const hit = model.outlines[c.a].stations.some((st) => {
      const d = Math.abs(st.s - c.sa);
      if (Math.min(d, total - d) > 8) return false;
      return [[st.left, st.center], [st.center, st.right]].some(
        ([p, q]) => trisB.some((tri) => segmentHitsTriangle(p, q, tri)),
      );
    });
    if (hit) count += 1;
  }
  return count;
}
