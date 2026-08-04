/**
 * 交织上下关系求解（02-algorithms.md §6.2）。
 *
 * 每个 crossing 有二值变量 x_c（A 是否在 B 上）。对路径 p 的入射变量
 * y_(p,c) = x_c ⊕ b，其中 p 是 B 时 b = 1。交替穿插要求相邻交叉满足
 * y_(p,ci) ⊕ y_(p,c(i+1)) = 1，化为 x_ci ⊕ x_cj = 1 ⊕ b_i ⊕ b_j。
 * 用带奇偶信息的并查集在线求解；矛盾时返回最短冲突链，不悄悄改用户设置。
 */
import type { Crossing } from './crossings.ts';
import type { WeaveProgram } from '../domain/types.ts';

export interface ParityConstraint {
  readonly i: number;
  readonly j: number;
  /** 期望的 x_i ⊕ x_j */
  readonly parity: 0 | 1;
  readonly source: string;
}

export interface ParityConflict {
  readonly message: string;
  /** 形成矛盾的 crossing key 链（含首尾） */
  readonly chain: readonly string[];
  readonly source: string;
}

export interface ParitySolution {
  /** 与 crossings 同序：true 表示 A 在 B 之上 */
  readonly aOverB: readonly boolean[];
  readonly conflicts: readonly ParityConflict[];
  readonly componentCount: number;
  readonly constraintCount: number;
}

class ParityDsu {
  private readonly parent: number[];
  private readonly rank: number[];
  /** 到父节点的奇偶 */
  private readonly rel: number[];

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
    this.rank = new Array<number>(size).fill(0);
    this.rel = new Array<number>(size).fill(0);
  }

  find(x: number): { root: number; parity: number } {
    if (this.parent[x] === x) return { root: x, parity: 0 };
    const up = this.find(this.parent[x]);
    this.parent[x] = up.root;
    this.rel[x] = (this.rel[x] + up.parity) & 1;
    return { root: up.root, parity: this.rel[x] };
  }

  /** 返回 false 表示与已有约束矛盾 */
  union(x: number, y: number, parity: number): boolean {
    const a = this.find(x);
    const b = this.find(y);
    if (a.root === b.root) return ((a.parity ^ b.parity) & 1) === (parity & 1);
    const need = (a.parity ^ b.parity ^ parity) & 1;
    if (this.rank[a.root] < this.rank[b.root]) {
      this.parent[a.root] = b.root;
      this.rel[a.root] = need;
    } else {
      this.parent[b.root] = a.root;
      this.rel[b.root] = need;
      if (this.rank[a.root] === this.rank[b.root]) this.rank[a.root] += 1;
    }
    return true;
  }

  parityTo(root: number, x: number): number {
    const f = this.find(x);
    return f.root === root ? f.parity : 0;
  }

  rootOf(x: number): number {
    return this.find(x).root;
  }
}

/**
 * 由交叉集合与路径顺序生成交替约束。
 *
 * 闭合路径首尾相接，因此最后一处交叉与第一处之间也有一条约束；
 * **开口路径（骨架棱）没有这条**——两端是自由端，强行成环会凭空造出矛盾。
 */
export function buildAlternatingConstraints(
  crossings: readonly Crossing[],
  paths: readonly { instanceIndex: number; closed: boolean }[],
): ParityConstraint[] {
  const closedByIndex = new Map(paths.map((p) => [p.instanceIndex, p.closed]));
  const instanceCount = paths.reduce((n, p) => Math.max(n, p.instanceIndex + 1), 0);
  const perPath: { c: number; s: number; isA: boolean }[][] =
    Array.from({ length: instanceCount }, () => []);
  crossings.forEach((c, index) => {
    perPath[c.a].push({ c: index, s: c.sa, isA: true });
    perPath[c.b].push({ c: index, s: c.sb, isA: false });
  });

  const constraints: ParityConstraint[] = [];
  perPath.forEach((list, pathIndex) => {
    if (list.length < 2) return;
    const closed = closedByIndex.get(pathIndex) ?? true;
    list.sort((x, y) => x.s - y.s || x.c - y.c);
    for (let k = 0; k < list.length; k++) {
      const cur = list[k];
      const next = list[(k + 1) % list.length];
      if (k === list.length - 1 && (!closed || list.length === 2)) break; // 开口路径不成环；只有两个交叉时不重复同一条约束
      const bi = cur.isA ? 0 : 1;
      const bj = next.isA ? 0 : 1;
      constraints.push({
        i: cur.c,
        j: next.c,
        parity: ((1 ^ bi ^ bj) & 1) as 0 | 1,
        source: `instance:${pathIndex}`,
      });
    }
  });
  return constraints;
}

