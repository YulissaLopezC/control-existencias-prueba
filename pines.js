// PIN de chóferes en Oficina → Usuarios (05/12/2026).
// Oficina puede VER y CAMBIAR el PIN de cada chófer. Todo pasa por el script «Gestor de PIN»
// (automatico/gestor-pines.gs), que comprueba que quien pide es de oficina, anota quién vio o cambió
// cada PIN y, al cambiarlo, cierra la sesión del chófer en su celular.
// Los PIN NO se guardan en «usuarios» (esa lista la puede leer cualquiera): van en «pines», que nadie
// lee desde la app; y el registro en «pines_registro», que solo lee oficina (sin el PIN).
//
// Módulo aparte: app.js solo llama a pinFila() al pintar la lista de Usuarios. Mientras PINES_URL
// esté vacía no se ve nada nuevo (la app queda exactamente igual que antes).
import { DEMO, db, auth, doc, collection, onSnapshot, query, orderBy, limit, onAuthStateChanged, signOut } from './fb.js?v=29'; // misma versión que app.js

// URL de la aplicación web del script «Gestor de PIN». Vacía = función apagada.
const PINES_URL = 'https://script.google.com/macros/s/AKfycbzjc0r56rH81zzBq6r9e-I9KK0DyH1jrQfx4J7m-k3_TorpXM_SCVf6rnZ29HspVur1/exec';

const ZONA = 'Atlantic/Canary';
const OCULTO = '••••••';
const VISIBLE_MS = 30000; // un PIN visto se vuelve a tapar solo a los 30 s

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const activo = () => !!PINES_URL || DEMO;

let vistos = {};          // uid → PIN visible ahora mismo
let nombres = {};         // uid → nombre (para el recuadro y los avisos)
let pinsDemo = {};        // versión de prueba: el PIN de prueba de cada chófer
let registro = [];        // últimos movimientos (solo oficina)
let regUnsub = null, montado = false;

/* ---------- lo que pinta app.js en cada fila de Usuarios ---------- */
export function pinFila(uid, u, yo) {
  if (!activo() || !yo || yo.rol !== 'oficina' || !u || u.rol !== 'chofer' || u.sinLogin) return '';
  montar();
  nombres[uid] = u.nombre || uid;
  if (u.pinDemo) pinsDemo[uid] = u.pinDemo;
  return `<span class="pin-z" data-pin-uid="${esc(uid)}">${contenido(uid)}</span>`;
}
function contenido(uid) {
  const v = vistos[uid];
  return `<span class="pin-et">PIN</span> <b class="pin-v">${esc(v || OCULTO)}</b>
    <button type="button" class="pin-b" data-pin-ver="${esc(uid)}" aria-label="${v ? 'Ocultar' : 'Ver'} PIN de ${esc(nombres[uid])}">${ICO_OJO}<span>${v ? 'Ocultar' : 'Ver'}</span></button>
    <button type="button" class="pin-b pin-b2" data-pin-cambiar="${esc(uid)}" aria-label="Cambiar PIN de ${esc(nombres[uid])}">${ICO_LAPIZ}<span>Cambiar</span></button>`;
}
function repintar(uid) {
  document.querySelectorAll(`.pin-z[data-pin-uid="${CSS.escape(uid)}"]`).forEach(el => el.innerHTML = contenido(uid));
}

/* ---------- llamada al script ---------- */
async function pedir(datos) {
  const u = auth.currentUser; if (!u) throw new Error('Tu sesión se cerró. Vuelve a entrar.');
  const token = await u.getIdToken();
  let r;
  try { r = await fetch(PINES_URL, { method: 'POST', body: JSON.stringify({ token, ...datos }) }); }
  catch (e) { throw new Error('No hay conexión. Inténtalo de nuevo.'); }
  const j = await r.json().catch(() => ({ ok: false, error: 'Respuesta no válida del servidor.' }));
  if (!j.ok) throw new Error(j.error || 'No se pudo hacer.');
  return j;
}

