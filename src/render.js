// Motor de renderizado: fuentes (PDF / imagen), geometría de página y anotaciones.
//
// Las anotaciones se guardan en "unidades fuente" (coordenadas de la página original
// sin transformar). Así, al recortar, girar, voltear o escalar la página, las
// anotaciones siguen pegadas a la música. El texto siempre se dibuja derecho.
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { getBlob } from './db.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

// ---------- Fuentes ----------
const pdfDocs = new Map(); // blobId -> Promise<PDFDocumentProxy>
const images = new Map(); // blobId -> Promise<ImageBitmap>

export function loadPdf(blobId) {
  if (!pdfDocs.has(blobId)) {
    pdfDocs.set(
      blobId,
      (async () => {
        const rec = await getBlob(blobId);
        const data = new Uint8Array(await rec.blob.arrayBuffer());
        return pdfjs.getDocument({ data, isEvalSupported: false }).promise;
      })()
    );
  }
  return pdfDocs.get(blobId);
}

export function pdfFromData(data) {
  return pdfjs.getDocument({ data, isEvalSupported: false }).promise;
}

function loadImage(blobId) {
  if (!images.has(blobId)) {
    images.set(
      blobId,
      (async () => {
        const rec = await getBlob(blobId);
        return createImageBitmap(rec.blob);
      })()
    );
  }
  return images.get(blobId);
}

// Caché LRU de rásteres base (página fuente completa a una resolución dada).
const rasterCache = new Map();
const RASTER_MAX = 24;
const MAX_PIXELS = 14e6;

function bucket(scale) {
  // Redondea la escala a pasos de ~19% para reutilizar rásteres.
  const b = Math.pow(1.19, Math.ceil(Math.log(scale) / Math.log(1.19)));
  return Math.round(b * 1000) / 1000;
}

/** Devuelve un canvas/bitmap con la página fuente entera a `scale` px por unidad. */
export async function getRaster(page, scale) {
  const src = page.src;
  if (src.kind === 'blank') return null;
  let sc = bucket(Math.max(0.05, scale));
  const maxSc = Math.sqrt(MAX_PIXELS / (page.w * page.h));
  if (sc > maxSc) sc = maxSc;
  if (src.kind === 'image') {
    // Las imágenes se usan a resolución nativa (el navegador escala).
    return loadImage(src.blobId);
  }
  const key = src.blobId + ':' + src.index + ':' + sc;
  if (rasterCache.has(key)) {
    const v = rasterCache.get(key);
    rasterCache.delete(key);
    rasterCache.set(key, v);
    return v;
  }
  const p = (async () => {
    const doc = await loadPdf(src.blobId);
    const pg = await doc.getPage(src.index + 1);
    const vp = pg.getViewport({ scale: sc });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(vp.width));
    c.height = Math.max(1, Math.round(vp.height));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
    return c;
  })();
  rasterCache.set(key, p);
  p.catch(() => rasterCache.delete(key));
  while (rasterCache.size > RASTER_MAX) {
    const k = rasterCache.keys().next().value;
    rasterCache.delete(k);
  }
  return p;
}

// ---------- Geometría ----------
export function newPage(src, w, h) {
  return {
    id: Math.random().toString(36).slice(2, 11),
    src,
    w,
    h,
    crop: { x: 0, y: 0, w: 1, h: 1 },
    rot: 0,
    flipH: false,
    flipV: false,
    scale: 1,
    ann: [],
  };
}

/** Tamaño del marco visible en unidades fuente (tras recorte y giro). */
export function frameSize(p) {
  const cw = p.crop.w * p.w;
  const ch = p.crop.h * p.h;
  return p.rot % 180 ? { fw: ch, fh: cw } : { fw: cw, fh: ch };
}

/** Matriz unidades-fuente -> px CSS del marco, para una escala de visualización s. */
export function pageMatrix(p, s) {
  const { fw, fh } = frameSize(p);
  const cx = (p.crop.x + p.crop.w / 2) * p.w;
  const cy = (p.crop.y + p.crop.h / 2) * p.h;
  return new DOMMatrix()
    .scale(s, s)
    .translate(fw / 2, fh / 2)
    .scale(p.scale, p.scale)
    .scale(p.flipH ? -1 : 1, p.flipV ? -1 : 1)
    .rotate(p.rot)
    .translate(-cx, -cy);
}

