// Pedidos a ADZ (Oficina → «Pedidos a ADZ (en pruebas)», 10/12/2026). Maqueta aprobada:
// https://claude.ai/artifact/STYWGphbFGNnvQCLmS1eYL
//
// La lista del día se reparte en un pedido por PROVEEDOR HABITUAL (dato de ADZ), oficina lo revisa y,
// SOLO cuando confirma, el script «Conexión ADZ» (automatico/conexion-adz.gs) lo crea. Nada se manda solo.
// Mientras el script esté en modo «simulacion», no llega nada a ADZ: el pedido queda como «Simulado».
// La app nunca habla con ADZ ni tiene el token: todo pasa por el script, que comprueba que quien pide es oficina.
// El estado de cada pedido queda en Firestore «adz_envios» (lo escribe solo el script; lo lee oficina).
//
// Módulo aparte: app.js solo lo carga para oficina con marca «dev» y le pasa el día. Mientras ADZ_URL
// esté vacía, la sección solo dice que falta conectar el script (no hace nada más).
import { DEMO, db, auth, collection, onSnapshot, query, orderBy, limit } from './fb.js?v=29'; // misma versión que app.js

// URL de la aplicación web del script «Conexión ADZ». Vacía = sin conectar.
const ADZ_URL = 'https://script.google.com/macros/s/AKfycbyMUno8QVbBQyy7fQiK4JpQWB3ybNYRPxbp2g1aTO7kuL0dID0rwbQd1iUq9Bp0QrNgOQ/exec';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtQ = n => Number.isInteger(n) ? String(n) : String(+Number(n).toFixed(3)).replace('.', ',');
const nLin = n => n + (n === 1 ? ' línea' : ' líneas');
const fmtF = id => { if (!id) return ''; const [y, m, d] = id.split('-'); return d + '/' + m + '/' + y; };
const idPedido = (fecha, prov) => 'CE-' + fecha.replace(/-/g, '') + '-' + String(prov).replace(/[^A-Za-z0-9]/g, '');
const ESTADOS = {
  revisar: ['Por revisar', 'gris'], revisado: ['Revisado', 'azul'], enviando: ['Enviando…', 'warn'],
  simulado: ['Simulado', 'azul'], creado: ['Creado en ADZ', 'ok'], error: ['Error', 'bad'],
};

let api = null, caja = null, montado = false;
let F = null;          // fecha con la que se trabaja
let prep = null;       // respuesta de «preparar» para F
let cambios = {};      // código → { q, fuera, prov }  (lo que oficina corrige; solo en este móvil)
let revisados = {};    // proveedor → true
let abierto = null, verJson = {}, dlg = null, ocupado = false, err = '';
let envios = {}, unsub = null;

export function initAdz(o) { api = o; }

/* ---------- datos ---------- */
function lineasDia() {
  const D = api.getDia(); if (!D) return [];
  const m = new Map();
  D.productos.forEach(p => {
    const q = Number(p.q); if (!(q > 0)) return; // las devoluciones (negativas) no van al pedido
    const c = String(p.c).trim().toUpperCase();
    const x = m.get(c) || { c, d: p.d, um: p.um === 'EK' ? 'EK' : (p.um || 'UNIDAD'), q: 0, gs: new Set() };
    x.q += q; x.gs.add(p.g); m.set(c, x);
  });
  return [...m.values()].map(x => ({ ...x, gs: [...x.gs].join(', ') }));
}
const provDe = l => { const k = cambios[l.c]; if (k && k.prov) return String(k.prov); const p = prep && prep.productos[l.c]; return p && p.prov != null && p.prov !== '' ? String(p.prov) : null; };
const cantDe = l => { const k = cambios[l.c]; return k && k.q != null ? k.q : l.q; };
const fuera = l => !!(cambios[l.c] && cambios[l.c].fuera);
const nomProv = id => (prep && prep.proveedores[String(id)]) || ('Proveedor ' + id);
function grupos() {
  const g = new Map(), sin = [];
  lineasDia().forEach(l => {
    const p = provDe(l); if (!p) { sin.push(l); return; }
    if (!g.has(p)) g.set(p, { prov: p, nombre: nomProv(p), lineas: [] });
    g.get(p).lineas.push(l);
  });
  return { gs: [...g.values()].sort((a, b) => a.nombre.localeCompare(b.nombre)), sin };
}
const activas = g => g.lineas.filter(l => !fuera(l) && cantDe(l) > 0);
const envioDe = g => envios[idPedido(F, g.prov)] || null;
function estadoDe(g) { const e = envioDe(g); if (e && e.estado) return e.estado; return revisados[g.prov] ? 'revisado' : 'revisar'; }
const bloqueado = g => ['creado', 'enviando'].includes(estadoDe(g));
const pedidoDe = g => ({ proveedor: g.prov, lineas: activas(g).map(l => ({ c: l.c, d: l.d, q: cantDe(l) })) });

