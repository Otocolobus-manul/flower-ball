/**
 * 制作方案编译器（01-architecture.md §8，02-algorithms.md §10）。
 * 输入唯一源数据 + 派生几何，输出 FabricationPlan；SVG/PDF/步骤查看器都从它派生。
 */
import type {
  PaperBallDocument, SkeletonPath, UnitProgram, ValidationLevel,
} from '../domain/types.ts';
import { skeletonSpec } from '../kernel/skeleton.ts';
import { jointOf, jointRecipeFor } from './joints.ts';
import type { DerivedModel } from '../kernel/build.ts';
import type { UnitInstance } from '../kernel/placement.ts';
import { countBySeverity, type Diagnostic } from '../kernel/diagnostics.ts';
import { familyAssemblyOrder } from '../kernel/compound.ts';
import { hashSeed } from '../domain/rng.ts';
import { DEG, cross, distance, dot, normalize, scale as vscale, sub, type Vec3 } from '../kernel/math.ts';
import {
  buildStripLayout, creaseEndpoints, type StripLayout, type StripPiece,
} from './stripTemplate.ts';
import {
  PAPER_SIZES,
  type AssemblyStep, type BomItem, type CameraSpec, type FabricationPlan,
  type PagePlacement, type TemplateLabel, type TemplatePage, type TemplatePath,
  type TemplatePiece,
} from './types.ts';

const PIECE_GAP_MM = 5;

interface InstanceRecipe {
  readonly recipeKey: string;
  readonly unit: UnitProgram;
  readonly colorIndex: number;
  readonly segmentLengthsMm: number[];
  readonly turnAnglesRad: number[];
  /** 闭合回路（胶粘搭接）还是开口纸带（端头折片互锁） */
  readonly closed: boolean;
  /**
   * 开口纸带两端的折片基准角（弧度），顺序与 `segmentLengthsMm` 同向；闭合回路为 null。
   *
   * 为什么逐端存而不是整个单元一个值：一般骨架（`skeleton-graph`）上，
   * 同一条棱的两端可以落在夹角不同的顶点上，不同棱之间更是如此。
   * 用一个标量的话，模板上的折片角对大多数棱都是错的，而模板本身看不出来——
   * 折片折歪了只有折到一半才发现。正多面体上 12 个值全相同，
   * 于是这一档逐字退化回原来的写法（金标准快照因此零漂移）。
   */
  readonly endAnglesRad: readonly [number, number] | null;
}

/** 量化到明确的制造公差后再散列，避免浮点噪声阻止合并（02-algorithms.md §10.1） */
const LENGTH_TOLERANCE_MM = 0.1;
const ANGLE_TOLERANCE_DEG = 0.1;

function normalizedCycle(lengths: readonly number[], turns: readonly number[]): string[] {
  const n = lengths.length;
  const tokens = (offset: number): string[] => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const k = (i + offset) % n;
      out.push(
        `${Math.round(lengths[k] / LENGTH_TOLERANCE_MM)}:` +
        `${Math.round((turns[k] * 180) / Math.PI / ANGLE_TOLERANCE_DEG)}`,
      );
    }
    return out;
  };
  let best = tokens(0);
  for (let o = 1; o < n; o++) {
    const cand = tokens(o);
    if (cand.join('|') < best.join('|')) best = cand;
  }
  return best;
}

/**
 * 这条开口纸带两端的折片基准角。骨架单元的每个实例是单元的第 `loopIndex` 条棱
 * （`buildSkeletonGeometry` 按 `spec.edges` 的顺序生成回路），所以直接查表。
 */
function endAnglesOf(unit: UnitProgram, instance: UnitInstance): readonly [number, number] | null {
  if (unit.family !== 'skeletal-module' || instance.closed) return null;
  const spec = skeletonSpec(unit.path as SkeletonPath);
  const pair = spec.edgeEndAngleRad[instance.loopIndex];
  return pair ? [pair[0], pair[1]] : null;
}