/* ---------- Ver / Ocultar ---------- */
const temporizador = {};
async function verPin(uid, btn) {
  if (vistos[uid]) { delete vistos[uid]; clearTimeout(temporizador[uid]); repintar(uid); return; }
  btn.disabled = true;
  try {
    let pin;
    if (DEMO) { pin = pinsDemo[uid]; if (!pin) throw new Error('Este chófer no tiene PIN de prueba.'); }
    else pin = (await pedir({ accion: 'ver', uid })).pin;
    vistos[uid] = pin; repintar(uid);
    clearTimeout(temporizador[uid]);
    temporizador[uid] = setTimeout(() => { delete vistos[uid]; repintar(uid); }, VISIBLE_MS);
  } catch (e) { aviso(e.message); btn.disabled = false; }
}

/* ---------- Cambiar (recuadro) ---------- */
let editando = null;
function abrirCambio(uid) {
  editando = uid;
  const m = $m();
  m.querySelector('#pin-m-nombre').textContent = nombres[uid] || uid;
  m.querySelector('#pin-m-form').hidden = false; m.querySelector('#pin-m-hecho').hidden = true;
  m.querySelector('#pin-m-err').hidden = true;
  const inp = m.querySelector('#pin-m-in'); inp.value = '';
  m.querySelector('#pin-m-ok').disabled = false; m.querySelector('#pin-m-ok').textContent = 'Guardar PIN';
  m.hidden = false; setTimeout(() => inp.focus(), 50);
}
function cerrarCambio() { editando = null; $m().hidden = true; }
async function guardarCambio() {
  const m = $m(), uid = editando; if (!uid) return;
  const pin = m.querySelector('#pin-m-in').value.replace(/\D/g, '');
  const err = m.querySelector('#pin-m-err'), ok = m.querySelector('#pin-m-ok');
  err.hidden = true;
  if (!/^\d{6}$/.test(pin)) { err.textContent = 'El PIN debe tener 6 números.'; err.hidden = false; return; }
  if (DEMO) { err.textContent = 'En la versión de prueba no se cambian los PIN.'; err.hidden = false; return; }
  ok.disabled = true; ok.textContent = 'Guardando…';
  try {
    await pedir({ accion: 'cambiar', uid, pin });
    if (vistos[uid]) { vistos[uid] = pin; repintar(uid); }
    m.querySelector('#pin-m-nuevo').textContent = pin;
    m.querySelector('#pin-m-nombre2').textContent = nombres[uid] || uid;
    m.querySelector('#pin-m-form').hidden = true; m.querySelector('#pin-m-hecho').hidden = false;
  } catch (e) { err.textContent = e.message; err.hidden = false; ok.disabled = false; ok.textContent = 'Guardar PIN'; }
}
function $m() { return document.getElementById('pin-modal'); }

/* ---------- registro (debajo de la lista de Usuarios) ---------- */
function suscribirRegistro() {
  if (regUnsub || DEMO) return;
  regUnsub = onSnapshot(query(collection(db, 'pines_registro'), orderBy('ts', 'desc'), limit(3)), s => {
    registro = s.docs.map(d => d.data()); pintarRegistro();
  }, e => { console.error('Registro de PIN', e); });
}
function pintarRegistro() {
  const box = document.getElementById('pin-reg'); if (!box) return;
  const fila = r => {
    const f = new Date(Number(r.ts) || 0);
    const hoy = f.toLocaleDateString('en-CA', { timeZone: ZONA }) === new Date().toLocaleDateString('en-CA', { timeZone: ZONA });
    const cuando = hoy ? 'hoy ' + f.toLocaleTimeString('es-ES', { timeZone: ZONA, hour: '2-digit', minute: '2-digit' })
      : f.toLocaleDateString('es-ES', { timeZone: ZONA, day: '2-digit', month: '2-digit' }) + ' ' + f.toLocaleTimeString('es-ES', { timeZone: ZONA, hour: '2-digit', minute: '2-digit' });
    const que = r.accion === 'cambiar' ? 'cambió el PIN de' : 'vio el PIN de';
    return `<li><span class="pin-h">${esc(cuando)}</span> ${esc(r.porNombre || r.por)} ${que} ${esc(r.nombre || r.uid)}${r.accion === 'cambiar' ? ' (sesión cerrada)' : ''}</li>`;
  };
  box.innerHTML = `<span class="lbl">Registro de PIN</span>` + (registro.length ? `<ul class="pin-reg-l">${registro.map(fila).join('')}</ul>` : '<p class="small">Todavía no hay movimientos.</p>')
    + '<p class="small">Queda quién vio o cambió cada PIN y cuándo. El PIN nunca se apunta aquí.</p>';
}

