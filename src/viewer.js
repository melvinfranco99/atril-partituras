// Visor de partituras: modo continuo (PDF) y modo libro, zoom, gestos y anotación.
import * as db from './db.js';
import { h, icon, iconBtn, clamp, debounce, uid } from './util.js';
import { menu, toast, modal } from './ui.js';
import {
  frameSize, pageMatrix, drawBase, drawInk, getRaster, hitItem, itemBox, translateItem,
  FONTS, fontString, renderPageToCanvas,
} from './render.js';
import { openPageEditor } from './pageEditor.js';
import { openPageManager } from './pages.js';
import { exportScorePdf } from './io.js';

const SETTINGS_KEY = 'atril.settings.v1';
const DEFAULTS = {
  mode: 'scroll',
  spread: 'auto', // 'one' | 'two' | 'auto'
  night: false,
  stylusOnly: false,
  tool: 'pen',
  tools: {
    pen: { color: '#1a1a1a', width: 2.5 },
    hl: { color: '#ffd400', width: 18 },
    under: { color: '#ffd400', width: 12 },
    line: { color: '#e53935', width: 2.5 },
    text: { color: '#1e66f5', size: 22, font: 'sans', bold: false, italic: false },
    stamp: { color: '#1a1a1a', size: 30, stamp: 'p' },
    eraser: { width: 22 },
  },
};
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY));
    if (s) return { ...structuredClone(DEFAULTS), ...s, tools: { ...structuredClone(DEFAULTS.tools), ...(s.tools || {}) } };
  } catch {}
  return structuredClone(DEFAULTS);
}
const saveSettings = debounce((s) => localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)), 300);

const COLORS = ['#1a1a1a', '#e53935', '#1e66f5', '#2e7d32', '#f57c00', '#8e24aa', '#ff4fa3', '#00acc1', '#ffd400', '#ffffff'];

