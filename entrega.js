// Confirmación de entrega al cliente (EN PRUEBAS: solo usuarios «dev»).
// Desde «2 Clientes», cada cliente tiene «🧾 Confirmar entrega»: formato (A4 o ticket de 58 mm, sirve para
// rollos de 55 a 58 mm), observaciones opcionales y firma del cliente con el dedo (obligatoria para confirmar).
// «✓ Confirmar entrega» guarda la entrega en la app (lo hace app.js con opciones.guardar). Desde el 03/12/2026 ya
// no se abre el cuadro de impresión: la app genera un PDF (A4 o ticket de 58 mm, con o sin copia para el cliente)
// y el chófer lo comparte (WhatsApp, app de la impresora, «Imprimir», Archivos…) o lo ve dentro de la app.
// El PDF se hace aquí mismo, sin librerías: el papel se dibuja en un canvas y va como imagen en el PDF.
// «Borrar firma» pregunta antes de borrar.
// Una entrega guardada se ve tal cual (firma incluida) y se puede volver a generar su PDF; solo oficina la corrige o deshace.
//
// abrirEntrega(datos, opciones)
//   datos    = { empresa, cliente, n, pedidos[], fecha, chofer, lineas[{ref, desc, q, pide, um, kg}] } (lo de ahora)
//   opciones = { puede, oficina, guardada, guardar(reg, esCorreccion) → Promise<guardada>, deshacer() → Promise }
//   guardada = { firma, obs, fmt, hora, lineas, chofer, nombre, pago[], imp{}, historial[] } o null
//   opciones también: yoNombre (quien confirma ahora), otro (nombre del chófer del cliente si no es quien confirma)
// Forma de pago (desde el 03/12/2026, obligatoria en las entregas nuevas): una o varias de PAGOS; con más de una,
// importe opcional de cada una (imp = { efectivo: '50,00', … }). Cualquier chófer puede confirmar cualquier cliente;
// queda guardado quién lo confirmó (nombre, uid).
// Desde el 09/12/2026 (para el cierre de caja): nº de factura e importe total OBLIGATORIOS en las entregas nuevas y al
// corregir (los escribe el chófer; cuando esté la conexión con ADZ saldrán solos). Con una forma de pago, su importe es
// el total; con varias, el importe de cada una es obligatorio y la suma tiene que dar el total. Nueva forma de pago
// «Transferencia» (no es efectivo). Datáfono y talón piden foto del justificante (opciones.subirFoto la sube a Drive).
//   guardada también: factura, importe (número), fotos { datafono: { id, nombre }, talon: {…} }
// Desde el 11/12/2026: VARIAS FACTURAS por entrega (un pedido puede tener varias facturas y cada una pagarse distinto).
// Se abre con una sola factura; «＋ Añadir factura» añade otra. Cada factura: nº, importe, forma de pago y, si es datáfono
// o talón, foto (o «usar la misma foto» de otra factura, si un solo pago cubre varias). «Firma» (a crédito) ya no se
// combina con otras formas. La firma del cliente sigue siendo una para toda la entrega.
//   guardada también: facturas [{ factura, importe, pago[], imp{}, fotos{} }]. Los campos de siempre (factura = nºs
//   separados por coma, importe = total, pago = todas las formas, imp = suma por forma, fotos = la primera de cada tipo)
//   se siguen guardando, para que todo lo que los lee siga funcionando. Las entregas antiguas = una sola factura.

const ESC = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fQ = n => Number.isInteger(n) ? String(n) : String(+n.toFixed(3)).replace('.', ',');
const fF = id => { if (!id) return ''; const [y, m, d] = id.split('-'); return d + '/' + m + '/' + y; };
const ahoraHM = () => new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const CLAVE_FMT = 'entregaFormato';

