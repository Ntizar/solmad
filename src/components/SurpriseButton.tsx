import { useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import type { Terraza, SunState } from '../lib/types';
import { flyToTerraza } from './MapView';

const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const storageKey = 'solmad:favorites:1';

function readFavorites(): number[] {
  try {
    const ids = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(ids) ? ids.filter(Number.isInteger) : [];
  } catch { return []; }
}

function light(full: SunState | undefined, quick?: number) {
  if (full) return full.altitudeDeg <= 0 ? 2 : full.sunNow ? 1 : 0;
  return quick === 0 || quick === 1 || quick === 2 ? quick : 3;
}

function distance(t: Terraza, me: {lat: number; lng: number} | null) {
  return me ? Math.round(Math.hypot((t.lat-me.lat)*111195, (t.lng-me.lng)*84600)) : 0;
}

export function SurpriseButton() {
  const terrazas = useAppStore(s => s.terrazas);
  const me = useAppStore(s => s.userLocation);
  const visible = useAppStore(s => s.visibleIds);
  const full = useAppStore(s => s.sunStates);
  const quick = useAppStore(s => s.quickSun);
  const date = useAppStore(s => s.selectedDate);
  const select = useAppStore(s => s.setSelectedId);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState(-1);
  const [saved, setSaved] = useState(false);
  const [favorites, setFavorites] = useState(readFavorites);
  const [limit, setLimit] = useState(25);
  const [local, setLocal] = useState(false);
  const [storageError, setStorageError] = useState(false);

  const index = useMemo(() => terrazas.map(t =>
    normalize([t.name,t.via,t.num,t.barrio,t.distrito,t.cp].join(' '))
  ), [terrazas]);

  const rows = useMemo(() => {
    if (!open) return [];
    const area = new Set(visible);
    const words = normalize(query).split(/\s+/);
    const results: {t: Terraza; state: number; meters: number; onMap: boolean; minutes: number}[] = [];
    for (const [i,t] of terrazas.entries()) {
      if (local && !area.has(t.id)) continue;
      if (saved && !favorites.includes(t.id)) continue;
      if (!words.every(w => index[i].includes(w))) continue;
      const detail = full.get(t.id);
      const state = light(detail, quick?.[i]);
      if (mode !== -1 && state !== mode) continue;
      results.push({ t, state, meters: distance(t, me), onMap: area.has(t.id),
        minutes: detail?.directMinutes ?? 0 });
    }
    return results.sort((a,b) => me ? a.meters-b.meters :
      Number(b.onMap)-Number(a.onMap) || (a.t.name || '').localeCompare(b.t.name || '','es'));
  }, [open,visible,query,terrazas,local,saved,favorites,index,full,quick,mode,me]);

  function choose(t: Terraza) {
    dialog.current?.close();
    select(t.id);
    flyToTerraza(t);
  }

  function toggle(id: number) {
    const next = favorites.includes(id) ? favorites.filter(n => n !== id) : [...favorites,id];
    setFavorites(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setStorageError(false);
    } catch { setStorageError(true); }
  }

  function reset() {
    setQuery('');
    setSaved(false);
    setLocal(false);
    setMode(-1);
    setLimit(25);
  }

  const sunny = rows.filter(r => r.state === 1);
  const chip = (active: boolean) => 'rounded-full px-3 py-2 text-sm min-h-[40px] ' +
    (active ? 'bg-sun-300 text-night-900' : 'bg-white/10 text-paper');
  return <>
    <button className="fixed top-4 right-4 z-30 rounded-full bg-sun-300 text-night-900 px-4 py-3 shadow-glow text-sm font-medium"
      onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
      ☀ Buscar terrazas
    </button>
    <dialog ref={dialog} aria-label="Buscar terrazas" onClose={() => setOpen(false)}
      className="m-auto w-[94vw] max-w-lg rounded-3xl bg-night-900 text-paper shadow-xl backdrop:bg-black/60">
      <div className="flex flex-col p-4 gap-3 overflow-y-auto" style={{height:'min(84dvh, 740px)'}}>
        <header className="flex items-center justify-between">
          <div><h2 className="font-display text-2xl">¿Dónde quedamos?</h2>
            <p className="text-xs text-paper/70">Luz estimada · {date.toLocaleTimeString('es-ES',{timeZone:'Europe/Madrid',hour:'2-digit',minute:'2-digit'})} Madrid</p>
          </div>
          <button aria-label="Cerrar" className="h-11 w-11 rounded-full bg-white/10 text-2xl" onClick={() => dialog.current?.close()}>×</button>
        </header>
        <input type="search" aria-label="Bar, calle, barrio o distrito" placeholder="Bar, calle, barrio o distrito"
          value={query} onChange={e => { setQuery(e.target.value); setLimit(25); }}
          className="w-full rounded-xl bg-white/10 px-4 py-3 text-base text-paper" />
        <div className="flex flex-wrap gap-1">
          {['Todas','Sol','Sombra'].map((label,i) => {
            const value = [-1,1,0][i];
            return <button key={label} aria-pressed={mode===value} className={chip(mode===value)}
              onClick={() => setMode(value)}>{label}</button>;
          })}
          <button aria-pressed={saved} className={chip(saved)} onClick={() => setSaved(!saved)}>♥ Favoritas</button>
          <button aria-pressed={local} className={chip(local)} onClick={() => setLocal(!local)}>Solo en el mapa</button>
        </div>
        {storageError && <p role="status">Favoritas disponibles solo durante esta sesión.</p>}
        <div className="text-xs text-paper/70 flex justify-between items-center">
          <span aria-live="polite">{rows.length} terrazas · {me ? 'Distancia en línea recta' : 'Primero en el mapa'}</span>
          <button className="text-sun-300 py-1" onClick={reset}>Limpiar</button>
        </div>
        <div className="overflow-y-auto flex-1 min-h-[110px]" key={[query,mode,saved,local].join('|')}>
          {!rows.length && <p className="py-4">{!terrazas.length ? 'Cargando terrazas…' :
            saved && !favorites.length ? 'Pulsa ♥ junto a una terraza para guardarla.' :
            mode===1 ? 'Sin sol confirmado para esta selección. Prueba otra hora en el mapa o pulsa Todas.' :
            'Sin coincidencias. Prueba otra zona o limpia los filtros.'}</p>}
          {rows.slice(0,limit).map(({t,state,meters,minutes}) =>
            <div key={t.id} className="flex items-center border-t border-white/10">
              <button onClick={() => choose(t)} className="py-3 flex-1 min-w-0 text-left">
                <strong className="block truncate">{t.name || t.via}</strong>
                <span className="block text-sm text-paper/70">{t.via} {t.num} · {t.barrio}</span>
                <span className={state===1 ? 'text-sm text-sun-300' : 'text-sm'}>
                  {['Sombra','☀ Sol','Noche','Sin calcular'][state]}
                  {state===1 && minutes>0 && ' · ≈'+Math.round(minutes)+' min seguidos'}
                  {me && ' · '+(meters<1000 ? meters+' m' : (meters/1000).toLocaleString('es-ES',{maximumFractionDigits:1})+' km')}
                  {t.mesas>0 && ' · '+t.mesas+' mesas'}
                </span>
              </button>
              <button className="h-11 w-11 text-xl text-sun-300" aria-label={'Favorita '+t.name}
                aria-pressed={favorites.includes(t.id)} onClick={() => toggle(t.id)}>
                {favorites.includes(t.id) ? '♥' : '♡'}
              </button>
            </div>)}
          {rows.length>limit && <button className={chip(false)} onClick={() => setLimit(limit+25)}>Ver más</button>}
        </div>
        {mode!==0 && sunny.length>0 && <button className={chip(true)} onClick={() => {
          const pool = me ? sunny.slice(0,12) : sunny;
          choose(pool[Math.floor(Math.random()*pool.length)].t);
        }}>☀ Sorpréndeme al sol{me ? ' cerca de mí' : ''}</button>}
      </div>
    </dialog>
  </>;
}
