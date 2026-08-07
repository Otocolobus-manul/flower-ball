/**
 * 纸带模板展开（02-algorithms.md §10.2）。
 *
 * 闭合多边形纸带的拐角是**反折**：纸带先沿中心线折成二面角 φ 的 V 形槽，
 * 再在折好的槽上沿一条斜折线把方向翻过去。折痕落在角平分面 M 里，
 * 出去那一段是进来那一段关于 M 的镜像——所以 V 槽穿过拐角完整保留，
 * 纸带方向转过外角 θ，整条纸带仍在同一平面内（3D 侧见 `src/kernel/vfold.ts`）。
 *
 * 折线角不是外角的一半。把 M 与两翼求交再展平，得到的是一条直线，
 * 与纸带轴的夹角是 `γ = atan(tan(θ/2) / sin(φ/2))`（见 `creaseAngleRad`）。
 * 只有摊平的平纸带（φ = 180°）才退回经典的 `γ = θ/2`。
 *
 * 镜像是反向的，所以每个拐角仍然把纸带翻面：模板中斜线角度与山谷折必须交替；
 * 折数为奇数时首尾异面，这一点会作为提示写进步骤，不做静默处理。
 *
 * 除了拐角的斜折线，纸带还有一条贯穿全长的**中心折线**（V 折的脊）：
 * 交叉处靠折向让开对方。这条折线在纸上是一条直线，
 * 但每次反折都会翻面，所以画在模板上的山/谷标记逐段交替。
 * 具体折向（V 口朝内还是朝外）是逐实例的装配信息，写在装配步骤里，模板保持通用。
 */

export interface StripCrease {
  /** 沿纸带的位置（mm，从纸带起点算） */
  readonly atMm: number;
  /** 折线与纸带轴的夹角（弧度，含符号） */
  readonly angleRad: number;
  readonly mountain: boolean;
  /** 对应的 3D 路径顶点索引 */
  readonly cornerIndex: number;
}

export interface StripPiece {
  /** 该片在整条纸带上的起点位置 */
  readonly startMm: number;
  readonly lengthMm: number;
  readonly creases: readonly StripCrease[];
  /** 片尾是否是与下一片搭接的拼接区 */
  readonly spliceTailMm: number;
  /** 片头是否是与上一片搭接的拼接区 */
  readonly spliceHeadMm: number;
  /** 片尾是否是闭环胶粘搭接区 */
  readonly glueTailMm: number;
}

/** 中心折线的一段。山/谷在每个拐角处交替，因为拐角反折会把纸带翻面。 */
export interface SpineSpan {
  readonly fromMm: number;
  readonly toMm: number;
  readonly mountain: boolean;
}

export interface StripLayoutInput {
  readonly segmentLengthsMm: readonly number[];
  /**
   * 每个拐角的外角，**带符号**（以纸面法向为基准，由 `plan.ts` 逐角算出）。
   * 凸多边形处处同号；尖角多边形的凹角是反号的，它与「反折翻面」带来的
   * 交替号相乘，最终折线朝同一边倾斜——这正是尖角折得出来的原因。
   */
  readonly turnAnglesRad: readonly number[];
  /**
   * 中心 V 折的目标二面角（弧度）。折线角由它和外角一起决定（见 `creaseAngleRad`）；
   * 传 `Math.PI`（摊平的平纸带）就退回经典的 `γ = θ/2`。
   */
  readonly vFoldAngleRad: number;
  readonly widthMm: number;
  readonly glueTabMm: number;
  readonly foldAllowanceMm: number;
  readonly spliceTabMm: number;
  readonly maxPieceLengthMm: number;
  /**
   * 闭合回路（默认）首尾用胶粘搭接；开口纸带（骨架棱）两端是折片，
   * 折线在 `endTab` 里给出，没有胶粘区。
   */
  readonly closed?: boolean;
  readonly endTab?: {
    readonly lengthMm: number;
    /**
     * 两端折片折线与纸带轴的夹角（弧度），顺序与 `segmentLengthsMm` 同向。
     * 一般骨架上同一条棱的两端可以落在夹角不同的顶点上，所以必须逐端给；
     * 正多面体上两个值相同，展开结果与只有一个标量时逐字一致。
     */
    readonly creaseAngleRad: readonly [number, number];
  };
}

export interface StripLayout {
  readonly totalLengthMm: number;
  readonly creases: readonly StripCrease[];
  /** 贯穿全长的中心折线（V 折），按拐角切分成交替的山/谷段 */
  readonly spine: readonly SpineSpan[];
  readonly pieces: readonly StripPiece[];
  readonly warnings: readonly string[];
  /**
   * 阻断性问题：模板在几何上折不出来（例如相邻折线在纸带内相交）。
   * 与 warnings 分开，因为它必须阻止设计升到 fabrication-candidate。
   */
  readonly errors: readonly string[];
  /** 折数为奇数：首尾异面 */
  readonly endsOnOppositeFace: boolean;
}

