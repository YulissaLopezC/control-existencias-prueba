// Cierre de reparto y caja (pedido de Don Antonio, 09/12/2026; maqueta https://claude.ai/artifact/WRA1FC7hFv8gi5ZjA6Bmvn).
// Pestaña «Caja»: cada chófer ve SOLO su cierre («Mi cierre»); oficina ve el resumen de todos y la ficha de cada uno.
//
// De dónde salen los números: las entregas confirmadas del día (dias/{fecha}/entregas), con su factura, importe y
// forma de pago (Confirmar entrega, PR #63). El efectivo de cada entrega cuenta para quien la CONFIRMÓ si es chófer
// (es quien tiene el dinero); si la confirmó oficina, para el chófer del cliente. Los clientes del chófer que no se
// entregaron salen como incidencia y no suman.
//   Efectivo esperado = suma de la parte en efectivo. Datáfono, talón y transferencia van aparte; «Firma» es a crédito.
//
// Flujo:
//   1. El chófer cuenta sus billetes (50, 20, 10, 5 €) y monedas, deja una nota si quiere y toca «Enviar a oficina».
//      Puede volver a enviarlo mientras oficina no lo haya validado.
//   2. Oficina ve su recuento: «✓ Coincide» con un toque o «✗ No coincide» y cuenta ella. Marca qué facturas firmadas
//      recibió (las que no, quedan «con el chófer (P)»), si recibió los justificantes, anota incidencias y valida.
//      Cuadrado = sin diferencia, sin incidencias, sin entregas pendientes y con todos los documentos.
//   3. Oficina puede reabrir un cierre validado (queda en el historial quién y cuándo).
// Se guarda en dias/{fecha}/cierres/{uid del chófer}:
//   { enviado: { total, bil, nota, nombre, uid, ts, hora } | null,
//     val: { recibido, coincide, bil, just, inc, docs: { nºcliente: true }, estado, esperado, dif, nombre, uid, ts, hora } | null,
//     cobros: [{ id, factura, importe, fp: 'efectivo'|'datafono'|'talon'|'transferencia', cliente, fecha, foto, nombre, uid, ts }],
//     historial: [{ accion: 'enviado' | 'validado' | 'reabierto' | 'cobro' | 'cobro-quitado', nombre, uid, ts, hora, detalle }] }
// Cobros de otros días (10/12/2026): facturas antiguas que el chófer cobra hoy. Obligatorios nº de factura, importe y
// forma de pago (sin «Firma»); cliente y fecha de la factura, opcionales; foto si es datáfono o talón. Suman a su caja.
// El chófer los añade o quita mientras no haya enviado el cierre (o al «Corregir y volver a enviar»); oficina, hasta validar.
// PDF del cierre de cada chófer y del resumen del día (pdfInforme de entrega.js): Descargar, Ver o Compartir.
// Varias facturas por entrega (11/12/2026): cada factura de la entrega es su propia línea, con su forma de pago, y oficina
// marca «Recibida» factura por factura. val.docs usa como clave el nº de cliente si la entrega tiene una sola factura
// (igual que antes, así los cierres ya validados se siguen leyendo bien) y «nºcliente~posición» si tiene varias.
// El histórico: elegir otro día arriba.
import { db, doc, collection, setDoc, onSnapshot } from './fb.js?v=29';
import { pdfInforme, comprimir } from './entrega.js?v=12';