/* ---------- script ---------- */
async function pedir(datos) {
  const u = auth.currentUser; if (!u) throw new Error('Tu sesión se cerró. Vuelve a entrar.');
  const token = await u.getIdToken();
  let r;
  try { r = await fetch(ADZ_URL, { method: 'POST', body: JSON.stringify({ token, ...datos }) }); }
  catch (e) { throw new Error('No hay conexión con el script. Inténtalo de nuevo.'); }
  const j = await r.json().catch(() => ({ ok: false, error: 'Respuesta no válida del script.' }));
  if (!j.ok) throw new Error(j.error || 'No se pudo hacer.');
  return j;
}
async function preparar() {
  const ls = lineasDia(); if (!ls.length) return;
  ocupado = true; err = ''; pintar();
  try { prep = await pedir({ accion: 'preparar', codigos: ls.map(l => l.c) }); }
  catch (e) { err = e.message; }
  ocupado = false; pintar();
}
async function vista(g) {
  if (verJson[g.prov]) { delete verJson[g.prov]; pintar(); return; }
  const e = envioDe(g);
  if (bloqueado(g) && e && e.json) { verJson[g.prov] = e.json; pintar(); return; }
  verJson[g.prov] = '…'; pintar();
  try { const j = await pedir({ accion: 'vista', fecha: F, pedidos: [pedidoDe(g)] }); verJson[g.prov] = JSON.stringify(j.resultados[0].json, null, 2); }
  catch (x) { verJson[g.prov] = 'No se pudo: ' + x.message; }
  pintar();
}
async function crear(lista) {
  dlg = null; ocupado = true; err = ''; pintar();
  try {
    const j = await pedir({ accion: 'crear', fecha: F, pedidos: lista.map(pedidoDe) });
    const r = j.resultados || [];
    const mal = r.filter(x => x.estado === 'error').length, ya = r.filter(x => x.yaEstaba).length;
    api.toast(mal ? `${mal} con error: revisa y reintenta` : ya ? 'Ya estaba creado: no se mandó otra vez'
      : j.modo === 'simulacion' ? `Simulado: ${r.length} pedido${r.length > 1 ? 's' : ''} (no se mandó a ADZ)` : `Creado en ADZ: ${r.map(x => x.documento).filter(Boolean).join(', ')}`);
  } catch (x) { err = x.message; }
  ocupado = false; pintar();
}

