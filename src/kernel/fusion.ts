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
import { buildPlacements, type UnitInstance } from './placement.ts';
import { buildCarrier } from './carriers.ts';
import { symmetryGroupFor } from './symmetry.ts';
import { distance, mat3Apply, type Mat3, type Vec3 } from './math.ts';
import type {
  PaperBallDocument, Point3Mm, SkeletalModuleUnit, SkeletonGraphPath,
} from '../domain/types.ts';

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

/**
 * 离「整段重合」还差多远——融合点的**目标函数**（06-form-space.md §13.8）。
 *
 * `fuseInstances` 只在段已经重合（落在容差内）时才报残差，所以它没法用来
 * **找**融合点：域里绝大多数地方一处重合都没有，它一律返回 0 处合并、残差 0。
 * 这里量的是相反的东西：不同刚体之间**最接近重合**的那一对段还差多少。
 *
 * 残差取「两端各自对上的最大偏差」，两种配对方式里取小的——段是无向的。
 * 用**两端都要对上**而不是最小距离，正是「重合」与「相交」的分界（§13.3）：
 * 相交只有一个内点对上，两端差得远，残差因此很大；只有整段叠合才趋于 0。
 * 所以把它降到 0 会走到融合点，不会走到穿模点。
 *
 * 无量纲化用段长：搜索要在不同尺寸的结构之间可比。
 *
 * ### 跳过谁，用**先验**的拷贝分组，不能用检测出来的融合分量
 *
 * 拿 `fuseInstances` 的分量去跳，目标函数会在**目标处自毁**：走到融合点时
 * 那些段刚好被合并进同一个分量，于是被跳过，函数转而报「下一近的那一对」——
 * 一个大得多的数。实测这会在精确 FIT 点上从 5e-4 跳到 0.437，
 * 景观在最低点长出一根尖刺，下降永远够不到底。
 *
 * 所以只跳同一份**拷贝**（`copyKeyOf`，骨架单元自带的多回路）：
 * 那一档是先验的，不随坐标变，函数因此在整个域上连续。
 */
export interface CoincidenceProbe {
  readonly residualMm: number;
  readonly segmentLengthMm: number;
  /** `residualMm / segmentLengthMm`：0 就是精确融合 */
  readonly residualRatio: number;
}

