/**
 * «Notas de entrega» — guarda solas en Drive las notas de entrega firmadas (17/12/2026).
 * Maqueta aprobada: https://claude.ai/artifact/61LZuD2tg9zyeiMovGeQG2
 *
 * Cada 10 minutos mira las entregas firmadas (Firestore, dias/{fecha}/entregas), hace el PDF A4 y lo guarda en:
 *   Notas de entrega / 144 - Santo Zumo / 2026 / Diciembre / 144_Santo-Zumo_2026-12-17_Pedido-X34.pdf
 *  - Un solo archivo por entrega (cliente + día): si cambia algo, se actualiza ESE archivo.
 *  - Si aún no hay nº de iGes2, se guarda con el nº de Control de Existencias y se renombra cuando llegue.
 *  - No espera al albarán. Si oficina deshace la entrega, el PDF firmado no se borra: se llama «…_ANULADA.pdf».
 *  - Si falla, queda en «error» y se vuelve a intentar en la siguiente pasada.
 * Solo LEE las entregas y los números de iGes2. Lo único que escribe en Firestore es dias/{fecha}/notas/{nº cliente}:
 *   { estado: 'guardada'|'anulada'|'error', archivo, raiz, huella, conIges, igesTarde, error, intentos, ts }
 *   (sin nombres ni importes: esa parte de «dias» la puede leer cualquiera), y dias/{fecha}/notas/_pasada:
 *   { clientes, ts } = cuándo pasó por última vez y qué clientes guarda. Con eso, Resumen → «Notas en Drive» avisa a oficina.
 *
 * Es un script aparte: no tiene nada que ver con lector-albaranes.gs, gestor-pines.gs ni conexion-adz.gs.
 *
 * Instalación (una sola vez, con la cuenta de control):
 *   1. La carpeta «Notas de entrega» la crea clientes@vinasmedina.com y la comparte como EDITOR con la cuenta de control.
 *      (Para las primeras pruebas vale una carpeta cualquiera de la cuenta de control.)
 *   2. script.google.com → Proyecto nuevo → llamarlo «Notas de entrega». Pegar este archivo entero y guardar.
 *   3. A la izquierda, Servicios → «+» → Drive API → versión v3 → Añadir (el nombre tiene que quedar «Drive»).
 *   4. Configuración del proyecto (rueda) → Propiedades de script → Añadir:
 *        CARPETA_NOTAS_ID         = el enlace de la carpeta (o solo su ID)
 *        FIREBASE_SERVICE_ACCOUNT = la misma que tiene el script «Conexión ADZ» (nunca en el repo ni por chat)
 *   5. Ejecutar probarConexion → aceptar permisos → debe decir «Todo listo».
 *   6. Ejecutar probarSantoZumo → guarda la última entrega firmada del cliente 144 y escribe el enlace en el registro.
 *   7. Cuando la prueba esté bien, ejecutar activar (cada 10 minutos). Para pararlo: desactivar.
 * Mientras no exista la propiedad CLIENTES solo se guardan las notas del cliente 144 (Santo Zumo).
 *   CLIENTES = 144, 517  → solo esos.   CLIENTES = todos → todos los clientes.
 * No hace falta implementarlo como aplicación web.
 */

const FS_NOTAS = 'https://firestore.googleapis.com/v1/projects/control-existencias/databases/(default)/documents';
const ZONA_NOTAS = 'Atlantic/Canary'; // la de los chóferes, como en la app
const EMPRESA = 'Distribuciones Antonio Viña';
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const PAGO_NOTA = { efectivo: 'Efectivo', talon: 'Talón', datafono: 'Datáfono', transferencia: 'Transferencia', firma: 'Firma (a crédito)' };
const PLANTILLA = 1;        // subirlo si cambia el diseño y se quiere rehacer el PDF de los últimos días
const DIAS_REPASO = 10;     // una vez al día se repasan los últimos 10 días (correcciones o números que llegan tarde)
const MAX_MS = 4.5 * 60000; // Google corta a los 6 minutos: lo que no dé tiempo va en la siguiente pasada

