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

export const SCHEMA_VERSION = '0.6.0';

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

/** 单元局部 XY 平面上的一点（mm） */
export type PointMm = readonly [number, number];

/**
 * 一般平面多边形：顶点显式给出，不要求等边等角。
 * 菱形、鸢形、不等边三角形、带尖角的多边形都落在这里。
 *
 * 为什么存顶点而不是「边长 + 转角」：模板与 BOM 本来就是从**实例的世界坐标点**
 * 反算段长与转角的（`fabrication/plan.ts` 的 `instanceRecipe`），
 * 存一份转角只会多出一个可能与顶点不一致的真相。
 *
 * 为什么不存旋转对称阶：它是几何事实，由 `polygonRotationalOrder` 算出来。
 * 存在文档里就可能撒谎——而轨道要不要折叠正取决于它（06-form-space.md §3），
 * 撒谎的后果是诊断说 30 份、实际生成 60 份。
 *
 * 约定：顶点绕单元局部 +Z 逆时针排列，闭合时不重复首点；
 * 旋转对称性是相对**局部原点**判定的，因此对称图形应当以原点为中心给出。
 */
export interface PolygonPath {
  readonly kind: 'polygon';
  readonly verticesMm: readonly PointMm[];
}

/** `strip-frame` 能用的平面闭合路径 */
export type FramePath = RegularPolygonPath | PolygonPath;

/**
 * `skeletal-module` 支持的骨架（06-form-space.md §10 第 3 条）。
 *
 * 写成数组而不是裸联合类型，是为了让文档校验能对着同一份清单检查——
 * 两处各写一份的话，加一个骨架时总会漏掉校验那一份。
 * 各自在十二面体旋转群下的轨道大小（5 / 5 / 5 / 1）由 `skeleton.test.ts` 固化。
 */
export const SKELETON_SOLIDS = ['tetrahedron', 'cube', 'octahedron', 'icosahedron'] as const;

export type SkeletonSolid = (typeof SKELETON_SOLIDS)[number];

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

/** 单元局部空间里的一点（mm） */
export type Point3Mm = readonly [number, number, number];

/**
 * 一般棱骨架：顶点与棱**显式给出**，不要求是柏拉图立体（06-form-space.md §13）。
 *
 * 为什么需要它：融合检测能从平面框族里**推导**出多回路刚体
 * （20 个三角形在一个特定参数点上并成 5 个四面体），而 `PolyhedralSkeletonPath`
 * 只认 4 个硬编码立体，装不下推导结果。硬编码那份因此降格成校验集——
 * 用这里的顶点表写出来的正四面体必须与它逐项吻合（`skeleton.test.ts` 守着）。
 *
 * 约定：顶点在单元局部坐标里（mm），棱是顶点下标对；不要求连通，
 * 但每个顶点至少要落在一条棱上，孤立点会被文档校验拒绝。
 * 尺寸直接写在坐标里，没有单独的 `edgeLengthMm`——一般图上各棱可以不等长，
 * 存一个标量只会多出一个可能与顶点表不一致的真相（与 `PolygonPath` 同一个理由）。
 */
export interface SkeletonGraphPath {
  readonly kind: 'skeleton-graph';
  readonly verticesMm: readonly Point3Mm[];
  readonly edges: readonly (readonly [number, number])[];
}

/** `skeletal-module` 能用的骨架路径 */
export type SkeletonPath = PolyhedralSkeletonPath | SkeletonGraphPath;

/**
 * 骨架路径判别式。加 `skeleton-graph` 时全仓库有六处写着
 * `path.kind === 'polyhedral-skeleton'`，其中每一处的真实意图都是「这是不是骨架」；
 * 逐处改成两项或运算迟早会漏掉一处，而漏掉的后果是骨架被当成平面框去建几何。
 */
export function isSkeletonPath(path: UnitPath): path is SkeletonPath {
  return path.kind === 'polyhedral-skeleton' || path.kind === 'skeleton-graph';
}

/** M2 会加入 { kind: 'star-polygon', p, q } 等，因此这里保持可辨识联合 */
export type UnitPath = FramePath | SkeletonPath;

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
  readonly path: FramePath;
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
  readonly path: SkeletonPath;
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

/**
 * 一条 placement 就是复合体里的一「族」（06-form-space.md §7）：
 * 参考照片里内层是 5 次轴上的多边形框、外层是 3 次轴上的三角形框，各是一族。
 * 同一条 placement 里的多个 layer 是**同心层**，属于同一族。
 */
export interface PlacementProgram {
  readonly id: string;
  /** 族名，出现在诊断、BOM 与装配步骤里 */
  readonly label: string;
  readonly anchorDomain: AnchorDomain;
  readonly symmetry: SymmetryGroupId;
  /** 只保留这些锚点索引；空数组表示全部 */
  readonly anchorFilter: readonly number[];
  /**
   * 族级调色板偏移：族内每个 layer 的 colorIndex 都加上它。
   * 「内层一色、外层一色」因此是一个控制项，而不是逐层去数调色板下标；
   * `colorPerGroup` 会让一个族占掉连续几个色位，靠这个偏移把两族错开。
   */
  readonly colorOffset: number;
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