export function nearestCoincidence(instances: readonly UnitInstance[]): CoincidenceProbe {
  let best = Infinity;
  let bestLength = 0;
  for (let i = 0; i < instances.length; i++) {
    for (let j = i + 1; j < instances.length; j++) {
      if (copyKeyOf(instances[i]) === copyKeyOf(instances[j])) continue;
      for (const [a0, a1] of segmentsOf(instances[i])) {
        for (const [b0, b1] of segmentsOf(instances[j])) {
          const residual = Math.min(
            Math.max(distance(a0, b0), distance(a1, b1)),
            Math.max(distance(a0, b1), distance(a1, b0)),
          );
          if (residual < best) {
            best = residual;
            bestLength = Math.max(distance(a0, a1), distance(b0, b1));
          }
        }
      }
    }
  }
  if (!Number.isFinite(best) || bestLength <= 0) {
    return { residualMm: Infinity, segmentLengthMm: 0, residualRatio: Infinity };
  }
  return { residualMm: best, segmentLengthMm: bestLength, residualRatio: best / bestLength };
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

// ---------------------------------------------------------------------------
// 写回：把融合结果变成一份**不再画重**的文档（06-form-space.md §13.7 第 1 条）
// ---------------------------------------------------------------------------

/**
 * 融合只检测出「这些实例其实是一个刚体」，文档本身还是老样子：
 * 每根共用杆各生成一条纸带，BOM 与模板因此翻倍，`collision/non-design` 照报。
 * 要闭环就得把分量写回成一个**多回路单元**，共用杆只画一次。
 *
 * ### 为什么要自证而不是假设
 *
 * 写回依赖一个几何事实：**若干分量在对称群下构成一条轨道**，于是取其中一个当单元、
 * 用 `carrier` 锚点让群把它复制回去就够了。这个事实对 FIT 成立，但不是所有融合结果
 * 都成立——分量形状不同、或者它们分属几条轨道时，「取第一个复制一圈」会得到一个
 * **不一样的形状**，而且看上去很像对的。
 *
 * 所以这里不假设，而是**建完再验**：把写回后的文档跑一遍布置，
 * 逐段比对它与原文档的杆件集合。对不上就返回错误，不返回一份可疑的文档。
 */
export interface FusionRewrite {
  readonly doc: PaperBallDocument;
  /** 写回后的刚性分量数（= 群轨道的大小） */
  readonly componentCount: number;
  /** 写回后的纸带条数 */
  readonly stripCount: number;
  /** 消掉的重复纸带条数 */
  readonly droppedStripCount: number;
  /** 验证时杆件端点的最大偏差（mm） */
  readonly maxDeviationMm: number;
  /** 分量的稳定子阶：轨道大小 = 群阶 / 它。四面体在十二面体群下是 12 → 5 份 */
  readonly stabilizerOrder: number;
  /** 对称化把顶点挪动的最大距离（mm）：检测结果与精确对称结构之间的差 */
  readonly symmetrizeShiftMm: number;
}

export interface FusionRewriteFailure {
  readonly error: string;
}

/** 端头折片长度：约 1.5 倍纸带宽，与 `joints.ts` 的下限（1.2 倍）留出余量 */
const TAB_LENGTH_RATIO = 1.5;

export function rewriteFusedDocument(
  doc: PaperBallDocument,
  instances: readonly UnitInstance[],
  options: FusionOptions = {},
): FusionRewrite | FusionRewriteFailure {
  const report = fuseInstances(instances, options);
  if (!report.anyFusion) {
    return { error: '没有检测到整段重合，这份文档不需要写回' };
  }
  const fused = report.components.filter((c) => c.fusedByCoincidence);
  if (fused.length === 0) return { error: '所有分量都是单元自带的多回路，没有可合并的共用杆' };

  // 融合必须落在同一族里：跨族的共用杆意味着两族其实是一族，
  // 那是「这份文档的族划分错了」，不是写回能解决的问题
  const placementIds = new Set<string>();
  const byIndex = new Map<number, UnitInstance>(instances.map((i) => [i.index, i]));
  for (const comp of fused) {
    for (const idx of comp.memberIndices) placementIds.add(byIndex.get(idx)!.placementId);
  }
  if (placementIds.size !== 1) {
    return { error: `共用杆跨了 ${placementIds.size} 个族：这说明族划分本身有问题，写回解决不了` };
  }
  const placementId = [...placementIds][0];
  const placement = doc.placements.find((p) => p.id === placementId);
  if (!placement) return { error: `找不到族 ${placementId}` };

  // 所有分量必须是同一个形状，否则一个单元代表不了它们
  const shapeOf = (c: FusedComponent): string => [
    c.vertices.length,
    c.segments.length,
    componentDegrees(c).sort((a, b) => a - b).join(','),
    componentEdgeLengths(c).map((x) => x.toFixed(2)).join(','),
  ].join('|');
  const shapes = new Set(report.components.map(shapeOf));
  if (shapes.size !== 1) {
    return { error: `${shapes.size} 种不同形状的分量共存，没有单一单元能代表它们` };
  }

  const sourceUnit = doc.units.find((u) => u.id === placement.layers[0]?.unitId) ?? doc.units[0];
  if (!sourceUnit) return { error: '文档里没有单元' };

  const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
  const model = report.components[0];

  // ---- 对称化：必须，不是修饰 ----
  //
  // 融合出来的顶点是**聚类近似**：取的是第一次登记的那条段的端点，
  // 与理想位置差着容差量级（实测几十微米）。而 `buildPlacements` 的轨道去重
  // 用的是 1e-3 mm 的点集签名，于是稳定子里那 12 个本该把分量映回自身的群元素
  // 各给出一份**略微不同**的点集，一份都并不掉——轨道从 5 份炸成 60 份。
  //
  // 所以先把分量吸附到对称上：找出稳定子 H（把分量映回自身的那些群元素），
  // 再在 H 上求平均。平均之后分量精确 H-不变，轨道自然折叠成 |G|/|H| 份。
  // 顺带这一步还**证明**了稳定子存在——H 平凡时轨道本来就该是满的，
  // 下面的实例数检查会如实拒绝。
  const symmetrized = symmetrizeComponent(
    model.vertices, symmetryGroupFor(carrier, placement.symmetry).elements, report.toleranceMm * 4,
  );
  const path: SkeletonGraphPath = {
    kind: 'skeleton-graph',
    verticesMm: symmetrized.vertices.map<Point3Mm>((v) => [v[0], v[1], v[2]]),
    edges: model.segments.map<readonly [number, number]>(([a, b]) => [a, b]),
  };
  const unit: SkeletalModuleUnit = {
    id: 'unit_fused',
    family: 'skeletal-module',
    label: `融合骨架（${model.vertices.length} 顶点 / ${model.segments.length} 棱）`,
    path,
    strip: sourceUnit.strip,
    joint: {
      kind: 'vertex-tab-lock',
      tabLengthMm: Math.round(sourceUnit.strip.widthMm * TAB_LENGTH_RATIO * 2) / 2,
    },
    ports: [],
  };

  const rewritten: PaperBallDocument = {
    ...doc,
    units: [unit],
    placements: [{
      id: 'placement_fused',
      label: '融合骨架',
      anchorDomain: 'carrier',
      symmetry: placement.symmetry,
      anchorFilter: [],
      colorOffset: 0,
      layers: [{
        id: 'layer_0',
        unitId: unit.id,
        scale: 1,
        // carrier 锚点下这两项必须为 0（单元已经按母体坐标系画好）
        radialOffsetMm: 0,
        phaseDeg: 0,
        handedness: 'right',
        colorIndex: 0,
        // 经典配色：每份拷贝一色，于是「5 个四面体各一色」是默认结果
        colorPerGroup: true,
      }],
    }],
    weave: {
      ...doc.weave,
      // 融合出来的复合体上下关系由几何本身给定，没有自由度：
      // 强行交替无解（见 build.ts 的 structure/components-fused 提示）
      mode: 'none',
    },
  };

  // ---- 自证：写回后的杆件集合必须与原来的一致 ----
  let rebuilt: readonly UnitInstance[];
  try {
    rebuilt = buildPlacements(rewritten, carrier).instances;
  } catch (e) {
    return { error: `写回后的文档建不出几何：${e instanceof Error ? e.message : String(e)}` };
  }

  const expectedStrips = report.components.length * model.segments.length;
  if (rebuilt.length !== expectedStrips) {
    return {
      error: `写回后应有 ${expectedStrips} 条纸带（${report.components.length} 份 × `
        + `${model.segments.length} 棱），实际生成 ${rebuilt.length} 条`
        + `（稳定子阶 ${symmetrized.stabilizerOrder}）：`
        + '这些分量在对称群下不构成一条轨道，取一份复制一圈会得到另一个形状',
    };
  }

  // 逐段比对：原文档去重后的杆件 vs 写回后的纸带
  const original = report.components.flatMap(
    (c) => c.segments.map(([a, b]) => midpointOf(c.vertices[a], c.vertices[b])),
  );
  const produced = rebuilt.map((i) => midpointOf(i.points[0], i.points[i.points.length - 1]));
  const tolerance = Math.max(report.toleranceMm, 1e-6) * 4;
  let maxDeviationMm = 0;
  for (const m of original) {
    const nearest = produced.reduce((best, q) => Math.min(best, distance(m, q)), Infinity);
    maxDeviationMm = Math.max(maxDeviationMm, nearest);
  }
  if (maxDeviationMm > tolerance) {
    return {
      error: `写回后的杆件与原来的对不上（最大偏差 ${maxDeviationMm.toFixed(3)} mm，`
        + `容差 ${tolerance.toFixed(3)} mm）：分量不构成一条干净的轨道`,
    };
  }

  return {
    doc: rewritten,
    componentCount: report.components.length,
    stripCount: rebuilt.length,
    droppedStripCount: instances.length - rebuilt.length,
    maxDeviationMm,
    stabilizerOrder: symmetrized.stabilizerOrder,
    symmetrizeShiftMm: symmetrized.maxShiftMm,
  };
}

/**
 * 把分量吸附到对称群上。返回 H-不变的顶点、稳定子的阶，以及顶点被挪动了多远。
 *
 * 稳定子 H = 把顶点集映回自身（在容差内、且是双射）的那些群元素。
 * 对称化就是在 H 上求平均：`h · v_i ≈ v_{σ(i)}` 意味着 `v_i ≈ h⁻¹ · v_{σ(i)}`，
 * 于是 `v_i' = (1/|H|) Σ_h h⁻¹ · v_{σ_h(i)}`。群是正交的，`h⁻¹ = hᵀ`。
 *
 * `maxShiftMm` 要报出来：它是「检测到的分量」与「精确对称的分量」之间的距离。
 * 大到与杆间距同量级就说明这根本不是一个对称结构，不该硬吸。
 */
function symmetrizeComponent(
  vertices: readonly Vec3[],
  group: readonly Mat3[],
  toleranceMm: number,
): { vertices: Vec3[]; stabilizerOrder: number; maxShiftMm: number } {
  const matched: { transpose: Mat3; sigma: number[] }[] = [];
  for (const g of group) {
    const sigma: number[] = [];
    let ok = true;
    for (let i = 0; i < vertices.length && ok; i++) {
      const moved = mat3Apply(g, vertices[i]);
      let best = -1;
      let bestDistance = Infinity;
      for (let j = 0; j < vertices.length; j++) {
        const d = distance(moved, vertices[j]);
        if (d < bestDistance) { bestDistance = d; best = j; }
      }
      if (bestDistance > toleranceMm || sigma.includes(best)) ok = false;
      else sigma.push(best);
    }
    // 正交矩阵的逆就是转置（群元素是纯旋转，det = +1）
    if (ok) matched.push({ transpose: [g[0], g[3], g[6], g[1], g[4], g[7], g[2], g[5], g[8]], sigma });
  }
  if (matched.length === 0) return { vertices: [...vertices], stabilizerOrder: 0, maxShiftMm: 0 };

  const out = vertices.map<Vec3>((_, i) => {
    let acc: Vec3 = [0, 0, 0];
    for (const { transpose, sigma } of matched) {
      const back = mat3Apply(transpose, vertices[sigma[i]]);
      acc = [acc[0] + back[0], acc[1] + back[1], acc[2] + back[2]];
    }
    return [acc[0] / matched.length, acc[1] / matched.length, acc[2] / matched.length];
  });
  const maxShiftMm = out.reduce((m, v, i) => Math.max(m, distance(v, vertices[i])), 0);
  return { vertices: out, stabilizerOrder: matched.length, maxShiftMm };
}

const midpointOf = (a: Vec3, b: Vec3): Vec3 => [
  (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2,
];

/** 写回是否成功，供调用方窄化类型 */
export function isRewriteFailure(
  r: FusionRewrite | FusionRewriteFailure,
): r is FusionRewriteFailure {
  return 'error' in r;
}
