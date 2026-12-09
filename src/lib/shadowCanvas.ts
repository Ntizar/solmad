import L from 'leaflet';

/**
 * Capa de sombras en un ÚNICO canvas.
 *
 * Antes se pintaba una `L.polygon` por edificio (hasta 1.400) con relleno
 * semitransparente y borde de 1 px. Tres consecuencias, todas malas:
 *
 *  - donde dos sombras se solapan el relleno se suma y sale una mancha más
 *    oscura, con costuras visibles;
 *  - el borde dibuja la huella de cada edificio, así que se ve el "andamio" de
 *    la geometría en vez de una sombra;
 *  - Leaflet rellena cada polígono por separado (y con `evenodd` en canvas), de
 *    modo que los solapes llegan a abrir agujeros.
 *
 * Aquí se juntan todos los anillos en UN solo trazado y se rellena UNA vez con
 * `nonzero`: el resultado es una lámina uniforme, sin costuras, y cuesta un
 * `fill()` en vez de 1.400.
 */
export interface ShadowStyle {
  fill: string;
}

export class ShadowCanvasLayer extends L.Layer {
  private canvas: HTMLCanvasElement | null = null;
  private rings: [number, number][][] = [];
  private style: ShadowStyle = { fill: 'rgba(21,33,50,0.22)' };
  private topLeft = L.point(0, 0);

  constructor(options?: L.LayerOptions & { style?: ShadowStyle }) {
    super(options);
    if (options?.style) this.style = options.style;
  }

  /** Anillos de sombra en [lat, lng]. Se llama cada vez que cambia la hora o la vista. */
  setRings(rings: [number, number][][], style?: ShadowStyle): this {
    this.rings = rings;
    if (style) this.style = style;
    this.draw();
    return this;
  }

  onAdd(map: L.Map): this {
    const canvas = document.createElement('canvas');
    canvas.className = 'leaflet-layer leaflet-zoom-hide solmad-shadow-canvas';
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

  /** Coloca el lienzo sobre la vista actual y repinta. */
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

  private dpr = 1;

  private draw = (): void => {
    const map = (this as unknown as { _map?: L.Map })._map;
    const canvas = this.canvas;
    if (!map || !canvas || !canvas.width) return;
    const t0 = performance.now();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!this.rings.length) { (window as any).__shadowMs = 0; return; }

    // Proyección Web Mercator a mano: `map.latLngToLayerPoint()` por vértice
    // cuesta ~15 µs y con 50.000 vértices se va a 800 ms. Aquí son un log y
    // dos multiplicaciones por punto, y el origen se resta una vez.
    const S = 256 * Math.pow(2, map.getZoom());
    const origen = map.getPixelOrigin();
    const ox = origen.x + this.topLeft.x;
    const oy = origen.y + this.topLeft.y;
    const PI = Math.PI;

    const t1 = performance.now();
    ctx.beginPath();
    for (const ring of this.rings) {
      let primero = true;
      for (const [lat, lng] of ring) {
        const x = S * (0.5 + lng / 360) - ox;
        const y = S * (0.5 - Math.log(Math.tan(PI / 4 + (lat * PI) / 360)) / (2 * PI)) - oy;
        if (primero) { ctx.moveTo(x, y); primero = false; }
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    const t2 = performance.now();
    ctx.fillStyle = this.style.fill;
    // nonzero: los solapes suman área, no se anulan (evenodd abriría agujeros).
    ctx.fill('nonzero');
    const t3 = performance.now();
    (window as unknown as { __shadowMs?: number }).__shadowMs = +(t3 - t0).toFixed(2);
    (window as unknown as { __shadowPartes?: unknown }).__shadowPartes = {
      anillos: this.rings.length,
      vertices: this.rings.reduce((a, r) => a + r.length, 0),
      trazado: +(t2 - t1).toFixed(2),
      relleno: +(t3 - t2).toFixed(2)
    };
  };
}