let D = null, O = {}, G = null, modo = 'nueva', fmt = 'tk', firma = null, obs = '', guardando = false;
// Facturas de la entrega. Cada una: { factura, total (texto), pago[], imp{}, fotos (ya en Drive), fotosN (nuevas
// { k: { blob, url } }), misma { k: índice de otra factura cuya foto se usa } }.
const nuevaF = () => ({ factura: '', total: '', pago: [], imp: {}, fotos: {}, fotosN: {}, misma: {} });
let facs = [nuevaF()];
const PAGOS = [['efectivo', '💶', 'Efectivo'], ['talon', '🧾', 'Talón'], ['datafono', '💳', 'Datáfono'], ['transferencia', '🏦', 'Transferencia'], ['firma', '✍️', 'Firma']];
const CON_FOTO = { datafono: 'Foto del justificante del datáfono', talon: 'Foto del talón' };
// Importe escrito a mano → número (acepta «122», «122,50», «1.234,56», «122.50», «122 €»); NaN si no vale.
export const aEuros = v => {
  let s = String(v ?? '').replace(/[€\s]/g, ''); if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if ((s.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
  const x = Number(s); return Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN;
};
export const fEur = x => Number.isFinite(x) ? x.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €' : '';
// Importe de cada forma de pago de una factura: con una sola forma, el total; con varias, lo escrito.
const impDe = (f, k) => f.pago.length === 1 ? aEuros(f.total) : aEuros(f.imp[k]);
const numF = f => String(f.factura).trim().toUpperCase();
const totalEntrega = () => Math.round(facs.reduce((a, f) => a + (aEuros(f.total) || 0), 0) * 100) / 100;
// ¿Tiene foto propia (nueva o ya guardada) del tipo k?
const fotoPropia = (f, k) => !!(f.fotosN[k] || f.fotos[k]);
// ¿Tiene foto del tipo k, propia o «la misma de» otra factura que la tenga?
const tieneFoto = (f, k) => fotoPropia(f, k) || (f.misma[k] != null && facs[f.misma[k]] && facs[f.misma[k]].pago.includes(k) && fotoPropia(facs[f.misma[k]], k));
function faltanFac(f, i) {
  const t = aEuros(f.total), m = [];
  if (!numF(f)) m.push('Escribe el nº de factura.');
  else if (facs.some((x, j) => j !== i && numF(x) === numF(f))) m.push(`El nº ${numF(f)} está repetido.`);
  if (!(t > 0)) m.push('Escribe el importe de la factura.');
  if (!f.pago.length) m.push('Elige la forma de pago.');
  if (f.pago.length > 1 && t > 0) {
    if (f.pago.some(k => !(aEuros(f.imp[k]) > 0))) m.push('Pon el importe de cada forma de pago.');
    else { const s = f.pago.reduce((a, k) => a + aEuros(f.imp[k]), 0); if (Math.abs(s - t) > 0.004) m.push(`Las formas de pago suman ${fEur(s)} y la factura es de ${fEur(t)}.`); }
  }
  f.pago.filter(k => CON_FOTO[k] && !tieneFoto(f, k)).forEach(k => m.push(`Falta la ${CON_FOTO[k].toLowerCase()}.`));
  return m;
}
function faltan() {
  const m = [];
  facs.forEach((f, i) => faltanFac(f, i).forEach(x => m.push(facs.length > 1 ? `Factura ${i + 1}: ${x}` : x)));
  if (!firma) m.push('La firma del cliente es obligatoria para confirmar.');
  return m;
}
const LADO_MAX = 1600, CALIDAD = 0.72;
export async function comprimir(file) {
  let img;
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) { img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = URL.createObjectURL(file); }); }
  const k = Math.min(1, LADO_MAX / Math.max(img.width, img.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return await new Promise((ok, ko) => cv.toBlob(b => b ? ok(b) : ko(new Error('toBlob')), 'image/jpeg', CALIDAD));
}
const nomPago = k => (PAGOS.find(p => p[0] === k) || [, , k])[2];
const fImp = v => { const x = Number(String(v || '').trim().replace(/\./g, '').replace(',', '.')); return Number.isFinite(x) && x > 0 ? x.toFixed(2).replace('.', ',') + ' €' : ''; };
export const textoPago = (ps, im) => (ps || []).map(k => nomPago(k) + ((ps || []).length > 1 && im && fImp(im[k]) ? ' ' + fImp(im[k]) : '')).join(' + ');
// Texto de factura e importe para el papel y la pantalla («Factura H5956 · 122,00 €»).
const textoFactura = f => [numF(f) && 'Factura ' + numF(f), aEuros(f.total) > 0 && fEur(aEuros(f.total))].filter(Boolean).join(' · ');
// Líneas del cobro para el papel y la pantalla. Con una factura, igual que siempre (factura e importe; forma de pago).
// Con varias, una línea por factura con su forma de pago y al final el total.
function lineasCobro() {
  if (facs.length === 1) { const f = facs[0]; return [textoFactura(f), f.pago.length ? 'Forma de pago: ' + textoPago(f.pago, impPapel(f)) : ''].filter(Boolean); }
  const ls = facs.map(f => [textoFactura(f), f.pago.length ? textoPago(f.pago, impPapel(f)) : ''].filter(Boolean).join(' · ')).filter(Boolean);
  return ls.length ? [...ls, `Total: ${fEur(totalEntrega())} (${facs.length} facturas)`] : [];
}
const quienEntrega = () => modo === 'ver' ? (G && G.nombre) || '' : O.yoNombre || '';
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
#ent-hoja .ent-imp{display:none}
#ent-hoja .ent-pdf{display:flex;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--surface-2)}
#ent-hoja .ent-pdf>span:first-child{font-size:1.8rem}
#ent-hoja .ent-pdf b{display:block;word-break:break-all;font-size:.9rem}#ent-hoja .ent-pdf small{color:var(--muted,#5d6b78)}
#ent-hoja .ent-pago{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px} /* 3 columnas siempre, como en el celular: así «Transferencia» cabe (11/12/2026) */
#ent-hoja .ent-fac{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}
#ent-hoja .ent-fac label{display:grid;gap:4px;font-size:.85rem;font-weight:600;color:var(--muted,#5d6b78)}
#ent-hoja .ent-fotos{display:grid;gap:8px;margin-top:8px}
#ent-hoja .ent-fotos:empty{display:none}
#ent-hoja .ent-foto{display:flex;align-items:center;gap:10px;padding:8px;border:1.5px dashed var(--line);border-radius:10px;background:var(--surface)}
#ent-hoja .ent-foto.ok{border-style:solid;border-color:var(--ok,#1e7b4f)}
#ent-hoja .ent-foto img{width:54px;height:54px;object-fit:cover;border-radius:6px;flex:none}
#ent-hoja .ent-foto span{flex:1;font-size:.9rem;font-weight:600}
#ent-hoja .ent-foto input{display:none}
#ent-hoja .ent-suma{margin:6px 0 0;font-size:.85rem;font-weight:600}
#ent-hoja .ent-verfoto{border:0;background:none;color:inherit;font:inherit;font-weight:700;text-decoration:underline;padding:4px 2px;cursor:pointer}
#ent-hoja .ent-suma.ok{color:var(--ok,#1e7b4f)} #ent-hoja .ent-suma.no{color:var(--bad,#b3261e)}
#ent-hoja .ent-pago button{min-height:58px;border:1.5px solid var(--line);border-radius:10px;background:var(--surface);color:var(--fg);font:inherit;font-weight:700;display:grid;place-items:center;line-height:1.1;cursor:pointer;padding:4px 2px}
#ent-hoja .ent-pago button span{font-size:1.25rem}
#ent-hoja .ent-pago button[aria-pressed="true"]{border-color:var(--accent,#1d4e89);background:var(--accent,#1d4e89);color:#fff}
@media (max-width:420px){#ent-hoja .ent-pago{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (max-width:400px){#ent-hoja .ent-pago button{font-size:.8rem}}
#ent-hoja .ent-imps{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;margin-top:8px}
#ent-hoja .ent-imps:empty{display:none}
#ent-hoja .ent-imps label{display:grid;gap:4px;font-size:.85rem;font-weight:600;color:var(--muted,#5d6b78)}
#ent-hoja .ent-imp-in{width:100%;min-height:44px;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--fg);font:inherit;font-size:16px}
#ent-hoja .ent-aviso{margin-top:6px;padding:10px 12px;border-radius:10px;background:var(--warn-bg,#fff1d9);color:var(--fg);border:1.5px solid var(--warn,#a35f00)}
#ent-hoja .btn.ent-rojo-lleno{background:var(--bad);border-color:var(--bad);color:#fff}
#ent-hoja .ent-facc{border:1px solid var(--line);border-radius:12px;background:var(--surface);padding:10px 12px;margin-top:10px}
#ent-hoja .ent-facc .ent-l{margin:10px 0 6px}
#ent-hoja .ent-facc-h{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
#ent-hoja .ent-quitfac{border:0;background:none;color:var(--bad);font:inherit;font-weight:700;min-height:36px;padding:0 4px;cursor:pointer}
#ent-hoja .ent-misma{width:100%;min-height:44px;border:1px solid var(--line);border-radius:8px;background:var(--surface-2);color:var(--fg);font:inherit;font-size:16px;padding:0 8px}
#ent-hoja .ent-totfac{margin:8px 0 0;padding:10px 12px;border-radius:10px;border:2px solid var(--accent,#1d4e89);font-weight:700}`;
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
// Números de iGes2 de los pedidos del cliente: el albarán si ya existe; si no, el pedido.
function lineasIges() {
  const l = D.iges || [], alb = l.map(x => x.albaran).filter(Boolean), ped = l.filter(x => !x.albaran).map(x => x.pedido).filter(Boolean);
  return [alb.length && 'Albarán iGes2: ' + alb.join(', '), ped.length && 'Pedido iGes2: ' + ped.join(', ')].filter(Boolean);
}
const bultos = () => D.lineas.reduce((s, l) => s + (l.q || 0), 0);
function papelA4() {
  const filas = D.lineas.map(l => `<tr><td class="q">${ESC(lineaQ(l))}</td><td>${ESC(l.desc)}${notaLinea(l).map(x => `<br><small>(${ESC(x)})</small>`).join('')}</td><td>${ESC(l.ref)}</td></tr>`).join('');
  return `<div class="ent-a4"><div class="ent-emp">${ESC(D.empresa)}</div><h1>Confirmación de entrega</h1>
    <div>Cliente: <b>${ESC(D.cliente)}</b> (Cód. ${ESC(D.n)})</div>
    <div>Pedido${D.pedidos.length > 1 ? 's' : ''}: ${D.pedidos.map(ESC).join(', ')}</div>
    ${lineasIges().map(t => `<div><b>${ESC(t)}</b></div>`).join('')}
    <div>Día de servicio: <b>${fF(D.fecha)}</b> · Chófer: ${ESC(D.chofer || '—')}</div>
    <table><thead><tr><th>Cant.</th><th>Artículo</th><th>Ref.</th></tr></thead><tbody>${filas}</tbody></table>
    <p style="margin:8px 0 0"><b>Líneas: ${D.lineas.length} · Bultos: ${fQ(bultos())}</b></p>
    ${lineasCobro().map(t => `<p style="margin:8px 0 0"><b>${ESC(t)}</b></p>`).join('')}
    ${quienEntrega() && quienEntrega() !== D.chofer ? `<p style="margin:4px 0 0">Entregado por: ${ESC(quienEntrega())}</p>` : ''}
    ${obs ? `<p style="margin:8px 0 0"><b>Observaciones:</b> ${ESC(obs)}</p>` : ''}
    <p style="margin:12px 0 4px">Recibí conforme · ${fF(D.fecha)} ${horaPapel()}</p><div class="ent-firma">${firmaHTML()}</div></div>`;
}
function papelTicket(copia) {
  const filas = D.lineas.map(l => `<div class="ln"><span class="b">${ESC(lineaQ(l))}</span><span>${ESC(l.desc)}${notaLinea(l).map(x => `<small>* ${ESC(x)}</small>`).join('')}<small>Ref. ${ESC(l.ref)}</small></span></div>`).join('');
  return `<div class="ent-tk">${copia ? `<div class="ent-copia">— ${ESC(copia)} —</div>` : ''}
    <div class="c b">${ESC(D.empresa.toUpperCase())}</div><div class="c">Nota de entrega</div><hr>
    <div class="b">${ESC(D.cliente)}</div><div>Cód. ${ESC(D.n)} · Pedido${D.pedidos.length > 1 ? 's' : ''} ${D.pedidos.map(ESC).join(', ')}</div>
    ${lineasIges().map(t => `<div class="b">${ESC(t)}</div>`).join('')}
    <div>Servicio: ${fF(D.fecha)}</div><hr>
    ${filas}<hr>
    <div class="b">Líneas: ${D.lineas.length} · Bultos: ${fQ(bultos())}</div>
    <div>Chófer: ${ESC(D.chofer || '—')}</div><div>Entregado: ${fF(D.fecha)} ${horaPapel()}</div>
    ${quienEntrega() && quienEntrega() !== D.chofer ? `<div>Entregado por: ${ESC(quienEntrega())}</div>` : ''}
    ${lineasCobro().map(t => `<div class="b">${ESC(t)}</div>`).join('')}
    ${obs ? `<hr><div class="b">Observaciones:</div><div>${ESC(obs)}</div>` : ''}<hr>
    <div>Recibí conforme:</div><div class="ent-firma">${firmaHTML()}</div><div class="c" style="margin-top:2mm">Gracias</div></div>`;
}
const papel = () => fmt === 'a4' ? papelA4() : papelTicket('');
// Importes por forma de pago para el papel (con una sola forma no hace falta repetir el total).
function impPapel(f) { const o = {}; if (f.pago.length > 1) f.pago.forEach(k => { const x = aEuros(f.imp[k]); if (x > 0) o[k] = String(x).replace('.', ','); }); return o; }


/* ---------- pantalla ---------- */
export function cerrarEntrega() {
  const el = document.getElementById('ent-hoja'); if (el) el.remove();
  document.body.classList.remove('ent-abierta');
  if (pdf) { URL.revokeObjectURL(pdf.url); pdf.pags.forEach(u => URL.revokeObjectURL(u)); pdf = null; }
  D = null; O = {}; G = null; firma = null; obs = ''; guardando = false;
  soltarFotosN(); facs = [nuevaF()];
}
const soltarFotosN = () => facs.forEach(f => { Object.values(f.fotosN).forEach(x => URL.revokeObjectURL(x.url)); f.fotosN = {}; });
export function abrirEntrega(datos, opciones = {}) {
  cerrarEntrega(); css();
  O = opciones || {}; G = O.guardada || null;
  if (G) { modo = 'ver'; D = { ...datos, lineas: G.lineas || datos.lineas, chofer: G.chofer || datos.chofer }; cargarG(); }
  else { modo = 'nueva'; D = datos; }
  const el = document.createElement('div');
  el.id = 'ent-hoja'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Entrega');
  el.innerHTML = `<div class="ent-barra"><b id="ent-tit"></b><button type="button" class="ent-x" data-ent-cerrar aria-label="Cerrar">✕</button></div>
    <div class="ent-cuerpo" id="ent-cuerpo"></div>`;
  document.body.appendChild(el); document.body.classList.add('ent-abierta');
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
    // fotos de justificantes de todas las facturas (sin repetir la que se usa en varias)
    const vistas = new Set(), fts = [];
    facs.forEach(f => Object.entries(f.fotos).forEach(([k, x]) => { if (!x || !x.id || vistas.has(x.id)) return; vistas.add(x.id); fts.push({ k, x, num: numF(f) }); }));
    c.innerHTML = `<div class="ent-sello"><span>✓ Entregado ${ESC(G.hora || '')} · confirmado por ${ESC(G.nombre || '')}${lineasCobro().map(t => `<br>${ESC(t)}`).join('')}${fts.length ? `<br>${fts.map(({ k, x, num }) => `<button type="button" class="ent-verfoto" data-ent-fid="${ESC(x.id)}" data-ent-ftit="${ESC(nomPago(k) + ' · ' + (facs.length > 1 && num ? num + ' · ' : '') + D.cliente)}">📎 ${ESC(nomPago(k))}${facs.length > 1 && num ? ' ' + ESC(num) : ''}</button>`).join(' ')}` : ''}</span></div>
      ${h.length ? `<p class="ent-hist">${h.join('<br>')}</p>` : ''}
      ${selFormato()}
      <div class="ent-prev" id="ent-prev"></div>
      <div class="ent-btns">
        <button type="button" class="btn" data-ent-imprimir>📄 Generar PDF</button>
        ${O.oficina ? `<button type="button" class="btn ghost" data-ent-corregir>✏️ Corregir (oficina)</button>
        <button type="button" class="btn ent-rojo" data-ent-deshacer>↩ Deshacer confirmación (oficina)</button>`
        : '<p class="ent-hint">Si hay que corregirla o deshacerla, avisa a oficina.</p>'}
        <button type="button" class="btn ghost" data-ent-cerrar>Cerrar</button>
      </div>
      <p class="ent-hint" id="ent-hint"></p>`;
  } else {
    const confirma = O.puede || modo === 'corregir';
    c.innerHTML = `${selFormato()}
      ${O.otro && modo === 'nueva' ? `<div class="ent-aviso">Este cliente lo lleva <b>${ESC(O.otro)}</b>. Puedes confirmarlo tú: quedará guardado que lo confirmaste ${ESC(O.yoNombre || 'tú')}.</div>` : ''}
      ${confirma ? `<div id="ent-facs"></div>
      <button type="button" class="btn ghost" data-ent-addfac style="margin-top:8px">＋ Añadir factura</button>
      <p class="ent-hint">Nº, importe y forma de pago obligatorios (cuando la app esté conectada con ADZ, saldrán solos). Si el pedido tiene varias facturas, añade una por cada una. Si una factura se paga con más de una forma, tócalas y pon el importe de cada una. «Firma» (a crédito) no se combina con otras.</p>
      <p class="ent-totfac" id="ent-totfac" hidden></p>` : ''}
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
        <button type="button" class="btn ghost" data-ent-imprimir>📄 ${confirma ? 'Solo generar PDF (sin confirmar)' : 'Generar PDF'}</button>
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
    ? 'Se genera un PDF del ticket (58 mm). Desde «Compartir» lo mandas a la app de la impresora, por WhatsApp o a «Imprimir».'
    : 'Se genera un PDF en A4 para compartirlo o imprimirlo desde «Compartir».';
  // Tarjetas de las facturas: se vuelven a dibujar solo si cambia algo de su estructura (formas de pago, fotos,
  // número de facturas), nunca mientras se escribe en un campo (se perdería el cursor).
  const lf = el.querySelector('#ent-facs');
  if (lf) {
    const quiere = facs.map(f => [f.pago.join(','), Object.keys(f.fotosN).join(','), Object.keys(f.fotos).join(','), JSON.stringify(f.misma)].join(';')).join('|');
    if (lf.dataset.k !== quiere) { lf.dataset.k = quiere; lf.innerHTML = facs.map(tarjetaFac).join(''); }
    facs.forEach((f, i) => {
      const su = lf.querySelector(`#ent-suma-${i}`); if (!su) return;
      const t = aEuros(f.total), s = f.pago.length > 1 ? f.pago.reduce((a, k) => a + (aEuros(f.imp[k]) || 0), 0) : NaN;
      su.hidden = !(f.pago.length > 1 && t > 0);
      if (!su.hidden) { const ok = Math.abs(s - t) < 0.005; su.className = 'ent-suma ' + (ok ? 'ok' : 'no'); su.textContent = `Suman ${fEur(s)} de ${fEur(t)}${ok ? ' ✓' : ''}`; }
    });
  }
  const tf = el.querySelector('#ent-totfac');
  if (tf) { tf.hidden = facs.length < 2; if (!tf.hidden) tf.textContent = `Total de la entrega: ${fEur(totalEntrega())} · ${facs.length} facturas`; }
  const b = el.querySelector('[data-ent-confirmar]'), falta = faltan();
  if (b) { b.disabled = !!falta.length || guardando; b.textContent = guardando ? 'Guardando…' : '✓ ' + (modo === 'corregir' ? 'Guardar corrección' : 'Confirmar entrega'); }
  const h = el.querySelector('#ent-conf-h'); if (h) h.textContent = falta.join(' ');
}

