/**
 * 锚点布置与对称轨道（02-algorithms.md §5）。
 *
 * Tinstance = Tanchor · Rnormal(phase) · Translate(0,0,radialOffset) · Scale · Tlocal
 * Orbit(T0, G) = unique({ g · T0 })
 *
 * unique 使用「变换后的中心线点集签名」去重，因此单元自身的对称性
 * （例如正五边形对面心 5 次轴不变）会自动折叠，不会产生重复实例。
 */
import type { Carrier } from './carriers.ts';
import { anchorsFor, type AnchorDomain, type AnchorFrame } from './anchors.ts';
import type { LayerProgram, PaperBallDocument, PlacementProgram, UnitProgram } from '../domain/types.ts';
import { buildUnitGeometry, type UnitGeometry } from './stripFrame.ts';
import { symmetryGroupFor } from './symmetry.ts';
import {
  DEG, mat3FromAxisAngle, normalize, rigidApply, rigidApplyDir, rigidFromFrame, rigidMul,
  rigidRotation, rigidScale, rigidTranslation, type Rigid, type Vec3,
} from './math.ts';

export interface UnitInstance {
  readonly id: string;
  readonly index: number;
  readonly placementId: string;
  readonly layerId: string;
  readonly unitId: string;
  readonly colorIndex: number;
  readonly transform: Rigid;
  /** 产生该实例的种子锚点（去重后保留字典序最小的那个） */
  readonly seedAnchorId: string;
  /**
   * 同一份单元拷贝的序号。轨道去重在**单元**层面完成，
   * 多回路单元（例如四面体骨架的 6 条棱）的所有纸带共享一个 groupIndex，
   * 装配步骤与配色按它分组。
   */
  readonly groupIndex: number;
  /** 该实例来自单元的第几个回路 */
  readonly loopIndex: number;
  /** 世界坐标中心线（闭合时不重复首点） */
  readonly points: readonly Vec3[];
  readonly closed: boolean;
  /** 世界坐标纸面法向：V 折折向以它为基准 */
  readonly planeNormal: Vec3;
}

export interface PlacementResult {
  readonly instances: readonly UnitInstance[];
  readonly anchors: readonly AnchorFrame[];
  readonly unitGeometries: ReadonlyMap<string, UnitGeometry>;
}

const SIGNATURE_STEP = 1e-3; // mm

function signatureOf(points: readonly Vec3[]): string {
  return points
    .map((p) => p.map((c) => Math.round(c / SIGNATURE_STEP)).join(','))
    .sort()
    .join(';');
}

function anchorRigid(a: AnchorFrame): Rigid {
  return rigidFromFrame(a.origin, a.tangent, a.bitangent, a.normal);
}

/**
 * 层变换：绕锚点法向相位旋转 → 沿法向径向偏移 → 缩放。
 *
 * `carrier` 锚点是整块母体本身，它没有「法向」可言：绕 Z 转相位或沿 Z 平移
 * 都会破坏单元与母体的对齐，轨道也就不再折叠成 5 份。因此这里只保留缩放，
 * 并在文档校验里明确要求相位与径向偏移为 0，而不是悄悄忽略。
 */
function layerRigid(layer: LayerProgram, domain: AnchorDomain): Rigid {
  if (domain === 'carrier') return rigidScale(layer.scale);
  const phase = rigidRotation(mat3FromAxisAngle([0, 0, 1], layer.phaseDeg * DEG));
  const offset = rigidTranslation([0, 0, layer.radialOffsetMm]);
  return rigidMul(rigidMul(phase, offset), rigidScale(layer.scale));
}

/**
 * 左手实例把单元在自身平面内镜像（局部 y 取反），
 * 通过反转顶点顺序实现，避免用负缩放伪造镜像（02-algorithms.md §3.4）。
 */
function localPoints(geo: UnitGeometry, loopIndex: number, handed: 'left' | 'right'): Vec3[] {
  const pts = geo.loops[loopIndex].points.map<Vec3>((p) => (handed === 'right' ? p : [p[0], -p[1], p[2]]));
  if (handed === 'right') return pts;
  // 闭合回路镜像后要反转环向；开口路径直接整体反转即可
  return geo.loops[loopIndex].closed
    ? [pts[0], ...pts.slice(1).reverse()]
    : [...pts].reverse();
}

