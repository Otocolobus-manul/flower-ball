/**
 * 形状空间枚举与搜索（06-form-space.md §8）。
 *
 * 与 `bounded.ts` 的分工：
 * - `bounded.ts` 在**一个已知结构**（面锚点 + 正五边形）里带 seed 地采样参数并修复；
 * - 本文件回答上一层的问题——「花球还能长成什么样」，即枚举结构坐标本身。
 *
 * 分三层，每层可单独调用与测试：
 *
 * ```text
 * L1 enumerateStructures  离散、可穷举：(对称群, 轴轨道, 单元, 手性)
 * L2 searchCoords         薄可行集，只用中心线，不建网格：(相位 φ, 尺寸 s, 轴距 d)
 * L3 calibrateForm        用现有内核判定与标定：w_max / R_min / lk 谱 / 交替可解性
 * ```
 *
 * L2 只需要 `buildPlacements`（中心线）就能算判据，比 `buildModel` 便宜一到两个数量级；
 * 只有通过 L2 的代表点才进入 L3。这与 02-algorithms.md §1 的 L0/L1/L2 精度分级一致。
 */
import {
  ANCHOR_AXIS_ORDER, anchorsFor, compatibleSides, isOrbitFolded, type AnchorDomain,
} from '../kernel/anchors.ts';
import { buildCarrier, type Carrier } from '../kernel/carriers.ts';
import { buildModel, type DerivedModel } from '../kernel/build.ts';
import { buildPlacements, type UnitInstance } from '../kernel/placement.ts';
import { fuseInstances, nearestCoincidence } from '../kernel/fusion.ts';
import { formatLinkingSpectrum, linkingSpectrum, type LinkingSpectrum } from '../kernel/linking.ts';
import {
  closestPointsBetweenSegments, distance, dot, length, scale, sub, type Vec3,
} from '../kernel/math.ts';
import type { SymmetryGroupId } from '../kernel/symmetry.ts';
import { foldPhasesDeg, prismPath, prismShapeFrom, prismShapeOf } from '../kernel/prism.ts';
import { touchDocument } from '../domain/document.ts';
import { quantize } from '../domain/rng.ts';
import type {
  FramePath, PaperBallDocument, StripFrameUnit, UnitProgram,
} from '../domain/types.ts';
import {
  frameRotationalOrder, nominalEdgeLengthMm, rhombusAcuteDeg, rhombusPath,
  scaleFrameToEdgeLength, spikedPolygonParams, spikedPolygonPath, straightNotchSpikeRatio,
} from '../kernel/stripFrame.ts';

export const FORM_SEARCH_VERSION = 'form-search-v1';

/** 生成阶段不让时间戳进入候选评估 */
const FIXED_TIMESTAMP = '1970-01-01T00:00:00.000Z';

// ---------------------------------------------------------------------------
// L1 结构坐标
// ---------------------------------------------------------------------------

/**
 * 单元形态（06-form-space.md §10 / §14）。
 *
 * 它是**结构**坐标而不是连续坐标：正多边形连续变不成菱形，也变不成尖角多边形。
 * 但每种形态自己带一个**连续**的形状参数（尖角比、菱形锐角、棱柱长细比），
 * 那个参数落在 `FormCoords.shapeParam` 里，与 (φ, s, d) 一起搜。
 *
 * 形状参数的两个端点是**退化点**，枚举时要避开：
 * - 尖角比 = 1 时 2k 个顶点落在同一个半径上，成了正 2k 边形，旋转对称阶从 k 跳到 2k；
 * - 菱形锐角 = 90° 时成了正方形，阶从 2 跳到 4；
 * - 棱柱长细比 → 0 时两片盖重合，侧杆长度为 0，根本不是一个骨架。
 *
 * 落在退化点上不是「非法」，那是**另一个结构**——该由它自己那条枚举给出，
 * 而不是让这一条悄悄滑过去（滑过去的后果是实例数变了、形状换了，
 * 但结构 id 还写着原来那个）。
 *
 * `prism` 是唯一一个**不是平面框**的形态：它是 `skeletal-module`，
 * 2n 个顶点、3n 条棱、每条棱一条开口纸带。之所以能与前三种并列在同一条枚举里，
 * 是因为它的三条连续坐标 (φ, s, d) 含义逐字相同（见 `kernel/prism.ts` 文件头）。
 */
export type UnitKind = 'regular' | 'spiked' | 'rhombus' | 'prism';

/**
 * 一个**结构**：改动它就换了一个形状，而不是同一个形状的微调。
 *
 * 手性不单独枚举：正 p 边形的镜像等于把相位取反，而相位在 `[0, 360/p)` 上整周扫描，
 * 镜像对因此以两个不同的相位出现（§5.1 第 2 条：相位 0° 与 36° 的 lk 谱只差一个符号）。
 * 它们由 lk 谱的符号在结构签名里区分，不会被去重合并。
 */
export interface FormStructure {
  readonly id: string;
  readonly symmetry: SymmetryGroupId;
  readonly anchorDomain: AnchorDomain;
  readonly unitKind: UnitKind;
  /** 正多边形的边数 / 尖角多边形的尖角数 / 棱柱盖的边数；菱形为 4（顶点数） */
  readonly sides: number;
  /**
   * 单元自身绕轴的旋转对称阶 m。**相容律读的是它，不是顶点数**（§3）：
   * 菱形有 4 个顶点但 m = 2，k 尖角多边形有 2k 个顶点但 m = k。相位周期也是 360/m。
   */
  readonly rotationalOrder: number;
  /** 锚点轴的阶 n；`carrier` 为 null */
  readonly axisOrder: number | null;
  /** 轨道是否折叠成「每个锚点一份」（相容律 n | m） */
  readonly folded: boolean;
  readonly anchorCount: number;
  /** 相位周期（度）= 360/m */
  readonly phasePeriodDeg: number;
  /** 形态自带的连续形状参数的取值域；`regular` 没有，为 null */
  readonly shapeRange: readonly [number, number] | null;
  /** 形状参数的缺省值（粗扫的起点） */
  readonly defaultShape: number | null;
  /**
   * 形状参数的粗扫点数；null 表示用 `ScanOptions.shapeSteps` 的默认值。
   * 棱柱要覆盖它是因为它把另外三条坐标全钉死了（见 `pinned`），
   * 整个预算只剩这一条轴——而它的景观有好几个窄峰，3 个点必然扫空。
   */
  readonly shapeSteps: number | null;
  /**
   * 被结构**钉死**的连续坐标：粗扫与细化都不动它们。
   *
   * 平面框三条全是自由的（`{}`）。棱柱三条全钉死，各有各的理由：
   * - `phaseDeg`：只有 §4 的两个折叠相位能把轨道减半，其余相位翻倍后必然互穿。
   *   两个解各算一个结构（id 后缀 `a` / `b`），于是相位是**离散**的；
   * - `distanceFactor`：中平面必须过球心，否则对映的两个锚点不再给出同一根棱柱；
   * - `sizeFactor`：`d = 0` 时结构完全不碰母体，改 `s` 只是等比放大，
   *   间距比恒定。留着它搜等于把预算花在一个对目标函数没有影响的轴上。
   */
  readonly pinned: {
    readonly phaseDeg?: number;
    readonly sizeFactor?: number;
    readonly distanceFactor?: number;
  };
  /**
   * 单层应当产生多少条纸带。平面框 = 锚点数（折叠）或 60（完整轨道）；
   * 棱柱 = `锚点数 / 2 × 3n`——一份拷贝 3n 条纸带，且轨道因中平面过球心再减半。
   */
  readonly instancesPerLayer: number;
  readonly label: string;
}

export interface EnumerateOptions {
  readonly domains?: readonly AnchorDomain[];
  readonly minSides?: number;
  readonly maxSides?: number;
  /** 枚举哪些形态。默认四种全枚举——尖角三角形是目前最好折的一档（间距比 0.1502） */
  readonly kinds?: readonly UnitKind[];
  /**
   * true 时把不相容的 (域, p) 也枚举出来，标记为「完整轨道模式」。
   * 默认关闭：这些构型在当前尺寸域里必然自穿，只有用户明确要才生成。
   */
  readonly includeUnfolded?: boolean;
  readonly carrierFamily?: PaperBallDocument['carrier']['family'];
}

