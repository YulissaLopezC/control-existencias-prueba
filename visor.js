// Visor de fotos dentro de la app (tickets de vehículos y albaranes).
// La foto se pide al script de Google, que comprueba la sesión y solo devuelve fotos de las
// carpetas de la app: así no hace falta compartir las carpetas de Drive.
// Uso: cualquier botón con data-foto="<id de Drive>" (y opcional data-foto-tit="título").
// verPdf(id, título): muestra un PDF de Drive dentro de la app, todas las páginas una debajo de otra
// (con pdf.js, el mismo que ya usa la carga de listas), con «← Volver» arriba: sin abrir otra pestaña.
import { auth, MODO } from './fb.js?v=29';

const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwVvZly3YpUWv5W-vFE8PZT1y0Pf2zZhLpNcDmPLLlMcg0gnNpzDDE_ln-dB0tuGQA/exec';
const cache = new Map();   // id → URL de la imagen ya descargada
const enCurso = new Map(); // id → promesa, para no pedir dos veces la misma foto
let pidiendo = 0;          // para ignorar respuestas de una foto que ya se cerró

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function caja() {
  let el = document.getElementById('visor');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'visor'; el.className = 'visor'; el.hidden = true;
  el.innerHTML = `<div class="visor-h"><button type="button" class="visor-volver" data-visor-cerrar>← Volver</button><span class="visor-t"></span><button type="button" class="visor-x" data-visor-cerrar aria-label="Cerrar">✕</button></div>
    <div class="visor-b"></div><p class="visor-pie">Toca la foto para ampliarla.</p>`;
  document.body.appendChild(el);
  el.addEventListener('click', e => {
    if (e.target.closest('[data-visor-cerrar]')) { cerrar(); return; }
    const img = e.target.closest('.visor-b img, .visor-b canvas');
    if (img) img.classList.toggle('zoom');
  });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !el.hidden) cerrar(); });
  return el;
}
function cerrar() {
  const el = document.getElementById('visor'); if (!el) return;
  el.hidden = true; el.classList.remove('es-pdf'); pidiendo++; document.body.classList.remove('visor-abierto');
}
const cuerpo = html => { document.querySelector('#visor .visor-b').innerHTML = html; };

// Devuelve una URL local de la foto (la pide al script la primera vez). La usan el visor,
// las miniaturas de la ficha de vehículos y el PDF de taller.
export function urlFoto(id) {
  if (cache.has(id)) return Promise.resolve(cache.get(id));
  if (enCurso.has(id)) return enCurso.get(id);
  const p = (async () => {
    if (MODO !== 'real') throw new Error('Las fotos solo se pueden ver en la app real.');
    const user = auth.currentUser; if (!user) throw new Error('Tienes que entrar con tu usuario.');
    const token = await user.getIdToken();
    const r = await fetch(SCRIPT_URL, { method: 'POST', body: JSON.stringify({ token, accion: 'foto', id }) });
    const res = await r.json().catch(() => ({ ok: false, error: 'Respuesta no válida del script de Google.' }));
    if (!res.ok) throw new Error(res.error && !/Almacén no válido|Fecha no válida/.test(res.error) ? res.error : 'Falta actualizar el script de Google para ver fotos.');
    const bin = atob(res.b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: res.mime || 'image/jpeg' }));
    cache.set(id, url);
    return url;
  })();
  enCurso.set(id, p);
  p.finally(() => enCurso.delete(id)).catch(() => {});
  return p;
}
// Para fotos que aún están en el móvil (recién hechas): así no se vuelven a pedir.
export function guardarEnCache(id, url) { if (id && url) cache.set(id, url); }