let C = null;                 // contexto que pasa app.js
let cierres = {}, subFecha = null, subUid = null, unsub = null;
let abierto = null;           // uid del chófer cuya ficha ve oficina
let bil = {}, coincide = true, docsSel = {}, guardando = false;
let cobForm = null; // formulario de «+ Añadir cobro de otro día»: { factura, importe, fp, cliente, fecha, foto: { blob, url } }
const BIL = [50, 20, 10, 5];
const FP = [['efectivo', 'Efectivo'], ['datafono', 'Datáfono'], ['talon', 'Talón'], ['transferencia', 'Transferencia'], ['firma', 'Firma (a crédito)']];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = x => (Math.round((x || 0) * 100) / 100 + 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const difH = x => `<span class="${Math.abs(x) < 0.005 ? '' : x < 0 ? 'cj-neg' : 'cj-pos'}">${x > 0.005 ? '+' : ''}${eur(Math.abs(x) < 0.005 ? 0 : x)}</span>`;
const aNum = v => { let s = String(v ?? '').replace(/[€\s]/g, ''); if (!s) return 0; if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.'); const x = Number(s); return Number.isFinite(x) ? x : 0; };
const contado = b => BIL.reduce((a, k) => a + k * (parseInt(b[k], 10) || 0), 0) + aNum(b.mon);
const bilTxt = b => !b ? '' : [...BIL.filter(k => parseInt(b[k], 10)).map(k => `${parseInt(b[k], 10)} × ${k} €`), ...(aNum(b.mon) ? [`monedas ${eur(aNum(b.mon))}`] : [])].join(' · ') || '0 €';
const horaHM = () => new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const fF = id => { if (!id) return ''; const [y, m, d] = id.split('-'); return d + '/' + m + '/' + y; };

export function initCierre(ctx) { C = ctx; css(); }

/* ---------- datos ---------- */
// Escucha los cierres del día: oficina, todos; el chófer, solo el suyo (las reglas no le dejan leer los demás).
function suscribir() {
  const f = C.fecha(), yo = C.yo(), uid = yo ? yo.uid : null, of = C.esOficina();
  const clave = f && uid ? f + '|' + (of ? '*' : uid) : null;
  if (clave === subFecha) return;
  if (unsub) { unsub(); unsub = null; }
  cierres = {}; subFecha = clave; subUid = uid;
  if (!clave) return;
  const ok = () => { if (subFecha === clave) C.refrescar(); };
  if (of) unsub = onSnapshot(collection(db, 'dias', f, 'cierres'), s => { const m = {}; s.forEach(x => m[x.id] = x.data()); cierres = m; ok(); }, e => console.warn('cierres', e));
  else unsub = onSnapshot(doc(db, 'dias', f, 'cierres', uid), s => { cierres = s.exists() ? { [uid]: s.data() } : {}; ok(); }, e => console.warn('cierre', e));
}
// Importe de cada forma de pago de una entrega (null si no se sabe: entregas de antes del 09/12 sin importe).
function partes(e) {
  const ps = e.pago || [], im = e.imp || {}, o = {};
  if (!ps.length) return null;
  for (const k of ps) {
    const v = im[k] != null && String(im[k]).trim() !== '' ? aNum(im[k]) : ps.length === 1 && Number.isFinite(e.importe) ? e.importe : null;
    if (v == null) return null;
    o[k] = v;
  }
  return o;
}
// Facturas de una entrega: las de «facturas» (desde el 11/12/2026) o, en las anteriores, una sola con los campos de siempre.
function facturasDe(e) {
  const fs = Array.isArray(e.facturas) && e.facturas.length ? e.facturas : [{ factura: e.factura, importe: e.importe, pago: e.pago, imp: e.imp, fotos: e.fotos }];
  return fs.map((f, i) => ({ factura: f.factura || '', importe: Number.isFinite(f.importe) ? f.importe : null, p: partes(f), pago: f.pago || [], fotos: f.fotos || {},
    k: fs.length > 1 ? `${e.n}~${i}` : String(e.n), varias: fs.length > 1 }));
}
// Todo lo de un chófer en el día.
function calc(uid) {
  const ents = C.entregas(), chs = C.choferes(), esCh = u => chs.some(c => c.uid === u) && !C.esUrgente(u);
  const fs = [];
  Object.values(ents).forEach(e => {
    if (!e || e.estado === 'deshecha') return;
    const de = esCh(e.uid) ? e.uid : esCh(e.choferUid) ? e.choferUid : null;
    if (de === uid) facturasDe(e).forEach(f => fs.push({ ent: true, n: String(e.n), cli: e.cliente, ...f, hora: e.hora, quien: e.nombre, lleva: e.choferUid && e.choferUid !== uid ? C.nombreDe(e.choferUid) : '' }));
  });
  const hechas = new Set(Object.values(ents).filter(e => e && e.estado !== 'deshecha').map(e => String(e.n)));
  C.clientes().forEach(c => { if (C.chofCli(c.n) === uid && !hechas.has(String(c.n))) fs.push({ ent: false, n: String(c.n), k: String(c.n), cli: c.nombre }); });
  fs.sort((a, b) => (a.ent === b.ent ? 0 : a.ent ? -1 : 1) || String(a.hora || '').localeCompare(String(b.hora || '')));
  const t = { efectivo: 0, datafono: 0, talon: 0, transferencia: 0, firma: 0 };
  let sinImporte = 0;
  fs.filter(x => x.ent).forEach(x => { if (!x.p) { sinImporte++; return; } Object.entries(x.p).forEach(([k, v]) => { t[k] = (t[k] || 0) + v; }); });
  const ci = cierres[uid] || {}, env = ci.enviado || null, val = ci.val || null, cobros = ci.cobros || [];
  cobros.forEach(c => { t[c.fp] = (t[c.fp] || 0) + (Number(c.importe) || 0); });
  const pend = fs.filter(x => !x.ent).length, faltaFoto = fs.filter(x => x.ent && x.pago.some(k => (k === 'datafono' || k === 'talon') && !x.fotos[k])).length;
  const estado = val ? (val.estado === 'cuadrado' ? ['Cuadrado', 'ok'] : ['Con incidencia', 'bad']) : env ? ['Por validar', 'warn'] : ['Sin enviar', 'gris'];
  const cobEf = cobros.filter(c => c.fp === 'efectivo').reduce((a, c) => a + (Number(c.importe) || 0), 0);
  return { fs, t, ci, env, val, pend, ent: fs.filter(x => x.ent).length, sinImporte, faltaFoto, estado, cobros, cobEf };
}
// Chóferes que salen en el cierre: los que tienen algo ese día (entregas, clientes o cierre guardado).
function chDelDia() {
  return C.choferes().filter(ch => !C.esUrgente(ch.uid)).map(ch => ({ ch, r: calc(ch.uid) })).filter(({ ch, r }) => r.fs.length || r.cobros.length || cierres[ch.uid]);
}

/* ---------- pantalla ---------- */
export function renderCaja(el) {
  if (!C) return;
  suscribir();
  const yo = C.yo(); if (!yo) { el.innerHTML = ''; return; }
  if (!C.fecha()) { el.innerHTML = '<div class="card"><p class="hint" style="margin:0">Todavía no hay lista cargada para este día.</p></div>'; return; }
  if (C.esOficina()) el.innerHTML = abierto ? ficha(abierto, false) : resumen();
  else el.innerHTML = ficha(yo.uid, true);
}
function resumen() {
  const rows = chDelDia();
  const tot = rows.reduce((a, { r }) => ({ esp: a.esp + r.t.efectivo, espEnv: a.espEnv + (r.env ? r.t.efectivo : 0), ent: a.ent + (r.val ? r.val.recibido : r.env ? r.env.total : 0), fac: a.fac + r.fs.length, hechas: a.hechas + r.ent,
    dat: a.dat + r.t.datafono, tal: a.tal + r.t.talon, tra: a.tra + r.t.transferencia, fir: a.fir + r.t.firma }), { esp: 0, espEnv: 0, ent: 0, fac: 0, hechas: 0, dat: 0, tal: 0, tra: 0, fir: 0 });
  const val = rows.filter(x => x.r.val).length, faltan = rows.filter(x => !x.r.env && !x.r.val);
  const sinCh = C.clientes().filter(c => !C.chofCli(c.n) && !C.entregaHecha(c.n)).length, urg = C.clientes().filter(c => C.esUrgente(C.chofCli(c.n)) && !C.entregaHecha(c.n)).length;
  return `<div class="card cj"><span class="lbl" style="margin:0">Cierre de caja · ${esc(fF(C.fecha()))}</span>
    <div class="cj-kpis"><div><small>Efectivo esperado</small><b>${eur(tot.esp)}</b></div><div><small>Entregado / recibido</small><b>${eur(tot.ent)}</b></div><div><small>Validados</small><b>${val} de ${rows.length}</b></div></div>
    <p class="hint" style="margin:0">${tot.hechas} de ${tot.fac} facturas entregadas · Datáfono ${eur(tot.dat)} · Talón ${eur(tot.tal)} · Transferencia ${eur(tot.tra)} · Firma (a crédito) ${eur(tot.fir)}</p>
    ${sinCh || urg ? `<p class="cj-aviso">${sinCh ? `${sinCh} cliente${sinCh === 1 ? '' : 's'} sin chófer y sin entregar. ` : ''}${urg ? `${urg} en Urgente sin entregar.` : ''}</p>` : ''}
    <p class="hint" style="margin:0">Para ver otro día, elígelo arriba.</p></div>
  <div class="card cj"><span class="lbl" style="margin:0">Resumen por chófer</span>
    ${rows.length ? `<p class="hint" style="margin:0">Toca un chófer para ver sus facturas, su recuento y validarlo.</p>` + rows.map(({ ch, r }) => `<button type="button" class="cj-fila" data-cj-abrir="${esc(ch.uid)}" style="--c:${esc(C.colorDe(ch.uid))}">
      <span class="cj-nom"><i></i>${esc(ch.nombre)}<small>${r.ent}/${r.fs.length} facturas${r.cobros.length ? ` · ${r.cobros.length} cobro${r.cobros.length === 1 ? '' : 's'} de otro día` : ''}${r.pend ? ` · <span class="cj-neg">${r.pend} sin entregar</span>` : ''}${r.sinImporte ? ` · ${r.sinImporte} sin importe` : ''}</small></span>
      <span class="cj-est ${r.estado[1]}">${r.estado[0]}</span>
      <span class="cj-cif"><span><small>Esperado</small>${eur(r.t.efectivo)}</span><span><small>${r.val ? 'Recibido' : 'Entrega'}</small>${r.val ? eur(r.val.recibido) : r.env ? eur(r.env.total) : '—'}</span><span><small>Dif.</small>${r.val ? difH(r.val.recibido - r.t.efectivo) : r.env ? difH(r.env.total - r.t.efectivo) : '—'}</span></span></button>`).join('')
      + `<div class="cj-tot"><b>Total del día</b><span class="cj-cif"><span><small>Esperado</small>${eur(tot.esp)}</span><span><small>Entregado</small>${eur(tot.ent)}</span><span><small>Dif. (enviados)</small>${difH(tot.ent - tot.espEnv)}</span></span>
        ${faltan.length ? `<p class="hint" style="margin:0">Falta${faltan.length > 1 ? 'n' : ''} por enviar: ${faltan.map(x => esc(x.ch.nombre)).join(', ')}.</p>` : ''}</div>
      <div class="btnrow"><button type="button" class="btn ghost" data-cj-pdf="dia">📄 PDF del día</button></div>`
    : '<p class="hint" style="margin:0">Hoy todavía no hay entregas ni clientes asignados a chóferes.</p>'}</div>`;
}
function ficha(uid, comoChofer) {
  const r = calc(uid), nom = C.nombreDe(uid), v = r.val;
  const linea = x => `<div class="cj-fac${x.ent ? '' : ' no'}"><div class="cj-fac-t"><span class="code">${esc(x.factura || (x.ent ? 'sin nº' : ''))}</span><span class="cj-cli">${esc(x.cli)}<small>Cliente ${esc(x.n)}${x.varias ? ' · varias facturas' : ''}${x.ent ? ` · ${esc(x.hora || '')}${x.lleva ? ` · lo lleva ${esc(x.lleva)}` : ''}` : ' · no entregado'}</small></span><span class="num">${x.ent ? (x.importe != null ? `<b>${eur(x.importe)}</b>` : '<span class="cj-neg">sin importe</span>') : ''}</span></div>
    <div class="cj-fp">${x.ent ? docChip(uid, x, comoChofer, v) + x.pago.map(k => `<span class="cj-p cj-p-${k}">${esc(nomP(k))}${x.pago.length > 1 && x.p ? ' ' + eur(x.p[k]) : ''}${k === 'datafono' || k === 'talon' ? (x.fotos[k] ? ` · <button type="button" class="cj-foto" data-cj-foto="${esc(x.fotos[k].id)}" data-cj-ftit="${esc(nomP(k) + ' · ' + (x.factura ? x.factura + ' · ' : '') + x.cli)}">📎</button>` : ' · ⚠ sin foto') : ''}</span>`).join('') : '<span class="cj-est bad">Sin entregar · incidencia</span>'}</div></div>`;
  const tots = FP.map(([k, l]) => `<div><small>${l}</small><b>${eur(r.t[k])}</b></div>`).join('');
  return `${comoChofer ? '' : '<button type="button" class="cj-volver" data-cj-volver>← Resumen del día</button>'}
  <div class="card cj" style="--c:${esc(C.colorDe(uid))}"><div class="cj-cab"><i></i><div><b>${comoChofer ? 'Mi cierre' : esc(nom)}</b><small>${esc(fF(C.fecha()))} · ${r.ent} factura${r.ent === 1 ? '' : 's'} entregada${r.ent === 1 ? '' : 's'} · ${r.pend} cliente${r.pend === 1 ? '' : 's'} sin entregar</small></div><span class="cj-est ${r.estado[1]}">${r.estado[0]}</span></div>
    <div class="cj-esp"><small>Efectivo que ${comoChofer ? 'debes' : 'debe'} entregar</small><b>${eur(r.t.efectivo)}</b>${r.cobEf ? `<span class="cj-inc">incluye ${eur(r.cobEf)} de cobros de otros días</span>` : ''}</div>
    <div class="cj-tots">${tots}</div>
    ${r.sinImporte ? `<p class="cj-aviso">⚠ ${r.sinImporte} entrega${r.sinImporte === 1 ? '' : 's'} sin importe (confirmadas antes de pedirlo): no suman.</p>` : ''}
    ${r.faltaFoto ? `<p class="cj-aviso">⚠ Falta la foto de ${r.faltaFoto} justificante${r.faltaFoto === 1 ? '' : 's'}.</p>` : ''}</div>
  <div class="card cj"><span class="lbl" style="margin:0">Facturas (${r.fs.length})</span>${r.fs.length ? r.fs.map(linea).join('') : '<p class="hint" style="margin:0">Sin entregas ni clientes este día.</p>'}</div>
  ${cobrosHTML(uid, r, comoChofer)}
  <div class="card cj"><span class="lbl" style="margin:0">${comoChofer ? 'Entregar a oficina' : 'Validación de oficina'}</span>${comoChofer ? pieChofer(uid, r) : pieOficina(uid, r)}</div>
  ${(r.ci.historial || []).length ? `<p class="hint cj-hist">${r.ci.historial.map(h => `${({ enviado: 'Enviado', validado: 'Validado', reabierto: 'Reabierto', cobro: 'Cobro añadido', 'cobro-quitado': 'Cobro quitado' })[h.accion] || esc(h.accion)}${h.detalle ? ' (' + esc(h.detalle) + ')' : ''} por ${esc(h.nombre)} · ${esc(h.hora || '')}`).join('<br>')}</p>` : ''}
  ${comoChofer ? '' : `<div class="btnrow"><button type="button" class="btn ghost" data-cj-pdf="${esc(uid)}">📄 PDF de ${esc(nom)}</button></div>`}`;
}
// ¿Se pueden añadir o quitar cobros? El chófer, antes de enviar (o corrigiendo el envío); oficina, hasta validar.
const editaCobros = (r, comoChofer) => !r.val && (comoChofer ? (!r.env || !!bil._editando) : C.esOficina());
function cobrosHTML(uid, r, comoChofer) {
  const ed = editaCobros(r, comoChofer);
  if (!r.cobros.length && !ed) return '';
  const f = cobForm, fotoK = f && (f.fp === 'datafono' || f.fp === 'talon');
  return `<div class="card cj"><span class="lbl" style="margin:0">Cobros de facturas de otros días (${r.cobros.length})</span>
    <p class="hint" style="margin:0">Facturas antiguas que ${comoChofer ? 'te han' : 'le han'} pagado hoy. Suman a ${comoChofer ? 'tu' : 'su'} caja.</p>
    ${r.cobros.map(c => `<div class="cj-fac cj-cob"><div class="cj-fac-t"><span class="code">${esc(c.factura)}</span><span class="cj-cli">${esc(c.cliente || 'Cliente sin indicar')}<span class="cj-tag">otro día</span>
      <small>${c.fecha ? 'Factura del ' + esc(c.fecha) + ' · ' : ''}${esc(nomP(c.fp))}${c.foto ? ` · <button type="button" class="cj-foto" data-cj-foto="${esc(c.foto.id)}" data-cj-ftit="${esc(nomP(c.fp) + ' · ' + c.factura)}">📎</button>` : ''} · añadido por ${esc(c.nombre)}${ed ? ` · <button type="button" class="cj-quitar" data-cj-qcob="${esc(c.id)}">Quitar</button>` : ''}</small></span><span class="num"><b>${eur(c.importe)}</b></span></div></div>`).join('')}
    ${!ed ? '' : f ? `<div class="cj-cform"><div class="cj-dos"><label class="cj-l">Nº de factura *<input class="field" data-cj-cf="factura" maxlength="30" autocapitalize="characters" placeholder="Ej.: H5812" value="${esc(f.factura)}"></label>
        <label class="cj-l">Importe cobrado (€) *<input class="field" data-cj-cf="importe" inputmode="decimal" maxlength="12" placeholder="0,00" value="${esc(f.importe)}"></label></div>
        <span class="cj-l" style="display:block">Forma de pago *</span>
        <div class="chips" role="group" aria-label="Forma de pago">${['efectivo', 'datafono', 'talon', 'transferencia'].map(k => `<button type="button" class="chip" data-cj-cfp="${k}" aria-pressed="${f.fp === k}">${nomP(k)}</button>`).join('')}</div>
        ${fotoK ? `<label class="cj-fotob${f.foto ? ' ok' : ''}">${f.foto ? `<img src="${f.foto.url}" alt="">` : ''}<span>${f.foto ? '✓ Foto del justificante' : '📷 Foto del justificante (obligatoria)'}</span><input type="file" accept="image/*" capture="environment" data-cj-cfoto></label>` : ''}
        <label class="cj-l">Cliente (opcional)<input class="field" data-cj-cf="cliente" maxlength="80" placeholder="Nombre o número" value="${esc(f.cliente)}"></label>
        <label class="cj-l">Fecha de la factura (opcional)<input class="field" data-cj-cf="fecha" maxlength="10" placeholder="dd/mm/aaaa" value="${esc(f.fecha)}"></label>
        <div class="btnrow"><button type="button" class="btn" data-cj-cguardar ${guardando ? 'disabled' : ''}>${guardando ? 'Guardando…' : 'Añadir cobro'}</button><button type="button" class="btn ghost" data-cj-ccancelar>Cancelar</button></div></div>`
      : `<button type="button" class="btn ghost cj-btncob" data-cj-cnuevo>+ Añadir cobro de otro día</button>`}</div>`;
}
const nomP = k => ({ efectivo: 'Efectivo', datafono: 'Datáfono', talon: 'Talón', transferencia: 'Transferencia', firma: 'Firma' })[k] || k;
function docChip(uid, x, comoChofer, v) {
  if (v) { const ok = v.docs && v.docs[x.k]; return `<span class="cj-p ${ok ? 'cj-p-ok' : 'cj-p-pend'}">📄 ${ok ? 'En oficina' : 'Con el chófer (P)'}</span>`; }
  if (comoChofer) return '';
  const on = !!(docsSel[uid] && docsSel[uid][x.k]);
  return `<button type="button" class="cj-doc" data-cj-doc="${esc(x.k)}" aria-pressed="${on}">📄 ${on ? 'Recibida' : '¿Recibida?'}</button>`;
}
const bilHTML = () => `<div class="cj-bil">${BIL.map(k => `<label>${k} €<input class="field" data-cj-bil="${k}" inputmode="numeric" placeholder="0" value="${esc(bil[k] || '')}"></label>`).join('')}<label class="cj-mon">Monedas (€)<input class="field" data-cj-bil="mon" inputmode="decimal" placeholder="0,00" value="${esc(bil.mon || '')}"></label></div>
  <div class="cj-cont"><small>Total contado</small><b id="cj-total">${eur(contado(bil))}</b></div>`;
function pieChofer(uid, r) {
  const e = r.env, v = r.val;
  if (v) return `<div class="cj-sello ${r.estado[1]}"><b>${r.estado[0]}</b> · oficina recibió ${eur(v.recibido)} · diferencia ${difH(v.dif)}<br>Validado por ${esc(v.nombre)} a las ${esc(v.hora)}${pendDocs(r, v).length ? `<br>Oficina no ha recibido: ${pendDocs(r, v).map(x => esc(x.factura || 'cliente ' + x.n)).join(', ')}` : ''}${v.inc ? `<br>Incidencia: ${esc(v.inc)}` : ''}</div>`;
  if (e && !bil._editando) return `<div class="cj-sello warn">Enviado a oficina a las ${esc(e.hora)}: entregas <b>${eur(e.total)}</b> (${esc(bilTxt(e.bil))}).${e.nota ? `<br>Nota: ${esc(e.nota)}` : ''}<br>Pendiente de que oficina lo valide.</div>
    <button type="button" class="btn ghost" data-cj-reenviar>Corregir y volver a enviar</button>`;
  return `<div class="cj-caja"><span class="lbl" style="margin:0">Cuenta tu efectivo</span>${bilHTML()}
    <p class="hint" id="cj-dif" style="margin:0">Debe dar <b>${eur(r.t.efectivo)}</b>${contado(bil) ? ` · diferencia ${difH(contado(bil) - r.t.efectivo)}` : ''}. Si no coincide, explica por qué en la nota.</p>
    <label class="cj-l">Nota para oficina (opcional)<input class="field" id="cj-nota" maxlength="200" placeholder="Ej.: faltan 5 € de cambio" value="${esc(bil._nota || '')}"></label>
    <button type="button" class="btn" data-cj-enviar ${guardando ? 'disabled' : ''}>${guardando ? 'Enviando…' : 'Enviar a oficina'}</button></div>`;
}
const pendDocs = (r, v) => r.fs.filter(x => x.ent && !(v.docs && v.docs[x.k]));
function pieOficina(uid, r) {
  const e = r.env, v = r.val;
  if (v) return `<div class="cj-sello ${r.estado[1]}"><b>${r.estado[0]}</b> · recibido ${eur(v.recibido)} · diferencia ${difH(v.dif)}<br>Validado por ${esc(v.nombre)} a las ${esc(v.hora)}${v.just ? ' · justificantes recibidos' : r.t.datafono || r.t.talon ? ' · faltan justificantes' : ''}
      ${v.bil ? `<br>Recuento: ${esc(bilTxt(v.bil))}` : ''}${pendDocs(r, v).length ? `<br>Facturas con el chófer (P): ${pendDocs(r, v).map(x => esc(x.factura || 'cliente ' + x.n)).join(', ')}` : ''}${v.inc ? `<br>Incidencia: ${esc(v.inc)}` : ''}</div>
    <div class="btnrow"><button type="button" class="btn ghost" data-cj-reabrir>Reabrir</button></div>`;
  const conRec = !!(e && e.bil);
  return `<div class="cj-caja">${conRec ? `<div class="cj-rec"><small>Recuento del chófer · ${esc(e.hora)}</small><b>${eur(e.total)}</b><span>${esc(bilTxt(e.bil))}</span>${e.nota ? `<span>Nota: ${esc(e.nota)}</span>` : ''}</div>
      <div class="chips" role="group" aria-label="¿Coincide?"><button type="button" class="chip" data-cj-coincide="1" aria-pressed="${coincide}">✓ Coincide con lo que recibo</button><button type="button" class="chip" data-cj-coincide="0" aria-pressed="${!coincide}">✗ No coincide: contar</button></div>`
    : `<p class="hint" style="margin:0">${esc(C.nombreDe(uid))} todavía no ha enviado su recuento: cuenta tú el efectivo.</p>`}
    ${conRec && coincide ? '' : `<span class="lbl" style="margin:0">Recuento de oficina</span>${bilHTML()}`}
    <p class="hint" id="cj-dif" style="margin:0">Esperado ${eur(r.t.efectivo)}${conRec && coincide ? ` · diferencia ${difH(e.total - r.t.efectivo)}` : contado(bil) ? ` · diferencia ${difH(contado(bil) - r.t.efectivo)}` : ''}</p>
    ${r.ent ? `<p class="hint" style="margin:0">Documentos: marca en cada factura «📄 Recibida» las que te entrega. Las que no, quedan <b>con el chófer (P)</b>. <button type="button" class="cj-todas" data-cj-todas>Marcar todas</button></p>` : ''}
    <label class="cj-check"><input type="checkbox" id="cj-just"${docsSel['_just_' + uid] ? ' checked' : ''}> Recibí los justificantes de datáfono y talones${r.t.datafono || r.t.talon ? '' : ' (hoy no hay)'}</label>
    <label class="cj-l">Incidencias${r.pend ? ' (hay facturas sin entregar: explica qué pasa)' : ' (opcional)'}<input class="field" id="cj-inc" maxlength="300" value="${esc(docsSel['_inc_' + uid] || '')}"></label>
    <button type="button" class="btn cj-verde" data-cj-validar ${guardando ? 'disabled' : ''}>${guardando ? 'Guardando…' : '✓ Validar cierre'}</button></div>`;
}

/* ---------- guardar ---------- */
async function escribir(uid, cambios, accion, detalle) {
  const f = C.firma(), prev = cierres[uid] || {};
  const nuevo = { ...prev, ...cambios, chofer: uid, historial: [...(prev.historial || []), { accion, nombre: f.nombre, uid: f.uid, ts: f.ts, hora: horaHM(), ...(detalle ? { detalle } : {}) }] };
  guardando = true; C.refrescar();
  try { await setDoc(doc(db, 'dias', C.fecha(), 'cierres', uid), nuevo); cierres[uid] = nuevo; return true; }
  catch (e) { console.error('cierre', e); C.toast(e && e.code === 'permission-denied' ? 'Sin permiso: falta publicar las reglas de Firebase' : 'No se guardó. Revisa la conexión'); return false; }
  finally { guardando = false; C.refrescar(); }
}
async function guardarCobro(uid) {
  const f = cobForm; if (!f || guardando) return;
  const imp = aNum(f.importe), fac = String(f.factura || '').trim().toUpperCase();
  if (!fac) { C.toast('Escribe el nº de factura'); return; }
  if (!(imp > 0)) { C.toast('Escribe el importe cobrado'); return; }
  if (!f.fp) { C.toast('Elige la forma de pago'); return; }
  if ((f.fp === 'datafono' || f.fp === 'talon') && !f.foto) { C.toast('Falta la foto del justificante'); return; }
  const r = calc(uid); if (r.val) { C.toast('Este cierre ya está validado: reábrelo para añadir cobros'); return; }
  const fi = C.firma();
  let foto = null;
  if (f.foto) {
    guardando = true; C.refrescar();
    try { foto = await C.subirCobro(f.foto.blob, nomP(f.fp), fac, String(f.cliente || '').trim(), ''); }
    catch (e) { guardando = false; C.refrescar(); C.toast(e && e.message ? e.message : 'No se pudo guardar la foto'); return; }
    guardando = false;
  }
  const c = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), factura: fac, importe: Math.round(imp * 100) / 100, fp: f.fp,
    cliente: String(f.cliente || '').trim(), fecha: String(f.fecha || '').trim(), foto, nombre: fi.nombre, uid: fi.uid, ts: fi.ts };
  const ok = await escribir(uid, { cobros: [...r.cobros, c] }, 'cobro', `${fac} · ${eur(c.importe)} · ${nomP(c.fp)}`);
  if (ok) { if (f.foto) URL.revokeObjectURL(f.foto.url); cobForm = null; C.refrescar(); C.toast('✓ Cobro añadido'); }
}
async function quitarCobro(uid, id) {
  const r = calc(uid), c = r.cobros.find(x => x.id === id); if (!c || guardando) return;
  if (!confirm(`¿Quitar el cobro de la factura ${c.factura} (${eur(c.importe)})?`)) return;
  const ok = await escribir(uid, { cobros: r.cobros.filter(x => x.id !== id) }, 'cobro-quitado', `${c.factura} · ${eur(c.importe)}`);
  if (ok) C.toast('Cobro quitado');
}
async function enviar() {
  const yo = C.yo(); if (!yo || guardando) return;
  if (!Object.entries(bil).some(([k, v]) => !k.startsWith('_') && String(v).trim())) { C.toast('Cuenta tus billetes y monedas'); return; }
  const f = C.firma(), b = {}; [...BIL, 'mon'].forEach(k => { if (String(bil[k] || '').trim()) b[k] = String(bil[k]).trim(); });
  const ok = await escribir(yo.uid, { enviado: { total: Math.round(contado(bil) * 100) / 100, bil: b, nota: String(bil._nota || '').trim(), nombre: f.nombre, uid: f.uid, ts: f.ts, hora: horaHM() }, val: null }, 'enviado');
  if (ok) { bil = {}; C.toast('✓ Enviado a oficina'); }
}
async function validar(uid) {
  if (!C.esOficina() || guardando) return;
  const r = calc(uid), e = r.env, usaCh = !!(e && e.bil && coincide);
  if (!usaCh && !Object.entries(bil).some(([k, v]) => !k.startsWith('_') && String(v).trim())) { C.toast('Haz el recuento del efectivo'); return; }
  const b = usaCh ? { ...e.bil } : {}; if (!usaCh) [...BIL, 'mon'].forEach(k => { if (String(bil[k] || '').trim()) b[k] = String(bil[k]).trim(); });
  const recibido = Math.round((usaCh ? e.total : contado(bil)) * 100) / 100, dif = Math.round((recibido - r.t.efectivo) * 100) / 100;
  const docs = { ...(docsSel[uid] || {}) }, just = !!docsSel['_just_' + uid], inc = String(docsSel['_inc_' + uid] || '').trim();
  const faltaDoc = r.fs.some(x => x.ent && !docs[x.k]), faltaJust = (r.t.datafono || r.t.talon) && !just;
  const cuadrado = Math.abs(dif) < 0.005 && !inc && !r.pend && !faltaDoc && !faltaJust && !r.sinImporte;
  const f = C.firma();
  const ok = await escribir(uid, { val: { recibido, coincide: usaCh, bil: b, just, inc, docs, estado: cuadrado ? 'cuadrado' : 'incidencia', esperado: Math.round(r.t.efectivo * 100) / 100, dif,
    totales: r.t, nombre: f.nombre, uid: f.uid, ts: f.ts, hora: horaHM() } }, 'validado');
  if (ok) { bil = {}; delete docsSel[uid]; delete docsSel['_just_' + uid]; delete docsSel['_inc_' + uid]; C.toast(cuadrado ? '✓ Cierre validado: cuadrado' : '✓ Cierre validado con incidencia'); }
}