/* ---------- para ejecutar a mano ---------- */
function probarConexion() {
  const c = Drive.Files.get(carpetaNotas_(), { fields: 'id,name,mimeType,capabilities(canAddChildren)', supportsAllDrives: true });
  if (c.mimeType !== 'application/vnd.google-apps.folder') throw new Error('CARPETA_NOTAS_ID no es una carpeta.');
  if (!c.capabilities || !c.capabilities.canAddChildren) throw new Error('La carpeta «' + c.name + '» está compartida solo para ver: tiene que ser como Editor.');
  const n = listarFs_('dias/' + hoyMas_(0) + '/entregas').length;
  console.log('Todo listo. Carpeta: «' + c.name + '». Entregas de hoy en la app: ' + n + '. Clientes: ' + (soloClientes_() || ['todos']).join(', '));
}
function probarSantoZumo() {
  for (let i = 0; i <= DIAS_REPASO; i++) {
    const fecha = hoyMas_(-i), e = listarFs_('dias/' + fecha + '/entregas').filter(x => x.id === '144' && x.d.estado !== 'deshecha')[0];
    if (!e) continue;
    const r = conCandado_(() => unaNota_(fecha, e.id, e.d, igesDe_(fecha)));
    if (r.estado === 'error') throw new Error(r.error);
    const f = Drive.Files.get(r.archivo, { fields: 'name,webViewLink', supportsAllDrives: true });
    console.log((r.igual ? 'Ya estaba guardada, sin cambios: ' : 'Guardada: ') + f.name + '\n' + f.webViewLink);
    return;
  }
  console.log('El cliente 144 (Santo Zumo) no tiene ninguna entrega firmada en la app en los últimos ' + DIAS_REPASO + ' días. Hay que confirmarla primero en «2 Clientes».');
}
function activar() {
  desactivar();
  ScriptApp.newTrigger('revisarNotas').timeBased().everyMinutes(10).create();
  console.log('Activado: revisa las entregas cada 10 minutos.');
}
function desactivar() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'revisarNotas').forEach(t => ScriptApp.deleteTrigger(t));
}

/* ---------- la pasada automática ---------- */
function revisarNotas() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // la pasada anterior no ha terminado
  try {
    const t0 = Date.now(), props = PropertiesService.getScriptProperties(), hoy = hoyMas_(0);
    const repaso = props.getProperty('ULTIMO_REPASO') !== hoy, solo = soloClientes_();
    let hechas = 0, errores = 0;
    for (let i = 0; i <= (repaso ? DIAS_REPASO : 1); i++) {
      const fecha = hoyMas_(-i);
      const ents = listarFs_('dias/' + fecha + '/entregas').filter(x => !solo || solo.indexOf(x.id) >= 0);
      const iges = ents.length ? igesDe_(fecha) : [];
      for (const x of ents) {
        if (Date.now() - t0 > MAX_MS) { console.warn('Sin tiempo: sigue en la próxima pasada.'); return; }
        const r = unaNota_(fecha, x.id, x.d, iges);
        if (r.estado === 'error') errores++; else if (!r.igual) hechas++;
      }
      if (i <= 1) { try { escribirDoc_('dias/' + fecha + '/notas/_pasada', { clientes: solo ? solo.join(',') : 'todos', ts: Date.now() }); } catch (e) { console.warn('_pasada: ' + e.message); } }
    }
    if (repaso) props.setProperty('ULTIMO_REPASO', hoy);
    console.log('Notas guardadas o actualizadas: ' + hechas + ' · con error: ' + errores);
  } finally { lock.releaseLock(); }
}
function conCandado_(f) {
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try { return f(); } finally { lock.releaseLock(); }
}

