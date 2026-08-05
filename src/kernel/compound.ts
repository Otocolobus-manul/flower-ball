/**
 * 复合体：一份文档里多条 placement 共存时的跨族判定（06-form-space.md §7 第 1 条）。
 *
 * 「族」就是一条 placement——参考照片里内层是 5 次轴上的多边形框、
 * 外层是 3 次轴上的三角形框，它们各自是一条 placement。同一条 placement 里的
 * 多个 layer 是**同心层**，属于同一族。
 *
 * 为什么必须单独算跨族 lk：交叉检测与净空检查是在**全体实例**上跑的，
 * 于是「外层只是套在外面」与「外层真的穿过内层」在诊断里长得一模一样——
 * 两者都会报出一堆交叉候选和一个正的净空。只有 lk 能把它们分开：
 * 跨族 lk 全为 0 意味着两族在拓扑上可以分开，做出来是两个套在一起的独立结构，
 * 而不是一个复合体。
 *
 * 限制与 linking.ts 一致：`lk ≠ 0` 证明互锁，`lk = 0` 不反证未链接。
 * 因此「跨族未互锁」是 **warning 而不是 error**——它是「多半没锁上」的提示。
 * 开口纸带（骨架单元的棱）上 lk 无定义，这里只统计、不参与判定。
 */
import { linkingNumber, DEFAULT_PROJECTION_DIRECTIONS } from './linking.ts';
import type { UnitInstance } from './placement.ts';
import type { Crossing } from './crossings.ts';
import { length, type Vec3 } from './math.ts';

/** 一条 placement 在复合体里的角色 */
export interface CompoundFamily {
  readonly placementId: string;
  readonly label: string;
  readonly instanceCount: number;
  /** 闭合回路数：只有这些实例上 lk 有定义 */
  readonly closedCount: number;
  /**
   * 族内各实例中心线质心到球心距离的平均值（mm）。
   * 装配顺序按它从内到外——互锁的两族里后做的那族必须以展开状态穿过先做的那族，
   * 从外面把纸带穿进去比从里面掏出来可行得多。
   */
  readonly meanRadiusMm: number;
}

/** 两族之间的关系 */
export interface FamilyLink {
  readonly a: string;
  readonly b: string;
  /** 跨这两族的交叉候选数（纸带层面的接近） */
  readonly crossingCount: number;
  /** 参与 lk 计算的回路对数（两侧都闭合的对） */
  readonly comparedPairs: number;
  /** 其中 lk ≠ 0 的对数 */
  readonly linkedPairs: number;
  /** lk 值 → 对数，按 lk 升序 */
  readonly histogram: readonly (readonly [number, number])[];
  /** 至少一对跨族回路的中心线相交（多投影不一致） */
  readonly degenerate: boolean;
  /** 因含开口纸带而无法判定的对数 */
  readonly undefinedPairs: number;
  /** a 族中至少与 b 族一条回路互锁的实例数 */
  readonly aLinkedInstances: number;
  readonly bLinkedInstances: number;
  /** 参与判定（闭合）的实例数，`aLinkedInstances` 的分母 */
  readonly comparedInstancesA: number;
  readonly comparedInstancesB: number;
}

export interface CompoundReport {
  readonly families: readonly CompoundFamily[];
  /** 每对族一条，按族的出现顺序 */
  readonly links: readonly FamilyLink[];
  /** 至少存在一对互锁的族 */
  readonly anyLinked: boolean;
}

export interface FamilyDescriptor {
  readonly id: string;
  readonly label: string;
}

const centroidRadius = (points: readonly Vec3[]): number => {
  let acc: Vec3 = [0, 0, 0];
  for (const p of points) acc = [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]];
  return length([acc[0] / points.length, acc[1] / points.length, acc[2] / points.length]);
};

/**
 * 逐族对地算 lk。单族文档直接返回空的 links——绝大多数文档是单族的，
 * 而 lk 是全对计算，不该为它们付这份钱（形状搜索每个候选都要 buildModel）。
 */