function instanceRecipe(
  doc: PaperBallDocument,
  instance: UnitInstance,
  unit: UnitProgram,
): InstanceRecipe {
  const pts = instance.points;
  const n = pts.length;
  const closed = instance.closed;
  const segmentLengthsMm: number[] = [];
  const turnAnglesRad: number[] = [];
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    segmentLengthsMm.push(distance(pts[i], pts[(i + 1) % n]));
  }
  // 闭合回路每段后面都有一个拐角；开口纸带只有内部拐角（段数 − 1）。
  // 折角带符号，基准是实例的纸面法向：凸多边形处处同号（与旧的 acos 逐字相同），
  // 但尖角多边形的**凹角**是反号的，模板必须把那一处的折线朝另一边倾斜，
  // 否则折出来的是另一个形状（06-form-space.md §10 第 2 条）。
  for (let i = 0; i < segCount - (closed ? 0 : 1); i++) {
    const dIn = normalize(sub(pts[(i + 1) % n], pts[i]));
    const dOut = normalize(sub(pts[(i + 2) % n], pts[(i + 1) % n]));
    turnAnglesRad.push(
      Math.atan2(dot(cross(dIn, dOut), instance.planeNormal), dot(dIn, dOut)),
    );
  }
  // 闭合回路的模板可以从任一段开始，所以用旋转归一化的循环键；
  // 开口纸带有确定的两端，只做「正向 / 反向」归一化。
  // 折片角进形状键：两条同长同折角但两端夹角不同的棱是**两种片**，
  // 不能合并成一个模板组。不进键的话它们会被合并，其中一半的折片角是错的。
  const endAnglesRad = endAnglesOf(unit, instance);
  const shape = closed
    ? normalizedCycle(segmentLengthsMm, turnAnglesRad).join('|')
    : normalizedOpen(segmentLengthsMm, turnAnglesRad, endAnglesRad);
  const recipeKey = `rk_${hashSeed(
    unit.id,
    shape,
    Math.round(unit.strip.widthMm / LENGTH_TOLERANCE_MM),
    Math.round(unit.strip.previewThicknessMm * 1000),
    instance.colorIndex,
    doc.fabrication.join,
    doc.fabrication.paper,
  ).toString(36)}`;
  return {
    recipeKey,
    unit,
    colorIndex: instance.colorIndex,
    segmentLengthsMm,
    turnAnglesRad,
    closed,
    // 形状键做过正反归一化，端角也要跟着翻，否则同一条棱正着放和反着放会算成两种片
    endAnglesRad: endAnglesRad && orientEndAngles(segmentLengthsMm, turnAnglesRad, endAnglesRad),
  };
}

const angleToken = (rad: number): string => String(Math.round((rad * 180) / Math.PI / ANGLE_TOLERANCE_DEG));

/** 开口纸带的正向 / 反向两串 token，端角挂在两头 */
function openTokens(
  lengths: readonly number[],
  turns: readonly number[],
  endAngles: readonly [number, number] | null,
): { forward: string; backward: string } {
  const token = (l: number, t: number | undefined): string =>
    `${Math.round(l / LENGTH_TOLERANCE_MM)}:${t === undefined ? '-' : angleToken(t)}`;
  const body = lengths.map((l, i) => token(l, turns[i])).join('|');
  const reversedLengths = [...lengths].reverse();
  const reversedTurns = [...turns].reverse();
  const bodyBack = reversedLengths.map((l, i) => token(l, reversedTurns[i])).join('|');
  const head = endAngles ? `${angleToken(endAngles[0])}<` : '';
  const tail = endAngles ? `>${angleToken(endAngles[1])}` : '';
  const headBack = endAngles ? `${angleToken(endAngles[1])}<` : '';
  const tailBack = endAngles ? `>${angleToken(endAngles[0])}` : '';
  return { forward: `${head}${body}${tail}`, backward: `${headBack}${bodyBack}${tailBack}` };
}

/** 开口纸带的形状键：正反两个方向取字典序较小者 */
function normalizedOpen(
  lengths: readonly number[],
  turns: readonly number[],
  endAngles: readonly [number, number] | null = null,
): string {
  const { forward, backward } = openTokens(lengths, turns, endAngles);
  return forward < backward ? forward : backward;
}

/** 端角按形状键选中的方向摆正：键取了反向时端角也要对调 */
function orientEndAngles(
  lengths: readonly number[],
  turns: readonly number[],
  endAngles: readonly [number, number],
): readonly [number, number] {
  const { forward, backward } = openTokens(lengths, turns, endAngles);
  return forward < backward ? endAngles : [endAngles[1], endAngles[0]];
}