/* ---------- pintar ---------- */
export function renderAdz(box) {
  caja = box; montar();
  const f = api.getFecha();
  if (f !== F) { F = f; prep = null; cambios = {}; revisados = {}; abierto = null; verJson = {}; dlg = null; err = ''; }
  // no se repinta mientras se escribe una cantidad o se elige un proveedor
  if (caja.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName)) return;
  pintar();
}
function pintar() {
  if (!caja) return;
  if (DEMO) { caja.innerHTML = '<p class="small">No está en la versión de prueba: necesita la copia de productos de ADZ.</p>'; return; }
  if (!ADZ_URL) { caja.innerHTML = '<p class="small">Falta conectar el script «Conexión ADZ» (pegar su URL en adz.js).</p>'; return; }
  const ls = lineasDia();
  if (!F || !ls.length) { caja.innerHTML = '<p class="small">Cuando se cargue el día aparecerán aquí sus pedidos.</p>'; return; }
  let h = '';
  if (!prep) {
    h = `<p class="small" style="margin:0">Reparte los ${ls.length} productos del ${fmtF(F)} en un pedido por <b>proveedor habitual</b> (dato de ADZ). No se crea nada hasta que lo confirmes.</p>
      <button type="button" class="btn" data-adz="preparar" ${ocupado ? 'disabled' : ''}>${ocupado ? 'Preparando…' : 'Preparar pedidos del día'}</button>`;
  } else {
    const { gs, sin } = grupos();
    const sim = prep.modo === 'simulacion';
    const listos = gs.filter(g => estadoDe(g) === 'revisado' && activas(g).length).length;
    const hechos = gs.filter(g => ['creado', 'simulado'].includes(estadoDe(g))).length;
    h += `<div class="adz-modo ${sim ? 'sim' : 'real'}">${sim ? '🧪 Simulación: no se manda nada a ADZ' : prep.modo === 'pruebas' ? '⚠ Cuenta de pruebas de ADZ: se crean de verdad' : '⚠ ADZ real: se crean de verdad'}</div>`;
    h += `<dl class="adz-kv"><dt>Productos</dt><dd>${ls.length}</dd><dt>Pedidos</dt><dd>${gs.length} (uno por proveedor)</dd><dt>${sim ? 'Simulados' : 'Creados'}</dt><dd>${hechos} de ${gs.length}</dd>
      <dt>Serie</dt><dd>${esc(prep.pedido.serie)} <span class="adz-pc">por confirmar</span></dd><dt>Almacén</dt><dd>${prep.pedido.almacen == null ? 'Vacío' : esc(prep.pedido.almacen)} <span class="adz-pc">por confirmar</span></dd>
      <dt>Precio</dt><dd>${prep.pedido.conPrecio ? 'Sí' : 'Sin precio (lo pone ADZ)'} <span class="adz-pc">por confirmar</span></dd></dl>`;
    h += `<div class="adz-row"><button type="button" class="btn wa" data-adz="todos" ${listos && !ocupado ? '' : 'disabled'}>Crear los revisados (${listos})</button><button type="button" class="btn ghost" data-adz="preparar" ${ocupado ? 'disabled' : ''}>Actualizar</button></div>`;
    if (sin.length) {
      // Buscador predictivo (11/12/2026, pedido de Don Antonio): se escribe parte del nombre o el nº del proveedor
      // y salen los que coinciden, como en Extras de última hora. Sustituye al desplegable de ~300 proveedores.
      h += `<div class="adz-aviso"><b>⚠ ${sin.length} sin proveedor habitual en ADZ</b><span class="small">Escribe el nombre o el nº del proveedor y elígelo de la lista; el producto pasa a ese pedido.</span>`
        + sin.map(l => `<div class="adz-sin"><span><b>${esc(l.d)}</b> · <span class="code">${esc(l.c)}</span> · ${esc(l.gs)} · ${esc(fmtQ(l.q))} ${esc(l.um)}</span>
          <div class="bus"><input class="field" type="search" data-adz-pq="${esc(l.c)}" placeholder="Buscar proveedor…" autocomplete="off" autocapitalize="off" spellcheck="false" role="combobox" aria-expanded="false" aria-label="Proveedor para ${esc(l.d)}">
          <div class="sug" role="listbox" data-adz-sug="${esc(l.c)}" hidden></div></div></div>`).join('') + '</div>';
    }
    h += gs.map(g => tarjeta(g)).join('');
    h += `<p class="small" style="margin:0">Copia de productos de ADZ del ${new Date(prep.copia).toLocaleString('es-ES', { timeZone: 'Atlantic/Canary', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}. Las correcciones se guardan solo en este móvil hasta crear el pedido.</p>`;
  }
  if (err) h += `<p class="adz-err" role="alert">${esc(err)}</p>`;
  caja.innerHTML = h;
  pintarDlg();
}
function tarjeta(g) {
  const e = estadoDe(g), [t, c] = ESTADOS[e] || ESTADOS.revisar, env = envioDe(g), ab = abierto === g.prov, bloq = bloqueado(g);
  const act = activas(g), uds = act.length;
  const sub = e === 'creado' ? `Pedido ${esc(env.documento || '')} · ${nLin(env.lineas || uds)} · ${esc(env.porNombre || '')}`
    : e === 'simulado' ? `Simulado por ${esc(env.porNombre || '')} · ${nLin(env.lineas || uds)}` : `Prov. ${esc(g.prov)} · ${nLin(uds)}`;
  let h = `<div class="adz-ped${ab ? ' ab' : ''}"><button type="button" class="adz-cab" data-adz-ab="${esc(g.prov)}" aria-expanded="${ab}"><b>${esc(g.nombre)}</b><small>${sub}</small><span class="adz-est ${c}">${t}</span></button>`;
  if (ab) {
    h += '<div class="adz-cuerpo">';
    h += g.lineas.map(l => {
      const fu = fuera(l), q = cantDe(l);
      return `<div class="adz-lin${fu ? ' fuera' : ''}"><div><div class="adz-nom">${esc(l.d)}</div><div class="adz-cod">${esc(l.c)} · ${esc(l.gs)} · ${esc(l.um)}${q !== l.q ? ` · en la lista ${esc(fmtQ(l.q))}` : ''}</div></div>
        <div class="adz-cant">${bloq || fu ? `<b>${esc(fmtQ(q))}</b>` : `<button type="button" data-adz-m="${esc(l.c)}" aria-label="Menos">−</button><input class="field" inputmode="decimal" data-adz-q="${esc(l.c)}" value="${esc(fmtQ(q))}" aria-label="Cantidad de ${esc(l.d)}"><button type="button" data-adz-p="${esc(l.c)}" aria-label="Más">+</button>`}</div>
        ${bloq ? '' : `<button type="button" class="adz-quitar" data-adz-x="${esc(l.c)}">${fu ? '↩ Deshacer' : 'Quitar del pedido'}</button>`}</div>`;
    }).join('');
    h += `<button type="button" class="btn ghost" data-adz-json="${esc(g.prov)}">${verJson[g.prov] ? 'Ocultar lo que se manda a ADZ' : 'Ver lo que se manda a ADZ'}</button>`;
    if (verJson[g.prov]) h += `<pre class="adz-json">${esc(verJson[g.prov])}</pre>`;
    if (e === 'error') h += `<div class="adz-aviso mal"><b>No se pudo crear</b><span class="small">${esc(env.error || '')}. Al reintentar se usa el mismo ID, así no sale duplicado.</span></div>`;
    if (e === 'creado') h += `<p class="small" style="margin:0">✓ Creado en ADZ. Ya no se cambia desde la app: si hay que corregir, se hace en ADZ.</p>`;
    else if (e === 'enviando') h += `<p class="small" style="margin:0">Enviándose a ADZ…</p>`;
    else h += `<div class="adz-row">${e === 'revisar' ? `<button type="button" class="btn ghost" data-adz-rev="${esc(g.prov)}">Marcar revisado</button>` : ''}
      <button type="button" class="btn wa" data-adz-crear="${esc(g.prov)}" ${act.length && !ocupado ? '' : 'disabled'}>${e === 'error' ? 'Reintentar' : e === 'simulado' ? 'Simular de nuevo' : 'Crear pedido en ADZ'}</button></div>`;
    h += '</div>';
  }
  return h + '</div>';
}
function pintarDlg() {
  const old = document.getElementById('adz-dlg'); if (old) old.remove();
  if (!dlg || !prep) return;
  const { gs } = grupos(), lista = gs.filter(g => dlg.includes(g.prov)); if (!lista.length) { dlg = null; return; }
  const sim = prep.modo === 'simulacion', lin = lista.reduce((s, g) => s + activas(g).length, 0);
  const d = document.createElement('div'); d.id = 'adz-dlg'; d.className = 'adz-modal';
  d.innerHTML = `<div class="adz-dlg" role="dialog" aria-modal="true" aria-labelledby="adz-dlg-t"><h2 id="adz-dlg-t">¿Crear ${lista.length > 1 ? lista.length + ' pedidos' : 'el pedido'} en ADZ?</h2>
    <p>${lista.map(g => esc(g.nombre)).join(', ')} · ${nLin(lin)} · serie ${esc(prep.pedido.serie)}.</p>
    ${sim ? '<div class="adz-modo sim">🧪 Simulación: se guarda en la app, pero no se manda a ADZ.</div>' : '<div class="adz-aviso"><b>En ADZ no se puede modificar ni borrar</b><span class="small">Una vez creado, cualquier corrección se hace en ADZ.</span></div>'}
    <div class="adz-row"><button type="button" class="btn ghost" data-adz-d="no">Cancelar</button><button type="button" class="btn wa" data-adz-d="si">Sí, crear</button></div></div>`;
  document.body.appendChild(d);
  d.querySelector('[data-adz-d="si"]').focus();
}