// ---------- Dibujo ----------
export const FONTS = {
  sans: { label: 'Sans', css: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
  serif: { label: 'Serif', css: 'Georgia, "Times New Roman", "Noto Serif", serif' },
  mono: { label: 'Mono', css: 'ui-monospace, "SF Mono", Menlo, Consolas, "Roboto Mono", monospace' },
  hand: { label: 'Manuscrita', css: '"Segoe Print", "Bradley Hand", "Comic Sans MS", casual, cursive' },
  narrow: { label: 'Estrecha', css: '"Arial Narrow", "Roboto Condensed", sans-serif-condensed, sans-serif' },
};

export function fontString(it, px) {
  return `${it.italic ? 'italic ' : ''}${it.bold ? '700 ' : '400 '}${px}px ${(FONTS[it.font] || FONTS.sans).css}`;
}

/** Caja (en px CSS del marco) de un texto, dibujado derecho en su ancla. */
export function textBox(it, M, s, p, measureCtx) {
  const pt = M.transformPoint({ x: it.x, y: it.y });
  const px = it.size * s * p.scale;
  measureCtx.font = fontString(it, px);
  const lines = String(it.text).split('\n');
  const w = Math.max(...lines.map((l) => measureCtx.measureText(l).width), px * 0.3);
  const lh = px * 1.2;
  return { x: pt.x, y: pt.y, w, h: lh * lines.length, px, lh, lines };
}

const measureCanvas = document.createElement('canvas').getContext('2d');

function strokePath(ctx, pts) {
  const n = pts.length / 2;
  ctx.beginPath();
  if (n === 1) {
    ctx.moveTo(pts[0], pts[1]);
    ctx.lineTo(pts[0] + 0.01, pts[1]);
    return;
  }
  ctx.moveTo(pts[0], pts[1]);
  if (n === 2) {
    ctx.lineTo(pts[2], pts[3]);
    return;
  }
  for (let i = 1; i < n - 1; i++) {
    const x = pts[i * 2], y = pts[i * 2 + 1];
    const nx = pts[i * 2 + 2], ny = pts[i * 2 + 3];
    ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
  }
  ctx.lineTo(pts[pts.length - 2], pts[pts.length - 1]);
}

/** Dibuja una anotación. ctx ya tiene la matriz M*dpr aplicada (salvo texto). */
export function drawItem(ctx, it, M, s, p, dpr) {
  ctx.save();
  if (it.t === 'text') {
    const b = textBox(it, M, s, p, measureCanvas);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = fontString(it, b.px);
    ctx.fillStyle = it.color;
    ctx.textBaseline = 'top';
    b.lines.forEach((l, i) => ctx.fillText(l, b.x, b.y + i * b.lh));
    ctx.restore();
    return;
  }
  const hl = it.t === 'hl' || it.hl;
  ctx.strokeStyle = it.color;
  ctx.lineWidth = it.width;
  ctx.lineCap = hl ? (it.t === 'hl' ? 'round' : 'butt') : 'round';
  ctx.lineJoin = 'round';
  if (hl) {
    ctx.globalAlpha = 0.38;
    ctx.globalCompositeOperation = 'multiply';
  }
  if (it.t === 'line') {
    ctx.beginPath();
    ctx.moveTo(it.x1, it.y1);
    ctx.lineTo(it.x2, it.y2);
  } else {
    strokePath(ctx, it.pts);
  }
  ctx.stroke();
  ctx.restore();
}

/** Dibuja la página base (fondo blanco + contenido fuente recortado y transformado). */
export async function drawBase(canvas, p, s, dpr, isCurrent = () => true) {
  const { fw, fh } = frameSize(p);
  const W = Math.max(1, Math.round(fw * s * dpr));
  const H = Math.max(1, Math.round(fh * s * dpr));
  const raster = await getRaster(p, s * p.scale * dpr);
  if (!isCurrent()) return false;
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  if (raster) {
    const M = pageMatrix(p, s);
    ctx.setTransform(new DOMMatrix([dpr, 0, 0, dpr, 0, 0]).multiply(M));
    ctx.beginPath();
    ctx.rect(p.crop.x * p.w, p.crop.y * p.h, p.crop.w * p.w, p.crop.h * p.h);
    ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(raster, 0, 0, p.w, p.h);
  }
  return true;
}

/** Dibuja la capa de anotaciones (más un elemento temporal opcional). */
export function drawInk(canvas, p, s, dpr, extra = null, selectedId = null) {
  const { fw, fh } = frameSize(p);
  const W = Math.max(1, Math.round(fw * s * dpr));
  const H = Math.max(1, Math.round(fh * s * dpr));
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const M = pageMatrix(p, s);
  const DM = new DOMMatrix([dpr, 0, 0, dpr, 0, 0]).multiply(M);
  const items = extra ? [...p.ann, extra] : p.ann;
  for (const it of items) {
    ctx.setTransform(DM);
    drawItem(ctx, it, M, s, p, dpr);
  }
  if (selectedId) {
    const it = p.ann.find((a) => a.id === selectedId);
    if (it) {
      const b = itemBox(it, M, s, p);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.strokeStyle = '#2f80ed';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(b.x - 6, b.y - 6, b.w + 12, b.h + 12);
    }
  }
}

/** Caja envolvente de un elemento en px CSS del marco. */
export function itemBox(it, M, s, p) {
  if (it.t === 'text') {
    const b = textBox(it, M, s, p, measureCanvas);
    return { x: b.x, y: b.y, w: b.w, h: b.h };
  }
  const pts = it.t === 'line' ? [it.x1, it.y1, it.x2, it.y2] : it.pts;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    const q = M.transformPoint({ x: pts[i], y: pts[i + 1] });
    x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y);
    x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y);
  }
  const hw = (it.width * s * p.scale) / 2;
  return { x: x0 - hw, y: y0 - hw, w: x1 - x0 + 2 * hw, h: y1 - y0 + 2 * hw };
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l = dx * dx + dy * dy;
  let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx - px, y = ay + t * dy - py;
  return Math.sqrt(x * x + y * y);
}

