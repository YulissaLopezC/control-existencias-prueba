// Pedidos de clientes a iGes2 (Oficina → «Pedidos de clientes a iGes2 (en pruebas)», 15/12/2026). Maqueta aprobada:
// https://claude.ai/artifact/48mijD4QeYAHqtuxNRGo6L
//
// Un pedido de VENTA (PV) por cada pedido de la lista diaria, por los extras de última hora de cada cliente (aparte)
// y por los que oficina cree aquí. Solo pedidos: nada de albaranes, facturas ni cobros.
// El modo lo manda el script «Conexión ADZ» con su propiedad VENTAS_MODO (ADZ_MODO es solo para proveedores):
// sin poner = simulación, no se manda nada; «pruebas» = se crea en iGes2, serie X y almacén 10, de uno en uno y hasta 3 líneas.
// Estado de cada pedido: Firestore «adz_envios», con ID «CV-…» (los de proveedores empiezan por «CE-…»).
//
// Módulo aparte: app.js solo lo carga para oficina con marca «dev». No cambia la lista del día ni los extras:
// lo que se corrige aquí vale solo para el pedido de iGes2 y se guarda solo en este móvil.
import { DEMO, db, auth, collection, onSnapshot, query, orderBy, limit } from './fb.js?v=29'; // misma versión que app.js

// La misma aplicación web que «Pedidos a ADZ» (adz.js).
const URL_SCRIPT = 'https://script.google.com/macros/s/AKfycbyMUno8QVbBQyy7fQiK4JpQWB3ybNYRPxbp2g1aTO7kuL0dID0rwbQd1iUq9Bp0QrNgOQ/exec';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r3 = n => +Number(n).toFixed(3);
const fmtQ = n => String(r3(n)).replace('.', ',');
const nProd = n => n + (n === 1 ? ' producto' : ' productos');
const fmtF = id => { const [y, m, d] = id.split('-'); return d + '/' + m + '/' + y; };
const numCli = v => String(v ?? '').trim().toUpperCase().replace(/^0+(?=.)/, ''); // igual que num_ en el script
const sinT = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const idEnvio = clave => 'CV-' + F.replace(/-/g, '') + '-' + clave;                 // igual que idVenta_ en el script
const ORIGEN = { lista: 'Lista diaria', extra: 'Extra de última hora', nuevo: 'Creado aquí' };
const ESTADOS = { revisar: ['Por revisar', 'gris'], revisado: ['Revisado', 'azul'], simulado: ['Simulado', 'azul'], enviando: ['Enviando…', 'warn'], creado: ['Creado en iGes2', 'ok'], error: ['Error', 'bad'] };
const MAX_SUG = 8;

let api = null, caja = null, montado = false, F = null;
let prep = null, catalogo = null;   // clientes y productos de iGes2 (los da el script)
let cambios = {}, cliSel = {}, nuevos = [], revisados = {};
let abierto = null, verJson = {}, dlg = null, ocupado = false, err = '', filtro = 'todos', busca = '';
let envios = {};

export function initVentas(o) { api = o; }