const STAMPS = [
  { g: 'Dinámicas', items: ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sfz', 'fp'], style: { font: 'serif', bold: true, italic: true } },
  { g: 'Indicaciones', items: ['cresc.', 'dim.', 'rit.', 'accel.', 'a tempo', 'rall.', 'D.C.', 'D.S.', 'Fine', 'Coda', 'tutti', 'solo'], style: { font: 'serif', italic: true } },
  { g: 'Símbolos', items: ['♯', '♭', '♮', '<', '>', 'V', '⊓', ',', '//', '×', '✓', '!', '?', '★', '↑', '↓'], style: { font: 'serif', bold: true } },
  { g: 'Digitación', items: ['0', '1', '2', '3', '4', '5', 'I', 'II', 'III', 'IV'], style: { font: 'sans', bold: true } },
];
const stampStyle = (st) => (STAMPS.find((g) => g.items.includes(st)) || STAMPS[0]).style;

const TOOLS = [
  { id: 'hand', icon: 'hand', label: 'Navegar' },
  { id: 'select', icon: 'select', label: 'Seleccionar / mover' },
  { id: 'pen', icon: 'pen', label: 'Lápiz' },
  { id: 'hl', icon: 'hl', label: 'Marcador' },
  { id: 'under', icon: 'underline', label: 'Subrayar (recto)' },
  { id: 'line', icon: 'line', label: 'Línea recta' },
  { id: 'text', icon: 'text', label: 'Texto' },
  { id: 'stamp', icon: 'stamp', label: 'Símbolos musicales' },
  { id: 'eraser', icon: 'eraser', label: 'Borrador' },
];

const PAD = 12;
const editedTitle = (t) => (/\(editada\)$/i.test(t) ? t : t + ' (editada)');

// Serializa las páginas de una partitura sin la marca interna `_doc`.
const ser = (pages) => JSON.stringify(pages, (k, v) => (k === '_doc' ? undefined : v));

/**
 * `original` es la partitura abierta y `following` las siguientes del setlist.
 * Todas se muestran seguidas (separadas por una línea amarilla) pero cada una
 * se guarda por separado: al editar un original se crea su versión editada.
 */
export function openViewer(root, original, nav, following = []) {
  const S = loadSettings();
  const docs = [original, ...following].map((s0, k) => {
    const meta = { ...s0 };
    delete meta.pages;
    return { key: 'd' + k, meta, saved: ser(s0.pages) };
  });
  // Partitura "combinada": todas las páginas en orden, cada una marcada con su documento.
  let sc = { setlistId: original.setlistId, pages: [] };
  [original, ...following].forEach((s0, k) => s0.pages.forEach((p) => sc.pages.push({ ...structuredClone(p), _doc: 'd' + k })));
  const docByKey = (key) => docs.find((d) => d.key === key);
  const docAt = (i) => docByKey(sc.pages[clamp(i, 0, sc.pages.length - 1)]?._doc) || docs[0];
  const docPageIdx = (d) => sc.pages.reduce((a, p, i) => (p._doc === d.key ? (a.push(i), a) : a), []);
  const docScore = (d) => ({ ...d.meta, pages: JSON.parse(ser(sc.pages.filter((p) => p._doc === d.key))) });
  let shownDoc = null;
  let mode = S.mode;
  let zoom = 1;
  let pageIdx = 0;
  let editing = false;
  let tool = S.tool;
  let undoStack = [];
  let redoStack = [];
  let selected = null; // { i, id }
  let textEd = null;
  let destroyed = false;
  let endArmed = false;
  const dpr = () => Math.min(3, window.devicePixelRatio || 1);

  // ---------- DOM ----------
  const pagesEl = h('div.pages');
  const scroller = h('div.scroller', pagesEl);
  const titleEl = h('div.vtitle');
  const pageInd = h('button.pageind', { type: 'button', onclick: () => gotoDialog() });
  const zoomLbl = h('button.zoomlbl', { type: 'button', title: 'Ajustar (100%)', onclick: () => setZoom(1) });
  const modeBtn = iconBtn('book', 'Cambiar a modo libro', () => setMode(mode === 'scroll' ? 'book' : 'scroll'));
  const editBtn = h('button.btn.editbtn', { type: 'button', onclick: () => setEditing(!editing) }, icon('pen', 18), h('span.hide-sm', 'Anotar'));
  const saveInd = h('span.saveind');

  const topbar = h('header.vbar',
    iconBtn('back', 'Volver', () => exit()),
    titleEl,
    h('div.spacer'),
    saveInd,
    pageInd,
    h('div.zoomgrp', iconBtn('zoomOut', 'Alejar', () => setZoom(zoom / 1.2)), zoomLbl, iconBtn('zoomIn', 'Acercar', () => setZoom(zoom * 1.2))),
    modeBtn,
    iconBtn('crop', 'Editar página (recortar, girar, voltear, tamaño)', () => editPage(currentPage())),
    editBtn,
    iconBtn('more', 'Más opciones', (e) => moreMenu(e.currentTarget)));

  const toolbar = h('div.toolbar');
  const navPrev = h('button.navbtn.prev', { type: 'button', 'aria-label': 'Página anterior', onclick: () => prev() }, icon('chevL', 30));
  const navNext = h('button.navbtn.next', { type: 'button', 'aria-label': 'Página siguiente', onclick: () => next() }, icon('chevR', 30));
  const root2 = h('div.viewer', topbar, h('div.stage', scroller, navPrev, navNext), toolbar);
  root.append(root2);
  // Botones de las barras: se activan al levantar el dedo (respuesta inmediata y
  // fiable justo después de dibujar, cuando el navegador a veces omite el "click").
  let fastBtn = null, suppressUntil = 0;
  root2.addEventListener('pointerdown', (e) => {
    fastBtn = e.pointerType !== 'mouse' ? e.target.closest('.toolbar button, .vbar button') : null;
  }, true);
  root2.addEventListener('pointerup', (e) => {
    const b = e.target.closest('.toolbar button, .vbar button');
    if (b && b === fastBtn && !b.disabled) {
      suppressUntil = Date.now() + 700;
      b.click();
    }
    fastBtn = null;
  }, true);
  // El "click" nativo que llega después se descarta (puede caer en un menú recién abierto).
  const killGhost = (e) => {
    if (e.isTrusted && Date.now() < suppressUntil) {
      suppressUntil = 0;
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  };
  window.addEventListener('click', killGhost, true);
  // Evita que Espacio/Enter (p. ej. pedales) reactiven el último botón pulsado
  root2.addEventListener('click', (e) => {
    if (e.target.closest('button')) setTimeout(() => { if (document.activeElement?.tagName === 'BUTTON') document.activeElement.blur(); });
  });

  // ---------- Páginas ----------
  let pv = [];
  let attached = false;
  function refreshSeps() {
    for (const v of pv) {
      if (!v.sep) continue;
      const d = docAt(v.i);
      const num = docs.indexOf(d) + 1;
      v.sep.firstChild.textContent = d.meta.title;
      v.el.dataset.title = d.meta.title;
      v.sep.title = `Partitura ${num} de ${docs.length}`;
    }
  }
  const geomKey = (p) => JSON.stringify([p.crop, p.rot, p.flipH, p.flipV, p.scale, p.src, p.w, p.h]);

  function buildPages() {
    io.disconnect();
    pv.forEach(freeCanvas);
    let n = 0;
    pv = sc.pages.map((p, i) => {
      const startsDoc = i > 0 && p._doc !== sc.pages[i - 1]._doc;
      n = i === 0 || startsDoc ? 1 : n + 1;
      const base = h('canvas.base');
      const ink = h('canvas.ink');
      const el = h('div.page' + (startsDoc ? '.doc-start' : ''), { 'data-i': i }, base, ink, h('div.pnum', String(n)));
      const sep = startsDoc ? h('div.docsep', h('span')) : null;
      return { i, el, sep, base, ink, s: 1, s0: 1, baseKey: '', inkKey: '', inkDirty: true, gen: 0, vis: false };
    });
    attached = false;
    refreshSeps();
    pageIdx = clamp(pageIdx, 0, Math.max(0, pv.length - 1));
  }

  function freeCanvas(v) {
    v.gen++;
    v.base.width = v.base.height = 0;
    v.ink.width = v.ink.height = 0;
    v.baseKey = v.inkKey = '';
  }

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const v = pv[+e.target.dataset.i];
      if (!v || v.el !== e.target) continue;
      v.vis = e.isIntersecting;
      if (v.vis) renderPV(v);
      else freeCanvas(v);
    }
  }, { root: scroller, rootMargin: '150% 50%' });

  function renderPV(v) {
    const p = sc.pages[v.i];
    if (!p) return;
    const key = v.s.toFixed(5) + geomKey(p) + dpr();
    if (v.baseKey !== key) {
      v.baseKey = key;
      const g = ++v.gen;
      drawBase(v.base, p, v.s, dpr(), () => g === v.gen && !destroyed).catch((e) => console.warn(e));
    }
    if (v.inkKey !== key || v.inkDirty) {
      v.inkKey = key;
      v.inkDirty = false;
      drawInk(v.ink, p, v.s, dpr(), null, selected && selected.i === v.i ? selected.id : null);
    }
  }

  function shownPV() {
    if (mode === 'scroll') return pv.filter((v) => v.vis);
    return bookIndices().map((i) => pv[i]);
  }

  const renderVisible = debounce(() => shownPV().forEach(renderPV), 110);
  function redrawInk(i, extra = null) {
    const v = pv[i];
    if (!v) return;
    drawInk(v.ink, sc.pages[i], v.s, dpr(), extra, selected && selected.i === i ? selected.id : null);
  }

  // ---------- Disposición ----------
  function spreadCount() {
    if (S.spread === 'one') return 1;
    if (S.spread === 'two') return 2;
    return scroller.clientWidth > scroller.clientHeight * 1.15 ? 2 : 1;
  }
  function bookIndices() {
    const n = Math.min(spreadCount(), pv.length);
    const out = [];
    for (let k = 0; k < n && pageIdx + k < pv.length; k++) out.push(pageIdx + k);
    return out;
  }

  function setSize(v, w, hh) {
    v.el.style.width = w + 'px';
    v.el.style.height = hh + 'px';
  }

  function captureAnchor(fx, fy) {
    const sr = scroller.getBoundingClientRect();
    const cx = sr.left + fx, cy = sr.top + fy;
    let best = null, bd = Infinity;
    for (const v of mode === 'scroll' ? pv : bookIndices().map((i) => pv[i])) {
      const r = v.el.getBoundingClientRect();
      const d = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0;
      if (d < bd) { bd = d; best = { v, u: (cx - r.left) / r.width, w: (cy - r.top) / r.height }; }
      if (d === 0) break;
    }
    return best && { ...best, cx, cy };
  }
  function restoreAnchor(a) {
    if (!a) return;
    const r = a.v.el.getBoundingClientRect();
    scroller.scrollLeft += r.left + a.u * r.width - a.cx;
    scroller.scrollTop += r.top + a.w * r.height - a.cy;
  }

  function layout(focal) {
    const cw = scroller.clientWidth, ch = scroller.clientHeight;
    if (!cw || !ch) return;
    const anchor = focal !== false ? captureAnchor(focal?.x ?? cw / 2, focal?.y ?? ch / 3) : null;
    root2.classList.toggle('mode-book', mode === 'book');
    root2.classList.toggle('mode-scroll', mode === 'scroll');
    if (mode === 'scroll') {
      if (!attached) {
        pagesEl.replaceChildren(...pv.flatMap((v) => (v.sep ? [v.sep, v.el] : [v.el])));
        pv.forEach((v) => io.observe(v.el));
        attached = true;
      }
      const baseW = Math.min(cw - PAD * 2, 1400);
      const tw = baseW * zoom;
      for (const v of pv) {
        const { fw, fh } = frameSize(sc.pages[v.i]);
        v.s0 = baseW / fw;
        v.s = v.s0 * zoom;
        setSize(v, tw, fh * v.s);
        if (v.sep) v.sep.style.width = tw + 'px';
      }
      pagesEl.style.width = Math.max(cw, tw + PAD * 2) + 'px';
      pagesEl.style.minHeight = '';
    } else {
      io.disconnect();
      attached = false;
      const idx = bookIndices();
      const shown = idx.map((i) => pv[i]);
      pv.forEach((v) => { if (!idx.includes(v.i)) { v.vis = false; freeCanvas(v); } else v.vis = true; });
      const spread = h('div.spread', shown.map((v, k) => (k > 0 && v.el.classList.contains('doc-start') ? [h('div.docsep-v'), v.el] : v.el)));
      pagesEl.replaceChildren(spread);
      const gap = 6;
      const availH = ch - PAD * 2, availW = cw - PAD * 2 - gap * (shown.length - 1);
      const ss = shown.map((v) => availH / frameSize(sc.pages[v.i]).fh);
      const totalW = shown.reduce((a, v, k) => a + frameSize(sc.pages[v.i]).fw * ss[k], 0);
      const f = Math.min(1, availW / totalW);
      let tw = 0, th = 0;
      shown.forEach((v, k) => {
        const { fw, fh } = frameSize(sc.pages[v.i]);
        v.s0 = ss[k] * f;
        v.s = v.s0 * zoom;
        setSize(v, fw * v.s, fh * v.s);
        tw += fw * v.s;
        th = Math.max(th, fh * v.s);
      });
      pagesEl.style.width = Math.max(cw, tw + gap * (shown.length - 1) + PAD * 2) + 'px';
      pagesEl.style.minHeight = Math.max(ch, th + PAD * 2) + 'px';
      // precarga de las páginas siguientes
      for (let k = 1; k <= 2; k++) {
        const nv = pv[pageIdx + shown.length - 1 + k];
        if (nv) getRaster(sc.pages[nv.i], nv.s * sc.pages[nv.i].scale * dpr()).catch(() => {});
      }
    }
    restoreAnchor(anchor);
    zoomLbl.textContent = Math.round(zoom * 100) + '%';
    updatePageInd();
    renderVisible();
    if (mode === 'book') shownPV().forEach(renderPV);
    if (textEd) positionTextEd();
  }

  function setZoom(z, focal) {
    zoom = clamp(z, 0.3, 6);
    if (Math.abs(zoom - 1) < 0.04) zoom = 1;
    layout(focal);
  }

  function setMode(m) {
    const cur = currentPage();
    closeTextEd(true);
    mode = m;
    S.mode = m;
    saveSettings(S);
    zoom = 1;
    modeBtn.replaceChildren(icon(m === 'scroll' ? 'book' : 'scroll'));
    modeBtn.title = m === 'scroll' ? 'Cambiar a modo libro' : 'Cambiar a modo continuo (PDF)';
    pageIdx = cur;
    layout(false);
    if (m === 'scroll') scrollToPage(cur, false);
    else { scroller.scrollTop = 0; scroller.scrollLeft = 0; }
    toast(m === 'scroll' ? 'Modo continuo' : 'Modo libro', { ms: 1200 });
  }

  function currentPage() {
    if (mode === 'book') return pageIdx;
    const sr = scroller.getBoundingClientRect();
    const y = sr.top + sr.height * 0.35;
    for (const v of pv) {
      const r = v.el.getBoundingClientRect();
      if (r.bottom > y) return v.i;
    }
    return Math.max(0, pv.length - 1);
  }

  function updatePageInd() {
    const cur = mode === 'book' ? pageIdx : currentPage();
    const d = docAt(cur);
    const list = docPageIdx(d);
    const n = list.length;
    const rel = (i) => list.indexOf(i) + 1;
    if (mode === 'book') {
      const idx = bookIndices().filter((i) => sc.pages[i]._doc === d.key);
      pageInd.textContent = idx.length > 1 ? `${rel(idx[0])}-${rel(idx[idx.length - 1])} / ${n}` : `${rel(cur)} / ${n}`;
    } else pageInd.textContent = `${rel(cur)} / ${n}`;
    if (d !== shownDoc) setTitle();
  }

  function scrollToPage(i, smooth = true) {
    const v = pv[i];
    if (!v) return;
    const sr = scroller.getBoundingClientRect();
    const r = v.el.getBoundingClientRect();
    scroller.scrollTo({ top: scroller.scrollTop + r.top - sr.top - PAD, behavior: smooth ? 'smooth' : 'auto' });
  }

  function goPage(i) {
    i = clamp(i, 0, pv.length - 1);
    if (mode === 'book') {
      closeTextEd(true);
      const dir = i > pageIdx ? 1 : -1;
      pageIdx = i;
      layout(false);
      scroller.scrollTop = 0;
      scroller.scrollLeft = dir > 0 ? 0 : scroller.scrollWidth;
      pagesEl.animate([{ opacity: 0.35, transform: `translateX(${dir * 24}px)` }, { opacity: 1, transform: 'none' }], { duration: 170, easing: 'ease-out' });
    } else scrollToPage(i);
  }

  async function next() {
    if (mode === 'book') {
      const n = bookIndices().length;
      if (pageIdx + n < pv.length) { endArmed = false; return goPage(pageIdx + n); }
    } else {
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
      if (!atEnd) { endArmed = false; return scroller.scrollBy({ top: scroller.clientHeight * 0.85, behavior: 'smooth' }); }
    }
    toast('Fin del setlist', { ms: 1500 });
  }
  function prev() {
    endArmed = false;
    if (mode === 'book') return goPage(pageIdx - bookIndices().length >= 0 ? pageIdx - bookIndices().length : 0);
    scroller.scrollBy({ top: -scroller.clientHeight * 0.85, behavior: 'smooth' });
  }

  let sibCache = null;
  async function siblings() {
    if (!sibCache) sibCache = await db.scoresIn(sc.setlistId);
    return sibCache;
  }

  // ---------- Guardado (original + versión editada) ----------
  let saving = Promise.resolve();
  let dirty = false;
  const persist = debounce(() => {
    saving = saving.then(async () => {
      if (!dirty) return;
      dirty = false;
      for (const d of docs) {
        const json = ser(sc.pages.filter((p) => p._doc === d.key));
        if (json === d.saved) continue;
        await ensureEditedCopy(d);
        await db.saveScore({ ...d.meta, pages: JSON.parse(json) });
        d.saved = json;
      }
      saveInd.textContent = 'Guardado';
      saveInd.className = 'saveind ok';
    }).catch((e) => { console.error(e); toast('Error al guardar: ' + e.message, { ms: 5000 }); });
  }, 700);

  async function flushSave() {
    persist.flush();
    await saving;
  }

  async function ensureEditedCopy(d) {
    if (d.meta.kind !== 'original') return;
    const origId = d.meta.id;
    const copy = docScore(d);
    copy.id = uid();
    copy.kind = 'edited';
    copy.parentId = origId;
    copy.title = editedTitle(d.meta.title);
    copy.createdAt = Date.now();
    await db.insertScore(copy, sc.setlistId, origId);
    delete copy.pages;
    d.meta = copy;
    sibCache = null;
    if (d === docs[0]) nav.open(copy.id);
    shownDoc = null;
    setTitle();
    refreshSeps();
    toast('Cambios guardados en una versión editada. El original se conserva.', { ms: 3500 });
  }

  function changed() {
    dirty = true;
    saveInd.textContent = 'Guardando…';
    saveInd.className = 'saveind';
    persist();
  }

  function snapshot() { return structuredClone(sc.pages); }
  function pushHistory(snap = snapshot()) {
    undoStack.push(snap);
    if (undoStack.length > 60) undoStack.shift();
    redoStack = [];
    updateUndo();
  }
  function restore(pages) {
    const structural = pages.length !== sc.pages.length || pages.some((p, i) => p.id !== sc.pages[i].id || p._doc !== sc.pages[i]._doc);
    sc.pages = pages;
    selected = null;
    if (structural) buildPages();
    pv.forEach((v) => { v.inkDirty = true; v.baseKey = v.baseKey && 'x'; });
    layout();
    shownPV().forEach(renderPV);
    changed();
    updateUndo();
    refreshToolbar();
  }
  function undo() {
    closeTextEd(true);
    if (!undoStack.length) return;
    redoStack.push(snapshot());
    restore(undoStack.pop());
  }
  function redo() {
    closeTextEd(true);
    if (!redoStack.length) return;
    undoStack.push(snapshot());
    restore(redoStack.pop());
  }
  let undoBtn, redoBtn;
  function updateUndo() {
    if (undoBtn) undoBtn.disabled = !undoStack.length;
    if (redoBtn) redoBtn.disabled = !redoStack.length;
  }

  // ---------- Edición de páginas ----------
  function editPage(i) {
    if (!sc.pages[i]) return;
    closeTextEd(true);
    const d = docAt(i);
    openPageEditor(sc.pages[i], {
      count: docPageIdx(d).length,
      onApply: (geom, applyAll) => {
        pushHistory();
        const targets = applyAll ? sc.pages.filter((p) => p._doc === d.key) : [sc.pages[i]];
        for (const p of targets) Object.assign(p, structuredClone(geom));
        changed();
        pageIdx = Math.min(pageIdx, pv.length - 1);
        layout();
        if (mode === 'scroll') scrollToPage(i, false);
      },
    });
  }

  function rotateCurrent(d) {
    const i = currentPage();
    pushHistory();
    const p = sc.pages[i];
    p.rot = (p.rot + d + 360) % 360;
    changed();
    layout();
    if (mode === 'scroll') scrollToPage(i, false);
  }

  function managePages() {
    closeTextEd(true);
    const d = docAt(currentPage());
    const start = docPageIdx(d)[0];
    openPageManager(docScore(d), (updated) => {
      pushHistory();
      const others = sc.pages.filter((p) => p._doc !== d.key);
      const mine = updated.pages.map((p) => ({ ...p, _doc: d.key }));
      const at = sc.pages.slice(0, start).filter((p) => p._doc !== d.key).length;
      others.splice(at, 0, ...mine);
      sc.pages = others;
      buildPages();
      changed();
      layout(false);
    }, { inViewer: true, onOpenPage: (i) => goPage(start + i) });
  }

  // ---------- Herramientas de anotación ----------
  function setEditing(on) {
    editing = on;
    closeTextEd(true);
    selected = null;
    pv.forEach((v) => (v.inkDirty = true));
    shownPV().forEach(renderPV);
    root2.classList.toggle('editing', on);
    root2.classList.remove('immersive');
    editBtn.classList.toggle('on', on);
    updateTouchAction();
    refreshToolbar();
    requestAnimationFrame(() => layout());
  }

  function setTool(t) {
    closeTextEd(true);
    tool = t;
    S.tool = t;
    saveSettings(S);
    if (t !== 'select' && selected) {
      const i = selected.i;
      selected = null;
      redrawInk(i);
    }
    updateTouchAction();
    refreshToolbar();
  }

  function updateTouchAction() {
    const draws = editing && tool !== 'hand';
    scroller.style.touchAction = draws && !S.stylusOnly ? 'none' : 'pan-x pan-y';
    root2.classList.toggle('drawing', draws);
  }

  const tcfg = () => S.tools[tool] || {};

  function refreshToolbar() {
    toolbar.innerHTML = '';
    if (!editing) return;
    const cfg = tcfg();
    const selItem = getSelected();

    const toolsGrp = h('div.tgrp', TOOLS.map((t) =>
      h('button.tbtn' + (tool === t.id ? '.on' : ''), { type: 'button', title: t.label, 'aria-label': t.label, onclick: () => setTool(t.id) }, icon(t.icon, 20))));

    const parts = [toolsGrp];

    const colorTarget = selItem || (['pen', 'hl', 'under', 'line', 'text', 'stamp'].includes(tool) ? cfg : null);
    if (colorTarget) {
      const cur = (selItem ? selItem.color : cfg.color) || '#1a1a1a';
      const custom = h('input.colorin', { type: 'color', value: cur, title: 'Otro color', oninput: (e) => applyColor(e.target.value) });
      parts.push(h('div.tgrp.colors',
        COLORS.map((c) => h('button.swatch' + (c.toLowerCase() === cur.toLowerCase() ? '.on' : ''), { type: 'button', style: { background: c }, title: c, onclick: () => applyColor(c) })),
        h('label.swatch.custom', { title: 'Color personalizado' }, custom)));
    }

    const isText = tool === 'text' || tool === 'stamp' || (selItem && selItem.t === 'text');
    if (['pen', 'hl', 'under', 'line', 'eraser'].includes(tool) && !(selItem && selItem.t === 'text')) {
      const [mn, mx, st] = tool === 'eraser' ? [6, 80, 1] : tool === 'hl' || tool === 'under' ? [4, 50, 1] : [0.5, 20, 0.5];
      const dot = h('span.sizedot');
      const upd = () => {
        const w = Math.min(28, cfg.width);
        dot.style.width = dot.style.height = Math.max(3, w) + 'px';
        dot.style.background = tool === 'eraser' ? 'transparent' : cfg.color;
        dot.style.opacity = tool === 'hl' || tool === 'under' ? 0.5 : 1;
        val.textContent = cfg.width;
      };
      const val = h('small.sizeval');
      const range = h('input.range', { type: 'range', min: mn, max: mx, step: st, value: cfg.width, oninput: (e) => { cfg.width = +e.target.value; upd(); saveSettings(S); } });
      parts.push(h('div.tgrp.size', h('span.dotbox', dot), range, val));
      upd();
    }
    if (isText) {
      const tgt = selItem && selItem.t === 'text' ? null : (tool === 'stamp' ? S.tools.stamp : S.tools.text);
      const itemOrCfg = textEd ? textEd.item : selItem && selItem.t === 'text' ? selItem : tgt;
      const sizePx = itemOrCfg === tgt ? tgt.size : Math.round(displayTextSize(itemOrCfg));
      const sizeIn = h('input.range', { type: 'range', min: 8, max: 96, step: 1, value: sizePx, oninput: (e) => applyText({ sizePx: +e.target.value }) });
      const grp = [h('span.lbl', 'Tamaño'), sizeIn];
      if (tool !== 'stamp' || selItem) {
        const fsel = h('select.fontsel', { onchange: (e) => applyText({ font: e.target.value }) },
          Object.entries(FONTS).map(([k, f]) => h('option', { value: k, selected: (itemOrCfg.font || 'sans') === k }, f.label)));
        grp.unshift(fsel);
        grp.push(
          h('button.tbtn.b' + (itemOrCfg.bold ? '.on' : ''), { type: 'button', title: 'Negrita', onclick: () => applyText({ bold: !itemOrCfg.bold }) }, h('b', 'B')),
          h('button.tbtn.i' + (itemOrCfg.italic ? '.on' : ''), { type: 'button', title: 'Cursiva', onclick: () => applyText({ italic: !itemOrCfg.italic }) }, h('i', 'I')));
      }
      parts.push(h('div.tgrp.textopts', grp));
    }
    if (tool === 'stamp' && !selItem) {
      parts.push(h('div.tgrp', h('button.btn.sm.stampsel', { type: 'button', onclick: stampPicker }, h('span.stampprev', S.tools.stamp.stamp), 'Elegir símbolo')));
    }
    if (selItem) {
      parts.push(h('div.tgrp',
        selItem.t === 'text' && h('button.tbtn', { type: 'button', title: 'Editar texto', onclick: () => { const it = getSelected(); const i = selected.i; selected = null; openTextEd(pv[i], null, it); } }, icon('edit', 20)),
        h('button.tbtn', { type: 'button', title: 'Duplicar', onclick: duplicateSelected }, icon('dup', 20)),
        h('button.tbtn.danger', { type: 'button', title: 'Eliminar', onclick: deleteSelected }, icon('trash', 20))));
    }
    undoBtn = h('button.tbtn', { type: 'button', title: 'Deshacer (Ctrl+Z)', onclick: undo }, icon('undo', 20));
    redoBtn = h('button.tbtn', { type: 'button', title: 'Rehacer (Ctrl+Y)', onclick: redo }, icon('redo', 20));
    parts.push(h('div.tgrp', undoBtn, redoBtn));
    parts.push(h('button.btn.primary.sm.done', { type: 'button', onclick: () => setEditing(false) }, icon('check', 18), 'Listo'));
    toolbar.append(h('div.tbar-inner', parts));
    updateUndo();
  }

  function displayTextSize(it) {
    // tamaño en px a zoom 1 para un texto existente
    const i = textEd ? textEd.v.i : selected ? selected.i : currentPage();
    const v = pv[i];
    return it.size * v.s0 * sc.pages[i].scale;
  }

  function stampPicker() {
    const m = modal({
      title: 'Símbolos musicales',
      body: h('div.stamps', STAMPS.map((g) => h('div.stampgrp',
        h('div.lbl', g.g),
        h('div.stamprow', g.items.map((st) => h('button.stamp', {
          type: 'button',
          style: { fontFamily: FONTS[g.style.font].css, fontWeight: g.style.bold ? 700 : 400, fontStyle: g.style.italic ? 'italic' : 'normal' },
          onclick: () => { S.tools.stamp.stamp = st; saveSettings(S); m.close(); refreshToolbar(); toast('Toca la partitura para colocar «' + st + '»', { ms: 1500 }); },
        }, st)))))),
    });
  }

  function getSelected() {
    if (!selected) return null;
    return sc.pages[selected.i]?.ann.find((a) => a.id === selected.id) || null;
  }

  function applyColor(c) {
    const it = getSelected();
    if (textEd) {
      textEd.item.color = c;
      textEd.ta.style.color = c;
      S.tools.text.color = c;
    } else if (it) {
      pushHistory();
      it.color = c;
      redrawInk(selected.i);
      changed();
    } else {
      tcfg().color = c;
    }
    saveSettings(S);
    refreshToolbar();
  }

  function applyText(o) {
    const it = textEd ? textEd.item : getSelected();
    const target = it && it.t === 'text' ? it : null;
    const cfg = tool === 'stamp' ? S.tools.stamp : S.tools.text;
    if (o.sizePx != null) cfg.size = o.sizePx;
    if (o.font) S.tools.text.font = o.font;
    if (o.bold != null) S.tools.text.bold = o.bold;
    if (o.italic != null) S.tools.text.italic = o.italic;
    saveSettings(S);
    if (target) {
      const i = textEd ? textEd.v.i : selected.i;
      if (!textEd) pushHistory();
      if (o.sizePx != null) target.size = o.sizePx / (pv[i].s0 * sc.pages[i].scale);
      if (o.font) target.font = o.font;
      if (o.bold != null) target.bold = o.bold;
      if (o.italic != null) target.italic = o.italic;
      if (textEd) positionTextEd();
      else { redrawInk(i); changed(); }
    }
    if (o.sizePx == null) refreshToolbar();
  }

  function deleteSelected() {
    if (!selected) return;
    pushHistory();
    const p = sc.pages[selected.i];
    p.ann = p.ann.filter((a) => a.id !== selected.id);
    const i = selected.i;
    selected = null;
    redrawInk(i);
    changed();
    refreshToolbar();
  }
  function duplicateSelected() {
    const it = getSelected();
    if (!it) return;
    pushHistory();
    const c = structuredClone(it);
    c.id = uid();
    const v = pv[selected.i];
    const off = 14 / (v.s * sc.pages[selected.i].scale);
    translateItem(c, off, off);
    sc.pages[selected.i].ann.push(c);
    selected.id = c.id;
    redrawInk(selected.i);
    changed();
  }

  // ---------- Texto ----------
  function openTextEd(v, srcPt, existing) {
    closeTextEd(true);
    const p = sc.pages[v.i];
    let snap = null;
    let item;
    if (existing) {
      snap = snapshot();
      item = existing;
      p.ann = p.ann.filter((a) => a !== existing);
      redrawInk(v.i);
    } else {
      const c = S.tools.text;
      item = { id: uid(), t: 'text', x: srcPt.x, y: srcPt.y, text: '', font: c.font, size: c.size / (v.s0 * p.scale), color: c.color, bold: c.bold, italic: c.italic };
    }
    const ta = h('textarea.texted', { value: item.text, rows: 1, spellcheck: false, placeholder: 'Escribe…' });
    ta.addEventListener('input', () => { item.text = ta.value; autosize(); });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTextEd(false); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); closeTextEd(true); }
    });
    ta.addEventListener('pointerdown', (e) => e.stopPropagation());
    const autosize = () => {
      ta.style.height = 'auto';
      ta.style.height = ta.scrollHeight + 'px';
      ta.style.width = 'auto';
      ta.style.width = Math.max(60, ta.scrollWidth + 8) + 'px';
    };
    textEd = { v, item, ta, snap, existing: !!existing, autosize };
    v.el.append(ta);
    positionTextEd();
    ta.focus({ preventScroll: true });
    setTimeout(() => ta.focus({ preventScroll: true }), 30);
    refreshToolbar();
  }

  function positionTextEd() {
    if (!textEd) return;
    const { v, item, ta } = textEd;
    const p = sc.pages[v.i];
    const M = pageMatrix(p, v.s);
    const d = M.transformPoint({ x: item.x, y: item.y });
    const px = item.size * v.s * p.scale;
    ta.style.left = d.x + 'px';
    ta.style.top = d.y + 'px';
    ta.style.font = fontString(item, px);
    ta.style.lineHeight = '1.2';
    ta.style.color = item.color;
    textEd.autosize();
  }

  function closeTextEd(commit) {
    if (!textEd) return;
    const { v, item, ta, snap, existing } = textEd;
    textEd = null;
    ta.remove();
    const p = sc.pages[v.i];
    if (!p) return;
    const text = item.text.replace(/\s+$/, '');
    if (commit && text) {
      item.text = text;
      pushHistory(snap || snapshot());
      p.ann.push(item);
      changed();
    } else if (existing) {
      if (commit) { pushHistory(snap); changed(); } // texto vaciado -> borrado
      else p.ann.push(item);
    }
    redrawInk(v.i);
    refreshToolbar();
  }

  // ---------- Entrada de puntero ----------
  let act = null; // acción de dibujo en curso
  const touches = new Map(); // pointerId -> {x,y}
  let pinch = null;

  function pagePoint(v, e) {
    const r = v.el.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const M = pageMatrix(sc.pages[v.i], v.s);
    const sp = M.inverse().transformPoint({ x, y });
    return { x, y, sx: sp.x, sy: sp.y, M };
  }

  function pvFromEvent(e) {
    const el = e.target.closest?.('.page');
    if (!el || !pagesEl.contains(el)) return null;
    return pv[+el.dataset.i] || null;
  }

  let tap = null;
  scroller.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (e.pointerType === 'pen' && !S.stylusOnly && editing) {
      S.stylusOnly = true;
      saveSettings(S);
      updateTouchAction();
      toast('Lápiz óptico detectado: el dedo desplaza y el lápiz dibuja', { ms: 3000 });
    }
    const drawMode = editing && tool !== 'hand';
    const touchIgnored = e.pointerType === 'touch' && (S.stylusOnly || touches.size > 1);
    if (touches.size > 1 && act && act.pointerType === 'touch') cancelAction();
    if (!drawMode || touchIgnored) {
      if (touches.size <= 1 && e.button === 0) tap = { x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId };
      return;
    }
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const v = pvFromEvent(e);
    if (textEd && (!v || e.target !== textEd.ta)) { closeTextEd(true); if (tool === 'text') return; }
    if (!v) return;
    e.preventDefault();
    startAction(v, e);
  });

  scroller.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' && touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (act && act.pointerId === e.pointerId) moveAction(e);
  });

  const endPointer = (e) => {
    touches.delete(e.pointerId);
    if (act && act.pointerId === e.pointerId) {
      if (e.type === 'pointercancel') cancelAction();
      else endAction(e);
    }
    if (tap && tap.id === e.pointerId) {
      const dx = e.clientX - tap.x, dy = e.clientY - tap.y, dt = Date.now() - tap.t;
      tap = null;
      if (e.type === 'pointercancel') return;
      const noHScroll = scroller.scrollWidth <= scroller.clientWidth + 2;
      if (mode === 'book' && noHScroll && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4 && dt < 800) {
        dx < 0 ? next() : prev();
      } else if (Math.hypot(dx, dy) < 10 && dt < 400) handleTap(e);
    }
  };
  scroller.addEventListener('pointerup', endPointer);
  scroller.addEventListener('pointercancel', endPointer);

  function handleTap(e) {
    if (editing && tool !== 'hand') return;
    const sr = scroller.getBoundingClientRect();
    const fx = (e.clientX - sr.left) / sr.width;
    if (mode === 'book' && fx < 0.28) return prev();
    if (mode === 'book' && fx > 0.72) return next();
    if (!editing) root2.classList.toggle('immersive');
  }

  // Pellizco (zoom) y desplazamiento a dos dedos
  scroller.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      const [a, b] = e.touches;
      pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: zoom, mx: (a.clientX + b.clientX) / 2, my: (a.clientY + b.clientY) / 2 };
      tap = null;
      if (act && act.pointerType === 'touch') cancelAction();
    }
  }, { passive: true });
  let pinchRaf = 0;
  scroller.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    if (e.cancelable) e.preventDefault();
    const [a, b] = e.touches;
    const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const mx = (a.clientX + b.clientX) / 2, my = (a.clientY + b.clientY) / 2;
    const manualPan = scroller.style.touchAction === 'none';
    const pdx = mx - pinch.mx, pdy = my - pinch.my;
    pinch.mx = mx; pinch.my = my;
    const nz = pinch.z * (d / pinch.d);
    cancelAnimationFrame(pinchRaf);
    pinchRaf = requestAnimationFrame(() => {
      if (manualPan) scroller.scrollBy(-pdx, -pdy);
      const sr = scroller.getBoundingClientRect();
      if (Math.abs(nz - zoom) > 0.01) setZoom(nz, { x: mx - sr.left, y: my - sr.top });
    });
  }, { passive: false });
  scroller.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; });

  scroller.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const sr = scroller.getBoundingClientRect();
    setZoom(zoom * Math.exp(-e.deltaY * 0.0022), { x: e.clientX - sr.left, y: e.clientY - sr.top });
  }, { passive: false });

  let scrollRaf = 0;
  scroller.addEventListener('scroll', () => {
    cancelAnimationFrame(scrollRaf);
    scrollRaf = requestAnimationFrame(() => { if (mode === 'scroll') { pageIdx = currentPage(); updatePageInd(); } });
  }, { passive: true });

  function startAction(v, e) {
    const p = sc.pages[v.i];
    const pt = pagePoint(v, e);
    const cfg = tcfg();
    const wSrc = (w) => w / (v.s0 * p.scale);
    try { scroller.setPointerCapture(e.pointerId); } catch {}
    const base = { v, pointerId: e.pointerId, pointerType: e.pointerType, start: pt };
    switch (tool) {
      case 'pen':
      case 'hl':
        act = { ...base, item: { id: uid(), t: tool, color: cfg.color, width: wSrc(cfg.width), pts: [pt.sx, pt.sy] }, last: pt };
        redrawInk(v.i, act.item);
        break;
      case 'under':
      case 'line':
        act = { ...base, item: { id: uid(), t: 'line', hl: tool === 'under', color: cfg.color, width: wSrc(cfg.width), x1: pt.sx, y1: pt.sy, x2: pt.sx, y2: pt.sy } };
        break;
      case 'eraser':
        act = { ...base, snap: snapshot(), erased: false };
        eraseAt(v, pt);
        break;
      case 'select': {
        const hit = [...p.ann].reverse().find((a) => hitItem(a, pt.x, pt.y, 10, pt.M, v.s, p));
        const prevSel = selected;
        selected = hit ? { i: v.i, id: hit.id } : null;
        if (prevSel && prevSel.i !== v.i) redrawInk(prevSel.i);
        redrawInk(v.i);
        refreshToolbar();
        if (hit) act = { ...base, item: hit, snap: snapshot(), lastS: { x: pt.sx, y: pt.sy }, moved: false };
        break;
      }
      case 'text': {
        const hit = [...p.ann].reverse().find((a) => a.t === 'text' && hitItem(a, pt.x, pt.y, 6, pt.M, v.s, p));
        act = { ...base, textHit: hit };
        break;
      }
      case 'stamp':
        act = { ...base };
        break;
    }
  }

  function moveAction(e) {
    const { v } = act;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    if (tool === 'select') {
      if (!act.item) return;
      const pt = pagePoint(v, e);
      if (!act.moved && Math.hypot(pt.x - act.start.x, pt.y - act.start.y) < 4) return;
      act.moved = true;
      translateItem(act.item, pt.sx - act.lastS.x, pt.sy - act.lastS.y);
      act.lastS = { x: pt.sx, y: pt.sy };
      scheduleLive();
    } else if (act.item && (act.item.t === 'pen' || act.item.t === 'hl')) {
      for (const ce of evs.length ? evs : [e]) {
        const pt = pagePoint(v, ce);
        if (Math.hypot(pt.x - act.last.x, pt.y - act.last.y) < 0.8) continue;
        act.item.pts.push(pt.sx, pt.sy);
        act.last = pt;
      }
      scheduleLive();
    } else if (act.item && act.item.t === 'line') {
      const pt = pagePoint(v, e);
      let { sx, sy } = pt;
      // Ajuste a horizontal/vertical si está cerca (en pantalla)
      const dx = pt.x - act.start.x, dy = pt.y - act.start.y;
      const ang = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI);
      if (ang < 6 || ang > 174) { const q = pt.M.inverse().transformPoint({ x: pt.x, y: act.start.y }); sx = q.x; sy = q.y; }
      else if (Math.abs(ang - 90) < 6) { const q = pt.M.inverse().transformPoint({ x: act.start.x, y: pt.y }); sx = q.x; sy = q.y; }
      act.item.x2 = sx; act.item.y2 = sy;
      scheduleLive();
    } else if (tool === 'eraser') {
      for (const ce of evs.length ? evs : [e]) eraseAt(v, pagePoint(v, ce));
    }
  }

  let liveRaf = 0;
  function scheduleLive() {
    if (liveRaf) return;
    liveRaf = requestAnimationFrame(() => {
      liveRaf = 0;
      if (!act) return;
      const isNew = act.item && tool !== 'select';
      redrawInk(act.v.i, isNew ? act.item : null);
    });
  }

  function eraseAt(v, pt) {
    const p = sc.pages[v.i];
    const r = S.tools.eraser.width / 2;
    const before = p.ann.length;
    p.ann = p.ann.filter((a) => !hitItem(a, pt.x, pt.y, r, pt.M, v.s, p));
    if (p.ann.length !== before) { act.erased = true; redrawInk(v.i); }
  }

  function endAction(e) {
    const a = act;
    act = null;
    cancelAnimationFrame(liveRaf);
    liveRaf = 0;
    const { v } = a;
    const p = sc.pages[v.i];
    if (a.item && tool !== 'select') {
      if (a.item.t === 'line' && a.item.x1 === a.item.x2 && a.item.y1 === a.item.y2) { redrawInk(v.i); return; }
      pushHistory();
      p.ann.push(a.item);
      redrawInk(v.i);
      changed();
    } else if (tool === 'eraser') {
      if (a.erased) { pushHistory(a.snap); changed(); }
    } else if (tool === 'select') {
      if (a.item && a.moved) { pushHistory(a.snap); redrawInk(v.i); changed(); }
    } else if (tool === 'text') {
      if (a.textHit) openTextEd(v, null, a.textHit);
      else openTextEd(v, { x: a.start.sx, y: a.start.sy }, null);
    } else if (tool === 'stamp') {
      const c = S.tools.stamp;
      const st = stampStyle(c.stamp);
      const size = c.size / (v.s0 * p.scale);
      // Centrar el símbolo en el punto tocado (en pantalla)
      const M = pageMatrix(p, v.s);
      const px = c.size * zoom;
      const q = M.inverse().transformPoint({ x: a.start.x - px * 0.3 * c.stamp.length, y: a.start.y - px * 0.6 });
      pushHistory();
      p.ann.push({ id: uid(), t: 'text', x: q.x, y: q.y, text: c.stamp, font: st.font, size, color: c.color, bold: !!st.bold, italic: !!st.italic });
      redrawInk(v.i);
      changed();
    }
  }

  function cancelAction() {
    if (!act) return;
    const a = act;
    act = null;
    if (a.snap && (a.erased || a.moved)) { sc.pages = a.snap; pv.forEach((v) => (v.inkDirty = true)); shownPV().forEach(renderPV); }
    redrawInk(a.v.i);
  }

  // ---------- Teclado (incluye pedales Bluetooth) ----------
  function onKey(e) {
    if (e.target.matches?.('input, textarea, select')) return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if ((e.ctrlKey || e.metaKey) && (k === '+' || k === '=')) { e.preventDefault(); setZoom(zoom * 1.2); return; }
    if ((e.ctrlKey || e.metaKey) && k === '-') { e.preventDefault(); setZoom(zoom / 1.2); return; }
    if ((e.ctrlKey || e.metaKey) && k === '0') { e.preventDefault(); setZoom(1); return; }
    if (['ArrowRight', 'PageDown', ' '].includes(k) || (k === 'ArrowDown' && mode === 'book')) { e.preventDefault(); next(); }
    else if (['ArrowLeft', 'PageUp'].includes(k) || (k === 'ArrowUp' && mode === 'book')) { e.preventDefault(); prev(); }
    else if ((k === 'Delete' || k === 'Backspace') && selected) { e.preventDefault(); deleteSelected(); }
    else if (k === 'Home') goPage(0);
    else if (k === 'End') goPage(pv.length - 1);
  }
  addEventListener('keydown', onKey);

  const ro = new ResizeObserver(() => layout());
  ro.observe(scroller);

  // ---------- Menú y diálogos ----------
  async function moreMenu(anchor) {
    const sib = await siblings();
    const cd = docAt(currentPage());
    const cur = cd.meta;
    const k = sib.findIndex((s) => s.id === docs[0].meta.id);
    const parent = cur.parentId && sib.find((s) => s.id === cur.parentId);
    const editedChild = cur.kind === 'original' && sib.find((s) => s.parentId === cur.id);
    menu(anchor, [
      { icon: 'rotL', label: 'Girar página a la izquierda', onClick: () => rotateCurrent(-90) },
      { icon: 'rotR', label: 'Girar página a la derecha', onClick: () => rotateCurrent(90) },
      { icon: 'crop', label: 'Recortar / voltear / tamaño…', onClick: () => editPage(currentPage()) },
      { icon: 'pages', label: 'Gestionar páginas…', onClick: managePages },
      '-',
      mode === 'book' && { icon: 'book', label: 'Páginas a la vez: ' + ({ auto: 'automático', one: 'una', two: 'dos' })[S.spread], onClick: () => {
        S.spread = S.spread === 'auto' ? 'one' : S.spread === 'one' ? 'two' : 'auto';
        saveSettings(S);
        layout(false);
        toast('Páginas a la vez: ' + ({ auto: 'automático', one: 'una', two: 'dos' })[S.spread], { ms: 1200 });
      } },
      { icon: 'moon', label: 'Modo noche', active: S.night, onClick: () => { S.night = !S.night; saveSettings(S); root2.classList.toggle('night', S.night); } },
      { icon: 'pen', label: 'Dibujar solo con lápiz óptico', active: S.stylusOnly, onClick: () => { S.stylusOnly = !S.stylusOnly; saveSettings(S); updateTouchAction(); toast(S.stylusOnly ? 'El dedo desplaza; el lápiz dibuja' : 'El dedo también dibuja', { ms: 1800 }); } },
      document.fullscreenEnabled && { icon: 'full', label: 'Pantalla completa', onClick: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {})) },
      '-',
      { icon: 'dup', label: 'Guardar como nueva copia', onClick: saveAsNewCopy },
      parent && { icon: 'music', label: 'Abrir original', onClick: async () => { await flushSave(); nav.goto(parent.id); } },
      editedChild && { icon: 'edit', label: 'Abrir versión editada', onClick: async () => { await flushSave(); nav.goto(editedChild.id); } },
      { icon: 'download', label: 'Exportar PDF (con anotaciones)', onClick: async () => { await flushSave(); exportScorePdf(docScore(docAt(currentPage()))); } },
      '-',
      k > 0 && { icon: 'chevL', label: 'Anterior: ' + sib[k - 1].title, onClick: async () => { await flushSave(); nav.goto(sib[k - 1].id); } },
      docs.length > 1 && { icon: 'list', label: 'Ir a partitura…', onClick: gotoScoreDialog },
    ]);
  }

  async function saveAsNewCopy() {
    await flushSave();
    const d = docAt(currentPage());
    const c = docScore(d);
    c.id = uid();
    c.kind = 'edited';
    c.parentId = d.meta.kind === 'original' ? d.meta.id : d.meta.parentId;
    c.title = d.meta.title.replace(/\s*\((editada|copia)( \d+)?\)$/i, '') + ' (copia)';
    c.createdAt = Date.now();
    await db.insertScore(c, sc.setlistId, d.meta.id);
    sibCache = null;
    toast('Copia creada', { action: 'Abrir', onAction: () => nav.goto(c.id) });
  }

  function gotoDialog() {
    const grid = h('div.gotogrid');
    const d = docAt(currentPage());
    const m = modal({ title: 'Ir a página · ' + d.meta.title, body: grid, wide: true });
    const obs = new IntersectionObserver((ents) => {
      for (const en of ents) if (en.isIntersecting) {
        obs.unobserve(en.target);
        const i = +en.target.dataset.i;
        renderPageToCanvas(sc.pages[i], 160).then((c) => en.target.querySelector('.gthumb').append(c));
      }
    }, { root: m.box.querySelector('.modal-body') });
    docPageIdx(d).forEach((i, n) => {
      const cell = h('button.gotocell' + (i === currentPage() ? '.on' : ''), { type: 'button', 'data-i': i, onclick: () => { m.close(); goPage(i); } }, h('div.gthumb'), h('span', String(n + 1)));
      grid.append(cell);
      obs.observe(cell);
    });
  }

  function setTitle() {
    const d = docAt(mode === 'book' ? pageIdx : currentPage());
    shownDoc = d;
    titleEl.replaceChildren(h('b', d.meta.title), d.meta.kind === 'edited' ? h('span.badge.ed', 'Editada') : h('span.badge', 'Original'));
  }

  function gotoScoreDialog() {
    const cur = docAt(currentPage());
    const m = modal({
      title: 'Ir a partitura',
      body: h('div.pick-list', docs.map((d, k) => h('button.pick-item' + (d === cur ? '.on' : ''), {
        type: 'button',
        onclick: () => { m.close(); goPage(docPageIdx(d)[0]); },
      }, h('b.docnum', String(k + 1)), h('span', d.meta.title)))),
    });
  }

  async function exit() {
    closeTextEd(true);
    await flushSave();
    nav.exit();
  }

  // ---------- Bloqueo de pantalla encendida ----------
  let wake = null;
  const reqWake = async () => { try { wake = await navigator.wakeLock?.request('screen'); } catch {} };
  const onVis = () => { if (document.visibilityState === 'visible') reqWake(); else flushSave(); };
  document.addEventListener('visibilitychange', onVis);
  reqWake();

  // ---------- Inicio ----------
  setTitle();
  root2.classList.toggle('night', S.night);
  modeBtn.replaceChildren(icon(mode === 'scroll' ? 'book' : 'scroll'));
  buildPages();
  updateTouchAction();
  refreshToolbar();
  requestAnimationFrame(() => layout(false));

  return {
    onBack() {
      if (textEd) { closeTextEd(true); return true; }
      if (editing) { setEditing(false); return true; }
      exit();
      return true;
    },
    destroy() {
      destroyed = true;
      persist.flush();
      removeEventListener('keydown', onKey);
      window.removeEventListener('click', killGhost, true);
      document.removeEventListener('visibilitychange', onVis);
      ro.disconnect();
      io.disconnect();
      wake?.release?.().catch(() => {});
      pv.forEach(freeCanvas);
    },
  };
}