function pieceToPaths(
  piece: StripPiece,
  widthMm: number,
  layout: StripLayout,
  glueTabMm: number,
  /** 骨架单元：两端折片长度，画成锁合区 */
  endTabMm?: number,
): TemplatePath[] {
  const paths: TemplatePath[] = [];
  const L = piece.lengthMm;
  paths.push({
    role: 'cut',
    points: [[0, 0], [L, 0], [L, widthMm], [0, widthMm]],
    closed: true,
  });
  for (const crease of piece.creases) {
    const { from, to } = creaseEndpoints(crease, piece.startMm, widthMm);
    paths.push({
      role: crease.mountain ? 'crease-mountain' : 'crease-valley',
      points: [from, to],
      closed: false,
    });
  }
  // 中心 V 折线：裁剪到本片范围内
  for (const span of layout.spine) {
    const from = Math.max(span.fromMm, piece.startMm) - piece.startMm;
    const to = Math.min(span.toMm, piece.startMm + L) - piece.startMm;
    if (to - from < 1e-6) continue;
    paths.push({
      role: span.mountain ? 'crease-mountain' : 'crease-valley',
      points: [[from, widthMm / 2], [to, widthMm / 2]],
      closed: false,
    });
  }
  if (endTabMm !== undefined && endTabMm > 0) {
    // 折片区：塞进相邻纸带 V 形槽的那一段
    if (piece.startMm < endTabMm) {
      const to = Math.min(endTabMm - piece.startMm, L);
      paths.push({
        role: 'lock-area',
        points: [[0, 0], [to, 0], [to, widthMm], [0, widthMm]],
        closed: true,
      });
    }
    const tailStart = layout.totalLengthMm - endTabMm;
    if (piece.startMm + L > tailStart) {
      const from = Math.max(tailStart - piece.startMm, 0);
      paths.push({
        role: 'lock-area',
        points: [[from, 0], [L, 0], [L, widthMm], [from, widthMm]],
        closed: true,
      });
    }
  }
  if (piece.glueTailMm > 0) {
    paths.push({
      role: 'glue-area',
      points: [[L - glueTabMm, 0], [L, 0], [L, widthMm], [L - glueTabMm, widthMm]],
      closed: true,
    });
  }
  if (piece.spliceTailMm > 0) {
    paths.push({
      role: 'splice-area',
      points: [[L - piece.spliceTailMm, 0], [L, 0], [L, widthMm], [L - piece.spliceTailMm, widthMm]],
      closed: true,
    });
  }
  if (piece.spliceHeadMm > 0) {
    paths.push({
      role: 'splice-area',
      points: [[0, 0], [piece.spliceHeadMm, 0], [piece.spliceHeadMm, widthMm], [0, widthMm]],
      closed: true,
    });
  }
  // 方向标记：起点箭头（避开中心折线，画在靠上四分之一处）
  paths.push({
    role: 'guide',
    points: [[2, widthMm / 4], [8, widthMm / 4], [6, widthMm / 4 - 1.5]],
    closed: false,
  });
  return paths;
}

function pieceLabels(
  label: string,
  pieceIndex: number,
  pieceCount: number,
  widthMm: number,
): TemplateLabel[] {
  const text = pieceCount > 1
    ? `${label} · 片 ${pieceIndex + 1}/${pieceCount}`
    : label;
  return [
    { at: [10, widthMm / 2 + 0.9], text, sizeMm: Math.min(3.2, widthMm * 0.4), rotationDeg: 0 },
  ];
}