/** L1：枚举结构坐标。离散且可穷举，不需要任何数值搜索。 */
export function enumerateStructures(options: EnumerateOptions = {}): FormStructure[] {
  const domains = options.domains ?? (['faces', 'vertices', 'edges'] as const);
  const minSides = options.minSides ?? 3;
  const maxSides = options.maxSides ?? 10;
  const frames = options.kinds ?? (['regular', 'spiked', 'rhombus', 'prism'] as const);
  const carrier = buildCarrier(options.carrierFamily ?? 'dodecahedron', 1);

  const out: FormStructure[] = [];
  for (const anchorDomain of domains) {
    if (anchorDomain === 'carrier') continue; // 骨架单元的结构由单元自己决定，不在这条枚举里
    const axisOrder = ANCHOR_AXIS_ORDER[anchorDomain];
    const anchorCount = anchorsFor(carrier.mesh, anchorDomain).length;

    type Spec = Pick<FormStructure,
      'id' | 'unitKind' | 'sides' | 'rotationalOrder' | 'shapeRange' | 'defaultShape'>
      & {
        readonly shapeLabel: string;
        readonly shapeSteps?: number;
        readonly pinned?: FormStructure['pinned'];
        /** 一份拷贝有几条纸带（平面框 1 条，棱柱 3n 条） */
        readonly loopsPerCopy?: number;
        /** 中平面过球心时轨道再减半（§4）；棱柱恒为 true */
        readonly halved?: boolean;
      };
    const push = (spec: Spec): void => {
      const folded = isOrbitFolded(anchorDomain, spec.rotationalOrder);
      if (!folded && !options.includeUnfolded) return;
      const copies = (folded ? anchorCount : 60) / (spec.halved ? 2 : 1);
      const loops = spec.loopsPerCopy ?? 1;
      out.push({
        id: spec.id,
        unitKind: spec.unitKind,
        sides: spec.sides,
        rotationalOrder: spec.rotationalOrder,
        shapeRange: spec.shapeRange,
        defaultShape: spec.defaultShape,
        shapeSteps: spec.shapeSteps ?? null,
        pinned: spec.pinned ?? {},
        instancesPerLayer: copies * loops,
        symmetry: 'icosahedral-rotation',
        anchorDomain,
        axisOrder,
        folded,
        anchorCount,
        phasePeriodDeg: 360 / spec.rotationalOrder,
        label: folded
          ? `${copies} 个${spec.shapeLabel}（${anchorDomain}）`
          : `${spec.shapeLabel}完整轨道（${anchorDomain}，不折叠）`,
      });
    };

    if (frames.includes('regular')) {
      for (let sides = minSides; sides <= maxSides; sides++) {
        push({
          id: `${anchorDomain}/p${sides}`,
          unitKind: 'regular',
          sides,
          rotationalOrder: sides,
          shapeRange: null,
          defaultShape: null,
          shapeLabel: `正 ${sides} 边形`,
        });
      }
    }
    if (frames.includes('spiked')) {
      for (let points = minSides; points <= maxSides; points++) {
        // 凹角被拉直的那个比（1/cos(π/k)）：小于它尖角还没真的凸出来，
        // 只是个圆钝的多边形。搜索域从它往上取，退化端（比 = 1）因此在域外。
        const straight = straightNotchSpikeRatio(points);
        push({
          id: `${anchorDomain}/spike${points}`,
          unitKind: 'spiked',
          sides: points,
          rotationalOrder: points,
          shapeRange: [straight * 1.05, straight * 2],
          defaultShape: straight * 1.2,
          shapeLabel: `${points} 尖角多边形`,
        });
      }
    }
    if (frames.includes('rhombus')) {
      // 菱形只有一个形状参数（锐角），顶点数固定 4、旋转对称阶固定 2。
      // 90° 是退化点（正方形，阶跳到 4），所以上界取 88。
      push({
        id: `${anchorDomain}/rhombus`,
        unitKind: 'rhombus',
        sides: 4,
        rotationalOrder: 2,
        shapeRange: [40, 88],
        defaultShape: 82,
        shapeLabel: '菱形',
      });
    }
    if (frames.includes('prism')) {
      // 棱柱（06-form-space.md §14）。相位不是连续坐标而是**两个解**，
      // 各自算一个结构：φ 落在别处时对映的两个锚点给出两根不同的棱柱，
      // 轨道翻倍，实例数判据会淘汰掉——那不是「这里不好」，是另一个结构。
      const phases = foldPhasesDeg(carrier, anchorDomain, 1);
      for (let sides = minSides; sides <= maxSides; sides++) {
        // 相位周期是 360/n，一个周期里正好两个折叠解，相差 180/n
        const half = 180 / sides;
        const base = phases.length > 0 ? ((phases[0] % half) + half) % half : 0;
        for (const [suffix, phaseDeg] of [['a', base], ['b', base + half]] as const) {
          push({
            id: `${anchorDomain}/prism${sides}${suffix}`,
            unitKind: 'prism',
            sides,
            rotationalOrder: sides,
            // 长细比 h/r。两端都是退化点：→ 0 时两片盖重合（侧杆长度 0），
            // → ∞ 时盖缩成一点。域取实测有解的那一段再各留一截。
            shapeRange: [0.20, 2.60],
            defaultShape: 1.0,
            // 这条轴上有好几个窄峰（实测 aspect 0.41 / 1.10 / 1.66 / 1.90 各一个），
            // 默认的 3 个点必然扫空。反正另外三条坐标都钉死了，预算全给它
            shapeSteps: 48,
            pinned: { phaseDeg, sizeFactor: 1, distanceFactor: 0 },
            loopsPerCopy: 3 * sides,
            halved: true,
            shapeLabel: `${sides} 棱柱`,
          });
        }
      }
    }
  }
  return out;
}

/** 单元标签：形状参数进标签，否则三个尖角比不同的结构在 UI 上长得一模一样 */
function labelOfStructure(structure: FormStructure, coords: FormCoords): string {
  const shape = clampShape(structure, coords.shapeParam);
  if (structure.unitKind === 'regular') return `正${structure.sides}边形纸带框`;
  if (structure.unitKind === 'spiked') {
    return `${structure.sides}尖角多边形纸带框（尖角比 ${(shape ?? 0).toFixed(2)}）`;
  }
  if (structure.unitKind === 'prism') {
    return `${structure.sides}棱柱棱骨架（长细比 ${(shape ?? 0).toFixed(3)}）`;
  }
  return `菱形纸带框（锐角 ${(shape ?? 0).toFixed(1)}°）`;
}

/**
 * 反查：一份文档的某一层落在哪个结构上。
 *
 * 枚举是「造出所有结构」，这是反过来的一步——界面上手调出来的设计要接进
 * 那些以结构为入口的算子（`snapToFusion`）时需要它。
 * 认不出来（形状不是四种形态之一）就返回 null，不硬凑一个。
 */
export function structureOfLayer(
  doc: PaperBallDocument,
  placementIndex: number,
  layerIndex: number,
): FormStructure | null {
  const placement = doc.placements[placementIndex];
  const layer = placement?.layers[layerIndex];
  const unit = doc.units.find((u) => u.id === layer?.unitId);
  if (!placement || !unit) return null;
  if (placement.anchorDomain === 'carrier') return null;

  const path = unit.path;
  // 棱柱：认出来的话，相位落在哪个折叠解上决定了它是 `a` 还是 `b` 那个结构。
  // 认不出相位（用户把它拖到了两个解之间）就返回 null——那确实不是这两个结构中的任何一个。
  if (unit.family === 'skeletal-module') {
    if (path.kind !== 'skeleton-graph') return null;
    const shape = prismShapeOf(path);
    if (!shape) return null;
    return enumerateStructures({
      domains: [placement.anchorDomain],
      kinds: ['prism'],
      minSides: shape.sides,
      maxSides: shape.sides,
      includeUnfolded: true,
      carrierFamily: doc.carrier.family,
    }).find((s) => {
      const pinned = s.pinned.phaseDeg ?? 0;
      const period = s.phasePeriodDeg;
      const diff = (((layer!.phaseDeg - pinned) % period) + period) % period;
      return Math.min(diff, period - diff) < 1e-6;
    }) ?? null;
  }
  if (unit.family !== 'strip-frame') return null;

  const framePath = unit.path;
  const order = frameRotationalOrder(framePath);
  const spike = framePath.kind === 'polygon' ? spikedPolygonParams(framePath) : null;
  const rhombusDeg = framePath.kind === 'polygon' ? rhombusAcuteDeg(framePath) : null;

  const kinds: readonly UnitKind[] = framePath.kind === 'regular-polygon' ? ['regular']
    : spike ? ['spiked']
      : rhombusDeg !== null ? ['rhombus']
        : [];
  if (kinds.length === 0) return null;

  // 走枚举本身而不是就地拼一个：这样结构的每个字段（相容律、相位周期、
  // 形状取值域）都与搜索里用的那份逐字同源，不会两处各写一份
  const sides = spike ? spike.points
    : framePath.kind === 'regular-polygon' ? framePath.sides : 4;
  return enumerateStructures({
    domains: [placement.anchorDomain],
    kinds,
    minSides: Math.min(3, sides),
    maxSides: Math.max(10, sides),
    includeUnfolded: true,
    carrierFamily: doc.carrier.family,
  }).find((s) => s.rotationalOrder === order && s.sides === sides) ?? null;
}

/** 把形状参数夹到结构的取值域里；没有形状参数的结构返回 null */
export function clampShape(structure: FormStructure, value: number | undefined): number | null {
  if (!structure.shapeRange) return null;
  const [lo, hi] = structure.shapeRange;
  return Math.min(hi, Math.max(lo, value ?? structure.defaultShape ?? lo));
}

/**
 * 按结构与形状参数造出单元路径，外接半径固定为给定值。
 * L2 的内循环与 L3 的交付文档走的是同一条，免得两处各写一份缩放换算。
 */
export function framePathFor(
  structure: FormStructure,
  circumradiusMm: number,
  shapeParam: number | null,
): FramePath {
  if (structure.unitKind === 'prism') throw new Error('棱柱不是平面框，请用 prismPath');
  if (structure.unitKind === 'regular') {
    return {
      kind: 'regular-polygon',
      sides: structure.sides,
      edgeLengthMm: 2 * circumradiusMm * Math.sin(Math.PI / structure.sides),
    };
  }
  if (structure.unitKind === 'spiked') {
    // 外接半径就是尖顶半径 Rt。先按边长 1 造一份量出比例再整体缩放，
    // 免得把「Rt 与边长」的闭式在这里重写一遍——那是 stripFrame 的事，
    // 抄一份就多出一个会与它不一致的真相。
    const ratio = shapeParam ?? structure.defaultShape ?? 2;
    const probe = spikedPolygonPath(structure.sides, 1, ratio);
    const probeR = probe.verticesMm.reduce((m, [x, y]) => Math.max(m, Math.hypot(x, y)), 0);
    return spikedPolygonPath(structure.sides, circumradiusMm / probeR, ratio);
  }
  // 菱形：外接半径是长对角线的一半 = 边长 · cos(锐角/2)
  const acute = shapeParam ?? structure.defaultShape ?? 82;
  return rhombusPath(circumradiusMm / Math.cos((acute * Math.PI) / 360), acute);
}

