/* Atlas · «Sentimiento técnico» 2.0 en el móvil (botón 📊 de la cabecera). Mismo motor que el PC: sentimiento-motor.js,
 * copia exacta del de Atlas (apps/api/static/sentimiento-motor.js, motor «senti-2»; en Python apps/features/sentimiento.py).
 * Desde el 13-12-2026 absorbe la pestaña «Operar» (que ya no tiene botón):
 *   · 11 indicadores en dos bloques (osciladores y tendencia), votos ponderados por correlación y peso de cada bloque
 *     según el régimen (tendencia, rango o alta volatilidad, fijado de antemano). Divergencias precio-RSI y flecha de
 *     cambio de zona.
 *   · PLAN DE ESCENARIO siempre con dirección: invalidación (giro y ATR), stop, objetivos 1 R y 2 R, niveles cercanos
 *     (VWAP, EMA, máximos y mínimos, giros, POC, Fibonacci y liquidez estimada) con beneficio/riesgo sin y con el
 *     diferencial de Quantfury, tamaño con capital y riesgo (cortos a la mitad).
 *   · Probabilidad histórica de ese plan con IC 95 % frente al azar, y la fiabilidad de cada temporalidad.
 *   · Temporalidades 5m, 15m, 1h, 4h y 1d con «ALINEADO» (al tocar una, el gráfico cambia).
 *   · Flujo aparte (delta/CVD, funding, interés abierto, largos/cortos) y contexto (C3); no mueven la aguja.
 *   · Historial de la misma zona a 6, 24 y 72 velas frente al azar y línea en el tiempo de 160 velas.
 *   · Seguimiento hacia delante: cada lectura se guarda con su plan en este móvil (localStorage «atlasSentReg»,
 *     últimas 500) y se resuelve con las velas que vienen después, aparte del historial.
 *   · Posición larga (BTC y ADA) con los mismos tramos apuntados que tenía Operar («atlasOperarPos»).
 * Los avisos de Telegram (BTC y ADA) los manda el PC. Solo velas CERRADAS de Binance (spot; ORO y S&P 500 perpetuos).
 * Uso: AtlasSentimiento.abrir({ pedir(ruta, moneda), moneda(), tf(), irTf(tf) }) */
