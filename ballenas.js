/* Atlas móvil · ballenas: cuentas grandes frente a la multitud en el perpetuo de Binance.
   Mismo cálculo que el PC (apps/features/flujos.py). Es contexto: NO mueve la aguja del Sentimiento.
     · grandes  = ratio largo/corto de POSICIONES del 20 % de cuentas con más margen
     · multitud = ratio largo/corto de CUENTAS de todo el mercado
     · divergencia = ln(grandes) − ln(multitud), y su percentil frente a los 30 días anteriores (hasta 500 h) */
(function (global) {
  'use strict';
  const HORA = 3600000, VENTANA = 720, MINIMO = 48, VALE_MS = 5 * 60000, RUTA = '/futures/data/';
  const COL = {'2': '#22e6d8', '1': '#3d9bff', '0': '#aab3c0', '-1': '#ff8a5c', '-2': '#ff4d6a'};
  // Se compara con lo HABITUAL: las grandes pueden ir menos largas que la multitud y, aun así, más de lo normal en ellas
  const TEXTOS = {'2': 'Frente a la multitud, las grandes están mucho más largas de lo habitual', '1': 'Frente a la multitud, las grandes están algo más largas de lo habitual',
    '0': 'Grandes y multitud, en su relación habitual', '-1': 'Frente a la multitud, las grandes están algo menos largas de lo habitual',
    '-2': 'Frente a la multitud, las grandes están mucho menos largas de lo habitual'};
  const guardado = new Map();
  const f = (x, d) => x === null || !isFinite(x) ? '—' : x.toLocaleString('es-ES', {minimumFractionDigits: d, maximumFractionDigits: d});

  /* ---- cálculo ---- */
  function unir(top, todos) {  // junta las dos respuestas por marca de tiempo: la última lectura de cada hora
    const m = new Map(todos.map(x => [+x.timestamp, +x.longShortRatio])), porHora = new Map();
    top.map(x => [+x.timestamp, +x.longShortRatio]).sort((a, b) => a[0] - b[0]).forEach(([t, g]) => {
      if (m.has(t)) porHora.set(Math.floor(t / HORA) * HORA, {grandes: g, multitud: m.get(t)}); });
    return [...porHora].sort((a, b) => a[0] - b[0]).map(([h, x]) => ({t: h + HORA, grandes: x.grandes, multitud: x.multitud}));
  }
  function serie(filas) {
    const out = [], hist = [];
    filas.forEach(x => {
      const g = x.grandes, m = x.multitud;
      if (!(g > 0) || !(m > 0) || !isFinite(g) || !isFinite(m)) return;
      const dv = Math.log(g) - Math.log(m), v = hist.slice(-VENTANA);
      const pct = v.length >= MINIMO ? v.reduce((a, y) => a + (y < dv ? 1 : y === dv ? 0.5 : 0), 0) / v.length : null;
      out.push({t: x.t, divergencia: dv, percentil: pct, grandes: 100 * g / (1 + g), multitud: 100 * m / (1 + m)});
      hist.push(dv);
    });
    return out;
  }
  function resumen(s) {
    if (!s.length) return null;
    const u = s[s.length - 1], p = u.percentil, antes = s.filter(x => x.t <= u.t - 24 * HORA).pop() || null;
    const tono = p === null ? 0 : p >= 0.9 ? 2 : p >= 0.7 ? 1 : p <= 0.1 ? -2 : p <= 0.3 ? -1 : 0;
    return {t: u.t, grandes: u.grandes, multitud: u.multitud, percentil: p, tono, texto: p === null ? 'Aún no hay historia para comparar' : TEXTOS[tono],
      cambio24: antes ? u.grandes - antes.grandes : null, dias: Math.round((u.t - s[0].t) / (24 * HORA))};
  }
  // pedir(ruta, moneda) es el de la página. Devuelve {estado:'ok', serie, resumen} o {estado:'error'|'sin_datos'}; nunca lanza.
  async function cargar(pedir, s) {
    const c = guardado.get(s);
    if (c && Date.now() < c.hasta) return c.dato;
    try {
      const q = `?symbol=${encodeURIComponent(s)}&period=1h&limit=500`, m = {s, fut: true};
      const [a, b] = await Promise.all([pedir(RUTA + 'topLongShortPositionRatio' + q, m), pedir(RUTA + 'globalLongShortAccountRatio' + q, m)]);
      const se = serie(unir(a, b)), r = resumen(se);
      if (!r) return {estado: 'sin_datos'};
      const dato = {estado: 'ok', serie: se, resumen: r};
      guardado.set(s, {dato, hasta: Date.now() + VALE_MS});
      return dato;
    } catch (e) { return {estado: 'error'}; }
  }

  /* ---- dibujo ---- */
  function linea(d) {  // una línea para la parte de arriba de la hoja
    if (!d) return '🐋 Ballenas: cargando…';
    if (d.estado !== 'ok') return '🐋 Ballenas: sin datos ahora';
    const r = d.resumen;
    return `🐋 Ballenas <b style="color:${COL[r.tono]}">${f(r.grandes, 0)} % en largo</b> · multitud ${f(r.multitud, 0)} %`;
  }
  function html(d, moneda) {
    const tit = `<h3 id="seBal">🐋 Ballenas · ${moneda} · no mueve la aguja</h3>`;
    if (!d) return tit + '<p class="seDim">cargando…</p>';
    if (d.estado !== 'ok') return tit + `<p class="seDim">${d.estado === 'error' ? 'Los futuros de Binance no responden en esta conexión. Cierra y vuelve a abrir para reintentar.' : 'Binance no publica este dato para esta moneda.'}</p>`;
    const r = d.resumen, barra = (v, c) => `<div style="height:8px;background:#1a212b;border-radius:5px;margin:3px 0 7px"><div style="height:8px;border-radius:5px;width:${v}%;background:${c}"></div></div>`;
    const cambio = r.cambio24 === null ? '—' : (r.cambio24 > 0 ? '+' : '') + f(r.cambio24, 1) + ' puntos';
    return `${tit}<div style="color:${COL[r.tono]};font-weight:700;margin-bottom:6px">${r.texto}</div>
      <div>Dinero de las cuentas grandes en largo: <b style="color:#22e6d8">${f(r.grandes, 0)} %</b></div>${barra(r.grandes, '#22e6d8')}
      <div>Cuentas de la multitud en largo: <b>${f(r.multitud, 0)} %</b></div>${barra(r.multitud, '#7f8a99')}
      <canvas id="seBalG"></canvas>
      <div class="seKv"><div><span>Grandes, cambio en 24 h</span><b>${cambio}</b></div>
        <div><span>Percentil de la diferencia (${r.dias} días)</span><b>${r.percentil === null ? '—' : f(100 * r.percentil, 0) + ' %'}</b></div></div>
      <div class="seDim">Cuentas grandes = el 20 % con más margen en el perpetuo de Binance. No son monederos en la cadena. Usarlo como señal de compra no pasó la prueba: es solo contexto.</div>`;
  }
  function dibujar(cv, d) {  // % en largo: grandes (cian) y multitud (gris), últimas 500 horas
    if (!cv || !d || d.estado !== 'ok' || d.serie.length < 2) return;
    const s = d.serie, h = 104, w = cv.clientWidth || 340, r = global.devicePixelRatio || 1;
    cv.width = w * r; cv.height = h * r; cv.style.height = h + 'px';
    const g = cv.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
    const vs = s.flatMap(x => [x.grandes, x.multitud]);
    let lo = Math.min(...vs), hi = Math.max(...vs); if (hi - lo < 4) { const c = (hi + lo) / 2; lo = c - 2; hi = c + 2; }
    const x = i => 38 + i * (w - 42) / (s.length - 1), y = v => 8 + (1 - (v - lo) / (hi - lo)) * (h - 30);
    if (lo < 50 && hi > 50) { g.strokeStyle = '#2a323d'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(38, y(50)); g.lineTo(w, y(50)); g.stroke(); g.setLineDash([]); }
    [['multitud', '#7f8a99'], ['grandes', '#22e6d8']].forEach(([k, c]) => { g.strokeStyle = c; g.lineWidth = 1.5; g.beginPath();
      s.forEach((p, i) => i ? g.lineTo(x(i), y(p[k])) : g.moveTo(x(i), y(p[k]))); g.stroke(); });
    const dia = t => new Date(t).toLocaleDateString('es-ES', {day: '2-digit', month: '2-digit'});
    g.font = '11px system-ui'; g.textBaseline = 'middle'; g.fillStyle = '#7d8fa3';
    g.textAlign = 'left'; g.fillText(f(hi, 0) + ' %', 0, 10); g.fillText(f(lo, 0) + ' %', 0, h - 24); g.fillText(dia(s[0].t), 38, h - 7);
    g.textAlign = 'right'; g.fillText(dia(s[s.length - 1].t), w - 2, h - 7);
  }
  const api = {unir, serie, resumen, cargar, linea, html, dibujar};
  global.AtlasBallenas = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