// ---------------------------------------------------------------------------
// L2 连续坐标
// ---------------------------------------------------------------------------

/**
 * 连续坐标，全部相对母体外接半径 R 归一化，因此与球的绝对大小无关。
 * - `sizeFactor` s：单元外接半径 / R；
 * - `distanceFactor` d：单元平面到球心的距离 / R。`d = 锚点半径/R` 就是「贴在锚点上」，
 *   `d = 0` 是「过球心」。文档里存的是 `radialOffsetMm = d·R − 锚点半径`。
 */
export interface FormCoords {
  readonly phaseDeg: number;
  readonly sizeFactor: number;
  readonly distanceFactor: number;
  /**
   * 形态自带的连续形状参数：尖角多边形的尖角比、菱形的锐角（度）。
   * `regular` 没有形状参数，这里恒为 undefined——它的形状被边数完全决定。
   *
   * 它是**第四条连续坐标**而不是结构坐标：尖角比连续变，形状连续变，
   * 旋转对称阶不变（域两端的退化点已经被 `shapeRange` 排除在外）。
   */
  readonly shapeParam?: number;
  /** 同心层堆叠。缺省（或 count = 1）时就是单层，与堆叠出现之前逐字相同。 */
  readonly stack?: StackCoords;
}

/**
 * 一摞同心层（06-form-space.md §12）：同一根锚点轴上叠 `count` 份单元，
 * 层与层之间差一个固定的相位/轴距/缩放步长。
 *
 * 它是**单层结构的装饰**而不是一个新的结构坐标：`count = 1` 时退化回单层，
 * 所以 L1 的结构枚举不变，堆叠由 L2 之后的二级细化（`searchStack`）去搜。
 *
 * 步长以 `(phaseDeg, distanceFactor, 1)` 为中心对称展开——`distanceStep` 因此是
 * 「这摞层的中心」到球心的距离，而不是最内层的。否则调 `count` 会把整摞往外推，
 * 已经调好的 `distanceFactor` 会跟着失效。
 */
export interface StackCoords {
  /** 层数 k ≥ 1 */
  readonly count: number;
  /** 相邻层的相位差（度） */
  readonly phaseStepDeg: number;
  /** 相邻层的轴距差，与 `distanceFactor` 同单位（相对母体外接半径 R） */
  readonly distanceStep: number;
  /** 相邻层的缩放差（层缩放 = 1 + t·scaleStep，t 以中心层为 0） */
  readonly scaleStep: number;
}

/** 一摞层里第 i 层的实际坐标。`t` 以中心层为 0，因此 k 为偶数时取半整数。 */
export function stackLayerCoords(
  coords: FormCoords,
): readonly { readonly phaseDeg: number; readonly distanceFactor: number; readonly scale: number }[] {
  const stack = coords.stack;
  const count = Math.max(1, Math.round(stack?.count ?? 1));
  const out: { phaseDeg: number; distanceFactor: number; scale: number }[] = [];
  for (let i = 0; i < count; i++) {
    const t = i - (count - 1) / 2;
    out.push({
      phaseDeg: coords.phaseDeg + t * (stack?.phaseStepDeg ?? 0),
      distanceFactor: coords.distanceFactor + t * (stack?.distanceStep ?? 0),
      scale: 1 + t * (stack?.scaleStep ?? 0),
    });
  }
  return out;
}

/** 这份坐标要生成几层 */
export function stackCount(coords: FormCoords): number {
  return Math.max(1, Math.round(coords.stack?.count ?? 1));
}

/** 只由中心线得出的量：L2 的全部判据都建立在它上面 */
export interface CenterlineSample {
  readonly instanceCount: number;
  /**
   * 融合之后的刚性分量数（06-form-space.md §13）。没有段重合时它等于 `instanceCount`，
   * 这是绝大多数参数点的情形；FIT 那类点上 20 个实例会并成 5 个分量。
   */
  readonly componentCount: number;
  /** 被合并掉的重合段位数：> 0 就说明这一点落在融合轨迹上 */
  readonly fusedSegmentCount: number;
  readonly edgeLengthMm: number;
  /**
   * 不同**分量**中心线之间的**全局**最小距离（mm）。它是这类结构唯一的可用净空来源，
   * 决定纸带最大宽度与球的最小尺寸（§5.2）。
   *
   * 「分量」而不是「实例」：共用同一根杆的那些实例在实物上是一个刚体，
   * 拿它们互相量间距量到的是 0，而那个 0 不是碰撞、是同一根杆被数了两遍（§13）。
   */
  readonly minGapMm: number;
  /**
   * 全局最近点是否落在两条段的内部。
   *
   * §5.3 最后一条：20 六边形在扫描里最优点的最近距离出现在**拐角**处，
   * 它是「摆放」不是交织。所以这里不是「忽略贴角的接触去看别处」，
   * 而是「最紧的一处必须落在段内部」——否则整个构型作废：
   * 纸带在拐角处贴死，标称间距再大也做不出来。
   */
  readonly minAtInterior: boolean;
  /** minGapMm / 边长：可制作尺度的无量纲指标，越大越好折（§5.2） */
  readonly gapRatio: number;
}

/** 拐角保护带：最近点落在离段端点这么近的地方就不算「杆间距」 */
export const CORNER_GUARD_MM = 1.5;

/** 两段方向余弦超过它就按「平行」处理（见 `contactIsInterior`） */
const PARALLEL_COS = 1 - 1e-6;

/**
 * 这处接触算不算「落在段内部」。
 *
 * 一般情况就是把拐角保护带套在最近点参数上。但**近乎平行的一对段**必须单独处理：
 * 平行时最近点不唯一，`closestPointsBetweenSegments` 的分母退化，
 * 它会返回 `ta = 0`——一个落在端点上的、纯属数值巧合的答案。
 * 于是拐角判据会把这处接触判成「贴角」。
 *
 * 而堆叠出来的一摞平行框**处处**是平行段（相位步长为 0 时逐字平行），
 * 它们之间的接触是整段对整段的平板间隙，恰恰是最正当的一种杆间距。
 * 不区分的话，`stackPhaseStepDeg = 0` 的堆叠会被静默判死，
 * 而理由会显示成一个与事实无关的「贴角」。
 *
 * 所以平行时改判**投影重叠**：两段在公共方向上的重叠区间长过两倍保护带，
 * 就是货真价实的段内接触；只在端头擦一下（重叠为空或极短）才是拐角。
 */
function contactIsInterior(
  a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3, ta: number, tb: number,
): boolean {
  const lenA = distance(a0, a1);
  const lenB = distance(b0, b1);
  if (lenA <= 0 || lenB <= 0) return false;

  const dirA = scale(sub(a1, a0), 1 / lenA);
  const dirB = scale(sub(b1, b0), 1 / lenB);
  if (Math.abs(dot(dirA, dirB)) >= PARALLEL_COS) {
    // b 的两端投影到 a 的参数轴上，与 [0, lenA] 求交
    const s0 = dot(sub(b0, a0), dirA);
    const s1 = dot(sub(b1, a0), dirA);
    const lo = Math.max(0, Math.min(s0, s1));
    const hi = Math.min(lenA, Math.max(s0, s1));
    return hi - lo > 2 * CORNER_GUARD_MM;
  }
  return Math.min(ta, 1 - ta) * lenA > CORNER_GUARD_MM
    && Math.min(tb, 1 - tb) * lenB > CORNER_GUARD_MM;
}

/**
 * 只跑布置、不建网格地取出中心线样本。
 * 这是 L2 的内循环，`buildModel` 的所有其余工作（纸带、V 折、模板）在这里都不做。
 */
export function sampleCenterlines(doc: PaperBallDocument, carrier: Carrier): CenterlineSample {
  const { instances } = buildPlacements(doc, carrier);
  const fusion = fuseInstances(instances);
  const componentOf = (i: UnitInstance): number => fusion.componentOfInstance.get(i.index) ?? -1;
  const loops = instances.map((i) => i.points);
  // 堆叠时各层边长不同（层缩放），取**最长**的一条作为 gapRatio 的基准：
  // 无量纲指标要偏保守，用最短边会把一摞层的可制作性算得比实际好。
  // 单层时所有回路全等，这与旧写法（取 loops[0]）逐字相同。
  let edgeLengthMm = 0;
  for (const loop of loops) {
    if (loop.length > 1) edgeLengthMm = Math.max(edgeLengthMm, distance(loop[0], loop[1]));
  }

  let minGap = Infinity;
  let minAtInterior = false;
  for (let i = 0; i < loops.length; i++) {
    for (let j = i + 1; j < loops.length; j++) {
      // 同一个刚性分量内部不量间距：共用杆之间的 0 是同一根杆被数了两遍，
      // 单元自己的相邻棱在顶点上本来就相接。不融合时这一条永远不触发，
      // 于是遍历顺序与结果与旧实现逐字相同。
      if (componentOf(instances[i]) === componentOf(instances[j])) continue;
      const a = loops[i];
      const b = loops[j];
      for (let p = 0; p < a.length; p++) {
        const a0 = a[p];
        const a1 = a[(p + 1) % a.length];
        for (let q = 0; q < b.length; q++) {
          const b0 = b[q];
          const b1 = b[(q + 1) % b.length];
          const c = closestPointsBetweenSegments(a0, a1, b0, b1);
          if (c.distance >= minGap) continue;
          minGap = c.distance;
          minAtInterior = contactIsInterior(a0, a1, b0, b1, c.ta, c.tb);
        }
      }
    }
  }
  return {
    instanceCount: instances.length,
    componentCount: fusion.components.length,
    fusedSegmentCount: fusion.mergedSegmentCount,
    edgeLengthMm,
    minGapMm: minGap,
    minAtInterior,
    gapRatio: edgeLengthMm > 0 && Number.isFinite(minGap) ? minGap / edgeLengthMm : 0,
  };
}

