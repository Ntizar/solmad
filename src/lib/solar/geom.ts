// Geometría de la sombra: índice de muros + lanzamiento de rayo.
//
// Modelo único y explícito:
//   · cada edificio es un prisma vertical de altura h sobre suelo z=0 (o z=elevación);
//   · una muestra está al sol si el rayo hacia el sol NO atraviesa ninguna pared
//     antes de la distancia en la que ese sol ya no puede taparla;
//   · la distancia máxima del rayo se calcula con la altura real de la escena,
//     no con una constante:  d_max = h_max / tan(altitud) + margen.
//
// Diferencias deliberadas con lo que había (todas son bugs medidos o latentes):
//   1. se descartan las intersecciones a menos de EPS_ORIGEN metros (la pared
//      contra la que está la terraza: si el sol está detrás, el rayo se aleja,
//      no choca);
//   2. el rayo se corta a la distancia física, nunca a 380 m fijos;
//   3. el índice no muta los segmentos (stamp array), así que dos consultas
//      simultáneas no se contaminan;
//   4. se detecta si el punto cae DENTRO de una huella (coordenada mala).

export type LonLat = [number, number];
export interface BuildingPoly { ring: LonLat[]; height: number; }

const M_PER_DEG_LAT = 111_320;
export const EPS_ORIGEN_M = 0.6;   // pared contra la que estás: no te tapa tu propio muro
export const HOLGURA_M = 0.15;     // margen de seguridad altura/geometría
export const RANGO_MAX_M = 4_000;  // tope duro de búsqueda (sol muy bajo)

export function mPerDegLng(lat: number) {
  return M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
}

export interface HitResult {
  blocked: boolean;
  /** distancia al primer muro que tapa (m) */
  hitDistance: number;
  /** altura de ese muro */
  hitHeight: number;
  /** ángulo de horizonte que impone ese muro desde el punto (grados) */
  horizonDeg: number;
}

interface Seg { ax: number; ay: number; bx: number; by: number; h: number; b: number; }

export class BuildingIndex {
  private segs: Seg[] = [];
  private cell = 60;
  private grid = new Map<number, number[]>();
  private stamp: Uint32Array = new Uint32Array(0);
  private token = 0;
  private maxH = 0;
  private minX = Infinity; private maxX = -Infinity;
  private minY = Infinity; private maxY = -Infinity;
  // huellas para el test de "punto dentro de edificio"
  private footprints: { ring: [number, number][]; h: number; minX: number; maxX: number; minY: number; maxY: number }[] = [];
  private fgrid = new Map<number, number[]>();

  readonly originLng: number;
  readonly originLat: number;
  readonly kx: number;

  constructor(buildings: BuildingPoly[], originLat: number, originLng: number, cell = 60) {
    this.originLat = originLat;
    this.originLng = originLng;
    this.kx = mPerDegLng(originLat);
    this.cell = cell;
    for (const b of buildings) this.add(b);
    this.stamp = new Uint32Array(this.segs.length + 1);
  }

  /** x = este, y = norte, en metros desde el origen. */
  toMeters(lng: number, lat: number): [number, number] {
    return [(lng - this.originLng) * this.kx, (lat - this.originLat) * M_PER_DEG_LAT];
  }

  private key(cx: number, cy: number) { return (cx + 32768) * 65536 + (cy + 32768); }