// Una entrega → su PDF. Nunca lanza: si algo falla lo apunta en «error» y la siguiente pasada lo reintenta.
function unaNota_(fecha, n, e, iges) {
  const ruta = 'dias/' + fecha + '/notas/' + n;
  let ya = null;
  try {
    ya = leerDoc_(ruta) || {};
    const anulada = e.estado === 'deshecha';
    if (anulada && !ya.archivo) return { estado: 'anulada', igual: true }; // se deshizo antes de guardarse: no hay nada que anular
    if (!anulada && !/^data:image\/(png|jpeg);base64,/.test(String(e.firma || ''))) throw new Error('La entrega no tiene firma.');
    const N = datosNota_(fecha, n, e, iges);
    // El nº de iGes2 llegó después de guardarla la primera vez: se dice al pie del PDF.
    if (ya.archivo && !ya.conIges && N.conIges) N.igesTarde = ahora_(); else N.igesTarde = ya.igesTarde || '';
    const h = huella_(anulada ? ['anulada', ya.archivo] : [PLANTILLA, N, e.firma]);
    // Si se cambió CARPETA_NOTAS_ID, la nota se guarda en la carpeta nueva (la de la carpeta anterior no se toca).
    const raiz = carpetaNotas_(), otra = !anulada && ya.raiz !== raiz;
    if (ya.archivo && !otra && ya.huella === h && ya.estado !== 'error') return { estado: ya.estado, archivo: ya.archivo, igual: true };

    const nombre = nombreNota_(N, anulada), marca = 'nota-entrega ' + fecha + ' ' + n;
    let id = otra ? '' : ya.archivo || '';
    if (id && !existe_(id)) id = '';
    if (anulada) {
      // Al deshacer, la app borra la firma: el PDF firmado se deja como está y solo cambia el nombre.
      if (!id) return { estado: 'anulada', igual: true };
      Drive.Files.update({ name: ponAnulada_(Drive.Files.get(id, { fields: 'name', supportsAllDrives: true }).name) }, id, null, { supportsAllDrives: true });
    } else {
      const pdf = Utilities.newBlob(htmlNota_(N, e.firma), 'text/html', 'nota.html').getAs('application/pdf').setName(nombre);
      const carpeta = carpetaMes_(N);
      if (!id) id = buscarMarca_(carpeta, marca); // por si se guardó pero no dio tiempo a apuntarlo: no se duplica
      if (id) Drive.Files.update({ name: nombre, description: marca }, id, pdf, { supportsAllDrives: true });
      else id = Drive.Files.create({ name: nombre, description: marca, parents: [carpeta] }, pdf, { fields: 'id', supportsAllDrives: true }).id;
    }
    const r = { estado: anulada ? 'anulada' : 'guardada', archivo: id, raiz: anulada ? ya.raiz || '' : raiz, huella: h, conIges: anulada ? !!ya.conIges : N.conIges, igesTarde: N.igesTarde, error: '', intentos: 0, ts: Date.now() };
    escribirDoc_(ruta, r);
    return r;
  } catch (err) {
    const msg = String(err && err.message || err).slice(0, 300);
    console.error('Nota ' + fecha + ' · cliente ' + n + ': ' + msg);
    const r = Object.assign({}, ya || {}, { estado: 'error', error: msg, intentos: ((ya && ya.intentos) || 0) + 1, ts: Date.now() });
    // Si ni siquiera se pudo leer lo que había, no se pisa (se perdería qué archivo era).
    if (ya) { try { escribirDoc_(ruta, r); } catch (x) { console.error('Tampoco se pudo apuntar el error: ' + x.message); } }
    return r;
  }
}