export function analyzeCompound(
  placements: readonly FamilyDescriptor[],
  instances: readonly UnitInstance[],
  crossings: readonly Crossing[],
  directions: readonly Vec3[] = DEFAULT_PROJECTION_DIRECTIONS,
): CompoundReport {
  const byPlacement = new Map<string, UnitInstance[]>();
  for (const inst of instances) {
    const list = byPlacement.get(inst.placementId);
    if (list) list.push(inst); else byPlacement.set(inst.placementId, [inst]);
  }
  const families: CompoundFamily[] = placements
    .filter((p) => (byPlacement.get(p.id)?.length ?? 0) > 0)
    .map((p) => {
      const list = byPlacement.get(p.id)!;
      return {
        placementId: p.id,
        label: p.label,
        instanceCount: list.length,
        closedCount: list.filter((i) => i.closed).length,
        meanRadiusMm: list.reduce((s, i) => s + centroidRadius(i.points), 0) / list.length,
      };
    });
  if (families.length < 2) return { families, links: [], anyLinked: false };

  const familyOf = new Map<number, string>(instances.map((i) => [i.index, i.placementId]));
  const crossCount = new Map<string, number>();
  for (const c of crossings) {
    const fa = familyOf.get(c.a);
    const fb = familyOf.get(c.b);
    if (fa === undefined || fb === undefined || fa === fb) continue;
    const key = pairKey(fa, fb);
    crossCount.set(key, (crossCount.get(key) ?? 0) + 1);
  }

  const links: FamilyLink[] = [];
  for (let i = 0; i < families.length; i++) {
    for (let j = i + 1; j < families.length; j++) {
      links.push(linkFamilies(
        families[i], families[j],
        byPlacement.get(families[i].placementId)!,
        byPlacement.get(families[j].placementId)!,
        crossCount.get(pairKey(families[i].placementId, families[j].placementId)) ?? 0,
        directions,
      ));
    }
  }
  return { families, links, anyLinked: links.some((l) => l.linkedPairs > 0) };
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function linkFamilies(
  fa: CompoundFamily,
  fb: CompoundFamily,
  as: readonly UnitInstance[],
  bs: readonly UnitInstance[],
  crossingCount: number,
  directions: readonly Vec3[],
): FamilyLink {
  const counts = new Map<number, number>();
  const aLinked = new Set<string>();
  const bLinked = new Set<string>();
  let comparedPairs = 0;
  let linkedPairs = 0;
  let undefinedPairs = 0;
  let degenerate = false;

  for (const a of as) {
    for (const b of bs) {
      if (!a.closed || !b.closed) {
        undefinedPairs += 1;
        continue;
      }
      comparedPairs += 1;
      const { value, degenerate: bad } = linkingNumber(a.points, b.points, directions);
      if (bad || value === null) {
        // 中心线相交：lk 在这对上无定义。继续统计其余对，
        // 因为「哪一对穿模」和「两族到底锁没锁上」是两条独立的信息。
        degenerate = true;
        continue;
      }
      counts.set(value, (counts.get(value) ?? 0) + 1);
      if (value !== 0) {
        linkedPairs += 1;
        aLinked.add(a.id);
        bLinked.add(b.id);
      }
    }
  }
  return {
    a: fa.placementId,
    b: fb.placementId,
    crossingCount,
    comparedPairs,
    linkedPairs,
    histogram: [...counts.entries()].sort((x, y) => x[0] - y[0]),
    degenerate,
    undefinedPairs,
    aLinkedInstances: aLinked.size,
    bLinkedInstances: bLinked.size,
    comparedInstancesA: as.filter((i) => i.closed).length,
    comparedInstancesB: bs.filter((i) => i.closed).length,
  };
}

/** 装配顺序：从内到外。互锁的两族里，后做的那族必须以展开状态穿过先做的那族。 */
export function familyAssemblyOrder(report: CompoundReport): readonly CompoundFamily[] {
  return [...report.families].sort(
    (a, b) => a.meanRadiusMm - b.meanRadiusMm
      || (a.placementId < b.placementId ? -1 : a.placementId > b.placementId ? 1 : 0),
  );
}

/** 紧凑写法，供诊断与签名使用，例如 `-1:24,0:216` */
export function formatFamilyHistogram(link: FamilyLink): string {
  if (link.histogram.length === 0) return link.degenerate ? 'degenerate' : '—';
  return link.histogram.map(([lk, n]) => `${lk}:${n}`).join(',');
}
