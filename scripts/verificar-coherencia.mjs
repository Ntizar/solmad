#!/usr/bin/env node
// Coherencia entre lo que se pinta y lo que se calcula.
//
// El fallo original era este: el mapa (matriz precalculada) y la ficha de la
// terraza (motor en vivo) daban respuestas distintas el 47 % de las veces.
// Este script lo mide sobre las terrazas reales: compara la matriz versionada
// con el motor en vivo, en el centro exacto de cada franja.
//
// Uso: node scripts/verificar-coherencia.mjs [--slots 12,24,36]
import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEngine } from './lib/engine.mjs';
import { readTile } from './lib/tiles.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUB = resolve(ROOT, 'public');
const TILE = 0.012;
const args = process.argv.slice(2);
const i = args.indexOf('--slots');
const SLOTS = (i >= 0 ? args[i + 1] : '12,24,36,42').split(',').map(Number);

const matrix = (() => {
  const b = readFileSync(resolve(PUB, 'solar-matrix.bin'));
  const n = b.readUInt32LE(8), slots = b.readUInt16LE(6), step = b.readUInt8(5);
  const idx = new Map();
  for (let k = 0; k < n; k++) idx.set(b.readUInt32LE(16 + k * 4), k);
  return { buf: b, n, slots, step, idx, off: 16 + n * 4, per: slots / 4 };
})();
const estadoMatriz = (id, slot) => {
  const k = matrix.idx.get(id);
  if (k === undefined) return 255;
  const byte = matrix.buf[matrix.off + k * matrix.per + (slot >> 2)];
  return (byte >> ((slot & 3) * 2)) & 3;
};

const terrazas = JSON.parse(readFileSync(resolve(PUB, 'terrazas.min.json'), 'utf8'));
const huellas = JSON.parse(readFileSync(resolve(PUB, 'terrazas-huellas.json'), 'utf8'));
const api = await loadEngine({ force: true });
api.setHuellas(huellas);

// zonas con más terrazas: una carga de edificios por zona
const zonas = new Map();
for (const t of terrazas) {
  const k = `${Math.floor(t.lat / TILE)}_${Math.floor(t.lng / TILE)}`;
  if (!zonas.has(k)) zonas.set(k, []);
  zonas.get(k).push(t);
}
const top = [...zonas.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 6);

let total = 0, iguales = 0, matrizSinDato = 0;
const porSlot = {};
const discrepancias = [];

for (const [k, lista] of top) {
  const [row, col] = k.split('_').map(Number);
  const buildings = [];
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    try { buildings.push(...readTile(join(PUB, 'buildings', `${row + dr}_${col + dc}.bin`))); } catch { /* tile vacio */ }
  }
  api.setBuildings(buildings, col * TILE + TILE / 2, row * TILE + TILE / 2);
  for (const slot of SLOTS) {
    // instante EXACTO de la franja (la matriz se generó en midnight + slot*step,
    // en hora de Madrid): comparar en el centro metería el error de medio intervalo
    const minutos = slot * matrix.step;
    const cuando = new Date(Date.UTC(2026, 11, 9, 0, 0, 0) + minutos * 60000 - 60 * 60000);
    const vivos = await api.quickForHuellas(lista, cuando.toISOString());
    porSlot[slot] = porSlot[slot] || { n: 0, ok: 0 };
    lista.forEach((t, j) => {
      const m = estadoMatriz(t.id, slot);
      if (m === 255) { matrizSinDato++; return; }
      total++; porSlot[slot].n++;
      if (m === vivos[j]) { iguales++; porSlot[slot].ok++; }
      else if (discrepancias.length < 5) discrepancias.push({ id: t.id, slot, matriz: m, vivo: vivos[j] });
    });
  }
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(2) : '0');
console.log(`comparadas ${total} parejas (${top.length} zonas)`);
for (const [slot, v] of Object.entries(porSlot)) {
  console.log(`  franja ${String(slot).padStart(2)} (${(slot * matrix.step) / 60}h): ${pct(v.ok, v.n)} % coincide`);
}
console.log(`TOTAL: ${pct(iguales, total)} % de coincidencia matriz / motor en vivo (${iguales}/${total})`);
if (matrizSinDato) console.log(`aviso  ${matrizSinDato} terrazas sin entrada en la matriz`);
if (discrepancias.length) console.log('ejemplos de discrepancia:', JSON.stringify(discrepancias));

const ok = iguales / total > 0.95;
console.log(ok ? '\nOK: mapa y ficha dicen lo mismo' : '\nFALLO: el mapa y la ficha no coinciden');
process.exit(ok ? 0 : 1);