/**
 * 反折的折线与纸带轴的夹角。
 *
 * 推导：设脊线沿 d₁、两翼开口朝 +z、二面角 φ，拐角把方向转到 d₂（外角 θ）。
 * 出去那一段是进来那一段关于角平分面 M 的镜像，M 的法向 `m = (sin(θ/2), -cos(θ/2), 0)`
 * 落在纸带所在平面里。折痕 = M ∩ 两翼：在第 i 翼上取 `p = a·d₁ + b·wᵢ`，
 * 由 `⟨p, m⟩ = 0` 得 `b/a = tan(θ/2) / sin(φ/2)`，两翼同号——展平后是**一条直线**。
 *
 * φ = 180°（摊平的平纸带）时退回 `γ = θ/2`，也就是经典镜面平折。
 * φ → 0（纸带完全压合）时 `γ → 90°`：折线垂直于纸带轴。
 * 符号跟随外角的符号，凹角（尖角多边形）因此仍然反号。
 */
export function creaseAngleRad(turnRad: number, vFoldAngleRad: number): number {
  const sinHalfFold = Math.sin(vFoldAngleRad / 2);
  if (sinHalfFold <= 1e-9) return Math.sign(turnRad) * (Math.PI / 2);
  return Math.atan2(Math.tan(turnRad / 2), sinHalfFold);
}

export function buildStripLayout(input: StripLayoutInput): StripLayout {
  if (input.closed === false) return buildOpenStripLayout(input);
  const {
    segmentLengthsMm: seg, turnAnglesRad: turns, vFoldAngleRad,
    widthMm, glueTabMm, foldAllowanceMm,
  } = input;
  if (seg.length !== turns.length) throw new Error('段长与拐角数不一致');
  const warnings: string[] = [];

  // 纸带从第 0 段中点起始，让胶粘搭接落在直线段上
  const creases: StripCrease[] = [];
  let pos = seg[0] / 2;
  for (let k = 0; k < turns.length; k++) {
    // 交替号来自「每次反折都把纸带翻面」；折角本身的符号来自拐角是凸还是凹。
    // 两者相乘才是折线在纸上的倾向：凸多边形得到交替倾斜，尖角多边形得到同向倾斜。
    const sign = k % 2 === 0 ? 1 : -1;
    creases.push({
      atMm: pos,
      angleRad: sign * creaseAngleRad(turns[k], vFoldAngleRad),
      mountain: k % 2 === 0,
      cornerIndex: k,
    });
    pos += (seg[(k + 1) % seg.length] ?? seg[0]) + foldAllowanceMm;
  }
  const perimeter = seg.reduce((a, b) => a + b, 0);
  const totalLengthMm = perimeter + foldAllowanceMm * turns.length + glueTabMm;

  // 相邻折线在纸带内不能相交：两条折线各自占用 (w/2)/tan(γ) 的轴向跨度，
  // 两者之和必须小于它们之间的边长，否则这个角折不出来。
  const errors: string[] = [];
  // 先查「拐角本身是不是直的」。这一条必须排在跨度检查前面：γ → 0 时
  // (w/2)/tan(γ) → ∞，跨度检查会照实打印一个天文数字（实测 1.6e16 mm），
  // 而那个数字对读的人毫无意义——真正的事实是「这个拐角不存在」。
  const straight = creases.findIndex((c) => Math.abs(c.angleRad) < STRAIGHT_CREASE_RAD);
  if (straight >= 0) {
    errors.push(degenerateCornerMessage(creases[straight], straight, creases.length));
  }
  let worst: { corner: number; needMm: number; haveMm: number } | null = null;
  for (let k = 0; k < creases.length && straight < 0; k++) {
    const next = creases[(k + 1) % creases.length];
    const half = (a: StripCrease): number => widthMm / 2 / Math.tan(Math.abs(a.angleRad));
    const needMm = half(creases[k]) + half(next);
    const haveMm = seg[(k + 1) % seg.length] ?? 0;
    if (needMm > haveMm && (!worst || needMm - haveMm > worst.needMm - worst.haveMm)) {
      worst = { corner: k, needMm, haveMm };
    }
  }
  if (worst) {
    errors.push(
      `折线在纸带内相交：第 ${worst.corner + 1} 个折角与下一个折角之间需要 ${worst.needMm.toFixed(1)} mm，`
      + `但该边只有 ${worst.haveMm.toFixed(1)} mm。请减小纸带宽度、增大边长或减少边数。`,
    );
  }

  // 中心折线：一条直线，但每个拐角处翻面，所以标记逐段交替
  const spine: SpineSpan[] = [];
  let spineFrom = 0;
  let mountain = true;
  for (const crease of creases) {
    if (crease.atMm > spineFrom) spine.push({ fromMm: spineFrom, toMm: crease.atMm, mountain });
    spineFrom = crease.atMm;
    mountain = !mountain;
  }
  if (totalLengthMm > spineFrom) spine.push({ fromMm: spineFrom, toMm: totalLengthMm, mountain });

  const pieces = splitIntoPieces(totalLengthMm, creases, input, warnings);
  return {
    totalLengthMm,
    creases,
    spine,
    pieces,
    warnings,
    errors,
    endsOnOppositeFace: turns.length % 2 === 1,
  };
}

