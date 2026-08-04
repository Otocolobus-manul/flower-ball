/**
 * 极简 1:1 分页 PDF 生成器（无第三方依赖）。
 * 与 SVG 共用同一份 FabricationPlan，保证两种输出尺寸一致。
 *
 * 说明：PDF 内嵌字体只用 Helvetica/WinAnsi，因此页面文字使用 ASCII 短码；
 * 中文标签保留在 SVG、BOM 与网页步骤中（避免为 M1 引入 CJK 字体嵌入）。
 */
import type { PaperBallDocument } from '../domain/types.ts';
import type { FabricationPlan, PathRole, TemplatePiece, Vec2 } from './types.ts';

const MM_TO_PT = 72 / 25.4;

interface Style {
  readonly rgb: readonly [number, number, number];
  readonly widthPt: number;
  readonly dash: readonly number[] | null;
  readonly fill: readonly [number, number, number] | null;
}

const STYLES: Record<PathRole, Style> = {
  'cut': { rgb: [0, 0, 0], widthPt: 0.7, dash: null, fill: null },
  'crease-mountain': { rgb: [0.82, 0.29, 0.36], widthPt: 0.55, dash: [8, 2, 1.5, 2], fill: null },
  'crease-valley': { rgb: [0.16, 0.44, 0.69], widthPt: 0.55, dash: [5, 4], fill: null },
  'glue-area': { rgb: [0.5, 0.5, 0.5], widthPt: 0.4, dash: [2, 2], fill: [0.92, 0.92, 0.92] },
  'splice-area': { rgb: [0.69, 0.48, 0.16], widthPt: 0.4, dash: [2, 2], fill: [0.97, 0.93, 0.85] },
  'lock-area': { rgb: [0.23, 0.55, 0.42], widthPt: 0.4, dash: [2, 2], fill: [0.88, 0.95, 0.92] },
  'calibration': { rgb: [0, 0, 0], widthPt: 0.8, dash: null, fill: null },
  'guide': { rgb: [0.6, 0.6, 0.6], widthPt: 0.4, dash: null, fill: null },
};

const num = (n: number): string => (Math.round(n * 1000) / 1000).toString();

function escapePdfText(text: string): string {
  // 只保留 ASCII 可打印字符
  const ascii = [...text].map((ch) => (ch.charCodeAt(0) < 128 ? ch : '')).join('');
  return ascii.replace(/[\\()]/g, (c) => `\\${c}`);
}

class ContentBuilder {
  private readonly ops: string[] = [];

  constructor(private readonly pageHeightMm: number, private readonly compensation: number, private readonly pageWidthMm: number) {}

  private x(mm: number): number {
    const cx = this.pageWidthMm / 2;
    return (cx + (mm - cx) * this.compensation) * MM_TO_PT;
  }

  private y(mm: number): number {
    const cy = this.pageHeightMm / 2;
    const compensated = cy + (mm - cy) * this.compensation;
    return (this.pageHeightMm - compensated) * MM_TO_PT;
  }

  polyline(points: readonly Vec2[], closed: boolean, role: PathRole): void {
    if (points.length === 0) return;
    const s = STYLES[role];
    this.ops.push('q');
    this.ops.push(`${num(s.rgb[0])} ${num(s.rgb[1])} ${num(s.rgb[2])} RG`);
    if (s.fill) this.ops.push(`${num(s.fill[0])} ${num(s.fill[1])} ${num(s.fill[2])} rg`);
    this.ops.push(`${num(s.widthPt)} w`);
    this.ops.push(s.dash ? `[${s.dash.map(num).join(' ')}] 0 d` : '[] 0 d');
    this.ops.push(`${num(this.x(points[0][0]))} ${num(this.y(points[0][1]))} m`);
    for (let i = 1; i < points.length; i++) {
      this.ops.push(`${num(this.x(points[i][0]))} ${num(this.y(points[i][1]))} l`);
    }
    if (closed) this.ops.push('h');
    this.ops.push(closed && s.fill ? 'B' : 'S');
    this.ops.push('Q');
  }