/** ¿Toca el punto (px CSS del marco) al elemento, con tolerancia r px? */
export function hitItem(it, x, y, r, M, s, p) {
  if (it.t === 'text') {
    const b = itemBox(it, M, s, p);
    return x >= b.x - r && x <= b.x + b.w + r && y >= b.y - r && y <= b.y + b.h + r;
  }
  const pts = it.t === 'line' ? [it.x1, it.y1, it.x2, it.y2] : it.pts;
  const tol = r + (it.width * s * p.scale) / 2;
  let prev = M.transformPoint({ x: pts[0], y: pts[1] });
  if (pts.length === 2) return Math.hypot(prev.x - x, prev.y - y) <= tol;
  for (let i = 2; i < pts.length; i += 2) {
    const q = M.transformPoint({ x: pts[i], y: pts[i + 1] });
    if (segDist(x, y, prev.x, prev.y, q.x, q.y) <= tol) return true;
    prev = q;
  }
  return false;
}

/** Desplaza un elemento dx,dy (unidades fuente). */
export function translateItem(it, dx, dy) {
  if (it.t === 'text') { it.x += dx; it.y += dy; }
  else if (it.t === 'line') { it.x1 += dx; it.y1 += dy; it.x2 += dx; it.y2 += dy; }
  else for (let i = 0; i < it.pts.length; i += 2) { it.pts[i] += dx; it.pts[i + 1] += dy; }
}

/** Renderiza una página completa (base + tinta) a un canvas nuevo de ancho dado. */
export async function renderPageToCanvas(p, widthPx) {
  const { fw } = frameSize(p);
  const s = widthPx / fw;
  const c = document.createElement('canvas');
  await drawBase(c, p, s, 1);
  const ink = document.createElement('canvas');
  drawInk(ink, p, s, 1);
  c.getContext('2d').drawImage(ink, 0, 0);
  return c;
}

/** Detecta márgenes blancos de la página fuente; devuelve recorte normalizado. */
export async function detectContentCrop(p) {
  if (p.src.kind === 'blank') return { x: 0, y: 0, w: 1, h: 1 };
  const target = 700 / Math.max(p.w, p.h);
  const raster = await getRaster(p, target);
  const W = Math.round(p.w * target), H = Math.round(p.h * target);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(raster, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  // Umbral adaptativo: algo más oscuro que el "papel" (percentil claro).
  const dark = (i) => d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 < 175;
  const minRun = Math.max(2, Math.round(Math.min(W, H) * 0.004));
  const rowHas = (y) => { let n = 0; for (let x = 0; x < W; x++) if (dark((y * W + x) * 4) && ++n >= minRun) return true; return false; };
  const colHas = (x, y0, y1) => { let n = 0; for (let y = y0; y <= y1; y++) if (dark((y * W + x) * 4) && ++n >= minRun) return true; return false; };
  const edge = Math.round(Math.min(W, H) * 0.01); // ignora bordes de escaneo
  let top = edge, bottom = H - 1 - edge, left = edge, right = W - 1 - edge;
  while (top < bottom && !rowHas(top)) top++;
  while (bottom > top && !rowHas(bottom)) bottom--;
  while (left < right && !colHas(left, top, bottom)) left++;
  while (right > left && !colHas(right, top, bottom)) right--;
  if (right - left < W * 0.1 || bottom - top < H * 0.1) return { x: 0, y: 0, w: 1, h: 1 };
  const pad = Math.min(W, H) * 0.02;
  const x0 = Math.max(0, left - pad), y0 = Math.max(0, top - pad);
  const x1 = Math.min(W, right + pad), y1 = Math.min(H, bottom + pad);
  return { x: x0 / W, y: y0 / H, w: (x1 - x0) / W, h: (y1 - y0) / H };
}
