import { applyDocument, selectInstance, useAppState } from '../store.ts';
import { isRewriteFailure, rewriteFusedDocument } from '../../kernel/fusion.ts';
import type { ValidationLevel } from '../../domain/types.ts';
import type { Diagnostic } from '../../kernel/diagnostics.ts';

const LEVEL_LABEL: Record<ValidationLevel, string> = {
  'preview-only': '仅预览',
  'geometry-checked': '几何已检查',
  'fabrication-candidate': '制作候选',
  'physical-verified': '实物已验证',
};

const LEVEL_HINT: Record<ValidationLevel, string> = {
  'preview-only': '拓扑可生成，但存在碰撞、模板或装配问题；导出仅供参考。',
  'geometry-checked': '尺寸、闭合、交叉与静态净空检查通过。',
  'fabrication-candidate': '模板可排版、装配依赖可解释；仍是启发式保证，不是可装配性证明。',
  'physical-verified': '该纸张与尺寸版本已实物制作并记录。',
};

function fmt(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(digits);
}

export function DiagnosticsPanel(): JSX.Element {
  const model = useAppState((s) => s.model);
  const plan = useAppState((s) => s.plan);
  const computing = useAppState((s) => s.computing);
  const error = useAppState((s) => s.error);
  const lastBuildMs = useAppState((s) => s.lastBuildMs);

  if (error) {
    return <div className="panel-scroll"><div className="alert error">构建失败：{error}</div></div>;
  }
  if (!model || !plan) {
    return <div className="panel-scroll"><p className="hint">{computing ? '计算中…' : '暂无模型'}</p></div>;
  }

  const level = plan.validationSummary.level;
  const grouped: Record<'error' | 'warning' | 'info', Diagnostic[]> = { error: [], warning: [], info: [] };
  for (const d of plan.diagnostics) grouped[d.severity].push(d);

  return (
    <div className="panel-scroll">
      <div className={`level-badge level-${level}`}>
        <strong>{LEVEL_LABEL[level]}</strong>
        <span>{LEVEL_HINT[level]}</span>
      </div>

      <div className="metric-grid">
        <Metric label="实例" value={String(model.metrics.instanceCount)} />
        <Metric
          label="刚性分量"
          value={model.fusion.anyFusion
            ? `${model.fusion.components.length}（融合 ${model.fusion.mergedSegmentCount} 段）`
            : String(model.fusion.components.length)}
        />
        <Metric label="交叉" value={String(model.metrics.crossingCount)} />
        <Metric label="三角形" value={String(model.metrics.triangleCount)} />
        <Metric label="纸带总长" value={`${fmt(model.metrics.totalStripLengthMm / 10)} cm`} />
        <Metric label="用纸面积" value={`${fmt(model.metrics.paperAreaMm2 / 100)} cm²`} />
        <Metric label="非设计净空" value={`${fmt(model.metrics.minNonDesignClearanceMm, 2)} mm`} />
        <Metric label="交叉净空" value={`${fmt(model.metrics.minCrossingClearanceMm, 2)} mm`} />
        <Metric label="最大交织位移" value={`${fmt(model.metrics.maxDisplacementMm, 2)} mm`} />
        <Metric label="V 折二面角" value={`${fmt(model.metrics.vFoldAngleDeg, 0)}° / 槽深 ${fmt(model.metrics.vFoldDepthMm, 2)} mm`} />
        <Metric label="折向翻转" value={`${model.metrics.foldFlipCount} 处`} />
        <Metric label="交叉所需分离" value={`${fmt(model.metrics.maxCrossingSeparationMm, 2)} mm`} />
        <Metric label="折向余量" value={`${fmt(model.metrics.minCrossingFoldMarginMm, 2)} mm`} />
        <Metric label="parity 分量" value={String(model.parity.componentCount)} />
        <Metric label="构建耗时" value={`${fmt(lastBuildMs, 0)} ms`} />
      </div>

      {(['error', 'warning', 'info'] as const).map((severity) => (
        grouped[severity].length > 0 && (
          <div className="diagnostic-group" key={severity}>
            <h4>
              {severity === 'error' ? '错误' : severity === 'warning' ? '警告' : '提示'}
              <span>{grouped[severity].length}</span>
            </h4>
            {grouped[severity].map((d, i) => (
              <div className={`diagnostic ${severity}`} key={`${d.code}_${i}`}>
                <div className="diagnostic-head">
                  <code>{d.code}</code>
                  <span className={`confidence ${d.confidence}`}>
                    {d.confidence === 'checked' ? '确定性检查' : '启发式'}
                  </span>
                </div>
                <p>{d.message}</p>
                {d.hint && <p className="hint">建议：{d.hint}</p>}
                {d.instanceIds && d.instanceIds.length > 0 && (
                  <div className="diagnostic-links">
                    {d.instanceIds.slice(0, 4).map((id) => (
                      <button key={id} type="button" onClick={() => selectInstance(id)}>{id.slice(-10)}</button>
                    ))}
                  </div>
                )}
                {d.crossingKeys && d.crossingKeys.length > 0 && (
                  <p className="hint">冲突链：{d.crossingKeys.slice(0, 6).join(' → ')}</p>
                )}
                {d.code === 'structure/components-fused' && <FuseButton />}
              </div>
            ))}
          </div>
        )
      ))}

      <div className="caveats">
        <h4>承诺边界</h4>
        <ul>
          {plan.validationSummary.caveats.map((c) => <li key={c}>{c}</li>)}
        </ul>
      </div>
    </div>
  );
}

/**
 * 把融合结果写回成一个多回路单元（06-form-space.md §13.7）。
 *
 * 按钮放在诊断条目里而不是设计面板：它不是一个「参数」，而是对**当前这条诊断**的
 * 回应——文档写法不对，这里是那条修法。写回会替换掉整份文档的单元与族，
 * 所以失败时必须把原因显示出来而不是静默不动（`rewriteFusedDocument` 是自证的，
 * 分量不构成一条轨道时它会拒绝而不是给出一份可疑的文档）。
 */
function FuseButton(): JSX.Element {
  const doc = useAppState((s) => s.doc);
  const model = useAppState((s) => s.model);
  if (!model) return <></>;
  const preview = rewriteFusedDocument(doc, model.instances);
  if (isRewriteFailure(preview)) {
    return <p className="hint">写回不可用：{preview.error}</p>;
  }
  return (
    <div className="diagnostic-links">
      <button
        type="button"
        onClick={() => applyDocument((d) => {
          const r = rewriteFusedDocument(d, model.instances);
          return isRewriteFailure(r) ? d : r.doc;
        }, '写回融合单元')}
      >
        {`写回成 ${preview.componentCount} 份骨架单元（${preview.stripCount} 条纸带）`}
      </button>
    </div>
  );
}

function Metric(props: { label: string; value: string }): JSX.Element {
  return (
    <div className="metric">
      <span>{props.label}</span>
      <strong>{props.value}</strong>
    </div>
  );
}