/* ---------- pedidos del día ---------- */
function pedidosDia() {
  const D = api.getDia(), out = new Map();
  if (D) {
    const cli = new Map(D.clientes.map(c => [c.p, c]));
    const mete = (tipo, p, pr, q) => {
      if (!(q > 0)) return; // las devoluciones (negativas) no van al pedido
      const clave = (tipo === 'extra' ? 'E' : '') + String(p).replace(/[^A-Za-z0-9]/g, ''), c = cli.get(p) || {};
      if (!out.has(clave)) out.set(clave, { clave, tipo, p, n: c.n && c.n !== c.p ? String(c.n) : '', nombre: c.nombre || 'Pedido ' + p, lineas: [] });
      const ls = out.get(clave).lineas, cod = String(pr.c).trim().toUpperCase(), ya = ls.find(l => l.c === cod);
      if (ya) ya.q = r3(ya.q + q); else ls.push({ c: cod, d: pr.d, um: pr.um || 'UNIDAD', q: r3(q) });
    };
    D.productos.forEach(pr => (pr.a || []).forEach(a => {
      const ex = Number(a.extra) || 0;
      mete('lista', a.p, pr, Number(a.q) - ex); mete('extra', a.p, pr, ex);
    }));
  }
  return [...nuevos, ...[...out.values()].sort((a, b) => a.nombre.localeCompare(b.nombre) || a.clave.localeCompare(b.clave))];
}
const cam = (x, l) => (cambios[x.clave] || {})[l.c] || {};
const cantDe = (x, l) => { const k = cam(x, l); return k.q != null ? k.q : l.q; };
const fuera = (x, l) => !!cam(x, l).fuera;
const activas = x => x.lineas.filter(l => !fuera(x, l) && cantDe(x, l) > 0);
const codCli = x => numCli(cliSel[x.clave] || x.n);
const cliente = x => (prep && codCli(x) && prep.clientes[codCli(x)]) || null;     // [nombre, baja]
const nombreDe = x => x.tipo === 'nuevo' ? ((cliente(x) || [])[0] || 'Pedido nuevo') : x.nombre;
const sinProducto = l => !!prep && l.um !== undefined && prep.productos[l.c] === null;
const envioDe = x => envios[idEnvio(x.clave)] || null;
const bloqueado = x => ['creado', 'enviando'].includes((envioDe(x) || {}).estado);
const real = () => !!prep && prep.modo === 'pruebas';
function estadoDe(x) { const e = envioDe(x); if (bloqueado(x)) return e.estado; if (revisados[x.clave]) return 'revisado'; return e && ESTADOS[e.estado] ? e.estado : 'revisar'; }
// Por qué no se puede crear todavía ('' = se puede).
function pega(x) {
  if (bloqueado(x)) return '';
  if (!codCli(x)) return 'Elige el cliente de iGes2.';
  if (!cliente(x)) return `El cliente nº ${codCli(x)} no existe en iGes2: elige el correcto.`;
  if (cliente(x)[1]) return 'Este cliente está de baja en iGes2.';
  const a = activas(x); if (!a.length) return 'Añade al menos un producto.';
  if (a.some(sinProducto)) return 'Quita los productos que no existen en iGes2.';
  if (real() && a.length > prep.pedido.maxLineas) return `En pruebas, ${prep.pedido.maxLineas} productos como máximo: quita ${a.length - prep.pedido.maxLineas}.`;
  return '';
}
const paraScript = x => ({ clave: x.clave, origen: x.tipo, cliente: codCli(x), lineas: activas(x).map(l => ({ c: l.c, d: l.d, q: cantDe(x, l), um: l.um })) });

/* ---------- script ---------- */
async function pedir(datos) {
  const u = auth.currentUser; if (!u) throw new Error('Tu sesión se cerró. Vuelve a entrar.');
  const token = await u.getIdToken();
  let r;
  try { r = await fetch(URL_SCRIPT, { method: 'POST', body: JSON.stringify({ token, ...datos }) }); }
  catch (e) { throw new Error('No hay conexión con el script. Inténtalo de nuevo.'); }
  const j = await r.json().catch(() => ({ ok: false, error: 'Respuesta no válida del script.' }));
  if (!j.ok) throw new Error(j.error === 'Acción no válida.' ? 'El script «Conexión ADZ» tiene la versión anterior: hay que pegarlo y publicar «Nueva versión».' : (j.error || 'No se pudo hacer.'));
  return j;
}
async function preparar() {
  const f = F; ocupado = true; err = ''; pintar();
  try {
    const j = await pedir({ accion: 'ventasPreparar', codigos: [...new Set(pedidosDia().flatMap(x => x.lineas.map(l => l.c)))] });
    if (f === F) prep = j;
  } catch (e) { err = e.message; }
  ocupado = false; pintar();
}
async function cargarCatalogo() {
  if (catalogo) return; catalogo = 'cargando';
  try { catalogo = (await pedir({ accion: 'ventasCatalogo' })).productos; }
  catch (e) { catalogo = null; err = e.message; }
  pintarSiLibre();
}
async function vista(x) {
  if (verJson[x.clave]) { delete verJson[x.clave]; pintar(); return; }
  if (bloqueado(x)) { try { verJson[x.clave] = JSON.stringify(JSON.parse(envioDe(x).json), null, 2); } catch (e) { verJson[x.clave] = envioDe(x).json || ''; } pintar(); return; }
  verJson[x.clave] = 'Preparando…'; pintar();
  let t;
  try { t = JSON.stringify((await pedir({ accion: 'ventasVista', fecha: F, pedidos: [paraScript(x)] })).resultados[0].json, null, 2); }
  catch (e) { t = 'No se pudo: ' + e.message; }
  if (verJson[x.clave]) verJson[x.clave] = t;
  pintarSiLibre();
}
async function crear(lista) {
  dlg = null; ocupado = true; err = ''; pintar();
  try {
    const r = (await pedir({ accion: 'ventasCrear', fecha: F, modo: prep.modo, pedidos: lista.map(paraScript) })).resultados || [];
    const mal = r.filter(x => x.estado === 'error'), hecho = r.find(x => x.estado === 'creado');
    lista.forEach((x, i) => { if (r[i] && r[i].estado !== 'error') delete revisados[x.clave]; });
    if (mal.length) err = mal.map(x => x.error).join(' · ');
    api.toast(mal.length ? `${mal.length} con error: revísalos` : hecho ? (hecho.yaEstaba ? `Ya estaba creado: ${hecho.documento}` : `Creado en iGes2: ${hecho.documento}`) : `Simulado: ${r.length} pedido${r.length === 1 ? '' : 's'} (no se mandó a iGes2)`);
  } catch (e) { err = e.message; }
  ocupado = false; pintar();
}

