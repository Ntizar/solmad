import { AnimatePresence } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { Intro } from './components/Intro';
import { MapView, flyToTerraza } from './components/MapView';
import { TimeWheel } from './components/TimeWheel';
import { DetailPanel } from './components/DetailPanel';
import { SurpriseButton } from './components/SurpriseButton';
import { FloatingTimeControl } from './components/FloatingTimeControl';
import { LocationButton } from './components/LocationButton';
import { MeNowBadge } from './components/MeNowBadge';
import { SolarProgressBadge } from './components/SolarProgressBadge';
import { SunCounterBadge } from './components/SunCounterBadge';
import { useAppStore } from './store/useAppStore';
import { loadTerrazas } from './lib/terrazas';
import { loadHuellas } from './lib/huellas';
import { loadSolarMatrix, madridMinutes, statesForTerrazas, type SolarMatrix } from './lib/solarMatrix';
import { fetchBuildings } from './lib/buildings';
import { enrichBuildingsAlturas } from './lib/buildings';
import { shadowsApi } from './workers/shadowsClient';
import type { BuildingPoly, Terraza } from './lib/types';
import { getLocalSunCache, setLocalSunCache, type CachedSunState } from './lib/sunCache';

const GEO_CACHE_KEY = 'solmad:userLocation:v1';
const QUICK_LIMIT = 220;
const MAX_BACKGROUND_COMPUTE = 36;

function dist2(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const dx = a.lng - b.lng;
  const dy = a.lat - b.lat;
  return dx * dx + dy * dy;
}

function sunCacheKey(terrazaId: number, date: Date) {
  // La versión del motor va en la clave: los aciertos de la heurística vieja
  // (`facade-v1`) no se vuelven a leer nunca, ni en localStorage ni en el servidor.
  const mins = Math.round(madridMinutes(date) / 15) * 15;
  return `${MOTOR_VERSION}|${diaMadrid(date)}|${terrazaId}|${mins}`;
}

// ---- Caché local de estados, atada al DÍA CONCRETO y a la versión del motor ----
// Antes la clave era `q|<terraza>|<franja>`: sin día, sin año y sin versión. Un
// estado calculado en enero se pintaba en julio y, medido, el 48 % de las
// terrazas cambia de estado entre el 9-dic y el 21-jun a la misma hora. Ahora la
// clave lleva la fecha de Madrid y la versión del motor: si algo cambia, la caché
// vieja deja de leerse en vez de mentir.
const QUICK_CACHE_KEY = 'solmad:quickSun:v2';
const QUICK_SLOT_MIN = 30;
const MOTOR_VERSION = 'rayo-v2';

/** YYYY-MM-DD en hora de Madrid (no la del visitante). */
function diaMadrid(date: Date): string {
  const mins = madridMinutes(date);
  const d = new Date(date.getTime() + mins * 60000);
  return d.toISOString().slice(0, 10);
}

