// Almacén (MAQUETA, fase 1: solo usuarios «dev» de oficina).
// - Menú: Entradas y Salidas (Salidas, próximamente).
// - Entradas: pedidos de compra INDEPENDIENTES de la lista diaria. Oficina los crea a mano
//   («＋ Nuevo pedido»: proveedor, nº, fecha, artículos pegados o uno a uno, PDF/foto del pedido).
//   Pendientes agrupados por proveedor → ficha del pedido con checklist de recepción
//   (pedida / recibida, Correcto / No correcto, incidencia), fotos de la recepción y
//   «Validar como realizado» (queda Terminado y bloqueado) → informe de entrada (hoja/PDF).
// Datos: almacen_pedidos/{PROV__NUM}. Archivos en Drive: Almacén / Entradas / PROV / NUM.
import { db, auth, doc, collection, setDoc, deleteDoc, onSnapshot, MODO } from './fb.js?v=29';
import { urlFoto, guardarEnCache } from './visor.js?v=2';
import { abrirHoja } from './hoja.js?v=1';

const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwVvZly3YpUWv5W-vFE8PZT1y0Pf2zZhLpNcDmPLLlMcg0gnNpzDDE_ln-dB0tuGQA/exec';
const LADO_MAX = 1600, CALIDAD = 0.72, MAX_FOTOS = 10, MAX_PDF = 8 * 1024 * 1024;
const ALMACEN = 'TU';
const ZONA = 'Atlantic/Canary';

let ctx = null;                  // de app.js: firma(), toast(t), hoy()
let peds = {}, unsub = null, err = false;
let pant = 'menu', sel = null, abiertos = new Set();
const nuevoVacio = () => ({ prov: '', num: '', fecha: '', modo: 'pegar', texto: '', prev: null, manual: [], md: '', mq: '', mu: 'uds', pdf: null, error: '', enviando: false });
let nv = nuevoVacio();
let fichaErr = '', subiendo = false, borrar = false, guardarT = null;
let el = null;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtFecha = f => { if (!f) return ''; const [y, m, d] = String(f).split('-'); return d ? `${d}/${m}/${y}` : f; };
const cuando = ts => { if (!ts) return ''; const d = new Date(ts); return d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: ZONA }) + ' ' + d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: ZONA }); };
const fmtQ = n => Number(n).toLocaleString('es-ES', { maximumFractionDigits: 3 });
const numero = t => { const x = Number(String(t).trim().replace(/\./g, '').replace(',', '.')); return Number.isFinite(x) ? x : NaN; };
const idDe = (prov, num) => `${String(prov).toUpperCase().replace(/[^A-Z0-9]/g, '')}__${String(num).toUpperCase().replace(/[^A-Z0-9-]/g, '')}`;
const SESION = /auth\/(user-token-expired|invalid-user-token|user-disabled|requires-recent-login)/;
const msgError = e => e && SESION.test(e.code || '') ? 'Tu sesión ha caducado. Sal de la app («Salir») y vuelve a entrar.'
  : e && e.code === 'permission-denied' ? 'Sin permiso: falta publicar las reglas de Firebase.'
  : e && e.message && !/Failed to fetch|NetworkError|Load failed/i.test(e.message) ? e.message : 'No se pudo enviar. Revisa la conexión.';
const terminado = p => p && p.estado === 'terminado';