/** 中心线闭合回路 + 它所属的捆与刚体，供 lk 计算使用 */
export interface CenterlineLoop {
  readonly points: Vec3[];
  /** 见 `bundleKeyOf`：同一族、同一根锚点轴上的一摞同心层共用一个捆标识 */
  readonly bundleKey: string;
  /** 同一个刚性分量（§13）的几条基本回路共用它；它们两两相接，lk 无定义 */
  readonly componentKey: string;
}

/**
 * 捆标识的方向量化步长。取到 1e-4 是因为它只需要分开**不同的锚点轴**
 * （十二面体上最近的两根轴也差得远），而同一摞层之间的浮点差在 1e-15 量级。
 */
const AXIS_STEP = 1e-4;

/**
 * 捆 = 同一族里、同一根锚点轴上的那一摞同心层。
 *
 * 轴直接从实例的纸面法向读：层变换只做「绕锚点法向旋转相位 → 沿它平移 → 等比缩放」
 * （`placement.ts` 的 `layerRigid`），三者都保持这根轴不变，
 * 所以同一摞层的 `planeNormal` 是同一个方向，不需要往 `UnitInstance` 里多记一个字段。
 *
 * **法向的符号必须保留。** 对映的两个锚点（顶点 v 与 −v）共线但方向相反，
 * 它们是两摞各自独立的层，中间隔着整个球。按符号规范化会把它们并成一捆，
 * 于是「一摞与对面那摞互锁」就不再算数——20 摞会缩成 10 捆，
 * 而这个错误恰好不会让任何断言变红，只会让判据悄悄变松。
 * 手性镜像不影响这里：平面框的局部法向是 `[0,0,1]`，`localNormal` 取反的是 y 分量。
 */
function bundleKeyOf(placementId: string, normal: Vec3): string {
  const axis = normal.map((c) => Math.round(c / AXIS_STEP)).join(',');
  return `${placementId}|${axis}`;
}

/**
 * lk 的分量是**融合之后的刚性分量**，回路取它的基本回路基（06-form-space.md §13）。
 *
 * 三种情形：
 * - 单实例闭合回路（所有既有文档）：分量就是实例，回路基就是它自己、点序与环向逐字保留，
 *   结果与旧实现完全相同；
 * - 单实例开口纸带：没有回路，与旧实现一样被跳过；
 * - 多实例分量（骨架单元的一份拷贝，或融合出来的四面体）：回路基有 E − V + 1 条。
 *   这一档是新的——它让 FIT 那种「每条纸带都是开口的」结构第一次能判互锁。
 */
export function centerlineLoops(doc: PaperBallDocument, carrier: Carrier): CenterlineLoop[] {
  const { instances } = buildPlacements(doc, carrier);
  const byIndex = new Map(instances.map((i) => [i.index, i]));
  const out: CenterlineLoop[] = [];
  for (const comp of fuseInstances(instances).components) {
    const members = comp.memberIndices.map((i) => byIndex.get(i)!);
    // 捆：同一族、同一根锚点轴上的一摞同心层。分量内部的回路天然同捆
    // （它们是一个刚体），所以只有「全体成员共用同一根轴」时才退回轴标识——
    // 那正是单实例分量的情形，于是同心层的捆逐字不变。
    const axes = new Set(members.map((m) => bundleKeyOf(m.placementId, m.planeNormal)));
    const bundleKey = axes.size === 1 ? [...axes][0] : `component|${comp.id}`;
    for (const cycle of comp.cycles) {
      out.push({ points: [...cycle], bundleKey, componentKey: comp.id });
    }
  }
  return out;
}

/** `centerlineLoops` 的结果直接喂给 `linkingSpectrum` */
export function linkingOfLoops(loops: readonly CenterlineLoop[]): LinkingSpectrum {
  return linkingSpectrum(
    loops.map((l) => l.points),
    undefined,
    loops.map((l) => l.bundleKey),
    loops.map((l) => l.componentKey),
  );
}

export interface ScanOptions {
  /** 相位采样数，覆盖 [0, 360/p) 一个周期 */
  readonly phaseCount?: number;
  readonly sizeRange?: readonly [number, number];
  readonly sizeSteps?: number;
  readonly distanceRange?: readonly [number, number];
  readonly distanceSteps?: number;
  /** 形状参数（尖角比 / 菱形锐角）的粗扫点数。正多边形没有形状参数，这一档不生效 */
  readonly shapeSteps?: number;
  /**
   * 粗扫后按 gapRatio 降序最多对多少个点算 lk（lk 是全对计算，比间距贵得多）。
   * 这是预算不是名额：排在前面的点被 lk 判为退化时会继续往下找，
   * 而不是就此宣告这个结构无解。
   *
   * **它不能取小。** 按 gapRatio 降序排，排在最前面的恰恰是**最松散**的那些点——
   * 单元小到互相够不着时间距最大，而它们一个都锁不住别人。
   * 实测（默认花球的 s 轴）：`s = 0.5` 的间距比 0.184 是全程最大的，lk 却全是 0。
   * 于是预算会被这一片系统性地吃掉，而真正的解排在后面。
   * 原来的 60 是只有正多边形时定的；加入尖角形态后它把 `vertices/spike3`
   * ——目录里最好折的那个形状——整个判没了（240 就找得到，`formSpace.test.ts` 固化）。
   *
   * 提高预算对**有解**的结构几乎不花钱：找到第一个通过的就停，
   * 60 与 600 实测都是 2.4 s。代价只落在真正无解的结构上。
   */
  readonly linkingBudget?: number;
  /** 坐标下降细化轮数；0 表示只要粗扫结果 */
  readonly refineRounds?: number;
  readonly shouldCancel?: () => boolean;
}

const DEFAULT_SCAN: Required<Omit<ScanOptions, 'shouldCancel'>> = {
  phaseCount: 6,
  // 上界 1.6 而不是 1.15：**交付的菱形预设 s = 1.3207 本来落在域外**，
  // 搜索连自己那份预设都复现不了。手调也很容易走到更大的 s
  // （实测有人在 s = 1.5 上调出了一个像样的形状，而搜索永远不会提它）。
  // 单元外接半径大于母体半径不是反常的事：菱形与大五边形都靠伸到球外去互穿。
  sizeRange: [0.45, 1.6],
  // 10 而不是 8：域从 0.7 宽扩到 1.15 宽，步数跟着抬一点，
  // 免得分辨率被稀释（0.0875 → 0.115 每步，细化再往下磨）
  sizeSteps: 10,
  distanceRange: [0, 1.3],
  distanceSteps: 8,
  // 3 而不是 8：形状参数是第四条轴，粗扫是四重循环，点数按它线性涨。
  // 粗扫只需要落进正确的吸引域，剩下的交给坐标下降去磨。
  shapeSteps: 3,
  linkingBudget: 240,
  refineRounds: 2,
};

export interface CoordsResult {
  readonly coords: FormCoords;
  readonly sample: CenterlineSample;
  readonly linking: LinkingSpectrum;
  /** 粗扫共评估了多少个参数点 */
  readonly evaluated: number;
}

/**
 * 这份坐标应当产生多少个实例。
 *
 * 一摞 k 层里每一层各自折叠成一份完整轨道，所以是 `轨道大小 × k`。
 * 数不上说明某一层在这个坐标上退化了（例如 §4 的过心再折一半），
 * 那就不再是同一个形状——与单层时「实例数不符即淘汰」是同一条判据。
 */
export function expectedInstanceCount(structure: FormStructure, coords: FormCoords): number {
  return structure.instancesPerLayer * stackCount(coords);
}

/**
 * 把被结构钉死的坐标写回去。粗扫与细化的每一个点都过它一遍，
 * 于是「棱柱只搜长细比」不必在两处各写一遍循环条件。
 */
function applyPinned(structure: FormStructure, coords: FormCoords): FormCoords {
  const p = structure.pinned;
  return {
    ...coords,
    phaseDeg: p.phaseDeg ?? coords.phaseDeg,
    sizeFactor: p.sizeFactor ?? coords.sizeFactor,
    distanceFactor: p.distanceFactor ?? coords.distanceFactor,
  };
}

/**
 * 把 L2 的四条判据打包成一个可复用的评估器：`searchCoords`（单层粗扫）与
 * `searchStack`（堆叠二级细化）共用它，判据因此只有一份定义。
 */
