// Importación (PDF / imágenes), exportación a PDF y copias de seguridad.
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import * as db from './db.js';
import { newPage, pdfFromData, renderPageToCanvas, frameSize } from './render.js';
import { uid, isNative } from './util.js';
import { spinner, toast } from './ui.js';

const MAX_IMG = 3200;

const baseName = (n) => n.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Sin título';

export function pickFiles(accept = 'application/pdf,image/*', multiple = true) {
  return new Promise((res) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.multiple = multiple;
    inp.style.display = 'none';
    inp.onchange = () => { res([...inp.files]); inp.remove(); };
    document.body.append(inp);
    inp.click();
  });
}

const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isImg = (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.name);

/** Convierte un fichero en una lista de páginas (y guarda el fichero fuente). */
export async function filesToPages(file) {
  if (isPdf(file)) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfFromData(buf.slice());
    const blobId = await db.putBlob(new Blob([buf], { type: 'application/pdf' }), 'pdf');
    const pages = [];
    for (let i = 0; i < doc.numPages; i++) {
      const pg = await doc.getPage(i + 1);
      const vp = pg.getViewport({ scale: 1 });
      pages.push(newPage({ kind: 'pdf', blobId, index: i }, vp.width, vp.height));
    }
    doc.loadingTask?.destroy?.();
    return pages;
  }
  if (isImg(file)) {
    let bmp = await createImageBitmap(file);
    let blob = file;
    const big = Math.max(bmp.width, bmp.height);
    if (big > MAX_IMG || !/^image\/(jpeg|png|webp)$/.test(file.type)) {
      const k = Math.min(1, MAX_IMG / big);
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
      bmp.close();
      bmp = { width: c.width, height: c.height };
    }
    const blobId = await db.putBlob(blob, 'image');
    const w = bmp.width, hgt = bmp.height;
    bmp.close?.();
    return [newPage({ kind: 'image', blobId, index: 0 }, w, hgt)];
  }
  throw new Error('Formato no soportado: ' + file.name);
}

export function blankPage() {
  return newPage({ kind: 'blank', blobId: null, index: 0 }, 595, 842);
}

/**
 * Importa ficheros a un setlist. Cada PDF es una partitura; las imágenes
 * se unen en una sola partitura si `joinImages` es true.
 */
export async function importFiles(files, setlistId, { joinImages = true } = {}) {
  const sp = spinner('Importando…');
  const created = [];
  try {
    const imgs = files.filter((f) => !isPdf(f) && isImg(f));
    const pdfs = files.filter(isPdf);
    const bad = files.filter((f) => !isPdf(f) && !isImg(f));
    let n = 0;
    for (const f of pdfs) {
      sp.set(`Importando ${++n}/${files.length - bad.length}: ${f.name}`);
      const pages = await filesToPages(f);
      created.push(await db.insertScore(makeScore(baseName(f.name), pages), setlistId));
    }
    if (imgs.length) {
      if (joinImages) {
        const pages = [];
        for (const f of imgs) {
          sp.set(`Importando ${++n}/${files.length - bad.length}: ${f.name}`);
          pages.push(...(await filesToPages(f)));
        }
        created.push(await db.insertScore(makeScore(baseName(imgs[0].name), pages), setlistId));
      } else {
        for (const f of imgs) {
          sp.set(`Importando ${++n}/${files.length - bad.length}: ${f.name}`);
          created.push(await db.insertScore(makeScore(baseName(f.name), await filesToPages(f)), setlistId));
        }
      }
    }
    if (bad.length) toast(`Se ignoraron ${bad.length} fichero(s) no compatibles`);
  } catch (e) {
    console.error(e);
    toast('Error al importar: ' + e.message, { ms: 5000 });
  } finally {
    sp.close();
  }
  return created;
}

export function makeScore(title, pages) {
  return {
    id: uid(),
    setlistId: null,
    title,
    composer: '',
    kind: 'original',
    parentId: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pos: 0,
    pages,
  };
}