export function initAlmacen(c) {
  ctx = c;
  document.addEventListener('click', clic);
  document.addEventListener('input', escribir);
  document.addEventListener('change', cambiar);
}
function suscribir() {
  if (unsub) return;
  unsub = onSnapshot(collection(db, 'almacen_pedidos'), s => {
    peds = {}; s.forEach(x => peds[x.id] = { ...x.data(), id: x.id }); err = false;
    // Si se está escribiendo en un campo de Almacén no se redibuja (se perdería el foco); lo escrito ya está guardado.
    const a = document.activeElement;
    if (el && a && el.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    pintar();
  },
    e => { console.error('almacen_pedidos', e); err = true; unsub = null; pintar(); });
}
export function reiniciarAlmacen() {
  if (unsub) { unsub(); unsub = null; }
  peds = {}; err = false; pant = 'menu'; sel = null; abiertos = new Set(); limpiarNuevo(); fichaErr = ''; borrar = false;
}
export function renderAlmacen(e) { el = e; suscribir(); pintar(); }

/* ================= pantallas ================= */
const req = t => `<span class="veh-req">${t}</span>`;
const atras = (a, t) => `<button type="button" class="veh-atras" data-alm-ir="${a}">‹ ${esc(t)}</button>`;
const estadoChip = p => terminado(p) ? '<span class="alm-est te">Terminado</span>' : '<span class="alm-est ab">Abierto</span>';

function pintar() {
  if (!el || !el.isConnected) return;
  if (err) { el.innerHTML = '<div class="empty"><p>No se pudieron leer los pedidos de almacén. Revisa que estén publicadas las reglas de Firebase.</p></div>'; return; }
  el.innerHTML = '<p class="veh-maq">Maqueta · solo la ven los usuarios de desarrollo</p>' +
    (pant === 'menu' ? pMenu() : pant === 'ent' ? pEnt() : pant === 'nuevo' ? pNuevo()
      : peds[sel] ? pFicha(peds[sel]) : `${atras('ent', 'Entradas')}<div class="empty"><p>Cargando el pedido…</p></div>`);
  if (pant === 'ped') cargarMiniaturas();
}
const pendientes = () => Object.values(peds).filter(p => !terminado(p));

function pMenu() {
  const n = pendientes().length;
  return `<h2 class="veh-tit">Almacén</h2><p class="veh-sub">¿Qué vas a registrar?</p>
    <div class="veh-acc">
      <button type="button" class="veh-big alm-ent" data-alm-ir="ent"><span class="veh-ico">📥</span>Entradas${n ? `<small>${n} pendiente${n === 1 ? '' : 's'}</small>` : ''}</button>
      <button type="button" class="veh-big alm-sal" data-alm-pronto><span class="veh-ico">📤</span>Salidas<small>Próximamente</small></button>
    </div>`;
}

function pEnt() {
  const todos = Object.values(peds);
  const porProv = {};
  todos.forEach(p => (porProv[p.prov] = porProv[p.prov] || []).push(p));
  const provs = Object.keys(porProv).sort((a, b) => a.localeCompare(b, 'es'));
  const grupos = provs.map(pr => {
    const lista = porProv[pr].sort((a, b) => terminado(a) - terminado(b) || String(b.fecha).localeCompare(String(a.fecha)) || String(a.num).localeCompare(String(b.num), 'es'));
    const n = lista.filter(p => !terminado(p)).length, ab = abiertos.has(pr);
    return `<div class="alm-prov"><button type="button" class="alm-prov-h" data-alm-prov="${esc(pr)}" aria-expanded="${ab}"><span>${ab ? '▾' : '▸'} ${esc(pr)}</span>
      <span class="alm-n ${n ? '' : 'cero'}">${n ? `${n} pendiente${n === 1 ? '' : 's'}` : 'Todo recibido'}</span></button>
      ${ab ? lista.map(p => `<button type="button" class="alm-ped" data-alm-ped="${esc(p.id)}"><span>📄 Pedido ${esc(p.num)} <small>· ${esc(fmtFecha(p.fecha))} · ${(p.arts || []).length} art.</small></span>${estadoChip(p)}<span class="car">›</span></button>`).join('') : ''}</div>`;
  }).join('');
  return `${atras('menu', 'Almacén')}<h2 class="veh-tit">Entradas</h2><p class="veh-sub">Pedidos pendientes de entrar · ${pendientes().length}</p>
    <button type="button" class="btn alm-nuevo" data-alm-ir="nuevo">＋ Nuevo pedido</button>
    ${grupos ? `<span class="veh-sec" style="margin-top:12px">Por proveedor</span>${grupos}` : '<div class="empty"><p>Todavía no hay pedidos de entrada. Créalos con «＋ Nuevo pedido».</p></div>'}`;
}

function pNuevo() {
  const N = nv, provs = [...new Set(Object.values(peds).map(p => p.prov))].sort();
  const lista = N.modo === 'pegar'
    ? `<textarea class="field alm-pegar" id="alm-texto" rows="5" placeholder="TGT0101; Queso semicurado 1 kg; 10; uds&#10;Queso curado 1 kg; 6&#10;…">${esc(N.texto)}</textarea>
       <p class="hint" style="margin:0">Un artículo por línea: <b>código (opcional); artículo; cantidad; unidad (opcional)</b>. Puedes copiar columnas de Excel.</p>
       ${N.prev ? `<div class="veh-prev"><p><b>${N.prev.ok.length}</b> artículo${N.prev.ok.length === 1 ? '' : 's'} leído${N.prev.ok.length === 1 ? '' : 's'}${N.prev.malas.length ? ` · <b>${N.prev.malas.length}</b> línea${N.prev.malas.length === 1 ? '' : 's'} sin entender` : ''}</p>
         ${N.prev.ok.length ? `<ul>${N.prev.ok.map(a => `<li>${a.c ? `<small>${esc(a.c)}</small> ` : ''}${esc(a.d)} — <b>${fmtQ(a.q)}</b> ${esc(a.u)}</li>`).join('')}</ul>` : ''}
         ${N.prev.malas.length ? `<p class="veh-err">Revisa: ${N.prev.malas.map(esc).join(' | ')}</p>` : ''}</div>`
         : `<button type="button" class="btn ghost" data-alm-revisar>Revisar lista</button>`}`
    : `${N.manual.length ? `<ul class="alm-arts">${N.manual.map((a, i) => `<li><span>${esc(a.d)}</span><b>${fmtQ(a.q)} ${esc(a.u)}</b><button type="button" class="veh-mini" data-alm-quitar-art="${i}" aria-label="Quitar">✕</button></li>`).join('')}</ul>` : ''}
       <div class="alm-add"><input class="field" id="alm-md" placeholder="Artículo" value="${esc(N.md)}" autocomplete="off"><input class="field" id="alm-mq" inputmode="decimal" placeholder="Cant." value="${esc(N.mq)}"><input class="field" id="alm-mu" placeholder="Unidad" value="${esc(N.mu)}"></div>
       <button type="button" class="btn ghost" data-alm-add-art>＋ Añadir artículo</button>`;
  return `${atras('ent', 'Entradas')}<h2 class="veh-tit">Nuevo pedido</h2><p class="veh-sub">Pedido de compra independiente de la lista diaria</p>
    <div class="card veh-form">
      <label><span class="veh-lb">Proveedor ${req('Obligatorio')}</span><input class="field" id="alm-prov" list="alm-provs" value="${esc(N.prov)}" placeholder="Siglas, ej. TGT" autocomplete="off" autocapitalize="characters" maxlength="30"></label>
      <datalist id="alm-provs">${provs.map(p => `<option value="${esc(p)}">`).join('')}</datalist>
      <div class="veh-dos"><label><span class="veh-lb">Nº de pedido ${req('Obligatorio')}</span><input class="field" id="alm-num" value="${esc(N.num)}" placeholder="Ej. TGT-003" autocomplete="off" maxlength="40"></label>
        <label><span class="veh-lb">Fecha del pedido</span><input class="field" id="alm-fecha" type="date" value="${esc(N.fecha)}"></label></div>
      <label><span class="veh-lb">Almacén de entrada</span><input class="field" value="${ALMACEN}" disabled></label>
    </div>
    <div class="card veh-form">
      <span class="veh-lb">Artículos del pedido ${req('Al menos 1')}</span>
      <div class="veh-seg elegido"><button type="button" class="${N.modo === 'pegar' ? 'on bien' : ''}" data-alm-modo="pegar">📋 Pegar lista</button><button type="button" class="${N.modo === 'manual' ? 'on bien' : ''}" data-alm-modo="manual">✎ Uno a uno</button></div>
      ${lista}
    </div>
    <div class="card veh-form">
      <span class="veh-lb">PDF del pedido original <small style="font-weight:400">(opcional)</small></span>
      ${N.pdf ? `<div class="alm-pdf">${N.pdf.mime === 'application/pdf' ? '📄' : '🖼️'} ${esc(N.pdf.nombre)}<button type="button" class="veh-mini" data-alm-quitar-pdf aria-label="Quitar">✕</button></div>`
        : `<div class="veh-dos"><label class="veh-camara">📎 Subir PDF<input type="file" accept="application/pdf" id="alm-pdf" hidden></label><label class="veh-camara">📷 Foto<input type="file" accept="image/*" capture="environment" id="alm-pdf-foto" hidden></label></div>`}
      <p class="hint" style="margin:0">Es lo que se abre con «Ver PDF» en la ficha. Si no se adjunta, «Ver PDF» muestra el pedido generado por la app.</p>
    </div>
    ${MODO !== 'real' ? '<p class="hint">Modo prueba: el PDF y las fotos no se suben a Drive; solo se guarda el pedido.</p>' : ''}
    <p class="veh-err" ${N.error ? '' : 'hidden'}>${esc(N.error)}</p>
    <button type="button" class="btn veh-verde alm-ancho" data-alm-crear ${N.enviando ? 'disabled' : ''}>${N.enviando ? 'Creando…' : '✓ Crear pedido'}</button>`;
}

function pFicha(p) {
  const t = terminado(p), arts = p.arts || [], ch = p.check || [];
  const fotos = (p.fotos || []);
  const items = arts.map((a, i) => {
    const c = ch[i] || {}, r = c.r ?? a.q, e = c.e || '';
    return `<li class="alm-it">
      <b>${esc(a.d)}</b>${a.c ? ` <small class="alm-c">${esc(a.c)}</small>` : ''}
      <div class="alm-q"><span>Pedida <b>${fmtQ(a.q)}</b> ${esc(a.u)}</span>
        <label>Recibida <input class="field alm-rec" data-alm-rec="${i}" inputmode="decimal" value="${esc(String(r).replace('.', ','))}" ${t ? 'disabled' : ''} aria-label="Cantidad recibida de ${esc(a.d)}"></label></div>
      <div class="veh-seg${e ? ' elegido' : ''}">${[['Correcto', 'bien'], ['No correcto', 'mal']].map(([v, tono]) => `<button type="button" class="${e === v ? 'on ' + tono : ''}" aria-pressed="${e === v}" data-alm-est="${i}" data-v="${v}" ${t ? 'disabled' : ''}>${e === v ? '✓ ' : ''}${v}</button>`).join('')}</div>
      ${e === 'No correcto' ? `<label class="alm-inc"><span>⚠ Incidencia</span><input class="field" data-alm-inc="${i}" value="${esc(c.inc || '')}" placeholder="Faltan, sobran, rotos, caducidad corta…" maxlength="200" ${t ? 'disabled' : ''}></label>` : ''}
    </li>`;
  }).join('');
  const hechas = ch.filter(x => x && x.e).length;
  return `${atras('ent', 'Entradas')}
    <div class="veh-cab"><h2 class="veh-tit">Pedido ${esc(p.num)}</h2>${estadoChip(p)}</div>
    <p class="veh-sub">${esc(p.prov)} · Almacén ${esc(p.almacen || ALMACEN)} · ${esc(fmtFecha(p.fecha))} · ${arts.length} artículo${arts.length === 1 ? '' : 's'}</p>
    <div class="veh-dos alm-acc"><button type="button" class="btn ghost" data-alm-verpdf>📄 Ver PDF</button>
      ${t ? '<button type="button" class="btn ghost" disabled>📷 Hacer foto</button>' : `<label class="btn ghost alm-foto-btn">${subiendo ? 'Subiendo…' : `📷 Hacer foto${fotos.length ? ` (${fotos.length})` : ''}`}<input type="file" accept="image/*" capture="environment" id="alm-foto" hidden ${subiendo ? 'disabled' : ''}></label>`}</div>
    ${fotos.length ? `<div class="veh-miniaturas veh-fotos alm-fotos">${fotos.map((f, i) => `<button type="button" class="veh-mini-foto" data-foto="${esc(f.id)}" data-foto-tit="Recepción ${i + 1} · ${esc(p.num)}" data-mini="${esc(f.id)}"><span>Recepción ${i + 1}</span></button>`).join('')}</div>` : ''}
    <span class="veh-sec" style="margin-top:12px">Checklist de recepción · ${hechas} de ${arts.length}</span>
    <ul class="alm-lista">${items}</ul>
    <p class="veh-err" ${fichaErr ? '' : 'hidden'}>${esc(fichaErr)}</p>
    ${t ? `<div class="card alm-ok"><b>✓ Terminado</b><span>Validado por ${esc(p.validado && p.validado.nombre || '')} · ${esc(cuando(p.validado && p.validado.ts))}</span></div>
      <button type="button" class="btn veh-verde alm-ancho" data-alm-informe>📄 Ver informe de entrada</button>`
      : `<button type="button" class="btn veh-verde alm-ancho" data-alm-validar>✓ Validar como realizado</button>
         <button type="button" class="alm-borrar" data-alm-borrar>${borrar ? '¿Seguro? Toca otra vez para eliminar el pedido' : 'Eliminar pedido'}</button>`}`;
}
function cargarMiniaturas() {
  document.querySelectorAll('.alm-fotos [data-mini]').forEach(b => {
    urlFoto(b.dataset.mini).then(url => { if (b.isConnected) { b.style.backgroundImage = `url("${url}")`; b.classList.add('lista'); } }).catch(() => b.classList.add('falla'));
  });
}

/* ================= pegar lista ================= */
// «código; artículo; cantidad; unidad», «artículo; cantidad; unidad», «código; artículo; cantidad» o «artículo; cantidad».
function leerLinea(l) {
  const t = l.trim(); if (!t) return null;
  const p = t.split(/\t|;|\|| · /).map(s => s.trim()).filter(Boolean);
  const esNum = s => Number.isFinite(numero(s)) && /\d/.test(s);
  const esCod = s => /^[A-Za-z]*\d[\w.-]*$/.test(s) && !/\s/.test(s);
  let c = '', d = '', q = NaN, u = 'uds';
  if (p.length >= 4 && esNum(p[2])) { [c, d] = p; q = numero(p[2]); u = p[3]; }
  else if (p.length === 3 && esNum(p[2]) && esCod(p[0])) { [c, d] = p; q = numero(p[2]); }
  else if (p.length === 3 && esNum(p[1])) { d = p[0]; q = numero(p[1]); u = p[2]; }
  else if (p.length === 2 && esNum(p[1])) { d = p[0]; q = numero(p[1]); }
  else return { mala: t };
  if (!d || !(q > 0)) return { mala: t };
  return { c, d, q, u: u || 'uds' };
}
function revisarPegado() {
  const ok = [], malas = [];
  nv.texto.split(/\r?\n/).forEach(l => { const r = leerLinea(l); if (!r) return; if (r.mala) malas.push(r.mala); else ok.push(r); });
  nv.prev = { ok, malas }; nv.error = ''; pintar();
}
const artsNuevo = () => nv.modo === 'pegar' ? (nv.prev ? nv.prev.ok : []) : nv.manual;

/* ================= archivos ================= */
async function comprimir(file) {
  let img;
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) { img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = URL.createObjectURL(file); }); }
  const w = img.width, h = img.height, k = Math.min(1, LADO_MAX / Math.max(w, h));
  const cv = document.createElement('canvas'); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return await new Promise((ok, ko) => cv.toBlob(b => b ? ok(b) : ko(new Error('toBlob')), 'image/jpeg', CALIDAD));
}
const aBase64 = blob => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = ko; r.readAsDataURL(blob); });
async function subir(p, tipo, blobs) {
  const user = auth.currentUser; if (!user) throw new Error('Tienes que entrar con tu usuario.');
  const token = await user.getIdToken();
  const archivos = await Promise.all(blobs.map(async b => ({ b64: await aBase64(b), mime: b.type === 'application/pdf' ? 'application/pdf' : 'image/jpeg' })));
  const r = await fetch(SCRIPT_URL, { method: 'POST', body: JSON.stringify({ token, accion: 'almacen', fecha: ctx.hoy(), prov: p.prov, num: p.num, tipo, archivos }) });
  const res = await r.json().catch(() => ({ ok: false, error: 'Respuesta no válida del script de Google.' }));
  if (!res.ok) throw new Error(/Almacén no válido/.test(res.error || '') ? 'Falta actualizar el script de Google para Almacén.' : res.error || 'No se pudo guardar en Drive.');
  return res.archivos;
}

