/* Atlas · «Sentimiento técnico» en el móvil (botón 📊 de la cabecera). Mismo motor que el PC: sentimiento-motor.js,
 * copia exacta del de Atlas (apps/api/static/sentimiento-motor.js; en Python apps/features/sentimiento.py).
 *   · 11 indicadores en dos bloques (osciladores y tendencia), votos ponderados por correlación: cada bloque es UN
 *     factor («Acuerdo real: X de 2») y se enseña cuántas opiniones independientes hay de verdad.
 *   · Medidor de cinco zonas, temporalidades 5m, 15m, 1h, 4h y 1d con «ALINEADO» (al tocar una, el gráfico cambia).
 *   · Contexto de Atlas aparte (no mueve la aguja): delta/CVD, funding, interés abierto y C3.
 *   · Historial de la misma zona a 6, 24 y 72 velas frente al azar.
 *   · Línea en el tiempo: puntuación de las últimas 160 velas (en blanco donde cambia de zona).
 *   · Cada lectura se guarda en este móvil (localStorage «atlasSentReg», últimas 500). Los avisos de Telegram los
 *     manda el PC (BTC y ADA, Muy alcista o Muy bajista con las 5 temporalidades alineadas, 1 cada 6 h).
 * Solo velas CERRADAS de Binance (spot; ORO y S&P 500 como perpetuos).
 * Uso: AtlasSentimiento.abrir({ pedir(ruta, moneda), moneda(), tf(), irTf(tf) }) */