/* ---------- qué lleva la nota ---------- */
function datosNota_(fecha, n, e, iges) {
  const pedidos = (e.pedidos || []).map(String);
  const deIges = p => iges.filter(x => String(x.p) === p && x.pedido).map(x => String(x.pedido));
  const nums = pedidos.map(p => ({ p: p, iges: deIges(p) }));
  return {
    fecha: fecha, n: String(n), cliente: String(e.cliente || 'Cliente ' + n), pedidos: pedidos,
    iges: [].concat.apply([], nums.map(x => x.iges)), conIges: nums.length > 0 && nums.every(x => x.iges.length > 0), nums: nums,
    chofer: String(e.chofer || ''), entrego: String(e.nombre || ''), hora: String(e.hora || ''), obs: String(e.obs || ''),
    lineas: (e.lineas || []).map(l => ({ ref: String(l.ref || ''), desc: String(l.desc || ''), q: Number(l.q) || 0, pide: Number(l.pide) || 0, um: String(l.um || ''), kg: Number(l.kg) || 0 })),
    importe: Number(e.importe) || 0, pago: pagoNota_(e), facturas: facturasNota_(e),
    corregida: ((e.historial || []).filter(h => h.accion === 'corregida').pop() || {}).ts || 0,
  };
}
const euros_ = v => { const x = Number(String(v === undefined || v === null ? '' : v).replace(/\./g, '').replace(',', '.')); return isFinite(x) ? x : 0; };
const eur_ = x => { const p = Math.abs(x).toFixed(2).split('.'); return (x < 0 ? '-' : '') + p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + p[1] + ' €'; };
const formas_ = (pago, imp) => pago.map(k => (PAGO_NOTA[k] || k) + (pago.length > 1 && euros_((imp || {})[k]) > 0 ? ' ' + eur_(euros_(imp[k])) : '')).join(' + ');
// «Firma» = a crédito, pendiente de cobro. Efectivo, talón (confirmado el 17/12), datáfono y transferencia = pagado.
function pagoNota_(e) {
  const pago = e.pago || [];
  if (!pago.length) return { estado: 'Sin indicar', forma: 'Sin indicar' };
  const estado = pago.indexOf('firma') < 0 ? 'Pagado' : pago.length === 1 ? 'Pendiente de cobro' : 'Pagado en parte';
  const pend = estado === 'Pagado en parte' ? euros_((e.imp || {}).firma) : 0;
  return { estado: estado + (pend > 0 ? ' (pendiente ' + eur_(pend) + ')' : ''), forma: formas_(pago, e.imp) };
}
const facturasNota_ = e => (e.facturas || []).length > 1 ? e.facturas.map(f => ({ num: String(f.factura || ''), importe: Number(f.importe) || 0, forma: formas_(f.pago || [], f.imp) }))
  : e.factura ? [{ num: String(e.factura), importe: Number(e.importe) || 0, forma: '' }] : [];

// 144_Santo-Zumo_2026-12-17_Pedido-X34.pdf. Con varios pedidos: Pedido-X34-X35. El que aún no está en iGes2 va con su nº de Control.
const limpioN_ = (t, max) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
function nombreNota_(N, anulada) {
  const ped = N.nums.map(x => (x.iges.length ? x.iges : [x.p]).map(v => limpioN_(v, 20)).join('-')).join('-').slice(0, 80) || 'sin-numero';
  const s = [limpioN_(N.n, 20), limpioN_(N.cliente, 60), N.fecha, 'Pedido-' + ped].join('_') + '.pdf';
  return anulada ? ponAnulada_(s) : s;
}
const ponAnulada_ = s => /_ANULADA\.pdf$/i.test(s) ? s : s.replace(/\.pdf$/i, '') + '_ANULADA.pdf';

