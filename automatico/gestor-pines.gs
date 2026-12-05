/**
 * Gestor de PIN — Control de existencias (Distribuciones Antonio Viña)
 *
 * Deja que OFICINA vea y cambie el PIN de los chóferes desde la app (Oficina → Usuarios).
 * Es un script aparte: no tiene nada que ver con lector-albaranes.gs ni con vigilante-google.gs.
 *
 * Qué hace en cada petición:
 *   1. Comprueba la sesión de Firebase de quien pide y que su ficha en «usuarios» tenga rol «oficina».
 *   2. Solo trabaja con chóferes (nunca con los PIN de oficina, que siguen en los secretos de GitHub).
 *   3. Ver:     lee el PIN de «pines/{uid}» y lo devuelve.
 *      Cambiar: pone el PIN nuevo como contraseña del chófer en Firebase Authentication, cierra sus
 *               sesiones abiertas, guarda la copia en «pines/{uid}» y marca «sesionCerradaTs» en su ficha
 *               (la app del chófer lo ve y lo saca al momento).
 *   4. Anota en «pines_registro» quién vio o cambió qué PIN y cuándo (el PIN NUNCA se anota).
 * «pines» está cerrado a todo el mundo en las reglas de Firestore; este script entra con la cuenta de
 * servicio de Firebase (la misma del secreto FIREBASE_SERVICE_ACCOUNT de GitHub), que no pasa por las reglas.
 *
 * Instalación (una sola vez):
 *   1. script.google.com → Proyecto nuevo → llamarlo «Gestor de PIN».
 *   2. Borrar lo que haya y pegar este archivo entero. Guardar.
 *   3. Configuración del proyecto (rueda) → Propiedades de la secuencia de comandos → Añadir:
 *        FIREBASE_SERVICE_ACCOUNT = el JSON completo de la cuenta de servicio (el mismo contenido del
 *        secreto FIREBASE_SERVICE_ACCOUNT de GitHub; Firebase → Configuración del proyecto →
 *        Cuentas de servicio → Generar nueva clave privada). Nunca en el repo ni por chat.
 *   4. Elegir la función probar → Ejecutar. Aceptar los permisos que pide Google.
 *      En «Registro de ejecución» debe salir «Conexión OK: N usuarios».
 *   5. Implementar → Nueva implementación → tipo «Aplicación web»:
 *        Ejecutar como: Yo
 *        Quién tiene acceso: Cualquier usuario
 *      → Implementar → copiar la «URL de la aplicación web» y pasarla para ponerla en la app (pines.js).
 *   («Cualquier usuario» es necesario para que la app llegue al script; la seguridad la dan la
 *    comprobación de sesión y de rol oficina que hace el propio script.)
 * Si se cambia el código: Implementar → Gestionar implementaciones → editar (lápiz) →
 * Versión: «Nueva versión» → Implementar. Así la URL sigue siendo la misma.
 *
 * La app envía (como texto, para evitar problemas de CORS):
 *   Ver:     { token, accion: 'ver', uid: 'u-jlara' }               → { ok: true, pin: '123456' }
 *   Cambiar: { token, accion: 'cambiar', uid: 'u-jlara', pin: '654321' } → { ok: true }
 *   Si algo falla: { ok: false, error: 'texto' }
 */

// Clave pública del proyecto Firebase (la misma de firebase-config.js; no es secreta).
const FIREBASE_API_KEY = 'AIzaSyDHL0jepTCOBG3MgkEgb7H4A1OIsr-nLR0';
const FIREBASE_PROYECTO = 'control-existencias';
const FS = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROYECTO}/databases/(default)/documents`;

/** La app comprueba con esto que el script responde. */
function doGet() {
  return json_({ ok: true, servicio: 'gestor-pines' });
}

function doPost(e) {
  try {
    const p = JSON.parse((e && e.postData && e.postData.contents) || '{}');

    // 1. ¿Quién pide? Sesión válida y rol oficina.
    const yoUid = comprobarSesion_(p.token);
    if (!yoUid) return json_({ ok: false, error: 'Sesión no válida. Sal y vuelve a entrar en la app.' });
    const yo = leerDoc_('usuarios/' + yoUid);
    if (!yo || yo.rol !== 'oficina') return json_({ ok: false, error: 'Solo oficina puede ver o cambiar los PIN.' });

    // 2. ¿De quién? Solo chóferes con cuenta.
    const uid = String(p.uid || '');
    if (!/^u-[a-z0-9-]{1,40}$/.test(uid)) return json_({ ok: false, error: 'Usuario no válido.' });
    const ch = leerDoc_('usuarios/' + uid);
    if (!ch || ch.rol !== 'chofer' || ch.sinLogin) return json_({ ok: false, error: 'Solo se pueden ver o cambiar los PIN de los chóferes.' });
    const quien = { por: yoUid, porNombre: yo.nombre || yoUid, uid, nombre: ch.nombre || uid };

    if (p.accion === 'ver') {
      const g = leerDoc_('pines/' + uid);
      if (!g || !/^\d{6}$/.test(String(g.pin || ''))) return json_({ ok: false, error: `${quien.nombre} aún no tiene el PIN guardado. Usa «Cambiar» para ponerle uno nuevo.` });
      anotar_('ver', quien);
      return json_({ ok: true, pin: String(g.pin) });
    }

    if (p.accion === 'cambiar') {
      const pin = String(p.pin || '');
      if (!/^\d{6}$/.test(pin)) return json_({ ok: false, error: 'El PIN debe tener 6 números.' });
      const ahora = Date.now();
      // Contraseña nueva + cierre de las sesiones abiertas (validSince = ahora, en segundos).
      cambiarClave_(uid, pin, Math.floor(ahora / 1000));
      escribirDoc_('pines/' + uid, { pin, ts: ahora, por: yoUid, porNombre: quien.porNombre });
      actualizarCampos_('usuarios/' + uid, { sesionCerradaTs: ahora });
      anotar_('cambiar', quien);
      return json_({ ok: true });
    }

    return json_({ ok: false, error: 'Acción no válida.' });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'No se pudo hacer: ' + (err && err.message ? err.message : err) });
  }
}

/** Prueba de instalación: ejecutar a mano desde el editor. */
function probar() {
  tokenAdmin_();
  const r = pedir_('get', FS + '/usuarios?pageSize=50');
  const n = (JSON.parse(r).documents || []).length;
  console.log('Conexión OK: ' + n + ' usuarios');
}

/* ---------- registro ---------- */
function anotar_(accion, q) {
  pedir_('post', FS + '/pines_registro', { fields: campos_({ accion, uid: q.uid, nombre: q.nombre, por: q.por, porNombre: q.porNombre, ts: Date.now() }) });
}

/* ---------- Firebase Authentication (con la cuenta de servicio) ---------- */
function cambiarClave_(uid, pin, validSince) {
  pedir_('post', `https://identitytoolkit.googleapis.com/v1/projects/${FIREBASE_PROYECTO}/accounts:update`,
    { localId: uid, password: pin, validSince: String(validSince) });
}

