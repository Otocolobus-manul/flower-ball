/**
 * 坐标编辑与合法带（06-form-space.md §2 / §5）。
 *
 * UI 一直在编辑**存储单位**——边长（mm）、径向偏移（mm）、层缩放。但形状空间里
 * 有意义的坐标是 `(φ, s, d)`：`s` 是「单元外接半径 / R」，`d` 是「单元平面到球心 / R」。
 * 两者差一个与母体半径有关的换算，于是同一个形状换个 R 就要重算所有滑块，
 * 而文档里那些经过扫描选出来的参数点（`docs/07-parameter-catalogue.md`）
 * 全是用 `(φ, s, d)` 记的——照着填还得先手算一遍。
 *
 * 更要紧的是第二件事：**拖的时候没有任何东西告诉你有没有拖出合法集**。
 * §5 说得很清楚，参数域里绝大多数点是垃圾，可行集是很薄的一层；
 * 而界面把它呈现成一条连续的滑轨，每一点看上去都一样。
 *
 * 所以这里提供两样东西：
 * 1. `readCoords` / `writeCoords`：把 `(φ, s, d)` 当成一等的编辑单位，mm 变成派生读数；
 * 2. `scanAxis`：沿被拖的那一根轴扫一遍，给出每个采样点合不合法——滑块底下那条带。
 *
 * ### 带里放什么、不放什么
 *
 * 四条**否决**判据：轨道有没有折叠、分量的中心线是不是真的分开、
 * 最紧一处是不是落在段内部、以及**有没有真的互锁**。
 *
 * 最后那条不能省。实测默认花球那条 s 轴：`s = 0.5` 的 `gapRatio` 是全程最大的
 * （0.184，比交付点的 0.075 高一倍多），但它的 lk **全是 0**——12 个五边形只是
 * 各自摆在那里，没有互相锁住。只按间距比画带，会把用户直接指到最差的选择上。
 * lk 大约让扫描贵一倍（48 点 197–581 ms），值这个钱。
 *
 * **不放**「最大纸带宽」：它要二分 V 折截面（`calibrateForm` 干的事），
 * 一个点几十次 `buildModel`。而且全局最小中心线距离与逐处交叉的**有符号**分离量
 * 不是同一个量——拿前者去估纸带宽会把交付点（默认花球，折向余量 +0.50 mm）
 * 算成折不出来。当前点的准确判断由 `buildModel` 给（折向余量、诊断、等级），
 * 界面照着显示就行，不必为了铺满一条带去编估算值。
 */
import { isSkeletonPath, type PaperBallDocument, type UnitProgram } from '../domain/types.ts';
import { buildCarrier, type Carrier } from '../kernel/carriers.ts';
import { anchorsFor, type AnchorDomain } from '../kernel/anchors.ts';
import { buildUnitGeometry, nominalEdgeLengthMm, scaleFrameToEdgeLength } from '../kernel/stripFrame.ts';
import { scaleSkeletonPath } from '../kernel/skeleton.ts';
import { prismShapeOf } from '../kernel/prism.ts';
import { anchorRadiusMm, centerlineLoops, linkingOfLoops, sampleCenterlines } from './formSearch.ts';

/** 三个连续坐标（06-form-space.md §2） */
export interface LayerCoords {
  readonly phaseDeg: number;
  /** 单元外接半径 / R */
  readonly sizeFactor: number;
  /** 单元平面到球心的距离 / R */
  readonly distanceFactor: number;
}

export type CoordAxis = 'phaseDeg' | 'sizeFactor' | 'distanceFactor';

export const COORD_LABEL: Readonly<Record<CoordAxis, string>> = {
  phaseDeg: '相位 φ',
  sizeFactor: '尺寸 s',
  distanceFactor: '轴距 d',
};

function unitOfLayer(doc: PaperBallDocument, placementIndex: number, layerIndex: number) {
  const placement = doc.placements[placementIndex];
  const layer = placement?.layers[layerIndex];
  if (!layer) return null;
  const unit = doc.units.find((u) => u.id === layer.unitId);
  return unit ? { placement, layer, unit } : null;
}

export function readCoords(
  doc: PaperBallDocument,
  placementIndex: number,
  layerIndex: number,
  carrier?: Carrier,
): LayerCoords | null {
  const found = unitOfLayer(doc, placementIndex, layerIndex);
  if (!found) return null;
  const { placement, layer, unit } = found;
  const R = doc.carrier.circumradiusMm;
  const c = carrier ?? buildCarrier(doc.carrier.family, R);
  const anchorR = anchorRadiusMm(c, placement.anchorDomain);
  const geo = buildUnitGeometry(unit);
  return {
    phaseDeg: layer.phaseDeg,
    sizeFactor: (geo.circumradiusMm * layer.scale) / R,
    distanceFactor: (layer.radialOffsetMm + anchorR) / R,
  };
}

