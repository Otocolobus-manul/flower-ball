/**
 * n 棱柱棱骨架单元（06-form-space.md §14）。
 *
 * 一个棱柱就是「两片全等的 n 边形盖 + n 根侧杆」：2n 个顶点、3n 条棱、处处 3 价。
 * 它落在既有的 `skeleton-graph` 上，与 FIT 的四面体单元同一族——每条棱一条 V 折直纸带、
 * 顶点靠端头折片互锁——只是图不同，所以几何内核一行都不用改。
 *
 * ## 为什么它用面/顶点/棱锚点，而不是 `carrier`
 *
 * 棱柱关于中平面镜像对称。把中轴对准一根 n 次轴、**中平面穿过球心**之后，
 * 三条连续坐标还是 (φ, s, d)，而且含义逐字不变：
 *
 * - `φ` = 棱柱绕自身中轴的相位，仍然是 `layer.phaseDeg`；
 * - `s` = 棱柱外接半径 √(r² + h²) / R，仍然是「单元外接半径 / R」；
 * - `d` = **中平面**到球心的距离 / R，恒为 0（即 `radialOffsetMm = −锚点半径`）。
 *
 * 于是坐标滑块、合法带、形状搜索全部照旧，不必为棱柱另开一套坐标。
 * 换成 `carrier` 锚点（FIT 的做法）就得把轴向与相位一起焊进顶点表，
 * 那三条坐标会同时失效——而 `d = 0` 恰恰是这个结构成立的条件，不是一个约束。
 *
 * ## 轨道大小：§4 的「过球心额外折叠」在这里是必需项
 *
 * 两个条件缺一不可：
 *
 * 1. **相容律（§3）**：轴阶 `a` 整除盖边数 `n`，否则同一根轴上留下 a 份互相旋转的副本；
 * 2. **额外折叠（§4）**：相位落在与轴垂直的某根群 2 次轴对齐的位置上，
 *    此时轴两端的两个对映锚点给出同一个棱柱，轨道再减半。
 *
 * 满足时轨道 = `锚点数 / 2`（20 → 10、12 → 6、30 → 15），稳定子是 `D_a`（阶 2a）。
 * 不满足第 2 条就是 `锚点数` 份，实测在当前尺寸域里必然互穿。
 *
 * 折叠相位是**解出来的，不是扫出来的**：绕轴角 θ 的 2 次轴把盖顶点
 * `(r cos α, r sin α, ±h)` 送到 `(r cos(2θ−α), r sin(2θ−α), ∓h)`，
 * 盖顶点集在 `{φ + 2πk/n}` 上，于是条件是 `2(θ − φ) ≡ 0 (mod 2π/n)`，即
 *
 * ```text
 * φ ≡ θ  (mod 180°/n)
 * ```
 *
 * 一个相位周期 `360°/n` 里正好两个解。这条式子对**平面框**同样成立
 * （z 分量恒为 0，推导逐字相同），所以 `foldPhasesDeg` 也就是 §4 那张实测表的闭式，
 * `prism.test.ts` 拿表里的 6 行反过来校验它。
 */
import type { Point3Mm, SkeletonGraphPath } from '../domain/types.ts';
import { ANCHOR_AXIS_ORDER, anchorsFor, type AnchorDomain } from './anchors.ts';
import type { Carrier } from './carriers.ts';
import { icosahedralRotationGroup } from './symmetry.ts';
import { dot, length, mat3Trace, normalize, type Mat3, type Vec3 } from './math.ts';

/** 棱柱的形状参数。轴向与相位不在这里——它们由锚点与 `layer.phaseDeg` 给出。 */
export interface PrismShape {
  /** 盖多边形的边数 n */
  readonly sides: number;
  /** 盖多边形外接半径 r（mm） */
  readonly capRadiusMm: number;
  /** 盖平面到中平面的距离 h（mm）；棱柱总高 2h */
  readonly capDistanceMm: number;
}

/** 反查时判定「是不是棱柱」的容差（mm），与轨道去重的签名步长同量级 */
const PRISM_TOLERANCE_MM = 1e-3;

/**
 * 棱柱在**单元局部坐标**下的顶点表与棱表：中轴 = 局部 +Z，中平面 = 局部 z = 0，
 * 盖顶点 0 号落在局部 +X 上（相位由 `layer.phaseDeg` 给，不写进顶点表）。
 *
 * 顶点顺序固定为「上盖 0..n−1，下盖 n..2n−1」，棱顺序固定为
 * 「上盖环、下盖环、n 根侧杆」——`plan.ts` 按棱序生成模板，顺序变了模板编号就变了。
 */
export function prismPath(shape: PrismShape): SkeletonGraphPath {
  const { sides, capRadiusMm, capDistanceMm } = shape;
  if (!Number.isInteger(sides) || sides < 3) throw new Error('棱柱盖边数需为 ≥ 3 的整数');
  if (!(capRadiusMm > 0)) throw new Error('棱柱盖半径需为正');
  if (!(capDistanceMm > 0)) throw new Error('棱柱半高需为正（0 时两片盖重合，侧杆长度为 0）');

  const verticesMm: Point3Mm[] = [];
  for (const sign of [1, -1]) {
    for (let k = 0; k < sides; k++) {
      const a = (2 * Math.PI * k) / sides;
      verticesMm.push([
        capRadiusMm * Math.cos(a),
        capRadiusMm * Math.sin(a),
        sign * capDistanceMm,
      ]);
    }
  }
  const edges: [number, number][] = [];
  for (let k = 0; k < sides; k++) edges.push([k, (k + 1) % sides]);
  for (let k = 0; k < sides; k++) edges.push([sides + k, sides + ((k + 1) % sides)]);
  for (let k = 0; k < sides; k++) edges.push([k, sides + k]);
  return { kind: 'skeleton-graph', verticesMm, edges };
}