/* ---------- buscador de proveedor ---------- */
const sinT = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const PROV_MAX = 8;
// Proveedores que coinciden con lo escrito: todas las palabras (sin tildes, en cualquier orden) en el nombre o el nº.
// Primero el nº exacto, luego los que empiezan por lo escrito, luego por orden alfabético.
function buscarProv(q) {
  const ps = sinT(q).split(/\s+/).filter(Boolean); if (!ps.length || !prep) return { ps, res: [] };
  const res = Object.entries(prep.proveedores).filter(([k]) => /^\d+$/.test(k)).map(([k, v]) => {
    const n = sinT(v), todo = n + ' ' + k;
    if (!ps.every(p => todo.includes(p))) return null;
    let pts = 0; if (k === ps.join('')) pts += 100; if (n.startsWith(ps[0])) pts += 20; if (n.split(/[\s\-·.,\/]+/).some(w => w.startsWith(ps[0]))) pts += 8;
    return { k, v: String(v), pts };
  }).filter(Boolean).sort((a, b) => b.pts - a.pts || a.v.localeCompare(b.v));
  return { ps, res };
}
const resaltar = (txt, ps) => {
  const t = String(txt), n = sinT(t), on = new Array(t.length).fill(false);
  if (n.length === t.length) ps.forEach(p => { let i = n.indexOf(p); while (p && i > -1) { for (let k = i; k < i + p.length; k++) on[k] = true; i = n.indexOf(p, i + 1); } });
  let o = '', d = false;
  [...t].forEach((ch, i) => { if (on[i] !== d) { o += on[i] ? '<mark>' : '</mark>'; d = on[i]; } o += esc(ch); });
  return o + (d ? '</mark>' : '');
};
function sugerirProv(inp) {
  const c = inp.dataset.adzPq, box = caja && caja.querySelector(`[data-adz-sug="${CSS.escape(c)}"]`); if (!box) return;
  const q = inp.value.trim();
  if (!q) { box.hidden = true; box.innerHTML = ''; inp.setAttribute('aria-expanded', 'false'); return; }
  const { ps, res } = buscarProv(q);
  box.innerHTML = res.length
    ? res.slice(0, PROV_MAX).map((r, i) => `<button type="button" role="option" data-adz-pe="${esc(c)}" data-prov="${esc(r.k)}" aria-selected="${i === 0}"><span class="t">${resaltar(r.v, ps)}</span><span class="s">Nº ${resaltar(r.k, ps)}</span></button>`).join('')
      + (res.length > PROV_MAX ? `<span class="mas">Hay ${res.length - PROV_MAX} más: sigue escribiendo para afinar</span>` : '')
    : '<span class="mas">Ningún proveedor coincide</span>';
  box.hidden = false; inp.setAttribute('aria-expanded', 'true');
}
function elegirProv(c, prov) { cambiar(c, { prov }); api.toast('Pasa al pedido de ' + nomProv(prov)); if (document.activeElement) document.activeElement.blur(); pintar(); }

