/**
 * 应用状态。只保存领域文档、选择状态和命令历史；
 * 任何 Three.js 对象都不进入业务状态（01-architecture.md §5.1）。
 */
import { useSyncExternalStore } from 'react';
import { createDefaultDocument, touchDocument } from '../domain/document.ts';
import type { PaperBallDocument, PlacementProgram } from '../domain/types.ts';
import type { DerivedModel } from '../kernel/build.ts';
import type { FabricationPlan } from '../fabrication/types.ts';
import {
  inlineFormSearchExecutor, inlineGeometryExecutor, inlineSearchExecutor,
} from '../executor/geometry.ts';
import { prismShapeOf } from '../kernel/prism.ts';
import { candidateSortKey, type Candidate } from '../generator/bounded.ts';
import type { FormSearchOptions, FormSearchResult } from '../generator/formSearch.ts';
import { saveProject } from '../storage/projects.ts';

export type WorkspaceTab = 'design' | 'generate' | 'fabricate' | 'projects';
/**
 * `component`：按**刚性分量**着色（06-form-space.md §13）。
 * 常规配色跟着 `colorIndex` 走，也就是「层 / 拷贝」；融合点上 20 个三角形同属一层，
 * 于是它们全是一个颜色，而结构上它们其实是 5 个四面体——不换一种着色就看不出来。
 */
export type ViewMode = 'paper' | 'skeleton' | 'diagnostic' | 'component';

export interface AppState {
  readonly doc: PaperBallDocument;
  readonly revision: number;
  readonly model: DerivedModel | null;
  readonly plan: FabricationPlan | null;
  readonly computing: boolean;
  readonly lastBuildMs: number;
  readonly past: readonly PaperBallDocument[];
  readonly future: readonly PaperBallDocument[];
  readonly selectedInstanceId: string | null;
  /** 当前正在编辑的族（placement）。为 null 或已失效时回落到第一条。 */
  readonly selectedPlacementId: string | null;
  /** 当前正在编辑的同心层。为 null 或已失效时回落到当前族的第一层。 */
  readonly selectedLayerId: string | null;
  readonly candidates: readonly Candidate[];
  readonly generating: boolean;
  readonly searchJobId: string | null;
  /** 形状搜索（06-form-space.md）的结果与进度，与有界生成器的候选分开保存 */
  readonly forms: FormSearchResult | null;
  readonly searchingForms: boolean;
  readonly formJobId: string | null;
  readonly formProgress: { readonly done: number; readonly total: number; readonly label: string } | null;
  readonly tab: WorkspaceTab;
  readonly viewMode: ViewMode;
  readonly showCarrier: boolean;
  readonly activeStep: number;
  readonly status: string;
  readonly error: string | null;
  readonly dirty: boolean;
}

const HISTORY_LIMIT = 60;

let state: AppState = {
  doc: createDefaultDocument(),
  revision: 0,
  model: null,
  plan: null,
  computing: true,
  lastBuildMs: 0,
  past: [],
  future: [],
  selectedInstanceId: null,
  selectedPlacementId: null,
  selectedLayerId: null,
  candidates: [],
  generating: false,
  searchJobId: null,
  forms: null,
  searchingForms: false,
  formJobId: null,
  formProgress: null,
  tab: 'design',
  viewMode: 'paper',
  showCarrier: false,
  activeStep: 0,
  status: '正在构建初始模型…',
  error: null,
  dirty: false,
};

const listeners = new Set<() => void>();

function emit(next: Partial<AppState>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppState<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state));
}

export function getState(): AppState {
  return state;
}

let latestRevision = 0;

async function recompute(): Promise<void> {
  const revision = ++latestRevision;
  emit({ computing: true, revision });
  try {
    const result = await inlineGeometryExecutor.run(state.doc, revision);
    // 过期结果不得覆盖新文档
    if (result.documentRevision !== latestRevision) return;
    emit({
      model: result.model,
      plan: result.plan,
      computing: false,
      lastBuildMs: result.elapsedMs,
      error: null,
      status: `已更新：${result.model.metrics.instanceCount} 个实例 · ${result.model.metrics.crossingCount} 处交叉 · ${result.elapsedMs.toFixed(0)} ms`,
    });
  } catch (err) {
    if (revision !== latestRevision) return;
    emit({
      computing: false,
      error: err instanceof Error ? err.message : String(err),
      status: '构建失败',
    });
  }
}

/** 所有文档修改都走这里，保证历史与重算一致 */
export function applyDocument(
  mutate: (doc: PaperBallDocument) => PaperBallDocument,
  label = '修改参数',
): void {
  const next = touchDocument(mutate(state.doc));
  emit({
    doc: next,
    past: [...state.past, state.doc].slice(-HISTORY_LIMIT),
    future: [],
    dirty: true,
    status: label,
  });
  void recompute();
}

export function undo(): void {
  if (state.past.length === 0) return;
  const previous = state.past[state.past.length - 1];
  emit({
    doc: previous,
    past: state.past.slice(0, -1),
    future: [state.doc, ...state.future].slice(0, HISTORY_LIMIT),
    dirty: true,
    status: '已撤销',
  });
  void recompute();
}

export function redo(): void {
  if (state.future.length === 0) return;
  const next = state.future[0];
  emit({
    doc: next,
    past: [...state.past, state.doc].slice(-HISTORY_LIMIT),
    future: state.future.slice(1),
    dirty: true,
    status: '已重做',
  });
  void recompute();
}

export function replaceDocument(doc: PaperBallDocument, label: string): void {
  emit({
    doc,
    past: [...state.past, state.doc].slice(-HISTORY_LIMIT),
    future: [],
    selectedInstanceId: null,
    selectedPlacementId: null,
    selectedLayerId: null,
    activeStep: 0,
    dirty: true,
    status: label,
  });
  void recompute();
}

