/**
 * 单元几何（02-algorithms.md §4）。
 *
 * - `strip-frame`：平面闭合回路，M1 只实现正 p 边形；
 *   M2 的 {p/q} 星形会返回多个回路，因此接口一开始就是 loops[]。
 * - `skeletal-module`：多面体棱骨架，每条棱是一条独立的开口纸带（见 `skeleton.ts`）。
 *
 * 每个回路都带自己的**纸面法向**：V 折的折向以它为基准。
 * 平面框的法向是回路平面法向（局部 +Z），骨架棱的法向是棱中点的径向。
 */
import type { FramePath, PointMm, PolygonPath, UnitProgram } from '../domain/types.ts';
import { edgePlaneNormal, skeletonSpec } from './skeleton.ts';
import { distance, type Vec3 } from './math.ts';

export interface UnitLoop {
  /** 单元局部坐标下的折线；closed 时不重复首点 */
  readonly points: readonly Vec3[];
  readonly closed: boolean;
  /** 该回路的纸面法向（单元局部坐标） */
  readonly planeNormal: Vec3;
}

export interface UnitGeometry {
  readonly unitId: string;
  readonly loops: readonly UnitLoop[];
  readonly edgeLengthMm: number;
  /** 所有回路的总长（strip-frame 下就是周长） */
  readonly perimeterMm: number;
  readonly circumradiusMm: number;
  /** 每个拐角的外角（弧度）。折叠模板的折线角由它决定；骨架单元没有拐角，为 0。 */
  readonly turnAngleRad: number;
  readonly cornerCount: number;
}

/** 正 p 边形外接半径 */
export function regularPolygonCircumradius(sides: number, edgeLengthMm: number): number {
  return edgeLengthMm / (2 * Math.sin(Math.PI / sides));
}

/**
 * 判定旋转对称时的容差（mm）。
 *
 * **必须与 `placement.ts` 的 `SIGNATURE_STEP` 一致**：轨道去重是按那个步长
 * 对点集取整做的，真正决定实例数的是它。如果这里判得更严，会出现
 * 「诊断说轨道不折叠、实际却生成了折叠的份数」；判得更松则相反。
 * 两者打架的时候用户没有任何办法分辨谁对。
 */
export const ROTATIONAL_SYMMETRY_TOLERANCE_MM = 1e-3;

/**
 * 多边形绕**局部原点**的旋转对称阶（06-form-space.md §3）。
 *
 * k 阶对称等价于「顶点序列在循环移位 n/k 之后，正好等于整体旋转 2π/k 的结果」。
 * 正 p 边形返回 p；菱形返回 **2**（不是 4）——它决定了菱形要放在 2 次棱轴上
 * 才折叠成 30 份，放在 3 次或 5 次轴上都会散成完整轨道。
 */
export function polygonRotationalOrder(
  points: readonly Vec3[],
  toleranceMm = ROTATIONAL_SYMMETRY_TOLERANCE_MM,
): number {
  const n = points.length;
  if (n < 2) return 1;
  for (let k = n; k >= 2; k--) {
    if (n % k !== 0) continue;
    const shift = n / k;
    const angle = (2 * Math.PI) / k;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const [x, y, z] = points[i];
      const q = points[(i + shift) % n];
      ok = Math.abs(cos * x - sin * y - q[0]) <= toleranceMm
        && Math.abs(sin * x + cos * y - q[1]) <= toleranceMm
        && Math.abs(z - q[2]) <= toleranceMm;
    }
    if (ok) return k;
  }
  return 1;
}

/** 平面框在单元局部坐标下的顶点（闭合，不重复首点） */
export function framePoints(path: FramePath): Vec3[] {
  if (path.kind === 'polygon') {
    return path.verticesMm.map<Vec3>(([x, y]: PointMm) => [x, y, 0]);
  }
  const r = regularPolygonCircumradius(path.sides, path.edgeLengthMm);
  const points: Vec3[] = [];
  for (let k = 0; k < path.sides; k++) {
    const a = (2 * Math.PI * k) / path.sides;
    points.push([r * Math.cos(a), r * Math.sin(a), 0]);
  }
  return points;
}

/** 平面框各边的长度，按顶点顺序 */
export function frameEdgeLengths(path: FramePath): number[] {
  const pts = framePoints(path);
  return pts.map((p, i) => distance(p, pts[(i + 1) % pts.length]));
}

/**
 * 单元绕轴的旋转对称阶。相容律读它而不是顶点数（06-form-space.md §3）。
 * 正多边形就是边数；一般多边形要从几何算。
 */
export function frameRotationalOrder(path: FramePath): number {
  return path.kind === 'regular-polygon'
    ? path.sides
    : polygonRotationalOrder(framePoints(path));
}

/**
 * 标称边长：模板校准与 UI 显示用的那一个数。
 * 正多边形与菱形的所有边等长，取最长边是精确的；一般多边形取最长边，
 * 因为校准要量的是纸上最长的那段可测特征。
 */
export function nominalEdgeLengthMm(path: UnitProgram['path']): number {
  if (path.kind === 'polyhedral-skeleton' || path.kind === 'regular-polygon') {
    return path.edgeLengthMm;
  }
  return frameEdgeLengths(path).reduce((a, b) => Math.max(a, b), 0);
}

