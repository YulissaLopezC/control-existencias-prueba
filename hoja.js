// Hoja para imprimir o «Guardar como PDF», con vista previa a pantalla completa dentro de la app.
// La usan los informes de Almacén (usa los mismos estilos #veh-print / .vp-* que la hoja de Taller).
// abrirHoja({ titulo, html }): html es el contenido de la hoja (cabecera, tablas, fotos…).

const ESC = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// En el iPhone el aviso «afterprint» llega antes de que el teléfono prepare la impresión; si en ese
// momento se quitaba el modo impresión, salía impresa la pantalla (como una captura). Por eso el modo
// impresión (que solo actúa al imprimir) se pone al abrir la hoja y se quita solo al cerrarla, y se
// espera a que la pantalla esté lista antes de abrir el cuadro de impresión.
const listoParaImprimir = () => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(ok, 60))));

export function cerrarHoja() {
  const el = document.getElementById('veh-print'); if (el) el.remove();
  document.body.classList.remove('veh-hoja-abierta', 'veh-imprimir');
}

// html puede ser texto o una promesa que lo devuelve (mientras llega se ve «Preparando la hoja…»).
export async function abrirHoja({ titulo, html }) {
  cerrarHoja();
  const el = document.createElement('div');
  el.id = 'veh-print'; el.className = 'abierta';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', titulo || 'Hoja');
  el.innerHTML = `<div class="vp-barra vp-arriba"><b>${ESC(titulo || 'Hoja')}</b><button type="button" class="vp-x" data-hoja-cerrar aria-label="Cerrar">✕</button></div>
    <div class="vp-hoja"><p class="vp-cargando">Preparando la hoja…</p></div>
    <div class="vp-barra vp-abajo"><button type="button" class="btn veh-verde" data-hoja-imprimir disabled>🖨️ Imprimir / Guardar PDF</button><button type="button" class="btn ghost" data-hoja-cerrar>Cerrar</button></div>`;
  document.body.appendChild(el); document.body.classList.add('veh-hoja-abierta', 'veh-imprimir');
  let contenido;
  try { contenido = await html; }
  catch (e) { console.error(e); contenido = '<p class="vp-cargando">No se pudo preparar la hoja. Revisa la conexión.</p>'; }
  if (!el.isConnected) return;
  el.querySelector('.vp-hoja').innerHTML = contenido;
  await Promise.all([...el.querySelectorAll('img')].map(i => i.complete ? null : new Promise(ok => { i.onload = i.onerror = ok; })));
  const b = el.querySelector('[data-hoja-imprimir]'); if (b) b.disabled = false;
}

async function imprimir() {
  document.body.classList.add('veh-imprimir');
  await listoParaImprimir();
  if (document.getElementById('veh-print')) print();
}

document.addEventListener('click', e => {
  if (e.target.closest('[data-hoja-cerrar]')) { cerrarHoja(); return; }
  if (e.target.closest('[data-hoja-imprimir]')) imprimir();
});
addEventListener('keydown', e => { if (e.key === 'Escape' && document.querySelector('#veh-print [data-hoja-cerrar]')) cerrarHoja(); });