export function solveParity(
  crossings: readonly Crossing[],
  constraints: readonly ParityConstraint[],
  weave: WeaveProgram,
): ParitySolution {
  const n = crossings.length;
  const GROUND = n;
  const dsu = new ParityDsu(n + 1);
  const adjacency: { to: number; parity: number; via: string }[][] =
    Array.from({ length: n + 1 }, () => []);
  const conflicts: ParityConflict[] = [];
  const keyOf = (index: number): string => (index === GROUND ? '(固定)' : crossings[index].key);

  const apply = (i: number, j: number, parity: number, source: string): void => {
    if (dsu.union(i, j, parity)) {
      adjacency[i].push({ to: j, parity, via: source });
      adjacency[j].push({ to: i, parity, via: source });
      return;
    }
    const chain = shortestChain(adjacency, i, j).map(keyOf);
    conflicts.push({
      message: `交织奇偶矛盾：${keyOf(i)} 与 ${keyOf(j)} 的上下关系无法同时满足`,
      chain: chain.length > 0 ? chain : [keyOf(i), keyOf(j)],
      source,
    });
  };

  // 用户覆盖优先固定
  const indexByKey = new Map(crossings.map((c, i) => [c.key, i]));
  for (const override of weave.overrides) {
    const index = indexByKey.get(override.crossingKey);
    if (index === undefined) continue;
    apply(index, GROUND, override.aOverB ? 1 : 0, 'override');
  }
  if (weave.mode === 'alternating') {
    for (const c of constraints) apply(c.i, c.j, c.parity, c.source);
  }

  const rootValue = new Map<number, number>();
  const groundRoot = dsu.rootOf(GROUND);
  rootValue.set(groundRoot, dsu.parityTo(groundRoot, GROUND));

  // 每个自由分量的整体符号不是随意取的：让分量里下标最小的交叉保持它当前
  // 几何上已有的上下关系，这样需要的位移最小，mode='none' 时几乎不动。
  const aOverB: boolean[] = [];
  const roots = new Set<number>();
  for (let i = 0; i < n; i++) {
    const root = dsu.rootOf(i);
    roots.add(root);
    if (!rootValue.has(root)) {
      const natural = crossings[i].signedSeparationMm >= 0 ? 1 : 0;
      rootValue.set(root, (dsu.parityTo(root, i) ^ natural) & 1);
    }
    aOverB.push(((dsu.parityTo(root, i) ^ rootValue.get(root)!) & 1) === 1);
  }

  return {
    aOverB,
    conflicts,
    componentCount: roots.size,
    constraintCount: constraints.length + weave.overrides.length,
  };
}

/** 在已接受的约束图上找 i 到 j 的最短路径，作为冲突链 */
function shortestChain(
  adjacency: readonly { to: number; parity: number; via: string }[][],
  from: number,
  to: number,
): number[] {
  const prev = new Map<number, number>([[from, -1]]);
  const queue = [from];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === to) break;
    for (const edge of adjacency[cur]) {
      if (prev.has(edge.to)) continue;
      prev.set(edge.to, cur);
      queue.push(edge.to);
    }
  }
  if (!prev.has(to)) return [];
  const chain: number[] = [];
  let cur: number | undefined = to;
  while (cur !== undefined && cur !== -1) {
    chain.push(cur);
    cur = prev.get(cur);
  }
  return chain.reverse();
}
