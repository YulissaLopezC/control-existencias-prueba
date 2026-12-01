// Almacén: oficina y chóferes. Crear y borrar pedidos de entrada, solo oficina (ctx.esOficina()).
// - Menú: Entradas y Salidas.
// - Entradas: pedidos de compra INDEPENDIENTES de la lista diaria. Oficina los crea a mano
//   («＋ Nuevo pedido»: proveedor, nº, fecha, artículos pegados o uno a uno, PDF/foto del pedido).
//   Pendientes agrupados por proveedor → ficha del pedido con checklist de recepción
//   (pedida / recibida, Correcto / No correcto, incidencia), fotos de la recepción y
//   «Validar como realizado» (queda Terminado y bloqueado) → informe de entrada (hoja/PDF).
// - Salidas (fase 2): elegir almacén (TU = almacén propio) y fecha; los artículos se cargan de la lista
//   del día que salen de ese almacén (y se pueden añadir a mano). Por artículo: fotos de caja y etiqueta,
//   lote, tipo y fecha (a mano), cantidad y «Revisar». Guardar con nº del día (TU-001) → informe de salida.
//   No toca Recogida ni Reparto.
// Datos: almacen_pedidos/{PROV__NUM} y almacen_salidas/{ALM__FECHA__NNN}.
// Archivos en Drive: Almacén / Entradas / PROV / NUM y Almacén / Salidas / FECHA / ALM-NNN.
import { db, auth, doc, collection, setDoc, deleteDoc, onSnapshot, runTransaction, MODO } from './fb.js?v=29';
import { urlFoto, guardarEnCache } from './visor.js?v=2';
import { abrirHoja } from './hoja.js?v=2';

const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwVvZly3YpUWv5W-vFE8PZT1y0Pf2zZhLpNcDmPLLlMcg0gnNpzDDE_ln-dB0tuGQA/exec';
const LADO_MAX = 1600, CALIDAD = 0.72, MAX_FOTOS = 10, MAX_PDF = 8 * 1024 * 1024;
const ALMACEN = 'TU';
const ZONA = 'Atlantic/Canary';

let ctx = null;                  // de app.js: firma(), toast(t), hoy(), fechas(), productosDe(fecha)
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

const ofi = () => !!(ctx && ctx.esOficina && ctx.esOficina());
export function initAlmacen(c) {
  ctx = c;
  document.addEventListener('click', clic);
  document.addEventListener('input', escribir);
  document.addEventListener('change', cambiar);
}
function suscribir() {
  suscribirSal();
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
  if (unsubS) { unsubS(); unsubS = null; }
  sals = {}; errS = false; sSel = null; sIdx = null; sErr = ''; sConf = false; sBorrar = false; sMano = { d: '', q: '' }; sF = null;
}
export function renderAlmacen(e) { el = e; suscribir(); pintar(); }

/* ================= pantallas ================= */
const req = t => `<span class="veh-req">${t}</span>`;
const atras = (a, t) => `<button type="button" class="veh-atras" data-alm-ir="${a}">‹ ${esc(t)}</button>`;
const estadoChip = p => terminado(p) ? '<span class="alm-est te">Terminado</span>' : '<span class="alm-est ab">Abierto</span>';

function pintar() {
  if (!el || !el.isConnected) return;
  if (err) { el.innerHTML = '<div class="empty"><p>No se pudieron leer los pedidos de almacén. Revisa que estén publicadas las reglas de Firebase.</p></div>'; return; }
  if (pant === 'nuevo' && !ofi()) pant = 'ent';
  el.innerHTML = '<p class="veh-maq">Maqueta · en pruebas</p>' +
    (pant === 'menu' ? pMenu() : pant === 'ent' ? pEnt() : pant === 'nuevo' ? pNuevo()
      : pant === 'sal' ? pSal() : pant === 'sart' ? pSalArt() : pant === 'sver' ? pSalVer()
      : peds[sel] ? pFicha(peds[sel]) : `${atras('ent', 'Entradas')}<div class="empty"><p>Cargando el pedido…</p></div>`);
  if (pant === 'ped') cargarMiniaturas();
  if (pant === 'sal' || pant === 'sart' || pant === 'sver') cargarMinisSal();
}
const pendientes = () => Object.values(peds).filter(p => !terminado(p));

