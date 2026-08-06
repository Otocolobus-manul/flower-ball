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
import { isSkeletonPath, type FramePath, type PointMm, type PolygonPath, type UnitProgram } from '../domain/types.ts';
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
 * k 阶对称 = 存在一个循环移位 s，使得「整体旋转 2π/k」把顶点序列变成移位 s 后的序列。
 * 正 p 边形返回 p；菱形返回 **2**（不是 4）——它决定了菱形要放在 2 次棱轴上
 * 才折叠成 30 份，放在 3 次或 5 次轴上都会散成完整轨道。
 *
 * **移位量 s 必须搜出来，不能假定 s = n/k。** 顶点按 {p/q} 星序给出时
 * （五角星是 V0,V2,V4,V1,V3），转 72° 落到的是列表里第 3 个顶点而不是第 1 个；
 * 按 s = n/k 去验证会把五角星判成 1 阶，而轨道去重照样会把它折叠成 12 份——
 * 诊断说 60 份、内核给 12 份，正是 `PolygonPath` 注释里说的那种撒谎。
 */
export function polygonRotationalOrder(
  points: readonly Vec3[],
  toleranceMm = ROTATIONAL_SYMMETRY_TOLERANCE_MM,
): number {
  const n = points.length;
  if (n < 2) return 1;
  for (let k = n; k >= 2; k--) {
    if (n % k !== 0) continue;
    const angle = (2 * Math.PI) / k;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const matches = (i: number, j: number): boolean => {
      const [x, y, z] = points[i];
      const q = points[j];
      return Math.abs(cos * x - sin * y - q[0]) <= toleranceMm
        && Math.abs(sin * x + cos * y - q[1]) <= toleranceMm
        && Math.abs(z - q[2]) <= toleranceMm;
    };
    // 旋转把第 0 个顶点送到哪个顶点上，就试哪个移位量；重合顶点已被文档校验挡掉，
    // 所以命中的 s 至多几个，逐个验证整条序列。
    for (let s = 0; s < n; s++) {
      if (!matches(0, s)) continue;
      let ok = true;
      for (let i = 1; i < n && ok; i++) ok = matches(i, (i + s) % n);
      if (ok) return k;
    }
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
  // 一般骨架各棱可以不等长，没有单独的 edgeLengthMm：取最长的一条，
  // 与一般多边形同一个理由——校准要量的是纸上最长的那段可测特征
  if (path.kind === 'skeleton-graph') {
    return path.edges.reduce((m, [a, b]) => {
      const [p0, p1] = [path.verticesMm[a], path.verticesMm[b]];
      return Math.max(m, Math.hypot(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]));
    }, 0);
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

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * {p/q} 星形多边形（06-form-space.md §10 第 1 条）：顶点仍均布在同一个外接圆上，
 * 但按每次跨 `q` 个顶点的顺序连起来。`edgeLengthMm` 是纸上真正的一段——
 * 跨 q 个顶点的弦，不是外接多边形的边。
 *
 * 只接受 `gcd(p, q) = 1` 的**单回路**星形（{5/2}、{7/2}、{7/3}、{8/3}、{9/2} …）。
 * `gcd > 1` 时 {p/q} 是 gcd 个多边形叠起来的复合星形（{6/2} 就是两个三角形），
 * 它不是一条闭合路径；在本模型里那等价于**同一族里两层不同相位的多边形**，
 * 内核早就支持多层，不需要给它一个新的路径类型。
 *
 * ⚠️ 这类框在**自身平面内自交**，交点处两条纸带的标称分离量恰好是 0，
 * 山脊朝外的 V 折让不开。`buildModel` 会给出 `unit/self-intersecting` 错误。
 * 要的如果是「尖角」外观，用 `spikedPolygonPath`（第 2 条），它是简单闭合曲线。
 */
export function starPolygonPath(sides: number, step: number, edgeLengthMm: number): PolygonPath {
  if (!Number.isInteger(sides) || !Number.isInteger(step)) throw new Error('{p/q} 的 p、q 必须是整数');
  if (sides < 5) throw new Error('星形多边形至少需要 5 个顶点');
  if (step < 2 || step > (sides - 1) / 2) throw new Error(`{${sides}/${step}} 的 q 需在 2..${Math.floor((sides - 1) / 2)}`);
  if (gcd(sides, step) !== 1) {
    throw new Error(
      `{${sides}/${step}} 的 gcd 是 ${gcd(sides, step)}，它是 ${gcd(sides, step)} 个多边形的复合星形而不是一条闭合路径；`
      + '请改用同一族里的多层多边形（每层一个相位）',
    );
  }
  // 弦跨 q 个顶点：弦长 = 2R·sin(πq/p)
  const r = edgeLengthMm / (2 * Math.sin((Math.PI * step) / sides));
  const verticesMm: PointMm[] = [];
  for (let k = 0; k < sides; k++) {
    const a = (2 * Math.PI * ((k * step) % sides)) / sides;
    verticesMm.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return { kind: 'polygon', verticesMm };
}

/** 若这是一个 {p/q} 星形，返回 (p, q)；否则返回 null（供 UI 反查参数） */
export function starPolygonParams(path: FramePath): { sides: number; step: number } | null {
  if (path.kind !== 'polygon') return null;
  const pts = framePoints(path);
  const n = pts.length;
  if (n < 5) return null;
  const radii = pts.map((p) => Math.hypot(p[0], p[1]));
  const r = radii[0];
  if (r <= 0 || Math.max(...radii) - Math.min(...radii) > ROTATIONAL_SYMMETRY_TOLERANCE_MM) return null;
  // 相邻顶点之间的圆心角必须处处相等，且等于 2πq/p
  const stepRad = angleBetween(pts[0], pts[1]);
  const step = Math.round((stepRad * n) / (2 * Math.PI));
  if (step < 2 || gcd(n, step) !== 1) return null;
  const expected = (2 * Math.PI * step) / n;
  for (let i = 0; i < n; i++) {
    if (Math.abs(angleBetween(pts[i], pts[(i + 1) % n]) - expected) > 1e-6) return null;
  }
  return { sides: n, step: step * 2 > n ? n - step : step };
}

/** 从 a 到 b 绕原点的逆时针夹角（0..2π） */
function angleBetween(a: Vec3, b: Vec3): number {
  const d = Math.atan2(b[1], b[0]) - Math.atan2(a[1], a[0]);
  return ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
}

/**
 * 尖角多边形（06-form-space.md §10 第 2 条）：`points` 个尖角交替落在
 * 外半径 `Rt` 与内半径 `Rn` 上的**简单**闭合多边形（isotoxal 星形轮廓）。
 * 参考照片外层三角形上那种「每个角伸出长尖」的外观就是它。
 *
 * 与 {p/q} 星形的区别是全部区别：这条路径不自交，尖角处两条纸带张开一个实角
 * 而不是贴合，所以它是**能折出来的**那种星形。
 *
 * 2k 条边全部等长（尖角与凹角交替、角距处处 π/k），因此「边长」仍是一个数，
 * `scaleFrameToEdgeLength` 照常按比例缩放。旋转对称阶是 **k 不是 2k**，
 * 于是 3 尖角的星落在 3 次顶点轴上（20 份）、5 尖角的落在 5 次面轴上（12 份）。
 *
 * `spikeRatio` = Rt/Rn ≥ 1：等于 1 时退化成正 2k 边形，
 * 超过 `straightNotchSpikeRatio(points)` 后凹角变成**凹的**（尖角才真的凸出来）。
 */
export function spikedPolygonPath(
  points: number,
  edgeLengthMm: number,
  spikeRatio: number,
): PolygonPath {
  if (!Number.isInteger(points) || points < 3) throw new Error('尖角数需为 ≥ 3 的整数');
  if (!(spikeRatio >= 1)) throw new Error('尖角比需 ≥ 1（等于 1 时退化成正多边形）');
  const half = Math.PI / points;
  // 边长 e² = Rt² + Rn² − 2·Rt·Rn·cos(π/k)，代入 Rt = r·Rn 解出 Rn
  const inner = edgeLengthMm
    / Math.sqrt(spikeRatio * spikeRatio + 1 - 2 * spikeRatio * Math.cos(half));
  const outer = inner * spikeRatio;
  const verticesMm: PointMm[] = [];
  for (let j = 0; j < points; j++) {
    const a = (2 * Math.PI * j) / points;
    verticesMm.push([outer * Math.cos(a), outer * Math.sin(a)]);
    verticesMm.push([inner * Math.cos(a + half), inner * Math.sin(a + half)]);
  }
  return { kind: 'polygon', verticesMm };
}

/**
 * 凹角恰好被拉直（三点共线）时的尖角比：`1 / cos(π/k)`。
 * 小于它时凹角仍是凸的（看起来只是个圆钝的多边形），大于它才有真正的尖。
 */
export function straightNotchSpikeRatio(points: number): number {
  return 1 / Math.cos(Math.PI / points);
}

/** 若这是一个尖角多边形，返回 (尖角数, 尖角比)；否则返回 null（供 UI 反查参数） */
export function spikedPolygonParams(path: FramePath): { points: number; spikeRatio: number } | null {
  if (path.kind !== 'polygon') return null;
  const pts = framePoints(path);
  const n = pts.length;
  if (n < 6 || n % 2 !== 0) return null;
  const k = n / 2;
  const radii = pts.map((p) => Math.hypot(p[0], p[1]));
  const outer = radii.filter((_, i) => i % 2 === 0);
  const inner = radii.filter((_, i) => i % 2 === 1);
  const flat = (xs: number[]): boolean => Math.max(...xs) - Math.min(...xs)
    <= ROTATIONAL_SYMMETRY_TOLERANCE_MM;
  if (!flat(outer) || !flat(inner) || inner[0] <= 0 || outer[0] < inner[0]) return null;
  // 尖角必须落在偶数位、角距处处 π/k，否则它只是碰巧半径交替的一般多边形
  const expected = Math.PI / k;
  for (let i = 0; i < n; i++) {
    if (Math.abs(angleBetween(pts[i], pts[(i + 1) % n]) - expected) > 1e-6) return null;
  }
  return { points: k, spikeRatio: outer[0] / inner[0] };
}

/**
 * 平面框在**自身平面内**的真交点数（相邻段共享的顶点不算）。
 *
 * 它是 {p/q} 星形与手画多边形唯一的硬否决理由：交点处两条纸带的标称分离量
 * 恰好是 0，山脊朝外时无论纸带多窄都让不开，位移只作用于预览救不了实物。
 * 判据放在**单元局部坐标**上算，因为它是单元自身的性质，与放到哪个锚点上无关。
 */
export function framePlanarSelfIntersections(path: FramePath): number {
  const pts = framePoints(path);
  const n = pts.length;
  let count = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue; // 相邻段共享顶点
      if (segmentsProperlyCross(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) count += 1;
    }
  }
  return count;
}

/** 两条平面线段是否真交（各自内部相交；共端点或共线重叠不算） */
function segmentsProperlyCross(a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3): boolean {
  const rx = a1[0] - a0[0];
  const ry = a1[1] - a0[1];
  const sx = b1[0] - b0[0];
  const sy = b1[1] - b0[1];
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-12) return false;
  const qx = b0[0] - a0[0];
  const qy = b0[1] - a0[1];
  const t = (qx * sy - qy * sx) / denom;
  const u = (qx * ry - qy * rx) / denom;
  const eps = 1e-9;
  return t > eps && t < 1 - eps && u > eps && u < 1 - eps;
}

export function buildUnitGeometry(unit: UnitProgram): UnitGeometry {
  return isSkeletonPath(unit.path) ? buildSkeletonGeometry(unit) : buildFrameGeometry(unit);
}

function buildFrameGeometry(unit: UnitProgram): UnitGeometry {
  const path = unit.path;
  if (isSkeletonPath(path)) throw new Error('路径类型不匹配');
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
  if (!isSkeletonPath(unit.path)) throw new Error('路径类型不匹配');
  const spec = skeletonSpec(unit.path);
  const loops: UnitLoop[] = spec.edges.map(([i, j]) => {
    const a = spec.vertices[i];
    const b = spec.vertices[j];
    return { points: [a, b], closed: false, planeNormal: edgePlaneNormal(a, b) };
  });
  // 一般骨架各棱可以不等长：标称边长取最长的一条（与 nominalEdgeLengthMm 一致），
  // 周长按逐棱求和而不是「边长 × 棱数」，否则不等长的图上周长是错的
  const lengths = spec.edges.map(([a, b]) => distance(spec.vertices[a], spec.vertices[b]));
  const edgeLengthMm = lengths.reduce((m, x) => Math.max(m, x), 0);
  return {
    unitId: unit.id,
    loops,
    edgeLengthMm,
    perimeterMm: lengths.reduce((a, b) => a + b, 0),
    circumradiusMm: spec.vertices.reduce((m, v) => Math.max(m, Math.hypot(v[0], v[1], v[2])), 0),
    turnAngleRad: 0,
    cornerCount: 0,
  };
}
