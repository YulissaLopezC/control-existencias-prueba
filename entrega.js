// Confirmación de entrega al cliente (EN PRUEBAS: solo usuarios «dev»).
// Desde «2 Clientes», cada cliente tiene «🧾 Confirmar entrega»: elige formato (A4 o ticket de 58 mm,
// sirve para rollos de 55 a 58 mm), observaciones opcionales, firma del cliente con el dedo e imprimir.
// No guarda nada en la base de datos: solo genera la hoja y abre el cuadro de impresión del sistema
// (ahí se elige la impresora térmica o «Guardar como PDF»).
// abrirEntrega(datos): datos = { empresa, cliente, n, pedidos[], fecha, chofer, lineas[{ref, desc, q, pide, um, kg}] }

const ESC = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fQ = n => Number.isInteger(n) ? String(n) : String(+n.toFixed(3)).replace('.', ',');
const fF = id => { if (!id) return ''; const [y, m, d] = id.split('-'); return d + '/' + m + '/' + y; };
const hora = () => new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const CLAVE_FMT = 'entregaFormato';

let D = null, fmt = 'tk', firma = null, obs = '';
try { fmt = localStorage.getItem(CLAVE_FMT) === 'a4' ? 'a4' : 'tk'; } catch (e) { /* sin almacenamiento: ticket */ }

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
.ent-tk .ln{display:grid;grid-template-columns:11mm minmax(0,1fr);gap:1mm;margin:1.2mm 0;break-inside:avoid}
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
#ent-hoja .ent-imp{display:none}`;
  document.head.appendChild(st);
}