/* ---------- eventos y montaje ---------- */
// Cualquier cambio deja viejo el JSON que se estaba viendo: se cierra para volver a pedirlo.
function cambiar(c, f) { cambios[c] = { ...(cambios[c] || {}), ...f }; verJson = {}; }
function montar() {
  if (montado) return; montado = true;
  const st = document.createElement('style'); st.textContent = CSS_ADZ; document.head.appendChild(st);
  if (!DEMO && ADZ_URL) unsub = onSnapshot(query(collection(db, 'adz_envios'), orderBy('ts', 'desc'), limit(300)), s => {
    const m = {}; s.forEach(x => { m[x.id] = x.data(); }); envios = m;
    if (!(caja && caja.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName))) pintar();
  }, e => console.warn('adz_envios', e)); // sin las reglas publicadas solo falla esto
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-adz],[data-adz-ab],[data-adz-m],[data-adz-p],[data-adz-x],[data-adz-json],[data-adz-rev],[data-adz-crear],[data-adz-d],[data-adz-pe]');
    // al tocar fuera de un buscador de proveedor, se cierra su lista
    if (caja) caja.querySelectorAll('[data-adz-sug]').forEach(x => { if (!x.hidden && !x.parentElement.contains(e.target)) x.hidden = true; });
    if (!b) { if (e.target.id === 'adz-dlg') { dlg = null; pintarDlg(); } return; }
    const d = b.dataset, ls = () => lineasDia();
    if (d.adzPe) return elegirProv(d.adzPe, d.prov);
    if (d.adz === 'preparar') return preparar();
    if (d.adz === 'todos') { dlg = grupos().gs.filter(g => estadoDe(g) === 'revisado' && activas(g).length).map(g => g.prov); return pintarDlg(); }
    if (d.adzAb) { abierto = abierto === d.adzAb ? null : d.adzAb; return pintar(); }
    if (d.adzM || d.adzP) { const c = d.adzM || d.adzP, l = ls().find(x => x.c === c); if (!l) return; const q = cantDe(l); cambiar(c, { q: d.adzM ? Math.max(0, +(q - 1).toFixed(3)) : +(q + 1).toFixed(3) }); return pintar(); }
    if (d.adzX) { const l = ls().find(x => x.c === d.adzX); if (l) cambiar(l.c, { fuera: !fuera(l) }); return pintar(); }
    if (d.adzJson) { const g = grupos().gs.find(x => x.prov === d.adzJson); if (g) vista(g); return; }
    if (d.adzRev) { revisados[d.adzRev] = true; api.toast('Marcado como revisado'); return pintar(); }
    if (d.adzCrear) { dlg = [d.adzCrear]; return pintarDlg(); }
    if (d.adzD) { if (d.adzD === 'si') { const l = grupos().gs.filter(g => (dlg || []).includes(g.prov)); return crear(l); } dlg = null; return pintarDlg(); }
  });
  document.addEventListener('input', e => { if (e.target.dataset && e.target.dataset.adzPq !== undefined) sugerirProv(e.target); });
  document.addEventListener('focusin', e => { if (e.target.dataset && e.target.dataset.adzPq !== undefined && e.target.value.trim()) sugerirProv(e.target); });
  // Teclado (en el ordenador): flechas para moverse por la lista, Intro elige el marcado, Escape la cierra.
  document.addEventListener('keydown', e => {
    const t = e.target; if (!t.dataset || t.dataset.adzPq === undefined) return;
    const box = caja && caja.querySelector(`[data-adz-sug="${CSS.escape(t.dataset.adzPq)}"]`); if (!box || box.hidden) return;
    const bs = [...box.querySelectorAll('[data-adz-pe]')]; let i = bs.findIndex(x => x.getAttribute('aria-selected') === 'true');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!bs.length) return; i = (i + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length; bs.forEach((x, j) => x.setAttribute('aria-selected', String(j === i))); bs[i].scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') { e.preventDefault(); if (bs[i]) elegirProv(bs[i].dataset.adzPe, bs[i].dataset.prov); }
    else if (e.key === 'Escape') { box.hidden = true; t.setAttribute('aria-expanded', 'false'); }
  });
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.adzQ !== undefined) {
      const v = Number(String(t.value).replace(',', '.'));
      if (isNaN(v) || v < 0) { api.toast('Cantidad no válida'); } else cambiar(t.dataset.adzQ, { q: v });
      t.blur(); pintar();
    }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && dlg) { dlg = null; pintarDlg(); } });
}

