/**
 * local-first 项目存储（ADR-004）。
 * 只保存 PaperBallDocument 本身：派生网格、BVH 和截图都可重新生成。
 */
import { migrateDocument } from '../domain/document.ts';
import type { PaperBallDocument } from '../domain/types.ts';

const DB_NAME = 'paper-ball';
const DB_VERSION = 1;
const STORE = 'projects';
const LAST_OPENED_KEY = 'paper-ball:last-opened';

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: string;
  readonly schemaVersion: string;
}

interface StoredProject extends ProjectSummary {
  readonly document: PaperBallDocument;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('无法打开 IndexedDB'));
  });
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    const request = run(transaction.objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 操作失败'));
    transaction.oncomplete = () => db.close();
  }));
}

export function isStorageAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

export async function saveProject(doc: PaperBallDocument): Promise<void> {
  const record: StoredProject = {
    id: doc.id,
    name: doc.name,
    updatedAt: doc.updatedAt,
    schemaVersion: doc.schemaVersion,
    document: doc,
  };
  await tx('readwrite', (store) => store.put(record) as IDBRequest<IDBValidKey>);
  try {
    localStorage.setItem(LAST_OPENED_KEY, doc.id);
  } catch {
    // 隐私模式下 localStorage 可能不可用，不影响主流程
  }
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const all = await tx('readonly', (store) => store.getAll() as IDBRequest<StoredProject[]>);
  return all
    .map(({ id, name, updatedAt, schemaVersion }) => ({ id, name, updatedAt, schemaVersion }))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export async function loadProject(id: string): Promise<PaperBallDocument | null> {
  const record = await tx('readonly', (store) => store.get(id) as IDBRequest<StoredProject | undefined>);
  if (!record) return null;
  return migrateDocument(record.document);
}

export async function deleteProject(id: string): Promise<void> {
  await tx('readwrite', (store) => store.delete(id) as IDBRequest<undefined>);
}

export function lastOpenedId(): string | null {
  try {
    return localStorage.getItem(LAST_OPENED_KEY);
  } catch {
    return null;
  }
}
