/**
 * Conexión ADZ — Control de existencias (Distribuciones Antonio Viña)
 *
 * Fase 1 (solo lectura): prueba la conexión con la API de iGes2 (Sincronización de Datos) y saca
 * los datos que hacen falta para preparar el «Pedido Compra» (PC):
 *   - qué IDTipoDocumento y qué serie usan los documentos de compra que ya existen,
 *   - proveedores, productos, almacenes y series.
 * El resultado queda en una hoja de cálculo nueva en tu Drive: «Conexión ADZ · Fase 1 · <fecha>».
 *
 * Fase 3–4 (10/12/2026): «Pedidos a ADZ» desde la app (Oficina). Ver la sección PEDIDOS A ADZ más abajo.
 * Mientras la propiedad ADZ_MODO no diga otra cosa, está en SIMULACIÓN: arma el pedido y lo guarda en
 * la app, pero NO lo manda a ADZ. El único POST a ADZ está en enviarAdz_ y solo se usa con
 * ADZ_MODO = pruebas o real. Nunca hay PUT ni DELETE.
 *
 * Pedidos de clientes (PV), 15/12/2026: explorarVentas (solo lectura) y ventas_ (simulación, o pedidos de prueba
 * con VENTAS_MODO = pruebas). enviarVenta_ es el único POST de ventas. explorarAlbaranes (17/12/2026): solo lectura.
 *
 * Es un script aparte: no tiene nada que ver con lector-albaranes.gs ni gestor-pines.gs.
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
 * Para la Fase 1 no hace falta implementarlo como aplicación web (para «Pedidos a ADZ» sí: ver más abajo).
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

/**
 * Pedidos de clientes (PV) · paso 1, SOLO LECTURA (15/12/2026). No crea ni cambia nada en iGes2 ni en la app.
 * Responde a lo que hace falta saber antes de programar los pedidos de clientes:
 *   1. ¿El token deja leer Ventas? (Si deja CREAR no se sabe hasta la prueba de creación.)
 *   2. ¿Qué tipos de documento, series y campos llevan los pedidos de venta que ya existen?
 *   3. ¿Los nº de cliente de la lista diaria son los mismos en iGes2?
 *   4. ¿Los pedidos de la última lista ya están en iGes2? (Si alguien los pasa, se duplicarían.)
 * Deja una hoja nueva en Drive, «Conexión iGes2 · Ventas · <fecha>», y un resumen sin nombres en el registro.
 * Los datos personales de los ejemplos (NIF, teléfono, dirección, correo, banco…) salen como «(oculto)».
 */
function explorarVentas() {
  const libro = SpreadsheetApp.create('Conexión iGes2 · Ventas · ' + Utilities.formatDate(new Date(), ZONA_ADZ, 'dd-MM-yyyy HH:mm'));
  const resumen = [['Qué', 'Resultado']];
  const apunta = (que, res) => { resumen.push([que, String(res)]); console.log(que + ': ' + res); };
  const intenta = (que, fn) => { try { return fn(); } catch (e) { apunta(que, 'Error: ' + e.message); return null; } };

  // 1 y 2. Ventas más recientes, agrupadas por tipo y serie.
  const ventas = intenta('Leer Ventas', () => leerTabla_('Ventas', {
    fields: 'ID,IDTipoDocumento,TipoMovimiento,IDSerie,CodigoSerie,Numero,Documento,FechaHora,IDClienteProveedor,CodigoClienteProveedor,IDAlmacen',
    order: 'FechaHora DESC',
  }, 20));
  if (ventas) {
    apunta('Leer Ventas', 'OK · ' + ventas.length + ' documentos, del ' + (ventas.length ? ventas[ventas.length - 1].FechaHora + ' al ' + ventas[0].FechaHora : '—'));
    const grupos = {};
    ventas.forEach(v => {
      const k = [v.IDTipoDocumento, v.IDSerie, v.CodigoSerie, v.IDAlmacen].join('|');
      const g = grupos[k] || (grupos[k] = [v.IDTipoDocumento, v.IDSerie, v.CodigoSerie, v.IDAlmacen, v.TipoMovimiento, 0, v.Documento, v.FechaHora].map(x => x === undefined || x === null ? '' : x));
      g[5]++;
    });
    const filas = Object.keys(grupos).map(k => grupos[k]).sort((a, b) => b[5] - a[5]);
    hoja_(libro, 'Tipos y series (ventas)', [['IDTipoDocumento', 'IDSerie', 'CodigoSerie', 'IDAlmacen', 'TipoMovimiento', 'Cuántos', 'Ejemplo', 'Más reciente']].concat(filas));
    filas.slice(0, 8).forEach(g => console.log('   · ' + g[0] + ' · serie ' + g[2] + ' (' + g[1] + ') · almacén ' + (g[3] === '' ? 'vacío' : g[3]) + ' · ' + g[5] + ' documentos'));
  }

  // 2. Hasta 3 pedidos de venta completos: todos sus campos y los de sus líneas.
  const pvs = intenta('Pedidos de venta de ejemplo', () => (leer_('/iges2api/api/Ventas', { filters: 'IDTipoDocumento:eq:PV', order: 'FechaHora DESC', limit: 3 }).data || []));
  if (pvs) {
    apunta('Pedidos de venta de ejemplo', pvs.length || 'ninguno (no hay documentos PV)');
    const campos = [['Documento', 'Parte', 'Campo', 'Valor']];
    const anota = (doc, parte, o) => { const p = planos_(o); Object.keys(p).forEach(k => campos.push([doc, parte, k, ocultar_(k, p[k])])); };
    pvs.forEach(d => {
      anota(d.Documento || '', 'Cabecera', d);
      (d.Lineas || []).slice(0, 3).forEach((l, i) => anota(d.Documento || '', 'Línea ' + (i + 1), l));
    });
    hoja_(libro, 'Campos de un PV', campos);
  }

  // 3 y 4. Última lista del día contra los clientes y las ventas de iGes2.
  const dia = intenta('Última lista del día', ultimoDia_);
  const clientes = intenta('Leer Clientes', () => leerTabla_('Clientes', {}, MAX_PAGINAS));
  if (clientes) apunta('Leer Clientes', clientes.length + ' clientes' + (clientes.length >= MAX_PAGINAS * POR_PAGINA ? ' (hay más; solo se leyeron estos)' : '')
    + ' · campos: ' + Object.keys(clientes[0] || {}).join(', '));
  if (dia) {
    apunta('Última lista del día', dia.fecha + ' · ' + dia.clientes.length + ' pedidos · unidades de medida: ' + dia.ums.join(', '));
    const porCodigo = {}, porId = {};
    (clientes || []).forEach(c => {
      const cod = [c.CodigoCliente, c.CodigoClienteProveedor, c.Codigo].find(x => x !== undefined && x !== null && x !== '');
      if (cod !== undefined) porCodigo[num_(cod)] = c;
      if (c.ID !== undefined && c.ID !== null) porId[num_(c.ID)] = c;
    });
    const delDia = {};
    (ventas || []).filter(v => String(v.FechaHora || '').slice(0, 10) === dia.fecha).forEach(v => {
      [v.CodigoClienteProveedor, v.IDClienteProveedor].forEach(k => {
        if (k === undefined || k === null || k === '') return;
        const l = delDia[num_(k)] || (delDia[num_(k)] = []), txt = v.IDTipoDocumento + ' ' + v.Documento;
        if (l.indexOf(txt) < 0) l.push(txt);
      });
    });
    let igual = 0, otroNombre = 0, falta = 0, conVenta = 0;
    const filas = [['Pedido (lista)', 'Nº cliente (lista)', 'Nombre (lista)', 'Nombre en iGes2', 'Encontrado por', '¿Coincide?', 'Ventas de ese cliente ese día en iGes2']];
    dia.clientes.forEach(c => {
      const k = num_(c.n), x = porCodigo[k] || porId[k], nombres = x ? nombresDe_(x) : [];
      const ok = nombres.some(n => parecidos_(n, c.nombre));
      const res = !x ? 'No existe' : ok ? 'Sí' : 'Revisar nombre';
      if (!x) falta++; else if (ok) igual++; else otroNombre++;
      const v = delDia[k] || []; if (v.length) conVenta++;
      filas.push([c.p, c.n, c.nombre, nombres.join(' / '), !x ? '' : porCodigo[k] ? 'código' : 'ID', res, v.join(', ')]);
    });
    hoja_(libro, 'Clientes de la lista', filas);
    if (clientes) apunta('Nº de cliente de la lista en iGes2', igual + ' coinciden · ' + otroNombre + ' con otro nombre (revisar) · ' + falta + ' no existen');
    if (ventas) {
      const desde = ventas.length ? String(ventas[ventas.length - 1].FechaHora).slice(0, 10) : '';
      apunta('Clientes de la lista que ya tienen venta ese día en iGes2', conVenta + ' de ' + dia.clientes.length
        + (desde && desde >= dia.fecha ? ' (OJO: no se llegó a leer ese día entero)' : ''));
    }
  }

  const r = libro.getSheets()[0];
  r.setName('Resumen');
  r.getRange(1, 1, resumen.length, 2).setValues(resumen);
  r.getRange(1, 1, 1, 2).setFontWeight('bold');
  console.log('Listo. No se ha creado nada en iGes2. Hoja: ' + libro.getUrl());
}