(function (global) {
  'use strict';
  const MTF = ['5m', '15m', '1h', '4h', '1d'];
  const TF_MS = {'1m': 6e4, '3m': 18e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '2h': 72e5, '4h': 144e5, '1d': 864e5, '1w': 6048e5, '1M': 2592e6};
  const COL = {'2': '#22e6d8', '1': '#3d9bff', '0': '#7d8fa3', '-1': '#ff8a5c', '-2': '#ff4d6a'};
  const ETQ = {mejor: ['rgba(34,230,216,.16)', '#22e6d8'], igual: ['#1a212b', '#aab3c0'], peor: ['rgba(255,77,106,.16)', '#ff4d6a'], pocos: ['#1a212b', '#7d8fa3']};
  const REG = 'atlasSentReg', AJ = 'atlasSentPlan', AJ_OP = 'atlasOperarCfg', POS = 'atlasOperarPos', REG_OP = 'atlasOperarReg';
  const LARGAS = ['BTC', 'ADA'];
  const CAMPOS = [['capital', 'Capital ($)'], ['riesgo_pct', 'Riesgo por operación (%)'], ['diferencial_pct', 'Diferencial Quantfury (% por lado)'],
    ['stop_atr', 'Stop mínimo (ATR)'], ['horizonte', 'Velas que se sigue'], ['apalancamiento_max', 'Apalancamiento máx. (x)']];
  const f = (x, d = 2) => x === null || x === undefined || !isFinite(x) ? '—'
    : Number(x).toLocaleString('es-ES', {minimumFractionDigits: d, maximumFractionDigits: d});
  const fs = (x, d = 2) => x === null || x === undefined || !isFinite(x) ? '—' : (x > 0 ? '+' : '') + f(x, d);
  const px = x => x === null || x === undefined || !isFinite(x) ? '—' : f(x, Math.abs(x) >= 1000 ? 1 : Math.abs(x) >= 1 ? 4 : 6);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const leer = (k, d) => { try { const x = JSON.parse(localStorage.getItem(k) || 'null'); return x == null ? d : x; } catch (e) { return d; } };
  const escribir = (k, x) => { try { localStorage.setItem(k, JSON.stringify(x)); } catch (e) {} };
  const hora = ms => new Date(ms).toLocaleString('es-ES', {timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'});
  const dia = ms => ms ? new Date(ms).toLocaleDateString('es-ES', {timeZone: 'Europe/Madrid'}) : '—';
  const colorR = v => v > 0 ? 'var(--up)' : v < 0 ? 'var(--down)' : 'inherit';
  let o = null, token = 0, res = null, mtf = {}, ctx = null, tfSel = '1h', liq = null, seg = null, bal = null, pos = null, larga = 'BTC';
  let verPlan = false;  // plan descartado desplegado
  let cerrarArmado = false, abiertoAj = false, velasTf = {};
  const CACHE = new Map();

  // Ajustes del plan: los propios o, la primera vez, los que Jose tenía en Operar (capital, riesgo, diferencial…)
  function cfg() {
    const M = AtlasSentiMotor;
    let base = AtlasDecision.costeAlDia(leer(AJ, null), M.CFG0.diferencial_pct);
    if (!base) { const op = leer(AJ_OP, {}); base = {}; ['capital', 'riesgo_pct', 'diferencial_pct', 'stop_atr', 'horizonte'].forEach(k => { if (op[k] != null && !(k === 'diferencial_pct' && !(op[k] > 0))) base[k] = op[k]; }); }
    try { return M.validar(base); } catch (e) { return M.validar({}); }
  }

  // Capital común del plan y del freno de la portada. «puesto» = lo ha escrito Jose (no el valor de fábrica)
  function capital() { const a = leer(AJ, null), b = leer(AJ_OP, null); return {valor: cfg().capital, puesto: !!(a && a.capital != null || b && b.capital != null)}; }
  function fijarCapital(x) {
    if (!(x > 0)) throw new Error('Pon tu capital en dólares.');
    escribir(AJ, Object.assign({coste_revisado: 1}, AtlasSentiMotor.validar(Object.assign({}, cfg(), {capital: x})))); if (o) pintarAjustes();
  }
  // «NO OPERAR» (decision.js): neutral, sin ventaja frente al azar o freno saltado. El plan y el registro no cambian
  const decidir = (zona, prob) => AtlasDecision.decidir({zona, prob, parar: global.AtlasPortada ? AtlasPortada.parar() : []});

  function css() {
    const s = document.createElement('style');
    s.textContent = `
#seHoja{position:fixed;inset:0;z-index:110;display:none;background:var(--bg);overflow:auto;-webkit-overflow-scrolling:touch;
  padding:calc(env(safe-area-inset-top) + 8px) 12px calc(env(safe-area-inset-bottom) + 16px)}
#seHoja.on{display:block}
#seHoja h2{margin:0;font-size:17px;color:#a99bff;letter-spacing:.06em} #seHoja h3{margin:16px 0 6px;font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--dim)}
.seTop{display:flex;align-items:center;gap:8px;margin-bottom:4px} .seTop .chip{margin-left:auto}
.seZona{font-size:26px;font-weight:800;margin:4px 0 0} .seZona small{font-size:14px;color:var(--dim);font-weight:600}
.seDim{color:var(--dim);font-size:12.5px} #seHoja canvas{display:block;width:100%}
.seKv{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:6px 0} .seKv div{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:6px 8px}
.seKv b{display:block;font-size:15px} .seKv span{color:var(--dim);font-size:11px} .seKv .ancho{grid-column:1/-1}
#seHoja table{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums}
#seHoja td,#seHoja th{padding:6px 4px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap} #seHoja th{color:var(--dim);font-weight:600}
#seHoja td:first-child,#seHoja th:first-child{text-align:left} #seHoja td.izq{text-align:left;white-space:normal}
#seHoja tr.tf td{cursor:pointer} #seHoja tr.tf.sel td{color:#fff;font-weight:700}
.seAl{display:inline-block;padding:2px 9px;border-radius:9px;font-size:11px;font-weight:800;margin-left:6px;letter-spacing:.04em}
.seEt{display:inline-block;padding:1px 7px;border-radius:9px;font-size:10.5px;font-weight:700}
.seMini{display:inline-block;width:60px;height:7px;background:#1a212b;border-radius:4px;position:relative;vertical-align:middle}
.seMini i{position:absolute;top:0;bottom:0;border-radius:4px} .seMini b{position:absolute;left:50%;top:-2px;bottom:-2px;width:1px;background:#556}
.seVer{font-size:32px;font-weight:800;letter-spacing:.04em;margin:2px 0} .seVer small{font-size:13px;font-weight:600;letter-spacing:0;color:var(--dim)}
.seNo{color:var(--orange)} #seHoja summary{cursor:pointer;color:var(--dim);font-size:13px;margin:8px 0} .seProb{font-size:24px;font-weight:800}
.seAv{margin:6px 0;padding:7px 10px;border-radius:10px;font-size:13px;border:1px solid rgba(255,181,71,.55);background:rgba(255,181,71,.10);color:#ffd59a}
.seAv.rojo{border-color:rgba(255,77,106,.7);background:rgba(255,77,106,.12);color:#ffb3bd;font-weight:700}
.seFila{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0} .seFila .chip.sel{color:var(--cyan);border-color:var(--cyan)}
.seForm{display:grid;grid-template-columns:1fr 1fr;gap:8px} .seForm label{display:flex;flex-direction:column;gap:3px;color:var(--dim);font-size:12px}
.seForm input,.seForm select{background:var(--panel);border:1px solid var(--line);color:var(--ink);border-radius:8px;padding:8px;font-size:15px}
.seErr{color:var(--down);font-size:13px;min-height:16px} #seHoja details summary{cursor:pointer;color:var(--dim);font-size:13px;margin-top:14px}`;
    document.head.appendChild(s);
  }
  function crear() {
    const d = document.createElement('div');
    d.id = 'seHoja'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'seT');
    d.innerHTML = `<div class="seTop"><h2 id="seT">📊 SENTIMIENTO TÉCNICO</h2><button class="chip" id="seCerrar">Cerrar</button></div>
      <div class="seDim" id="seSub"></div><div id="seCuerpo"></div>
      <h3>Posición larga (BTC y ADA)</h3><div class="seFila" id="sePosSel"></div><div id="sePos">—</div>
      <details id="seAjD"><summary>Ajustes del plan (capital, riesgo, diferencial…)</summary>
        <div class="seForm" style="margin-top:8px">${CAMPOS.map(([k, t]) => `<label>${t}<input id="seA_${k}" inputmode="decimal"></label>`).join('')}</div>
        <div class="seFila"><button class="chip" id="seAjOk">Guardar ajustes</button><button class="chip" id="seAjDef">Valores normales</button></div>
        <div class="seErr" id="seAjErr"></div>
        <div class="seDim">Quantfury no cobra comisión: el coste es el diferencial (0,30 % por lado hasta que lo midas). En cortos se arriesga la mitad. Se guarda solo en este móvil.</div></details>`;
    document.body.appendChild(d);
    d.querySelector('#seCerrar').onclick = () => d.classList.remove('on');
    d.querySelector('#seAjOk').onclick = guardarAjustes;
    d.querySelector('#seAjDef').onclick = () => { try { localStorage.removeItem(AJ); } catch (e) {} escribir(AJ, Object.assign({coste_revisado: 1}, AtlasSentiMotor.CFG0)); pintarAjustes(); calcular(); };
    return d;
  }
  function pintarAjustes() { const c = cfg(); CAMPOS.forEach(([k]) => { o.el.querySelector('#seA_' + k).value = String(c[k]).replace('.', ','); }); }
  function guardarAjustes() {
    const err = o.el.querySelector('#seAjErr'), nuevo = {};
    CAMPOS.forEach(([k]) => { nuevo[k] = AtlasDecision.numero(o.el.querySelector('#seA_' + k).value); });
    try { AtlasSentiMotor.validar(nuevo); escribir(AJ, Object.assign({coste_revisado: 1}, nuevo)); err.style.color = 'var(--up)'; err.textContent = 'Guardado.'; calcular(); }
    catch (e) { err.style.color = ''; err.textContent = e.message; }
  }

  /* ---- datos ---- */
  const aVela = k => ({time: k[0] / 1000, open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5],
    delta: k[9] !== undefined ? 2 * +k[9] - +k[5] : null, closeTime: +k[6]});
  async function cargar(m, tf, n, pedir) {  // {v: velas cerradas, filas: las de Binance tal cual}
    const key = m.s + '|' + tf, c = CACHE.get(key);
    if (c && Date.now() < c.hasta && c.n >= n) return c;
    let filas = [], end = null;
    const ruta = m.fut ? '/fapi/v1/klines' : '/api/v3/klines';
    while (filas.length < n) {  // de 1.000 en 1.000 hacia atrás
      const lim = Math.min(1000, n - filas.length + 1);
      const k = await (pedir || o.pedir)(`${ruta}?symbol=${m.s}&interval=${tf}&limit=${lim}` + (end ? `&endTime=${end}` : ''), m);
      if (!k.length) break;
      filas = k.concat(filas); end = k[0][0] - 1; if (k.length < lim) break;
    }
    const ahora = Date.now(); filas = filas.filter(k => +k[6] < ahora);
    const v = filas.map(aVela), out = {v, filas, n, hasta: (v.length ? v[v.length - 1].closeTime : ahora) + TF_MS[tf] + 3000};
    CACHE.set(key, out);
    return out;
  }
  const velas = async (m, tf, n) => (await cargar(m, tf, n)).v;
  async function contexto(m, v) {
    const out = {delta: null, cvd: null, funding: null, oi: null, ls: null, c3: null};
    const u = v.slice(-20).filter(b => b.delta !== null && isFinite(b.delta));
    if (u.length >= 10) { const sd = u.reduce((a, b) => a + b.delta, 0), sv = u.reduce((a, b) => a + b.volume, 0);
      out.delta = sv > 0 ? 100 * sd / sv : null;
      const p = v.slice(-40, -20).filter(b => b.delta !== null && isFinite(b.delta)); if (p.length >= 10) out.cvd = sd - p.reduce((a, b) => a + b.delta, 0); }
    const fut = {s: m.s, fut: true};
    await Promise.all([
      o.pedir(`/fapi/v1/premiumIndex?symbol=${m.s}`, fut).then(d => { out.funding = 100 * +d.lastFundingRate; }).catch(() => {}),
      o.pedir(`/futures/data/openInterestHist?symbol=${m.s}&period=1h&limit=25`, fut).then(d => {
        if (d.length >= 2) { const a = +d[0].sumOpenInterestValue, b = +d[d.length - 1].sumOpenInterestValue; out.oi = a > 0 ? 100 * (b / a - 1) : null; } }).catch(() => {}),
      o.pedir(`/futures/data/globalLongShortAccountRatio?symbol=${m.s}&period=1h&limit=1`, fut).then(d => {
        if (d.length) out.ls = {ratio: +d[0].longShortRatio, largos: 100 * +d[0].longAccount}; }).catch(() => {}),
      velas({s: 'BTCUSDT'}, '1d', 260).then(d => { if (d.length >= 200) { let s = 0; for (let i = d.length - 200; i < d.length; i++) s += d[i].close;
        const sma = s / 200, c = d[d.length - 1].close; out.c3 = {encima: c > sma, dist: 100 * (c / sma - 1)}; } }).catch(() => {})]);
    return out;
  }
  function apuntar(m, tf, r) {  // registro de este móvil (una lectura por moneda, temporalidad y vela) con su plan
    try {
      const reg = leer(REG, []), u = r.ultimo, p = r.plan;
      if (reg.some(x => x.s === m.s && x.tf === tf && x.t === u.time)) return;
      reg.push({momento: new Date().toISOString(), s: m.s, tf, t: u.time, precio: u.cierre, punt: Math.round(u.puntuacion * 100) / 100,
        zona: u.zona, osc: Math.round(u.osciladores * 1000) / 1000, ten: Math.round(u.tendencia * 1000) / 1000, regimen: u.regimen, motor: r.motor,
        plan: p ? {sentido: p.sentido, entrada: p.entrada, stop: p.stop, objetivo1: p.objetivo1, objetivo2: p.objetivo2, stop_regla: p.stop_regla} : null,
        prob: r.probabilidad ? {n: r.probabilidad.zona.n, acierto_pct: r.probabilidad.zona.acierto_pct, etiqueta: r.probabilidad.etiqueta} : null});
      escribir(REG, reg.slice(-500));
    } catch (e) {}
  }
  // Seguimiento hacia delante: resuelve lo apuntado de esta moneda con las velas ya cargadas y guarda lo cerrado
  function seguir(m) {
    const M = AtlasSentiMotor, c = cfg(), reg = leer(REG, []);
    let cambio = false;
    Object.keys(velasTf).forEach(tf => {
      const idx = [];
      reg.forEach((x, k) => { if (x.s === m.s && x.tf === tf && x.plan && !(x.resultado && x.resultado.estado !== 'abierta')) idx.push(k); });
      if (!idx.length) return;
      const sg = M.seguimiento(idx.map(k => ({t: reg[k].t, plan: reg[k].plan, zona: reg[k].zona})), velasTf[tf], c);
      sg.filas.forEach((x, j) => { if (x.resultado && x.resultado.estado !== 'abierta') { reg[idx[j]].resultado = x.resultado; cambio = true; } });
    });
    if (cambio) escribir(REG, reg);
    const mias = reg.filter(x => x.s === m.s && x.plan);
    seg = M.seguimiento(mias, [], c);
    seg.pendientes = mias.filter(x => !(x.resultado && x.resultado.estado !== 'abierta')).length;
    seg.ultimas = mias.slice(-6).reverse();
  }

  async function calcular() {
    const M = AtlasSentiMotor, m = o.moneda(), tf = tfSel, t = ++token, c = cfg();
    res = null; mtf = {}; ctx = null; liq = null; seg = null; bal = null; velasTf = {}; pintar();
    if (global.AtlasBallenas) AtlasBallenas.cargar(o.pedir, m.s).then(d => { if (t === token) { bal = d; pintar(); } });  // por su cuenta: no espera al resto
    try {
      const base = await cargar(m, tf, 3000), v = base.v;
      if (t !== token) return;
      res = M.calcular(v, c); if (res.estado === 'ok') apuntar(m, tf, res); velasTf[tf] = v; pintar();
      const nuevo = {};
      await Promise.all(MTF.map(async x => { try {
        const vv = x === tf ? v : await velas(m, x, 2000), r = x === tf ? res : M.calcular(vv, c);
        velasTf[x] = vv;
        nuevo[x] = r.estado === 'ok' ? {zona: r.ultimo.zona, punt: r.ultimo.puntuacion, prob: r.probabilidad, sentido: r.plan ? r.plan.sentido : null,
          div: r.ultimo.divergencias} : {zona: null, punt: null};
      } catch (e) { nuevo[x] = {zona: null, punt: null, error: true}; } }));
      if (t !== token) return;
      mtf = nuevo; seguir(m); pintar();
      ctx = await contexto(m, v); if (t !== token) return;
      try { if (global.AtlasOperar && AtlasOperar.liquidezUltima) liq = AtlasOperar.liquidezUltima(base.filas); } catch (e) { liq = null; }
      pintar();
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

  const etiqueta = pr => !pr ? '' : `<span class="seEt" style="background:${ETQ[pr.veredicto][0]};color:${ETQ[pr.veredicto][1]}">${esc(pr.etiqueta)}</span>`;
  const icTxt = g => g && g.n ? `${f(g.acierto_pct, 0)} % <span class="seDim">(IC ${f(g.ic95[0], 0)}–${f(g.ic95[1], 0)})</span>` : '—';
  function nivelesLiq() {
    if (!liq) return [];
    const out = [];
    if (liq.nivel_arriba) out.push({nombre: 'Liquidez estimada arriba', precio: liq.nivel_arriba});
    if (liq.nivel_abajo) out.push({nombre: 'Liquidez estimada abajo', precio: liq.nivel_abajo});
    return out;
  }
  function htmlPlan(u) {
    const M = AtlasSentiMotor, pl = res.plan; if (!pl) return '';
    const c = res.config, ob = M.objetivos(pl, res.niveles.concat(nivelesLiq()), c.diferencial_pct), tm = M.tamano(pl, c), pr = res.probabilidad;
    const d = pl.sentido === 'LARGO' ? 1 : -1, avisos = [];
    if (d < 0) avisos.push(`Corto: se arriesga la mitad (${f(tm.riesgo_pct, 2)} % de la cuenta).`);
    if (u.tendencia !== null && Math.abs(u.tendencia) >= 0.15 && M.sgn(u.tendencia) === -d) avisos.push('Va contra el bloque de tendencia.');
    const sem = global.AtlasPortada && AtlasPortada.semaforo(); if (d > 0 && sem && sem.estado === 'rojo') avisos.push('Largo con el semáforo diario en rojo.');
    const dec = decidir(u.zona, pr);
    (u.divergencias || []).filter(x => x.sentido === -d).forEach(x => avisos.push(`${x.nombre} en contra (${x.texto}, hace ${x.hace} velas).`));
    const liqMedio = ob.entre_entrada_y_stop.filter(x => /^Liquidez/.test(x.nombre));
    if (liqMedio.length) avisos.push(`Liquidez estimada entre la entrada y el stop (${liqMedio.map(x => px(x.precio)).join(', ')}): el precio puede girarse ahí.`);
    if (tm.limitado_por_capital) avisos.push('El tamaño queda limitado por el capital y el apalancamiento máximo.');
    if (c.diferencial_pct > 0 && tm.rr_neto2 < 1.5) avisos.push(`Con el diferencial el objetivo 2 da ${f(tm.rr_neto2, 2)} R: se come buena parte.`);
    const fila = x => `<tr><td class="izq">${esc(x.nombre)}</td><td>${px(x.precio)}</td><td>${fs(d * x.distancia_pct, 2)} %</td><td>${x.rr === undefined ? '' : f(x.rr, 2) + ' R' + (c.diferencial_pct ? ` · ${f(x.rr_neto, 2)}` : '')}</td></tr>`;
    const detalle = `<div class="seVer" style="color:${d > 0 ? 'var(--up)' : 'var(--down)'}">${pl.sentido} <small>entrada ${px(pl.entrada)} (cierre)</small></div>
      ${pr ? `<div><span class="seProb">${pr.zona.n ? f(pr.zona.acierto_pct, 0) + ' %' : '—'}</span> <span class="seDim">acierto de este plan antes en la misma zona, ${pr.zona.n} casos${pr.zona.n ? ` (IC 95 % ${f(pr.zona.ic95[0], 0)}–${f(pr.zona.ic95[1], 0)} %)` : ''} · azar ${pr.azar.n ? f(pr.azar.acierto_pct, 0) + ' %' : '—'} en ${pr.azar.n}</span> ${etiqueta(pr)}</div>
        <div class="seDim">R medio ${fs(pr.zona.r_medio)} (azar ${fs(pr.azar.r_medio)})${c.diferencial_pct > 0 ? ` · con diferencial ${f(pr.zona.acierto_neto_pct, 0)} % y ${fs(pr.zona.r_medio_neto)} R` : ''}. Acierto = objetivo 2 o cierre en positivo a las ${pr.horizonte} velas (si stop y objetivo caen en la misma vela, cuenta el stop), sin solapes.</div>` : ''}
      <div class="seKv"><div class="ancho"><span>Invalidación (último giro y ${f(c.stop_atr, 1)} ATR)</span><b>${px(pl.invalidacion[0])} – ${px(pl.invalidacion[1])}</b></div>
        <div><span>Stop (${pl.stop_regla === 'giro' ? 'último giro' : f(c.stop_atr, 1) + ' ATR'})</span><b style="color:var(--down)">${px(pl.stop)}</b></div>
        <div><span>Distancia al stop · ATR</span><b>${f(tm.distancia_stop_pct, 2)} % · ${px(pl.atr)}</b></div>
        <div><span>Objetivo 1 (1 R)</span><b style="color:var(--up)">${px(pl.objetivo1)}</b></div>
        <div><span>Objetivo 2 (2 R)</span><b style="color:var(--up)">${px(pl.objetivo2)}</b></div></div>
      ${avisos.map(x => `<div class="seAv">⚠ ${esc(x)}</div>`).join('')}`;
    const plan = dec.operar ? detalle : `<div class="seVer seNo">NO OPERAR</div><div>${esc(dec.motivo)}</div>
      <details id="sePlanD"${verPlan ? ' open' : ''}><summary>Ver el plan descartado (${pl.sentido.toLowerCase()})</summary>${detalle}</details>`;
    return `<h3>Plan de escenario · ${esc(tfSel)}</h3>${plan}<!--NIV-->
      <h3>Niveles cercanos${dec.operar ? ' y tamaño · plan' : ' ·'} ${pl.sentido.toLowerCase()} en ${esc(tfSel)}</h3>
      <table><tr><th>Nivel cercano</th><th>Precio</th><th>Dist.</th><th>Benef./riesgo${c.diferencial_pct ? ' · con dif.' : ''}</th></tr>
        ${ob.a_favor.slice(0, 6).map(fila).join('') || '<tr><td colspan="4" class="izq seDim">sin niveles por delante</td></tr>'}
        ${ob.entre_entrada_y_stop.length ? '<tr><th colspan="4" style="text-align:left">Entre la entrada y el stop</th></tr>' + ob.entre_entrada_y_stop.slice(0, 4).map(fila).join('') : ''}</table>
      ${!dec.operar ? '' : `<table style="margin-top:6px"><tr><th>Tamaño (${f(tm.riesgo_pct, 2)} % de ${f(c.capital, 0)} $)</th><th>Sin dif.</th><th>Con dif. (${f(c.diferencial_pct, 2)} %)</th></tr>
        <tr><td>Cantidad · nocional</td><td colspan="2">${f(tm.cantidad, tm.cantidad >= 100 ? 2 : 6)} · ${f(tm.nocional, 2)} $</td></tr>
        <tr><td>Benef./riesgo 1 · 2</td><td>${f(tm.rr1)} · ${f(tm.rr2)}</td><td>${f(tm.rr_neto1)} · ${f(tm.rr_neto2)}</td></tr>
        <tr><td>Pierdes en el stop</td><td style="color:var(--down)">−${f(tm.perdida_si_stop_sin_dif)} $</td><td style="color:var(--down)">−${f(tm.perdida_si_stop)} $</td></tr>
        <tr><td>Ganas obj. 1 / 2</td><td style="color:var(--up)">${f(tm.ganancia1_sin_dif)} / ${f(tm.ganancia2_sin_dif)} $</td><td style="color:var(--up)">${f(tm.ganancia1)} / ${f(tm.ganancia2)} $</td></tr></table>`}`;
  }
  function htmlSeg() {
    const M = AtlasSentiMotor, s = seg;
    if (!s) return '<h3>Seguimiento hacia delante</h3><p class="seDim">cargando…</p>';
    const g = (t, x) => `<tr><td>${t}</td><td>${x.n}</td><td>${icTxt(x)}</td><td style="color:${colorR(x.r_medio)}">${x.n ? fs(x.r_medio) : '—'}</td></tr>`;
    const est = {abierta: 'abierto', stop: 'stop', objetivo: 'objetivo 2', tiempo: 'por tiempo'};
    let viejo = '';
    try { if (global.AtlasOperar) { const e = AtlasOperar.estadisticas(leer(REG_OP, [])), a = e.todos.sin_diferencial;
      if (a.n) viejo = `<p class="seDim">Registro anterior de Operar: ${a.n} cerrados, ${f(a.acierto_pct, 0)} % de aciertos, R medio ${fs(a.r_medio)}.</p>`; } } catch (e) {}
    return `<h3>Seguimiento hacia delante · ${esc(o.moneda().t)}</h3>
      <table><tr><th>Cerrados</th><th>N</th><th>Aciertos</th><th>R medio</th></tr>${g('Todos', s.todos)}${g('Muy alcista / Muy bajista', s.fuertes)}</table>
      <p class="seDim">Pendientes ${s.pendientes}. Cada lectura que abres aquí se guarda con su plan y se sigue ${cfg().horizonte} velas con las que vienen después (objetivo 2 gana, stop pierde, si no, cierre por tiempo). Aparte del historial: solo cuenta desde que se apuntó.</p>
      ${s.ultimas.length ? `<table><tr><th>Vela</th><th>Plan</th><th>Resultado</th><th>R</th></tr>${s.ultimas.map(x => { const r = x.resultado;
        return `<tr><td>${hora(x.t * 1000)} <span class="seDim">${esc(x.tf)}</span></td><td style="color:${x.plan.sentido === 'LARGO' ? 'var(--up)' : 'var(--down)'}">${x.plan.sentido}</td>
          <td>${r && r.estado !== 'abierta' ? est[r.estado] : 'abierto'}</td><td>${r && r.r_bruto !== undefined && r.estado !== 'abierta' ? fs(r.r_bruto) : '—'}</td></tr>`; }).join('')}</table>` : ''}${viejo}`;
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
    const fl = u.cambio && u.cambio.flecha ? `<span style="color:${u.cambio.flecha > 0 ? '#22e6d8' : '#ff4d6a'}">${u.cambio.flecha > 0 ? '▲' : '▼'}</span> ` : '';
    const plan = htmlPlan(u).split('<!--NIV-->');  // orden pedido por Jose: plan → temporalidades → niveles cercanos
    cu.innerHTML = `<div class="seZona">${fl}<span style="color:${COL[u.zona]}">${esc(u.nombre)}</span> <small>${fs(u.puntuacion, 0)}</small></div>
      ${u.cambio && u.cambio.flecha ? `<div class="seDim">Cambia desde ${esc(M.ZONAS[u.cambio.de])} en la vela anterior.</div>` : ''}
      ${global.AtlasBallenas ? `<button class="chip" id="seBalIr" style="display:block;width:100%;text-align:left;margin:6px 0">${AtlasBallenas.linea(bal)}</button>` : ''}
      <canvas id="seBars"></canvas><canvas id="seGauge"></canvas>
      <div class="seKv"><div><span>Acuerdo real</span><b>${acuerdo}</b></div><div><span>Opiniones independientes</span><b>${f(res.independientes, 1)} de 11</b></div>
        <div><span>Osciladores</span><b>${fs(u.osciladores)}</b></div><div><span>Tendencia</span><b>${fs(u.tendencia)}</b></div>
        <div class="ancho"><span>Régimen (fijo: ATR % > 1,5 × mediana → alta volatilidad; ADX ≥ 25 → tendencia; si no, rango)</span><b>${esc(u.regimen_nombre)} <span class="seDim">ADX ${f(u.adx, 0)} · ATR ${f(u.atr_pct, 2)} % · pesos osc. ${f(u.pesos_bloques[0], 1)} / tend. ${f(u.pesos_bloques[1], 1)}</span></b></div>
        ${(u.divergencias || []).map(x => `<div class="ancho"><span>${esc(x.nombre)}</span><b style="color:${x.sentido > 0 ? '#22e6d8' : '#ff4d6a'}">${esc(x.texto)} <span class="seDim">hace ${x.hace} velas</span></b></div>`).join('')}</div>
      ${plan[0]}
      <h3>Temporalidades ${tag}</h3>
      <table>${MTF.map(t => { const x = mtf[t], z = x && x.zona !== null ? x.zona : null, pr = x ? x.prob : null;
        const dv = x && x.div && x.div.length ? ` <span style="color:${x.div[0].sentido > 0 ? '#22e6d8' : '#ff4d6a'}">◆</span>` : '';
        return `<tr class="tf${t === tfSel ? ' sel' : ''}" data-tf="${t}"><td>${t}${dv}</td><td>${mini(x ? x.punt : null)}</td><td>${x && x.punt !== null ? fs(x.punt, 0) : x ? '—' : '…'}</td>
          <td style="color:${z === null ? '#7d8fa3' : COL[z]}">${z === null ? (x ? 'sin datos' : '…') : M.ZONAS[z]}
          ${pr ? `<div class="seDim">${x.sentido === 'LARGO' ? '▲' : '▼'} ${pr.zona.n ? f(pr.zona.acierto_pct, 0) + ' %' : '—'} en ${pr.zona.n} · ${decidir(z, pr).operar ? etiqueta(pr) : '<b class="seNo">NO OPERAR</b>'}</div>` : ''}</td></tr>`; }).join('')}</table>
      <div class="seDim">Debajo de cada zona: acierto del plan de esa temporalidad en la misma zona y si se puede operar. Toca una para verla aquí y en el gráfico. ◆ = divergencia.</div>
      ${plan[1] || ''}
      ${global.AtlasBallenas ? AtlasBallenas.html(bal, esc(m.t)) : ''}
      <h3>Línea en el tiempo · últimas 160 velas</h3><canvas id="seLinea"></canvas>
      <h3>Flujo · no mueve la aguja</h3>
      ${ctx ? `<div class="seKv"><div><span>Delta 20 velas</span><b>${ctx.delta === null ? '—' : fs(ctx.delta, 1) + ' %'}${ctx.cvd === null ? '' : ctx.cvd > 0 ? ' · CVD ↑' : ' · CVD ↓'}</b></div>
        <div><span>Funding</span><b>${ctx.funding === null ? '—' : fs(ctx.funding, 4) + ' %'}</b></div>
        <div><span>Interés abierto 24 h</span><b>${ctx.oi === null ? '—' : fs(ctx.oi, 1) + ' %'}</b></div>
        <div><span>Largos / cortos (cuentas)</span><b>${ctx.ls === null ? '—' : f(ctx.ls.ratio, 2) + ' · ' + f(ctx.ls.largos, 0) + ' % largos'}</b></div></div>
      <h3>Contexto Atlas · no mueve la aguja</h3>
      <div class="seKv"><div><span>C3 · BTC diario vs SMA 200</span><b style="color:${ctx.c3 ? (ctx.c3.encima ? '#22e6d8' : '#ff4d6a') : 'inherit'}">${ctx.c3 ? (ctx.c3.encima ? 'encima' : 'debajo') + ' (' + fs(ctx.c3.dist, 1) + ' %)' : '—'}</b></div>
        <div><span>Liquidez estimada a 3 ATR</span><b>${liq ? `↑ ${f(liq.arriba / 1e6, 1)} · ↓ ${f(liq.abajo / 1e6, 1)} M` : '—'}</b></div></div>` : '<p class="seDim">cargando…</p>'}
      <h3>Antes en «${esc(u.nombre)}» · ${res.n} velas, sin solapes</h3>
      <table><tr><th>Después</th><th>Casos</th><th>Media</th><th>${ref}</th><th>Azar</th><th>p azar</th></tr>
      ${h.map(r => `<tr><td>${r.horizonte} velas</td><td>${r.n}${r.n < 30 ? ' <span style="color:#ffb547">pocos</span>' : ''}</td><td>${r.media_pct === null ? '—' : fs(r.media_pct) + ' %'}</td>
        <td>${r.favor_pct === null ? '—' : f(r.favor_pct, 0) + ' %'}</td><td>${r.azar_media_pct === null ? '—' : fs(r.azar_media_pct) + ' % · ' + f(r.azar_favor_pct, 0) + ' %'}</td>
        <td style="color:${r.p_azar !== null && r.p_azar < 0.05 ? '#22e6d8' : 'inherit'}">${r.p_azar === null ? '—' : f(r.p_azar, 2)}</td></tr>`).join('')}</table>
      ${htmlSeg()}
      <p class="seDim">Los avisos de Telegram (BTC y ADA) los manda el PC.</p>`;
    barras(cu.querySelector('#seBars'), u); medidor(cu.querySelector('#seGauge'), u); linea(cu.querySelector('#seLinea'));
    if (global.AtlasBallenas) { AtlasBallenas.dibujar(cu.querySelector('#seBalG'), bal);
      cu.querySelector('#seBalIr').onclick = () => cu.querySelector('#seBal').scrollIntoView({behavior: 'smooth'}); }
    const pd = cu.querySelector('#sePlanD'); if (pd) pd.ontoggle = () => { verPlan = pd.open; };
    cu.querySelectorAll('tr.tf').forEach(tr => tr.onclick = () => { const t = tr.dataset.tf; if (t === tfSel) return;
      tfSel = t; if (o.irTf) o.irTf(t); calcular(); });
  }

  /* ---- Posición larga (BTC y ADA): motor de operar.js, mismos tramos apuntados que tenía Operar ---- */
  const posGuardada = () => { const x = leer(POS, {}); x.abiertas = x.abiertas || {}; x.historial = x.historial || []; return x; };
  function pintarPosSel() {
    const box = o.el.querySelector('#sePosSel');
    box.innerHTML = LARGAS.map(m => `<button class="chip${m === larga ? ' sel' : ''}" data-pl="${m}">${m}</button>`).join('') + '<button class="chip" id="sePosAct">Actualizar</button>';
    box.querySelectorAll('[data-pl]').forEach(b => b.onclick = () => { larga = b.dataset.pl; pintarPosSel(); cargarPosicion(); });
    box.querySelector('#sePosAct').onclick = cargarPosicion;
  }
  async function cargarPosicion() {
    if (!global.AtlasOperar) { o.el.querySelector('#sePos').innerHTML = '<div class="seErr">Falta operar.js</div>'; return; }
    pos = null; pintarPosicion();
    try {
      const sym = larga + 'USDT', m = {s: sym};
      const [diario, ahora] = await Promise.all([cargar(m, '1d', 1000), o.pedir(`/api/v3/klines?symbol=${sym}&interval=1m&limit=1`, m)]);
      const datos = posGuardada(), c = cfg();
      pos = AtlasOperar.posicion(diario.filas, ahora && ahora.length ? +ahora[ahora.length - 1][4] : null,
        (datos.abiertas[larga] || {}).tramos || [], {capital: c.capital, diferencial_pct: c.diferencial_pct});
      pos.historial = datos.historial.filter(x => x.moneda === larga).slice(-20).reverse();
    } catch (e) { pos = {error: 'No se pudo calcular: ' + (e && e.message || e)}; }
    pintarPosicion();
  }
  function pintarPosicion() {
    const box = o.el.querySelector('#sePos'), r = pos;
    if (!r) { box.innerHTML = '<div class="seDim">Cargando…</div>'; return; }
    if (r.error) { box.innerHTML = `<div class="seErr">${esc(r.error)}</div>`; return; }
    if (r.estado !== 'ok') { box.innerHTML = `<div class="seAv">${esc(r.motivo || r.estado)}</div>`; return; }
    const p = r.posicion, cf = r.config, usd = v => v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + f(v) + ' $';
    let h = `<div class="seKv"><div><span>Precio ahora</span><b>${px(r.precio)}</b></div>
        <div><span>Máximo (${dia(r.maximo_t)})</span><b>${px(r.maximo)}</b></div>
        <div><span>Caída desde el máximo</span><b style="color:${r.caida_actual_pct > 0 ? 'var(--down)' : 'inherit'}">${f(r.caida_actual_pct, 1)} %</b></div>
        <div><span>Cierre sobre SMA 200 (C3)</span><b style="color:${r.c3 ? 'var(--up)' : 'var(--down)'}">${r.c3 ? 'sí' : 'no'} · ${px(r.sma200)}</b></div></div>
      <table><tr><th>Tramo</th><th>Precio</th><th>¿Llegó?</th><th>Apuntado</th></tr>
      ${r.tramos.map(t => `<tr><td>${t.tramo} (−${f(t.caida_pct, 0)} %)</td><td>${px(t.precio)}</td><td>${t.alcanzado ? '<b style="color:var(--up)">sí</b>' : '<span class="seDim">no</span>'}</td>
        <td>${t.apuntado ? px(t.apuntado.precio) + ' · ' + f(t.apuntado.apalancamiento, 1) + 'x' : '—'}</td></tr>`).join('')}</table>
      <div class="seDim">Cada tramo ${f(r.tramos[0].importe)} $ a 1x. Precio medio con los 4: <b>${px(r.precio_medio_plan)}</b>. Stop: cierre diario bajo el tramo 4 (${px(r.stop_tramo4)}) o −${f(cf.perdida_max_pct, 0)} % del capital. Salida: stop que sigue a ${f(cf.trail_atr, 0)} ATR diarios. Diferencial ${f(r.diferencial_pct, 3)} % por lado.</div>`;
    (r.alertas || []).forEach(a => { h += `<div class="seAv${/^[A-ZÁÉÍÓÚ ]{6}/.test(a) || /liquidación/.test(a) ? ' rojo' : ''}">${esc(a)}</div>`; });
    if (p) {
      h += `<div class="seKv"><div><span>Precio medio</span><b>${px(p.precio_medio)}</b></div>
        <div><span>Apalancamiento</span><b>${f(p.apalancamiento)}x</b></div>
        <div><span>Liquidación</span><b style="color:${p.liquidacion && p.liquidacion >= p.stop ? 'var(--down)' : 'inherit'}">${p.liquidacion ? px(p.liquidacion) : 'ninguna (1x)'}</b></div>
        <div><span>Margen / nocional</span><b>${f(p.margen, 0)} / ${f(p.nocional, 0)} $</b></div>
        <div><span>Resultado sin dif.</span><b style="color:${colorR(p.resultado_sin_diferencial)}">${usd(p.resultado_sin_diferencial)}</b></div>
        <div><span>Resultado con dif.</span><b style="color:${colorR(p.resultado)}">${usd(p.resultado)}</b></div>
        <div><span>Stop (tramo 4 / −${f(cf.perdida_max_pct, 0)} %)</span><b style="color:var(--down)">${px(p.stop)}</b></div>
        <div><span>Stop que sigue · vigente</span><b>${px(p.stop_sigue)} · <span style="color:var(--down)">${px(p.stop_vigente)}</span></b></div></div>
      <table><tr><th>Subir a</th><th>Liquidación</th><th>¿Se puede?</th></tr>
      ${p.subir_apalancamiento.map(x => `<tr><td>${f(x.apalancamiento, 1)}x</td><td>${px(x.liquidacion)}</td>
        <td class="izq">${x.permitido ? '<b style="color:var(--up)">sí</b>' : '<span style="color:var(--down)">no</span><div class="seDim">' + esc(x.motivos.join('; ')) + '</div>'}</td></tr>`).join('')}</table>`;
    }
    h += `<div class="seForm" style="margin-top:8px">
        <label>Tramo<select id="seTr_n"><option>1</option><option>2</option><option>3</option><option>4</option></select></label>
        <label>Apalancamiento<select id="seTr_a"><option value="1">1x</option><option value="1.5">1,5x</option><option value="2">2x</option></select></label>
        <label>Precio de entrada<input id="seTr_p" inputmode="decimal" placeholder="${px(r.precio)}"></label></div>
      <div class="seFila"><button class="chip" id="seTrOk">Apuntar tramo</button>
        ${p ? `<button class="chip" id="seTrCerrar">${cerrarArmado ? '¿Seguro? Pulsa otra vez' : 'Cerrar posición apuntada'}</button>` : ''}</div>
      <div class="seErr" id="seTrErr"></div>`;
    if ((r.historial || []).length) h += `<div class="seDim">Cerradas: ${r.historial.map(x => `${hora(x.cerrada)} (${(x.tramos || []).length} tramos${x.precio_cierre ? ', cierre ' + px(x.precio_cierre) : ''})`).join(' · ')}</div>`;
    box.innerHTML = h;
    box.querySelector('#seTrOk').onclick = apuntarTramo;
    const c = box.querySelector('#seTrCerrar'); if (c) c.onclick = cerrarPosicion;
  }
  function apuntarTramo() {
    const err = o.el.querySelector('#seTrErr');
    const precio = AtlasDecision.numero(o.el.querySelector('#seTr_p').value, pos && pos.precio);
    if (!(precio > 0)) { err.textContent = 'Pon el precio al que abriste el tramo.'; return; }
    const datos = posGuardada(), n = Number(o.el.querySelector('#seTr_n').value);
    const ab = datos.abiertas[larga] || (datos.abiertas[larga] = {tramos: [], abierta: Date.now()});
    ab.tramos = ab.tramos.filter(x => +x.tramo !== n);
    ab.tramos.push({tramo: n, precio, apalancamiento: Number(o.el.querySelector('#seTr_a').value), t: Date.now()});
    escribir(POS, datos);
    cargarPosicion();
  }
  function cerrarPosicion() {
    if (!cerrarArmado) { cerrarArmado = true; pintarPosicion(); setTimeout(() => { cerrarArmado = false; }, 6000); return; }
    cerrarArmado = false;
    const datos = posGuardada(), ab = datos.abiertas[larga];
    if (ab) { delete datos.abiertas[larga]; datos.historial.push(Object.assign({}, ab, {moneda: larga, cerrada: Date.now(), precio_cierre: pos && pos.precio})); }
    escribir(POS, datos);
    cargarPosicion();
  }

  function abrir(opts) {
    if (!o) { css(); o = Object.assign({}, opts, {el: crear()}); } else Object.assign(o, opts);
    const tf = o.tf ? o.tf() : '1h';
    tfSel = MTF.includes(tf) ? tf : '1h';
    const actual = String(o.moneda().s || '').replace(/USDT$/, '');
    if (LARGAS.includes(actual)) larga = actual;
    o.el.classList.add('on');
    pintarAjustes(); pintarPosSel();
    calcular(); cargarPosicion();
  }
  // Lectura de 1h para la Portada: mismas velas y mismo motor que el panel, sin abrirlo. Nunca lanza.
  async function lectura(pedir, m) {
    try { const r = AtlasSentiMotor.calcular((await cargar(m, '1h', 3000, pedir)).v, cfg()); return r.estado === 'ok' ? r.ultimo : null; } catch (e) { return null; }
  }
  global.AtlasSentimiento = {abrir, capital, fijarCapital, lectura};
})(typeof window !== 'undefined' ? window : globalThis);
