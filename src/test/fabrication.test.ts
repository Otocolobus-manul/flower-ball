/** 制作方案编译器测试（02-algorithms.md §10、§12.1） */
import { describe, expect, it } from 'vitest';
import { createDefaultDocument, documentFromJson, documentToJson } from '../domain/document.ts';
import { buildModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import { buildStripLayout, creaseAngleRad, creaseEndpoints } from '../fabrication/stripTemplate.ts';
import { pageToSvg } from '../fabrication/svg.ts';
import { planToPdf } from '../fabrication/pdf.ts';
import { PAPER_SIZES } from '../fabrication/types.ts';

const doc = createDefaultDocument();
const model = buildModel(doc);
const plan = buildFabricationPlan(doc, model, { now: '2026-01-01T00:00:00.000Z' });

describe('纸带展开', () => {
  it('模板总长 = 周长 + 折角补偿 + 胶粘搭接', () => {
    const layout = buildStripLayout({
      segmentLengthsMm: [50, 50, 50, 50, 50],
      turnAnglesRad: new Array(5).fill((2 * Math.PI) / 5),
      vFoldAngleRad: Math.PI,
      widthMm: 8,
      glueTabMm: 15,
      foldAllowanceMm: 0.2,
      spliceTabMm: 15,
      maxPieceLengthMm: 277,
    });
    expect(layout.totalLengthMm).toBeCloseTo(250 + 5 * 0.2 + 15, 9);
    expect(layout.creases).toHaveLength(5);
    expect(layout.pieces).toHaveLength(1);
  });

  it('摊平的平纸带（φ=180°）退回经典折法：折线角是外角的一半，且左右交替', () => {
    const layout = buildStripLayout({
      segmentLengthsMm: [40, 40, 40, 40],
      turnAnglesRad: new Array(4).fill(Math.PI / 2),
      vFoldAngleRad: Math.PI,
      widthMm: 10,
      glueTabMm: 10,
      foldAllowanceMm: 0,
      spliceTabMm: 10,
      maxPieceLengthMm: 277,
    });
    for (const c of layout.creases) expect(Math.abs(c.angleRad)).toBeCloseTo(Math.PI / 4, 9);
    expect(layout.creases.map((c) => Math.sign(c.angleRad))).toEqual([1, -1, 1, -1]);
    expect(layout.creases.map((c) => c.mountain)).toEqual([true, false, true, false]);
    // 正方形：45° 折线在纸带内的水平跨度正好等于纸带宽度
    const { from, to } = creaseEndpoints(layout.creases[0], 0, 10);
    expect(to[0] - from[0]).toBeCloseTo(10, 9);
  });

  it('折好 V 槽再反折：折线比 θ/2 更陡，轴向跨度随之变小（05-implementation §2.2）', () => {
    const turn = (2 * Math.PI) / 5; // 正五边形外角 72°
    const phi = Math.PI / 2; // 默认 V 折二面角 90°
    // γ = atan(tan(θ/2) / sin(φ/2))：36° → 45.8°
    expect(creaseAngleRad(turn, phi)).toBeCloseTo(
      Math.atan(Math.tan(turn / 2) / Math.sin(phi / 2)),
      12,
    );
    expect((creaseAngleRad(turn, phi) * 180) / Math.PI).toBeCloseTo(45.78, 2);
    // φ = 180° 是唯一退回 θ/2 的情形；φ → 0 时折线垂直于纸带轴
    expect(creaseAngleRad(turn, Math.PI)).toBeCloseTo(turn / 2, 12);
    expect(creaseAngleRad(turn, 0)).toBeCloseTo(Math.PI / 2, 12);
    // 凹角（尖角多边形）反号，符号不能被公式吃掉
    expect(creaseAngleRad(-turn, phi)).toBeCloseTo(-creaseAngleRad(turn, phi), 12);

    // 更陡 ⇒ 折线在纸带内占用的轴向跨度 (w/2)/tan γ 更小，相交判据随之放宽
    const common = {
      segmentLengthsMm: new Array(5).fill(51.5),
      turnAnglesRad: new Array(5).fill(turn),
      widthMm: 5.5,
      glueTabMm: 15,
      foldAllowanceMm: 0,
      spliceTabMm: 15,
      maxPieceLengthMm: 277,
    };
    const spanOf = (vFoldAngleRad: number): number => {
      const c = buildStripLayout({ ...common, vFoldAngleRad }).creases[0];
      const { from, to } = creaseEndpoints(c, 0, common.widthMm);
      return Math.abs(to[0] - from[0]);
    };
    expect(spanOf(Math.PI)).toBeCloseTo(2 * (2.75 / Math.tan(turn / 2)), 6);
    expect(spanOf(phi)).toBeLessThan(spanOf(Math.PI));
    expect(spanOf(phi)).toBeCloseTo(5.35, 2);
  });

  it('中心 V 折线贯穿全长，山谷在每个拐角处交替（平折会把纸带翻面）', () => {
    const layout = buildStripLayout({
      segmentLengthsMm: [40, 40, 40, 40],
      turnAnglesRad: new Array(4).fill(Math.PI / 2),
      vFoldAngleRad: Math.PI,
      widthMm: 10,
      glueTabMm: 10,
      foldAllowanceMm: 0,
      spliceTabMm: 10,
      maxPieceLengthMm: 277,
    });
    expect(layout.spine[0].fromMm).toBe(0);
    expect(layout.spine[layout.spine.length - 1].toMm).toBeCloseTo(layout.totalLengthMm, 9);
    for (let i = 1; i < layout.spine.length; i++) {
      expect(layout.spine[i].fromMm).toBeCloseTo(layout.spine[i - 1].toMm, 9);
      expect(layout.spine[i].mountain).toBe(!layout.spine[i - 1].mountain);
    }
  });

  it('模板片上画出中心折线（V 折是模板的一部分，不是预览特效）', () => {
    const piece = plan.pieces[0];
    const spine = piece.paths.filter(
      (p) => p.role.startsWith('crease-') && p.points.every((pt) => Math.abs(pt[1] - piece.widthMm / 2) < 1e-9),
    );
    expect(spine.length).toBeGreaterThan(0);
    const covered = spine.reduce((sum, p) => sum + Math.abs(p.points[1][0] - p.points[0][0]), 0);
    expect(covered).toBeCloseTo(piece.lengthMm, 6);
  });

  it('折角数为奇数时首尾异面，会被显式标记', () => {
    const layout = buildStripLayout({
      segmentLengthsMm: [30, 30, 30],
      turnAnglesRad: new Array(3).fill((2 * Math.PI) / 3),
      vFoldAngleRad: Math.PI,
      widthMm: 8,
      glueTabMm: 10,
      foldAllowanceMm: 0,
      spliceTabMm: 10,
      maxPieceLengthMm: 277,
    });
    expect(layout.endsOnOppositeFace).toBe(true);
  });

  it('相邻折线在纸带内相交时报错，而不是只给个提示', () => {
    // 正十边形外角 36°，折线很斜；纸带越宽、边越短越容易折不出来
    const layout = buildStripLayout({
      segmentLengthsMm: new Array(10).fill(16),
      turnAnglesRad: new Array(10).fill((2 * Math.PI) / 10),
      vFoldAngleRad: Math.PI,
      widthMm: 12,
      glueTabMm: 15,
      foldAllowanceMm: 0,
      spliceTabMm: 15,
      maxPieceLengthMm: 277,
    });
    expect(layout.errors.length).toBeGreaterThan(0);
    expect(layout.errors[0]).toContain('折线在纸带内相交');
  });

  it('尺寸合适时没有阻断性错误', () => {
    const layout = buildStripLayout({
      segmentLengthsMm: new Array(10).fill(40),
      turnAnglesRad: new Array(10).fill((2 * Math.PI) / 10),
      vFoldAngleRad: Math.PI,
      widthMm: 8,
      glueTabMm: 15,
      foldAllowanceMm: 0,
      spliceTabMm: 15,
      maxPieceLengthMm: 500,
    });
    expect(layout.errors).toEqual([]);
  });

  it('超长纸带被分片并加拼接搭接区', () => {
    const layout = buildStripLayout({
      segmentLengthsMm: new Array(5).fill(120),
      turnAnglesRad: new Array(5).fill((2 * Math.PI) / 5),
      vFoldAngleRad: Math.PI,
      widthMm: 8,
      glueTabMm: 15,
      foldAllowanceMm: 0,
      spliceTabMm: 15,
      maxPieceLengthMm: 277,
    });
    expect(layout.pieces.length).toBeGreaterThan(1);
    expect(layout.pieces[1].spliceHeadMm).toBe(15);
    expect(layout.pieces[layout.pieces.length - 1].glueTailMm).toBe(15);
    const covered = layout.pieces.reduce((sum, p) => sum + p.lengthMm - p.spliceHeadMm, 0);
    expect(covered).toBeCloseTo(layout.totalLengthMm, 6);
  });
});

describe('FabricationPlan', () => {
  it('BOM 数量与场景实例逐项可追溯', () => {
    const total = plan.billOfMaterials.reduce((n, b) => n + b.quantity, 0);
    expect(total).toBe(model.instances.length);
    const ids = plan.billOfMaterials.flatMap((b) => b.instanceIds);
    expect(new Set(ids).size).toBe(model.instances.length);
  });

  it('相同配方的实例被合并成一项 BOM', () => {
    expect(plan.billOfMaterials).toHaveLength(1);
    expect(plan.billOfMaterials[0].quantity).toBe(12);
  });

  it('模板弧长与 3D 配方长度一致（周长 + allowance + 搭接）', () => {
    const path = doc.units[0].path;
    if (path.kind !== 'regular-polygon') throw new Error('默认文档应为正多边形单元');
    const perimeter = path.edgeLengthMm * path.sides;
    expect(plan.billOfMaterials[0].stripLengthMm).toBeCloseTo(
      perimeter + doc.fabrication.foldAllowanceMm * path.sides + doc.fabrication.glueTabLengthMm,
      6,
    );
  });

  it('没有模板片超出纸张可用长度', () => {
    const paper = PAPER_SIZES[doc.fabrication.paper];
    const usable = Math.max(paper.widthMm, paper.heightMm) - 2 * doc.fabrication.pageMarginMm;
    for (const piece of plan.pieces) expect(piece.lengthMm).toBeLessThanOrEqual(usable + 1e-6);
    expect(plan.diagnostics.some((d) => d.code === 'template/overflow')).toBe(false);
  });

  it('排版覆盖了每个模板片的每一份', () => {
    const placed = plan.pages.flatMap((p) => p.placements).length;
    const needed = plan.pieces.reduce((n, p) => n + p.quantity, 0);
    expect(placed).toBe(needed);
  });

  it('装配步骤是 prepare + 每个实例 place/close/glue', () => {
    expect(plan.assemblySteps[0].action).toBe('prepare');
    expect(plan.assemblySteps).toHaveLength(1 + model.instances.length * 3);
    const actions = plan.assemblySteps.slice(1).map((s) => s.action);
    for (let i = 0; i < actions.length; i += 3) {
      expect(actions.slice(i, i + 3)).toEqual(['place', 'close', 'glue']);
    }
  });

  it('默认 golden path 达到 fabrication-candidate 且没有错误', () => {
    expect(plan.validationSummary.errors).toBe(0);
    expect(plan.validationSummary.level).toBe('fabrication-candidate');
  });

  it('等级不会在存在错误时被抬高', () => {
    const broken = { ...doc, fabrication: { ...doc.fabrication, minStripWidthMm: 30 } };
    const brokenModel = buildModel(broken);
    const brokenPlan = buildFabricationPlan(broken, brokenModel, { now: 'x' });
    expect(brokenPlan.validationSummary.level).toBe('preview-only');
  });

  it('两次编译得到相同的结构（时间戳注入后可快照）', () => {
    const again = buildFabricationPlan(doc, buildModel(doc), { now: '2026-01-01T00:00:00.000Z' });
    expect(JSON.stringify(again.billOfMaterials)).toBe(JSON.stringify(plan.billOfMaterials));
    expect(JSON.stringify(again.pieces)).toBe(JSON.stringify(plan.pieces));
  });
});

describe('导出', () => {
  it('SVG 是 1:1 毫米尺寸并带 100 mm 校准线', () => {
    const svg = pageToSvg(plan, doc, 0);
    const page = plan.pages[0];
    expect(svg).toContain(`width="${page.widthMm}mm"`);
    expect(svg).toContain(`viewBox="0 0 ${page.widthMm} ${page.heightMm}"`);
    expect(svg).toContain('校准线 100 mm');
  });

  it('PDF 有 PDF 头尾、正确页数与 MediaBox', () => {
    const bytes = planToPdf(plan, doc);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain(`/Count ${plan.pages.length}`);
    expect(text).toContain('/MediaBox [0 0 841.89 595.276]');
    expect(text).toContain('startxref');
  });

  it('PDF 的 xref 偏移逐条指向真实对象（阅读器打不开多半坏在这里）', () => {
    const text = new TextDecoder('latin1').decode(planToPdf(plan, doc));
    const startxref = Number(/startxref\s+(\d+)/.exec(text)?.[1]);
    expect(Number.isFinite(startxref)).toBe(true);
    expect(text.slice(startxref, startxref + 4)).toBe('xref');

    const header = /xref\s+0 (\d+)\s/.exec(text.slice(startxref));
    const count = Number(header?.[1]);
    expect(count).toBeGreaterThan(1);

    const tableStart = startxref + (header?.index ?? 0) + (header?.[0].length ?? 0);
    const entries = text.slice(tableStart, tableStart + count * 20);
    expect(entries.slice(0, 20)).toBe('0000000000 65535 f \n');
    for (let i = 1; i < count; i++) {
      const entry = entries.slice(i * 20, i * 20 + 20);
      expect(entry).toMatch(/^\d{10} 00000 n \n$/);
      const offset = Number(entry.slice(0, 10));
      expect(text.slice(offset, offset + `${i} 0 obj`.length)).toBe(`${i} 0 obj`);
    }
    // 每个 Length 声明都必须与实际 stream 长度一致
    const streams = [...text.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)];
    expect(streams.length).toBe(plan.pages.length);
    for (const match of streams) expect(match[2].length).toBe(Number(match[1]));
  });

  it('PDF 不写入非 ASCII 字符', () => {
    const bytes = planToPdf(plan, doc);
    for (const b of bytes) expect(b).toBeLessThan(128);
  });
});