/* ---------- el PDF (A4) ---------- */
const escN_ = s => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num_N = n => String(+Number(n).toFixed(3)).replace('.', ',');
const fechaN_ = f => f.split('-').reverse().join('/');
// Igual que el papel de la app: en los EK mandan los kilos y las piezas van debajo.
const cantN_ = l => l.q === 0 ? 'No va' : l.um === 'EK' && l.kg > 0 ? l.kg.toFixed(3).replace('.', ',') + ' kg' : num_N(l.q) + ' ' + (l.um === 'EK' ? 'pz' : 'UD');
function notasN_(l) {
  const r = [];
  if (l.um === 'EK' && l.q > 0) r.push(num_N(l.q) + ' pz' + (l.kg > 0 ? '' : ' · sin pesar'));
  if (Math.abs(l.q - l.pide) > 0.0001) r.push('pidió ' + num_N(l.pide) + (l.q === 0 ? ', no se entrega' : ''));
  return r;
}
// Con tablas y estilos sencillos: es lo que entiende el conversor de Google de HTML a PDF.
function htmlNota_(N, firma) {
  const AZ = '#1d4e89', GR = '#55606b';
  const dato = (k, v, g) => '<div style="font-size:9pt;color:' + GR + '">' + k + '</div><div style="font-size:' + (g ? 14 : 11.5) + 'pt;font-weight:bold">' + escN_(v) + '</div>';
  const par = (a, b) => '<tr><td width="50%" style="padding:0 12px 10px 0;vertical-align:top">' + a + '</td><td width="50%" style="padding:0 0 10px 0;vertical-align:top">' + b + '</td></tr>';
  const c = 'padding:6px 5px;border-bottom:1px solid #ccd3da;vertical-align:top;text-align:left;';
  const ch = 'padding:6px 5px;border-bottom:2px solid ' + AZ + ';text-align:left;';
  const filas = N.lineas.map(l => '<tr style="page-break-inside:avoid"><td style="' + c + 'font-weight:bold">' + escN_(cantN_(l)) + '</td><td style="' + c + '">' + escN_(l.desc)
    + notasN_(l).map(x => '<div style="font-size:9pt;color:' + GR + '">(' + escN_(x) + ')</div>').join('') + '</td><td style="' + c + '">' + escN_(l.ref) + '</td></tr>').join('');
  const varias = N.facturas.length > 1;
  const facs = N.facturas.map(f => '<div>Factura ' + escN_(f.num) + (varias ? ' · ' + eur_(f.importe) + (f.forma ? ' · ' + escN_(f.forma) : '') : '') + '</div>').join('');
  const pie = [];
  if (N.igesTarde) pie.push('Nº de pedido de iGes2 añadido el ' + escN_(N.igesTarde) + ', después de la firma. El resto de la nota no ha cambiado por ello.');
  if (N.corregida) pie.push('Corregida por oficina el ' + Utilities.formatDate(new Date(N.corregida), ZONA_NOTAS, 'dd/MM/yyyy HH:mm') + '.');
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><style>@page{size:A4;margin:14mm}body{margin:0;font-family:Arial,Helvetica,sans-serif;font-size:11pt;line-height:1.35;color:#111820}table{width:100%;border-collapse:collapse}</style></head><body>'
    + '<table style="border-bottom:3px solid ' + AZ + ';margin-bottom:16px"><tr><td style="padding-bottom:10px"><div style="font-weight:bold;color:' + AZ + '">' + EMPRESA + '</div><div style="font-size:22pt;font-weight:bold">Nota de entrega</div></td>'
    + '<td style="padding-bottom:10px;text-align:right;vertical-align:bottom">' + dato('Fecha de entrega', fechaN_(N.fecha), 1) + '</td></tr></table>'
    + '<table style="margin-bottom:8px">' + par(dato('Cliente', N.n + ' · ' + N.cliente, 1), dato('Chófer', N.chofer || N.entrego || '—', 1) + (N.chofer && N.entrego && N.entrego !== N.chofer ? '<div style="font-size:9pt">Entregado por: ' + escN_(N.entrego) + '</div>' : ''))
    + par(dato('Pedido' + (N.pedidos.length > 1 ? 's' : '') + ' de Control de Existencias', N.pedidos.join(', ') || '—'), dato('Pedido' + (N.iges.length > 1 ? 's' : '') + ' de iGes2', N.iges.join(', ') + (N.conIges ? '' : (N.iges.length ? ' · falta alguno' : 'Pendiente')))) + '</table>'
    + '<table><thead><tr><th width="20%" style="' + ch + '">Cantidad</th><th width="56%" style="' + ch + '">Artículo</th><th width="24%" style="' + ch + '">Referencia</th></tr></thead><tbody>' + filas + '</tbody></table>'
    + '<div style="font-weight:bold;margin:12px 0">Líneas: ' + N.lineas.length + '</div>'
    + '<table style="background:#eef3f8;page-break-inside:avoid"><tr><td width="36%" style="padding:10px 12px;vertical-align:top">' + dato('Estado del pago', N.pago.estado) + '</td><td width="36%" style="padding:10px 12px;vertical-align:top">' + dato('Forma de pago', N.pago.forma) + '</td><td width="28%" style="padding:10px 12px;vertical-align:top">' + dato('Importe', N.importe > 0 ? eur_(N.importe) : '—') + '</td></tr></table>'
    + (facs ? '<div style="margin-top:8px">' + facs + '</div>' : '')
    + (N.obs ? '<div style="margin-top:10px"><b>Observaciones:</b> ' + escN_(N.obs).replace(/\n/g, '<br>') + '</div>' : '')
    + '<div style="page-break-inside:avoid;margin-top:16px"><div>Recibí conforme · ' + fechaN_(N.fecha) + ' ' + escN_(N.hora) + '</div><div style="width:280px;border-bottom:1px solid #111820;padding:6px 0"><img src="' + escN_(firma) + '" style="max-width:260px;max-height:90px"></div><div style="font-size:9pt;color:' + GR + '">Firma del cliente</div></div>'
    + (pie.length ? '<div style="margin-top:18px;border-top:1px solid #ccd3da;padding-top:6px;font-size:9pt;color:' + GR + '">' + pie.join('<br>') + '</div>' : '') + '</body></html>';
}

/* ---------- Drive ---------- */
function carpetaNotas_() {
  const v = String(PropertiesService.getScriptProperties().getProperty('CARPETA_NOTAS_ID') || '').trim();
  if (!v) throw new Error('Falta la propiedad CARPETA_NOTAS_ID (el enlace de la carpeta «Notas de entrega»).');
  const m = v.match(/\/folders\/([\w-]+)/); return m ? m[1] : v.replace(/[?#].*$/, '');
}
function soloClientes_() {
  const v = String(PropertiesService.getScriptProperties().getProperty('CLIENTES') || '144').trim();
  return /^todos$/i.test(v) ? null : v.split(/[,;\s]+/).filter(Boolean);
}
const comilla_ = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
function hijos_(padre, extra) {
  let out = [], pag;
  do {
    const r = Drive.Files.list({ q: "'" + padre + "' in parents and trashed = false and " + extra, fields: 'nextPageToken,files(id,name,description)', pageSize: 200, pageToken: pag, orderBy: 'createdTime', supportsAllDrives: true, includeItemsFromAllDrives: true });
    out = out.concat(r.files || []); pag = r.nextPageToken;
  } while (pag);
  return out;
}
const ES_CARPETA = "mimeType = 'application/vnd.google-apps.folder'";
const nuevaCarpeta_ = (padre, nombre) => Drive.Files.create({ name: nombre, mimeType: 'application/vnd.google-apps.folder', parents: [padre] }, null, { fields: 'id', supportsAllDrives: true }).id;
// La carpeta del cliente se busca por su número («144 - …»): si cambia el nombre, no se crea otra.
function carpetaMes_(N) {
  const raiz = carpetaNotas_(), pre = N.n + ' - ';
  const cli = hijos_(raiz, ES_CARPETA + " and name contains '" + comilla_(N.n) + "'").filter(f => f.name.indexOf(pre) === 0)[0];
  const sub = (padre, nombre) => { const f = hijos_(padre, ES_CARPETA + " and name = '" + comilla_(nombre) + "'")[0]; return f ? f.id : nuevaCarpeta_(padre, nombre); };
  const c = cli ? cli.id : nuevaCarpeta_(raiz, pre + N.cliente.replace(/[\\/]+/g, '-').trim());
  const f = N.fecha.split('-');
  return sub(sub(c, f[0]), MESES[Number(f[1]) - 1]);
}
function buscarMarca_(carpeta, marca) { const f = hijos_(carpeta, "mimeType = 'application/pdf'").filter(x => x.description === marca)[0]; return f ? f.id : ''; }
function existe_(id) {
  try { return !Drive.Files.get(id, { fields: 'trashed', supportsAllDrives: true }).trashed; }
  catch (e) { if (/not found|404|no se (ha )?encontr/i.test(e.message)) return false; throw e; }
}

/* ---------- fechas y huella ---------- */
// Días de calendario de Canarias, a mediodía para que el cambio de hora no salte ninguno.
function hoyMas_(d) { const p = Utilities.formatDate(new Date(), ZONA_NOTAS, 'yyyy-MM-dd').split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2] + d, 12)).toISOString().slice(0, 10); }
const ahora_ = () => Utilities.formatDate(new Date(), ZONA_NOTAS, 'dd/MM/yyyy HH:mm');
const huella_ = o => Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(o), Utilities.Charset.UTF_8));

