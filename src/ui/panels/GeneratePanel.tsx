import {
  canGenerate, canSearchForms, cancelFormSearch, generate, replaceDocument, searchForms, useAppState,
} from '../store.ts';
import { DEFAULT_SAFE_DOMAIN, GENERATOR_VERSION } from '../../generator/bounded.ts';
import { FORM_SEARCH_VERSION, type FormCandidate } from '../../generator/formSearch.ts';

function fmt(n: number, digits = 1): string {
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
}

/** 第四条连续坐标在每种形态里叫什么（06-form-space.md §10 / §14） */
const SHAPE_PARAM_LABEL: Readonly<Record<FormCandidate['structure']['unitKind'], string>> = {
  regular: '形状',
  spiked: '尖角比',
  rhombus: '锐角',
  prism: '长细比',
};

/** §5.3 的读法：边长/最大宽 ≈ 8 好折，> 20 要么球很大要么纸带很窄 */
function foldability(edgePerWidth: number): { label: string; className: string } {
  if (edgePerWidth <= 12) return { label: '好折', className: 'good' };
  if (edgePerWidth <= 20) return { label: '偏窄', className: 'warn' };
  return { label: '要很大的球', className: 'bad' };
}

function FormSearchSection(): JSX.Element {
  const forms = useAppState((s) => s.forms);
  const searching = useAppState((s) => s.searchingForms);
  const progress = useAppState((s) => s.formProgress);
  const supported = useAppState((s) => canSearchForms(s.doc));
  const minWidth = useAppState((s) => s.doc.fabrication.minStripWidthMm);
  const R = useAppState((s) => s.doc.carrier.circumradiusMm);

  return (
    <>
      <div className="panel-section">
        <h3>形状搜索</h3>
        <p className="section-note">
          枚举「花球还能长成什么样」，而不是在已知结构里调参（{FORM_SEARCH_VERSION}）。
          L1 穷举结构坐标（轴轨道 × 形态 × 边数），L2 只用中心线在 (相位, 尺寸, 轴距, 形状参数)
          上搜可行集，L3 用完整内核二分出最大纸带宽并倒推最小球半径。判据是
          <strong>Gauss linking number ≠ 0</strong>（真互锁）与<strong>最小杆间距</strong>（snug fit）。
          形态含 <strong>n 棱柱</strong>（3D 棱骨架，06-form-space.md §14）：它把相位、
          尺寸、轴距三条都钉死，整个预算落在长细比上。
        </p>
        {!supported && (
          <p className="section-note">
            当前设计不在这条枚举的范围内：一般骨架单元（FIT 的四面体、融合写回的图）的结构
            由顶点表本身决定，不在任何离散枚举里（06-form-space.md §10）；
            多族组合还多一个「两族相对相位」的自由度，直接跑会丢掉第二族（§7 第 4 条）。
            两种情况都不提供搜索，而不是让它悄悄改写设计。棱柱是例外——它有离散枚举，搜得动。
          </p>
        )}
        <div className="button-row">
          <button
            type="button"
            className="primary"
            disabled={searching || !supported}
            onClick={() => void searchForms()}
          >
            {searching ? '搜索中…' : '枚举相容形状'}
          </button>
          <button
            type="button"
            disabled={searching || !supported}
            onClick={() => void searchForms({ includeUnfolded: true })}
            title="把轨道不折叠的 (域, 边数) 也算进来：它们会产生 60 份副本，通常自穿"
          >
            含完整轨道模式
          </button>
          {searching && (
            <button type="button" onClick={() => cancelFormSearch()}>取消</button>
          )}
        </div>
        {searching && progress && (
          <p className="hint">
            {progress.done} / {progress.total} · 刚完成：{progress.label}
          </p>
        )}
      </div>

      {forms && forms.candidates.length > 0 && (
        <div className="panel-section">
          <h3>形状目录（{forms.candidates.length}）</h3>
          <p className="section-note">
            按「好折程度」排序：边长 / 最大纸带宽越小越好折。
            最小球半径是纸带宽取到材料下限 {minWidth} mm 时倒推的——一切尺寸随半径线性缩放，
            当前母体半径 {R} mm。
          </p>
          <div className="candidate-list">
            {forms.candidates.map((c) => {
              const fold = foldability(c.metrics.edgePerWidth);
              return (
                <div className="candidate" key={c.signature}>
                  <div className="candidate-head">
                    <strong>{c.structure.label}</strong>
                    <code className={`foldability ${fold.className}`}>{fold.label}</code>
                  </div>
                  <div className="candidate-metrics">
                    <span>{c.metrics.instanceCount} 实例</span>
                    <span>{c.metrics.crossingCount} 交叉</span>
                    <span>边长 {fmt(c.metrics.edgeLengthMm)} mm</span>
                    <span>最大宽 {fmt(c.metrics.maxStripWidthMm, 2)} mm</span>
                    <span>边长/宽 {fmt(c.metrics.edgePerWidth)}</span>
                    <span>最小球半径 {fmt(c.metrics.minCarrierRadiusMm, 0)} mm</span>
                  </div>
                  <div className="candidate-metrics">
                    <span>φ {fmt(c.coords.phaseDeg)}°</span>
                    <span>s {fmt(c.coords.sizeFactor, 3)}</span>
                    <span>d {fmt(c.coords.distanceFactor, 3)}</span>
                    {/* 形状参数是第四条连续坐标，不显示的话三个尖角比不同的候选长得一模一样 */}
                    {c.coords.shapeParam !== undefined && (
                      <span>
                        {SHAPE_PARAM_LABEL[c.structure.unitKind]}
                        {' '}
                        {fmt(c.coords.shapeParam, c.structure.unitKind === 'rhombus' ? 1 : 3)}
                        {c.structure.unitKind === 'rhombus' ? '°' : ''}
                      </span>
                    )}
                    <span>杆间距 {fmt(c.metrics.minGapMm, 2)} mm</span>
                  </div>
                  <p className="hint">
                    lk 谱 <code>{c.metrics.linkingSpectrum}</code>
                    （每个分量至少与 {c.metrics.minLinkedCount} 个别的分量互锁）
                    · 交替解{c.metrics.alternatingFeasible ? '存在' : '不存在（几何给定的上下关系）'}
                  </p>
                  <button
                    type="button"
                    onClick={() => replaceDocument(c.document, `载入形状 ${c.structure.id}`)}
                  >
                    载入并继续编辑
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {forms && forms.rejected.length > 0 && (
        <div className="panel-section">
          <h3>淘汰的结构（{forms.rejected.length}）</h3>
          <p className="section-note">
            「这个结构做不出来」也是形状空间的信息，因此一并列出而不是静默丢掉。
          </p>
          <ul className="rejected-list">
            {forms.rejected.map((r) => (
              <li key={r.structure.id}>
                <code>{r.structure.id}</code> — {r.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function GeneratePanel(): JSX.Element {
  const candidates = useAppState((s) => s.candidates);
  const generating = useAppState((s) => s.generating);
  const seed = useAppState((s) => s.doc.seed);
  const supported = useAppState((s) => canGenerate(s.doc));

  return (
    <div className="panel-scroll">
      <FormSearchSection />
      <div className="panel-section">
        <h3>受限自动生成</h3>
        <p className="section-note">
          在已验证的安全参数域内做带 seed 的有界采样（{GENERATOR_VERSION}）。
          相同 seed 与相同版本一定产生相同候选；候选是完整文档，可继续手动编辑并进入制作链路。
        </p>
        <dl className="domain-list">
          <dt>边数</dt><dd>{DEFAULT_SAFE_DOMAIN.allowedSides.join(' / ')}</dd>
          <dt>相位</dt><dd>{DEFAULT_SAFE_DOMAIN.testedPhasesDeg.join('° / ')}°</dd>
          <dt>径向偏移</dt><dd>{DEFAULT_SAFE_DOMAIN.radialOffsetRangeMm.join(' … ')} mm</dd>
          <dt>纸带宽度</dt><dd>{DEFAULT_SAFE_DOMAIN.stripWidthRangeMm.join(' … ')} mm</dd>
          <dt>尺寸倍数</dt><dd>{DEFAULT_SAFE_DOMAIN.sizeFactorRange.join(' … ')} × 面外接半径</dd>
        </dl>
        {!supported && (
          <p className="section-note">
            当前设计使用 <code>skeletal-module</code> 单元（骨架的安全域还没有做过参数扫描），
            或含多条 placement（有界生成器只改写第一族，跑一遍会丢掉其余的族）。
            两种情况都请手动调参。
          </p>
        )}
        <div className="button-row">
          <button
            type="button"
            className="primary"
            disabled={generating || !supported}
            onClick={() => void generate(8)}
          >
            {generating ? '生成中…' : `生成 8 个候选（seed ${seed}）`}
          </button>
          <button type="button" disabled={generating || !supported} onClick={() => void generate(12)}>
            生成 12 个
          </button>
        </div>
      </div>

      {candidates.length > 0 && (
        <div className="panel-section">
          <h3>候选（{candidates.filter((c) => c.accepted).length} / {candidates.length} 通过硬约束）</h3>
          <div className="candidate-list">
            {candidates.map((c) => (
              <div className={`candidate${c.accepted ? '' : ' rejected'}`} key={c.seed}>
                <div className="candidate-head">
                  <strong>{c.document.name}</strong>
                  <code>{c.seed}</code>
                </div>
                <div className="candidate-metrics">
                  <span>{c.metrics.instanceCount} 实例</span>
                  <span>{c.metrics.crossingCount} 交叉</span>
                  <span>净空 {fmt(c.metrics.minNonDesignClearanceMm, 2)} mm</span>
                  <span>用纸 {fmt(c.metrics.paperAreaMm2 / 100, 0)} cm²</span>
                </div>
                {c.repairs.length > 0 && (
                  <ul className="candidate-repairs">
                    {c.repairs.map((r) => <li key={r}>修复：{r}</li>)}
                  </ul>
                )}
                {!c.accepted && <p className="candidate-reason">淘汰：{c.rejectionReason}</p>}
                <button
                  type="button"
                  onClick={() => replaceDocument(c.document, `载入候选 ${c.seed}`)}
                >
                  载入并继续编辑
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
