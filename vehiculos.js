// Vehículos. Oficina ve todos los vehículos. Cada chófer elige el que lleva hoy («¿Qué vehículo llevas
// hoy?», se puede cambiar) y solo ve ese; qué lleva cada uno se guarda en config/vehiculosHoy
// ({ uid: { v, fecha, nombre } }; «Hoy no llevo vehículo» = { v: null, sin: true, fecha, nombre }) y oficina lo ve
// en la lista. Al entrar, un chófer sin vehículo hoy pasa por «¿Qué vehículo llevas hoy?» antes de la app
// (comprobarEntrada / modo «entrada»). Si elige uno que ya lleva otro chófer, se le pide confirmación y
// al otro se le quita (la próxima vez que entre se le vuelve a preguntar). Alta, carga masiva y desactivar: solo oficina.
// - Pestaña «Vehículos»: buscar y elegir vehículo → Repostaje (foto del ticket + km + nota),
//   Mantenimiento (km, documentación, foto de limpieza, incidencias con fotos) y Taller (recepción
//   en 2 pasos con firma con el dedo; luego «Registrar salida» con factura opcional y firma de quien
//   recoge; una hoja para imprimir o guardar en PDF) → historial compacto → ficha de cada registro.
//   Mientras no tiene salida, la visita al taller queda «En taller». La salida se guarda dentro del
//   mismo registro (campo «salida») y oficina la puede corregir.
// - Oficina → «Vehículos»: carga masiva pegando la lista y alta manual; los que no se usan se
//   desactivan (no se borran) para conservar su historial.
// Datos: vehiculos/{MATRICULA} y vehiculos/{MATRICULA}/registros/{id}.
// Fotos: se guardan en Drive con el mismo script de Google de los albaranes, en
// Vehículos / {matrícula} · {modelo} / Repostaje (acción «vehiculo» del script).
// Se manda también g por si el script aún no está actualizado (entonces va a la carpeta de albaranes).
import { db, auth, doc, collection, setDoc, onSnapshot, MODO } from './fb.js?v=29';
import { urlFoto, guardarEnCache } from './visor.js?v=4'; // fotos dentro de la app (visor, miniaturas y PDF)

const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwVvZly3YpUWv5W-vFE8PZT1y0Pf2zZhLpNcDmPLLlMcg0gnNpzDDE_ln-dB0tuGQA/exec';
const LADO_MAX = 1600, CALIDAD = 0.72;

