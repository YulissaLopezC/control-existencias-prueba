// Confirmación de entrega al cliente (EN PRUEBAS: solo usuarios «dev»).
// Desde «2 Clientes», cada cliente tiene «🧾 Confirmar entrega»: formato (A4 o ticket de 58 mm, sirve para
// rollos de 55 a 58 mm), observaciones opcionales y firma del cliente con el dedo (obligatoria para confirmar).
// «✓ Confirmar entrega» guarda la entrega en la app (lo hace app.js con opciones.guardar); imprimir es opcional
// y se hace con el cuadro de impresión del sistema (ahí se elige la impresora térmica o «Guardar como PDF»).
// Una entrega guardada se ve tal cual (firma incluida) y se puede volver a imprimir; solo oficina la corrige o deshace.
//
// abrirEntrega(datos, opciones)
//   datos    = { empresa, cliente, n, pedidos[], fecha, chofer, lineas[{ref, desc, q, pide, um, kg}] } (lo de ahora)
//   opciones = { puede, oficina, guardada, guardar(reg, esCorreccion) → Promise<guardada>, deshacer() → Promise }
//   guardada = { firma, obs, fmt, hora, lineas, chofer, nombre, historial[] } o null

const ESC = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fQ = n => Number.isInteger(n) ? String(n) : String(+n.toFixed(3)).replace('.', ',');
const fF = id => { if (!id) return ''; const [y, m, d] = id.split('-'); return d + '/' + m + '/' + y; };
const ahoraHM = () => new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const CLAVE_FMT = 'entregaFormato';

let D = null, O = {}, G = null, modo = 'nueva', fmt = 'tk', firma = null, obs = '', guardando = false;
try { fmt = localStorage.getItem(CLAVE_FMT) === 'a4' ? 'a4' : 'tk'; } catch (e) { /* sin almacenamiento: ticket */ }
const horaPapel = () => (modo === 'ver' && G && G.hora) || ahoraHM();