/**
 * 开口纸带（骨架棱）的展开。
 *
 * 形状是一条直纸带：`折片 + 棱长 + 折片`，中间一条贯穿全长的 V 折中心线，
 * 两端各一条与轴成 γ 的折片折线。没有胶粘搭接区——闭合靠顶点处的折片互锁。
 *
 * 山/谷约定：模板画在纸带的**外面**（山脊那一面），中心线是山折；
 * 两端折片朝 V 口一侧折（与两翼同向），因此同样标为山折。
 * 这个约定是几何上自洽的选择，不是实物验证过的结论，
 * 制作方案里会把它作为需要首件确认的事项写出来。
 */
function buildOpenStripLayout(input: StripLayoutInput): StripLayout {
  const {
    segmentLengthsMm: seg, turnAnglesRad: turns, vFoldAngleRad,
    widthMm, foldAllowanceMm, endTab,
  } = input;
  if (seg.length === 0) throw new Error('开口纸带至少要有一段');
  if (turns.length !== seg.length - 1) throw new Error('开口纸带的拐角数必须比段数少一个');
  if (!endTab) throw new Error('开口纸带必须给出端头折片规格');
  const warnings: string[] = [];
  const errors: string[] = [];

  const creases: StripCrease[] = [];
  let pos = endTab.lengthMm;
  creases.push({ atMm: pos, angleRad: endTab.creaseAngleRad[0], mountain: true, cornerIndex: -1 });
  for (let k = 0; k < turns.length; k++) {
    pos += seg[k] + foldAllowanceMm;
    creases.push({
      atMm: pos,
      angleRad: (k % 2 === 0 ? 1 : -1) * creaseAngleRad(turns[k], vFoldAngleRad),
      mountain: k % 2 === 0,
      cornerIndex: k,
    });
  }
  pos += seg[seg.length - 1];
  creases.push({ atMm: pos, angleRad: endTab.creaseAngleRad[1], mountain: true, cornerIndex: -1 });
  const totalLengthMm = pos + endTab.lengthMm;

  // 折片折线与相邻折线不能在纸带内相交
  const span = (angleRad: number): number => widthMm / 2 / Math.tan(Math.abs(angleRad));
  for (let k = 0; k + 1 < creases.length; k++) {
    const need = span(creases[k].angleRad) + span(creases[k + 1].angleRad);
    const have = creases[k + 1].atMm - creases[k].atMm;
    if (need > have) {
      errors.push(
        `折线在纸带内相交：第 ${k + 1} 与第 ${k + 2} 条折线之间需要 ${need.toFixed(1)} mm，`
        + `实际只有 ${have.toFixed(1)} mm。请减小纸带宽度或增大棱长。`,
      );
      break;
    }
  }
  // 两端各自的折线占用不同，取占用大的那端做判据
  const flat = creases.findIndex((c) => Math.abs(c.angleRad) < STRAIGHT_CREASE_RAD);
  if (flat >= 0) errors.push(degenerateCornerMessage(creases[flat], flat, creases.length));
  const minTab = Math.max(span(endTab.creaseAngleRad[0]), span(endTab.creaseAngleRad[1]));
  if (endTab.lengthMm < minTab) {
    errors.push(
      `端头折片 ${endTab.lengthMm} mm 短于折线自身占用的 ${minTab.toFixed(1)} mm，折片折不出来。`,
    );
  }

  const spine: SpineSpan[] = [];
  let spineFrom = 0;
  let mountain = true;
  // 只有拐角反折会翻面；端头折片是把纸折向自身，不改变正反面
  for (const crease of creases) {
    if (crease.cornerIndex < 0) continue;
    if (crease.atMm > spineFrom) spine.push({ fromMm: spineFrom, toMm: crease.atMm, mountain });
    spineFrom = crease.atMm;
    mountain = !mountain;
  }
  if (totalLengthMm > spineFrom) spine.push({ fromMm: spineFrom, toMm: totalLengthMm, mountain });

  const pieces = splitIntoPieces(totalLengthMm, creases, { ...input, glueTabMm: 0 }, warnings);
  return {
    totalLengthMm,
    creases,
    spine,
    pieces,
    warnings,
    errors,
    endsOnOppositeFace: turns.length % 2 === 1,
  };
}