/**
 * Albaranes de venta (AV) · SOLO LECTURA (17/12/2026). No crea ni cambia nada en iGes2 ni en la app.
 * Responde a lo que hace falta saber antes de crear albaranes desde la app:
 *   1. ¿Qué campos lleva un AV y dónde guarda el pedido del que viene? (el A38 de prueba, almacén 10)
 *   2. ¿Cómo van los kilos? Líneas de ventas que ya llevan Peso: si el importe sale de Peso × Precio o de Unidades × Precio.
 *   3. ¿Cómo son en iGes2 los productos de la última lista que vienen en EK o CAJA?
 * Deja una hoja nueva en Drive, «Conexión iGes2 · Albaranes · <fecha>». Los datos personales salen como «(oculto)».
 */
function explorarAlbaranes() {
  const DOC = 'A38';
  const libro = SpreadsheetApp.create('Conexión iGes2 · Albaranes · ' + Utilities.formatDate(new Date(), ZONA_ADZ, 'dd-MM-yyyy HH:mm'));
  const resumen = [['Qué', 'Resultado']];
  const apunta = (que, res) => { resumen.push([que, String(res)]); console.log(que + ': ' + res); };
  const intenta = (que, fn) => { try { return fn(); } catch (e) { apunta(que, 'Error: ' + e.message); return null; } };

  // 1. El albarán de prueba, con todos sus campos (puede haber otro A38 de otro año: manda el más reciente).
  const av = intenta('Albarán ' + DOC, () => (leer_('/iges2api/api/Ventas', { filters: 'Documento:eq:' + DOC, order: 'FechaHora DESC', limit: 10 }).data || [])
    .filter(v => v.IDTipoDocumento === 'AV')[0] || null);
  if (av) {
    const campos = [['Parte', 'Campo', 'Valor']];
    const anota = (parte, o) => { const p = planos_(o); Object.keys(p).forEach(k => campos.push([parte, k, ocultar_(k, p[k])])); };
    anota('Cabecera', av);
    (av.Lineas || []).forEach((l, i) => anota('Línea ' + (i + 1), l));
    hoja_(libro, 'Campos de un AV', campos);
    apunta('Albarán ' + DOC, 'OK · serie ' + av.IDSerie + ' · almacén ' + av.IDAlmacen + ' · fecha ' + av.FechaHora + ' · creado por ' + (av.IDUsuario || '(vacío)') + (/^API/i.test(av.IDUsuario || '') ? ' (por la API: el token puede crear albaranes)' : av.IDUsuario ? ' (a mano, no por la API)' : '') + ' · ' + (av.Lineas || []).length + ' líneas');
  } else apunta('Albarán ' + DOC, 'No se encontró');

  // 2. Líneas con Peso en albaranes, facturas y pedidos que ya existen.
  const conPeso = [['Documento', 'Código', 'Producto', 'Unidades', 'UnidadesEnvase', 'PesoUnitario', 'Peso', 'CalcularImporteXPeso', 'FactorConversion', 'Precio', 'ImporteBruto', 'El importe sale de…']];
  let miradas = 0;
  ['AV', 'FV', 'PV'].forEach(tipo => intenta('Líneas con peso en ' + tipo, () => {
    for (let page = 1; page <= 4; page++) {
      const r = leer_('/iges2api/api/Ventas', { filters: 'IDTipoDocumento:eq:' + tipo, order: 'FechaHora DESC', page: page, limit: POR_PAGINA });
      (r.data || []).forEach(v => (v.Lineas || []).forEach(l => {
        miradas++;
        if (!(Number(l.Peso) > 0) && !Number(l.CalcularImporteXPeso)) return;
        conPeso.push([v.IDTipoDocumento + ' ' + v.Documento, l.CodigoProducto, l.Titulo, l.Unidades, l.UnidadesEnvase, l.PesoUnitario, l.Peso, l.CalcularImporteXPeso, l.FactorConversion, l.Precio, l.ImporteBruto, origenImporte_(l)]
          .map(x => x === undefined || x === null ? '' : x));
      }));
      if (!r.pagination || !r.pagination.has_more) break;
    }
  }));
  hoja_(libro, 'Líneas con peso', conPeso);
  const cuenta = {};
  conPeso.slice(1).forEach(f => { cuenta[f[11]] = (cuenta[f[11]] || 0) + 1; });
  apunta('Líneas con peso', (conPeso.length - 1) + ' de ' + miradas + ' miradas' + Object.keys(cuenta).map(k => ' · ' + k + ': ' + cuenta[k]).join(''));

  // 3. Productos EK y CAJA de la última lista, con su ficha de iGes2.
  const dia = intenta('Última lista del día', ultimoDia_);
  if (dia) {
    const ps = dia.productos.filter(p => p.um === 'EK' || p.um === 'CAJA').slice(0, 60), fichas = [];
    ps.forEach(p => {
      const x = intenta('Producto ' + p.c, () => (leer_('/iges2api/api/Productos', { filters: 'CodigoProducto:eq:' + p.c, limit: 1 }).data || [])[0] || null);
      const o = { 'Código (lista)': p.c, 'Unidad (lista)': p.um, 'Cantidad (lista)': p.q };
      if (x) { const f = planos_(x); Object.keys(f).forEach(k => { o[k] = f[k]; }); } else o.Titulo = 'No existe en iGes2';
      fichas.push(o);
    });
    hoja_(libro, 'Productos EK y CAJA', aFilas_(fichas));
    apunta('Última lista del día', dia.fecha + ' · ' + ps.filter(p => p.um === 'EK').length + ' productos EK · ' + ps.filter(p => p.um === 'CAJA').length + ' productos CAJA');
  }

  const r = libro.getSheets()[0];
  r.setName('Resumen');
  r.getRange(1, 1, resumen.length, 2).setValues(resumen);
  r.getRange(1, 1, 1, 2).setFontWeight('bold');
  console.log('Listo. No se ha creado nada en iGes2. Hoja: ' + libro.getUrl());
}
// Con qué cantidad cuadra el importe de una línea (con 2 céntimos de margen).
function origenImporte_(l) {
  const pr = Number(l.Precio), imp = Number(l.ImporteBruto), cuadra = n => Math.abs(Number(n) * pr - imp) <= 0.02;
  if (!pr || !imp) return 'sin importe';
  const u = cuadra(l.Unidades), p = cuadra(l.Peso);
  return u && p ? 'los dos iguales' : p ? 'Peso × Precio' : u ? 'Unidades × Precio' : 'otra cuenta';
}