/* ---------- estilos propios (todo con prefijo ent-, no toca nada más de la app) ---------- */
/* ---------- estilos propios (todo con prefijo ent-, no toca nada más de la app) ---------- */
function css() {
  if (document.getElementById('ent-css')) return;
  const st = document.createElement('style'); st.id = 'ent-css';
  st.textContent = `
#ent-hoja{position:fixed;inset:0;z-index:86;display:flex;flex-direction:column;background:var(--bg)}
body.ent-abierta{overflow:hidden}
#ent-hoja .ent-barra{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;padding-top:calc(10px + env(safe-area-inset-top,0px));background:var(--surface);border-bottom:1px solid var(--line)}
#ent-hoja .ent-x{width:38px;height:38px;border:0;border-radius:50%;background:var(--surface-2);color:var(--fg);font-size:1rem;cursor:pointer}
#ent-hoja .ent-cuerpo{flex:1;overflow:auto;-webkit-overflow-scrolling:touch;padding:12px 14px calc(24px + env(safe-area-inset-bottom,0px));max-width:560px;width:100%;margin:0 auto}
#ent-hoja .ent-l{display:block;font-weight:700;font-size:.9rem;margin:14px 0 6px}
#ent-hoja .ent-seg{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;background:var(--surface);border:1px solid var(--line);border-radius:12px}
#ent-hoja .ent-seg button{min-height:46px;border:0;border-radius:9px;background:transparent;color:var(--fg);font:inherit;font-weight:600;line-height:1.15;cursor:pointer}
#ent-hoja .ent-seg small{display:block;font-weight:400;font-size:.78rem;opacity:.75}
#ent-hoja .ent-seg button[aria-pressed="true"]{background:var(--accent,#1769aa);color:#fff}
#ent-hoja textarea{width:100%;min-height:58px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--fg);font:inherit;font-size:16px;resize:vertical}
#ent-hoja .ent-prev{margin-top:12px;padding:14px 8px;border-radius:12px;background:#5d6670;display:flex;justify-content:center;overflow:auto}
#ent-hoja .ent-pad{position:relative;height:160px;background:#fff;border:2px dashed var(--line);border-radius:12px;touch-action:none}
#ent-hoja .ent-pad canvas{position:absolute;inset:0;width:100%;height:100%}
#ent-hoja .ent-pad span{position:absolute;inset:0;display:grid;place-items:center;color:#8a949e;pointer-events:none}
#ent-hoja .ent-btns{display:grid;gap:8px;margin-top:10px}
#ent-hoja .ent-hint{font-size:.85rem;color:var(--muted,#5d6b78);margin:6px 0 0}
#ent-hoja .ent-pide{position:absolute;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;padding:14px}
#ent-hoja .ent-pide>div{background:var(--surface);border-radius:16px;padding:16px;width:100%;max-width:520px;display:grid;gap:8px;padding-bottom:calc(16px + env(safe-area-inset-bottom,0px))}
#ent-hoja .ent-pide p{margin:0}
/* papel */
.ent-a4{background:#fff;color:#000;width:100%;max-width:700px;padding:16px;font:10.5pt/1.4 Arial,Helvetica,sans-serif}
.ent-a4 h1{font-size:15pt;margin:0 0 6px}
.ent-a4 .ent-emp{font-weight:700;color:#1d4e89;border-bottom:2px solid #1d4e89;padding-bottom:4px;margin-bottom:8px}
.ent-a4 table{width:100%;border-collapse:collapse;margin-top:8px}
.ent-a4 th,.ent-a4 td{text-align:left;padding:5px 4px;border-bottom:1px solid #ccc;vertical-align:top}
.ent-a4 td.q{white-space:nowrap;font-weight:700}
.ent-a4 .ent-firma{height:70px;width:60%;border-bottom:1px solid #000;display:flex;align-items:flex-end}
.ent-tk{background:#fff;color:#000;width:58mm;padding:3mm 4mm 4mm;font:9pt/1.3 Arial,Helvetica,sans-serif;box-sizing:border-box}
.ent-tk .c{text-align:center}.ent-tk .b{font-weight:700}
.ent-tk hr{border:0;border-top:1px dashed #000;margin:2mm 0}
.ent-tk .ln{display:grid;grid-template-columns:15mm minmax(0,1fr);gap:1mm;margin:1.2mm 0;break-inside:avoid}
.ent-tk .ln small{display:block;font-size:7.5pt}
.ent-tk .ent-firma{height:18mm;border-bottom:1px solid #000;display:flex;align-items:flex-end;justify-content:center}
.ent-copia{font-size:7.5pt;text-align:center;margin-bottom:1.5mm}
.ent-firma img{max-height:100%;max-width:100%}
.ent-sinfirma{color:#999;font-size:8pt}
@media print{
  body.ent-imprimir>*:not(#ent-hoja){display:none!important}
  body.ent-imprimir{background:#fff!important;padding:0!important;margin:0!important;overflow:visible!important}
  body.ent-imprimir #ent-hoja{position:static!important;display:block!important;background:#fff!important}
  body.ent-imprimir #ent-hoja>*:not(.ent-imp){display:none!important}
  body.ent-imprimir #ent-hoja .ent-imp{display:block!important}
  body.ent-imprimir .ent-imp .ent-tk{padding:1mm 4mm 3mm}
  body.ent-imprimir .ent-imp .ent-salto{break-after:page;page-break-after:always}
}
#ent-hoja .ent-sello{display:flex;gap:10px;align-items:center;background:var(--ok-bg);color:var(--ok);border-radius:10px;padding:10px 12px;font-weight:700}
#ent-hoja .ent-hist{font-size:.85rem;color:var(--muted,#5b6876);margin:6px 0 0}
#ent-hoja .ent-err{color:var(--bad);font-weight:600;margin:6px 0 0}
#ent-hoja .btn.ent-verde{background:var(--ok);border-color:var(--ok);color:#fff}
#ent-hoja .btn.ent-rojo{background:transparent;border-color:var(--bad);color:var(--bad)}
#ent-hoja .ent-imp{display:none}`;
  document.head.appendChild(st);
}

