/**
 * 诊断（01-architecture.md §9、02-algorithms.md §7）。
 * 每条诊断带定位信息与置信等级：`checked` 表示由确定性几何检查得出，
 * `heuristic` 表示是启发式提示，不能据此宣称已证明可制作。
 */
import type { Vec3 } from './math.ts';

export type Severity = 'error' | 'warning' | 'info';
export type Confidence = 'checked' | 'heuristic';

export interface Diagnostic {
  readonly code: string;
  readonly severity: Severity;
  readonly confidence: Confidence;
  readonly message: string;
  readonly instanceIds?: readonly string[];
  readonly crossingKeys?: readonly string[];
  readonly point?: Vec3;
  readonly hint?: string;
}

export function countBySeverity(list: readonly Diagnostic[]): Record<Severity, number> {
  const out: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  for (const d of list) out[d.severity] += 1;
  return out;
}

export function hasErrors(list: readonly Diagnostic[]): boolean {
  return list.some((d) => d.severity === 'error');
}