// Comprueba el token de sesión de Firebase. Devuelve el uid del usuario o null.
function comprobarSesion_(token) {
  if (!token) return null;
  const r = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + FIREBASE_API_KEY, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ idToken: String(token) }),
  });
  if (r.getResponseCode() !== 200) return null;
  const u = (JSON.parse(r.getContentText()).users || [])[0];
  return u && !u.disabled ? u.localId : null;
}

/* ---------- Firestore (API REST, con la cuenta de servicio) ---------- */
function leerDoc_(ruta) {
  const r = UrlFetchApp.fetch(FS + '/' + ruta, { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + tokenAdmin_() } });
  if (r.getResponseCode() === 404) return null;
  if (r.getResponseCode() !== 200) throw new Error('Firestore ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
  return valores_(JSON.parse(r.getContentText()).fields || {});
}
function escribirDoc_(ruta, obj) { pedir_('patch', FS + '/' + ruta, { fields: campos_(obj) }); }
function actualizarCampos_(ruta, obj) {
  const mask = Object.keys(obj).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  pedir_('patch', FS + '/' + ruta + '?' + mask + '&currentDocument.exists=true', { fields: campos_(obj) });
}
function campos_(obj) {
  const f = {};
  Object.keys(obj).forEach(k => {
    const v = obj[k];
    f[k] = typeof v === 'number' ? { integerValue: String(Math.round(v)) } : typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v) };
  });
  return f;
}
function valores_(fields) {
  const o = {};
  Object.keys(fields).forEach(k => {
    const v = fields[k];
    o[k] = 'stringValue' in v ? v.stringValue : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue
      : 'booleanValue' in v ? v.booleanValue : null;
  });
  return o;
}
function pedir_(metodo, url, cuerpo) {
  const op = { method: metodo, muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + tokenAdmin_() } };
  if (cuerpo) { op.contentType = 'application/json'; op.payload = JSON.stringify(cuerpo); }
  const r = UrlFetchApp.fetch(url, op);
  if (r.getResponseCode() >= 300) throw new Error('Google ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
  return r.getContentText();
}

/* ---------- token de la cuenta de servicio (se guarda 50 min) ---------- */
function tokenAdmin_() {
  const cache = CacheService.getScriptCache();
  const guardado = cache.get('token_admin');
  if (guardado) return guardado;
  const txt = PropertiesService.getScriptProperties().getProperty('FIREBASE_SERVICE_ACCOUNT');
  if (!txt) throw new Error('Falta la propiedad FIREBASE_SERVICE_ACCOUNT del script.');
  const sa = JSON.parse(txt);
  const ahora = Math.floor(Date.now() / 1000);
  const b64 = o => Utilities.base64EncodeWebSafe(typeof o === 'string' ? o : JSON.stringify(o)).replace(/=+$/, '');
  const cabecera = b64({ alg: 'RS256', typ: 'JWT' });
  const datos = b64({
    iss: sa.client_email, aud: 'https://oauth2.googleapis.com/token', iat: ahora, exp: ahora + 3600,
    scope: 'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit',
  });
  const firma = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(cabecera + '.' + datos, sa.private_key)).replace(/=+$/, '');
  const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: cabecera + '.' + datos + '.' + firma },
  });
  if (r.getResponseCode() !== 200) throw new Error('No se pudo entrar con la cuenta de servicio: ' + r.getContentText().slice(0, 300));
  const token = JSON.parse(r.getContentText()).access_token;
  cache.put('token_admin', token, 3000);
  return token;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