/* ================= guardar ================= */
function limpiarNuevo() { nv = nuevoVacio(); }
async function crearPedido() {
  const N = nv; if (N.enviando) return;
  const prov = N.prov.trim().toUpperCase(), num = N.num.trim(), arts = artsNuevo();
  if (N.modo === 'pegar' && N.texto.trim() && !N.prev) revisarPegado();
  const id = idDe(prov, num);
  N.error = !prov ? 'Escribe el proveedor.' : !num ? 'Escribe el número de pedido.' : peds[id] ? `El pedido ${num} de ${prov} ya existe.`
    : !artsNuevo().length ? (N.modo === 'pegar' ? 'Pega la lista y pulsa «Revisar lista».' : 'Añade al menos un artículo.') : '';
  if (N.error) { pintar(); return; }
  N.enviando = true; pintar();
  try {
    let pdf = null;
    if (N.pdf && MODO === 'real') { const [a] = await subir({ prov, num }, 'Pedido', [N.pdf.blob]); pdf = a; guardarEnCache(a.id, N.pdf.url); }
    const f = ctx.firma();
    await setDoc(doc(db, 'almacen_pedidos', id), {
      prov, num, fecha: N.fecha || ctx.hoy(), almacen: ALMACEN, arts: artsNuevo().map(a => ({ c: a.c || '', d: a.d, q: a.q, u: a.u || 'uds' })),
      pdf, estado: 'abierto', check: [], fotos: [], alta: f,
    });
    limpiarNuevo(); abiertos.add(prov); sel = id; pant = 'ped'; fichaErr = ''; pintar(); scrollTo(0, 0); ctx.toast(`Pedido ${num} creado`);
  } catch (e) { console.error(e); nv.error = msgError(e); }
  finally { nv.enviando = false; if (pant === 'nuevo') pintar(); }
}
// Cada cambio del checklist se guarda (con una pequeña espera) para no perderlo.
function guardarCheck(p) {
  clearTimeout(guardarT);
  const check = p.check;
  guardarT = setTimeout(() => setDoc(doc(db, 'almacen_pedidos', p.id), { check }, { merge: true }).catch(e => { console.error(e); fichaErr = msgError(e); pintar(); }), 500);
}
function checkDe(p) {
  const arts = p.arts || [];
  const ch = (p.check || []).slice();
  for (let i = 0; i < arts.length; i++) ch[i] = { r: arts[i].q, e: '', inc: '', ...(ch[i] || {}) };
  p.check = ch;
  return ch;
}
async function validar(p) {
  const ch = checkDe(p), arts = p.arts || [];
  const sin = ch.findIndex(c => !c.e), sinInc = ch.findIndex(c => c.e === 'No correcto' && !String(c.inc || '').trim());
  fichaErr = sin >= 0 ? `Marca Correcto o No correcto en «${arts[sin].d}».` : sinInc >= 0 ? `Describe la incidencia de «${arts[sinInc].d}».` : '';
  if (fichaErr) { pintar(); return; }
  clearTimeout(guardarT);
  const cambios = { check: ch.map(c => ({ r: Number(c.r), e: c.e, inc: c.e === 'No correcto' ? String(c.inc || '').trim() : '' })), estado: 'terminado', validado: ctx.firma() };
  try {
    await setDoc(doc(db, 'almacen_pedidos', p.id), cambios, { merge: true });
    ctx.toast('Recepción validada'); abrirInforme({ ...p, ...cambios });
  } catch (e) { console.error(e); fichaErr = msgError(e); pintar(); }
}