(function (global) {
  'use strict';
  const MTF = ['5m', '15m', '1h', '4h', '1d'];
  const TF_MS = {'5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '2h': 72e5, '4h': 144e5, '1d': 864e5, '1w': 6048e5, '1M': 2592e6};
  const COL = {'2': '#22e6d8', '1': '#3d9bff', '0': '#7d8fa3', '-1': '#ff8a5c', '-2': '#ff4d6a'};
  const REG = 'atlasSentReg';
  const f = (x, d = 2) => x === null || x === undefined || !isFinite(x) ? '—'
    : Number(x).toLocaleString('es-ES', {minimumFractionDigits: d, maximumFractionDigits: d});
  const fs = (x, d = 2) => x === null || x === undefined || !isFinite(x) ? '—' : (x > 0 ? '+' : '') + f(x, d);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  let o = null, token = 0, res = null, mtf = {}, ctx = null, tfSel = '1h';
  const CACHE = new Map();

  function css() {
    const s = document.createElement('style');
    s.textContent = `
#seHoja{position:fixed;inset:0;z-index:110;display:none;background:var(--bg);overflow:auto;-webkit-overflow-scrolling:touch;
  padding:calc(env(safe-area-inset-top) + 8px) 12px calc(env(safe-area-inset-bottom) + 16px)}
#seHoja.on{display:block}
#seHoja h2{margin:0;font-size:17px;color:#a99bff;letter-spacing:.06em} #seHoja h3{margin:14px 0 6px;font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--dim)}
.seTop{display:flex;align-items:center;gap:8px;margin-bottom:4px} .seTop .chip{margin-left:auto}
.seZona{font-size:26px;font-weight:800;margin:4px 0 0} .seZona small{font-size:14px;color:var(--dim);font-weight:600}
.seDim{color:var(--dim);font-size:12.5px} #seHoja canvas{display:block;width:100%}
.seKv{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:6px 0} .seKv div{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:6px 8px}
.seKv b{display:block;font-size:15px} .seKv span{color:var(--dim);font-size:11px}
#seHoja table{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums}
#seHoja td,#seHoja th{padding:6px 4px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap} #seHoja th{color:var(--dim);font-weight:600}
#seHoja td:first-child,#seHoja th:first-child{text-align:left}
#seHoja tr.tf td{cursor:pointer} #seHoja tr.tf.sel td{color:#fff;font-weight:700}
.seAl{display:inline-block;padding:2px 9px;border-radius:9px;font-size:11px;font-weight:800;margin-left:6px;letter-spacing:.04em}
.seMini{display:inline-block;width:70px;height:7px;background:#1a212b;border-radius:4px;position:relative;vertical-align:middle}
.seMini i{position:absolute;top:0;bottom:0;border-radius:4px} .seMini b{position:absolute;left:50%;top:-2px;bottom:-2px;width:1px;background:#556}`;
    document.head.appendChild(s);
  }
  function crear() {
    const d = document.createElement('div');
    d.id = 'seHoja'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'seT');
    d.innerHTML = `<div class="seTop"><h2 id="seT">📊 SENTIMIENTO TÉCNICO</h2><button class="chip" id="seCerrar">Cerrar</button></div>
      <div class="seDim" id="seSub"></div><div id="seCuerpo"></div>`;
    document.body.appendChild(d);
    d.querySelector('#seCerrar').onclick = () => d.classList.remove('on');
    return d;
  }

  /* ---- datos ---- */
  const aVela = k => ({time: k[0] / 1000, open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5],
    delta: k[9] !== undefined ? 2 * +k[9] - +k[5] : null, closeTime: +k[6]});
  async function velas(m, tf, n) {
    const key = m.s + '|' + tf, c = CACHE.get(key);
    if (c && Date.now() < c.hasta && c.n >= n) return c.v;
    let filas = [], end = null;
    const ruta = m.fut ? '/fapi/v1/klines' : '/api/v3/klines';
    while (filas.length < n) {  // de 1.000 en 1.000 hacia atrás
      const lim = Math.min(1000, n - filas.length + 1);
      const k = await o.pedir(`${ruta}?symbol=${m.s}&interval=${tf}&limit=${lim}` + (end ? `&endTime=${end}` : ''), m);
      if (!k.length) break;
      filas = k.concat(filas); end = k[0][0] - 1; if (k.length < lim) break;
    }
    const ahora = Date.now(), v = filas.filter(k => +k[6] < ahora).map(aVela);
    CACHE.set(key, {v, n, hasta: (v.length ? v[v.length - 1].closeTime : ahora) + TF_MS[tf] + 3000});
    return v;
  }
  async function contexto(m, v) {
    const out = {delta: null, cvd: null, funding: null, oi: null, c3: null};
    const u = v.slice(-20).filter(b => b.delta !== null && isFinite(b.delta));
    if (u.length >= 10) { const sd = u.reduce((a, b) => a + b.delta, 0), sv = u.reduce((a, b) => a + b.volume, 0);
      out.delta = sv > 0 ? 100 * sd / sv : null;
      const p = v.slice(-40, -20).filter(b => b.delta !== null && isFinite(b.delta)); if (p.length >= 10) out.cvd = sd - p.reduce((a, b) => a + b.delta, 0); }
    const fut = {s: m.s, fut: true};
    await Promise.all([
      o.pedir(`/fapi/v1/premiumIndex?symbol=${m.s}`, fut).then(d => { out.funding = 100 * +d.lastFundingRate; }).catch(() => {}),
      o.pedir(`/futures/data/openInterestHist?symbol=${m.s}&period=1h&limit=25`, fut).then(d => {
        if (d.length >= 2) { const a = +d[0].sumOpenInterestValue, b = +d[d.length - 1].sumOpenInterestValue; out.oi = a > 0 ? 100 * (b / a - 1) : null; } }).catch(() => {}),
      velas({s: 'BTCUSDT'}, '1d', 260).then(d => { if (d.length >= 200) { let s = 0; for (let i = d.length - 200; i < d.length; i++) s += d[i].close;
        const sma = s / 200, c = d[d.length - 1].close; out.c3 = {encima: c > sma, dist: 100 * (c / sma - 1)}; } }).catch(() => {})]);
    return out;
  }
  function apuntar(m, tf, r) {  // registro de este móvil (una lectura por moneda, temporalidad y vela)
    try {
      const reg = JSON.parse(localStorage.getItem(REG) || '[]'), u = r.ultimo;
      if (reg.some(x => x.s === m.s && x.tf === tf && x.t === u.time)) return;
      reg.push({momento: new Date().toISOString(), s: m.s, tf, t: u.time, precio: u.cierre, punt: Math.round(u.puntuacion * 100) / 100,
        zona: u.zona, osc: Math.round(u.osciladores * 1000) / 1000, ten: Math.round(u.tendencia * 1000) / 1000});
      localStorage.setItem(REG, JSON.stringify(reg.slice(-500)));
    } catch (e) {}
  }

  async function calcular() {
    const m = o.moneda(), tf = tfSel, t = ++token;
    res = null; mtf = {}; ctx = null; pintar();
    try {
      const v = await velas(m, tf, 3000);
      if (t !== token) return;
      res = AtlasSentiMotor.calcular(v); if (res.estado === 'ok') apuntar(m, tf, res); pintar();
      const nuevo = {};
      await Promise.all(MTF.map(async x => { try {
        const r = x === tf ? res : AtlasSentiMotor.calcular(await velas(m, x, 1000));
        nuevo[x] = r.estado === 'ok' ? {zona: r.ultimo.zona, punt: r.ultimo.puntuacion} : {zona: null, punt: null};
      } catch (e) { nuevo[x] = {zona: null, punt: null, error: true}; } }));
      if (t !== token) return;
      mtf = nuevo; pintar();
      ctx = await contexto(m, v); if (t === token) pintar();
    } catch (e) { if (t === token) { res = {estado: 'error', error: e.message}; pintar(); } }
  }

  /* ---- dibujo ---- */
  function lienzo(cv, h) {
    const w = cv.clientWidth || 340, dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + 'px';
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); return [g, w];
  }
  function barras(cv, u) {
    const M = AtlasSentiMotor, [g, W] = lienzo(cv, 150);
    const x0 = 76, x1 = W - 58, y0 = 22, y1 = 92, yc = (y0 + y1) / 2, hueco = 10, paso = (x1 - x0 - hueco) / 11, an = paso * 0.62;
    g.font = '10px system-ui'; g.textBaseline = 'middle';
    [[y0, '#3d9bff', 'Sobrecompra', 'Alcista'], [yc, '#7d8fa3', 'Neutral', 'Sin tend.'], [y1, '#ff4d6a', 'Sobreventa', 'Bajista']].forEach(([y, c, a, b]) => {
      g.strokeStyle = y === yc ? '#2a323d' : c + '66'; g.setLineDash(y === yc ? [] : [2, 3]); g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
      g.setLineDash([]); g.fillStyle = c; g.textAlign = 'right'; g.fillText(a, x0 - 3, y); g.textAlign = 'left'; g.fillText(b, x1 + 3, y); });
    g.fillStyle = '#7d8fa3'; g.textAlign = 'center'; g.fillText('Osciladores', x0 + 2.5 * paso, 8); g.fillText('Tendencia', x0 + 5 * paso + hueco + 3 * paso, 8);
    M.CLAVES.forEach((k, i) => {
      const x = x0 + i * paso + (i >= 5 ? hueco : 0) + (paso - an) / 2, val = u.lecturas[k];
      if (val !== null) { const hh = Math.max(2, Math.abs(val) * (yc - y0));
        g.fillStyle = val > 0.15 ? '#3d9bff' : val < -0.15 ? '#ff4d6a' : '#8792a2'; g.fillRect(x, val >= 0 ? yc - hh : yc, an, hh); }
      g.save(); g.translate(x + an / 2, y1 + 10); g.rotate(-Math.PI / 4); g.fillStyle = '#aab3c0'; g.textAlign = 'right'; g.fillText(M.NOMBRES[k], 0, 0); g.restore();
    });
  }
  function medidor(cv, u) {
    const [g, W] = lienzo(cv, 150), cx = W / 2, cy = 112, r = Math.min(78, W / 2 - 50), ang = s => Math.PI * (1 + (s + 100) / 200);
    [[-100, -50, '-2'], [-50, -15, '-1'], [-15, 15, '0'], [15, 50, '1'], [50, 100, '2']].forEach(([a, b, z]) => {
      g.strokeStyle = COL[z]; g.lineWidth = 13; g.beginPath(); g.arc(cx, cy, r, ang(a) + 0.015, ang(b) - 0.015); g.stroke(); });
    g.lineWidth = 1; g.font = '11px system-ui'; g.textAlign = 'center';
    g.fillStyle = COL['-2']; g.fillText('Muy bajista', cx - r - 4, cy + 26); g.fillStyle = COL['2']; g.fillText('Muy alcista', cx + r + 4, cy + 26);
    g.fillStyle = COL['-1']; g.fillText('Bajista', cx + Math.cos(ang(-38)) * (r + 22), cy + Math.sin(ang(-38)) * (r + 22));
    g.fillStyle = COL['1']; g.fillText('Alcista', cx + Math.cos(ang(38)) * (r + 22), cy + Math.sin(ang(38)) * (r + 22));
    g.fillStyle = COL['0']; g.fillText('Neutral', cx, cy - r - 16);
    if (u.puntuacion === null) return;
    const a = ang(Math.max(-100, Math.min(100, u.puntuacion)));
    g.strokeStyle = '#e9eef5'; g.lineWidth = 3; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * (r - 16), cy + Math.sin(a) * (r - 16)); g.stroke();
    g.fillStyle = '#e9eef5'; g.beginPath(); g.arc(cx, cy, 6, 0, 2 * Math.PI); g.fill();
    g.font = '700 15px system-ui'; g.fillStyle = COL[u.zona]; g.fillText(fs(u.puntuacion, 0), cx, cy + 26);
  }
  function linea(cv) {  // puntuación de las últimas 160 velas; en blanco las velas que cambian de zona
    const [g, W] = lienzo(cv, 90), p = res.puntuacion, z = res.zonas, n = Math.min(160, p.length), i0 = p.length - n, bw = W / n, yc = 45, k = 40 / 100;
    g.strokeStyle = '#2a323d'; [50, 15, -15, -50].forEach(l => { g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, yc - l * k); g.lineTo(W, yc - l * k); g.stroke(); });
    g.setLineDash([]);
    for (let i = i0; i < p.length; i++) { if (p[i] === null) continue;
      const cambio = i > 0 && z[i - 1] !== null && z[i - 1] !== z[i];
      g.fillStyle = cambio ? '#ffffff' : COL[z[i]]; const x = (i - i0) * bw, h = p[i] * k;
      g.fillRect(x, h >= 0 ? yc - h : yc, Math.max(1, bw - 0.6), Math.max(1, Math.abs(h))); }
  }
  function mini(p) {
    if (p === null || p === undefined) return '<span class="seMini"><b></b></span>';
    const z = AtlasSentiMotor.zona(p);
    return `<span class="seMini"><i style="${p >= 0 ? 'left:50%' : 'right:50%'};width:${Math.min(50, Math.abs(p) / 2)}%;background:${COL[z]}"></i><b></b></span>`;
  }

  function pintar() {
    if (!o) return;
    const M = AtlasSentiMotor, m = o.moneda(), cu = o.el.querySelector('#seCuerpo');
    o.el.querySelector('#seSub').textContent = `${m.t} · velas de ${tfSel} · velas cerradas de Binance`;
    if (!res) { cu.innerHTML = '<p class="seDim">Calculando…</p>'; return; }
    if (res.estado !== 'ok') { cu.innerHTML = `<p class="seDim">${res.estado === 'pocas_velas' ? `Hacen falta ${res.minimo} velas cerradas (hay ${res.n}).` : 'Sin datos: ' + esc(res.error)}</p>`; return; }
    const u = res.ultimo;
    const acuerdo = u.zona === 0 ? (u.enfrentados ? 'osciladores y tendencia enfrentados' : 'ningún factor con dirección clara') : `${u.acuerdo} de 2 factores`;
    const zs = {}; MTF.forEach(t => { zs[t] = mtf[t] ? mtf[t].zona : null; });
    const al = M.alineacion(zs);
    const tag = !Object.keys(mtf).length ? '' : al ? `<span class="seAl" style="background:${al > 0 ? 'rgba(34,230,216,.16);color:#22e6d8' : 'rgba(255,77,106,.16);color:#ff4d6a'}">ALINEADO ${al > 0 ? '▲' : '▼'}</span>`
      : '<span class="seAl" style="background:#1a212b;color:#7d8fa3">sin alinear</span>';
    const h = res.historial || [], ref = u.zona === 0 ? 'sube' : 'a favor';
    let reg = 0; try { reg = JSON.parse(localStorage.getItem(REG) || '[]').length; } catch (e) {}
    cu.innerHTML = `<div class="seZona" style="color:${COL[u.zona]}">${esc(u.nombre)} <small>${fs(u.puntuacion, 0)}</small></div>
      <canvas id="seBars"></canvas><canvas id="seGauge"></canvas>
      <div class="seKv"><div><span>Acuerdo real</span><b>${acuerdo}</b></div><div><span>Opiniones independientes</span><b>${f(res.independientes, 1)} de 11</b></div>
        <div><span>Osciladores</span><b>${fs(u.osciladores)}</b></div><div><span>Tendencia</span><b>${fs(u.tendencia)}</b></div></div>
      <h3>Temporalidades ${tag}</h3>
      <table>${MTF.map(t => { const x = mtf[t], z = x && x.zona !== null ? x.zona : null;
        return `<tr class="tf${t === tfSel ? ' sel' : ''}" data-tf="${t}"><td>${t}</td><td>${mini(x ? x.punt : null)}</td><td>${x && x.punt !== null ? fs(x.punt, 0) : x ? '—' : '…'}</td>
          <td style="color:${z === null ? '#7d8fa3' : COL[z]}">${z === null ? (x ? 'sin datos' : '…') : M.ZONAS[z]}</td></tr>`; }).join('')}</table>
      <div class="seDim">Toca una temporalidad para verla aquí y en el gráfico.</div>
      <h3>Línea en el tiempo · últimas 160 velas</h3><canvas id="seLinea"></canvas>
      <h3>Contexto Atlas · no mueve la aguja</h3>
      ${ctx ? `<div class="seKv"><div><span>Delta 20 velas</span><b>${ctx.delta === null ? '—' : fs(ctx.delta, 1) + ' %'}${ctx.cvd === null ? '' : ctx.cvd > 0 ? ' · CVD ↑' : ' · CVD ↓'}</b></div>
        <div><span>Funding</span><b>${ctx.funding === null ? '—' : fs(ctx.funding, 4) + ' %'}</b></div>
        <div><span>Interés abierto 24 h</span><b>${ctx.oi === null ? '—' : fs(ctx.oi, 1) + ' %'}</b></div>
        <div><span>C3 · BTC diario vs SMA 200</span><b style="color:${ctx.c3 ? (ctx.c3.encima ? '#22e6d8' : '#ff4d6a') : 'inherit'}">${ctx.c3 ? (ctx.c3.encima ? 'encima' : 'debajo') + ' (' + fs(ctx.c3.dist, 1) + ' %)' : '—'}</b></div></div>` : '<p class="seDim">cargando…</p>'}
      <h3>Antes en «${esc(u.nombre)}» · ${res.n} velas, sin solapes</h3>
      <table><tr><th>Después</th><th>Casos</th><th>Media</th><th>${ref}</th><th>Azar</th><th>p azar</th></tr>
      ${h.map(r => `<tr><td>${r.horizonte} velas</td><td>${r.n}${r.n < 30 ? ' <span style="color:#ffb547">pocos</span>' : ''}</td><td>${r.media_pct === null ? '—' : fs(r.media_pct) + ' %'}</td>
        <td>${r.favor_pct === null ? '—' : f(r.favor_pct, 0) + ' %'}</td><td>${r.azar_media_pct === null ? '—' : fs(r.azar_media_pct) + ' % · ' + f(r.azar_favor_pct, 0) + ' %'}</td>
        <td style="color:${r.p_azar !== null && r.p_azar < 0.05 ? '#22e6d8' : 'inherit'}">${r.p_azar === null ? '—' : f(r.p_azar, 2)}</td></tr>`).join('')}</table>
      <p class="seDim">Lecturas guardadas en este móvil: ${reg}. Los avisos de Telegram (BTC y ADA) los manda el PC.</p>`;
    barras(cu.querySelector('#seBars'), u); medidor(cu.querySelector('#seGauge'), u); linea(cu.querySelector('#seLinea'));
    cu.querySelectorAll('tr.tf').forEach(tr => tr.onclick = () => { const t = tr.dataset.tf; if (t === tfSel) return;
      tfSel = t; if (o.irTf) o.irTf(t); calcular(); });
  }

  function abrir(opts) {
    if (!o) { css(); o = Object.assign({}, opts, {el: crear()}); } else Object.assign(o, opts);
    const tf = o.tf ? o.tf() : '1h';
    tfSel = MTF.includes(tf) ? tf : '1h';
    o.el.classList.add('on');
    calcular();
  }
  global.AtlasSentimiento = {abrir};
})(typeof window !== 'undefined' ? window : globalThis);