const CSS_ADZ = `
.adz-modo{border-radius:10px;padding:8px 12px;font-weight:700;font-size:.9rem}
.adz-modo.sim{background:var(--surface-2);color:var(--accent)}
.adz-modo.real{background:var(--bad-bg);color:var(--bad)}
.adz-kv{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 12px;margin:0;font-size:.92rem}
.adz-kv dt{color:var(--muted)}.adz-kv dd{margin:0;font-weight:600}
.adz-pc{font-size:.72rem;font-weight:700;color:var(--warn);background:var(--warn-bg);border-radius:6px;padding:1px 6px;white-space:nowrap}
.adz-row{display:flex;gap:8px;flex-wrap:wrap}.adz-row .btn{flex:1 1 150px}
.adz-aviso{background:var(--warn-bg);border-radius:10px;padding:10px 12px;display:grid;gap:6px}
.adz-aviso>b{color:var(--warn)}
.adz-aviso.mal{background:var(--bad-bg)}.adz-aviso.mal>b{color:var(--bad)}
.adz-sin{display:grid;gap:6px;padding-top:8px;border-top:1px solid var(--line);font-size:.9rem}
.adz-ped{border:1px solid var(--line);border-radius:12px;background:var(--surface);overflow:hidden}
.adz-ped.ab{border-color:var(--accent)}
.adz-cab{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;align-items:center;width:100%;text-align:left;background:none;border:0;padding:12px 14px;min-height:56px;color:var(--fg)}
.adz-cab small{color:var(--muted);grid-column:1}
.adz-cab .adz-est{grid-row:1/3;grid-column:2}
.adz-est{display:inline-block;font-size:.75rem;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap}
.adz-est.ok{background:var(--ok-bg);color:var(--ok)}.adz-est.bad{background:var(--bad-bg);color:var(--bad)}.adz-est.warn{background:var(--warn-bg);color:var(--warn)}
.adz-est.gris{background:var(--surface-2);color:var(--muted)}.adz-est.azul{background:var(--surface-2);color:var(--accent)}
.adz-cuerpo{display:grid;gap:10px;padding:0 14px 14px}
.adz-lin{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;padding-top:10px;border-top:1px solid var(--line);align-items:center}
.adz-nom{font-weight:600}.adz-cod{font-family:var(--f-mono);font-size:.78rem;color:var(--muted)}
.adz-lin.fuera{opacity:.5}.adz-lin.fuera .adz-nom{text-decoration:line-through}
.adz-cant{display:flex;align-items:center;gap:4px}
.adz-cant button{width:40px;height:40px;border-radius:8px;border:1px solid var(--line);background:var(--surface-2);font-weight:700;color:var(--fg)}
.adz-cant input{width:64px;text-align:center;padding:8px 4px;font-size:16px;font-weight:700}
.adz-quitar{grid-column:1/-1;justify-self:start;background:none;border:0;color:var(--bad);font-size:.85rem;font-weight:600;padding:2px 0;min-height:32px}
.adz-lin.fuera .adz-quitar{color:var(--accent)}
.adz-json{margin:0;background:var(--surface-2);border:1px solid var(--line);border-radius:8px;padding:10px;font:12px/1.45 var(--f-mono);overflow-x:auto;max-height:320px;white-space:pre}
.adz-err{color:var(--bad);font-weight:600;margin:0}
.adz-modal{position:fixed;inset:0;z-index:70;background:rgba(10,16,22,.55);display:flex;justify-content:center;align-items:flex-start;padding:max(90px,env(safe-area-inset-top,0px)) 16px 16px;overflow-y:auto}
.adz-dlg{width:100%;max-width:360px;background:var(--surface);color:var(--fg);border-radius:14px;padding:16px;display:grid;gap:10px;box-shadow:0 8px 24px rgba(0,0,0,.25)}
.adz-dlg h2{margin:0;font-family:var(--f-label);font-size:1.2rem}.adz-dlg p{margin:0}
`;
