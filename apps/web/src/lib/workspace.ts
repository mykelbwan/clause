import { TEMPLATES, encodeOpeningHex } from '@clause/abi3';

export interface WorkspaceContractFile {
  id: string;
  name: string;
  presetId: string;
  source: string;
  activeProfileId: string;
  updatedAt: string;
}

export interface WorkspaceParamProfile {
  id: string;
  name: string;
  contractId: string;
  params: Record<string, string | boolean>;
  updatedAt: string;
}

export interface WorkspaceOpeningArtifact {
  id: string;
  name: string;
  openingHex: string;
  address?: string;
  codeId?: string;
  createdAt: string;
}

export interface WorkspaceState {
  version: 1;
  activeFileId: string;
  files: WorkspaceContractFile[];
  profiles: WorkspaceParamProfile[];
  artifacts: WorkspaceOpeningArtifact[];
}

export interface WorkspaceBundle {
  format: 'clause-workspace-bundle';
  version: 1;
  exportedAt: string;
  workspace: WorkspaceState;
}

const DB_NAME = 'clause-workspace-db';
const DB_STORE = 'state';
const DB_KEY = 'active-workspace';
const LS_KEY = 'clause-workspace-v1';

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function createDefaultWorkspace(): WorkspaceState {
  const now = new Date().toISOString();
  const budget = TEMPLATES[0]!;
  const fileId = 'file-budget';
  const devProfileId = 'prof-budget-dev';
  const mainProfileId = 'prof-budget-mainnet';

  return {
    version: 1,
    activeFileId: fileId,
    files: [
      {
        id: fileId,
        name: budget.filename,
        presetId: budget.id,
        source: budget.source,
        activeProfileId: devProfileId,
        updatedAt: now
      }
    ],
    profiles: [
      {
        id: devProfileId,
        name: 'dev',
        contractId: fileId,
        params: { ...budget.defaultParams },
        updatedAt: now
      },
      {
        id: mainProfileId,
        name: 'mainnet',
        contractId: fileId,
        params: { ...budget.defaultParams },
        updatedAt: now
      }
    ],
    artifacts: [
      {
        id: 'art-budget-default',
        name: 'budget.opening.json',
        openingHex: encodeOpeningHex(budget.defaultOpening),
        createdAt: now
      }
    ]
  };
}

export function addContractFile(
  ws: WorkspaceState,
  name: string,
  source: string,
  presetId: string,
  params: Record<string, string | boolean>,
  cloneProfilesFromId?: string
): { workspace: WorkspaceState; fileId: string } {
  const now = new Date().toISOString();
  const fileId = makeId('file');
  const cleanName = name.endsWith('.pruv') ? name : `${name}.pruv`;

  const sourceContractId = cloneProfilesFromId ?? ws.activeFileId;
  const sourceFile = ws.files.find((f) => f.id === sourceContractId);
  const sourceProfiles = ws.profiles.filter((p) => p.contractId === sourceContractId);
  const samePreset = sourceFile?.presetId === presetId;

  const newProfiles: WorkspaceParamProfile[] = [];
  let activeProfileId = '';

  if (sourceProfiles.length > 0) {
    for (const sp of sourceProfiles) {
      const pid = makeId('prof');
      const isCurrent = sp.id === sourceFile?.activeProfileId;
      if (isCurrent) activeProfileId = pid;
      newProfiles.push({
        id: pid,
        name: sp.name,
        contractId: fileId,
        params: isCurrent || !samePreset ? { ...params } : { ...sp.params },
        updatedAt: now
      });
    }
    if (!activeProfileId) {
      activeProfileId = newProfiles[0]!.id;
    }
  } else {
    activeProfileId = makeId('prof');
    newProfiles.push({
      id: activeProfileId,
      name: 'dev',
      contractId: fileId,
      params: { ...params },
      updatedAt: now
    });
  }

  const next: WorkspaceState = {
    ...ws,
    activeFileId: fileId,
    files: [
      ...ws.files,
      { id: fileId, name: cleanName, presetId, source, activeProfileId, updatedAt: now }
    ],
    profiles: [...ws.profiles, ...newProfiles]
  };
  return { workspace: next, fileId };
}

export function renameContractFile(ws: WorkspaceState, fileId: string, newName: string): WorkspaceState {
  const trimmed = newName.trim();
  if (!trimmed) return ws;
  const clean = trimmed.endsWith('.pruv') ? trimmed : `${trimmed}.pruv`;
  const now = new Date().toISOString();
  return {
    ...ws,
    files: ws.files.map((f) => (f.id === fileId ? { ...f, name: clean, updatedAt: now } : f))
  };
}

export function duplicateContractFile(ws: WorkspaceState, fileId: string): WorkspaceState {
  const src = ws.files.find((f) => f.id === fileId);
  if (!src) return ws;
  const base = src.name.replace(/\.pruv$/, '');
  const activeProf = ws.profiles.find((p) => p.id === src.activeProfileId);
  return addContractFile(ws, `${base}.copy.pruv`, src.source, src.presetId, activeProf?.params ?? {}, fileId)
    .workspace;
}

