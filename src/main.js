import './styles.css';
import * as db from './db.js';
import { h, icon, iconBtn, fmtDate, isNative } from './util.js';
import { modal, menu, toast, confirmDialog, promptDialog, pickSetlist, closeTopLayer } from './ui.js';
import { importFiles, pickFiles, exportScorePdf, exportBackup, importBackup, makeScore, blankPage } from './io.js';
import { renderPageToCanvas } from './render.js';
import { openViewer } from './viewer.js';
import { openPageManager } from './pages.js';

const app = document.getElementById('app');
let current = null; // vista actual { destroy }

// ---------- Miniaturas ----------
const thumbCache = new Map();
function thumb(score) {
  const el = h('div.thumb');
  const p = score.pages[0];
  if (!p) return el;
  const key = score.id + ':' + score.updatedAt;
  const set = (url) => { el.style.backgroundImage = `url(${url})`; el.classList.add('ok'); };
  if (thumbCache.has(key)) set(thumbCache.get(key));
  else
    renderPageToCanvas(p, 180)
      .then((c) => new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8)))
      .then((b) => { const u = URL.createObjectURL(b); thumbCache.set(key, u); set(u); })
      .catch(() => {});
  return el;
}

// ---------- Router ----------
function route() {
  const hash = location.hash.slice(1) || '/';
  const [, a, b] = hash.split('/');
  current?.destroy?.();
  current = null;
  app.innerHTML = '';
  if (a === 's' && b) showSetlist(b);
  else if (a === 'v' && b) showViewer(b);
  else showHome();
}
addEventListener('hashchange', route);
export const go = (path) => { location.hash = path; };

// Botón Atrás de Android
if (isNative()) {
  import('@capacitor/app').then(({ App }) => {
    App.addListener('backButton', () => {
      if (closeTopLayer()) return;
      if (current?.onBack?.()) return;
      const hash = location.hash.slice(1) || '/';
      if (hash === '/' ) App.exitApp();
      else history.back();
    });
  });
}
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && closeTopLayer()) e.stopImmediatePropagation();
}, true);

// ---------- Inicio: setlists ----------
async function showHome() {
  const setlists = await db.listSetlists();
  const scores = await db.allScores();
  const bySet = new Map();
  for (const s of scores) {
    if (!bySet.has(s.setlistId)) bySet.set(s.setlistId, []);
    bySet.get(s.setlistId).push(s);
  }
  for (const l of bySet.values()) l.sort((a, b) => a.pos - b.pos);

  const results = h('div.search-results');
  const grid = h('div.grid');
  const search = h('input.search-input', {
    placeholder: 'Buscar partituras en todos los setlists…',
    oninput: () => {
      const q = search.value.trim().toLowerCase();
      results.innerHTML = '';
      grid.style.display = q ? 'none' : '';
      if (!q) return;
      const names = new Map(setlists.map((s) => [s.id, s.name]));
      const found = scores.filter((s) => (s.title + ' ' + (s.composer || '')).toLowerCase().includes(q));
      if (!found.length) results.append(h('p.empty-small', 'Sin resultados'));
      for (const s of found)
        results.append(h('button.row-lite', { onclick: () => go('/v/' + s.id) }, thumb(s),
          h('div.row-text', h('b', s.title), h('small', names.get(s.setlistId) || ''))));
    },
  });

  const header = h('header.topbar',
    h('div.brand', icon('music', 24), h('span', 'Atril')),
    h('div.spacer'),
    iconBtn('settings', 'Ajustes', (e) => menu(e.currentTarget, [
      { icon: 'download', label: 'Crear copia de seguridad', onClick: exportBackup },
      { icon: 'upload', label: 'Restaurar copia…', onClick: async () => {
        const [f] = await pickFiles('.zip,application/zip', false);
        if (f && (await importBackup(f))) route();
      } },
      '-',
      { icon: 'music', label: 'Acerca de Atril', onClick: about },
    ])));

  for (const s of setlists) {
    const list = bySet.get(s.id) || [];
    const card = h('div.card', { onclick: () => go('/s/' + s.id) },
      h('div.card-thumbs', list.slice(0, 3).map(thumb), !list.length && h('div.card-empty', icon('music', 30))),
      h('div.card-body',
        h('div.card-title', s.name),
        h('div.card-meta', `${list.length} partitura${list.length === 1 ? '' : 's'} · ${fmtDate(s.updatedAt)}`)),
      h('button.ibtn.card-more', { type: 'button', 'aria-label': 'Opciones', onclick: (e) => { e.stopPropagation(); setlistMenu(e.currentTarget, s); } }, icon('more')));
    grid.append(card);
  }

  const empty = !setlists.length && h('div.empty',
    h('div.empty-ico', icon('music', 44)),
    h('h2', 'Bienvenido a Atril'),
    h('p', 'Crea un setlist e importa tus partituras en PDF o imágenes.'),
    h('button.btn.primary', { onclick: newSetlist }, icon('plus', 18), 'Crear setlist'));

  app.append(h('div.view', header,
    h('main.content',
      h('div.home-head', h('h1', 'Setlists'), h('div.search', icon('search', 18), search)),
      results, empty || grid)),
    h('button.fab', { onclick: newSetlist, title: 'Nuevo setlist' }, icon('plus', 26), h('span', 'Nuevo setlist')));
}