/* ================= hojas (pedido e informe de entrada) ================= */
const cabHoja = (titulo, p) => `<div class="vp-cab"><div><b>Distribuciones Antonio Viña</b><span>${esc(titulo)}</span></div><div class="vp-f">${esc(fmtFecha(p.fecha))}<br>Almacén ${esc(p.almacen || ALMACEN)}</div></div>`;
function hojaPedido(p) {
  return `${cabHoja('Pedido a proveedor', p)}<h1>${esc(p.prov)} · Pedido ${esc(p.num)}</h1>
    <table><tr><th>Artículo</th><td><b>Cantidad</b></td></tr>${(p.arts || []).map(a => `<tr><th>${a.c ? esc(a.c) + ' · ' : ''}${esc(a.d)}</th><td>${fmtQ(a.q)} ${esc(a.u)}</td></tr>`).join('')}</table>
    <p class="vp-pie">Pedido creado en la app por ${esc(p.alta && p.alta.nombre || '')} · ${esc(cuando(p.alta && p.alta.ts))}</p>`;
}
async function htmlInforme(p) {
  const ch = p.check || [], fotos = p.fotos || [];
  const urls = await Promise.all([...(p.pdf && p.pdf.mime !== 'application/pdf' ? [p.pdf] : []), ...fotos].map(f => urlFoto(f.id).catch(() => null)));
  const docs = [...(p.pdf && p.pdf.mime !== 'application/pdf' ? [['Pedido original', p.pdf]] : []), ...fotos.map((f, i) => [`Recepción ${i + 1}`, f])];
  return `${cabHoja(`Informe de entrada · ${terminado(p) ? 'Terminado' : 'Abierto'}`, p)}
    <h1>${esc(p.prov)} · Pedido ${esc(p.num)}</h1>
    <table><tr><th>Proveedor</th><td>${esc(p.prov)}</td></tr><tr><th>Fecha del pedido</th><td>${esc(fmtFecha(p.fecha))}</td></tr>
      <tr><th>Validado por</th><td>${esc(p.validado && p.validado.nombre || '—')} · ${esc(cuando(p.validado && p.validado.ts))}</td></tr></table>
    <h2>Checklist realizado</h2>
    <table class="vp-check"><tr><th>Artículo</th><td><b>Pedida</b></td><td><b>Recibida</b></td><td><b>Estado</b></td></tr>
      ${(p.arts || []).map((a, i) => { const c = ch[i] || {}; const mal = c.e === 'No correcto';
        return `<tr><th>${esc(a.d)}</th><td>${fmtQ(a.q)} ${esc(a.u)}</td><td>${fmtQ(c.r ?? a.q)}</td><td style="color:${mal ? '#b3261e' : '#1e7b4f'}">${esc(c.e || '—')}${mal && c.inc ? ' · ' + esc(c.inc) : ''}</td></tr>`; }).join('')}</table>
    ${docs.length ? `<h2>Documentos e imágenes</h2><div class="vp-fotos">${docs.map(([t], i) => urls[i] ? `<figure><img src="${urls[i]}" alt=""><figcaption>${esc(t)}</figcaption></figure>` : `<figure class="vp-sin"><figcaption>${esc(t)} (no se pudo cargar)</figcaption></figure>`).join('')}</div>` : ''}
    ${p.pdf && p.pdf.mime === 'application/pdf' ? '<p>Se adjuntó el PDF del pedido original (se abre desde «Ver PDF» en la app).</p>' : ''}
    <p class="vp-pie">Pedido creado por ${esc(p.alta && p.alta.nombre || '')} · ${esc(cuando(p.alta && p.alta.ts))}</p>`;
}
function abrirInforme(p) { abrirHoja({ titulo: 'Informe de entrada', html: htmlInforme(p) }); }
function verPdf(p) {
  if (!p.pdf) { abrirHoja({ titulo: `Pedido ${p.num}`, html: hojaPedido(p) }); return; }
  if (p.pdf.mime !== 'application/pdf') { import('./visor.js?v=2').then(m => m.verFoto(p.pdf.id, `Pedido ${p.num}`)); return; }
  // PDF: se abre la pestaña ya (si no, el móvil la bloquea) y se le pasa el archivo cuando llega.
  const w = open('', '_blank');
  urlFoto(p.pdf.id).then(url => { if (w) w.location = url; else location.href = url; })
    .catch(e => { if (w) w.close(); ctx.toast(e && e.message ? e.message : 'No se pudo abrir el PDF'); });
}