function pMenu() {
  const n = pendientes().length, hoy = ctx.hoy();
  const deHoy = Object.values(sals).filter(s => s.fecha === hoy).sort((a, b) => String(a.g).localeCompare(String(b.g)) || a.n - b.n);
  const g = deHoy.filter(guardada).length;
  return `<h2 class="veh-tit">Almacén</h2><p class="veh-sub">¿Qué vas a registrar?</p>
    <div class="veh-acc">
      <button type="button" class="veh-big alm-ent" data-alm-ir="ent"><span class="veh-ico">📥</span>Entradas${n ? `<small>${n} pendiente${n === 1 ? '' : 's'}</small>` : ''}</button>
      <button type="button" class="veh-big alm-sal" data-alm-sal-ir><span class="veh-ico">📤</span>Salidas${g ? `<small>Hoy: ${g} guardada${g === 1 ? '' : 's'}</small>` : ''}</button>
    </div>
    ${deHoy.length ? `<div class="card alm-hoy"><span class="veh-sec">Salidas de hoy · ${esc(fmtFecha(hoy))}</span>
      ${deHoy.map(s => `<button type="button" class="alm-ped" data-alm-sal="${esc(s.id)}"><span><b>${esc(s.num)}</b> <small>· Almacén ${esc(s.g)} · ${guardada(s) ? `${(s.arts || []).length} art.` : `${conFoto(s)} de ${(s.arts || []).length} con foto`}</small></span>${chipSal(s)}<span class="car">›</span></button>`).join('')}</div>` : ''}`;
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
    ${ofi() ? '<button type="button" class="btn alm-nuevo" data-alm-ir="nuevo">＋ Nuevo pedido</button>' : ''}
    ${grupos ? `<span class="veh-sec" style="margin-top:12px">Por proveedor</span>${grupos}` : `<div class="empty"><p>Todavía no hay pedidos de entrada.${ofi() ? ' Créalos con «＋ Nuevo pedido».' : ' Los crea oficina.'}</p></div>`}`;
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
         ${ofi() ? `<button type="button" class="alm-borrar" data-alm-borrar>${borrar ? '¿Seguro? Toca otra vez para eliminar el pedido' : 'Eliminar pedido'}</button>` : ''}`}`;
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
function subir(p, tipo, blobs) { return subirAlm({ fecha: ctx.hoy(), prov: p.prov, num: p.num, tipo }, blobs); }
async function subirAlm(datos, blobs) {
  const user = auth.currentUser; if (!user) throw new Error('Tienes que entrar con tu usuario.');
  const token = await user.getIdToken();
  const archivos = await Promise.all(blobs.map(async b => ({ b64: await aBase64(b), mime: b.type === 'application/pdf' ? 'application/pdf' : 'image/jpeg' })));
  const r = await fetch(SCRIPT_URL, { method: 'POST', body: JSON.stringify({ token, accion: 'almacen', ...datos, archivos }) });
  const res = await r.json().catch(() => ({ ok: false, error: 'Respuesta no válida del script de Google.' }));
  if (!res.ok) throw new Error(/Almacén no válido|Tipo de documento no válido/.test(res.error || '') ? 'Falta actualizar el script de Google para Almacén.' : res.error || 'No se pudo guardar en Drive.');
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
  if (clicSal(e)) return;
  const t = e.target.closest('[data-alm-ir],[data-alm-prov],[data-alm-ped],[data-alm-modo],[data-alm-revisar],[data-alm-add-art],[data-alm-quitar-art],[data-alm-quitar-pdf],[data-alm-crear],[data-alm-est],[data-alm-validar],[data-alm-informe],[data-alm-verpdf],[data-alm-borrar]');
  if (!t || !el || !el.contains(t)) return;
  const d = t.dataset, p = peds[sel];
  if (d.almIr) { if (pant === 'nuevo' && d.almIr !== 'nuevo') limpiarNuevo(); if (d.almIr === 'nuevo') { limpiarNuevo(); nv.fecha = ctx.hoy(); } pant = d.almIr; fichaErr = ''; borrar = false; pintar(); scrollTo(0, 0); return; }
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
  if ('almBorrar' in d && !terminado(p) && ofi()) {
    if (!borrar) { borrar = true; pintar(); return; }
    deleteDoc(doc(db, 'almacen_pedidos', p.id)).then(() => { ctx.toast(`Pedido ${p.num} eliminado`); pant = 'ent'; borrar = false; pintar(); }).catch(er => { console.error(er); fichaErr = msgError(er); pintar(); });
  }
}
function sugerirInc(p, i) {
  const a = p.arts[i], r = Number(p.check[i].r), dif = r - a.q;
  return !Number.isFinite(r) || dif === 0 ? '' : dif < 0 ? `Faltan ${fmtQ(-dif)} ${a.u}` : `Sobran ${fmtQ(dif)} ${a.u}`;
}
function escribir(e) {
  if (escribirSal(e)) return;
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
  if (await cambiarSal(e)) return;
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

/* =====================================================================
   SALIDAS (fase 2)
   almacen_salidas/{G__FECHA__NNN}: { g, fecha, n, num: 'TU-001', estado: 'abierta' | 'guardada',
     arts: [{ c, d, q, u, mano }],   ← lo que sale (de la lista del día o añadido a mano)
     lin:  [{ fotos: [{ id, nombre }], lote, tipo: 'cad' | 'cp' | '', fe: 'AAAA-MM-DD', q, rev, mot }],
     alta, guardada }
   ===================================================================== */
const PROPIO = 'TU';
const MAX_FOTOS_ART = 4;
const TIPOS = { cad: 'Caducidad', cp: 'Consumo preferente' };
let sals = {}, unsubS = null, errS = false;
let sG = PROPIO, sF = null, sSel = null, sIdx = null, sErr = '', sConf = false, sBorrar = false, sSub = false, sT = null, sCreando = false;
let sMano = { d: '', q: '' };

function suscribirSal() {
  if (unsubS) return;
  unsubS = onSnapshot(collection(db, 'almacen_salidas'), s => {
    sals = {}; s.forEach(x => sals[x.id] = { ...x.data(), id: x.id }); errS = false;
    const a = document.activeElement;
    if (el && a && el.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    pintar();
  }, e => { console.error('almacen_salidas', e); errS = true; unsubS = null; pintar(); });
}
const guardada = s => s && s.estado === 'guardada';
const chipSal = s => guardada(s) ? '<span class="alm-est ab">Guardada</span>' : '<span class="alm-est cu">En curso</span>';
const fechaSal = () => sF || ctx.hoy();
const unidad = p => p.um === 'EK' ? 'EK' : 'uds';
const listaDia = (g, f) => (ctx.productosDe(f) || []).filter(p => p.g === g);
const salidasDe = (g, f) => Object.values(sals).filter(s => s.g === g && s.fecha === f).sort((a, b) => a.n - b.n);
const abiertaDe = (g, f) => salidasDe(g, f).filter(s => !guardada(s)).pop() || null;
const linDe = (s, i) => ({ fotos: [], lote: '', tipo: '', fe: '', q: (s.arts[i] || {}).q, rev: false, mot: '', ...((s.lin || [])[i] || {}) });
const faltas = l => [!(l.fotos || []).length && 'sin foto', !String(l.lote || '').trim() && 'falta lote', !l.fe && 'falta fecha'].filter(Boolean);
const aRevisar = l => !!l.rev || faltas(l).length > 0;
const motivo = l => [l.rev && String(l.mot || '').trim(), ...faltas(l)].filter(Boolean).join(' · ') || 'Revisar';
const conFoto = s => (s.arts || []).filter((_, i) => (linDe(s, i).fotos || []).length).length;
const nRevisar = s => (s.arts || []).filter((_, i) => aRevisar(linDe(s, i))).length;
const fmtTraz = l => [l.lote ? `Lote ${l.lote}` : '', l.fe ? `${l.tipo === 'cp' ? 'C. pref.' : l.tipo === 'cad' ? 'Cad.' : 'Fecha'} ${fmtFecha(l.fe)}` : ''].filter(Boolean).join(' · ');

function almacenesDe(f) {
  const gs = [...new Set((ctx.productosDe(f) || []).map(p => p.g))].filter(g => g && g !== PROPIO).sort((a, b) => a.localeCompare(b, 'es'));
  return [PROPIO, ...gs];
}
function fechasSal() {
  const fs = new Set([ctx.hoy(), ...ctx.fechas(), ...Object.values(sals).map(s => s.fecha)]);
  return [...fs].filter(Boolean).sort().reverse().slice(0, 30);
}
const selectores = () => `<div class="veh-dos">
    <label class="alm-lb"><span class="veh-lb">Almacén</span><select class="field" id="sal-g">${almacenesDe(fechaSal()).map(g => `<option value="${esc(g)}" ${g === sG ? 'selected' : ''}>${g === PROPIO ? 'TU · Propio' : esc(g)}</option>`).join('')}</select></label>
    <label class="alm-lb"><span class="veh-lb">Fecha de salida</span><select class="field" id="sal-f">${fechasSal().map(f => `<option value="${esc(f)}" ${f === fechaSal() ? 'selected' : ''}>${esc(fmtFecha(f))}${f === ctx.hoy() ? ' · hoy' : ''}</option>`).join('')}</select></label>
  </div>`;

function pSal() {
  if (errS) return `${atras('menu', 'Almacén')}<div class="empty"><p>No se pudieron leer las salidas. Revisa que estén publicadas las reglas de Firebase.</p></div>`;
  const f = fechaSal(), s = abiertaDe(sG, f), lista = listaDia(sG, f), hechas = salidasDe(sG, f).filter(guardada);
  const cab = `${atras('menu', 'Almacén')}<h2 class="veh-tit">Salidas de almacén</h2>`;
  if (!s) {
    const sig = `${sG}-${String(siguienteN(sG, f)).padStart(3, '0')}`;
    return `${cab}<p class="veh-sub">Elige almacén y fecha</p>${selectores()}
      <div class="alm-info">${lista.length ? `<b>${lista.length} artículo${lista.length === 1 ? '' : 's'}</b> sale${lista.length === 1 ? '' : 'n'} de ${esc(sG)} el ${esc(fmtFecha(f))} según la lista del día. Se cargan solos al empezar.`
        : `La lista del día no trae artículos de ${esc(sG)} el ${esc(fmtFecha(f))}. Puedes empezar la salida y añadirlos a mano.`}</div>
      <p class="veh-err" ${sErr ? '' : 'hidden'}>${esc(sErr)}</p>
      <button type="button" class="btn alm-ancho" data-sal-empezar ${sCreando ? 'disabled' : ''}>${sCreando ? 'Creando…' : `＋ Empezar salida ${esc(sig)}`}</button>
      ${hechas.length ? `<span class="veh-sec" style="margin-top:12px">Guardadas · ${esc(sG)} · ${esc(fmtFecha(f))}</span>
        <div class="alm-prov">${hechas.map(x => `<button type="button" class="alm-ped" data-alm-sal="${esc(x.id)}"><span><b>${esc(x.num)}</b> <small>· ${(x.arts || []).length} art.${nRevisar(x) ? ` · ${nRevisar(x)} para revisar` : ''}</small></span>${chipSal(x)}<span class="car">›</span></button>`).join('')}</div>` : ''}`;
  }
  sSel = s.id;
  const arts = s.arts || [], nF = conFoto(s), nR = nRevisar(s);
  const items = arts.map((a, i) => {
    const l = linDe(s, i), rev = aRevisar(l), f0 = (l.fotos || [])[0];
    const estado = !(l.fotos || []).length && !l.lote && !l.fe && !l.rev ? '<span class="alm-sin">Sin foto</span>'
      : rev ? `<span class="alm-rev-t">⚠ Revisar</span><span class="alm-rev-m">${esc(motivo(l))}</span>`
      : `<span class="alm-okt">✓ ${(l.fotos || []).length} foto${(l.fotos || []).length === 1 ? '' : 's'}</span><span class="alm-c">${esc(fmtTraz(l))}</span>`;
    return `<li class="alm-sa${rev && ((l.fotos || []).length || l.lote || l.fe || l.rev) ? ' rev' : ''}">
      <div class="alm-sa-t"><b>${esc(a.d)}</b><b class="alm-sa-q">${fmtQ(l.q ?? a.q)} ${esc(a.u)}</b></div>
      ${a.c || a.mano ? `<small class="alm-c">${a.c ? esc(a.c) : ''}${a.c && a.mano ? ' · ' : ''}${a.mano ? 'añadido a mano' : ''}</small>` : ''}
      <div class="alm-sa-f">${f0 ? `<span class="alm-sa-mini" data-smini="${esc(f0.id)}"></span>` : ''}<div class="alm-sa-e">${estado}</div>
        <button type="button" class="btn ghost sm" data-sal-art="${i}">${(l.fotos || []).length || l.lote || l.fe ? 'Editar ›' : '📷 Hacer foto'}</button></div>
    </li>`;
  }).join('');
  const prods = [...new Map((ctx.productosDe(f) || []).map(p => [p.d, p])).values()].sort((a, b) => a.d.localeCompare(b.d, 'es'));
  return `${cab}<p class="veh-sub">Salida ${esc(s.num)} · en curso</p>${selectores()}
    <div class="alm-info"><b>${arts.length} artículo${arts.length === 1 ? '' : 's'}</b> en esta salida · ${nF} con foto · ${arts.length - nR} completo${arts.length - nR === 1 ? '' : 's'}</div>
    <span class="veh-sec" style="margin-top:4px">Artículos que salen</span>
    ${arts.length ? `<ul class="alm-lista">${items}</ul>` : '<div class="empty"><p>Todavía no hay artículos. Añádelos a mano abajo.</p></div>'}
    <div class="card veh-form">
      <span class="veh-lb">＋ Añadir artículo a mano</span>
      <div class="alm-add alm-add2"><input class="field" id="sal-md" list="sal-prods" placeholder="Busca por nombre o código" value="${esc(sMano.d)}" autocomplete="off"><input class="field" id="sal-mq" inputmode="decimal" placeholder="Cant." value="${esc(sMano.q)}"></div>
      <datalist id="sal-prods">${prods.map(p => `<option value="${esc(p.d)}">${esc(p.c)} · ${esc(p.g)}</option>`).join('')}</datalist>
      <button type="button" class="btn ghost" data-sal-mano>Añadir</button>
      <p class="hint" style="margin:0">Para algo que sale de ${esc(s.g)} y no viene en la lista del día.</p>
    </div>
    <p class="veh-err" ${sErr ? '' : 'hidden'}>${esc(sErr)}</p>
    <button type="button" class="btn veh-verde alm-ancho" data-sal-guardar>${sConf ? `${nR} sin completar o para revisar · toca otra vez para guardar igual` : '✓ Guardar salida'}</button>
    <p class="hint" style="margin:0;text-align:center">Se puede guardar con artículos en «Revisar»: quedan marcados en el informe.</p>
    <button type="button" class="alm-borrar" data-sal-borrar>${sBorrar ? '¿Seguro? Toca otra vez para eliminar la salida' : 'Eliminar esta salida'}</button>`;
}

function pSalArt() {
  const s = sals[sSel]; if (!s || !(s.arts || [])[sIdx]) return `${atras('sal', 'Salidas')}<div class="empty"><p>Cargando…</p></div>`;
  const a = s.arts[sIdx], l = linDe(s, sIdx), fotos = l.fotos || [];
  const volver = guardada(s) ? 'sver' : 'sal';
  return `${atras(volver, `Salida ${s.num}`)}<h2 class="veh-tit">${esc(a.d)}</h2>
    <p class="veh-sub">Sale: ${fmtQ(l.q ?? a.q)} ${esc(a.u)} · Almacén ${esc(s.g)} · ${esc(fmtFecha(s.fecha))}</p>
    <div class="card veh-form">
      <span class="veh-sec">Fotos · caja y etiqueta</span>
      <div class="veh-miniaturas veh-fotos alm-sfotos">
        ${fotos.map((f, i) => `<button type="button" class="veh-mini-foto" data-foto="${esc(f.id)}" data-foto-tit="${esc(a.d)} · foto ${i + 1}" data-smini="${esc(f.id)}"><span>${i === 0 ? 'Caja' : i === 1 ? 'Etiqueta' : `Foto ${i + 1}`}</span></button>`).join('')}
        ${fotos.length < MAX_FOTOS_ART ? `<label class="alm-sfoto-add">${sSub ? 'Subiendo…' : '📷<span>Hacer foto</span>'}<input type="file" accept="image/*" capture="environment" id="sal-foto" hidden ${sSub ? 'disabled' : ''}></label>` : ''}
      </div>
      <p class="hint" style="margin:0">${MODO === 'real' ? `Se guardan en Drive: Almacén / Salidas / ${esc(s.fecha)} / ${esc(s.num)}.` : 'Modo prueba: las fotos no se suben a Drive.'}</p>
    </div>
    <div class="card veh-form">
      <span class="veh-sec">Trazabilidad (de la etiqueta)</span>
      <label><span class="veh-lb">Lote</span><input class="field" id="sal-lote" value="${esc(l.lote)}" placeholder="Ej. J2611" autocomplete="off" maxlength="40"></label>
      <span class="veh-lb">Tipo de fecha</span>
      <div class="veh-seg${l.tipo ? ' elegido' : ''}">${Object.entries(TIPOS).map(([k, v]) => `<button type="button" class="${l.tipo === k ? 'on bien' : ''}" aria-pressed="${l.tipo === k}" data-sal-tipo="${k}">${l.tipo === k ? '✓ ' : ''}${v}</button>`).join('')}</div>
      <div class="veh-dos">
        <label><span class="veh-lb">Fecha</span><input class="field" id="sal-fe" type="date" value="${esc(l.fe)}"></label>
        <label><span class="veh-lb">Cantidad que sale</span><input class="field alm-rec" id="sal-q" inputmode="decimal" value="${esc(String(l.q ?? a.q).replace('.', ','))}"></label>
      </div>
    </div>
    <div class="card veh-form alm-revbox${aRevisar(l) ? ' on' : ''}">
      <label class="alm-chk"><input type="checkbox" id="sal-rev" ${l.rev ? 'checked' : ''}> ⚠ Marcar para revisar</label>
      ${l.rev ? `<label><span class="veh-lb">Motivo</span><input class="field" id="sal-mot" value="${esc(l.mot)}" placeholder="Fecha ilegible, etiqueta rota…" maxlength="120"></label>` : ''}
      ${faltas(l).length ? `<p class="hint" style="margin:0">Queda en «Revisar» mientras: ${esc(faltas(l).join(', '))}.</p>` : ''}
    </div>
    <p class="veh-err" ${sErr ? '' : 'hidden'}>${esc(sErr)}</p>
    <button type="button" class="btn alm-ancho" data-sal-listo>Listo · volver a la salida</button>
    ${!guardada(s) && a.mano ? '<button type="button" class="alm-borrar" data-sal-quitar>Quitar este artículo de la salida</button>' : ''}`;
}

function pSalVer() {
  const s = sals[sSel]; if (!s) return `${atras('menu', 'Almacén')}<div class="empty"><p>Cargando la salida…</p></div>`;
  const arts = s.arts || [], fotos = arts.reduce((n, _, i) => n + (linDe(s, i).fotos || []).length, 0), nR = nRevisar(s);
  return `${atras('menu', 'Almacén')}
    <div class="card alm-ok"><b>✓ Salida guardada</b><span class="alm-num">${esc(s.num)}</span>
      <span>Almacén ${esc(s.g)} · Fecha de salida ${esc(fmtFecha(s.fecha))}</span>
      <span class="alm-c">Guardada por ${esc(s.guardada && s.guardada.nombre || '')} · ${esc(cuando(s.guardada && s.guardada.ts))}</span></div>
    <div class="alm-chips"><span>${arts.length} artículo${arts.length === 1 ? '' : 's'}</span><span>${fotos} foto${fotos === 1 ? '' : 's'}</span>${nR ? `<span class="w">${nR} para revisar</span>` : ''}</div>
    <span class="veh-sec" style="margin-top:4px">Fotos guardadas por artículo</span>
    <ul class="alm-lista">${arts.map((a, i) => { const l = linDe(s, i), rev = aRevisar(l), f0 = (l.fotos || [])[0];
      return `<li class="alm-sa${rev ? ' rev' : ''}"><div class="alm-sa-f">${f0 ? `<button type="button" class="alm-sa-mini" data-foto="${esc(f0.id)}" data-foto-tit="${esc(a.d)}" data-smini="${esc(f0.id)}" aria-label="Ver foto"></button>` : '<span class="alm-sa-mini vacia"></span>'}
        <div class="alm-sa-e"><b>${esc(a.d)}</b><span class="${rev ? 'alm-rev-m' : 'alm-c'}">${fmtQ(l.q ?? a.q)} ${esc(a.u)}${fmtTraz(l) ? ' · ' + esc(fmtTraz(l)) : ''}${rev ? ' · Revisar: ' + esc(motivo(l)) : ''}</span></div>
        ${rev ? `<button type="button" class="btn ghost sm" data-sal-art="${i}">Corregir ›</button>` : ''}</div></li>`; }).join('')}</ul>
    <button type="button" class="btn veh-verde alm-ancho" data-sal-informe>📄 Informe de salida (PDF)</button>
    <p class="hint" style="margin:0;text-align:center">Reparto no cambia: sigue con su flujo de siempre.</p>`;
}

function cargarMinisSal() {
  document.querySelectorAll('#almacen [data-smini]').forEach(b => {
    urlFoto(b.dataset.smini).then(url => { if (b.isConnected) { b.style.backgroundImage = `url("${url}")`; b.classList.add('lista'); } }).catch(() => b.classList.add('falla'));
  });
}

/* ---------- guardar ---------- */
function siguienteN(g, f) { return salidasDe(g, f).reduce((m, s) => Math.max(m, Number(s.n) || 0), 0) + 1; }
async function empezarSalida() {
  if (sCreando) return;
  const g = sG, f = fechaSal();
  const arts = listaDia(g, f).map(p => ({ c: p.c || '', d: p.d, q: Number(p.q), u: unidad(p), mano: false }));
  sCreando = true; sErr = ''; pintar();
  try {
    // El número del día se reserva en una transacción para que dos personas no saquen el mismo.
    const id = await runTransaction(db, async tx => {
      let n = siguienteN(g, f), id;
      for (;; n++) { id = `${g}__${f}__${String(n).padStart(3, '0')}`; const x = await tx.get(doc(db, 'almacen_salidas', id)); if (!x.exists()) break; }
      tx.set(doc(db, 'almacen_salidas', id), { g, fecha: f, n, num: `${g}-${String(n).padStart(3, '0')}`, estado: 'abierta', arts, lin: arts.map(a => ({ fotos: [], lote: '', tipo: '', fe: '', q: a.q, rev: false, mot: '' })), alta: ctx.firma() });
      return id;
    });
    sSel = id; ctx.toast('Salida empezada');
  } catch (e) { console.error(e); sErr = msgError(e); }
  finally { sCreando = false; pintar(); }
}
function guardarLin(s, inmediato) {
  clearTimeout(sT);
  const lin = (s.arts || []).map((_, i) => linDe(s, i));
  const go = () => setDoc(doc(db, 'almacen_salidas', s.id), { lin }, { merge: true }).catch(e => { console.error(e); sErr = msgError(e); pintar(); });
  if (inmediato) return go();
  sT = setTimeout(go, 500);
}
function linEdit(s) { const l = linDe(s, sIdx); s.lin = (s.arts || []).map((_, i) => i === sIdx ? l : linDe(s, i)); return l; }
async function guardarSalida(s) {
  const nR = nRevisar(s);
  if (!(s.arts || []).length) { sErr = 'Añade al menos un artículo.'; pintar(); return; }
  if (nR && !sConf) { sConf = true; pintar(); return; }
  clearTimeout(sT);
  try {
    await setDoc(doc(db, 'almacen_salidas', s.id), { lin: (s.arts || []).map((_, i) => linDe(s, i)), estado: 'guardada', guardada: ctx.firma() }, { merge: true });
    sConf = false; pant = 'sver'; pintar(); scrollTo(0, 0); ctx.toast(`Salida ${s.num} guardada`);
  } catch (e) { console.error(e); sErr = msgError(e); pintar(); }
}
async function anadirMano(s) {
  const d = sMano.d.trim(), q = numero(sMano.q);
  if (!d || !(q > 0)) { sErr = 'Escribe el artículo y una cantidad mayor que 0.'; pintar(); return; }
  const p = (ctx.productosDe(s.fecha) || []).find(x => x.d === d || x.c === d);
  const a = { c: p ? p.c || '' : '', d: p ? p.d : d, q, u: p ? unidad(p) : 'uds', mano: true };
  const arts = [...(s.arts || []), a], lin = [...(s.arts || []).map((_, i) => linDe(s, i)), { fotos: [], lote: '', tipo: '', fe: '', q, rev: false, mot: '' }];
  try { await setDoc(doc(db, 'almacen_salidas', s.id), { arts, lin }, { merge: true }); sMano = { d: '', q: '' }; sErr = ''; ctx.toast('Artículo añadido'); }
  catch (e) { console.error(e); sErr = msgError(e); pintar(); }
}

/* ---------- informe de salida ---------- */
async function htmlInformeSal(s) {
  const arts = s.arts || [];
  const urls = await Promise.all(arts.map((_, i) => { const f = (linDe(s, i).fotos || [])[0]; return f ? urlFoto(f.id).catch(() => null) : null; }));
  const nR = nRevisar(s), uds = arts.reduce((t, a, i) => t + (Number(linDe(s, i).q ?? a.q) || 0), 0);
  const nFotos = arts.reduce((n, _, i) => n + (linDe(s, i).fotos || []).length, 0);
  return `<div class="vp-cab"><div><b>Distribuciones Antonio Viña</b><span>Informe de salida</span></div><div class="vp-f">${esc(fmtFecha(s.fecha))}<br>Almacén ${esc(s.g)}</div></div>
    <h1>Salida ${esc(s.num)}</h1>
    <table><tr><th>Almacén</th><td>${esc(s.g)}${s.g === PROPIO ? ' · Propio' : ''}</td></tr><tr><th>Fecha de salida</th><td>${esc(fmtFecha(s.fecha))}</td></tr>
      <tr><th>Guardada por</th><td>${esc(s.guardada && s.guardada.nombre || '—')} · ${esc(cuando(s.guardada && s.guardada.ts))}</td></tr></table>
    <h2>Artículos</h2>
    <table class="vp-check vp-sal"><tr><th>Foto</th><th>Artículo</th><td><b>Sale</b></td><td><b>Lote</b></td><td><b>Fecha</b></td></tr>
      ${arts.map((a, i) => { const l = linDe(s, i), rev = aRevisar(l);
        return `<tr${rev ? ' style="background:#fff8d6"' : ''}><th>${urls[i] ? `<img src="${urls[i]}" alt="" style="width:56px;height:56px;object-fit:cover">` : '—'}</th>
          <th>${esc(a.d)}${a.c ? ` <small>(${esc(a.c)})</small>` : ''}${rev ? `<br><b style="color:#8a5a00">Revisar: ${esc(motivo(l))}</b>` : ''}</th>
          <td>${fmtQ(l.q ?? a.q)} ${esc(a.u)}</td><td>${esc(l.lote || '—')}</td><td>${l.fe ? `${esc(TIPOS[l.tipo] || 'Fecha')} ${esc(fmtFecha(l.fe))}` : '—'}</td></tr>`; }).join('')}</table>
    <p><b>${arts.length} artículo${arts.length === 1 ? '' : 's'} · ${fmtQ(uds)} uds · ${nFotos} foto${nFotos === 1 ? '' : 's'}</b>${nR ? ` · <b style="color:#8a5a00">${nR} pendiente${nR === 1 ? '' : 's'} de revisar</b>` : ''}</p>
    <p class="vp-pie">Las fotos completas (caja y etiqueta) están en Drive: Almacén / Salidas / ${esc(s.fecha)} / ${esc(s.num)}. Salida empezada por ${esc(s.alta && s.alta.nombre || '')} · ${esc(cuando(s.alta && s.alta.ts))}</p>
    <div class="vp-firmas"><span>Firma de quien prepara</span><span>Firma de quien recibe</span></div>`;
}

/* ---------- eventos de Salidas (devuelven true si los atienden) ---------- */
function clicSal(e) {
  const t = e.target.closest('[data-alm-sal-ir],[data-alm-sal],[data-sal-empezar],[data-sal-art],[data-sal-tipo],[data-sal-listo],[data-sal-mano],[data-sal-guardar],[data-sal-borrar],[data-sal-quitar],[data-sal-informe]');
  if (!t || !el || !el.contains(t)) return false;
  const d = t.dataset, s = sals[sSel];
  if ('almSalIr' in d) { pant = 'sal'; sSel = null; sErr = ''; sConf = false; sBorrar = false; pintar(); scrollTo(0, 0); return true; }
  if (d.almSal) { const x = sals[d.almSal]; if (!x) return true; sSel = x.id; sG = x.g; sF = x.fecha; sErr = ''; sConf = false; sBorrar = false; pant = guardada(x) ? 'sver' : 'sal'; pintar(); scrollTo(0, 0); return true; }
  if ('salEmpezar' in d) { empezarSalida(); return true; }
  if (!s && !('salListo' in d)) { const a = abiertaDe(sG, fechaSal()); if (a) sSel = a.id; }
  const S = sals[sSel]; if (!S) return true;
  if (d.salArt !== undefined) { sIdx = Number(d.salArt); sErr = ''; pant = 'sart'; pintar(); scrollTo(0, 0); return true; }
  if (d.salTipo) { const l = linEdit(S); l.tipo = l.tipo === d.salTipo ? '' : d.salTipo; pintar(); guardarLin(S); return true; }
  if ('salListo' in d) { guardarLin(S, true); pant = guardada(S) ? 'sver' : 'sal'; sErr = ''; pintar(); scrollTo(0, 0); return true; }
  if ('salMano' in d) { anadirMano(S); return true; }
  if ('salGuardar' in d) { guardarSalida(S); return true; }
  if ('salInforme' in d) { abrirHoja({ titulo: `Informe de salida ${S.num}`, html: htmlInformeSal(S) }); return true; }
  if ('salQuitar' in d && !guardada(S)) {
    const arts = S.arts.filter((_, i) => i !== sIdx), lin = S.arts.map((_, i) => linDe(S, i)).filter((_, i) => i !== sIdx);
    setDoc(doc(db, 'almacen_salidas', S.id), { arts, lin }, { merge: true }).then(() => { pant = 'sal'; pintar(); ctx.toast('Artículo quitado'); }).catch(er => { console.error(er); sErr = msgError(er); pintar(); });
    return true;
  }
  if ('salBorrar' in d && !guardada(S)) {
    if (!sBorrar) { sBorrar = true; pintar(); return true; }
    deleteDoc(doc(db, 'almacen_salidas', S.id)).then(() => { ctx.toast(`Salida ${S.num} eliminada`); sSel = null; sBorrar = false; pintar(); }).catch(er => { console.error(er); sErr = msgError(er); pintar(); });
    return true;
  }
  return true;
}
function escribirSal(e) {
  const id = e.target.id;
  if (id === 'sal-md') { sMano.d = e.target.value; return true; }
  if (id === 'sal-mq') { sMano.q = e.target.value; return true; }
  if (!['sal-lote', 'sal-q', 'sal-mot'].includes(id)) return false;
  const S = sals[sSel]; if (!S) return true;
  const l = linEdit(S);
  if (id === 'sal-lote') l.lote = e.target.value;
  else if (id === 'sal-mot') l.mot = e.target.value;
  else { const v = numero(e.target.value); if (Number.isFinite(v) && v >= 0) l.q = v; }
  guardarLin(S); return true;
}
async function cambiarSal(e) {
  const id = e.target.id;
  if (id === 'sal-g') { sG = e.target.value; sSel = (abiertaDe(sG, fechaSal()) || {}).id || null; sErr = ''; sConf = false; sBorrar = false; pintar(); return true; }
  if (id === 'sal-f') { sF = e.target.value; sSel = (abiertaDe(sG, fechaSal()) || {}).id || null; sErr = ''; sConf = false; sBorrar = false; pintar(); return true; }
  const S = sals[sSel];
  if (id === 'sal-fe' || id === 'sal-rev' || id === 'sal-lote' || id === 'sal-mot') {
    if (!S) return true; const l = linEdit(S);
    if (id === 'sal-fe') l.fe = e.target.value;
    else if (id === 'sal-rev') { l.rev = e.target.checked; if (!l.rev) l.mot = ''; }
    else if (id === 'sal-lote') l.lote = e.target.value.trim();
    else l.mot = e.target.value.trim();
    guardarLin(S); pintar(); return true;
  }
  if (id === 'sal-foto') {
    const file = e.target.files && e.target.files[0]; if (!S || !file || sSub) return true;
    const l = linDe(S, sIdx);
    if ((l.fotos || []).length >= MAX_FOTOS_ART) { sErr = `Máximo ${MAX_FOTOS_ART} fotos por artículo.`; pintar(); return true; }
    if (MODO !== 'real') { sErr = 'Modo prueba: las fotos no se suben a Drive.'; pintar(); return true; }
    sSub = true; sErr = ''; pintar();
    try {
      const blob = await comprimir(file), url = URL.createObjectURL(blob);
      const [a] = await subirAlm({ fecha: S.fecha, prov: S.g, num: S.num, tipo: 'Salida', art: S.arts[sIdx].c || S.arts[sIdx].d }, [blob]);
      guardarEnCache(a.id, url);
      const S2 = sals[sSel] || S, l2 = linEdit(S2); l2.fotos = [...(l2.fotos || []), { id: a.id, nombre: a.nombre }];
      await guardarLin(S2, true); ctx.toast('Foto guardada');
    } catch (er) { console.error(er); sErr = msgError(er); }
    finally { sSub = false; pintar(); }
    return true;
  }
  return false;
}