  text(at: Vec2, sizePt: number, value: string, gray = 0.2): void {
    const clean = escapePdfText(value);
    if (clean.length === 0) return;
    this.ops.push('q', `${num(gray)} g`, 'BT', `/F1 ${num(sizePt)} Tf`,
      `${num(this.x(at[0]))} ${num(this.y(at[1]))} Td`, `(${clean}) Tj`, 'ET', 'Q');
  }

  translateScope(origin: Vec2, draw: (local: (p: Vec2) => Vec2) => void): void {
    draw((p) => [p[0] + origin[0], p[1] + origin[1]]);
  }

  build(): string {
    return this.ops.join('\n');
  }
}

function drawPiece(builder: ContentBuilder, piece: TemplatePiece, origin: Vec2): void {
  builder.translateScope(origin, (local) => {
    for (const path of piece.paths) {
      builder.polyline(path.points.map(local), path.closed, path.role);
    }
    builder.text(local([10, piece.widthMm / 2 + 0.9]), 7,
      `${piece.code} ${piece.pieceIndex + 1}/${piece.pieceCount}  w${num(piece.widthMm)}mm`);
  });
}

export function planToPdf(plan: FabricationPlan, doc: PaperBallDocument): Uint8Array {
  const pieceById = new Map(plan.pieces.map((p) => [p.id, p]));
  const margin = doc.fabrication.pageMarginMm;
  const compensation = 100 / (doc.fabrication.measuredPrintScalePercent || 100);

  const contents: string[] = plan.pages.map((page, pageIndex) => {
    const builder = new ContentBuilder(page.heightMm, compensation, page.widthMm);
    // 100 mm 校准线
    const y = margin + 4;
    builder.polyline([[margin, y], [margin + 100, y]], false, 'calibration');
    builder.polyline([[margin, y - 2], [margin, y + 2]], false, 'calibration');
    builder.polyline([[margin + 100, y - 2], [margin + 100, y + 2]], false, 'calibration');
    builder.text([margin + 103, y + 1.2], 8,
      `100 mm calibration - page ${pageIndex + 1}/${plan.pages.length}`);
    builder.text([margin, margin - 1], 8,
      `PaperBall ${plan.designSnapshot.documentId} seed ${plan.designSnapshot.seed} `
      + `${plan.validationSummary.level}`, 0.45);

    for (const placement of page.placements) {
      const piece = pieceById.get(placement.pieceId);
      if (piece) drawPiece(builder, piece, placement.originMm);
    }
    return builder.build();
  });

  return assemblePdf(plan.pages.map((p) => ({
    widthPt: p.widthMm * MM_TO_PT,
    heightPt: p.heightMm * MM_TO_PT,
  })), contents, plan.designSnapshot.name);
}

interface PageSize { widthPt: number; heightPt: number }

function assemblePdf(sizes: readonly PageSize[], contents: readonly string[], title: string): Uint8Array {
  const objects: string[] = [];
  const add = (body: string): number => {
    objects.push(body);
    return objects.length; // 1-based object number
  };

  const catalogNum = 1;
  const pagesNum = 2;
  const fontNum = 3;
  objects.push('', '', ''); // 预留 1..3

  const pageNums: number[] = [];
  sizes.forEach((size, i) => {
    const content = contents[i] ?? '';
    const streamNum = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const pageNum = add(
      `<< /Type /Page /Parent ${pagesNum} 0 R /MediaBox [0 0 ${num(size.widthPt)} ${num(size.heightPt)}]`
      + ` /Resources << /Font << /F1 ${fontNum} 0 R >> >> /Contents ${streamNum} 0 R >>`,
    );
    pageNums.push(pageNum);
  });

  const infoNum = add(`<< /Title (${escapePdfText(title)}) /Producer (paper-ball M1) >>`);
  objects[catalogNum - 1] = `<< /Type /Catalog /Pages ${pagesNum} 0 R >>`;
  objects[pagesNum - 1] =
    `<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageNums.length} >>`;
  objects[fontNum - 1] =
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

  const chunks: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [];
  let cursor = chunks[0].length;
  objects.forEach((body, i) => {
    const text = `${i + 1} 0 obj\n${body}\nendobj\n`;
    offsets.push(cursor);
    chunks.push(text);
    cursor += text.length;
  });
  const xrefStart = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogNum} 0 R /Info ${infoNum} 0 R >>\n`
    + `startxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(xref);

  const text = chunks.join('');
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}
