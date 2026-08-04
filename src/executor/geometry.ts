/**
 * Geometry / Search Executor 抽象（01-architecture.md §5.3）。
 *
 * M1 在同线程执行，但接口从第一天就带 documentRevision / jobId / cancel，
 * 达到性能门槛后可以无损换成 Web Worker：调用方不需要修改。
 */
import { buildModel, type DerivedModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import type { FabricationPlan } from '../fabrication/types.ts';
import { generateCandidates, type Candidate, type GenerateOptions } from '../generator/bounded.ts';
import {
  searchFormsAsync, type FormSearchOptions, type FormSearchResult,
} from '../generator/formSearch.ts';
import type { PaperBallDocument } from '../domain/types.ts';

export interface GeometryResult {
  readonly documentRevision: number;
  readonly jobId: string;
  readonly model: DerivedModel;
  readonly plan: FabricationPlan;
  readonly elapsedMs: number;
}

export interface GeometryExecutor {
  run(doc: PaperBallDocument, documentRevision: number): Promise<GeometryResult>;
  cancel(jobId: string): void;
}

let jobCounter = 0;

export const inlineGeometryExecutor: GeometryExecutor = {
  async run(doc, documentRevision) {
    jobCounter += 1;
    const jobId = `geo_${jobCounter}`;
    const started = performance.now();
    // 同线程实现：让出一次事件循环，保证 UI 能先渲染 loading 状态
    await Promise.resolve();
    const model = buildModel(doc);
    const plan = buildFabricationPlan(doc, model);
    return { documentRevision, jobId, model, plan, elapsedMs: performance.now() - started };
  },
  cancel() {
    // 同线程执行不可中断；Worker 版本会在这里发送取消消息
  },
};

export interface SearchResult {
  readonly jobId: string;
  readonly candidates: readonly Candidate[];
  readonly elapsedMs: number;
  readonly cancelled: boolean;
}

export interface SearchExecutor {
  run(base: PaperBallDocument, options: GenerateOptions): Promise<SearchResult>;
  cancel(jobId: string): void;
}

const cancelledJobs = new Set<string>();

export interface FormSearchJobResult {
  readonly jobId: string;
  readonly result: FormSearchResult;
  readonly elapsedMs: number;
  readonly cancelled: boolean;
}

export interface FormSearchExecutor {
  /** `onJobId` 在开跑前同步给出 jobId：搜索要跑十几秒，调用方必须能在它结束前取消 */
  run(
    base: PaperBallDocument,
    options?: FormSearchOptions,
    onJobId?: (jobId: string) => void,
  ): Promise<FormSearchJobResult>;
  cancel(jobId: string): void;
}

/**
 * 形状搜索（06-form-space.md §8）。整趟是十几秒的量级，因此它是唯一一个
 * **必须**逐步让出事件循环的执行器：`searchFormsAsync` 在结构之间 yield，
 * 取消与进度都以「一个结构」为颗粒度。
 */
export const inlineFormSearchExecutor: FormSearchExecutor = {
  async run(base, options = {}, onJobId) {
    jobCounter += 1;
    const jobId = `forms_${jobCounter}`;
    onJobId?.(jobId);
    const started = performance.now();
    const result = await searchFormsAsync(base, {
      ...options,
      shouldCancel: () => cancelledJobs.has(jobId) || (options.shouldCancel?.() ?? false),
    });
    const cancelled = cancelledJobs.delete(jobId);
    return { jobId, result, elapsedMs: performance.now() - started, cancelled };
  },
  cancel(jobId) {
    cancelledJobs.add(jobId);
  },
};

export const inlineSearchExecutor: SearchExecutor = {
  async run(base, options) {
    jobCounter += 1;
    const jobId = `search_${jobCounter}`;
    const started = performance.now();
    await Promise.resolve();
    const candidates = generateCandidates(base, {
      ...options,
      shouldCancel: () => cancelledJobs.has(jobId) || (options.shouldCancel?.() ?? false),
    });
    const cancelled = cancelledJobs.delete(jobId);
    return { jobId, candidates, elapsedMs: performance.now() - started, cancelled };
  },
  cancel(jobId) {
    cancelledJobs.add(jobId);
  },
};