/* ---------- pintar ---------- */
const escribiendo = () => caja && caja.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
const pintarSiLibre = () => { if (!escribiendo()) pintar(); };
export function renderVentas(box) {
  caja = box; montar();
  const f = api.getFecha();
  if (f !== F) { F = f; prep = null; cambios = {}; cliSel = {}; nuevos = []; revisados = {}; abierto = null; verJson = {}; dlg = null; err = ''; busca = ''; filtro = 'todos'; pintar(); return; }
  pintarSiLibre();
}
function visibles(xs) {
  const ps = sinT(busca).split(/\s+/).filter(Boolean);
  return xs.filter(x => (filtro === 'todos' || x.tipo === filtro) && ps.every(p => sinT(nombreDe(x) + ' ' + codCli(x) + ' ' + x.p).includes(p)));
}
function pintar() {
  if (!caja) return;
  if (DEMO) { caja.innerHTML = '<p class="small">No está en la versión de prueba: necesita los clientes y productos de iGes2.</p>'; return; }
  if (!F) { caja.innerHTML = '<p class="small">Cuando se cargue el día aparecerán aquí sus pedidos.</p>'; return; }
  const xs = pedidosDia();
  let h = real() ? '<div class="pv-sim pv-real">Pruebas: los pedidos SÍ se crean en iGes2</div>' : prep ? '<div class="pv-sim">Simulación: no se manda nada a iGes2</div>' : '';
  if (!prep) {
    h += `<p class="small" style="margin:0">Hay ${xs.length} pedidos de clientes el ${fmtF(F)}. Se comprueban sus clientes y productos en iGes2; no se crea nada.</p>
      <button type="button" class="btn" data-pv="preparar" ${ocupado ? 'disabled' : ''}>${ocupado ? 'Preparando…' : 'Preparar pedidos de clientes'}</button>`;
  } else {
    const listos = xs.filter(x => estadoDe(x) === 'revisado' && !pega(x)).length, hechos = xs.filter(x => estadoDe(x) === (real() ? 'creado' : 'simulado')).length;
    h += `<dl class="pv-kv"><dt>Pedidos del día</dt><dd>${xs.length}</dd><dt>${real() ? 'Creados' : 'Simulados'}</dt><dd>${hechos} de ${xs.length}</dd><dt>Serie y almacén</dt><dd>${esc(prep.pedido.serie)} y ${esc(prep.pedido.almacen)} (los de prueba)</dd></dl>
      <div class="pv-row">${real() ? '' : `<button type="button" class="btn wa" data-pv="todos" ${listos && !ocupado ? '' : 'disabled'}>Simular los revisados (${listos})</button>`}<button type="button" class="btn ghost" data-pv="nuevo">+ Nuevo pedido</button><button type="button" class="btn ghost" data-pv="preparar" ${ocupado ? 'disabled' : ''}>Actualizar</button></div>
      <input class="field" type="search" data-pv-busca value="${esc(busca)}" placeholder="Buscar cliente por nombre o número" aria-label="Buscar cliente" autocomplete="off">
      <div class="pv-row pv-fil">${[['todos', 'Todos'], ['lista', 'Lista diaria'], ['extra', 'Extras']].map(([k, t]) => `<button type="button" data-pv-f="${k}" aria-pressed="${filtro === k}">${t}</button>`).join('')}</div>
      <div class="pv-lista">${listaHtml(xs)}</div>
      <p class="small" style="margin:0">Lo que corrijas aquí no cambia la lista del día: se guarda solo en este móvil.</p>`;
  }
  if (err) h += `<p class="pv-err" role="alert">${esc(err)}</p>`;
  caja.innerHTML = h;
  pintarDlg();
}
const listaHtml = xs => visibles(xs).map(x => tarjeta(x, xs)).join('') || '<p class="small" style="margin:0">Ningún pedido coincide.</p>';
function tarjeta(x, xs) {
  const e = estadoDe(x), [t, c] = ESTADOS[e], env = envioDe(x), ab = abierto === x.clave, act = activas(x), p = pega(x), bloq = bloqueado(x);
  let h = `<div class="pv-ped${ab ? ' ab' : ''}"><button type="button" class="pv-cab" data-pv-ab="${esc(x.clave)}" aria-expanded="${ab}"><b>${esc(nombreDe(x))}</b>
    <small>${ORIGEN[x.tipo]} · ${nProd(act.length)}${e === 'creado' ? ` · Pedido ${esc(env.documento || '')}` : e === 'simulado' ? ' · ' + esc(env.porNombre || '') : ''}</small><span class="pv-est ${p ? 'warn' : c}">${p ? 'Falta algo' : t}</span></button>`;
  if (!ab) return h + '</div>';
  const cl = cliente(x), otro = codCli(x) && xs.find(y => y !== x && codCli(y) === codCli(x)), dudosas = act.filter(l => !['UNIDAD', 'UD', 'UDS'].includes(l.um));
  h += '<div class="pv-cuerpo">';
  if (e === 'creado') h += `<div class="pv-sim">Pedido ${esc(env.documento || '')} creado en iGes2${typeof env.importe === 'number' ? ` · ${env.importe.toFixed(2).replace('.', ',')} €` : ''}</div><p class="small" style="margin:0">Creado por ${esc(env.porNombre || '')}. Ya no se cambia desde la app: las correcciones se hacen en iGes2.</p>`;
  if (e === 'enviando') h += `<p class="small" style="margin:0">Se está enviando a iGes2. Si sigue así más de un minuto, comprueba si llegó a crearse.</p><button type="button" class="btn ghost" data-pv-crear="${esc(x.clave)}" ${ocupado ? 'disabled' : ''}>Comprobar en iGes2</button>`;
  if (env && env.estado === 'error') h += `<div class="pv-aviso mal"><b>No se pudo crear</b><span class="small">${esc(env.error || '')}. Al reintentar se mira antes si llegó a iGes2, para no duplicarlo.</span></div>`;
  if (cl) h += `<dl class="pv-kv"><dt>Documento</dt><dd>PV · Pedido de venta</dd><dt>Cliente en iGes2</dt><dd>${esc(codCli(x))} · ${esc(cl[0])}</dd>${x.tipo !== 'nuevo' ? `<dt>Pedido de la lista</dt><dd>${esc(x.p)}</dd>` : ''}<dt>Precio</dt><dd>Lo pone iGes2 (por confirmar)</dd></dl>`;
  if (!bloq && (!cl || cliSel[x.clave])) h += cl ? `<button type="button" class="pv-link" data-pv-nocli="${esc(x.clave)}">Cambiar cliente</button>` : buscador('cli', x.clave, 'Cliente de iGes2', 'Nombre o número');
  if (otro && !bloq) h += `<div class="pv-aviso"><b>Este cliente tiene otro pedido hoy</b><span class="small">Se crearían por separado. Comprueba que no se repitan productos.</span></div>`;
  if (dudosas.length && !bloq) h += `<div class="pv-aviso"><b>Cajas o piezas al peso</b><span class="small">${dudosas.map(l => `${esc(l.d)} (${esc(l.um)})`).join(', ')}: se manda la cantidad de la lista como unidades. Compruébalo en iGes2 después de crearlo.</span></div>`;
  h += x.lineas.map(l => {
    const fu = fuera(x, l), q = cantDe(x, l), id = esc(x.clave + '|' + l.c);
    return `<div class="pv-lin${fu ? ' fuera' : ''}"><div><div class="pv-nom">${esc(l.d)}</div><div class="pv-cod">${esc(l.c)} · ${esc(l.um)}${q !== l.q ? ` · antes ${esc(fmtQ(l.q))}` : ''}</div>${!fu && sinProducto(l) ? '<div class="pv-mal">No existe en iGes2</div>' : ''}</div>
      <div class="pv-cant">${fu || bloq ? `<b>${esc(fmtQ(q))}</b>` : `<button type="button" data-pv-m="${id}" aria-label="Menos">−</button><input class="field" inputmode="decimal" data-pv-q="${id}" value="${esc(fmtQ(q))}" aria-label="Cantidad de ${esc(l.d)}"><button type="button" data-pv-p="${id}" aria-label="Más">+</button>`}</div>
      ${bloq ? '' : `<button type="button" class="pv-quitar" data-pv-x="${id}">${fu ? '↩ Deshacer' : 'Quitar del pedido'}</button>`}</div>`;
  }).join('');
  if (x.tipo === 'nuevo' && !bloq) h += Array.isArray(catalogo) ? buscador('pro', x.clave, 'Añadir producto', 'Nombre o código') : `<p class="small" style="margin:0">${catalogo ? 'Cargando los productos de iGes2…' : '<button type="button" class="pv-link" data-pv="catalogo">Cargar los productos de iGes2</button>'}</p>`;
  if (p) h += `<p class="pv-err" style="margin:0">${esc(p)}</p>`;
  else h += `<button type="button" class="btn ghost" data-pv-json="${esc(x.clave)}">${verJson[x.clave] ? 'Ocultar el detalle' : bloq ? 'Ver lo que se mandó a iGes2' : 'Ver lo que se manda a iGes2'}</button>`;
  if (verJson[x.clave]) h += `<pre class="pv-json">${esc(verJson[x.clave])}</pre>`;
  if (!bloq) h += `<div class="pv-row">${e === 'revisado' ? '' : `<button type="button" class="btn ghost" data-pv-rev="${esc(x.clave)}" ${p ? 'disabled' : ''}>Marcar revisado</button>`}
    <button type="button" class="btn wa" data-pv-crear="${esc(x.clave)}" ${p || ocupado ? 'disabled' : ''}>${real() ? (env && env.estado === 'error' ? 'Reintentar' : 'Crear pedido en iGes2') : e === 'simulado' ? 'Simular de nuevo' : 'Simular pedido'}</button></div>`;
  if (x.tipo === 'nuevo' && !bloq) h += `<button type="button" class="pv-quitar" data-pv-borrar="${esc(x.clave)}">Descartar este pedido nuevo</button>`;
  return h + '</div></div>';
}
const buscador = (tipo, clave, lbl, ph) => `<label class="pv-bus"><span>${lbl}</span><div class="bus"><input class="field" type="search" data-pv-b="${tipo}" data-clave="${esc(clave)}" placeholder="${ph}" autocomplete="off" autocapitalize="off" spellcheck="false"><div class="sug" hidden></div></div></label>`;
function sugerir(inp) {
  const box = inp.parentElement.querySelector('.sug'), ps = sinT(inp.value).split(/\s+/).filter(Boolean);
  if (!ps.length) { box.hidden = true; box.innerHTML = ''; return; }
  const todo = inp.dataset.pvB === 'cli' ? Object.entries(prep.clientes).filter(([, v]) => !v[1]).map(([k, v]) => [k, v[0]]) : catalogo;
  const pts = r => (sinT(r[0]) === ps.join('') ? 4 : 0) + (sinT(r[1]).startsWith(ps[0]) ? 2 : 0);
  const res = todo.filter(r => { const s = sinT(r[1] + ' ' + r[0]); return ps.every(p => s.includes(p)); }).sort((a, b) => pts(b) - pts(a) || String(a[1]).localeCompare(String(b[1])));
  box.innerHTML = res.slice(0, MAX_SUG).map(r => `<button type="button" data-pv-e="${inp.dataset.pvB}" data-clave="${esc(inp.dataset.clave)}" data-cod="${esc(r[0])}"><span class="t">${esc(r[1])}</span><span class="s">${esc(r[0])}</span></button>`).join('')
    + (res.length > MAX_SUG ? `<span class="mas">Hay ${res.length - MAX_SUG} más: sigue escribiendo para afinar</span>` : res.length ? '' : '<span class="mas">Ninguno coincide</span>');
  box.hidden = false;
}
function elegir(tipo, clave, cod) {
  if (tipo === 'cli') cliSel[clave] = cod;
  else {
    const x = nuevos.find(n => n.clave === clave), r = catalogo.find(y => y[0] === cod); if (!x || !r) return;
    const ya = x.lineas.find(l => l.c === cod);
    if (ya) { cambiar(clave, cod, { fuera: false }); api.toast('Ese producto ya estaba en el pedido'); } else x.lineas.push({ c: cod, d: r[1], um: 'UNIDAD', q: 1 });
  }
  toco(clave); pintar();
}
function pintarDlg() {
  const old = document.getElementById('pv-dlg'); if (old) old.remove();
  if (!dlg || !prep) return;
  const lista = pedidosDia().filter(x => dlg.includes(x.clave) && !pega(x)); if (!lista.length) { dlg = null; return; }
  const n = lista.reduce((s, x) => s + activas(x).length, 0), noms = lista.slice(0, 4).map(x => esc(nombreDe(x))).join(', ') + (lista.length > 4 ? ` y ${lista.length - 4} más` : '');
  const d = document.createElement('div'); d.id = 'pv-dlg'; d.className = 'pv-modal';
  d.innerHTML = `<div class="pv-dlg" role="dialog" aria-modal="true" aria-labelledby="pv-dlg-t"><h2 id="pv-dlg-t">${real() ? '¿Crear el pedido en iGes2?' : `¿Simular ${lista.length > 1 ? lista.length + ' pedidos' : 'el pedido'}?`}</h2><p>${noms} · ${nProd(n)}.</p>
    ${real() ? `<div class="pv-aviso"><b>Se crea de verdad en iGes2</b><span class="small">Serie ${esc(prep.pedido.serie)} y almacén ${esc(prep.pedido.almacen)}, los de prueba. Desde la app no se puede cambiar ni borrar después.</span></div>` : '<div class="pv-sim">Se guarda en la app, pero no se manda a iGes2.</div>'}
    <div class="pv-row"><button type="button" class="btn ghost" data-pv-d="no">Cancelar</button><button type="button" class="btn wa" data-pv-d="si">${real() ? 'Sí, crear' : 'Sí, simular'}</button></div></div>`;
  document.body.appendChild(d);
  d.querySelector('[data-pv-d="si"]').focus();
}

