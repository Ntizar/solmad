# Changelog

## 2026-12-09 — Un solo motor de sol: se acaban los cinco caminos

El modelo no fallaba en la física: fallaba en que había cinco respuestas distintas para la misma pregunta.

### El diagnóstico (medido sobre las 6.202 terrazas reales, 13:00 del 9-dic)
- **Cuatro caminos contradictorios**: matriz precalculada, rayo por huella, rayo del worker y **heurística de fachada**. Los tres rayos coinciden al 100 % entre sí; la heurística **discrepa en el 47 % de las terrazas**. El mapa decía una cosa y la ficha de la terraza otra.
- **Caché sin fecha**: `localStorage["solmad:quickSun:v1"]` guardaba el estado con la clave `q|<terraza>|<franja>`, sin día ni versión, y se pintaba **por encima de la matriz**. Como el **48,5 % de las terrazas cambia de estado entre el 9-dic y el 21-jun a la misma hora**, los estados de una estación se veían en la contraria.
- **Caché en el servidor**: `data/sun-cache.json` (4.292 filas, de mayo) se servía por `/api/sun-cache` **antes de calcular**. Estaba llena de respuestas de la heurística; el endpoint además permitía escribir en el repo con un token.

### Cambiado
- **`src/lib/solar/`**: motor nuevo (`solar.ts` NOAA, `geom.ts` índice de muros y rayo, `model.ts` `SolarModel`) sin dependencias. Estados de texto `sol · sombra · noche · sin-datos`; `sin-datos` nunca es `sol`. Rayo de `altura_max / tan(altitud)` hasta 4 km en vez de 380 m fijos. Se descartan intersecciones a menos de 0,6 m (la pared propia ya no tapa). Cero `getHours()`: todo entra en UTC y la zona se resuelve con `Europe/Madrid`.
- **`shadows.worker.ts` reescrito**: los 11 métodos que usa la app siguen existiendo con su nombre, pero **todos son la misma llamada al mismo motor**. El bundle del worker baja a 13,8 KB y desaparece la heurística (`facadeLitAt`, `nearestSegment`, `FACADE_SEARCH_M`): 0 apariciones en `dist/`.
- **Caché local v2**: clave `rayo-v2|<día de Madrid>|<terraza>|<franja>`, se purga al cambiar de día y de versión de motor. `sunCacheKey` deja de usar la hora del visitante.
- **Fuera la caché del servidor**: se elimina `api/sun-cache.ts`, `data/sun-cache.json` y las llamadas del cliente. El estado de una terraza se calcula; si no hay motor, no hay color.
- **Matriz regenerada** con el motor nuevo: 27,6 % sombra · 9,9 % sol · 62,5 % noche · **0 % pendiente** (antes 26,8 / 10,7 / 62,5).
- **`npm run test:motor`**: 14 comprobaciones contra el worker real —tránsito (26,74° vs 26,74° esperado), azimut 180°, cañón de 20 m que abre a atan(18/10) = 60,95° (junio sí, marzo y diciembre no), plaza cerrada, terraza pegada a su fachada, terrazas reales del Centro y los tres nombres antiguos devolviendo el mismo byte.
- **`verificar-web.py`**: encuentra Chrome también en `CHROME_PATH` y en `~/.local/share/chrome-headless-shell` (antes sólo buscaba rutas de sistema y fallaba en la VM).

### Reparación de huellas (mismo día)

- **`npm run reparar:huellas`** (`scripts/reparar-huellas.mjs`): mueve **sólo la muestra culpable** cuando cae dentro de una huella de edificio —paso de 0,25 m, máximo 2,5 m, 24 direcciones, empezando por la que se aleja del edificio—. Medido: **1.363 muestras dentro en 790 terrazas**; movidas **1.197** (mediana 0,75 m, p90 2,00 m) y **166 sin salida** en 2,5 m. Resultado: de **790 terrazas con alguna muestra dentro (12,8 %) a 111 (1,8 %)**, y de 3 con todas dentro a 2. La matriz del día no cambia (0,75 m no mueve el estado a franjas de 30 min), pero esas terrazas pasan a decidirse con 4 puntos en vez de con 1-3.
- **`verificar:web` arranca en la VM**: detecta `chrome-headless-shell` (al que no se le puede pasar `--headless=new`) y acepta `CHROME_PATH`.


### Menos dibujo, más rápido (mismo día)

- **Fuera las sombras de edificio.** Proyectar 1.400 (350 en móvil) polígonos con alfa en cada `moveend` era el trabajo más caro de la vista y no aportaba a la pregunta de la app. Se elimina la capa entera (`src/lib/shadowCanvas.ts`).
- **La marca de suelo, en canvas.** Las huellas de terraza pasan de hasta 400 `L.polygon` con manejador de click a **un canvas con cuatro grupos por estado** (una pasada de relleno por color): medido **2,6 ms** por vista con 1.752 vértices, frente a los 1.500 ms que costaba la capa de sombras.
- **Edificios fuera del camino crítico.** La carga de teselas y el reindexado del motor esperan 900 ms a que el mapa esté pintado: la matriz ya colorea las 6.202 terrazas sin ellos.


## 2026-09-15 — SolMAD instantáneo: matriz solar precalculada y edificios oficiales

El mapa ya no espera a nada para decirte dónde hay sol.

