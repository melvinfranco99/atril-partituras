// Editor de página: recortar (con asas), girar, voltear, cambiar tamaño, auto-recorte.
import { h, icon, clamp, debounce } from './util.js';
import { modal } from './ui.js';
import { drawBase, pageMatrix, frameSize, detectContentCrop, renderPageToCanvas } from './render.js';

const FULL = { x: 0, y: 0, w: 1, h: 1 };

export function openPageEditor(page, { onApply, count = 1 }) {
  const g = {
    crop: { ...page.crop },
    rot: page.rot,
    flipH: page.flipH,
    flipV: page.flipV,
    scale: page.scale,
  };
  let applyAll = false;

  const canvas = h('canvas.pe-canvas');
  const overlay = h('div.pe-overlay');
  const shade = h('div.pe-shade');
  const box = h('div.pe-box', ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((d) => h('div.pe-h.' + d, { 'data-h': d })));
  overlay.append(shade, box);
  const stageInner = h('div.pe-inner', canvas, overlay);
  const stage = h('div.pe-stage', stageInner);
  const preview = h('div.pe-preview');
  const scaleVal = h('span.pe-val');
  const scaleIn = h('input.range', { type: 'range', min: 40, max: 200, step: 1, value: Math.round(g.scale * 100), oninput: (e) => { g.scale = +e.target.value / 100; scaleVal.textContent = e.target.value + '%'; updPreview(); } });
  scaleVal.textContent = Math.round(g.scale * 100) + '%';

  const tbtn = (ic, label, fn) => h('button.pe-btn', { type: 'button', onclick: fn }, icon(ic, 20), h('span', label));

  const controls = h('div.pe-controls',
    h('div.pe-row',
      tbtn('rotL', 'Girar ←', () => { g.rot = (g.rot + 270) % 360; redraw(); }),
      tbtn('rotR', 'Girar →', () => { g.rot = (g.rot + 90) % 360; redraw(); }),
      tbtn('flipH', 'Voltear ↔', () => { g.flipH = !g.flipH; redraw(); }),
      tbtn('flipV', 'Voltear ↕', () => { g.flipV = !g.flipV; redraw(); }),
      tbtn('wand', 'Quitar márgenes', async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        try { g.crop = await detectContentCrop(page); } finally { b.disabled = false; }
        placeBox(); updPreview();
      }),
      tbtn('reset', 'Sin recorte', () => { g.crop = { ...FULL }; placeBox(); updPreview(); })),
    h('div.pe-row.pe-scale',
      h('span.lbl', 'Tamaño del contenido'),
      h('button.ibtn.sm', { type: 'button', onclick: () => { scaleIn.value = Math.max(40, +scaleIn.value - 5); scaleIn.oninput({ target: scaleIn }); } }, icon('zoomOut', 18)),
      scaleIn,
      h('button.ibtn.sm', { type: 'button', onclick: () => { scaleIn.value = Math.min(200, +scaleIn.value + 5); scaleIn.oninput({ target: scaleIn }); } }, icon('zoomIn', 18)),
      scaleVal,
      h('button.btn.ghost.sm', { type: 'button', onclick: () => { scaleIn.value = 100; scaleIn.oninput({ target: scaleIn }); } }, 'Restablecer')),
    h('p.pe-hint', 'Arrastra las esquinas o los lados para recortar. Arrastra dentro para mover el recorte. Un tamaño menor del 100% deja margen blanco para tus notas.'),
    count > 1 && h('label.pe-all', h('input', { type: 'checkbox', onchange: (e) => (applyAll = e.target.checked) }), ` Aplicar a todas las páginas (${count})`));

  const body = h('div.pe', h('div.pe-main', stage, h('div.pe-side', h('div.lbl', 'Resultado'), preview)), controls);

  const m = modal({
    title: 'Editar página',
    body,
    full: true,
    actions: [
      { label: 'Cancelar' },
      { label: 'Aplicar', primary: true, onClick: () => onApply(structuredClone(g), applyAll) },
    ],
    onClose: () => ro.disconnect(),
  });

  // Página de vista: sin recorte ni escala, con el giro/volteo actual.
  const viewPage = () => ({ ...page, ann: [], crop: { ...FULL }, scale: 1, rot: g.rot, flipH: g.flipH, flipV: g.flipV });
  let s = 1, V = null, vw = 0, vh = 0;

  function fit() {
    const vp = viewPage();
    const { fw, fh } = frameSize(vp);
    const aw = stage.clientWidth - 24, ah = stage.clientHeight - 24;
    if (aw <= 0 || ah <= 0) return;
    s = Math.min(aw / fw, ah / fh);
    vw = fw * s; vh = fh * s;
    V = pageMatrix(vp, s);
    stageInner.style.width = vw + 'px';
    stageInner.style.height = vh + 'px';
    canvas.style.width = vw + 'px';
    canvas.style.height = vh + 'px';
  }

  async function redraw() {
    fit();
    await drawBase(canvas, viewPage(), s, Math.min(2, devicePixelRatio || 1));
    placeBox();
    updPreview();
  }

  // Recorte (unidades fuente normalizadas) <-> rectángulo en vista (px)
  function cropToView(c) {
    const pts = [[c.x, c.y], [c.x + c.w, c.y], [c.x, c.y + c.h], [c.x + c.w, c.y + c.h]].map(([x, y]) => V.transformPoint({ x: x * page.w, y: y * page.h }));
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  function viewToCrop(r) {
    const I = V.inverse();
    const pts = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].map(([x, y]) => I.transformPoint({ x, y }));
    const xs = pts.map((p) => p.x / page.w), ys = pts.map((p) => p.y / page.h);
    const x0 = clamp(Math.min(...xs), 0, 1), y0 = clamp(Math.min(...ys), 0, 1);
    const x1 = clamp(Math.max(...xs), 0, 1), y1 = clamp(Math.max(...ys), 0, 1);
    return { x: x0, y: y0, w: Math.max(0.02, x1 - x0), h: Math.max(0.02, y1 - y0) };
  }

  let rect = null;
  function placeBox() {
    if (!V) return;
    rect = cropToView(g.crop);
    applyRect();
  }
  function applyRect() {
    Object.assign(box.style, { left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' });
    // sombra exterior mediante clip-path con agujero
    const { x, y, w, h: hh } = rect;
    shade.style.clipPath = `polygon(evenodd, 0 0, ${vw}px 0, ${vw}px ${vh}px, 0 ${vh}px, 0 0, ${x}px ${y}px, ${x}px ${y + hh}px, ${x + w}px ${y + hh}px, ${x + w}px ${y}px, ${x}px ${y}px)`;
  }

  // Arrastre de asas
  overlay.addEventListener('pointerdown', (e) => {
    if (!rect) return;
    e.preventDefault();
    const handle = e.target.dataset?.h || (e.target === box ? 'move' : null);
    const or = overlay.getBoundingClientRect();
    const sx = e.clientX - or.left, sy = e.clientY - or.top;
    let mode = handle;
    let start = { ...rect };
    if (!mode) {
      // Dibujar un recorte nuevo desde el punto pulsado
      mode = 'se';
      start = { x: sx, y: sy, w: 1, h: 1 };
      rect = { ...start };
    }
    overlay.setPointerCapture(e.pointerId);
    const MIN = 24;
    const onMove = (ev) => {
      const dx = ev.clientX - or.left - sx, dy = ev.clientY - or.top - sy;
      let { x, y, w, h: hh } = start;
      if (mode === 'move') {
        x = clamp(x + dx, 0, vw - w);
        y = clamp(y + dy, 0, vh - hh);
      } else {
        let x1 = x + w, y1 = y + hh;
        if (mode.includes('w')) x = clamp(x + dx, 0, x1 - MIN);
        if (mode.includes('e')) x1 = clamp(x1 + dx, x + MIN, vw);
        if (mode.includes('n')) y = clamp(y + dy, 0, y1 - MIN);
        if (mode.includes('s')) y1 = clamp(y1 + dy, y + MIN, vh);
        w = x1 - x; hh = y1 - y;
      }
      rect = { x, y, w, h: hh };
      applyRect();
    };
    const onUp = () => {
      overlay.removeEventListener('pointermove', onMove);
      overlay.removeEventListener('pointerup', onUp);
      overlay.removeEventListener('pointercancel', onUp);
      g.crop = viewToCrop(rect);
      placeBox();
      updPreview();
    };
    overlay.addEventListener('pointermove', onMove);
    overlay.addEventListener('pointerup', onUp);
    overlay.addEventListener('pointercancel', onUp);
  });

  const updPreview = debounce(async () => {
    const p = { ...page, ...structuredClone(g) };
    const c = await renderPageToCanvas(p, Math.min(220, preview.clientWidth || 200));
    preview.replaceChildren(c);
  }, 120);

  const ro = new ResizeObserver(debounce(() => redraw(), 60));
  ro.observe(stage);
  requestAnimationFrame(redraw);
  return m;
}