/* ================= eventos ================= */
function clic(e) {
  const t = e.target.closest('[data-alm-ir],[data-alm-pronto],[data-alm-prov],[data-alm-ped],[data-alm-modo],[data-alm-revisar],[data-alm-add-art],[data-alm-quitar-art],[data-alm-quitar-pdf],[data-alm-crear],[data-alm-est],[data-alm-validar],[data-alm-informe],[data-alm-verpdf],[data-alm-borrar]');
  if (!t || !el || !el.contains(t)) return;
  const d = t.dataset, p = peds[sel];
  if (d.almIr) { if (pant === 'nuevo' && d.almIr !== 'nuevo') limpiarNuevo(); if (d.almIr === 'nuevo') { limpiarNuevo(); nv.fecha = ctx.hoy(); } pant = d.almIr; fichaErr = ''; borrar = false; pintar(); scrollTo(0, 0); return; }
  if ('almPronto' in d) { ctx.toast('Salidas: próximamente'); return; }
  if (d.almProv) { const k = d.almProv; abiertos.has(k) ? abiertos.delete(k) : abiertos.add(k); pintar(); return; }
  if (d.almPed) { sel = d.almPed; pant = 'ped'; fichaErr = ''; borrar = false; pintar(); scrollTo(0, 0); return; }
  if (d.almModo) { nv.modo = d.almModo; nv.error = ''; pintar(); return; }
  if ('almRevisar' in d) { revisarPegado(); return; }
  if ('almAddArt' in d) {
    const q = numero(nv.mq);
    if (!nv.md.trim() || !(q > 0)) { nv.error = 'Escribe el artículo y una cantidad mayor que 0.'; pintar(); return; }
    nv.manual.push({ c: '', d: nv.md.trim(), q, u: nv.mu.trim() || 'uds' }); nv.md = ''; nv.mq = ''; nv.error = ''; pintar();
    const i = document.getElementById('alm-md'); if (i) i.focus(); return;
  }
  if (d.almQuitarArt) { nv.manual.splice(Number(d.almQuitarArt), 1); pintar(); return; }
  if ('almQuitarPdf' in d) { if (nv.pdf) URL.revokeObjectURL(nv.pdf.url); nv.pdf = null; pintar(); return; }
  if ('almCrear' in d) { crearPedido(); return; }
  if (!p) return;
  if (d.almEst && !terminado(p)) { const ch = checkDe(p), i = Number(d.almEst); ch[i].e = d.v; if (d.v === 'Correcto') ch[i].inc = ''; else if (!ch[i].inc) ch[i].inc = sugerirInc(p, i); fichaErr = ''; pintar(); guardarCheck(p); return; }
  if ('almValidar' in d) { validar(p); return; }
  if ('almInforme' in d) { abrirInforme(p); return; }
  if ('almVerpdf' in d) { verPdf(p); return; }
  if ('almBorrar' in d && !terminado(p)) {
    if (!borrar) { borrar = true; pintar(); return; }
    deleteDoc(doc(db, 'almacen_pedidos', p.id)).then(() => { ctx.toast(`Pedido ${p.num} eliminado`); pant = 'ent'; borrar = false; pintar(); }).catch(er => { console.error(er); fichaErr = msgError(er); pintar(); });
  }
}
function sugerirInc(p, i) {
  const a = p.arts[i], r = Number(p.check[i].r), dif = r - a.q;
  return !Number.isFinite(r) || dif === 0 ? '' : dif < 0 ? `Faltan ${fmtQ(-dif)} ${a.u}` : `Sobran ${fmtQ(dif)} ${a.u}`;
}
function escribir(e) {
  const id = e.target.id, d = e.target.dataset;
  if (id === 'alm-prov') nv.prov = e.target.value;
  else if (id === 'alm-num') nv.num = e.target.value;
  else if (id === 'alm-fecha') nv.fecha = e.target.value;
  else if (id === 'alm-texto') { nv.texto = e.target.value; nv.prev = null; }
  else if (id === 'alm-md') nv.md = e.target.value;
  else if (id === 'alm-mq') nv.mq = e.target.value;
  else if (id === 'alm-mu') nv.mu = e.target.value;
  else if (d.almRec !== undefined || d.almInc !== undefined) {
    const p = peds[sel]; if (!p || terminado(p)) return;
    const ch = checkDe(p);
    if (d.almRec !== undefined) { const i = Number(d.almRec), v = numero(e.target.value); if (Number.isFinite(v)) ch[i].r = v; }
    else ch[Number(d.almInc)].inc = e.target.value;
    guardarCheck(p);
  }
}
async function cambiar(e) {
  const id = e.target.id, d = e.target.dataset;
  // Al terminar de escribir la cantidad recibida: si no cuadra, se propone «No correcto» con la diferencia.
  if (d.almRec !== undefined) {
    const p = peds[sel]; if (!p || terminado(p)) return;
    const ch = checkDe(p), i = Number(d.almRec), dif = Number(ch[i].r) - p.arts[i].q;
    if (dif !== 0) { ch[i].e = 'No correcto'; ch[i].inc = sugerirInc(p, i); } else if (ch[i].e === 'No correcto' && /^(Faltan|Sobran) /.test(ch[i].inc || '')) { ch[i].e = 'Correcto'; ch[i].inc = ''; }
    pintar(); guardarCheck(p); return;
  }
  if (id === 'alm-pdf' || id === 'alm-pdf-foto') {
    const file = e.target.files && e.target.files[0]; if (!file) return;
    try {
      if (id === 'alm-pdf') { if (file.size > MAX_PDF) throw new Error('El PDF es demasiado grande (máx. 8 MB).'); const blob = new Blob([file], { type: 'application/pdf' }); nv.pdf = { blob, url: URL.createObjectURL(blob), nombre: file.name, mime: 'application/pdf' }; }
      else { const blob = await comprimir(file); nv.pdf = { blob, url: URL.createObjectURL(blob), nombre: 'Foto del pedido', mime: 'image/jpeg' }; }
      nv.error = '';
    } catch (er) { console.error(er); nv.error = er && er.message ? er.message : 'No se pudo leer el archivo.'; }
    pintar(); return;
  }
  if (id === 'alm-foto') {
    const p = peds[sel], file = e.target.files && e.target.files[0]; if (!p || !file || subiendo) return;
    if ((p.fotos || []).length >= MAX_FOTOS) { fichaErr = `Máximo ${MAX_FOTOS} fotos por pedido.`; pintar(); return; }
    if (MODO !== 'real') { fichaErr = 'Modo prueba: las fotos no se suben a Drive.'; pintar(); return; }
    subiendo = true; fichaErr = ''; pintar();
    try {
      const blob = await comprimir(file), url = URL.createObjectURL(blob);
      const [a] = await subir(p, 'Recepcion', [blob]); guardarEnCache(a.id, url);
      await setDoc(doc(db, 'almacen_pedidos', p.id), { fotos: [...(p.fotos || []), { id: a.id, nombre: a.nombre }] }, { merge: true });
      ctx.toast('Foto guardada');
    } catch (er) { console.error(er); fichaErr = msgError(er); }
    finally { subiendo = false; pintar(); }
  }
}