### Añadido
- **Pipeline reproducible y verificable**: `npm run datos:todo` encadena edificios → censo → viario → huellas → sol → matriz. Nuevo `npm run fetch:vias` (risca el viario de Overpass con UA y reintentos; sin él no se pueden regenerar las huellas) y herramientas de comprobación versionadas en `scripts/`: `verify:matrix`, `qa:huellas`, `qa:huellas-geometria` y `verificar:web`.
- **`verificar:web` sin dependencias**: verifica la web en un navegador real (headless) por DevTools Protocol con un cliente WebSocket escrito sobre la librería estándar de Python — no hace falta instalar nada. Comprueba recursos descargados, contador, píxeles del canvas y excepciones JS; devuelve 0/2/1, listo para CI.
- **README reescrito** con puesta en marcha desde cero, qué ficheros están versionados y cuáles se generan, pipeline, verificación y despliegue (GitHub Pages + Vercel + automatización diaria).
- **Matriz solar precalculada** (`public/solar-matrix.bin`, formato `SMSH v1`): estado sol/sombra/noche de las **6.202 terrazas** del censo en las **48 franjas de 30 min** del día, empaquetado a **2 bits por franja** → **97 KB** en total. El cliente lo lee y colorea el mapa con *lookup* O(1), sin raycasting y sin edificios.
- **Tileset de edificios estático** (`public/buildings/*.bin`, formato `SMBD v1`): **491.252 edificios** descargados de la cartografía del Ayto. (huella + **altura oficial**), **464.564 válidos** tras filtrar ruido, simplificados a ~7 puntos (tolerancia 1,2 m) en **341 tiles** de ~1,3 km → **13 MB**, 29 bytes por edificio.
- **Contador instantáneo** en el mapa: «X de 6.202 terrazas al sol · HH:MM», calculado desde la matriz.
- Scripts de pipeline: `npm run datos:edificios` (descarga + tiles) y `npm run precompute:matrix` (matriz del día, ~30 s con 6 hilos).
- GitHub Action `precompute-solar`: cada día a las 03:00 UTC regenera posición solar **y** matriz, y las commitea.
- Verificación headless por CDP (`scratch/verify-visual.py`): comprueba red real, colores pintados en el canvas, contador y errores JS.

### Cambiado
- El cliente **ya no llama a Overpass en vivo**: los edificios se sirven desde el tileset estático (manifest + tiles). Verificado: **0 peticiones a Overpass**, 9 tiles por vista.
- Las alturas ya son las oficiales del Ayto. en toda la ciudad, así que se elimina el enriquecido por red posterior.
- La matriz manda en el pintado; el motor en vivo (worker) solo refina el punto exacto (tu ubicación, bar seleccionado, puntos fuera del municipio).
- La matriz solo se aplica si su fecha (embebida en el binario, `AAAAMMDD`) coincide con el día en Madrid; si no, cae al motor en vivo.
- Atribución actualizada a los datos realmente usados: **Ayto. de Madrid (CC BY 4.0) + IGN (CC BY 4.0)**.

### Corregido
- **GitHub Pages estaba roto**: la app pedía los datos con rutas absolutas (`/terrazas.min.json`, `/solar-matrix.bin`, `/buildings/…`) y el sitio vive en `/solmad/` → todo 404 y el mapa vacío. Nuevo `src/lib/assets.ts` con `assetUrl()` basado en `import.meta.env.BASE_URL`, aplicado a terrazas, huellas, solar-day, matriz y tiles; iconos de `index.html` a rutas relativas. Verificado sirviendo `dist` bajo un subdirectorio y en la URL viva: **0 excepciones JS** (antes la app no arrancaba).
- **Huellas de terraza dentro de edificios**: el offset a la acera era fijo (5 m desde el eje de la vía) mientras el punto del censo ya está en la fachada, así que en calles estrechas la huella caía DENTRO del edificio y la terraza quedaba en sombra permanente. Medido: **350 de 6.154 terrazas (5,7%)** con sus 4 muestras dentro de un edificio. Ahora el offset se calcula desde la fachada real (retroceso 0,4 m) + una pasada de rescate que desplaza el mínimo necesario (16 direcciones, pasos de 0,5 m) las que siguen dentro → **bajan a 3**. Efecto medible en la matriz: sol diario 22,4% → **23,2%**, pico a las 14:00 68,9% → **71,1%**, plazas/peatonales al mediodía 48,6% → **56,5%**.
- Paginación del servicio de alturas del Ayto.: el WAF rechaza URLs largas (todo va por POST) y `DISTRITO` no es un campo válido (causaba 400 determinista). Descarga por `resultOffset` + control de huecos por `OBJECTID`: **491.252/491.252, cero huecos**.
- Douglas-Peucker colapsaba los anillos cerrados a 2 puntos (el segmento inicial medía 0). Ahora se simplifica el anillo abierto y se cierra después.
- El reset por cambio de hora ya no borra el pintado de la matriz.

### Medido
- Precompute completo: **~30 s** (176 zonas, 6 hilos).
- Matriz en cliente: **~2 ms** de descarga, pintado inmediato.
- Reparto del día (15/09/2026): sombra 29,7% · sol 22,4% · noche 47,9% · pendiente **0,0%**.
- Curva diaria verificada: noche hasta las 08:00, pico **68,9% de terrazas al sol a las 14:30**, apagado a las 21:00 (amanecer 07:55, ocaso 20:28).
- Paridad cliente↔precompute: badge «1093 de 6202 al sol» a las 19:36 = 17,6% calculado en Node para la franja 19:30.
- Producción (GitHub Pages y Vercel): matriz comprimida servida en **26 KB** (3 ms), 10 tiles de edificios (1,1 MB) por vista, **0 peticiones a Overpass** y **0 excepciones JS**.