let ctx = null;                 // de app.js: firma(), toast(t), hoy()
let vehs = {}, unsubV = null, errV = false;
let regs = [], unsubR = null, regDe = null;
let pant = 'lista', sel = null, q = '';
let hoyV = {}, hoyListo = false, unsubH = null, eligiendo = false, soltando = false, vehsListo = false, tomar = null, entrada = null, esperan = []; // vehículo que lleva cada chófer hoy
let rep = { foto: null, km: '', nota: '', error: '', enviando: false };
const MAX_INC = 6;
const manVacio = () => ({ km: '', doc: '', lim: null, inc: '', fotos: [], desc: '', error: '', enviando: false });
let man = manVacio();
const COMBUSTIBLES = ['Diésel', 'Gasolina', 'Híbrido', 'Eléctrico', 'GLP'];
const horaAhora = () => new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: ZONA });
// fdedo: firma con el dedo de quien entrega el vehículo (imagen PNG en texto, se guarda en el registro).
const talVacio = () => ({ paso: 1, taller: '', tel: '', km: '', comb: '', fv: '', hora: '', motivo: '', det: '', docu: '', pers: '', fdedo: null, error: '', enviando: false });
let tal = talVacio();
// Salida del taller (o su corrección): reg = id del registro de la visita.
const salVacio = () => ({ reg: null, corrige: false, fecha: '', hora: '', km: '', trabajo: '', num: '', importe: '', fac: null, recoge: '', fdedo: null, error: '', enviando: false });
let sal = salVacio();
let ficha = null;               // id del registro abierto en la ficha
let pegado = null;              // vista previa de la carga masiva
let editando = null;            // matrícula que se está editando en Oficina
let elVista = null, elAdmin = null;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '').toLowerCase();
const idDe = mat => String(mat).toUpperCase().replace(/[^A-Z0-9]/g, '');
const fmtMat = mat => { const m = String(mat).toUpperCase().replace(/[^A-Z0-9]/g, '').match(/^(\d{4})([A-Z]{3})$/); return m ? `${m[1]} ${m[2]}` : String(mat).toUpperCase().trim().replace(/\s+/g, ' '); };
const fmtKm = n => Number(n).toLocaleString('es-ES');
// Fechas y horas en hora de Canarias, como el resto de la app (aunque el móvil esté en otro país).
const ZONA = 'Atlantic/Canary';
const cuando = ts => { const d = new Date(ts); return d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', timeZone: ZONA }) + ' ' + d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: ZONA }); };
const activos = () => Object.values(vehs).filter(v => v.activo !== false).sort((a, b) => (a.modelo + a.matricula).localeCompare(b.modelo + b.matricula, 'es'));
const SESION = /auth\/(user-token-expired|invalid-user-token|user-disabled|requires-recent-login)/;

export function initVehiculos(c) {
  ctx = c;
  document.addEventListener('click', clic);
  document.addEventListener('input', escribir);
  document.addEventListener('change', cambiar);
  suscribir();
}
// Si la conexión falla (p. ej. al salir el usuario), se suelta para poder reintentar al volver a abrir.
const ofi = () => !!(ctx && ctx.esOficina && ctx.esOficina());
const miUid = () => ctx ? ctx.firma().uid : null;
const vale = x => x && x.fecha === ctx.hoy() && vehs[x.v] && vehs[x.v].activo !== false;
const miVeh = () => { const x = hoyV[miUid()]; return vale(x) ? x.v : null; };
const quienLleva = id => Object.values(hoyV).filter(x => vale(x) && x.v === id).map(x => x.nombre || '').filter(Boolean);
const otrosQueLlevan = id => Object.entries(hoyV).filter(([u, x]) => u !== miUid() && vale(x) && x.v === id).map(([u]) => u);
const sinHoy = () => { const x = hoyV[miUid()]; return !!(x && x.sin && x.fecha === ctx.hoy()); };
// Al entrar (app.js): fn(true) si el chófer tiene que elegir vehículo antes de usar la app.
export function comprobarEntrada(fn) { esperan.push(fn); suscribir(); avisar(); }
function avisar() {
  if (!esperan.length || !((hoyListo && vehsListo) || errV)) return;
  const nec = !ofi() && !errV && activos().length > 0 && !miVeh() && !sinHoy();
  esperan.splice(0).forEach(f => f(nec));
}
function suscribirHoy() {
  if (unsubH) return;
  unsubH = onSnapshot(doc(db, 'config', 'vehiculosHoy'), s => {
    const antes = hoyListo; hoyV = (s.exists() ? s.data() : null) || {}; hoyListo = true; avisar();
    // No se repinta un formulario a medio rellenar (se perdería lo que se está escribiendo).
    if (!antes || ofi() || pant === 'lista' || pant === 'veh') pintarTodo(); else if (elAdmin) pintarAdmin();
  },
    e => { console.error('vehiculosHoy', e); hoyListo = true; unsubH = null; avisar(); pintarTodo(); });
}
async function elegirVeh(id) {
  // Si otro chófer lo lleva hoy: primero se pide confirmación; al confirmar, al otro se le quita.
  const otros = otrosQueLlevan(id);
  if (otros.length && tomar !== id) { tomar = id; pintarLista(); return; }
  const f = ctx.firma(), x = { v: id, fecha: ctx.hoy(), nombre: f.nombre }, cambios = { [f.uid]: x };
  otros.forEach(u => { cambios[u] = null; });
  const fin = entrada; tomar = null;
  hoyV = { ...hoyV, ...cambios }; eligiendo = false; q = ''; sel = id; suscribirRegistros(id); pant = 'veh';
  if (fin) { entrada = null; fin(); } else { pintar(); scrollTo(0, 0); }
  try { await setDoc(doc(db, 'config', 'vehiculosHoy'), cambios, { merge: true }); ctx.toast(`🔑 Hoy llevas ${vehs[id] ? vehs[id].modelo : id}`); }
  catch (e) { errGuardar(e); }
}
// «Hoy no llevo vehículo» (solo al entrar): se recuerda hasta el día siguiente. Luego puede elegir uno en Vehículos.
async function sinVehiculo() {
  const f = ctx.firma(), x = { v: null, sin: true, fecha: ctx.hoy(), nombre: f.nombre };
  hoyV = { ...hoyV, [f.uid]: x }; tomar = null; q = '';
  const fin = entrada; entrada = null; if (fin) fin(); else pintar();
  try { await setDoc(doc(db, 'config', 'vehiculosHoy'), { [f.uid]: x }, { merge: true }); ctx.toast('Hoy sin vehículo. Si te asignan uno, elígelo en Vehículos.'); }
  catch (e) { errGuardar(e); }
}
// «Soltar»: el chófer deja el vehículo sin elegir otro (ya no sale como suyo hoy).
async function soltarVeh() {
  const f = ctx.firma(), v = vehs[miVeh()];
  hoyV = { ...hoyV, [f.uid]: null }; soltando = false; eligiendo = false; q = ''; sel = null; suscribirRegistros(null); pant = 'lista'; pintar(); scrollTo(0, 0);
  try { await setDoc(doc(db, 'config', 'vehiculosHoy'), { [f.uid]: null }, { merge: true }); ctx.toast(`Has soltado ${v ? v.modelo + ' · ' + v.matricula : 'el vehículo'}`); }
  catch (e) { errGuardar(e); }
}
function suscribir() {
  suscribirHoy();
  if (unsubV) return;
  unsubV = onSnapshot(collection(db, 'vehiculos'), s => { vehs = {}; s.forEach(x => vehs[x.id] = { ...x.data(), id: x.id }); errV = false; vehsListo = true; avisar(); pintarTodo(); },
    e => { console.error('vehiculos', e); errV = true; unsubV = null; avisar(); pintarTodo(); });
}
// Al cambiar de usuario (Salir / entrar con otro): se cortan las conexiones de la sesión anterior y se
// empieza de cero; la próxima vez que se abra Vehículos se conecta con la sesión nueva.
export function reiniciarVehiculos() {
  if (unsubV) { unsubV(); unsubV = null; }
  if (unsubR) { unsubR(); unsubR = null; }
  if (unsubH) { unsubH(); unsubH = null; }
  hoyV = {}; hoyListo = false; eligiendo = false; soltando = false; vehsListo = false; tomar = null; entrada = null; esperan = [];
  vehs = {}; regs = []; regDe = null; errV = false;
  pant = 'lista'; sel = null; q = ''; ficha = null; pegado = null; editando = null;
  limpiarRep(); limpiarMan(); limpiarTal(); limpiarSal(); cerrarHoja();
}
function suscribirRegistros(id) {
  if (regDe === id) return;
  if (unsubR) { unsubR(); unsubR = null; }
  regs = []; regDe = id;
  if (!id) return;
  unsubR = onSnapshot(collection(db, 'vehiculos', id, 'registros'), s => {
    regs = []; s.forEach(x => regs.push({ ...x.data(), id: x.id }));
    regs.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
    if (elVista && (pant === 'veh' || pant === 'hist' || pant === 'ficha')) pintar();
  }, e => { console.error('registros', e); if (unsubR) { unsubR(); unsubR = null; } regDe = null; });
}
function pintarTodo() { if (elVista) pintar(); if (elAdmin) pintarAdmin(); }

/* ================= pestaña Vehículos ================= */
// op.entrada(): modo entrada (antes de la app); se llama cuando el chófer elige vehículo o «Hoy no llevo vehículo».
export function renderVista(el, op) { elVista = el; entrada = op && op.entrada || null; if (entrada) { eligiendo = true; pant = 'lista'; } suscribir(); pintar(); }
function pintar() {
  const el = elVista; if (!el) return;
  if (errV) { el.innerHTML = '<div class="empty"><p>No se pudo leer la lista de vehículos. Revisa que estén publicadas las reglas de Firebase.</p></div>'; return; }
  // Chófer: solo su vehículo de hoy; si aún no lo eligió (o toca «Cambiar»), la lista sirve para elegirlo.
  if (!ofi()) {
    if (!hoyListo) { el.innerHTML = '<div class="empty"><p>Cargando…</p></div>'; return; }
    const m = miVeh();
    if (!m || eligiendo) pant = 'lista';
    else if (sel !== m) { sel = m; suscribirRegistros(m); if (pant === 'lista' || !['veh', 'hist'].includes(pant)) pant = 'veh'; }
    else if (pant === 'lista') pant = 'veh';
  }
  const v = sel && vehs[sel];
  if (pant !== 'lista' && !v) pant = 'lista';
  el.innerHTML = `<p class="veh-maq">Maqueta · en pruebas</p>` + (pant === 'lista' ? pLista() : pant === 'veh' ? pVeh(v) : pant === 'rep' ? pRep(v) : pant === 'man' ? pMan(v) : pant === 'tal' ? pTal(v) : pant === 'sal' ? pSal(v) : pant === 'ficha' ? pFicha(v) : pHist(v));
  if (pant === 'ficha') cargarMiniaturas();
  if (pant === 'tal' && tal.paso === 2) montarFirma(tal);
  if (pant === 'sal') montarFirma(sal);
  if (pant === 'lista') pintarLista();
}
const atras = (a, t) => `<button type="button" class="veh-atras" data-veh-ir="${a}">‹ ${esc(t)}</button>`;
const cab = v => `<h2 class="veh-tit">${esc(v.modelo)}</h2><p class="veh-sub">${esc(v.matricula)}</p>`;

function pLista() {
  if (!ofi()) return `<h2 class="veh-tit">¿Qué vehículo llevas hoy?</h2><p class="veh-sub">${entrada ? 'Elígelo antes de entrar. Se puede cambiar después en Vehículos.' : miVeh() ? 'Se elige una vez al día y se puede cambiar después.' : sinHoy() ? 'Hoy marcaste que no llevas vehículo. Si te asignan uno, elígelo aquí.' : 'Ahora mismo no llevas ningún vehículo. Elige uno para registrar repostajes, taller o mantenimiento.'}</p>
    ${eligiendo && miVeh() && !entrada ? `<button type="button" class="veh-atras" data-veh-no-cambiar>‹ Seguir con ${esc(vehs[miVeh()].modelo)} · ${esc(vehs[miVeh()].matricula)}</button>` : ''}
    <div class="veh-q"><input class="field" id="veh-q" type="text" enterkeyhint="search" placeholder="Buscar por modelo o matrícula" autocomplete="off" value="${esc(q)}" aria-label="Buscar vehículo">
    <button type="button" class="veh-q-x" data-veh-borrar aria-label="Borrar búsqueda" ${q ? '' : 'hidden'}>✕</button></div>
    <div id="veh-lista" class="veh-lista"></div>
    ${entrada ? '<button type="button" class="veh-fila veh-sinveh" data-veh-sin>Hoy no llevo vehículo</button>' : ''}`;
  return `<div class="veh-cab"><h2 class="veh-tit">Vehículos</h2><span class="small" id="veh-n"></span></div>
    <div class="veh-q"><input class="field" id="veh-q" type="text" enterkeyhint="search" placeholder="Buscar por modelo o matrícula" autocomplete="off" value="${esc(q)}" aria-label="Buscar vehículo">
    <button type="button" class="veh-q-x" data-veh-borrar aria-label="Borrar búsqueda" ${q ? '' : 'hidden'}>✕</button></div>
    <div id="veh-lista" class="veh-lista"></div>`;
}
function pintarLista() {
  const box = document.getElementById('veh-lista'); if (!box) return;
  const t = norm(q), todos = activos(), r = todos.filter(v => !t || norm(v.modelo + v.matricula).includes(t));
  const n = document.getElementById('veh-n'); if (n) n.textContent = t ? `${r.length} de ${todos.length}` : `${todos.length} vehículo${todos.length === 1 ? '' : 's'}`;
  const x = document.querySelector('[data-veh-borrar]'); if (x) x.hidden = !q;
  if (!todos.length) { box.innerHTML = '<div class="empty"><p>Todavía no hay vehículos. Añádelos en Oficina → Vehículos.</p></div>'; return; }
  box.innerHTML = r.length ? r.map(v => { const qn = quienLleva(v.id), conf = !ofi() && tomar === v.id;
    return `<button type="button" class="veh-fila" ${ofi() ? 'data-veh-sel' : 'data-veh-elegir'}="${esc(v.id)}"><span><b>${esc(v.modelo)} · ${esc(v.matricula)}</b>${qn.length ? `<small class="veh-lleva">🔑 Hoy: ${esc(qn.join(', '))}</small>` : ''}</span><span class="car">›</span></button>`
      + (conf ? `<div class="veh-tomar" role="alert"><p>Este vehículo lo lleva hoy <b>${esc(qn.join(', '))}</b>. ¿Te lo quedas tú? Si dices que sí, a ${esc(qn.join(', '))} se le quita.</p>
        <div class="veh-dos"><button type="button" class="btn" data-veh-elegir="${esc(v.id)}">Sí, me lo quedo</button><button type="button" class="btn ghost" data-veh-no-tomar>Cancelar</button></div></div>` : ''); }).join('')
    : `<div class="empty"><p>No hay ningún vehículo con «${esc(q)}».</p></div>`;
}
function pVeh(v) {
  const n = regs.length, abierta = enTaller();
  return `${ofi() ? `${atras('lista', 'Vehículos')}${cab(v)}`
    : `<div class="veh-llave"><span class="veh-ico">🔑</span><span><small>Hoy llevas</small><b>${esc(v.modelo)} · ${esc(v.matricula)}</b></span><span class="veh-llave-b"><button type="button" class="btn ghost sm" data-veh-cambiar>Cambiar</button><button type="button" class="btn ghost sm veh-soltar${soltando ? ' seguro' : ''}" data-veh-soltar>${soltando ? '¿Seguro? Toca otra vez' : 'Soltar'}</button></span></div>`}
    ${abierta ? `<button type="button" class="veh-entaller" data-veh-ficha="${esc(abierta.id)}">🔧 En taller desde el ${esc(fmtFecha(abierta.fechaVisita || abierta.fecha))} · ${diasTxt(abierta)}<small>${esc(abierta.taller || '')} · ${esc(abierta.motivo || '')} · toca para registrar la salida</small></button>` : ''}
    <div class="veh-acc">
      <button type="button" class="veh-big rep" data-veh-ir="rep"><span class="veh-ico">⛽</span>Repostaje</button>
      <button type="button" class="veh-big tal" data-veh-ir="tal"><span class="veh-ico">🔧</span>Taller</button>
      <button type="button" class="veh-big man" data-veh-ir="man"><span class="veh-ico">⚙️</span>Mantenimiento</button>
    </div>
    <button type="button" class="veh-hist-b" data-veh-ir="hist"><span class="veh-ico">🕘</span><span><b>Ver historial</b><small>${n ? `${n} registro${n === 1 ? '' : 's'} · último: ${esc(titulo(regs[0]))} · ${esc(cuando(regs[0].ts))}` : 'Todavía no hay registros'}</small></span><span class="car">›</span></button>`;
}
function pRep(v) {
  const ult = ultimoKm();
  const f = rep.foto;
  return `${atras('veh', v.modelo)}<h2 class="veh-tit">Repostaje</h2><p class="veh-sub">${esc(v.modelo)} · ${esc(v.matricula)}</p>
    <div class="card veh-form">
      ${f ? `<figure class="veh-foto"><img src="${f.url}" alt="Foto del ticket"><button type="button" data-veh-quitar aria-label="Quitar foto">✕</button></figure>`
          : `<label class="veh-camara">📷 Foto del ticket<input type="file" accept="image/*" capture="environment" id="veh-foto" hidden></label>`}
      <label>Kilometraje<input class="field" id="veh-km" type="number" inputmode="numeric" min="0" step="1" value="${esc(rep.km)}" placeholder="Ej. 184320"></label>
      ${ult ? `<p class="hint" style="margin:0">Último registrado: ${fmtKm(ult.km)} km (${esc(cuando(ult.ts))}).</p>` : ''}
      <label>Nota (opcional)<textarea class="field veh-nota" id="veh-nota" rows="2" maxlength="300">${esc(rep.nota)}</textarea></label>
      ${MODO !== 'real' ? '<p class="hint" style="margin:0">Modo prueba: la foto no se sube a Drive; solo se guarda el registro.</p>' : ''}
      <p class="veh-err" ${rep.error ? '' : 'hidden'}>${esc(rep.error)}</p>
      <button type="button" class="btn" data-veh-guardar ${rep.enviando ? 'disabled' : ''}>${rep.enviando ? 'Guardando…' : 'Guardar repostaje'}</button>
    </div>`;
}
// Último kilometraje conocido (también el de la salida del taller, que suele ser el más alto).
const ultimoKm = () => {
  let u = null;
  regs.forEach(r => [r.km && { km: r.km, ts: r.ts }, r.salida && r.salida.km && { km: r.salida.km, ts: r.salida.ts }].forEach(x => { if (x && (!u || String(x.ts) > String(u.ts))) u = x; }));
  return u;
};
// Visita al taller sin salida registrada (la más reciente).
const enTaller = () => regs.find(r => r.tipo === 'taller' && !r.salida);
const diasTxt = r => { const a = new Date(String(r.fechaVisita || r.fecha) + 'T12:00'), b = new Date(ctx.hoy() + 'T12:00'), n = Math.max(0, Math.round((b - a) / 864e5)); return n === 0 ? 'hoy' : n === 1 ? '1 día' : `${n} días`; };
const hintKm = () => { const u = ultimoKm(); return u ? `<p class="hint" style="margin:0">Último registrado: ${fmtKm(u.km)} km (${esc(cuando(u.ts))}).</p>` : ''; };
const req = t => `<span class="veh-req">${t}</span>`;
// Botones de elegir (OK/Falta, No/Sí): el elegido se rellena (verde si es bueno, rojo si es malo) y lleva ✓;
// el otro queda apagado. aria-pressed para lectores de pantalla.
const seg = (campo, actual, ops, grupo = 'man') => `<div class="veh-seg${actual ? ' elegido' : ''}" role="group">${ops.map(([v, tono]) => {
  const on = actual === v;
  return `<button type="button" class="${on ? 'on ' + tono : ''}" aria-pressed="${on}" data-veh-man="${campo}" data-g="${grupo}" data-v="${v}">${on ? '✓ ' : ''}${v}</button>`;
}).join('')}</div>`;
function pMan(v) {
  const M = man, si = M.inc === 'Sí';
  return `${atras('veh', v.modelo)}<h2 class="veh-tit">Mantenimiento</h2><p class="veh-sub">${esc(v.modelo)} · ${esc(v.matricula)}</p>
    <div class="card veh-form">
      <label><span class="veh-lb">Kilometraje ${req('Obligatorio')}</span><input class="field" id="veh-man-km" type="number" inputmode="numeric" min="0" step="1" value="${esc(M.km)}" placeholder="Ej. 184950"></label>
      ${hintKm()}
      <div class="veh-sep"></div>
      <span class="veh-lb">Documentación del vehículo ${req('Obligatorio')}</span>
      ${seg('doc', M.doc, [['OK', 'bien'], ['Falta', 'mal']])}
      <div class="veh-sep"></div>
      <span class="veh-lb">Limpieza ${req('Foto obligatoria')}</span>
      ${M.lim ? `<figure class="veh-foto"><img src="${M.lim.url}" alt="Foto de limpieza"><button type="button" data-veh-man-quitar="lim" aria-label="Quitar foto">✕</button></figure>`
        : `<label class="veh-camara">📷 Foto de limpieza<input type="file" accept="image/*" capture="environment" id="veh-man-lim" hidden></label>`}
      <div class="veh-sep"></div>
      <span class="veh-lb">¿Hay incidencias?</span>
      ${seg('inc', M.inc, [['No', 'bien'], ['Sí', 'mal']])}
      ${si ? `<span class="veh-lb">Fotos de las incidencias ${req('Al menos 1')}</span>
        <div class="veh-miniaturas">${M.fotos.map((f, i) => `<figure><img src="${f.url}" alt="Incidencia ${i + 1}"><button type="button" data-veh-man-quitar="${i}" aria-label="Quitar foto ${i + 1}">✕</button></figure>`).join('')}
        ${M.fotos.length < MAX_INC ? `<label class="veh-mas" aria-label="Añadir foto">＋<input type="file" accept="image/*" capture="environment" id="veh-man-inc" hidden></label>` : ''}</div>
        <p class="hint" style="margin:0">Hasta ${MAX_INC} fotos, una por cada daño (golpe, luz rota…).</p>
        <label><span class="veh-lb">Descripción de la incidencia ${req('Obligatorio')}</span><textarea class="field veh-nota" id="veh-man-desc" rows="3" maxlength="500">${esc(M.desc)}</textarea></label>` : ''}
      ${MODO !== 'real' ? '<p class="hint" style="margin:0">Modo prueba: las fotos no se suben a Drive; solo se guarda el registro.</p>' : ''}
      <p class="veh-err" ${M.error ? '' : 'hidden'}>${esc(M.error)}</p>
      <button type="button" class="btn" data-veh-man-guardar ${M.enviando ? 'disabled' : ''}>${M.enviando ? 'Guardando…' : 'Guardar revisión'}</button>
    </div>`;
}
const chip = (t, mal, azul) => `<span class="veh-chip ${azul ? 'azul' : mal ? 'mal' : 'ok'}">${esc(t)}</span>`;
const TIPO = { repostaje: ['⛽', 'rep', 'Repostaje'], mantenimiento: ['⚙️', 'man', 'Mantenimiento'], taller: ['🔧', 'tal', 'Taller'] };
const kmTxt = r => r.km ? fmtKm(r.km) + ' km' : 'sin km';
const titulo = r => r.tipo === 'taller' ? `Taller · ${r.motivo || '—'}` : `${(TIPO[r.tipo] || TIPO.repostaje)[2]} · ${kmTxt(r)}`;
// Punto de aviso en el historial: rojo si hay algo que revisar, verde si todo bien; repostaje sin punto.
const aviso = r => r.tipo === 'mantenimiento' ? (r.doc !== 'OK' || r.incidencias ? 'mal' : 'ok') : r.tipo === 'taller' ? (r.docu === 'No' ? 'mal' : 'ok') : '';
const chipsDe = r => r.tipo === 'mantenimiento'
  ? [chip('Documentación ' + (r.doc || '—'), r.doc !== 'OK'), r.incidencias ? chip((n => n ? `${n} incidencia${n === 1 ? '' : 's'}` : 'Con incidencias')((r.fotos || []).filter(f => f.rol === 'incidencia').length), true) : chip('Sin incidencias', false)]
  : r.tipo === 'taller' ? [r.taller ? chip(r.taller, false, true) : '', chip('Documentación ' + (r.docu === 'No' ? 'no' : 'sí'), r.docu === 'No'),
    r.salida ? chip(`✓ Salió el ${fmtFecha(r.salida.fecha)}${r.salida.importe ? ' · ' + r.salida.importe + ' €' : ''}`, false) : `<span class="veh-chip tal">🔧 En taller · ${diasTxt(r)}</span>`] : [];
const ROL = { limpieza: 'Limpieza', incidencia: 'Incidencia', albaran: 'Albarán / factura', firma: 'Firma de entrega', factura: 'Factura de salida' };
const fotosCon = (r, v) => { let n = 0; return [...(r.fotos || []), ...((r.salida && r.salida.fotos) || [])].map(f => { const base = f.rol ? ROL[f.rol] || f.rol : 'Ticket'; const txt = f.rol === 'incidencia' ? `${base} ${++n}` : base; return { ...f, txt, tit: `${txt} · ${v.matricula}` }; }); };

function pHist(v) {
  const filas = regs.map(r => {
    const [ic, cl] = TIPO[r.tipo] || TIPO.repostaje, nf = fotosCon(r, v).length, av = aviso(r);
    return `<li><button type="button" class="veh-hfila" data-veh-ficha="${esc(r.id)}"><span class="veh-ico ${cl}">${ic}</span>
      <span class="veh-hfila-t"><b>${esc(titulo(r))}${av ? `<i class="veh-punto ${av}" title="${av === 'mal' ? 'Hay algo que revisar' : 'Todo bien'}"></i>` : ''}</b>
      <small>${esc(cuando(r.ts))} · ${esc(r.nombre || '')} · ${nf ? `${nf} foto${nf === 1 ? '' : 's'}` : 'sin fotos'}</small>${r.tipo === 'taller' ? `<span class="veh-chips">${r.salida ? `<span class="veh-chip ok">✓ Salió el ${esc(fmtFecha(r.salida.fecha))}</span>` : `<span class="veh-chip tal">🔧 En taller · ${diasTxt(r)}</span>`}</span>` : ''}</span><span class="car">›</span></button></li>`;
  }).join('');
  return `${atras('veh', v.modelo)}<h2 class="veh-tit">Historial</h2><p class="veh-sub">${esc(v.modelo)} · ${esc(v.matricula)}${regs.length ? ` · ${regs.length} registro${regs.length === 1 ? '' : 's'}` : ''}</p>
    ${filas ? `<ul class="card veh-hlista">${filas}</ul>` : '<div class="empty"><p>Todavía no hay registros de este vehículo.</p></div>'}`;
}

// Secciones de datos de cada tipo de registro: [título, [[etiqueta, valor], …]] y textos largos.
function datosDe(r) {
  const fh = `${r.fechaVisita ? fmtFecha(r.fechaVisita) : fmtFecha(r.fecha)}${r.hora ? ' · ' + r.hora : ''}`;
  if (r.tipo === 'taller') return {
    secs: [['Datos de entrada', [['Taller', r.taller], ['Teléfono', r.tel], ['Kilometraje', kmTxt(r)], ['Combustible', r.comb], ['Fecha y hora', fh], ['Motivo', r.motivo]]],
      ['Documentación y entrega', [['Lleva documentación', r.docu], ...(r.num ? [['Nº albarán / factura', r.num]] : []), ['Entrega el vehículo', r.pers], ['Registrado por', r.nombre]]],
      ...(r.salida ? [['Salida del taller', [['Fecha y hora', `${fmtFecha(r.salida.fecha)}${r.salida.hora ? ' · ' + r.salida.hora : ''}`], ['Kilometraje', r.salida.km ? fmtKm(r.salida.km) + ' km' : ''],
        ['Nº de factura', r.salida.num], ['Importe', r.salida.importe ? r.salida.importe + ' €' : ''], ['Recoge el vehículo', r.salida.recoge], ['Registrado por', r.salida.nombre],
        ...((r.salida.historial || []).length ? [['Corregida', r.salida.historial.map(h => `${h.nombre} · ${cuando(h.ts)}`).join('; ')]] : [])]]] : [])],
    txt: r.det ? ['Detalle de la visita', r.det] : null, txt2: r.salida && r.salida.trabajo ? ['Trabajo realizado', r.salida.trabajo] : null };
  if (r.tipo === 'mantenimiento') {
    const n = (r.fotos || []).filter(f => f.rol === 'incidencia').length;
    return { secs: [['Revisión', [['Kilometraje', kmTxt(r)], ['Documentación', r.doc], ['Incidencias', r.incidencias ? `Sí${n ? ` (${n} foto${n === 1 ? '' : 's'})` : ''}` : 'No']]]],
      txt: r.desc ? ['Descripción de la incidencia', r.desc] : null };
  }
  return { secs: [['Repostaje', [['Kilometraje', kmTxt(r)], ['Fecha y hora', `${fmtFecha(r.fecha)} · ${hora(r.ts)}`]]]], txt: r.nota ? ['Nota', r.nota] : null };
}
const fmtFecha = f => { if (!f) return ''; const [y, m, d] = String(f).split('-'); return d ? `${d}/${m}/${y}` : f; };
const hora = ts => ts ? new Date(ts).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: ZONA }) : '';
const tablaDatos = filas => `<dl class="veh-dl">${filas.map(([k, val]) => `<dt>${esc(k)}</dt><dd>${esc(val || '—')}</dd>`).join('')}</dl>`;

