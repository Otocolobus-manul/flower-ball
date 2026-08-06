/**
 * 分量融合（06-form-space.md §13）。
 *
 * 判据一直把**实例**当成结构的分量：`sampleCenterlines` 比的是「不同实例之间」的
 * 最小距离，`linkingSpectrum` 比的是「不同实例之间」的 lk。这个假设在参数域的
 * 绝大多数点上是对的，但在一类特殊点上会给出完全错误的结论——
 * 两条不同实例的中心线**整段重合**的地方。
 *
 * 那里发生的不是碰撞，是**融合**：两条纸带重合意味着实物上只有一条，
 * 于是原本独立的若干实例被共用的杆件绑成了一个刚体。
 * 五个互穿四面体就是这样一个点：`vertices/p3` 族在
 * `(φ ≈ 82.24°, s = 2√2/3, d = 1/3)` 上，20 个三角形的 60 条边两两重合成 30 根杆，
 * 20 个平面框因此变成 5 个四面体骨架（`fusion.test.ts` 固化）。
 * 按老口径去量，这一点上「不同分量的最小距离」是 0、lk 谱退化，
 * 于是**内核会把 FIT 判成一团自穿的乱麻**——而它是这类花球里最经典的一个。
 *
 * 所以分量不是实例，分量是：
 *
 * 1. **单元自带的多回路**：同一份拷贝的所有纸带（`groupIndex` 相同）本来就是一个刚体，
 *    四面体骨架的 6 条棱是一个单元，不是 6 个分量。这一档是先验的，不用检测。
 * 2. **段重合并出来的**：不同实例共用同一根杆，于是被绑在一起。这一档要检测。
 *
 * ### 与「中心线相交」的区别
 *
 * 两者都表现为「距离 0」，但它们是相反的两件事，必须分开：
 * - **相交**：两条中心线在一个点上穿过（五个互穿立方体的棱）。这是死局，
 *   任何纸带宽度都让不开，由 `collision/centerlines-intersect` 判死。
 * - **重合**：两条中心线在整段上叠合。这不是死局，它说明这两条纸带是同一条，
 *   文档该写成一个更大的单元。判据要在融合之后的分量上重算。
 *
 * 区分靠的就是「整段」二字：重合要求两个端点都对上，相交只有一个内点。
 *
 * ### 容差
 *
 * 融合是参数域里的一个**零测度点**，检测必然要给容差。默认取最短段长的 0.2%：
 * 上限来自实测——融合点附近真实可用的杆间距在 0.8 mm 以上（边长 78 mm 时约 1%），
 * 下限来自 `formDocument` 对 `edgeLengthMm` 的 0.1 mm 量化留下的几十微米残差。
 * 两边各有约 4 倍余量。`maxResidualMm` 一并报出来，调用方可以自己区分
 * 「精确融合」与「差一点」——后者是**可修复**的：把坐标吸附到融合点上即可。
 */
import type { UnitInstance } from './placement.ts';
import { distance, type Vec3 } from './math.ts';

/** 默认融合容差 = 最短段长 × 该比例 */
export const DEFAULT_FUSION_TOLERANCE_RATIO = 0.002;

export interface FusedComponent {
  readonly id: string;
  /** 成员实例的 `UnitInstance.index` */
  readonly memberIndices: readonly number[];
  readonly memberIds: readonly string[];
  /** 去重后的顶点（世界坐标） */
  readonly vertices: readonly Vec3[];
  /** 去重后的段，写成顶点下标对（小的在前） */
  readonly segments: readonly (readonly [number, number])[];
  /**
   * 独立回路基（每条是闭合折线，首点不重复），rank = E − V + 1。
   *
   * lk 在同调类上是线性的，所以「A 与 B 是否互锁」只需要看两边回路基的两两 lk：
   * 基上全为 0 则分量内任何回路对都是 0。单实例闭合回路的基就是它自己
   * （逐字保留原来的点序与环向，否则 lk 谱会整体变号）。
   */
  readonly cycles: readonly (readonly Vec3[])[];
  /** 该分量里被合并掉的重合段位数（0 表示没有靠重合并进来的东西） */
  readonly mergedSegmentCount: number;
  /** true 表示这个分量是**检测出来**的，不是单元自带的多回路 */
  readonly fusedByCoincidence: boolean;
}

export interface FusionReport {
  readonly components: readonly FusedComponent[];
  /** 全局被合并掉的段位数 = 段位总数 − 去重后段数 */
  readonly mergedSegmentCount: number;
  /** 实际合并掉的那些段里，端点对齐的最大偏差（mm）。没有合并时为 0 */
  readonly maxResidualMm: number;
  readonly toleranceMm: number;
  /** 至少有一处段重合 */
  readonly anyFusion: boolean;
  /** 实例下标 → 分量在 `components` 里的位置 */
  readonly componentOfInstance: ReadonlyMap<number, number>;
}

/** 同一份拷贝的所有纸带先验地属于一个刚体（骨架单元的 6 条棱） */
const copyKeyOf = (i: UnitInstance): string => `${i.placementId}|${i.layerId}|${i.groupIndex}`;

