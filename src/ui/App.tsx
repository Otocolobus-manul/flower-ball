import { useEffect } from 'react';
import { Viewport } from './Viewport.tsx';
import { DesignPanel } from './panels/DesignPanel.tsx';
import { DiagnosticsPanel } from './panels/DiagnosticsPanel.tsx';
import { GeneratePanel } from './panels/GeneratePanel.tsx';
import { FabricatePanel } from './panels/FabricatePanel.tsx';
import { ProjectsPanel } from './panels/ProjectsPanel.tsx';
import {
  redo, replaceDocument, setTab, undo, useAppState, type WorkspaceTab,
} from './store.ts';
import { lastOpenedId, loadProject } from '../storage/projects.ts';

const TABS: { id: WorkspaceTab; label: string }[] = [
  { id: 'design', label: '设计' },
  { id: 'generate', label: '自动生成' },
  { id: 'fabricate', label: '制作方案' },
  { id: 'projects', label: '项目' },
];

export function App(): JSX.Element {
  const tab = useAppState((s) => s.tab);
  const status = useAppState((s) => s.status);
  const dirty = useAppState((s) => s.dirty);
  const canUndo = useAppState((s) => s.past.length > 0);
  const canRedo = useAppState((s) => s.future.length > 0);
  const name = useAppState((s) => s.doc.name);

  useEffect(() => {
    const id = lastOpenedId();
    if (!id) return;
    void loadProject(id)
      .then((doc) => { if (doc) replaceDocument(doc, `恢复上次项目：${doc.name}`); })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <strong>Paper Ball</strong>
          <span>折纸嵌套花球设计器 · M1 端到端 Alpha</span>
        </div>
        <div className="doc-name">{name}{dirty ? ' *' : ''}</div>
        <div className="header-actions">
          <button type="button" disabled={!canUndo} onClick={undo}>撤销</button>
          <button type="button" disabled={!canRedo} onClick={redo}>重做</button>
        </div>
      </header>

      <main className="app-body">
        <aside className="left-panel">
          <nav className="tabs">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={tab === t.id ? 'active' : ''}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>
          {tab === 'design' && <DesignPanel />}
          {tab === 'generate' && <GeneratePanel />}
          {tab === 'fabricate' && <FabricatePanel />}
          {tab === 'projects' && <ProjectsPanel />}
        </aside>

        <div className="center">
          <Viewport />
        </div>

        <aside className="right-panel">
          <h2>诊断与指标</h2>
          <DiagnosticsPanel />
        </aside>
      </main>

      <footer className="app-footer">
        <span>{status}</span>
      </footer>
    </div>
  );
}