function coordsEvaluator(
  base: PaperBallDocument,
  structure: FormStructure,
  carrier: Carrier,
  anchorFilter: readonly number[],
) {
  const docOf = (coords: FormCoords): PaperBallDocument =>
    formDocument(base, structure, coords, base.units[0]?.strip.widthMm ?? 5.5, anchorFilter);
  return {
    docOf,
    /** 判据 1、2：只用中心线，不算 lk */
    sample(coords: FormCoords): CenterlineSample | null {
      const sample = sampleCenterlines(docOf(coords), carrier);
      // 实例数不符：要么轨道没折叠，要么过心相位下又折了一半——都是别的形状
      if (sample.instanceCount !== expectedInstanceCount(structure, coords)) return null;
      if (!Number.isFinite(sample.minGapMm) || sample.minGapMm <= 0) return null;
      // 最紧一处贴在拐角上：纸带在那里贴死，标称间距再大也做不出来
      if (!sample.minAtInterior) return null;
      return sample;
    },
    /** 判据 3、4：中心线不相交，且每条回路都锁进了捆外 */
    linking(coords: FormCoords): LinkingSpectrum | null {
      const spectrum = linkingOfLoops(centerlineLoops(docOf(coords), carrier));
      return spectrum.degenerate || !spectrum.allLinked ? null : spectrum;
    },
  };
}

/**
 * L2：在一个结构里求连续坐标。
 *
 * 判据（§8）：
 * 1. 实例数等于结构预期（折叠了的轨道不能因为退化相位再折一次，否则不是同一个形状）；
 * 2. 最紧一处落在段内部（不是贴角，§5.3 最后一条）；
 * 3. 中心线不相交——由**多投影 lk 一致性**判定，比净空检查便宜；
 * 4. 每条回路至少与一条**捆外**回路 lk ≠ 0（真的互锁，不是套在外面）。
 *
 * 目标函数是 `最小杆间距 / 边长`：它同时决定纸带最大宽度和球的最小尺寸（§5.2）。
 * 返回 `null` 表示这个结构在给定域里没有可行点。
 *
 * 这一层**只搜单层**（k = 1）。堆叠是单层结构的装饰，由 `searchStack` 在
 * 本函数给出的代表点上做二级细化——理由与代价见 `searchStack` 的注释。
 */
export function searchCoords(
  base: PaperBallDocument,
  structure: FormStructure,
  options: ScanOptions = {},
): CoordsResult | null {
  const opt = { ...DEFAULT_SCAN, ...options };
  const carrier = buildCarrier(base.carrier.family, base.carrier.circumradiusMm);

  /**
   * L2 的内循环文档只用**一个**种子锚点。
   * 旋转群在面/顶点/棱锚点上都是传递的，所以一个种子的群轨道就是完整轨道，
   * 实例结果与 `anchorFilter: []` 逐字相同，但 `buildPlacements` 里的
   * 「锚点数 × 群阶」双重循环缩成「1 × 群阶」，粗扫因此快一到两个数量级。
   * L3 用的是完整文档（空 filter），交付的文档不带这个优化。
   */
  const ev = coordsEvaluator(base, structure, carrier, [0]);

  let evaluated = 0;
  const evaluate = (coords: FormCoords): CenterlineSample | null => {
    evaluated += 1;
    return ev.sample(applyPinned(structure, coords));
  };

  // 形状参数是第四条连续坐标（尖角比 / 菱形锐角 / 棱柱长细比）。正多边形没有它，
  // 下面那层循环退化成一次，粗扫点数与形态引入之前逐字相同。
  const shapeSteps = Math.max(1, structure.shapeSteps ?? opt.shapeSteps);
  const shapeValues = structure.shapeRange
    ? Array.from(
      { length: shapeSteps },
      (_, i) => lerp1(structure.shapeRange![0], structure.shapeRange![1], i, shapeSteps),
    )
    : [undefined];

  // 被钉死的坐标只取一个点：循环上界压成 1，粗扫的点数按被钉死的轴数成倍下降。
  // 自由坐标一个不少，所以平面框的粗扫与棱柱出现之前逐字相同。
  const phaseCount = structure.pinned.phaseDeg === undefined ? opt.phaseCount : 1;
  const sizeSteps = structure.pinned.sizeFactor === undefined ? opt.sizeSteps : 1;
  const distanceSteps = structure.pinned.distanceFactor === undefined ? opt.distanceSteps : 1;

  // ---- 粗扫 ----
  const scanned: { coords: FormCoords; sample: CenterlineSample }[] = [];
  for (let pi = 0; pi < phaseCount; pi++) {
    if (options.shouldCancel?.()) return null;
    const phaseDeg = (structure.phasePeriodDeg * pi) / phaseCount;
    for (const shapeParam of shapeValues) {
      for (let si = 0; si < sizeSteps; si++) {
        const sizeFactor = lerp1(opt.sizeRange[0], opt.sizeRange[1], si, sizeSteps);
        for (let di = 0; di < distanceSteps; di++) {
          const distanceFactor = lerp1(opt.distanceRange[0], opt.distanceRange[1], di, distanceSteps);
          const coords = applyPinned(structure, { phaseDeg, sizeFactor, distanceFactor, shapeParam });
          const sample = evaluate(coords);
          if (sample) scanned.push({ coords, sample });
        }
      }
    }
  }
  if (scanned.length === 0) return null;

  // ---- lk 过滤：按 gapRatio 降序逐个算，第一个通过的就是粗扫最优 ----
  scanned.sort((a, b) => b.sample.gapRatio - a.sample.gapRatio);
  let best: CoordsResult | null = null;
  for (const entry of scanned.slice(0, opt.linkingBudget)) {
    if (options.shouldCancel?.()) break;
    // null = 中心线相交，或有回路只是套在外面、不是这个复合体的一员
    const linking = ev.linking(entry.coords);
    if (!linking) continue;
    best = { coords: entry.coords, sample: entry.sample, linking, evaluated };
    break;
  }
  if (!best) return null;

  // ---- 局部细化：坐标下降，每轮把步长减半 ----
  let refined = best;
  let stepPhase = structure.phasePeriodDeg / opt.phaseCount / 2;
  let stepSize = (opt.sizeRange[1] - opt.sizeRange[0]) / opt.sizeSteps / 2;
  let stepDist = (opt.distanceRange[1] - opt.distanceRange[0]) / opt.distanceSteps / 2;
  let stepShape = structure.shapeRange
    ? (structure.shapeRange[1] - structure.shapeRange[0]) / shapeSteps / 2
    : 0;
  for (let round = 0; round < opt.refineRounds; round++) {
    if (options.shouldCancel?.()) break;
    // 被钉死的轴不生成邻居：往那个方向走会被 applyPinned 拉回原点，
    // 于是每轮白花两次评估，还会把一份「坐标写着别处、几何却在原地」的结果存进 refined
    const neighbours: FormCoords[] = [];
    if (structure.pinned.phaseDeg === undefined) {
      neighbours.push(
        { ...refined.coords, phaseDeg: refined.coords.phaseDeg + stepPhase },
        { ...refined.coords, phaseDeg: refined.coords.phaseDeg - stepPhase },
      );
    }
    if (structure.pinned.sizeFactor === undefined) {
      neighbours.push(
        { ...refined.coords, sizeFactor: refined.coords.sizeFactor + stepSize },
        { ...refined.coords, sizeFactor: refined.coords.sizeFactor - stepSize },
      );
    }
    if (structure.pinned.distanceFactor === undefined) {
      neighbours.push(
        { ...refined.coords, distanceFactor: refined.coords.distanceFactor + stepDist },
        { ...refined.coords, distanceFactor: Math.max(0, refined.coords.distanceFactor - stepDist) },
      );
    }
    // 形状参数与其余三条一起细化。夹到域内而不是让它跑出去：域的两端是退化点
    // （尖角比 1 = 正 2k 边形、锐角 90° = 正方形），越过去就换了一个结构，
    // 而实例数判据会把它淘汰掉——看上去像「这个方向走不通」，其实是走到别人家了。
    if (structure.shapeRange) {
      const here = clampShape(structure, refined.coords.shapeParam) ?? 0;
      for (const delta of [stepShape, -stepShape]) {
        neighbours.push({ ...refined.coords, shapeParam: clampShape(structure, here + delta)! });
      }
    }
    for (const coords of neighbours) {
      const sample = evaluate(coords);
      if (!sample || sample.gapRatio <= refined.sample.gapRatio) continue;
      const linking = ev.linking(coords);
      if (!linking) continue;
      refined = { coords, sample, linking, evaluated };
    }
    stepPhase /= 2;
    stepSize /= 2;
    stepDist /= 2;
    stepShape /= 2;
  }
  return { ...refined, evaluated };
}

export interface StackScanOptions {
  /** 相位步长的采样数，覆盖 [0, 360/p / k) */
  readonly phaseStepCount?: number;
  /** 轴距步长的采样范围（相对母体外接半径 R）与采样数 */
  readonly distanceStepRange?: readonly [number, number];
  readonly distanceStepCount?: number;
  /** 缩放步长的采样范围与采样数 */
  readonly scaleStepRange?: readonly [number, number];
  readonly scaleStepCount?: number;
  readonly shouldCancel?: () => boolean;
}

const DEFAULT_STACK_SCAN: Required<Omit<StackScanOptions, 'shouldCancel'>> = {
  phaseStepCount: 4,
  distanceStepRange: [0.02, 0.20],
  distanceStepCount: 5,
  scaleStepRange: [-0.12, 0.12],
  scaleStepCount: 5,
};