/* ---------- eventos y montaje ---------- */
// Cualquier cambio deja viejo el JSON que se veía y la revisión: hay que volver a mirarlo.
function toco(clave) { delete verJson[clave]; delete revisados[clave]; }
function cambiar(clave, c, f) { const k = cambios[clave] || (cambios[clave] = {}); k[c] = { ...(k[c] || {}), ...f }; toco(clave); }
const linea = id => { const i = id.indexOf('|'), x = pedidosDia().find(y => y.clave === id.slice(0, i)); return { x, l: x && x.lineas.find(y => y.c === id.slice(i + 1)) }; };
function montar() {
  if (montado) return; montado = true;
  const st = document.createElement('style'); st.textContent = CSS_PV; document.head.appendChild(st);
  if (!DEMO) onSnapshot(query(collection(db, 'adz_envios'), orderBy('ts', 'desc'), limit(300)), s => {
    const m = {}; s.forEach(x => { if (x.id.startsWith('CV-')) m[x.id] = x.data(); }); envios = m; pintarSiLibre();
  }, e => console.warn('adz_envios (ventas)', e));
  document.addEventListener('click', e => {
    if (e.target.id === 'pv-dlg') { dlg = null; return pintarDlg(); }
    const b = e.target.closest('button');
    if (caja) caja.querySelectorAll('.pv-bus .sug').forEach(s => { if (!s.parentElement.contains(e.target)) s.hidden = true; });
    if (!b || !(caja && caja.contains(b) || b.closest('#pv-dlg'))) return;
    const d = b.dataset;
    if (d.pv === 'preparar') return preparar();
    if (d.pv === 'catalogo') { cargarCatalogo(); return pintar(); }
    if (d.pv === 'todos') { dlg = pedidosDia().filter(x => estadoDe(x) === 'revisado' && !pega(x)).map(x => x.clave); return pintarDlg(); }
    if (d.pv === 'nuevo') { const clave = 'N' + Date.now().toString(36).toUpperCase(); nuevos.unshift({ clave, tipo: 'nuevo', p: '', n: '', nombre: '', lineas: [] }); abierto = clave; filtro = 'todos'; busca = ''; cargarCatalogo(); return pintar(); }
    if (d.pvF) { filtro = d.pvF; return pintar(); }
    if (d.pvAb) { abierto = abierto === d.pvAb ? null : d.pvAb; return pintar(); }
    if (d.pvE) return elegir(d.pvE, d.clave, d.cod);
    if (d.pvNocli) { delete cliSel[d.pvNocli]; toco(d.pvNocli); return pintar(); }
    if (d.pvBorrar) { nuevos = nuevos.filter(x => x.clave !== d.pvBorrar); toco(d.pvBorrar); return pintar(); }
    if (d.pvM || d.pvP) { const { x, l } = linea(d.pvM || d.pvP); if (!l) return; const q = cantDe(x, l); cambiar(x.clave, l.c, { q: d.pvM ? Math.max(0, r3(q - 1)) : r3(q + 1) }); return pintar(); }
    if (d.pvX) { const { x, l } = linea(d.pvX); if (l) cambiar(x.clave, l.c, { fuera: !fuera(x, l) }); return pintar(); }
    if (d.pvJson) { const x = pedidosDia().find(y => y.clave === d.pvJson); if (x) vista(x); return; }
    if (d.pvRev) { revisados[d.pvRev] = true; api.toast('Marcado como revisado'); return pintar(); }
    if (d.pvCrear) { dlg = [d.pvCrear]; return pintarDlg(); }
    if (d.pvD) { const l = pedidosDia().filter(x => (dlg || []).includes(x.clave) && !pega(x)); dlg = null; if (d.pvD === 'si' && l.length) return crear(l); return pintarDlg(); }
  });
  document.addEventListener('input', e => {
    const t = e.target; if (!caja || !caja.contains(t)) return;
    if (t.dataset.pvB) return sugerir(t);
    if (t.dataset.pvBusca !== undefined) { busca = t.value; caja.querySelector('.pv-lista').innerHTML = listaHtml(pedidosDia()); }
  });
  document.addEventListener('change', e => {
    const t = e.target; if (!t.dataset || t.dataset.pvQ === undefined) return;
    const v = Number(String(t.value).trim().replace(',', '.')), { x, l } = linea(t.dataset.pvQ);
    if (!String(t.value).trim() || isNaN(v) || v < 0) api.toast('Cantidad no válida'); else if (l) cambiar(x.clave, l.c, { q: r3(v) });
    // Se repinta después, para no comerse el toque en otro botón que haya cerrado el campo.
    setTimeout(pintarSiLibre, 250);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && dlg) { dlg = null; return pintarDlg(); }
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.pvB) { e.preventDefault(); const b = e.target.parentElement.querySelector('.sug button'); if (b) b.click(); }
  });
}