function num_(v) { return String(v).trim().toUpperCase().replace(/^0+(?=.)/, ''); }
function ocultar_(campo, valor) {
  if (valor === undefined || valor === null || valor === '') return '';
  return /nif|cif|dni|tel[eé]?f|movil|m[oó]vil|mail|correo|direcc|domicilio|postal|poblac|iban|banc|cuenta|nombre|raz[oó]n|contacto|firma|observ|nota|latitud|longitud/i.test(campo) ? '(oculto)' : valor;
}
function nombresDe_(c) {
  return [c.NombreComercial, c.Nombre, c.RazonSocial, c.Titulo].filter((n, i, a) => n && a.indexOf(n) === i).map(String);
}
// Mismo nombre, o al menos la mitad de las palabras largas del más corto en común.
function parecidos_(a, b) {
  const pal = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().split(/[^A-Z0-9Ñ]+/).filter(w => w.length > 2);
  const x = pal(a), y = pal(b);
  if (!x.length || !y.length) return String(a).trim().toUpperCase() === String(b).trim().toUpperCase();
  return x.filter(w => y.indexOf(w) >= 0).length >= Math.min(x.length, y.length) / 2;
}
// La última lista publicada (colección dias): fecha, pedidos {p: nº pedido, n: nº cliente, nombre} y unidades de medida.
function ultimoDia_() {
  const r = UrlFetchApp.fetch(FS_ADZ + ':runQuery', {
    method: 'post', muteHttpExceptions: true, contentType: 'application/json', headers: { Authorization: 'Bearer ' + tokenFb_() },
    payload: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'dias' }], orderBy: [{ field: { fieldPath: 'fecha' }, direction: 'DESCENDING' }], limit: 1 } }),
  });
  if (r.getResponseCode() !== 200) throw new Error('Firestore ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
  const d = (JSON.parse(r.getContentText())[0] || {}).document;
  if (!d) throw new Error('No hay ninguna lista publicada en la app.');
  const lista = k => ((((d.fields[k] || {}).arrayValue || {}).values) || []).map(v => {
    const f = (v.mapValue || {}).fields || {}, o = {};
    Object.keys(f).forEach(c => { o[c] = f[c].stringValue !== undefined ? f[c].stringValue : f[c].integerValue !== undefined ? f[c].integerValue : f[c].doubleValue !== undefined ? f[c].doubleValue : ''; });
    return o;
  });
  return { fecha: d.fields.fecha.stringValue, clientes: lista('clientes'), productos: lista('productos'), ums: lista('productos').map(p => p.um).filter((u, i, a) => u && a.indexOf(u) === i) };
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

/* =====================================================================================================
 * PEDIDOS A ADZ (Fase 3–4, 10/12/2026) — Oficina → Pedidos a ADZ en la app (adz.js)
 *
 * Qué hace:
 *   - actualizarProductos(): copia de ADZ, para cada código de producto, su proveedor habitual (y la lista
 *     de proveedores) en un archivo de Drive «Conexión ADZ · datos.json». Se ejecuta a mano la primera vez
 *     y luego una vez al día con un activador. La app nunca habla con ADZ.
 *   - doPost (lo llama la app con la sesión de quien pulsa; solo oficina):
 *       preparar → proveedor habitual de los códigos del día y lista de proveedores.
 *       vista    → el JSON exacto del pedido, sin guardar ni enviar nada.
 *       crear    → SOLO cuando oficina confirma en la app. Arma el pedido, lo apunta en Firestore
 *                  (adz_envios) y, según ADZ_MODO:
 *                    simulacion (por defecto): NO lo manda a ADZ; queda como «simulado».
 *                    pruebas / real: lo manda a ADZ (POST /iges2api/api/Compras) y guarda el nº que devuelve.
 *                  Si ese pedido ya se creó, no se manda otra vez (mismo ID = sin duplicados).
 *
 * Instalación (además de la Fase 1):
 *   1. Pegar este archivo entero en el proyecto «Conexión ADZ» (sustituye lo que había) y guardar.
 *   2. Configuración del proyecto → Propiedades de script → Añadir:
 *        FIREBASE_SERVICE_ACCOUNT = el mismo JSON que en «Gestor de PIN» (nunca en el repo ni por chat).
 *        (ADZ_MODO no hace falta: si no está, es simulacion.)
 *   3. Ejecutar actualizarProductos → aceptar los permisos nuevos (Drive y conexión externa). Tarda 2–4 min.
 *      En el registro debe salir «Listo: N productos, M proveedores».
 *   4. Activadores (reloj, a la izquierda) → Añadir activador → función actualizarProductos,
 *      «Según tiempo», «Temporizador diario», de 5 a 6 de la mañana.
 *   5. Ejecutar probarPedidos → debe salir «Pedidos a ADZ OK · modo simulacion · N productos en la copia».
 *   6. Implementar → Nueva implementación → tipo «Aplicación web»: Ejecutar como «Yo», acceso «Cualquier usuario».
 *      Copiar la URL de la aplicación web y pasarla para ponerla en la app (adz.js).
 *      («Cualquier usuario» hace falta para que la app llegue al script; la seguridad la da la comprobación
 *       de sesión y rol oficina que hace el propio script. El token de ADZ nunca sale del script.)
 *   Si se cambia el código: Implementar → Gestionar implementaciones → lápiz → «Nueva versión». La URL no cambia.
 *
 * Prueba de creación en ADZ: propiedad ADZ_MODO = pruebas (avisar antes al equipo de ADZ). Usa serie X y almacén 10
 * «prueba», un solo pedido de hasta 3 líneas. Al terminar, BORRAR la propiedad ADZ_MODO (vuelve a simulación).
 * Para crear de verdad (más adelante): ADZ_MODO = real, con los valores de PEDIDO ya confirmados y un token nuevo.
 * ===================================================================================================== */

// Valores del pedido mientras Don Antonio no confirme (cambiar aquí, en un solo sitio).
const PEDIDO = {
  IDTipoDocumento: 'PC',  // Pedido Compra
  TipoMovimiento: 1,
  CodigoSerie: 'A',       // por confirmar: A (como los actuales), C o X
  IDSerie: '1A',
  IDAlmacen: null,        // por confirmar: vacío (como muchos actuales) o 1 · FREIREMAR
  conPrecio: false,       // por confirmar: sin precio (lo pone ADZ)
};
// Modo «pruebas» (prueba de creación en ADZ): serie X «EXTERNA» (sin documentos) y almacén 10 «prueba»,
// para no gastar números de la serie A y que se reconozca enseguida. Un solo pedido y como mucho 3 líneas.
const PEDIDO_PRUEBAS = { CodigoSerie: 'X', IDSerie: '1X', IDAlmacen: 10, maxPedidos: 1, maxLineas: 3 };
// Valores que se usan según el modo: en «real» (y en simulación), los de PEDIDO; en «pruebas», los de PEDIDO_PRUEBAS.
function valores_() { return modo_() === 'pruebas' ? Object.assign({}, PEDIDO, PEDIDO_PRUEBAS) : PEDIDO; }
const ZONA_ADZ = 'Atlantic/Canary';
const FB_API_KEY = 'AIzaSyDHL0jepTCOBG3MgkEgb7H4A1OIsr-nLR0'; // la misma de firebase-config.js (no es secreta)
const FS_ADZ = 'https://firestore.googleapis.com/v1/projects/control-existencias/databases/(default)/documents';
const ARCHIVO_DATOS = 'Conexión ADZ · datos.json';

function modo_() {
  const m = String(PropertiesService.getScriptProperties().getProperty('ADZ_MODO') || 'simulacion').trim().toLowerCase();
  return ['pruebas', 'real'].indexOf(m) >= 0 ? m : 'simulacion';
}

// Ficha de un producto en la copia: [proveedor habitual, ID, no comprar, título, se cobra por peso (1/0), unidad].
const CAMPOS_PROD = 'ID,CodigoProducto,Titulo,IDProveedorHabitual,NoComprar,UnidadMedida,CalcularImporteXPeso';
function filaProducto_(x) {
  return [x.IDProveedorHabitual === undefined ? null : x.IDProveedorHabitual, x.ID === undefined ? null : x.ID, x.NoComprar ? 1 : 0, x.Titulo || '',
    Number(x.CalcularImporteXPeso) ? 1 : 0, String(x.UnidadMedida || '')];
}
/** Copia diaria: código de producto → proveedor habitual, y proveedores. */
function actualizarProductos() {
  const inicio = Date.now();
  const prod = {};
  let n = 0, completo = false;
  for (let page = 1; page <= 500; page++) {
    if (Date.now() - inicio > 5 * 60 * 1000) break;
    const r = leer_('/iges2api/api/Productos', { fields: CAMPOS_PROD, page: page, limit: POR_PAGINA });
    (r.data || []).forEach(x => {
      if (x.CodigoProducto === undefined || x.CodigoProducto === null) return;
      prod[String(x.CodigoProducto).trim().toUpperCase()] = filaProducto_(x);
      n++;
    });
    if (!r.pagination || !r.pagination.has_more) { completo = true; break; }
  }
  const prov = {};
  leerTabla_('Proveedores', {}, 10).forEach(p => {
    const nombre = p.NombreComercial || p.Nombre || p.RazonSocial || p.Titulo || '';
    [p.ID, p.CodigoProveedor].forEach(k => { if (k !== undefined && k !== null && k !== '') prov[String(k)] = String(nombre || ('Proveedor ' + k)); });
  });
  const datos = { ts: Date.now(), completo: completo, productos: prod, proveedores: prov };
  const txt = JSON.stringify(datos);
  const p = PropertiesService.getScriptProperties();
  let archivo = null;
  try { const id = p.getProperty('ADZ_DATOS_ID'); if (id) archivo = DriveApp.getFileById(id); } catch (e) { archivo = null; }
  if (archivo) archivo.setContent(txt);
  else { archivo = DriveApp.createFile(ARCHIVO_DATOS, txt, MimeType.PLAIN_TEXT); p.setProperty('ADZ_DATOS_ID', archivo.getId()); }
  CacheService.getScriptCache().remove('adz_datos_ts');
  console.log('Listo: ' + n + ' productos, ' + Object.keys(prov).length + ' proveedores' + (completo ? '' : ' (INCOMPLETO: se paró por tiempo)'));
}

/**
 * Solo lectura: busca en ADZ un pedido de compra por su nº de documento y deja en el registro cómo quedó
 * (proveedor, serie, almacén, fecha, importe y líneas). Cambia DOC por el que quieras ver y ejecuta verPedido.
 */
function verPedido() {
  const DOC = 'X1';
  const r = leer_('/iges2api/api/Compras', { filters: 'Documento:eq:' + DOC, limit: 5 });
  const docs = (r.data || []).filter(d => d.IDTipoDocumento === 'PC' || !d.IDTipoDocumento);
  if (!docs.length) { console.log('No se encontró ningún pedido de compra ' + DOC + ' en ADZ.'); return; }
  docs.forEach(d => {
    console.log('Pedido ' + d.Documento + ' · tipo ' + d.IDTipoDocumento + ' · serie ' + d.CodigoSerie + ' (' + d.IDSerie + ')'
      + ' · proveedor ' + d.CodigoClienteProveedor + ' ' + (d.NombreComercial || '') + ' · almacén ' + d.IDAlmacen
      + ' · fecha ' + d.FechaHora + ' · importe ' + d.ImporteTotal + ' · ID ' + d.ID);
    (d.Lineas || []).forEach(l => console.log('   · ' + l.CodigoProducto + ' · ' + l.Titulo + ' · ' + l.Unidades + ' uds'
      + (l.Precio !== undefined ? ' · precio ' + l.Precio : '') + (l.Importe !== undefined ? ' · importe ' + l.Importe : '')));
  });
}

/** Prueba de instalación de los pedidos (no crea nada). */
function probarPedidos() {
  tokenFb_();
  const d = datos_();
  console.log('Pedidos a ADZ OK · modo ' + modo_() + ' · ' + Object.keys(d.productos).length + ' productos en la copia del '
    + Utilities.formatDate(new Date(d.ts), ZONA_ADZ, 'dd/MM/yyyy HH:mm'));
}

function datos_() {
  const id = PropertiesService.getScriptProperties().getProperty('ADZ_DATOS_ID');
  if (!id) throw new Error('Falta la copia de productos de ADZ: ejecuta actualizarProductos en el script.');
  return JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString());
}

