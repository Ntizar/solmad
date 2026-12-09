import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { PolygonCanvasLayer } from '../lib/polygonCanvas';
import SunCalc from 'suncalc';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import { useAppStore } from '../store/useAppStore';
import type { BuildingPoly, Terraza } from '../lib/types';

const MADRID_CENTER: [number, number] = [40.4168, -3.7038];

// Mapas base IGN (Instituto Geográfico Nacional) — libres CC BY 4.0, sin CARTO.
const IGN_TILES = (layer: string) =>
  `https://www.ign.es/wmts/ign-base?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=default&TILEMATRIXSET=GoogleMapsCompatible&TILEMATRIX={z}&TILECOL={x}&TILEROW={y}&FORMAT=image/jpeg`;
const IGN_TILES_TODO = IGN_TILES('IGNBaseTodo');
const IGN_TILES_GRIS = IGN_TILES('IGNBase-gris');
const IGN_TILES_ORTO = IGN_TILES('IGNBaseOrto');
const HOT_TILES = 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png';
const OSM_TILES = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const M_PER_DEG_LAT = 111_320;

function mPerDegLng(lat: number) {
  return 111_320 * Math.cos((lat * Math.PI) / 180);
}

function sunAt(date: Date, lat: number, lng: number) {
  const p = SunCalc.getPosition(date, lat, lng);
  return {
    az: (((p.azimuth * 180) / Math.PI) + 180 + 360) % 360,
    alt: (p.altitude * 180) / Math.PI
  };
}

function ringTouchesBounds(ring: BuildingPoly['ring'], bounds: L.LatLngBounds) {
  return ring.some(([lng, lat]) => bounds.contains([lat, lng]));
}


function makeSunIcon() {
  return L.divIcon({
    className: 'solmad-sun-marker',
    html: '<span>☀</span>',
    iconSize: [26, 26],
    iconAnchor: [13, 13]
  });
}

function makeShadowIcon() {
  return L.divIcon({
    className: 'solmad-shadow-marker',
    html: '<span></span>',
    iconSize: [14, 14],
    iconAnchor: [7, 7]
  });
}

function makePendingIcon() {
  return L.divIcon({
    className: 'solmad-pending-marker',
    html: '<span></span>',
    iconSize: [14, 14],
    iconAnchor: [7, 7]
  });
}

function makeUserIcon() {
  return L.divIcon({
    className: 'solmad-user-marker',
    html: '<span></span>',
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });
}