const CSS_PV = `
.pv-sim{border-radius:10px;padding:8px 12px;font-weight:700;font-size:.9rem;background:var(--surface-2);color:var(--accent)}
.pv-kv{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 12px;margin:0;font-size:.92rem}
.pv-kv dt{color:var(--muted)}.pv-kv dd{margin:0;font-weight:600;overflow-wrap:anywhere}
.pv-row{display:flex;gap:8px;flex-wrap:wrap}.pv-row .btn{flex:1 1 150px}
.pv-fil button{flex:1;min-height:44px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--fg);font-weight:600}
.pv-fil button[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:var(--accent-fg,#fff)}
.pv-lista{display:grid;gap:10px}
.pv-aviso{background:var(--warn-bg);border-radius:10px;padding:10px 12px;display:grid;gap:4px}.pv-aviso>b{color:var(--warn)}.pv-aviso.mal{background:var(--bad-bg)}.pv-aviso.mal>b{color:var(--bad)}
.pv-sim.pv-real{background:var(--warn-bg);color:var(--warn)}
.pv-ped{border:1px solid var(--line);border-radius:12px;background:var(--surface)}.pv-ped.ab{border-color:var(--accent)}
.pv-cab{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;align-items:center;width:100%;text-align:left;background:none;border:0;padding:12px 14px;min-height:56px;color:var(--fg)}
.pv-cab b{overflow-wrap:anywhere}.pv-cab small{color:var(--muted);grid-column:1}.pv-cab .pv-est{grid-row:1/3;grid-column:2}
.pv-est{font-size:.75rem;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap}
.pv-est.ok{background:var(--ok-bg);color:var(--ok)}.pv-est.bad{background:var(--bad-bg);color:var(--bad)}.pv-est.warn{background:var(--warn-bg);color:var(--warn)}
.pv-est.gris{background:var(--surface-2);color:var(--muted)}.pv-est.azul{background:var(--surface-2);color:var(--accent)}
.pv-cuerpo{display:grid;gap:10px;padding:0 14px 14px}
.pv-lin{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;padding-top:10px;border-top:1px solid var(--line);align-items:center}
.pv-nom{font-weight:600;overflow-wrap:anywhere}.pv-cod{font-family:var(--f-mono);font-size:.78rem;color:var(--muted)}.pv-mal{color:var(--bad);font-weight:700;font-size:.85rem}
.pv-lin.fuera{opacity:.55}.pv-lin.fuera .pv-nom{text-decoration:line-through}
.pv-cant{display:flex;align-items:center;gap:4px}
.pv-cant button{width:40px;height:40px;border-radius:8px;border:1px solid var(--line);background:var(--surface-2);font-weight:700;color:var(--fg)}
.pv-cant input{width:64px;text-align:center;padding:8px 4px;font-size:16px;font-weight:700}
.pv-quitar,.pv-link{justify-self:start;background:none;border:0;color:var(--bad);font-size:.85rem;font-weight:600;padding:2px 0;min-height:36px}
.pv-quitar{grid-column:1/-1}.pv-link,.pv-lin.fuera .pv-quitar{color:var(--accent)}
.pv-bus{display:grid;gap:4px}.pv-bus>span{font-weight:700;font-size:.9rem}
.pv-json{margin:0;background:var(--surface-2);border:1px solid var(--line);border-radius:8px;padding:10px;font:12px/1.45 var(--f-mono);overflow:auto;max-height:320px;white-space:pre}
.pv-err{color:var(--bad);font-weight:600;margin:0}
.pv-modal{position:fixed;inset:0;z-index:70;background:rgba(10,16,22,.55);display:flex;justify-content:center;align-items:flex-start;padding:max(90px,env(safe-area-inset-top,0px)) 16px 16px;overflow-y:auto}
.pv-dlg{width:100%;max-width:360px;background:var(--surface);color:var(--fg);border-radius:14px;padding:16px;display:grid;gap:10px;box-shadow:0 8px 24px rgba(0,0,0,.25)}
.pv-dlg h2{margin:0;font-family:var(--f-label);font-size:1.2rem}.pv-dlg p{margin:0}
`;