export async function verFoto(id, titulo) {
  const el = caja(), yo = ++pidiendo;
  el.classList.remove('es-pdf'); el.querySelector('.visor-pie').textContent = 'Toca la foto para ampliarla.';
  el.querySelector('.visor-t').textContent = titulo || 'Foto';
  el.hidden = false; document.body.classList.add('visor-abierto');
  if (!cache.has(id)) cuerpo(MODO !== 'real' ? '<p class="visor-msg">Las fotos solo se pueden ver en la app real.</p>' : '<p class="visor-msg">Cargando la foto…</p>');
  try {
    const url = await urlFoto(id);
    if (yo === pidiendo) cuerpo(`<img src="${url}" alt="${esc(titulo || 'Foto')}">`);
  } catch (e) {
    console.error(e);
    if (yo === pidiendo) cuerpo(`<p class="visor-msg">${esc(e && e.message && !/Failed to fetch|NetworkError|Load failed/i.test(e.message) ? e.message : 'No se pudo cargar la foto. Revisa la conexión.')}</p>`);
  }
}

const msgErr = e => e && e.message && !/Failed to fetch|NetworkError|Load failed/i.test(e.message) ? e.message : 'No se pudo cargar. Revisa la conexión.';
let pdfjs = null;
function cargarPdfjs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!pdfjs) pdfjs = new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; ok(window.pdfjsLib); };
    s.onerror = () => { pdfjs = null; ko(new Error('No se pudo cargar el lector de PDF. Revisa la conexión.')); };
    document.head.appendChild(s);
  });
  return pdfjs;
}
// Páginas ya dibujadas en el móvil (p. ej. el PDF de la entrega): se ven una debajo de otra, con «← Volver».
export function verPaginas(urls, titulo) {
  const el = caja(); ++pidiendo;
  el.classList.add('es-pdf');
  el.querySelector('.visor-t').textContent = titulo || 'PDF';
  el.querySelector('.visor-pie').textContent = 'Desliza para ver todas las páginas. Toca una página para ampliarla.';
  el.hidden = false; document.body.classList.add('visor-abierto');
  cuerpo(urls.map((u, i) => `<img class="visor-pag" src="${esc(u)}" alt="Página ${i + 1} de ${urls.length}">`).join(''));
}
export async function verPdf(id, titulo) {
  const el = caja(), yo = ++pidiendo;
  el.classList.add('es-pdf');
  el.querySelector('.visor-t').textContent = titulo || 'PDF';
  el.querySelector('.visor-pie').textContent = 'Desliza para ver todas las páginas. Toca una página para ampliarla.';
  el.hidden = false; document.body.classList.add('visor-abierto');
  cuerpo(MODO !== 'real' ? '<p class="visor-msg">Los PDF solo se pueden ver en la app real.</p>' : '<p class="visor-msg">Cargando el PDF…</p>');
  if (MODO !== 'real') return;
  try {
    const [url, lib] = await Promise.all([urlFoto(id), cargarPdfjs()]);
    const datos = new Uint8Array(await (await fetch(url)).arrayBuffer());
    const pdf = await lib.getDocument({ data: datos }).promise;
    if (yo !== pidiendo) return;
    const caja_ = document.querySelector('#visor .visor-b');
    caja_.innerHTML = '';
    const ancho = Math.min(caja_.clientWidth - 16, 900), dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (let n = 1; n <= pdf.numPages; n++) {
      const pag = await pdf.getPage(n);
      if (yo !== pidiendo) return;
      const v1 = pag.getViewport({ scale: 1 }), k = ancho / v1.width, vp = pag.getViewport({ scale: k * dpr });
      const cv = document.createElement('canvas');
      cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      cv.setAttribute('aria-label', `Página ${n} de ${pdf.numPages}`);
      caja_.appendChild(cv);
      await pag.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    }
    if (pdf.numPages > 1 && yo === pidiendo) el.querySelector('.visor-t').textContent = `${titulo || 'PDF'} · ${pdf.numPages} páginas`;
  } catch (e) {
    console.error(e);
    if (yo === pidiendo) cuerpo(`<p class="visor-msg">${esc(msgErr(e))}</p>`);
  }
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-foto]');
  if (!b) return;
  e.preventDefault();
  verFoto(b.dataset.foto, b.dataset.fotoTit);
});
