import { useEffect, useRef } from 'react';
import { SceneRenderer } from './three/SceneRenderer.ts';
import type { CameraSpec } from '../fabrication/types.ts';
import {
  selectInstance, setShowCarrier, setViewMode, useAppState, type ViewMode,
} from './store.ts';

let activeRenderer: SceneRenderer | null = null;

/** 供制作步骤使用的固定相机跳转（01-architecture.md §7 的相机书签） */
export function focusSceneCamera(spec: CameraSpec): void {
  activeRenderer?.focusCamera(spec);
}

export function resetSceneCamera(radiusMm: number): void {
  activeRenderer?.resetCamera(radiusMm);
}

const VIEW_MODES: { id: ViewMode; label: string }[] = [
  { id: 'paper', label: '纸张' },
  { id: 'skeleton', label: '骨架' },
  { id: 'diagnostic', label: '诊断' },
  { id: 'component', label: '分量' },
];

export function Viewport(): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<SceneRenderer | null>(null);

  const doc = useAppState((s) => s.doc);
  const model = useAppState((s) => s.model);
  const viewMode = useAppState((s) => s.viewMode);
  const showCarrier = useAppState((s) => s.showCarrier);
  const selectedInstanceId = useAppState((s) => s.selectedInstanceId);
  const computing = useAppState((s) => s.computing);
  const plan = useAppState((s) => s.plan);
  const activeStep = useAppState((s) => s.activeStep);
  const tab = useAppState((s) => s.tab);

  useEffect(() => {
    if (!containerRef.current) return undefined;
    const renderer = new SceneRenderer(containerRef.current);
    renderer.setPickHandler((id) => selectInstance(id));
    rendererRef.current = renderer;
    activeRenderer = renderer;
    return () => {
      renderer.dispose();
      rendererRef.current = null;
      activeRenderer = null;
    };
  }, []);

  const highlight = tab === 'fabricate' && plan
    ? plan.assemblySteps[activeStep]?.involvedInstanceIds ?? []
    : [];

  useEffect(() => {
    if (!rendererRef.current || !model) return;
    rendererRef.current.update(model, doc, {
      viewMode,
      showCarrier,
      selectedInstanceId,
      highlightInstanceIds: highlight,
    });
  }, [model, doc, viewMode, showCarrier, selectedInstanceId, highlight.join(',')]);

  const selected = model?.instances.find((i) => i.id === selectedInstanceId) ?? null;

  return (
    <div className="viewport">
      <div className="viewport-canvas" ref={containerRef} />
      <div className="viewport-toolbar">
        <div className="segmented">
          {VIEW_MODES.map((mode) => (
            <button
              key={mode.id}
              type="button"
              className={viewMode === mode.id ? 'active' : ''}
              onClick={() => setViewMode(mode.id)}
            >
              {mode.label}
            </button>
          ))}
        </div>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={showCarrier}
            onChange={(e) => setShowCarrier(e.target.checked)}
          />
          显示母体
        </label>
        <button type="button" onClick={() => resetSceneCamera(doc.carrier.circumradiusMm)}>
          复位视角
        </button>
      </div>
      {computing && <div className="viewport-badge">计算中…</div>}
      {selected && (
        <div className="viewport-selection">
          <strong>{selected.id}</strong>
          <span>锚点 {selected.seedAnchorId}</span>
          <span>颜色 #{selected.colorIndex}</span>
          <button type="button" onClick={() => selectInstance(null)}>取消选择</button>
        </div>
      )}
    </div>
  );
}