/**
 * 反查：这条骨架路径是不是 `prismPath` 造出来的棱柱？是就返回它的形状参数。
 *
 * 判法是**重新造一遍再逐点比对**，而不是另写一套识别规则：
 * 造与认只有一份真相，加一个参数时不会漏掉认的那一半
 * （与 `spikedPolygonParams` 同一个理由，只是那边的规则简单到可以直接查）。
 */
export function prismShapeOf(path: SkeletonGraphPath): PrismShape | null {
  const n2 = path.verticesMm.length;
  if (n2 < 6 || n2 % 2 !== 0) return null;
  const sides = n2 / 2;
  if (path.edges.length !== 3 * sides) return null;

  const [x0, y0, z0] = path.verticesMm[0];
  const capRadiusMm = Math.hypot(x0, y0);
  const capDistanceMm = z0;
  if (!(capRadiusMm > 0) || !(capDistanceMm > 0)) return null;
  // 0 号顶点必须落在局部 +X 上，否则相位被焊进了顶点表——那不是本模块造的棱柱
  if (Math.abs(y0) > PRISM_TOLERANCE_MM) return null;

  const shape: PrismShape = { sides, capRadiusMm, capDistanceMm };
  const expected = prismPath(shape);
  for (let i = 0; i < n2; i++) {
    const a = expected.verticesMm[i];
    const b = path.verticesMm[i];
    if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > PRISM_TOLERANCE_MM) return null;
  }
  for (let e = 0; e < expected.edges.length; e++) {
    if (expected.edges[e][0] !== path.edges[e][0] || expected.edges[e][1] !== path.edges[e][1]) {
      return null;
    }
  }
  return shape;
}

/** 棱柱外接半径 √(r² + h²)：坐标 `s` 就是它除以母体外接半径 */
export function prismCircumradiusMm(shape: PrismShape): number {
  return Math.hypot(shape.capRadiusMm, shape.capDistanceMm);
}

/**
 * 长细比 h / r：棱柱唯一的**形状**自由度（另外两个自由度是整体大小与相位）。
 * 它是搜索里的 `shapeParam`——与尖角比、菱形锐角同一个位置。
 */
export function prismAspect(shape: PrismShape): number {
  return shape.capDistanceMm / shape.capRadiusMm;
}

/** 由「外接半径 + 长细比」造形状：搜索与滑块都按这两个量走，避免两处各写一遍换算 */
export function prismShapeFrom(sides: number, circumradiusMm: number, aspect: number): PrismShape {
  const capRadiusMm = circumradiusMm / Math.hypot(1, aspect);
  return { sides, capRadiusMm, capDistanceMm: capRadiusMm * aspect };
}

/** 2 次旋转的轴：`M + I = 2uuᵀ`，任一非零列都平行于 u */
function twoFoldAxis(m: Mat3): Vec3 {
  const cols: Vec3[] = [
    [m[0] + 1, m[3], m[6]],
    [m[1], m[4] + 1, m[7]],
    [m[2], m[5], m[8] + 1],
  ];
  return normalize(cols.reduce((a, b) => (length(b) > length(a) ? b : a)));
}

/**
 * 与该锚点轴**垂直**的群 2 次轴，在锚点框 (tangent, bitangent) 里的方位角（度）。
 *
 * 同一根轴上有 `a` 根这样的 2 次轴（a = 轴阶），彼此相差 `180°/a`，
 * 所以返回值取到 `[0, 180/a)` 里，与挑中哪一根无关。
 * `carrier` 域没有锚点轴，返回 null。
 */
export function perpendicularTwoFoldPhaseDeg(
  carrier: Carrier,
  domain: AnchorDomain,
): number | null {
  const axisOrder = ANCHOR_AXIS_ORDER[domain];
  if (axisOrder === null) return null;
  const frame = anchorsFor(carrier.mesh, domain)[0];
  if (!frame) return null;

  const period = 180 / axisOrder;
  let best: number | null = null;
  for (const m of icosahedralRotationGroup().elements) {
    if (Math.abs(mat3Trace(m) + 1) > 1e-6) continue;
    const axis = twoFoldAxis(m);
    if (Math.abs(dot(axis, frame.normal)) > 1e-6) continue;
    const deg = (Math.atan2(dot(axis, frame.bitangent), dot(axis, frame.tangent)) * 180) / Math.PI;
    const folded = ((deg % period) + period) % period;
    if (best === null || folded < best) best = folded;
  }
  return best;
}

/**
 * 让轨道再减半的那些相位（度），落在一个相位周期 `360°/n` 内，升序。
 *
 * 条件是 `φ ≡ θ (mod 180°/n)`（推导见文件头），所以一个周期里正好两个。
 * 对平面框与棱柱同样成立——`n` 传单元自身的旋转对称阶即可。
 */
export function foldPhasesDeg(
  carrier: Carrier,
  domain: AnchorDomain,
  rotationalOrder: number,
): number[] {
  const theta = perpendicularTwoFoldPhaseDeg(carrier, domain);
  if (theta === null || rotationalOrder < 1) return [];
  const half = 180 / rotationalOrder;
  const base = ((theta % half) + half) % half;
  return [base, base + half];
}
