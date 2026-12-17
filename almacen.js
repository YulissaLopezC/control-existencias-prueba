// Almacén: oficina y chóferes. Crear y borrar pedidos de entrada, solo oficina (ctx.esOficina()).
// - Menú: Entradas y Salidas.
// - Entradas: pedidos de compra INDEPENDIENTES de la lista diaria. Oficina los crea a mano
//   («＋ Nuevo pedido»: proveedor, nº, fecha, artículos pegados o uno a uno, PDF/foto del pedido).
//   Pendientes agrupados por proveedor → ficha del pedido con checklist de recepción
//   (pedida / recibida, Correcto / No correcto, incidencia), fotos de la recepción y
//   «Validar como realizado» (queda Terminado y bloqueado) → informe de entrada (hoja/PDF).
//   Registro de entrada de mercancía (sustituye la hoja de papel «Registro de entrada mercancía
//   Jaime Llorca»): en cada recepción, nº de albarán, temperatura de recepción, control de etiquetado
//   y estado, incidencias y dos firmas con el dedo («Firma almacén (recibe)» y «(revisa)»; antes Freiremar
//   y Viña), guardado en el campo «rec». Al crear el pedido, la casilla «La mercancía ya llegó» permite
//   registrar la entrada en el mismo momento (queda validado y terminado).
//   Lotes y caducidad (17/12/2026): cada artículo recibido lleva uno o varios lotes con fecha y cantidad, que
//   suman lo recibido (campo «lotes»). Obligatorio para validar, salvo «No trae lote» / «No trae fecha».
//   Albarán en PDF (campo «albPdf»). Las dos cosas se pueden añadir también con el pedido ya terminado:
//   es lo único que las reglas dejan cambiar entonces, y queda quién y cuándo en «despues».
// Almacenes propios (lugares donde se guarda la mercancía): TU, AVAS, HGE y EXT (ALMACENES).
//   Almacén → «Registro de entradas» lista una fila por entrada validada y la imprime con la forma de la hoja.
// - Salidas (fase 2): elegir almacén (TU = almacén propio) y fecha; los artículos se cargan de la lista
//   del día que salen de ese almacén (y se pueden añadir a mano). Por artículo: fotos de caja y etiqueta,
//   lote, tipo y fecha (a mano), cantidad y «Revisar». Guardar con nº del día (TU-001) → informe de salida.
//   No toca Recogida ni Reparto.
// Datos: almacen_pedidos/{PROV__NUM} y almacen_salidas/{ALM__FECHA__NNN}.
// Archivos en Drive: Almacén / Entradas / PROV / NUM y Almacén / Salidas / FECHA / ALM-NNN.
import { db, auth, doc, collection, setDoc, deleteDoc, onSnapshot, runTransaction, MODO } from './fb.js?v=29';
import { urlFoto, guardarEnCache, verPdf as verPdfVisor } from './visor.js?v=4';
import { abrirHoja } from './hoja.js?v=2';

const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwVvZly3YpUWv5W-vFE8PZT1y0Pf2zZhLpNcDmPLLlMcg0gnNpzDDE_ln-dB0tuGQA/exec';
const LADO_MAX = 1600, CALIDAD = 0.72, MAX_FOTOS = 10, MAX_ALB = 5, MAX_PDF = 8 * 1024 * 1024;
const ALMACEN = 'TU';   // por defecto (y en los pedidos antiguos, que no lo guardaban)
// Almacenes propios: siglas (lo que se guarda) y nombre (lo que se ve).
const ALMACENES = [['TU', 'TU · Propio'], ['AVAS', 'AVA Selección'], ['HGE', 'HGE Logística'], ['EXT', 'Extra']];
const SIGLAS_PROPIAS = ALMACENES.map(a => a[0]);
const nombreAlm = g => { const a = ALMACENES.find(x => x[0] === g); return a ? a[1] : String(g || ''); };
const FIRMAS = { 1: 'Firma almacén (recibe)', 2: 'Firma almacén (revisa)' };
const NOMBRE_REGISTRO = 'JAIME LLORCA';   // título de la hoja de registro (como la de papel)
const ZONA = 'Atlantic/Canary';