/* ---------- Firestore (cuenta de servicio, como «Conexión ADZ») ---------- */
function valorN_(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(valorN_);
  if ('mapValue' in v) return camposN_(v.mapValue.fields);
  return null;
}
function camposN_(f) { const o = {}; Object.keys(f || {}).forEach(k => { o[k] = valorN_(f[k]); }); return o; }
function pedirFs_(ruta, op) {
  const r = UrlFetchApp.fetch(FS_NOTAS + '/' + ruta, Object.assign({ muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + tokenN_() } }, op || {}));
  if (r.getResponseCode() === 404) return null;
  if (r.getResponseCode() >= 300) throw new Error('Firestore ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}
function listarFs_(ruta) {
  const out = []; let pag = '';
  do {
    const r = pedirFs_(ruta + '?pageSize=100' + (pag ? '&pageToken=' + encodeURIComponent(pag) : '')) || {};
    (r.documents || []).forEach(x => out.push({ id: x.name.split('/').pop(), d: camposN_(x.fields) }));
    pag = r.nextPageToken || '';
  } while (pag);
  return out;
}
const igesDe_ = fecha => listarFs_('dias/' + fecha + '/iges').map(x => x.d).sort((a, b) => String(a.pedido) < String(b.pedido) ? -1 : 1);
function leerDoc_(ruta) { const r = pedirFs_(ruta); return r && r.fields ? camposN_(r.fields) : null; }
function escribirDoc_(ruta, o) {
  const f = {};
  Object.keys(o).forEach(k => { const v = o[k]; f[k] = typeof v === 'number' ? { integerValue: String(Math.round(v)) } : typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v === null || v === undefined ? '' : v) }; });
  if (!pedirFs_(ruta, { method: 'patch', contentType: 'application/json', payload: JSON.stringify({ fields: f }) })) throw new Error('Firestore no guardó ' + ruta);
}
function tokenN_() {
  const cache = CacheService.getScriptCache(), g = cache.get('token_fb'); if (g) return g;
  const txt = PropertiesService.getScriptProperties().getProperty('FIREBASE_SERVICE_ACCOUNT');
  if (!txt) throw new Error('Falta la propiedad FIREBASE_SERVICE_ACCOUNT del script.');
  const sa = JSON.parse(txt), ahora = Math.floor(Date.now() / 1000);
  const b64 = o => Utilities.base64EncodeWebSafe(typeof o === 'string' ? o : JSON.stringify(o)).replace(/=+$/, '');
  const cab = b64({ alg: 'RS256', typ: 'JWT' }), dat = b64({ iss: sa.client_email, aud: 'https://oauth2.googleapis.com/token', iat: ahora, exp: ahora + 3600, scope: 'https://www.googleapis.com/auth/datastore' });
  const firma = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(cab + '.' + dat, sa.private_key)).replace(/=+$/, '');
  const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', muteHttpExceptions: true, payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: cab + '.' + dat + '.' + firma } });
  if (r.getResponseCode() !== 200) throw new Error('No se pudo entrar con la cuenta de servicio: ' + r.getContentText().slice(0, 200));
  const t = JSON.parse(r.getContentText()).access_token;
  cache.put('token_fb', t, 3000);
  return t;
}
