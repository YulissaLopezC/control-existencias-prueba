/**
 * Conexión ADZ · Fase 1 (solo lectura) — Control de existencias (Distribuciones Antonio Viña)
 *
 * Prueba la conexión con la API de iGes2 (Sincronización de Datos) y saca, SIN CREAR NI CAMBIAR NADA
 * en ADZ, los datos que hacen falta para preparar el «Pedido Compra» (PC):
 *   - qué IDTipoDocumento y qué serie usan los documentos de compra que ya existen,
 *   - proveedores, productos, almacenes y series.
 * El resultado queda en una hoja de cálculo nueva en tu Drive: «Conexión ADZ · Fase 1 · <fecha>».
 *
 * Es un script aparte: no tiene nada que ver con lector-albaranes.gs, gestor-pines.gs ni la app.
 * Este script SOLO hace peticiones GET (leer). No hay ningún POST, PUT ni DELETE.
 *
 * Instalación (una sola vez):
 *   1. script.google.com → Proyecto nuevo → llamarlo «Conexión ADZ».
 *   2. Borrar lo que haya en Código.gs, pegar este archivo entero y guardar.
 *   3. Configuración del proyecto (rueda) → Propiedades de script → Añadir:
 *        ADZ_URL   = https://vinasmedina.iges.app
 *        ADZ_TOKEN = el token que dio ADZ (solo aquí: nunca en el repo ni por chat).
 *   4. Elegir la función probarConexion → Ejecutar → aceptar permisos.
 *      En el registro debe salir «Conexión OK con ADZ».
 *   5. Elegir la función explorar → Ejecutar. Tarda 1–3 minutos.
 *      Al terminar, el registro muestra el enlace de la hoja de cálculo con los resultados.
 * No hace falta implementarlo como aplicación web.
 */

const MAX_PAGINAS = 60;   // 60 × 100 = hasta 6.000 filas por tabla
const POR_PAGINA = 100;   // máximo que permite la API

/** Paso 4: comprobar que la URL y el token funcionan. */
function probarConexion() {
  const r = leer_('/iges2api/status');
  console.log('ADZ responde: ' + JSON.stringify(r));
  // /status responde aunque el token esté mal: la prueba de verdad es leer algo con el token.
  const a = leer_('/iges2api/api/Almacenes', { limit: 1 });
  console.log('Conexión OK con ADZ: el token funciona (' + ((a.data || []).length) + ' almacén leído de prueba).');
}

/** Paso 5: leerlo todo y dejarlo en una hoja de cálculo. */
function explorar() {
  const hoy = Utilities.formatDate(new Date(), 'Atlantic/Canary', 'dd-MM-yyyy HH:mm');
  const libro = SpreadsheetApp.create('Conexión ADZ · Fase 1 · ' + hoy);
  const resumen = [['Qué', 'Resultado']];
  resumen.push(['Estado de la conexión', JSON.stringify(leer_('/iges2api/status'))]);

  // 1. Documentos de compra existentes, agrupados por tipo de documento y serie.
  const compras = leerTabla_('Compras', {
    fields: 'ID,IDTipoDocumento,TipoMovimiento,IDSerie,CodigoSerie,Numero,Documento,FechaHora,IDClienteProveedor,CodigoClienteProveedor,IDAlmacen',
    order: 'FechaHora DESC',
  }, 10);
  const grupos = {};
  compras.forEach(c => {
    const k = c.IDTipoDocumento + ' | ' + (c.IDSerie || '') + ' | ' + (c.CodigoSerie || '');
    const g = grupos[k] || (grupos[k] = { IDTipoDocumento: c.IDTipoDocumento, IDSerie: c.IDSerie, CodigoSerie: c.CodigoSerie, cuantos: 0, ejemplos: [], ultimo: '' });
    g.cuantos++;
    if (g.ejemplos.length < 4 && c.Documento) g.ejemplos.push(c.Documento);
    if (!g.ultimo) g.ultimo = c.FechaHora;
  });
  const filasTipos = [['IDTipoDocumento', 'IDSerie', 'CodigoSerie', 'Nº documentos (de los últimos leídos)', 'Ejemplos de «Documento»', 'Más reciente']];
  Object.keys(grupos).forEach(k => {
    const g = grupos[k];
    filasTipos.push([g.IDTipoDocumento, g.IDSerie, g.CodigoSerie, g.cuantos, g.ejemplos.join('  ·  '), g.ultimo]);
  });
  hoja_(libro, 'Tipos de documento (compras)', filasTipos);
  hoja_(libro, 'Compras (últimas)', aFilas_(compras));
  resumen.push(['Compras leídas (las más recientes)', compras.length]);
  resumen.push(['Tipos de documento + serie distintos', filasTipos.length - 1]);

  // 2. Un documento completo (con sus líneas) de cada tipo, para ver cómo vienen los productos.
  const lineas = [];
  Object.keys(grupos).forEach(k => {
    const g = grupos[k];
    const uno = leer_('/iges2api/api/Compras', { filters: 'IDTipoDocumento:eq:' + g.IDTipoDocumento, order: 'FechaHora DESC', limit: 1 });
    const doc = (uno.data || [])[0];
    if (!doc) return;
    (doc.Lineas || []).slice(0, 15).forEach(l => lineas.push(Object.assign({ _Documento: doc.Documento, _IDTipoDocumento: doc.IDTipoDocumento }, planos_(l))));
  });
  hoja_(libro, 'Líneas de ejemplo', aFilas_(lineas));

  // 3. Tablas de consulta.
  ['Proveedores', 'Almacenes', 'Series', 'Productos'].forEach(t => {
    try {
      const filas = leerTabla_(t, {}, MAX_PAGINAS);
      hoja_(libro, t, aFilas_(filas));
      resumen.push([t, filas.length + (filas.length >= MAX_PAGINAS * POR_PAGINA ? ' (hay más; solo se leyeron estas)' : '')]);
    } catch (e) {
      resumen.push([t, 'Error: ' + e.message]);
    }
  });

  const r = libro.getSheets()[0];
  r.setName('Resumen');
  r.getRange(1, 1, resumen.length, 2).setValues(resumen.map(f => f.map(v => String(v))));
  r.getRange(1, 1, 1, 2).setFontWeight('bold');
  r.autoResizeColumns(1, 2);
  console.log('Listo. Hoja de resultados: ' + libro.getUrl());
}