// Una tarjeta por factura: nº, importe, forma de pago, importe de cada forma (si hay varias) y fotos.
function tarjetaFac(f, i) {
  const varias = facs.length > 1;
  const imps = f.pago.length > 1 ? `<div class="ent-imps">${f.pago.map(k => `<label><span>${ESC(nomPago(k))} (€)</span><input class="ent-imp-in" inputmode="decimal" maxlength="12" data-ent-imp="${k}" data-i="${i}" value="${ESC(f.imp[k] || '')}" placeholder="0,00"></label>`).join('')}</div>` : '';
  const fotosH = f.pago.filter(k => CON_FOTO[k]).map(k => {
    const n = f.fotosN[k], g = f.fotos[k], m = f.misma[k] != null && !n && !g ? f.misma[k] : null;
    // otras facturas con foto propia de ese tipo: se puede usar la misma (un solo pago para varias facturas)
    const otras = facs.map((x, j) => ({ x, j })).filter(({ x, j }) => j !== i && x.pago.includes(k) && fotoPropia(x, k));
    return `<label class="ent-foto${n || g || m != null ? ' ok' : ''}">${n ? `<img src="${n.url}" alt="">` : ''}<span>${n || g ? '✓ ' : m != null ? '✓ ' : '📷 '}${ESC(CON_FOTO[k])}${m != null ? ` (la misma de la factura ${m + 1})` : n || g ? '' : ' (obligatoria)'}</span><b style="color:var(--accent,#1d4e89)">${n || g ? 'Cambiar' : 'Hacer foto'}</b><input type="file" accept="image/*" capture="environment" data-ent-foto="${k}" data-i="${i}"></label>
      ${!n && !g && otras.length ? `<select class="ent-misma" data-ent-misma="${k}" data-i="${i}" aria-label="Usar la misma foto de otra factura"><option value="">…o usar la misma foto de otra factura</option>${otras.map(({ x, j }) => `<option value="${j}"${m === j ? ' selected' : ''}>Factura ${j + 1}${numF(x) ? ' · ' + ESC(numF(x)) : ''}</option>`).join('')}</select>` : ''}`;
  }).join('');
  return `<div class="ent-facc">
    <div class="ent-facc-h"><span class="ent-l" style="margin:0">${varias ? `Factura ${i + 1}` : 'Factura'}</span>${varias ? `<button type="button" class="ent-quitfac" data-ent-quitfac="${i}">Quitar</button>` : ''}</div>
    <div class="ent-fac"><label>Nº de factura<input class="ent-imp-in" data-ent-ff="factura" data-i="${i}" maxlength="30" autocapitalize="characters" placeholder="Ej.: H5956" value="${ESC(f.factura)}"></label>
      <label>Importe (€)<input class="ent-imp-in" data-ent-ff="total" data-i="${i}" inputmode="decimal" maxlength="12" placeholder="0,00" value="${ESC(f.total)}"></label></div>
    <span class="ent-l">Forma de pago</span>
    <div class="ent-pago" role="group" aria-label="Forma de pago${varias ? ' de la factura ' + (i + 1) : ''}">${PAGOS.map(([k, ic, t]) => `<button type="button" data-ent-pago="${k}" data-i="${i}" aria-pressed="${f.pago.includes(k)}"><span>${ic}</span>${t}</button>`).join('')}</div>
    ${imps}<p class="ent-suma" id="ent-suma-${i}" hidden></p>
    ${fotosH ? `<div class="ent-fotos">${fotosH}</div>` : ''}
  </div>`;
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
  if (faltan().length || guardando || typeof O.guardar !== 'function') return;
  const corr = modo === 'corregir', err = document.getElementById('ent-err');
  guardando = true; if (err) err.hidden = true; pintar();
  try {
    // Cada factura: importes por forma de pago, siempre como «12,50» (con una sola forma, el total).
    // Fotos: las nuevas se suben a Drive; las ya guardadas de formas que siguen elegidas se mantienen; las
    // «misma foto de otra factura» se resuelven al final, cuando ya están subidas las propias.
    const lista = [];
    for (const f of facs) {
      const impG = {}; f.pago.forEach(k => { impG[k] = impDe(f, k).toFixed(2).replace('.', ','); });
      const fotosG = {};
      for (const k of f.pago.filter(x => CON_FOTO[x])) {
        if (f.fotosN[k]) { if (typeof O.subirFoto !== 'function') throw new Error('No se pueden subir fotos.'); fotosG[k] = await O.subirFoto(f.fotosN[k].blob, nomPago(k), numF(f)); }
        else if (f.fotos[k]) fotosG[k] = f.fotos[k];
      }
      lista.push({ factura: numF(f), importe: aEuros(f.total), pago: [...f.pago], imp: impG, fotos: fotosG });
    }
    facs.forEach((f, i) => Object.entries(f.misma).forEach(([k, j]) => { if (f.pago.includes(k) && !lista[i].fotos[k] && lista[j] && lista[j].fotos[k]) lista[i].fotos[k] = lista[j].fotos[k]; }));
    // Campos de siempre (los leen el sello, Resumen, etc.): nºs juntos, total, todas las formas, suma por forma y
    // la primera foto de cada tipo. Con una sola factura quedan exactamente como antes.
    const sumaImp = {}, fotosT = {};
    lista.forEach(x => { x.pago.forEach(k => { sumaImp[k] = (sumaImp[k] || 0) + aEuros(x.imp[k]); }); Object.entries(x.fotos).forEach(([k, v]) => { if (!fotosT[k]) fotosT[k] = v; }); });
    const pagoT = PAGOS.map(p => p[0]).filter(k => k in sumaImp);
    const impT = {}; pagoT.forEach(k => { impT[k] = sumaImp[k].toFixed(2).replace('.', ','); });
    G = await O.guardar({ firma, obs, fmt: fmt === 'a4' ? 'A4' : 'Ticket', hora: corr && G ? G.hora : ahoraHM(), lineas: D.lineas, chofer: D.chofer || '', pago: pagoT, imp: impT,
      factura: lista.map(x => x.factura).join(', '), importe: totalEntrega(), fotos: fotosT, facturas: lista }, corr);
    soltarFotosN();
    guardando = false; modo = 'ver'; cargarG(); montar();
    if (!corr) preguntar(`<p><b>✓ Entrega guardada</b></p><p class="ent-hint">${ESC(D.cliente)} · ${ESC(G.hora || '')}. ¿Generar el PDF ahora? Siempre lleva la copia de reparto.</p>
      <button type="button" class="btn" data-ent-resp="2">Sí, con copia para el cliente</button>
      <button type="button" class="btn ghost" data-ent-resp="1">Sí, solo la de reparto</button>
      <button type="button" class="btn ghost" data-ent-resp="0">No, sin PDF</button>`, v => { if (v !== '0') generarPdf(+v); });
  } catch (e) {
    console.error('guardar entrega', e); guardando = false; pintar();
    const er = document.getElementById('ent-err');
    if (er) { er.hidden = false; er.textContent = (e && e.message && !/Failed to fetch|NetworkError|Load failed/i.test(e.message) ? e.message + ' ' : 'No se pudo guardar. Revisa la conexión y vuelve a intentarlo. ') + 'La firma sigue aquí.'; }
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

/* ---------- PDF ---------- */
// Se dibuja cada copia en un canvas (10 px por mm, más que los 203 ppp de una impresora térmica) y cada canvas
// va como una página JPEG del PDF. A4: páginas de 210 × 297 mm (si el pedido es largo, sigue en otra página).
// Ticket: 58 mm de ancho y tan largo como haga falta, una página por copia.
const PXMM = 10;
let pdf = null; // { blob, url, nombre, pags: [url de cada página] }
const cargarImg = src => new Promise(ok => { if (!src) { ok(null); return; } const im = new Image(); im.onload = () => ok(im); im.onerror = () => ok(null); im.src = src; });
function maqueta(anchoMm, altoPag, mg) {
  const med = document.createElement('canvas').getContext('2d');
  const L = { pags: [[]], y: mg.t, x: mg.l, w: anchoMm - mg.l - mg.r, anchoMm, altoPag, mg };
  const fuente = (pt, b) => `${b ? 'bold ' : ''}${(pt * 25.4 / 72) * PXMM}px Arial, Helvetica, sans-serif`;
  L.mm = pt => pt * 25.4 / 72;
  // Parte el texto en líneas que caben en «ancho» (mm); las palabras más largas que la línea se cortan.
  L.partir = (txt, pt, b, ancho) => {
    med.font = fuente(pt, b); const max = ancho * PXMM, out = [];
    String(txt ?? '').split('\n').forEach(par => {
      let lin = '';
      par.split(/\s+/).filter(Boolean).forEach(w => {
        while (med.measureText(w).width > max && w.length > 1) { let k = w.length - 1; while (k > 1 && med.measureText(w.slice(0, k)).width > max) k--; if (lin) { out.push(lin); lin = ''; } out.push(w.slice(0, k)); w = w.slice(k); }
        const t = lin ? lin + ' ' + w : w;
        if (med.measureText(t).width <= max) lin = t; else { if (lin) out.push(lin); lin = w; }
      });
      out.push(lin);
    });
    return out;
  };
  L.sitio = h => { if (altoPag && L.y + h > altoPag - mg.b && L.pags[L.pags.length - 1].length) { L.pags.push([]); L.y = mg.t; } };
  L.op = o => L.pags[L.pags.length - 1].push(o);
  // Bloque de texto (o varias columnas lado a lado): partes = [{ t, pt, b, color }], col = { x, w, al }.
  L.fila = cols => {
    const hechas = cols.map(c => { let h = 0; const ls = []; c.partes.forEach(p => { const lh = L.mm(p.pt) * (p.lh || 1.3); L.partir(p.t, p.pt, p.b, c.w).forEach(s => { ls.push({ s, p, dy: h }); h += lh; }); }); return { c, ls, h }; });
    const h = Math.max(...hechas.map(x => x.h));
    L.sitio(h);
    hechas.forEach(({ c, ls }) => ls.forEach(({ s, p, dy }) => L.op({ t: 'txt', s, x: L.x + (c.x || 0), w: c.w, y: L.y + dy, pt: p.pt, b: p.b, al: c.al || 'left', color: p.color || '#000', font: fuente(p.pt, p.b) })));
    L.y += h; return h;
  };
  L.texto = (t, pt = 9, b = false, al = 'left', color) => L.fila([{ w: L.w, al, partes: [{ t, pt, b, color }] }]);
  L.raya = (sep = 2, dash = true, color = '#000', grosor = 0.25) => { L.sitio(sep * 2); L.y += sep; L.op({ t: 'raya', y: L.y, x: L.x, w: L.w, dash, color, grosor }); L.y += sep; };
  L.hueco = mm => { L.y += mm; };
  L.img = (im, w, h, al = 'center', linea = true) => {
    L.sitio(h); const x = al === 'center' ? L.x + (L.w - w) / 2 : L.x;
    if (im) { const k = Math.min(w * 0.95 / im.width, h * 0.9 / im.height), iw = im.width * k, ih = im.height * k; L.op({ t: 'img', im, x: x + (w - iw) / 2, y: L.y + h - ih - 0.6, w: iw, h: ih }); }
    else L.op({ t: 'txt', s: '(sin firma)', x, w, y: L.y + h - 5, pt: 8, al: 'center', color: '#999', font: fuente(8) });
    if (linea) L.op({ t: 'raya', y: L.y + h, x, w, dash: false, color: '#000', grosor: 0.25 });
    L.y += h;
  };
  return L;
}
function aCanvas(L) {
  return L.pags.map(ops => {
    const altoMm = L.altoPag || (L.y + L.mg.b);
    const cv = document.createElement('canvas'); cv.width = Math.round(L.anchoMm * PXMM); cv.height = Math.round(altoMm * PXMM);
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.textBaseline = 'top';
    ops.forEach(o => {
      if (o.t === 'txt') { g.font = o.font; g.fillStyle = o.color; g.textAlign = o.al; g.fillText(o.s, (o.al === 'center' ? o.x + o.w / 2 : o.al === 'right' ? o.x + o.w : o.x) * PXMM, o.y * PXMM); }
      else if (o.t === 'raya') { g.strokeStyle = o.color; g.lineWidth = Math.max(1, o.grosor * PXMM); g.setLineDash(o.dash ? [PXMM * 0.8, PXMM * 0.6] : []); g.beginPath(); g.moveTo(o.x * PXMM, o.y * PXMM); g.lineTo((o.x + o.w) * PXMM, o.y * PXMM); g.stroke(); }
      else if (o.t === 'img') g.drawImage(o.im, o.x * PXMM, o.y * PXMM, o.w * PXMM, o.h * PXMM);
    });
    return { cv, wMm: L.anchoMm, hMm: altoMm };
  });
}
function ticketPdf(copia, im) {
  const L = maqueta(58, null, { t: 3, r: 4, b: 5, l: 4 }), P = 9, S = 7.5;
  if (copia) { L.texto(`— ${copia} —`, S, false, 'center'); L.hueco(1.5); }
  L.texto(D.empresa.toUpperCase(), P, true, 'center'); L.texto('Nota de entrega', P, false, 'center'); L.raya();
  L.texto(D.cliente, P, true); L.texto(`Cód. ${D.n} · Pedido${D.pedidos.length > 1 ? 's' : ''} ${D.pedidos.join(', ')}`, P); lineasIges().forEach(t => L.texto(t, P, true)); L.texto(`Servicio: ${fF(D.fecha)}`, P); L.raya();
  D.lineas.forEach(l => { L.hueco(1.2); L.fila([{ x: 0, w: 15, partes: [{ t: lineaQ(l), pt: P, b: true }] },
    { x: 16, w: L.w - 16, partes: [{ t: l.desc, pt: P }, ...notaLinea(l).map(x => ({ t: '* ' + x, pt: S })), { t: 'Ref. ' + l.ref, pt: S }] }]); });
  L.raya();
  L.texto(`Líneas: ${D.lineas.length} · Bultos: ${fQ(bultos())}`, P, true); L.texto(`Chófer: ${D.chofer || '—'}`, P); L.texto(`Entregado: ${fF(D.fecha)} ${horaPapel()}`, P);
  if (quienEntrega() && quienEntrega() !== D.chofer) L.texto(`Entregado por: ${quienEntrega()}`, P);
  lineasCobro().forEach(t => L.texto(t, P, true));
  if (obs) { L.raya(); L.texto('Observaciones:', P, true); L.texto(obs, P); }
  L.raya(); L.texto('Recibí conforme:', P); L.img(im, L.w, 18); L.hueco(2); L.texto('Gracias', P, false, 'center');
  return aCanvas(L);
}
function a4Pdf(copia, im) {
  const L = maqueta(210, 297, { t: 14, r: 14, b: 14, l: 14 }), P = 10.5, AZUL = '#1d4e89';
  if (copia) L.texto(copia, 8.5, false, 'right', '#555');
  L.texto(D.empresa, P, true, 'left', AZUL); L.raya(1, false, AZUL, 0.6); L.hueco(1);
  L.texto('Confirmación de entrega', 15, true); L.hueco(1.5);
  L.texto(`Cliente: ${D.cliente} (Cód. ${D.n})`, P); L.texto(`Pedido${D.pedidos.length > 1 ? 's' : ''}: ${D.pedidos.join(', ')}`, P); lineasIges().forEach(t => L.texto(t, P, true));
  L.texto(`Día de servicio: ${fF(D.fecha)} · Chófer: ${D.chofer || '—'}`, P); L.hueco(3);
  const cols = (a, b, c, bold) => [{ x: 0, w: 30, partes: [a] }, { x: 32, w: L.w - 32 - 34, partes: b }, { x: L.w - 32, w: 32, partes: [c] }];
  L.fila(cols({ t: 'Cant.', pt: P, b: true }, [{ t: 'Artículo', pt: P, b: true }], { t: 'Ref.', pt: P, b: true })); L.raya(1, false, '#999', 0.3);
  D.lineas.forEach(l => { L.fila(cols({ t: lineaQ(l), pt: P, b: true }, [{ t: l.desc, pt: P }, ...notaLinea(l).map(x => ({ t: `(${x})`, pt: 8.5 }))], { t: l.ref, pt: P })); L.raya(1, false, '#ccc', 0.3); });
  L.hueco(2); L.texto(`Líneas: ${D.lineas.length} · Bultos: ${fQ(bultos())}`, P, true);
  lineasCobro().forEach(t => { L.hueco(1); L.texto(t, P, true); });
  if (quienEntrega() && quienEntrega() !== D.chofer) L.texto(`Entregado por: ${quienEntrega()}`, P);
  if (obs) { L.hueco(2); L.texto('Observaciones: ' + obs, P); }
  L.hueco(4); L.texto(`Recibí conforme · ${fF(D.fecha)} ${horaPapel()}`, P); L.hueco(1);
  const x0 = L.x, w0 = L.w; L.w = w0 * 0.6; L.img(im, L.w, 19, 'left'); L.w = w0; L.x = x0;
  return aCanvas(L);
}
// PDF mínimo: cada página es una imagen JPEG a página completa.
async function armarPdf(pags) {
  const enc = new TextEncoder(), partes = [], offs = [];
  let len = 0;
  const add = x => { const b = typeof x === 'string' ? enc.encode(x) : x; partes.push(b); len += b.length; };
  const obj = (n, cuerpo) => { offs[n] = len; add(`${n} 0 obj\n`); cuerpo(); add('\nendobj\n'); };
  const jpgs = await Promise.all(pags.map(p => new Promise((ok, ko) => p.cv.toBlob(b => b ? ok(b) : ko(new Error('No se pudo dibujar el PDF.')), 'image/jpeg', 0.92)).then(b => b.arrayBuffer()).then(a => new Uint8Array(a))));
  const urls = await Promise.all(pags.map(p => new Promise(ok => p.cv.toBlob(b => ok(URL.createObjectURL(b)), 'image/jpeg', 0.85))));
  add('%PDF-1.4\n'); add(new Uint8Array([37, 226, 227, 207, 211, 10]));
  const N = pags.length;
  obj(1, () => add('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => add(`<< /Type /Pages /Kids [${pags.map((_, i) => `${3 + 3 * i} 0 R`).join(' ')}] /Count ${N} >>`));
  pags.forEach((p, i) => {
    const w = (p.wMm * 72 / 25.4).toFixed(2), h = (p.hMm * 72 / 25.4).toFixed(2), n = 3 + 3 * i, cs = `q ${w} 0 0 ${h} 0 0 cm /Im${i} Do Q`;
    obj(n, () => add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im${i} ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`));
    obj(n + 1, () => { add(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`); });
    obj(n + 2, () => { add(`<< /Type /XObject /Subtype /Image /Width ${p.cv.width} /Height ${p.cv.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpgs[i].length} >>\nstream\n`); add(jpgs[i]); add('\nendstream'); });
  });
  const xref = len, total = 3 + 3 * N;
  add(`xref\n0 ${total}\n0000000000 65535 f \n${offs.slice(1, total).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`);
  add(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return { blob: new Blob(partes, { type: 'application/pdf' }), pags: urls };
}
// Informe A4 de texto (lo usa el cierre de caja): dibujar(L) escribe con L.texto, L.fila, L.raya y L.hueco.
export async function pdfInforme(dibujar) { const L = maqueta(210, 297, { t: 14, r: 14, b: 14, l: 14 }); dibujar(L); return armarPdf(aCanvas(L)); }
const limpio = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
async function generarPdf(copias) {
  preguntar('<p><b>Generando PDF…</b></p><p class="ent-hint">Un momento.</p>', null);
  const nodo = document.querySelector('#ent-hoja .ent-pide:last-child');
  try {
    const im = await cargarImg(firma);
    const pags = fmt === 'a4' ? (copias === 2 ? [...a4Pdf('Copia cliente', im), ...a4Pdf('Copia reparto', im)] : a4Pdf('', im))
      : (copias === 2 ? [...ticketPdf('Copia cliente', im), ...ticketPdf('Copia reparto', im)] : ticketPdf('Copia reparto', im));
    const hecho = await armarPdf(pags);
    if (pdf) { URL.revokeObjectURL(pdf.url); pdf.pags.forEach(u => URL.revokeObjectURL(u)); }
    const nombre = `Entrega_${limpio(D.n)}_${limpio(D.cliente)}_${fF(D.fecha).replace(/\//g, '-')}.pdf`;
    pdf = { ...hecho, url: URL.createObjectURL(hecho.blob), nombre };
    if (nodo) nodo.remove();
    if (!document.getElementById('ent-hoja')) return;
    preguntar(`<p><b>✓ PDF listo</b></p>
      <div class="ent-pdf"><span>📄</span><span><b>${ESC(nombre)}</b><small>${fmt === 'a4' ? 'A4' : 'Ticket 58 mm'} · ${pags.length} página${pags.length === 1 ? '' : 's'}${copias === 2 ? ' (cliente y reparto)' : ' (reparto)'}</small></span></div>
      <button type="button" class="btn" data-ent-compartir>📤 Compartir o imprimir</button>
      <button type="button" class="btn ghost" data-ent-verpdf>👁 Ver el PDF</button>
      <button type="button" class="btn ghost" data-ent-resp="ok">Listo</button>`, null);
  } catch (e) {
    console.error('pdf entrega', e); if (nodo) nodo.remove();
    preguntar(`<p><b>No se pudo generar el PDF</b></p><p class="ent-hint">${ESC(e && e.message || 'Inténtalo de nuevo.')}</p><button type="button" class="btn ghost" data-ent-resp="ok">Cerrar</button>`, null);
  }
}
// Compartir: el cuadro «Compartir» del teléfono (WhatsApp, app de la impresora, Imprimir, Archivos…).
// Si el navegador no puede compartir archivos (p. ej. en el ordenador), se descarga.
function compartirPdf() {
  if (!pdf) return;
  const f = new File([pdf.blob], pdf.nombre, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [f] })) navigator.share({ files: [f], title: pdf.nombre }).catch(e => { if (e && e.name !== 'AbortError') descargarPdf(); });
  else descargarPdf();
}
function descargarPdf() { const a = document.createElement('a'); a.href = pdf.url; a.download = pdf.nombre; document.body.appendChild(a); a.click(); a.remove(); }
const pedirCopias = () => preguntar(`<p><b>¿Generar el PDF con copia para el cliente?</b></p><p class="ent-hint">Siempre lleva la copia de reparto.</p>
  <button type="button" class="btn" data-ent-resp="2">Sí, con copia para el cliente</button>
  <button type="button" class="btn ghost" data-ent-resp="1">No, solo la de reparto</button>
  <button type="button" class="btn ghost" data-ent-resp="0">Cancelar</button>`, v => { if (v !== '0') generarPdf(+v); });

/* ---------- eventos ---------- */
document.addEventListener('click', e => {
  if (!document.getElementById('ent-hoja')) return;
  const r = e.target.closest('[data-ent-resp]');
  if (r) { const cb = respuesta; respuesta = null; r.closest('.ent-pide').remove(); if (cb) cb(r.dataset.entResp); return; }
  if (e.target.closest('[data-ent-cerrar]')) { if (modo === 'corregir') { modo = 'ver'; soltarFotosN(); cargarG(); D.lineas = G.lineas || D.lineas; montar(); } else cerrarEntrega(); return; }
  const f = e.target.closest('[data-ent-fmt]');
  if (f) { fmt = f.dataset.entFmt; try { localStorage.setItem(CLAVE_FMT, fmt); } catch (x) { /* */ } pintar(); return; }
  if (e.target.closest('[data-ent-borrar]')) {
    if (!firma) return;
    preguntar(`<p><b>¿Seguro que quieres borrar la firma?</b></p><p class="ent-hint">El cliente tendrá que volver a firmar.</p>
      <button type="button" class="btn ent-rojo-lleno" data-ent-resp="si">Sí, borrar firma</button>
      <button type="button" class="btn ghost" data-ent-resp="no">No, dejarla</button>`, v => { if (v !== 'si') return; const cv = document.getElementById('ent-cv'); if (cv && cv._borrar) cv._borrar(); });
    return;
  }
  if (e.target.closest('[data-ent-compartir]')) { compartirPdf(); return; }
  if (e.target.closest('[data-ent-verpdf]')) { if (pdf) { const p = pdf; import('./visor.js?v=4').then(m => m.verPaginas(p.pags, p.nombre)); } return; }
  if (e.target.closest('[data-ent-confirmar]')) { confirmar(); return; }
  const vf = e.target.closest('.ent-verfoto');
  if (vf) { import('./visor.js?v=4').then(m => m.verFoto(vf.dataset.entFid, vf.dataset.entFtit)); return; }
  const pg = e.target.closest('[data-ent-pago]');
  if (pg) {
    const f = facs[+pg.dataset.i]; if (!f) return; const k = pg.dataset.entPago;
    // «Firma» (a crédito) va sola: elegirla quita las demás y elegir otra quita «Firma».
    if (f.pago.includes(k)) f.pago = f.pago.filter(x => x !== k);
    else if (k === 'firma') f.pago = ['firma'];
    else f.pago = PAGOS.map(p => p[0]).filter(x => x !== 'firma' && (x === k || f.pago.includes(x)));
    pintar(); return;
  }
  if (e.target.closest('[data-ent-addfac]')) { facs.push(nuevaF()); pintar(); const ins = document.querySelectorAll('#ent-facs [data-ent-ff="factura"]'); if (ins.length) ins[ins.length - 1].focus(); return; }
  const qf = e.target.closest('[data-ent-quitfac]');
  if (qf) {
    const i = +qf.dataset.entQuitfac, f = facs[i]; if (!f || facs.length < 2) return;
    const quitar = () => {
      Object.values(f.fotosN).forEach(x => URL.revokeObjectURL(x.url)); facs.splice(i, 1);
      // las que usaban «la misma foto» de la factura quitada se quedan sin foto; los índices posteriores bajan uno
      facs.forEach(x => Object.keys(x.misma).forEach(k => { const j = x.misma[k]; if (j === i) delete x.misma[k]; else if (j > i) x.misma[k] = j - 1; }));
      pintar();
    };
    if (!numF(f) && !f.total && !f.pago.length) { quitar(); return; }
    preguntar(`<p><b>¿Quitar la factura ${i + 1}${numF(f) ? ' (' + ESC(numF(f)) + ')' : ''}?</b></p>
      <button type="button" class="btn ent-rojo-lleno" data-ent-resp="si">Sí, quitar</button>
      <button type="button" class="btn ghost" data-ent-resp="no">No</button>`, v => { if (v === 'si') quitar(); });
    return;
  }
  if (e.target.closest('[data-ent-corregir]')) { modo = 'corregir'; D.lineas = O.lineasAhora || D.lineas; D.chofer = O.choferAhora ?? D.chofer; montar(); return; }
  if (e.target.closest('[data-ent-deshacer]')) { deshacer(); return; }
  if (e.target.closest('[data-ent-imprimir]')) { pedirCopias(); return; }
});
document.addEventListener('input', e => {
  if (e.target.id === 'ent-obs') { obs = e.target.value.trim(); pintar(); }
  else if (e.target.dataset && e.target.dataset.entImp) { const f = facs[+e.target.dataset.i]; if (f) { f.imp[e.target.dataset.entImp] = e.target.value; pintar(); } }
  else if (e.target.dataset && e.target.dataset.entFf) { const f = facs[+e.target.dataset.i]; if (f) { f[e.target.dataset.entFf] = e.target.value; pintar(); } }
});
document.addEventListener('change', async e => {
  const d = e.target.dataset || {};
  if (d.entMisma) { const f = facs[+d.i]; if (!f) return; if (e.target.value === '') delete f.misma[d.entMisma]; else f.misma[d.entMisma] = +e.target.value; pintar(); return; }
  const k = d.entFoto, f = facs[+d.i]; if (!k || !f || !e.target.files || !e.target.files[0]) return;
  try { const blob = await comprimir(e.target.files[0]); if (f.fotosN[k]) URL.revokeObjectURL(f.fotosN[k].url); f.fotosN[k] = { blob, url: URL.createObjectURL(blob) }; delete f.misma[k]; }
  catch (x) { console.error('foto', x); const h = document.getElementById('ent-conf-h'); if (h) h.textContent = 'No se pudo leer la foto. Inténtalo otra vez.'; }
  pintar();
});
// Al ver o corregir una entrega guardada se cargan sus datos (las de antes del 09/12 no tienen factura ni importe;
// las de antes del 11/12 no tienen «facturas»: son una sola factura con los campos de siempre).
const aTexto = x => Number.isFinite(x) ? String(x).replace('.', ',') : '';
function cargarG() {
  firma = G.firma || null; obs = G.obs || '';
  const lista = Array.isArray(G.facturas) && G.facturas.length ? G.facturas : [{ factura: G.factura, importe: G.importe, pago: G.pago, imp: G.imp, fotos: G.fotos }];
  soltarFotosN();
  facs = lista.map(x => { const pago = [...(x.pago || [])];
    return { factura: x.factura || '', total: aTexto(x.importe), pago, imp: pago.length === 1 ? {} : { ...(x.imp || {}) }, fotos: { ...(x.fotos || {}) }, fotosN: {}, misma: {} }; });
}
addEventListener('keydown', e => { if (e.key === 'Escape' && document.getElementById('ent-hoja') && !document.querySelector('.ent-pide')) cerrarEntrega(); });