class UnionFind {
  private readonly parent: number[];

  constructor(n: number) { this.parent = Array.from({ length: n }, (_, i) => i); }

  find(x: number): number {
    let r = x;
    while (this.parent[r] !== r) r = this.parent[r];
    while (this.parent[x] !== r) { const next = this.parent[x]; this.parent[x] = r; x = next; }
    return r;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

export interface FusionOptions {
  /** 直接给定容差（mm）；不给则按 `DEFAULT_FUSION_TOLERANCE_RATIO × 最短段长` 取 */
  readonly toleranceMm?: number;
}

/**
 * 把实例聚成刚性分量。没有任何段重合时，每个实例（或每份拷贝）各自成一个分量，
 * 结果与「分量就是实例」的老口径逐字相同——这是所有既有文档的情形。
 */
export function fuseInstances(
  instances: readonly UnitInstance[],
  options: FusionOptions = {},
): FusionReport {
  const empty: FusionReport = {
    components: [], mergedSegmentCount: 0, maxResidualMm: 0,
    toleranceMm: options.toleranceMm ?? 0, anyFusion: false,
    componentOfInstance: new Map(),
  };
  if (instances.length === 0) return empty;

  // ---- 容差 ----
  let shortest = Infinity;
  for (const inst of instances) {
    for (const [a, b] of segmentsOf(inst)) shortest = Math.min(shortest, distance(a, b));
  }
  if (!Number.isFinite(shortest) || shortest <= 0) return empty;
  const tolerance = options.toleranceMm ?? shortest * DEFAULT_FUSION_TOLERANCE_RATIO;

  // ---- 顶点聚类 ----
  // 分量数是几十、每条回路几个点，直接 O(n²) 聚类；不引入空间索引。
  const vertices: Vec3[] = [];
  const vertexIndex = (p: Vec3): number => {
    for (let i = 0; i < vertices.length; i++) if (distance(p, vertices[i]) <= tolerance) return i;
    vertices.push(p);
    return vertices.length - 1;
  };

  // ---- 段去重 ----
  interface SegmentRecord {
    readonly a: number;
    readonly b: number;
    readonly owners: number[];
    /** 后来并进来的段与首次登记的那条之间，端点的最大偏差 */
    residualMm: number;
  }
  const segments = new Map<string, SegmentRecord>();
  const endpointsOf = new Map<string, [Vec3, Vec3]>();
  let slots = 0;
  let maxResidualMm = 0;

  instances.forEach((inst, idx) => {
    for (const [p, q] of segmentsOf(inst)) {
      const ia = vertexIndex(p);
      const ib = vertexIndex(q);
      if (ia === ib) continue; // 退化段：两端聚到同一个顶点上
      const key = ia < ib ? `${ia}|${ib}` : `${ib}|${ia}`;
      slots += 1;
      const existing = segments.get(key);
      if (existing) {
        const [ea, eb] = endpointsOf.get(key)!;
        // 两种端点对应关系取小的那个：段是无向的
        const residual = Math.min(
          Math.max(distance(p, ea), distance(q, eb)),
          Math.max(distance(p, eb), distance(q, ea)),
        );
        existing.residualMm = Math.max(existing.residualMm, residual);
        maxResidualMm = Math.max(maxResidualMm, residual);
        if (!existing.owners.includes(idx)) existing.owners.push(idx);
      } else {
        segments.set(key, {
          a: Math.min(ia, ib), b: Math.max(ia, ib), owners: [idx], residualMm: 0,
        });
        endpointsOf.set(key, [p, q]);
      }
    }
  });

  // ---- 并查集：先验的拷贝分组 + 检测出的段重合 ----
  const uf = new UnionFind(instances.length);
  const firstOfCopy = new Map<string, number>();
  instances.forEach((inst, idx) => {
    const key = copyKeyOf(inst);
    const first = firstOfCopy.get(key);
    if (first === undefined) firstOfCopy.set(key, idx);
    else uf.union(first, idx);
  });
  // 记成员而不是记根：`union` 之后根还会继续往小的方向走，
  // 把当时的根存下来，再被并一次就对不上了——而这个错误只会让
  // `fusedByCoincidence` 悄悄变成 false，不会让任何东西报错。
  const fusedMembers = new Set<number>();
  for (const seg of segments.values()) {
    for (let k = 1; k < seg.owners.length; k++) {
      // 同一份拷贝内部的重合不算「融合出新结构」，它只是单元自己画重了
      if (uf.find(seg.owners[0]) !== uf.find(seg.owners[k])) {
        uf.union(seg.owners[0], seg.owners[k]);
        fusedMembers.add(seg.owners[0]);
        fusedMembers.add(seg.owners[k]);
      }
    }
  }

  // ---- 组装分量 ----
  const byRoot = new Map<number, number[]>();
  instances.forEach((_, idx) => {
    const r = uf.find(idx);
    const list = byRoot.get(r);
    if (list) list.push(idx); else byRoot.set(r, [idx]);
  });

  const roots = [...byRoot.keys()].sort((a, b) => a - b);
  const componentOfInstance = new Map<number, number>();
  const components: FusedComponent[] = roots.map((root, ci) => {
    const members = byRoot.get(root)!;
    for (const m of members) componentOfInstance.set(instances[m].index, ci);
    const memberSet = new Set(members);
    const own = [...segments.values()].filter((s) => s.owners.some((o) => memberSet.has(o)));
    const merged = own.reduce((n, s) => n + s.owners.filter((o) => memberSet.has(o)).length - 1, 0);
    const localVertexIds = [...new Set(own.flatMap((s) => [s.a, s.b]))].sort((a, b) => a - b);
    const remap = new Map(localVertexIds.map((v, i) => [v, i]));
    const localSegments = own.map<[number, number]>((s) => [remap.get(s.a)!, remap.get(s.b)!]);
    const localVertices = localVertexIds.map((v) => vertices[v]);

    // 单实例闭合回路：逐字保留原来的点序，lk 谱的符号因此不变
    const single = members.length === 1 ? instances[members[0]] : null;
    const cycles = single
      ? (single.closed ? [[...single.points]] : [])
      : cycleBasis(localVertices, localSegments);

    return {
      id: `comp_${String(ci).padStart(3, '0')}`,
      memberIndices: members.map((m) => instances[m].index),
      memberIds: members.map((m) => instances[m].id),
      vertices: localVertices,
      segments: localSegments,
      cycles,
      mergedSegmentCount: merged,
      fusedByCoincidence: members.some((m) => fusedMembers.has(m)),
    };
  });

  return {
    components,
    mergedSegmentCount: slots - segments.size,
    maxResidualMm,
    toleranceMm: tolerance,
    anyFusion: slots > segments.size,
    componentOfInstance,
  };
}

/** 实例中心线的各段；闭合时补上收尾那一段 */
function* segmentsOf(inst: UnitInstance): Generator<[Vec3, Vec3]> {
  const pts = inst.points;
  const last = inst.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < last; i++) yield [pts[i], pts[(i + 1) % pts.length]];
}

/**
 * 图的基本回路基：取一棵生成森林，每条非树边配一条基本回路
 * （两端沿树走到最近公共祖先）。回路数 = E − V + 连通分支数。
 *
 * 用基本回路而不是「所有回路」：lk 在同调上线性，基上的 lk 全为 0
 * 就意味着这两个分量之间任何回路对的 lk 都是 0，多算是浪费。
 */
export function cycleBasis(
  vertices: readonly Vec3[],
  segments: readonly (readonly [number, number])[],
): Vec3[][] {
  const adjacency: { to: number; edge: number }[][] = vertices.map(() => []);
  segments.forEach(([a, b], e) => {
    adjacency[a].push({ to: b, edge: e });
    adjacency[b].push({ to: a, edge: e });
  });

  const parent = new Array<number>(vertices.length).fill(-1);
  const parentEdge = new Array<number>(vertices.length).fill(-1);
  const depth = new Array<number>(vertices.length).fill(-1);
  const treeEdge = new Set<number>();

  for (let start = 0; start < vertices.length; start++) {
    if (depth[start] >= 0) continue;
    depth[start] = 0;
    const stack = [start];
    while (stack.length > 0) {
      const v = stack.pop()!;
      for (const { to, edge } of adjacency[v]) {
        if (depth[to] >= 0) continue;
        depth[to] = depth[v] + 1;
        parent[to] = v;
        parentEdge[to] = edge;
        treeEdge.add(edge);
        stack.push(to);
      }
    }
  }

  const cycles: Vec3[][] = [];
  segments.forEach(([a, b], e) => {
    if (treeEdge.has(e)) return;
    // a 与 b 各自沿树上溯到最近公共祖先
    let u = a;
    let w = b;
    const up: number[] = [u];
    const down: number[] = [w];
    while (depth[u] > depth[w]) { u = parent[u]; up.push(u); }
    while (depth[w] > depth[u]) { w = parent[w]; down.push(w); }
    while (u !== w) {
      u = parent[u]; up.push(u);
      w = parent[w]; down.push(w);
    }
    // up 已经到达 LCA，down 去掉重复的 LCA 后倒序接上
    const ring = [...up, ...down.slice(0, -1).reverse()];
    cycles.push(ring.map((i) => vertices[i]));
  });
  return cycles;
}

/** 分量的顶点度数分布，供「这个分量是不是某个已知骨架」的校验使用 */
export function componentDegrees(component: FusedComponent): number[] {
  const degrees = new Array<number>(component.vertices.length).fill(0);
  for (const [a, b] of component.segments) { degrees[a] += 1; degrees[b] += 1; }
  return degrees;
}

/** 分量里各段的长度，升序 */
export function componentEdgeLengths(component: FusedComponent): number[] {
  return component.segments
    .map(([a, b]) => distance(component.vertices[a], component.vertices[b]))
    .sort((x, y) => x - y);
}
