// Gestor de páginas: reordenar, girar, duplicar, eliminar, editar y añadir páginas.
import { h, icon, uid } from './util.js';
import { modal, toast, spinner } from './ui.js';
import { renderPageToCanvas } from './render.js';
import { openPageEditor } from './pageEditor.js';
import { pickFiles, filesToPages, blankPage } from './io.js';

export function openPageManager(score, onDone, { inViewer = false, onOpenPage } = {}) {
  const work = structuredClone(score);
  let changed = false;
  const grid = h('div.pm-grid');
  const thumbs = new Map(); // page obj -> canvas (cache por versión)

  const keyOf = (p) => JSON.stringify([p.crop, p.rot, p.flipH, p.flipV, p.scale, p.ann.length, p.src]);

  function cellThumb(p) {
    const holder = h('div.pm-thumb');
    const k = keyOf(p);
    const c = thumbs.get(p.id);
    if (c && c.k === k) holder.append(c.el);
    else
      renderPageToCanvas(p, 170).then((el) => { thumbs.set(p.id, { k, el }); holder.replaceChildren(el); }).catch(() => {});
    return holder;
  }

  function mutate(fn) {
    fn();
    changed = true;
    render();
  }

  function render() {
    grid.innerHTML = '';
    work.pages.forEach((p, i) => {
      const last = i === work.pages.length - 1;
      grid.append(h('div.pm-cell',
        h('div.pm-top', h('span.pm-num', String(i + 1)), inViewer && h('button.ibtn.sm', { type: 'button', title: 'Ir a esta página', onclick: () => { m.close(); onOpenPage?.(i); } }, icon('book', 16))),
        h('button.pm-thumbbtn', { type: 'button', title: 'Editar página', onclick: () => edit(i) }, cellThumb(p)),
        h('div.pm-actions',
          h('button.ibtn.sm', { type: 'button', title: 'Mover antes', disabled: i === 0, onclick: () => mutate(() => work.pages.splice(i - 1, 0, work.pages.splice(i, 1)[0])) }, icon('chevL', 18)),
          h('button.ibtn.sm', { type: 'button', title: 'Girar', onclick: () => mutate(() => (p.rot = (p.rot + 90) % 360)) }, icon('rotR', 18)),
          h('button.ibtn.sm', { type: 'button', title: 'Recortar / voltear', onclick: () => edit(i) }, icon('crop', 18)),
          h('button.ibtn.sm', { type: 'button', title: 'Duplicar', onclick: () => mutate(() => { const c = structuredClone(p); c.id = uid(); work.pages.splice(i + 1, 0, c); }) }, icon('dup', 18)),
          h('button.ibtn.sm.danger', { type: 'button', title: 'Eliminar', disabled: work.pages.length === 1, onclick: () => mutate(() => work.pages.splice(i, 1)) }, icon('trash', 18)),
          h('button.ibtn.sm', { type: 'button', title: 'Mover después', disabled: last, onclick: () => mutate(() => work.pages.splice(i + 1, 0, work.pages.splice(i, 1)[0])) }, icon('chevR', 18)))));
    });
  }

  function edit(i) {
    openPageEditor(work.pages[i], {
      count: work.pages.length,
      onApply: (g, all) => mutate(() => (all ? work.pages : [work.pages[i]]).forEach((p) => Object.assign(p, structuredClone(g)))),
    });
  }

  const addBar = h('div.pm-add',
    h('button.btn.sm', { type: 'button', onclick: async () => {
      const files = await pickFiles();
      if (!files.length) return;
      const sp = spinner('Añadiendo páginas…');
      try {
        for (const f of files) work.pages.push(...(await filesToPages(f)));
        changed = true;
        render();
        toast('Páginas añadidas al final');
      } catch (e) { toast('Error: ' + e.message, { ms: 4000 }); } finally { sp.close(); }
    } }, icon('upload', 18), 'Añadir PDF / imágenes'),
    h('button.btn.sm', { type: 'button', onclick: () => mutate(() => work.pages.push(blankPage())) }, icon('blank', 18), 'Añadir página en blanco'));

  const m = modal({
    title: `Páginas · ${score.title}`,
    body: h('div.pm', addBar, grid),
    full: true,
    actions: [
      { label: 'Cancelar' },
      { label: 'Guardar', primary: true, onClick: () => { if (changed) onDone(work); } },
    ],
  });
  render();
}