describe('文档往返', () => {
  it('JSON 往返不改变设计语义', () => {
    const round = documentFromJson(documentToJson(doc));
    expect(round).toEqual(doc);
    const roundModel = buildModel(round);
    expect(roundModel.metrics.instanceCount).toBe(model.metrics.instanceCount);
    expect(roundModel.crossings.map((c) => c.key)).toEqual(model.crossings.map((c) => c.key));
  });

  it('0.1.0 的文档迁移到当前版本：老文档没折过 V，按平纸带（180°）迁入', () => {
    const legacy = JSON.parse(documentToJson(doc)) as Record<string, unknown>;
    legacy.schemaVersion = '0.1.0';
    legacy.units = (legacy.units as { strip: Record<string, unknown> }[]).map((u) => {
      const { vFold: _drop, ...strip } = u.strip;
      return { ...u, strip };
    });
    const migrated = documentFromJson(JSON.stringify(legacy));
    expect(migrated.schemaVersion).toBe(doc.schemaVersion);
    expect(migrated.units[0].strip.vFold.angleDeg).toBe(180);
    // 迁移后仍能构建，只是每处交叉都会互穿并被诊断出来
    expect(buildModel(migrated).metrics.vFoldAngleDeg).toBe(180);
  });

  it('拒绝无法迁移的 schemaVersion', () => {
    expect(() => documentFromJson(JSON.stringify({ ...doc, schemaVersion: '0.0.1' }))).toThrow();
  });

  it('拒绝结构非法的文档', () => {
    expect(() => documentFromJson(JSON.stringify({ ...doc, units: [] }))).toThrow();
  });
});
