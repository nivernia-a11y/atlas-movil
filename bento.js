/* Atlas móvil · Portada: casillas con lo importante. Cada casilla enseña lo que la app ya sabe (o las mismas cuentas
   del Sentimiento y las ballenas) y al tocarla abre la hoja de siempre. No avisa ni decide nada. */
(function (global) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  const f = (x, d) => Number(x).toLocaleString('es-ES', {minimumFractionDigits: d, maximumFractionDigits: d});
  const ZONAS = {2: 'Muy alcista', 1: 'Alcista', 0: 'Neutral', '-1': 'Bajista', '-2': 'Muy bajista'};
  let o = null, hoja = null, reloj = 0, pedida = '', senti, bal;

  const texto = id => { const e = $(id); return e ? e.textContent.trim() : ''; };
  const cambia = (n, h) => { if (n && n.dataset.h !== h) { n.dataset.h = h; n.innerHTML = h; } };  // solo se repinta lo que cambia
  function pon(c, dato, estado, tono) {
    cambia(hoja.querySelector(`[data-d="${c}"]`), dato);
    const e = hoja.querySelector(`[data-s="${c}"]`); cambia(e, esc(estado)); e.className = 'est ' + (tono || '');
  }
  // lo que dicen los botones de arriba (semáforo, freno y C3): se copia su texto y su color
  function espejo(c, id) {
    const b = $(id), t = b ? (b.querySelector('span') || b).textContent.trim() : '', cl = b ? b.className : '';
    const tono = /rojo/.test(cl) ? 'mal' : /verde|dentro/.test(cl) ? 'bien' : /cerca|fuera/.test(cl) ? 'ojo' : '';
    pon(c, '', t || 'Sin datos', tono);
    if (c === 'c3' && b && b.querySelector('b')) cambia(hoja.querySelector('[data-d="c3"]'), esc(b.querySelector('b').textContent.replace('C3', '').trim()));
    if (c === 'dia') cambia(hoja.querySelector('[data-d="dia"]'), tono === 'mal' ? 'Día rojo' : tono === 'bien' ? 'Día verde' : '—');
  }
  const barra = (v, color) => `<span class="bBar"><i style="width:${Math.max(0, Math.min(100, v))}%;background:${color}"></i></span>`;

  function pintar() {
    if (!hoja || !hoja.classList.contains('on')) return;
    const m = o.moneda();
    cambia(hoja.querySelector('#bNombre'), esc(texto('nombreTxt')));
    const v = $('var');
    cambia(hoja.querySelector('#bPrecio'), `${esc(texto('ult'))}<small style="color:${v && v.style.color || 'inherit'}">${esc(texto('var'))}</small>`);
    const chips = [...document.querySelectorAll('#monedas button')];
    cambia(hoja.querySelector('.bMon'), chips.map((b, i) => `<button type="button" class="chip" data-m="${i}" aria-pressed="${b.getAttribute('aria-pressed') === 'true'}">${esc(b.textContent.trim())}</button>`).join(''));
    espejo('dia', 'semBtn'); espejo('fr', 'frBtn'); espejo('c3', 'c3Btn');
    // próxima noticia: la misma cuenta atrás que la fila de encima del gráfico (noticias.js)
    const nt = $('ntBtn'), q = x => nt.querySelector(x);
    if (nt) pon('nt', esc(q('em').textContent || '—'), `${q('u').hidden ? '' : '⚠ '}${q('b').textContent} · ${q('span').textContent}`, nt.classList.contains('pronto') || !q('u').hidden ? 'ojo' : '');
    if (pedida !== m.s) { pedida = m.s; senti = bal = undefined; leer(m); }
    const u = senti;
    pon('senti', u && u.puntuacion !== null ? (u.puntuacion > 0 ? '+' : '') + f(u.puntuacion, 0) : '—',
      u === undefined ? 'Calculando…' : u ? `${ZONAS[u.zona]} · 1h` : 'Sin datos ahora', u ? (u.zona > 0 ? 'bien' : u.zona < 0 ? 'mal' : '') : '');
    const r = bal && bal.estado === 'ok' ? bal.resumen : null;
    pon('bal', r ? `<span class="bDos"><span><span class="dato">${f(r.grandes, 0)} %</span>grandes en largo${barra(r.grandes, '#22e6d8')}</span><span><span class="dato">${f(r.multitud, 0)} %</span>multitud en largo${barra(r.multitud, '#8a94a3')}</span></span>` : '',
      r ? r.texto : bal === undefined ? 'Cargando…' : 'Sin datos ahora', r ? (r.tono > 0 ? 'bien' : r.tono < 0 ? 'mal' : '') : '');
  }
  function leer(m) {  // cada fuente por su cuenta; si cambió la moneda entretanto, se tira la respuesta
    const vale = () => pedida === m.s;
    if (global.AtlasSentimiento) AtlasSentimiento.lectura(o.pedir, m).then(x => { if (vale()) { senti = x; pintar(); } });
    if (global.AtlasBallenas) AtlasBallenas.cargar(o.pedir, m.s).then(x => { if (vale()) { bal = x; pintar(); } });
  }

  const ICO = {nt: 'M4 5h16v15H4zM4 10h16M8 3v4M16 3v4', dia: 'M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2 2M16.4 16.4l2 2M5.6 18.4l2-2M16.4 7.6l2-2M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
    senti: 'M4 17a8 8 0 1 1 16 0M12 17l4-6', c3: 'M4 18l5-6 4 3 7-9M16 6h4v4', bal: 'M3 13c0-4 4-6 8-6 5 0 7 3 7 6 0 3-3 5-7 5-5 0-8-2-8-5ZM18 12c1-1 2-3 3-3M7.5 12h.01',
    fr: 'M12 3l8 3v6c0 4.5-3.4 7.7-8 9-4.6-1.3-8-4.5-8-9V6ZM9 12l2 2 4-4', al: 'M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15ZM10 21h4'};
  const cas = (c, nombre, abre, clase) => `<button type="button" class="bCas ${clase || ''}" data-abre="${abre}"><span class="bIco"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICO[c]}"/></svg></span><b>${nombre}</b><span class="dato" data-d="${c}"></span><span class="est" data-s="${c}"></span></button>`;
  function crear() {
    const d = document.createElement('div');
    d.id = 'bento'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-label', 'Portada'); d.tabIndex = -1;
    d.innerHTML = `<div id="bentoMalla" aria-hidden="true"></div><div class="bGrid">
      <section class="bHero"><div><h2 id="bNombre"></h2><div class="bPrecio" id="bPrecio"></div></div><div class="bMon" role="group" aria-label="Moneda"></div>
        <button type="button" class="bTecla" id="bCerrar">Ver el gráfico</button></section>
      ${cas('nt', 'Próxima noticia', 'ntBtn', 'toda')}${cas('dia', 'Semáforo diario', 'semBtn', 'ancha')}${cas('senti', 'Sentimiento', 'sentBtn')}${cas('c3', 'C3 como base', 'c3Btn')}
      ${cas('bal', 'Ballenas', 'sentBtn', 'ancha')}${cas('fr', 'Freno de pérdidas', 'frBtn')}${cas('al', 'Alertas', 'alertaBtn')}
      <p class="bPie">Velas cerradas. Todo esto es contexto: la decisión de entrar sigue siendo tuya.</p></div>`;
    document.body.appendChild(d);
    d.addEventListener('click', e => {
      const c = e.target.closest('[data-abre]'), m = e.target.closest('[data-m]');
      if (e.target.closest('#bCerrar')) cerrar();
      else if (m) { const b = document.querySelectorAll('#monedas button')[+m.dataset.m]; if (b) b.click(); pintar(); }
      else if (c) { cerrar(); const b = $(c.dataset.abre); if (b) b.click(); }
    });
    d.addEventListener('keydown', e => { if (e.key === 'Escape') cerrar(); });
    // parallax: solo al desplazar, un cálculo por fotograma
    let cuadro = 0; const quieto = matchMedia('(prefers-reduced-motion: reduce)'), malla = d.querySelector('#bentoMalla');
    d.addEventListener('scroll', () => { cuadro = cuadro || requestAnimationFrame(() => { cuadro = 0;
      if (!quieto.matches) malla.style.transform = `translate3d(0,${-Math.min(d.scrollTop * .08, 30)}px,0)`; }); }, {passive: true});
    return d;
  }
  function abrir() {
    if (!hoja) hoja = crear();
    hoja.classList.add('on'); pedida = ''; pintar(); hoja.focus({preventScroll: true});
    clearInterval(reloj); reloj = setInterval(() => { if (!document.hidden) pintar(); }, 1000);  // solo con la Portada abierta
  }
  function cerrar() { clearInterval(reloj); if (hoja) hoja.classList.remove('on'); const b = $('inicioBtn'); if (b) b.focus({preventScroll: true}); }
  function iniciar(opts) { o = opts; const b = $('inicioBtn'); if (b) b.addEventListener('click', abrir); }
  global.AtlasBento = {iniciar, abrir, cerrar};
})(window);