/** La app comprueba con esto que el script responde y en qué modo está. */
function doGet() {
  return json_({ ok: true, servicio: 'conexion-adz', modo: modo_() });
}

function doPost(e) {
  try {
    const p = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const yoUid = sesion_(p.token);
    if (!yoUid) return json_({ ok: false, error: 'Sesión no válida. Sal y vuelve a entrar en la app.' });
    const yo = leerFs_('usuarios/' + yoUid);
    if (!yo || yo.rol !== 'oficina') return json_({ ok: false, error: 'Solo oficina puede crear pedidos en ADZ.' });

    // Pedidos de clientes (PV): aparte y solo simulación. Ver ventas_.
    if (String(p.accion || '').indexOf('ventas') === 0) return json_(ventas_(p, { uid: yoUid, nombre: yo.nombre || yoUid }));

    if (p.accion === 'preparar') {
      const d = datos_();
      const res = {};
      (p.codigos || []).slice(0, 2000).forEach(c => {
        const k = String(c).trim().toUpperCase(), x = d.productos[k];
        res[k] = x ? { prov: x[0], noComprar: !!x[2], titulo: x[3] } : null;
      });
      return json_({ ok: true, modo: modo_(), copia: d.ts, productos: res, proveedores: d.proveedores,
        pedido: { serie: valores_().CodigoSerie, almacen: valores_().IDAlmacen, conPrecio: PEDIDO.conPrecio } });
    }

    if (p.accion === 'vista' || p.accion === 'crear') {
      const fecha = String(p.fecha || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return json_({ ok: false, error: 'Fecha no válida.' });
      const d = datos_();
      const pedidos = (p.pedidos || []).slice(0, 60);
      if (!pedidos.length) return json_({ ok: false, error: 'No hay pedidos.' });
      const quien = { uid: yoUid, nombre: yo.nombre || yoUid };
      if (p.accion === 'crear' && modo_() === 'pruebas') {
        if (pedidos.length > PEDIDO_PRUEBAS.maxPedidos) return json_({ ok: false, error: 'Modo pruebas: crea un solo pedido cada vez.' });
        const n = (pedidos[0].lineas || []).filter(l => Number(l.q) > 0).length;
        if (n > PEDIDO_PRUEBAS.maxLineas) return json_({ ok: false, error: 'Modo pruebas: como mucho ' + PEDIDO_PRUEBAS.maxLineas + ' líneas (quita las demás).' });
      }
      const res = pedidos.map(x => p.accion === 'vista' ? { id: idPedido_(fecha, x.proveedor), json: armar_(fecha, x, d) } : crearUno_(fecha, x, d, quien));
      return json_({ ok: true, modo: modo_(), resultados: res });
    }

    return json_({ ok: false, error: 'Acción no válida.' });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'No se pudo hacer: ' + (err && err.message ? err.message : err) });
  }
}