/**
 * Paso 6 (fase 2): TODOS los productos, solo con los campos que hacen falta para cruzarlos con la
 * lista diaria (más rápido que explorar). Deja una hoja nueva «Conexión ADZ · Productos · <fecha>».
 * Si tarda demasiado, se para a los 5 minutos y lo dice en el resumen.
 */
function explorarProductos() {
  const inicio = Date.now();
  const hoy = Utilities.formatDate(new Date(), 'Atlantic/Canary', 'dd-MM-yyyy HH:mm');
  const libro = SpreadsheetApp.create('Conexión ADZ · Productos · ' + hoy);
  const filas = [['ID', 'CodigoProducto', 'Titulo', 'IDProveedorHabitual', 'NoComprar', 'UnidadMedida', 'UnidadesEnvase']];
  let page = 1, completo = false;
  for (; page <= 500; page++) {
    if (Date.now() - inicio > 5 * 60 * 1000) break;
    const r = leer_('/iges2api/api/Productos', {
      fields: 'ID,CodigoProducto,Titulo,IDProveedorHabitual,NoComprar,UnidadMedida,UnidadesEnvase', page: page, limit: POR_PAGINA,
    });
    (r.data || []).forEach(x => filas.push([x.ID, x.CodigoProducto, x.Titulo, x.IDProveedorHabitual, x.NoComprar, x.UnidadMedida, x.UnidadesEnvase]));
    if (!r.pagination || !r.pagination.has_more) { completo = true; break; }
  }
  hoja_(libro, 'Productos', filas.map(f => f.map(v => (v === undefined || v === null) ? '' : v)));
  const res = libro.getSheets()[0];
  res.setName('Resumen');
  res.getRange(1, 1, 2, 2).setValues([['Productos leídos', String(filas.length - 1)], ['¿Completo?', completo ? 'Sí' : 'No (se paró por tiempo en la página ' + page + ')']]);
  console.log('Listo. ' + (filas.length - 1) + ' productos. Hoja: ' + libro.getUrl());
}

/* ---------- lectura (solo GET) ---------- */
function leerTabla_(tabla, params, maxPaginas) {
  const todo = [];
  for (let page = 1; page <= maxPaginas; page++) {
    const r = leer_('/iges2api/api/' + tabla, Object.assign({}, params, { page: page, limit: POR_PAGINA }));
    (r.data || []).forEach(x => todo.push(planos_(x)));
    if (!r.pagination || !r.pagination.has_more) break;
  }
  return todo;
}

function leer_(ruta, params) {
  const p = PropertiesService.getScriptProperties();
  const base = String(p.getProperty('ADZ_URL') || '').replace(/\/+$/, '');
  const token = p.getProperty('ADZ_TOKEN');
  if (!base || !token) throw new Error('Faltan las propiedades ADZ_URL y/o ADZ_TOKEN del script.');
  const qs = params ? '?' + Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&') : '';
  const r = UrlFetchApp.fetch(base + ruta + qs, {
    method: 'get', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  });
  const txt = r.getContentText();
  if (r.getResponseCode() !== 200) throw new Error('ADZ ' + r.getResponseCode() + ' en ' + ruta + ': ' + txt.slice(0, 300));
  try { return JSON.parse(txt); } catch (e) { return txt; } // /status responde texto («Ok»), no JSON
}

/* ---------- utilidades para la hoja ---------- */
// Solo los campos simples (texto, números, sí/no); las listas y objetos se resumen.
function planos_(o) {
  const r = {};
  Object.keys(o || {}).forEach(k => {
    const v = o[k];
    if (v === null || typeof v !== 'object') r[k] = v;
    else if (Array.isArray(v)) r[k] = '[' + v.length + ' elementos]';
    else r[k] = '{…}';
  });
  return r;
}
function aFilas_(objs) {
  if (!objs.length) return [['(sin datos)']];
  const cols = [];
  objs.forEach(o => Object.keys(o).forEach(k => { if (cols.indexOf(k) < 0) cols.push(k); }));
  return [cols].concat(objs.map(o => cols.map(c => (o[c] === undefined || o[c] === null) ? '' : o[c])));
}
function hoja_(libro, nombre, filas) {
  const h = libro.insertSheet(nombre.slice(0, 90));
  const ancho = Math.max.apply(null, filas.map(f => f.length));
  const datos = filas.map(f => { const x = f.slice(); while (x.length < ancho) x.push(''); return x; });
  h.getRange(1, 1, datos.length, ancho).setValues(datos);
  h.getRange(1, 1, 1, ancho).setFontWeight('bold');
  h.setFrozenRows(1);
}
