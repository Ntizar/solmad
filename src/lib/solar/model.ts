// Motor de sol/sombra. UNA sola respuesta para cada pregunta.
//
// Lo que había en SolMAD eran cuatro caminos que se contradecían (medido: la
// heurística de fachada discrepa del rayo en el 47 % de las terrazas). Aquí no
// hay heurísticas hermanas: todo pasa por el mismo rayo.
//
// Estados posibles y su significado exacto:
//   'sol'       la muestra recibe sol directo
//   'sombra'    hay edificio entre la muestra y el sol
//   'noche'     el sol está bajo el horizonte
//   'sin-datos' no hay edificios cargados alrededor: NO se puede afirmar nada
//               (nunca se devuelve 'sol' por falta de datos)

import { BuildingIndex, type BuildingPoly, type LonLat } from './geom';
import { sunPosition, type SunPosition } from './solar';

export type SunState = 'sol' | 'sombra' | 'noche' | 'sin-datos';

export interface StateResult {
  state: SunState;
  /** fracción de muestras al sol (0..1). En una consulta puntual: 1 o 0. */
  sunFraction: number;
  sun: SunPosition;
  /** el punto cae dentro de una huella de edificio: coordenada sospechosa */
  insideBuilding: boolean;
  /** ángulo de horizonte que impone el edificio más alto del rayo (grados) */
  horizonDeg: number;
}

export interface SolarModelOptions {
  /** margen en metros para considerar que hay datos de edificios alrededor */
  coverageMargin?: number;
  /** elevación del terreno por defecto (m). Gancho para DEM. */
  groundZ?: number;
}

export class SolarModel {
  private index: BuildingIndex;
  private opts: Required<SolarModelOptions>;

  constructor(buildings: BuildingPoly[], originLat: number, originLng: number, opts: SolarModelOptions = {}) {
    this.index = new BuildingIndex(buildings, originLat, originLng);
    this.opts = { coverageMargin: 400, groundZ: 0, ...opts };
  }

  get buildingCount() { return this.index.size; }
  get maxHeight() { return this.index.maxHeight; }

  /** Estado de un punto. La consulta más pequeña y la que manda. */
  stateAt(lng: number, lat: number, utc: Date, groundZ = this.opts.groundZ): StateResult {
    const [x, y] = this.index.toMeters(lng, lat);
    return this.stateAtMeters(x, y, lng, lat, utc, groundZ);
  }

  private stateAtMeters(x: number, y: number, lng: number, lat: number, utc: Date, groundZ: number): StateResult {
    const sun = sunPosition(utc, lat, lng);
    if (sun.altitudeDeg <= 0) {
      return { state: 'noche', sunFraction: 0, sun, insideBuilding: false, horizonDeg: -90 };
    }
    if (!this.index.hasCoverage(x, y, this.opts.coverageMargin)) {
      return { state: 'sin-datos', sunFraction: 0, sun, insideBuilding: false, horizonDeg: -90 };
    }
    const inside = this.index.isInsideBuilding(x, y);
    if (inside) {
      // coordenada dentro de una huella: no es una terraza, es un dato malo.
      return { state: 'sombra', sunFraction: 0, sun, insideBuilding: true, horizonDeg: 90 };
    }
    const hit = this.index.cast(x, y, sun.azimuthDeg, sun.altitudeDeg, groundZ);
    return {
      state: hit.blocked ? 'sombra' : 'sol',
      sunFraction: hit.blocked ? 0 : 1,
      sun,
      insideBuilding: false,
      horizonDeg: hit.horizonDeg,
    };
  }

  /**
   * Estado de una superficie (terraza, plaza, manzana) muestreada en varios puntos.
   * `umbral` = fracción de muestras al sol para considerar el conjunto al sol.
   * Por defecto 0,5 (mayoría): el 0,25 anterior marcaba "sol" con una sola
   * esquina iluminada.
   */
  areaState(points: LonLat[], utc: Date, umbral = 0.5, groundZ = this.opts.groundZ): StateResult {
    if (!points.length) throw new Error('areaState necesita al menos un punto');
    const sun = sunPosition(utc, points[0][1], points[0][0]);
    if (sun.altitudeDeg <= 0) return { state: 'noche', sunFraction: 0, sun, insideBuilding: false, horizonDeg: -90 };

    let lit = 0, conDatos = 0, inside = false;
    let horizon = -90;
    for (const [lng, lat] of points) {
      const [x, y] = this.index.toMeters(lng, lat);
      if (!this.index.hasCoverage(x, y, this.opts.coverageMargin)) continue;
      conDatos++;
      if (this.index.isInsideBuilding(x, y)) { inside = true; continue; }
      const hit = this.index.cast(x, y, sun.azimuthDeg, sun.altitudeDeg, groundZ);
      if (hit.horizonDeg > horizon) horizon = hit.horizonDeg;
      if (!hit.blocked) lit++;
    }
    if (conDatos === 0) return { state: 'sin-datos', sunFraction: 0, sun, insideBuilding: false, horizonDeg: horizon };
    const frac = lit / conDatos;
    return {
      state: frac >= umbral ? 'sol' : 'sombra',
      sunFraction: frac,
      sun,
      insideBuilding: inside,
      horizonDeg: horizon,
    };
  }

  /** Estado de muchos puntos a la vez (mismo instante). Sin estado mutable compartido. */
  bulkState(points: LonLat[], utc: Date, umbral = 0.5): SunState[] {
    const out: SunState[] = new Array(points.length);
    for (let i = 0; i < points.length; i++) {
      out[i] = this.stateAt(points[i][0], points[i][1], utc).state;
    }
    return out;
  }

  /**
   * Serie temporal de un punto entre `desde` y `hasta`.
   * Devuelve la traza y los tramos de sol seguidos (`blocks`), que es lo que
   * necesita una interfaz: "sol de 11:30 a 14:00", no un número suelto.
   */
  timeline(lng: number, lat: number, desde: Date, hasta: Date, stepMin = 10): {
    samples: { utc: string; state: SunState; altitudeDeg: number }[];
    blocks: { from: string; to: string; minutes: number }[];
    sunMinutes: number;
    longestBlockMinutes: number;
  } {
    const samples: { utc: string; state: SunState; altitudeDeg: number }[] = [];
    const blocks: { from: string; to: string; minutes: number }[] = [];
    let sunMinutes = 0;
    let inicioBloque: Date | null = null;
    let finBloque: Date | null = null;
    let cuenta = 0;

    const cerrar = () => {
      if (inicioBloque && cuenta > 0) {
        blocks.push({ from: inicioBloque.toISOString(), to: (finBloque ?? inicioBloque).toISOString(), minutes: cuenta });
      }
      inicioBloque = null; finBloque = null; cuenta = 0;
    };

    for (let t = desde.getTime(); t <= hasta.getTime(); t += stepMin * 60000) {
      const d = new Date(t);
      const r = this.stateAt(lng, lat, d);
      samples.push({ utc: d.toISOString(), state: r.state, altitudeDeg: +r.sun.altitudeDeg.toFixed(2) });
      if (r.state === 'sol') {
        sunMinutes += stepMin;
        if (!inicioBloque) inicioBloque = d;
        finBloque = new Date(t + stepMin * 60000);
        cuenta += stepMin;
      } else {
        cerrar();
      }
    }
    cerrar();
    const longestBlockMinutes = blocks.reduce((a, b) => Math.max(a, b.minutes), 0);
    return { samples, blocks, sunMinutes, longestBlockMinutes };
  }
}

export type { BuildingPoly, LonLat };
