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
import type { UnitProgram } from '../domain/types.ts';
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

export function buildUnitGeometry(unit: UnitProgram): UnitGeometry {
  return unit.path.kind === 'polyhedral-skeleton'
    ? buildSkeletonGeometry(unit)
    : buildFrameGeometry(unit);
}

function buildFrameGeometry(unit: UnitProgram): UnitGeometry {
  if (unit.path.kind !== 'regular-polygon') throw new Error('路径类型不匹配');
  const { sides, edgeLengthMm } = unit.path;
  if (sides < 3) throw new Error('正多边形边数需 ≥ 3');
  const r = regularPolygonCircumradius(sides, edgeLengthMm);
  const points: Vec3[] = [];
  for (let k = 0; k < sides; k++) {
    const a = (2 * Math.PI * k) / sides;
    points.push([r * Math.cos(a), r * Math.sin(a), 0]);
  }
  return {
    unitId: unit.id,
    loops: [{ points, closed: true, planeNormal: [0, 0, 1] }],
    edgeLengthMm,
    perimeterMm: edgeLengthMm * sides,
    circumradiusMm: r,
    turnAngleRad: (2 * Math.PI) / sides,
    cornerCount: sides,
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
