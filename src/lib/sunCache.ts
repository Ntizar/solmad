import type { SunState } from './types';

export interface CachedSunState extends SunState {
  id: number;
  key: string;
  updatedAt: string;
}

const LOCAL_KEY = 'solmad:sunCache:v1';

function readLocal(): Map<string, CachedSunState> {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    const rows = raw ? JSON.parse(raw) as CachedSunState[] : [];
    return new Map(rows.map((row) => [row.key, row]));
  } catch {
    return new Map();
  }
}

function writeLocal(map: Map<string, CachedSunState>) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify([...map.values()].slice(-1200)));
  } catch { /* ignore */ }
}

export function getLocalSunCache(key: string) {
  return readLocal().get(key) ?? null;
}

export function setLocalSunCache(row: CachedSunState) {
  const map = readLocal();
  map.set(row.key, row);
  writeLocal(map);
}