export function setTab(tab: WorkspaceTab): void {
  emit({ tab });
}

export function setViewMode(viewMode: ViewMode): void {
  emit({ viewMode });
}

export function setShowCarrier(showCarrier: boolean): void {
  emit({ showCarrier });
}

export function selectInstance(id: string | null): void {
  emit({ selectedInstanceId: id });
}

export function selectPlacement(id: string | null): void {
  // 换族时把层选择一并清掉：层 id 是族内的，留着只会指向另一族的层
  emit({ selectedPlacementId: id, selectedLayerId: null });
}

export function selectLayer(id: string | null): void {
  emit({ selectedLayerId: id });
}

/** 当前编辑的族。选中项失效（换文档、删族）时回落到第一条，永远返回一条有效的。 */
export function activePlacement(doc: PaperBallDocument, selectedId: string | null): number {
  const index = doc.placements.findIndex((p) => p.id === selectedId);
  return index >= 0 ? index : 0;
}

/** 当前编辑的同心层。选中项失效（换族、删层）时回落到第一层，永远返回一个有效下标。 */
export function activeLayer(placement: PlacementProgram, selectedId: string | null): number {
  const index = placement.layers.findIndex((l) => l.id === selectedId);
  return index >= 0 ? index : 0;
}

export function setActiveStep(index: number): void {
  emit({ activeStep: index });
}

export function setStatus(status: string): void {
  emit({ status });
}

/**
 * 有界生成器只覆盖 strip-frame 的安全域（见 DEFAULT_SAFE_DOMAIN 注释），
 * 且只改写第一条 placement——多族文档过一遍会**丢掉**其余的族，
 * 所以这里直接不提供，而不是让它悄悄把组合拆掉（06-form-space.md §7 第 4 条）。
 */
export function canGenerate(doc: PaperBallDocument): boolean {
  return doc.units.every((u) => u.family === 'strip-frame' && u.path.kind === 'regular-polygon')
    && doc.placements.length === 1;
}

export async function generate(budget = 8): Promise<void> {
  if (state.generating) return;
  emit({ generating: true, status: '正在生成候选…' });
  try {
    const result = await inlineSearchExecutor.run(state.doc, {
      rootSeed: state.doc.seed,
      budget,
    });
    const sorted = [...result.candidates].sort((a, b) => candidateSortKey(a) - candidateSortKey(b));
    emit({
      generating: false,
      candidates: sorted,
      searchJobId: null,
      status: `生成 ${result.candidates.length} 个候选（通过 ${sorted.filter((c) => c.accepted).length} 个）· ${result.elapsedMs.toFixed(0)} ms`,
    });
  } catch (e) {
    emit({
      generating: false,
      searchJobId: null,
      status: `生成失败：${e instanceof Error ? e.message : String(e)}`,
    });
  }
}

/**
 * 形状搜索：枚举「花球还能长成什么样」，而不是在已知结构里调参。
 */
export function canSearchForms(doc: PaperBallDocument): boolean {
  // 枚举的是**单族**的结构坐标：组合多一个「两族相对相位」的自由度，
  // 直接跑会把第二族丢掉（06-form-space.md §7.3 第 4 条）。
  //
  // 单元形态（正多边形 / 尖角 / 菱形 / 棱柱）自 v0.8 起是枚举的一部分，
  // 搜索会按结构自己造路径，所以载入一个候选之后**还能再搜**——
  // 以前这里卡着 `regular-polygon`，载入完就搜不动了。
  //
  // 棱柱是唯一进得来的骨架单元（06-form-space.md §14）：它有一条离散枚举
  // （轴轨道 × 盖边数 × 两个折叠相位）。其余骨架——FIT 的四面体、融合写回的
  // 一般图——的结构由顶点表本身决定，不在任何离散枚举里，仍然不提供。
  const unit = doc.units[0];
  if (doc.placements.length !== 1) return false;
  if (unit?.family === 'strip-frame') return true;
  return unit?.path.kind === 'skeleton-graph' && prismShapeOf(unit.path) !== null;
}

export async function searchForms(options: FormSearchOptions = {}): Promise<void> {
  if (state.searchingForms) return;
  emit({ searchingForms: true, formProgress: null, status: '正在枚举形状空间…' });
  try {
    const { result, cancelled } = await inlineFormSearchExecutor.run(
      state.doc,
      {
        ...options,
        onProgress: (done, total, structure) => emit({
          formProgress: { done, total, label: structure.label },
        }),
      },
      (formJobId) => emit({ formJobId }),
    );
    emit({
      searchingForms: false,
      formJobId: null,
      formProgress: null,
      forms: result,
      status: cancelled
        ? `已取消，保留已找到的 ${result.candidates.length} 个形状`
        : `找到 ${result.candidates.length} 个形状，淘汰 ${result.rejected.length} 个结构`,
    });
  } catch (e) {
    emit({
      searchingForms: false,
      formJobId: null,
      formProgress: null,
      status: `形状搜索失败：${e instanceof Error ? e.message : String(e)}`,
    });
  }
}

export function cancelFormSearch(): void {
  if (state.formJobId) inlineFormSearchExecutor.cancel(state.formJobId);
  emit({ status: '正在取消形状搜索…' });
}

export function cancelGenerate(): void {
  if (state.searchJobId) inlineSearchExecutor.cancel(state.searchJobId);
  emit({ generating: false, status: '已取消生成' });
}

export async function saveCurrentProject(): Promise<void> {
  await saveProject(state.doc);
  emit({ dirty: false, status: `已保存到浏览器：${state.doc.name}` });
}

export function markClean(): void {
  emit({ dirty: false });
}

void recompute();