/* ---------- PDF ---------- */
async function pdf(cual) {
  C.toast('Generando PDF…');
  try {
    const dia = fF(C.fecha()), P = 10;
    const hecho = await pdfInforme(L => {
      const cab = t => { L.texto('Distribuciones Antonio Viña', P, true, 'left', '#1d4e89'); L.raya(1, false, '#1d4e89', 0.6); L.texto(t, 15, true); L.texto(`Día ${dia} · generado ${horaHM()}`, 9, false, 'left', '#555'); L.hueco(2); };
      // Detalle de un chófer: Factura · Cliente · Importe · Forma de pago · Efectivo, con cobros de otro día y no entregadas.
      const cols = (a, b, c, d, e) => [{ x: 0, w: 20, partes: [a] }, { x: 22, w: 58, partes: Array.isArray(b) ? b : [b] }, { x: 82, w: 24, al: 'right', partes: [c] }, { x: 109, w: 50, partes: [d] }, { x: 161, w: 21, al: 'right', partes: [e] }];
      const T = (t, o = {}) => ({ t: String(t ?? ''), pt: o.pt || 9, b: !!o.b, color: o.color });
      const bloque = uid => {
        const r = calc(uid), fs = r.fs.filter(x => x.ent), pend = r.fs.filter(x => !x.ent);
        L.hueco(2);
        L.fila([{ x: 0, w: 90, partes: [T(C.nombreDe(uid), { pt: 11, b: true })] }, { x: 90, w: 92, al: 'right', partes: [T(`${fs.length} factura${fs.length === 1 ? '' : 's'} entregada${fs.length === 1 ? '' : 's'}${r.cobros.length ? ` · ${r.cobros.length} cobro${r.cobros.length === 1 ? '' : 's'} de otro día` : ''}${pend.length ? ` · ${pend.length} sin entregar` : ''} · ${r.estado[0]}`, { pt: 8, color: '#555' })] }]);
        L.raya(0.6, false, '#999', 0.3);
        L.fila(cols(T('Factura', { b: true, pt: 8 }), T('Cliente', { b: true, pt: 8 }), T('Importe', { b: true, pt: 8 }), T('Forma de pago', { b: true, pt: 8 }), T('Efectivo', { b: true, pt: 8 }))); L.raya(0.6, false, '#999', 0.3);
        fs.forEach(x => {
          const fp = x.p ? x.pago.map(k => nomP(k) + (x.pago.length > 1 ? ' ' + eur(x.p[k]).replace(' €', '') : '')).join(' + ') : x.pago.map(nomP).join(' + ') + ' (sin importe)';
          L.fila(cols(T(x.factura || '—'), T(`${x.cli} (${x.n})`), T(x.importe != null ? eur(x.importe) : '—'), T(fp), T(x.p && x.p.efectivo ? eur(x.p.efectivo) : '', { b: true })));
          L.raya(0.6, false, '#e2e2e2', 0.3);
        });
        r.cobros.forEach(c => {
          L.fila(cols(T(c.factura), [T(c.cliente || 'Cliente sin indicar'), T('COBRO OTRO DÍA' + (c.fecha ? ' · factura del ' + c.fecha : ''), { pt: 7, b: true, color: '#6a3fb5' })], T(eur(c.importe)), T(nomP(c.fp)), T(c.fp === 'efectivo' ? eur(c.importe) : '', { b: true })));
          L.raya(0.6, false, '#e2e2e2', 0.3);
        });
        pend.forEach(x => { L.fila(cols(T('—', { color: '#b3261e' }), T(`${x.cli} (${x.n})`, { color: '#b3261e' }), T(''), T('SIN ENTREGAR', { color: '#b3261e', b: true }), T(''))); L.raya(0.6, false, '#e2e2e2', 0.3); });
        const total = fs.reduce((a, x) => a + (x.importe || 0), 0) + r.cobros.reduce((a, c) => a + c.importe, 0);
        L.fila(cols(T('', { b: true }), T(`Subtotal ${C.nombreDe(uid)}`, { b: true }), T(eur(total), { b: true }), T(`Datáfono ${eur(r.t.datafono)} · Talón ${eur(r.t.talon)} · Transf. ${eur(r.t.transferencia)} · Firma ${eur(r.t.firma)}`, { pt: 8 }), T(eur(r.t.efectivo), { b: true })));
        return r;
      };
      const resumenCh = lista => {
        L.hueco(4); L.texto('Resumen por chófer', 11, true); L.raya(0.6, false, '#999', 0.3);
        const c2 = (a, b, c, d, e) => [{ x: 0, w: 60, partes: [a] }, { x: 62, w: 30, al: 'right', partes: [b] }, { x: 94, w: 30, al: 'right', partes: [c] }, { x: 126, w: 26, al: 'right', partes: [d] }, { x: 156, w: 26, partes: [e] }];
        L.fila(c2(T('Chófer', { b: true, pt: 8 }), T('Efectivo esperado', { b: true, pt: 8 }), T('Recibido', { b: true, pt: 8 }), T('Diferencia', { b: true, pt: 8 }), T('Estado', { b: true, pt: 8 }))); L.raya(0.6, false, '#999', 0.3);
        let te = 0, tr = 0;
        lista.forEach(({ uid, r }) => { const rec = r.val ? r.val.recibido : r.env ? r.env.total : null; te += r.t.efectivo; tr += rec || 0;
          L.fila(c2(T(C.nombreDe(uid)), T(eur(r.t.efectivo)), T(rec == null ? '—' : eur(rec) + (r.val ? '' : ' *')), T(rec == null ? '—' : eur(rec - r.t.efectivo)), T(r.estado[0]))); L.raya(0.6, false, '#e2e2e2', 0.3); });
        if (lista.length > 1) L.fila(c2(T('TOTAL', { b: true }), T(eur(te), { b: true }), T(eur(tr), { b: true }), T(''), T('')));
        if (lista.some(({ r }) => !r.val && r.env)) L.texto('* Lo que dice el chófer; falta que oficina lo valide.', 7.5, false, 'left', '#555');
      };
      const totalesFP = lista => {
        const t = {}; lista.forEach(({ r }) => FP.forEach(([k]) => { t[k] = (t[k] || 0) + r.t[k]; }));
        L.hueco(4); L.texto('Totales por forma de pago', 11, true); L.raya(0.6, false, '#999', 0.3);
        L.fila(FP.map(([k, l], i) => ({ x: i * 36.4, w: 35, partes: [T(l, { pt: 7.5, color: '#555' }), T(eur(t[k]), { b: true, pt: 10 })] })));
      };
      if (cual === 'dia') {
        cab('Cierre de caja · resumen del día');
        const lista = chDelDia().map(({ ch }) => ({ uid: ch.uid, r: bloque(ch.uid) }));
        if (!lista.length) L.texto('Sin entregas ni cobros este día.', P);
        resumenCh(lista); totalesFP(lista);
      } else {
        cab(`Cierre de caja · ${C.nombreDe(cual)}`);
        const r = bloque(cual), v = r.val, e = r.env;
        resumenCh([{ uid: cual, r }]);
        L.hueco(3);
        if (e) L.texto(`Recuento del chófer (${e.hora}): ${eur(e.total)} · ${bilTxt(e.bil)}${e.nota ? ' · Nota: ' + e.nota : ''}`, P);
        if (v) { L.texto(`Validado por ${v.nombre} a las ${v.hora}: recibido ${eur(v.recibido)} (${bilTxt(v.bil)}) · diferencia ${eur(v.dif)}`, P, true);
          const pd = pendDocs(r, v); L.texto(`Justificantes: ${v.just ? 'recibidos' : 'no'}${pd.length ? ' · Facturas con el chófer (P): ' + pd.map(x => x.factura || 'cliente ' + x.n).join(', ') : ''}${v.inc ? ' · Incidencia: ' + v.inc : ''}`, P); }
        else L.texto('Sin validar por oficina.', P, true);
      }
    });
    const nombre = `Cierre_${cual === 'dia' ? 'dia' : C.nombreDe(cual).replace(/[^A-Za-z0-9]+/g, '-')}_${dia.replace(/\//g, '-')}.pdf`;
    listo = { ...hecho, nombre, url: URL.createObjectURL(hecho.blob) };
    hojaPdf();
  } catch (e) { console.error('pdf cierre', e); C.toast('No se pudo generar el PDF'); }
}
// PDF listo: Descargar, Ver dentro de la app o Compartir (WhatsApp, imprimir, Archivos…).
let listo = null;
function hojaPdf() {
  cerrarHoja();
  const h = document.createElement('div'); h.id = 'cj-hoja'; h.setAttribute('role', 'dialog'); h.setAttribute('aria-modal', 'true');
  const puede = (() => { try { return !!(navigator.canShare && navigator.canShare({ files: [new File([listo.blob], listo.nombre, { type: 'application/pdf' })] })); } catch (e) { return false; } })();
  h.innerHTML = `<div class="cj-hoja-c"><p style="margin:0"><b>✓ PDF listo</b></p><p class="hint" style="margin:0">📄 ${esc(listo.nombre)}</p>
    <button type="button" class="btn" data-cj-h="bajar">⬇️ Descargar</button>
    <button type="button" class="btn ghost" data-cj-h="ver">👁 Ver el PDF</button>
    ${puede ? '<button type="button" class="btn ghost" data-cj-h="compartir">📤 Compartir o imprimir</button>' : ''}
    <button type="button" class="btn ghost" data-cj-h="cerrar">Cerrar</button></div>`;
  h.addEventListener('click', e => {
    const b = e.target.closest('[data-cj-h]'); if (!b && e.target !== h) return;
    const a = b ? b.dataset.cjH : 'cerrar';
    if (a === 'bajar') { const x = document.createElement('a'); x.href = listo.url; x.download = listo.nombre; document.body.appendChild(x); x.click(); x.remove(); return; }
    if (a === 'ver') { const p = listo; import('./visor.js?v=4').then(m => m.verPaginas(p.pags, p.nombre)); return; }
    if (a === 'compartir') { navigator.share({ files: [new File([listo.blob], listo.nombre, { type: 'application/pdf' })], title: listo.nombre }).catch(() => {}); return; }
    cerrarHoja();
  });
  document.body.appendChild(h);
}
function cerrarHoja() { const h = document.getElementById('cj-hoja'); if (h) h.remove(); }