// Un pedido por proveedor y día: el ID es siempre el mismo, así un reintento no duplica.
function idPedido_(fecha, prov) { return 'CE-' + fecha.replace(/-/g, '') + '-' + String(prov).replace(/[^A-Za-z0-9]/g, ''); }

function armar_(fecha, x, d) {
  const prov = x.proveedor;
  if (prov === undefined || prov === null || prov === '' || !d.proveedores[String(prov)]) throw new Error('Proveedor no válido: ' + prov);
  const lineas = (x.lineas || []).map(l => {
    const c = String(l.c || '').trim().toUpperCase(), q = Number(l.q);
    if (!c || !(q > 0)) return null;
    const info = d.productos[c];
    const o = { ID: Utilities.getUuid(), CodigoProducto: c, Titulo: (info && info[3]) || String(l.d || c), Unidades: q };
    if (info && info[1] !== null) o.IDProducto = info[1];
    return o;
  }).filter(Boolean);
  if (!lineas.length) throw new Error('El pedido no tiene líneas.');
  const v = valores_();
  return {
    ID: idPedido_(fecha, prov),
    IDTipoDocumento: PEDIDO.IDTipoDocumento,
    TipoMovimiento: PEDIDO.TipoMovimiento,
    IDSerie: v.IDSerie,
    CodigoSerie: v.CodigoSerie,
    // Fecha y hora reales del momento de crear (hora de Canarias). ADZ guarda la suya igualmente (prueba X1, 10/12).
    FechaHora: Utilities.formatDate(new Date(), ZONA_ADZ, "yyyy-MM-dd'T'HH:mm:ss"),
    IDClienteProveedor: isNaN(Number(prov)) ? prov : Number(prov),
    CodigoClienteProveedor: isNaN(Number(prov)) ? prov : Number(prov),
    IDAlmacen: v.IDAlmacen,
    Lineas: lineas,
  };
}

function crearUno_(fecha, x, d, quien) {
  const id = idPedido_(fecha, x.proveedor);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ya = leerFs_('adz_envios/' + id);
    // Simulado se puede repetir (no llegó a ADZ). Creado o enviando, nunca: así no hay pedidos dobles.
    if (ya && (ya.estado === 'creado' || ya.estado === 'enviando'))
      return { id: id, estado: ya.estado, documento: ya.documento || '', yaEstaba: true };
    const cuerpo = armar_(fecha, x, d);
    const m = modo_();
    const base = {
      fecha: fecha, proveedor: String(x.proveedor), proveedorNombre: d.proveedores[String(x.proveedor)] || '',
      lineas: cuerpo.Lineas.length, json: JSON.stringify(cuerpo), modo: m, por: quien.uid, porNombre: quien.nombre, ts: Date.now(),
      intentos: ((ya && ya.intentos) || 0) + 1,
    };
    if (m === 'simulacion') {
      escribirFs_('adz_envios/' + id, Object.assign(base, { estado: 'simulado', documento: '', error: '' }));
      return { id: id, estado: 'simulado', json: cuerpo };
    }
    escribirFs_('adz_envios/' + id, Object.assign({}, base, { estado: 'enviando', documento: '', error: '' }));
    try {
      const r = enviarAdz_(cuerpo);
      const doc = docDe_(r);
      escribirFs_('adz_envios/' + id, Object.assign(base, { estado: 'creado', documento: doc, error: '', respuesta: JSON.stringify(r).slice(0, 1500) }));
      return { id: id, estado: 'creado', documento: doc };
    } catch (err) {
      const msg = String(err && err.message ? err.message : err).slice(0, 500);
      escribirFs_('adz_envios/' + id, Object.assign(base, { estado: 'error', documento: '', error: msg }));
      return { id: id, estado: 'error', error: msg };
    }
  } finally { lock.releaseLock(); }
}

// EL ÚNICO ENVÍO A ADZ. Solo se llega aquí con ADZ_MODO = pruebas o real.
function enviarAdz_(cuerpo) {
  const p = PropertiesService.getScriptProperties();
  const base = String(p.getProperty('ADZ_URL') || '').replace(/\/+$/, '');
  const token = p.getProperty('ADZ_TOKEN');
  if (!base || !token) throw new Error('Faltan las propiedades ADZ_URL y/o ADZ_TOKEN del script.');
  const r = UrlFetchApp.fetch(base + '/iges2api/api/Compras', {
    method: 'post', muteHttpExceptions: true, contentType: 'application/json', payload: JSON.stringify(cuerpo),
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  });
  const txt = r.getContentText();
  if (r.getResponseCode() >= 300) throw new Error('ADZ ' + r.getResponseCode() + ': ' + txt.slice(0, 400));
  try { return JSON.parse(txt); } catch (e) { return { texto: txt }; }
}
// El nº de documento que devuelve ADZ (aún no sabemos en qué campo exacto: se prueban los habituales).
function docDe_(r) {
  const o = (r && r.data) ? (Array.isArray(r.data) ? r.data[0] : r.data) : r;
  return String((o && (o.Documento || o.Numero || o.ID)) || '');
}