// ---------- Guardar / compartir ficheros ----------
async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function saveFile(blob, filename) {
  if (isNative()) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const { Share } = await import('@capacitor/share');
    const r = await Filesystem.writeFile({ path: filename, data: await blobToBase64(blob), directory: Directory.Cache });
    try {
      await Share.share({ title: filename, url: r.uri, dialogTitle: 'Guardar o compartir' });
    } catch { /* cancelado */ }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

const safeName = (s) => s.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'partitura';

// ---------- Exportar PDF (con anotaciones) ----------
export async function exportScorePdf(score) {
  const sp = spinner('Generando PDF…');
  try {
    const { jsPDF } = await import('jspdf');
    let pdf;
    for (let i = 0; i < score.pages.length; i++) {
      sp.set(`Generando PDF… ${i + 1}/${score.pages.length}`);
      const p = score.pages[i];
      const { fw, fh } = frameSize(p);
      // Tamaño en puntos: ancho A4 para imágenes, tamaño real para PDF.
      const k = p.src.kind === 'pdf' ? 1 : 595 / fw;
      const wPt = fw * k, hPt = fh * k;
      const c = await renderPageToCanvas(p, Math.min(2000, Math.max(1200, wPt * 2.2)));
      const img = c.toDataURL('image/jpeg', 0.9);
      const orient = wPt > hPt ? 'l' : 'p';
      if (!pdf) pdf = new jsPDF({ unit: 'pt', format: [wPt, hPt], orientation: orient, compress: true });
      else pdf.addPage([wPt, hPt], orient);
      pdf.addImage(img, 'JPEG', 0, 0, wPt, hPt, undefined, 'FAST');
    }
    await saveFile(pdf.output('blob'), safeName(score.title) + '.pdf');
  } catch (e) {
    console.error(e);
    toast('No se pudo exportar: ' + e.message, { ms: 5000 });
  } finally {
    sp.close();
  }
}

// ---------- Copia de seguridad ----------
export async function exportBackup() {
  const sp = spinner('Creando copia de seguridad…');
  try {
    const setlists = await db.listSetlists();
    const scores = await db.allScores();
    const blobs = await db.allBlobs();
    const files = {
      'atril.json': strToU8(JSON.stringify({ app: 'atril', version: 1, date: Date.now(), setlists, scores, blobs: blobs.map((b) => ({ id: b.id, kind: b.kind, type: b.blob.type, createdAt: b.createdAt })) })),
    };
    for (const b of blobs) files['files/' + b.id] = [new Uint8Array(await b.blob.arrayBuffer()), { level: 0 }];
    const zip = zipSync(files);
    const d = new Date().toISOString().slice(0, 10);
    await saveFile(new Blob([zip], { type: 'application/zip' }), `atril-copia-${d}.zip`);
  } catch (e) {
    console.error(e);
    toast('Error en la copia: ' + e.message, { ms: 5000 });
  } finally {
    sp.close();
  }
}

export async function importBackup(file) {
  const sp = spinner('Restaurando copia…');
  try {
    const data = unzipSync(new Uint8Array(await file.arrayBuffer()));
    const man = JSON.parse(strFromU8(data['atril.json']));
    if (man.app !== 'atril') throw new Error('No es una copia de Atril');
    for (const b of man.blobs) {
      const bytes = data['files/' + b.id];
      if (bytes) await db.putBlobRecord({ id: b.id, kind: b.kind, createdAt: b.createdAt, blob: new Blob([bytes], { type: b.type }) });
    }
    for (const s of man.setlists) await db.putRaw('setlists', s);
    for (const s of man.scores) await db.putRaw('scores', s);
    toast(`Restaurados ${man.setlists.length} setlists y ${man.scores.length} partituras`);
    return true;
  } catch (e) {
    console.error(e);
    toast('No se pudo restaurar: ' + e.message, { ms: 5000 });
    return false;
  } finally {
    sp.close();
  }
}