/* ---------- papel ---------- */
const firmaHTML = () => firma ? `<img src="${firma}" alt="Firma del cliente">` : '<span class="ent-sinfirma">(sin firma)</span>';
function lineaQ(l) {
  if (l.q === 0) return 'No va';
  return fQ(l.q) + ' ' + (l.um === 'EK' ? 'pz' : 'UD');
}
function notaLinea(l) {
  const n = [];
  if (Math.abs(l.q - l.pide) > 0.0001) n.push(l.q === 0 ? `pidió ${fQ(l.pide)}, no se entrega` : `pidió ${fQ(l.pide)}`);
  if (l.um === 'EK' && l.kg > 0) n.push(l.kg.toFixed(3).replace('.', ',') + ' kg');
  return n;
}
function papelA4() {
  const filas = D.lineas.map(l => `<tr><td class="q">${ESC(lineaQ(l))}</td><td>${ESC(l.desc)}${notaLinea(l).map(x => `<br><small>(${ESC(x)})</small>`).join('')}</td><td>${ESC(l.ref)}</td></tr>`).join('');
  return `<div class="ent-a4"><div class="ent-emp">${ESC(D.empresa)}</div><h1>Confirmación de entrega</h1>
    <div>Cliente: <b>${ESC(D.cliente)}</b> (Cód. ${ESC(D.n)})</div>
    <div>Pedido${D.pedidos.length > 1 ? 's' : ''}: ${D.pedidos.map(ESC).join(', ')}</div>
    <div>Día de servicio: <b>${fF(D.fecha)}</b> · Chófer: ${ESC(D.chofer || '—')}</div>
    <table><thead><tr><th>Cant.</th><th>Artículo</th><th>Ref.</th></tr></thead><tbody>${filas}</tbody></table>
    <p style="margin:8px 0 0"><b>Líneas: ${D.lineas.length} · Bultos: ${fQ(bultos())}</b></p>
    ${obs ? `<p style="margin:8px 0 0"><b>Observaciones:</b> ${ESC(obs)}</p>` : ''}
    <p style="margin:12px 0 4px">Recibí conforme · ${fF(D.fecha)} ${hora()}</p><div class="ent-firma">${firmaHTML()}</div></div>`;
}
function papelTicket(copia) {
  const filas = D.lineas.map(l => `<div class="ln"><span class="b">${ESC(lineaQ(l))}</span><span>${ESC(l.desc)}${notaLinea(l).map(x => `<small>* ${ESC(x)}</small>`).join('')}<small>Ref. ${ESC(l.ref)}</small></span></div>`).join('');
  return `<div class="ent-tk">${copia ? `<div class="ent-copia">— ${ESC(copia)} —</div>` : ''}
    <div class="c b">${ESC(D.empresa.toUpperCase())}</div><div class="c">Albarán de entrega</div><hr>
    <div class="b">${ESC(D.cliente)}</div><div>Cód. ${ESC(D.n)} · Pedido${D.pedidos.length > 1 ? 's' : ''} ${D.pedidos.map(ESC).join(', ')}</div>
    <div>Servicio: ${fF(D.fecha)}</div><hr>
    ${filas}<hr>
    <div class="b">Líneas: ${D.lineas.length} · Bultos: ${fQ(bultos())}</div>
    <div>Chófer: ${ESC(D.chofer || '—')}</div><div>Entregado: ${fF(D.fecha)} ${hora()}</div>
    ${obs ? `<hr><div class="b">Observaciones:</div><div>${ESC(obs)}</div>` : ''}<hr>
    <div>Recibí conforme:</div><div class="ent-firma">${firmaHTML()}</div><div class="c" style="margin-top:2mm">Gracias</div></div>`;
}
const bultos = () => D.lineas.reduce((s, l) => s + (l.q || 0), 0);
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
  D = null; firma = null; obs = '';
}
export function abrirEntrega(datos) {
  cerrarEntrega(); css(); D = datos;
  const el = document.createElement('div');
  el.id = 'ent-hoja'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Confirmar entrega');
  el.innerHTML = `<div class="ent-barra"><b>🧾 Confirmar entrega · ${ESC(D.cliente)}</b><button type="button" class="ent-x" data-ent-cerrar aria-label="Cerrar">✕</button></div>
    <div class="ent-cuerpo">
      <span class="ent-l">Formato</span>
      <div class="ent-seg" role="group" aria-label="Formato">
        <button type="button" data-ent-fmt="a4">A4<small>PDF o impresora normal</small></button>
        <button type="button" data-ent-fmt="tk">Ticket 58 mm<small>papel de 55 a 58 mm</small></button>
      </div>
      <label class="ent-l" for="ent-obs">Observaciones <small style="font-weight:400">(opcional, salen en el papel)</small></label>
      <textarea id="ent-obs" maxlength="300" placeholder="Ej.: falta 1 burrata, se entrega mañana"></textarea>
      <div class="ent-prev" id="ent-prev"></div>
      <span class="ent-l">Firma aquí con el dedo</span>
      <div class="ent-pad"><canvas id="ent-cv"></canvas><span id="ent-cv-hint">Firma del cliente</span></div>
      <div class="ent-btns">
        <button type="button" class="btn ghost" data-ent-borrar>Borrar firma</button>
        <button type="button" class="btn" data-ent-imprimir>🖨️ Imprimir / Guardar PDF</button>
        <button type="button" class="btn ghost" data-ent-cerrar>Cerrar</button>
      </div>
      <p class="ent-hint" id="ent-hint"></p>
    </div>
    <div class="ent-imp" id="ent-imp"></div>`;
  document.body.appendChild(el); document.body.classList.add('ent-abierta', 'ent-imprimir');
  pintar(); prepararFirma();
}
function pintar() {
  const el = document.getElementById('ent-hoja'); if (!el) return;
  el.querySelectorAll('[data-ent-fmt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.entFmt === fmt)));
  el.querySelector('#ent-prev').innerHTML = papel();
  el.querySelector('#ent-hint').textContent = fmt === 'tk'
    ? 'Al imprimir se abre el cuadro del sistema: elige la impresora de tickets. Si no aparece, elige «Guardar como PDF» y compártelo a la app de la impresora.'
    : 'Al imprimir se abre el cuadro del sistema, donde eliges la impresora o «Guardar como PDF».';
}

/* ---------- firma con el dedo ---------- */
function prepararFirma() {
  const cv = document.getElementById('ent-cv'), ctx = cv.getContext('2d');
  let dib = false, hay = false;
  const medir = () => {
    const r = cv.getBoundingClientRect(); if (!r.width) return;
    const d = window.devicePixelRatio || 1; cv.width = r.width * d; cv.height = r.height * d;
    ctx.setTransform(d, 0, 0, d, 0, 0); ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#000';
    if (firma) { const im = new Image(); im.onload = () => ctx.drawImage(im, 0, 0, r.width, r.height); im.src = firma; hay = true; }
  };
  medir();
  const pt = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  cv.addEventListener('pointerdown', e => { e.preventDefault(); dib = true; try { cv.setPointerCapture(e.pointerId); } catch (x) { /* */ } const [x, y] = pt(e); ctx.beginPath(); ctx.moveTo(x, y); document.getElementById('ent-cv-hint').hidden = true; });
  cv.addEventListener('pointermove', e => { if (!dib) return; const [x, y] = pt(e); ctx.lineTo(x, y); ctx.stroke(); hay = true; });
  const fin = () => { if (!dib) return; dib = false; if (hay) { firma = recortar(cv); pintar(); } };
  cv.addEventListener('pointerup', fin); cv.addEventListener('pointercancel', fin);
  cv._borrar = () => { ctx.clearRect(0, 0, cv.width, cv.height); hay = false; firma = null; document.getElementById('ent-cv-hint').hidden = false; pintar(); };
}
// La firma se guarda recortada a lo dibujado, para que en el papel salga grande.
function recortar(cv) {
  const ctx = cv.getContext('2d'), { width: w, height: h } = cv, px = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (px[(y * w + x) * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 <= x0 || y1 <= y0) return cv.toDataURL('image/png');
  const m = 6, c = document.createElement('canvas'); x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
  c.width = Math.min(w, x1 + m) - x0; c.height = Math.min(h, y1 + m) - y0;
  c.getContext('2d').drawImage(cv, x0, y0, c.width, c.height, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

/* ---------- imprimir ---------- */
function preguntarCopias() {
  const el = document.getElementById('ent-hoja'); if (!el) return;
  const p = document.createElement('div'); p.className = 'ent-pide'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Copia para el cliente');
  p.innerHTML = `<div><p><b>¿Imprimir también copia para el cliente?</b></p><p class="ent-hint">Siempre sale una copia para reparto.</p>
    <button type="button" class="btn" data-ent-copias="2">Sí, 2 copias (cliente y reparto)</button>
    <button type="button" class="btn ghost" data-ent-copias="1">No, solo la de reparto</button>
    <button type="button" class="btn ghost" data-ent-copias="0">Cancelar</button></div>`;
  el.appendChild(p);
}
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

/* ---------- eventos ---------- */
document.addEventListener('click', e => {
  if (!document.getElementById('ent-hoja')) return;
  if (e.target.closest('[data-ent-cerrar]')) { cerrarEntrega(); return; }
  const f = e.target.closest('[data-ent-fmt]');
  if (f) { fmt = f.dataset.entFmt; try { localStorage.setItem(CLAVE_FMT, fmt); } catch (x) { /* */ } pintar(); return; }
  if (e.target.closest('[data-ent-borrar]')) { const cv = document.getElementById('ent-cv'); if (cv && cv._borrar) cv._borrar(); return; }
  if (e.target.closest('[data-ent-imprimir]')) { preguntarCopias(); return; }
  const c = e.target.closest('[data-ent-copias]');
  if (c) { const n = +c.dataset.entCopias; c.closest('.ent-pide').remove(); if (n) imprimir(n); }
});
document.addEventListener('input', e => { if (e.target.id === 'ent-obs') { obs = e.target.value.trim(); pintar(); } });
addEventListener('keydown', e => { if (e.key === 'Escape' && document.getElementById('ent-hoja') && !document.querySelector('.ent-pide')) cerrarEntrega(); });