/* ---------- montar una sola vez (estilos, recuadro, registro, clics) ---------- */
function montar() {
  if (montado) return; montado = true;
  const st = document.createElement('style'); st.textContent = CSS_PIN; document.head.appendChild(st);
  const m = document.createElement('div'); m.id = 'pin-modal'; m.className = 'pin-modal'; m.hidden = true; m.innerHTML = HTML_MODAL;
  document.body.appendChild(m);
  m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-pin-cerrar]')) cerrarCambio(); });
  m.querySelector('#pin-m-gen').addEventListener('click', () => {
    const a = new Uint32Array(1); crypto.getRandomValues(a);
    m.querySelector('#pin-m-in').value = String(100000 + (a[0] % 900000)); m.querySelector('#pin-m-err').hidden = true;
  });
  m.querySelector('#pin-m-in').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); });
  m.querySelector('#pin-m-form').addEventListener('submit', e => { e.preventDefault(); guardarCambio(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !m.hidden) cerrarCambio(); });
  document.addEventListener('click', e => {
    const v = e.target.closest('[data-pin-ver]'); if (v) { verPin(v.dataset.pinVer, v); return; }
    const c = e.target.closest('[data-pin-cambiar]'); if (c) abrirCambio(c.dataset.pinCambiar);
  });
  const ul = document.getElementById('usuarios');
  if (ul && !document.getElementById('pin-reg')) {
    const box = document.createElement('div'); box.id = 'pin-reg'; box.className = 'pin-reg';
    ul.insertAdjacentElement('afterend', box);
    if (DEMO) box.innerHTML = '<p class="small">Versión de prueba: «Ver» enseña el PIN de prueba; los PIN no se cambian y no hay registro.</p>';
  }
  suscribirRegistro(); pintarRegistro();
}
function aviso(t) {
  const el = document.getElementById('toast'); if (!el) { alert(t); return; }
  el.textContent = t; el.hidden = false; clearTimeout(aviso.t); aviso.t = setTimeout(() => el.hidden = true, 3500);
}

/* ---------- cierre de sesión del chófer cuando oficina le cambia el PIN ---------- */
// El script deja en su ficha «sesionCerradaTs». Si el chófer entró ANTES de esa hora, se le saca.
let fichaUnsub = null;
if (!DEMO && PINES_URL) onAuthStateChanged(auth, u => {
  if (fichaUnsub) { fichaUnsub(); fichaUnsub = null; }
  if (!u) { if (regUnsub) { regUnsub(); regUnsub = null; registro = []; } vistos = {}; return; }
  fichaUnsub = onSnapshot(doc(db, 'usuarios', u.uid), s => {
    const t = s.exists() ? Number(s.data().sesionCerradaTs || 0) : 0;
    const entro = Date.parse((u.metadata && u.metadata.lastSignInTime) || '') || 0;
    if (t && entro && t > entro) {
      signOut(auth).then(() => aviso('Oficina cambió tu PIN. Entra de nuevo con el PIN nuevo.')).catch(console.error);
    }
  }, () => { });
});