/** 镜像单元时纸面法向的 y 分量同样取反 */
function localNormal(geo: UnitGeometry, loopIndex: number, handed: 'left' | 'right'): Vec3 {
  const n = geo.loops[loopIndex].planeNormal;
  return handed === 'right' ? n : [n[0], -n[1], n[2]];
}

export function buildPlacements(doc: PaperBallDocument, carrier: Carrier): PlacementResult {
  const unitById = new Map<string, UnitProgram>(doc.units.map((u) => [u.id, u]));
  const unitGeometries = new Map<string, UnitGeometry>();
  for (const unit of doc.units) unitGeometries.set(unit.id, buildUnitGeometry(unit));

  const allInstances: UnitInstance[] = [];
  for (const placement of doc.placements) {
    allInstances.push(...buildOnePlacement(doc, carrier, placement, unitById, unitGeometries, allInstances.length));
  }
  const anchors = anchorsFor(carrier.mesh, doc.placements[0]?.anchorDomain ?? 'faces');
  return { instances: allInstances, anchors, unitGeometries };
}

function buildOnePlacement(
  _doc: PaperBallDocument,
  carrier: Carrier,
  placement: PlacementProgram,
  unitById: ReadonlyMap<string, UnitProgram>,
  unitGeometries: ReadonlyMap<string, UnitGeometry>,
  indexOffset: number,
): UnitInstance[] {
  const anchors = anchorsFor(carrier.mesh, placement.anchorDomain);
  const seeds = placement.anchorFilter.length > 0
    ? placement.anchorFilter.map((i) => anchors[i]).filter(Boolean)
    : anchors;
  const group = symmetryGroupFor(carrier, placement.symmetry);

  const out: UnitInstance[] = [];
  for (const layer of placement.layers) {
    const unit = unitById.get(layer.unitId);
    const geo = unitGeometries.get(layer.unitId);
    if (!unit || !geo) throw new Error(`层 ${layer.id} 引用了不存在的单元`);
    const lRigid = layerRigid(layer, placement.anchorDomain);

    // 去重在**单元**层面：签名取该拷贝全部回路的点集。
    // 单回路单元与旧实现完全一致；多回路单元（骨架）则保证同一份拷贝的
    // 所有纸带被当成一个整体（否则无法按拷贝分组装配与配色）。
    interface Copy {
      readonly anchorId: string;
      readonly transform: Rigid;
      readonly loops: { points: Vec3[]; normal: Vec3; closed: boolean }[];
    }
    const found = new Map<string, Copy>();
    for (const anchor of seeds) {
      const seedTransform = rigidMul(anchorRigid(anchor), lRigid);
      for (const g of group.elements) {
        const transform = rigidMul(rigidRotation(g), seedTransform);
        const loops = geo.loops.map((loop, loopIndex) => ({
          points: localPoints(geo, loopIndex, layer.handedness).map((p) => rigidApply(transform, p)),
          normal: normalize(rigidApplyDir(transform, localNormal(geo, loopIndex, layer.handedness))),
          closed: loop.closed,
        }));
        const sig = loops.map((l) => signatureOf(l.points)).sort().join('||');
        const prev = found.get(sig);
        if (!prev || anchor.id < prev.anchorId) {
          found.set(sig, { anchorId: anchor.id, transform, loops });
        }
      }
    }

    const ordered = [...found.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    ordered.forEach(([, copy], groupIndex) => {
      copy.loops.forEach((loop, loopIndex) => {
        const k = out.length;
        out.push({
          id: `inst_${placement.id}_${layer.id}_${String(k).padStart(3, '0')}`,
          index: indexOffset + k,
          placementId: placement.id,
          layerId: layer.id,
          unitId: layer.unitId,
          // 族级偏移把两族的色位错开；colorPerGroup 让一份拷贝占一个色位
          colorIndex: placement.colorOffset
            + (layer.colorPerGroup ? layer.colorIndex + groupIndex : layer.colorIndex),
          transform: copy.transform,
          seedAnchorId: copy.anchorId,
          groupIndex,
          loopIndex,
          points: loop.points,
          closed: loop.closed,
          planeNormal: loop.normal,
        });
      });
    });
  }
  return out;
}