/* =====================================================================================================
 * PEDIDOS DE CLIENTES (PV) — Oficina → Pedidos de clientes a iGes2 en la app (ventas.js) · 15/12/2026
 *
 * Interruptor propio: la propiedad VENTAS_MODO (ADZ_MODO es solo para los pedidos a proveedores y aquí no influye).
 *   sin poner = simulación: arma el pedido y lo apunta en Firestore (adz_envios, ID «CV-…»); no manda nada.
 *   pruebas   = lo crea en iGes2 con serie X y almacén 10. La app manda los pedidos de uno en uno («Enviar todos» también).
 * No hay modo real todavía. Al terminar las pruebas, BORRAR la propiedad VENTAS_MODO.
 * Desde el 17/12/2026 (informe de incidencias de ese día):
 *   - Cliente: nº y nombre de la lista tienen que coincidir con iGes2. Si no, no se manda hasta que oficina diga cuál es
 *     (se recuerda en Firestore, adz_config/clientes). El nº 517 era Amura en la lista y Super Basket en iGes2.
 *   - Cantidades: UNIDAD y CAJA van como en la lista (1 caja = 1). EK: piezas en «Unidades» y kilos en «Peso» (obligatorios).
 *     iGes2 solo cobra por kilo si el producto tiene «CalcularImporteXPeso»; la app avisa de los que no.
 *   - Sin límite de 3 productos. Un código que no está en la copia diaria se busca en iGes2 al preparar.
 *   - Paso extra: en iGes2 alguien convierte el pedido en albarán. ventasAlbaranes lo encuentra (las líneas del albarán
 *     guardan IDCabeceraOrigen = el ID «CV-…» del pedido). Los números quedan en dias/{fecha}/iges/{pedido}, para el ticket.
 * Campos sacados de pedidos de venta reales (explorarVentas): TipoMovimiento 0 y serie con prefijo 0
 * (la A es «0A»; en compras es «1A»). Antes de crear se comprueba que exista la serie «0X».
 * ===================================================================================================== */
const VENTA = { IDTipoDocumento: 'PV', TipoMovimiento: 0, CodigoSerie: 'X', IDSerie: '0X', IDAlmacen: 10, maxPedidos: 1, maxLineas: 300 };
function modoVentas_() {
  return String(PropertiesService.getScriptProperties().getProperty('VENTAS_MODO') || '').trim().toLowerCase() === 'pruebas' ? 'pruebas' : 'simulacion';
}