/**
 * 把 `(φ, s, d)` 写回文档。
 *
 * `s` 落到哪里取决于这一族有几层：
 * - **单层**：缩放**单元路径**，`layer.scale` 保持 1。这样「边长」这个读数
 *   与文档里存的是同一个数，预设也是这么写的；
 * - **多层**：改 `layer.scale`。一摞同心层共用一份单元，尺寸差只能落在这里
 *   （见 `formSearch.ts` 的 `formDocument`），去改单元路径会把整摞层一起放大。
 *
 * **骨架单元也走这里**（棱柱，06-form-space.md §14）：它的三条坐标含义与平面框
 * 逐字相同，缩放同样是「按外接半径整体等比」，只是缩的是顶点表而不是平面顶点。
 * `carrier` 锚点例外——那里没有相位与径向偏移可言（文档校验要求二者为 0）。
 */
export function writeCoords(
  doc: PaperBallDocument,
  placementIndex: number,
  layerIndex: number,
  coords: LayerCoords,
  carrier?: Carrier,
): PaperBallDocument {
  const found = unitOfLayer(doc, placementIndex, layerIndex);
  if (!found) return doc;
  const { placement, unit } = found;
  if (placement.anchorDomain === 'carrier') return doc;
  const R = doc.carrier.circumradiusMm;
  const c = carrier ?? buildCarrier(doc.carrier.family, R);
  const anchorR = anchorRadiusMm(c, placement.anchorDomain);
  const geo = buildUnitGeometry(unit);
  const targetCircumradius = coords.sizeFactor * R;
  const singleLayer = placement.layers.length === 1;

  // 单层时把尺寸写进单元路径。缩放因子按外接半径算，再换算成标称边长——
  // 一般多边形（菱形、尖角）没有「边长 = f(外接半径)」的闭式，
  // 但按比例缩放对两者都成立，形状与旋转对称阶都不变。
  const factor = geo.circumradiusMm > 0 ? targetCircumradius / geo.circumradiusMm : 1;
  const nextUnit: UnitProgram = singleLayer
    ? {
      ...unit,
      path: isSkeletonPath(unit.path)
        ? scaleSkeletonPath(unit.path, factor)
        : scaleFrameToEdgeLength(unit.path, nominalEdgeLengthMm(unit.path) * factor),
    } as UnitProgram
    : unit;

  return {
    ...doc,
    units: doc.units.map((u) => (u.id === unit.id ? nextUnit : u)),
    placements: doc.placements.map((p, pi) => (pi !== placementIndex ? p : {
      ...p,
      layers: p.layers.map((l, li) => (li !== layerIndex ? l : {
        ...l,
        phaseDeg: coords.phaseDeg,
        radialOffsetMm: coords.distanceFactor * R - anchorR,
        scale: singleLayer ? 1 : (geo.circumradiusMm > 0 ? targetCircumradius / geo.circumradiusMm : l.scale),
      })),
    })),
  };
}

/** 一个采样点的判定。`reason` 为 null 表示四条否决判据都通过 */
export interface LegalitySample {
  readonly value: number;
  readonly reason: LegalityReason | null;
  /** 最小杆间距 / 边长：合法点之间比好坏用它，越大越好折（§5.2） */
  readonly gapRatio: number;
  readonly instanceCount: number;
  /** 每个分量都至少锁住一个捆外分量 */
  readonly allLinked: boolean;
}

export type LegalityReason = 'orbit' | 'touching' | 'corner' | 'unlinked';

export const LEGALITY_LABEL: Readonly<Record<LegalityReason, string>> = {
  orbit: '轨道没折叠：同一个锚点上留下几份互相旋转的副本（形状空间 §3）',
  touching: '中心线贴到一起：相交或整段重合，任何纸带宽度都做不出来',
  corner: '最紧的一处落在拐角上：纸带在拐角贴死，标称间距再大也没用（§5.3）',
  unlinked: '有分量谁也没锁住：这是「摆放」不是交织，取下来就散（§5.1）',
};

/**
 * 判定一个点。四条否决判据，命中第一条就返回——它们不是并列的，
 * 后面几条在前面几条已经失效时算出来的数没有意义。
 *
 * `expectedInstances` 由调用方给出（每族每层一份 × 该族锚点数）：实例数比它多说明
 * 轨道没折叠，比它少说明有实例被去重并掉了（两层重合），两者都不是想要的形状。
 */