function buildTemplates(
  doc: PaperBallDocument,
  model: DerivedModel,
  warnings: string[],
  errors: string[],
): { pieces: TemplatePiece[]; bom: BomItem[] } {
  const unitById = new Map(doc.units.map((u) => [u.id, u]));
  const groups = new Map<string, { recipe: InstanceRecipe; instances: UnitInstance[] }>();
  for (const instance of model.instances) {
    const unit = unitById.get(instance.unitId);
    if (!unit) continue;
    const recipe = instanceRecipe(doc, instance, unit);
    const group = groups.get(recipe.recipeKey);
    if (group) group.instances.push(instance);
    else groups.set(recipe.recipeKey, { recipe, instances: [instance] });
  }

  const paper = PAPER_SIZES[doc.fabrication.paper];
  // 模板页按横向使用：纸带沿长边排布，尽量避免拼接
  const usableLengthMm = Math.max(paper.widthMm, paper.heightMm) - 2 * doc.fabrication.pageMarginMm;

  const pieces: TemplatePiece[] = [];
  const bom: BomItem[] = [];
  const orderedKeys = [...groups.keys()].sort();

  orderedKeys.forEach((key, groupIndex) => {
    const { recipe, instances } = groups.get(key)!;
    const width = recipe.unit.strip.widthMm;
    const joint = jointOf(recipe.unit);
    let endTab: { lengthMm: number; creaseAngleRad: readonly [number, number] } | undefined;
    if (joint) {
      const jointRecipe = jointRecipeFor(joint.kind);
      if (!jointRecipe) {
        // 02-algorithms.md §4.2：没有注册配方的节点不允许生成制作方案
        errors.push(`单元「${recipe.unit.label}」的节点类型 ${joint.kind} 没有注册制作配方`);
        return;
      }
      const spec = skeletonSpec((recipe.unit as { path: SkeletonPath }).path);
      // 逐端角：recipe 里存的是这一组的两端角（形状键已经把方向摆正）。
      // 没有（闭合回路混进来）时退回全局最小夹角——那是最保守的一档。
      const ends = recipe.endAnglesRad ?? [spec.vertexEdgeAngleRad, spec.vertexEdgeAngleRad];
      const vertexAngle = Math.min(ends[0], ends[1]);
      endTab = {
        lengthMm: joint.tabLengthMm,
        creaseAngleRad: [
          jointRecipe.tabCreaseAngleRad(ends[0]),
          jointRecipe.tabCreaseAngleRad(ends[1]),
        ] as const,
      };
      // 折片互锁的配方是按「顶点上三条纸带互相压住」写的（四面体、立方体）。
      // 八面体每个顶点 4 条、二十面体 5 条，折片仍能折出来，但锁不锁得住没有依据——
      // 说出来，而不是让它以「可制作候选」的身份混过去。
      if (spec.vertexDegree !== 3) {
        warnings.push(
          `${recipe.unit.label}：顶点上有 ${spec.vertexDegree} 条纸带汇聚，`
          + '而折片互锁配方是按 3 条（三角扣）写的；折片角度按最小相邻棱夹角给出，'
          + '能不能锁住必须实物验证。',
        );
      }
      if (joint.tabLengthMm < jointRecipe.minTabLengthMm(width)) {
        warnings.push(
          `${recipe.unit.label}：折片 ${joint.tabLengthMm} mm 短于建议下限 `
          + `${jointRecipe.minTabLengthMm(width).toFixed(1)} mm（约 1.2 倍纸带宽），可能抓不住相邻纸带`,
        );
      }
      warnings.push(`${recipe.unit.label}：${jointRecipe.describe(joint, vertexAngle)}`);
      warnings.push(...jointRecipe.caveats.map((c) => `${recipe.unit.label}：${c}`));
    }
    const layout = buildStripLayout({
      segmentLengthsMm: recipe.segmentLengthsMm,
      turnAnglesRad: recipe.turnAnglesRad,
      // 拐角是折好的 V 槽上的反折，折线角随 φ 变（stripTemplate.ts 的 creaseAngleRad）
      vFoldAngleRad: recipe.unit.strip.vFold.angleDeg * DEG,
      widthMm: width,
      glueTabMm: doc.fabrication.glueTabLengthMm,
      foldAllowanceMm: doc.fabrication.foldAllowanceMm,
      spliceTabMm: doc.fabrication.spliceTabLengthMm,
      maxPieceLengthMm: usableLengthMm,
      closed: recipe.closed,
      endTab,
    });
    warnings.push(...layout.warnings.map((w) => `${recipe.unit.label}：${w}`));
    errors.push(...layout.errors.map((e) => `${recipe.unit.label}：${e}`));
    if (layout.endsOnOppositeFace) {
      warnings.push(
        `${recipe.unit.label}：折角数为奇数，纸带首尾位于不同面，胶片需贴在内侧（配色会呈现正反面交替）`,
      );
    }

    const colorHex = doc.palette[recipe.colorIndex % doc.palette.length];
    const code = String.fromCharCode(65 + (groupIndex % 26));
    const label = `${recipe.unit.label} · ${code}`;
    layout.pieces.forEach((piece, pieceIndex) => {
      pieces.push({
        id: `${key}_p${pieceIndex}`,
        recipeKey: key,
        label,
        code,
        pieceIndex,
        pieceCount: layout.pieces.length,
        widthMm: width,
        lengthMm: piece.lengthMm,
        paths: pieceToPaths(piece, width, layout, doc.fabrication.glueTabLengthMm, endTab?.lengthMm),
        labels: pieceLabels(label, pieceIndex, layout.pieces.length, width),
        colorHex,
        quantity: instances.length,
      });
    });

    bom.push({
      recipeKey: key,
      label,
      code,
      unitId: recipe.unit.id,
      colorIndex: recipe.colorIndex,
      colorHex,
      quantity: instances.length,
      spareQuantity: Math.max(1, Math.ceil(instances.length * 0.1)),
      stripLengthMm: layout.totalLengthMm,
      stripWidthMm: width,
      paperAreaMm2: layout.totalLengthMm * width * instances.length,
      creaseCount: layout.creases.length,
      instanceIds: instances.map((i) => i.id),
    });
  });

  return { pieces, bom };
}

function packPages(doc: PaperBallDocument, pieces: readonly TemplatePiece[]): TemplatePage[] {
  const paper = PAPER_SIZES[doc.fabrication.paper];
  const pageW = Math.max(paper.widthMm, paper.heightMm);
  const pageH = Math.min(paper.widthMm, paper.heightMm);
  const margin = doc.fabrication.pageMarginMm;
  const calibrationBandMm = 12;
  const usableW = pageW - 2 * margin;
  const usableH = pageH - 2 * margin - calibrationBandMm;

  const pages: TemplatePage[] = [];
  let placements: PagePlacement[] = [];
  let cursorX = margin;
  let cursorY = margin + calibrationBandMm;
  let rowHeight = 0;

  const flush = (): void => {
    pages.push({ index: pages.length, widthMm: pageW, heightMm: pageH, placements });
    placements = [];
    cursorX = margin;
    cursorY = margin + calibrationBandMm;
    rowHeight = 0;
  };

  for (const piece of pieces) {
    for (let copy = 0; copy < piece.quantity; copy++) {
      if (cursorX + piece.lengthMm > margin + usableW) {
        cursorX = margin;
        cursorY += rowHeight + PIECE_GAP_MM;
        rowHeight = 0;
      }
      if (cursorY + piece.widthMm > margin + calibrationBandMm + usableH) {
        flush();
      }
      placements.push({
        pieceId: piece.id,
        copyIndex: copy,
        originMm: [cursorX, cursorY],
        rotationDeg: 0,
      });
      cursorX += piece.lengthMm + PIECE_GAP_MM;
      rowHeight = Math.max(rowHeight, piece.widthMm);
    }
  }
  if (placements.length > 0) flush();
  if (pages.length === 0) pages.push({ index: 0, widthMm: pageW, heightMm: pageH, placements: [] });
  return pages;
}

