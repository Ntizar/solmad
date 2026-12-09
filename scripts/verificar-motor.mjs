// Verificación del motor de sol y sombra, contra el WORKER REAL que usa la web.
//
// No prueba una copia: compila `src/workers/shadows.worker.ts` con esbuild y le
// habla igual que el navegador. Si alguien vuelve a meter un segundo modelo, los
// tests de coherencia fallan.
//
// Uso: npm run test:motor
import { loadEngine } from './lib/engine.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const LAT0 = 40.42, LNG0 = -3.70;
const M_LAT = 111_320;
const M_LNG = M_LAT * Math.cos((LAT0 * Math.PI) / 180);

let fallos = 0;
const ok = (cond, msg, extra = '') => {
  if (cond) console.log(`ok    ${msg} ${extra}`);
  else { fallos++; console.log(`FALLO ${msg} ${extra}`); }
};

const api = await loadEngine({ force: true });

const punto = (x, y) => ({ lng: LNG0 + x / M_LNG, lat: LAT0 + y / M_LAT });
const rect = (dx, dy, w, d, height) => ({
  ring: [
    [LNG0 + dx / M_LNG, LAT0 + dy / M_LAT],
    [LNG0 + (dx + w) / M_LNG, LAT0 + dy / M_LAT],
    [LNG0 + (dx + w) / M_LNG, LAT0 + (dy + d) / M_LAT],
    [LNG0 + dx / M_LNG, LAT0 + (dy + d) / M_LAT]
  ],
  height
});

/** Primer minuto del día en que el punto pasa a tener sol, con su altitud. */
function primerSol(terr, diaIso) {
  const base = Date.parse(diaIso + 'T00:00:00+01:00');
  for (let m = 0; m < 1440; m += 1) {
    const r = api.pointAt(terr.lat, terr.lng, new Date(base + m * 60000).toISOString());
    if (r.sunNow) return { minutos: m, altitud: r.altitudeDeg, azimut: r.azimuthDeg };
  }
  return null;
}

// ------------------------------------------------------------------ astronomía
{
  api.setBuildings([], LNG0, LAT0);
  let mejor = { alt: -90, az: 0 };
  const base = Date.parse('2026-12-09T00:00:00+01:00');
  for (let m = 0; m < 1440; m += 1) {
    const r = api.pointAt(LAT0, LNG0, new Date(base + m * 60000).toISOString());
    if (r.altitudeDeg > mejor.alt) mejor = { alt: r.altitudeDeg, az: r.azimuthDeg };
  }
  // 90 - latitud + declinación (-22,84° el 9 de diciembre)
  const esperado = 90 - LAT0 - 22.84;
  ok(Math.abs(mejor.alt - esperado) < 0.3, 'tránsito solar del 9-dic', `${mejor.alt.toFixed(2)}° vs ${esperado.toFixed(2)}°`);
  ok(Math.abs(mejor.az - 180) < 0.6, 'azimut en el tránsito', `${mejor.az.toFixed(2)}°`);
}

// ------------------------------------------------------------------- sin datos
{
  api.setHuellas({});
  api.setBuildings([], LNG0, LAT0);
  const codes = await api.quickForHuellas([{ id: 1, ...punto(0, 0), name: 'x' }], new Date().toISOString());
  ok(codes[0] === 3, 'sin edificios cargados el estado es 3 (sin datos), nunca 1 (sol)');
}

// -------------------------------------------------------------- cañón de calle
// Calle este-oeste de 20 m (fachadas a ±10 m) con 18 m de alto.
// Horizonte desde el centro = atan(18/10) = 60,95°.
{
  const terr = { id: 2, ...punto(0, 0), name: 'cañón' };
  api.setHuellas({ '2': { ring: [], samples: [[terr.lng, terr.lat]] } });
  api.setBuildings([rect(-60, -28, 120, 18, 18), rect(-60, 10, 120, 18, 18)], LNG0, LAT0);
  // Con el sol en el sur (tránsito) la única salida es por encima de la cornisa:
  // atan(18/10) = 60,95°. En junio el tránsito llega a 73° y pasa; en marzo (49,6°)
  // y diciembre (26,6°) no.
  const enTransito = (dia) => {
    const base = Date.parse(dia + 'T00:00:00+01:00');
    let mejor = null;
    for (let m = 0; m < 1440; m += 1) {
      const r = api.pointAt(terr.lat, terr.lng, new Date(base + m * 60000).toISOString());
      if (!mejor || r.altitudeDeg > mejor.altitudeDeg) mejor = { ...r, m };
    }
    return mejor;
  };
  const jun = enTransito('2026-06-21');
  ok(jun.sunNow === true, 'cañón: al tránsito de junio (73°) el centro de la calle ve el sol', `altitud ${jun.altitudeDeg.toFixed(2)}°`);
  const mar = enTransito('2026-03-21');
  ok(mar.sunNow === false, 'cañón: al tránsito de marzo (49,6° < 60,95°) está en sombra', `altitud ${mar.altitudeDeg.toFixed(2)}°`);
  const dic = enTransito('2026-12-09');
  ok(dic.sunNow === false, 'cañón: al tránsito de diciembre (26,6°) está en sombra', `altitud ${dic.altitudeDeg.toFixed(2)}°`);
  const coh = await api.quickForHuellas([terr], '2026-06-21T11:30:00.000Z');
  const coh2 = await api.facadeQuickFor([terr], '2026-06-21T11:30:00.000Z');
  const coh3 = await api.heuristicFor([terr], '2026-06-21T11:30:00.000Z');
  ok(coh[0] === coh2[0] && coh2[0] === coh3[0], 'los tres nombres antiguos dan el mismo resultado (un solo motor)');
}

