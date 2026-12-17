import {
  DEMO, MODO, db, auth, doc, collection, setDoc, deleteDoc, onSnapshot, query, orderBy, limit, runTransaction,
  onAuthStateChanged, signInWithEmailAndPassword, signOut, borrarDatosDemo,
} from './fb.js?v=29'; // OJO: albaran.js importa esta misma versión
import { pdfLines, tipoDePdf, parseProveedores, parseDiario, cruzar, keyOf } from './parser.js?v=12';
import { pinFila } from './pines.js?v=2'; // PIN de chóferes en Oficina → Usuarios (apagado mientras no tenga la URL del script)

/* ================= utilidades ================= */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtQ = n => Number.isInteger(n) ? String(n) : String(+n.toFixed(3)).replace('.', ',');
const fmtKg = n => n.toFixed(3).replace('.', ',') + ' kg';
const parseKg = s => { if (s == null || String(s).trim() === '') return null; const v = Number(String(s).replace(',', '.')); return isNaN(v) || v < 0 ? NaN : v; };
const fmtF = id => { if (!id) return ''; const [y, m, d] = id.split('-'); return d + '/' + m + '/' + y; };
const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const diaF = id => { const [y, m, d] = id.split('-').map(Number); return DIAS[new Date(y, m - 1, d).getDay()]; };
// El día cambia según la hora de Canarias, donde trabajan los repartidores.
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Atlantic/Canary' });
const ahora = () => new Date().toISOString();
let toastT;
function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, 2800); }

/* ================= estado ================= */
let dias = [], fecha = null, dia = null;
let rec = {}, rep = {}, asig = {}, almDia = {}, tras = {};
// Extras de última hora (oficina): productos que no vienen en los PDF, por almacén y cliente.
// Se guardan aparte (dias/{fecha}/extras) y se suman al día como si vinieran en el PDF.
let extras = {}, diaBase = null;
// «En revisión (oficina)» en Reparto, por producto: dias/{fecha}/revision/{k}.
// estado 'revision' (amarillo: el chófer no puede separarlo) o 'revisado' (azul). Sin documento = normal.
let revi = {};
let usuarios = {}, habitual = {}, yo = null;
// Clientes marcados como prioritarios. Se guarda por número de cliente y NO se borra al cambiar de día:
// lo que se marca hoy sirve para priorizarlo mañana.
let prioridad = {};
let subsDia = [];
let cliBy = {}, nDe = {}; // pedido → cliente;  pedido → número de cliente
const filtro = { 1: 'todos', 2: 'todos', 3: 'sin' }, busq = { 1: '', 2: '', 3: '' };
// 2 Clientes: filtro[3] es 'todos', 'sin' (sin asignar) o el uid de un chófer (también Urgente); prio3 se suma encima.
// Oficina empieza en «Sin asignar»; cada chófer, en lo último que eligió en ese móvil (la primera vez, sus clientes).
let prio3 = false;
const CLAVE_F3 = 'clientes-filtro-';
function filtroInicial3() {
  if (!esChofer()) return 'sin';
  let g = null; try { g = localStorage.getItem(CLAVE_F3 + yo.uid); } catch (x) { /* */ }
  return g || yo.uid; // si ese chófer ya no existe, renderClientes vuelve a «Todos»
}
function guardarFiltro3() { if (esChofer()) try { localStorage.setItem(CLAVE_F3 + yo.uid, filtro[3]); } catch (x) { /* */ } }
const ambito = { 1: 'mios', 2: 'mios' };
const esOficina = () => !!yo && yo.rol === 'oficina';
const esChofer = () => !!yo && yo.rol === 'chofer';
// Desarrollo: ve las funciones nuevas mientras se prueban (marca «dev» en su usuario; su rol no cambia).
const esDev = () => !!yo && !!yo.dev;
const choferes = () => Object.entries(usuarios).filter(([, u]) => u.rol === 'chofer').sort((a, b) => (a[1].orden ?? 9) - (b[1].orden ?? 9)).map(([uid, u]) => ({ uid, ...u }));
// «Urgente» no es una persona: es donde se deja un pedido que un chófer no puede entregar, para que otro lo tome.
const URGENTE_UID = 'u-urgente';
const esUrgente = uid => uid === URGENTE_UID;
const nombreDe = uid => (usuarios[uid] || {}).nombre || 'otro chófer';
const colorDe = uid => (usuarios[uid] || {}).color || 'var(--muted)';
const chipChof = (uid, txt) => uid ? `<span class="chof${esUrgente(uid) ? ' urgente' : ''}" style="--c:${esc(colorDe(uid))}"><i></i>${esc(txt || nombreDe(uid))}</span>` : `<span class="chof sin"><i></i>${esc(txt || 'Sin asignar')}</span>`;
const firma = () => ({ nombre: yo ? yo.nombre : '', uid: yo ? yo.uid : null, ts: ahora() });
// Fotos de albaranes: las hacen oficina (cualquier almacén) y cada chófer en sus almacenes del día;
// se guardan en Drive. «Leer y comprobar» (IA) sigue EN PRUEBAS: solo lo ve quien tiene la marca «dev».
let alb = null, albCargando = false;
function cargarAlbaran() {
  if (alb || albCargando) return; albCargando = true;
  import('./albaran.js?v=10').then(m => {
    m.initAlbaran({ getFecha: () => fecha, firma, toast: t => toast(t), puedeLeer: () => esDev(), puede: g => esOficina() || chofAlm(g) === (yo && yo.uid),
      listaDe: g => (dia ? dia.productos : []).filter(p => p.g === g).map(p => ({ c: p.c, d: p.d, q: p.q, um: isEK(p) ? 'EK' : (p.um || 'UNIDAD') })) });
    alb = m; buildRecogida();
  }).catch(e => { console.error('albaran.js', e); albCargando = false; });
}
const verAlbaran = g => esDev() || esOficina() || (esChofer() && chofAlm(g) === yo.uid);
// Vehículos: oficina ve todos; cada chófer elige el vehículo que lleva hoy y solo ve ese.
// vehiculos.js solo se descarga cuando alguien lo abre.
// Cierre de reparto y caja (pestaña «Caja», cierre.js): oficina ve todos; cada chófer, solo el suyo.
let caja = null, cajaCargando = null;
function conCaja(fn) {
  if (!yo) return;
  if (caja) { fn(caja); return; }
  if (!cajaCargando) cajaCargando = import('./cierre.js?v=5').then(m => {
    m.initCierre({ yo: () => yo, esOficina: () => esOficina(), fecha: () => fecha, entregas: () => entregas, clientes: () => clientesDia(), chofCli, choferes, esUrgente, nombreDe, colorDe, entregaHecha,
      firma, subirCobro, toast: t => toast(t), refrescar: () => { if (vista() === 'caja') renderCajaV(); } });
    m.eventosCaja($('#caja')); caja = m; return m; })
    .catch(e => { console.error('cierre.js', e); cajaCargando = null; toast('No se pudo abrir el cierre de caja'); });
  cajaCargando.then(m => m && fn(m));
}
// Pedidos a ADZ (Oficina → «Pedidos a ADZ (en pruebas)», adz.js): solo oficina con marca «dev».
// adz.js solo se descarga cuando un usuario así abre Oficina.
let adz = null, adzCargando = null;
function renderAdz() {
  const sec = $('#sec-adz'); if (!sec) return;
  sec.hidden = !(esOficina() && esDev());
  if (sec.hidden) return;
  if (adz) { adz.renderAdz($('#adz')); return; }
  if (!adzCargando) adzCargando = import('./adz.js?v=3').then(m => { m.initAdz({ getFecha: () => fecha, getDia: () => dia, toast: t => toast(t) }); adz = m; return m; })
    .catch(e => { console.error('adz.js', e); adzCargando = null; });
  adzCargando.then(m => m && m.renderAdz($('#adz')));
}
// Kilos de un producto al peso para un pedido de cliente (los apunta Reparto). null si no está pesado del todo.
const pesoVenta = (pr, a) => { const lv = lleva(pr, a); return lv > 0 && lv === Number(a.q) && piezasPesadas(pr, a) >= Math.round(lv) ? kgCli(pr, a) : null; };
// Pedidos de clientes a iGes2 (Oficina, ventas.js): solo oficina con marca «dev», mientras se prueba.
let ventas = null, ventasCargando = null;
function renderVentas() {
  const sec = $('#sec-ventas'); if (!sec) return;
  sec.hidden = !(esOficina() && esDev());
  if (sec.hidden) return;
  if (ventas) { ventas.renderVentas($('#ventas')); return; }
  if (!ventasCargando) ventasCargando = import('./ventas.js?v=3').then(m => { m.initVentas({ getFecha: () => fecha, getDia: () => dia, pesoDe: pesoVenta, toast: t => toast(t) }); ventas = m; return m; })
    .catch(e => { console.error('ventas.js', e); ventasCargando = null; });
  ventasCargando.then(m => m && m.renderVentas($('#ventas')));
}
function renderCajaV(desdeFuera) { conCaja(m => { if (desdeFuera && m.escribiendo($('#caja'))) return; m.renderCaja($('#caja')); }); }
let veh = null, vehCargando = null;
function conVehiculos(fn) {
  if (!yo) return;
  if (veh) { fn(veh); return; }
  if (!vehCargando) vehCargando = import('./vehiculos.js?v=16').then(m => { m.initVehiculos({ firma, toast: t => toast(t), hoy, esOficina: () => esOficina() }); veh = m; return m; })
    .catch(e => { console.error('vehiculos.js', e); vehCargando = null; toast('No se pudo abrir Vehículos'); });
  vehCargando.then(m => m && fn(m));
}
// Almacén (Entradas y Salidas): oficina y chóferes. Crear y borrar pedidos de entrada, solo oficina.
// almacen.js solo se descarga cuando alguien lo abre.
const verAlmacen = () => !!yo;
// Confirmar entrega al cliente (ticket 58 mm o A4 con firma): para todos los que entran.
// Cada chófer solo confirma sus clientes; oficina, todos (y solo oficina corrige o deshace).
// entrega.js solo se descarga cuando un usuario dev toca el botón.
let entCargando = null;
// Entregas confirmadas del día (dias/fecha/entregas/nº de cliente). Se leen con la sesión iniciada.
// Una entrega «deshecha» por oficina se guarda con estado 'deshecha' (queda el historial) y cuenta como pendiente.
let entregas = {}, unsubEnt = null, entFecha = null;
// Números de iGes2 (pedido y albarán) de cada pedido del día, para el ticket: dias/{fecha}/iges. Los escribe solo el script «Conexión ADZ».
let iges = [], unsubIges = null;
function suscribirEntregas() {
  const quiere = yo && fecha ? fecha : null;
  if (quiere === entFecha) return;
  if (unsubEnt) { unsubEnt(); unsubEnt = null; }
  if (unsubIges) { unsubIges(); unsubIges = null; }
  entregas = {}; iges = []; entFecha = quiere;
  if (!quiere) return;
  unsubEnt = onSnapshot(collection(db, 'dias', quiere, 'entregas'), snap => {
    if (entFecha !== quiere) return;
    const m = {}; snap.forEach(x => m[x.id] = x.data()); entregas = m; refreshAll();
  }, e => console.warn('entregas', e)); // sin reglas publicadas solo falla esto; el resto de la app sigue igual
  unsubIges = onSnapshot(collection(db, 'dias', quiere, 'iges'), snap => { if (entFecha !== quiere) return; const l = []; snap.forEach(x => l.push(x.data())); iges = l; }, e => console.warn('iges', e));
}
const entregaHecha = n => { const e = entregas[String(n)]; return e && e.estado !== 'deshecha' ? e : null; };
// ¿La confirmó otro chófer distinto del que lleva el cliente? (para control de oficina)
const entOtro = e => !!(e && e.choferUid && e.uid && e.uid !== e.choferUid && !esUrgente(e.choferUid));
const PAGO_N = { efectivo: 'Efectivo', talon: 'Talón', datafono: 'Datáfono', transferencia: 'Transferencia', firma: 'Firma' };
// Factura e importe de la entrega (desde el 09/12/2026): «Factura H5956 · 122,00 €».
// Con varias facturas (desde el 11/12/2026): «Facturas H5956, H5957 · 205,50 €» (importe = total de la entrega).
const facTxt = e => !e ? '' : [e.factura && ((e.facturas || []).length > 1 ? 'Facturas ' : 'Factura ') + e.factura, Number.isFinite(e.importe) && e.importe > 0 && e.importe.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'].filter(Boolean).join(' · ');
// Fotos de justificantes de cobro (datáfono, talón): van a Drive con el mismo script de Google (acción «cobro»).
const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwVvZly3YpUWv5W-vFE8PZT1y0Pf2zZhLpNcDmPLLlMcg0gnNpzDDE_ln-dB0tuGQA/exec';
async function subirCobro(blob, tipo, factura, cliente, n) {
  if (MODO !== 'real') return { id: 'prueba-' + Date.now().toString(36), nombre: `${factura}_${tipo}.jpg` }; // en pruebas no se sube
  const user = auth.currentUser; if (!user) throw new Error('Tienes que entrar con tu usuario.');
  const token = await user.getIdToken();
  const b64 = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = ko; r.readAsDataURL(blob); });
  const r = await fetch(SCRIPT_URL, { method: 'POST', body: JSON.stringify({ token, accion: 'cobro', fecha, factura, tipo, cliente, n, chofer: yo ? yo.nombre : '', archivos: [{ b64, mime: 'image/jpeg' }] }) });
  const res = await r.json().catch(() => ({ ok: false, error: 'Respuesta no válida del script de Google.' }));
  if (!res.ok) throw new Error(res.error && /Acción|accion/i.test(res.error) ? 'Falta actualizar el script de Google («Lector de albaranes») para guardar las fotos de cobros.' : (res.error || 'No se pudo guardar la foto en Drive.'));
  return { id: res.archivos[0].id, nombre: res.archivos[0].nombre };
}
const pagoTxt = e => { const ps = (e && e.pago) || []; if (!ps.length) return ''; const im = e.imp || {};
  const eur = v => { const x = Number(String(v || '').trim().replace(/\./g, '').replace(',', '.')); return Number.isFinite(x) && x > 0 ? ' ' + x.toFixed(2).replace('.', ',') + ' €' : ''; };
  return ps.map(k => (PAGO_N[k] || k) + (ps.length > 1 ? eur(im[k]) : '')).join(' + '); };
const horaHM = () => new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
function datosEntrega(n) {
  const c = clientesDia().find(x => x.n === String(n)); if (!c || !dia) return null;
  const lineas = [];
  dia.productos.forEach(pr => {
    const as = pr.a.filter(a => c.pedidos.includes(a.p)); if (!as.length) return;
    lineas.push({ ref: pr.c, desc: pr.d, um: isEK(pr) ? 'EK' : (pr.um || 'UNIDAD'),
      pide: as.reduce((s, a) => s + a.q, 0), q: as.reduce((s, a) => s + lleva(pr, a), 0),
      kg: isEK(pr) ? as.reduce((s, a) => s + kgCli(pr, a), 0) : 0 });
  });
  const ch = chofCli(c.n);
  return { empresa: 'Distribuciones Antonio Viña', cliente: c.nombre, n: c.n, pedidos: c.pedidos, fecha, chofer: ch && !esUrgente(ch) ? nombreDe(ch) : '', lineas,
    // Mientras son pruebas (serie X), solo lo ve «dev»: así no sale un número de prueba en el ticket de un cliente real.
    iges: !esDev() ? [] : iges.filter(x => c.pedidos.map(String).includes(String(x.p))).map(x => ({ pedido: x.pedido || '', albaran: x.albaran || '' })) };
}
function abrirEntregaCli(n) {
  if (!yo) return;
  const datos = datosEntrega(n); if (!datos) { toast('No se encontró el cliente en el día'); return; }
  const n0 = String(n), dia0 = fecha, ref = doc(db, 'dias', dia0, 'entregas', n0);
  const opciones = {
    puede: true, // desde el 03/12/2026 cualquier chófer confirma cualquier cliente; queda guardado quién (nombre, uid)
    yoNombre: yo.nombre, otro: chofCli(n0) && chofCli(n0) !== yo.uid && !esUrgente(chofCli(n0)) ? nombreDe(chofCli(n0)) : '',
    oficina: esOficina(), guardada: entregaHecha(n0), lineasAhora: datos.lineas, choferAhora: datos.chofer,
    subirFoto: (blob, tipo, factura) => subirCobro(blob, tipo, factura, datos.cliente, n0),
    async guardar(reg, correccion) {
      const f = firma(), prev = entregas[n0], paso = { accion: correccion ? 'corregida' : 'confirmada', nombre: f.nombre, uid: f.uid, ts: f.ts, hora: horaHM() };
      const nuevo = correccion && prev
        ? { ...prev, firma: reg.firma, obs: reg.obs, fmt: reg.fmt, lineas: reg.lineas, chofer: reg.chofer, pago: reg.pago, imp: reg.imp, factura: reg.factura, importe: reg.importe, fotos: reg.fotos, facturas: reg.facturas || [], historial: [...(prev.historial || []), paso] }
        : { estado: 'entregada', n: n0, cliente: datos.cliente, pedidos: datos.pedidos, firma: reg.firma, obs: reg.obs, fmt: reg.fmt, hora: reg.hora, pago: reg.pago, imp: reg.imp, factura: reg.factura, importe: reg.importe, fotos: reg.fotos, facturas: reg.facturas || [],
          lineas: reg.lineas, chofer: reg.chofer, choferUid: chofCli(n0) || null, nombre: f.nombre, uid: f.uid, ts: f.ts,
          historial: prev && prev.estado === 'deshecha' ? (prev.historial || []) : [] };
      await setDoc(ref, nuevo);
      if (entFecha === dia0) { entregas[n0] = nuevo; refreshAll(); }
      toast(correccion ? '✓ Corrección guardada' : '✓ Entrega confirmada');
      return nuevo;
    },
    async deshacer() {
      const f = firma(), prev = entregas[n0]; if (!prev) return;
      const nuevo = { ...prev, estado: 'deshecha', firma: '', uid: f.uid, historial: [...(prev.historial || []), { accion: 'deshecha', nombre: f.nombre, uid: f.uid, ts: f.ts, hora: horaHM() }] };
      await setDoc(ref, nuevo);
      if (entFecha === dia0) { entregas[n0] = nuevo; refreshAll(); }
      toast('Entrega deshecha: el cliente vuelve a pendiente');
    },
  };
  if (!entCargando) entCargando = import('./entrega.js?v=13');
  entCargando.then(m => m.abrirEntrega(datos, opciones))
    .catch(e => { console.error('entrega.js', e); entCargando = null; toast('No se pudo abrir la confirmación de entrega'); });
}
let alm = null, almCargando = null;
function conAlmacen(fn) {
  if (!verAlmacen()) return;
  if (alm) { fn(alm); return; }
  if (!almCargando) almCargando = import('./almacen.js?v=10').then(m => { m.initAlmacen({ firma, toast: t => toast(t), hoy, esOficina: () => esOficina(),
    fechas: () => dias.map(d => d.id), productosDe: f => f === fecha && dia ? dia.productos : ((dias.find(d => d.id === f) || {}).productos || []) }); alm = m; return m; })
    .catch(e => { console.error('almacen.js', e); almCargando = null; toast('No se pudo abrir Almacén'); });
  almCargando.then(m => m && fn(m));
}
const btnAlbaran = g => { if (!verAlbaran(g)) return ''; if (!alb) { cargarAlbaran(); return ''; } return alb.botonAlbaran(g); };
function errGuardar(e) { console.error(e); toast(e && e.code === 'permission-denied' ? 'Sin permiso para guardar' : 'No se guardó. Revisa la conexión'); }
function errConexion(e) { console.error(e); toast('No se pudo conectar con la base de datos'); }

/* ================= vistas ================= */
const VISTAS = ['login', 'recogida', 'clientes', 'reparto', 'traspasos', 'resumen', 'envios', 'oficina', 'vehiculos', 'almacen', 'caja'];
// Entrada con vehículo: tras el PIN, el chófer sin vehículo hoy (y sin «Hoy no llevo vehículo») pasa por
// «¿Qué vehículo llevas hoy?» antes de ver la app. Se comprueba una vez por sesión.
let pideVeh = false, vehRevisado = null;
function revisarEntradaVeh() {
  if (!yo || !esChofer() || vehRevisado === yo.uid) return;
  const uid = vehRevisado = yo.uid;
  conVehiculos(m => m.comprobarEntrada(nec => { if (nec && yo && yo.uid === uid && esChofer()) { pideVeh = true; route(); } }));
}
function finEntradaVeh() { pideVeh = false; location.hash = '#recogida'; route(); }
function vista() {
  if (!yo) return 'login';
  if (pideVeh) return 'vehiculos';
  let v = (location.hash || '#recogida').slice(1);
  if (v === 'cargar') v = 'oficina';
  if (v === 'oficina' && !esOficina()) v = 'recogida';
  if (v === 'almacen' && !verAlmacen()) v = 'recogida';
  if (v === 'envios' && !esChofer()) v = esOficina() ? 'oficina' : 'recogida'; // oficina envía desde Oficina → Pedidos a proveedores
  return VISTAS.includes(v) && v !== 'login' ? v : 'recogida';
}
// Menú: flechas para desplazar cuando no caben todos los botones, y el seleccionado siempre a la vista.
function flechasTabs() {
  const n = $('#tabs'), x = n.scrollLeft;
  $('#tabs-izq').hidden = n.hidden || x <= 4;
  $('#tabs-der').hidden = n.hidden || x + n.clientWidth >= n.scrollWidth - 4;
}
function verTabActiva() {
  const n = $('#tabs'), a = n.querySelector('a[aria-current="page"]');
  if (!n.hidden && a && (a.offsetLeft < n.scrollLeft || a.offsetLeft + a.offsetWidth > n.scrollLeft + n.clientWidth)) n.scrollTo({ left: a.offsetLeft - (n.clientWidth - a.offsetWidth) / 2, behavior: 'smooth' });
  flechasTabs();
}
$('#tabs').addEventListener('scroll', flechasTabs, { passive: true });
if ('ResizeObserver' in window) new ResizeObserver(flechasTabs).observe($('#tabs')); else addEventListener('resize', flechasTabs);
$('#tabs-izq').addEventListener('click', () => $('#tabs').scrollBy({ left: -$('#tabs').clientWidth * 0.7, behavior: 'smooth' }));
$('#tabs-der').addEventListener('click', () => $('#tabs').scrollBy({ left: $('#tabs').clientWidth * 0.7, behavior: 'smooth' }));
function route() {
  const v = vista();
  VISTAS.forEach(n => { $('#v-' + n).hidden = n !== v; const t = $('#t-' + n); if (t) { if (n === v) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); } });
  $('#tabs').hidden = !yo || pideVeh; $('#t-oficina').hidden = !esOficina(); $('#t-envios').hidden = !esChofer(); $('#t-vehiculos').hidden = !yo; $('#t-almacen').hidden = !verAlmacen(); $('#t-caja').hidden = !yo;
  verTabActiva();
  $('#bar').hidden = pideVeh || !(v === 'recogida' || v === 'reparto');
  if (v === 'resumen') renderResumen();
  if (v === 'traspasos') renderTraspasos();
  if (v === 'clientes') renderClientes();
  if (v === 'oficina') { renderOficina(); renderPedidos(); conVehiculos(m => m.renderAdmin($('#veh-admin'))); }
  if (v === 'vehiculos') conVehiculos(m => m.renderVista($('#vehiculos'), pideVeh ? { entrada: finEntradaVeh } : null));
  if (v === 'almacen') conAlmacen(m => m.renderAlmacen($('#almacen')));
  if (v === 'envios') renderEnvios();
  if (v === 'caja') renderCajaV();
  renderStats();
  window.scrollTo(0, 0);
}
addEventListener('hashchange', route);