/**
 * 堆叠的二级细化：在**一个已经成立的单层代表点**上，搜一摞同心层的
 * `(k, Δφ, Δd, Δs)`（06-form-space.md §12）。
 *
 * **为什么是二级而不是并进 L2 的粗扫。** 粗扫现在是 6×8×8 = 384 个点、
 * 每个结构约 2 秒；把四个堆叠坐标乘进去是 2 到 3 个数量级，整趟搜索会从十几秒
 * 变成几个小时。而堆叠在几何上确实是单层结构的装饰——一摞层共用一根锚点轴，
 * 跨捆的互锁关系由中心层决定，Δ 只在它周围挪动。
 *
 * **代价要说清楚**：这样只能找到「以某个可行单层点为中心的堆叠」，
 * 找不到「单层不可行、但叠起来才成立」的构型。目前没有证据说后者存在，
 * 但也没有证据说不存在——所以返回 `null` 的含义同样是
 * 「在扫过的域里没找到」，不是「这个结构不能堆叠」。
 *
 * **层数 k 是输入而不是被优化的量。** 目标函数是 `最小杆间距 / 边长`，
 * 而往一根轴上再插一层只会**减小**最小间距（新层与旧层之间又多了一对约束，
 * 老的那些一个也没松开）。所以 k 在这个目标下是单调劣化的：
 * 让搜索去优化它，它每次都会退回允许的最小值，永远给不出三层。
 * 层数因此是设计意图——「我要一摞几层」——由调用方给定，
 * 搜索只负责在**给定的 k 上**把 `(Δφ, Δd, Δs)` 摆到最松。
 * `stackCostReport` 把这个代价按 k 列出来，供调用方权衡。
 */
// ---------------------------------------------------------------------------
// 融合点吸附（06-form-space.md §13.8）
// ---------------------------------------------------------------------------

export interface SnapResult {
  readonly coords: FormCoords;
  /** 最接近重合的那一对段还差多少（相对段长） */
  readonly residualRatio: number;
  /** 吸附之后 `fuseInstances` 数出来的刚性分量数 */
  readonly componentCount: number;
  /** 合并掉的重合段位数；0 表示没吸到融合点上 */
  readonly mergedSegmentCount: number;
  readonly evaluated: number;
}

export interface SnapOptions {
  /** 坐标下降的轮数；每轮步长减半 */
  readonly rounds?: number;
  /** 初始步长（相位按周期的比例，s/d 按绝对值） */
  readonly phaseStepDeg?: number;
  readonly sizeStep?: number;
  readonly distanceStep?: number;
  /** 残差比降到它以下就算吸到了 */
  readonly toleranceRatio?: number;
  readonly shouldCancel?: () => boolean;
}

/**
 * 把坐标**往重合方向吸**，找出融合点（§13）。
 *
 * 为什么 `searchCoords` 找不到它：融合点是参数域里的**零测度点**，
 * 而那条搜索的目标函数是 `max gapRatio`——融合点上不同分量的距离恰好是 0，
 * 于是它是目标函数的一个**极小值**，粗扫扫不中，坐标下降还会主动从它身边跑开。
 * 换句话说，那条搜索不是"没找到"，是**朝相反方向走**。
 *
 * 所以这里换一个目标函数：`nearestCoincidence` 的残差比，往 0 走。
 * 它与 `gapRatio` 不是同一个量的正负号——残差要求两端都对上，
 * 所以降它会走到整段重合（融合），不会走到一个内点相交（穿模）。
 *
 * **只能从近处吸。** 这是局部下降，不是全局搜索：起点要已经落在融合点的吸引域里。
 * 调用方通常从 `searchCoords` 的代表点或用户当前的参数出发。
 * 吸不到时返回 `null`，含义是"从这个起点下降不到"，不是"这个结构没有融合点"。
 */
export function snapToFusion(
  base: PaperBallDocument,
  structure: FormStructure,
  start: FormCoords,
  options: SnapOptions = {},
): SnapResult | null {
  const rounds = options.rounds ?? 14;
  const tolerance = options.toleranceRatio ?? 2e-3;
  const carrier = buildCarrier(base.carrier.family, base.carrier.circumradiusMm);

  let evaluated = 0;
  const probe = (coords: FormCoords): number => {
    evaluated += 1;
    const doc = formDocument(base, structure, coords, 5, [0]);
    const { instances } = buildPlacements(doc, carrier);
    // 实例数不对就不是这个结构了（轨道散了 / 层重合），当作无穷差
    if (instances.length !== expectedInstanceCount(structure, coords)) return Infinity;
    return nearestCoincidence(instances).residualRatio;
  };

  let best = start;
  let bestValue = probe(start);
  let stepPhase = options.phaseStepDeg ?? structure.phasePeriodDeg / 12;
  let stepSize = options.sizeStep ?? 0.04;
  let stepDist = options.distanceStep ?? 0.04;

  for (let round = 0; round < rounds && bestValue > tolerance; round++) {
    if (options.shouldCancel?.()) break;
    const neighbours: FormCoords[] = [
      { ...best, phaseDeg: best.phaseDeg + stepPhase },
      { ...best, phaseDeg: best.phaseDeg - stepPhase },
      { ...best, sizeFactor: best.sizeFactor + stepSize },
      { ...best, sizeFactor: best.sizeFactor - stepSize },
      { ...best, distanceFactor: best.distanceFactor + stepDist },
      { ...best, distanceFactor: Math.max(0, best.distanceFactor - stepDist) },
    ];
    let improved = false;
    for (const coords of neighbours) {
      const value = probe(coords);
      if (value < bestValue) { best = coords; bestValue = value; improved = true; }
    }
    // 一轮下来没有任何方向变好才减步长：走得动就别缩，
    // 每轮都缩会让下降在离目标还远的时候把步长耗光
    if (!improved) { stepPhase /= 2; stepSize /= 2; stepDist /= 2; }
  }
  if (!(bestValue <= tolerance)) return null;

  const doc = formDocument(base, structure, best, 5);
  const report = fuseInstances(buildPlacements(doc, carrier).instances);
  return {
    coords: best,
    residualRatio: bestValue,
    componentCount: report.components.length,
    mergedSegmentCount: report.mergedSegmentCount,
    evaluated,
  };
}

export function searchStack(
  base: PaperBallDocument,
  structure: FormStructure,
  center: FormCoords,
  count: number,
  options: StackScanOptions = {},
): CoordsResult | null {
  const opt = { ...DEFAULT_STACK_SCAN, ...options };
  if (count < 2) return null;
  // 堆叠靠逐层错开相位与轴距，而钉死这两条正是棱柱结构成立的条件（§14）：
  // 一摞棱柱里除中间那层外全部离开折叠位，轨道翻倍，实例数判据会逐个淘汰。
  // 与其扫一整趟必然全空的域，不如在这里说清楚它不适用。
  if (structure.pinned.distanceFactor !== undefined || structure.pinned.phaseDeg !== undefined) {
    return null;
  }
  const carrier = buildCarrier(base.carrier.family, base.carrier.circumradiusMm);
  const ev = coordsEvaluator(base, structure, carrier, [0]);

  let evaluated = 0;
  let best: CoordsResult | null = null;
  // 相位步长超过 周期/k 就绕回去了：第 k 层会与第 0 层重合，轨道再折一次，
  // 实例数判据会淘汰它。所以域取到 周期/k 为止，而不是整个周期。
  const phaseSpan = structure.phasePeriodDeg / count;
  for (let pi = 0; pi < opt.phaseStepCount; pi++) {
    if (options.shouldCancel?.()) return best;
    const phaseStepDeg = (phaseSpan * pi) / opt.phaseStepCount;
    for (let di = 0; di < opt.distanceStepCount; di++) {
      const distanceStep = lerp1(
        opt.distanceStepRange[0], opt.distanceStepRange[1], di, opt.distanceStepCount,
      );
      for (let zi = 0; zi < opt.scaleStepCount; zi++) {
        const scaleStep = lerp1(
          opt.scaleStepRange[0], opt.scaleStepRange[1], zi, opt.scaleStepCount,
        );
        const coords: FormCoords = {
          ...center,
          stack: { count, phaseStepDeg, distanceStep, scaleStep },
        };
        evaluated += 1;
        const sample = ev.sample(coords);
        if (!sample) continue;
        if (best && sample.gapRatio <= best.sample.gapRatio) continue;
        const linking = ev.linking(coords);
        if (!linking) continue;
        best = { coords, sample, linking, evaluated };
      }
    }
  }
  return best ? { ...best, evaluated } : null;
}

export interface StackCostRow {
  readonly count: number;
  /** 该层数下最松的一点；`null` 表示扫过的域里没找到 */
  readonly result: CoordsResult | null;
}

/**
 * 把「多叠一层要付多少间距」按 k 列出来。
 *
 * 这是 `searchStack` 的展示层：层数是设计意图，工具的职责是把代价摆出来，
 * 而不是替用户选一个。第 0 行是 k = 1（输入的单层点本身），后面每行都是
 * 在那个中心上搜到的最松堆叠。
 */
export function stackCostReport(
  base: PaperBallDocument,
  structure: FormStructure,
  single: CoordsResult,
  counts: readonly number[] = [2, 3, 4],
  options: StackScanOptions = {},
): StackCostRow[] {
  return [
    { count: 1, result: single },
    ...counts.map((count) => ({
      count,
      result: searchStack(base, structure, single.coords, count, options),
    })),
  ];
}

// ---------------------------------------------------------------------------
// 文档构造
// ---------------------------------------------------------------------------

