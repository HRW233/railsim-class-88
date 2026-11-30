/**
 * Local save files. No cloud, no accounts: a JSON document in localStorage plus
 * optional download/upload handled by the UI.
 */

import type { SimWorld } from './world';

export type SaveGame = ReturnType<SimWorld['exportSave']>;

const KEY = 'railsim.save.v1';

export function saveToLocalStorage(world: SimWorld): SaveGame {
  const save = world.exportSave();
  try {
    localStorage.setItem(KEY, JSON.stringify(save));
  } catch {
    // Storage can be unavailable in private mode; the UI reports the error.
  }
  return save;
}

export function loadFromLocalStorage(): SaveGame | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SaveGame;
    if (parsed.version !== 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearLocalSave(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

export function downloadSave(save: SaveGame): void {
  const blob = new Blob([JSON.stringify(save, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `railsim-${save.scenarioId}-${Math.round(save.timeS)}s.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export function parseSave(text: string): SaveGame | null {
  try {
    const parsed = JSON.parse(text) as SaveGame;
    if (parsed.version !== 1 || typeof parsed.scenarioId !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}
