/**
 * FabricationPlan 中间表示（01-architecture.md §8）。
 * 制作编译器不从 3D 网格「截图成 PDF」，而是先生成这份可测试的结构，
 * SVG / PDF / 网页步骤查看器都由它派生，避免三种输出互相不一致。
 */
import type { PaperSize, ValidationLevel } from '../domain/types.ts';
import type { Diagnostic } from '../kernel/diagnostics.ts';

export type Vec2 = readonly [number, number];

export type PathRole =
  | 'cut'
  | 'crease-mountain'
  | 'crease-valley'
  | 'glue-area'
  | 'splice-area'
  /** 骨架单元的端头折片：塞进相邻纸带 V 形槽的锁合区 */
  | 'lock-area'
  | 'calibration'
  | 'guide';

export interface TemplatePath {
  readonly role: PathRole;
  readonly points: readonly Vec2[];
  readonly closed: boolean;
}

export interface TemplateLabel {
  readonly at: Vec2;
  readonly text: string;
  readonly sizeMm: number;
  readonly rotationDeg: number;
}

/** 一个可裁切的纸片。长纸带被分割时会产生多个 piece。 */
export interface TemplatePiece {
  readonly id: string;
  readonly recipeKey: string;
  readonly label: string;
  /** ASCII 短码（A、B、C…）。PDF 只用 ASCII，避免嵌入 CJK 字体。 */
  readonly code: string;
  /** 同一 recipe 的第几片（分割件） */
  readonly pieceIndex: number;
  readonly pieceCount: number;
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly paths: readonly TemplatePath[];
  readonly labels: readonly TemplateLabel[];
  readonly colorHex: string;
  /** 需要裁切的份数 */
  readonly quantity: number;
}

export interface PagePlacement {
  readonly pieceId: string;
  readonly copyIndex: number;
  readonly originMm: Vec2;
  readonly rotationDeg: number;
}

export interface TemplatePage {
  readonly index: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly placements: readonly PagePlacement[];
}

export interface BomItem {
  readonly recipeKey: string;
  readonly label: string;
  readonly code: string;
  readonly unitId: string;
  readonly colorIndex: number;
  readonly colorHex: string;
  readonly quantity: number;
  /** 建议备用量（向上取整的 10%，至少 1） */
  readonly spareQuantity: number;
  readonly stripLengthMm: number;
  readonly stripWidthMm: number;
  readonly paperAreaMm2: number;
  readonly creaseCount: number;
  readonly instanceIds: readonly string[];
}

export type AssemblyAction = 'prepare' | 'place' | 'thread' | 'close' | 'lock' | 'glue';

export interface CameraSpec {
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

export interface AssemblyStep {
  readonly index: number;
  readonly action: AssemblyAction;
  readonly title: string;
  readonly detail: string;
  readonly involvedInstanceIds: readonly string[];
  /** 该步骤之前必须已完成的实例 */
  readonly requiresInstanceIds: readonly string[];
  readonly camera: CameraSpec;
  readonly explodeFactor: number;
  readonly warnings: readonly string[];
}

export interface MaterialSpec {
  readonly id: string;
  readonly paper: PaperSize;
  readonly thicknessMm: number;
  readonly description: string;
}

export interface ValidationSummary {
  readonly level: ValidationLevel;
  readonly geometryLevel: ValidationLevel;
  readonly errors: number;
  readonly warnings: number;
  readonly claims: readonly string[];
  readonly caveats: readonly string[];
}

export interface DesignSnapshot {
  readonly documentId: string;
  readonly name: string;
  readonly seed: string;
  readonly schemaVersion: string;
  readonly generatedAt: string;
  readonly carrier: string;
  readonly instanceCount: number;
}

export interface FabricationPlan {
  readonly designSnapshot: DesignSnapshot;
  readonly validationSummary: ValidationSummary;
  readonly materials: readonly MaterialSpec[];
  readonly billOfMaterials: readonly BomItem[];
  readonly pieces: readonly TemplatePiece[];
  readonly pages: readonly TemplatePage[];
  readonly assemblySteps: readonly AssemblyStep[];
  readonly diagnostics: readonly Diagnostic[];
}

export const PAPER_SIZES: Record<PaperSize, { widthMm: number; heightMm: number }> = {
  A4: { widthMm: 210, heightMm: 297 },
  Letter: { widthMm: 215.9, heightMm: 279.4 },
};