/* ================= usuarios y entrada ================= */
if (DEMO) {
  $('#demo-banner').hidden = false;
  if (MODO === 'prueba') $('#demo-texto').textContent = 'Versión de prueba · Usa datos de prueba aparte: no cambia nada de la app real.';
}
$('#demo-borrar').addEventListener('click', async () => {
  if (!borrarDatosDemo || !confirm('¿Borrar todos los datos de prueba? (los datos reales no se tocan)')) return;
  try { await borrarDatosDemo(); toast('Datos de prueba borrados'); } catch (x) { console.error(x); toast('No se pudo borrar. Inténtalo de nuevo'); }
});
let elegido = null, authUser = null;
onSnapshot(collection(db, 'usuarios'), snap => {
  const m = {}; snap.forEach(x => m[x.id] = x.data()); usuarios = m;
  renderQuien(); resolverYo(); refreshAll();
}, errConexion);
function renderQuien() {
  const lista = Object.entries(usuarios).filter(([, u]) => !u.sinLogin).sort((a, b) => (a[1].orden ?? 9) - (b[1].orden ?? 9));
  $('#quien').innerHTML = lista.length
    ? lista.map(([uid, u]) => `<button type="button" class="quien-b" data-uid="${esc(uid)}" style="--c:${esc(u.color || '#5b6876')}"><i></i><span>${esc(u.nombre)}</span><small>${u.rol === 'oficina' ? 'Oficina' : 'Chófer'}${DEMO && u.pinDemo ? ' · PIN ' + esc(u.pinDemo) : ''}</small></button>`).join('')
    : '<p class="small">Todavía no hay usuarios creados.</p>';
}
// Todos entran con su PIN (desde el 03/12/2026 también los chóferes, con el PIN que ya tenían).
// Después, el chófer que hoy no lleva vehículo elige uno antes de entrar (ver «entrada con vehículo»).
$('#quien').addEventListener('click', async e => {
  const b = e.target.closest('[data-uid]'); if (!b || b.disabled) return;
  elegido = b.dataset.uid; $('#pin-nombre').textContent = nombreDe(elegido);
  $('#pin-form').hidden = false; $('#quien').hidden = true; $('#pin-err').hidden = true; $('#pin').value = ''; $('#pin').focus();
});
$('#pin-otro').addEventListener('click', () => { elegido = null; $('#pin-form').hidden = true; $('#quien').hidden = false; });
$('#pin-form').addEventListener('submit', async e => {
  e.preventDefault(); const u = usuarios[elegido]; if (!u) return;
  const btn = $('#pin-btn'); btn.disabled = true; btn.textContent = 'Entrando…'; $('#pin-err').hidden = true;
  try { await signInWithEmailAndPassword(auth, u.email, $('#pin').value.trim()); }
  catch (x) { $('#pin-err').hidden = false; $('#pin-err').textContent = /invalid|wrong|user-not-found/.test(x.code || '') ? 'PIN incorrecto.' : x.code === 'auth/too-many-requests' ? 'Demasiados intentos. Espera unos minutos.' : 'No se pudo entrar. Revisa la conexión.'; }
  btn.disabled = false; btn.textContent = 'Entrar';
});
$('#login').addEventListener('submit', async e => {
  e.preventDefault(); const btn = $('#l-btn'), err = $('#l-err'); err.hidden = true; btn.disabled = true;
  try { await signInWithEmailAndPassword(auth, $('#l-email').value.trim(), $('#l-pass').value); $('#l-pass').value = ''; }
  catch (x) { err.hidden = false; err.textContent = /invalid|wrong|user-not-found/.test(x.code || '') ? 'Correo o contraseña incorrectos.' : 'No se pudo entrar.'; }
  btn.disabled = false;
});
onAuthStateChanged(auth, u => { authUser = u; resolverYo(); });
let yoUid = null, yoClave = null;
function resolverYo() {
  const u = authUser;
  const antes = yoUid;
  if (!u) yo = null;
  else if (usuarios[u.uid]) yo = { uid: u.uid, ...usuarios[u.uid] };
  else yo = { uid: u.uid, nombre: u.email || 'Administración', rol: 'oficina', color: '#5b6876' }; // cuenta de administración
  yoUid = yo ? yo.uid : null;
  $('#yo').hidden = !yo;
  $('#yo').innerHTML = yo ? `${chipChof(yo.uid, yo.nombre)} <button type="button" class="add-nota" id="salir">Salir</button>` : '';
  if (yo && antes !== yoUid) { ambito[1] = esChofer() ? 'mios' : 'todos'; ambito[2] = esChofer() ? 'mios' : 'todos'; filtro[3] = filtroInicial3(); prio3 = false; syncSeg(); }
  if (antes !== yoUid && veh) veh.reiniciarVehiculos(); // Vehículos se vuelve a conectar con la sesión nueva
  if (antes !== yoUid && alm) alm.reiniciarAlmacen();
  if (antes !== yoUid) { suscribirRegistro(); suscribirPedidos(); if (!yo) { elegido = null; $('#pin-form').hidden = true; $('#quien').hidden = false; } route(); buildRecogida(); buildReparto(); refreshAll(); }
  // Al abrir la app con la sesión ya iniciada, la sesión suele llegar antes que la lista de usuarios: durante
  // un instante no se sabe el rol ni la marca «dev», y el menú quedaba sin Almacén hasta cambiar de pestaña.
  // Cuando llega la ficha (mismo usuario, pero cambia rol o dev) se vuelve a pintar el menú y la vista.
  const clave = yo ? `${yo.uid}|${yo.rol}|${!!yo.dev}` : null;
  if (antes === yoUid && clave !== yoClave) route();
  yoClave = clave;
  if (!yo) { pideVeh = false; vehRevisado = null; } else revisarEntradaVeh();
}
document.addEventListener('click', e => { if (e.target.id === 'salir') signOut(auth); });
function syncSeg() {
  document.querySelectorAll('.seg').forEach(g => { const n = g.dataset.ambito; g.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === ambito[n]))); });
  $('#prio3').setAttribute('aria-pressed', String(prio3));
}

/* ================= almacenes (proveedores) y clientes por chófer ================= */
onSnapshot(doc(db, 'config', 'almacenes'), s => { habitual = (s.exists() && s.data().habitual) || {}; refreshAll(); }, errConexion);
onSnapshot(doc(db, 'config', 'prioridad'), s => { prioridad = (s.exists() && s.data().cli) || {}; refreshAll(); }, errConexion);
// Valor guardado por cliente: 'siempre' (hasta que lo quiten) o 'prox:AAAA-MM-DD' (solo el día
// siguiente al que se marcó; se apaga solo cuando ese día ya pasó).
const valPrio = n => prioridad[String(n)] || null;
const primerDiaDespues = d => dias.map(x => x.id).filter(id => id > d).sort()[0] || null;
// Para el día que se está viendo: 'activa' (va de primero hoy), 'manana' (se marcó hoy, aplica al próximo día) o null.
function estadoPrio(n) {
  const v = valPrio(n);
  if (!v || !fecha) return null;
  if (v === 'siempre') return 'activa';
  const d = String(v).slice(5);
  if (fecha === d) return 'manana';
  return fecha === primerDiaDespues(d) ? 'activa' : null;
}
const esPrio = n => estadoPrio(n) === 'activa';
const prioPed = p => esPrio(nDe[p]);
let prioMenu = null; // cliente con el menú del ⚡ abierto
function setPrio(n, modo) {
  const v = modo === 'siempre' ? 'siempre' : modo === 'prox' ? 'prox:' + (fecha || hoy()) : false;
  prioridad[String(n)] = v;
  prioMenu = null;
  setDoc(doc(db, 'config', 'prioridad'), { cli: { [String(n)]: v } }, { merge: true }).catch(errGuardar);
  refreshAll();
  toast(modo === 'siempre' ? '⚡ Prioritario siempre' : modo === 'prox' ? '⚡ Irá de primero el próximo día' : 'Ya no es prioritario');
}
// Chófer que va a un almacén hoy: lo elegido para el día; si no, el habitual.
const chofAlm = g => (g in almDia ? almDia[g].chofer : habitual[g]) || null;
const almHabitualSinCambio = g => !(g in almDia);
const misAlmacenes = () => grupos().map(x => x.g).filter(g => chofAlm(g) === (yo && yo.uid));
// Clientes del día: se asignan por número de cliente (todos sus pedidos van con el mismo chófer).
function clientesDia() {
  const m = new Map();
  (dia ? dia.clientes : []).forEach(c => { const n = String(c.n || c.p); if (!m.has(n)) m.set(n, { n, nombre: c.nombre, pedidos: [] }); m.get(n).pedidos.push(c.p); });
  return [...m.values()];
}
const chofCli = n => (asig[n] || {}).chofer || null;
const chofPed = p => chofCli(nDe[p]);
const esMio = p => !!yo && chofPed(p) === yo.uid;

/* ================= cálculo ================= */
const R = pr => rec[pr.k] || {};
const est = pr => R(pr).estado || null;
function disponible(pr) { const r = R(pr); if (!r.estado) return null; if (r.estado === 'si') return pr.q; if (r.estado === 'no') return 0; return r.quedan ?? 0; }
const cliRep = (pr, p) => ((rep[pr.k] || {}).cli || {})[p] || {};
// Cuánto lleva cada cliente. Manda lo que haya puesto una persona; si nadie lo ha decidido:
//  - si en el proveedor «No hay», nadie lleva nada (0);
//  - si el producto es para un solo cliente, lleva lo que se recogió.
const lleva = (pr, a) => {
  const v = cliRep(pr, a.p).lleva; if (v != null) return v;
  const d = disponible(pr);
  if (d === 0) return 0;
  if (d != null && pr.a.length === 1) return Math.min(a.q, d);
  return a.q;
};
const separado = (pr, p) => !!cliRep(pr, p).ok;
const revEst = pr => (revi[pr.k] || {}).estado || null;
const enRevision = pr => revEst(pr) === 'revision';
// Mientras oficina lo revisa, el chófer no puede separarlo ni cambiar lo que lleva.
const bloqueadoRev = pr => enRevision(pr) && !esOficina();
// Una línea está lista si se separó o si ese cliente no lleva nada.
const lineaLista = (pr, a) => separado(pr, a.p) || lleva(pr, a) === 0;
const sumaLleva = pr => pr.a.reduce((s, a) => s + lleva(pr, a), 0);
const corto = pr => { const d = disponible(pr); return d != null && d < pr.q; };
const porDecidir = pr => { const d = disponible(pr); return d != null && sumaLleva(pr) - d > 0.0001; };
const isEK = pr => pr.um === 'EK';
const pesosDe = (pr, p) => (cliRep(pr, p).pesos || []);
const kgCli = (pr, a) => pesosDe(pr, a.p).slice(0, Math.round(lleva(pr, a))).reduce((s, x) => s + (Number(x) || 0), 0);
const kgProd = pr => pr.a.reduce((s, a) => s + kgCli(pr, a), 0);
const piezasPesadas = (pr, a) => pesosDe(pr, a.p).slice(0, Math.round(lleva(pr, a))).filter(x => x != null && x > 0).length;
const isIssue1 = pr => { const r = R(pr); return r.estado === 'no' || r.estado === 'parcial' || !!(r.nota && r.nota.trim()); };
// Filas de reparto que ve el usuario (todas o solo sus clientes)
const filasVisibles = pr => ambito[2] === 'mios' && esChofer() ? pr.a.filter(a => esMio(a.p)) : pr.a;
const prodListo = (pr, filas) => (filas || pr.a).every(a => lineaLista(pr, a));

function estadoRecChip(pr) {
  const s = est(pr), d = disponible(pr);
  if (!s) return '<span class="chip-st">Sin recoger</span>';
  if (s === 'si') return '<span class="chip-st ok">Recogido completo</span>';
  if (s === 'no') return '<span class="chip-st bad">No hay en proveedor</span>';
  return `<span class="chip-st warn">Recogidos ${fmtQ(d)} de ${fmtQ(pr.q)}</span>`;
}

/* ================= 1 RECOGIDA ================= */
function grupos() { if (!dia) return []; const gs = [], idx = {}; dia.productos.forEach(pr => { if (!(pr.g in idx)) { idx[pr.g] = gs.length; gs.push({ g: pr.g, items: [] }); } gs[idx[pr.g]].items.push(pr); }); return gs; }
function emptyHTML() {
  const ult = dias[0];
  const verUlt = ult && ult.id !== fechaSel ? `<p><button class="btn ghost" type="button" data-ver="${esc(ult.id)}">Ver el último día cargado (${diaF(ult.id)} ${fmtF(ult.id)})</button></p>` : '';
  if (fechaSel === hoy()) return `<div class="empty"><h2>La lista de hoy aún no está cargada</h2><p>${diaF(fechaSel)} ${fmtF(fechaSel)}. En cuanto lleguen los PDF del día aparecerá aquí sola, no hace falta recargar.</p>${verUlt}</div>`;
  return `<div class="empty"><h2>No hay datos de este día</h2><p>Cuando se carguen los PDF del día aparecerán aquí.</p>${verUlt}</div>`;
}
document.addEventListener('click', e => { const b = e.target.closest('[data-ver]'); if (b) selectFecha(b.dataset.ver); });