function pFicha(v) {
  const r = regs.find(x => x.id === ficha);
  if (!r) return `${atras('hist', 'Historial')}<div class="empty"><p>Cargando el registro…</p></div>`;
  const [ic, cl] = TIPO[r.tipo] || TIPO.repostaje, D = datosDe(r), fs = fotosCon(r, v), ch = chipsDe(r).join('');
  return `${atras('hist', 'Historial')}
    <div class="card veh-fcab"><span class="veh-ico ${cl}">${ic}</span><span><b>${esc(titulo(r))}</b><small>${esc(cuando(r.ts))} · ${esc(r.nombre || '')}</small></span>
      ${ch ? `<div class="veh-chips">${ch}</div>` : ''}</div>
    ${D.secs.map(([t, f]) => `<div class="card"><div class="veh-sec">${esc(t)}</div>${tablaDatos(f)}</div>`).join('')}
    ${[D.txt, D.txt2].filter(Boolean).map(x => `<div class="card"><div class="veh-sec">${esc(x[0])}</div><p class="veh-txt">${esc(x[1])}</p></div>`).join('')}
    ${firmasDe(r).length ? `<div class="card"><div class="veh-sec">Firmas</div><div class="veh-firmas">${firmasDe(r).map(([t, img]) => `<figure><img src="${esc(img)}" alt="${esc(t)}"><figcaption>${esc(t)}</figcaption></figure>`).join('')}</div></div>` : ''}
    ${r.tipo === 'taller' ? (r.salida ? `<button type="button" class="btn ghost" data-veh-sal="${esc(r.id)}">✏️ Corregir salida</button>` : `<button type="button" class="btn veh-tal-b" data-veh-sal="${esc(r.id)}">🔑 Registrar salida del taller</button>`) : ''}
    <div class="card"><div class="veh-sec">Fotos (${fs.length})</div>
      ${fs.length ? `<div class="veh-miniaturas veh-fotos">${fs.map(f => `<button type="button" class="veh-mini-foto" data-foto="${esc(f.id)}" data-foto-tit="${esc(f.tit)}" data-mini="${esc(f.id)}"><span>${esc(f.txt)}</span></button>`).join('')}</div>`
        : `<p class="small" style="margin:0">${MODO !== 'real' ? 'En modo prueba no se guardan fotos.' : 'Sin fotos.'}</p>`}</div>
    ${r.tipo === 'taller' ? `<button type="button" class="btn veh-pdf" data-veh-pdf="${esc(r.id)}">📄 Ver hoja / PDF</button>` : ''}`;
}
// Las miniaturas se rellenan cuando llega cada foto (la primera vez se piden al script).
function cargarMiniaturas() {
  document.querySelectorAll('[data-mini]').forEach(b => {
    urlFoto(b.dataset.mini).then(url => { if (b.isConnected) { b.style.backgroundImage = `url("${url}")`; b.classList.add('lista'); } }).catch(() => b.classList.add('falla'));
  });
}

