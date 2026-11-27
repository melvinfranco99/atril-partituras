// Capa de persistencia sobre IndexedDB.
// Stores: setlists, scores (partituras), blobs (ficheros PDF / imagen originales).
import { uid } from './util.js';

const DB_NAME = 'atril';
const DB_VERSION = 1;
let dbp;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('setlists')) db.createObjectStore('setlists', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('scores')) {
        const s = db.createObjectStore('scores', { keyPath: 'id' });
        s.createIndex('setlistId', 'setlistId');
      }
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  return dbp;
}

function req(r) {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx(store, mode = 'readonly') {
  const db = await open();
  return db.transaction(store, mode).objectStore(store);
}

const all = async (store) => req((await tx(store)).getAll());
const get = async (store, id) => req((await tx(store)).get(id));
const put = async (store, v) => req((await tx(store, 'readwrite')).put(v));
const del = async (store, id) => req((await tx(store, 'readwrite')).delete(id));

// ---------- Setlists ----------
export async function listSetlists() {
  const s = await all('setlists');
  return s.sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0) || a.createdAt - b.createdAt);
}
export const getSetlist = (id) => get('setlists', id);
export async function saveSetlist(s) {
  s.updatedAt = Date.now();
  await put('setlists', s);
  return s;
}
export async function createSetlist(name) {
  const list = await listSetlists();
  const s = { id: uid(), name, createdAt: Date.now(), updatedAt: Date.now(), pos: list.length };
  await put('setlists', s);
  return s;
}
export async function deleteSetlist(id) {
  const scores = await scoresIn(id);
  for (const sc of scores) await deleteScore(sc.id, true);
  await del('setlists', id);
  await gcBlobs();
}

// ---------- Partituras ----------
export async function scoresIn(setlistId) {
  const store = await tx('scores');
  const r = await req(store.index('setlistId').getAll(setlistId));
  return r.sort((a, b) => a.pos - b.pos);
}
export const allScores = () => all('scores');
export const getScore = (id) => get('scores', id);
export async function saveScore(sc, touch = true) {
  if (touch) sc.updatedAt = Date.now();
  await put('scores', sc);
  const sl = await getSetlist(sc.setlistId);
  if (sl && touch) await saveSetlist(sl);
  return sc;
}
export async function deleteScore(id, skipGc = false) {
  await del('scores', id);
  if (!skipGc) await gcBlobs();
}

/** Copia profunda de una partitura (comparte los ficheros fuente). */
export function cloneScore(sc, overrides = {}) {
  const c = structuredClone(sc);
  c.id = uid();
  c.createdAt = c.updatedAt = Date.now();
  c.pages.forEach((p) => (p.id = uid()));
  return Object.assign(c, overrides);
}

/** Inserta la partitura al final del setlist (o tras `afterId`). */
export async function insertScore(sc, setlistId, afterId = null) {
  const list = await scoresIn(setlistId);
  sc.setlistId = setlistId;
  let idx = list.length;
  if (afterId) {
    const i = list.findIndex((s) => s.id === afterId);
    if (i >= 0) idx = i + 1;
  }
  list.splice(idx, 0, sc);
  for (let i = 0; i < list.length; i++) {
    list[i].pos = i;
    await saveScore(list[i], list[i] === sc);
  }
  return sc;
}

export async function reorderScores(setlistId, ids) {
  const list = await scoresIn(setlistId);
  const map = new Map(list.map((s) => [s.id, s]));
  for (let i = 0; i < ids.length; i++) {
    const s = map.get(ids[i]);
    if (s && s.pos !== i) {
      s.pos = i;
      await saveScore(s, false);
    }
  }
}

export async function moveScore(id, toSetlistId) {
  const sc = await getScore(id);
  if (!sc || sc.setlistId === toSetlistId) return;
  await insertScore(sc, toSetlistId);
}

export async function copyScore(id, toSetlistId) {
  const sc = await getScore(id);
  if (!sc) return;
  const c = cloneScore(sc);
  await insertScore(c, toSetlistId);
  return c;
}

// ---------- Ficheros ----------
export async function putBlob(blob, kind) {
  const id = uid();
  await put('blobs', { id, kind, blob, createdAt: Date.now() });
  return id;
}
export const getBlob = (id) => get('blobs', id);
export const allBlobs = () => all('blobs');
export const putBlobRecord = (r) => put('blobs', r);
export const putRaw = (store, v) => put(store, v);

/** Elimina ficheros que ya no usa ninguna partitura. */
export async function gcBlobs() {
  const used = new Set();
  for (const sc of await allScores()) for (const p of sc.pages) if (p.src.blobId) used.add(p.src.blobId);
  const store = await tx('blobs', 'readwrite');
  const keys = await req(store.getAllKeys());
  for (const k of keys) if (!used.has(k)) store.delete(k);
}