function splitIntoPieces(
  totalLengthMm: number,
  creases: readonly StripCrease[],
  input: StripLayoutInput,
  warnings: string[],
): StripPiece[] {
  const { maxPieceLengthMm, spliceTabMm, widthMm, glueTabMm } = input;
  if (totalLengthMm <= maxPieceLengthMm) {
    return [{
      startMm: 0, lengthMm: totalLengthMm, creases: [...creases],
      spliceHeadMm: 0, spliceTailMm: 0, glueTailMm: glueTabMm,
    }];
  }

  const pieces: StripPiece[] = [];
  let start = 0;
  let guard = 0;
  while (start < totalLengthMm - 1e-6) {
    guard += 1;
    if (guard > 64) {
      warnings.push('模板分割超过 64 片，请缩小尺寸或换更大纸张');
      break;
    }
    const remaining = totalLengthMm - start;
    if (remaining <= maxPieceLengthMm) {
      pieces.push({
        startMm: start,
        lengthMm: remaining,
        creases: creases.filter((c) => c.atMm >= start && c.atMm <= totalLengthMm),
        spliceHeadMm: pieces.length > 0 ? spliceTabMm : 0,
        spliceTailMm: 0,
        glueTailMm: glueTabMm,
      });
      break;
    }
    // 拼接区必须落在直线段上：把切点从折线处让开至少一个纸带宽度
    let cut = start + maxPieceLengthMm;
    for (let i = 0; i < 32; i++) {
      const clash = creases.find((c) => Math.abs(c.atMm - cut) < widthMm * 1.5 || (cut - spliceTabMm < c.atMm && c.atMm < cut));
      if (!clash) break;
      cut = clash.atMm - widthMm * 1.5;
    }
    if (cut <= start + spliceTabMm + widthMm) {
      warnings.push('找不到合法的分割位置：折角过密或纸张过小');
      cut = start + maxPieceLengthMm;
    }
    pieces.push({
      startMm: start,
      lengthMm: cut - start,
      creases: creases.filter((c) => c.atMm >= start && c.atMm <= cut),
      spliceHeadMm: pieces.length > 0 ? spliceTabMm : 0,
      spliceTailMm: spliceTabMm,
      glueTailMm: 0,
    });
    start = cut - spliceTabMm;
  }
  if (pieces.length > 1) {
    warnings.push(`纸带长度 ${totalLengthMm.toFixed(0)} mm 超过纸张可用长度，已分成 ${pieces.length} 片并加拼接搭接区`);
  }
  return pieces;
}

/** 折线在矩形纸带内的两个端点（y = 0 与 y = width） */
export function creaseEndpoints(
  crease: StripCrease,
  pieceStartMm: number,
  widthMm: number,
): { from: readonly [number, number]; to: readonly [number, number] } {
  const cx = crease.atMm - pieceStartMm;
  const dx = widthMm / 2 / Math.tan(crease.angleRad);
  return { from: [cx - dx, 0], to: [cx + dx, widthMm] };
}

/**
 * 折角小到这个值就当「这个拐角不存在」（三点共线）。
 *
 * 0.5° 不是随手取的：折线占用的轴向跨度是 `(w/2)/tan(γ)`，
 * 5 mm 宽的纸带在 0.5° 上已经要 286 mm——比任何一条边都长得多。
 * 也就是说这个阈值以下的拐角在实物上一律折不出来，
 * 用不着再去比它到底差多少毫米。
 */
const STRAIGHT_CREASE_RAD = (0.5 * Math.PI) / 180;

/**
 * 「拐角是直的」这条错误的措辞。
 *
 * 不打印 `(w/2)/tan(γ)`：γ → 0 时它是天文数字（实测 1.6e16 mm），
 * 而那个数字说的不是「差多少」，是「除以零」。
 * 真正的事实是这个多边形少了一个拐角——譬如尖角比调到「凹角拉直」的那个值
 * （k = 3 时正好是 2.00 = 1/cos60°）时，6 个顶点的尖角三角形退化成一个普通三角形，
 * 剩下 3 个点只是浮在边上的共线点。
 */
function degenerateCornerMessage(
  crease: StripCrease,
  index: number,
  total: number,
): string {
  const deg = (Math.abs(crease.angleRad) * 180) / Math.PI;
  return `第 ${index + 1} 个折角几乎是直的（折线与纸带轴成 ${deg.toFixed(3)}°）：`
    + '三点共线，这里没有真正的拐角，折线与纸带几乎平行，折不出来。'
    + `这个单元名义上有 ${total} 个拐角，实际只有更少几个。`
    + '尖角多边形把「尖角比」调到「凹角拉直」的那个值时就会这样'
    + '（k = 3 时是 2.00）——把它调大一些，或者直接换成边数更少的正多边形。';
}