/** 锚点到球心的距离（faces = 内切半径，vertices = 外接半径，edges = 中棱半径） */
export function anchorRadiusMm(carrier: Carrier, domain: AnchorDomain): number {
  const anchors = anchorsFor(carrier.mesh, domain);
  return anchors.length > 0 ? length(anchors[0].origin) : 0;
}

/**
 * 把 (结构, 连续坐标, 纸带宽) 变成一份完整的 PaperBallDocument。
 *
 * 尺寸放在单元的 `edgeLengthMm` 里而不是 `layer.scale`：模板与 BOM 直接读边长，
 * 把倍数留在层缩放里会让「同一个边长有两种写法」。
 *
 * 只有边长量化（到 0.1 mm）：它是模板与 BOM 直接读的材料尺寸，且没有任何
 * 折叠退化依赖它。相位与径向偏移保持精确，理由见下面 layer 处的注释。
 * L2 与 L3 的每一次评估都经过这个函数，所以指标描述的始终是真正交付的那份几何。
 *
 * 交织模式固定为 `none`（§6：复合体的上下关系是几何给定的，没有自由度）；
 * 「是否存在一致的交替解」由 L3 作为形状的**特征**记录，不当合格线。
 */
export function formDocument(
  base: PaperBallDocument,
  structure: FormStructure,
  rawCoords: FormCoords,
  widthMm: number,
  anchorFilter: readonly number[] = [],
): PaperBallDocument {
  // 钉死的坐标在**造文档这一步**落实，而不是只在搜索的循环里。
  // 否则任何直接调 `formDocument` 的人（标定、测试、外部工具）传一个自由的相位
  // 就会拿到另一个结构——棱柱上的后果是轨道翻倍、实例数从 90 变 180，
  // 而返回的 `coords` 还写着他传进来的那个值。
  const coords = applyPinned(structure, rawCoords);
  const baseUnit = base.units[0];
  if (!baseUnit) throw new Error('形状搜索需要一份单元作为纸带规格的模板');
  if (structure.unitKind !== 'prism' && baseUnit.family !== 'strip-frame') {
    throw new Error(
      '平面框结构需要一份 strip-frame 单元作为模板：一般骨架单元的结构由单元自身决定，'
      + '不在 (锚点域, 形态, 边数) 这条离散枚举里',
    );
  }
  const R = base.carrier.circumradiusMm;
  const carrier = buildCarrier(base.carrier.family, R);
  const anchorR = anchorRadiusMm(carrier, structure.anchorDomain);
  const circumradiusMm = coords.sizeFactor * R;

  const unit: UnitProgram = structure.unitKind === 'prism'
    ? {
      id: 'unit_form',
      family: 'skeletal-module',
      label: labelOfStructure(structure, coords),
      // 棱柱不量化：盖边与侧杆的长度由 (外接半径, 长细比) 一起决定，
      // 单独把某一条圆整到 0.1 mm 会让它不再是一个棱柱，而 §4 的折叠正靠这份对称性。
      path: prismPath(prismShapeFrom(
        structure.sides, circumradiusMm, clampShape(structure, coords.shapeParam) ?? 1,
      )),
      strip: { ...baseUnit.strip, widthMm },
      // 顶点处三条纸带互相压住，折片不短于 1.6 倍纸带宽（与 FIT 预设同一档比例）
      joint: { kind: 'vertex-tab-lock', tabLengthMm: Math.max(8, Math.round(widthMm * 1.6)) },
      ports: [],
    }
    : (() => {
      // 形状按外接半径造，再把**标称边长**量化到 0.1 mm 后整体缩回去。
      // 量化理由与 bounded.ts 一样：文档里不留一串没有意义的小数，而它是模板与 BOM
      // 直接读的材料尺寸。细化步长（毫米量级）远大于量化步长，不会把坐标下降卡在平台上。
      // 一般多边形没有「边长 = f(外接半径)」的闭式，所以走 scaleFrameToEdgeLength 而不是硬算。
      const raw = framePathFor(structure, circumradiusMm, clampShape(structure, coords.shapeParam));
      return {
        ...(baseUnit as StripFrameUnit),
        id: 'unit_form',
        label: labelOfStructure(structure, coords),
        path: scaleFrameToEdgeLength(raw, quantize(nominalEdgeLengthMm(raw), 0.1)),
        strip: { ...baseUnit.strip, widthMm },
      };
    })();
  // 一摞同心层：k = 1 时下面这个数组只有一项，与堆叠出现之前逐字相同
  const layers = stackLayerCoords(coords).map((lc, i) => ({
    id: `layer_${i}`,
    unitId: unit.id,
    // 层缩放是堆叠**唯一**需要用它的地方：一摞层共用同一份单元，
    // 尺寸差只能落在这里。单层时它恒为 1，尺寸仍然只写在 edgeLengthMm 里，
    // 「同一个边长有两种写法」的问题不会出现。
    scale: lc.scale,
    // d 是「单元平面到球心的距离 / R」，文档存的是相对锚点的偏移。
    // 这两个值**不能**量化：§4 的额外折叠（12 个五边形过心并成 6 个）
    // 要求单元平面精确过球心、相位精确落在对称值上。四舍五入 0.1 mm
    // 就会把那个结构悄悄变成另一个结构——显示上的小数点由 UI 去截。
    radialOffsetMm: lc.distanceFactor * R - anchorR,
    phaseDeg: lc.phaseDeg,
    handedness: 'right' as const,
    // 一摞层逐层换色：不然堆叠在视口里是一坨同色的东西，看不出叠了几层
    colorIndex: i,
    colorPerGroup: false,
  }));

  const count = stackCount(coords);
  return {
    ...base,
    id: `${base.id}_${structure.id.replace('/', '_')}${count > 1 ? `_x${count}` : ''}`,
    name: `${structure.label}${count > 1 ? ` ×${count} 层` : ''} · φ${coords.phaseDeg.toFixed(1)}°`,
    createdAt: FIXED_TIMESTAMP,
    updatedAt: FIXED_TIMESTAMP,
    units: [unit],
    placements: [{
      id: 'placement_main',
      label: structure.label,
      colorOffset: 0,
      anchorDomain: structure.anchorDomain,
      symmetry: structure.symmetry,
      anchorFilter: [...anchorFilter],
      layers,
    }],
    weave: { ...base.weave, mode: 'none' },
    provenance: undefined,
  };
}

// ---------------------------------------------------------------------------
// L3 判定与标定
// ---------------------------------------------------------------------------

/** 阻断「这个宽度折得出来」的诊断码。材料下限不在其中——它正是我们要标定的对象。 */
const BLOCKING_CODES = new Set([
  'vfold/outward-infeasible',
  'collision/non-design',
  'closure/twist',
]);

function feasibleAtWidth(
  base: PaperBallDocument,
  structure: FormStructure,
  coords: FormCoords,
  widthMm: number,
): DerivedModel | null {
  const model = buildModel(formDocument(base, structure, coords, widthMm));
  const blocked = model.diagnostics.some(
    (d) => d.severity === 'error' && BLOCKING_CODES.has(d.code),
  );
  return blocked ? null : model;
}

export interface FormMetrics {
  readonly instanceCount: number;
  readonly crossingCount: number;
  readonly edgeLengthMm: number;
  readonly minGapMm: number;
  readonly gapRatio: number;
  /** lk 谱的紧凑写法，例如 `-1:30,0:36` */
  readonly linkingSpectrum: string;
  /** 每个分量被链接的分量数的最小值 */
  readonly minLinkedCount: number;
  /** 二分出来的可行纸带宽上限（mm）；没有可行宽度时为 0 */
  readonly maxStripWidthMm: number;
  /** 边长 / 最大宽：≈8 好折，>20 要么球很大要么纸带很窄（§5.3 读法） */
  readonly edgePerWidth: number;
  /** 纸带宽取材料下限时倒推的最小母体外接半径（mm） */
  readonly minCarrierRadiusMm: number;
  /** 是否存在一致的交替解。这是形状的**特征**，不是合格线（§6）。 */
  readonly alternatingFeasible: boolean;
}

export interface FormCandidate {
  readonly structure: FormStructure;
  readonly coords: FormCoords;
  /** 结构签名：去重用这个，不用参数（§8） */
  readonly signature: string;
  /** 可直接载入编辑器与制作链路的完整文档，纸带宽已取到可行上限的安全折扣 */
  readonly document: PaperBallDocument;
  readonly metrics: FormMetrics;
}

export interface CalibrateOptions {
  /** 二分的宽度上界（mm） */
  readonly maxWidthMm?: number;
  readonly iterations?: number;
  /** 落到文档里的宽度 = w_max × 这个折扣，留一点余量 */
  readonly widthSafetyFactor?: number;
}

/**
 * L3：用现有内核判定与标定，不新增任何几何真相。
 *
 * `w_max` 二分「山脊朝外可行」的最大纸带宽——Hart 说过 snug fit 没有已知闭式方法，
 * 数值求解是正解不是偷懒（§5.2）。`R_min` 由它线性倒推：一切尺寸随 R 线性缩放。
 */
