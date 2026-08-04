/**
 * PaperBallDocument —— 唯一源数据（01-architecture.md §6）。
 *
 * 约定：
 * - JSON 可序列化，带 schemaVersion；
 * - 长度单位毫米，角度序列化为度；
 * - 派生网格、BVH、截图都不保存；
 * - 实体有稳定 ID，引用不依赖数组下标。
 */
import type { AnchorDomain } from '../kernel/anchors.ts';
import type { CarrierFamily } from '../kernel/carriers.ts';
import type { SymmetryGroupId } from '../kernel/symmetry.ts';

export const SCHEMA_VERSION = '0.4.0';

export type Handedness = 'left' | 'right';

/** 验证等级（01-architecture.md §9）。等级只由检查结果决定，不由 UI 随意提升。 */
export type ValidationLevel =
  | 'preview-only'
  | 'geometry-checked'
  | 'fabrication-candidate'
  | 'physical-verified';

/** 连接口。M1 只在 schema 中预留，不开放编辑（ADR-002）。 */
export interface Port {
  readonly id: string;
  /** 沿路径的归一化弧长位置 [0,1) */
  readonly at: number;
  readonly kind: 'join' | 'lock' | 'carry';
}

export interface RegularPolygonPath {
  readonly kind: 'regular-polygon';
  readonly sides: number;
  readonly edgeLengthMm: number;
}

/** `skeletal-module` 支持的骨架 */
export type SkeletonSolid = 'tetrahedron';

/**
 * 多面体棱骨架：每条棱是一条独立的直纸带，顶点处靠端头折片互锁。
 * 与 `regular-polygon` 的关键区别是它**不是平面闭合回路**——
 * 顶点处三条棱汇聚，纸带在这里不能用镜面平折拐弯。
 */
export interface PolyhedralSkeletonPath {
  readonly kind: 'polyhedral-skeleton';
  readonly solid: SkeletonSolid;
  readonly edgeLengthMm: number;
}

/** M2 会加入 { kind: 'star-polygon', p, q } 等，因此这里保持可辨识联合 */
export type UnitPath = RegularPolygonPath | PolyhedralSkeletonPath;

/**
 * V 折的折向策略。
 *
 * - `outward`：**基础花球的折法**。整条纸带山脊统一朝外、全长不翻转，
 *   交叉处的避让完全来自标称几何本身的间距（实物花球都是这样折的）。
 *   代价是它对交叉净空提出硬要求：间距不够时只能改参数，折向帮不上忙。
 * - `per-crossing`：折向逐交叉翻转，上下两条各朝远离对方的一侧折开。
 *   需要的间距最小（只要一个纸厚），但纸带上会出现许多 crimp 翻转点。
 */
export type VFoldOrientation = 'outward' | 'per-crossing';

/**
 * 沿纸带长度方向的中心折线（V 形折）。
 * `angleDeg` 是两翼之间的二面角，180° 表示不折（退化成平纸带）。
 * `orientation` 决定折向沿纸带是否翻转，见 VFoldOrientation。
 */
export interface VFoldSpec {
  readonly angleDeg: number;
  readonly orientation: VFoldOrientation;
}

export interface StripSpec {
  readonly widthMm: number;
  readonly previewThicknessMm: number;
  readonly miterLimit: number;
  readonly vFold: VFoldSpec;
}

export interface StripFrameUnit {
  readonly id: string;
  readonly family: 'strip-frame';
  readonly label: string;
  readonly path: RegularPolygonPath;
  readonly strip: StripSpec;
  readonly ports: readonly Port[];
}

/**
 * 顶点节点的制作配方（02-algorithms.md §4.2：没有注册配方的节点不允许生成制作方案）。
 * `vertex-tab-lock`：纸带端头沿 γ = (180° − 棱夹角)/2 折出折片，
 * 塞进相邻纸带的 V 形槽里——槽本身就是口袋，这正是实物 FIT 的锁合方式。
 */
export interface JointSpec {
  readonly kind: 'vertex-tab-lock';
  readonly tabLengthMm: number;
}

export interface SkeletalModuleUnit {
  readonly id: string;
  readonly family: 'skeletal-module';
  readonly label: string;
  readonly path: PolyhedralSkeletonPath;
  readonly strip: StripSpec;
  readonly joint: JointSpec;
  readonly ports: readonly Port[];
}

/** 后续会加入 panel-fold */
export type UnitProgram = StripFrameUnit | SkeletalModuleUnit;

/** 同心层（02-algorithms.md §5.3）。M1 固定一层，但序列化为数组。 */
export interface LayerProgram {
  readonly id: string;
  readonly unitId: string;
  readonly scale: number;
  readonly radialOffsetMm: number;
  readonly phaseDeg: number;
  readonly handedness: Handedness;
  readonly colorIndex: number;
  /**
   * true 时同一个单元轨道里的每份拷贝取不同配色
   * （FIT 的五个四面体各一色；同一份拷贝的所有纸带同色）。
   */
  readonly colorPerGroup: boolean;
}

export interface PlacementProgram {
  readonly id: string;
  readonly anchorDomain: AnchorDomain;
  readonly symmetry: SymmetryGroupId;
  /** 只保留这些锚点索引；空数组表示全部 */
  readonly anchorFilter: readonly number[];
  readonly layers: readonly LayerProgram[];
}

export interface WeaveOverride {
  /** 稳定 crossing key（由两条路径的稳定 ID 与弧长桶生成） */
  readonly crossingKey: string;
  /** true 表示 A 在 B 上 */
  readonly aOverB: boolean;
}

export interface WeaveProgram {
  readonly mode: 'none' | 'alternating';
  /** 交叉后所需的额外安全间隙 */
  readonly safetyGapMm: number;
  /** 判定为交叉候选的最近距离阈值 */
  readonly crossingToleranceMm: number;
  readonly minCrossingAngleDeg: number;
  readonly endpointGuardMm: number;
  readonly overrides: readonly WeaveOverride[];
}

export type PaperSize = 'A4' | 'Letter';
export type JoinMethod = 'glue-tab';

export interface FabricationProfile {
  readonly paper: PaperSize;
  readonly paperThicknessMm: number;
  readonly minStripWidthMm: number;
  /** 厚纸折弯的经验补偿，实物测量后回写（02-algorithms.md §10.2） */
  readonly foldAllowanceMm: number;
  readonly join: JoinMethod;
  readonly glueTabLengthMm: number;
  readonly spliceTabLengthMm: number;
  readonly pageMarginMm: number;
  /** 实物打印测得的缩放百分比，100 表示无偏差 */
  readonly measuredPrintScalePercent: number;
  readonly notes: string;
}

export interface GeneratorProvenance {
  readonly generator: string;
  readonly rootSeed: string;
  readonly candidateIndex: number;
  readonly repairs: readonly string[];
}

export interface PhysicalVerification {
  readonly verifiedAt: string;
  readonly paperDescription: string;
  readonly measuredEdgeLengthMm: number;
  readonly notes: string;
}

export interface PaperBallDocument {
  readonly schemaVersion: string;
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly seed: string;
  readonly carrier: {
    readonly family: CarrierFamily;
    readonly circumradiusMm: number;
  };
  readonly units: readonly UnitProgram[];
  readonly placements: readonly PlacementProgram[];
  readonly weave: WeaveProgram;
  readonly fabrication: FabricationProfile;
  readonly palette: readonly string[];
  readonly provenance?: GeneratorProvenance;
  readonly physicalVerification?: PhysicalVerification;
}