export function judge(
  doc: PaperBallDocument,
  carrier: Carrier,
  expectedInstances: number,
  options: { readonly withLinking?: boolean } = {},
): LegalitySample {
  const sample = sampleCenterlines(doc, carrier);
  const base = {
    value: 0,
    gapRatio: sample.gapRatio,
    instanceCount: sample.instanceCount,
    allLinked: false,
  };
  if (sample.instanceCount !== expectedInstances) return { ...base, reason: 'orbit' };
  if (!(sample.gapRatio > 0)) return { ...base, reason: 'touching' };
  if (!sample.minAtInterior) return { ...base, reason: 'corner' };
  if (options.withLinking === false) return { ...base, reason: null, allLinked: true };

  const spectrum = linkingOfLoops(centerlineLoops(doc, carrier));
  // 退化 = 某对回路的中心线相交，lk 无定义。它与「贴到一起」是同一件事，
  // 只是被 lk 这条更灵敏的路子先发现——`minGapMm` 要恰好为 0 才报，
  // 而多投影不一致在中心线擦过时就报了。
  if (spectrum.degenerate) return { ...base, reason: 'touching' };
  return {
    ...base,
    reason: spectrum.allLinked ? null : 'unlinked',
    allLinked: spectrum.allLinked,
  };
}

export interface ScanOptions {
  readonly steps?: number;
  /** 关掉 lk 只留三条便宜判据。默认开——见文件头「带里放什么」那一节 */
  readonly withLinking?: boolean;
  /** 只用一个种子锚点。群在各锚点域上都是传递的，所以轨道与全锚点逐字相同， */
  /** 但去重循环从「锚点数 × 群阶」缩成「1 × 群阶」——实测快 3.6–6.6 倍。 */
  readonly seedOnly?: boolean;
}

/**
 * 沿一根轴扫一遍，返回滑块底下那条带。
 *
 * 逐点返回而不是一次算完：一次 `sampleCenterlines` 在 60 实例的文档上要 14 ms，
 * 48 个点就是 0.7 s，同步跑会让界面卡住。调用方拿这个生成器分片跑、逐步填。
 */
export function* scanAxis(
  doc: PaperBallDocument,
  placementIndex: number,
  layerIndex: number,
  axis: CoordAxis,
  range: readonly [number, number],
  options: ScanOptions = {},
): Generator<LegalitySample> {
  // steps 必须 ≥ 1：0 会让下面的插值算出 0/0 = NaN，
  // 而 NaN 坐标会静默地生成一个退化文档（gapRatio 变 0），看上去像"这里不合法"
  const steps = Math.max(1, Math.round(options.steps ?? 48));
  const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
  const current = readCoords(doc, placementIndex, layerIndex, carrier);
  if (!current) return;

  const expected = expectedInstancesOfDocument(doc, carrier);

  // 单种子：群在各锚点域上都是传递的，一个种子的群轨道就是完整轨道
  const seeded = (options.seedOnly ?? true)
    ? {
      ...doc,
      placements: doc.placements.map((p) => ({ ...p, anchorFilter: [0] })),
    }
    : doc;

  for (let i = 0; i <= steps; i++) {
    const value = range[0] + ((range[1] - range[0]) * i) / steps;
    const probe = writeCoords(seeded, placementIndex, layerIndex, { ...current, [axis]: value }, carrier);
    yield { ...judge(probe, carrier, expected, { withLinking: options.withLinking }), value };
  }
}

function anchorCountOf(carrier: Carrier, domain: AnchorDomain): number {
  return domain === 'carrier' ? 1 : anchorsFor(carrier.mesh, domain).length;
}

/**
 * 这份文档在「结构正确」时应当产生多少条纸带。
 *
 * 平面框是「每族每层一份 × 该族锚点数」——多出来说明轨道没折叠，
 * 少了说明有实例被去重并掉（例如两层重合），两者都不是想要的形状。
 *
 * 棱柱（06-form-space.md §14）差两个因子，而且**两个都必须写进期望值**：
 * 一份拷贝有 3n 条纸带，且中平面过球心时对映的两个锚点给出同一根棱柱、轨道减半。
 * 把减半写进期望值，等于让合法带直接回答「哪些相位能得到 10 根棱柱」——
 * 拖出折叠相位时带会立刻变红并说「轨道没折叠」，那正是用户需要看到的那句话。
 */
export function expectedInstancesOfDocument(doc: PaperBallDocument, carrier: Carrier): number {
  let total = 0;
  for (const placement of doc.placements) {
    const anchors = anchorCountOf(carrier, placement.anchorDomain);
    for (const layer of placement.layers) {
      const unit = doc.units.find((u) => u.id === layer.unitId);
      const prism = unit && unit.path.kind === 'skeleton-graph'
        ? prismShapeOf(unit.path)
        : null;
      total += prism
        ? (anchors / 2) * 3 * prism.sides
        : anchors * (unit ? buildUnitGeometry(unit).loops.length : 1);
    }
  }
  return total;
}