async function newSetlist() {
  const v = await promptDialog('Nuevo setlist', [{ name: 'name', label: 'Nombre', placeholder: 'Concierto de primavera' }], { ok: 'Crear' });
  if (!v) return;
  const s = await db.createSetlist(v.name);
  go('/s/' + s.id);
}

function setlistMenu(anchor, s) {
  menu(anchor, [
    { icon: 'edit', label: 'Renombrar', onClick: async () => {
      const v = await promptDialog('Renombrar setlist', [{ name: 'name', label: 'Nombre', value: s.name }]);
      if (v) { s.name = v.name; await db.saveSetlist(s); route(); }
    } },
    { icon: 'dup', label: 'Duplicar setlist', onClick: async () => {
      const n = await db.createSetlist(s.name + ' (copia)');
      for (const sc of await db.scoresIn(s.id)) await db.insertScore(db.cloneScore(sc), n.id);
      toast('Setlist duplicado');
      route();
    } },
    '-',
    { icon: 'trash', label: 'Eliminar setlist', danger: true, onClick: async () => {
      if (await confirmDialog('Eliminar setlist', `Se eliminará «${s.name}» y todas sus partituras. Esta acción no se puede deshacer.`, { ok: 'Eliminar', danger: true })) {
        await db.deleteSetlist(s.id);
        route();
      }
    } },
  ]);
}

function about() {
  modal({
    title: 'Atril',
    body: h('div.about',
      h('p', 'Tu atril digital: setlists, partituras en PDF e imágenes, anotaciones en directo y edición de páginas.'),
      h('p.muted', 'Todo se guarda en este dispositivo. Usa «Crear copia de seguridad» para llevar tu biblioteca a otro sitio.'),
      h('p.muted', 'Atajos: ← → / AvPág / RePág / Espacio pasan página (compatibles con pedales Bluetooth). Ctrl + rueda = zoom.')),
    actions: [{ label: 'Cerrar', primary: true }],
  });
}