const abiertos1 = new Set(); // proveedores abiertos en Recogida (empiezan cerrados)
function buildRecogida() {
  const root = $('#lista1');
  if (!dia) { root.innerHTML = emptyHTML(); return; }
  root.innerHTML = grupos().map(gr => `
    <section class="sec${abiertos1.has(gr.g) ? '' : ' closed'}" data-g="${esc(gr.g)}">
      <div class="sec-h"><button class="tog" type="button" aria-expanded="${abiertos1.has(gr.g)}"><span class="tt"><span class="name">Proveedor ${esc(gr.g)} <span class="alm-chof"></span></span><span class="cnt"></span></span><span class="car">▾</span></button></div>
      <div class="items">${gr.items.map(itemHTML).join('')}</div>
      <div class="sec-f">${btnAlbaran(gr.g)}<button class="allok" type="button" data-allok="${esc(gr.g)}">Marcar todo «Tengo»</button><button class="sig" type="button" data-sig="${esc(gr.g)}">Siguiente →</button></div>
    </section>`).join('');
  refreshRecogida();
}
function itemHTML(pr) {
  return `<article class="item" id="it-${esc(pr.k)}" data-k="${esc(pr.k)}">
    <div class="row1"><span class="code">${esc(pr.c)}</span><span class="qty"><b>${fmtQ(pr.q)}</b> ${isEK(pr) ? '<span class="um ek">EK · piezas</span>' : 'uds'}</span></div>
    <p class="desc">${esc(pr.d)}</p>${pr.extra ? `<div class="meta">${chipExtra(pr.q, pr.extra)}</div>` : ''}
    <div class="acts">
      <button type="button" class="b-si" data-a="si" aria-pressed="false">Tengo</button>
      <button type="button" class="b-parcial" data-a="parcial" aria-pressed="false">Faltan algunas</button>
      <button type="button" class="b-no" data-a="no" aria-pressed="false">No hay</button>
    </div>
    <div class="extra">
      <div class="quedan" hidden>Hay
        <span class="step"><button type="button" data-st="-1" aria-label="Menos">−</button><input id="q-${esc(pr.k)}" type="number" inputmode="decimal" min="0" max="${pr.q}" step="1" aria-label="Unidades que hay"><button type="button" data-st="1" aria-label="Más">+</button></span>
        de ${fmtQ(pr.q)}
      </div>
      <div class="nota" hidden><input id="n-${esc(pr.k)}" type="text" placeholder="Anotación / incidencia" aria-label="Anotación"></div>
    </div>
    <button type="button" class="add-nota">+ Añadir nota</button>
    <span class="who" hidden></span>
  </article>`;
}
function refreshItem(pr) {
  const el = document.getElementById('it-' + pr.k); if (!el) return;
  const m = R(pr), s = m.estado || null;
  el.classList.toggle('st-si', s === 'si'); el.classList.toggle('st-parcial', s === 'parcial'); el.classList.toggle('st-no', s === 'no');
  el.querySelectorAll('.acts button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.a === s)));
  const qd = el.querySelector('.quedan'), qi = qd.querySelector('input');
  qd.hidden = s !== 'parcial';
  if (document.activeElement !== qi) qi.value = m.quedan == null ? '' : m.quedan;
  const nd = el.querySelector('.nota'), ni = nd.querySelector('input');
  const show = s === 'no' || s === 'parcial' || !!m.nota || el.dataset.notaOpen === '1';
  nd.hidden = !show; el.querySelector('.add-nota').hidden = show;
  if (document.activeElement !== ni) ni.value = m.nota || '';
  const who = el.querySelector('.who');
  if (s && m.nombre) { who.hidden = false; who.textContent = 'Marcado por ' + m.nombre + (m.ts ? ' · ' + new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''); } else who.hidden = true;
  // Busca por código, nombre o almacén (siglas del proveedor: «rb» encuentra todo RB). Sin tildes ni mayúsculas.
  const q = sinTildes(busq[1]);
  const okQ = !q || sinTildes(pr.c).includes(q) || sinTildes(pr.d).includes(q) || sinTildes(pr.g).startsWith(q);
  const f = filtro[1];
  const okF = f === 'todos' || (f === 'pend' && !s) || (f === 'falt' && isIssue1(pr));
  el.hidden = !(okQ && okF);
}
function refreshRecogida() {
  if (!dia) return;
  dia.productos.forEach(refreshItem);
  const soloMios = ambito[1] === 'mios' && esChofer();
  const mios = misAlmacenes();
  document.querySelectorAll('#lista1 .sec').forEach(sec => {
    const g = sec.dataset.g, its = dia.productos.filter(i => i.g === g);
    const done = its.filter(est).length, comp = done === its.length;
    sec.querySelector('.cnt').textContent = comp ? `✓ Completo · ${its.length} revisados` : `${done} de ${its.length} revisados`;
    sec.querySelector('.alm-chof').innerHTML = chipChof(chofAlm(g));
    sec.classList.toggle('completo', comp);
    sec.querySelector('.allok').hidden = comp;
    sec.hidden = (soloMios && !mios.includes(g)) || !its.some(i => !document.getElementById('it-' + i.k).hidden);
  });
  const av = $('#aviso1');
  av.hidden = !(soloMios && dia);
  if (soloMios) av.innerHTML = mios.length ? `Tus almacenes hoy: <b>${mios.map(esc).join(', ')}</b>.` : 'Hoy todavía no tienes almacenes asignados. Pide a la oficina que te los asigne, o toca <b>Todos</b>.';
}
const pendRec = {};
function saveRec(pr, patch) {
  if (!fecha) return;
  const antes = grupoListo(1, pr.g);
  const next = { ...R(pr), ...patch, codigo: pr.c, ...firma() };
  const clear = !next.estado && !(next.nota && next.nota.trim());
  if (clear) delete rec[pr.k]; else rec[pr.k] = next;
  refreshAll();
  if (!antes && grupoListo(1, pr.g)) programarSiguiente(1, pr.g);
  const ref = doc(db, 'dias', fecha, 'recogida', pr.k);
  pendRec[pr.k] = (pendRec[pr.k] || Promise.resolve()).then(() => clear ? deleteDoc(ref) : setDoc(ref, next)).catch(errGuardar);
}
const prodByK = k => dia && dia.productos.find(i => i.k === k);

$('#lista1').addEventListener('click', e => {
  const sec = e.target.closest('.sec'); const tog = e.target.closest('.tog');
  if (tog) { setOpen(1, sec.dataset.g, sec.classList.contains('closed')); return; }
  const ok = e.target.closest('[data-allok]');
  if (ok) { dia.productos.filter(i => i.g === ok.dataset.allok && !est(i)).forEach(i => saveRec(i, { estado: 'si' })); return; }
  const sg = e.target.closest('[data-sig]');
  if (sg) { siguiente(1, sg.dataset.sig, false); return; }
  const el = e.target.closest('.item'); if (!el) return;
  const pr = prodByK(el.dataset.k); if (!pr) return;
  const a = e.target.closest('[data-a]');
  if (a) {
    const nv = est(pr) === a.dataset.a ? null : a.dataset.a;
    const patch = { estado: nv };
    if (nv !== 'parcial') patch.quedan = null; else if (R(pr).quedan == null) patch.quedan = Math.max(0, Math.floor(pr.q) - 1);
    saveRec(pr, patch);
    if (nv === 'parcial') setTimeout(() => { const i = el.querySelector('.quedan input'); if (i) { i.focus(); i.select(); } }, 50);
    return;
  }
  const st = e.target.closest('[data-st]');
  if (st) { let v = Number(R(pr).quedan ?? 0) + Number(st.dataset.st); v = Math.min(Math.max(0, v), pr.q); if (v >= pr.q) { saveRec(pr, { estado: 'si', quedan: null }); return; } saveRec(pr, { quedan: v }); return; }
  if (e.target.closest('.add-nota')) { el.dataset.notaOpen = '1'; refreshItem(pr); el.querySelector('.nota input').focus(); }
});
$('#lista1').addEventListener('change', e => {
  const el = e.target.closest('.item'); if (!el) return; const pr = prodByK(el.dataset.k); if (!pr) return;
  if (e.target.matches('.quedan input')) {
    const v = e.target.value === '' ? null : Number(e.target.value);
    if (v != null && (isNaN(v) || v < 0)) { toast('Escribe un número de 0 a ' + fmtQ(pr.q)); refreshItem(pr); return; }
    if (v != null && v >= pr.q) { saveRec(pr, { estado: 'si', quedan: null }); return; }
    saveRec(pr, { quedan: v });
  }
  if (e.target.matches('.nota input')) saveRec(pr, { nota: e.target.value.trim() });
});

/* ================= 2 CLIENTES ================= */
// Cliente con sus productos desplegados (solo uno a la vez; solo consulta).
let cliAbierto = null;
const recMini = pr => {
  const s = est(pr);
  if (!s) return '<span class="rm">— Sin recoger</span>';
  if (s === 'si') return '<span class="rm ok">✓ Recogido</span>';
  if (s === 'no') return '<span class="rm bad">✕ No hay</span>';
  return '<span class="rm warn">⚠ Faltan</span>';
};
// En la tarjeta del cliente: «Cliente extra» si no venía en el PDF, o «Tiene extras».
const cliExtra = c => c.pedidos.some(p => (cliBy[p] || {}).extra) ? '<span class="chip-st tag-extra">＋ Cliente extra</span>'
  : dia && dia.productos.some(pr => pr.a.some(a => a.extra && c.pedidos.includes(a.p))) ? '<span class="chip-st tag-extra">＋ Tiene extras</span>' : '';
function productosClienteHTML(c) {
  const gs = [];
  grupos().forEach(gr => {
    const filas = [];
    gr.items.forEach(pr => {
      const as = pr.a.filter(a => c.pedidos.includes(a.p));
      if (!as.length) return;
      const pide = as.reduce((s, a) => s + a.q, 0), lle = as.reduce((s, a) => s + lleva(pr, a), 0), ex = as.reduce((s, a) => s + (a.extra || 0), 0);
      const um = isEK(pr) ? 'EK' : (pr.um || 'UNIDAD');
      const difiere = Math.abs(lle - pide) > 0.0001;
      // Productos al peso: lo que manda son los kilos que se le llevan (lo mismo que sale en el ticket).
      let qHTML = `<b>${fmtQ(pide)}</b> ${esc(um)}${difiere ? `<small class="lleva">lleva ${fmtQ(lle)}</small>` : ''}`;
      if (isEK(pr) && lle > 0) {
        const kg = as.reduce((s, a) => s + kgCli(pr, a), 0), pesadas = as.reduce((s, a) => s + piezasPesadas(pr, a), 0), faltan = Math.round(lle) - pesadas;
        const pz = `${fmtQ(lle)} pz${difiere ? ` · pidió ${fmtQ(pide)}` : ''}`;
        qHTML = kg > 0
          ? `<b>${fmtKg(kg)}</b><small class="pz">${pz}</small>${faltan > 0 ? `<small class="sinpeso">falta ${faltan} peso${faltan === 1 ? '' : 's'}</small>` : ''}`
          : `<b>${fmtQ(lle)}</b> pz<small class="sinpeso">sin pesar</small>${difiere ? `<small class="pz">pidió ${fmtQ(pide)}</small>` : ''}`;
      }
      filas.push(`<li><span class="code">${esc(pr.c)}</span><span class="d">${esc(pr.d)}</span><span class="q">${qHTML}${ex ? `<small class="tag-extra">＋ ${txtExtra(pide, ex)}</small>` : ''}</span>${recMini(pr)}</li>`);
    });
    if (filas.length) gs.push(`<div class="cp-g"><div class="cp-h">${esc(gr.g)}${chofAlm(gr.g) ? ' · ' + esc(nombreDe(chofAlm(gr.g))) : ''}</div><ul>${filas.join('')}</ul></div>`);
  });
  return `<div class="cli-prods">${gs.join('') || '<p class="hint">Este cliente no tiene productos.</p>'}</div>`;
}
// Resumen compacto (11/12/2026): una línea por cliente bajo el selector de chóferes (verde = entregado, rojo = pendiente).
// Usa los mismos clientes que se ven abajo; al tocar una línea baja a su panel (id por nº de cliente + pedidos) y lo resalta.
const CLAVE_RES3 = 'clientes-resumen-plegado';
let res3Plegado = (() => { try { return localStorage.getItem(CLAVE_RES3) === '1'; } catch (x) { return false; } })();
let flash3 = null; // { id, hasta }: el panel resaltado sigue resaltado aunque la lista se vuelva a pintar
const idPanel3 = c => 'cli-' + c.n + '-' + c.pedidos.join('-');
function renderResumen3(vis, f, nomSel) {
  const box = $('#resumen3');
  if (!vis.length) { box.hidden = true; box.innerHTML = ''; return; }
  const hechos = vis.filter(c => entregaHecha(c.n)).length, pend = vis.length - hechos;
  const linea = c => {
    const e = entregaHecha(c.n), ch = chofCli(c.n);
    const punto = f === 'todos' ? `<span class="pt" style="--c:${esc(ch ? colorDe(ch) : 'var(--line)')}" title="${esc(ch ? nombreDe(ch) : 'Sin asignar')}"></span>` : '';
    return `<li><button type="button" class="${e ? 'si' : 'no'}" data-ir3="${esc(idPanel3(c))}"><span class="ic">${e ? '✓' : '●'}</span>${punto}<span class="nm">${esc(c.nombre)}</span><span class="n">${esc(c.n)}</span><span class="st">${e ? 'Entregado' + (e.hora ? ' ' + esc(e.hora) : '') : 'Pendiente'} ›</span></button></li>`;
  };
  box.hidden = false;
  box.innerHTML = `<div class="res3-h"><span class="lbl">Resumen · ${esc(f === 'todos' ? 'Todos' : nomSel)}</span><button type="button" class="res3-pleg" data-res3-pleg aria-expanded="${!res3Plegado}">${res3Plegado ? 'Mostrar' : 'Ocultar'}</button></div>
    <div class="res3-cnt"><div><span>Asignados</span><b>${vis.length}</b></div><div class="ok"><span>Entregados</span><b>${hechos}</b></div><div class="no"><span>Pendientes</span><b>${pend}</b></div></div>`
    + (res3Plegado ? '' : `<div class="res3-barra" aria-hidden="true"><i style="width:${(hechos / vis.length * 100).toFixed(1)}%"></i></div>
    <ul class="res3-lin">${vis.map(linea).join('')}</ul><p class="hint">Toca un cliente para ir a su panel.</p>`);
}
function irA3(el) {
  const h = (document.querySelector('header')?.offsetHeight || 0) + 8; // la cabecera es fija arriba
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - h, behavior: 'smooth' });
}
$('#resumen3').addEventListener('click', e => {
  if (e.target.closest('[data-res3-pleg]')) {
    res3Plegado = !res3Plegado; try { localStorage.setItem(CLAVE_RES3, res3Plegado ? '1' : '0'); } catch (x) { /* */ }
    renderClientes(); return;
  }
  const b = e.target.closest('[data-ir3]'); if (!b) return;
  const id = b.dataset.ir3, el = document.getElementById(id); if (!el) return;
  flash3 = { id, hasta: Date.now() + 2000 };
  el.classList.remove('flash3'); void el.offsetWidth; el.classList.add('flash3');
  irA3(el);
  setTimeout(() => { if (flash3 && flash3.id === id && Date.now() >= flash3.hasta - 50) flash3 = null; document.getElementById(id)?.classList.remove('flash3'); }, 2000);
});
function renderClientes() {
  const root = $('#lista3'), cont = $('#cuenta-chof'), banda = $('#filtrando3');
  if (!dia) { root.innerHTML = emptyHTML(); cont.hidden = true; banda.hidden = true; $('#resumen3').hidden = true; return; }
  const cls = clientesDia();
  const lineasDe = c => dia.productos.reduce((s, pr) => s + pr.a.filter(a => c.pedidos.includes(a.p)).length, 0);
  const almsDe = c => [...new Set(dia.productos.filter(pr => pr.a.some(a => c.pedidos.includes(a.p))).map(pr => pr.g))];
  // contador por chófer
  const cuenta = {}; let sin = 0;
  cls.forEach(c => { const ch = chofCli(c.n); if (ch) cuenta[ch] = (cuenta[ch] || 0) + 1; else sin++; });
  cont.hidden = false;
  // Si el chófer elegido ya no existe (borrado de la lista de usuarios), se vuelve a «Todos».
  if (!['todos', 'sin'].includes(filtro[3]) && choferes().length && !choferes().some(ch => ch.uid === filtro[3])) filtro[3] = 'todos';
  const f = filtro[3], esYo = uid => esChofer() && yo && uid === yo.uid;
  const nomF = uid => nombreDe(uid) + (esYo(uid) ? ' (tú)' : '');
  const boton = (key, txt, n, cls, color) => `<button type="button" class="cb${cls ? ' ' + cls : ''}" data-f3="${esc(key)}" aria-pressed="${f === key}"${color ? ` style="--c:${esc(color)}"` : ''}>${key === 'todos' ? '' : '<i></i>'}${esc(txt)} <b${key === 'sin' && n ? ' class="no"' : ''}>${n}</b></button>`;
  const lista = choferes().slice().sort((a, b) => (esYo(b.uid) ? 1 : 0) - (esYo(a.uid) ? 1 : 0)); // el chófer, el primero
  cont.innerHTML = `<span class="lbl">Clientes del día · ${cls.length}</span><div class="cuenta-b" role="group" aria-label="Ver clientes de">`
    + boton('todos', 'Todos', cls.length, 'todos')
    + lista.map(ch => boton(ch.uid, nomF(ch.uid), cuenta[ch.uid] || 0, esUrgente(ch.uid) ? 'urgente' : '', colorDe(ch.uid))).join('')
    + boton('sin', 'Sin asignar', sin, 'sin') + '</div>';
  const urg = cuenta[URGENTE_UID] || 0;
  $('#aviso-urgente').hidden = !urg;
  if (urg) $('#aviso-urgente').innerHTML = `🚨 Hay <b>${urg}</b> cliente${urg === 1 ? '' : 's'} en <b>Urgente</b> esperando que alguien lo${urg === 1 ? '' : 's'} tome. ${esChofer() ? 'Toca «🚨 Urgente» arriba.' : ''}`;
  const q = busq[3].toLowerCase();
  const vis = cls.filter(c => {
    const ch = chofCli(c.n);
    const okF = (f === 'todos' || (f === 'sin' ? !ch : ch === f)) && (!prio3 || !!estadoPrio(c.n));
    const okQ = !q || c.nombre.toLowerCase().includes(q) || c.n.includes(q) || c.pedidos.some(p => p.includes(q));
    return okF && okQ;
  }).sort((a, b) => (esPrio(b.n) ? 1 : 0) - (esPrio(a.n) ? 1 : 0)); // los prioritarios, arriba
  const nomSel = f === 'sin' ? 'Sin asignar' : f === 'todos' ? '' : nomF(f);
  banda.hidden = f === 'todos';
  banda.innerHTML = f === 'todos' ? '' : `<div class="filtrando" style="--c:${f === 'sin' ? 'var(--muted)' : esc(colorDe(f))}"><span>Mostrando: <b>${esc(nomSel)}</b>${prio3 ? ' · ⚡ Prioridad' : ''} · ${vis.length} cliente${vis.length === 1 ? '' : 's'}</span><button type="button" data-f3="todos">✕ Ver todos</button></div>`;
  renderResumen3(vis, f, nomSel);
  if (!vis.length) {
    const msg = q || prio3 ? 'No hay clientes que coincidan.'
      : f === 'sin' ? '✓ Todos los clientes tienen chófer.'
      : esUrgente(f) ? 'No hay nadie en Urgente ahora mismo.'
      : esYo(f) ? 'Todavía no has tomado clientes. Toca «Sin asignar» arriba y luego «Lo llevo yo».'
      : f === 'todos' ? 'No hay clientes que coincidan.' : `${nombreDe(f)} no tiene clientes hoy.`;
    root.innerHTML = `<div class="empty"><p>${esc(msg)}</p></div>`; return;
  }
  const opts = (sel, txt) => `<option value="">${txt}</option>` + choferes().filter(ch => ch.uid !== sel).map(ch => `<option value="${esc(ch.uid)}">${esc(ch.nombre)}</option>`).join('');
  root.innerHTML = vis.map(c => {
    const ch = chofCli(c.n), mio = yo && ch === yo.uid, alms = almsDe(c);
    let acc = '';
    if (!ch || esUrgente(ch)) acc = (esChofer() ? `<button type="button" class="btn sm${esUrgente(ch) ? ' urgente' : ''}" data-tomar="${esc(c.n)}">${esUrgente(ch) ? '🚨 Lo tomo yo' : 'Lo llevo yo'}</button>` : '')
      + (esUrgente(ch) && (esChofer() || esOficina()) ? `<button type="button" class="btn ghost sm" data-soltar="${esc(c.n)}">Sacar de Urgente</button>` : '')
      + (esOficina() ? `<select class="pasar" data-n="${esc(c.n)}" aria-label="Asignar a">${opts(ch, 'Asignar a…')}</select>` : '');
    // Quien lleva el cliente (o la oficina) puede dejarlo en Urgente si no lo puede entregar, para que otro lo tome.
    else if (mio || esOficina()) acc = `<button type="button" class="btn sm urgente" data-urgente="${esc(c.n)}">🚨 Pasar a Urgente</button><button type="button" class="btn ghost sm" data-soltar="${esc(c.n)}">Soltar</button><select class="pasar" data-n="${esc(c.n)}" aria-label="Pasar a">${opts(ch, 'Pasar a…')}</select>`;
    const est3 = estadoPrio(c.n), prio = est3 === 'activa';
    const chipPrio = est3 === 'activa' ? `<span class="chip-st prio">⚡ ${valPrio(c.n) === 'siempre' ? 'Prioridad siempre' : 'Prioridad hoy'}</span>`
      : est3 === 'manana' ? '<span class="chip-st prio">⚡ Prioridad el próximo día</span>' : '';
    const menu = prioMenu === c.n ? `<div class="prio-menu">
        <button type="button" class="btn sm" data-prio-set="prox" data-n="${esc(c.n)}">⚡ Solo el próximo día</button>
        <button type="button" class="btn sm" data-prio-set="siempre" data-n="${esc(c.n)}">⚡ Siempre</button>
        ${est3 ? `<button type="button" class="btn ghost sm" data-prio-set="" data-n="${esc(c.n)}">Quitar prioridad</button>` : ''}
        <button type="button" class="btn ghost sm" data-prio-cerrar="1">Cancelar</button>
      </div>` : '';
    const abierto = cliAbierto === c.n;
    const flash = flash3 && flash3.id === idPanel3(c) && Date.now() < flash3.hasta;
    return `<article class="clie${ch ? ' asignado' : ''}${prio ? ' prio' : ''}${abierto ? ' abierto' : ''}${flash ? ' flash3' : ''}" id="${esc(idPanel3(c))}" data-cli="${esc(c.n)}" style="--c:${esc(ch ? colorDe(ch) : 'var(--line)')}">
      <div class="row1"><span class="code">Cliente ${esc(c.n)} · Pedido${c.pedidos.length > 1 ? 's' : ''} ${c.pedidos.map(esc).join(', ')}</span><button type="button" class="prio-b${est3 ? ' on' : ''}" data-prio="${esc(c.n)}" aria-pressed="${!!est3}" title="Prioridad">⚡</button></div>
      <p class="desc">${esc(c.nombre)}</p>
      <div class="meta">${chipPrio}${cliExtra(c)}<span class="chip-st">${lineasDe(c)} productos</span>${alms.map(g => `<span class="chip-st" title="Almacén ${esc(g)}">${esc(g)}${chofAlm(g) ? ' · ' + esc(nombreDe(chofAlm(g)).split(' ')[0]) : ''}</span>`).join('')}</div>${menu}
      <button type="button" class="ver-prods" data-ver-prods="${esc(c.n)}" aria-expanded="${abierto}">${abierto ? '▴ Ocultar productos' : '▾ Ver productos'}</button>
      ${abierto ? productosClienteHTML(c) : ''}
      ${yo ? (entregaHecha(c.n)
        ? `<div class="ent-sello-c${entOtro(entregaHecha(c.n)) ? ' otro' : ''}"><img src="${esc(entregaHecha(c.n).firma)}" alt="Firma"><span>✓ Entregado ${esc(entregaHecha(c.n).hora)} · ${esc(entregaHecha(c.n).nombre)}${(entregaHecha(c.n).historial || []).some(x => x.accion === 'corregida') ? ' · corregida' : ''}${facTxt(entregaHecha(c.n)) ? `<br>${esc(facTxt(entregaHecha(c.n)))}` : ''}${pagoTxt(entregaHecha(c.n)) ? `<br>${esc(pagoTxt(entregaHecha(c.n)))}` : ''}${entOtro(entregaHecha(c.n)) ? `<br><small>Confirmó ${esc(entregaHecha(c.n).nombre)} · el cliente lo lleva ${esc(entregaHecha(c.n).chofer || nombreDe(entregaHecha(c.n).choferUid))}</small>` : ''}</span></div>
           <button type="button" class="btn ghost sm ent-b" data-entrega="${esc(c.n)}">Ver entrega firmada</button>`
        : `<button type="button" class="btn ghost sm ent-b" data-entrega="${esc(c.n)}">🧾 Confirmar entrega</button>`) : ''}
      <div class="clie-f">${chipChof(ch)}<span class="acc">${acc}</span></div>
      <button type="button" class="volver3" data-volver3>↑ Volver al resumen</button>
    </article>`;
  }).join('');
}
// Botones de la tarjeta «Clientes del día» y «✕ Ver todos»: un solo filtro a la vez (más ⚡ Prioridad encima).
function elegirFiltro3(e) {
  const b = e.target.closest('[data-f3]'); if (!b) return;
  filtro[3] = filtro[3] === b.dataset.f3 ? 'todos' : b.dataset.f3; // tocar el elegido otra vez quita el filtro
  guardarFiltro3(); renderClientes();
}
$('#cuenta-chof').addEventListener('click', elegirFiltro3);
$('#filtrando3').addEventListener('click', elegirFiltro3);
$('#prio3').addEventListener('click', () => { prio3 = !prio3; syncSeg(); renderClientes(); });
async function asignarCliente(n, para, { soloSiLibre = false } = {}) {
  const ref = doc(db, 'dias', fecha, 'asignaciones', String(n));
  try {
    await runTransaction(db, async tx => {
      const s = await tx.get(ref); const cur = s.exists() ? s.data() : null;
      const dueño = cur && cur.chofer;
      const libre = !dueño || esUrgente(dueño); // en Urgente, cualquiera lo puede tomar
      if (!libre && soloSiLibre && dueño !== yo.uid) { const e = new Error('ocupado'); e.code = 'ocupado'; e.quien = dueño; throw e; }
      if (!libre && !soloSiLibre && dueño !== yo.uid && !esOficina()) { const e = new Error('ocupado'); e.code = 'ocupado'; e.quien = dueño; throw e; }
      if (para) tx.set(ref, { chofer: para, ...firma() }); else tx.delete(ref);
    });
    return true;
  } catch (e) { if (e.code === 'ocupado') toast('Ya lo tiene ' + nombreDe(e.quien)); else errGuardar(e); return false; }
}
$('#lista3').addEventListener('click', async e => {
  if (e.target.closest('[data-volver3]')) { const r = $('#resumen3'); if (!r.hidden) irA3(r); else window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  const t = e.target.closest('[data-tomar]');
  if (t) { t.disabled = true; if (await asignarCliente(t.dataset.tomar, yo.uid, { soloSiLibre: true })) toast('✓ Cliente asignado a ti'); t.disabled = false; return; }
  const ps = e.target.closest('[data-prio-set]');
  if (ps) { setPrio(ps.dataset.n, ps.dataset.prioSet); return; }
  if (e.target.closest('[data-prio-cerrar]')) { prioMenu = null; renderClientes(); return; }
  const pb = e.target.closest('[data-prio]');
  if (pb) { prioMenu = prioMenu === pb.dataset.prio ? null : pb.dataset.prio; renderClientes(); return; }
  const u = e.target.closest('[data-urgente]');
  if (u) { u.disabled = true; if (await asignarCliente(u.dataset.urgente, URGENTE_UID)) toast('🚨 Queda en Urgente: otro chófer lo puede tomar'); u.disabled = false; return; }
  const s = e.target.closest('[data-soltar]');
  if (s) { if (await asignarCliente(s.dataset.soltar, null)) toast('Cliente liberado'); return; }
  const en = e.target.closest('[data-entrega]');
  if (en) { abrirEntregaCli(en.dataset.entrega); return; }
  // Tocar la tarjeta (fuera de botones, selector y de la lista ya abierta) despliega sus productos.
  if (e.target.closest('button:not([data-ver-prods]), select, .prio-menu, .cli-prods')) return;
  const card = e.target.closest('[data-cli]');
  if (card) { cliAbierto = cliAbierto === card.dataset.cli ? null : card.dataset.cli; renderClientes(); }
});
$('#lista3').addEventListener('change', async e => {
  const s = e.target.closest('.pasar'); if (!s || !s.value) return;
  const para = s.value; s.disabled = true;
  if (await asignarCliente(s.dataset.n, para)) toast('✓ Asignado a ' + nombreDe(para));
  s.disabled = false;
});

/* ================= 3 REPARTO ================= */
const cache2 = {};
const abiertos2 = new Set(); // proveedores abiertos en Reparto (empiezan cerrados)
function buildReparto() {
  const root = $('#lista2');
  if (!dia) { root.innerHTML = emptyHTML(); return; }
  root.innerHTML = grupos().map(gr => `
    <section class="sec${abiertos2.has(gr.g) ? '' : ' closed'}" data-g="${esc(gr.g)}">
      <div class="sec-h"><button class="tog" type="button" aria-expanded="${abiertos2.has(gr.g)}"><span class="tt"><span class="name">Proveedor ${esc(gr.g)} <span class="alm-chof"></span></span><span class="cnt"></span></span><span class="car">▾</span></button></div>
      <div class="items">${gr.items.map(pr => `<article class="prod" id="r-${esc(pr.k)}" data-k="${esc(pr.k)}"></article>`).join('')}</div>
      <div class="sec-f"><button class="allok" type="button" data-allsep="${esc(gr.g)}">Marcar todo «Separado»</button><button class="sig" type="button" data-sig="${esc(gr.g)}">Siguiente →</button></div>
    </section>`).join('');
  Object.keys(cache2).forEach(k => delete cache2[k]);
  refreshReparto();
}
function prodHTML(pr, filas) {
  const d = disponible(pr), sum = sumaLleva(pr), ek = isEK(pr), todos = filas.length === pr.a.length, bloq = bloqueadoRev(pr);
  let alerta = '';
  if (corto(pr)) {
    const sobra = sum - d;
    alerta = sobra > 0.0001
      ? `<div class="alerta-box">Solo hay ${fmtQ(d)} de ${fmtQ(pr.q)}. Decide a quién le falta: quita ${fmtQ(sobra)} en «Lleva».</div>`
      : `<div class="alerta-box okb">Faltante repartido: ${fmtQ(d)} de ${fmtQ(pr.q)} asignados.</div>`;
  }
  const rows = filas.map(a => {
    const cl = cliBy[a.p] || { nombre: 'Pedido ' + a.p, n: '' };
    const lv = lleva(pr, a), ok = separado(pr, a.p), ch = chofPed(a.p);
    let row2 = '';
    if (corto(pr)) row2 += `<span class="small">Lleva</span><span class="step sm"><button type="button" data-lv="-1" aria-label="Menos">−</button><input class="lleva" type="number" inputmode="numeric" min="0" max="${a.q}" step="1" value="${lv}" aria-label="Lleva"${bloq ? ' disabled' : ''}><button type="button" data-lv="1" aria-label="Más">+</button></span><span class="small">de ${fmtQ(a.q)}</span>`;
    if (ek && lv > 0) {
      const ps = pesosDe(pr, a.p); const n = Math.round(lv);
      row2 += `<div class="pesos">${Array.from({ length: n }, (_, i) => `<input class="peso" data-i="${i}" type="text" inputmode="decimal" placeholder="kg ${i + 1}" value="${ps[i] != null ? String(ps[i]).replace('.', ',') : ''}" aria-label="Peso pieza ${i + 1}"${bloq ? ' disabled' : ''}>`).join('')}<span class="kg">= ${fmtKg(kgCli(pr, a))}</span></div>`;
    }
    return `<div class="cli${ok ? ' sep' : ''}${prioPed(a.p) ? ' prio' : ''}" data-p="${esc(a.p)}">
      <div class="cn">${prioPed(a.p) ? '⚡ ' : ''}${esc(cl.nombre)}<small>Pedido ${esc(a.p)} · ${fmtQ(a.q)} ${ek ? 'pzs' : 'uds'}${lv !== a.q ? ` · lleva ${fmtQ(lv)}` : ''}</small>${chipExtra(a.q, a.extra)}${ambito[2] === 'todos' || !esChofer() ? chipChof(ch) : ''}</div>
      ${lv === 0 && !ok ? '<span class="chip-st bad">No lleva</span>' : `<button type="button" class="sepb" aria-pressed="${ok}"${bloq ? ' aria-disabled="true"' : ''}>${ok ? '✓ Separado' : 'Separar'}</button>`}
      ${row2 ? `<div class="row2">${row2}</div>` : ''}
    </div>`;
  }).join('');
  return `<div class="row1"><span class="code">${esc(pr.c)}</span><span class="qty"><b>${fmtQ(pr.q)}</b> ${ek ? '<span class="um ek">EK · piezas</span>' : 'uds'}</span></div>
    <p class="desc">${esc(pr.d)}</p>
    <div class="meta">${estadoRecChip(pr)}${chipExtra(pr.q, pr.extra)}${ek ? `<span class="chip-st">${fmtKg(kgProd(pr))} en total</span>` : ''}<span class="chip-st">${todos ? pr.a.length + ' cliente' + (pr.a.length === 1 ? '' : 's') : filas.length + ' de ' + pr.a.length + ' clientes son tuyos'}</span></div>
    ${revisionHTML(pr)}${alerta}<div class="clis">${rows}</div>`;
}
// Franja de revisión de oficina en cada producto de Reparto.
function revisionHTML(pr) {
  const r = revi[pr.k] || {}, e = r.estado, quien = r.nombre ? `${esc(r.nombre)} · ${horaCan(r.ts)}` : '';
  const btn = (v, txt, cls = 'ghost') => `<button type="button" class="btn ${cls} sm" data-rev="${v}">${txt}</button>`;
  if (e === 'revision') return `<div class="rev-box en"><span><b>🟡 En revisión (oficina)</b><small>${quien}${esOficina() ? '' : ' · Espera a que oficina lo marque como revisado para separarlo.'}</small></span>`
    + (esOficina() ? `<span class="btnrow">${btn('revisado', '✓ Revisado', '')}${btn('quitar', 'Quitar')}</span>` : '') + '</div>';
  if (e === 'revisado') return `<div class="rev-box ok"><span><b>✓ Revisado por oficina</b><small>${quien}</small></span>`
    + (esOficina() ? `<span class="btnrow">${btn('revision', '🟡 Revisar')}${btn('quitar', 'Quitar')}</span>` : '') + '</div>';
  return esOficina() ? `<div class="rev-of">${btn('revision', '🟡 Revisar')}</div>` : '';
}
function marcarRevision(pr, v) {
  if (!esOficina() || !fecha) return;
  const ref = doc(db, 'dias', fecha, 'revision', pr.k), cur = revi[pr.k] || {}, f = firma();
  if (v === 'quitar') { delete revi[pr.k]; deleteDoc(ref).catch(errGuardar); toast('Revisión quitada'); }
  else {
    // Al marcar «Revisado» se guarda también quién lo puso en revisión (para Control de tiempos).
    const nuevo = { estado: v, codigo: pr.c, nombre: f.nombre, uid: f.uid, ts: f.ts, ...(v === 'revisado' && cur.estado === 'revision' ? { inicio: { nombre: cur.nombre, uid: cur.uid, ts: cur.ts } } : {}) };
    revi[pr.k] = nuevo; setDoc(ref, nuevo).catch(errGuardar);
    toast(v === 'revision' ? '🟡 En revisión: los chóferes no pueden separarlo' : '✓ Revisado: ya se puede separar');
  }
  refreshAll();
}
function refreshReparto() {
  if (!dia) return;
  const q = busq[2].toLowerCase(), f = filtro[2];
  dia.productos.forEach(pr => {
    const el = document.getElementById('r-' + pr.k); if (!el) return;
    const filas = filasVisibles(pr);
    if (!filas.length) { el.hidden = true; return; }
    const html = prodHTML(pr, filas);
    if (cache2[pr.k] !== html) {
      if (el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') el.dataset.dirty = '1';
      else { el.innerHTML = html; cache2[pr.k] = html; el.dataset.dirty = ''; }
    }
    el.classList.toggle('done', prodListo(pr, filas)); el.classList.toggle('alerta', porDecidir(pr)); el.classList.toggle('nohay', est(pr) === 'no');
    el.classList.toggle('en-rev', enRevision(pr)); el.classList.toggle('revisado', revEst(pr) === 'revisado');
    const okQ = !q || pr.c.toLowerCase().includes(q) || pr.d.toLowerCase().includes(q) || filas.some(a => ((cliBy[a.p] || {}).nombre || '').toLowerCase().includes(q));
    const okF = f === 'todos' || (f === 'pend' && !prodListo(pr, filas)) || (f === 'falt' && corto(pr)) || (f === 'ek' && isEK(pr));
    el.hidden = !(okQ && okF);
  });
  document.querySelectorAll('#lista2 .sec').forEach(sec => {
    const g = sec.dataset.g, its = dia.productos.filter(i => i.g === g && filasVisibles(i).length);
    const done = its.filter(i => prodListo(i, filasVisibles(i))).length, comp = its.length > 0 && done === its.length;
    const nRev = its.filter(enRevision).length;
    sec.querySelector('.cnt').textContent = (comp ? `✓ Completo · ${its.length} productos separados` : `${done} de ${its.length} productos separados`) + (nRev ? ` · ${nRev} en revisión` : '');
    sec.querySelector('.alm-chof').innerHTML = chipChof(chofAlm(g));
    sec.classList.toggle('completo', comp);
    sec.querySelector('[data-allsep]').hidden = comp;
    sec.hidden = !its.some(i => !document.getElementById('r-' + i.k).hidden);
  });
  const soloMios = ambito[2] === 'mios' && esChofer();
  const av = $('#aviso2'); av.hidden = !(soloMios && dia);
  if (soloMios) { const n = clientesDia().filter(c => chofCli(c.n) === yo.uid).length; av.innerHTML = n ? `Ves solo tus <b>${n} cliente${n === 1 ? '' : 's'}</b>. Para ver todos, toca <b>Todos</b>.` : 'Todavía no tienes clientes. Tómalos en la pestaña <b>2 Clientes</b>.'; }
}
$('#lista2').addEventListener('focusout', e => {
  const el = e.target.closest('.prod');
  setTimeout(() => { if (el && el.dataset.dirty === '1' && !el.contains(document.activeElement)) refreshReparto(); }, 0);
});
const pendRep = {};
function saveRep(pr, p, patch) {
  if (!fecha) return;
  const antes = grupoListo(2, pr.g);
  const cur = rep[pr.k] || { cli: {} };
  const merged = { ...((cur.cli || {})[p] || {}), ...patch, ts: ahora(), por: yo ? yo.uid : null };
  rep[pr.k] = { ...cur, cli: { ...(cur.cli || {}), [p]: merged } };
  refreshAll();
  if (!antes && grupoListo(2, pr.g)) programarSiguiente(2, pr.g);
  const ref = doc(db, 'dias', fecha, 'reparto', pr.k);
  const body = { codigo: pr.c, ...firma(), cli: { [p]: merged } };
  pendRep[pr.k] = (pendRep[pr.k] || Promise.resolve()).then(() => setDoc(ref, body, { merge: true })).catch(errGuardar);
}
// «Marcar todo Separado»: solo las líneas sin novedad que la persona está viendo (un chófer en
// «Mis clientes» solo marca las de sus clientes). Quedan sin separar los productos con «No hay»,
// «Faltan algunas» o nota, y los EK sin todos los pesos.
const sinNovedad = pr => (!est(pr) || est(pr) === 'si') && !(R(pr).nota && R(pr).nota.trim()) && !porDecidir(pr);
const lineasSinNovedad = pr => !sinNovedad(pr) || enRevision(pr) ? [] : filasVisibles(pr).filter(a => !separado(pr, a.p) && lleva(pr, a) > 0
  && (!isEK(pr) || piezasPesadas(pr, a) >= Math.round(lleva(pr, a))));
function marcarTodoSeparado(g) {
  if (!fecha || !dia) return;
  const its = dia.productos.filter(i => i.g === g && filasVisibles(i).length);
  const lote = its.map(pr => ({ pr, as: lineasSinNovedad(pr) })).filter(x => x.as.length);
  const n = lote.reduce((s, x) => s + x.as.length, 0);
  if (!n) { toast('No hay líneas sin novedad por separar'); return; }
  const quedan = its.filter(pr => !prodListo(pr, filasVisibles(pr)) && !lote.some(x => x.pr === pr)).length;
  if (!confirm(`Proveedor ${g}: se marcarán ${n} línea${n === 1 ? '' : 's'} como separada${n === 1 ? '' : 's'}.` + (quedan ? `\n${quedan} producto${quedan === 1 ? '' : 's'} con novedad o en revisión quedan sin separar.` : ''))) return;
  const antes = grupoListo(2, g), f = firma();
  lote.forEach(({ pr, as }) => {
    const cur = rep[pr.k] || { cli: {} }, cli = { ...(cur.cli || {}) }, cambios = {};
    as.forEach(a => { cli[a.p] = { ...(cli[a.p] || {}), ok: true, ts: f.ts, por: f.uid }; cambios[a.p] = cli[a.p]; });
    rep[pr.k] = { ...cur, cli };
    const ref = doc(db, 'dias', fecha, 'reparto', pr.k);
    const body = { codigo: pr.c, ...f, cli: cambios };
    pendRep[pr.k] = (pendRep[pr.k] || Promise.resolve()).then(() => setDoc(ref, body, { merge: true })).catch(errGuardar);
  });
  refreshAll();
  toast(`${n} línea${n === 1 ? '' : 's'} marcada${n === 1 ? '' : 's'} como separada${n === 1 ? '' : 's'}`);
  if (!antes && grupoListo(2, g)) programarSiguiente(2, g);
}
function ctxRep(e) { const el = e.target.closest('.prod'); const row = e.target.closest('.cli'); if (!el || !row) return null; const pr = prodByK(el.dataset.k); const a = pr && pr.a.find(x => x.p === row.dataset.p); return pr && a ? { pr, a, row } : null; }
$('#lista2').addEventListener('click', e => {
  const tog = e.target.closest('.tog');
  if (tog) { const sec = tog.closest('.sec'); setOpen(2, sec.dataset.g, sec.classList.contains('closed')); return; }
  const sg = e.target.closest('[data-sig]');
  if (sg) { siguiente(2, sg.dataset.sig, false); return; }
  const as = e.target.closest('[data-allsep]');
  if (as) { marcarTodoSeparado(as.dataset.allsep); return; }
  const rv = e.target.closest('[data-rev]');
  if (rv) { const pr = prodByK(rv.closest('.prod').dataset.k); if (pr) marcarRevision(pr, rv.dataset.rev); return; }
  const c = ctxRep(e); if (!c) return;
  if (bloqueadoRev(c.pr) && e.target.closest('.sepb, [data-lv]')) { toast('🟡 Oficina lo está revisando: espera a que lo marque como revisado'); return; }
  if (e.target.closest('.sepb')) {
    const ok = !separado(c.pr, c.a.p);
    if (ok && isEK(c.pr) && piezasPesadas(c.pr, c.a) < Math.round(lleva(c.pr, c.a))) toast('Ojo: faltan pesos por escribir');
    saveRep(c.pr, c.a.p, { ok }); return;
  }
  const b = e.target.closest('[data-lv]');
  if (b) { let v = lleva(c.pr, c.a) + Number(b.dataset.lv); v = Math.min(Math.max(0, v), c.a.q); saveRep(c.pr, c.a.p, { lleva: v }); }
});
$('#lista2').addEventListener('change', e => {
  const c = ctxRep(e); if (!c) return;
  if (e.target.matches('.lleva')) { let v = Number(e.target.value); if (isNaN(v) || v < 0) v = 0; v = Math.min(v, c.a.q); saveRep(c.pr, c.a.p, { lleva: v }); }
  if (e.target.matches('.peso')) {
    const vals = [...c.row.querySelectorAll('.peso')].map(i => parseKg(i.value));
    if (vals.some(v => Number.isNaN(v))) { toast('Escribe el peso en kg, por ejemplo 2,350'); return; }
    if (vals.some(v => v != null && v > 50)) toast('Revisa el peso: parece muy alto');
    saveRep(c.pr, c.a.p, { pesos: vals });
  }
});

/* ================= 4 TRASPASOS ================= */
// Un traspaso: algo que recoge un chófer en su almacén y es para un cliente de otro chófer.
function traspasos() {
  if (!dia) return { lista: [], sinAlm: 0, sinCli: 0 };
  const lista = []; let sinAlm = 0, sinCli = 0;
  dia.productos.forEach(pr => {
    const A = chofAlm(pr.g);
    pr.a.forEach(a => {
      const lv = lleva(pr, a); if (lv <= 0) return;
      const B = chofPed(a.p);
      if (!A) { sinAlm++; return; }
      if (!B) { sinCli++; return; }
      if (A !== B) lista.push({ pr, a, lv, de: A, para: B, id: pr.k + '__' + a.p });
    });
  });
  return { lista, sinAlm, sinCli };
}
const trasOk = id => !!(tras[id] && tras[id].ok);

// ---- PDF imprimible de traspasos por chófer ----
function datosTrasChofer(uid) {
  const T = traspasos();
  return { dar: T.lista.filter(t => t.de === uid), recibir: T.lista.filter(t => t.para === uid) };
}
function totalesTras(items) {
  const ud = items.filter(t => !isEK(t.pr)).reduce((s, t) => s + t.lv, 0);
  const pz = items.filter(t => isEK(t.pr)).reduce((s, t) => s + t.lv, 0);
  return [ud ? `${fmtQ(ud)} uds` : null, pz ? `${fmtQ(pz)} pzs` : null].filter(Boolean).join(' · ') || '—';
}
function bloqueTrasHTML(de, para, items) {
  return `<table class="tb">
    <caption>${esc(nombreDe(de))} → ${esc(nombreDe(para))}</caption>
    <thead><tr><th>Artículo</th><th>Cant.</th><th>Cliente</th><th>Pedido</th></tr></thead>
    <tbody>${items.map(t => `<tr><td>${esc(t.pr.d)}</td><td>${fmtQ(t.lv)} ${isEK(t.pr) ? 'pzs' : 'uds'}</td><td>${esc((cliBy[t.a.p] || {}).nombre || '—')}</td><td>${esc(t.a.p)}</td></tr>`).join('')}
    <tr class="tot"><td colspan="4">Total: ${items.length} línea${items.length === 1 ? '' : 's'} · ${totalesTras(items)}</td></tr></tbody>
  </table>`;
}
function agruparPor(arr, key) { const m = new Map(); arr.forEach(t => { if (!m.has(t[key])) m.set(t[key], []); m.get(t[key]).push(t); }); return [...m.entries()]; }
function seccionTrasChofer(uid, saltoPagina) {
  const { dar, recibir } = datosTrasChofer(uid);
  let cuerpo = `<h2>Entrega</h2>` + (dar.length ? agruparPor(dar, 'para').map(([para, it]) => bloqueTrasHTML(uid, para, it)).join('') : '<p class="vacio">No tiene nada que entregar a otros chóferes.</p>');
  cuerpo += `<h2>Recibe</h2>` + (recibir.length ? agruparPor(recibir, 'de').map(([de, it]) => bloqueTrasHTML(de, uid, it)).join('') : '<p class="vacio">No tiene nada que recibir de otros chóferes.</p>');
  return `<section${saltoPagina ? ' class="pag"' : ''}>
<h1>Control de traspasos · ${esc(nombreDe(uid))}</h1>
<p class="sub">${fmtF(fecha)} (${diaF(fecha)})</p>
${cuerpo}
</section>`;
}
function documentoTraspasos(titulo, cuerpoHTML) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(titulo)}</title>
<style>
body{font-family:Arial,Helvetica,sans-serif;padding:0;color:#111}
.wrap{max-width:700px;margin:0 auto;padding:16px 24px 24px}
h1{font-size:1.3rem;margin:0 0 2px} .sub{color:#555;margin:0 0 20px}
h2{font-size:1.05rem;margin:22px 0 8px;border-bottom:2px solid #333;padding-bottom:4px}
.vacio{color:#777;font-style:italic}
table.tb{width:100%;border-collapse:collapse;margin-bottom:14px;font-size:.92rem}
table.tb caption{text-align:left;font-weight:700;padding:6px 8px;background:#eee}
table.tb th,table.tb td{border:1px solid #ccc;padding:5px 8px;text-align:left}
table.tb tr.tot td{font-weight:700;background:#f7f7f7;border-top:2px solid #333}
section.pag{padding-top:28px;border-top:3px dashed #999;margin-top:28px}
.barra{position:sticky;top:0;display:flex;gap:8px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff}
.barra button{font:inherit;font-weight:700;border:0;border-radius:8px;padding:10px 14px;min-height:44px}
.barra .volver{background:#3a4048;color:#fff}
.barra .imprimir{background:#2e8a57;color:#fff;margin-left:auto}
.barra .hint{font-size:.8rem;color:#c9ced3;width:100%;margin-top:2px}
@media print{.barra{display:none} section.pag{border-top:0;margin-top:0;padding-top:0;page-break-before:always}}
</style></head><body>
<div class="barra" id="barra">
  <button type="button" class="volver" onclick="(window.close(),history.length>1&&history.back())">← Volver</button>
  <button type="button" class="imprimir" onclick="print()">🖨️ Descargar / Imprimir</button>
  <span class="hint">Para guardar como PDF: toca «Descargar / Imprimir» y elige «Guardar como PDF».</span>
</div>
<div class="wrap">${cuerpoHTML}</div>
</body></html>`;
}
function pdfTraspasosHTML(uid) { return documentoTraspasos('Control de traspasos · ' + nombreDe(uid), seccionTrasChofer(uid, false)); }
function pdfTraspasosTodosHTML() {
  // Solo los chóferes que tienen algo: así no salen hojas vacías de los que no reparten ese día.
  const conAlgo = choferes().filter(ch => { const d = datosTrasChofer(ch.uid); return d.dar.length || d.recibir.length; });
  const cuerpo = conAlgo.length
    ? conAlgo.map((ch, i) => seccionTrasChofer(ch.uid, i > 0)).join('')
    : `<h1>Control de traspasos</h1><p class="sub">${fmtF(fecha)} (${diaF(fecha)})</p><p class="vacio">Hoy no hay traspasos entre chóferes.</p>`;
  return documentoTraspasos('Control de traspasos · Todos', cuerpo);
}
function abrirDoc(html) {
  const w = window.open('', '_blank');
  if (!w) { toast('El navegador bloqueó la ventana. Permite ventanas emergentes para descargar el PDF.'); return; }
  w.document.open(); w.document.write(html); w.document.close();
}
function imprimirTraspasos(uid) { abrirDoc(pdfTraspasosHTML(uid)); }
function imprimirTraspasosTodos() { abrirDoc(pdfTraspasosTodosHTML()); }
function grupoTrasHTML(titulo, uid, items, puedeMarcar) {
  const hechos = items.filter(t => trasOk(t.id)).length, comp = hechos === items.length;
  return `<section class="sec tras${comp ? ' completo' : ''}">
    <div class="sec-h"><div class="tt" style="padding:12px 14px"><span class="name">${titulo} ${chipChof(uid)}</span><span class="cnt">${comp ? '✓ Todo entregado · ' : ''}${hechos} de ${items.length} entregados</span></div></div>
    <div class="items">${items.map(t => `<div class="tr-it${trasOk(t.id) ? ' ok' : ''}">
        <div class="cn"><b>${esc(t.pr.d)}</b><small>${esc(t.pr.g)} · ${esc(t.pr.c)} · para ${esc((cliBy[t.a.p] || {}).nombre || t.a.p)} (pedido ${esc(t.a.p)})</small></div>
        <span class="qty"><b>${fmtQ(t.lv)}</b> ${isEK(t.pr) ? 'pzs' : 'uds'}</span>
        ${puedeMarcar ? `<button type="button" class="sepb" data-tras="${esc(t.id)}" aria-pressed="${trasOk(t.id)}">${trasOk(t.id) ? '✓ Entregado' : 'Entregar'}</button>` : `<span class="chip-st ${trasOk(t.id) ? 'ok' : ''}">${trasOk(t.id) ? '✓ Recibido' : 'Pendiente'}</span>`}
      </div>`).join('')}</div>
    ${puedeMarcar && !comp ? `<div class="sec-f" style="display:flex"><span></span><button class="allok" type="button" data-tras-todo="${esc(items.map(t => t.id).join(','))}">Marcar todo entregado</button></div>` : ''}
  </section>`;
}
function renderTraspasos() {
  const root = $('#lista4');
  if (!dia) { root.innerHTML = emptyHTML(); return; }
  const T = traspasos();
  let h = '';
  if (esChofer()) h += `<div class="btnrow" style="margin-bottom:4px"><button type="button" class="btn ghost sm" data-pdf="${esc(yo.uid)}">📄 PDF de mis traspasos</button></div>`;
  else h += `<div class="btnrow" style="margin-bottom:4px"><button type="button" class="btn sm" data-pdf-todos="1">📄 PDF de todos los chóferes</button>${choferes().filter(ch => !esUrgente(ch.uid)).map(ch => `<button type="button" class="btn ghost sm" data-pdf="${esc(ch.uid)}">📄 ${esc(ch.nombre)}</button>`).join('')}</div>`;
  if (T.sinAlm || T.sinCli) h += `<div class="warnbox">Faltan asignaciones: ${T.sinAlm ? `<b>${T.sinAlm}</b> productos de almacenes sin chófer` : ''}${T.sinAlm && T.sinCli ? ' y ' : ''}${T.sinCli ? `<b>${T.sinCli}</b> productos de clientes sin chófer` : ''}. Hasta completarlas, los traspasos no estarán completos.</div>`;
  const agrupar = (arr, key) => { const m = new Map(); arr.forEach(t => { if (!m.has(t[key])) m.set(t[key], []); m.get(t[key]).push(t); }); return [...m.entries()]; };
  if (esChofer()) {
    const dar = T.lista.filter(t => t.de === yo.uid), recibir = T.lista.filter(t => t.para === yo.uid);
    h += `<h2 class="tit">Entregar a compañeros</h2>` + (dar.length ? agrupar(dar, 'para').map(([uid, it]) => grupoTrasHTML('Para', uid, it, true)).join('') : '<p class="small">No tienes nada que entregar a otros chóferes.</p>');
    h += `<h2 class="tit">Recibir de compañeros</h2>` + (recibir.length ? agrupar(recibir, 'de').map(([uid, it]) => grupoTrasHTML('De', uid, it, false)).join('') : '<p class="small">Nadie tiene que traerte nada.</p>');
  } else {
    h += `<h2 class="tit">Todos los traspasos</h2>` + (T.lista.length ? agrupar(T.lista, 'de').map(([de, it]) => agrupar(it, 'para').map(([para, it2]) => grupoTrasHTML(esc(nombreDe(de)) + ' →', para, it2, true)).join('')).join('') : '<p class="small">No hay traspasos entre chóferes.</p>');
  }
  root.innerHTML = h;
}
function marcarTras(ids, ok) {
  ids.forEach(id => {
    tras[id] = { ok, ...firma() };
    const ref = doc(db, 'dias', fecha, 'traspasos', id);
    (ok ? setDoc(ref, tras[id]) : deleteDoc(ref)).catch(errGuardar);
  });
  renderTraspasos(); renderStats();
}
$('#lista4').addEventListener('click', e => {
  if (e.target.closest('[data-pdf-todos]')) { imprimirTraspasosTodos(); return; }
  const pdf = e.target.closest('[data-pdf]'); if (pdf) { imprimirTraspasos(pdf.dataset.pdf); return; }
  const b = e.target.closest('[data-tras]'); if (b) { marcarTras([b.dataset.tras], !trasOk(b.dataset.tras)); return; }
  const t = e.target.closest('[data-tras-todo]'); if (t) marcarTras(t.dataset.trasTodo.split(','), true);
});

/* ================= proveedores: abrir, cerrar y pasar al siguiente ================= */
const LISTA = { 1: '#lista1', 2: '#lista2' };
const abiertosDe = n => n === 1 ? abiertos1 : abiertos2;
function grupoListo(n, g) { if (!dia) return false; const its = dia.productos.filter(i => i.g === g && (n === 1 || filasVisibles(i).length)); return its.length > 0 && its.every(i => n === 1 ? est(i) : prodListo(i, filasVisibles(i))); }
function secDe(n, g) { return [...document.querySelectorAll(LISTA[n] + ' .sec')].find(s => s.dataset.g === g); }
function setOpen(n, g, open) {
  const sec = secDe(n, g); if (!sec) return;
  sec.classList.toggle('closed', !open); sec.querySelector('.tog').setAttribute('aria-expanded', String(open));
  if (open) abiertosDe(n).add(g); else abiertosDe(n).delete(g);
}
function irA(n, g) { const sec = secDe(n, g); if (!sec) return; const y = sec.getBoundingClientRect().top + scrollY - $('header').offsetHeight - 10; scrollTo({ top: Math.max(0, y), behavior: 'smooth' }); }
function siguiente(n, g, auto) {
  const gs = [...document.querySelectorAll(LISTA[n] + ' .sec')].filter(s => !s.hidden).map(s => s.dataset.g), i = gs.indexOf(g);
  setOpen(n, g, false);
  let nx = null;
  for (let j = 1; j < gs.length; j++) { const c = gs[(i + j) % gs.length]; if (!grupoListo(n, c)) { nx = c; break; } }
  if (!nx) { irA(n, g); toast(n === 1 ? '✓ Recogida completa. Sigue con tus clientes' : '✓ Reparto completo. Revisa los traspasos'); return; }
  setOpen(n, nx, true); irA(n, nx);
  if (auto) toast(`✓ Proveedor ${g} completo · sigue ${nx}`);
}
const timers = {};
function programarSiguiente(n, g) {
  if (busq[n]) return; // con búsqueda activa no movemos la pantalla
  clearTimeout(timers[n + g]);
  timers[n + g] = setTimeout(() => { if (grupoListo(n, g) && abiertosDe(n).has(g)) siguiente(n, g, true); }, 700);
}

/* ================= filtros y búsqueda ================= */
document.querySelectorAll('.chips[data-for]').forEach(g => g.addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b) return; const n = g.dataset.for;
  filtro[n] = b.dataset.f; g.querySelectorAll('.chip').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  n === '1' ? refreshRecogida() : n === '2' ? refreshReparto() : renderClientes();
}));
document.querySelectorAll('.seg').forEach(g => g.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return; const n = g.dataset.ambito;
  ambito[n] = b.dataset.v; syncSeg();
  if (n === '1') refreshRecogida(); else { Object.keys(cache2).forEach(k => delete cache2[k]); refreshReparto(); }
}));
$('#buscar1').addEventListener('input', e => { busq[1] = e.target.value.trim(); $('#lista1').classList.toggle('buscando', !!busq[1]); refreshRecogida(); });
$('#buscar2').addEventListener('input', e => { busq[2] = e.target.value.trim(); $('#lista2').classList.toggle('buscando', !!busq[2]); refreshReparto(); });
$('#buscar3').addEventListener('input', e => { busq[3] = e.target.value.trim(); renderClientes(); });

/* ================= cabecera ================= */
function renderStats() {
  const st = $('#stats');
  if (!yo) { st.innerHTML = '<span>Entra con tu usuario para empezar</span>'; $('#pbar').style.width = '0'; return; }
  if (!dia) { st.innerHTML = fechaSel === hoy() ? '<span>Esperando la lista de hoy</span>' : '<span>Sin datos para este día</span>'; $('#pbar').style.width = '0'; return; }
  const P = dia.productos, v = vista();
  if (v === 'clientes') {
    const cls = clientesDia(), asig_ = cls.filter(c => chofCli(c.n)).length;
    $('#pbar').style.width = (cls.length ? asig_ / cls.length * 100 : 0) + '%';
    st.innerHTML = `<span><b>${asig_}</b> de ${cls.length} clientes asignados</span>${yo && esChofer() ? `<span><b>${cls.filter(c => chofCli(c.n) === yo.uid).length}</b> tuyos</span>` : ''}<span class="s-no"><b>${cls.length - asig_}</b> sin asignar</span>`;
  } else if (v === 'reparto') {
    const filas = P.flatMap(pr => filasVisibles(pr).map(a => [pr, a])), sep = filas.filter(([pr, a]) => lineaLista(pr, a)).length;
    $('#pbar').style.width = (filas.length ? sep / filas.length * 100 : 0) + '%';
    st.innerHTML = `<span><b>${sep}</b> de ${filas.length} separados</span><span class="s-no"><b>${P.filter(porDecidir).length}</b> por decidir</span><span><b>${P.filter(isEK).length}</b> EK</span>`;
  } else if (v === 'traspasos') {
    const T = traspasos().lista.filter(t => !esChofer() || t.de === yo.uid || t.para === yo.uid), ok = T.filter(t => trasOk(t.id)).length;
    $('#pbar').style.width = (T.length ? ok / T.length * 100 : 0) + '%';
    st.innerHTML = `<span><b>${ok}</b> de ${T.length} traspasos entregados</span>`;
  } else {
    const ps = ambito[1] === 'mios' && esChofer() ? P.filter(pr => misAlmacenes().includes(pr.g)) : P;
    const rev = ps.filter(est).length;
    $('#pbar').style.width = (ps.length ? rev / ps.length * 100 : 0) + '%';
    st.innerHTML = `<span><b>${rev}</b> de ${ps.length} recogidos</span><span class="s-no"><b>${ps.filter(isIssue1).length}</b> con faltas</span>`;
  }
  const falt = P.filter(isIssue1).length;
  $('#bar-btn').textContent = falt ? `Resumen y envío · ${falt} con faltas` : 'Resumen y envío';
}

/* ================= RESUMEN ================= */
function datosResumen() {
  const P = dia.productos;
  const faltProv = P.filter(isIssue1);
  const porCli = {};
  P.forEach(pr => pr.a.forEach(a => {
    const lv = lleva(pr, a);
    if (corto(pr) && (lv < a.q || porDecidir(pr))) (porCli[a.p] = porCli[a.p] || []).push({ pr, a, lv, dec: porDecidir(pr) });
  }));
  const ek = {};
  P.filter(isEK).forEach(pr => pr.a.forEach(a => { const lv = lleva(pr, a); if (lv > 0) (ek[a.p] = ek[a.p] || []).push({ pr, a, lv, kg: kgCli(pr, a), pes: piezasPesadas(pr, a) }); }));
  const nombres = [...new Set([...Object.values(rec), ...Object.values(rep)].map(m => m.nombre).filter(Boolean))];
  // avance por chófer
  const T = traspasos().lista;
  // Lo que lleva un chófer en total de cada artículo, sumando todos sus clientes.
  const artsDe = peds => P.map(pr => ({ pr, q: pr.a.reduce((s, a) => s + (peds.has(a.p) ? lleva(pr, a) : 0), 0) })).filter(x => x.q > 0);
  const porChof = choferes().map(ch => {
    const cls = clientesDia().filter(c => chofCli(c.n) === ch.uid);
    const peds = new Set(cls.flatMap(c => c.pedidos));
    const arts = artsDe(peds);
    const filas = P.flatMap(pr => pr.a.filter(a => peds.has(a.p)).map(a => [pr, a]));
    const alms = grupos().map(x => x.g).filter(g => chofAlm(g) === ch.uid);
    const prodsAlm = P.filter(pr => alms.includes(pr.g));
    return { ch, clientes: cls.length, arts, lineas: filas.length, sep: filas.filter(([pr, a]) => lineaLista(pr, a)).length, alms, rec: prodsAlm.filter(est).length, prods: prodsAlm.length, dar: T.filter(t => t.de === ch.uid && !trasOk(t.id)).length, recibir: T.filter(t => t.para === ch.uid && !trasOk(t.id)).length };
  });
  const sinCli = clientesDia().filter(c => !chofCli(c.n)).length, sinAlm = grupos().map(x => x.g).filter(g => !chofAlm(g));
  return { faltProv, porCli, ek, nombres, porChof, sinCli, sinAlm };
}
const ordenCli = obj => dia.clientes.map(c => c.p).filter(p => obj[p]);
// Devoluciones (cantidad negativa en los PDF): por ahora solo se avisan, no entran en Recogida ni Reparto.
function htmlDevoluciones(dev) {
  if (!dev || !dev.length) return '';
  return `<div class="warnbox" style="margin-top:8px"><b>↩ ${dev.length === 1 ? 'Hay 1 devolución' : 'Hay ' + dev.length + ' devoluciones'} al proveedor</b> (apartada${dev.length === 1 ? '' : 's'} de la lista, pendiente de decidir qué hacer):<ul style="margin:6px 0 0;padding-left:18px">`
    + dev.map(d => `<li>${esc(d.d)} · <b>${fmtQ(Math.abs(d.q))}</b> · ${esc(d.g)} · ${esc(d.c)}${(d.a || []).length ? ' — ' + d.a.map(x => `${esc(x.nombre || '')} (pedido ${esc(x.p)})`).join(', ') : ''}</li>`).join('')
    + '</ul></div>';
}
// Resumen → «Notas en Drive» (17/12/2026; maqueta https://claude.ai/artifact/61LZuD2tg9zyeiMovGeQG2). Por ahora, solo oficina «dev».
// El PDF lo hace y lo guarda el script de Google «Notas de entrega» (cada 10 minutos); aquí solo se lee lo que apunta en
// dias/{fecha}/notas/{nº cliente} y, en «_pasada», qué clientes guarda. Si una nota firmada falla o se retrasa, se avisa.
const NOTAS_DESDE = Date.parse('2026-12-17T00:00:00Z'), NOTA_TARDE = 40 * 60000;
let notas = {}, unsubNotas = null, notasFecha = null;
const verNotas = () => esOficina() && esDev();
function suscribirNotas() {
  const quiere = verNotas() && fecha ? fecha : null;
  if (quiere === notasFecha) return;
  if (unsubNotas) { unsubNotas(); unsubNotas = null; }
  notas = {}; notasFecha = quiere;
  if (quiere) unsubNotas = onSnapshot(collection(db, 'dias', quiere, 'notas'), snap => { if (notasFecha !== quiere) return; const m = {}; snap.forEach(x => m[x.id] = x.data()); notas = m; renderNotas(); }, e => console.warn('notas', e));
  renderNotas();
}
function filasNotas() {
  if (!verNotas() || entFecha !== fecha || notasFecha !== fecha) return [];
  const cl = String((notas._pasada || {}).clientes || '144'), solo = cl === 'todos' ? null : cl.split(',');
  return Object.entries(entregas).filter(([n]) => !solo || solo.includes(n)).map(([n, e]) => {
    const t = notas[n], ult = Math.max(...[e.ts, ...(e.historial || []).map(h => h.ts)].map(x => new Date(x || 0).getTime() || 0)), desh = e.estado === 'deshecha';
    if (ult < NOTAS_DESDE || (desh && !(t && t.archivo))) return null;
    const x = { n, cliente: e.cliente || 'Cliente ' + n, archivo: t && t.archivo || '' }, cuando = horaCan(t && t.ts);
    if (t && t.estado === 'error') return { ...x, o: 0, mal: true, cls: 'mal', est: 'Error', det: `${t.intentos} intento${t.intentos === 1 ? '' : 's'}, el último a las ${cuando}. ${t.error || ''}` };
    // 5 minutos de margen, por si el reloj del móvil que confirmó va adelantado.
    if (t && t.ts + 300000 >= ult && (t.estado === 'anulada') === desh) return desh ? { ...x, o: 3, cls: 'gris', est: 'Anulada', det: 'Oficina deshizo la entrega. El PDF firmado se conserva.' }
      : { ...x, o: 3, cls: 'ok', est: 'Guardada', det: (t.conIges ? 'Con nº de iGes2' : 'Falta el nº de iGes2, se añadirá solo') + ' · ' + cuando };
    const min = Math.max(0, Math.round((Date.now() - ult) / 60000));
    return min * 60000 > NOTA_TARDE ? { ...x, o: 1, mal: true, cls: 'mal', est: 'Retrasada', det: 'Lleva más de 40 minutos sin guardarse. Puede que el guardado automático esté parado.' }
      : { ...x, o: 2, cls: 'pend', est: 'Pendiente', det: `${t && t.archivo ? 'Con cambios' : 'Firmada'} hace ${min} min, se guarda en la próxima pasada` };
  }).filter(Boolean).sort((a, b) => a.o - b.o || a.cliente.localeCompare(b.cliente));
}
function renderNotas() {
  const card = $('#res-notas-card'), av = $('#res-notas-aviso'); if (!card) return;
  const fs = dia ? filasNotas() : [], mal = fs.filter(x => x.mal).length, ok = fs.filter(x => x.o === 3).length;
  card.hidden = !verNotas() || !dia; av.hidden = !mal;
  $('#t-resumen').classList.toggle('con-aviso', !!mal);
  if (mal) $('#t-resumen').setAttribute('aria-label', 'Resumen: hay notas sin guardar en Drive'); else $('#t-resumen').removeAttribute('aria-label');
  av.innerHTML = mal ? `<b>${mal === 1 ? '1 nota firmada no se ha guardado' : mal + ' notas firmadas no se han guardado'} en Drive</b><p>La firma está a salvo en la app. Se vuelve a intentar sola cada 10 minutos.</p>` : '';
  $('#n-notas').textContent = fs.length ? `${ok} de ${fs.length}` : '';
  const h = fs.map(x => `<div class="nota-fila"><b>${esc(x.n)} · ${esc(x.cliente)}</b><span class="${x.cls}">${x.est}</span><small>${esc(x.det)}</small>`
    + (x.archivo ? `<a href="https://drive.google.com/file/d/${encodeURIComponent(x.archivo)}/view" target="_blank" rel="noopener">Abrir en Drive</a>` : '') + '</div>').join('') || '<p class="hint">Este día no hay notas firmadas para guardar.</p>';
  if ($('#res-notas').innerHTML !== h) $('#res-notas').innerHTML = h;
}
setInterval(() => { if (verNotas()) renderNotas(); }, 60000); // «Pendiente» pasa a «Retrasada» sin tocar nada

// Resumen → «Entregas del día».
function renderEntregasRes() {
  const card = $('#res-ent-card'); if (!card) return;
  card.hidden = !yo || !dia; if (card.hidden) return;
  const cls = clientesDia(), hechas = cls.filter(c => entregaHecha(c.n));
  $('#n-ent').textContent = `${hechas.length} de ${cls.length}`;
  const pct = cls.length ? Math.round(hechas.length / cls.length * 100) : 0;
  const filas = [...cls].sort((a, b) => (entregaHecha(a.n) ? 1 : 0) - (entregaHecha(b.n) ? 1 : 0)).map(c => {
    const e = entregaHecha(c.n), ch = chofCli(c.n);
    return `<button type="button" class="ent-fila" data-entrega="${esc(c.n)}"><b>${esc(c.nombre)}</b><span class="${e ? 'ok' : 'pend'}">${e ? '✓ ' + esc(e.hora) : 'Pendiente'}</span>`
      + `<small>Cód. ${esc(c.n)} · ${ch && !esUrgente(ch) ? esc(nombreDe(ch)) : 'sin chófer'}${e ? (facTxt(e) ? ' · ' + esc(facTxt(e)) : '') + (pagoTxt(e) ? ' · ' + esc(pagoTxt(e)) : '') + ' · confirmó ' + esc(e.nombre || '') + (entOtro(e) ? ' ⚠️' : '') + (e.obs ? ' · con observaciones' : '') : ''}</small></button>`;
  }).join('');
  $('#res-ent').innerHTML = `<p style="margin:0"><b>${hechas.length} de ${cls.length} firmadas</b></p><div class="ent-meter"><i style="width:${pct}%"></i></div>${filas || '<p class="hint">No hay clientes este día.</p>'}`;
}
$('#res-ent') && $('#res-ent').addEventListener('click', e => { const b = e.target.closest('[data-entrega]'); if (b) abrirEntregaCli(b.dataset.entrega); });
function renderResumen() {
  renderEntregasRes();
  if (!dia) { $('#res-devol').innerHTML = ''; ['#res-chof', '#res-arts', '#res-prov', '#res-cli', '#res-ek', '#n-chof', '#n-arts', '#n-prov', '#n-cli', '#n-ek'].forEach(s => $(s).innerHTML = ''); $('#sumgrid').innerHTML = ''; $('#msg').textContent = ''; return; }
  const P = dia.productos, D = datosResumen();
  const lineas = P.reduce((s, p) => s + p.a.length, 0), sep = P.reduce((s, p) => s + p.a.filter(a => lineaLista(p, a)).length, 0);
  $('#sumgrid').innerHTML = `<div><b>${P.filter(est).length}/${P.length}</b><span>Recogidos</span></div><div class="g-no"><b>${D.faltProv.length}</b><span>Faltas prov.</span></div><div><b>${sep}/${lineas}</b><span>Separados</span></div><div class="g-par"><b>${Object.keys(D.porCli).length}</b><span>Clientes afect.</span></div>`;
  $('#sumwho').textContent = D.nombres.length ? 'Han marcado: ' + D.nombres.join(', ') : 'Todavía nadie ha marcado.';
  $('#res-devol').innerHTML = htmlDevoluciones(dia.devoluciones);
  // chóferes
  $('#res-chof').innerHTML = (D.sinCli || D.sinAlm.length ? `<div class="warnbox" style="margin-bottom:8px">${D.sinCli ? `<b>${D.sinCli}</b> clientes sin chófer. ` : ''}${D.sinAlm.length ? `Almacenes sin chófer: <b>${D.sinAlm.map(esc).join(', ')}</b>.` : ''}</div>` : '') +
    '<ul>' + D.porChof.map(x => `<li><span class="t">${chipChof(x.ch.uid)}</span><span class="m">Almacenes: ${x.alms.length ? x.alms.map(esc).join(', ') + ` · recogidos ${x.rec}/${x.prods}` : '—'}</span><span class="m">Clientes: ${x.clientes} · separados ${x.sep}/${x.lineas}</span><span class="m">Traspasos pendientes: entregar ${x.dar} · recibir ${x.recibir}</span></li>`).join('') + '</ul>';
  // artículos que lleva cada chófer
  const conArts = D.porChof.filter(x => x.arts.length);
  $('#res-arts').innerHTML = ''
    + '<p class="hint" style="margin:0 0 6px">Cada chófer tiene su propio mensaje, con lo que lleva, sus traspasos y las faltas de sus clientes.</p>'
    + (conArts.length
      ? conArts.map(x => `<h3>${esc(x.ch.nombre)} · ${x.arts.length} artículo${x.arts.length === 1 ? '' : 's'}</h3><ul>`
        + x.arts.map(({ pr, q }) => `<li><span class="t">${esc(pr.d)}</span><span class="m">${esc(pr.g)} · ${esc(pr.c)} · <b>${fmtQ(q)}</b> ${isEK(pr) ? 'pzs' : 'uds'}</span></li>`).join('')
        + `</ul><div class="btnrow" style="margin:0 0 14px"><a class="btn wa sm" data-wa-chof="${esc(x.ch.uid)}" href="#" target="_blank" rel="noopener">WhatsApp de ${esc(x.ch.nombre)}</a><button class="btn ghost sm" type="button" data-copiar-chof="${esc(x.ch.uid)}">Copiar su mensaje</button></div>`).join('')
      : '<p class="hint" style="margin:0">Todavía no hay clientes asignados a chóferes.</p>');
  conArts.forEach(x => { const a = $(`[data-wa-chof="${x.ch.uid}"]`); if (a) a.href = 'https://wa.me/?text=' + encodeURIComponent(msgChofer(x.ch.uid, D)); });
  // proveedor
  if (!D.faltProv.length) $('#res-prov').innerHTML = '<p class="hint" style="margin:0">Sin faltantes.</p>';
  else { let h = '', g = null; D.faltProv.forEach(pr => { const m = R(pr); if (pr.g !== g) { if (g) h += '</ul>'; g = pr.g; h += `<h3>${esc(g)}</h3><ul>`; } const st = m.estado === 'no' ? '<span class="no">No hay</span>' : m.estado === 'parcial' ? `<span class="par">Hay ${fmtQ(m.quedan ?? 0)} · faltan ${fmtQ(pr.q - (m.quedan ?? 0))}</span>` : 'Con nota'; h += `<li><span class="t">${esc(pr.d)}</span><span class="m">${esc(pr.c)} · pedido ${fmtQ(pr.q)} · ${st}</span>${m.nota ? `<span class="m">Nota: ${esc(m.nota)}</span>` : ''}</li>`; }); $('#res-prov').innerHTML = h + '</ul>' + botonesSec('prov'); }
  // clientes
  const pc = ordenCli(D.porCli);
  if (!pc.length) $('#res-cli').innerHTML = '<p class="hint" style="margin:0">Ningún cliente afectado.</p>';
  else $('#res-cli').innerHTML = '<ul>' + pc.map(p => `<li><span class="t">${esc(cliBy[p].nombre)} · ${esc(p)} ${chipChof(chofPed(p))}</span>${D.porCli[p].map(x => `<span class="m">${esc(x.pr.d)} · ${x.dec ? '<span class="no">por decidir</span>' : `<span class="par">lleva ${fmtQ(x.lv)} de ${fmtQ(x.a.q)}</span>`}</span>`).join('')}</li>`).join('') + '</ul>' + botonesSec('cli');
  ['prov', 'cli'].forEach(sec => { const a = $(`[data-wa-sec="${sec}"]`); if (a) a.href = 'https://wa.me/?text=' + encodeURIComponent(textoSec(sec, D)); });
  // EK
  const pe = ordenCli(D.ek);
  if (!pe.length) $('#res-ek').innerHTML = '<p class="hint" style="margin:0">No hay productos EK.</p>';
  else $('#res-ek').innerHTML = '<ul>' + pe.map(p => { const xs = D.ek[p], tot = xs.reduce((s, x) => s + x.kg, 0); return `<li><span class="t">${esc(cliBy[p].nombre)} · ${esc(p)} — ${fmtKg(tot)}</span>${xs.map(x => `<span class="m">${esc(x.pr.d)} · ${fmtQ(x.lv)} pzs · ${x.pes < Math.round(x.lv) ? `<span class="par">${x.pes}/${Math.round(x.lv)} pesadas</span> · ` : ''}<b>${fmtKg(x.kg)}</b></span>`).join('')}</li>`; }).join('') + '</ul>';
  // Lo que se ve en cada barra cerrada, sin tener que abrirla.
  const ponN = (sel, txt, aviso) => { const el = $(sel); el.textContent = txt; el.classList.toggle('aviso', !!aviso); };
  const sinChof = D.sinCli + D.sinAlm.length;
  ponN('#n-chof', sinChof ? `⚠ ${D.sinCli ? D.sinCli + ' clientes' : ''}${D.sinCli && D.sinAlm.length ? ' y ' : ''}${D.sinAlm.length ? D.sinAlm.length + ' almacenes' : ''} sin chófer` : `${D.porChof.length} chóferes`, sinChof);
  ponN('#n-arts', conArts.length ? `${conArts.length} con artículos` : 'Ninguno todavía');
  ponN('#n-prov', D.faltProv.length ? `⚠ ${D.faltProv.length}` : 'Sin faltantes', D.faltProv.length);
  ponN('#n-cli', pc.length ? `⚠ ${pc.length}` : 'Ninguno', pc.length);
  const sinPesar = pe.reduce((s, p) => s + D.ek[p].reduce((t, x) => t + Math.max(0, Math.round(x.lv) - x.pes), 0), 0);
  ponN('#n-ek', pe.length ? `${pe.length} cliente${pe.length === 1 ? '' : 's'}${sinPesar ? ` · ${sinPesar} sin pesar` : ''}` : 'No hay EK', sinPesar);
  const msg = buildMsg(D); $('#msg').textContent = msg; $('#wa').href = 'https://wa.me/?text=' + encodeURIComponent(msg);
}
// Textos de «Faltantes en proveedor» y «Clientes con faltas»: van en el mensaje general y en sus propios botones.
function txtFaltProv(D) {
  let o = 'FALTANTES EN PROVEEDOR', g = null;
  D.faltProv.forEach(pr => { const m = R(pr); if (pr.g !== g) { g = pr.g; o += `\n${g}`; } o += `\n• ${pr.c} ${pr.d} — pedido ${fmtQ(pr.q)}` + (m.estado === 'no' ? ' · NO HAY' : m.estado === 'parcial' ? ` · hay ${fmtQ(m.quedan ?? 0)} · faltan ${fmtQ(pr.q - (m.quedan ?? 0))}` : '') + (m.nota ? `\n   Nota: ${m.nota}` : ''); });
  return o;
}
function txtCliFaltas(D) {
  let o = 'CLIENTES CON FALTAS';
  ordenCli(D.porCli).forEach(p => { o += `\n• ${p} ${cliBy[p].nombre}`; D.porCli[p].forEach(x => { o += `\n   ${x.pr.d}: ` + (x.dec ? 'POR DECIDIR' : `lleva ${fmtQ(x.lv)} de ${fmtQ(x.a.q)}`); }); });
  return o;
}
const conCabecera = t => `CONTROL · ANTONIO VIÑA · ${fmtF(fecha)}\n\n${t}`;
// Botones «Enviar por WhatsApp» y «Copiar» de una sección del Resumen (solo oficina).
const botonesSec = sec => esOficina() ? `<div class="btnrow" style="margin:10px 0 0"><a class="btn wa sm" data-wa-sec="${sec}" href="#" target="_blank" rel="noopener">Enviar por WhatsApp</a><button class="btn ghost sm" type="button" data-copiar-sec="${sec}">Copiar</button></div>` : '';
function textoSec(sec, D) { return conCabecera(sec === 'prov' ? txtFaltProv(D) : txtCliFaltas(D)); }
function buildMsg(D) {
  const P = dia.productos;
  const lineas = P.reduce((s, p) => s + p.a.length, 0), sep = P.reduce((s, p) => s + p.a.filter(a => lineaLista(p, a)).length, 0);
  let o = `CONTROL · ANTONIO VIÑA · ${fmtF(fecha)}\nMarcaron: ${D.nombres.join(', ') || 'nadie todavía'}\nRecogidos ${P.filter(est).length}/${P.length} · Separados ${sep}/${lineas}\n`;
  o += '\nCHÓFERES'; D.porChof.forEach(x => { o += `\n• ${x.ch.nombre}: ${x.clientes} clientes · separados ${x.sep}/${x.lineas}` + (x.alms.length ? ` · almacenes ${x.alms.join(', ')}` : ''); });
  if (D.sinCli) o += `\n• Sin chófer: ${D.sinCli} clientes`;
  o += '\n';
  o += '\n' + (D.faltProv.length ? txtFaltProv(D) : 'Sin faltantes en proveedor.') + '\n';
  if (ordenCli(D.porCli).length) o += '\n' + txtCliFaltas(D) + '\n';
  const pe = ordenCli(D.ek);
  const conPeso = pe.filter(p => D.ek[p].some(x => x.pes > 0));
  if (conPeso.length) { o += '\nPESOS EK'; conPeso.forEach(p => { const xs = D.ek[p].filter(x => x.pes > 0); o += `\n• ${p} ${cliBy[p].nombre} — ${fmtKg(xs.reduce((s, x) => s + x.kg, 0))}`; xs.forEach(x => { o += `\n   ${x.pr.d}: ${fmtQ(x.lv)} pzs = ${fmtKg(x.kg)}` + (x.pes < Math.round(x.lv) ? ` (${x.pes}/${Math.round(x.lv)} pesadas)` : ''); }); }); o += '\n'; }
  let sinPesar = 0, cliSin = 0;
  pe.forEach(p => { const n = D.ek[p].reduce((s, x) => s + Math.max(0, Math.round(x.lv) - x.pes), 0); sinPesar += n; if (n) cliSin++; });
  if (sinPesar) o += `\nEK sin pesar: ${sinPesar} piezas en ${cliSin} cliente${cliSin === 1 ? '' : 's'}.`;
  return o.trim();
}
// Mensaje para mandarle a UN chófer lo suyo: sus artículos, sus traspasos y las faltas de sus clientes.
function msgChofer(uid, D) {
  const x = D.porChof.find(y => y.ch.uid === uid);
  if (!x) return '';
  let o = `CONTROL · ANTONIO VIÑA · ${fmtF(fecha)}\n${x.ch.nombre}\n`;
  o += `Almacenes: ${x.alms.length ? x.alms.join(', ') : '—'} · Clientes: ${x.clientes}\n`;
  const prios = clientesDia().filter(c => chofCli(c.n) === uid && esPrio(c.n));
  if (prios.length) o += `\n⚡ ENTREGAR PRIMERO\n${prios.map(c => `• ${c.n} ${c.nombre}`).join('\n')}\n`;
  o += `\nLO QUE LLEVAS (${x.arts.length} artículo${x.arts.length === 1 ? '' : 's'})`;
  if (x.arts.length) x.arts.forEach(({ pr, q }) => { o += `\n• ${pr.g} ${pr.c} ${pr.d}: ${fmtQ(q)} ${isEK(pr) ? 'pzs' : 'uds'}`; });
  else o += '\nNada asignado todavía.';
  const T = traspasos().lista;
  const linea = t => `   ${t.pr.d} — ${fmtQ(t.lv)} ${isEK(t.pr) ? 'pzs' : 'uds'} — ${(cliBy[t.a.p] || {}).nombre || t.a.p} (pedido ${t.a.p})`;
  const dar = T.filter(t => t.de === uid), recibir = T.filter(t => t.para === uid);
  if (dar.length) { o += '\n\nENTREGAR A COMPAÑEROS'; agruparPor(dar, 'para').forEach(([p, it]) => { o += `\n• Para ${nombreDe(p)}`; it.forEach(t => { o += '\n' + linea(t); }); }); }
  if (recibir.length) { o += '\n\nRECIBIR DE COMPAÑEROS'; agruparPor(recibir, 'de').forEach(([d, it]) => { o += `\n• De ${nombreDe(d)}`; it.forEach(t => { o += '\n' + linea(t); }); }); }
  const faltas = ordenCli(D.porCli).filter(p => chofPed(p) === uid);
  if (faltas.length) {
    o += '\n\nTUS CLIENTES CON FALTAS';
    faltas.forEach(p => { o += `\n• ${p} ${cliBy[p].nombre}`; D.porCli[p].forEach(y => { o += `\n   ${y.pr.d}: ` + (y.dec ? 'POR DECIDIR' : `lleva ${fmtQ(y.lv)} de ${fmtQ(y.a.q)}`); }); });
  }
  return o.trim();
}
async function copiarTexto(t) {
  try { await navigator.clipboard.writeText(t); toast('Texto copiado'); return; } catch (e) { }
  const ta = document.createElement('textarea');
  ta.value = t; ta.style.position = 'fixed'; ta.style.top = '-1000px';
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) { }
  ta.remove();
  toast(ok ? 'Texto copiado' : 'No se pudo copiar: usa el botón de WhatsApp');
}
['#res-prov', '#res-cli'].forEach(sel => $(sel).addEventListener('click', e => {
  const b = e.target.closest('[data-copiar-sec]'); if (!b || !dia) return;
  copiarTexto(textoSec(b.dataset.copiarSec, datosResumen()));
}));
$('#res-arts').addEventListener('click', e => {
  const b = e.target.closest('[data-copiar-chof]'); if (!b || !dia) return;
  copiarTexto(msgChofer(b.dataset.copiarChof, datosResumen()));
});
// Secciones del Resumen: se abren y cierran tocando su barra (varias a la vez). Empiezan cerradas.
document.querySelectorAll('.plegable > .pleg-h').forEach(h => h.addEventListener('click', () => {
  const abierta = h.parentElement.classList.toggle('abierta');
  h.setAttribute('aria-expanded', String(abierta));
}));
$('#copiar').addEventListener('click', () => {
  const t = $('#msg').textContent;
  const sel = () => { const r = document.createRange(); r.selectNodeContents($('#msg')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast('Texto seleccionado: cópialo'); };
  try { navigator.clipboard.writeText(t).then(() => toast('Texto copiado'), sel); } catch (e) { sel(); }
});

/* ================= OFICINA ================= */
/* ---- Control de tiempos (solo oficina): a qué hora marcó cada quien cada cosa ---- */
// Las horas se muestran en hora de Canarias, que es donde trabajan los chóferes.
const horaCan = ts => { try { return new Date(ts).toLocaleTimeString('es-ES', { timeZone: 'Atlantic/Canary', hour: '2-digit', minute: '2-digit' }); } catch (e) { return '--:--'; } };
function eventos() {
  const ev = [], prod = k => (dia ? dia.productos.find(p => p.k === k) : null);
  const add = (ts, quien, txt) => { if (ts && quien) ev.push({ ts, quien, txt }); };
  Object.entries(rec).forEach(([k, m]) => {
    const pr = prod(k); if (!pr) return;
    const est = m.estado === 'si' ? 'Tengo' : m.estado === 'no' ? 'No hay' : m.estado === 'parcial' ? `Faltan algunas (hay ${fmtQ(m.quedan ?? 0)})` : 'Nota';
    add(m.ts, m.uid, `Recogida · ${pr.g} ${pr.c} ${pr.d} — ${est}`);
  });
  Object.entries(rep).forEach(([k, m]) => {
    const pr = prod(k); if (!pr) return;
    Object.entries(m.cli || {}).forEach(([p, c]) => {
      const cli = (cliBy[p] || {}).nombre || p;
      add(c.ts, c.por, `Reparto · ${pr.c} ${pr.d} — ${c.ok ? 'separado' : 'actualizado'} para ${cli}`);
    });
    if (!Object.values(m.cli || {}).some(c => c.ts)) add(m.ts, m.uid, `Reparto · ${pr.c} ${pr.d}`);
  });
  Object.entries(revi).forEach(([k, r]) => {
    const pr = prod(k); if (!pr) return;
    if (r.inicio) add(r.inicio.ts, r.inicio.uid, `Reparto · ${pr.g} ${pr.c} ${pr.d} — en revisión (oficina)`);
    add(r.ts, r.uid, `Reparto · ${pr.g} ${pr.c} ${pr.d} — ${r.estado === 'revisado' ? 'revisado por oficina' : 'en revisión (oficina)'}`);
  });
  Object.entries(asig).forEach(([n, a]) => add(a.ts, a.uid, `Clientes · tomó el cliente ${n}${a.chofer && a.chofer !== a.uid ? ' → ' + nombreDe(a.chofer) : ''}`));
  Object.entries(tras).forEach(([id, t]) => { const pr = prod(String(id).split('__')[0]); add(t.ts, t.uid, `Traspasos · entregó ${pr ? pr.d : id}`); });
  Object.entries(almDia).forEach(([g, a]) => add(a.ts, a.uid, `Oficina · asignó el almacén ${g} a ${a.chofer ? nombreDe(a.chofer) : 'nadie'}`));
  // Entregas al cliente («Confirmar entrega», 11/12/2026): la hora a la que se confirmó cada una, en quien la confirmó,
  // y las correcciones y «deshacer» de oficina (del historial de la entrega).
  if (entFecha === fecha) Object.values(entregas).forEach(e => {
    if (!e) return;
    const cli = `${e.cliente || 'Cliente'} (${e.n})`, nf = (e.facturas || []).length;
    const fac = nf > 1 ? `${nf} facturas` : e.factura ? `Factura ${e.factura}` : '';
    const imp = Number.isFinite(e.importe) && e.importe > 0 ? e.importe.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €' : '';
    const det = [fac, imp].filter(Boolean).join(' · ');
    if (e.estado !== 'deshecha') add(e.ts, e.uid, `Entrega · ${cli}${det ? ' — ' + det : ''}${entOtro(e) ? ` (lo lleva ${nombreDe(e.choferUid)})` : ''}`);
    (e.historial || []).forEach(h => add(h.ts, h.uid, `Entrega · ${cli} — ${h.accion === 'deshecha' ? 'deshecha' : h.accion === 'corregida' ? 'corregida' : 'confirmada'}`));
  });
  return ev.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}
function renderTiempos() {
  const box = $('#tiempos'); if (!box) return;
  const head = '<p class="hint" style="margin:0 0 6px">A qué hora marcó cada quien, en hora de Canarias. Solo lo ve oficina.</p>';
  if (!dia) { $('#n-tiempos').textContent = ''; box.innerHTML = head + '<p class="hint" style="margin:0">Cuando se cargue el día aparecerán las marcas.</p>'; return; }
  const ev = eventos();
  $('#n-tiempos').textContent = ev.length ? `${ev.length} marca${ev.length === 1 ? '' : 's'}` : 'Sin marcas';
  if (!ev.length) { box.innerHTML = head + '<p class="hint" style="margin:0">Todavía nadie ha marcado nada hoy.</p>'; return; }
  const porQuien = agruparPor(ev, 'quien');
  box.innerHTML = head + porQuien.map(([uid, list]) => {
    const abierto = tiemposAbierto.has(uid);
    return `<h3>${chipChof(uid)} · ${list.length} marca${list.length === 1 ? '' : 's'} · ${horaCan(list[0].ts)} a ${horaCan(list[list.length - 1].ts)}</h3>`
      + `<div class="btnrow" style="margin:0 0 8px"><button type="button" class="btn ghost sm" data-tiempos="${esc(uid)}">${abierto ? 'Ocultar detalle' : 'Ver detalle'}</button></div>`
      + (abierto ? '<ul>' + list.map(x => `<li><span class="t">${horaCan(x.ts)}</span><span class="m">${esc(x.txt)}</span></li>`).join('') + '</ul>' : '');
  }).join('');
}
const tiemposAbierto = new Set();
$('#tiempos').addEventListener('click', e => {
  const b = e.target.closest('[data-tiempos]'); if (!b) return;
  const uid = b.dataset.tiempos;
  tiemposAbierto.has(uid) ? tiemposAbierto.delete(uid) : tiemposAbierto.add(uid);
  renderTiempos();
});
function renderOficina() {
  renderTiempos(); renderExtras(); renderAdz(); renderVentas();
  // Almacenes del día
  const box = $('#almacenes'), nA = $('#n-alm');
  if (!dia) { nA.textContent = ''; nA.classList.remove('aviso'); }
  else { const sinA = grupos().filter(gr => !chofAlm(gr.g)).length; nA.textContent = sinA ? `⚠ ${sinA} sin chófer` : `${grupos().length} almacenes`; nA.classList.toggle('aviso', !!sinA); }
  if (!dia) box.innerHTML = '<p class="small">Cuando se cargue el día aparecerán sus almacenes.</p>';
  else {
    const opts = sel => `<option value="">— Sin chófer —</option>` + choferes().map(ch => `<option value="${esc(ch.uid)}"${ch.uid === sel ? ' selected' : ''}>${esc(ch.nombre)}</option>`).join('');
    box.innerHTML = '<div class="alms">' + grupos().map(gr => {
      const ch = chofAlm(gr.g), hab = habitual[gr.g] || null, propio = !almHabitualSinCambio(gr.g);
      return `<div class="alm" data-g="${esc(gr.g)}"><div><b>${esc(gr.g)}</b><small>${gr.items.length} productos · habitual: ${hab ? esc(nombreDe(hab)) : '—'}${propio && ch !== hab ? ' · <span class="par">cambiado hoy</span>' : ''}</small></div>
        <select class="alm-sel" aria-label="Chófer para ${esc(gr.g)}">${opts(ch)}</select>
        ${ch !== hab ? `<button type="button" class="add-nota" data-habitual="${esc(gr.g)}">Hacer habitual</button>` : '<span class="small">✓ habitual</span>'}</div>`;
    }).join('') + '</div>';
  }
  // Usuarios
  $('#n-usuarios').textContent = `${Object.values(usuarios).filter(u => !u.sinLogin).length} personas`;
  $('#usuarios').innerHTML = Object.entries(usuarios).sort((a, b) => (a[1].orden ?? 9) - (b[1].orden ?? 9)).map(([uid, u]) => `<li>${chipChof(uid, u.nombre)} <span class="small">${u.rol === 'oficina' ? 'Oficina' : 'Chófer'}${u.dev ? ' · Desarrollo' : ''}${DEMO && u.pinDemo ? ' · PIN de prueba ' + esc(u.pinDemo) : ''}</span>${pinFila(uid, u, yo)}</li>`).join('');
}
$('#almacenes').addEventListener('change', e => {
  const s = e.target.closest('.alm-sel'); if (!s || !fecha) return;
  const g = s.closest('.alm').dataset.g, ch = s.value || null;
  almDia[g] = { chofer: ch, ...firma() };
  setDoc(doc(db, 'dias', fecha, 'almacenes', g), almDia[g]).catch(errGuardar);
  // Si aún no tenía chófer habitual, este pasa a ser el habitual.
  if (ch && !habitual[g]) { habitual[g] = ch; setDoc(doc(db, 'config', 'almacenes'), { habitual: { [g]: ch } }, { merge: true }).catch(errGuardar); }
  toast(`${g} → ${ch ? nombreDe(ch) : 'sin chófer'}`); renderOficina(); refreshAll();
});
$('#almacenes').addEventListener('click', e => {
  const b = e.target.closest('[data-habitual]'); if (!b) return;
  const g = b.dataset.habitual, ch = chofAlm(g);
  habitual[g] = ch; setDoc(doc(db, 'config', 'almacenes'), { habitual: { [g]: ch } }, { merge: true }).catch(errGuardar);
  toast(`${g}: ${ch ? nombreDe(ch) : 'sin chófer'} queda como habitual`); renderOficina();
});

/* ================= EXTRAS DE ÚLTIMA HORA (solo oficina) ================= */
// Clientes y productos que no vienen en los PDF. Valen solo para ese día.
// Se trabaja por cliente: se elige el cliente y se le añaden productos de cualquier almacén.
// El producto se busca por nombre entre los que ya han salido en los PDF (de todos los almacenes):
// al elegirlo se ponen solos su almacén, su código y su unidad. Cada producto va a la Recogida
// y al correo de SU almacén.
const exClave = t => sinTildes(t).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'cliente';
const ponOpts = (el, html) => { if (el.dataset.h !== html) { const v = el.value; el.innerHTML = html; el.dataset.h = html; if (v && [...el.options].some(o => o.value === v)) el.value = v; } };
const exCerradas = new Set(); // fichas de cliente plegadas
// Corregir y borrar el pedido extra completo de un cliente (pedido 09/12; solo oficina).
// exEdit: cliente (p) cuyo pedido se está editando; exBorr: el borrador (nada se guarda hasta «Guardar cambios»).
// exBorrando: cliente (p) con la confirmación de «Borrar pedido» abierta.
let exEdit = null, exBorr = null, exBorrando = null, exGs = [], exUms = [];
const exDeCli = p => Object.entries(extras).filter(([, x]) => x.p === p).map(([id, x]) => ({ id, ...x }));
const exProdDia = x => dia ? dia.productos.find(i => i.g === x.g && i.c === x.c) : null;
// Avisos antes de guardar o borrar: correo ya enviado / producto ya marcado en Recogida.
function exAvisos(xs) {
  const env = [...new Set(xs.map(x => x.g).filter(g => g && envios[g]))], rec = xs.filter(x => { const pr = exProdDia(x); return pr && est(pr); });
  const m = [];
  if (env.length) m.push(`El pedido de ${env.join(', ')} ya se envió al proveedor: vuelve a enviarlo después.`);
  if (rec.length) m.push(rec.length === 1 ? 'Un producto ya está marcado en Recogida: avisa al chófer.' : `Hay ${rec.length} productos marcados en Recogida: avisa al chófer.`);
  return m.length ? `<div class="warnbox">⚠ ${esc(m.join(' '))}</div>` : '';
}
function exEdicionHTML(p) {
  const b = exBorr, opt = (arr, v) => arr.map(x => `<option value="${esc(x)}"${x === v ? ' selected' : ''}>${x === 'EK' ? 'EK (piezas)' : esc(x)}</option>`).join('');
  const gsE = [...new Set([...exGs, ...b.items.map(i => i.g).filter(Boolean)])].sort(), umsE = [...new Set([...exUms, ...b.items.map(i => i.um).filter(Boolean)])];
  return `<div class="prov-row ex-ficha ex-editando" data-ficha="${esc(p)}"><span class="lbl" style="margin:0">Editando pedido extra</span>`
    + (b.cliNuevo
      ? `<div class="ex-cli-ed"><label>Cliente<input class="field" data-exb-cli="nombre" value="${esc(b.nombre)}"></label><label>Nº cliente<input class="field" data-exb-cli="n" inputmode="numeric" value="${esc(b.n)}"></label></div>${b.nOrig && b.n !== b.nOrig ? '<p class="hint" style="margin:0">Al cambiar el número, el cliente vuelve a «Sin asignar» en Clientes.</p>' : ''}`
      : `<p class="small" style="margin:0"><b>${esc(b.nombre)}${b.n ? ' (' + esc(b.n) + ')' : ''}</b> · cliente del día (su nombre viene del PDF)</p>`)
    + b.items.map((i, k) => `<div class="ex-ed${i.quitar ? ' quitado' : ''}" data-k="${k}"><div class="ex-ed-r"><b>${esc(i.d || 'Producto nuevo')}</b>${i.quitar ? `<button type="button" class="add-nota" data-exb-deshacer="${k}">Deshacer</button>` : `<button type="button" class="add-nota ex-quitar" data-exb-quitar="${k}">Quitar</button>`}</div>
      <div class="ex-campos">
        <label class="ancho">Producto<input class="field" data-exb="d" value="${esc(i.d)}"></label>
        <label>Almacén<select class="field" data-exb="g"><option value="">Almacén</option>${opt(gsE, i.g)}</select></label>
        <label>Código<input class="field" data-exb="c" autocapitalize="characters" value="${esc(i.c)}"></label>
        <label>Cantidad<div class="ex-paso"><button type="button" data-exb-paso="-1" aria-label="Menos">−</button><input data-exb="q" type="number" inputmode="decimal" min="0" step="any" value="${esc(i.q)}" aria-label="Cantidad"><button type="button" data-exb-paso="1" aria-label="Más">+</button></div></label>
        <label>Unidad<select class="field" data-exb="um">${opt(umsE, i.um || 'UNIDAD')}</select></label>
      </div></div>`).join('')
    + `<button type="button" class="btn ghost sm" data-exb-anadir="1">+ Añadir producto</button>${exAvisos(b.items.filter(i => !i.quitar))}
    <div class="btnrow"><button type="button" class="btn sm" data-exb-guardar="1">✓ Guardar cambios</button><button type="button" class="btn ghost sm" data-exb-cancelar="1">Cancelar</button></div></div>`;
}
// Productos conocidos (almacén + código): los de hoy y los de los últimos días cargados.
function productosConocidos() {
  const m = new Map();
  [dia ? dia.productos : [], ...dias.map(d => d.productos || [])].forEach(ps => ps.forEach(pr => { const k = pr.g + '|' + pr.c; if (!m.has(k)) m.set(k, { g: pr.g, c: pr.c, d: pr.d, um: pr.um || 'UNIDAD' }); }));
  return [...m.values()].sort((a, b) => a.d.localeCompare(b.d) || a.g.localeCompare(b.g));
}
const optProd = pr => `${pr.d} · ${pr.c} · ${pr.g}`;
const optCli = c => `${c.nombre} · ${c.n}`;
// Clientes de días anteriores que hoy no tienen pedido (por número; el nombre, el del día más reciente).
function clientesOtrosDias() {
  const hoyN = new Set(clientesDia().map(c => c.n)), m = new Map();
  dias.filter(d => d.id !== fecha).sort((a, b) => b.id.localeCompare(a.id)).forEach(d => (d.clientes || []).forEach(c => {
    const n = String(c.n || c.p); if (!n || hoyN.has(n) || m.has(n)) return;
    m.set(n, { n, nombre: c.nombre || 'Cliente ' + n, otroDia: d.id });
  }));
  return [...m.values()];
}
function exCliente() {
  const t = $('#ex-cli').value.trim(); if (!t) return null;
  const cs = clientesDia(), mismoNombre = cs.filter(x => sinTildes(x.nombre).trim() === sinTildes(t));
  const c = cs.find(x => optCli(x) === t || x.n === t) || (mismoNombre.length === 1 ? mismoNombre[0] : null);
  if (c) return { existe: true, c };
  const o = clientesOtrosDias().find(x => optCli(x) === t); // de otro día: entra como cliente del día con su número
  return o ? { existe: false, nombre: o.nombre, n: o.n, otroDia: true } : { existe: false, nombre: t };
}
function exInfo() {
  const g = $('#ex-g').value, info = $('#ex-info'), cl = exCliente(), cod = $('#ex-c').value.trim().toUpperCase();
  $('#ex-n-l').hidden = !cl || cl.existe || !!cl.otroDia;
  exSync();
  const msgs = [];
  if (cl && cl.otroDia) msgs.push('Hoy no tiene pedido: se añade al día y saldrá en «Clientes» para que un chófer lo tome.');
  else if (cl && !cl.existe) msgs.push('Cliente nuevo: no está en el día. Saldrá en «Clientes» para que un chófer lo tome.');
  const pr = dia && g && cod ? dia.productos.find(i => i.g === g && i.c === cod) : null;
  if (pr) {
    const a = cl && cl.existe ? pr.a.find(x => cl.c.pedidos.includes(x.p)) : null;
    msgs.push(a ? `Este cliente ya pide ${fmtQ(a.q)} de este producto en ${g}: se sumará y quedará marcado como extra.` : `Este producto ya está en ${g} hoy: se sumará a su línea.`);
    if (est(pr)) msgs.push('⚠ Ya está marcado en Recogida: avisa al chófer.');
  } else if (cod && g) msgs.push(`Irá a la Recogida y al correo de ${g}.`);
  info.textContent = msgs.join(' ');
}
function renderExtras() {
  const form = $('#ex-form'); if (!form) return;
  const nE = $('#n-extras'), lista = $('#ex-lista');
  const items = Object.entries(extras).map(([id, x]) => ({ id, ...x }));
  const porCli = new Map();
  items.forEach(x => { if (!porCli.has(x.p)) porCli.set(x.p, []); porCli.get(x.p).push(x); });
  nE.textContent = porCli.size ? `${porCli.size} cliente${porCli.size === 1 ? '' : 's'} · ${items.length} producto${items.length === 1 ? '' : 's'}` : '';
  form.hidden = !dia; $('#ex-sin-dia').hidden = !!dia;
  if (!dia) { lista.innerHTML = ''; return; }
  const gs = [...new Set([...grupos().map(x => x.g), ...dias.flatMap(d => (d.productos || []).map(p => p.g))])].sort();
  ponOpts($('#ex-g'), '<option value="">Almacén</option>' + gs.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join(''));
  const ums = [...new Set(['UNIDAD', 'EK', ...dia.productos.map(p => p.um || 'UNIDAD')])];
  exGs = gs; exUms = ums;
  if (exEdit && !porCli.has(exEdit)) { exEdit = null; exBorr = null; } // lo borró otra persona
  if (exBorrando && !porCli.has(exBorrando)) exBorrando = null;
  // Mientras se escribe en el pedido que se edita, no se vuelve a pintar (se perdería el cursor); el borrador ya guarda lo escrito.
  const foco = document.activeElement;
  if (exEdit && foco && lista.contains(foco) && foco.matches('input,select,textarea') && foco.closest('.ex-editando')) { exInfo(); return; }
  ponOpts($('#ex-um'), ums.map(u => `<option value="${esc(u)}">${u === 'EK' ? 'EK (piezas)' : esc(u)}</option>`).join(''));
  const fichas = [...porCli.entries()].sort((a, b) => String(a[1][0].nombre).localeCompare(String(b[1][0].nombre))).map(([p, xs]) => {
    if (exEdit === p) return exEdicionHTML(p);
    const x0 = xs[0], cerrada = exCerradas.has(p);
    const porAlm = new Map(); xs.forEach(x => { if (!porAlm.has(x.g)) porAlm.set(x.g, []); porAlm.get(x.g).push(x); });
    const cuerpo = cerrada ? '' : [...porAlm.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([g, ys]) => `<div class="ex-alm"><div class="cp-h">${esc(g)}${chofAlm(g) ? ' · ' + esc(nombreDe(chofAlm(g))) : ''}</div>`
      // Dos líneas por producto (código y nombre arriba, cantidad debajo): antes la cantidad y «Borrar» se salían por la derecha en el celular.
      + ys.map(x => { const pr = exProdDia(x); return `<div class="ex-li" data-ex="${esc(x.id)}"><div class="ex-li-t"><span class="code">${esc(x.c)}</span><span class="d">${esc(x.d)}<small>${esc(x.nombre_por || '')}${x.ts ? ' · ' + horaCan(x.ts) : ''}${pr && est(pr) ? ' · ✓ marcado en Recogida' : ''}</small></span></div><span class="ex-cant">${esc(fmtQ(Number(x.q)))} ${esc(x.um === 'EK' ? 'EK' : x.um || 'UNIDAD')}</span></div>`; }).join('') + '</div>').join('')
      + (exBorrando === p
        ? `<div class="ex-confirm"><p><b>¿Borrar el pedido extra de ${esc(x0.nombre)}?</b></p><p>${xs.length === 1 ? 'Se quita su producto' : `Se quitan sus ${xs.length} productos`} de Recogida, Reparto y del correo al proveedor. No se puede deshacer.</p>${exAvisos(xs)}<div class="btnrow"><button type="button" class="btn sm ex-rojo-lleno" data-ex-borrar-si="${esc(p)}">Sí, borrar</button><button type="button" class="btn ghost sm" data-ex-borrar-no="1">Cancelar</button></div></div>`
        : `<div class="btnrow"><button type="button" class="btn ghost sm" data-ex-mas="${esc(p)}">+ Añadir producto</button><button type="button" class="btn ghost sm" data-ex-editar="${esc(p)}">✏️ Editar pedido</button><button type="button" class="btn ghost sm ex-rojo" data-ex-borrar-ped="${esc(p)}">🗑 Borrar pedido</button></div>`);
    return `<div class="prov-row ex-ficha" data-ficha="${esc(p)}"><button type="button" class="ex-cab" data-ex-tog="${esc(p)}" aria-expanded="${!cerrada}"><b>${esc(x0.nombre)}${x0.n ? ' (' + esc(x0.n) + ')' : ''}</b><span class="small">${xs.some(x => x.cliNuevo) ? '<span class="par">cliente nuevo</span> · ' : ''}${xs.length} producto${xs.length === 1 ? '' : 's'} extra · ${[...porAlm.keys()].map(esc).join(', ')}</span><span class="car">▾</span></button>${cuerpo}</div>`;
  });
  lista.innerHTML = fichas.length ? '<div class="prov-list">' + fichas.join('') + '</div>' : '<p class="small" style="margin:0">Hoy no hay extras.</p>';
  exInfo();
}
/* Búsqueda mientras se escribe (cliente y producto): lista propia bajo el campo, en lugar de <datalist>,
   que en el iPhone casi no se ve y solo encuentra el texto escrito tal cual. Busca por palabras, sin tildes,
   en cualquier orden. Lo elegido queda en un recuadro con «Cambiar»; el valor sigue en el input (oculto),
   con el mismo formato de antes (optCli / optProd), así que el resto del formulario no cambia. */
const EX_MAX = 8;
const exNuevo = { cli: false, prod: false }; // se eligió «＋ … nuevo» (el texto no está en la lista)
const exResaltar = (txt, ps) => {
  const t = String(txt), n = sinTildes(t), on = new Array(t.length).fill(false);
  if (n.length === t.length) ps.forEach(p => { let i = n.indexOf(p); while (p && i > -1) { for (let k = i; k < i + p.length; k++) on[k] = true; i = n.indexOf(p, i + 1); } });
  let o = '', d = false;
  [...t].forEach((ch, i) => { if (on[i] !== d) { o += on[i] ? '<mark>' : '</mark>'; d = on[i]; } o += esc(ch); });
  return o + (d ? '</mark>' : '');
};
function exBuscar(items, q, campos) {
  const ps = sinTildes(q).split(/\s+/).filter(Boolean); if (!ps.length) return { ps, res: [] };
  const res = items.map(it => {
    const ts = campos(it).map(x => sinTildes(x)), todo = ts.join(' ');
    if (!ps.every(p => todo.includes(p))) return null;
    let pts = it.hoy ? 5 : 0;
    ts.forEach(t => { if (t === ps.join(' ')) pts += 100; if (t.startsWith(ps[0])) pts += 20; if (t.split(/[\s\-·.\/]+/).some(w => w.startsWith(ps[0]))) pts += 8; });
    return { it, pts };
  }).filter(Boolean).sort((a, b) => b.pts - a.pts || String(campos(a.it)[0]).localeCompare(String(campos(b.it)[0])));
  return { ps, res };
}
const EXB = {
  cli: {
    inp: () => $('#ex-cli'), caja: () => $('#ex-cli-s'), eleg: () => $('#ex-cli-b .elegido'),
    items: () => [...clientesDia().map(c => ({ ...c, hoy: true })), ...clientesOtrosDias()],
    campos: c => [c.nombre, c.n], valor: optCli, nuevo: 'Cliente nuevo', nuevoSub: 'No está en el día: saldrá en «Clientes» para que un chófer lo tome',
    fila: (c, ps) => `<span class="t">${exResaltar(c.nombre, ps)}</span><span class="s">Cliente ${exResaltar(c.n, ps)}</span>${c.hoy ? '' : `<span class="g">otro día · ${esc(fmtF(c.otroDia))}</span>`}`,
    // Solo cuenta como elegido lo que se tocó en la lista (texto con el formato exacto), no lo que se va escribiendo:
    // así escribir «105» no se queda en el cliente 105 si se buscaba el 1050.
    actual: () => {
      const t = $('#ex-cli').value.trim(), c = clientesDia().find(x => optCli(x) === t);
      if (c) return { t: c.nombre, s: 'Cliente ' + c.n };
      const cl = exCliente();
      return cl && cl.otroDia ? { t: cl.nombre, s: 'Cliente ' + cl.n, tag: 'hoy sin pedido' } : exNuevo.cli ? { t, s: 'Cliente nuevo', tag: 'nuevo' } : null;
    },
    alElegir: () => setTimeout(() => { if (!$('#ex-prod').hidden) $('#ex-prod').focus(); }, 0)
  },
  prod: {
    inp: () => $('#ex-prod'), caja: () => $('#ex-prod-s'), eleg: () => $('#ex-prod-b .elegido'),
    items: () => { const hoyK = new Set(dia ? dia.productos.map(p => p.g + '|' + p.c) : []); return productosConocidos().map(p => ({ ...p, hoy: hoyK.has(p.g + '|' + p.c) })); },
    campos: p => [p.d, p.c], valor: optProd, nuevo: 'Producto nuevo', nuevoSub: 'Elige tú el almacén y escribe el código',
    fila: (p, ps) => `<span class="t">${exResaltar(p.d, ps)}</span><span class="s">${exResaltar(p.c, ps)} · ${esc(p.g)}</span><span class="g${p.hoy ? ' hoy' : ''}">${esc(p.g)}${p.hoy ? ' · hoy' : ''}</span>`,
    actual: () => { const t = $('#ex-prod').value.trim(); if (!t) return null; const pr = productosConocidos().find(x => optProd(x) === t); return pr ? { t: pr.d, s: `${pr.c} · ${pr.g}` } : exNuevo.prod ? { t, s: 'Producto nuevo', tag: 'nuevo' } : null; },
    alElegir: it => {
      if (it.nuevo) { $('#ex-g').value = ''; $('#ex-c').value = ''; setTimeout(() => $('#ex-g').focus(), 0); }
      else { $('#ex-g').value = it.g; $('#ex-c').value = it.c; $('#ex-um').value = it.um; setTimeout(() => $('#ex-q').focus(), 0); }
    }
  }
};
const exLista = { cli: [], prod: [] }, exSel = { cli: -1, prod: -1 };
// Muestra el recuadro «elegido» o el campo de búsqueda, según lo que haya en el input.
function exSync() {
  ['cli', 'prod'].forEach(k => {
    const B = EXB[k], a = B.inp().value.trim() ? B.actual() : null, el = B.eleg();
    if (!a) exNuevo[k] = false;
    B.inp().hidden = !!a; el.hidden = !a;
    if (a) { el.innerHTML = `<span>${esc(a.t)}${a.tag ? `<span class="nuevo-tag">${esc(a.tag)}</span>` : ''}<small>${esc(a.s)}</small></span><button type="button" data-ex-cambiar="${k}">Cambiar</button>`; exCerrar(k); }
  });
}
function exCerrar(k) { const c = EXB[k].caja(); c.hidden = true; EXB[k].inp().setAttribute('aria-expanded', 'false'); exLista[k] = []; }
function exSugerir(k) {
  const B = EXB[k], q = B.inp().value.trim(), c = B.caja();
  exNuevo[k] = false;
  if (!q) { exCerrar(k); return; }
  const { ps, res } = exBuscar(B.items(), q, B.campos);
  exLista[k] = [...res.slice(0, EX_MAX).map(r => r.it), { nuevo: true, texto: q }]; exSel[k] = -1;
  c.innerHTML = exLista[k].map((it, i) => it.nuevo
    ? `<button type="button" class="nuevo" role="option" data-i="${i}"><span class="t">＋ ${esc(B.nuevo)} «${esc(it.texto)}»</span><span class="s">${esc(B.nuevoSub)}</span></button>`
    : `<button type="button" role="option" data-i="${i}">${B.fila(it, ps)}</button>`).join('')
    + (res.length > EX_MAX ? `<span class="mas">Hay ${res.length - EX_MAX} más: sigue escribiendo para afinar</span>` : '');
  c.hidden = false; B.inp().setAttribute('aria-expanded', 'true');
}
function exElegir(k, it) {
  const B = EXB[k];
  B.inp().value = it.nuevo ? it.texto : B.valor(it); exNuevo[k] = !!it.nuevo;
  exCerrar(k); B.alElegir(it); exInfo();
}
['cli', 'prod'].forEach(k => {
  const B = EXB[k], inp = B.inp(), caja = B.caja();
  inp.addEventListener('input', () => { exSugerir(k); exInfo(); });
  inp.addEventListener('focus', () => exSugerir(k));
  inp.addEventListener('blur', () => setTimeout(() => exCerrar(k), 150));
  inp.addEventListener('keydown', e => {
    const L = exLista[k];
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && L.length) { e.preventDefault(); exSel[k] = (exSel[k] + (e.key === 'ArrowDown' ? 1 : -1) + L.length) % L.length; caja.querySelectorAll('[data-i]').forEach(b => b.setAttribute('aria-selected', String(+b.dataset.i === exSel[k]))); }
    else if (e.key === 'Enter' && L.length) { e.preventDefault(); exElegir(k, L[Math.max(exSel[k], 0)]); }
    else if (e.key === 'Escape') exCerrar(k);
  });
  // pointerdown (no click) para que el toque no cierre la lista antes de elegir
  caja.addEventListener('pointerdown', e => { const b = e.target.closest('[data-i]'); if (b) { e.preventDefault(); exElegir(k, exLista[k][+b.dataset.i]); } });
  B.eleg().addEventListener('click', e => {
    if (!e.target.closest('[data-ex-cambiar]')) return;
    inp.value = ''; exNuevo[k] = false;
    if (k === 'prod') { $('#ex-g').value = ''; $('#ex-c').value = ''; }
    exInfo(); inp.focus();
  });
});
$('#ex-c').addEventListener('input', exInfo);
$('#ex-g').addEventListener('change', exInfo);
$('#ex-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!esOficina() || !fecha) return;
  const cl = exCliente(), t = $('#ex-prod').value.trim(), g = $('#ex-g').value, c = $('#ex-c').value.trim().toUpperCase(), q = Number(String($('#ex-q').value).replace(',', '.'));
  if (!cl) { toast('Primero elige el cliente'); $('#ex-cli').focus(); return; }
  if (!t) { toast('Escribe el producto'); return; }
  if (!g) { toast('Elige el almacén del producto'); return; }
  if (!c) { toast('Falta el código del producto'); return; }
  if (!(q > 0)) { toast('Escribe una cantidad mayor que 0'); return; }
  const conocido = productosConocidos().find(x => x.g === g && x.c === c);
  const d = conocido ? conocido.d : t.replace(/( · [^·]*){1,2}$/, '');
  let datosCli;
  if (cl.existe) datosCli = { p: cl.c.pedidos[0], n: cl.c.n, nombre: cl.c.nombre, cliNuevo: false };
  else {
    const n = cl.otroDia ? cl.n : $('#ex-n').value.trim();
    const yaEsta = n && clientesDia().find(x => x.n === n);
    datosCli = yaEsta ? { p: yaEsta.pedidos[0], n: yaEsta.n, nombre: yaEsta.nombre, cliNuevo: false }
      : { p: 'EX-' + (n ? keyOf(n) : exClave(cl.nombre)), n: n || '', nombre: cl.nombre, cliNuevo: true };
  }
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const f = firma();
  const ok = await setDoc(doc(db, 'dias', fecha, 'extras', id), { g, c, d, um: $('#ex-um').value || 'UNIDAD', q, ...datosCli, nombre_por: f.nombre, uid: f.uid, ts: f.ts }).then(() => true, x => { errGuardar(x); return false; });
  if (!ok) return;
  toast(envios[g] ? `Añadido. El pedido de ${g} ya se envió: vuelve a enviarlo` : `Añadido: ${fmtQ(q)} ${d} (${g}) para ${datosCli.nombre}`);
  exCerradas.delete(datosCli.p);
  // El cliente queda escrito, para seguir añadiéndole productos.
  $('#ex-cli').value = optCli({ nombre: datosCli.nombre, n: datosCli.n || datosCli.p }); exNuevo.cli = true; // sigue elegido aunque aún no esté en el día
  $('#ex-prod').value = ''; exNuevo.prod = false; $('#ex-g').value = ''; $('#ex-c').value = ''; $('#ex-q').value = ''; $('#ex-n').value = '';
  exInfo(); $('#ex-prod').focus();
});
// Lo que se escribe en el pedido que se edita va al borrador (nada se guarda hasta «Guardar cambios»).
$('#ex-lista').addEventListener('input', e => {
  if (!exBorr) return; const t = e.target;
  if (t.dataset.exbCli) { exBorr[t.dataset.exbCli] = t.value; return; }
  const box = t.closest('.ex-ed'); if (!box || !t.dataset.exb) return;
  const it = exBorr.items[+box.dataset.k], f = t.dataset.exb;
  it[f] = f === 'c' ? t.value.trim().toUpperCase() : t.value;
  if (f === 'c' || f === 'g') { const pr = productosConocidos().find(x => x.g === it.g && x.c === it.c); if (pr) { it.d = pr.d; it.um = pr.um; const di = box.querySelector('[data-exb="d"]'); if (di) di.value = pr.d; const u = box.querySelector('[data-exb="um"]'); if (u) u.value = pr.um; } }
});
$('#ex-lista').addEventListener('change', e => { if (exBorr && e.target.dataset.exb === 'g') e.target.dispatchEvent(new Event('input', { bubbles: true })); });
async function exGuardarEdicion() {
  const b = exBorr, p = exEdit; if (!b || !esOficina() || !fecha) return;
  const vivos = b.items.filter(i => !i.quitar);
  if (b.cliNuevo && !String(b.nombre).trim()) { toast('Falta el nombre del cliente'); return; }
  for (const i of vivos) {
    const q = Number(String(i.q).replace(',', '.'));
    if (!String(i.d).trim()) { toast('Hay un producto sin nombre'); return; }
    if (!i.g) { toast(`Elige el almacén de ${i.d}`); return; }
    if (!String(i.c).trim()) { toast(`Falta el código de ${i.d}`); return; }
    if (!(q > 0)) { toast(`La cantidad de ${i.d} tiene que ser mayor que 0`); return; }
  }
  if (!vivos.length) { exBorrando = p; exEdit = null; exBorr = null; renderExtras(); toast('Sin productos: ¿borrar el pedido completo?'); return; }
  const f = firma(), cli = { p, n: b.cliNuevo ? String(b.n).trim() : b.n, nombre: b.cliNuevo ? String(b.nombre).trim() : b.nombre, cliNuevo: !!b.cliNuevo };
  const ops = b.items.map(i => {
    if (i.quitar) return i.nuevo ? null : deleteDoc(doc(db, 'dias', fecha, 'extras', i.id));
    const datos = { g: i.g, c: String(i.c).trim().toUpperCase(), d: String(i.d).trim(), um: i.um || 'UNIDAD', q: Number(String(i.q).replace(',', '.')), ...cli, nombre_por: f.nombre, uid: f.uid, ts: f.ts };
    const id = i.nuevo ? Date.now().toString(36) + Math.random().toString(36).slice(2, 6) : i.id;
    return setDoc(doc(db, 'dias', fecha, 'extras', id), datos, i.nuevo ? undefined : { merge: true });
  }).filter(Boolean);
  const ok = await Promise.all(ops).then(() => true, x => { errGuardar(x); return false; });
  if (!ok) return;
  exEdit = null; exBorr = null; renderExtras(); toast('✓ Cambios guardados');
}
$('#ex-lista').addEventListener('click', async e => {
  const tg = e.target.closest('[data-ex-tog]');
  if (tg) { const p = tg.dataset.exTog; if (exCerradas.has(p)) exCerradas.delete(p); else exCerradas.add(p); renderExtras(); return; }
  const mas = e.target.closest('[data-ex-mas]');
  if (mas) {
    const x = Object.values(extras).find(y => y.p === mas.dataset.exMas); if (!x) return;
    $('#ex-cli').value = optCli({ nombre: x.nombre, n: x.n || x.p }); exNuevo.cli = true;
    $('#ex-prod').value = ''; exNuevo.prod = false; $('#ex-g').value = ''; $('#ex-c').value = ''; $('#ex-q').value = '';
    exInfo(); $('#ex-form').scrollIntoView({ behavior: 'smooth', block: 'start' }); $('#ex-prod').focus();
    return;
  }
  const t = e.target.closest('button'); if (!t) return; const d = t.dataset;
  if (d.exEditar) {
    const xs = exDeCli(d.exEditar); if (!xs.length) return; const x0 = xs[0];
    exEdit = d.exEditar; exBorrando = null;
    exBorr = { nombre: x0.nombre || '', n: x0.n || '', nOrig: x0.n || '', cliNuevo: xs.some(x => x.cliNuevo), items: xs.map(x => ({ id: x.id, g: x.g, c: x.c, d: x.d, q: x.q, um: x.um || 'UNIDAD' })) };
    renderExtras(); return;
  }
  if (d.exBorrarPed) { exBorrando = d.exBorrarPed; exEdit = null; exBorr = null; renderExtras(); return; }
  if (d.exBorrarNo) { exBorrando = null; renderExtras(); return; }
  if (d.exBorrarSi) {
    const xs = exDeCli(d.exBorrarSi), nom = xs[0] ? xs[0].nombre : ''; if (!xs.length || !esOficina()) return;
    t.disabled = true;
    const ok = await Promise.all(xs.map(x => deleteDoc(doc(db, 'dias', fecha, 'extras', x.id)))).then(() => true, x => { errGuardar(x); return false; });
    t.disabled = false; if (!ok) return;
    exBorrando = null; renderExtras(); toast(`Pedido extra de ${nom} borrado`); return;
  }
  if (!exBorr) return;
  if (d.exbCancelar) { exEdit = null; exBorr = null; renderExtras(); return; }
  if (d.exbQuitar) { exBorr.items[+d.exbQuitar].quitar = true; renderExtras(); return; }
  if (d.exbDeshacer) { exBorr.items[+d.exbDeshacer].quitar = false; renderExtras(); return; }
  if (d.exbAnadir) { exBorr.items.push({ id: null, nuevo: true, g: '', c: '', d: '', q: 1, um: 'UNIDAD' }); renderExtras(); return; }
  if (d.exbPaso) {
    const box = t.closest('.ex-ed'), it = exBorr.items[+box.dataset.k];
    it.q = Math.max(0, Math.round(((Number(String(it.q).replace(',', '.')) || 0) + Number(d.exbPaso)) * 1000) / 1000);
    box.querySelector('[data-exb="q"]').value = it.q; return;
  }
  if (d.exbGuardar) { t.disabled = true; await exGuardarEdicion(); t.disabled = false; }
});

/* ================= PEDIDOS A PROVEEDORES (oficina) y ENVÍOS (chóferes) ================= */
// Los correos de cada almacén y el de reparto se guardan UNA vez (proveedores/correos); solo oficina los cambia.
// Cada día, «Enviar pedido» abre el correo de quien lo manda con todo escrito; reparto siempre va en copia.
// Oficina envía el de cualquier almacén (Oficina → Pedidos a proveedores).
// Cada chófer envía solo el de los almacenes que tiene asignados ese día (pestaña «Envíos»).
// Antes de enviar se puede revisar el correo completo con «Revisar correo».
let correosProv = { alm: {}, reparto: [] }, envios = {}, unsubProv = null, unsubEnv = null, editProv = null, editDraft = null, pegarProv = null;
const verPed = new Set(); // almacenes con el correo desplegado para revisarlo
let errProv = false;
function renderProvs() { renderPedidos(); renderEnvios(); }
const RE_MAIL = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[a-z]{2,}$/i;
const partirCorreos = t => [...new Set(String(t || '').split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean))];
function suscribirPedidos() {
  if (unsubProv) { unsubProv(); unsubProv = null; }
  if (unsubEnv) { unsubEnv(); unsubEnv = null; }
  envios = {};
  errProv = false;
  if (!esOficina() && !esChofer()) return;
  unsubProv = onSnapshot(doc(db, 'proveedores', 'correos'), s => { const d = s.exists() ? s.data() : {}; correosProv = { alm: d.alm || {}, reparto: d.reparto || [] }; errProv = false; renderProvs(); }, () => { errProv = true; renderProvs(); });
  if (fecha) unsubEnv = onSnapshot(collection(db, 'dias', fecha, 'envios'), snap => { envios = {}; snap.forEach(x => envios[x.id] = x.data()); renderProvs(); }, () => { });
}
function pedidoDe(g) {
  const gr = grupos().find(x => x.g === g); if (!gr) return null;
  const asunto = `Antonio Viña – Pedido – ${g}`;
  // Un bloque por producto: «código · cantidad», la descripción debajo y una raya entre productos.
  const unid = pr => { const u = isEK(pr) ? 'EK' : (pr.um || 'UNIDAD'); return ['UNIDAD', 'UD', 'UDS'].includes(u) ? 'UD' : u; };
  const txtU = (u, q) => u === 'UD' ? (q === 1 ? 'ud.' : 'uds.') : u === 'CAJA' ? (q === 1 ? 'caja' : 'cajas') : u === 'KG' ? 'kg' : u;
  const RAYA = '────────────────────';
  const lineas = gr.items.map(pr => `${pr.c}  ·  ${fmtQ(pr.q)} ${txtU(unid(pr), pr.q)}${pr.extra ? ` (${txtExtra(pr.q, pr.extra)})` : ''}\n${pr.d}`);
  const sumas = new Map(); gr.items.forEach(pr => sumas.set(unid(pr), (sumas.get(unid(pr)) || 0) + pr.q));
  const totalU = [...sumas].map(([u, q]) => `${fmtQ(+q.toFixed(3))} ${txtU(u, q)}`).join(' · ');
  const cuerpo = `Buenos días,\n\nEste es nuestro pedido para el día ${fmtF(fecha)} (almacén ${g}):\n\n${RAYA}\n${lineas.join(`\n${RAYA}\n`)}\n${RAYA}\n\nTotal: ${gr.items.length} producto${gr.items.length === 1 ? '' : 's'} · ${totalU}\n\nGracias.\nDistribuciones Antonio Viña`;
  const para = correosProv.alm[g] || [], cc = correosProv.reparto || [];
  const url = `mailto:${para.map(encodeURIComponent).join(',')}?${cc.length ? 'cc=' + cc.map(encodeURIComponent).join(',') + '&' : ''}subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(cuerpo)}`;
  return { asunto, cuerpo, para, cc, url, n: gr.items.length };
}
const extrasDespues = (g, ts) => Object.values(extras).some(x => x.g === g && String(x.ts || '') > String(ts || ''));
// Una fila de pedido (la usan oficina y chóferes): estado, revisar el correo completo, enviar y copiar.
function filaPedido(g, extra = '') {
  const P = pedidoDe(g), e = envios[g], ver = verPed.has(g);
  const largo = P.url.length > 1900;
  return `<div class="prov-row" data-g="${esc(g)}" data-busca="${esc(sinTildes(g))}"><div><b>${esc(g)}</b><small>${P.n} productos · ${P.para.length ? P.para.map(esc).join(', ') : `<span class="par">⚠ Sin correo${esOficina() ? '' : ': avisa a oficina'}</span>`}</small>
      <small>${e ? `<span class="ok">✓ Enviado ${horaCan(e.ts)} · ${esc(e.nombre || '')}</span>` : P.para.length ? '— Sin enviar' : ''}</small>
      ${e && extrasDespues(g, e.ts) ? '<small><span class="par">⚠ Hay extras nuevos después del envío: vuelve a enviar</span></small>' : ''}</div>
      <div class="btnrow"><button type="button" class="btn ghost sm" data-ver-ped="${esc(g)}" aria-expanded="${ver}">${ver ? 'Ocultar correo' : 'Revisar correo'}</button>${P.para.length ? `<a class="btn sm" href="${esc(P.url)}" data-enviar="${esc(g)}">${e ? 'Volver a enviar' : 'Enviar pedido'}</a>` : ''}<button type="button" class="btn ghost sm" data-copiar-ped="${esc(g)}">Copiar</button>${extra}</div>
      ${ver ? `<pre class="msg ped-ver">${esc(textoPedido(P))}</pre>` : ''}
      ${largo ? '<p class="hint" style="margin:0">Pedido largo: si tu correo lo corta, usa «Copiar» y pégalo.</p>' : ''}</div>`;
}
const textoPedido = P => `Para: ${P.para.join(', ') || '—'}\nCC: ${P.cc.join(', ') || '—'}\nAsunto: ${P.asunto}\n\n${P.cuerpo}`;
// Pestaña «Envíos» (chóferes): solo los almacenes que tiene asignados hoy.
function renderEnvios() {
  const box = $('#envios'), tab = $('#t-envios'); if (!box) return;
  if (!esChofer()) { box.innerHTML = ''; tab.querySelector('.tl').textContent = 'Envíos'; return; }
  const mios = misAlmacenes();
  const pend = mios.filter(g => (correosProv.alm[g] || []).length && (!envios[g] || extrasDespues(g, envios[g].ts))).length;
  tab.querySelector('.tl').textContent = pend ? `Envíos · ${pend}` : 'Envíos';
  if (errProv) { box.innerHTML = '<p class="small">No se pudieron leer los correos de los proveedores. Avisa a oficina.</p>'; return; }
  if (!dia) { box.innerHTML = '<div class="empty"><p>Cuando se cargue el día aparecerán aquí los pedidos de tus almacenes.</p></div>'; return; }
  if (!mios.length) { box.innerHTML = '<div class="empty"><p>Hoy no tienes almacenes asignados. Oficina los asigna en «Almacenes del día».</p></div>'; return; }
  box.innerHTML = '<div class="prov-list">' + mios.map(g => filaPedido(g)).join('') + '</div>';
}
function renderPedidos() {
  const box = $('#pedidos'), nP = $('#n-pedidos'); if (!box) return;
  if (!esOficina()) { box.innerHTML = ''; return; }
  if (errProv) { box.innerHTML = '<p class="small">No se pudieron leer los correos (revisa las reglas de Firebase).</p>'; return; }
  const rep = correosProv.reparto || [];
  const editor = (clave, lista) => `<div class="prov-edit"><input type="text" id="prov-in" class="prov-in" data-clave="${esc(clave)}" value="${esc(editDraft ?? lista.join(', '))}" placeholder="correo1@ejemplo.com, correo2@ejemplo.com" inputmode="email" autocomplete="off"><div class="btnrow"><button type="button" class="btn sm" data-prov-guardar="${esc(clave)}">Guardar</button><button type="button" class="btn ghost sm" data-prov-cancelar>Cancelar</button></div><p class="hint" style="margin:0">Separa varios correos con coma. Déjalo vacío para quitarlos.</p></div>`;
  let h = `<p class="small" style="margin:0">«Revisar correo» muestra el correo completo. «Enviar pedido» abre tu correo con el pedido ya escrito; solo revisa y envía. Reparto va siempre en copia.</p>`;
  h += `<div class="prov-row prov-rep"><div><b>Copia a reparto</b><small>${rep.length ? rep.map(esc).join(', ') : '<span class="par">⚠ Sin correo de reparto</span>'}</small></div>${editProv === '__reparto' ? '' : '<button type="button" class="add-nota" data-prov-editar="__reparto">Editar</button>'}</div>`;
  if (editProv === '__reparto') h += editor('__reparto', rep);
  if (!dia) { h += '<p class="small">Cuando se cargue el día aparecerán los pedidos de cada almacén.</p>'; nP.textContent = ''; nP.classList.remove('aviso'); }
  else {
    let pend = 0;
    h += '<div class="prov-list">' + grupos().map(gr => {
      const g = gr.g, P = pedidoDe(g), e = envios[g];
      if (P.para.length && (!e || extrasDespues(g, e.ts))) pend++;
      const extra = editProv === g ? '' : `<button type="button" class="add-nota" data-prov-editar="${esc(g)}">${P.para.length ? 'Editar correos' : 'Añadir correos'}</button>`;
      return filaPedido(g, extra) + (editProv === g ? editor(g, P.para) : '');
    }).join('') + '</div><p class="small" id="ped-nada" style="margin:0" hidden>Ningún proveedor con esas siglas hoy.</p>';
    nP.textContent = pend ? `⚠ ${pend} sin enviar` : (Object.keys(envios).length ? '✓ Enviados' : 'Sin correos');
    nP.classList.toggle('aviso', !!pend);
  }
  // Pegar una lista entera (de una vez): «CA  a@x.es, b@y.es» por línea, o copiada de Excel.
  h += pegarProv === null
    ? '<div class="btnrow"><button type="button" class="btn ghost sm" data-prov-pegar>Pegar lista de correos</button></div>'
    : `<div class="prov-edit"><textarea id="prov-lista" rows="5" placeholder="CA   pedidos@prov1.es, juan@prov1.es&#10;CEN  ventas@prov2.es">${esc(pegarProv)}</textarea><div id="prov-prev" class="small"></div><div class="btnrow"><button type="button" class="btn sm" data-prov-lista-ok>Guardar lista</button><button type="button" class="btn ghost sm" data-prov-cancelar>Cancelar</button></div><p class="hint" style="margin:0">Una línea por almacén: el nombre del almacén y sus correos. Solo cambia los almacenes que pongas.</p></div>`;
  const activo = document.activeElement && document.activeElement.closest && document.activeElement.closest('#pedidos') ? document.activeElement.id || null : null;
  box.innerHTML = h;
  filtrarPedidos();
  if (pegarProv !== null) previsualizarLista();
  const enfocar = activo === 'prov-lista' ? $('#prov-lista') : activo === 'prov-in' ? $('#pedidos .prov-in') : null;
  if (enfocar) { enfocar.focus(); enfocar.setSelectionRange(enfocar.value.length, enfocar.value.length); }
}
// Buscador de «Pedidos a proveedores»: busca solo por las siglas del proveedor (CA, CEN…), por cómo empiezan.
function sinTildes(t) { return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
function filtrarPedidos() {
  // Se pueden poner varias siglas a la vez: «CA CEN» o «CA, CEN».
  const q = sinTildes($('#buscar-ped').value).split(/[\s,;]+/).filter(Boolean);
  const filas = [...document.querySelectorAll('#pedidos .prov-row[data-busca]')];
  let vistas = 0;
  filas.forEach(f => { const ok = !q.length || q.some(w => f.dataset.busca.startsWith(w)); f.hidden = !ok; if (ok) vistas++; });
  const nada = $('#ped-nada'); if (nada) nada.hidden = !(q.length && filas.length && !vistas);
}
$('#buscar-ped').addEventListener('input', filtrarPedidos);
function leerLista(txt) {
  const conocidos = new Set(grupos().map(x => x.g).concat(Object.keys(correosProv.alm)));
  const res = [], malos = [];
  String(txt || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach(l => {
    const m = l.match(/^([^\s,;\t]+)[\s,;\t]+(.*)$/); if (!m) { malos.push(l); return; }
    const g = m[1].toUpperCase(), cs = partirCorreos(m[2]);
    res.push({ g, cs: cs.filter(c => RE_MAIL.test(c)), malos: cs.filter(c => !RE_MAIL.test(c)), nuevo: !conocidos.has(g) });
  });
  return { res, malos };
}
function previsualizarLista() {
  const out = $('#prov-prev'), t = $('#prov-lista'); if (!out || !t) return;
  const { res, malos } = leerLista(t.value);
  out.innerHTML = res.map(r => `<div>${esc(r.g)}: ${r.cs.length} correo${r.cs.length === 1 ? '' : 's'}${r.nuevo ? ' · <span class="par">almacén que no está hoy</span>' : ''}${r.malos.length ? ` · <span class="no">mal escrito: ${r.malos.map(esc).join(', ')}</span>` : ''}</div>`).join('')
    + (malos.length ? `<div class="no">No entendí: ${malos.map(esc).join(' | ')}</div>` : '');
}
const guardarCorreos = cambio => setDoc(doc(db, 'proveedores', 'correos'), { ...cambio, ...firma() }, { merge: true }).then(() => true, e => { errGuardar(e); return false; });
$('#pedidos').addEventListener('input', e => { if (e.target.id === 'prov-lista') { pegarProv = e.target.value; previsualizarLista(); } if (e.target.id === 'prov-in') editDraft = e.target.value; });
// Botones comunes a «Pedidos a proveedores» (oficina) y «Envíos» (chóferes).
function accionPedido(t) {
  const ver = t.closest('[data-ver-ped]');
  if (ver) { const g = ver.dataset.verPed; if (verPed.has(g)) verPed.delete(g); else verPed.add(g); renderProvs(); return true; }
  const env = t.closest('[data-enviar]');
  if (env) {
    const g = env.dataset.enviar;
    // Un chófer solo envía lo de sus almacenes (también lo comprueban las reglas de Firebase).
    if (!esOficina() && chofAlm(g) !== (yo && yo.uid)) { toast('Ese almacén ya no está asignado a ti'); return true; }
    setDoc(doc(db, 'dias', fecha, 'envios', g), { para: correosProv.alm[g] || [], cc: correosProv.reparto || [], ...firma() }).catch(errGuardar);
    return true;
  }
  const cp = t.closest('[data-copiar-ped]');
  if (cp) { copiarTexto(textoPedido(pedidoDe(cp.dataset.copiarPed))); return true; }
  return false;
}
$('#envios').addEventListener('click', e => {
  const env = e.target.closest('[data-enviar]');
  if (env && !esOficina() && chofAlm(env.dataset.enviar) !== (yo && yo.uid)) e.preventDefault(); // no abrir el correo
  accionPedido(e.target);
});
$('#pedidos').addEventListener('click', async e => {
  const t = e.target;
  if (accionPedido(t)) return;
  const ed = t.closest('[data-prov-editar]');
  if (ed) { editProv = ed.dataset.provEditar; editDraft = null; pegarProv = null; renderPedidos(); const i = $('#pedidos .prov-in'); if (i) i.focus(); return; }
  if (t.closest('[data-prov-cancelar]')) { editProv = null; editDraft = null; pegarProv = null; renderPedidos(); return; }
  const gu = t.closest('[data-prov-guardar]');
  if (gu) {
    const clave = gu.dataset.provGuardar, cs = partirCorreos($('#pedidos .prov-in').value), malos = cs.filter(c => !RE_MAIL.test(c));
    if (malos.length) { toast('Revisa: ' + malos.join(', ')); return; }
    const ok = await guardarCorreos(clave === '__reparto' ? { reparto: cs } : { alm: { [clave]: cs } });
    if (ok) { toast(clave === '__reparto' ? 'Correo de reparto guardado' : `Correos de ${clave} guardados`); editProv = null; editDraft = null; renderPedidos(); }
    return;
  }
  if (t.closest('[data-prov-pegar]')) { pegarProv = ''; editProv = null; renderPedidos(); $('#prov-lista').focus(); return; }
  if (t.closest('[data-prov-lista-ok]')) {
    const { res, malos } = leerLista($('#prov-lista').value);
    if (!res.length) { toast('La lista está vacía'); return; }
    if (malos.length || res.some(r => r.malos.length)) { toast('Hay correos o líneas mal escritas: corrígelas antes de guardar'); return; }
    const alm = {}; res.forEach(r => alm[r.g] = r.cs);
    if (await guardarCorreos({ alm })) { toast(`Correos guardados para ${res.length} almacén${res.length === 1 ? '' : 'es'}`); pegarProv = null; renderPedidos(); }
  }
});

/* ================= refresco general ================= */
function refreshAll() {
  suscribirEntregas(); suscribirNotas(); renderNotas();
  refreshRecogida(); refreshReparto(); renderStats();
  const v = vista();
  if (v === 'resumen') renderResumen(); if (v === 'clientes') renderClientes(); if (v === 'traspasos') renderTraspasos(); if (v === 'oficina') renderOficina();
  if (v === 'caja') renderCajaV(true); // no se repinta mientras se escribe el recuento
  renderEnvios(); // también pone al día el contador de la pestaña
}

/* ================= días ================= */
// fechaSel: el día elegido (puede no estar cargado todavía). fecha: el día cargado que se muestra.
let fechaSel = null, ultimoHoy = hoy();
$('#fecha').addEventListener('change', e => selectFecha(e.target.value));
function renderFechas() {
  const s = $('#fecha'), h = hoy();
  const opts = dias.map(d => `<option value="${esc(d.id)}">${d.id === h ? 'Hoy · ' : ''}${diaF(d.id)} ${fmtF(d.id)} · ${d.productos.length} productos · ${d.clientes.length} pedidos${d.origen === 'correo' ? ' · por correo' : ''}</option>`);
  if (!dias.some(d => d.id === h)) opts.unshift(`<option value="${h}">Hoy · ${diaF(h)} ${fmtF(h)} · sin cargar</option>`);
  s.innerHTML = opts.join('');
  if (fechaSel) s.value = fechaSel;
}
function setDia(d) {
  diaBase = d || null;
  dia = d ? { ...d, productos: d.productos.map(p => ({ ...p, q: Number(p.q), a: (p.a || []).map(a => ({ ...a, q: Number(a.q) })) })), clientes: [...d.clientes] } : null;
  if (dia) sumarExtras(dia);
  cliBy = {}; nDe = {}; if (dia) dia.clientes.forEach(c => { cliBy[c.p] = c; nDe[c.p] = String(c.n || c.p); });
}
// Suma los extras al día: si el producto ya está en ese almacén, se suma a su línea
// (y si ese cliente ya lo pedía, a su cantidad); si no, se crea la línea. Cada línea
// guarda cuánto es extra (pr.extra y a.extra) para avisarlo.
function sumarExtras(D) {
  const lista = Object.entries(extras).map(([id, x]) => ({ id, ...x, q: Number(x.q) })).filter(x => x.q > 0 && x.g && x.c && x.p)
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  lista.forEach(x => {
    if (!D.clientes.some(c => c.p === x.p)) D.clientes.push({ p: x.p, n: x.n || x.p, nombre: x.nombre || 'Cliente ' + (x.n || ''), extra: true });
    let pr = D.productos.find(i => i.g === x.g && i.c === x.c);
    if (!pr) { pr = { g: x.g, c: x.c, d: x.d || x.c, um: x.um || 'UNIDAD', q: 0, k: 'x_' + keyOf(x.g) + '_' + keyOf(x.c), a: [], nuevo: true }; D.productos.push(pr); }
    pr.q += x.q; pr.extra = (pr.extra || 0) + x.q;
    let a = pr.a.find(y => y.p === x.p);
    if (!a) { a = { p: x.p, q: 0 }; pr.a.push(a); }
    a.q += x.q; a.extra = (a.extra || 0) + x.q;
  });
}
// Aviso de lo extra: «3 extra» o, si la línea tenía más, «incluye 3 extra».
const txtExtra = (total, ex) => !ex ? '' : Math.abs(total - ex) < 0.0001 ? `${fmtQ(ex)} extra` : `incluye ${fmtQ(ex)} extra`;
const chipExtra = (total, ex) => ex ? `<span class="chip-st tag-extra">＋ ${txtExtra(total, ex)}</span>` : '';
const coleccion = (nombre, fn) => onSnapshot(collection(db, 'dias', fecha, nombre), snap => { const m = {}; snap.forEach(x => m[x.id] = x.data()); fn(m); refreshAll(); }, errConexion);
function selectFecha(id) {
  fechaSel = id || hoy();
  const d = dias.find(x => x.id === fechaSel);
  const nueva = d ? fechaSel : null;
  const changed = fecha !== nueva;
  if (changed) extras = {};
  fecha = nueva; setDia(d);
  renderFechas();
  buildRecogida(); buildReparto();
  if (changed) {
    rec = {}; rep = {}; asig = {}; almDia = {}; tras = {}; extras = {}; revi = {};
    subsDia.forEach(u => u()); subsDia = [];
    if (fecha) subsDia = [
      coleccion('recogida', m => rec = m), coleccion('reparto', m => rep = m), coleccion('asignaciones', m => asig = m),
      coleccion('almacenes', m => almDia = m), coleccion('traspasos', m => tras = m), coleccion('revision', m => revi = m),
      coleccion('extras', m => { extras = m; setDia(diaBase); buildRecogida(); buildReparto(); renderPedidos(); }),
    ];
  }
  if (changed) suscribirPedidos();
  refreshAll();
}
onSnapshot(query(collection(db, 'dias'), orderBy('fecha', 'desc'), limit(10)), snap => {
  dias = snap.docs.map(x => ({ id: x.id, ...x.data() }));
  if (fecha && fecha === fechaSel && dias.some(x => x.id === fecha)) { setDia(dias.find(x => x.id === fecha)); renderFechas(); buildRecogida(); buildReparto(); refreshAll(); }
  else selectFecha(fechaSel || hoy()); // al abrir: siempre el día de hoy; si se publica mientras esperan, aparece solo
}, errConexion);
// Si la app queda abierta y cambia el día, pasa sola al nuevo día.
function revisarCambioDeDia() {
  const h = hoy();
  if (h !== ultimoHoy) { const estabaEnHoy = fechaSel === ultimoHoy; ultimoHoy = h; if (estabaEnHoy) { selectFecha(h); toast('Nuevo día: ' + diaF(h) + ' ' + fmtF(h)); } else renderFechas(); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) revisarCambioDeDia(); });
setInterval(revisarCambioDeDia, 60000);

/* ================= CARGA DE PDF (oficina) ================= */
let pdfProv = null, pdfDiario = null, cruce = null, unsubReg = null;
function suscribirRegistro() {
  if (unsubReg) { unsubReg(); unsubReg = null; }
  if (esOficina()) unsubReg = onSnapshot(query(collection(db, 'registro'), orderBy('ts', 'desc'), limit(12)), snap => renderRegistro(snap.docs.map(x => x.data())), () => { $('#registro').innerHTML = '<li class="small">No se pudo leer el historial (revisa las reglas de Firebase).</li>'; });
}
const ETQ = { publicado: '✅ Publicado', 'no-cuadra': '❌ No cuadra (no se publicó)', error: '❌ Error en los PDF', falta: '⚠️ Falta un PDF', duplicado: 'ℹ️ Ya estaba cargado' };
function renderRegistro(rows) {
  const ul = $('#registro'), nC = $('#n-correo');
  // En la barra cerrada: cómo fue la última carga.
  nC.textContent = rows.length ? `${ETQ[rows[0].estado] || rows[0].estado}${rows[0].fecha ? ' · ' + fmtF(rows[0].fecha).slice(0, 5) : ''}` : '';
  nC.classList.toggle('aviso', !!rows.length && rows[0].estado !== 'publicado' && rows[0].estado !== 'duplicado');
  if (!rows.length) { ul.innerHTML = `<li class="small">${DEMO ? 'En modo prueba no hay carga por correo: usa la carga manual de abajo.' : 'Todavía no ha llegado ningún correo con PDF.'}</li>`; return; }
  ul.innerHTML = rows.map(r => `<li class="${esc(r.estado)}"><span class="t">${ETQ[r.estado] || esc(r.estado)}${r.fecha ? ' · día ' + fmtF(r.fecha) : ''}</span><span class="m">${esc(r.mensaje || '')}</span><span class="m">${r.ts ? new Date(r.ts).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}${r.de ? ' · de ' + esc(r.de) : ''}</span></li>`).join('');
}
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('No se pudo cargar el lector de PDF')); document.head.appendChild(s); }); }
async function leerPdf(file) {
  if (!window.pdfjsLib) {
    await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }
  return pdfLines(window.pdfjsLib, new Uint8Array(await file.arrayBuffer()));
}
async function onFile(file, esperado) {
  if (!file) return;
  const box = $(esperado === 'proveedores' ? '#fb-prov' : '#fb-diario');
  box.querySelector('.st').textContent = 'Leyendo ' + file.name + '…';
  try {
    const lines = await leerPdf(file);
    const tipo = tipoDePdf(lines);
    if (!tipo) throw new Error('Este PDF no parece ni «Ventas por productos» ni «Diario de ventas»');
    if (tipo === 'almacen') throw new Error('Este es el «Diario de ventas por Almacén»: no hace falta. Sube el «Diario de ventas detallado UM»');
    if (tipo === 'proveedores') { pdfProv = parseProveedores(lines); marcarBox('#fb-prov', `${file.name} · ${pdfProv.productos.length} productos`); }
    else { pdfDiario = parseDiario(lines); marcarBox('#fb-diario', `${file.name} · ${pdfDiario.pedidos.length} pedidos`); }
    if (tipo !== esperado) toast('Ese PDF era el otro listado; lo puse en su sitio');
    if (box.id === 'fb-prov' && tipo !== 'proveedores' && !pdfProv) box.querySelector('.st').textContent = 'Falta este PDF';
    if (box.id === 'fb-diario' && tipo !== 'diario' && !pdfDiario) box.querySelector('.st').textContent = 'Falta este PDF';
    verificar();
  } catch (x) { console.error(x); box.classList.remove('listo'); box.querySelector('.st').textContent = x.message || 'No se pudo leer el PDF'; }
}
function marcarBox(sel, txt) { const b = $(sel); b.classList.add('listo'); b.querySelector('.st').textContent = '✓ ' + txt; }
$('#f-prov').addEventListener('change', e => onFile(e.target.files[0], 'proveedores'));
$('#f-diario').addEventListener('change', e => onFile(e.target.files[0], 'diario'));
function verificar() {
  const v = $('#verif');
  if (!pdfProv || !pdfDiario) { v.hidden = true; return; }
  cruce = cruzar(pdfProv, pdfDiario);
  const X = cruce, lineas = X.productos.reduce((s, p) => s + p.a.length, 0), nEK = X.productos.filter(p => p.um === 'EK').length;
  const existe = dias.some(d => d.id === X.fecha);
  let h = `<span class="lbl">Comprobación del ${fmtF(X.fecha) || '¿fecha?'}</span>
    <div class="check"><div><b>${X.productos.length}</b><span>Productos</span></div><div><b>${X.clientes.length}</b><span>Pedidos</span></div><div><b>${lineas}</b><span>Líneas</span></div><div><b>${nEK}</b><span>EK</span></div></div>`;
  if (X.problemas.length) h += `<div class="alerta-box" style="margin-top:10px">No cuadran ${X.problemas.length} producto(s):<br>${X.problemas.map(p => `${esc(p.c)} ${esc(p.d)}: proveedor ${fmtQ(p.proveedor)} · clientes ${fmtQ(p.clientes)}`).join('<br>')}</div>`;
  else h += `<div class="okbox" style="margin-top:10px">✓ Cuadra: lo que se recoge en proveedores es igual a lo que se reparte a clientes.</div>`;
  h += htmlDevoluciones(X.devoluciones);
  if (X.fechasDistintas) h +=`<div class="warnbox" style="margin-top:10px">Los dos PDF tienen fechas distintas (${fmtF(pdfProv.fecha)} y ${fmtF(pdfDiario.fecha)}). Revisa que sean del mismo día.</div>`;
  if (!X.fecha) h += `<div class="warnbox" style="margin-top:10px">No encontré la fecha en los PDF.</div>`;
  if (existe) h += `<div class="warnbox" style="margin-top:10px">Ya hay datos del ${fmtF(X.fecha)}. Si publicas, se reemplaza la lista y se conservan las marcas de los productos que sigan.</div>`;
  h += `<div class="btnrow" style="margin-top:12px"><button class="btn" id="publicar" type="button" ${X.fecha ? '' : 'disabled'}>${existe ? 'Reemplazar' : 'Publicar'} el día ${fmtF(X.fecha)}${X.problemas.length ? ' de todos modos' : ''}</button></div>`;
  v.innerHTML = h; v.hidden = false;
  $('#publicar').addEventListener('click', publicar);
  v.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function publicar() {
  const b = $('#publicar'); b.disabled = true; b.textContent = 'Publicando…';
  try {
    const X = cruce;
    await setDoc(doc(db, 'dias', X.fecha), {
      fecha: X.fecha, creada: ahora(), por: yo ? yo.nombre : '',
      productos: X.productos.map(p => ({ g: p.g, c: p.c, q: p.q, d: p.d, k: p.k, um: p.um, a: p.a })),
      devoluciones: X.devoluciones,
      clientes: X.clientes, problemas: X.problemas.length,
    });
    toast('Día ' + fmtF(X.fecha) + ' publicado');
    pdfProv = pdfDiario = cruce = null; $('#verif').hidden = true;
    ['#fb-prov', '#fb-diario'].forEach(s => { $(s).classList.remove('listo'); }); $('#fb-prov .st').textContent = 'Lo que se recoge en cada proveedor'; $('#fb-diario .st').textContent = 'Lo que lleva cada cliente';
    $('#f-prov').value = ''; $('#f-diario').value = '';
    setTimeout(() => selectFecha(X.fecha), 400);
  } catch (x) { console.error(x); b.disabled = false; b.textContent = 'Publicar'; toast(x.code === 'permission-denied' ? 'Tu usuario no tiene permiso para publicar' : 'No se pudo publicar. Inténtalo de nuevo'); }
}

/* ================= arranque ================= */
route();
