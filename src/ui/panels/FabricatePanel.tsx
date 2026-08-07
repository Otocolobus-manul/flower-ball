import { useMemo, useState } from 'react';
import { applyDocument, setActiveStep, useAppState } from '../store.ts';
import { focusSceneCamera } from '../Viewport.tsx';
import { pageToSvg } from '../../fabrication/svg.ts';
import { planToPdf } from '../../fabrication/pdf.ts';
import { downloadBytes, downloadText, slugify } from '../../storage/files.ts';
import { documentToJson } from '../../domain/document.ts';
import { nominalEdgeLengthMm } from '../../kernel/stripFrame.ts';

const ACTION_LABEL: Record<string, string> = {
  prepare: '准备',
  place: '放置',
  thread: '穿入',
  close: '闭合',
  lock: '锁合',
  glue: '粘合',
};

export function FabricatePanel(): JSX.Element {
  const doc = useAppState((s) => s.doc);
  const plan = useAppState((s) => s.plan);
  const activeStep = useAppState((s) => s.activeStep);
  const [pageIndex, setPageIndex] = useState(0);
  const [verifying, setVerifying] = useState(false);

  const svg = useMemo(
    () => (plan && plan.pages[pageIndex] ? pageToSvg(plan, doc, pageIndex) : ''),
    [plan, doc, pageIndex],
  );

  if (!plan) return <div className="panel-scroll"><p className="hint">计算中…</p></div>;

  const base = slugify(doc.name);
  const step = plan.assemblySteps[activeStep];

  return (
    <div className="panel-scroll">
      <div className="panel-section">
        <h3>导出</h3>
        <div className="button-row wrap">
          <button
            type="button"
            className="primary"
            onClick={() => downloadBytes(`${base}-templates.pdf`, planToPdf(plan, doc), 'application/pdf')}
          >
            1:1 PDF（{plan.pages.length} 页）
          </button>
          <button
            type="button"
            onClick={() => {
              plan.pages.forEach((_, i) => {
                downloadText(`${base}-page-${i + 1}.svg`, pageToSvg(plan, doc, i), 'image/svg+xml');
              });
            }}
          >
            SVG 模板
          </button>
          <button
            type="button"
            onClick={() => downloadText(`${base}.paperball.json`, documentToJson(doc), 'application/json')}
          >
            设计 JSON
          </button>
          <button
            type="button"
            onClick={() => downloadText(
              `${base}-fabrication-plan.json`,
              JSON.stringify(plan, null, 2),
              'application/json',
            )}
          >
            制作包 JSON
          </button>
        </div>
        <p className="hint">
          打印时必须选择「实际尺寸 / 100%」，先量页面上的 100 mm 校准线，再把实测值写回「实测打印缩放」。
        </p>
      </div>

      <div className="panel-section">
        <h3>物料表（BOM）</h3>
        <table className="bom">
          <thead>
            <tr>
              <th>编号</th><th>名称</th><th>数量</th><th>备用</th>
              <th>纸带</th><th>折数</th><th>面积</th>
            </tr>
          </thead>
          <tbody>
            {plan.billOfMaterials.map((item) => (
              <tr key={item.recipeKey}>
                <td><span className="swatch" style={{ background: item.colorHex }} />{item.code}</td>
                <td>{item.label}</td>
                <td>{item.quantity}</td>
                <td>+{item.spareQuantity}</td>
                <td>{item.stripLengthMm.toFixed(1)} × {item.stripWidthMm.toFixed(1)} mm</td>
                <td>{item.creaseCount}</td>
                <td>{(item.paperAreaMm2 / 100).toFixed(0)} cm²</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="panel-section">
        <h3>模板分页</h3>
        <div className="button-row">
          <button type="button" disabled={pageIndex === 0} onClick={() => setPageIndex(pageIndex - 1)}>上一页</button>
          <span className="page-indicator">第 {pageIndex + 1} / {plan.pages.length} 页</span>
          <button
            type="button"
            disabled={pageIndex >= plan.pages.length - 1}
            onClick={() => setPageIndex(pageIndex + 1)}
          >
            下一页
          </button>
        </div>
        <div className="template-preview" dangerouslySetInnerHTML={{ __html: svg }} />
        <div className="legend">
          <span><i className="line cut" />裁切线</span>
          <span><i className="line mountain" />山折</span>
          <span><i className="line valley" />谷折</span>
          <span><i className="area glue" />胶粘区</span>
          <span><i className="area splice" />拼接区</span>
          <span><i className="area lock" />折片锁合区</span>
        </div>
        <p className="hint">
          贯穿全长的那条折线是中心 V 折：纸带要折成 V 形截面，交叉处才让得开，
          而且要<b>先折它</b>——拐角是折好的 V 槽上的反折，斜折线的角度就是按这个折法算的。
          中心折线在每个拐角处山谷交替（反折会把纸带翻面）；朝内还是朝外看各单元的放置步骤。
        </p>
      </div>

      <div className="panel-section">
        <h3>装配步骤（{plan.assemblySteps.length} 步）</h3>
        <div className="button-row">
          <button type="button" disabled={activeStep === 0} onClick={() => setActiveStep(activeStep - 1)}>上一步</button>
          <span className="page-indicator">{activeStep + 1} / {plan.assemblySteps.length}</span>
          <button
            type="button"
            disabled={activeStep >= plan.assemblySteps.length - 1}
            onClick={() => setActiveStep(activeStep + 1)}
          >
            下一步
          </button>
          <button type="button" onClick={() => step && focusSceneCamera(step.camera)}>看这一步</button>
        </div>
        {step && (
          <div className="step-card">
            <div className="step-head">
              <span className={`action ${step.action}`}>{ACTION_LABEL[step.action] ?? step.action}</span>
              <strong>{step.title}</strong>
            </div>
            <p className="step-detail">{step.detail}</p>
            {step.involvedInstanceIds.length > 0 && (
              <p className="hint">涉及：{step.involvedInstanceIds.join('、')}</p>
            )}
            {step.warnings.map((w) => <p className="alert warning" key={w}>{w}</p>)}
          </div>
        )}
        <ol className="step-list">
          {plan.assemblySteps.map((s) => (
            <li key={s.index}>
              <button
                type="button"
                className={s.index === activeStep ? 'active' : ''}
                onClick={() => { setActiveStep(s.index); focusSceneCamera(s.camera); }}
              >
                <span className={`action ${s.action}`}>{ACTION_LABEL[s.action] ?? s.action}</span>
                {s.title}
              </button>
            </li>
          ))}
        </ol>
      </div>

      <div className="panel-section">
        <h3>实物验证记录</h3>
        <p className="section-note">
          只有记录了纸张、尺寸和实物结果的配方才能进入 <code>physical-verified</code>（ADR-003）。
        </p>
        {doc.physicalVerification ? (
          <div className="verification">
            <p>{doc.physicalVerification.verifiedAt} · {doc.physicalVerification.paperDescription}</p>
            <p>实测边长 {doc.physicalVerification.measuredEdgeLengthMm} mm</p>
            <p>{doc.physicalVerification.notes}</p>
            <button
              type="button"
              onClick={() => applyDocument((d) => {
                const { physicalVerification: _drop, ...rest } = d;
                return rest;
              }, '清除实物验证')}
            >
              清除记录
            </button>
          </div>
        ) : verifying ? (
          <VerificationForm onCancel={() => setVerifying(false)} onDone={() => setVerifying(false)} />
        ) : (
          <button type="button" onClick={() => setVerifying(true)}>记录一次实物制作</button>
        )}
      </div>
    </div>
  );
}

function VerificationForm(props: { onCancel: () => void; onDone: () => void }): JSX.Element {
  const doc = useAppState((s) => s.doc);
  const [paper, setPaper] = useState('');
  const [measured, setMeasured] = useState(nominalEdgeLengthMm(doc.units[0].path));
  const [notes, setNotes] = useState('');
  // 一般多边形没有唯一的「边长」，校准量的是纸上最长的那段可测特征
  const nominal = nominalEdgeLengthMm(doc.units[0].path);
  const scale = nominal > 0 ? (measured / nominal) * 100 : 100;

  return (
    <div className="verification-form">
      <label className="field">
        <span className="field-label">纸张描述</span>
        <input type="text" value={paper} onChange={(e) => setPaper(e.target.value)} placeholder="例如 160 g 卡纸 0.22 mm" />
      </label>
      <label className="field">
        <span className="field-label">实测边长（mm）</span>
        <input type="number" step={0.1} value={measured} onChange={(e) => setMeasured(Number(e.target.value))} />
        <small>标称 {nominal} mm，实测比例 {scale.toFixed(2)}%</small>
      </label>
      <label className="field">
        <span className="field-label">结果与修正</span>
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <div className="button-row">
        <button
          type="button"
          className="primary"
          disabled={paper.trim().length === 0}
          onClick={() => {
            applyDocument((d) => ({
              ...d,
              fabrication: {
                ...d.fabrication,
                measuredPrintScalePercent: Number(scale.toFixed(2)),
                notes: d.fabrication.notes || paper,
              },
              physicalVerification: {
                verifiedAt: new Date().toISOString().slice(0, 10),
                paperDescription: paper,
                measuredEdgeLengthMm: measured,
                notes,
              },
            }), '记录实物验证');
            props.onDone();
          }}
        >
          保存并回写公差
        </button>
        <button type="button" onClick={props.onCancel}>取消</button>
      </div>
    </div>
  );
}