// ---------- Setlist: lista de partituras ----------
async function showSetlist(id) {
  const setlist = await db.getSetlist(id);
  if (!setlist) return go('/');
  let scores = await db.scoresIn(id);
  let selecting = false;
  const selected = new Set();

  const listEl = h('div.score-list');
  const selBar = h('div.selbar');
  const titleEl = h('h1.title-ellipsis', setlist.name);

  const refresh = async () => {
    scores = await db.scoresIn(id);
    renderList();
  };

  const doImport = async (files) => {
    if (!files?.length) return;
    const imgs = files.filter((f) => !/pdf/i.test(f.type) && !/\.pdf$/i.test(f.name));
    let joinImages = true;
    if (imgs.length > 1) {
      joinImages = await new Promise((res) => {
        let v = true;
        modal({
          title: `${imgs.length} imágenes`,
          body: h('p.muted', '¿Quieres unir las imágenes como páginas de una sola partitura, o crear una partitura por imagen?'),
          actions: [
            { label: 'Una por imagen', onClick: () => { v = false; } },
            { label: 'Unir en una', primary: true },
          ],
          onClose: () => res(v),
        });
      });
    }
    const created = await importFiles(files, id, { joinImages });
    if (created.length) toast(`${created.length} partitura${created.length > 1 ? 's' : ''} importada${created.length > 1 ? 's' : ''}`);
    refresh();
  };

  function renderSelBar() {
    selBar.innerHTML = '';
    selBar.classList.toggle('on', selecting);
    if (!selecting) return;
    const n = selected.size;
    selBar.append(
      h('span.selcount', `${n} seleccionada${n === 1 ? '' : 's'}`),
      h('div.spacer'),
      h('button.btn.ghost', { disabled: !n, onclick: () => bulk('copy') }, icon('copy', 18), 'Copiar a…'),
      h('button.btn.ghost', { disabled: !n, onclick: () => bulk('move') }, icon('move', 18), 'Mover a…'),
      h('button.btn.ghost.danger', { disabled: !n, onclick: () => bulk('delete') }, icon('trash', 18), 'Eliminar'));
  }

  async function bulk(kind) {
    const ids = [...selected];
    if (kind === 'delete') {
      if (!(await confirmDialog('Eliminar partituras', `Se eliminarán ${ids.length} partitura(s).`, { ok: 'Eliminar', danger: true }))) return;
      for (const sid of ids) await db.deleteScore(sid, true);
      await db.gcBlobs();
      toast('Partituras eliminadas');
    } else {
      const target = await pickSetlist(kind === 'copy' ? 'Copiar a…' : 'Mover a…', await db.listSetlists(), id, db.createSetlist);
      if (!target) return;
      for (const sid of ids) kind === 'copy' ? await db.copyScore(sid, target) : await db.moveScore(sid, target);
      const tn = (await db.getSetlist(target)).name;
      toast(`${ids.length} partitura(s) ${kind === 'copy' ? 'copiadas' : 'movidas'} a «${tn}»`, { action: 'Ir', onAction: () => go('/s/' + target) });
    }
    selected.clear();
    selecting = false;
    renderSelBar();
    refresh();
  }

  function scoreMenu(anchor, sc) {
    menu(anchor, [
      { icon: 'book', label: 'Abrir', onClick: () => go('/v/' + sc.id) },
      { icon: 'edit', label: 'Editar título / compositor', onClick: async () => {
        const v = await promptDialog('Datos de la partitura', [
          { name: 'title', label: 'Título', value: sc.title },
          { name: 'composer', label: 'Compositor / autor', value: sc.composer || '', required: false },
        ]);
        if (v) { sc.title = v.title; sc.composer = v.composer; await db.saveScore(sc); refresh(); }
      } },
      { icon: 'pages', label: 'Gestionar páginas', onClick: () => openPageManager(sc, async (updated, asCopy) => { await saveFromManager(updated, asCopy); refresh(); }) },
      '-',
      { icon: 'dup', label: 'Duplicar aquí', onClick: async () => {
        await db.insertScore(db.cloneScore(sc, { title: sc.title + ' (copia)' }), id, sc.id);
        refresh();
      } },
      { icon: 'copy', label: 'Copiar a otro setlist…', onClick: async () => {
        const t = await pickSetlist('Copiar a…', await db.listSetlists(), id, db.createSetlist);
        if (t) { await db.copyScore(sc.id, t); toast('Copiada', { action: 'Ir', onAction: () => go('/s/' + t) }); refresh(); }
      } },
      { icon: 'move', label: 'Mover a otro setlist…', onClick: async () => {
        const t = await pickSetlist('Mover a…', await db.listSetlists(), id, db.createSetlist);
        if (t) { await db.moveScore(sc.id, t); toast('Movida', { action: 'Ir', onAction: () => go('/s/' + t) }); refresh(); }
      } },
      { icon: 'download', label: 'Exportar PDF (con anotaciones)', onClick: () => exportScorePdf(sc) },
      '-',
      { icon: 'trash', label: sc.kind === 'edited' ? 'Eliminar versión editada' : 'Eliminar', danger: true, onClick: async () => {
        if (await confirmDialog('Eliminar partitura', `¿Eliminar «${sc.title}»?`, { ok: 'Eliminar', danger: true })) {
          await db.deleteScore(sc.id);
          toast('Partitura eliminada');
          refresh();
        }
      } },
    ]);
  }

  async function saveFromManager(updated, asCopy) {
    if (updated.kind === 'original' || asCopy) {
      const c = db.cloneScore(updated, { kind: 'edited', parentId: updated.id, title: editedTitle(updated.title) });
      await db.insertScore(c, updated.setlistId, updated.id);
      toast('Guardada como versión editada; el original se conserva');
    } else await db.saveScore(updated);
  }

  function renderList() {
    listEl.innerHTML = '';
    const byId = new Map(scores.map((s) => [s.id, s]));
    if (!scores.length) {
      listEl.append(h('div.empty',
        h('div.empty-ico', icon('upload', 40)),
        h('h2', 'Setlist vacío'),
        h('p', 'Importa partituras en PDF o imágenes (JPG, PNG…). También puedes arrastrarlas aquí.'),
        h('button.btn.primary', { onclick: async () => doImport(await pickFiles()) }, icon('upload', 18), 'Importar')));
      return;
    }
    scores.forEach((sc, i) => {
      const parent = sc.parentId && byId.get(sc.parentId);
      const row = h('div.row' + (selected.has(sc.id) ? '.sel' : ''), { 'data-id': sc.id },
        selecting
          ? h('button.ibtn.chk', { type: 'button', onclick: (e) => { e.stopPropagation(); toggleSel(sc.id); } }, icon(selected.has(sc.id) ? 'checkSq' : 'sq'))
          : h('div.grip', { title: 'Arrastra para reordenar', onpointerdown: (e) => startDrag(e, row) }, icon('grip', 18)),
        h('div.row-num', String(i + 1)),
        thumb(sc),
        h('div.row-text',
          h('b', sc.title),
          h('small',
            sc.composer ? sc.composer + ' · ' : '',
            `${sc.pages.length} pág.`,
            ' · ',
            h('span.badge' + (sc.kind === 'edited' ? '.ed' : ''), sc.kind === 'edited' ? 'Editada' : 'Original'),
            parent ? h('span.from', ` de «${parent.title}»`) : '')),
        !selecting && h('button.ibtn', { type: 'button', 'aria-label': 'Opciones', onclick: (e) => { e.stopPropagation(); scoreMenu(e.currentTarget, sc); } }, icon('more')));
      row.addEventListener('click', () => (selecting ? toggleSel(sc.id) : go('/v/' + sc.id)));
      listEl.append(row);
    });
  }

  function toggleSel(sid) {
    selected.has(sid) ? selected.delete(sid) : selected.add(sid);
    renderList();
    renderSelBar();
  }

  // Reordenación por arrastre (táctil y ratón)
  function startDrag(e, row) {
    e.preventDefault();
    e.stopPropagation();
    const rows = [...listEl.children];
    const startY = e.clientY;
    const rect = row.getBoundingClientRect();
    row.classList.add('dragging');
    const ph = h('div.row-ph', { style: { height: rect.height + 'px' } });
    let moved = false;
    const onMove = (ev) => {
      const dy = ev.clientY - startY;
      if (Math.abs(dy) > 3) moved = true;
      row.style.transform = `translateY(${dy}px)`;
      const y = ev.clientY;
      let target = null;
      for (const r of rows) {
        if (r === row) continue;
        const b = r.getBoundingClientRect();
        if (y < b.top + b.height / 2) { target = r; break; }
      }
      if (!ph.isConnected) row.after(ph);
      if (target) listEl.insertBefore(ph, target);
      else listEl.append(ph);
    };
    const onUp = async () => {
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerup', onUp);
      removeEventListener('pointercancel', onUp);
      row.style.transform = '';
      row.classList.remove('dragging');
      if (ph.isConnected) { listEl.insertBefore(row, ph); ph.remove(); }
      if (!moved) return;
      const ids = [...listEl.querySelectorAll('.row')].map((r) => r.dataset.id);
      await db.reorderScores(id, ids);
      refresh();
    };
    addEventListener('pointermove', onMove);
    addEventListener('pointerup', onUp);
    addEventListener('pointercancel', onUp);
  }

  const header = h('header.topbar',
    iconBtn('back', 'Volver', () => go('/')),
    titleEl,
    h('div.spacer'),
    h('button.btn.primary.sm', { onclick: async () => doImport(await pickFiles()) }, icon('upload', 18), h('span.hide-sm', 'Importar')),
    iconBtn('checkSq', 'Seleccionar', () => {
      selecting = !selecting;
      selected.clear();
      renderList();
      renderSelBar();
    }),
    iconBtn('more', 'Más', (e) => menu(e.currentTarget, [
      { icon: 'blank', label: 'Nueva partitura en blanco', onClick: async () => {
        const sc = await db.insertScore(makeScore('Hoja en blanco', [blankPage()]), id);
        go('/v/' + sc.id);
      } },
      { icon: 'edit', label: 'Renombrar setlist', onClick: async () => {
        const v = await promptDialog('Renombrar setlist', [{ name: 'name', label: 'Nombre', value: setlist.name }]);
        if (v) { setlist.name = v.name; await db.saveSetlist(setlist); titleEl.textContent = v.name; }
      } },
      { icon: 'trash', label: 'Eliminar setlist', danger: true, onClick: async () => {
        if (await confirmDialog('Eliminar setlist', `Se eliminará «${setlist.name}» y todas sus partituras.`, { ok: 'Eliminar', danger: true })) {
          await db.deleteSetlist(id);
          go('/');
        }
      } },
    ])));

  const view = h('div.view', header, h('main.content', listEl), selBar);
  // Arrastrar ficheros desde el escritorio
  view.addEventListener('dragover', (e) => { e.preventDefault(); view.classList.add('drop'); });
  view.addEventListener('dragleave', (e) => { if (e.target === view) view.classList.remove('drop'); });
  view.addEventListener('drop', (e) => {
    e.preventDefault();
    view.classList.remove('drop');
    doImport([...e.dataTransfer.files]);
  });
  app.append(view);
  renderList();
  current = { onBack: () => { if (selecting) { selecting = false; selected.clear(); renderList(); renderSelBar(); return true; } return false; } };
}

export function editedTitle(t) {
  return /\(editada\)$/i.test(t) ? t : t + ' (editada)';
}

// ---------- Visor ----------
async function showViewer(scoreId) {
  const sc = await db.getScore(scoreId);
  if (!sc) return go('/');
  // Las partituras siguientes del setlist se muestran a continuación.
  const sib = await db.scoresIn(sc.setlistId);
  const following = sib.slice(sib.findIndex((x) => x.id === sc.id) + 1);
  current = openViewer(app, sc, {
    exit: () => go('/s/' + sc.setlistId),
    open: (newId) => history.replaceState(null, '', '#/v/' + newId),
    goto: (sid) => go('/v/' + sid),
  }, following);
}

route();

// Service worker (solo web, no en la app nativa)
if (!isNative() && 'serviceWorker' in navigator && import.meta.env.PROD) {
  addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
