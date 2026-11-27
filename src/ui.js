// Componentes de UI: modales, menús contextuales, avisos, diálogos.
import { h, icon } from './util.js';

const stack = []; // capas abiertas (para el botón Atrás de Android)

export function closeTopLayer() {
  const top = stack[stack.length - 1];
  if (top) {
    top.close();
    return true;
  }
  return false;
}

function pushLayer(close) {
  const entry = { close };
  stack.push(entry);
  return () => {
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
  };
}

// ---------- Aviso ----------
let toastEl;
export function toast(msg, { action, onAction, ms = 2600 } = {}) {
  if (!toastEl) {
    toastEl = h('div.toast-wrap');
    document.body.append(toastEl);
  }
  const t = h('div.toast', h('span', msg), action && h('button', { onclick: () => { onAction?.(); t.remove(); } }, action));
  toastEl.append(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => {
    t.classList.remove('in');
    setTimeout(() => t.remove(), 300);
  }, ms);
}

// ---------- Modal ----------
export function modal({ title, body, actions = [], wide = false, full = false, onClose, cls = '' }) {
  let removeLayer;
  const close = (v) => {
    removeLayer();
    back.classList.remove('in');
    setTimeout(() => back.remove(), 180);
    onClose?.(v);
  };
  const footer = actions.length
    ? h('div.modal-foot', actions.map((a) =>
        h('button.btn' + (a.primary ? '.primary' : '') + (a.danger ? '.danger' : ''), {
          type: 'button',
          onclick: async () => {
            if (a.onClick) {
              const r = await a.onClick();
              if (r === false) return;
            }
            close(a.value);
          },
        }, a.label)))
    : null;
  const box = h('div.modal' + (wide ? '.wide' : '') + (full ? '.full' : '') + (cls ? '.' + cls : ''),
    title && h('div.modal-head', h('h2', title), h('button.ibtn', { type: 'button', onclick: () => close(), 'aria-label': 'Cerrar' }, icon('close'))),
    h('div.modal-body', body),
    footer);
  const back = h('div.modal-back', { onpointerdown: (e) => { if (e.target === back) back._down = true; }, onclick: (e) => { if (e.target === back && back._down && !full) close(); back._down = false; } }, box);
  document.body.append(back);
  requestAnimationFrame(() => back.classList.add('in'));
  removeLayer = pushLayer(() => close());
  return { close, box, back };
}

export function confirmDialog(title, text, { ok = 'Aceptar', danger = false } = {}) {
  return new Promise((res) => {
    modal({
      title,
      body: h('p.muted', text),
      actions: [
        { label: 'Cancelar', value: false },
        { label: ok, primary: !danger, danger, value: true },
      ],
      onClose: (v) => res(!!v),
    });
  });
}

export function promptDialog(title, fields, { ok = 'Guardar' } = {}) {
  // fields: [{name,label,value,placeholder}]
  return new Promise((res) => {
    const inputs = {};
    const form = h('form.form', { onsubmit: (e) => { e.preventDefault(); m.box.querySelector('.btn.primary').click(); } },
      fields.map((f) => {
        inputs[f.name] = h('input.input', { value: f.value ?? '', placeholder: f.placeholder || '', autocomplete: 'off' });
        return h('label.field', h('span', f.label), inputs[f.name]);
      }),
      h('button', { type: 'submit', style: { display: 'none' } }));
    let result = null;
    const m = modal({
      title,
      body: form,
      actions: [
        { label: 'Cancelar' },
        {
          label: ok,
          primary: true,
          onClick: () => {
            const v = {};
            for (const f of fields) v[f.name] = inputs[f.name].value.trim();
            if (fields[0].required !== false && !v[fields[0].name]) {
              inputs[fields[0].name].focus();
              return false;
            }
            result = v;
          },
        },
      ],
      onClose: () => res(result),
    });
    setTimeout(() => { const i = inputs[fields[0].name]; i.focus(); i.select(); }, 60);
  });
}

// ---------- Menú contextual ----------
export function menu(anchor, items) {
  let removeLayer;
  const close = () => {
    removeLayer();
    back.remove();
  };
  const list = h('div.menu', items.filter(Boolean).map((it) =>
    it === '-' ? h('div.menu-sep') :
    h('button.menu-item' + (it.danger ? '.danger' : '') + (it.active ? '.active' : ''), {
      type: 'button',
      disabled: it.disabled,
      onclick: () => { close(); it.onClick?.(); },
    }, it.icon ? icon(it.icon, 18) : h('span.menu-noicon'), h('span', it.label), it.hint ? h('small', it.hint) : null)));
  const back = h('div.menu-back', {
    onpointerdown: (e) => { back._down = e.target === back; },
    onclick: (e) => { if (e.target === back && back._down) close(); back._down = false; },
  }, list);
  document.body.append(back);
  const r = anchor.getBoundingClientRect();
  const mw = list.offsetWidth, mh = list.offsetHeight;
  let x = r.right - mw, y = r.bottom + 4;
  if (x < 8) x = Math.min(r.left, innerWidth - mw - 8);
  if (y + mh > innerHeight - 8) y = Math.max(8, r.top - mh - 4);
  list.style.left = Math.max(8, x) + 'px';
  list.style.top = y + 'px';
  removeLayer = pushLayer(close);
  return close;
}

// ---------- Selector de setlist (para mover / copiar) ----------
export function pickSetlist(title, setlists, excludeId, createFn) {
  return new Promise((res) => {
    let result = null;
    const listEl = h('div.pick-list',
      setlists.filter((s) => s.id !== excludeId).map((s) =>
        h('button.pick-item', { type: 'button', onclick: () => { result = s.id; m.close(); } }, icon('list', 18), h('span', s.name))),
      h('button.pick-item.new', {
        type: 'button',
        onclick: async () => {
          const v = await promptDialog('Nuevo setlist', [{ name: 'name', label: 'Nombre', placeholder: 'Concierto de primavera' }], { ok: 'Crear' });
          if (v) {
            const s = await createFn(v.name);
            result = s.id;
            m.close();
          }
        },
      }, icon('plus', 18), h('span', 'Nuevo setlist…')));
    const m = modal({ title, body: listEl, onClose: () => res(result) });
  });
}

export function spinner(text = 'Procesando…') {
  const el = h('div.busy', h('div.busy-box', h('div.spin'), h('span', text)));
  document.body.append(el);
  return {
    set: (t) => (el.querySelector('span').textContent = t),
    close: () => el.remove(),
  };
}