export function calibrateForm(
  base: PaperBallDocument,
  structure: FormStructure,
  coords: FormCoords,
  linking: LinkingSpectrum,
  sample: CenterlineSample,
  options: CalibrateOptions = {},
): FormCandidate | null {
  const maxWidth = options.maxWidthMm ?? 20;
  const iterations = options.iterations ?? 9;
  const safety = options.widthSafetyFactor ?? 0.85;

  // 下界必须自己可行，否则这个形状在任何纸带宽度下都做不出来
  const probeWidth = 0.5;
  if (!feasibleAtWidth(base, structure, coords, probeWidth)) return null;

  let lo = probeWidth;
  let hi = maxWidth;
  for (let i = 0; i < iterations; i++) {
    const mid = (lo + hi) / 2;
    if (feasibleAtWidth(base, structure, coords, mid)) lo = mid;
    else hi = mid;
  }
  const maxStripWidthMm = lo;
  const docWidth = Math.max(base.fabrication.minStripWidthMm, maxStripWidthMm * safety);

  // 指标在**交付宽度**上量，而不是二分过程中的某个中间宽度
  const document = touchDocument(formDocument(base, structure, coords, docWidth));
  const model = buildModel(document);
  // 互锁（lk ≠ 0）说明拓扑上分不开，但纸带之间还可能远得互不相交——
  // 那是「摆放」不是交织（§5.3 第 3 条 / §6）。交叉数为 0 的构型在这里淘汰。
  if (model.metrics.crossingCount === 0) return null;

  // 交替可解性是特征不是合格线：单独构建一次，不影响交付文档的 weave.mode
  const alternatingFeasible = buildModel({
    ...document,
    weave: { ...base.weave, mode: 'alternating' as const },
  }).parity.conflicts.length === 0;

  const edgeLengthMm = sample.edgeLengthMm;
  const metrics: FormMetrics = {
    instanceCount: model.metrics.instanceCount,
    crossingCount: model.metrics.crossingCount,
    edgeLengthMm,
    minGapMm: sample.minGapMm,
    gapRatio: sample.gapRatio,
    linkingSpectrum: formatLinkingSpectrum(linking),
    minLinkedCount: linking.linkedCount.length > 0 ? Math.min(...linking.linkedCount) : 0,
    maxStripWidthMm,
    edgePerWidth: maxStripWidthMm > 0 ? edgeLengthMm / maxStripWidthMm : Infinity,
    minCarrierRadiusMm: maxStripWidthMm > 0
      ? (base.carrier.circumradiusMm * base.fabrication.minStripWidthMm) / maxStripWidthMm
      : Infinity,
    alternatingFeasible,
  };
  return {
    structure,
    coords,
    signature: structureSignature(structure, model, metrics),
    document,
    metrics,
  };
}

/**
 * 结构签名（§8）：`(实例数, 每分量交叉数直方图, lk 谱, 轨道类型, 手性)`。
 * 用它去重，而不是用参数——同一个形状可以由多组参数到达。
 * 镜像对的 lk 谱只差符号，因此会成对保留而不是被合并。
 */
export function structureSignature(
  structure: FormStructure,
  model: DerivedModel,
  metrics: FormMetrics,
): string {
  const perInstance = new Map<number, number>();
  for (const c of model.crossings) {
    perInstance.set(c.a, (perInstance.get(c.a) ?? 0) + 1);
    perInstance.set(c.b, (perInstance.get(c.b) ?? 0) + 1);
  }
  const hist = new Map<number, number>();
  for (let i = 0; i < model.metrics.instanceCount; i++) {
    const k = perInstance.get(i) ?? 0;
    hist.set(k, (hist.get(k) ?? 0) + 1);
  }
  const histText = [...hist.entries()].sort((a, b) => a[0] - b[0]).map(([k, n]) => `${k}x${n}`).join(',');
  return [
    `n=${model.metrics.instanceCount}`,
    `x=${histText}`,
    `lk=${metrics.linkingSpectrum}`,
    `orbit=${structure.anchorDomain}/${structure.folded ? 'folded' : 'full'}`,
    // 形态与旋转对称阶都进签名：3 尖角多边形与正 3 边形都是 `p=3`、阶也都是 3，
    // 不写形态的话它们会被当成同一个结构去重掉
    `kind=${structure.unitKind}`,
    `p=${structure.sides}`,
    `m=${structure.rotationalOrder}`,
  ].join('|');
}

// ---------------------------------------------------------------------------
// 端到端
// ---------------------------------------------------------------------------

export interface FormSearchOptions extends EnumerateOptions, ScanOptions, CalibrateOptions {
  readonly shouldCancel?: () => boolean;
  /** 每处理完一个结构调用一次，供 UI 显示进度 */
  readonly onProgress?: (done: number, total: number, structure: FormStructure) => void;
}

export interface FormRejection {
  readonly structure: FormStructure;
  readonly reason: string;
}

export interface FormSearchResult {
  readonly candidates: readonly FormCandidate[];
  /** 枚举到但没有留下来的结构，附原因。它和候选一样是结果的一部分——
   *  「这个结构做不出来」本身就是形状空间的信息，不该被静默丢掉。 */
  readonly rejected: readonly FormRejection[];
}

/** 处理一个结构：L2 → L3。抽出来是为了让 `searchForms` 能在结构之间让出事件循环。 */
function searchOneStructure(
  base: PaperBallDocument,
  structure: FormStructure,
  options: FormSearchOptions,
  seen: Set<string>,
): FormCandidate | FormRejection {
  // 淘汰理由必须说成「在扫过的域里没找到」而不是「这个结构不存在」（06-form-space.md §5.3）：
  // v0.2 就是因为把一个粗扫最优点的失败写成结构性结论，把 20 六边形整个排除掉了，
  // 而它其实是一个能标定的形状。所以这里把扫过的域一并写进理由。
  const scanned = scanDomainText(structure, options);
  const found = searchCoords(base, structure, options);
  if (!found) return { structure, reason: `在扫过的域里没找到既互锁又不自穿的点（${scanned}）` };
  const candidate = calibrateForm(
    base, structure, found.coords, found.linking, found.sample, options,
  );
  if (!candidate) {
    return {
      structure,
      reason: `代表点（${scanned}）在任何纸带宽度下都折不出来，或纸带之间根本不相交`
        + '（是「摆放」不是交织）；换一个代表点可能仍有解',
    };
  }
  if (seen.has(candidate.signature)) {
    return { structure, reason: `与已有形状同构：${candidate.signature}` };
  }
  seen.add(candidate.signature);
  return candidate;
}

const isCandidate = (x: FormCandidate | FormRejection): x is FormCandidate => 'signature' in x;

/** 淘汰理由里附上扫过的域，读的人才知道这是「没找到」还是「不存在」 */
function scanDomainText(structure: FormStructure, options: ScanOptions): string {
  const o = { ...DEFAULT_SCAN, ...options };
  const p = structure.pinned;
  const parts = [
    p.phaseDeg !== undefined
      ? `φ=${p.phaseDeg.toFixed(2)}°（折叠相位，钉死）`
      : `φ∈[0,${structure.phasePeriodDeg.toFixed(0)})° ×${o.phaseCount}`,
    p.sizeFactor !== undefined
      ? `s=${p.sizeFactor}（纯缩放，钉死）`
      : `s∈[${o.sizeRange[0]},${o.sizeRange[1]}] ×${o.sizeSteps}`,
    p.distanceFactor !== undefined
      ? `d=${p.distanceFactor}（中平面过球心，钉死）`
      : `d∈[${o.distanceRange[0]},${o.distanceRange[1]}] ×${o.distanceSteps}`,
  ];
  if (structure.shapeRange) {
    parts.push(`形状∈[${structure.shapeRange[0]},${structure.shapeRange[1]}]`
      + ` ×${structure.shapeSteps ?? o.shapeSteps}`);
  }
  return parts.join(' · ');
}

/** L1 → L2 → L3 全流程（同步）。结果按「好折程度」（边长/最大宽，越小越好）排序。 */
export function searchForms(
  base: PaperBallDocument,
  options: FormSearchOptions = {},
): FormSearchResult {
  const structures = enumerateStructures(options);
  const candidates: FormCandidate[] = [];
  const rejected: FormRejection[] = [];
  const seen = new Set<string>();

  structures.forEach((structure, i) => {
    if (options.shouldCancel?.()) return;
    const result = searchOneStructure(base, structure, options, seen);
    if (isCandidate(result)) candidates.push(result); else rejected.push(result);
    options.onProgress?.(i + 1, structures.length, structure);
  });
  candidates.sort((a, b) => a.metrics.edgePerWidth - b.metrics.edgePerWidth);
  return { candidates, rejected };
}

/**
 * 逐结构让出事件循环的版本。整趟搜索是十几秒的量级（每个结构约 2 秒），
 * 同步跑会把主线程钉死，进度与取消也就无从谈起。
 * 迁移到 Worker 后这里换成 postMessage，调用方不用改。
 */
export async function searchFormsAsync(
  base: PaperBallDocument,
  options: FormSearchOptions = {},
): Promise<FormSearchResult> {
  const structures = enumerateStructures(options);
  const candidates: FormCandidate[] = [];
  const rejected: FormRejection[] = [];
  const seen = new Set<string>();

  for (const [i, structure] of structures.entries()) {
    if (options.shouldCancel?.()) break;
    // 让出一次：单个结构内部仍是同步的，颗粒度就是一个结构
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    const result = searchOneStructure(base, structure, options, seen);
    if (isCandidate(result)) candidates.push(result); else rejected.push(result);
    options.onProgress?.(i + 1, structures.length, structure);
  }
  candidates.sort((a, b) => a.metrics.edgePerWidth - b.metrics.edgePerWidth);
  return { candidates, rejected };
}

/** 该锚点域下相容的边数，供 UI 直接使用 */
export { compatibleSides };

function lerp1(lo: number, hi: number, i: number, steps: number): number {
  return steps <= 1 ? lo : lo + ((hi - lo) * i) / (steps - 1);
}
