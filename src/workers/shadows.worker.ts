import * as Comlink from 'comlink';
import type { BuildingPoly, SunState, Terraza } from '../lib/types';
import { SolarModel } from '../lib/solar/model';
import type { LonLat, SunState as Estado } from '../lib/solar/model';

/**
 * MOTOR ÚNICO de sol y sombra.
 *
 * Antes había cinco caminos distintos (rayo v1, rayos por huella, rayos finos,
 * heurística de fachada y recortes por orientación) y se contradecían: la
 * heurística de fachada discrepaba del rayo en el 47 % de las terrazas medidas.
 * Ahora todos los métodos de esta API son la misma pregunta al mismo motor
 * (`SolarModel`). Los nombres antiguos se conservan para no tocar a los
 * llamantes, pero devuelven exactamente lo mismo.
 *
 * Estados: 0 = sombra · 1 = sol · 2 = noche · 3 = sin datos (nunca "sol").
 */

const RIBBON_STEP_MIN = 30;
const RIBBON_SLOTS = 48;
const PASO_MIN = 12;

interface Huella { ring: [number, number][]; samples: [number, number][]; orientacion?: number }

let model: SolarModel | null = null;
let huellas: Record<string, Huella> = {};

/** Offset de Madrid (minutos) para ese instante, sin depender del reloj del visitante. */
function offsetMadrid(d: Date): number {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', timeZoneName: 'longOffset' })
    .formatToParts(d).find((x) => x.type === 'timeZoneName')?.value || 'GMT+01:00';
  const m = p.match(/GMT([+-])(\d{2}):(\d{2})/);
  if (!m) return 60;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/** Instante UTC de la medianoche de Madrid del día al que pertenece `d`. */
function medianocheMadrid(d: Date): number {
  const off = offsetMadrid(d);
  const local = new Date(d.getTime() + off * 60000);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - off * 60000;
}

const aEstado = (e: Estado): number => (e === 'sol' ? 1 : e === 'sombra' ? 0 : e === 'noche' ? 2 : 3);

function puntosDe(t: Terraza): LonLat[] {
  const h = huellas[String(t.id)];
  if (h?.samples?.length) return h.samples;
  return [[t.lng, t.lat]];
}

function estadoTerraza(t: Terraza, when: Date): SunState {
  const m = model;
  if (!m) {
    return { sunNow: false, sunNowPct: 0, altitudeDeg: 0, azimuthDeg: 0, minutesLeft: 0, directMinutes: 0 };
  }
  const puntos = puntosDe(t);
  const r = m.areaState(puntos, when, 0.5);
  const { minutesLeft, directMinutes } = ventanas(m, puntos[0], when);
  return {
    sunNow: r.state === 'sol',
    sunNowPct: Math.round(r.sunFraction * 100),
    altitudeDeg: +r.sun.altitudeDeg.toFixed(2),
    azimuthDeg: +r.sun.azimuthDeg.toFixed(2),
    minutesLeft,
    directMinutes
  };
}

/**
 * Minutos de sol que quedan hoy (`minutesLeft`) y tramo continuo desde ahora
 * (`directMinutes`). Una sola pasada de 12 min hasta la puesta.
 */
function ventanas(m: SolarModel, punto: LonLat, when: Date): { minutesLeft: number; directMinutes: number } {
  let minutesLeft = 0;
  let directMinutes = 0;
  let cortado = false;
  let t = when.getTime();
  for (let i = 0; i < 90; i++) {
    const r = m.stateAt(punto[0], punto[1], new Date(t));
    if (r.state === 'noche') break;
    if (r.state === 'sol') {
      minutesLeft += PASO_MIN;
      if (!cortado) directMinutes += PASO_MIN;
    } else {
      cortado = true;
    }
    t += PASO_MIN * 60000;
  }
  return { minutesLeft, directMinutes };
}

const api = {
  /** Carga los edificios de la zona visible y reconstruye el motor. */
  setBuildings(buildings: BuildingPoly[], originLng: number, originLat: number) {
    model = new SolarModel(buildings || [], originLat, originLng);
    return { muros: model.buildingCount, alturaMaxima: model.maxHeight };
  },

  setHuellas(data: Record<string, Huella>) {
    huellas = data || {};
  },

  /** ¿Hay sol AHORA en esta terraza? Respuesta completa. */
  computeForHuellas(terrazas: Terraza[], whenIso: string): SunState[] {
    const when = new Date(whenIso);
    return terrazas.map((t) => estadoTerraza(t, when));
  },

  /** Igual, pero sólo el código de estado (para pintar el mapa de golpe). */
  quickForHuellas(terrazas: Terraza[], whenIso: string): Uint8Array {
    const when = new Date(whenIso);
    const out = new Uint8Array(terrazas.length);
    const m = model;
    for (let i = 0; i < terrazas.length; i++) {
      if (!m) { out[i] = 3; continue; }
      out[i] = aEstado(m.areaState(puntosDe(terrazas[i]), when, 0.5).state);
    }
    return out;
  },

  /** Nombre conservado: antes era el rayo punto a punto. Ahora es el mismo motor. */
  computeFor(terrazas: Terraza[], whenIso: string): SunState[] {
    return api.computeForHuellas(terrazas, whenIso);
  },

  computeSubset(terrazas: Terraza[], whenIso: string): SunState[] {
    return api.computeForHuellas(terrazas, whenIso);
  },

  /** Nombre conservado: antes era la heurística de fachada (el modelo que mentía). */
  facadeStateFor(terrazas: Terraza[], whenIso: string): SunState[] {
    return api.computeForHuellas(terrazas, whenIso);
  },

  /** Banda de 48 medias horas del día de Madrid: 0 sombra, 1 sol, 2 noche, 3 sin datos. */
  ribbonFor(t: Terraza, whenIso: string): number[] {
    const when = new Date(whenIso);
    const m = model;
    const out = new Array(RIBBON_SLOTS).fill(3);
    if (!m) return out;
    const base = medianocheMadrid(when);
    const puntos = puntosDe(t);
    for (let s = 0; s < RIBBON_SLOTS; s++) {
      out[s] = aEstado(m.areaState(puntos, new Date(base + s * RIBBON_STEP_MIN * 60000), 0.5).state);
    }
    return out;
  },

  /** Un punto cualquiera: "¿tengo sol donde estoy?" */
  pointAt(lat: number, lng: number, whenIso: string) {
    const when = new Date(whenIso);
    const m = model;
    if (!m) {
      return { sunNow: false, sunNowPct: 0, altitudeDeg: 0, azimuthDeg: 0, minutesLeft: 0, directMinutes: 0, sinDatos: true };
    }
    const r = m.stateAt(lng, lat, when);
    const { minutesLeft, directMinutes } = ventanas(m, [lng, lat], when);
    return {
      sunNow: r.state === 'sol',
      sunNowPct: Math.round(r.sunFraction * 100),
      altitudeDeg: +r.sun.altitudeDeg.toFixed(2),
      azimuthDeg: +r.sun.azimuthDeg.toFixed(2),
      minutesLeft,
      directMinutes,
      sinDatos: r.state === 'sin-datos'
    };
  },

  quickFor(terrazas: Terraza[], whenIso: string): Uint8Array {
    return api.quickForHuellas(terrazas, whenIso);
  },

  /** Nombre conservado: también era la heurística. Mismo motor. */
  facadeQuickFor(terrazas: Terraza[], whenIso: string): Uint8Array {
    return api.quickForHuellas(terrazas, whenIso);
  },

  heuristicFor(terrazas: Terraza[], whenIso: string): Uint8Array {
    return api.quickForHuellas(terrazas, whenIso);
  }
};

export type ShadowAPI = typeof api;
Comlink.expose(api);
