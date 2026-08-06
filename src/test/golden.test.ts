/**
 * 金标准模型快照（02-algorithms.md §12.2）。
 * 这份摘要固定了 golden path 的数值结果：实例数、交叉数、净空、BOM 尺寸、
 * 页数与步骤数。任何几何或制作管线的改动只要影响这些数字，快照就会失败，
 * 必须显式确认再更新，避免「悄悄改变了实物尺寸」。
 */
import { expect, it } from 'vitest';
import {
  createCompoundDocument, createDefaultDocument, createFitDocument, createRhombiDocument,
  createSpikedDocument,
} from '../domain/document.ts';
import { buildModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import { frameRotationalOrder, nominalEdgeLengthMm } from '../kernel/stripFrame.ts';
import type { PaperBallDocument } from '../domain/types.ts';

function summarize(doc: PaperBallDocument): string {
  const model = buildModel(doc);
  const plan = buildFabricationPlan(doc, model, { now: '2026-01-01T00:00:00.000Z' });
  const lines: string[] = [];
  lines.push(`carrier=${doc.carrier.family} R=${doc.carrier.circumradiusMm}mm`);
  const path = doc.units[0].path;
  const shape = path.kind === 'regular-polygon' ? `p${path.sides}`
    : path.kind === 'polygon' ? `poly${path.verticesMm.length}/rot${frameRotationalOrder(path)}`
      : path.kind === 'polyhedral-skeleton' ? path.solid
        : `graph${path.verticesMm.length}v${path.edges.length}e`;
  lines.push(`unit=${shape} L=${nominalEdgeLengthMm(path).toFixed(1)}mm w=${doc.units[0].strip.widthMm}mm`);
  lines.push(`instances=${model.metrics.instanceCount} crossings=${model.metrics.crossingCount} triangles=${model.metrics.triangleCount}`);
  if (model.compound.links.length > 0) {
    lines.push(`families=${model.compound.families.map((f) => `${f.label}:${f.instanceCount}`).join(',')}`);
    lines.push(`crossFamilyLinked=${model.metrics.crossFamilyLinkedPairs}`);
  }
  lines.push(`parityConflicts=${model.parity.conflicts.length} components=${model.parity.componentCount}`);
  lines.push(`minNonDesignClearance=${model.metrics.minNonDesignClearanceMm.toFixed(2)}mm`);
  lines.push(`minCrossingClearance=${model.metrics.minCrossingClearanceMm.toFixed(2)}mm`);
  lines.push(`maxDisplacement=${model.metrics.maxDisplacementMm.toFixed(2)}mm`);
  lines.push(
    `vFold=${model.metrics.vFoldAngleDeg.toFixed(0)}° depth=${model.metrics.vFoldDepthMm.toFixed(2)}mm`
    + ` flips=${model.metrics.foldFlipCount} maxSeparation=${model.metrics.maxCrossingSeparationMm.toFixed(2)}mm`,
  );
  lines.push(`level=${plan.validationSummary.level} errors=${plan.validationSummary.errors}`);
  lines.push(`pieces=${plan.pieces.length} pages=${plan.pages.length} steps=${plan.assemblySteps.length}`);
  for (const item of plan.billOfMaterials) {
    lines.push(`bom ${item.code} qty=${item.quantity} strip=${item.stripLengthMm.toFixed(1)}x${item.stripWidthMm}mm creases=${item.creaseCount}`);
  }
  for (const d of plan.diagnostics) lines.push(`diag ${d.severity} ${d.code}`);
  return lines.join('\n');
}

it('默认 golden path 的数值金标准', () => {
  expect(summarize(createDefaultDocument())).toMatchSnapshot();
});

it('FIT 预设的数值金标准', () => {
  expect(summarize(createFitDocument())).toMatchSnapshot();
});

it('组合预设的数值金标准（内层 12 五边形 + 外层 20 三角形）', () => {
  expect(summarize(createCompoundDocument())).toMatchSnapshot();
});

it('三十个互穿菱形的数值金标准（第一个非正多边形单元）', () => {
  expect(summarize(createRhombiDocument())).toMatchSnapshot();
});

it('二十个尖角三角形的数值金标准（尖角造型 = 能折的那种星）', () => {
  expect(summarize(createSpikedDocument())).toMatchSnapshot();
});

it('关闭交织后的金标准（用于对比位移与净空的影响）', () => {
  const doc = createDefaultDocument();
  expect(summarize({ ...doc, weave: { ...doc.weave, mode: 'none' } })).toMatchSnapshot();
});