/* ---------- papel ---------- */
const firmaHTML = () => firma ? `<img src="${firma}" alt="Firma del cliente">` : '<span class="ent-sinfirma">(sin firma)</span>';
// Productos al peso (EK): la cantidad que manda son los kilos; las piezas van debajo.
const fKg = kg => kg.toFixed(3).replace('.', ',') + ' kg';
function lineaQ(l) {
  if (l.q === 0) return 'No va';
  if (l.um === 'EK' && l.kg > 0) return fKg(l.kg);
  return fQ(l.q) + ' ' + (l.um === 'EK' ? 'pz' : 'UD');
}
function notaLinea(l) {
  const n = [];
  if (l.um === 'EK' && l.q > 0) n.push(l.kg > 0 ? `${fQ(l.q)} pz` : `${fQ(l.q)} pz · sin pesar`);
  if (Math.abs(l.q - l.pide) > 0.0001) n.push(l.q === 0 ? `pidió ${fQ(l.pide)}, no se entrega` : `pidió ${fQ(l.pide)}`);
  return n;
}
const bultos = () => D.lineas.reduce((s, l) => s + (l.q || 0), 0);
function papelA4() {
  const filas = D.lineas.map(l => `<tr><td class="q">${ESC(lineaQ(l))}</td><td>${ESC(l.desc)}${notaLinea(l).map(x => `<br><small>(${ESC(x)})</small>`).join('')}</td><td>${ESC(l.ref)}</td></tr>`).join('');
  return `<div class="ent-a4"><div class="ent-emp">${ESC(D.empresa)}</div><h1>Confirmación de entrega</h1>
    <div>Cliente: <b>${ESC(D.cliente)}</b> (Cód. ${ESC(D.n)})</div>
    <div>Pedido${D.pedidos.length > 1 ? 's' : ''}: ${D.pedidos.map(ESC).join(', ')}</div>
    <div>Día de servicio: <b>${fF(D.fecha)}</b> · Chófer: ${ESC(D.chofer || '—')}</div>
    <table><thead><tr><th>Cant.</th><th>Artículo</th><th>Ref.</th></tr></thead><tbody>${filas}</tbody></table>
    <p style="margin:8px 0 0"><b>Líneas: ${D.lineas.length} · Bultos: ${fQ(bultos())}</b></p>
    ${obs ? `<p style="margin:8px 0 0"><b>Observaciones:</b> ${ESC(obs)}</p>` : ''}
    <p style="margin:12px 0 4px">Recibí conforme · ${fF(D.fecha)} ${horaPapel()}</p><div class="ent-firma">${firmaHTML()}</div></div>`;
}
function papelTicket(copia) {
  const filas = D.lineas.map(l => `<div class="ln"><span class="b">${ESC(lineaQ(l))}</span><span>${ESC(l.desc)}${notaLinea(l).map(x => `<small>* ${ESC(x)}</small>`).join('')}<small>Ref. ${ESC(l.ref)}</small></span></div>`).join('');
  return `<div class="ent-tk">${copia ? `<div class="ent-copia">— ${ESC(copia)} —</div>` : ''}
    <div class="c b">${ESC(D.empresa.toUpperCase())}</div><div class="c">Nota de entrega</div><hr>
    <div class="b">${ESC(D.cliente)}</div><div>Cód. ${ESC(D.n)} · Pedido${D.pedidos.length > 1 ? 's' : ''} ${D.pedidos.map(ESC).join(', ')}</div>
    <div>Servicio: ${fF(D.fecha)}</div><hr>
    ${filas}<hr>
    <div class="b">Líneas: ${D.lineas.length} · Bultos: ${fQ(bultos())}</div>
    <div>Chófer: ${ESC(D.chofer || '—')}</div><div>Entregado: ${fF(D.fecha)} ${horaPapel()}</div>
    ${obs ? `<hr><div class="b">Observaciones:</div><div>${ESC(obs)}</div>` : ''}<hr>
    <div>Recibí conforme:</div><div class="ent-firma">${firmaHTML()}</div><div class="c" style="margin-top:2mm">Gracias</div></div>`;
}
const papel = () => fmt === 'a4' ? papelA4() : papelTicket('');