export function MapView() {
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const terraceLayerRef = useRef<L.MarkerClusterGroup | null>(null);
  const userLayerRef = useRef<L.LayerGroup | null>(null);
  const terraceMarkersRef = useRef<Map<number, L.Marker>>(new Map());
  const markerStatesRef = useRef<Map<number, number>>(new Map());
  const clusterTimerRef = useRef<number>(0);
  const tileFallbackStepRef = useRef(0);

  const terrazas = useAppStore((s) => s.terrazas);
  const buildings = useAppStore((s) => s.buildings);
  const huellas = useAppStore((s) => s.huellas);
  const quickSun = useAppStore((s) => s.quickSun);
  const selectedDate = useAppStore((s) => s.selectedDate);
  const setSelectedId = useAppStore((s) => s.setSelectedId);
  const setHoveredId = useAppStore((s) => s.setHoveredId);
  const setVisibleIds = useAppStore((s) => s.setVisibleIds);
  const setVisibleBbox = useAppStore((s) => s.setVisibleBbox);
  const userLocation = useAppStore((s) => s.userLocation);

  const [tilesLoaded, setTilesLoaded] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const huellaLayerRef = useRef<PolygonCanvasLayer | null>(null);

  const sunIcon = useMemo(() => makeSunIcon(), []);
  const shadowIcon = useMemo(() => makeShadowIcon(), []);
  const pendingIcon = useMemo(() => makePendingIcon(), []);
  const userIcon = useMemo(() => makeUserIcon(), []);

  useEffect(() => {
    if (!ref.current || mapRef.current) return;

    const map = L.map(ref.current, {
      center: MADRID_CENTER,
      zoom: 13,
      minZoom: 11,
      maxZoom: 19,
      preferCanvas: true,
      zoomControl: false,
      attributionControl: true
    });

    mapRef.current = map;
    (window as any).__solmad_map = map;

    map.createPane('solmad-huellas');
    const huellaPane = map.getPane('solmad-huellas');
    if (huellaPane) {
      huellaPane.style.zIndex = '440';
      huellaPane.style.willChange = 'transform';
    }

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    // Capa base preferida: IGN topográfica (libre, CC BY 4.0). Fallback a gris y OSM.
    const ignTodo = L.tileLayer(IGN_TILES_TODO, {
      attribution: '© IGN — Instituto Geográfico Nacional (CC BY 4.0)',
      maxZoom: 19,
      detectRetina: true,
      crossOrigin: true
    });

    const ignGris = L.tileLayer(IGN_TILES_GRIS, {
      attribution: '© IGN — Instituto Geográfico Nacional (CC BY 4.0)',
      maxZoom: 19,
      detectRetina: true,
      crossOrigin: true
    });

    const osm = L.tileLayer(OSM_TILES, {
      attribution: '© OpenStreetMap contributors',
      maxZoom: 19,
      subdomains: ['a', 'b', 'c'],
      crossOrigin: true
    });

    const hot = L.tileLayer(HOT_TILES, {
      attribution: '© OpenStreetMap contributors · Tiles courtesy of HOT',
      maxZoom: 19,
      subdomains: ['a', 'b', 'c'],
      crossOrigin: true
    });

    const tileLayers = [ignTodo, ignGris, osm, hot];
    const onLoad = () => setTilesLoaded(true);
    tileLayers.forEach((layer) => layer.on('load tileload', onLoad));
    const fallback = () => {
      if (tileFallbackStepRef.current >= tileLayers.length - 1) {
        setMapError('No se han podido descargar las teselas del mapa.');
        return;
      }
      const current = tileLayers[tileFallbackStepRef.current];
      tileFallbackStepRef.current += 1;
      const next = tileLayers[tileFallbackStepRef.current];
      map.removeLayer(current);
      next.addTo(map);
    };
    ignTodo.on('tileerror', fallback);
    ignGris.on('tileerror', fallback);
    osm.on('tileerror', fallback);
    hot.on('tileerror', () => setMapError('No se han podido descargar las teselas del mapa.'));
    ignTodo.addTo(map);

    // Marcas de suelo: la huella de cada terraza, pintada en un canvas (ver
    // src/lib/polygonCanvas.ts). Las sombras de edificio ya no se dibujan: no
    // aportaban y costaban 1.400 polígonos por cada movimiento del mapa.
    const huellaLayer = new PolygonCanvasLayer({ pane: 'solmad-huellas' });
    huellaLayer.addTo(map);
    huellaLayerRef.current = huellaLayer;
    terraceLayerRef.current = L.markerClusterGroup({
      chunkedLoading: true,
      removeOutsideVisibleBounds: true,
      showCoverageOnHover: false,
      spiderfyOnMaxZoom: true,
      disableClusteringAtZoom: 19,
      maxClusterRadius: (zoom) => (zoom >= 17 ? 24 : 52),
      iconCreateFunction: (cluster) => {
        const children = cluster.getAllChildMarkers();
        const sunny = children.filter((marker) => (marker.options as any).sunny).length;
        const pending = children.filter((marker) => (marker.options as any).state === -1).length;
        const count = cluster.getChildCount();
        return L.divIcon({
          className: 'solmad-cluster-marker',
          html: `<span>${sunny ? '☀' : pending === count ? '…' : '·'}</span><strong>${count}</strong>`,
          iconSize: [38, 38],
          iconAnchor: [19, 19]
        });
      }
    }).addTo(map);
    userLayerRef.current = L.layerGroup().addTo(map);

    const resize = window.setTimeout(() => map.invalidateSize(), 250);

    return () => {
      window.clearTimeout(resize);
      map.remove();
      mapRef.current = null;
      huellaLayerRef.current = null;
      terraceLayerRef.current = null;
      userLayerRef.current = null;
      terraceMarkersRef.current.clear();
      markerStatesRef.current.clear();
    };
  }, []);


  // MARCAS DE SUELO: la huella de la terraza sobre la acera, coloreada por
  // estado solar. Se pintan en un canvas —una pasada por estado— en vez de con
  // 400 objetos L.polygon: esto es información de suelo, no geometría.
  useEffect(() => {
    const map = mapRef.current;
    const layer = huellaLayerRef.current;
    if (!map || !layer) return;

    const HUELLA_ZOOM_MIN = 14;
    const MAX_HUELLAS = 2500;
    const estilos: Record<number, { fill: string; stroke: string }> = {
      0: { fill: 'rgba(107,122,143,0.42)', stroke: 'rgba(85,96,110,0.70)' }, // sombra
      1: { fill: 'rgba(245,185,66,0.68)', stroke: 'rgba(217,154,28,0.85)' }, // sol
      2: { fill: 'rgba(58,68,83,0.34)', stroke: 'rgba(46,54,68,0.65)' }, // noche
      3: { fill: 'rgba(154,163,173,0.30)', stroke: 'rgba(138,146,156,0.60)' } // sin dato
    };
    // posición de cada terraza en el array, una vez (antes se hacía indexOf
    // dentro del bucle: hasta 500 x 6.202 comparaciones por vista)
    const posicion = new Map<number, number>();
    terrazas.forEach((t, i) => posicion.set(t.id, i));

    const doRender = () => {
      if (!huellas || map.getZoom() < HUELLA_ZOOM_MIN) {
        layer.setGroups([]);
        return;
      }
      const bounds = map.getBounds().pad(0.15);
      const porEstado: [number, number][][][] = [[], [], [], []];
      let dibujadas = 0;
      for (const terraza of terrazas) {
        if (dibujadas >= MAX_HUELLAS) break;
        const h = huellas[terraza.id];
        if (!h) continue;
        if (!ringTouchesBounds(h.ring, bounds)) continue;
        const idx = posicion.get(terraza.id) ?? -1;
        if (idx < 0) continue;
        const rawState = quickSun ? quickSun[idx] : 255;
        const state = rawState === 255 || rawState === 3 ? 3 : rawState;
        porEstado[state].push(h.ring.map(([lng, lat]) => [lat, lng] as [number, number]));
        dibujadas++;
      }
      layer.setGroups(
        [0, 1, 2, 3].map((e) => ({
          rings: porEstado[e],
          fill: estilos[e].fill,
          stroke: estilos[e].stroke,
          lineWidth: 1
        }))
      );
    };

    let rafId = 0;
    const schedule = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(doRender);
    };
    schedule();
    map.on('moveend zoomend', schedule);
    return () => {
      map.off('moveend zoomend', schedule);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [huellas, terrazas, quickSun]);

  useEffect(() => {
    const layer = terraceLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    terraceMarkersRef.current.clear();
    markerStatesRef.current.clear();

    terrazas.forEach((terraza) => {
      const marker = L.marker([terraza.lat, terraza.lng], {
        icon: pendingIcon,
        title: terraza.name,
        riseOnHover: true
      } as L.MarkerOptions & { sunny?: boolean });
      (marker.options as any).sunny = false;
      (marker.options as any).state = -1;

      marker.on('click', () => setSelectedId(terraza.id));
      marker.on('mouseover', () => setHoveredId(terraza.id));
      marker.on('mouseout', () => setHoveredId(null));
      marker.addTo(layer);
      terraceMarkersRef.current.set(terraza.id, marker);
      markerStatesRef.current.set(terraza.id, -1);
    });
  }, [terrazas, setSelectedId, setHoveredId, pendingIcon]);

  useEffect(() => {
    const layer = terraceLayerRef.current;
    if (!layer || terrazas.length === 0) return;

    terrazas.forEach((terraza, index) => {
      const marker = terraceMarkersRef.current.get(terraza.id);
      if (!marker) return;
      const rawState = quickSun ? quickSun[index] : 255;
      // 0=sombra, 1=sol, 2=noche, 3=pendiente. 255=sin dato.
      const state = (rawState === 255 || rawState === 3) ? -1 : rawState;
      if (markerStatesRef.current.get(terraza.id) === state) return;
      markerStatesRef.current.set(terraza.id, state);
      (marker.options as any).sunny = state === 1;
      (marker.options as any).state = state;
      marker.setIcon(state === 1 ? sunIcon : state === -1 ? pendingIcon : shadowIcon);
    });
    // refreshClusters() recalcula los iconos de todos los clusters: con 6.202
    // terrazas y actualizaciones por tandas, se llamaba decenas de veces seguidas.
    let clusterTimer = clusterTimerRef.current;
    if (clusterTimer) window.clearTimeout(clusterTimer);
    clusterTimer = window.setTimeout(() => {
      clusterTimerRef.current = 0;
      layer.refreshClusters();
    }, 400);
    clusterTimerRef.current = clusterTimer;
  }, [terrazas, quickSun, sunIcon, shadowIcon, pendingIcon]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || terrazas.length === 0) return;
    let rafId = 0;
    const publishVisible = () => {
      const bounds = map.getBounds().pad(0.08);
      const ids = terrazas
        .filter((t) => bounds.contains([t.lat, t.lng]))
        .slice(0, 300)
        .map((t) => t.id);
      setVisibleIds(ids);
      setVisibleBbox([bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()]);
    };
    const schedule = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(publishVisible);
    };
    schedule();
    map.on('moveend zoomend', schedule);
    return () => {
      map.off('moveend zoomend', schedule);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [terrazas, setVisibleIds, setVisibleBbox]);

  useEffect(() => {
    const layer = userLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!userLocation) return;

    L.circle([userLocation.lat, userLocation.lng], {
      radius: 45,
      color: '#3B82F6',
      weight: 1,
      fillColor: '#3B82F6',
      fillOpacity: 0.14
    }).addTo(layer);

    L.marker([userLocation.lat, userLocation.lng], { icon: userIcon, title: 'Tu ubicación' }).addTo(layer);
  }, [userLocation, userIcon]);

  return (
    <div className="absolute inset-0 bg-[#EDE6D6]">
      <div ref={ref} className="absolute inset-0 z-0" aria-label="Mapa de Madrid" />
      <div className="solmad-map-wash" aria-hidden="true" />
      {!tilesLoaded && !mapError && (
        <div className="absolute inset-0 z-[1] flex items-center justify-center pointer-events-none bg-[#EDE6D6]">
          <div className="text-night-700/70 font-display text-lg flex items-center gap-3">
            <span className="inline-block w-3 h-3 rounded-full bg-sun-300 animate-pulse" />
            Cargando mapa libre de Madrid…
          </div>
        </div>
      )}
      {mapError && (
        <div className="absolute inset-0 z-[1] flex items-center justify-center pointer-events-none bg-night-700/95">
          <div className="text-paper text-center px-6">
            <p className="font-display text-xl mb-2">No se pudo cargar el mapa</p>
            <p className="text-paper/60 text-sm">{mapError}</p>
          </div>
        </div>
      )}
    </div>
  );
}

export function flyToTerraza(t: Terraza) {
  const map = (window as any).__solmad_map as L.Map | undefined;
  if (map) map.flyTo([t.lat, t.lng], 18, { duration: 0.8 });
}

export function flyToUser(lat: number, lng: number) {
  const map = (window as any).__solmad_map as L.Map | undefined;
  if (map) map.flyTo([lat, lng], 16, { duration: 0.8 });
}