// ---------------------------------------------------------------------- plaza
// Plaza de 100 × 100 m con 20 m de alto: horizonte desde el centro atan(20/50) = 21,8°.
{
  const terr = { id: 3, ...punto(0, 0), name: 'plaza' };
  api.setHuellas({ '3': { ring: [], samples: [[terr.lng, terr.lat]] } });
  api.setBuildings([
    rect(-70, -70, 140, 20, 20), rect(-70, 50, 140, 20, 20),
    rect(-70, -70, 20, 140, 20), rect(50, -70, 20, 140, 20)
  ], LNG0, LAT0);
  // Plaza de 40 × 40 m con 30 m de alto: al tránsito (azimut 180) la cornisa está a
  // atan(30/20) = 56,3°. Junio (73°) pasa; marzo (49,6°) no.
  api.setBuildings([
    rect(-40, -40, 80, 20, 30), rect(-40, 20, 80, 20, 30),
    rect(-40, -40, 20, 80, 30), rect(20, -40, 20, 80, 30)
  ], LNG0, LAT0);
  const enTransitoPlaza = (dia) => {
    const base = Date.parse(dia + 'T00:00:00+01:00');
    let mejor = null;
    for (let m = 0; m < 1440; m += 1) {
      const r = api.pointAt(terr.lat, terr.lng, new Date(base + m * 60000).toISOString());
      if (!mejor || r.altitudeDeg > mejor.altitudeDeg) mejor = { ...r, m };
    }
    return mejor;
  };
  const pj = enTransitoPlaza('2026-06-21');
  ok(pj.sunNow === true, 'plaza 40 m con 30 m de alto: al tránsito de junio (73° > 56,3°) hay sol', `altitud ${pj.altitudeDeg.toFixed(2)}°`);
  const pm = enTransitoPlaza('2026-03-21');
  ok(pm.sunNow === false, 'plaza 40 m con 30 m de alto: al tránsito de marzo (49,6° < 56,3°) hay sombra', `altitud ${pm.altitudeDeg.toFixed(2)}°`);
}

// -------------------------------------------------- mi propia pared no me tapa
{
  const terr = { id: 4, ...punto(0, 9.7), name: 'pegada a fachada' };
  api.setHuellas({ '4': { ring: [], samples: [[terr.lng, terr.lat]] } });
  api.setBuildings([rect(-60, 10, 120, 18, 18)], LNG0, LAT0);
  const r = api.pointAt(terr.lat, terr.lng, '2026-12-09T12:30:00.000Z');
  ok(r.sunNow === true, 'terraza apoyada en su fachada norte: no la tapa su propio muro', `altitud ${r.altitudeDeg}°`);
}

// -------------------------------------------------------------- ciudad real
const HU = resolve(ROOT, 'public', 'terrazas-huellas.json');
const MIN = resolve(ROOT, 'public', 'terrazas.min.json');
if (existsSync(HU) && existsSync(MIN)) {
  const huellas = JSON.parse(readFileSync(HU, 'utf8'));
  const row = 3368, col = -309;
  const latMin = row * 0.012, latMax = latMin + 0.012;
  const lngMin = col * 0.012, lngMax = lngMin + 0.012;
  const terr = JSON.parse(readFileSync(MIN, 'utf8'))
    .filter((t) => t.lat >= latMin && t.lat < latMax && t.lng >= lngMin && t.lng < lngMax)
    .slice(0, 400);
  api.setHuellas(huellas);
  const { readTile } = await import('./lib/tiles.mjs');
  const buildings = [];
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    const p = resolve(ROOT, 'public', 'buildings', `${row + dr}_${col + dc}.bin`);
    if (existsSync(p)) buildings.push(...readTile(p));
  }
  api.setBuildings(buildings, col * 0.012 + 0.006, row * 0.012 + 0.006);
  const when = '2026-12-09T12:30:00.000Z';
  const codes = await api.quickForHuellas(terr, when);
  const sol = codes.filter((c) => c === 1).length;
  const pct = (100 * sol) / codes.length;
  ok(pct > 15 && pct < 55, 'terrazas reales del Centro al mediodía de diciembre', `${pct.toFixed(1)} % al sol (${sol}/${codes.length})`);
  const ribbon = api.ribbonFor(terr[0], when);
  ok(ribbon.length === 48 && ribbon.every((v) => v >= 0 && v <= 3), 'ribbon: 48 franjas con estados válidos');
  const p = api.pointAt(terr[0].lat, terr[0].lng, when);
  ok(typeof p.minutesLeft === 'number' && p.minutesLeft % 12 === 0, 'pointAt devuelve minutos de sol coherentes', `${p.minutesLeft} min`);
}

console.log(fallos === 0 ? '\nTODO OK' : `\n${fallos} FALLOS`);
process.exit(fallos ? 1 : 0);