let ctx = null;                  // de app.js: firma(), toast(t), hoy(), fechas(), productosDe(fecha)
let peds = {}, unsub = null, err = false;
let pant = 'menu', sel = null, abiertos = new Set();
const nuevoVacio = () => ({ prov: '', num: '', fecha: '', modo: 'pegar', texto: '', prev: null, manual: [], md: '', mq: '', mu: 'uds', pdf: null, error: '', enviando: false, alm: ALMACEN, llego: false, lot: {}, albs: [] });
let nv = nuevoVacio();
let fichaErr = '', subiendo = false, borrar = false, guardarT = null, guardarRT = null;
let lotLocal = {}, lotT = {};                           // lotes que se están escribiendo (ver «lotes y caducidad»)
let lotMal = false, lotEdit = false, quitarAlb = null, albErr = '';  // albErr: aviso del PDF, se ve junto al botón · marcar campos vacíos · corregir en un terminado · PDF por confirmar
let regMes = '', regProv = '';   // filtros del Registro de entradas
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
  // Buscador de proveedor del Registro: flechas, Intro elige el marcado, Escape cierra.
  document.addEventListener('keydown', e => {
    if (e.target.id !== 'alm-reg-provq') return;
    const box = el && el.querySelector('#alm-reg-sug'); if (!box || box.hidden) return;
    const bs = [...box.querySelectorAll('[data-alm-regprov]')]; let i = bs.findIndex(x => x.getAttribute('aria-selected') === 'true');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!bs.length) return; i = (i + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length; bs.forEach((x, j) => x.setAttribute('aria-selected', String(j === i))); }
    else if (e.key === 'Enter') { e.preventDefault(); if (bs[i]) elegirRegProv(bs[i].dataset.almRegprov); }
    else if (e.key === 'Escape') box.hidden = true;
  });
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
  peds = {}; err = false; pant = 'menu'; sel = null; abiertos = new Set(); limpiarNuevo(); fichaErr = ''; borrar = false; recLocal = {}; cerrarLotes(); lotLocal = {};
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
    (pant === 'menu' ? pMenu() : pant === 'ent' ? pEnt() : pant === 'nuevo' ? pNuevo() : pant === 'reg' ? pReg()
      : pant === 'sal' ? pSal() : pant === 'sart' ? pSalArt() : pant === 'sver' ? pSalVer()
      : peds[sel] ? pFicha(peds[sel]) : `${atras('ent', 'Entradas')}<div class="empty"><p>Cargando el pedido…</p></div>`);
  if (pant === 'ped') { cargarMiniaturas(); montarFirmasRec(); }
  if (pant === 'nuevo' && nv.llego) montarFirmasRec();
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
      <button type="button" class="veh-big alm-reg" data-alm-ir="reg"><span class="veh-ico">🗂️</span>Registro de entradas<small>${entradasReg().length} entrada${entradasReg().length === 1 ? '' : 's'} · la hoja para imprimir</small></button>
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
      <label><span class="veh-lb">Almacén de entrada ${req('Obligatorio')}</span><select class="field" id="alm-alm">${ALMACENES.map(([g, n]) => `<option value="${g}" ${g === N.alm ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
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
    <div class="card veh-form">
      <label class="alm-llego"><input type="checkbox" id="alm-llego" ${N.llego ? 'checked' : ''}> <span>La mercancía ya llegó: registrar la entrada ahora</span></label>
      <p class="hint" style="margin:0">${N.llego ? 'Se crea el pedido ya recibido y validado (todos los artículos como recibidos completos). Si algún artículo llegó con diferencias, quita la casilla y haz la recepción desde la ficha. También se piden el lote y la fecha de caducidad.' : 'Sin marcar, el pedido queda pendiente y la recepción se hace después desde la ficha.'}</p>
    </div>
    ${N.llego ? `${cardDatosRec(pedNuevo)}${bloqueAlb(pedNuevo)}${artsNuevo().length ? `<span class="veh-sec" style="margin-top:4px">Lotes y caducidad de cada artículo</span>
      <ul class="alm-lista">${artsNuevo().map((a, i) => `<li class="alm-it"><b>${esc(a.d)}</b><div class="alm-q"><span>Recibida <b>${fmtQ(a.q)}</b> ${esc(a.u)}</span></div>${bloqueLotes(pedNuevo, i, true)}</li>`).join('')}</ul>`
      : '<p class="hint">Cuando añadas los artículos, aquí se piden el lote y la fecha de caducidad de cada uno.</p>'}${cardControlRec(pedNuevo)}` : ''}
    ${MODO !== 'real' ? '<p class="hint">Modo prueba: el PDF y las fotos no se suben a Drive; solo se guarda el pedido.</p>' : ''}
    <p class="veh-err" ${N.error ? '' : 'hidden'}>${esc(N.error)}</p>
    <button type="button" class="btn veh-verde alm-ancho" data-alm-crear ${N.enviando ? 'disabled' : ''}>${N.enviando ? 'Creando…' : N.llego ? '✓ Crear y validar entrada' : '✓ Crear pedido'}</button>`;
}

function pFicha(p) {
  const t = terminado(p), arts = p.arts || [], ch = p.check || [];
  const fotos = (p.fotos || []);
  const editaLot = !t || lotEdit || faltanLotes(p);
  const items = arts.map((a, i) => {
    const c = ch[i] || {}, r = c.r ?? a.q, e = c.e || '';
    return `<li class="alm-it">
      <b>${esc(a.d)}</b>${a.c ? ` <small class="alm-c">${esc(a.c)}</small>` : ''}
      <div class="alm-q"><span>Pedida <b>${fmtQ(a.q)}</b> ${esc(a.u)}</span>
        <label>Recibida <input class="field alm-rec" data-alm-rec="${i}" inputmode="decimal" value="${esc(String(r).replace('.', ','))}" ${t ? 'disabled' : ''} aria-label="Cantidad recibida de ${esc(a.d)}"></label></div>
      <div class="veh-seg${e ? ' elegido' : ''}">${[['Correcto', 'bien'], ['No correcto', 'mal']].map(([v, tono]) => `<button type="button" class="${e === v ? 'on ' + tono : ''}" aria-pressed="${e === v}" data-alm-est="${i}" data-v="${v}" ${t ? 'disabled' : ''}>${e === v ? '✓ ' : ''}${v}</button>`).join('')}</div>
      ${e === 'No correcto' ? `<label class="alm-inc"><span>⚠ Incidencia</span><input class="field" data-alm-inc="${i}" value="${esc(c.inc || '')}" placeholder="Faltan, sobran, rotos, caducidad corta…" maxlength="200" ${t ? 'disabled' : ''}></label>` : ''}
      ${bloqueLotes(p, i, editaLot)}
    </li>`;
  }).join('');
  const hechas = ch.filter(x => x && x.e).length;
  return `${atras('ent', 'Entradas')}
    <div class="veh-cab"><h2 class="veh-tit">Pedido ${esc(p.num)}</h2>${estadoChip(p)}</div>
    <p class="veh-sub">${esc(p.prov)} · Almacén ${esc(nombreAlm(p.almacen || ALMACEN))} · ${esc(fmtFecha(p.fecha))} · ${arts.length} artículo${arts.length === 1 ? '' : 's'}</p>
    <div class="veh-dos alm-acc"><button type="button" class="btn ghost" data-alm-verpdf>📄 Ver PDF</button>
      ${t ? '<button type="button" class="btn ghost" disabled>📷 Hacer foto</button>' : `<label class="btn ghost alm-foto-btn">${subiendo ? 'Subiendo…' : `📷 Hacer foto${fotos.length ? ` (${fotos.length})` : ''}`}<input type="file" accept="image/*" capture="environment" id="alm-foto" hidden ${subiendo ? 'disabled' : ''}></label>`}</div>
    ${fotos.length ? `<div class="veh-miniaturas veh-fotos alm-fotos">${fotos.map((f, i) => `<button type="button" class="veh-mini-foto" data-foto="${esc(f.id)}" data-foto-tit="Recepción ${i + 1} · ${esc(p.num)}" data-mini="${esc(f.id)}"><span>Recepción ${i + 1}</span></button>`).join('')}</div>` : ''}
    ${bloqueAlb(p)}
    ${cardDatosRec(p)}
    <span class="veh-sec" style="margin-top:12px">Checklist de recepción · ${hechas} de ${arts.length}</span>
    <ul class="alm-lista">${items}</ul>
    ${cardControlRec(p)}
    <p class="veh-err" ${fichaErr ? '' : 'hidden'}>${esc(fichaErr)}</p>
    ${t ? `<div class="card alm-ok"><b>✓ Terminado</b><span>Validado por ${esc(p.validado && p.validado.nombre || '')} · ${esc(cuando(p.validado && p.validado.ts))}</span>${p.despues ? `<span>${esc(txtDespues(p))}</span>` : ''}</div>
      ${!arts.some((a, i) => recibida(p, i) > 0) ? '' : editaLot ? `<button type="button" class="btn veh-verde alm-ancho" data-alm-lot-guardar ${lotGuardando ? 'disabled' : ''}>${lotGuardando ? 'Guardando…' : '✓ Guardar lotes y fechas'}</button>${lotEdit ? '<button type="button" class="btn ghost alm-ancho" data-alm-lot-cancelar>Cancelar</button>' : ''}`
        : '<button type="button" class="btn ghost alm-ancho" data-alm-lot-corregir>✏️ Corregir lotes y fechas</button>'}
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
function limpiarNuevo() { nv = nuevoVacio(); delete recLocal[NUEVO_ID]; delete pedNuevo.rec; }
async function crearPedido() {
  const N = nv; if (N.enviando) return;
  const prov = N.prov.trim().toUpperCase(), num = N.num.trim(), arts = artsNuevo();
  if (N.modo === 'pegar' && N.texto.trim() && !N.prev) revisarPegado();
  const id = idDe(prov, num);
  N.error = !prov ? 'Escribe el proveedor.' : !num ? 'Escribe el número de pedido.' : peds[id] ? `El pedido ${num} de ${prov} ya existe.`
    : !artsNuevo().length ? (N.modo === 'pegar' ? 'Pega la lista y pulsa «Revisar lista».' : 'Añade al menos un artículo.') : '';
  lotMal = false;
  if (!N.error && N.llego) { const el_ = errorLotes(pedNuevo); lotMal = !!el_; N.error = el_ || errorRec(recDe(pedNuevo)); }
  if (N.error) { pintar(); irAlLote(); return; }
  N.enviando = true; pintar();
  try {
    let pdf = null;
    if (N.pdf && MODO === 'real') { const [a] = await subir({ prov, num }, 'Pedido', [N.pdf.blob]); pdf = a; guardarEnCache(a.id, N.pdf.url); }
    const f = ctx.firma(), arts = artsNuevo().map(a => ({ c: a.c || '', d: a.d, q: a.q, u: a.u || 'uds' }));
    const datos = { prov, num, fecha: N.fecha || ctx.hoy(), almacen: SIGLAS_PROPIAS.includes(N.alm) ? N.alm : ALMACEN, arts, pdf, estado: 'abierto', check: [], fotos: [], alta: f };
    // «La mercancía ya llegó»: se crea ya validado, con todos los artículos recibidos completos.
    if (N.llego) Object.assign(datos, { check: arts.map(a => ({ r: a.q, e: 'Correcto', inc: '' })), rec: recLimpio(recDe(pedNuevo)), estado: 'terminado', validado: f });
    if (N.llego) {
      datos.lotes = lotesLimpios(pedNuevo); datos.albPdf = [];
      if (MODO === 'real') for (const x of N.albs) {
        if (!x.sub) { const [a] = await subir({ prov, num }, 'Recepcion', [x.blob]); guardarEnCache(a.id, x.url); x.sub = { id: a.id, nombre: x.nombre, por: f.nombre, ts: f.ts }; }
        datos.albPdf.push(x.sub);
      }
    }
    await setDoc(doc(db, 'almacen_pedidos', id), datos);
    const llego = N.llego;
    limpiarNuevo(); abiertos.add(prov); sel = id; pant = 'ped'; fichaErr = ''; cerrarLotes(); pintar(); scrollTo(0, 0); ctx.toast(llego ? `Pedido ${num} creado y entrada validada` : `Pedido ${num} creado`);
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
  const R = recDe(p), eLot = sin < 0 && sinInc < 0 ? errorLotes(p) : '';
  lotMal = !!eLot;
  fichaErr = sin >= 0 ? `Marca Correcto o No correcto en «${arts[sin].d}».` : sinInc >= 0 ? `Describe la incidencia de «${arts[sinInc].d}».` : eLot || errorRec(R);
  if (fichaErr) { pintar(); irAlLote(); return; }
  clearTimeout(guardarT); clearTimeout(guardarRT); clearTimeout(lotT[p.id]);
  const rec = recLimpio(R);
  const cambios = { check: ch.map(c => ({ r: Number(c.r), e: c.e, inc: c.e === 'No correcto' ? String(c.inc || '').trim() : '' })), rec, lotes: lotesLimpios(p), estado: 'terminado', validado: ctx.firma() };
  try {
    await setDoc(doc(db, 'almacen_pedidos', p.id), cambios, { merge: true });
    delete recLocal[p.id]; delete lotLocal[p.id]; cerrarLotes();
    ctx.toast('Recepción validada'); abrirInforme({ ...p, ...cambios });
  } catch (e) { console.error(e); fichaErr = msgError(e); pintar(); }
}

/* ================= lotes y caducidad ================= */
// p.lotes: [{ r, x: [{ lote, fe: 'AAAA-MM-DD', q, nl, nf }] }], uno por artículo y en el mismo orden que p.arts.
//   r: cantidad recibida con la que se repartió (si cambia y hay un solo lote, el lote la sigue).
//   nl / nf: «No trae lote» / «No trae fecha».
// Lo que se escribe va a lotLocal (o a nv.lot en «Nuevo pedido») hasta que queda guardado, para que una
// actualización de la base no lo pise. En un pedido terminado solo se guarda con «Guardar lotes y fechas».
let lotGuardando = false;
const artsDe = p => p.id === NUEVO_ID ? artsNuevo() : p.arts || [];
const recibida = (p, i) => { const a = artsDe(p)[i]; return Number(p.id === NUEVO_ID ? a.q : ((p.check || [])[i] || {}).r ?? a.q) || 0; };
const loteVacio = q => ({ lote: '', fe: '', q: q > 0 ? q : '', nl: false, nf: false });
const qLote = x => { const n = typeof x.q === 'number' ? x.q : numero(x.q);   // 2.5 (número) no es «2.5» escrito: numero() quita los puntos de miles
  return String(x.q ?? '').trim() && n > 0 ? n : 0; };
const redondo = n => Math.round(n * 1000) / 1000;
const txtQ = q => String(q ?? '').replace('.', ',');
function ajustarLote(L, r) {
  if (!L.x.length && r > 0) L.x.push(loteVacio(r));
  else if (L.x.length === 1 && r > 0 && L.r !== r) L.x[0].q = r;
  L.r = r; return L;
}
function lotesDe(p) {
  if (p.id === NUEVO_ID) {   // por artículo y no por posición: la lista todavía puede cambiar
    const veces = {};
    return artsDe(p).map((a, i) => { let k = `${a.c || ''}|${a.d}`; veces[k] = (veces[k] || 0) + 1; k += `|${veces[k]}`; return ajustarLote(nv.lot[k] = nv.lot[k] || { r: a.q, x: [] }, recibida(p, i)); });
  }
  const base = lotLocal[p.id] || p.lotes || [];
  return artsDe(p).map((_, i) => { const L = base[i] || { x: [] }; return ajustarLote(lotLocal[p.id] ? L : { r: L.r, x: (L.x || []).map(x => ({ ...x })) }, recibida(p, i)); });
}
function editarLotes(p) { const L = lotesDe(p); if (p.id !== NUEVO_ID) lotLocal[p.id] = L; return L; }
const lotesLimpios = p => lotesDe(p).map((L, i) => ({ r: recibida(p, i), x: recibida(p, i) > 0 ? L.x.map(x => ({ lote: x.nl ? '' : String(x.lote || '').trim(), fe: x.nf ? '' : x.fe || '', q: qLote(x), nl: !!x.nl, nf: !!x.nf })) : [] }));
// Pedido abierto: se guarda solo, con una pequeña espera.
function guardarLotes(p) {
  if (p.id === NUEVO_ID || terminado(p)) return;
  const id = p.id; clearTimeout(lotT[id]);
  const yo = lotT[id] = setTimeout(() => {
    const q = peds[id]; if (!q || terminado(q) || !lotLocal[id]) return;
    setDoc(doc(db, 'almacen_pedidos', id), { lotes: lotesLimpios(q) }, { merge: true })
      .then(() => { if (lotT[id] === yo) delete lotLocal[id]; })
      .catch(e => { console.error(e); fichaErr = msgError(e); pintar(); });
  }, 500);
}
const faltaLote = x => !x.nl && !String(x.lote || '').trim(), faltaFe = x => !x.nf && !(x.fe >= '2020' && x.fe < '2100');
const sumaLotes = (L, r, u) => {
  const s = redondo(L.x.reduce((t, x) => t + qLote(x), 0)), d = redondo(r - s);
  return { d, t: d === 0 ? `✓ ${fmtQ(s)} de ${fmtQ(r)} ${u} repartidas` : d > 0 ? `Faltan ${fmtQ(d)} ${u} por poner en un lote` : `Hay ${fmtQ(-d)} ${u} de más en los lotes` };
};
function errorLotes(p) {
  const arts = artsDe(p), todos = lotesDe(p);
  for (let i = 0; i < arts.length; i++) {
    const r = recibida(p, i), L = todos[i]; if (!(r > 0)) continue;
    for (let j = 0; j < L.x.length; j++) {
      const x = L.x[j], q = faltaLote(x) ? 'Falta el lote (o marca «No trae lote»)' : !x.nf && x.fe && faltaFe(x) ? 'Revisa el año de la fecha de caducidad' : faltaFe(x) ? 'Falta la fecha de caducidad (o marca «No trae fecha»)' : !qLote(x) ? 'Falta la cantidad' : '';
      if (q) return `${q} en «${arts[i].d}»${L.x.length > 1 ? `, línea ${j + 1}` : ''}.`;
    }
    const s = sumaLotes(L, r, arts[i].u); if (s.d !== 0) return `${s.t} en «${arts[i].d}».`;
  }
  return '';
}
// Terminado sin los lotes completos (p. ej. los validados antes del 17/12/2026): mira lo guardado, no lo que se escribe.
const faltanLotes = p => artsDe(p).some((_, i) => recibida(p, i) > 0 && !(((p.lotes || [])[i] || {}).x || []).length);
function cerrarLotes() { lotMal = false; lotEdit = false; quitarAlb = null; albErr = ''; if (sel && terminado(peds[sel])) delete lotLocal[sel]; }
function irAlLote() { const m = lotMal && el && el.querySelector('.alm-mal'); if (m) { m.scrollIntoView({ block: 'center' }); m.focus({ preventScroll: true }); } }
const txtLote = x => x.nl ? 'Sin lote' : `Lote ${x.lote}`, txtFe = x => x.nf ? 'Sin fecha' : `Cad. ${fmtFecha(x.fe)}`;
const txtDespues = p => `Lotes o albarán añadidos después por ${p.despues.nombre || ''} · ${cuando(p.despues.ts)}`;
function bloqueLotes(p, i, edita) {
  const a = artsDe(p)[i], r = recibida(p, i), L = lotesDe(p)[i];
  if (!(r > 0)) return '<div class="alm-lotes"><p class="hint" style="margin:0">Recibida 0: no se pide lote ni fecha.</p></div>';
  if (!edita) return `<div class="alm-lotes"><b>Lotes y caducidad</b><ul class="alm-arts alm-lot-l">${L.x.map(x => `<li><b>${esc(txtLote(x))}</b><span>${esc(txtFe(x))}</span><span>${fmtQ(x.q)} ${esc(a.u)}</span></li>`).join('')}</ul></div>`;
  const s = sumaLotes(L, r, a.u), mal = m => lotMal && m ? ' alm-mal' : '', D = j => `data-lot-i="${i}" data-lot-j="${j}"`;
  return `<div class="alm-lotes"><span class="veh-lb">Lotes y caducidad ${req('Obligatorio')}</span>
    ${L.x.map((x, j) => `<div class="alm-lote">
      <label><span>Lote</span><input class="field${mal(faltaLote(x))}" ${D(j)} data-lot-k="lote" value="${esc(x.lote)}" maxlength="40" autocomplete="off" placeholder="${x.nl ? 'No trae' : 'Ej. J2611'}" ${x.nl ? 'disabled' : ''}></label>
      <label><span>Cantidad</span><input class="field${mal(!qLote(x))}" ${D(j)} data-lot-k="q" value="${esc(txtQ(x.q))}" inputmode="decimal" maxlength="10" autocomplete="off"></label>
      <label><span>Fecha de caducidad</span><input type="date" class="field${mal(faltaFe(x))}" ${D(j)} data-lot-k="fe" value="${esc(x.fe)}" ${x.nf ? 'disabled' : ''}></label>
      ${L.x.length > 1 ? `<button type="button" class="alm-lot-x" data-alm-lot-quitar="${i},${j}" aria-label="Quitar la línea ${j + 1}">Quitar</button>` : ''}
      <div class="alm-lot-no">${[['nl', 'No trae lote'], ['nf', 'No trae fecha']].map(([k, t]) => `<label><input type="checkbox" id="alm-${k}-${i}-${j}" ${D(j)} data-lot-no="${k}" ${x[k] ? 'checked' : ''}> ${t}</label>`).join('')}</div></div>`).join('')}
    <button type="button" class="alm-lot-mas" data-alm-lot-mas="${i}">＋ Añadir otro lote o fecha</button>
    <p class="alm-lot-s${s.d === 0 ? ' ok' : ''}" data-lot-suma="${i}">${esc(s.t)}</p></div>`;
}
async function guardarLotesTerminado(p) {
  if (lotGuardando) return;
  fichaErr = errorLotes(p); lotMal = !!fichaErr;
  if (fichaErr) { pintar(); irAlLote(); return; }
  lotGuardando = true; const lotes = lotesLimpios(p); pintar();
  try { await setDoc(doc(db, 'almacen_pedidos', p.id), { lotes, despues: ctx.firma() }, { merge: true }); delete lotLocal[p.id]; lotEdit = false; ctx.toast('Lotes guardados'); }
  catch (e) { console.error(e); fichaErr = msgError(e); }
  finally { lotGuardando = false; pintar(); }
}

/* ================= albarán en PDF ================= */
// p.albPdf: [{ id (Drive), nombre, por, ts }]. En «Nuevo pedido», nv.albs: se suben al crear.
const albsDe = p => p.id === NUEVO_ID ? nv.albs : p.albPdf || [];
function bloqueAlb(p) {
  const l = albsDe(p), lleno = l.length >= MAX_ALB;
  return `<div class="card veh-form alm-rec-card"><span class="veh-lb">Albarán en PDF <small style="font-weight:400">(opcional)</small></span>
    ${l.map((f, i) => `<div class="alm-pdf"><span>📄 ${esc(f.nombre)}</span><button type="button" class="veh-mini" data-alm-alb-ver="${i}">Ver</button><button type="button" class="veh-mini" data-alm-alb-quitar="${i}" ${quitarAlb === i ? 'style="color:var(--bad)"' : ''} aria-label="Quitar ${esc(f.nombre)}">${quitarAlb === i ? '¿Quitar?' : '✕'}</button></div>`).join('')}
    ${lleno ? '' : `<label class="veh-camara">${subiendo ? 'Subiendo…' : `📎 ${l.length ? 'Adjuntar otro PDF' : 'Adjuntar albarán en PDF'}`}<input type="file" accept="application/pdf,.pdf" id="alm-alb" hidden ${subiendo ? 'disabled' : ''}></label>`}
    ${albErr ? `<p class="veh-err" role="alert" style="margin:0">⚠ No se adjuntó el PDF. ${esc(albErr)}</p>` : ''}
    <p class="hint" style="margin:0">Si llegó por WhatsApp o correo, guárdalo antes en el teléfono. Máximo 8 MB.</p></div>`;
}
async function adjuntarAlb(file) {
  const p = pedRec() || peds[sel], nuevo = pant === 'nuevo'; if (!p || subiendo) return;
  albErr = !/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name) ? 'Ese archivo no es un PDF.' : file.size > MAX_PDF ? 'El PDF es demasiado grande (máx. 8 MB).'
    : !nuevo && MODO !== 'real' ? 'Modo prueba: los PDF no se suben a Drive.' : '';
  if (albErr) { pintar(); return; }
  const blob = new Blob([file], { type: 'application/pdf' }), url = URL.createObjectURL(blob), nombre = String(file.name || 'Albarán.pdf').slice(0, 120);
  if (nuevo) { const id = `local-${Date.now()}`; guardarEnCache(id, url); nv.albs.push({ id, blob, url, nombre }); pintar(); return; }
  subiendo = true; pintar();
  try {
    const [a] = await subir(p, 'Recepcion', [blob]); guardarEnCache(a.id, url);
    const f = ctx.firma(), q = peds[p.id] || p;
    await setDoc(doc(db, 'almacen_pedidos', p.id), { albPdf: [...(q.albPdf || []), { id: a.id, nombre, por: f.nombre, ts: f.ts }], ...(terminado(q) ? { despues: f } : {}) }, { merge: true });
    ctx.toast('Albarán guardado');
  } catch (e) { console.error(e); albErr = msgError(e); }
  finally { subiendo = false; pintar(); }
}
// Se quita de la ficha; el archivo sigue en Drive.
function quitarAlbaran(p, i) {
  if (quitarAlb !== i) { quitarAlb = i; pintar(); return; }
  quitarAlb = null;
  if (p.id === NUEVO_ID) { nv.albs.splice(i, 1); pintar(); return; }
  setDoc(doc(db, 'almacen_pedidos', p.id), { albPdf: albsDe(p).filter((_, j) => j !== i), ...(terminado(p) ? { despues: ctx.firma() } : {}) }, { merge: true })
    .catch(e => { console.error(e); fichaErr = msgError(e); }).finally(pintar);
  pintar();
}
function clicLotes(d) {
  const p = pedRec() || (pant === 'ped' ? peds[sel] : null); if (!p) return false;
  if (d.almAlbVer) { const f = albsDe(p)[Number(d.almAlbVer)]; if (f) verPdfVisor(f.id, f.nombre); return true; }
  if (d.almAlbQuitar) { quitarAlbaran(p, Number(d.almAlbQuitar)); return true; }
  if ('almLotGuardar' in d) { guardarLotesTerminado(p); return true; }
  if ('almLotCorregir' in d) { lotEdit = true; fichaErr = ''; pintar(); return true; }
  if ('almLotCancelar' in d) { cerrarLotes(); fichaErr = ''; pintar(); return true; }
  if (d.almLotMas) {
    const i = Number(d.almLotMas), L = editarLotes(p)[i], s = sumaLotes(L, recibida(p, i), ''); L.x.push(loteVacio(s.d));
    lotMal = false; fichaErr = ''; nv.error = ''; pintar(); guardarLotes(p);
    const c = el.querySelector(`[data-lot-i="${i}"][data-lot-j="${L.x.length - 1}"][data-lot-k="lote"]`); if (c) c.focus(); return true;
  }
  if (d.almLotQuitar) { const [i, j] = d.almLotQuitar.split(',').map(Number); editarLotes(p)[i].x.splice(j, 1); fichaErr = ''; nv.error = ''; pintar(); guardarLotes(p); return true; }
  return false;
}
function escribirLote(t) {
  const d = t.dataset, p = pedRec() || peds[sel]; if (!p) return;
  const i = Number(d.lotI), L = editarLotes(p)[i], x = L && L.x[Number(d.lotJ)]; if (!x) return;
  x[d.lotK] = t.value; t.classList.remove('alm-mal');
  const s = sumaLotes(L, recibida(p, i), artsDe(p)[i].u), c = el && el.querySelector(`[data-lot-suma="${i}"]`);
  if (c) { c.textContent = s.t; c.classList.toggle('ok', s.d === 0); }
  guardarLotes(p);
}
function marcarNoTrae(t) {
  const d = t.dataset, p = pedRec() || peds[sel]; if (!p) return;
  const x = (editarLotes(p)[Number(d.lotI)] || { x: [] }).x[Number(d.lotJ)]; if (!x) return;
  x[d.lotNo] = t.checked; if (t.checked) x[d.lotNo === 'nl' ? 'lote' : 'fe'] = '';
  fichaErr = ''; nv.error = ''; pintar(); guardarLotes(p);
  const c = document.getElementById(t.id); if (c) c.focus({ preventScroll: true });
}

/* ================= registro de entrada (hoja «Registro de entrada mercancía») ================= */
// rec: { alb, temp, etq: 'Correcto' | 'No correcto', inc, n1, f1, n2, f2 } (f1/f2: firmas PNG en texto)
// Lo que se va escribiendo se guarda también aquí: cuando llega una actualización de la base (por ejemplo
// al guardar el checklist) el pedido se reemplaza, y sin esto se perdería lo escrito que aún no se ha guardado.
let recLocal = {};
// Pedido «de mentira» para el registro de entrada en «Nuevo pedido» (casilla «La mercancía ya llegó»): no se guarda hasta crear.
const NUEVO_ID = '__nuevo', pedNuevo = { id: NUEVO_ID };
const pedRec = () => pant === 'nuevo' ? (nv.llego ? pedNuevo : null) : pant === 'ped' ? peds[sel] : null;
const errorRec = R => { const temp = numero(R.temp);
  return !String(R.alb || '').trim() ? 'Escribe el nº de albarán.'
    : !String(R.temp || '').trim() || !Number.isFinite(temp) || temp < -40 || temp > 40 ? 'Escribe la temperatura de recepción en °C (por ejemplo 4, o 18 y luego ± para -18).'
    : !R.etq ? 'Indica el control de etiquetado y estado de la mercancía.'
    : R.etq === 'No correcto' && !String(R.inc || '').trim() ? 'Escribe la incidencia del etiquetado o estado de la mercancía.'
    : !String(R.n1 || '').trim() || !R.f1 ? `Falta el nombre y la ${FIRMAS[1].toLowerCase()}.`
    : !String(R.n2 || '').trim() || !R.f2 ? `Falta el nombre y la ${FIRMAS[2].toLowerCase()}.` : ''; };
const recLimpio = R => ({ alb: String(R.alb).trim(), temp: numero(R.temp), etq: R.etq, inc: String(R.inc || '').trim(), n1: String(R.n1).trim(), f1: R.f1, n2: String(R.n2).trim(), f2: R.f2, fv: 1 });
function recDe(p) {
  if (!recLocal[p.id]) recLocal[p.id] = { alb: '', temp: '', etq: '', inc: '', n1: '', f1: null, n2: ctx.firma().nombre || '', f2: null, ...(p.rec || {}) };
  p.rec = recLocal[p.id];
  return p.rec;
}
function guardarRec(p, ya) {
  if (p.id === NUEVO_ID) return;   // en «Nuevo pedido» se guarda todo junto al crear
  clearTimeout(guardarRT);
  const rec = { ...p.rec };
  guardarRT = setTimeout(() => setDoc(doc(db, 'almacen_pedidos', p.id), { rec }, { merge: true }).catch(e => { console.error(e); fichaErr = msgError(e); pintar(); }), ya ? 0 : 500);
}
// Las entradas validadas antes del 03/12/2026 llevan las firmas de Freiremar y Viña: se siguen viendo así.
const nomFirma = (R, n) => R && R.fv ? FIRMAS[n] : n === 1 ? 'Freiremar' : 'Viña';
const fmtTemp = t => `${String(t).replace('.', ',')} °C`;
function cardDatosRec(p) {
  const t = terminado(p), R = t ? (p.rec || {}) : recDe(p);
  if (t && !p.rec) return '';
  return `<div class="card veh-form alm-rec-card"><span class="veh-sec">Datos de la entrada</span>
    <div class="veh-dos"><label><span class="veh-lb">Nº de albarán ${t ? '' : req('Obligatorio')}</span><input class="field" data-alm-rec-k="alb" value="${esc(R.alb || '')}" maxlength="40" autocomplete="off" placeholder="Ej. 26003254" ${t ? 'disabled' : ''}></label>
      <label><span class="veh-lb">Temperatura (°C) ${t ? '' : req('Obligatorio')}</span>${t ? `<input class="field" value="${esc(String(R.temp ?? '').replace('.', ','))}" disabled>`
        : `<span class="alm-temp"><button type="button" class="alm-pm${String(R.temp ?? '').trim().startsWith('-') ? ' neg' : ''}" data-alm-signo aria-label="Cambiar signo (negativo para congelado)">±</button><input class="field" id="alm-temp" data-alm-rec-k="temp" value="${esc(String(R.temp ?? '').replace('.', ','))}" inputmode="decimal" maxlength="6" placeholder="Ej. 4"></span>`}</label></div>
    ${t ? '' : '<p class="hint" style="margin:0">Bajo cero (congelado): escribe el número y toca <b>±</b>, por ejemplo 18 → -18.</p>'}
  </div>`;
}
function cardControlRec(p) {
  const t = terminado(p);
  if (t && !p.rec) return '';
  const R = t ? p.rec : recDe(p);
  const firma = (n, quien) => t
    ? `<figure><img src="${esc(R['f' + n] || '')}" alt="Firma ${quien}"><figcaption>${quien}: ${esc(R['n' + n] || '')}</figcaption></figure>`
    : `<label><span class="veh-lb">${quien} · nombre ${req('Obligatorio')}</span><input class="field" data-alm-rec-k="n${n}" value="${esc(R['n' + n] || '')}" maxlength="60" autocomplete="off" placeholder="Nombre de quien ${n === 1 ? 'recibe' : 'revisa'}"></label>
       <span class="veh-lb">${quien} ${req('Obligatorio')}</span>
       <div class="veh-pad"><canvas id="alm-firma-${n}"></canvas><span id="alm-firma-ph-${n}">Firma aquí con el dedo</span></div>
       <button type="button" class="veh-atras" data-alm-firma-borrar="${n}">Borrar firma</button>`;
  return `<div class="card veh-form alm-rec-card"><span class="veh-sec">Control y firmas</span>
    <span class="veh-lb">Control de etiquetado y estado de la mercancía ${t ? '' : req('Obligatorio')}</span>
    <div class="veh-seg${R.etq ? ' elegido' : ''}">${[['Correcto', 'bien'], ['No correcto', 'mal']].map(([v, tono]) => `<button type="button" class="${R.etq === v ? 'on ' + tono : ''}" aria-pressed="${R.etq === v}" data-alm-etq="${v}" ${t ? 'disabled' : ''}>${R.etq === v ? '✓ ' : ''}${v}</button>`).join('')}</div>
    <label><span class="veh-lb">Incidencias ${!t && R.etq === 'No correcto' ? req('Obligatorio') : t ? '' : '(opcional)'}</span><textarea class="field veh-nota" data-alm-rec-k="inc" rows="2" maxlength="400" placeholder="Ej. 2 cajas con el etiquetado roto" ${t ? 'disabled' : ''}>${esc(R.inc || '')}</textarea></label>
    ${t ? `<div class="veh-firmas">${firma(1, nomFirma(R, 1))}${firma(2, nomFirma(R, 2))}</div>` : `${firma(1, FIRMAS[1])}${firma(2, FIRMAS[2])}`}
  </div>`;
}
// Firma con el dedo: se monta cada vez que se pinta la ficha y redibuja la firma ya hecha.
function montarFirmasRec() {
  const p = pedRec(); if (!p || terminado(p)) return;
  const R = recDe(p);
  [1, 2].forEach(n => {
    const cv = document.getElementById('alm-firma-' + n); if (!cv) return;
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, x = cv.getContext('2d'), ph = document.getElementById('alm-firma-ph-' + n);
    cv.width = Math.max(1, r.width * dpr); cv.height = Math.max(1, r.height * dpr);
    x.setTransform(dpr, 0, 0, dpr, 0, 0); x.lineWidth = 2.6; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = '#000';
    if (R['f' + n]) {
      ph.hidden = true; const im = new Image();
      im.onload = () => { const k = Math.min(r.width * .9 / im.width, r.height * .9 / im.height, 1), w = im.width * k, h = im.height * k; x.drawImage(im, (r.width - w) / 2, (r.height - h) / 2, w, h); };
      im.src = R['f' + n];
    }
    let dib = false, hay = false;
    const pt = e => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    cv.addEventListener('pointerdown', e => { e.preventDefault(); dib = true; try { cv.setPointerCapture(e.pointerId); } catch (z) { /* */ } const [a, b] = pt(e); x.beginPath(); x.moveTo(a, b); ph.hidden = true; });
    cv.addEventListener('pointermove', e => { if (!dib) return; const [a, b] = pt(e); x.lineTo(a, b); x.stroke(); hay = true; });
    const fin = () => { if (!dib) return; dib = false; if (hay) { const q = pedRec(); if (!q || terminado(q)) return; recDe(q)['f' + n] = recortarFirma(cv); fichaErr = ''; nv.error = ''; guardarRec(q, true); } };
    cv.addEventListener('pointerup', fin); cv.addEventListener('pointercancel', fin);
  });
}
function recortarFirma(cv) {
  const c2 = cv.getContext('2d'), w = cv.width, h = cv.height, px = c2.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (px[(y * w + x) * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 <= x0 || y1 <= y0) { x0 = 0; y0 = 0; x1 = w; y1 = h; }
  const m = 6; x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
  const cw = Math.min(w, x1 + m) - x0, ch = Math.min(h, y1 + m) - y0, k = Math.min(1, 500 / cw);
  const c = document.createElement('canvas'); c.width = Math.round(cw * k); c.height = Math.max(1, Math.round(ch * k));
  c.getContext('2d').drawImage(cv, x0, y0, cw, ch, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}
// Entradas validadas, de la más antigua a la más reciente (como se van escribiendo en la hoja).
const fechaEnt = p => (p.validado && p.validado.ts) ? new Date(p.validado.ts).toLocaleDateString('en-CA', { timeZone: ZONA }) : (p.fecha || '');
const entradasReg = () => Object.values(peds).filter(terminado).sort((a, b) => String(a.validado && a.validado.ts || '').localeCompare(String(b.validado && b.validado.ts || '')));
const filtradasReg = () => entradasReg().filter(p => (!regMes || fechaEnt(p).slice(0, 7) === regMes) && (!regProv || p.prov === regProv));
// Filtro de proveedor del Registro: buscador predictivo (11/12/2026, regla de Don Antonio: desplegable solo con 2-3
// opciones). Busca por palabras, sin tildes, entre los proveedores que tienen entradas; lo elegido queda con «Quitar».
const sinT = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const resaltarB = (txt, ps) => {
  const t = String(txt), n = sinT(t), on = new Array(t.length).fill(false);
  if (n.length === t.length) ps.forEach(q => { let i = n.indexOf(q); while (q && i > -1) { for (let k = i; k < i + q.length; k++) on[k] = true; i = n.indexOf(q, i + 1); } });
  let o = '', d = false;
  [...t].forEach((ch, i) => { if (on[i] !== d) { o += on[i] ? '<mark>' : '</mark>'; d = on[i]; } o += esc(ch); });
  return o + (d ? '</mark>' : '');
};
function sugerirRegProv(inp) {
  const box = el && el.querySelector('#alm-reg-sug'); if (!box) return;
  const ps = sinT(inp.value).split(/\s+/).filter(Boolean);
  if (!ps.length) { box.hidden = true; box.innerHTML = ''; inp.setAttribute('aria-expanded', 'false'); return; }
  const todos = [...new Set(entradasReg().map(p => p.prov))];
  const res = todos.filter(v => ps.every(q => sinT(v).includes(q))).sort((a, b) => (sinT(b).startsWith(ps[0]) - sinT(a).startsWith(ps[0])) || a.localeCompare(b, 'es'));
  const n = entradasReg().reduce((m, p) => { m[p.prov] = (m[p.prov] || 0) + 1; return m; }, {});
  box.innerHTML = res.length ? res.slice(0, 8).map((v, i) => `<button type="button" role="option" data-alm-regprov="${esc(v)}" aria-selected="${i === 0}"><span class="t">${resaltarB(v, ps)}</span><span class="s">${n[v]} entrada${n[v] === 1 ? '' : 's'}</span></button>`).join('')
    + (res.length > 8 ? `<span class="mas">Hay ${res.length - 8} más: sigue escribiendo para afinar</span>` : '')
    : '<span class="mas">Ningún proveedor con entradas coincide</span>';
  box.hidden = false; inp.setAttribute('aria-expanded', 'true');
}
function elegirRegProv(v) { regProv = v; pintar(); }
const fCorta = f => { const [y, m, d] = String(f).split('-'); return d ? `${d}.${m}.${y.slice(2)}` : f; };
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombreMes = ym => { const [y, m] = ym.split('-'); return `${MESES[Number(m) - 1]} ${y}`; };
function pReg() {
  const todas = entradasReg(), lista = filtradasReg();
  const meses = [...new Set(todas.map(p => fechaEnt(p).slice(0, 7)).filter(Boolean))].sort().reverse();
  return `${atras('menu', 'Almacén')}<h2 class="veh-tit">Registro de entradas</h2>
    <p class="veh-sub">Una fila por cada entrada validada · como la hoja «Registro de entrada mercancía ${esc(NOMBRE_REGISTRO.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()))}»</p>
    <div class="veh-dos"><select class="field" id="alm-reg-mes" aria-label="Mes"><option value="">Todos los meses</option>${meses.map(m => `<option value="${m}" ${m === regMes ? 'selected' : ''}>${esc(nombreMes(m))}</option>`).join('')}</select>
      ${regProv ? `<div class="bus"><div class="elegido"><span>${esc(regProv)}<small>Proveedor</small></span><button type="button" data-alm-regprov-x>Quitar</button></div></div>`
        : `<div class="bus"><input class="field" type="search" id="alm-reg-provq" placeholder="Todos los proveedores · buscar…" autocomplete="off" autocapitalize="off" spellcheck="false" role="combobox" aria-expanded="false" aria-label="Buscar proveedor"><div class="sug" id="alm-reg-sug" role="listbox" hidden></div></div>`}</div>
    <button type="button" class="btn veh-verde alm-ancho" data-alm-reg-imp ${lista.length ? '' : 'disabled'}>🖨️ Imprimir / Guardar PDF (${lista.length})</button>
    ${lista.length ? `<div class="card alm-reg-lista">${lista.slice().reverse().map(p => { const R = p.rec || {}; return `<button type="button" class="alm-ped" data-alm-ped="${esc(p.id)}"><span><b>${esc(fCorta(fechaEnt(p)))} · ${esc(p.prov)}</b><small>Albarán ${esc(R.alb || '—')} · ${R.temp != null && R.temp !== '' ? esc(fmtTemp(R.temp)) : 'sin temperatura'}</small></span>${R.etq === 'No correcto' ? '<span class="alm-est ab" style="background:var(--bad-bg);color:var(--bad)">Incidencia</span>' : R.etq ? '<span class="alm-est te">Correcto</span>' : '<span class="alm-est">Sin datos</span>'}<span class="car">›</span></button>`; }).join('')}</div>`
      : '<div class="empty"><p>No hay entradas validadas en este periodo.</p></div>'}`;
}
function imprimirRegistro() {
  const lista = filtradasReg();
  const inc = [];
  lista.forEach(p => { const R = p.rec || {}; const t = [R.inc, ...(p.check || []).map((c, i) => c && c.inc ? `${(p.arts[i] || {}).d}: ${c.inc}` : '')].filter(Boolean); if (t.length) inc.push(`${fCorta(fechaEnt(p))} · ${p.prov} · ${R.alb || p.num}: ${t.join('; ')}`); });
  const vac = Math.max(0, 16 - lista.length);
  const periodo = [regMes ? nombreMes(regMes) : '', regProv].filter(Boolean).join(' · ');
  const html = `<style>#veh-print .reg-t{width:100%;border-collapse:collapse;table-layout:fixed;font:9pt/1.25 Arial,Helvetica,sans-serif;color:#000}#veh-print .reg-t td,#veh-print .reg-t th{width:auto;font-family:Arial,Helvetica,sans-serif;text-transform:none;letter-spacing:0;overflow-wrap:break-word;word-break:normal;hyphens:auto;background:none;color:#000;font-size:9pt;font-weight:normal;border:1px solid #000;padding:3px 4px;vertical-align:middle}
    #veh-print .reg-t th{font-size:7pt;text-align:center;font-weight:bold;hyphens:none}#veh-print .reg-t .c{text-align:center}#veh-print .reg-t img{display:block;margin:auto;height:24px;max-width:100%;object-fit:contain;border:0;width:auto}
    #veh-print .reg-t .v td{height:24px}#veh-print .reg-cab{width:100%;border-collapse:collapse;font:bold 9pt Arial,Helvetica,sans-serif;color:#000}#veh-print .reg-cab td{width:auto;font-family:Arial,Helvetica,sans-serif;text-transform:none;letter-spacing:0;color:#000;font-weight:bold;border:1px solid #000;padding:6px}
    #veh-print .reg-inc{border:1px solid #000;border-top:0;padding:5px 6px;min-height:40px;font:9pt Arial,Helvetica,sans-serif;color:#000}</style>
    <table class="reg-cab"><tr><td style="width:30%">DISTRIBUCIONES ANTONIO VIÑA MEDINA</td><td><div style="font-size:13pt;text-align:center">REGISTRO DE ENTRADA MERCANCÍA ${esc(NOMBRE_REGISTRO)}</div><div style="font-weight:normal;margin-top:3px">Frecuencia: Cada entrada${periodo ? ' · ' + esc(periodo) : ''}</div></td></tr></table>
    <table class="reg-t"><colgroup><col style="width:11%"><col style="width:18%"><col style="width:14%"><col style="width:11%"><col style="width:16%"><col style="width:14%"><col style="width:16%"></colgroup><tr><th>FECHA</th><th>PROVEEDOR</th><th>ALBARÁN</th><th>TEMPERATURA RECEPCIÓN</th><th>FIRMA ALMACÉN (RECIBE)</th><th>CONTROL ETIQUETADO Y ESTADO MERCANCÍA</th><th>FIRMA ALMACÉN (REVISA)</th></tr>
    ${lista.map(p => { const R = p.rec || {}; return `<tr><td>${esc(fCorta(fechaEnt(p)))}</td><td>${esc(p.prov)}</td><td>${esc(R.alb || '')}</td><td class="c">${R.temp != null && R.temp !== '' ? esc(String(R.temp).replace('.', ',')) + '°' : ''}</td>
      <td>${R.f1 ? `<img src="${esc(R.f1)}" alt="">` : ''}</td><td class="c">${R.etq === 'No correcto' ? '✗ No correcto' : R.etq ? '✓ Correcto' : ''}</td><td>${R.f2 ? `<img src="${esc(R.f2)}" alt="">` : ''}</td></tr>`; }).join('')}
    ${Array.from({ length: vac }, () => '<tr class="v"><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>').join('')}</table>
    <div class="reg-inc"><b>INCIDENCIAS:</b> ${inc.map(esc).join('<br>')}</div>`;
  abrirHoja({ titulo: 'Registro de entradas', html });
}

/* ================= hojas (pedido e informe de entrada) ================= */
const cabHoja = (titulo, p) => `<div class="vp-cab"><div><b>Distribuciones Antonio Viña</b><span>${esc(titulo)}</span></div><div class="vp-f">${esc(fmtFecha(p.fecha))}<br>Almacén ${esc(nombreAlm(p.almacen || ALMACEN))}</div></div>`;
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
      <tr><th>Validado por</th><td>${esc(p.validado && p.validado.nombre || '—')} · ${esc(cuando(p.validado && p.validado.ts))}</td></tr>
      ${p.rec ? `<tr><th>Nº de albarán</th><td>${esc(p.rec.alb || '—')}</td></tr><tr><th>Temperatura de recepción</th><td>${p.rec.temp != null && p.rec.temp !== '' ? esc(fmtTemp(p.rec.temp)) : '—'}</td></tr>
      <tr><th>Etiquetado y estado</th><td style="color:${p.rec.etq === 'No correcto' ? '#b3261e' : '#1e7b4f'}">${esc(p.rec.etq || '—')}</td></tr>${p.rec.inc ? `<tr><th>Incidencias</th><td>${esc(p.rec.inc)}</td></tr>` : ''}` : ''}</table>
    <h2>Checklist realizado</h2>
    <table class="vp-check"><tr><th>Artículo</th><td><b>Pedida</b></td><td><b>Recibida</b></td><td><b>Estado</b></td></tr>
      ${(p.arts || []).map((a, i) => { const c = ch[i] || {}; const mal = c.e === 'No correcto';
        return `<tr><th>${esc(a.d)}</th><td>${fmtQ(a.q)} ${esc(a.u)}</td><td>${fmtQ(c.r ?? a.q)}</td><td style="color:${mal ? '#b3261e' : '#1e7b4f'}">${esc(c.e || '—')}${mal && c.inc ? ' · ' + esc(c.inc) : ''}</td></tr>`; }).join('')}</table>
    ${(p.lotes || []).some(L => L && (L.x || []).length) ? `<h2>Lotes y caducidad</h2><table class="vp-check"><tr><th>Artículo</th><td><b>Lote</b></td><td><b>Caducidad</b></td><td><b>Cantidad</b></td></tr>
      ${(p.arts || []).map((a, i) => (((p.lotes[i] || {}).x) || []).map((x, j) => `<tr><th>${j ? '' : esc(a.d)}</th><td>${x.nl ? 'Sin lote' : esc(x.lote)}</td><td>${x.nf ? 'Sin fecha' : esc(fmtFecha(x.fe))}</td><td>${fmtQ(x.q)} ${esc(a.u)}</td></tr>`).join('')).join('')}</table>` : ''}
    ${(p.albPdf || []).length ? `<p>Albarán en PDF (se abre desde la app): ${p.albPdf.map(f => esc(f.nombre)).join(', ')}</p>` : ''}
    ${p.despues ? `<p>${esc(txtDespues(p))}</p>` : ''}
    ${docs.length ? `<h2>Documentos e imágenes</h2><div class="vp-fotos">${docs.map(([t], i) => urls[i] ? `<figure><img src="${urls[i]}" alt=""><figcaption>${esc(t)}</figcaption></figure>` : `<figure class="vp-sin"><figcaption>${esc(t)} (no se pudo cargar)</figcaption></figure>`).join('')}</div>` : ''}
    ${p.pdf && p.pdf.mime === 'application/pdf' ? '<p>Se adjuntó el PDF del pedido original (se abre desde «Ver PDF» en la app).</p>' : ''}
    ${p.rec && (p.rec.f1 || p.rec.f2) ? `<div class="vp-firmas vp-firmas-img">${[[p.rec.f1, `${nomFirma(p.rec, 1)}: ${p.rec.n1 || ''}`], [p.rec.f2, `${nomFirma(p.rec, 2)}: ${p.rec.n2 || ''}`]].map(([img, t]) => `<div>${img ? `<img src="${esc(img)}" alt="">` : ''}<span>${esc(t)}</span></div>`).join('')}</div>` : ''}
    <p class="vp-pie">Pedido creado por ${esc(p.alta && p.alta.nombre || '')} · ${esc(cuando(p.alta && p.alta.ts))}</p>`;
}
function abrirInforme(p) { abrirHoja({ titulo: 'Informe de entrada', html: htmlInforme(p) }); }
function verPdf(p) {
  if (!p.pdf) { abrirHoja({ titulo: `Pedido ${p.num}`, html: hojaPedido(p) }); return; }
  if (p.pdf.mime !== 'application/pdf') { import('./visor.js?v=4').then(m => m.verFoto(p.pdf.id, `Pedido ${p.num}`)); return; }
  // PDF: se ve dentro de la app (visor con todas las páginas y «← Volver»), sin abrir otra pestaña.
  verPdfVisor(p.pdf.id, `Pedido ${p.num}`);
}

/* ================= eventos ================= */
function clic(e) {
  if (clicSal(e)) return;
  const rp = e.target.closest('[data-alm-regprov],[data-alm-regprov-x]');
  if (rp && el && el.contains(rp)) { elegirRegProv('almRegprovX' in rp.dataset ? '' : rp.dataset.almRegprov); return; }
  const sg = el && el.querySelector('#alm-reg-sug'); if (sg && !sg.hidden && !sg.parentElement.contains(e.target)) sg.hidden = true;
  const t = e.target.closest('[data-alm-ir],[data-alm-prov],[data-alm-ped],[data-alm-modo],[data-alm-revisar],[data-alm-add-art],[data-alm-quitar-art],[data-alm-quitar-pdf],[data-alm-crear],[data-alm-est],[data-alm-validar],[data-alm-informe],[data-alm-verpdf],[data-alm-borrar],[data-alm-etq],[data-alm-firma-borrar],[data-alm-reg-imp],[data-alm-signo],[data-alm-lot-mas],[data-alm-lot-quitar],[data-alm-lot-guardar],[data-alm-lot-corregir],[data-alm-lot-cancelar],[data-alm-alb-ver],[data-alm-alb-quitar]');
  if (!t || !el || !el.contains(t)) return;
  const d = t.dataset, p = peds[sel];
  if (!d.almAlbQuitar) quitarAlb = null;
  if (d.almIr || d.almPed) cerrarLotes();
  if (clicLotes(d)) return;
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
  if ('almRegImp' in d) { imprimirRegistro(); return; }
  const pr = pedRec();
  if (pr && !terminado(pr) && (d.almEtq || d.almFirmaBorrar || 'almSigno' in d)) {
    const R = recDe(pr); fichaErr = ''; nv.error = '';
    if (d.almEtq) R.etq = d.almEtq;
    else if (d.almFirmaBorrar) R['f' + d.almFirmaBorrar] = null;
    else { const v = String(R.temp ?? '').trim(); R.temp = v.startsWith('-') ? v.slice(1) : '-' + v; }
    pintar(); guardarRec(pr, !d.almEtq);
    if ('almSigno' in d) { const i = document.getElementById('alm-temp'); if (i) { i.focus(); const n = i.value.length; try { i.setSelectionRange(n, n); } catch (z) { /* */ } } }
    return;
  }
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
  else if (id === 'alm-reg-mes') { regMes = e.target.value; pintar(); }
  else if (id === 'alm-reg-provq') sugerirRegProv(e.target);
  else if (d.lotK) escribirLote(e.target);
  else if (d.almRecK !== undefined) {
    const p = pedRec(); if (!p || terminado(p)) return; recDe(p)[d.almRecK] = e.target.value; guardarRec(p);
    if (d.almRecK === 'temp') { const b = el && el.querySelector('[data-alm-signo]'); if (b) b.classList.toggle('neg', e.target.value.trim().startsWith('-')); }
  }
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
  if (d.lotNo) { marcarNoTrae(e.target); return; }
  if (id === 'alm-alb') { const f = e.target.files && e.target.files[0]; if (f) adjuntarAlb(f); return; }
  if (id === 'alm-alm') { nv.alm = e.target.value; return; }
  if (id === 'alm-llego') { nv.llego = e.target.checked; nv.error = ''; pintar(); return; }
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
  const gs = [...new Set((ctx.productosDe(f) || []).map(p => p.g))].filter(g => g && !SIGLAS_PROPIAS.includes(g)).sort((a, b) => a.localeCompare(b, 'es'));
  return [...SIGLAS_PROPIAS, ...gs];
}
function fechasSal() {
  const fs = new Set([ctx.hoy(), ...ctx.fechas(), ...Object.values(sals).map(s => s.fecha)]);
  return [...fs].filter(Boolean).sort().reverse().slice(0, 30);
}
const opSal = g => `<option value="${esc(g)}" ${g === sG ? 'selected' : ''}>${esc(SIGLAS_PROPIAS.includes(g) ? nombreAlm(g) : g)}</option>`;
const selectores = () => `<div class="veh-dos">
    <label class="alm-lb"><span class="veh-lb">Almacén</span><select class="field" id="sal-g">${(gs => `<optgroup label="Almacenes propios">${gs.filter(g => SIGLAS_PROPIAS.includes(g)).map(opSal).join('')}</optgroup>${gs.some(g => !SIGLAS_PROPIAS.includes(g)) ? `<optgroup label="De la lista del día">${gs.filter(g => !SIGLAS_PROPIAS.includes(g)).map(opSal).join('')}</optgroup>` : ''}`)(almacenesDe(fechaSal()))}</select></label>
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
    <table><tr><th>Almacén</th><td>${esc(SIGLAS_PROPIAS.includes(s.g) ? nombreAlm(s.g) : s.g)}</td></tr><tr><th>Fecha de salida</th><td>${esc(fmtFecha(s.fecha))}</td></tr>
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