function centroidOf(points: readonly Vec3[]): Vec3 {
  const sum = points.reduce<Vec3>((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]);
  return vscale(sum, 1 / points.length);
}

function cameraFor(target: Vec3, radiusMm: number): CameraSpec {
  const dir = normalize(target);
  const safe: Vec3 = dir[0] === 0 && dir[1] === 0 && dir[2] === 0 ? [0.6, 0.4, 1] : dir;
  const pos = vscale(normalize(safe), radiusMm * 3.2);
  return { position: [pos[0], pos[1], pos[2]], target: [0, 0, 0] };
}

/**
 * 逐实例的 V 折折向说明：从纸带起点算，V 口先朝哪一侧、在哪些弧长位置翻转。
 * 翻转点处纸带瞬时摊平，再朝相反方向折回去。
 */
function foldPlanText(model: DerivedModel, instance: UnitInstance): string {
  const fold = model.fold.byInstance.get(instance.index);
  if (!fold) return '';
  const normal = model.planeNormals[instance.index];
  const outward = normal ? dot(normal, centroidOf(instance.points)) >= 0 : true;
  const side = (sign: number): string => ((sign > 0) === outward ? '朝外' : '朝内');
  const start = `V 口自纸带起点起${side(fold.startSign)}`;
  if (fold.flipsAtMm.length === 0) {
    return `${start}（山脊${side(-fold.startSign)}），整条不翻转。`;
  }
  const flips = fold.flipsAtMm
    .map((at, i) => `${at.toFixed(0)} mm 处翻成${side(i % 2 === 0 ? -fold.startSign : fold.startSign)}`)
    .join('，');
  return `${start}，在 ${flips}（翻转处先摊平再折回，各留约 5 mm 过渡）。`;
}