/* ---------- eventos (los engancha app.js sobre #caja) ---------- */
export function eventosCaja(el) {
  el.addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) return; const d = t.dataset, yo = C.yo();
    if (d.cjAbrir) { abierto = d.cjAbrir; bil = {}; coincide = true; cobForm = null; C.refrescar(); window.scrollTo(0, 0); return; }
    if (d.cjVolver !== undefined) { abierto = null; bil = {}; cobForm = null; C.refrescar(); return; }
    if (d.cjPdf) { pdf(d.cjPdf); return; }
    if (d.cjFoto) { import('./visor.js?v=4').then(m => m.verFoto(d.cjFoto, d.cjFtit)); return; }
    if (d.cjEnviar !== undefined) { enviar(); return; }
    const uidC = C.esOficina() ? abierto : yo.uid;
    if (d.cjCnuevo !== undefined) { cobForm = { factura: '', importe: '', fp: 'efectivo', cliente: '', fecha: '', foto: null }; C.refrescar(); return; }
    if (d.cjCcancelar !== undefined) { if (cobForm && cobForm.foto) URL.revokeObjectURL(cobForm.foto.url); cobForm = null; C.refrescar(); return; }
    if (d.cjCfp) { cobForm.fp = d.cjCfp; C.refrescar(); return; }
    if (d.cjCguardar !== undefined) { guardarCobro(uidC); return; }
    if (d.cjQcob) { quitarCobro(uidC, d.cjQcob); return; }
    if (d.cjReenviar !== undefined) { const env = (cierres[yo.uid] || {}).enviado || {}; bil = { ...(env.bil || {}), _nota: env.nota || '', _editando: true }; C.refrescar(); return; }
    if (d.cjCoincide !== undefined) { coincide = d.cjCoincide === '1'; C.refrescar(); return; }
    if (d.cjDoc) { const s = docsSel[abierto] = docsSel[abierto] || {}; s[d.cjDoc] = !s[d.cjDoc]; C.refrescar(); return; }
    if (d.cjTodas !== undefined) { const s = docsSel[abierto] = {}; calc(abierto).fs.filter(x => x.ent).forEach(x => { s[x.k] = true; }); C.refrescar(); return; }
    if (d.cjValidar !== undefined) { validar(abierto); return; }
    if (d.cjReabrir !== undefined) {
      if (!confirm(`¿Reabrir el cierre de ${C.nombreDe(abierto)}? Queda registrado que lo reabriste.`)) return;
      escribir(abierto, { val: null }, 'reabierto').then(ok => { if (ok) C.toast('Cierre reabierto'); });
    }
  });
  el.addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.cjBil) {
      bil[t.dataset.cjBil] = t.value;
      const uid = C.esOficina() ? abierto : C.yo().uid, r = calc(uid), x = contado(bil), tt = el.querySelector('#cj-total'), dd = el.querySelector('#cj-dif');
      if (tt) tt.textContent = eur(x);
      if (dd) dd.innerHTML = (C.esOficina() ? `Esperado ${eur(r.t.efectivo)}` : `Debe dar <b>${eur(r.t.efectivo)}</b>`) + ` · diferencia ${difH(x - r.t.efectivo)}`;
      return;
    }
    if (t.dataset.cjCf && cobForm) { cobForm[t.dataset.cjCf] = t.value; return; }
    if (t.id === 'cj-nota') bil._nota = t.value;
    if (t.id === 'cj-inc') docsSel['_inc_' + abierto] = t.value;
  });
  el.addEventListener('change', async e => {
    if (e.target.id === 'cj-just') docsSel['_just_' + abierto] = e.target.checked;
    if (e.target.dataset.cjCfoto !== undefined && cobForm && e.target.files && e.target.files[0]) {
      try { const blob = await comprimir(e.target.files[0]); if (cobForm.foto) URL.revokeObjectURL(cobForm.foto.url); cobForm.foto = { blob, url: URL.createObjectURL(blob) }; }
      catch (x) { console.error('foto cobro', x); C.toast('No se pudo leer la foto'); }
      C.refrescar();
    }
  });
}
// Mientras se escribe en el recuento no se vuelve a pintar (se perdería el cursor); app.js lo pregunta.
export const escribiendo = el => { const a = document.activeElement; return !!(a && el.contains(a) && a.matches('input')); };