  private add(b: BuildingPoly) {
    const r = b.ring;
    if (!r || r.length < 3) return;
    const h = Math.max(0, b.height || 0);
    if (h <= 0) return;
    let bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity;
    const pts: [number, number][] = r.map(([lng, lat]) => {
      const p = this.toMeters(lng, lat);
      if (p[0] < bMinX) bMinX = p[0]; if (p[0] > bMaxX) bMaxX = p[0];
      if (p[1] < bMinY) bMinY = p[1]; if (p[1] > bMaxY) bMaxY = p[1];
      return p;
    });
    if (!Number.isFinite(bMinX) || !Number.isFinite(bMinY)) return;
    const bi = this.footprints.length;
    this.footprints.push({ ring: pts, h, minX: bMinX, maxX: bMaxX, minY: bMinY, maxY: bMaxY });
    for (let cx = Math.floor(bMinX / this.cell); cx <= Math.floor(bMaxX / this.cell); cx++) {
      for (let cy = Math.floor(bMinY / this.cell); cy <= Math.floor(bMaxY / this.cell); cy++) {
        const k = this.key(cx, cy);
        let arr = this.fgrid.get(k);
        if (!arr) { arr = []; this.fgrid.set(k, arr); }
        arr.push(bi);
      }
    }

    if (h > this.maxH) this.maxH = h;
    if (bMinX < this.minX) this.minX = bMinX; if (bMinY < this.minY) this.minY = bMinY;
    if (bMaxX > this.maxX) this.maxX = bMaxX; if (bMaxY > this.maxY) this.maxY = bMaxY;

    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const c = pts[(i + 1) % pts.length];
      if (Math.abs(a[0] - c[0]) < 0.05 && Math.abs(a[1] - c[1]) < 0.05) continue; // segmento nulo
      const si = this.segs.length;
      this.segs.push({ ax: a[0], ay: a[1], bx: c[0], by: c[1], h, b: bi });
      const sMinX = Math.min(a[0], c[0]), sMaxX = Math.max(a[0], c[0]);
      const sMinY = Math.min(a[1], c[1]), sMaxY = Math.max(a[1], c[1]);
      for (let cx = Math.floor(sMinX / this.cell); cx <= Math.floor(sMaxX / this.cell); cx++) {
        for (let cy = Math.floor(sMinY / this.cell); cy <= Math.floor(sMaxY / this.cell); cy++) {
          const k = this.key(cx, cy);
          let arr = this.grid.get(k);
          if (!arr) { arr = []; this.grid.set(k, arr); }
          arr.push(si);
        }
      }
    }
  }

  get size() { return this.segs.length; }
  get maxHeight() { return this.maxH; }
  get bbox() { return { minX: this.minX, maxX: this.maxX, minY: this.minY, maxY: this.maxY }; }

  /** ¿tiene datos de edificios alrededor de este punto? (margen en metros) */
  hasCoverage(x: number, y: number, margin: number) {
    return Number.isFinite(this.minX)
      && x >= this.minX - margin && x <= this.maxX + margin
      && y >= this.minY - margin && y <= this.maxY + margin;
  }

  isInsideBuilding(x: number, y: number): boolean {
    const arr = this.fgrid.get(this.key(Math.floor(x / this.cell), Math.floor(y / this.cell)));
    if (!arr) return false;
    for (const bi of arr) {
      const f = this.footprints[bi];
      if (x < f.minX || x > f.maxX || y < f.minY || y > f.maxY) continue;
      let inside = false;
      const r = f.ring;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  }

  /**
   * Lanza el rayo hacia el sol y devuelve si está tapado.
   * `groundZ`: elevación del punto de muestreo (0 por defecto; el terreno de Madrid
   * no es plano, y este parámetro es el gancho para meterlo cuando haya DEM).
   */
  cast(x: number, y: number, azimuthDeg: number, altitudeDeg: number, groundZ = 0): HitResult {
    if (altitudeDeg <= 0) return { blocked: true, hitDistance: Infinity, hitHeight: 0, horizonDeg: 90 };
    const a = (azimuthDeg * Math.PI) / 180;
    const dx = Math.sin(a), dy = Math.cos(a);
    const tanAlt = Math.tan((altitudeDeg * Math.PI) / 180);

    // distancia a la que un muro de la altura máxima de la escena ya no puede tapar
    const dMax = Math.min(RANGO_MAX_M, this.maxH / tanAlt + 2);

    const token = ++this.token;
    if (this.token > 4_000_000_000) { this.stamp.fill(0); this.token = 1; }

    let blocked = false, hitDist = Infinity, hitH = 0, horizon = -90;
    const c = this.cell;
    const steps = Math.max(1, Math.ceil(dMax / (c * 0.5)));

    outer:
    for (let i = 0; i <= steps; i++) {
      const t0 = (i * dMax) / steps;
      const x0 = x + dx * t0, y0 = y + dy * t0;
      const cx = Math.floor(x0 / c), cy = Math.floor(y0 / c);
      for (let nx = cx - 1; nx <= cx + 1; nx++) {
        for (let ny = cy - 1; ny <= cy + 1; ny++) {
          const arr = this.grid.get(this.key(nx, ny));
          if (!arr) continue;
          for (const si of arr) {
            if (this.stamp[si] === token) continue;
            this.stamp[si] = token;
            const s = this.segs[si];
            const t = intersectRaySeg(x, y, dx, dy, s.ax, s.ay, s.bx, s.by);
            if (t === null || t < EPS_ORIGEN_M || t > dMax) continue;
            const hEff = s.h - groundZ;
            if (hEff <= 0) continue;
            horizon = Math.max(horizon, (Math.atan2(hEff, t) * 180) / Math.PI);
            if (hEff > t * tanAlt + HOLGURA_M) {
              blocked = true;
              if (t < hitDist) { hitDist = t; hitH = s.h; }
              break outer;
            }
          }
        }
      }
    }
    return { blocked, hitDistance: hitDist, hitHeight: hitH, horizonDeg: horizon };
  }
}

/** Intersección rayo-segmento. Devuelve t (metros) o null. */
function intersectRaySeg(
  ox: number, oy: number, dx: number, dy: number,
  ax: number, ay: number, bx: number, by: number
): number | null {
  const ex = bx - ax, ey = by - ay;
  const denom = dx * ey - dy * ex;
  if (Math.abs(denom) < 1e-12) return null;
  const sx = ax - ox, sy = ay - oy;
  const t = (sx * ey - sy * ex) / denom;
  const u = (sx * dy - sy * dx) / denom;
  if (t < 0 || u < 0 || u > 1) return null;
  return t;
}