function ventas_(p, quien) {
  if (p.accion === 'ventasPreparar') {
    const d = datos_(), prod = {}, may = l => (l || []).slice(0, 2000).map(c => String(c).trim().toUpperCase());
    const cods = may(p.codigos);
    refrescarProductos_(d, cods.filter(k => !d.productos[k]).concat(may(p.ek).filter(k => d.productos[k] && !d.productos[k][4])));
    // porPeso: ¿iGes2 cobra ese producto por kilo?
    cods.forEach(k => { prod[k] = d.productos[k] ? { porPeso: !!d.productos[k][4] } : null; });
    return { ok: true, modo: modoVentas_(), clientes: clientesVenta_(), equiv: equiv_(), productos: prod, pedido: { serie: VENTA.CodigoSerie, almacen: VENTA.IDAlmacen, maxLineas: VENTA.maxLineas } };
  }
  if (p.accion === 'ventasCatalogo') {
    const pr = datos_().productos;
    return { ok: true, productos: Object.keys(pr).map(k => [k, pr[k][3] || k, pr[k][5] || '']) };
  }
  if (p.accion === 'ventasCliente') return guardarEquiv_(p, quien);
  if (p.accion === 'ventasAlbaranes') return buscarAlbaranes_(p);
  if (p.accion === 'ventasVista' || p.accion === 'ventasCrear') {
    const fecha = String(p.fecha || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return { ok: false, error: 'Fecha no válida.' };
    const pedidos = (p.pedidos || []).slice(0, 100);
    if (!pedidos.length) return { ok: false, error: 'No hay pedidos.' };
    const d = datos_(), cli = clientesVenta_(), eq = equiv_();
    if (p.accion === 'ventasVista') return { ok: true, modo: modoVentas_(), resultados: pedidos.map(x => ({ id: idVenta_(fecha, x.clave), json: armarVenta_(fecha, x, d, cli, eq) })) };
    const m = modoVentas_();
    // La app dice en qué modo estaba al confirmar: si cambió entre medias, no se hace nada.
    if (p.modo && p.modo !== m) return { ok: false, error: 'El modo del script cambió. Pulsa «Actualizar» y vuelve a revisarlo.' };
    if (m === 'pruebas') {
      if (p.modo !== 'pruebas') return { ok: false, error: 'La app tiene una versión anterior: ciérrala y vuelve a abrirla.' };
      if (pedidos.length > VENTA.maxPedidos) return { ok: false, error: 'Modo pruebas: crea un solo pedido cada vez.' };
      if ((pedidos[0].lineas || []).filter(l => Number(l.q) > 0).length > VENTA.maxLineas) return { ok: false, error: 'Modo pruebas: como mucho ' + VENTA.maxLineas + ' productos (quita los demás).' };
    }
    const res = pedidos.map(x => {
      try { return crearVenta_(fecha, x, d, cli, eq, quien, m); }
      catch (err) { return { id: String(x.clave || ''), estado: 'error', error: String(err && err.message ? err.message : err).slice(0, 300) }; }
    });
    return { ok: true, modo: m, resultados: res };
  }
  return { ok: false, error: 'Acción no válida.' };
}

// Un ID fijo por pedido y día: cuando se cree de verdad, un reintento no duplicará. Igual que idEnvio en ventas.js.
function idVenta_(fecha, clave) {
  const k = String(clave || '');
  if (!/^[A-Za-z0-9]{1,40}$/.test(k)) throw new Error('Pedido no válido: ' + k);
  return 'CV-' + fecha.replace(/-/g, '') + '-' + k;
}

// Mismo nombre sin contar mayúsculas, tildes, espacios ni signos. Igual que letras() en ventas.js.
function letras_(t) { return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
const claveCli_ = (n, nombre) => num_(n === undefined || n === null ? '' : n) + '|' + letras_(nombre);
// Clientes que oficina ya aclaró: { 'nº|NOMBRE de la lista': { cod, por, ts } }.
function equiv_() {
  const g = leerFs_('adz_config/clientes');
  try { return g && g.json ? JSON.parse(g.json) : {}; } catch (e) { throw new Error('No se pudo leer la lista de clientes aclarados.'); }
}
function guardarEquiv_(p, quien) {
  const cod = num_(p.cod === undefined || p.cod === null ? '' : p.cod), c = clientesVenta_()[cod];
  if (!letras_(p.nombre)) return { ok: false, error: 'Falta el nombre del cliente de la lista.' };
  if (!c || c[1]) return { ok: false, error: 'El cliente ' + (cod || '(vacío)') + ' no existe o está de baja en iGes2.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const eq = equiv_();
    eq[claveCli_(p.n, p.nombre)] = { cod: cod, por: quien.nombre, uid: quien.uid, ts: Date.now() };
    escribirFs_('adz_config/clientes', { json: JSON.stringify(eq), ts: Date.now() });
    return { ok: true, equiv: eq };
  } finally { lock.releaseLock(); }
}
// Vuelve a leer en iGes2 unos pocos productos (nuevos, o al peso sin la casilla) y los deja al día en la copia.
function refrescarProductos_(d, cods) {
  let cambio = false;
  cods.filter((k, i) => k && cods.indexOf(k) === i).slice(0, 40).forEach(k => {
    const x = (leer_('/iges2api/api/Productos', { filters: 'CodigoProducto:eq:' + k, fields: CAMPOS_PROD, limit: 1 }).data || [])
      .filter(y => String(y.CodigoProducto).trim().toUpperCase() === k)[0];
    if (!x) return;
    const f = filaProducto_(x);
    if (JSON.stringify(f) !== JSON.stringify(d.productos[k])) { d.productos[k] = f; cambio = true; }
  });
  if (cambio) DriveApp.getFileById(PropertiesService.getScriptProperties().getProperty('ADZ_DATOS_ID')).setContent(JSON.stringify(d));
}
// Números de iGes2 de un pedido, donde los puede leer el ticket del chófer (solo números: ni importes ni líneas).
function apuntarIges_(fecha, clave, p, pedido, albaran) {
  escribirFs_('dias/' + fecha + '/iges/' + clave, { p: String(p || clave), pedido: pedido || '', albaran: albaran || '', ts: Date.now() });
}
// Busca en iGes2 los albaranes que salieron de los pedidos creados desde la app. Solo lee iGes2.
function buscarAlbaranes_(p) {
  const fecha = String(p.fecha || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return { ok: false, error: 'Fecha no válida.' };
  const faltan = {};
  (p.pedidos || []).slice(0, 100).forEach(x => { faltan[idVenta_(fecha, x.clave)] = { clave: String(x.clave), p: x.p, alb: [] }; });
  // Del más nuevo al más antiguo: nadie hace el albarán antes de crear el pedido, así que se para en la víspera.
  const tope = Utilities.formatDate(new Date(new Date(fecha + 'T12:00:00Z').getTime() - 2 * 86400000), 'UTC', 'yyyy-MM-dd');
  for (let page = 1; page <= 10; page++) {
    const r = leer_('/iges2api/api/Ventas', { filters: 'IDTipoDocumento:eq:AV', order: 'FechaHora DESC', page: page, limit: POR_PAGINA }), av = r.data || [];
    av.forEach(v => (v.Lineas || []).forEach(l => {
      const f = faltan[String(l.IDCabeceraOrigen || '')];
      if (f && f.alb.indexOf(String(v.Documento)) < 0) f.alb.push(String(v.Documento));
    }));
    if (!av.length || !r.pagination || !r.pagination.has_more || String(av[av.length - 1].FechaHora || '').slice(0, 10) < tope) break;
  }
  const res = {};
  Object.keys(faltan).forEach(id => {
    const f = faltan[id], ya = leerFs_('adz_envios/' + id);
    if (!ya || ya.estado !== 'creado') return;
    const alb = f.alb.sort().join(', ') || ya.albaran || '';
    if (alb !== (ya.albaran || '')) escribirFs_('adz_envios/' + id, Object.assign({}, ya, { albaran: alb, albaranTs: Date.now() }));
    apuntarIges_(fecha, f.clave, f.p, ya.documento, alb);
    res[f.clave] = alb;
  });
  return { ok: true, albaranes: res };
}

// Para los pedidos de la lista y los extras: o coinciden nº y nombre, o lo aclaró oficina. Los creados en la app se eligen de iGes2.
function comprobarCliente_(x, k, c, eq) {
  if (x.origen === 'nuevo') return;
  if (!x.nombre) throw new Error('La app tiene una versión anterior: ciérrala y vuelve a abrirla.');
  const e = eq[claveCli_(x.n, x.nombre)], n = num_(x.n === undefined || x.n === null ? '' : x.n);
  if (e ? e.cod === k : (!n || n === k) && letras_(c[0]) === letras_(x.nombre)) return;
  throw new Error('El cliente de la lista (' + x.nombre + ') no coincide con el ' + k + ' de iGes2 (' + c[0] + '). No se mandó nada.');
}

function armarVenta_(fecha, x, d, cli, eq) {
  const k = num_(x.cliente === undefined || x.cliente === null ? '' : x.cliente), c = cli[k];
  if (!k || !c) throw new Error('El cliente ' + (k || '(vacío)') + ' no existe en iGes2.');
  if (c[1]) throw new Error('El cliente ' + k + ' está de baja en iGes2.');
  comprobarCliente_(x, k, c, eq);
  const lineas = (x.lineas || []).map(l => {
    const cod = String(l.c || '').trim().toUpperCase(), q = Number(l.q), info = d.productos[cod];
    if (!cod || !(q > 0)) return null;
    if (!info) throw new Error('El producto ' + cod + ' no existe en iGes2.');
    const o = { ID: Utilities.getUuid(), CodigoProducto: cod, Titulo: info[3] || String(l.d || cod), Unidades: q };
    if (info[1] !== null) o.IDProducto = info[1];
    if (l.um === 'EK') {
      if (!(Number(l.kg) > 0)) throw new Error('Faltan los kilos de ' + o.Titulo + '.');
      o.Peso = Number(l.kg);
    }
    return o;
  }).filter(Boolean);
  if (!lineas.length) throw new Error('El pedido no tiene líneas.');
  const n = isNaN(Number(k)) ? k : Number(k);
  return {
    ID: idVenta_(fecha, x.clave),
    IDTipoDocumento: VENTA.IDTipoDocumento, TipoMovimiento: VENTA.TipoMovimiento, IDSerie: VENTA.IDSerie, CodigoSerie: VENTA.CodigoSerie,
    FechaHora: Utilities.formatDate(new Date(), ZONA_ADZ, "yyyy-MM-dd'T'HH:mm:ss"),
    IDClienteProveedor: c[2], CodigoClienteProveedor: n, IDAlmacen: VENTA.IDAlmacen,
    Lineas: lineas,
  };
}

function crearVenta_(fecha, x, d, cli, eq, quien, m) {
  const id = idVenta_(fecha, x.clave), ruta = 'adz_envios/' + id;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ya = leerFs_(ruta);
    if (ya && ya.estado === 'creado') return { id: id, estado: 'creado', documento: ya.documento || '', yaEstaba: true };
    const cuerpo = armarVenta_(fecha, x, d, cli, eq);
    const base = {
      tipo: 'PV', modo: m, fecha: fecha, origen: String(x.origen || ''), cliente: String(cuerpo.CodigoClienteProveedor),
      clienteNombre: cli[num_(x.cliente)][0], lineas: cuerpo.Lineas.length, json: JSON.stringify(cuerpo), documento: '', error: '',
      por: quien.uid, porNombre: quien.nombre, ts: Date.now(),
    };
    const guarda = extra => escribirFs_(ruta, Object.assign({}, base, extra));
    const creado = (doc, r) => {
      const imp = r && r.ImporteTotal !== undefined && r.ImporteTotal !== null ? Number(r.ImporteTotal) : '';
      guarda({ estado: 'creado', documento: doc, importe: imp, respuesta: JSON.stringify(r).slice(0, 1500) });
      PropertiesService.getScriptProperties().setProperty('ULTIMA_VENTA', id);
      // Si esto fallara, el pedido ya está creado y guardado: «Buscar albaranes» lo vuelve a apuntar.
      try { apuntarIges_(fecha, x.clave, x.p, doc, ''); } catch (e) { console.error('iges', e); }
      return { id: id, estado: 'creado', documento: doc, importe: imp };
    };
    // Si un intento anterior falló o se quedó a medias, pudo llegar a crearse: se mira en iGes2 antes de mandar otra vez.
    // Si no se puede mirar, se para aquí (mejor no crear que crear dos).
    if (ya && (ya.estado === 'error' || ya.estado === 'enviando')) {
      const v = ventaPorId_(id);
      if (v) return Object.assign(creado(docDe_(v), v), { yaEstaba: true });
    }
    if (m !== 'pruebas') { guarda({ estado: 'simulado' }); return { id: id, estado: 'simulado' }; }
    comprobarSerieVenta_();
    guarda({ estado: 'enviando' });
    let r;
    try { r = enviarVenta_(cuerpo); }
    catch (err) {
      const msg = String(err && err.message ? err.message : err).slice(0, 500);
      guarda({ estado: 'error', error: msg });
      return { id: id, estado: 'error', error: msg };
    }
    return creado(docDe_(r), r && r.data ? (Array.isArray(r.data) ? r.data[0] : r.data) : r);
  } finally { lock.releaseLock(); }
}

function ventaPorId_(id) {
  return (leer_('/iges2api/api/Ventas', { filters: 'ID:eq:' + id, limit: 1 }).data || []).filter(v => String(v.ID) === id)[0] || null;
}
function comprobarSerieVenta_() {
  const ids = leerTabla_('Series', {}, 5).map(s => String(s.ID === undefined ? s.IDSerie : s.ID));
  if (ids.indexOf(VENTA.IDSerie) < 0) throw new Error('La serie ' + VENTA.IDSerie + ' no existe en iGes2. No se mandó nada. Series de ventas: ' + (ids.filter(i => i.charAt(0) === '0').join(', ') || 'ninguna') + '.');
}

// EL ÚNICO ENVÍO DE VENTAS A iGes2. Solo se llega aquí con VENTAS_MODO = pruebas y tras confirmar en la app.
function enviarVenta_(cuerpo) {
  if (modoVentas_() !== 'pruebas') throw new Error('VENTAS_MODO no es pruebas.');
  const p = PropertiesService.getScriptProperties();
  const base = String(p.getProperty('ADZ_URL') || '').replace(/\/+$/, ''), token = p.getProperty('ADZ_TOKEN');
  if (!base || !token) throw new Error('Faltan las propiedades ADZ_URL y/o ADZ_TOKEN del script.');
  const r = UrlFetchApp.fetch(base + '/iges2api/api/Ventas', {
    method: 'post', muteHttpExceptions: true, contentType: 'application/json', payload: JSON.stringify(cuerpo),
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  });
  const txt = r.getContentText();
  if (r.getResponseCode() >= 300) throw new Error('iGes2 ' + r.getResponseCode() + ': ' + txt.slice(0, 400));
  try { return JSON.parse(txt); } catch (e) { return { texto: txt }; }
}

/** Solo lectura: deja en el registro cómo quedó en iGes2 el último pedido de cliente creado (sin el nombre del cliente). */
function verVenta() {
  const id = PropertiesService.getScriptProperties().getProperty('ULTIMA_VENTA');
  if (!id) { console.log('Todavía no se ha creado ningún pedido de cliente desde la app.'); return; }
  const v = ventaPorId_(id);
  if (!v) { console.log('No se encontró en iGes2 el pedido ' + id + '.'); return; }
  console.log('Pedido ' + v.Documento + ' · ' + v.IDTipoDocumento + ' · serie ' + v.IDSerie + ' · almacén ' + v.IDAlmacen + ' · cliente ' + v.CodigoClienteProveedor
    + ' · fecha ' + v.FechaHora + ' · importe ' + v.ImporteTotal + ' · ID ' + v.ID);
  (v.Lineas || []).forEach(l => console.log('   · ' + l.CodigoProducto + ' · ' + l.Titulo + ' · unidades ' + l.Unidades + ' · envases ' + l.NumeroEnvases + ' de ' + l.UnidadesEnvase
    + ' · precio ' + l.Precio + ' · tarifa ' + l.IDTarifa + ' · IVA ' + l.PorcentajeIVA + ' % · importe ' + l.ImporteFinal));
}

// Clientes de iGes2: nº → [nombre, de baja, ID]. Se guardan 1 hora para no leerlos en cada toque.
function clientesVenta_() {
  const cache = CacheService.getScriptCache(), g = cache.get('clientes_pv');
  if (g) return JSON.parse(g);
  const r = {};
  leerTabla_('Clientes', { fields: 'ID,CodigoCliente,NombreComercial,NombreFiscal,Baja' }, MAX_PAGINAS).forEach(c => {
    if (c.CodigoCliente === undefined || c.CodigoCliente === null || c.CodigoCliente === '') return;
    r[num_(c.CodigoCliente)] = [String(c.NombreComercial || c.NombreFiscal || 'Cliente ' + c.CodigoCliente), /^(0|false|no|null|undefined|)$/i.test(String(c.Baja).trim()) ? 0 : 1, c.ID];
  });
  if (!Object.keys(r).length) throw new Error('iGes2 no devolvió clientes.');
  try { cache.put('clientes_pv', JSON.stringify(r), 3600); } catch (e) { console.warn('clientes sin caché: ' + e.message); }
  return r;
}

/* ---------- sesión de Firebase y Firestore (cuenta de servicio, como «Gestor de PIN») ---------- */
function sesion_(token) {
  if (!token) return null;
  const r = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + FB_API_KEY, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify({ idToken: String(token) }),
  });
  if (r.getResponseCode() !== 200) return null;
  const u = (JSON.parse(r.getContentText()).users || [])[0];
  return u && !u.disabled ? u.localId : null;
}
function leerFs_(ruta) {
  const r = UrlFetchApp.fetch(FS_ADZ + '/' + ruta, { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + tokenFb_() } });
  if (r.getResponseCode() === 404) return null;
  if (r.getResponseCode() !== 200) throw new Error('Firestore ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
  const f = JSON.parse(r.getContentText()).fields || {}, o = {};
  Object.keys(f).forEach(k => {
    const v = f[k];
    o[k] = 'stringValue' in v ? v.stringValue : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue : 'booleanValue' in v ? v.booleanValue : null;
  });
  return o;
}
function escribirFs_(ruta, obj) {
  const f = {};
  Object.keys(obj).forEach(k => {
    const v = obj[k];
    f[k] = typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v === null || v === undefined ? '' : v) };
  });
  const r = UrlFetchApp.fetch(FS_ADZ + '/' + ruta, {
    method: 'patch', muteHttpExceptions: true, contentType: 'application/json', payload: JSON.stringify({ fields: f }),
    headers: { Authorization: 'Bearer ' + tokenFb_() },
  });
  if (r.getResponseCode() >= 300) throw new Error('Firestore ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
}
function tokenFb_() {
  const cache = CacheService.getScriptCache();
  const g = cache.get('token_fb'); if (g) return g;
  const txt = PropertiesService.getScriptProperties().getProperty('FIREBASE_SERVICE_ACCOUNT');
  if (!txt) throw new Error('Falta la propiedad FIREBASE_SERVICE_ACCOUNT del script.');
  const sa = JSON.parse(txt), ahora = Math.floor(Date.now() / 1000);
  const b64 = o => Utilities.base64EncodeWebSafe(typeof o === 'string' ? o : JSON.stringify(o)).replace(/=+$/, '');
  const cab = b64({ alg: 'RS256', typ: 'JWT' });
  const dat = b64({ iss: sa.client_email, aud: 'https://oauth2.googleapis.com/token', iat: ahora, exp: ahora + 3600,
    scope: 'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/datastore' });
  const firma = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(cab + '.' + dat, sa.private_key)).replace(/=+$/, '');
  const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: cab + '.' + dat + '.' + firma } });
  if (r.getResponseCode() !== 200) throw new Error('No se pudo entrar con la cuenta de servicio: ' + r.getContentText().slice(0, 300));
  const t = JSON.parse(r.getContentText()).access_token;
  cache.put('token_fb', t, 3000);
  return t;
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
