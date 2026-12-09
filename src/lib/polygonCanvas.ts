import L from 'leaflet';

/**
 * Polígonos en un ÚNICO canvas, agrupados por estilo.
 *
 * Sustituye a cientos de `L.polygon`. Cada polígono de Leaflet es un objeto con
 * su render, su estilo y su entrada en el pane: crear, estilar y destruir 400 de
 * ellos en cada `moveend` era el trabajo más caro de la vista. Aquí los anillos
 * de cada grupo se juntan en un solo trazado y se rellenan en una pasada.
 *
 * Además, al no haber objetos por polígono, los solapes con alfa no se suman:
 * una lámina de un solo `fill` (nonzero) queda uniforme, sin costuras.
 */
export interface GrupoPoligonos {
  /** Anillos en [lat, lng]. */
  rings: [number, number][][];
  fill: string;
  stroke?: string;
  lineWidth?: number;
}

export class PolygonCanvasLayer extends L.Layer {
  private canvas: HTMLCanvasElement | null = null;
  private grupos: GrupoPoligonos[] = [];
  private topLeft = L.point(0, 0);
  private dpr = 1;

  constructor(options?: L.LayerOptions) {
    super(options);
  }

  setGroups(grupos: GrupoPoligonos[]): this {
    this.grupos = grupos;
    this.draw();
    return this;
  }

  onAdd(map: L.Map): this {
    const canvas = document.createElement('canvas');
    canvas.className = 'leaflet-layer leaflet-zoom-hide solmad-polygon-canvas';
    canvas.style.position = 'absolute';
    canvas.style.pointerEvents = 'none';
    (this.getPane() || map.getPane('overlayPane'))!.appendChild(canvas);
    this.canvas = canvas;
    this.reset();
    return this;
  }

  onRemove(): this {
    this.canvas?.remove();
    this.canvas = null;
    return this;
  }

  getEvents(): Record<string, L.LeafletEventHandlerFn> {
    return {
      moveend: this.reset,
      zoomend: this.reset,
      viewreset: this.reset,
      resize: this.reset
    } as unknown as Record<string, L.LeafletEventHandlerFn>;
  }

  private reset = (): void => {
    const map = (this as unknown as { _map?: L.Map })._map;
    const canvas = this.canvas;
    if (!map || !canvas) return;
    const size = map.getSize();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.topLeft = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(canvas, this.topLeft);
    canvas.width = Math.round(size.x * dpr);
    canvas.height = Math.round(size.y * dpr);
    canvas.style.width = `${size.x}px`;
    canvas.style.height = `${size.y}px`;
    this.dpr = dpr;
    this.draw();
  };

  private draw = (): void => {
    const map = (this as unknown as { _map?: L.Map })._map;
    const canvas = this.canvas;
    if (!map || !canvas || !canvas.width) return;
    const t0 = performance.now();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!this.grupos.length) {
      (window as unknown as { __poligonosMs?: number }).__poligonosMs = 0;
      return;
    }

    // Proyección Web Mercator a mano: `map.latLngToLayerPoint()` por vértice
    // cuesta ~15 µs y con miles de vértices se va a cientos de ms.
    const S = 256 * Math.pow(2, map.getZoom());
    const origen = map.getPixelOrigin();
    const ox = origen.x + this.topLeft.x;
    const oy = origen.y + this.topLeft.y;
    const PI = Math.PI;
    let vertices = 0;

    for (const grupo of this.grupos) {
      if (!grupo.rings.length) continue;
      ctx.beginPath();
      for (const ring of grupo.rings) {
        let primero = true;
        for (const [lat, lng] of ring) {
          const x = S * (0.5 + lng / 360) - ox;
          const y = S * (0.5 - Math.log(Math.tan(PI / 4 + (lat * PI) / 360)) / (2 * PI)) - oy;
          if (primero) { ctx.moveTo(x, y); primero = false; }
          else ctx.lineTo(x, y);
          vertices++;
        }
        ctx.closePath();
      }
      ctx.fillStyle = grupo.fill;
      // nonzero: los solapes suman área, no se anulan (evenodd abriría agujeros).
      ctx.fill('nonzero');
      if (grupo.stroke) {
        ctx.strokeStyle = grupo.stroke;
        ctx.lineWidth = grupo.lineWidth ?? 1;
        ctx.stroke();
      }
    }
    (window as unknown as { __poligonosMs?: number }).__poligonosMs = +(performance.now() - t0).toFixed(2);
    (window as unknown as { __poligonosVertices?: number }).__poligonosVertices = vertices;
  };
}
