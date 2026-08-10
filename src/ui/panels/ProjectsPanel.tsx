import { useEffect, useState } from 'react';
import {
  deleteProject, isStorageAvailable, listProjects, loadProject, type ProjectSummary,
} from '../../storage/projects.ts';
import {
  createCompoundDocument, createDefaultDocument, createFitDocument, createPrismDocument,
  createRhombiDocument, createSpikedDocument, createStackedDocument, documentFromJson,
  documentToJson,
} from '../../domain/document.ts';
import { downloadText, pickTextFile, slugify } from '../../storage/files.ts';
import { replaceDocument, saveCurrentProject, setStatus, useAppState } from '../store.ts';

export function ProjectsPanel(): JSX.Element {
  const doc = useAppState((s) => s.doc);
  const dirty = useAppState((s) => s.dirty);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = (): void => {
    if (!isStorageAvailable()) {
      setError('当前浏览器不支持 IndexedDB，项目无法保存在本地。可以改用 JSON 导入导出。');
      return;
    }
    listProjects().then(setProjects).catch((e) => setError(String(e)));
  };

  useEffect(refresh, []);

  return (
    <div className="panel-scroll">
      <div className="panel-section">
        <h3>本地项目</h3>
        <p className="section-note">
          local-first：无需账户与服务端，项目保存在浏览器 IndexedDB，并支持 JSON 导入导出（ADR-004）。
        </p>
        <div className="button-row wrap">
          <button
            type="button"
            className="primary"
            onClick={() => { void saveCurrentProject().then(refresh); }}
          >
            {dirty ? '保存当前项目 *' : '保存当前项目'}
          </button>
          <button
            type="button"
            onClick={() => replaceDocument(createDefaultDocument(`seed-${Date.now().toString(36)}`), '新建项目')}
          >
            新建（五边形框花球）
          </button>
          <button
            type="button"
            onClick={() => replaceDocument(createFitDocument(`fit-${Date.now().toString(36)}`), '新建 FIT')}
            title="五个互穿四面体：30 条直纸带，顶点靠端头折片互锁"
          >
            新建（五个互穿四面体）
          </button>
          <button
            type="button"
            onClick={() => replaceDocument(createCompoundDocument(`compound-${Date.now().toString(36)}`), '新建组合')}
            title="内层 12 个五边形框 + 外层 20 个三角形框；两族跨族互锁，母体半径 80 mm（R=48 时纸带宽度不够）"
          >
            新建（五边形 + 三角形组合）
          </button>
          <button
            type="button"
            onClick={() => replaceDocument(createRhombiDocument(`rhombi-${Date.now().toString(36)}`), '新建菱形')}
            title="30 个互穿菱形：第一个非正多边形单元，旋转对称阶 2 决定它只在 2 次棱轴上折叠"
          >
            新建（三十个互穿菱形）
          </button>
          <button
            type="button"
            onClick={() => replaceDocument(createSpikedDocument(`spiked-${Date.now().toString(36)}`), '新建尖角')}
            title="20 个尖角三角形：顶点交替落在内外两个半径上的简单闭合框，比默认花球还好折"
          >
            新建（二十个尖角三角形）
          </button>
          <button
            type="button"
            onClick={() => replaceDocument(createStackedDocument(`stacked-${Date.now().toString(36)}`), '新建堆叠')}
            title="20 根三次轴上各叠三个三角形：同一族的多个同心层，把单层框中间那个大洞填上；代价是球要做到 R = 80 mm"
          >
            新建（二十摞三角形）
          </button>
          <button
            type="button"
            onClick={() => replaceDocument(createPrismDocument('penta6', `prism-${Date.now().toString(36)}`), '新建五棱柱')}
            title="6 个五棱柱、90 条纸带：单元是 3D 棱骨架而不是平面框（2n 顶点、3n 条棱、处处 3 价）。目前最松的一个形状——R = 48 上 5 mm 纸带还有 +1.7 mm 折向余量"
          >
            新建（六个互穿五棱柱）
          </button>
          <button
            type="button"
            onClick={() => replaceDocument(createPrismDocument('tri10', `prism-${Date.now().toString(36)}`), '新建三棱柱')}
            title="10 个三棱柱、90 条纸带：参考照片里那种「六边形轮廓 + 中间一根竖杆」的斜棱柱。它压着线过，R = 60 上 5 mm 纸带只剩 +0.4 mm 余量"
          >
            新建（十个互穿三棱柱）
          </button>
          <button
            type="button"
            onClick={() => downloadText(`${slugify(doc.name)}.paperball.json`, documentToJson(doc), 'application/json')}
          >
            导出 JSON
          </button>
          <button
            type="button"
            onClick={() => {
              void pickTextFile().then((text) => {
                if (!text) return;
                try {
                  replaceDocument(documentFromJson(text), '导入 JSON');
                } catch (e) {
                  setStatus(`导入失败：${e instanceof Error ? e.message : String(e)}`);
                }
              });
            }}
          >
            导入 JSON
          </button>
        </div>
        {error && <div className="alert warning">{error}</div>}
      </div>

      <div className="panel-section">
        <h3>已保存（{projects.length}）</h3>
        {projects.length === 0 && <p className="hint">还没有保存过项目。</p>}
        <div className="project-list">
          {projects.map((p) => (
            <div className={`project${p.id === doc.id ? ' current' : ''}`} key={p.id}>
              <div>
                <strong>{p.name}</strong>
                <code>{p.id}</code>
                <span>{new Date(p.updatedAt).toLocaleString()} · schema {p.schemaVersion}</span>
              </div>
              <div className="button-row">
                <button
                  type="button"
                  onClick={() => {
                    void loadProject(p.id).then((loaded) => {
                      if (loaded) replaceDocument(loaded, `打开 ${loaded.name}`);
                    });
                  }}
                >
                  打开
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => { void deleteProject(p.id).then(refresh); }}
                >
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