/**
 * 把平面框整体缩放到给定的标称边长。UI 上「边长」这一个滑块因此对两种路径都成立：
 * 正多边形改 `edgeLengthMm`，一般多边形按比例缩放全部顶点（形状不变、对称阶不变）。
 */
export function scaleFrameToEdgeLength(path: FramePath, edgeLengthMm: number): FramePath {
  if (path.kind === 'regular-polygon') return { ...path, edgeLengthMm };
  const current = nominalEdgeLengthMm(path);
  if (current <= 0) return path;
  const k = edgeLengthMm / current;
  return { ...path, verticesMm: path.verticesMm.map<PointMm>(([x, y]) => [x * k, y * k]) };
}

/** 多边形第 i 个顶点处的内角（弧度） */
export function interiorAngleRad(points: readonly Vec3[], i: number): number {
  const n = points.length;
  const p = points[i];
  const a = points[(i - 1 + n) % n];
  const b = points[(i + 1) % n];
  const ax = a[0] - p[0];
  const ay = a[1] - p[1];
  const bx = b[0] - p[0];
  const by = b[1] - p[1];
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 1e-12 || lb < 1e-12) return 0;
  return Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
}

/**
 * 菱形：四边等长、两组对角相等，绕原点 2 阶旋转对称。
 * `acuteDeg` 是落在 ±x 轴上那两个顶点处的内角；黄金菱形是 `2·atan(1/φ) ≈ 63.435°`
 * （菱形三十面体的面），对角线长度比正好是 φ。
 *
 * 顶点绕原点给出，因为旋转对称是相对**局部原点**判定的（见 `polygonRotationalOrder`）。
 */
export function rhombusPath(edgeLengthMm: number, acuteDeg: number): PolygonPath {
  const half = (acuteDeg * Math.PI) / 360;
  const px = edgeLengthMm * Math.cos(half);
  const py = edgeLengthMm * Math.sin(half);
  return {
    kind: 'polygon',
    verticesMm: [[px, 0], [0, py], [-px, 0], [0, -py]],
  };
}

/** 黄金菱形的锐角（度）：菱形三十面体的面 */
export const GOLDEN_RHOMBUS_ACUTE_DEG = (2 * Math.atan(2 / (1 + Math.sqrt(5))) * 180) / Math.PI;

/** 若这是一个菱形，返回 `rhombusPath` 的 `acuteDeg`；否则返回 null */
export function rhombusAcuteDeg(path: FramePath): number | null {
  if (path.kind !== 'polygon' || path.verticesMm.length !== 4) return null;
  const lengths = frameEdgeLengths(path);
  const spread = Math.max(...lengths) - Math.min(...lengths);
  if (spread > ROTATIONAL_SYMMETRY_TOLERANCE_MM) return null;
  return (interiorAngleRad(framePoints(path), 0) * 180) / Math.PI;
}

export function buildUnitGeometry(unit: UnitProgram): UnitGeometry {
  return unit.path.kind === 'polyhedral-skeleton'
    ? buildSkeletonGeometry(unit)
    : buildFrameGeometry(unit);
}

function buildFrameGeometry(unit: UnitProgram): UnitGeometry {
  const path = unit.path;
  if (path.kind === 'polyhedral-skeleton') throw new Error('路径类型不匹配');
  if (path.kind === 'regular-polygon' && path.sides < 3) throw new Error('正多边形边数需 ≥ 3');
  const points = framePoints(path);
  if (points.length < 3) throw new Error('平面框至少需要 3 个顶点');
  const lengths = frameEdgeLengths(path);
  return {
    unitId: unit.id,
    loops: [{ points, closed: true, planeNormal: [0, 0, 1] }],
    edgeLengthMm: nominalEdgeLengthMm(path),
    perimeterMm: lengths.reduce((a, b) => a + b, 0),
    circumradiusMm: points.reduce((r, p) => Math.max(r, Math.hypot(p[0], p[1], p[2])), 0),
    // 一般多边形每个拐角的外角都可能不同；这里的标量只是「典型值」，
    // 模板真正用的折角是 plan.ts 从实例点逐角反算的，不读这个字段。
    turnAngleRad: (2 * Math.PI) / points.length,
    cornerCount: points.length,
  };
}

function buildSkeletonGeometry(unit: UnitProgram): UnitGeometry {
  if (unit.path.kind !== 'polyhedral-skeleton') throw new Error('路径类型不匹配');
  const spec = skeletonSpec(unit.path);
  const loops: UnitLoop[] = spec.edges.map(([i, j]) => {
    const a = spec.vertices[i];
    const b = spec.vertices[j];
    return { points: [a, b], closed: false, planeNormal: edgePlaneNormal(a, b) };
  });
  const edgeLengthMm = distance(spec.vertices[spec.edges[0][0]], spec.vertices[spec.edges[0][1]]);
  return {
    unitId: unit.id,
    loops,
    edgeLengthMm,
    perimeterMm: edgeLengthMm * spec.edges.length,
    circumradiusMm: edgeLengthMm * spec.circumradiusPerEdge,
    turnAngleRad: 0,
    cornerCount: 0,
  };
}