export function deleteContractFile(ws: WorkspaceState, fileId: string): WorkspaceState {
  if (ws.files.length <= 1) return ws;
  const files = ws.files.filter((f) => f.id !== fileId);
  const profiles = ws.profiles.filter((p) => p.contractId !== fileId);
  const activeFileId = ws.activeFileId === fileId ? files[0]!.id : ws.activeFileId;
  return { ...ws, activeFileId, files, profiles };
}

export function addParamProfile(
  ws: WorkspaceState,
  contractId: string,
  name: string,
  params: Record<string, string | boolean>
): WorkspaceState {
  const trimmed = name.trim();
  if (!trimmed) return ws;
  const now = new Date().toISOString();
  const existing = ws.profiles.find(
    (p) => p.contractId === contractId && p.name.toLowerCase() === trimmed.toLowerCase()
  );
  if (existing) {
    return {
      ...ws,
      files: ws.files.map((f) => (f.id === contractId ? { ...f, activeProfileId: existing.id, updatedAt: now } : f)),
      profiles: ws.profiles.map((p) =>
        p.id === existing.id ? { ...p, name: trimmed, params: { ...params }, updatedAt: now } : p
      )
    };
  }
  const profileId = makeId('prof');
  return {
    ...ws,
    files: ws.files.map((f) => (f.id === contractId ? { ...f, activeProfileId: profileId, updatedAt: now } : f)),
    profiles: [
      ...ws.profiles,
      { id: profileId, name: trimmed, contractId, params: { ...params }, updatedAt: now }
    ]
  };
}

export function saveOpeningArtifact(
  ws: WorkspaceState,
  name: string,
  openingHex: string,
  extra?: { address?: string; codeId?: string }
): WorkspaceState {
  const trimmed = name.trim() || 'contract.opening.json';
  const clean = trimmed.endsWith('.opening.json') ? trimmed : `${trimmed}.opening.json`;
  const artifact: WorkspaceOpeningArtifact = {
    id: makeId('art'),
    name: clean,
    openingHex,
    address: extra?.address,
    codeId: extra?.codeId,
    createdAt: new Date().toISOString()
  };
  return {
    ...ws,
    artifacts: [artifact, ...ws.artifacts].slice(0, 32)
  };
}

export function exportWorkspaceBundle(ws: WorkspaceState): string {
  const bundle: WorkspaceBundle = {
    format: 'clause-workspace-bundle',
    version: 1,
    exportedAt: new Date().toISOString(),
    workspace: ws
  };
  return JSON.stringify(bundle, null, 2);
}

export function importWorkspaceBundle(rawJson: string): WorkspaceState {
  const parsed = JSON.parse(rawJson) as Partial<WorkspaceBundle>;
  if (
    parsed.format !== 'clause-workspace-bundle' ||
    parsed.version !== 1 ||
    !parsed.workspace ||
    !Array.isArray(parsed.workspace.files) ||
    parsed.workspace.files.length === 0
  ) {
    throw new Error('Invalid Clause workspace bundle JSON (expected format "clause-workspace-bundle" v1).');
  }
  const ws = parsed.workspace;
  const activeExists = ws.files.some((f) => f.id === ws.activeFileId);
  return {
    version: 1,
    activeFileId: activeExists ? ws.activeFileId : ws.files[0]!.id,
    files: ws.files.map((f) => ({ ...f })),
    profiles: Array.isArray(ws.profiles) ? ws.profiles.map((p) => ({ ...p, params: { ...p.params } })) : [],
    artifacts: Array.isArray(ws.artifacts) ? ws.artifacts.map((a) => ({ ...a })) : []
  };
}

function openWorkspaceDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

export async function loadWorkspace(): Promise<WorkspaceState> {
  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openWorkspaceDb();
      const loaded = await new Promise<WorkspaceState | undefined>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readonly');
        const req = tx.objectStore(DB_STORE).get(DB_KEY);
        req.onsuccess = () => resolve(req.result as WorkspaceState | undefined);
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (loaded && loaded.version === 1 && Array.isArray(loaded.files) && loaded.files.length > 0) {
        return loaded;
      }
    } catch {
      // Fallback to localStorage below
    }
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as WorkspaceState;
        if (parsed && parsed.version === 1 && Array.isArray(parsed.files) && parsed.files.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Ignore corrupt storage
    }
  }

  return createDefaultWorkspace();
}

export async function persistWorkspace(ws: WorkspaceState): Promise<void> {
  const snapshot: WorkspaceState = JSON.parse(JSON.stringify(ws)) as WorkspaceState;

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openWorkspaceDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        const req = tx.objectStore(DB_STORE).put(snapshot, DB_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
      db.close();
      return;
    } catch {
      // Fallback to localStorage below
    }
  }

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(snapshot));
    } catch {
      // Ignore quota errors
    }
  }
}