/* ---------- piezas fijas ---------- */
const ICO_OJO = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const ICO_LAPIZ = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
const HTML_MODAL = `
<div class="pin-dlg" role="dialog" aria-modal="true" aria-labelledby="pin-m-tit">
  <form id="pin-m-form" novalidate>
    <h2 id="pin-m-tit">Cambiar PIN · <span id="pin-m-nombre"></span></h2>
    <p class="small">PIN nuevo de 6 números. El anterior deja de servir y se cierra su sesión en el celular.</p>
    <label class="lbl" for="pin-m-in">PIN nuevo</label>
    <input id="pin-m-in" class="field pin-in" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="${OCULTO}">
    <button type="button" class="pin-gen" id="pin-m-gen">Generar uno al azar</button>
    <p class="pin-err" id="pin-m-err" role="alert" hidden></p>
    <div class="pin-acc"><button type="button" class="pin-sec" data-pin-cerrar>Cancelar</button><button type="submit" class="pin-pri" id="pin-m-ok">Guardar PIN</button></div>
  </form>
  <div id="pin-m-hecho" hidden>
    <div class="pin-okbox">✓ PIN cambiado</div>
    <p>Nuevo PIN de <b id="pin-m-nombre2"></b>:</p>
    <p class="pin-grande" id="pin-m-nuevo"></p>
    <p class="small">Pásaselo al chófer. Su sesión en el celular se cerró: tendrá que entrar de nuevo con este PIN.</p>
    <button type="button" class="pin-pri" data-pin-cerrar>Listo</button>
  </div>
</div>`;
const CSS_PIN = `
.pin-z{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px;font-size:.85rem;color:var(--muted)}
.pin-v{font-family:var(--f-mono);color:var(--fg);letter-spacing:.12em;min-width:6.5ch}
.pin-b{display:inline-flex;align-items:center;gap:5px;min-height:40px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--surface-2);color:var(--fg);font-weight:600;font-size:.85rem}
.pin-b2{border-color:var(--accent);background:var(--surface);color:var(--accent)}
.pin-b:disabled{opacity:.6}
.usuarios>li:has(.pin-z){padding-bottom:8px;border-bottom:1px solid var(--line)}
.pin-reg{margin-top:12px}
.pin-reg-l{list-style:none;margin:0 0 4px;padding:0;display:grid;gap:4px;font-size:.88rem}
.pin-h{font-family:var(--f-mono);font-size:.8rem;color:var(--muted);margin-right:4px}
.pin-modal{position:fixed;inset:0;z-index:70;background:rgba(10,16,22,.55);display:flex;justify-content:center;align-items:flex-start;padding:max(90px,env(safe-area-inset-top,0px)) 16px 16px;overflow-y:auto}
.pin-dlg{width:100%;max-width:340px;background:var(--surface);color:var(--fg);border-radius:14px;padding:16px;box-shadow:0 8px 24px rgba(0,0,0,.25)}
.pin-dlg form,#pin-m-hecho{display:grid;gap:10px}
.pin-dlg h2{margin:0;font-family:var(--f-label);font-weight:700;font-size:1.15rem;line-height:1.2;text-transform:uppercase;letter-spacing:.02em}
.pin-dlg p{margin:0}
.pin-dlg .lbl{margin:0}
.pin-in{font-family:var(--f-mono);font-size:1.25rem;letter-spacing:.25em;text-align:center}
.pin-gen{justify-self:center;min-height:40px;border:0;background:none;color:var(--accent);font-weight:600;text-decoration:underline}
.pin-err{color:var(--bad);font-weight:600;font-size:.9rem}
.pin-acc{display:flex;gap:8px}
.pin-acc>*{flex:1}
.pin-pri,.pin-sec{min-height:44px;border-radius:10px;font-weight:700}
.pin-pri{border:0;background:var(--accent);color:var(--accent-fg)}
.pin-pri:disabled{opacity:.6}
.pin-sec{border:1px solid var(--line);background:var(--surface);color:var(--fg);font-weight:600}
.pin-okbox{background:var(--ok-bg);color:var(--ok);border-radius:10px;padding:10px 12px;font-weight:700}
.pin-grande{font-family:var(--f-mono);font-weight:600;font-size:1.8rem;letter-spacing:.2em;text-align:center}
`;