function quickSlotIndex(date: Date): number {
  const mins = madridMinutes(date);
  return Math.min(47, Math.round(mins / QUICK_SLOT_MIN));
}
function readQuickCache(): Record<string, number> {
  try {
    const raw = localStorage.getItem(QUICK_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}
function writeQuickCache(map: Record<string, number>) {
  try {
    const hoy = diaMadrid(new Date());
    // Tirar los días anteriores: la caché sólo sirve para hoy.
    for (const k of Object.keys(map)) {
      const partes = k.split('|');
      if (partes[1] !== hoy) delete map[k];
    }
    const keys = Object.keys(map);
    if (keys.length > 6000) { for (const k of keys.slice(0, 1000)) delete map[k]; }
    localStorage.setItem(QUICK_CACHE_KEY, JSON.stringify(map));
  } catch { /* quota */ }
}
/** clave del quick: motor + día + terraza + franja */
function quickCacheKey(terrazaId: number, date: Date) {
  return `${MOTOR_VERSION}|${diaMadrid(date)}|${terrazaId}|${quickSlotIndex(date)}`;
}

function toCachedSunState(id: number, key: string, state: CachedSunState | any): CachedSunState {
  return { id, key, ...state, updatedAt: new Date().toISOString() };
}

function uniqueById(items: Terraza[]) {
  const seen = new Set<number>();
  return items.filter((t) => {
    if (seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
}

export function App() {
  const introDone = useAppStore((s) => s.introDone);
  const terrazas = useAppStore((s) => s.terrazas);
  const buildingsLoaded = useAppStore((s) => s.buildingsLoaded);
  const setTerrazas = useAppStore((s) => s.setTerrazas);
  const setBuildings = useAppStore((s) => s.setBuildings);
  const setBuildingsLoaded = useAppStore((s) => s.setBuildingsLoaded);
  const mergeSunStates = useAppStore((s) => s.mergeSunStates);
  const setQuickSun = useAppStore((s) => s.setQuickSun);
  const resetSunStates = useAppStore((s) => s.resetSunStates);
  const visibleIds = useAppStore((s) => s.visibleIds);
  const visibleBbox = useAppStore((s) => s.visibleBbox);
  const selectedId = useAppStore((s) => s.selectedId);
  const userLocation = useAppStore((s) => s.userLocation);
  const sunStateCache = useAppStore((s) => s.sunStateCache);
  const setSunStateCacheEntries = useAppStore((s) => s.setSunStateCacheEntries);
  const setRibbonCache = useAppStore((s) => s.setRibbonCache);
  const setSelectedPending = useAppStore((s) => s.setSelectedPending);
  const setSolarProgress = useAppStore((s) => s.setSolarProgress);
  const setGeoStatus = useAppStore((s) => s.setGeoStatus);
  const selectedDate = useAppStore((s) => s.selectedDate);
  const buildings = useAppStore((s) => s.buildings);
  const [appStarted, setAppStarted] = useState(false);
  // Matriz solar precalculada (sol/sombra de todas las terrazas por franja).
  const matrixRef = useRef<SolarMatrix | null>(null);

  const fullDebRef = useRef<number | null>(null);
  const quickDebRef = useRef<number | null>(null);
  const fullSeqRef = useRef(0);
  const quickSeqRef = useRef(0);
  const selectedSeqRef = useRef(0);
  const buildingSeqRef = useRef(0);

  // Hidrata ubicación concedida/caché. La petición nueva queda solo en LocationButton.
  useEffect(() => {
    if (!introDone) return;
    setAppStarted(true);
    // 1) Restaura desde localStorage (sobrevive a reloads en Vercel mientras se concede el permiso)
    try {
      const cached = localStorage.getItem(GEO_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed.lat === 'number' && typeof parsed.lng === 'number' && Date.now() - (parsed.t ?? 0) < 7 * 24 * 60 * 60 * 1000) {
          useAppStore.getState().setUserLocation({ lat: parsed.lat, lng: parsed.lng });
        }
      }
    } catch { /* ignore */ }
    if (!window.isSecureContext || !('geolocation' in navigator)) { setGeoStatus('unavailable'); return; }
    if (!navigator.permissions?.query) return;

    navigator.permissions.query({ name: 'geolocation' as PermissionName }).then((permission) => {
      if (permission.state !== 'granted') {
        if (permission.state === 'denied') setGeoStatus('denied');
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          useAppStore.getState().setUserLocation(loc);
          setGeoStatus('granted');
          try { localStorage.setItem(GEO_CACHE_KEY, JSON.stringify({ ...loc, t: Date.now() })); } catch { /* ignore */ }
        },
        (err) => { setGeoStatus(err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable'); },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 }
      );
    }).catch(() => undefined);
  }, [introDone, setGeoStatus]);

  // Deep-link: ?t=ID al cargar selecciona y vuela; cambios en selectedId actualizan la URL.
  const setSelectedIdAction = useAppStore((s) => s.setSelectedId);
  const deepLinkAppliedRef = useRef(false);
  useEffect(() => {
    if (deepLinkAppliedRef.current) return;
    if (terrazas.length === 0) return;
    try {
      const params = new URLSearchParams(window.location.search);
      const raw = params.get('t');
      if (!raw) { deepLinkAppliedRef.current = true; return; }
      const id = Number(raw);
      const t = terrazas.find((x) => x.id === id);
      if (t) {
        setSelectedIdAction(id);
        flyToTerraza(t);
      }
      deepLinkAppliedRef.current = true;
    } catch { deepLinkAppliedRef.current = true; }
  }, [terrazas, setSelectedIdAction]);

  useEffect(() => {
    if (!deepLinkAppliedRef.current) return; // evita pisar el ?t inicial antes de aplicarlo
    try {
      const url = new URL(window.location.href);
      if (selectedId == null) url.searchParams.delete('t');
      else url.searchParams.set('t', String(selectedId));
      window.history.replaceState({}, '', url);
    } catch { /* ignore */ }
  }, [selectedId]);

  const startApp = () => {
    setAppStarted(true);
  };

  function targetBbox() {
    const selected = selectedId != null ? terrazas.find((t) => t.id === selectedId) : null;
    const center = selected ?? userLocation;
    if (center) {
      const pad = selected ? 0.0045 : 0.008;
      return [center.lat - pad, center.lng - pad, center.lat + pad, center.lng + pad] as [number, number, number, number];
    }
    if (visibleBbox) {
      const [south, west, north, east] = visibleBbox;
      const lat = (south + north) / 2;
      const lng = (west + east) / 2;
      const pad = 0.008;
      return [lat - pad, lng - pad, lat + pad, lng + pad] as [number, number, number, number];
    }
    return null;
  }

  // 1) Cargar terrazas + huellas en paralelo. Los edificios se descargan por zona.
  useEffect(() => {
    (async () => {
      const [ts, hs] = await Promise.all([loadTerrazas(), loadHuellas()]);
      useAppStore.getState().setHuellas(hs);
      setTerrazas(ts);
    })();
  }, [setTerrazas]);

  // 1b) Registrar huellas en el worker cuando esten disponibles (motor v2).
  const huellas = useAppStore((s) => s.huellas);
  useEffect(() => {
    if (!huellas || terrazas.length === 0) return;
    shadowsApi().setHuellas(huellas as any).catch((err) =>
      console.warn('[solmad] No se pudieron registrar huellas:', err)
    );
  }, [huellas, terrazas]);

  // 1c) MATRIZ PRECALCULADA (public/solar-matrix.bin): pinta las 6.200 terrazas
  //     al instante, sin edificios ni worker. Es respuesta visual inmediata;
  //     el motor en vivo sigue refinando por encima cuando llega su turno.
  //     Se registra más abajo, DESPUÉS del resetSunStates: así el reset por
  //     cambio de hora no borra el pintado de la matriz.

  // 2) En cuanto hay terrazas, inicializa workers. Sin edificios no se pinta sol:
  // los marcadores quedan pendientes hasta que llegue al menos un tile de la zona.
  useEffect(() => {
    if (terrazas.length === 0 || buildingsLoaded) return;
    (async () => {
      await shadowsApi().setBuildings([], -3.7038, 40.4168);
      setBuildingsLoaded(true);
    })();
  }, [terrazas, buildingsLoaded, setBuildingsLoaded]);

  // 3) Edificios por zona, progresivos. El primer tile disponible habilita
  // estimación de fachada; el resto sólo refina sin bloquear al usuario.
  useEffect(() => {
    if (terrazas.length === 0) return;
    const bboxTarget = targetBbox();
    if (!bboxTarget) return;
    const seq = ++buildingSeqRef.current;
    const [southRaw, westRaw, northRaw, eastRaw] = bboxTarget;
    const south = Math.max(40.30, southRaw - 0.004);
    const north = Math.min(40.55, northRaw + 0.004);
    const west = Math.max(-3.85, westRaw - 0.004);
    const east = Math.min(-3.52, eastRaw + 0.004);
    const originLng = (west + east) / 2;
    const originLat = (south + north) / 2;
    const cancelToken = { cancelled: false };
    let partialQueue = Promise.resolve();
    // Si los edificios vienen del tileset estático del Ayto., ya traen altura
    // oficial: no hace falta el enriquecido extra por red.
    let fuenteEstatica = false;
    (async () => {
      const api = shadowsApi();
      // Reindexado con coalescencia: el motor reconstruye su índice de muros
      // entero en cada llamada, así que conviene hacerlo pocas veces y con el
      // máximo de edificios, no una por tile.
      let pendiente: BuildingPoly[] | null = null;
      let flushTimer = 0;
      const flush = () => {
        flushTimer = 0;
        if (!pendiente || seq !== buildingSeqRef.current) return;
        const snapshot = pendiente;
        pendiente = null;
        partialQueue = partialQueue
          .then(async () => {
            if (seq !== buildingSeqRef.current) return;
            await api.setBuildings(snapshot, originLng, originLat);
            if (seq !== buildingSeqRef.current) return;
            setBuildings(snapshot);
          })
          .catch((err) => console.warn('[solmad] No se pudo reindexar edificios:', err));
      };
      try {
        // Los edificios no están en el camino crítico del primer pintado: la
        // matriz del día ya da el color de las 6.202 terrazas. Se espera a que
        // el mapa esté pintado antes de disparar teselas y reindexado.
        await new Promise((r) => window.setTimeout(r, 900));
        if (seq !== buildingSeqRef.current) return;
        const fetched = await fetchBuildings([south, west, north, east], {
          signal: cancelToken,
          onSource: (src) => { if (src === 'estatico') fuenteEstatica = true; },
          onProgress: (done, total) => {
            if (seq !== buildingSeqRef.current) return;
            setSolarProgress({ phase: 'buildings', done, total, message: 'Cargando edificios cercanos' });
          },
          onPartial: (partial) => {
            // Se guarda SÓLO la última foto y se reindexa como mucho cada 600 ms.
            // Antes se hacía una vez por tile: abrir el mapa en zoom ciudad
            // reconstruía el índice del motor (y repintaba las sombras) 16 veces
            // seguidas, y ahí se iba el frame.
            pendiente = partial.slice();
            if (!flushTimer) flushTimer = window.setTimeout(flush, 600);
          }
        });
        if (seq !== buildingSeqRef.current) return;
        if (flushTimer) { window.clearTimeout(flushTimer); flushTimer = 0; }
        flush();
        await partialQueue;
        if (seq !== buildingSeqRef.current) return;
        // Enriquece alturas con datos oficiales del Ayto. (CC BY 4.0), no bloqueante:
        // reindexa al final con las alturas reales para sombras 3D más fieles.
        // Bbox acotado al centro de la vista (el servicio limita a ~8000 features).
        // Si el tileset estático ya traía altura oficial, nos lo saltamos.
        if (fuenteEstatica) {
          setSolarProgress({ phase: 'idle', done: 1, total: 1, message: '' });
          return;
        }
        try {
          const enrichBbox: [number, number, number, number] = [
            Math.max(south, originLat - 0.004),
            Math.max(west, originLng - 0.006),
            Math.min(north, originLat + 0.004),
            Math.min(east, originLng + 0.006),
          ];
          const enriched = await enrichBuildingsAlturas(fetched, enrichBbox);
          if (seq !== buildingSeqRef.current) return;
          if (enriched.length === fetched.length && enriched.length > 0) {
            await api.setBuildings(enriched, originLng, originLat);
            setBuildings(enriched);
          }
        } catch { /* mantener alturas OSM */ }
        setSolarProgress({ phase: 'idle', done: 1, total: 1, message: '' });
      } catch (err) {
        console.warn('[solmad] Overpass falló, usando modo sin sombras:', err);
        setSolarProgress({ phase: 'idle', done: 0, total: 0, message: '' });
      }
    })();
    return () => { cancelToken.cancelled = true; };
  }, [terrazas, visibleBbox, selectedId, userLocation, setBuildings, setSolarProgress]);

  const computeTargets = () => {
    const visibleSet = new Set(visibleIds);
    const visible = terrazas.filter((t) => visibleSet.has(t.id));
    const selected = selectedId != null ? terrazas.find((t) => t.id === selectedId) : null;
    const nearby = userLocation
      ? [...terrazas].sort((a, b) => dist2(a, userLocation) - dist2(b, userLocation)).slice(0, 10)
      : [];
    const fallback = visible.length ? visible : terrazas.slice(0, 120);
    return uniqueById([...(selected ? [selected] : []), ...nearby, ...fallback]).slice(0, QUICK_LIMIT);
  };

  // 4) Primera respuesta visible. MOTOR v2: si hay huellas registradas,
  //    quickForHuellas evalua 4 muestras por terraza (>=25% soleada = sol).
  //    Fallback: fachada del edificio mas cercano (v1).
  useEffect(() => {
    if (!buildingsLoaded || terrazas.length === 0) return;
    const targets = computeTargets();
    if (targets.length === 0) return;
    const seq = ++quickSeqRef.current;
    // Base = matriz precalculada. Si cubre las terrazas, ya hay color pintado:
    // no lo borramos mientras el motor en vivo se pone al día (y si la matriz
    // cubre una terraza, el motor en vivo no la pisa: datos oficiales completos).
    const matrixBase = matrixRef.current ? statesForTerrazas(matrixRef.current, terrazas, selectedDate) : null;
    if (!matrixBase) setQuickSun(null);
    if (quickDebRef.current) clearTimeout(quickDebRef.current);
    quickDebRef.current = window.setTimeout(async () => {
      const api = shadowsApi();
      const qCache = readQuickCache();
      // 1) Respuesta inmediata: estados cacheados para HOY (día + versión + franja).
      const cachedU = new Uint8Array(targets.length);
      cachedU.fill(255);
      let cachedCount = 0;
      targets.forEach((t, index) => {
        const v = qCache[quickCacheKey(t.id, selectedDate)];
        if (v !== undefined) { cachedU[index] = v; cachedCount++; }
      });
      // Buffer sobre terrazas (pintado incrementalmente).
      const u0 = new Uint8Array(terrazas.length);
      u0.fill(255);
      if (matrixBase) u0.set(matrixBase);
      if (cachedCount > 0) {
        targets.forEach((t, index) => {
          if (cachedU[index] === 255) return;
          const g = terrazas.findIndex((x) => x.id === t.id);
          if (g >= 0) u0[g] = cachedU[index];
        });
        setQuickSun(u0);
      }
      // 2) Calcular solo los que faltan (o todos si no hay caché) y perseguir.
      const missing = targets.filter((t, index) => {
        if (cachedU[index] !== 255) return false;
        if (!matrixBase) return true;
        const g = terrazas.findIndex((x) => x.id === t.id);
        return g < 0 || matrixBase[g] === 255; // ya cubierto por la matriz: no recalcular
      });
      if (missing.length > 0) {
        let partial: Uint8Array;
        try {
          partial = huellas
            ? await (api as any).quickForHuellas(missing, selectedDate.toISOString())
            : await api.facadeQuickFor(missing, selectedDate.toISOString());
        } catch {
          partial = await api.facadeQuickFor(missing, selectedDate.toISOString());
        }
        if (seq !== quickSeqRef.current) return;
        missing.forEach((t, index) => {
          const g = terrazas.findIndex((x) => x.id === t.id);
          if (g < 0) return;
          u0[g] = partial[index];
          qCache[quickCacheKey(t.id, selectedDate)] = partial[index];
        });
        writeQuickCache(qCache);
        setQuickSun(u0);
      }
    }, 100);
    return () => { if (quickDebRef.current) clearTimeout(quickDebRef.current); };
  }, [selectedDate, terrazas, buildingsLoaded, buildings, visibleIds, selectedId, userLocation, huellas, setQuickSun]);

  // 5) Refinamiento acotado en background. No calcula toda la ciudad ni bloquea la UI.
  useEffect(() => {
    if (!buildingsLoaded || terrazas.length === 0 || buildings.length === 0) return;
    const targets = computeTargets().slice(0, MAX_BACKGROUND_COMPUTE);
    if (targets.length === 0) return;
    const seq = ++fullSeqRef.current;
    if (fullDebRef.current) clearTimeout(fullDebRef.current);
    fullDebRef.current = window.setTimeout(async () => {
      const cachedEntries: Array<[number, CachedSunState]> = [];
      const missing: Terraza[] = [];
      for (const t of targets) {
        const key = sunCacheKey(t.id, selectedDate);
        const cached = sunStateCache.get(key) as CachedSunState | undefined || getLocalSunCache(key);
        if (cached) cachedEntries.push([t.id, cached]);
        else missing.push(t);
      }
      setSolarProgress({ phase: 'solar', done: cachedEntries.length, total: targets.length, message: 'Ajustando terrazas visibles' });
      if (cachedEntries.length) mergeSunStates(cachedEntries);
      // Ojo: aquí había una caché EN EL SERVIDOR (`data/sun-cache.json`, escrita
      // por /api/sun-cache vía GitHub) que se servía antes de calcular. Estaba
      // llena de respuestas de la heurística de fachada y de mayo: se contestaba
      // con una estimación vieja en vez de calcular. Eliminada: el estado de una
      // terraza se calcula con el motor, y si no hay motor, no hay color.
      if (missing.length === 0) {
        setSolarProgress({ phase: 'idle', done: targets.length, total: targets.length, message: '' });
        return;
      }
      const api = shadowsApi();
      const states = huellas
        ? await (api as any).computeForHuellas(missing, selectedDate.toISOString())
        : await api.facadeStateFor(missing, selectedDate.toISOString());
      if (seq !== fullSeqRef.current) return;
      const entries: Array<[number, typeof states[number]]> = [];
      const cacheRows: CachedSunState[] = [];
      missing.forEach((t, i) => {
        const key = sunCacheKey(t.id, selectedDate);
        const row = toCachedSunState(t.id, key, states[i]);
        entries.push([t.id, states[i]]);
        cacheRows.push(row);
        setLocalSunCache(row);
      });
      setSunStateCacheEntries(cacheRows.map((row) => [row.key, row]));
      mergeSunStates(entries);
      setSolarProgress({ phase: 'idle', done: targets.length, total: targets.length, message: '' });
    }, 260);
    return () => { if (fullDebRef.current) clearTimeout(fullDebRef.current); };
  }, [selectedDate, terrazas, buildingsLoaded, buildings, visibleIds, selectedId, userLocation, huellas, sunStateCache, mergeSunStates, setSunStateCacheEntries]);

  useEffect(() => {
    resetSunStates();
  }, [selectedDate, resetSunStates]);

  // 6) MATRIZ PRECALCULADA: va DESPUÉS del reset para que el cambio de hora no
  //    deje el mapa en blanco. Colorea las 6.200 terrazas en el acto (lookup
  //    O(1) en 12 bytes por terraza), sin edificios, sin worker y sin red extra
  //    más allá de un fichero de ~97 KB que además ya está en caché.
  useEffect(() => {
    if (terrazas.length === 0) return;
    let cancel = false;
    (async () => {
      const matrix = matrixRef.current ?? await loadSolarMatrix();
      if (!matrix || cancel) return;
      matrixRef.current = matrix;
      setQuickSun(statesForTerrazas(matrix, terrazas, selectedDate));
      setSolarProgress({ phase: 'idle', done: 1, total: 1, message: '' });
    })();
    return () => { cancel = true; };
  }, [terrazas, selectedDate, setQuickSun, setSolarProgress]);

  useEffect(() => {
    if (!buildingsLoaded || selectedId == null || buildings.length === 0) return;
    const terraza = terrazas.find((t) => t.id === selectedId);
    if (!terraza) return;
    const seq = ++selectedSeqRef.current;
    const stateKey = sunCacheKey(terraza.id, selectedDate);
    const dayKey = `${terraza.id}|${selectedDate.toDateString()}`;
    const cached = sunStateCache.get(stateKey) || getLocalSunCache(stateKey);
    setSelectedPending(!cached);
    if (!cached) setSolarProgress({ phase: 'selected', done: 0, total: 1, message: 'Calculando este bar' });
    if (cached) mergeSunStates([[terraza.id, cached]]);
    (async () => {
      try {
        if (!cached) {
          const [state] = huellas
            ? await (shadowsApi() as any).computeForHuellas([terraza], selectedDate.toISOString())
            : await shadowsApi().facadeStateFor([terraza], selectedDate.toISOString());
          if (seq !== selectedSeqRef.current) return;
          const row = toCachedSunState(terraza.id, stateKey, state);
          setLocalSunCache(row);
          setSunStateCacheEntries([[stateKey, row]]);
          mergeSunStates([[terraza.id, row]]);
        }
        const ribbon = await shadowsApi().ribbonFor(terraza, selectedDate.toISOString());
        if (seq !== selectedSeqRef.current) return;
        setRibbonCache(dayKey, ribbon);
        useAppStore.getState().updateSunState(terraza.id, { ribbon });
      } finally {
        if (seq === selectedSeqRef.current) setSelectedPending(false);
        if (seq === selectedSeqRef.current) setSolarProgress({ phase: 'idle', done: 1, total: 1, message: '' });
      }
    })();
  }, [selectedId, buildingsLoaded, buildings, terrazas, selectedDate, huellas, sunStateCache, mergeSunStates, setSunStateCacheEntries, setRibbonCache, setSelectedPending]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-night-700">
      {appStarted && (
        <>
          <MapView />

          {/* UI flotante */}
          <SurpriseButton />
          <SunCounterBadge />
          <LocationButton />
          <MeNowBadge />
          <SolarProgressBadge />
          <FloatingTimeControl />
          <DetailPanel />

          <div className="fixed bottom-0 left-0 right-0 z-20 pb-safe pointer-events-none">
            <TimeWheel />
            {/* Créditos: hecho con amor por David Antizar — debajo de todo */}
            <div className="pointer-events-auto text-center pt-1.5 pb-1 px-2 bg-night-900/70 backdrop-blur-sm">
              <span className="text-[10px] text-paper/65 tracking-wide font-display">
                Hecho con ♥ por <strong className="text-paper/80">David Antizar</strong> · datos Ayto. de Madrid y IGN (CC BY 4.0)

              </span>
            </div>
          </div>
        </>
      )}

      <AnimatePresence>{!introDone && <Intro onDone={startApp} />}</AnimatePresence>
    </div>
  );
}