function buildAssemblySteps(
  doc: PaperBallDocument,
  model: DerivedModel,
  bom: readonly BomItem[],
): { steps: AssemblyStep[]; warnings: string[] } {
  const warnings: string[] = [];
  const radius = doc.carrier.circumradiusMm;
  // 多族（多 placement）时先按族排（06-form-space.md §7 第 3 条）：
  // 互锁的两族里后做的那族必须以**展开**状态穿过先做的那族，
  // 而从外面把纸带穿进去比把纸带塞进已经封死的内层可行得多，所以从内到外。
  const families = familyAssemblyOrder(model.compound);
  const familyRank = new Map(families.map((f, i) => [f.placementId, i]));
  const familyLabel = new Map(families.map((f) => [f.placementId, f.label]));
  const multiFamily = families.length > 1;
  const ordered = [...model.instances].sort((a, b) => {
    const fa = familyRank.get(a.placementId) ?? 0;
    const fb = familyRank.get(b.placementId) ?? 0;
    if (fa !== fb) return fa - fb;
    const ca = centroidOf(a.points);
    const cb = centroidOf(b.points);
    return ca[2] - cb[2] || ca[1] - cb[1] || ca[0] - cb[0] || (a.id < b.id ? -1 : 1);
  });
  // 本族与哪些**先做的**族互锁：只有这种关系才要求「穿进去」，
  // 单纯套在外面的族按顺序摆上去就行。
  const linkedEarlierFamilies = new Map<string, string[]>();
  for (const link of model.compound.links) {
    if (link.linkedPairs === 0) continue;
    const [ra, rb] = [familyRank.get(link.a) ?? 0, familyRank.get(link.b) ?? 0];
    const [earlier, later] = ra < rb ? [link.a, link.b] : [link.b, link.a];
    const list = linkedEarlierFamilies.get(later) ?? [];
    list.push(familyLabel.get(earlier) ?? earlier);
    linkedEarlierFamilies.set(later, list);
  }
  const orderIndex = new Map(ordered.map((inst, i) => [inst.index, i]));

  const crossPartners = new Map<number, Set<number>>();
  for (const c of model.crossings) {
    if (!crossPartners.has(c.a)) crossPartners.set(c.a, new Set());
    if (!crossPartners.has(c.b)) crossPartners.set(c.b, new Set());
    crossPartners.get(c.a)!.add(c.b);
    crossPartners.get(c.b)!.add(c.a);
  }

  const steps: AssemblyStep[] = [];
  const push = (s: Omit<AssemblyStep, 'index'>): void => {
    steps.push({ ...s, index: steps.length });
  };

  const foldAngleDeg = doc.units[0]?.strip.vFold.angleDeg ?? 180;
  const allOutward = doc.units.every((u) => u.strip.vFold.orientation === 'outward');
  const skeletal = doc.units.some((u) => u.family === 'skeletal-module');
  push({
    action: 'prepare',
    title: '裁切与预折',
    detail: [
      `按 1:1 模板裁切全部 ${bom.reduce((n, b) => n + b.quantity, 0)} 条纸带（另备 ${bom.reduce((n, b) => n + b.spareQuantity, 0)} 条）。`,
      `先沿贯穿全长的中心折线把纸带折成 V 形截面（两翼夹角约 ${foldAngleDeg.toFixed(0)}°）——`
      + '交叉处就是靠这个折向让开对方的，纸带摊平就一定会互相穿插。',
      skeletal
        ? '每条纸带是直的：只需在两端沿斜折线折出折片（180° 平折），中间不拐弯。'
        : '顺序不能反——中心折线要先折：拐角是折好的 V 槽上的反折，模板上的斜折线角度就是按这个折法算的'
          + '（不是外角的一半）。摊平的纸带按这些斜线折出来的角度是错的。',
      skeletal
        ? ''
        : '再沿斜折线做拐角反折：实线为山折、虚线为谷折，把 V 槽整体翻个方向，'
          + '纸带方向转过一个外角，V 槽在拐角两侧保持不变（不要在拐角处把纸带压平）。',
      allOutward
        ? '所有纸带折向一致：山脊朝球外、V 口朝球心，整条不翻转。'
        : '中心折线的山/谷在每个拐角处交替（反折会把纸带翻面）；实际朝内还是朝外按各单元的放置步骤。',
      skeletal
        ? '折片先只折出折痕、不要压死——纸带要能穿过已完成的骨架，穿好后再锁顶点。'
        : '暂时不要粘合闭环——纸带必须保持展开才能穿过已完成的单元。',
    ].filter(Boolean).join('\n'),
    involvedInstanceIds: [],
    requiresInstanceIds: [],
    camera: cameraFor([0.6, 0.4, 1], radius),
    explodeFactor: 0.35,
    warnings: [],
  });

  const skeletalUnits = doc.units.filter((u) => u.family === 'skeletal-module');
  if (skeletalUnits.length > 0) {
    warnings.push(
      '装配顺序是显式线性顺序，其可行性依赖「后装的骨架可以从已完成骨架的空隙穿进去」这一前提，'
      + '尚未做通用装配可达性证明（见 ADR-003）。',
    );
    buildSkeletonSteps(doc, ordered, orderIndex, crossPartners, push, radius);
    return { steps, warnings };
  }

  const closedSoFar: string[] = [];
  let previousFamily: string | null = null;
  for (const inst of ordered) {
    const partners = crossPartners.get(inst.index) ?? new Set<number>();
    const earlier = [...partners]
      .filter((p) => (orderIndex.get(p) ?? Infinity) < (orderIndex.get(inst.index) ?? 0))
      .map((p) => model.instances[p].id);
    const later = [...partners].filter((p) => (orderIndex.get(p) ?? -1) > (orderIndex.get(inst.index) ?? 0));
    const cam = cameraFor(centroidOf(inst.points), radius);
    const stepWarnings: string[] = [];
    if (later.length > 0) {
      stepWarnings.push(`还有 ${later.length} 个单元将穿过本单元，闭合后不要施加过大张力。`);
    }
    const label = familyLabel.get(inst.placementId) ?? inst.placementId;
    const threadThrough = linkedEarlierFamilies.get(inst.placementId) ?? [];
    // 换族时插一条说明：这一族与先做的哪些族互锁，因而必须穿进去而不是套上去
    if (multiFamily && inst.placementId !== previousFamily) {
      previousFamily = inst.placementId;
      push({
        action: threadThrough.length > 0 ? 'thread' : 'place',
        title: `开始「${label}」`,
        detail: threadThrough.length > 0
          ? `这一族与已完成的 ${threadThrough.join('、')} 互锁（跨族 lk ≠ 0），`
            + '所以每条纸带都必须在**展开**状态下穿进去再闭合——先闭合再套上去是装不进去的。'
          : `这一族与先做的族没有互锁关系，按位置摆上去即可；`
            + '若发现纸带被挡住，说明设计与预览不一致，先回到预览核对。',
        involvedInstanceIds: [],
        requiresInstanceIds: [...closedSoFar],
        camera: cameraFor([0.6, 0.4, 1], radius),
        explodeFactor: 0.25,
        warnings: [],
      });
    }

    push({
      action: threadThrough.length > 0 ? 'thread' : 'place',
      title: multiFamily ? `放置 ${inst.id}（${label}）` : `放置 ${inst.id}`,
      detail: [
        earlier.length > 0
          ? `把展开的纸带穿过已完成的 ${earlier.join('、')}，按预览中的位置对齐。`
          : '把展开的纸带放到起始位置。',
        foldPlanText(model, inst),
      ].filter(Boolean).join('\n'),
      involvedInstanceIds: [inst.id],
      requiresInstanceIds: [...closedSoFar],
      camera: cam,
      explodeFactor: 0,
      warnings: stepWarnings,
    });
    push({
      action: 'close',
      title: `闭合 ${inst.id}`,
      detail: '沿全部折线折好，把纸带首尾对齐成闭环，此时先不上胶，检查穿插关系是否与预览一致。',
      involvedInstanceIds: [inst.id],
      requiresInstanceIds: [...closedSoFar],
      camera: cam,
      explodeFactor: 0,
      warnings: [],
    });
    push({
      action: 'glue',
      title: `粘合 ${inst.id}`,
      detail: `在标记为胶粘区的 ${doc.fabrication.glueTabLengthMm} mm 搭接段上胶并压实。`,
      involvedInstanceIds: [inst.id],
      requiresInstanceIds: [...closedSoFar],
      camera: cam,
      explodeFactor: 0,
      warnings: [],
    });
    closedSoFar.push(inst.id);
  }

  if (multiFamily) {
    warnings.push(
      `多族装配顺序：${families.map((f) => `${f.label}（平均半径 ${f.meanRadiusMm.toFixed(0)} mm）`).join(' → ')}。`
      + '顺序按中心线到球心的平均距离从内到外——互锁的两族里后做的那族必须以展开状态穿过先做的那族，'
      + '从外面穿进去比把纸带塞进已封死的内层可行得多。这是**启发式**，不是可达性证明。',
    );
  }
  warnings.push(
    '装配顺序是显式线性顺序，其可行性依赖「纸带在闭合前可穿过已完成单元」这一前提，'
    + '尚未做通用装配可达性证明（见 ADR-003）。',
  );
  return { steps, warnings };
}