// En el iPhone el aviso «afterprint» llega antes de que el teléfono prepare la impresión; si en ese
// momento se quitaba el modo impresión, salía impresa la pantalla (como una captura). Por eso el modo
// impresión (que solo actúa al imprimir) se pone al abrir la hoja y se quita solo al cerrarla, y se
// espera a que la pantalla esté lista antes de abrir el cuadro de impresión.
const listoParaImprimir = () => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(ok, 60))));

/* ---------- pantalla ---------- */
export function cerrarEntrega() {
  const el = document.getElementById('ent-hoja'); if (el) el.remove();
  document.body.classList.remove('ent-abierta', 'ent-imprimir');
  const pg = document.getElementById('ent-page'); if (pg) pg.textContent = '';
  D = null; O = {}; G = null; firma = null; obs = ''; guardando = false;
}
export function abrirEntrega(datos, opciones = {}) {
  cerrarEntrega(); css();
  O = opciones || {}; G = O.guardada || null;
  if (G) { modo = 'ver'; D = { ...datos, lineas: G.lineas || datos.lineas, chofer: G.chofer || datos.chofer }; firma = G.firma || null; obs = G.obs || ''; }
  else { modo = 'nueva'; D = datos; }
  const el = document.createElement('div');
  el.id = 'ent-hoja'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Entrega');
  el.innerHTML = `<div class="ent-barra"><b id="ent-tit"></b><button type="button" class="ent-x" data-ent-cerrar aria-label="Cerrar">✕</button></div>
    <div class="ent-cuerpo" id="ent-cuerpo"></div><div class="ent-imp" id="ent-imp"></div>`;
  document.body.appendChild(el); document.body.classList.add('ent-abierta', 'ent-imprimir');
  montar();
}
function selFormato() {
  return `<span class="ent-l">Formato</span>
    <div class="ent-seg" role="group" aria-label="Formato">
      <button type="button" data-ent-fmt="a4">A4<small>PDF o impresora normal</small></button>
      <button type="button" data-ent-fmt="tk">Ticket 58 mm<small>papel de 55 a 58 mm</small></button>
    </div>`;
}
function montar() {
  const el = document.getElementById('ent-hoja'); if (!el) return;
  const c = el.querySelector('#ent-cuerpo');
  el.querySelector('#ent-tit').textContent = (modo === 'ver' ? '✓ Entrega firmada · ' : modo === 'corregir' ? '✏️ Corregir entrega · ' : '🧾 Confirmar entrega · ') + D.cliente;
  if (modo === 'ver') {
    const h = (G.historial || []).map(x => `${({ corregida: 'Corregida', deshecha: 'Deshecha' })[x.accion] || 'Confirmada'} por ${ESC(x.nombre)} · ${ESC(x.hora || '')}`);
    c.innerHTML = `<div class="ent-sello">✓ Entregado ${ESC(G.hora || '')} · confirmado por ${ESC(G.nombre || '')}</div>
      ${h.length ? `<p class="ent-hist">${h.join('<br>')}</p>` : ''}
      ${selFormato()}
      <div class="ent-prev" id="ent-prev"></div>
      <div class="ent-btns">
        <button type="button" class="btn" data-ent-imprimir>🖨️ Volver a imprimir</button>
        ${O.oficina ? `<button type="button" class="btn ghost" data-ent-corregir>✏️ Corregir (oficina)</button>
        <button type="button" class="btn ent-rojo" data-ent-deshacer>↩ Deshacer confirmación (oficina)</button>`
        : '<p class="ent-hint">Si hay que corregirla o deshacerla, avisa a oficina.</p>'}
        <button type="button" class="btn ghost" data-ent-cerrar>Cerrar</button>
      </div>
      <p class="ent-hint" id="ent-hint"></p>`;
  } else {
    const confirma = O.puede || modo === 'corregir';
    c.innerHTML = `${selFormato()}
      <label class="ent-l" for="ent-obs">Observaciones <small style="font-weight:400">(opcional, salen en el papel)</small></label>
      <textarea id="ent-obs" maxlength="300" placeholder="Ej.: falta 1 burrata, se entrega mañana">${ESC(obs)}</textarea>
      <div class="ent-prev" id="ent-prev"></div>
      <span class="ent-l">Firma del cliente con el dedo</span>
      <div class="ent-pad"><canvas id="ent-cv"></canvas><span id="ent-cv-hint">Firma del cliente</span></div>
      <div class="ent-btns">
        <button type="button" class="btn ghost" data-ent-borrar>Borrar firma</button>
        ${confirma ? `<button type="button" class="btn ent-verde" data-ent-confirmar>✓ ${modo === 'corregir' ? 'Guardar corrección' : 'Confirmar entrega'}</button>
        <p class="ent-hint" id="ent-conf-h"></p><p class="ent-err" id="ent-err" hidden></p>`
        : '<p class="ent-hint">Solo quien lleva este cliente u oficina puede confirmar la entrega.</p>'}
        <button type="button" class="btn ghost" data-ent-imprimir>🖨️ ${confirma ? 'Solo imprimir (sin confirmar)' : 'Imprimir / Guardar PDF'}</button>
        <button type="button" class="btn ghost" data-ent-cerrar>${modo === 'corregir' ? 'Cancelar' : 'Cerrar'}</button>
      </div>
      <p class="ent-hint" id="ent-hint"></p>`;
  }
  pintar();
  if (el.querySelector('#ent-cv')) prepararFirma();
}
function pintar() {
  const el = document.getElementById('ent-hoja'); if (!el) return;
  el.querySelectorAll('[data-ent-fmt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.entFmt === fmt)));
  el.querySelector('#ent-prev').innerHTML = papel();
  el.querySelector('#ent-hint').textContent = fmt === 'tk'
    ? 'Al imprimir se abre el cuadro del sistema: elige la impresora de tickets. Si no aparece, elige «Guardar como PDF» y compártelo a la app de la impresora.'
    : 'Al imprimir se abre el cuadro del sistema, donde eliges la impresora o «Guardar como PDF».';
  const b = el.querySelector('[data-ent-confirmar]');
  if (b) { b.disabled = !firma || guardando; b.textContent = guardando ? 'Guardando…' : '✓ ' + (modo === 'corregir' ? 'Guardar corrección' : 'Confirmar entrega'); }
  const h = el.querySelector('#ent-conf-h'); if (h) h.textContent = firma ? '' : 'La firma del cliente es obligatoria para confirmar.';
}

/* ---------- firma con el dedo ---------- */
function prepararFirma() {
  const cv = document.getElementById('ent-cv'), ctx = cv.getContext('2d');
  let dib = false, hay = false;
  const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  cv.width = Math.max(1, r.width * d); cv.height = Math.max(1, r.height * d);
  ctx.setTransform(d, 0, 0, d, 0, 0); ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#000';
  if (firma) { // firma ya guardada (al corregir): se muestra centrada y se puede volver a firmar encima o borrar
    const im = new Image();
    im.onload = () => { const k = Math.min(r.width * .9 / im.width, r.height * .9 / im.height, 1), w = im.width * k, h = im.height * k; ctx.drawImage(im, (r.width - w) / 2, (r.height - h) / 2, w, h); };
    im.src = firma; hay = true; document.getElementById('ent-cv-hint').hidden = true;
  }
  const pt = e => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  cv.addEventListener('pointerdown', e => { e.preventDefault(); dib = true; try { cv.setPointerCapture(e.pointerId); } catch (x) { /* */ } const [x, y] = pt(e); ctx.beginPath(); ctx.moveTo(x, y); document.getElementById('ent-cv-hint').hidden = true; });
  cv.addEventListener('pointermove', e => { if (!dib) return; const [x, y] = pt(e); ctx.lineTo(x, y); ctx.stroke(); hay = true; });
  const fin = () => { if (!dib) return; dib = false; if (hay) { firma = recortar(cv); pintar(); } };
  cv.addEventListener('pointerup', fin); cv.addEventListener('pointercancel', fin);
  cv._borrar = () => { ctx.clearRect(0, 0, cv.width, cv.height); hay = false; firma = null; document.getElementById('ent-cv-hint').hidden = false; pintar(); };
}
// La firma se guarda recortada a lo dibujado y a 500 px de ancho como mucho (para que pese poco en la base).
function recortar(cv) {
  const ctx = cv.getContext('2d'), { width: w, height: h } = cv, px = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (px[(y * w + x) * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 <= x0 || y1 <= y0) { x0 = 0; y0 = 0; x1 = w; y1 = h; }
  const m = 6; x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
  const cw = Math.min(w, x1 + m) - x0, ch = Math.min(h, y1 + m) - y0, k = Math.min(1, 500 / cw);
  const c = document.createElement('canvas'); c.width = Math.round(cw * k); c.height = Math.max(1, Math.round(ch * k));
  c.getContext('2d').drawImage(cv, x0, y0, cw, ch, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

/* ---------- guardar, corregir, deshacer ---------- */
async function confirmar() {
  if (!firma || guardando || typeof O.guardar !== 'function') return;
  const corr = modo === 'corregir', err = document.getElementById('ent-err');
  guardando = true; if (err) err.hidden = true; pintar();
  try {
    G = await O.guardar({ firma, obs, fmt: fmt === 'a4' ? 'A4' : 'Ticket', hora: corr && G ? G.hora : ahoraHM(), lineas: D.lineas, chofer: D.chofer || '' }, corr);
    guardando = false; modo = 'ver'; montar();
    if (!corr) preguntar(`<p><b>✓ Entrega guardada</b></p><p class="ent-hint">${ESC(D.cliente)} · ${ESC(G.hora || '')}. ¿Imprimir ahora?</p>
      <button type="button" class="btn" data-ent-resp="2">Sí, con copia para el cliente</button>
      <button type="button" class="btn ghost" data-ent-resp="1">Sí, solo la de reparto</button>
      <button type="button" class="btn ghost" data-ent-resp="0">No, sin papel</button>`, v => { if (v !== '0') imprimir(+v); });
  } catch (e) {
    console.error('guardar entrega', e); guardando = false; pintar();
    const er = document.getElementById('ent-err');
    if (er) { er.hidden = false; er.textContent = 'No se pudo guardar. Revisa la conexión y vuelve a intentarlo. La firma sigue aquí.'; }
  }
}
function deshacer() {
  preguntar(`<p><b>¿Deshacer la entrega de ${ESC(D.cliente)}?</b></p><p class="ent-hint">Se quita la firma guardada y el cliente vuelve a «pendiente de entrega». Queda anotado quién lo deshizo.</p>
    <button type="button" class="btn ent-rojo" data-ent-resp="si">Sí, deshacer</button>
    <button type="button" class="btn ghost" data-ent-resp="no">Cancelar</button>`, async v => {
    if (v !== 'si') return;
    try { await O.deshacer(); cerrarEntrega(); }
    catch (e) { console.error('deshacer entrega', e); const h = document.getElementById('ent-hint'); if (h) h.textContent = 'No se pudo deshacer. Revisa la conexión.'; }
  });
}
let respuesta = null;
function preguntar(html, cb) {
  const el = document.getElementById('ent-hoja'); if (!el) return;
  const p = document.createElement('div'); p.className = 'ent-pide'; p.setAttribute('role', 'dialog');
  p.innerHTML = `<div>${html}</div>`; el.appendChild(p); respuesta = cb;
}

/* ---------- imprimir ---------- */
async function imprimir(copias) {
  const imp = document.getElementById('ent-imp'); if (!imp) return;
  const docs = fmt === 'a4'
    ? (copias === 2 ? [papelA4(), papelA4()] : [papelA4()])
    : (copias === 2 ? [papelTicket('Copia cliente'), papelTicket('Copia reparto')] : [papelTicket('Copia reparto')]);
  imp.innerHTML = docs.map((h, i) => `<div class="${i < docs.length - 1 ? 'ent-salto' : ''}">${h}</div>`).join('');
  // Tamaño de página: A4 normal; el ticket a 58 mm de ancho y tan largo como el papel que ocupa.
  let pg = document.getElementById('ent-page'); if (!pg) { pg = document.createElement('style'); pg.id = 'ent-page'; document.head.appendChild(pg); }
  if (fmt === 'a4') pg.textContent = '@page{size:A4;margin:12mm}';
  else {
    imp.style.cssText = 'display:block;position:absolute;left:-9999px;top:0';
    const alto = Math.max(...[...imp.querySelectorAll('.ent-tk')].map(t => t.getBoundingClientRect().height)) * 25.4 / 96;
    imp.style.cssText = '';
    pg.textContent = `@page{size:58mm ${Math.ceil(alto + 4)}mm;margin:0}`;
  }
  document.body.classList.add('ent-imprimir');
  await listoParaImprimir();
  if (document.getElementById('ent-hoja')) print();
}
const pedirCopias = () => preguntar(`<p><b>¿Imprimir también copia para el cliente?</b></p><p class="ent-hint">Siempre sale una copia para reparto.</p>
  <button type="button" class="btn" data-ent-resp="2">Sí, 2 copias (cliente y reparto)</button>
  <button type="button" class="btn ghost" data-ent-resp="1">No, solo la de reparto</button>
  <button type="button" class="btn ghost" data-ent-resp="0">Cancelar</button>`, v => { if (v !== '0') imprimir(+v); });

/* ---------- eventos ---------- */
document.addEventListener('click', e => {
  if (!document.getElementById('ent-hoja')) return;
  const r = e.target.closest('[data-ent-resp]');
  if (r) { const cb = respuesta; respuesta = null; r.closest('.ent-pide').remove(); if (cb) cb(r.dataset.entResp); return; }
  if (e.target.closest('[data-ent-cerrar]')) { if (modo === 'corregir') { modo = 'ver'; firma = G.firma; obs = G.obs || ''; D.lineas = G.lineas || D.lineas; montar(); } else cerrarEntrega(); return; }
  const f = e.target.closest('[data-ent-fmt]');
  if (f) { fmt = f.dataset.entFmt; try { localStorage.setItem(CLAVE_FMT, fmt); } catch (x) { /* */ } pintar(); return; }
  if (e.target.closest('[data-ent-borrar]')) { const cv = document.getElementById('ent-cv'); if (cv && cv._borrar) cv._borrar(); return; }
  if (e.target.closest('[data-ent-confirmar]')) { confirmar(); return; }
  if (e.target.closest('[data-ent-corregir]')) { modo = 'corregir'; D.lineas = O.lineasAhora || D.lineas; D.chofer = O.choferAhora ?? D.chofer; montar(); return; }
  if (e.target.closest('[data-ent-deshacer]')) { deshacer(); return; }
  if (e.target.closest('[data-ent-imprimir]')) { pedirCopias(); return; }
});
document.addEventListener('input', e => { if (e.target.id === 'ent-obs') { obs = e.target.value.trim(); pintar(); } });
addEventListener('keydown', e => { if (e.key === 'Escape' && document.getElementById('ent-hoja') && !document.querySelector('.ent-pide')) cerrarEntrega(); });
