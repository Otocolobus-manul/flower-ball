/**
 * M1 有界生成器（02-algorithms.md §8.1）。
 *
 * 不做完整 grammar search：只在已验证的安全参数域内带 seed 地枚举/采样，
 * 候选由 hash(rootSeed, candidateIndex, stage) 决定，串行与并行结果一致。
 * 每个候选都是完整的 PaperBallDocument，可无损载入手动编辑器并进入制作链路。
 */
import { buildCarrier } from '../kernel/carriers.ts';
import { buildModel, type DerivedModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import type { FabricationPlan } from '../fabrication/types.ts';
import { hashSeed, makeRng, quantize } from '../domain/rng.ts';
import { distance } from '../kernel/math.ts';
import { touchDocument } from '../domain/document.ts';
import type { PaperBallDocument } from '../domain/types.ts';

export interface SafeDomain {
  readonly allowedSides: readonly number[];
  readonly testedPhasesDeg: readonly number[];
  readonly radialOffsetRangeMm: readonly [number, number];
  readonly stripWidthRangeMm: readonly [number, number];
  /** V 折二面角的安全域（度）。折得越深交叉越容易让开，但纸带越难折得准。 */
  readonly vFoldAngleRangeDeg: readonly [number, number];
  /** 单元外接半径相对母体面外接半径的倍数 */
  readonly sizeFactorRange: readonly [number, number];
  readonly paletteIndices: readonly number[];
}

/**
 * 安全域说明。
 *
 * 1. M1 的布置是「面锚点 + 完整旋转轨道」，面的稳定子群是 C5。
 *    只有本身具有 5 次对称的单元（p 是 5 的倍数）才会折叠成 12 个实例；
 *    其他边数会在同一个面上生成 5 份互相旋转的副本（60 实例），
 *    在当前 golden path 里必然产生非设计性重叠。
 * 2. 默认折向是「山脊统一朝外」（基础花球），交叉的避让只能来自标称间距，
 *    于是尺寸域被夹在一个窄窗口里：单元太小交叉挤在一起让不开，
 *    太大则相邻单元开始二次相交、需要大位移。实测窗口（sizeFactor 相对母体面外接半径，
 *    因此与母体半径无关）是 sizeFactor ≈ 1.42–1.58、纸带宽 5–6.5 mm。
 *    p = 10 在这个窗口里没有可行点，等母体族/半径域放开后再放回来。
 */
export const DEFAULT_SAFE_DOMAIN: SafeDomain = {
  allowedSides: [5],
  testedPhasesDeg: [0, 18, 36],
  radialOffsetRangeMm: [-2, 2],
  stripWidthRangeMm: [5, 6.5],
  vFoldAngleRangeDeg: [60, 110],
  sizeFactorRange: [1.42, 1.58],
  paletteIndices: [0, 1, 2, 3, 4],
};

export interface CandidateMetrics {
  readonly instanceCount: number;
  readonly crossingCount: number;
  readonly minNonDesignClearanceMm: number;
  readonly paperAreaMm2: number;
  readonly totalStripLengthMm: number;
  readonly errorCount: number;
  readonly warningCount: number;
}

export interface Candidate {
  readonly index: number;
  readonly seed: string;
  readonly document: PaperBallDocument;
  readonly metrics: CandidateMetrics;
  readonly repairs: readonly string[];
  readonly accepted: boolean;
  readonly rejectionReason?: string;
}

export interface GenerateOptions {
  readonly rootSeed: string;
  readonly budget?: number;
  readonly domain?: SafeDomain;
  readonly maxRepairs?: number;
  /** 允许取消：返回 true 时立即停止 */
  readonly shouldCancel?: () => boolean;
}

export const GENERATOR_VERSION = 'bounded-v1';

/** 生成阶段只关心结构，不让时间戳进入候选评估 */
const FIXED_PLAN_TIMESTAMP = '1970-01-01T00:00:00.000Z';

interface Overrides {
  widthMm?: number;
  radialOffsetMm?: number;
  phaseDeg?: number;
  vFoldAngleDeg?: number;
  /** 单元尺寸倍数；放大单元会把交叉推开，是「山脊朝外让不开」最直接的修复 */
  sizeFactor?: number;
}

/** 由边长反解当前尺寸倍数（variantOf 里 edgeLength = 2·faceR·sizeFactor·sin(π/p) 的逆） */
function currentSizeFactor(doc: PaperBallDocument, faceR: number): number {
  const path = doc.units[0].path;
  if (path.kind !== 'regular-polygon') throw new Error('尺寸倍数只对正多边形单元有定义');
  return path.edgeLengthMm / (2 * faceR * Math.sin(Math.PI / path.sides));
}

/** 母体面的外接半径，用来把单元尺寸表达成与母体相关的安全倍数 */
function faceCircumradius(doc: PaperBallDocument): number {
  const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
  const face = carrier.mesh.faces[0];
  return distance(face.centroid, carrier.mesh.positions[face.vertices[0]]);
}

function variantOf(
  base: PaperBallDocument,
  rootSeed: string,
  index: number,
  domain: SafeDomain,
  faceR: number,
  overrides: Overrides = {},
): PaperBallDocument {
  const unit = base.units[0];
  if (unit.family !== 'strip-frame') {
    // 骨架单元的安全域（棱长、折片、顶点配方）还没有做过扫描，
    // 与其乱采样不如明确拒绝，见 04-roadmap.md。
    throw new Error('有界生成器目前只支持 strip-frame 单元；骨架单元请手动调参');
  }
  const rng = makeRng(rootSeed, index, 'params');
  const sides = rng.pick(domain.allowedSides);
  const phaseDeg = overrides.phaseDeg ?? rng.pick(domain.testedPhasesDeg);
  const sizeFactor = overrides.sizeFactor ?? quantize(
    rng.range(domain.sizeFactorRange[0], domain.sizeFactorRange[1]), 0.05,
  );
  const widthMm = overrides.widthMm ?? quantize(
    rng.range(domain.stripWidthRangeMm[0], domain.stripWidthRangeMm[1]), 0.5,
  );
  const radialOffsetMm = overrides.radialOffsetMm ?? quantize(
    rng.range(domain.radialOffsetRangeMm[0], domain.radialOffsetRangeMm[1]), 0.5,
  );
  const vFoldAngleDeg = overrides.vFoldAngleDeg ?? quantize(
    rng.range(domain.vFoldAngleRangeDeg[0], domain.vFoldAngleRangeDeg[1]), 5,
  );
  const colorIndex = rng.pick(domain.paletteIndices);
  const edgeLengthMm = quantize(2 * faceR * sizeFactor * Math.sin(Math.PI / sides), 0.5);

  const placement = base.placements[0];
  const layer = placement.layers[0];
  return touchDocument({
    ...base,
    id: `${base.id}_c${index}`,
    name: `候选 ${index + 1} · ${sides} 边形`,
    seed: `${rootSeed}#${index}`,
    units: [{
      ...unit,
      label: `正${sides}边形纸带框`,
      path: { kind: 'regular-polygon', sides, edgeLengthMm },
      strip: { ...unit.strip, widthMm, vFold: { ...unit.strip.vFold, angleDeg: vFoldAngleDeg } },
    }],
    placements: [{
      ...placement,
      layers: [{ ...layer, phaseDeg, radialOffsetMm, colorIndex }],
    }],
    provenance: {
      generator: GENERATOR_VERSION,
      rootSeed,
      candidateIndex: index,
      repairs: [],
    },
  });
}

function metricsOf(model: DerivedModel, plan: FabricationPlan): CandidateMetrics {
  return {
    instanceCount: model.metrics.instanceCount,
    crossingCount: model.metrics.crossingCount,
    minNonDesignClearanceMm: model.metrics.minNonDesignClearanceMm,
    paperAreaMm2: model.metrics.paperAreaMm2,
    totalStripLengthMm: model.metrics.totalStripLengthMm,
    // 硬约束覆盖整条链路：几何通过但模板折不出来的候选同样要淘汰
    errorCount: plan.validationSummary.errors,
    warningCount: plan.validationSummary.warnings,
  };
}

/**
 * 修复算子（02-algorithms.md §8.5）：只调整文档中可见参数并记录原因。
 * 超出安全域即淘汰，不偷偷解除约束。
 */
function repairOnce(
  doc: PaperBallDocument,
  model: DerivedModel,
  plan: FabricationPlan,
  domain: SafeDomain,
  faceR: number,
): (Overrides & { reason: string }) | null {
  const unit = doc.units[0];
  const layer = doc.placements[0].layers[0];
  const outwardInfeasible = model.diagnostics.some((d) => d.code === 'vfold/outward-infeasible');

  if (outwardInfeasible) {
    // 山脊统一朝外时让开量正比于纸带宽度，只有「把交叉推开」或「纸带变窄」两条路。
    const sizeFactor = quantize(currentSizeFactor(doc, faceR) + 0.1, 0.05);
    if (sizeFactor <= domain.sizeFactorRange[1]) {
      return { sizeFactor, reason: `单元放大到 ${sizeFactor.toFixed(2)} 倍，把交叉推开让山脊朝外也能穿过` };
    }
    const nextWidth = quantize(unit.strip.widthMm - 1, 0.5);
    if (nextWidth >= domain.stripWidthRangeMm[0] && nextWidth >= doc.fabrication.minStripWidthMm) {
      return { widthMm: nextWidth, reason: `减小纸带宽度到 ${nextWidth} mm，山脊朝外时需要的间距随宽度线性下降` };
    }
  }
  const hasOverlap = model.diagnostics.some((d) => d.code === 'collision/non-design');
  const tooDense = model.diagnostics.some((d) => d.code === 'weave/crossings-too-dense');
  const hasParityConflict = model.parity.conflicts.length > 0;
  const creaseOverlap = plan.diagnostics.some((d) => d.code === 'template/crease-overlap');
  const tightCrossing = model.diagnostics.some((d) => d.code === 'clearance/crossing');

  if (tightCrossing) {
    // 折得更深：折槽变深、横向变窄，交叉处更容易让开
    const nextAngle = quantize(unit.strip.vFold.angleDeg - 15, 5);
    if (nextAngle >= domain.vFoldAngleRangeDeg[0]) {
      return { vFoldAngleDeg: nextAngle, reason: `V 折二面角收到 ${nextAngle}°，加深折槽让交叉处让开` };
    }
  }

  if (creaseOverlap) {
    const nextWidth = quantize(unit.strip.widthMm - 1.5, 0.5);
    if (nextWidth >= domain.stripWidthRangeMm[0] && nextWidth >= doc.fabrication.minStripWidthMm) {
      return { widthMm: nextWidth, reason: `减小纸带宽度到 ${nextWidth} mm，使相邻折线不再相交` };
    }
  }
  if (hasOverlap || tooDense) {
    const nextOffset = quantize(layer.radialOffsetMm + 2, 0.5);
    if (nextOffset <= domain.radialOffsetRangeMm[1]) {
      return { radialOffsetMm: nextOffset, reason: `增大径向偏移到 ${nextOffset} mm 以化解重叠` };
    }
    const nextWidth = quantize(unit.strip.widthMm - 1, 0.5);
    if (nextWidth >= domain.stripWidthRangeMm[0] && nextWidth >= doc.fabrication.minStripWidthMm) {
      return { widthMm: nextWidth, reason: `减小纸带宽度到 ${nextWidth} mm 以化解重叠` };
    }
  }
  if (hasParityConflict) {
    // 微调相位以改变交叉图的奇偶结构，只在已验证的相位集合内移动
    const order = [...domain.testedPhasesDeg];
    const at = order.indexOf(layer.phaseDeg);
    const next = order[(at + 1) % order.length];
    if (at >= 0 && next !== layer.phaseDeg) {
      return { phaseDeg: next, reason: `相位改为 ${next}° 以避开无法交替的交叉图` };
    }
  }
  return null;
}

export function generateCandidates(
  base: PaperBallDocument,
  options: GenerateOptions,
): Candidate[] {
  const domain = options.domain ?? DEFAULT_SAFE_DOMAIN;
  const budget = options.budget ?? 8;
  const maxRepairs = options.maxRepairs ?? 2;
  const faceR = faceCircumradius(base);
  const out: Candidate[] = [];

  for (let index = 0; index < budget; index++) {
    if (options.shouldCancel?.()) break;
    const repairs: string[] = [];
    let overrides: Overrides = {};
    let doc = variantOf(base, options.rootSeed, index, domain, faceR, overrides);
    let model = buildModel(doc);
    let plan = buildFabricationPlan(doc, model, { now: FIXED_PLAN_TIMESTAMP });

    for (let attempt = 0; attempt < maxRepairs; attempt++) {
      const fix = repairOnce(doc, model, plan, domain, faceR);
      if (!fix) break;
      const { reason, ...params } = fix;
      repairs.push(reason);
      overrides = { ...overrides, ...params };
      doc = variantOf(base, options.rootSeed, index, domain, faceR, overrides);
      model = buildModel(doc);
      plan = buildFabricationPlan(doc, model, { now: FIXED_PLAN_TIMESTAMP });
    }

    const metrics = metricsOf(model, plan);
    const accepted = metrics.errorCount === 0;
    const withProvenance: PaperBallDocument = {
      ...doc,
      provenance: { ...doc.provenance!, repairs: [...repairs] },
    };
    out.push({
      index,
      seed: `${options.rootSeed}#${index}`,
      document: withProvenance,
      metrics,
      repairs,
      accepted,
      rejectionReason: accepted
        ? undefined
        : plan.diagnostics.find((d) => d.severity === 'error')?.message ?? '未知硬约束失败',
    });
  }
  return out;
}

/** 候选排序键：先看是否通过，再看净空与用料，稳定可复现 */
export function candidateSortKey(c: Candidate): number {
  const base = c.accepted ? 0 : 1e9;
  const clearance = Number.isFinite(c.metrics.minNonDesignClearanceMm)
    ? -c.metrics.minNonDesignClearanceMm
    : 0;
  return base + clearance * 100 + c.metrics.paperAreaMm2 / 1e5 + hashSeed(c.seed) / 1e12;
}
