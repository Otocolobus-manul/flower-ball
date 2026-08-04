/**
 * 1:1 SVG 模板导出。所有坐标单位是毫米，viewBox 与物理尺寸一一对应。
 * 打印实测缩放通过 measuredPrintScalePercent 反向补偿。
 */
import type { FabricationPlan, PathRole, TemplatePage, TemplatePiece, Vec2 } from './types.ts';
import type { PaperBallDocument } from '../domain/types.ts';

interface RoleStyle {
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly dash: string | null;
  readonly fill: string;
}

export const ROLE_STYLES: Record<PathRole, RoleStyle> = {
  'cut': { stroke: '#111111', strokeWidth: 0.25, dash: null, fill: 'none' },
  'crease-mountain': { stroke: '#d1495b', strokeWidth: 0.2, dash: '3 1 0.6 1', fill: 'none' },
  'crease-valley': { stroke: '#2a6fb0', strokeWidth: 0.2, dash: '2 1.5', fill: 'none' },
  'glue-area': { stroke: '#7a7a7a', strokeWidth: 0.15, dash: '1 1', fill: 'rgba(120,120,120,0.14)' },
  'splice-area': { stroke: '#b07a2a', strokeWidth: 0.15, dash: '1 1', fill: 'rgba(176,122,42,0.14)' },
  'lock-area': { stroke: '#3aa17e', strokeWidth: 0.15, dash: '1 1', fill: 'rgba(58,161,126,0.14)' },
  'calibration': { stroke: '#111111', strokeWidth: 0.3, dash: null, fill: 'none' },
  'guide': { stroke: '#9a9a9a', strokeWidth: 0.15, dash: null, fill: 'none' },
};

const fmt = (n: number): string => (Math.round(n * 1000) / 1000).toString();
const pts = (points: readonly Vec2[]): string => points.map((p) => `${fmt(p[0])},${fmt(p[1])}`).join(' ');

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (c) => (
    { '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c] as string
  ));
}

function calibrationBand(page: TemplatePage, marginMm: number, title: string): string {
  const y = marginMm + 4;
  const x0 = marginMm;
  const x1 = marginMm + 100;
  const s = ROLE_STYLES.calibration;
  return [
    `<g stroke="${s.stroke}" stroke-width="${s.strokeWidth}" fill="none">`,
    `<path d="M ${fmt(x0)} ${fmt(y)} L ${fmt(x1)} ${fmt(y)}"/>`,
    `<path d="M ${fmt(x0)} ${fmt(y - 2)} L ${fmt(x0)} ${fmt(y + 2)}"/>`,
    `<path d="M ${fmt(x1)} ${fmt(y - 2)} L ${fmt(x1)} ${fmt(y + 2)}"/>`,
    '</g>',
    `<text x="${fmt(x1 + 3)}" y="${fmt(y + 1.2)}" font-size="3" font-family="sans-serif" fill="#111">`
    + `校准线 100 mm — 打印后请实测；页 ${page.index + 1}</text>`,
    `<text x="${fmt(x0)}" y="${fmt(marginMm - 1)}" font-size="3" font-family="sans-serif" fill="#555">${escapeXml(title)}</text>`,
  ].join('');
}

function renderPiece(piece: TemplatePiece): string {
  const parts: string[] = [
    `<rect x="0" y="0" width="${fmt(piece.lengthMm)}" height="${fmt(piece.widthMm)}"`
    + ` fill="${piece.colorHex}" fill-opacity="0.08" stroke="none"/>`,
  ];
  for (const path of piece.paths) {
    const style = ROLE_STYLES[path.role];
    const d = `${path.closed ? '' : ''}`;
    void d;
    const attrs = [
      `points="${pts(path.points)}"`,
      `fill="${style.fill}"`,
      `stroke="${style.stroke}"`,
      `stroke-width="${style.strokeWidth}"`,
      style.dash ? `stroke-dasharray="${style.dash}"` : '',
      'stroke-linejoin="round"',
    ].filter(Boolean).join(' ');
    parts.push(path.closed ? `<polygon ${attrs}/>` : `<polyline ${attrs}/>`);
  }
  for (const label of piece.labels) {
    parts.push(
      `<text x="${fmt(label.at[0])}" y="${fmt(label.at[1])}" font-size="${fmt(label.sizeMm)}"`
      + ` font-family="sans-serif" fill="#333">${escapeXml(label.text)}</text>`,
    );
  }
  return parts.join('');
}

export function pageToSvg(
  plan: FabricationPlan,
  doc: PaperBallDocument,
  pageIndex: number,
): string {
  const page = plan.pages[pageIndex];
  const pieceById = new Map(plan.pieces.map((p) => [p.id, p]));
  const margin = doc.fabrication.pageMarginMm;
  const compensation = 100 / (doc.fabrication.measuredPrintScalePercent || 100);

  const body = page.placements.map((placement) => {
    const piece = pieceById.get(placement.pieceId);
    if (!piece) return '';
    return `<g transform="translate(${fmt(placement.originMm[0])} ${fmt(placement.originMm[1])})`
      + `${placement.rotationDeg ? ` rotate(${fmt(placement.rotationDeg)})` : ''}">${renderPiece(piece)}</g>`;
  }).join('\n');

  const title = `${doc.name} · ${plan.designSnapshot.documentId} · seed ${doc.seed}`;
  const content = calibrationBand(page, margin, title) + body;
  const scaled = compensation === 1
    ? content
    : `<g transform="translate(${fmt(page.widthMm / 2)} ${fmt(page.heightMm / 2)}) scale(${fmt(compensation)}) translate(${fmt(-page.widthMm / 2)} ${fmt(-page.heightMm / 2)})">${content}</g>`;

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(page.widthMm)}mm" height="${fmt(page.heightMm)}mm"`
    + ` viewBox="0 0 ${fmt(page.widthMm)} ${fmt(page.heightMm)}">`,
    `<title>${escapeXml(title)} · 第 ${pageIndex + 1} 页</title>`,
    `<rect width="${fmt(page.widthMm)}" height="${fmt(page.heightMm)}" fill="#ffffff"/>`,
    scaled,
    '</svg>',
  ].join('\n');
}

export function planToSvgPages(plan: FabricationPlan, doc: PaperBallDocument): string[] {
  return plan.pages.map((_, i) => pageToSvg(plan, doc, i));
}