/* ---------- estilos (prefijo cj-) ---------- */
function css() {
  if (document.getElementById('cj-css')) return;
  const st = document.createElement('style'); st.id = 'cj-css';
  st.textContent = `
.cj{display:grid;gap:10px;margin-bottom:10px}
.cj-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.cj-kpis div,.cj-esp,.cj-cont,.cj-rec{background:var(--surface-2);border-radius:10px;padding:8px 10px}
.cj small{display:block;color:var(--muted);font-size:.74rem;font-weight:600}
.cj-kpis b{font-size:1.05rem;font-variant-numeric:tabular-nums}
.cj-aviso{margin:0;background:var(--warn-bg);border-radius:8px;padding:8px 10px;font-size:.86rem}
.cj-fila{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 8px;text-align:left;border:1px solid var(--line);border-left:5px solid var(--c);border-radius:10px;background:var(--surface);padding:10px;color:var(--fg);font:inherit;cursor:pointer}
.cj-nom{font-weight:700;display:flex;flex-wrap:wrap;align-items:center;gap:0 6px}
.cj-nom i,.cj-cab>i{width:10px;height:10px;border-radius:50%;background:var(--c);flex:none}
.cj-nom small{flex-basis:100%;font-weight:500}
.cj-cif{grid-column:1/-1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;font-variant-numeric:tabular-nums;font-weight:600;font-size:.92rem}
.cj-tot{display:grid;gap:6px;border-top:2px solid var(--fg);padding-top:8px}
.cj-est{align-self:start;font-size:.75rem;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap;background:var(--surface-2);color:var(--muted)}
.cj-est.ok,.cj-sello.ok{background:var(--ok-bg);color:var(--ok)}.cj-est.bad,.cj-sello.bad{background:var(--bad-bg);color:var(--bad)}.cj-est.warn,.cj-sello.warn{background:var(--warn-bg);color:var(--warn)}
.cj-neg{color:var(--bad)}.cj-pos{color:var(--ok)}
.cj-volver{border:0;background:none;color:var(--accent);font:inherit;font-weight:700;padding:4px 0 8px;min-height:36px;cursor:pointer}
.cj-cab{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;align-items:center}
.cj-cab b{font-size:1.15rem}
.cj-esp b{font-size:clamp(1.6rem,7vw,2rem);font-variant-numeric:tabular-nums;font-family:var(--f-label)}
.cj-tots{display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:6px}
.cj-tots div{border:1px solid var(--line);border-radius:8px;padding:6px 8px}
.cj-tots b{font-variant-numeric:tabular-nums;font-size:.95rem}
.cj-fac{display:grid;gap:6px;padding:8px 0;border-top:1px solid var(--line)}
.cj-fac.no{background:var(--bad-bg);border-radius:8px;padding:8px}
.cj-fac-t{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:4px 10px;align-items:baseline}
.cj-cli{font-weight:600;overflow-wrap:anywhere}
.cj-fac .num{white-space:nowrap;font-variant-numeric:tabular-nums}
.cj-fp{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.cj-p{font-size:.75rem;font-weight:700;padding:2px 8px;border-radius:999px;background:var(--surface-2);color:var(--muted)}
.cj-p-efectivo,.cj-p-ok{background:var(--ok-bg);color:var(--ok)}.cj-p-firma,.cj-p-pend{background:var(--warn-bg);color:var(--warn)}
.cj-foto{border:0;background:none;padding:0 2px;font:inherit;cursor:pointer}
.cj-doc{border:1px dashed var(--line);background:var(--surface);border-radius:999px;font:inherit;font-size:.75rem;font-weight:700;padding:2px 10px;min-height:30px;color:var(--muted);cursor:pointer}
.cj-doc[aria-pressed="true"]{border-style:solid;border-color:var(--ok);background:var(--ok-bg);color:var(--ok)}
.cj-caja{display:grid;gap:8px}
.cj-bil{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.cj-bil label,.cj-l{display:grid;gap:3px;font-size:.82rem;font-weight:700}
.cj-bil .cj-mon{grid-column:1/-1}
.cj-bil .field{text-align:center;padding:8px 6px;font-size:16px}
.cj-cont{display:flex;justify-content:space-between;align-items:baseline}
.cj-cont b,.cj-rec b{font-size:1.4rem;font-family:var(--f-label);font-variant-numeric:tabular-nums}
.cj-rec{display:grid;gap:2px}.cj-rec span{font-size:.88rem}
.cj-check{display:flex;align-items:center;gap:8px;font-size:.92rem}
.cj-check input{width:22px;height:22px;flex:none}
.cj-todas{border:0;background:none;color:var(--accent);font:inherit;font-weight:700;padding:0;cursor:pointer;text-decoration:underline}
.cj-sello{border-radius:10px;padding:10px 12px;font-size:.92rem;background:var(--surface-2)}
.btn.cj-verde{background:var(--ok);border-color:var(--ok);color:#fff}
.cj-hist{margin:0 0 10px}
.cj-inc{display:block;font-size:.85rem;color:var(--muted)}
.cj-cob{background:#efe8fb;border-radius:8px;padding:8px;border-top:0;margin-top:4px;color:#16212b}
.cj-cob .cj-cli small{color:#4c5866}
.cj-tag{font-size:.7rem;font-weight:700;padding:1px 7px;border-radius:999px;background:#6a3fb5;color:#fff;margin-left:6px}
.cj-quitar{border:0;background:none;color:var(--bad);font:inherit;font-weight:700;padding:0;cursor:pointer}
.cj-btncob{border-color:#6a3fb5!important;color:#6a3fb5!important}
.cj-cform{display:grid;gap:8px;border:2px solid #6a3fb5;border-radius:10px;padding:12px}
.cj-dos{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}
.cj-fotob{display:flex;align-items:center;gap:10px;padding:8px;border:1.5px dashed var(--line);border-radius:10px;cursor:pointer;font-weight:600;font-size:.9rem}
.cj-fotob.ok{border-style:solid;border-color:var(--ok)}
.cj-fotob img{width:48px;height:48px;object-fit:cover;border-radius:6px}
.cj-fotob input{display:none}
#cj-hoja{position:fixed;inset:0;z-index:80;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;padding:14px}
.cj-hoja-c{background:var(--surface);border-radius:16px;padding:16px;width:100%;max-width:520px;display:grid;gap:8px;padding-bottom:calc(16px + env(safe-area-inset-bottom,0px))}`;
  document.head.appendChild(st);
}
