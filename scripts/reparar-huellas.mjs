#!/usr/bin/env node
// Repara las muestras de huella que caen DENTRO de un edificio.
//
// Por qué: una muestra dentro de una huella de edificio es un punto de medida
// inválido (está en la pared). El motor la ignora, así que esas terrazas se
// deciden con 1-3 puntos en vez de con 4, y las 3 que tienen las 4 dentro se
// quedan sin dato. Medido con scripts/qa-huellas-edificios.mjs: 790 terrazas
// (12,8 %) con alguna muestra dentro.
//
// Qué hace: mueve SÓLO la muestra culpable, lo mínimo imprescindible y como
// máximo 2,5 m, buscando la primera posición que quede fuera de todo edificio.
// No mueve la terraza ni su anillo: el punto del censo manda.
//
// Uso:
//   node scripts/reparar-huellas.mjs            # informe, no escribe
//   node scripts/reparar-huellas.mjs --aplicar  # escribe public/terrazas-huellas.json
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTile } from './lib/tiles.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUB = resolve(ROOT, 'public');
const HU = resolve(PUB, 'terrazas-huellas.json');
const APLICAR = process.argv.includes('--aplicar');

const TILE = 0.012;
const M_LAT = 111_320;
const M_LNG = (lat) => M_LAT * Math.cos((lat * Math.PI) / 180);
const PASO_M = 0.25;
const MAX_M = 2.5;
const DIRS = 24;

const huellas = JSON.parse(readFileSync(HU, 'utf8'));
const cache = new Map();
function edificiosCerca(lat, lng) {
  const row = Math.floor(lat / TILE), col = Math.floor(lng / TILE);
  const out = [];
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    const k = `${row + dr}_${col + dc}`;
    if (!cache.has(k)) {
      try { cache.set(k, readTile(join(PUB, 'buildings', k + '.bin'))); }
      catch { cache.set(k, []); }
    }
    out.push(...cache.get(k));
  }
  return out;
}
function dentroDeEdificio(lng, lat, blds) {
  for (const b of blds) {
    const r = b.ring;
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
      if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) return b;
  }
  return null;
}

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const desplazamientos = [];
let muestrasMal = 0, muestrasMovidas = 0, muestrasSinSalida = 0, terrazasTocadas = 0;

for (const [id, h] of Object.entries(huellas)) {
  if (!h.samples?.length) continue;
  const centro = h.ring?.length
    ? h.ring.reduce((a, p) => [a[0] + p[0] / h.ring.length, a[1] + p[1] / h.ring.length], [0, 0])
    : h.samples[0];
  const blds = edificiosCerca(centro[1], centro[0]);
  if (!blds.length) continue;
  let tocada = false;
  h.samples = h.samples.map(([lng, lat]) => {
    const b = dentroDeEdificio(lng, lat, blds);
    if (!b) return [lng, lat];
    muestrasMal++;
    tocada = true;
    // dirección "hacia fuera" del edificio que la contiene
    const bc = b.ring.reduce((a, p) => [a[0] + p[0] / b.ring.length, a[1] + p[1] / b.ring.length], [0, 0]);
    const m = M_LNG(lat);
    let fuera = [lng - bc[0], lat - bc[1]];
    const norma = Math.hypot(fuera[0] * m, fuera[1] * M_LAT) || 1;
    fuera = [(fuera[0] * m) / norma, (fuera[1] * M_LAT) / norma];
    const angBase = Math.atan2(fuera[1], fuera[0]);
    let mejor = null;
    for (let r = PASO_M; r <= MAX_M + 1e-9 && !mejor; r += PASO_M) {
      // primero hacia fuera del edificio, luego el resto de direcciones
      for (let k = 0; k < DIRS; k++) {
        const a = k === 0 ? angBase : angBase + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * ((2 * Math.PI) / DIRS);
        const dx = Math.cos(a) * r, dy = Math.sin(a) * r;
        const nlng = r6(lng + dx / m), nlat = r6(lat + dy / M_LAT);
        if (!dentroDeEdificio(nlng, nlat, blds)) { mejor = { nlng, nlat, r, dx, dy }; break; }
      }
    }
    if (!mejor) { muestrasSinSalida++; return [lng, lat]; }
    muestrasMovidas++;
    desplazamientos.push(mejor.r);
    return [mejor.nlng, mejor.nlat];
  });
  if (tocada) terrazasTocadas++;
}

desplazamientos.sort((a, b) => a - b);
const mediana = desplazamientos.length ? desplazamientos[desplazamientos.length >> 1] : 0;
const p90 = desplazamientos.length ? desplazamientos[Math.floor(desplazamientos.length * 0.9)] : 0;
console.log(`muestras dentro de edificio: ${muestrasMal} en ${terrazasTocadas} terrazas`);
console.log(`movidas: ${muestrasMovidas} · sin salida en ${MAX_M} m: ${muestrasSinSalida}`);
console.log(`desplazamiento: mediana ${mediana.toFixed(2)} m · p90 ${p90.toFixed(2)} m · max ${(desplazamientos.at(-1) || 0).toFixed(2)} m`);

if (APLICAR) {
  writeFileSync(HU, JSON.stringify(huellas));
  console.log(`escrito ${HU}`);
} else {
  console.log('(informe; añade --aplicar para escribir)');
}