function pTal(v) {
  const T = tal;
  const campo = (k, lbl, extra = '', tipo = 'text') => `<label><span class="veh-lb">${lbl}</span><input class="field" id="veh-tal-${k}" type="${tipo}" value="${esc(T[k])}" ${extra}></label>`;
  const cabecera = `<h2 class="veh-tit">Taller · Recepción</h2><p class="veh-sub">${esc(v.modelo)} · ${esc(v.matricula)}</p>
    <div class="veh-pasos" aria-label="Paso ${T.paso} de 2"><i class="on"></i><i class="${T.paso === 2 ? 'on' : ''}"></i></div>`;
  const pie = `${MODO !== 'real' ? '<p class="hint" style="margin:0">Modo prueba: las fotos no se suben a Drive; solo se guarda el registro.</p>' : ''}
      <p class="veh-err" ${T.error ? '' : 'hidden'}>${esc(T.error)}</p>`;
  if (T.paso === 1) return `${atras('veh', v.modelo)}${cabecera}
    <div class="card veh-form">
      <span class="veh-sec">Datos de entrada</span>
      ${campo('taller', `Taller ${req('Obligatorio')}`, 'maxlength="80" autocomplete="off"')}
      ${campo('tel', 'Teléfono', 'inputmode="tel" maxlength="30" autocomplete="off"', 'tel')}
      <div class="veh-dos"><label><span class="veh-lb">Matrícula ${req('Auto')}</span><input class="field" value="${esc(v.matricula)}" disabled></label><label><span class="veh-lb">Modelo ${req('Auto')}</span><input class="field" value="${esc(v.modelo)}" disabled></label></div>
      <div class="veh-dos">${campo('km', `Kilometraje ${req('Obligatorio')}`, 'inputmode="numeric" min="0" step="1" placeholder="Ej. 185010"', 'number')}
        <label><span class="veh-lb">Combustible</span><select class="field" id="veh-tal-comb"><option value="">Elegir…</option>${COMBUSTIBLES.map(c => `<option ${T.comb === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label></div>
      ${hintKm()}
      <div class="veh-dos">${campo('fv', 'Fecha', '', 'date')}${campo('hora', 'Hora', '', 'time')}</div>
      ${campo('motivo', `Motivo ${req('Obligatorio')}`, 'maxlength="80" placeholder="Ej. Cambio de pastillas de freno" autocomplete="off"')}
      <label><span class="veh-lb">Detalle de la visita</span><textarea class="field veh-nota" id="veh-tal-det" rows="3" maxlength="600">${esc(T.det)}</textarea></label>
      ${pie}
      <button type="button" class="btn" data-veh-tal-sig>Siguiente →</button>
    </div>`;
  return `<button type="button" class="veh-atras" data-veh-tal-paso="1">‹ Datos de entrada</button>${cabecera}
    <div class="card veh-form">
      <span class="veh-sec">Documentación y entrega</span>
      <span class="veh-lb">¿Lleva la documentación? ${req('Obligatorio')}</span>
      ${seg('docu', T.docu, [['Sí', 'bien'], ['No', 'mal']], 'tal')}
      <div class="veh-sep"></div>
      ${campo('pers', `Persona que entrega el vehículo ${req('Obligatorio')}`, 'maxlength="60" autocomplete="off"')}
      ${padFirma('Firma de quien entrega el vehículo')}
      <p class="hint" style="margin:0">La factura se registra al recoger el vehículo, en «Registrar salida».</p>
      ${pie}
      <button type="button" class="btn veh-verde" data-veh-tal-guardar ${T.enviando ? 'disabled' : ''}>${T.enviando ? 'Guardando…' : '💾 Guardar y ver hoja'}</button>
    </div>`;
}

// En el iPhone el aviso «afterprint» llega antes de que el teléfono prepare la impresión; si en ese
// momento se quitaba el modo impresión, salía impresa la pantalla (como una captura). Por eso el modo
// impresión (que solo actúa al imprimir) se pone al abrir la hoja y se quita solo al cerrarla, y se
// espera a que la pantalla esté lista antes de abrir el cuadro de impresión.
const listoParaImprimir = () => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(ok, 60))));

// Hoja de recepción: primero se ve dentro de la app (vista previa a pantalla completa) y desde ahí
// se imprime o se guarda en PDF con el navegador. Al cerrar, la hoja se quita.
async function abrirHoja(r, v, locales = {}) {
  cerrarHoja();
  const el = document.createElement('div');
  el.id = 'veh-print'; el.className = 'abierta';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Hoja de taller');
  el.innerHTML = `<div class="vp-barra vp-arriba"><b>Hoja de taller</b><button type="button" class="vp-x" data-veh-hoja-cerrar aria-label="Cerrar">✕</button></div>
    <div class="vp-hoja"><p class="vp-cargando">Preparando la hoja…</p></div>
    <div class="vp-barra vp-abajo"><button type="button" class="btn veh-verde" data-veh-hoja-imprimir disabled>🖨️ Imprimir / Guardar PDF</button><button type="button" class="btn ghost" data-veh-hoja-cerrar>Cerrar</button></div>`;
  document.body.appendChild(el); document.body.classList.add('veh-hoja-abierta', 'veh-imprimir');
  const fs = fotosCon(r, v);
  const urls = await Promise.all(fs.map(f => (locales[f.rol] ? Promise.resolve(locales[f.rol]) : urlFoto(f.id)).catch(() => null)));
  if (!el.isConnected) return;
  const D = datosDe(r);
  const fir = firmasDe(r);
  el.querySelector('.vp-hoja').innerHTML = `<div class="vp-cab"><div><b>Distribuciones Antonio Viña</b><span>${r.salida ? 'Hoja de taller · entrada y salida' : 'Hoja de recepción en taller'}</span></div><div class="vp-f">${esc(fmtFecha(r.fechaVisita || r.fecha))}<br>${esc(r.hora || hora(r.ts))}</div></div>
    <h1>${esc(v.modelo)} · ${esc(v.matricula)}</h1>
    ${D.secs.map(([t, f]) => `<h2>${esc(t)}</h2><table>${f.map(([k, val]) => `<tr><th>${esc(k)}</th><td>${esc(val || '—')}</td></tr>`).join('')}</table>`).join('')}
    ${[D.txt, D.txt2].filter(Boolean).map(x => `<h2>${esc(x[0])}</h2><p>${esc(x[1])}</p>`).join('')}
    ${!r.salida && r.tipo === 'taller' ? '<h2>Salida del taller</h2><p><i>Pendiente: el vehículo sigue en el taller.</i></p>' : ''}
    ${fir.length ? `<div class="vp-firmas vp-firmas-img">${fir.map(([t, img]) => `<div><img src="${esc(img)}" alt=""><span>${esc(t)}</span></div>`).join('')}</div>` : ''}
    ${fs.length ? `<h2>Fotos</h2><div class="vp-fotos">${fs.map((f, i) => urls[i] ? `<figure><img src="${urls[i]}" alt="${esc(f.txt)}"><figcaption>${esc(f.txt)}</figcaption></figure>` : `<figure class="vp-sin"><figcaption>${esc(f.txt)} (no se pudo cargar)</figcaption></figure>`).join('')}</div>` : ''}
    <p class="vp-pie">Registrado en la app por ${esc(r.nombre || '')} · ${esc(cuando(r.ts))}</p>`;
  await Promise.all([...el.querySelectorAll('img')].map(i => i.complete ? null : new Promise(ok => { i.onload = i.onerror = ok; })));
  const b = el.querySelector('[data-veh-hoja-imprimir]'); if (b) b.disabled = false;
}
function cerrarHoja() {
  const el = document.getElementById('veh-print'); if (el) el.remove();
  document.body.classList.remove('veh-hoja-abierta', 'veh-imprimir');
}
async function imprimirHoja() {
  document.body.classList.add('veh-imprimir');
  await listoParaImprimir();
  if (document.getElementById('veh-print')) print();
}
addEventListener('keydown', e => { if (e.key === 'Escape' && document.getElementById('veh-print')) cerrarHoja(); });

/* ================= Oficina → Vehículos ================= */
export function renderAdmin(el) { elAdmin = el; suscribir(); pintarAdmin(); }
function pintarAdmin() {
  const el = elAdmin; if (!el) return;
  const n = document.getElementById('n-veh');
  const todos = Object.values(vehs).sort((a, b) => (a.activo === false) - (b.activo === false) || (a.modelo + a.matricula).localeCompare(b.modelo + b.matricula, 'es'));
  if (n) n.textContent = todos.length ? `${activos().length} activos` : '';
  if (errV) { el.innerHTML = '<p class="small">No se pudo leer la lista de vehículos. Revisa que estén publicadas las reglas de Firebase.</p>'; return; }
  const P = pegado;
  el.innerHTML = `
    <div class="veh-adm-b">
      <span class="lbl">Pegar lista (carga masiva)</span>
      <textarea class="field" id="veh-pegar" rows="4" placeholder="Iveco; 7863 MJR&#10;VW Caddy; 6542 DVG&#10;Berlingo	0657 DVS"></textarea>
      <p class="hint" style="margin:0">Un vehículo por línea: modelo y matrícula. Puedes copiar dos columnas de Excel o separar con «;».</p>
      ${P ? `<div class="veh-prev"><p><b>${P.nuevos.length}</b> nuevo${P.nuevos.length === 1 ? '' : 's'} · <b>${P.existen.length}</b> ya existía${P.existen.length === 1 ? '' : 'n'}${P.malas.length ? ` · <b>${P.malas.length}</b> línea${P.malas.length === 1 ? '' : 's'} sin entender` : ''}</p>
        ${P.nuevos.length ? `<ul>${P.nuevos.map(v => `<li>${esc(v.modelo)} · ${esc(v.matricula)}</li>`).join('')}</ul>` : ''}
        ${P.malas.length ? `<p class="veh-err">Revisa: ${P.malas.map(esc).join(' | ')}</p>` : ''}
        <div class="btnrow"><button type="button" class="btn" data-veh-cargar ${P.nuevos.length ? '' : 'disabled'}>Guardar ${P.nuevos.length} nuevo${P.nuevos.length === 1 ? '' : 's'}</button><button type="button" class="btn ghost" data-veh-cancelar>Cancelar</button></div></div>`
        : `<div class="btnrow"><button type="button" class="btn ghost" data-veh-revisar>Revisar lista</button></div>`}
    </div>
    <div class="veh-adm-b">
      <span class="lbl">Añadir uno</span>
      <div class="veh-dos"><input class="field" id="veh-mod" placeholder="Modelo" autocomplete="off"><input class="field" id="veh-mat" placeholder="Matrícula" autocomplete="off" autocapitalize="characters"></div>
      <p class="veh-err" id="veh-adm-err" hidden></p>
      <div class="btnrow"><button type="button" class="btn" data-veh-anadir>＋ Añadir vehículo</button></div>
    </div>
    ${todos.length ? `<ul class="veh-adm-lista">${todos.map(v => editando === v.id
      ? `<li><div class="veh-dos"><input class="field" id="veh-ed-mod" value="${esc(v.modelo)}"><input class="field" value="${esc(v.matricula)}" disabled></div><div class="btnrow"><button type="button" class="btn" data-veh-ed-ok="${esc(v.id)}">Guardar</button><button type="button" class="btn ghost" data-veh-ed-no>Cancelar</button></div></li>`
      : `<li class="${v.activo === false ? 'off' : ''}"><span><b>${esc(v.modelo)} · ${esc(v.matricula)}</b>${v.activo === false ? '<small>Desactivado · conserva su historial</small>' : ''}</span>
        <span class="veh-adm-acc">${v.activo === false ? '' : `<button type="button" class="veh-mini" data-veh-editar="${esc(v.id)}">Editar</button>`}<button type="button" class="veh-mini" data-veh-activo="${esc(v.id)}">${v.activo === false ? 'Activar' : 'Desactivar'}</button></span></li>`).join('')}</ul>` : ''}`;
}
// «Iveco; 7863 MJR», «Iveco, 7863 MJR», «Iveco<TAB>7863 MJR», «Iveco · 7863 MJR», «Iveco 7863 MJR» (matrícula al final).
function leerLinea(l) {
  const t = l.trim(); if (!t) return null;
  let m = t.split(/\t|;|\||·|,/).map(s => s.trim()).filter(Boolean);
  if (m.length >= 2) return { modelo: m.slice(0, -1).join(' '), matricula: fmtMat(m[m.length - 1]) };
  m = t.match(/^(.*?)[\s,\-]+(\d{4}[\s-]?[A-Za-z]{3})$/);
  if (m && m[1]) return { modelo: m[1].trim(), matricula: fmtMat(m[2]) };
  return { mala: t };
}
function revisarPegado() {
  const txt = (document.getElementById('veh-pegar') || {}).value || '';
  const nuevos = [], existen = [], malas = [], vistos = new Set();
  txt.split(/\r?\n/).forEach(l => {
    const r = leerLinea(l); if (!r) return;
    if (r.mala || !r.modelo || idDe(r.matricula).length < 4) { malas.push(r.mala || l.trim()); return; }
    const id = idDe(r.matricula); if (vistos.has(id)) return; vistos.add(id);
    (vehs[id] ? existen : nuevos).push({ ...r, id });
  });
  pegado = { nuevos, existen, malas, txt };
  pintarAdmin();
  const ta = document.getElementById('veh-pegar'); if (ta) ta.value = txt;
}
async function guardarVeh(v) {
  const f = ctx.firma();
  await setDoc(doc(db, 'vehiculos', v.id), { modelo: v.modelo, matricula: v.matricula, activo: true, alta: f });
}
const errGuardar = e => { console.error(e); ctx.toast(e && e.code === 'permission-denied' ? 'Sin permiso: falta publicar las reglas de Firebase' : 'No se guardó. Revisa la conexión'); };

/* ================= repostaje ================= */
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
function limpiarRep() { if (rep.foto) URL.revokeObjectURL(rep.foto.url); rep = { foto: null, km: '', nota: '', error: '', enviando: false }; }

// Sube las fotos a Drive (Vehículos / matrícula · modelo / tipo) y devuelve [{ id, nombre }] en el mismo orden.
async function subirFotos(v, tipo, blobs) {
  const user = auth.currentUser; if (!user) throw new Error('Tienes que entrar con tu usuario.');
  const token = await user.getIdToken();
  const paginas = await Promise.all(blobs.map(aBase64));
  const r = await fetch(SCRIPT_URL, { method: 'POST', body: JSON.stringify({ token, accion: 'vehiculo', fecha: ctx.hoy(), matricula: v.matricula, modelo: v.modelo, tipo, g: 'VEH ' + v.matricula, paginas }) });
  const res = await r.json().catch(() => ({ ok: false, error: 'Respuesta no válida del script de Google.' }));
  if (!res.ok) throw new Error(res.error || 'No se pudieron guardar las fotos en Drive.');
  return res.archivos;
}
const msgError = e => e && SESION.test(e.code || '') ? 'Tu sesión ha caducado. Sal de la app («Salir») y vuelve a entrar.'
  : e && e.code === 'permission-denied' ? 'Sin permiso para guardar: falta publicar las reglas de Firebase.'
  : e && e.message && !/Failed to fetch|NetworkError|Load failed/i.test(e.message) ? e.message : 'No se pudo enviar. Revisa la conexión.';
function limpiarMan() { if (man.lim) URL.revokeObjectURL(man.lim.url); man.fotos.forEach(f => URL.revokeObjectURL(f.url)); man = manVacio(); }

async function guardarMan() {
  const v = vehs[sel], M = man; if (!v || M.enviando) return;
  const km = Number(M.km), real = MODO === 'real';
  M.error = !M.km || !Number.isFinite(km) || km <= 0 ? 'Escribe el kilometraje.'
    : !M.doc ? 'Marca si la documentación está OK o falta.'
    : real && !M.lim ? 'Falta la foto de limpieza.'
    : !M.inc ? 'Indica si hay incidencias.'
    : M.inc === 'Sí' && real && !M.fotos.length ? 'Añade al menos una foto de la incidencia.'
    : M.inc === 'Sí' && !M.desc.trim() ? 'Describe la incidencia.' : '';
  if (M.error) { pintar(); return; }
  M.enviando = true; pintar();
  try {
    const si = M.inc === 'Sí', incs = si ? M.fotos : [];
    let fotos = [];
    if (real) {
      const subidas = await subirFotos(v, 'Mantenimiento', [M.lim.blob, ...incs.map(f => f.blob)]);
      fotos = subidas.map((f, i) => ({ ...f, rol: i === 0 ? 'limpieza' : 'incidencia' }));
    }
    const f = ctx.firma();
    await setDoc(doc(db, 'vehiculos', v.id, 'registros', `man__${Date.now()}`), { tipo: 'mantenimiento', km, doc: M.doc, incidencias: si, desc: si ? M.desc.trim() : '', fotos, fecha: ctx.hoy(), nombre: f.nombre, uid: f.uid, ts: f.ts });
    limpiarMan(); pant = 'hist'; pintar(); ctx.toast('Revisión guardada');
  } catch (e) { console.error(e); man.error = msgError(e); }
  finally { man.enviando = false; pintar(); }
}

function limpiarTal() { tal = talVacio(); }
function limpiarSal(conservar) { if (sal.fac && !conservar) URL.revokeObjectURL(sal.fac.url); sal = salVacio(); }
function abrirSal(id) {
  const r = regs.find(x => x.id === id); if (!r) return;
  limpiarSal(); const s = r.salida;
  sal = { ...salVacio(), reg: id, corrige: !!s, fecha: s ? s.fecha : ctx.hoy(), hora: s ? s.hora : horaAhora(), km: s && s.km ? String(s.km) : '', trabajo: s ? s.trabajo || '' : '',
    num: s ? s.num || '' : '', importe: s ? s.importe || '' : '', recoge: s ? s.recoge || '' : '', fdedo: s ? s.firma || null : null };
  pant = 'sal';
}
async function guardarSal() {
  const v = vehs[sel], S = sal, r = regs.find(x => x.id === S.reg); if (!v || !r || S.enviando) return;
  const km = Number(S.km), real = MODO === 'real';
  S.error = !S.fecha ? 'Indica la fecha de recogida.' : !S.km || !Number.isFinite(km) || km <= 0 ? 'Escribe el kilometraje.'
    : km < Number(r.km || 0) ? `El kilometraje no puede ser menor que el de entrada (${fmtKm(r.km)} km).`
    : S.importe && !/^\d+([.,]\d{1,2})?$/.test(S.importe.trim()) ? 'Escribe el importe solo con números, por ejemplo 245,30.'
    : !S.recoge.trim() ? 'Escribe quién recoge el vehículo.' : !S.fdedo ? 'Falta la firma de quien recoge el vehículo.' : '';
  if (S.error) { pintar(); return; }
  S.enviando = true; pintar();
  try {
    let fotos = (r.salida && r.salida.fotos) || [];
    if (S.fac && real) { const sub = await subirFotos(v, 'Taller', [S.fac.blob]); fotos = [...fotos, ...sub.map(f => ({ ...f, rol: 'factura' }))]; sub.forEach(f => guardarEnCache(f.id, S.fac.url)); }
    const f = ctx.firma(), prev = r.salida;
    const salida = { fecha: S.fecha, hora: S.hora, km, trabajo: S.trabajo.trim(), num: S.num.trim(), importe: S.importe.trim().replace('.', ','), recoge: S.recoge.trim(), firma: S.fdedo, fotos,
      nombre: prev ? prev.nombre : f.nombre, uid: prev ? prev.uid : f.uid, ts: prev ? prev.ts : f.ts,
      historial: prev ? [...(prev.historial || []), { nombre: f.nombre, uid: f.uid, ts: f.ts }] : [] };
    await setDoc(doc(db, 'vehiculos', v.id, 'registros', r.id), { salida }, { merge: true });
    const corr = S.corrige; limpiarSal(real); ficha = r.id; pant = 'ficha'; pintar(); scrollTo(0, 0);
    ctx.toast(corr ? 'Salida corregida' : '✓ Salida del taller guardada');
    abrirHoja({ ...r, salida }, v);
  } catch (e) { console.error(e); sal.error = msgError(e); }
  finally { sal.enviando = false; if (pant === 'sal') pintar(); }
}
function abrirTal() { limpiarTal(); tal.fv = ctx.hoy(); tal.hora = horaAhora(); }
function validarTal1() {
  const T = tal, km = Number(T.km);
  return !T.taller.trim() ? 'Escribe el nombre del taller.' : !T.km || !Number.isFinite(km) || km <= 0 ? 'Escribe el kilometraje.' : !T.motivo.trim() ? 'Escribe el motivo.' : '';
}
async function guardarTal() {
  const v = vehs[sel], T = tal; if (!v || T.enviando) return;
  const real = MODO === 'real';
  T.error = validarTal1() || (!T.docu ? 'Indica si lleva la documentación.' : !T.pers.trim() ? 'Escribe quién entrega el vehículo.' : !T.fdedo ? 'Falta la firma de quien entrega el vehículo.' : '');
  if (T.error) { if (validarTal1()) T.paso = 1; pintar(); return; }
  T.enviando = true; pintar();
  try {
    const f = ctx.firma(), id = `tal__${Date.now()}`;
    const r = { tipo: 'taller', taller: T.taller.trim(), tel: T.tel.trim(), km: Number(T.km), comb: T.comb, fechaVisita: T.fv || ctx.hoy(), hora: T.hora || horaAhora(),
      motivo: T.motivo.trim(), det: T.det.trim(), docu: T.docu, pers: T.pers.trim(), firmaImg: T.fdedo, fotos: [], fecha: ctx.hoy(), nombre: f.nombre, uid: f.uid, ts: f.ts };
    await setDoc(doc(db, 'vehiculos', v.id, 'registros', id), r);
    limpiarTal(); ficha = id; pant = 'ficha'; pintar(); scrollTo(0, 0); ctx.toast('Recepción guardada: el vehículo queda «En taller»');
    abrirHoja({ ...r, id }, v);
  } catch (e) { console.error(e); tal.error = msgError(e); }
  finally { tal.enviando = false; if (pant === 'tal') pintar(); }
}

async function guardarRep() {
  const v = vehs[sel]; if (!v || rep.enviando) return;
  const km = Number(rep.km);
  if (!rep.km || !Number.isFinite(km) || km <= 0) { rep.error = 'Escribe el kilometraje.'; pintar(); return; }
  if (MODO === 'real' && !rep.foto) { rep.error = 'Falta la foto del ticket.'; pintar(); return; }
  rep.enviando = true; rep.error = ''; pintar();
  try {
    let fotos = [];
    if (rep.foto && MODO === 'real') fotos = await subirFotos(v, 'Repostaje', [rep.foto.blob]);
    const f = ctx.firma();
    await setDoc(doc(db, 'vehiculos', v.id, 'registros', `rep__${Date.now()}`), { tipo: 'repostaje', km, nota: rep.nota.trim(), fotos, fecha: ctx.hoy(), nombre: f.nombre, uid: f.uid, ts: f.ts });
    limpiarRep(); pant = 'hist'; pintar(); ctx.toast('Repostaje guardado');
  } catch (e) { console.error(e); rep.error = msgError(e); }
  finally { rep.enviando = false; pintar(); }
}


/* ================= firma con el dedo (recepción y salida del taller) ================= */
// Firmas guardadas en una visita al taller: [[texto, imagen]].
const firmasDe = r => r.tipo !== 'taller' ? [] : [
  r.firmaImg && [`Entrega: ${r.pers || ''}`, r.firmaImg],
  r.salida && r.salida.firma && [`Recoge: ${r.salida.recoge || ''}`, r.salida.firma],
].filter(Boolean);
const padFirma = txt => `<span class="veh-lb">${txt} ${req('Obligatorio')}</span>
  <div class="veh-pad"><canvas id="veh-firma"></canvas><span id="veh-firma-ph">Firma aquí con el dedo</span></div>
  <button type="button" class="veh-atras" data-veh-firma-borrar>Borrar firma</button>`;
// Se vuelve a montar cada vez que se pinta la pantalla; la firma ya hecha se dibuja de nuevo.
function montarFirma(o) {
  const cv = document.getElementById('veh-firma'); if (!cv) return;
  const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1, x = cv.getContext('2d');
  cv.width = Math.max(1, r.width * d); cv.height = Math.max(1, r.height * d);
  x.setTransform(d, 0, 0, d, 0, 0); x.lineWidth = 2.6; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = '#000';
  const ph = document.getElementById('veh-firma-ph');
  if (o.fdedo) {
    ph.hidden = true;
    const im = new Image();
    im.onload = () => { const k = Math.min(r.width * .9 / im.width, r.height * .9 / im.height, 1), w = im.width * k, h = im.height * k; x.drawImage(im, (r.width - w) / 2, (r.height - h) / 2, w, h); };
    im.src = o.fdedo;
  }
  let dib = false, hay = false;
  const pt = e => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  cv.addEventListener('pointerdown', e => { e.preventDefault(); dib = true; try { cv.setPointerCapture(e.pointerId); } catch (z) { /* */ } const [a, b] = pt(e); x.beginPath(); x.moveTo(a, b); ph.hidden = true; });
  cv.addEventListener('pointermove', e => { if (!dib) return; const [a, b] = pt(e); x.lineTo(a, b); x.stroke(); hay = true; });
  const fin = () => { if (!dib) return; dib = false; if (hay) { o.fdedo = recortarFirma(cv); o.error = ''; } };
  cv.addEventListener('pointerup', fin); cv.addEventListener('pointercancel', fin);
}
// Recorta a lo dibujado y limita a 500 px de ancho (pesa poco y sale grande en la hoja).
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

/* ================= salida del taller ================= */
function pSal(v) {
  const S = sal, r = regs.find(x => x.id === S.reg);
  if (!r) return `${atras('hist', 'Historial')}<div class="empty"><p>Cargando la visita…</p></div>`;
  const campo = (k, lbl, extra = '', tipo = 'text') => `<label><span class="veh-lb">${lbl}</span><input class="field" id="veh-sal-${k}" type="${tipo}" value="${esc(S[k])}" ${extra}></label>`;
  const nFac = ((r.salida && r.salida.fotos) || []).length;
  return `<button type="button" class="veh-atras" data-veh-ficha="${esc(r.id)}">‹ Ficha de la visita</button>
    <h2 class="veh-tit">Taller · ${S.corrige ? 'Corregir salida' : 'Salida'}</h2><p class="veh-sub">${esc(v.modelo)} · ${esc(v.matricula)}</p>
    <div class="card veh-form">
      <span class="veh-sec">Recogida</span>
      <p class="hint" style="margin:0">Entró el ${esc(fmtFecha(r.fechaVisita || r.fecha))} con ${r.km ? fmtKm(r.km) + ' km' : '—'} · ${esc(r.taller || '')} · ${esc(r.motivo || '')}</p>
      <div class="veh-dos">${campo('fecha', `Fecha ${req('Obligatorio')}`, '', 'date')}${campo('hora', 'Hora', '', 'time')}</div>
      ${campo('km', `Kilometraje ${req('Obligatorio')}`, 'inputmode="numeric" min="0" step="1"', 'number')}
      <label><span class="veh-lb">Trabajo realizado</span><textarea class="field veh-nota" id="veh-sal-trabajo" rows="2" maxlength="600">${esc(S.trabajo)}</textarea></label>
    </div>
    <div class="card veh-form">
      <span class="veh-sec">Factura (opcional)</span>
      <div class="veh-dos">${campo('num', 'Nº de factura', 'maxlength="40" autocomplete="off"')}${campo('importe', 'Importe (€)', 'inputmode="decimal" maxlength="12" placeholder="Ej. 245,30" autocomplete="off"')}</div>
      ${S.fac ? `<figure class="veh-foto"><img src="${S.fac.url}" alt="Factura"><button type="button" data-veh-sal-quitar aria-label="Quitar foto">✕</button></figure>`
        : `<label class="veh-camara">📷 ${nFac ? 'Añadir otra foto de la factura' : 'Foto de la factura'}<input type="file" accept="image/*" capture="environment" id="veh-sal-f" hidden></label>`}
      ${nFac ? `<p class="hint" style="margin:0">Ya hay ${nFac} foto${nFac === 1 ? '' : 's'} de la factura guardada${nFac === 1 ? '' : 's'}.</p>` : ''}
    </div>
    <div class="card veh-form">
      <span class="veh-sec">Quién recoge</span>
      ${campo('recoge', `Persona que recoge el vehículo ${req('Obligatorio')}`, 'maxlength="60" autocomplete="off"')}
      ${padFirma('Firma de quien recoge el vehículo')}
      ${MODO !== 'real' ? '<p class="hint" style="margin:0">Modo prueba: la foto no se sube a Drive; solo se guarda el registro.</p>' : ''}
      <p class="veh-err" ${S.error ? '' : 'hidden'}>${esc(S.error)}</p>
      <button type="button" class="btn veh-verde" data-veh-sal-guardar ${S.enviando ? 'disabled' : ''}>${S.enviando ? 'Guardando…' : S.corrige ? '💾 Guardar corrección y ver hoja' : '💾 Guardar salida y ver hoja'}</button>
    </div>`;
}

/* ================= eventos ================= */
function clic(e) {
  const t = e.target.closest('[data-veh-sel],[data-veh-ir],[data-veh-pronto],[data-veh-borrar],[data-veh-quitar],[data-veh-guardar],[data-veh-revisar],[data-veh-cargar],[data-veh-cancelar],[data-veh-anadir],[data-veh-editar],[data-veh-ed-ok],[data-veh-ed-no],[data-veh-activo],[data-veh-man],[data-veh-man-quitar],[data-veh-man-guardar],[data-veh-ficha],[data-veh-pdf],[data-veh-tal-sig],[data-veh-tal-paso],[data-veh-tal-quitar],[data-veh-tal-guardar],[data-veh-hoja-cerrar],[data-veh-hoja-imprimir],[data-veh-sal],[data-veh-sal-guardar],[data-veh-sal-quitar],[data-veh-firma-borrar],[data-veh-elegir],[data-veh-cambiar],[data-veh-no-cambiar],[data-veh-soltar],[data-veh-sin],[data-veh-no-tomar]');
  if (!t) return;
  const d = t.dataset;
  if (d.vehSel) { sel = d.vehSel; suscribirRegistros(sel); pant = 'veh'; pintar(); scrollTo(0, 0); return; }
  if ('vehSoltar' in d) { if (!soltando) { soltando = true; pintar(); return; } soltarVeh(); return; }
  if (soltando) { soltando = false; }
  if (d.vehElegir) { elegirVeh(d.vehElegir); return; }
  if ('vehNoTomar' in d) { tomar = null; pintarLista(); return; }
  if ('vehSin' in d) { sinVehiculo(); return; }
  if ('vehCambiar' in d) { eligiendo = true; q = ''; pant = 'lista'; pintar(); scrollTo(0, 0); return; }
  if ('vehNoCambiar' in d) { eligiendo = false; pant = 'veh'; pintar(); scrollTo(0, 0); return; }
  if (d.vehSal) { abrirSal(d.vehSal); pintar(); scrollTo(0, 0); return; }
  if ('vehSalGuardar' in d) { guardarSal(); return; }
  if ('vehSalQuitar' in d) { if (sal.fac) URL.revokeObjectURL(sal.fac.url); sal.fac = null; pintar(); return; }
  if ('vehFirmaBorrar' in d) { const o = pant === 'sal' ? sal : tal; o.fdedo = null; pintar(); return; }
  if (pant === 'sal' && (d.vehIr || d.vehFicha)) limpiarSal();
  if (d.vehIr) { if (d.vehIr === 'lista') { sel = null; suscribirRegistros(null); } if (pant === 'rep' && d.vehIr !== 'rep') limpiarRep(); if (pant === 'man' && d.vehIr !== 'man') limpiarMan(); if (pant === 'tal' && d.vehIr !== 'tal') limpiarTal(); if (d.vehIr === 'tal') abrirTal(); pant = d.vehIr; pintar(); scrollTo(0, 0); return; }
  if (d.vehPronto) { ctx.toast(`${d.vehPronto}: próximamente`); return; }
  if ('vehBorrar' in d) { q = ''; const i = document.getElementById('veh-q'); if (i) { i.value = ''; i.focus(); } pintarLista(); return; }
  if ('vehQuitar' in d) { if (rep.foto) URL.revokeObjectURL(rep.foto.url); rep.foto = null; pintar(); return; }
  if ('vehGuardar' in d) { guardarRep(); return; }
  if (d.vehMan) { const o = d.g === 'tal' ? tal : man; o[d.vehMan] = d.v; o.error = ''; pintar(); return; }
  if (d.vehFicha) { ficha = d.vehFicha; pant = 'ficha'; pintar(); scrollTo(0, 0); return; }
  if (d.vehPdf) { const r = regs.find(x => x.id === d.vehPdf), v = vehs[sel]; if (r && v) abrirHoja(r, v).catch(e => { console.error(e); cerrarHoja(); ctx.toast('No se pudo preparar la hoja'); }); return; }
  if ('vehHojaCerrar' in d) { cerrarHoja(); return; }
  if ('vehHojaImprimir' in d) { imprimirHoja(); return; }
  if ('vehTalSig' in d) { tal.error = validarTal1(); if (!tal.error) tal.paso = 2; pintar(); scrollTo(0, 0); return; }
  if (d.vehTalPaso) { tal.paso = Number(d.vehTalPaso); tal.error = ''; pintar(); scrollTo(0, 0); return; }
  if (d.vehTalQuitar) { const k = d.vehTalQuitar; if (tal[k]) URL.revokeObjectURL(tal[k].url); tal[k] = null; pintar(); return; }
  if ('vehTalGuardar' in d) { guardarTal(); return; }
  if (d.vehManQuitar) { if (d.vehManQuitar === 'lim') { if (man.lim) URL.revokeObjectURL(man.lim.url); man.lim = null; } else { const f = man.fotos.splice(Number(d.vehManQuitar), 1)[0]; if (f) URL.revokeObjectURL(f.url); } pintar(); return; }
  if ('vehManGuardar' in d) { guardarMan(); return; }
  if ('vehRevisar' in d) { revisarPegado(); return; }
  if ('vehCancelar' in d) { pegado = null; pintarAdmin(); return; }
  if ('vehCargar' in d) {
    const lista = pegado ? pegado.nuevos : []; if (!lista.length) return;
    t.disabled = true;
    Promise.all(lista.map(guardarVeh)).then(() => { ctx.toast(`${lista.length} vehículo${lista.length === 1 ? '' : 's'} añadido${lista.length === 1 ? '' : 's'}`); pegado = null; pintarAdmin(); }).catch(e => { t.disabled = false; errGuardar(e); });
    return;
  }
  if ('vehAnadir' in d) {
    const mod = document.getElementById('veh-mod').value.trim(), mat = fmtMat(document.getElementById('veh-mat').value), id = idDe(mat), err = document.getElementById('veh-adm-err');
    const fallo = !mod ? 'Escribe el modelo.' : id.length < 4 ? 'Escribe la matrícula.' : vehs[id] ? `La matrícula ${mat} ya existe${vehs[id].activo === false ? ' (está desactivada: actívala abajo)' : ''}.` : '';
    if (fallo) { err.textContent = fallo; err.hidden = false; return; }
    guardarVeh({ id, modelo: mod, matricula: mat }).then(() => ctx.toast('Vehículo añadido')).catch(errGuardar);
    return;
  }
  if (d.vehEditar) { editando = d.vehEditar; pintarAdmin(); return; }
  if ('vehEdNo' in d) { editando = null; pintarAdmin(); return; }
  if (d.vehEdOk) {
    const mod = document.getElementById('veh-ed-mod').value.trim(); if (!mod) return;
    setDoc(doc(db, 'vehiculos', d.vehEdOk), { modelo: mod }, { merge: true }).then(() => { editando = null; pintarAdmin(); }).catch(errGuardar);
    return;
  }
  if (d.vehActivo) { const v = vehs[d.vehActivo]; if (v) setDoc(doc(db, 'vehiculos', v.id), { activo: v.activo === false }, { merge: true }).catch(errGuardar); }
}
function escribir(e) {
  const id = e.target.id;
  if (id === 'veh-q') { q = e.target.value; pintarLista(); }
  else if (id === 'veh-km') rep.km = e.target.value;
  else if (id === 'veh-nota') rep.nota = e.target.value;
  else if (id === 'veh-man-km') man.km = e.target.value;
  else if (id === 'veh-man-desc') man.desc = e.target.value;
  else if (id.startsWith('veh-tal-') && !id.startsWith('veh-tal-f-')) { const k = id.slice(8); if (k in tal) tal[k] = e.target.value; }
  else if (id.startsWith('veh-sal-') && id !== 'veh-sal-f') { const k = id.slice(8); if (k in sal) sal[k] = e.target.value; }
}
async function cambiar(e) {
  const id = e.target.id;
  if (id === 'veh-tal-comb') { tal.comb = e.target.value; return; }
  if (id === 'veh-sal-f') {
    const file = e.target.files && e.target.files[0]; if (!file) return;
    try { const blob = await comprimir(file); if (sal.fac) URL.revokeObjectURL(sal.fac.url); sal.fac = { blob, url: URL.createObjectURL(blob) }; sal.error = ''; }
    catch (err) { console.error(err); sal.error = 'No se pudo leer la foto. Prueba otra vez.'; }
    pintar(); return;
  }
  if (id.startsWith('veh-tal-f-')) {
    const k = id.slice(10), file = e.target.files && e.target.files[0]; if (!file || !(k in tal)) return;
    try { const blob = await comprimir(file); tal[k] = { blob, url: URL.createObjectURL(blob) }; tal.error = ''; }
    catch (err) { console.error(err); tal.error = 'No se pudo leer la foto. Prueba otra vez.'; }
    pintar(); return;
  }
  if (id === 'veh-man-lim' || id === 'veh-man-inc') {
    const files = [...(e.target.files || [])]; if (!files.length) return;
    try {
      for (const file of files) {
        if (id === 'veh-man-inc' && man.fotos.length >= MAX_INC) break;
        const blob = await comprimir(file), foto = { blob, url: URL.createObjectURL(blob) };
        if (id === 'veh-man-lim') man.lim = foto; else man.fotos.push(foto);
      }
      man.error = '';
    } catch (err) { console.error(err); man.error = 'No se pudo leer la foto. Prueba otra vez.'; }
    pintar(); return;
  }
  if (id !== 'veh-foto') return;
  const file = e.target.files && e.target.files[0]; if (!file) return;
  try { const blob = await comprimir(file); rep.foto = { blob, url: URL.createObjectURL(blob) }; rep.error = ''; }
  catch (err) { console.error(err); rep.error = 'No se pudo leer la foto. Prueba otra vez.'; }
  pintar();
}