/**
 * 骨架单元的装配步骤按**拷贝**分组：一个四面体的 6 条棱先摆位、再在 4 个顶点上互锁。
 * 逐条纸带地讲「闭合再上胶」在这里是错的——骨架没有闭环，闭合发生在顶点。
 */
function buildSkeletonSteps(
  doc: PaperBallDocument,
  ordered: readonly UnitInstance[],
  orderIndex: ReadonlyMap<number, number>,
  crossPartners: ReadonlyMap<number, Set<number>>,
  push: (s: Omit<AssemblyStep, 'index'>) => void,
  radius: number,
): void {
  const groups = new Map<string, UnitInstance[]>();
  for (const inst of ordered) {
    const key = `${inst.layerId}#${inst.groupIndex}`;
    const list = groups.get(key);
    if (list) list.push(inst); else groups.set(key, [inst]);
  }
  // 组的先后顺序沿用实例排序：先出现的组先装
  const groupOrder = [...groups.entries()].sort(
    (a, b) => Math.min(...a[1].map((i) => orderIndex.get(i.index) ?? 0))
      - Math.min(...b[1].map((i) => orderIndex.get(i.index) ?? 0)),
  );
  const groupIndexOf = new Map<number, number>();
  groupOrder.forEach(([, list], gi) => list.forEach((inst) => groupIndexOf.set(inst.index, gi)));

  const doneIds: string[] = [];
  groupOrder.forEach(([, list], gi) => {
    const unit = doc.units.find((u) => u.id === list[0].unitId);
    const vertexCount = unit && unit.path.kind === 'polyhedral-skeleton'
      ? skeletonSpec(unit.path).vertices.length
      : 0;
    const ids = list.map((i) => i.id);
    const centroid = centroidOf(list.flatMap((i) => [...i.points]));
    const cam = cameraFor(centroid, radius);
    const earlierGroups = new Set<number>();
    const laterGroups = new Set<number>();
    for (const inst of list) {
      for (const partner of crossPartners.get(inst.index) ?? []) {
        const pg = groupIndexOf.get(partner);
        if (pg === undefined || pg === gi) continue;
        if (pg < gi) earlierGroups.add(pg); else laterGroups.add(pg);
      }
    }
    const label = `骨架 ${gi + 1}/${groupOrder.length}`;

    push({
      action: gi === 0 ? 'place' : 'thread',
      title: `${label}：摆位`,
      detail: [
        `把 ${list.length} 条纸带按预览摆成一个骨架：山脊朝球外，两端折片先不压紧。`,
        gi === 0
          ? '这是第一个骨架，可以在桌面上先松散地扣好。'
          : `依次把每条纸带从已完成的 ${earlierGroups.size} 个骨架的空隙里穿进去，`
            + '穿的时候纸带只折 V 形、顶点不锁，否则穿不过去。',
      ].join('\n'),
      involvedInstanceIds: ids,
      requiresInstanceIds: [...doneIds],
      camera: cam,
      explodeFactor: gi === 0 ? 0.15 : 0,
      warnings: laterGroups.size > 0
        ? [`还有 ${laterGroups.size} 个骨架要穿过本骨架，先不要把顶点压死。`]
        : [],
    });
    push({
      action: 'lock',
      title: `${label}：顶点互锁`,
      detail: `在 ${vertexCount} 个顶点上，把每条纸带的端头折片压进相邻纸带的 V 形槽里，`
        + '三条纸带互相压住形成三角扣。四个顶点都锁好后骨架自己成形，不需要胶。',
      involvedInstanceIds: ids,
      requiresInstanceIds: [...doneIds],
      camera: cam,
      explodeFactor: 0,
      warnings: [],
    });
    doneIds.push(...ids);
  });
}

export interface FabricationBuildOptions {
  /** 生成时间戳，测试中可注入以保证快照稳定 */
  readonly now?: string;
}

export function buildFabricationPlan(
  doc: PaperBallDocument,
  model: DerivedModel,
  options: FabricationBuildOptions = {},
): FabricationPlan {
  const warnings: string[] = [];
  const errors: string[] = [];
  const { pieces, bom } = buildTemplates(doc, model, warnings, errors);
  const pages = packPages(doc, pieces);
  const { steps, warnings: stepWarnings } = buildAssemblySteps(doc, model, bom);
  warnings.push(...stepWarnings);

  const diagnostics: Diagnostic[] = [...model.diagnostics];
  const paper = PAPER_SIZES[doc.fabrication.paper];
  const usableLength = Math.max(paper.widthMm, paper.heightMm) - 2 * doc.fabrication.pageMarginMm;
  for (const piece of pieces) {
    if (piece.lengthMm > usableLength + 1e-6) {
      diagnostics.push({
        code: 'template/overflow',
        severity: 'error',
        confidence: 'checked',
        message: `模板片 ${piece.id} 长度 ${piece.lengthMm.toFixed(1)} mm 超过纸张可用长度 ${usableLength.toFixed(1)} mm`,
      });
    }
    if (piece.widthMm < doc.fabrication.minStripWidthMm) {
      diagnostics.push({
        code: 'template/too-narrow',
        severity: 'error',
        confidence: 'checked',
        message: `模板片 ${piece.id} 宽度低于材料下限`,
      });
    }
  }
  for (const e of errors) {
    diagnostics.push({
      code: 'template/crease-overlap',
      severity: 'error',
      confidence: 'checked',
      message: e,
    });
  }
  // 同一条提示可能被每个模板组各推一次（例如节点配方的说明），只保留一份
  for (const w of [...new Set(warnings)]) {
    diagnostics.push({
      code: 'fabrication/note',
      severity: 'warning',
      confidence: 'heuristic',
      message: w,
    });
  }
  if (doc.fabrication.measuredPrintScalePercent !== 100) {
    diagnostics.push({
      code: 'fabrication/print-scale',
      severity: 'info',
      confidence: 'checked',
      message: `导出已按实测打印缩放 ${doc.fabrication.measuredPrintScalePercent}% 反向补偿`,
    });
  }

  const counts = countBySeverity(diagnostics);
  const level = resolveLevel(doc, model.geometryLevel, counts.error);

  return {
    designSnapshot: {
      documentId: doc.id,
      name: doc.name,
      seed: doc.seed,
      schemaVersion: doc.schemaVersion,
      generatedAt: options.now ?? new Date().toISOString(),
      carrier: doc.carrier.family,
      instanceCount: model.instances.length,
    },
    validationSummary: {
      level,
      geometryLevel: model.geometryLevel,
      errors: counts.error,
      warnings: counts.warning,
      claims: claimsFor(level),
      caveats: [
        '尺寸由同一份文档派生，3D、模板与 BOM 一致。',
        '碰撞与净空使用中心线代理检查，不是网格窄相或物理仿真结果。',
        '装配顺序可解释，但未证明任意设计一定存在装配路径。',
      ],
    },
    materials: [{
      id: 'material_main',
      paper: doc.fabrication.paper,
      thicknessMm: doc.fabrication.paperThicknessMm,
      description: doc.fabrication.notes || '未记录纸张规格',
    }],
    billOfMaterials: bom,
    pieces,
    pages,
    assemblySteps: steps,
    diagnostics,
  };
}

function resolveLevel(
  doc: PaperBallDocument,
  geometryLevel: ValidationLevel,
  errorCount: number,
): ValidationLevel {
  if (geometryLevel === 'preview-only' || errorCount > 0) return 'preview-only';
  if (doc.physicalVerification) return 'physical-verified';
  return 'fabrication-candidate';
}

function claimsFor(level: ValidationLevel): string[] {
  switch (level) {
    case 'preview-only':
      return ['拓扑可生成', '存在未解决的错误，导出仅供参考'];
    case 'geometry-checked':
      return ['尺寸、闭合、交叉与静态净空检查通过'];
    case 'fabrication-candidate':
      return ['模板可排版', '装配依赖可解释', '启发式检查通过'];
    case 'physical-verified':
      return ['该纸张与尺寸版本已实物制作并记录'];
  }
}
