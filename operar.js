/* Atlas · pestaña «Operar» del móvil: botón «Analizar» (siempre LARGO o CORTO) y modo «Posición larga» (BTC y ADA).
 *
 * Traducción a JavaScript de apps/features/operar.py (motor «operar-2») y apps/features/posicion_larga.py de Atlas:
 * mismas reglas, mismos valores por defecto y el mismo resultado con las mismas velas (comprobado contra Python).
 * Solo velas CERRADAS de Binance spot (1m, 3m, 5m, 15m, 30m y 1h; diarias para el contexto y la Posición larga).
 *
 * SIN VENTAJA DEMOSTRADA: ninguno de los elementos que vota ha pasado las pruebas del proyecto y sumarlos no crea
 * ventaja. La «probabilidad» es lo que pasó antes en las últimas ~5.000 velas con la misma puntuación, no una
 * predicción. No es una recomendación y no envía órdenes: la operación la abres tú en Quantfury.
 *
 * Quantfury no cobra comisión: el único coste es el diferencial (campo propio, 0 por defecto); todo sale sin y con él.
 *
 * Cada análisis se guarda en ESTE móvil (localStorage «atlasOperarReg», últimos 500) y al abrir la pestaña se mira qué
 * pasó después (stop, objetivo 2 o cierre por tiempo). Los tramos de la Posición larga se apuntan en «atlasOperarPos».
 *
 * Motor: AtlasOperar.analizar(klines, tf, diario, diarioBtc, cfg, parar, conHistorico) ·
 *        AtlasOperar.resolver(plan, klines, h, diferencial) · AtlasOperar.posicion(diario, precio, tramos, cfg)
 * Pantalla: AtlasOperar.abrir({ pedir, monedaActual })
 */
(function (global) {
  'use strict';

  const VERSION_MOTOR = 'operar-2';
  const AVISO = 'Sin ventaja demostrada, no es una recomendación. La probabilidad es lo que pasó antes en casos parecidos, ' +
    'no una predicción. Atlas no envía órdenes: la operación la abres tú en Quantfury.';
  const AVISO_TF_CORTA = 'En velas de menos de 1 h el diferencial pesa mucho más: en el estudio del proyecto la ruptura en 1h ' +
    'ganaba +0,036 R por señal en bruto y quedaba a cero con solo 0,036 % de coste por lado.';
  const TFS = {'1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000};
  const DIA_MS = 86400000;
  const APALANCAMIENTOS = [[10, 0.2], [25, 0.3], [50, 0.3], [100, 0.2]];
  const MM = 0.005;
  const LOG_PASO = Math.log(1.0025);  // casillas de liquidez de 0,25 % (escala logarítmica fija)
  const INICIO_HISTORIA = 200;
  const NOMBRES = {tendencia: 'Tendencia (EMA 50/200)', ema20: 'EMA 20', rsi: 'RSI 14', cvd: 'Delta / CVD (20 velas)',
    velas_delta: 'Velas Δ', poc: 'POC (100 velas)', estructura: 'Estructura (pivotes 5/5)',
    fibonacci: 'Fibonacci (último tramo)', liquidez: 'Liquidez estimada (pools)', diario: 'Contexto diario (tipo C3)'};
  const PESOS = {tendencia: 2, ema20: 1, rsi: 1, cvd: 1, velas_delta: 1, poc: 1, estructura: 1, fibonacci: 1, liquidez: 1, diario: 1};
  const NO_INCLUIDOS = [
    {nombre: 'Patrones (figuras)', motivo: '33 de 36 figuras sin ventaja en el estudio; míralas en su pestaña'},
    {nombre: 'Derivados (OI, funding)', motivo: 'son de futuros, bloqueados en la oficina; D1-D5 rechazados'},
    {nombre: 'D3', motivo: 'regla diaria de 72 h en prueba hacia delante, no sirve para entradas de 1m a 1h'},
  ];
  // Riesgo por operación 0,5 % (ADR-0006) como en «Mi operativa» del PC; diferencial 0 hasta que lo midas.
  const CFG0 = {umbral: 0.4, rr_min: 1.5, stop_atr: 1.5, horizonte: 48, capital: 1000, riesgo_pct: 0.5,
    diferencial_pct: 0.0, apalancamiento_max: 1.0};
  const LIMITES = {umbral: [0.05, 1], rr_min: [0, 10], stop_atr: [0.25, 10], capital: [1e-6, 1e9], riesgo_pct: [0.01, 2],
    diferencial_pct: [0, 2], apalancamiento_max: [0.01, 1], horizonte: [5, 500]};

  function validar(cfg0) {
    const cfg = Object.assign({}, CFG0);
    for (const k of Object.keys(CFG0)) if (cfg0 && cfg0[k] !== undefined && cfg0[k] !== null) cfg[k] = Number(cfg0[k]);
    for (const [k, [lo, hi]] of Object.entries(LIMITES)) {
      const x = cfg[k];
      if (!Number.isFinite(x) || x < lo || x > hi || (k === 'horizonte' && !Number.isInteger(x)))
        throw new Error(`${k} debe estar entre ${lo} y ${hi}`);
    }
    return cfg;
  }

  // ------------------------------------------------------------------------------------------- formato (igual que Python)
  function fmt(x) {  // _fmt: 2, 4 o 6 decimales, miles con punto y decimales con coma
    const d = Math.abs(x) >= 100 ? 2 : Math.abs(x) >= 1 ? 4 : 6;
    const [ent, dec] = Math.abs(x).toFixed(d).split('.');
    return (x < 0 ? '-' : '') + ent.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + dec;
  }
  const usdt = x => x >= 1e6 ? fmt(x / 1e6) + ' M USDT' : x >= 1e3 ? fmt(x / 1e3) + ' K USDT' : fmt(x) + ' USDT';
  const conSigno = (x, d) => { const s = x.toFixed(d); return s[0] === '-' ? s : '+' + s; };
  const g = x => String(x);  // como {x:g} de Python para los valores de los ajustes
  const coma = s => s.replace(/\./g, ',');
  const signo = (x, y) => x ? 1 : y ? -1 : 0;

  // ------------------------------------------------------------------------------------------- velas
  function normalizar(filas) {
    const m = new Map();
    for (const f of filas || []) {
      if (!Array.isArray(f) || f.length < 7) continue;
      const vtbRaw = f.length >= 12 ? f[9] : f[6];
      const nums = [f[0], f[1], f[2], f[3], f[4], f[5], vtbRaw].map(x => (x === null || x === undefined || x === '' || typeof x === 'boolean') ? NaN : Number(x));
      if (!nums.every(Number.isFinite)) continue;
      const [t, o, h, l, c, v, vtb] = nums;
      if (Math.min(o, h, l, c) <= 0 || h < l || v < 0 || !(vtb >= 0 && vtb <= v * (1 + 1e-9))) continue;
      m.set(Math.trunc(t), {t: Math.trunc(t), o, h, l, c, v, vtb: Math.min(vtb, v)});
    }
    return [...m.keys()].sort((a, b) => a - b).map(k => m.get(k));
  }

  // ------------------------------------------------------------------------------------------- series
  function ema(x, n) {
    const k = 2 / (n + 1), out = [];
    for (let i = 0; i < x.length; i++) out.push(i === 0 ? x[i] : x[i] * k + out[i - 1] * (1 - k));
    return out;
  }
  function rsiSerie(c, n = 14) {
    const out = new Array(c.length).fill(null);
    if (c.length < n + 1) return out;
    let gg = 0, p = 0;
    for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; gg += Math.max(d, 0); p += Math.max(-d, 0); }
    gg /= n; p /= n;
    for (let i = n; i < c.length; i++) {
      if (i > n) { const d = c[i] - c[i - 1]; gg = (gg * (n - 1) + Math.max(d, 0)) / n; p = (p * (n - 1) + Math.max(-d, 0)) / n; }
      out[i] = p === 0 ? (gg > 0 ? 100 : 50) : 100 - 100 / (1 + gg / p);
    }
    return out;
  }
  function atrSerie(v, n = 14) {
    const out = new Array(v.length).fill(0);
    if (v.length < n + 1) return out;
    const tr = [v[0].h - v[0].l];
    for (let i = 1; i < v.length; i++) tr.push(Math.max(v[i].h - v[i].l, Math.abs(v[i].h - v[i - 1].c), Math.abs(v[i].l - v[i - 1].c)));
    let a = 0; for (let i = 1; i <= n; i++) a += tr[i]; a /= n;
    out[n] = a;
    for (let i = n + 1; i < v.length; i++) { a = (a * (n - 1) + tr[i]) / n; out[i] = a; }
    return out;
  }
  function pivotes(v, lado = 5) {  // el pivote de la vela j solo se conoce en la vela j + lado
    const out = [];
    for (let i = lado; i < v.length - lado; i++) {
      const h = v[i].h, lo = v[i].l;
      let altoOk = true, bajoOk = true;
      for (let j = i - lado; j < i; j++) { if (!(h > v[j].h)) altoOk = false; if (!(lo < v[j].l)) bajoOk = false; }
      for (let j = i + 1; j <= i + lado; j++) { if (!(h >= v[j].h)) altoOk = false; if (!(lo <= v[j].l)) bajoOk = false; }
      if (altoOk) out.push([i, 'H', h]);
      if (bajoOk) out.push([i, 'L', lo]);
    }
    return out;
  }
  function pocEn(v, i, ventana = 100, casillas = 50) {
    const a = Math.max(0, i - ventana + 1);
    if (i - a + 1 < 20) return null;
    let lo = Infinity, hi = -Infinity;
    for (let j = a; j <= i; j++) { if (v[j].l < lo) lo = v[j].l; if (v[j].h > hi) hi = v[j].h; }
    if (hi <= lo) return null;
    const paso = (hi - lo) / casillas, vol = new Array(casillas).fill(0);
    for (let j = a; j <= i; j++) { const x = v[j], tip = (x.h + x.l + x.c) / 3; vol[Math.min(casillas - 1, Math.max(0, Math.trunc((tip - lo) / paso)))] += x.v; }
    let k = 0; for (let j = 1; j < casillas; j++) if (vol[j] > vol[k]) k = j;
    return lo + (k + 0.5) * paso;
  }
  function senalDelta(v, i, n = 20) {  // «Velas Δ» con n = 20 y umbral 0: +1 compra, -1 venta
    if (i < n) return 0;
    const x = v[i];
    let maxH = -Infinity, minL = Infinity;
    for (let j = i - n; j < i; j++) { if (v[j].h > maxH) maxH = v[j].h; if (v[j].l < minL) minL = v[j].l; }
    const d = 2 * x.vtb - x.v;
    if (x.h > maxH && d < 0) return -1;
    if (x.l < minL && d > 0) return 1;
    return 0;
  }
  const casilla = p => Math.floor(Math.log(p) / LOG_PASO);
  const centro = b => Math.exp((b + 0.5) * LOG_PASO);

  // Montículo con orden de tuplas como heapq de Python (las tuplas iguales son indistinguibles)
  function Monticulo() { this.a = []; }
  const menor = (x, y) => x[0] !== y[0] ? x[0] < y[0] : x[1] !== y[1] ? x[1] < y[1] : x[2] < y[2];
  Monticulo.prototype.push = function (x) {
    const a = this.a; a.push(x); let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (menor(a[i], a[p])) { [a[i], a[p]] = [a[p], a[i]]; i = p; } else break; }
  };
  Monticulo.prototype.pop = function () {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && menor(a[l], a[m])) m = l;
        if (r < a.length && menor(a[r], a[m])) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]]; i = m;
      }
    }
    return top;
  };

  // Liquidaciones ESTIMADAS vivas en cada vela (modelo de Pools de liquidez); un nivel muere cuando una vela lo toca
  function liquidezSerie(v, atr) {
    const vivo = new Map(), largos = new Monticulo(), cortos = new Monticulo(), out = [];
    const quitar = (b, w) => { const r = (vivo.get(b) || 0) - w; if (r <= 1e-9 * Math.max(1, w)) vivo.delete(b); else vivo.set(b, r); };
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      while (largos.a.length && -largos.a[0][0] >= x.l) { const [, b, w] = largos.pop(); quitar(b, w); }
      while (cortos.a.length && cortos.a[0][0] <= x.h) { const [, b, w] = cortos.pop(); quitar(b, w); }
      const e = (x.h + x.l + x.c) / 3;
      for (const [apal, wa] of APALANCAMIENTOS) for (const largo of [true, false]) {
        const precio = largo ? e * (1 - 1 / apal + MM) : e * (1 + 1 / apal - MM);
        const peso = (largo ? x.vtb : x.v - x.vtb) * e * wa;
        if (peso <= 0) continue;
        const b = casilla(precio);
        vivo.set(b, (vivo.get(b) || 0) + peso);
        (largo ? largos : cortos).push([largo ? -precio : precio, b, peso]);
      }
      const c = x.c, a3 = 3 * atr[i];
      let arriba = 0, abajo = 0;
      for (let b = casilla(Math.max(c - a3, 1e-12)), b1 = casilla(c + a3); b <= b1; b++) {
        const u = vivo.get(b);
        if (!u) continue;
        const px = centro(b);
        if (c < px && px <= c + a3) arriba += u; else if (c - a3 <= px && px <= c) abajo += u;
      }
      const niveles = {};
      for (const [lado, b0, b1] of [['arriba', casilla(c), casilla(c * 1.3)], ['abajo', casilla(c * 0.7), casilla(c)]]) {
        const lista = [];
        for (let b = b0; b <= b1; b++) if (vivo.has(b) && (lado === 'arriba' ? centro(b) > c : centro(b) < c)) lista.push([b, vivo.get(b)]);
        if (!lista.length) { niveles[lado] = null; continue; }
        let tope = -Infinity; for (const [, u] of lista) if (u > tope) tope = u;
        const fuertes = lista.filter(([, u]) => u >= 0.5 * tope).map(([b]) => b);
        niveles[lado] = centro(lado === 'arriba' ? Math.min(...fuertes) : Math.max(...fuertes));
      }
      out.push({arriba, abajo, nivel_arriba: niveles.arriba, nivel_abajo: niveles.abajo});
    }
    return out;
  }

  // ------------------------------------------------------------------------------------------- contexto
  function contexto(v, tf, diario, diarioBtc) {
    const c = v.map(x => x.c), tfMs = TFS[tf];
    const ctx = {v, c, e20: ema(c, 20), e50: ema(c, 50), e200: ema(c, 200), rsi: rsiSerie(c, 14), atr: atrSerie(v, 14),
      delta: v.map(x => 2 * x.vtb - x.v), piv: pivotes(v, 5)};
    ctx.senal_vd = v.map((_, i) => senalDelta(v, i));
    ctx.liq = liquidezSerie(v, ctx.atr);
    const diarioDe = d => {  // (cierre diario > SMA 200, < SMA 200) con días ya cerrados, o null
      const out = [], suma = [0];
      for (const x of d) suma.push(suma[suma.length - 1] + x.c);
      let k = 0;
      for (const x of v) {
        const cierre = x.t + tfMs;
        while (k < d.length && d[k].t + DIA_MS <= cierre) k++;
        if (k < 200) { out.push(null); continue; }
        const sma = (suma[k] - suma[k - 200]) / 200, ult = d[k - 1].c;
        out.push([ult > sma, ult < sma]);
      }
      return out;
    };
    ctx.dia = diarioDe(diario);
    ctx.dia_btc = diarioDe(diarioBtc);
    ctx.pivotesHasta = i => ctx.piv.filter(p => p[0] + 5 <= i);
    return ctx;
  }

  // ------------------------------------------------------------------------------------------- votos
  function votar(ctx, i, piv, detalle = true) {
    const ult = ctx.c[i], atr = ctx.atr[i];
    piv = (piv == null ? ctx.pivotesHasta(i) : piv).slice(-60);
    const votos = [];
    const add = (clave, voto, disponible, texto) => {
      const t = detalle ? (typeof texto === 'function' ? texto() : (texto || '')) : '';
      votos.push({clave, nombre: NOMBRES[clave], voto: disponible ? voto : 0, peso: PESOS[clave], disponible, detalle: t});
    };
    const e50 = ctx.e50[i], e200 = ctx.e200[i];
    add('tendencia', signo(ult > e200 && e50 > e200, ult < e200 && e50 < e200), i >= 199,
      () => i >= 199 ? `cierre ${fmt(ult)} · EMA 50 ${fmt(e50)} · EMA 200 ${fmt(e200)}` : 'hacen falta 200 velas');
    const e20 = ctx.e20[i], e20p = i >= 5 ? ctx.e20[i - 5] : e20, sube = e20 > e20p, baja = e20 < e20p;
    add('ema20', signo(ult > e20 && sube, ult < e20 && baja), i >= 25,
      () => `EMA 20 ${fmt(e20)} ${sube ? 'subiendo' : baja ? 'bajando' : 'plana'}`);
    const r = ctx.rsi[i];
    add('rsi', r === null ? 0 : signo(r > 50 && r < 70, r > 30 && r < 50), r !== null,
      () => r === null ? 'pocas velas' : coma(`RSI ${r.toFixed(1)}`) + (r >= 70 || r <= 30 ? ' (extremo: no vota)' : ''));
    const a = Math.max(0, i - 19);
    let vol20 = 0, del20 = 0;
    for (let j = a; j <= i; j++) vol20 += ctx.v[j].v;
    for (let j = a; j <= i; j++) del20 += ctx.delta[j];
    const cvd = vol20 > 0 ? 100 * del20 / vol20 : 0;
    add('cvd', signo(cvd > 2, cvd < -2), vol20 > 0 && i >= 19, () => coma(`delta 20 velas ${conSigno(cvd, 1)} % del volumen`));
    let sVd = 0, hace = 0;
    for (let j = i; j > Math.max(19, i - 5); j--) if (ctx.senal_vd[j]) { sVd = ctx.senal_vd[j]; hace = i - j; break; }
    add('velas_delta', sVd, i >= 20, () => sVd ? `${sVd > 0 ? 'COMPRA' : 'VENTA'} hace ${hace} velas` : 'sin señal en las 5 últimas velas');
    const p = pocEn(ctx.v, i);
    add('poc', p === null ? 0 : signo(ult > p + 0.25 * atr, ult < p - 0.25 * atr), p !== null, () => p === null ? 'pocas velas' : `POC ${fmt(p)}`);
    const altos = piv.filter(x => x[1] === 'H').slice(-2), bajos = piv.filter(x => x[1] === 'L').slice(-2);
    if (altos.length === 2 && bajos.length === 2) {
      const hh = altos[1][2] > altos[0][2], hl = bajos[1][2] > bajos[0][2], lh = altos[1][2] < altos[0][2], ll = bajos[1][2] < bajos[0][2];
      add('estructura', signo(hh && hl, lh && ll), true, () => `máximos ${hh ? 'crecientes' : lh ? 'decrecientes' : 'iguales'}, ` +
        `mínimos ${hl ? 'crecientes' : ll ? 'decrecientes' : 'iguales'}`);
    } else add('estructura', 0, false, 'faltan pivotes');
    let fibOk = false;
    if (piv.length) {
      const up = piv[piv.length - 1];
      let prev = null; for (let k = piv.length - 2; k >= 0; k--) if (piv[k][1] !== up[1]) { prev = piv[k]; break; }
      if (prev) {
        const alto = up[1] === 'H' ? up[2] : prev[2], bajo = up[1] === 'H' ? prev[2] : up[2];
        if (alto > bajo) {
          fibOk = true;
          if (up[1] === 'H') {
            const nivel = alto - 0.618 * (alto - bajo);
            add('fibonacci', ult >= nivel ? 1 : ult < bajo ? -1 : 0, true, () => `tramo alcista ${fmt(bajo)} → ${fmt(alto)}, 61,8 % en ${fmt(nivel)}`);
          } else {
            const nivel = bajo + 0.618 * (alto - bajo);
            add('fibonacci', ult <= nivel ? -1 : ult > alto ? 1 : 0, true, () => `tramo bajista ${fmt(alto)} → ${fmt(bajo)}, 61,8 % en ${fmt(nivel)}`);
          }
        }
      }
    }
    if (!fibOk) add('fibonacci', 0, false, 'sin tramo claro entre los dos últimos giros');
    const lq = ctx.liq[i], arriba = lq.arriba, abajo = lq.abajo;
    add('liquidez', signo(arriba > 1.5 * abajo && arriba > 0, abajo > 1.5 * arriba && abajo > 0), arriba + abajo > 0 && atr > 0,
      () => `a menos de 3 ATR: arriba ${usdt(arriba)}, abajo ${usdt(abajo)}`);
    const da = ctx.dia[i], db = ctx.dia_btc[i];
    if (!da || !db) add('diario', 0, false, 'faltan velas diarias');
    else add('diario', signo(da[0] && db[0], da[1] && db[1]), true,
      () => `moneda ${da[0] ? 'sobre' : 'bajo'} su media de 200 días, BTC ${db[0] ? 'sobre' : 'bajo'} la suya`);
    return votos;
  }

  function puntuacion(votos) {
    let pesos = 0, suma = 0;
    for (const x of votos) if (x.disponible) pesos += x.peso;
    for (const x of votos) if (x.disponible) suma += x.peso * x.voto;
    return pesos > 0 ? Math.round(suma / pesos * 1e6) / 1e6 : 0;
  }

  function direccion(ctx, i, votos, s) {  // signo; con 0, la tendencia; luego la EMA 20; luego el color de la vela
    if (s) return s > 0 ? 1 : -1;
    for (const clave of ['tendencia', 'ema20']) { const x = votos.find(v => v.clave === clave); if (x.voto) return x.voto; }
    return ctx.v[i].c >= ctx.v[i].o ? 1 : -1;
  }

  // ------------------------------------------------------------------------------------------- plan
  function rrNeto(entrada, stop, objetivo, difLadoPct) {
    const c = difLadoPct / 100, d = stop < entrada ? 1 : -1;
    const ganancia = d * (objetivo - entrada) - c * (entrada + objetivo), perdida = Math.abs(entrada - stop) + c * (entrada + stop);
    return perdida > 0 ? ganancia / perdida : 0;
  }

  function geometria(ctx, i, d, stopAtr, piv) {
    const atr = ctx.atr[i];
    if (atr <= 0) return null;
    const entrada = ctx.c[i], sAtr = entrada - d * stopAtr * atr, tipo = d > 0 ? 'L' : 'H', ult60 = piv.slice(-60);
    let giro = null;
    for (let k = ult60.length - 1; k >= 0; k--) if (ult60[k][1] === tipo && d * (entrada - ult60[k][2]) > 0) { giro = ult60[k][2]; break; }
    const sGiro = giro !== null ? giro - d * 0.1 * atr : null;
    let stop = sGiro === null ? sAtr : (d > 0 ? Math.min(sAtr, sGiro) : Math.max(sAtr, sGiro));
    if (stop <= 0) stop = entrada * 0.5;
    const r = Math.abs(entrada - stop), t1 = entrada + d * r;
    let t2 = entrada + d * 2 * r, t2Liq = false, avisoLiq = null;
    const nivel = ctx.liq[i][d > 0 ? 'nivel_arriba' : 'nivel_abajo'];
    if (nivel !== null) {
      const dist = Math.abs(nivel - entrada);
      if (r < dist && dist < 2 * r) { t2 = nivel; t2Liq = true; } else if (dist <= r) avisoLiq = nivel;
    }
    return {sentido: d > 0 ? 'LARGO' : 'CORTO', entrada, stop, stop_regla: sGiro !== null && stop === sGiro ? 'giro' : 'atr',
      objetivo1: t1, objetivo2: t2, objetivo2_liquidez: t2Liq, liquidez_antes_obj1: avisoLiq, atr};
  }

  function resolverV(pl, v, horizonte, dif) {
    const d = pl.sentido === 'LARGO' ? 1 : -1, e = +pl.entrada, s = +pl.stop, t1 = +pl.objetivo1, t2 = +pl.objetivo2;
    let t1t = false, salida = null, estado = 'abierta', n = v.length;
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      if (d > 0 ? x.l <= s : x.h >= s) { salida = s; estado = 'stop'; n = i + 1; break; }
      if (d > 0 ? x.h >= t1 : x.l <= t1) t1t = true;
      if (d > 0 ? x.h >= t2 : x.l <= t2) { salida = t2; estado = 'objetivo'; n = i + 1; break; }
    }
    if (salida === null && v.length >= horizonte) { salida = v[horizonte - 1].c; estado = 'tiempo'; }
    const out = {estado, velas: n, objetivo1_tocado: t1t || estado === 'objetivo'};
    if (salida !== null) {
      const r = Math.abs(e - s);
      Object.assign(out, {salida, r_bruto: r > 0 ? d * (salida - e) / r : 0, r_neto: rrNeto(e, s, salida, dif)});
    }
    return out;
  }
  // Resultado de un análisis guardado con las velas posteriores (stop antes que objetivo si caen en la misma vela)
  function resolver(pl, posteriores, horizonte, dif) {
    return resolverV(pl, normalizar(posteriores).slice(0, horizonte), horizonte, dif);
  }

  // ------------------------------------------------------------------------------------------- probabilidad histórica
  function wilson(k, n, z = 1.959964) {  // IC 95 % de una proporción, en %
    if (n <= 0) return null;
    const p = k / n, den = 1 + z * z / n, cen = (p + z * z / (2 * n)) / den;
    const marg = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den;
    return [100 * Math.max(0, cen - marg), 100 * Math.min(1, cen + marg)];
  }
  function grupoCasos(casos, clave) {
    const n = casos.length;
    let k = 0, suma = 0;
    for (const x of casos) if (x[clave] > 0) k++;
    for (const x of casos) suma += x[clave];
    const ic = wilson(k, n);
    return {n, aciertos: k, acierto_pct: n ? 100 * k / n : null, ic95: ic, r_medio: n ? suma / n : null};
  }

  function historico(ctx, d, s, cfg, dif) {
    const v = ctx.v, n = v.length, h = cfg.horizonte;
    const grupos = {exacta: [], parecida: [], azar: []}, libre = {exacta: -1, parecida: -1, azar: -1};
    let kPiv = 0;
    const piv = [];
    for (let i = INICIO_HISTORIA; i < n - 1; i++) {
      while (kPiv < ctx.piv.length && ctx.piv[kPiv][0] + 5 <= i) piv.push(ctx.piv[kPiv++]);
      const votos = votar(ctx, i, piv, false), si = puntuacion(votos);
      if (direccion(ctx, i, votos, si) !== d) continue;
      const en = ['exacta', 'parecida', 'azar'].filter(gr => i > libre[gr] &&
        (gr === 'azar' || (gr === 'parecida' && Math.abs(si - s) <= 0.15 + 1e-9) || (gr === 'exacta' && si === s)));
      if (!en.length) continue;
      const geo = geometria(ctx, i, d, cfg.stop_atr, piv);
      if (!geo) continue;
      const res = resolverV(geo, v.slice(i + 1, i + 1 + h), h, dif);
      if (res.estado === 'abierta') continue;
      const fin = i + res.velas, caso = {r_bruto: res.r_bruto, r_neto: res.r_neto};
      for (const gr of en) { grupos[gr].push(caso); libre[gr] = fin; }
    }
    const out = {velas: Math.max(0, n - 1 - INICIO_HISTORIA), desde_t: n > INICIO_HISTORIA ? v[INICIO_HISTORIA].t : null,
      hasta_t: n ? v[n - 1].t : null, puntuacion: s, sentido: d > 0 ? 'LARGO' : 'CORTO'};
    for (const [nombre, casos] of Object.entries(grupos))
      out[nombre] = {sin_diferencial: grupoCasos(casos, 'r_bruto'), con_diferencial: grupoCasos(casos, 'r_neto')};
    const ex = out.exacta.sin_diferencial;
    out.fiable = ex.n >= 30;
    out.nota = ex.n < 30 ? 'Pocos casos: la cifra no es fiable.' :
      'Si el intervalo de la puntuación se solapa con el del azar, los votos no aportan nada.';
    return out;
  }

  // ------------------------------------------------------------------------------------------- análisis
  function planVivo(ctx, i, d, cfg, piv) {
    const gm = geometria(ctx, i, d, cfg.stop_atr, piv);
    if (!gm) return null;
    const e = gm.entrada, s = gm.stop, t1 = gm.objetivo1, t2 = gm.objetivo2, c = cfg.diferencial_pct / 100;
    const r = Math.abs(e - s), riesgoUnidad = r + c * (e + s);
    const riesgoPct = d > 0 ? cfg.riesgo_pct : cfg.riesgo_pct / 2;  // cortos con la mitad (decisión de Jose)
    let cantidad = cfg.capital * riesgoPct / 100 / riesgoUnidad;
    const tope = cfg.capital * cfg.apalancamiento_max, limitado = cantidad * e > tope;
    if (limitado) cantidad = tope / e;
    const avisos = [];
    if (d < 0) avisos.push(`Corto: se arriesga la mitad (${coma(g(riesgoPct))} % de la cuenta). Lo principal es la posición larga.`);
    if (gm.liquidez_antes_obj1 !== null) avisos.push(`Hay liquidez fuerte en ${fmt(gm.liquidez_antes_obj1)}, antes del objetivo 1: el precio puede girarse ahí.`);
    if (limitado) avisos.push(`El tamaño queda limitado por el capital (sin apalancamiento): arriesgas menos del ${coma(g(riesgoPct))} %.`);
    const gan = (t, cc) => cantidad * (d * (t - e) - cc * (e + t));
    return Object.assign({}, gm, {riesgo_pct: riesgoPct, distancia_stop_pct: 100 * r / e, atr_pct: 100 * gm.atr / e,
      diferencial_pct: cfg.diferencial_pct, rr1: rrNeto(e, s, t1, 0), rr2: rrNeto(e, s, t2, 0),
      rr_neto1: rrNeto(e, s, t1, cfg.diferencial_pct), rr_neto2: rrNeto(e, s, t2, cfg.diferencial_pct),
      diferencial_ida_vuelta_pct: 2 * cfg.diferencial_pct, diferencial_sobre_stop_pct: 100 * c * (e + s) / riesgoUnidad,
      cantidad, nocional: cantidad * e, nocional_pct: 100 * cantidad * e / cfg.capital,
      perdida_si_stop: cantidad * riesgoUnidad, perdida_si_stop_sin_dif: cantidad * r,
      ganancia_objetivo1: gan(t1, c), ganancia_objetivo2: gan(t2, c),
      ganancia_objetivo1_sin_dif: gan(t1, 0), ganancia_objetivo2_sin_dif: gan(t2, 0),
      limitado_por_capital: limitado, avisos});
  }

  function analizar(velas, tf, diario, diarioBtc, cfg0, parar = [], conHistorico = true) {
    const cfg = validar(cfg0);
    if (!(tf in TFS)) throw new Error(`temporalidad no soportada: ${tf} (1m, 3m, 5m, 15m, 30m o 1h)`);
    const v = normalizar(velas);
    const base = {motor: VERSION_MOTOR, tf, aviso: AVISO, no_incluidos: NO_INCLUIDOS, aviso_tf: tf !== '1h' ? AVISO_TF_CORTA : '', config: cfg};
    if (v.length < 60) return Object.assign(base, {estado: 'pocas_velas', veredicto: null, puntuacion: 0, votos: [],
      avisos: [`Hacen falta al menos 60 velas cerradas con volumen comprador (hay ${v.length}).`], plan: null, historico: null, velas: v.length});
    const dia = normalizar(diario || []), diaBtc = diarioBtc != null ? normalizar(diarioBtc) : dia;
    const ctx = contexto(v, tf, dia, diaBtc), i = v.length - 1, piv = ctx.pivotesHasta(i);
    const votos = votar(ctx, i, piv), s = puntuacion(votos), d = direccion(ctx, i, votos, s);
    const pl = planVivo(ctx, i, d, cfg, piv);
    const avisos = [], tend = votos.find(x => x.clave === 'tendencia');
    if (Math.abs(s) < cfg.umbral) avisos.push(`Acuerdo débil: ${coma(`puntuación ${conSigno(s, 2)} (con menos de ±${g(cfg.umbral)}`)} los votos están repartidos).`);
    if (tend.disponible && tend.voto === -d) avisos.push('Va contra la tendencia de fondo (EMA 200).');
    if (pl && cfg.diferencial_pct > 0 && pl.rr_neto2 < cfg.rr_min)
      avisos.push(`Con el diferencial (${coma(`${g(cfg.diferencial_pct)} % por lado) el objetivo 2 da ${pl.rr_neto2.toFixed(2)} R (mínimo ${g(cfg.rr_min)})`)}: el diferencial se come buena parte.`);
    for (const m of parar || []) avisos.push('Freno de pérdidas: ' + m);
    const aFavor = votos.filter(x => x.disponible && x.voto === d).length, enContra = votos.filter(x => x.disponible && x.voto === -d).length;
    const hist = conHistorico ? historico(ctx, d, s, cfg, cfg.diferencial_pct) : null;
    return Object.assign(base, {estado: 'ok', veredicto: d > 0 ? 'LARGO' : 'CORTO',
      fuerza: Math.abs(s) >= cfg.umbral && tend.voto !== -d ? 'clara' : 'débil', puntuacion: s, a_favor: aFavor, en_contra: enContra,
      votos, avisos, plan: pl, historico: hist, velas: v.length, vela_cierre_t: v[i].t + TFS[tf], precio: v[i].c});
  }

  function estadisticas(filas) {  // aciertos del registro hacia delante, sin y con diferencial, todos y los de acuerdo claro
    const hechos = filas.filter(x => x.resultado && x.resultado.r_neto != null);
    const grupo = sel => { const casos = sel.map(x => ({r_bruto: +x.resultado.r_bruto, r_neto: +x.resultado.r_neto}));
      return {sin_diferencial: grupoCasos(casos, 'r_bruto'), con_diferencial: grupoCasos(casos, 'r_neto'), concluyente: casos.length >= 30}; };
    return {todos: grupo(hechos), claros: grupo(hechos.filter(x => x.fuerza === 'clara')),
      pendientes: filas.filter(x => x.plan != null && (x.resultado || {estado: 'abierta'}).estado === 'abierta').length};
  }

  // ------------------------------------------------------------------------------------------- Posición larga (SIN PROBAR)
  const AVISO_POS = 'SIN PROBAR: los tramos y las reglas son razonables, pero ninguno está validado. Atlas no envía órdenes: los ' +
    'tramos los abres tú en Quantfury y aquí solo los apuntas.';
  const POS0 = {capital: 1000, caidas: [10, 20, 30, 40], ventana_maximo: 180, perdida_max_pct: 20, trail_atr: 3,
    apalancamiento_max: 2, diferencial_pct: 0};

  function validarPos(c0) {
    const c = Object.assign({}, POS0);
    for (const k of Object.keys(POS0)) if (c0 && c0[k] !== undefined && c0[k] !== null) c[k] = k === 'caidas' ? c0[k].map(Number) : Number(c0[k]);
    if (!(c.capital > 0 && c.capital <= 1e9)) throw new Error('el capital debe ser mayor que 0');
    const ca = c.caidas, ord = [...ca].sort((x, y) => x - y);
    if (ca.length !== 4 || ca.some(x => !(x > 0 && x < 95)) || ca.some((x, k) => x !== ord[k]) || new Set(ca).size !== 4)
      throw new Error('hacen falta 4 caídas crecientes entre 0 y 95 %');
    if (!(c.ventana_maximo >= 20 && c.ventana_maximo <= 1000) || !(c.perdida_max_pct >= 1 && c.perdida_max_pct <= 50))
      throw new Error('ventana del máximo de 20 a 1000 días; pérdida máxima de 1 a 50 %');
    if (!(c.trail_atr >= 0.5 && c.trail_atr <= 10) || !(c.apalancamiento_max >= 1 && c.apalancamiento_max <= 2) ||
        !(c.diferencial_pct >= 0 && c.diferencial_pct <= 2))
      throw new Error('stop que sigue de 0,5 a 10 ATR; apalancamiento de 1x a 2x; diferencial de 0 a 2 %');
    return c;
  }
  function atrDiario(d, n = 14) {
    if (d.length < n + 1) return null;
    const tr = [];
    for (let i = 1; i < d.length; i++) tr.push(Math.max(d[i].h - d[i].l, Math.abs(d[i].h - d[i - 1].c), Math.abs(d[i].l - d[i - 1].c)));
    let a = 0; for (let k = 0; k < n; k++) a += tr[k]; a /= n;
    for (let k = n; k < tr.length; k++) a = (a * (n - 1) + tr[k]) / n;
    return a;
  }
  const liquidacion = (medio, apal) => apal <= 1 ? null : medio * (1 - 1 / apal + MM);

  function posicion(diario, precioActual, tramos, cfg0) {
    const cfg = validarPos(cfg0), d = normalizar(diario);
    if (d.length < 30) return {estado: 'pocas_velas', aviso: AVISO_POS, motivo: `hacen falta 30 velas diarias (hay ${d.length})`};
    const ult = d[d.length - 1], ahora = precioActual && precioActual > 0 ? precioActual : ult.c;
    const ventana = d.slice(-cfg.ventana_maximo);
    let kMax = 0; for (let k = 1; k < ventana.length; k++) if (ventana[k].h >= ventana[kMax].h) kMax = k;
    const maximo = ventana[kMax].h, tMax = ventana[kMax].t;
    let minimoDesde = Infinity; for (let k = kMax; k < ventana.length; k++) if (ventana[k].l < minimoDesde) minimoDesde = ventana[k].l;
    let sma200 = null;
    if (d.length >= 200) { let s = 0; for (const x of d.slice(-200)) s += x.c; sma200 = s / 200; }
    const c3 = sma200 !== null && ult.c > sma200, atr = atrDiario(d), parte = cfg.capital / 4;
    const plan = cfg.caidas.map((caida, k) => { const precio = maximo * (1 - caida / 100);
      return {tramo: k + 1, caida_pct: caida, precio, importe: parte, alcanzado: minimoDesde <= precio, apuntado: null}; });
    let inv = 0; for (const x of plan) inv += 1 / x.precio;
    const medioPlan = 4 / inv;
    const reales = new Map();  // el último apunte de cada número vale (como un dict de Python)
    for (const t of tramos || []) {
      const nn = Math.trunc(Number(t.tramo || 0)), p = Number(t.precio || 0) || 0, a = Number(t.apalancamiento || 1) || 1;
      if (nn >= 1 && nn <= 4 && p > 0 && a >= 1 && a <= cfg.apalancamiento_max) reales.set(nn, {tramo: nn, precio: p, apalancamiento: a, t: t.t == null ? null : t.t});
    }
    for (const x of plan) x.apuntado = reales.get(x.tramo) || null;
    let cantidad = 0, nocEntrada = 0;
    for (const r of reales.values()) cantidad += parte * r.apalancamiento / r.precio;
    for (const r of reales.values()) nocEntrada += parte * r.apalancamiento;
    const margen = parte * reales.size;
    const out = {estado: 'ok', aviso: AVISO_POS, config: cfg, maximo, maximo_t: tMax, minimo_desde_maximo: minimoDesde,
      cierre_diario: ult.c, cierre_t: ult.t, precio: ahora, caida_actual_pct: 100 * (1 - ahora / maximo), sma200, c3,
      atr_diario: atr, tramos: plan, precio_medio_plan: medioPlan, diferencial_pct: cfg.diferencial_pct, posicion: null, alertas: []};
    const stopTramo4 = plan[3].precio;
    out.stop_tramo4 = stopTramo4;
    if (!reales.size) { out.alertas.push('Sin tramos apuntados. Cuando abras uno en Quantfury, apúntalo aquí.'); return out; }
    const medio = nocEntrada / cantidad, c = cfg.diferencial_pct / 100, valor = cantidad * ahora;
    const pnl = valor - nocEntrada - c * (nocEntrada + valor), pnlSin = valor - nocEntrada;
    const stopPerdida = medio - cfg.perdida_max_pct / 100 * cfg.capital / cantidad, stop = Math.max(stopTramo4, stopPerdida);
    let t0 = null; for (const r of reales.values()) if (r.t && (t0 === null || r.t < t0)) t0 = r.t;
    let maxCierre = null; for (const x of d) if (t0 === null || x.t + DIA_MS > t0) if (maxCierre === null || x.c > maxCierre) maxCierre = x.c;
    if (maxCierre === null) maxCierre = ult.c;
    const sigue = atr ? maxCierre - cfg.trail_atr * atr : null;
    const apal = margen ? nocEntrada / margen : 1, liqActual = liquidacion(medio, apal), enBeneficio = ahora > medio;
    const niveles = [];
    for (const a of [1.5, 2.0]) {
      if (a > cfg.apalancamiento_max) continue;
      const liq = liquidacion(medio, a), motivos = [];
      if (!c3) motivos.push('el cierre diario no está sobre la SMA 200 (filtro C3)');
      if (!enBeneficio) motivos.push('la posición no va en positivo');
      if (liq !== null && liq >= stop) motivos.push('la liquidación quedaría por encima del stop');
      niveles.push({apalancamiento: a, liquidacion: liq, permitido: !motivos.length, motivos});
    }
    const alertas = [];
    if (ult.c < stopTramo4) alertas.push('CIERRE DIARIO BAJO EL TRAMO 4: la regla dice cerrar la posición.');
    if (pnl <= -cfg.perdida_max_pct / 100 * cfg.capital) alertas.push(`PÉRDIDA DEL ${g(cfg.perdida_max_pct)} % DEL CAPITAL: la regla dice cerrar la posición.`);
    if (sigue !== null && sigue > stop && ult.c < sigue) alertas.push('Cierre diario bajo el stop que sigue al precio: la regla dice salir.');
    if (liqActual !== null && liqActual >= stop) alertas.push('Tu liquidación está por encima del stop: baja el apalancamiento.');
    out.posicion = {tramos: reales.size, cantidad, precio_medio: medio, margen, nocional: valor, apalancamiento: apal,
      liquidacion: liqActual, resultado: pnl, resultado_pct_capital: 100 * pnl / cfg.capital, resultado_sin_diferencial: pnlSin,
      diferencial_ida_vuelta: c * (nocEntrada + valor), en_beneficio: enBeneficio, stop_tramo4: stopTramo4, stop_perdida: stopPerdida,
      stop, stop_sigue: sigue, stop_vigente: sigue !== null ? Math.max(stop, sigue) : stop, max_cierre: maxCierre, subir_apalancamiento: niveles};
    out.alertas = alertas;
    return out;
  }

  const motor = {VERSION_MOTOR, AVISO, CFG0, TFS, analizar, resolver, estadisticas, rrNeto, normalizar, validar, posicion, liquidacion, wilson};
  if (typeof module !== 'undefined' && module.exports) { module.exports = motor; return; }

  // =========================================================================================== pantalla del móvil
  const MONEDAS = ['BTC', 'ADA', 'LINK', 'XRP', 'SOL'], LARGAS = ['BTC', 'ADA'];
  const REG = 'atlasOperarReg', AJ = 'atlasOperarCfg', SEL = 'atlasOperarSel', POS = 'atlasOperarPos';
  const VELAS = 5000;  // historia para la probabilidad de acierto (5 peticiones de 1.000)
  const leer = (k, d) => { try { const x = JSON.parse(localStorage.getItem(k) || 'null'); return x == null ? d : x; } catch { return d; } };
  const escribir = (k, x) => { try { localStorage.setItem(k, JSON.stringify(x)); } catch {} };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const n2 = (v, d = 2) => v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('es-ES', {minimumFractionDigits: d, maximumFractionDigits: d});
  const px = v => v == null ? '—' : n2(v, Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 1 ? 4 : 6);
  const pct = (v, d = 2) => v == null || !isFinite(v) ? '—' : n2(v, d) + ' %';
  const usd = v => v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + n2(v) + ' $';
  const hora = ms => new Date(ms).toLocaleString('es-ES', {timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'});
  const dia = ms => ms ? new Date(ms).toLocaleDateString('es-ES', {timeZone: 'Europe/Madrid'}) : '—';
  const COLOR = {LARGO: 'var(--up)', CORTO: 'var(--down)', 'NO OPERAR': 'var(--orange)'};
  const colorR = v => v > 0 ? 'var(--up)' : v < 0 ? 'var(--down)' : 'inherit';
  let o = null, sel = Object.assign({moneda: 'BTC', tf: '1h', larga: 'BTC'}, leer(SEL, {})), ocupado = false, ultimo = null, pos = null, cerrarArmado = false;
  if (!MONEDAS.includes(sel.moneda)) sel.moneda = 'BTC';
  if (!(sel.tf in TFS)) sel.tf = '1h';
  if (!LARGAS.includes(sel.larga)) sel.larga = 'BTC';
  const cfg = () => { const c = Object.assign({}, CFG0); const gu = leer(AJ, {});
    for (const k of Object.keys(CFG0)) if (gu[k] !== undefined && gu[k] !== null) c[k] = gu[k]; return c; };

  function css() {
    const st = document.createElement('style');
    st.textContent = `
#opHoja{position:fixed;inset:0;z-index:110;display:none;background:var(--bg);overflow:auto;-webkit-overflow-scrolling:touch;
  padding:calc(env(safe-area-inset-top) + 8px) 12px calc(env(safe-area-inset-bottom) + 16px)}
#opHoja.on{display:block}
#opHoja h2{margin:0;font-size:18px;color:var(--cyan)} #opHoja h3{margin:14px 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--dim)}
.opTop{display:flex;align-items:center;gap:8px;margin-bottom:6px} .opTop .chip{margin-left:auto}
.opFila{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0} .opFila .chip.sel{color:var(--cyan);border-color:var(--cyan)}
.opAv{margin:6px 0;padding:7px 10px;border-radius:10px;font-size:13px;border:1px solid rgba(255,181,71,.55);background:rgba(255,181,71,.10);color:#ffd59a}
.opAv.fijo{font-weight:700} .opAv.rojo{border-color:rgba(255,77,106,.7);background:rgba(255,77,106,.12);color:#ffb3bd;font-weight:700}
#opBtn{width:100%;margin:8px 0 4px;padding:13px;font-size:18px;font-weight:800;border-radius:12px;border:1px solid var(--cyan);
  background:rgba(34,230,216,.14);color:var(--cyan)}
#opBtn:disabled{opacity:.5}
.opVer{font-size:32px;font-weight:800;letter-spacing:.04em;margin:6px 0 2px} .opVer small{font-size:14px;font-weight:600;letter-spacing:0;color:var(--dim)}
.opProb{font-size:24px;font-weight:800}
.opDim{color:var(--dim);font-size:12.5px}
.opBarra{position:relative;height:10px;border-radius:5px;margin:8px 0 2px;background:linear-gradient(90deg,rgba(255,77,106,.55),rgba(255,255,255,.08) 50%,rgba(31,209,138,.55))}
.opBarra i{position:absolute;top:-3px;width:4px;height:16px;border-radius:2px;background:#fff} .opBarra s{position:absolute;top:-2px;width:1px;height:14px;background:rgba(255,255,255,.45)}
.opNum{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;margin:6px 0}
.opNum div{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:6px 8px}
.opNum b{display:block;font-size:15.5px} .opNum span{color:var(--dim);font-size:11px}
#opHoja table{width:100%;border-collapse:collapse;font-size:12.5px} #opHoja td,#opHoja th{padding:5px 4px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
#opHoja th{color:var(--dim);font-weight:600} #opHoja td.r,#opHoja th.r{text-align:right;white-space:nowrap}
.opForm{display:grid;grid-template-columns:1fr 1fr;gap:8px} .opForm label{display:flex;flex-direction:column;gap:3px;color:var(--dim);font-size:12px}
.opForm input,.opForm select{background:var(--panel);border:1px solid var(--line);color:var(--ink);border-radius:8px;padding:8px;font-size:15px}
.opErr{color:var(--down);font-size:13px;min-height:16px}`;
    document.head.appendChild(st);
  }

  function crear() {
    const d = document.createElement('div');
    d.id = 'opHoja'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'opT');
    d.innerHTML = `<div class="opTop"><h2 id="opT">🎯 Operar</h2><button class="chip" id="opCerrar">Cerrar</button></div>
      <div class="opAv fijo">⚠ Sin ventaja demostrada, no es una recomendación. Ninguno de estos elementos ha pasado las pruebas del proyecto y sumarlos no crea ventaja. La probabilidad es lo que pasó antes, no una predicción. Atlas no envía órdenes: la operación, si la haces, la abres tú en Quantfury.</div>
      <div class="opFila" id="opMon"></div><div class="opFila" id="opTf"></div>
      <button id="opBtn">Analizar</button><div class="opErr" id="opErr"></div>
      <div id="opRes"></div>
      <h3>Votos de cada elemento</h3><div id="opVotos" class="opDim">—</div>
      <h3>Posición larga (BTC y ADA)</h3>
      <div class="opFila" id="opLar"></div>
      <div id="opPos" class="opDim">—</div>
      <div class="opDim">Los cortos siguen en «Analizar», aparte y con la mitad de riesgo.</div>
      <h3>¿Acierta? Registro de este móvil</h3><div id="opReg" class="opDim">—</div>
      <h3>Ajustes</h3>
      <div class="opForm">
        <label>Diferencial Quantfury (% por lado)<input id="opA_diferencial_pct" inputmode="decimal"></label>
        <label>Capital ($)<input id="opA_capital" inputmode="decimal"></label>
        <label>Riesgo por operación (%)<input id="opA_riesgo_pct" inputmode="decimal"></label>
        <label>Puntuación «acuerdo claro»<input id="opA_umbral" inputmode="decimal"></label>
        <label>Benef./riesgo mín. (solo avisa)<input id="opA_rr_min" inputmode="decimal"></label>
        <label>Stop mínimo (ATR)<input id="opA_stop_atr" inputmode="decimal"></label>
        <label>Velas que se sigue<input id="opA_horizonte" inputmode="numeric"></label>
      </div>
      <div class="opFila"><button class="chip" id="opAjOk">Guardar ajustes</button><button class="chip" id="opAjDef">Valores normales</button></div>
      <div class="opErr" id="opAjErr"></div>
      <div class="opDim">Quantfury no cobra comisión: el único coste es el diferencial (0 hasta que lo midas). Riesgo 0,5 % como en el PC; en cortos se usa la mitad. Se guarda solo en este móvil.</div>`;
    document.body.appendChild(d);
    d.querySelector('#opCerrar').onclick = () => d.classList.remove('on');
    d.querySelector('#opBtn').onclick = analizarAhora;
    d.querySelector('#opAjOk').onclick = guardarAjustes;
    d.querySelector('#opAjDef').onclick = () => { escribir(AJ, {}); pintarAjustes(); d.querySelector('#opAjErr').textContent = ''; };
    return d;
  }

  function pintarSel() {
    const h = o.el;
    h.querySelector('#opMon').innerHTML = MONEDAS.map(m => `<button class="chip${m === sel.moneda ? ' sel' : ''}" data-om="${m}">${m}</button>`).join('');
    h.querySelector('#opTf').innerHTML = Object.keys(TFS).map(t => `<button class="chip${t === sel.tf ? ' sel' : ''}" data-ot="${t}">${t}</button>`).join('');
    h.querySelector('#opLar').innerHTML = LARGAS.map(m => `<button class="chip${m === sel.larga ? ' sel' : ''}" data-ol="${m}">${m}</button>`).join('') +
      '<button class="chip" id="opPosAct">Actualizar</button>';
    h.querySelectorAll('[data-om]').forEach(b => b.onclick = () => { sel.moneda = b.dataset.om; escribir(SEL, sel); pintarSel(); });
    h.querySelectorAll('[data-ot]').forEach(b => b.onclick = () => { sel.tf = b.dataset.ot; escribir(SEL, sel); pintarSel(); });
    h.querySelectorAll('[data-ol]').forEach(b => b.onclick = () => { sel.larga = b.dataset.ol; escribir(SEL, sel); pintarSel(); cargarPosicion(); });
    h.querySelector('#opPosAct').onclick = cargarPosicion;
  }

  const CAMPOS = ['diferencial_pct', 'capital', 'riesgo_pct', 'umbral', 'rr_min', 'stop_atr', 'horizonte'];
  function pintarAjustes() {
    const c = cfg();
    for (const k of CAMPOS) o.el.querySelector('#opA_' + k).value = String(c[k]).replace('.', ',');
  }

  function guardarAjustes() {
    const err = o.el.querySelector('#opAjErr'), nuevo = {};
    for (const k of CAMPOS) {
      let s = String(o.el.querySelector('#opA_' + k).value).trim().replace(/\s/g, '');
      if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
      nuevo[k] = Number(s);
    }
    try { validar(nuevo); escribir(AJ, nuevo); err.style.color = 'var(--up)'; err.textContent = 'Guardado.'; }
    catch (e) { err.style.color = ''; err.textContent = e.message; }
  }

  async function velas(sym, tf, limite, desde) {
    const q = `/api/v3/klines?symbol=${sym}&interval=${tf}&limit=${limite}` + (desde != null ? `&startTime=${desde}` : '');
    const k = await o.pedir(q);
    const ahora = Date.now();
    return k.filter(x => +x[6] < ahora);  // solo velas cerradas
  }

  // Las últimas n velas cerradas, de 1.000 en 1.000 desde la más antigua (como historia() del PC)
  async function historia(sym, tf, n) {
    const paso = tf === '1d' ? DIA_MS : TFS[tf];
    let desde = (Math.floor(Date.now() / paso) - n) * paso;
    const filas = [];
    while (filas.length < n + 2) {
      const lote = await velas(sym, tf, 1000, desde);
      if (!lote.length) break;
      filas.push(...lote);
      if (lote.length < 1000) break;
      desde = +lote[lote.length - 1][0] + paso;
    }
    return filas.slice(-n);
  }

  function filaHist(t, x) {
    if (!x || !x.n) return `<tr><td>${t}</td><td class="r">0</td><td class="r">—</td><td class="r">—</td></tr>`;
    return `<tr><td>${t}<div class="opDim">IC 95 % ${n2(x.ic95[0], 0)}–${n2(x.ic95[1], 0)} %</div></td><td class="r">${x.n}</td>
      <td class="r"><b>${pct(x.acierto_pct, 0)}</b></td><td class="r" style="color:${colorR(x.r_medio)}">${n2(x.r_medio)}</td></tr>`;
  }

  function bloqueHist(h, dif, horizonte) {
    if (!h) return '';
    const ex = h.exacta || {}, princ = (dif > 0 ? ex.con_diferencial : ex.sin_diferencial) || {};
    const tabla = (clave, titulo) => `<table style="margin-top:4px"><tr><th>${titulo}</th><th class="r">Casos</th><th class="r">Aciertos</th><th class="r">R medio</th></tr>
      ${filaHist('Misma puntuación (' + n2(h.puntuacion) + ')', h.exacta[clave])}${filaHist('Parecida (±0,15)', h.parecida[clave])}
      ${filaHist('Al azar (' + esc(h.sentido) + ' en todas las velas)', h.azar[clave])}</table>`;
    return `<h3>Probabilidad de acierto histórica</h3>
      <div><span class="opProb">${princ.n ? pct(princ.acierto_pct, 0) : '—'}</span>
      <span class="opDim">${princ.n ? `en ${princ.n} casos (IC 95 % ${n2(princ.ic95[0], 0)}–${n2(princ.ic95[1], 0)} %) ${dif > 0 ? 'con' : 'sin'} diferencial` : 'sin casos con esta puntuación'}</span></div>
      ${h.fiable ? '' : `<div class="opAv">${esc(h.nota)}</div>`}
      <div class="opDim">Acierto = objetivo 2 o cierre en positivo a las ${horizonte} velas. Últimas ${n2(h.velas, 0)} velas (${dia(h.desde_t)} a ${dia(h.hasta_t)}), sin solaparse. Si «al azar» acierta igual o más, la puntuación no aporta.</div>
      ${tabla('sin_diferencial', 'Sin diferencial')}${tabla('con_diferencial', 'Con diferencial (' + n2(dif) + ' %)')}`;
  }

  function pintarResultado(r) {
    const box = o.el.querySelector('#opRes');
    if (!r) { box.innerHTML = '<div class="opDim">Elige moneda y temporalidad y pulsa «Analizar».</div>'; o.el.querySelector('#opVotos').innerHTML = '—'; return; }
    if (!r.veredicto) { box.innerHTML = (r.avisos || []).map(m => `<div class="opAv">${esc(m)}</div>`).join(''); return; }
    const p = r.plan, c = r.config, u = c.umbral, dif = c.diferencial_pct, posB = Math.max(0, Math.min(100, (r.puntuacion + 1) * 50));
    let h = `<div class="opDim">${esc(r.moneda)} · ${esc(r.tf)} · ${hora(r.momento)} · cierre ${px(r.precio)}</div>
      <div class="opVer" style="color:${COLOR[r.veredicto]}">${esc(r.veredicto)} <small>acuerdo ${esc(r.fuerza)}</small></div>
      <div class="opDim">Puntuación ${n2(r.puntuacion)} (−1 corto, +1 largo; «clara» desde ±${n2(u)}) · a favor ${r.a_favor || 0}, en contra ${r.en_contra || 0}</div>
      <div class="opBarra"><s style="left:${(1 - u) * 50}%"></s><s style="left:${(1 + u) * 50}%"></s><i style="left:calc(${posB}% - 2px)"></i></div>`;
    (r.avisos || []).forEach(m => { h += `<div class="opAv">⚠ ${esc(m)}</div>`; });
    if (r.aviso_tf) h += `<div class="opAv">⚠ ${esc(r.aviso_tf)}</div>`;
    if (p) {
      h += `<h3>Plan ${p.sentido}</h3>
      <div class="opNum"><div><span>Entrada (cierre)</span><b>${px(p.entrada)}</b></div>
        <div><span>Stop (${p.stop_regla === 'giro' ? 'último giro' : n2(c.stop_atr, 1) + ' ATR'})</span><b style="color:var(--down)">${px(p.stop)}</b></div>
        <div><span>Objetivo 1 (1 R)</span><b style="color:var(--up)">${px(p.objetivo1)}</b></div>
        <div><span>Objetivo 2 (${p.objetivo2_liquidez ? 'liquidez' : '2 R'})</span><b style="color:var(--up)">${px(p.objetivo2)}</b></div></div>
      <table><tr><th></th><th class="r">Sin dif.</th><th class="r">Con dif. (${n2(dif)} %)</th></tr>
        <tr><td>Benef./riesgo 1 · 2</td><td class="r">${n2(p.rr1)} · ${n2(p.rr2)}</td><td class="r">${n2(p.rr_neto1)} · <span style="color:${p.rr_neto2 < c.rr_min ? 'var(--down)' : 'inherit'}">${n2(p.rr_neto2)}</span></td></tr>
        <tr><td>Pierdes en el stop</td><td class="r" style="color:var(--down)">−${n2(p.perdida_si_stop_sin_dif)} $</td><td class="r" style="color:var(--down)">−${n2(p.perdida_si_stop)} $</td></tr>
        <tr><td>Ganas obj. 1 / 2</td><td class="r" style="color:var(--up)">${n2(p.ganancia_objetivo1_sin_dif)} / ${n2(p.ganancia_objetivo2_sin_dif)} $</td><td class="r" style="color:var(--up)">${n2(p.ganancia_objetivo1)} / ${n2(p.ganancia_objetivo2)} $</td></tr></table>
      <h3>Tamaño (${n2(p.riesgo_pct)} % de ${n2(c.capital, 0)} $)</h3>
      <div class="opNum"><div><span>Cantidad</span><b>${n2(p.cantidad, p.cantidad >= 100 ? 2 : 6)}</b></div>
        <div><span>Nocional</span><b>${n2(p.nocional)} $</b></div>
        <div><span>Distancia al stop · ATR</span><b>${pct(p.distancia_stop_pct)} · ${pct(p.atr_pct)}</b></div>
        <div><span>Diferencial ida y vuelta</span><b>${pct(p.diferencial_ida_vuelta_pct)}</b></div></div>`;
      (p.avisos || []).forEach(m => { h += `<div class="opAv">${esc(m)}</div>`; });
    }
    h += bloqueHist(r.historico, dif, c.horizonte);
    box.innerHTML = h;
    const vt = x => !x.disponible ? '<span class="opDim">sin datos</span>' : x.voto > 0 ? '<b style="color:var(--up)">▲</b>' : x.voto < 0 ? '<b style="color:var(--down)">▼</b>' : '<span class="opDim">·</span>';
    o.el.querySelector('#opVotos').innerHTML = `<table><tr><th>Elemento</th><th>Voto</th><th class="r">Peso</th></tr>${r.votos.map(x =>
      `<tr><td>${esc(x.nombre)}<div class="opDim">${esc(x.detalle)}</div></td><td>${vt(x)}</td><td class="r">${x.peso}</td></tr>`).join('')}</table>
      <div class="opDim" style="margin-top:6px">No votan: ${r.no_incluidos.map(x => `<b>${esc(x.nombre)}</b> (${esc(x.motivo)})`).join(' · ')}.</div>`;
  }

  async function analizarAhora() {
    if (ocupado) return;
    ocupado = true;
    const b = o.el.querySelector('#opBtn'), err = o.el.querySelector('#opErr');
    b.disabled = true; b.textContent = 'Analizando… (5.000 velas)'; err.textContent = '';
    try {
      const sym = sel.moneda + 'USDT';
      const [k, d1, dBtc] = await Promise.all([historia(sym, sel.tf, VELAS), historia(sym, '1d', 1000),
        sel.moneda === 'BTC' ? Promise.resolve(null) : historia('BTCUSDT', '1d', 1000)]);
      await new Promise(res => setTimeout(res, 30));  // deja pintar «Analizando…» antes del cálculo
      const r = analizar(k, sel.tf, d1, sel.moneda === 'BTC' ? d1 : dBtc, cfg());
      r.moneda = sel.moneda; r.momento = Date.now();
      ultimo = r;
      if (r.estado === 'ok') {
        const reg = leer(REG, []), ex = (r.historico && r.historico.exacta.sin_diferencial) || {}, p = r.plan;
        reg.push({id: r.momento + '-' + sel.moneda + sel.tf, momento: r.momento, moneda: sel.moneda, tf: sel.tf, motor: r.motor,
          veredicto: r.veredicto, fuerza: r.fuerza, puntuacion: r.puntuacion, avisos: r.avisos, vela_cierre_t: r.vela_cierre_t,
          plan: p ? {sentido: p.sentido, entrada: p.entrada, stop: p.stop, objetivo1: p.objetivo1, objetivo2: p.objetivo2, rr2: p.rr2, rr_neto2: p.rr_neto2} : null,
          prob_historica: {n: ex.n, acierto_pct: ex.acierto_pct}, coste_lado_pct: r.config.diferencial_pct, horizonte: r.config.horizonte});
        escribir(REG, reg.slice(-500));
      }
      pintarResultado(r);
      pintarRegistro();
    } catch (e) { err.textContent = 'No se pudo analizar: ' + (e && e.message || e); }
    finally { ocupado = false; b.disabled = false; b.textContent = 'Analizar'; }
  }

  async function resolverPendientes() {
    const reg = leer(REG, []);
    let hechos = 0;
    for (const f of reg) {
      if (hechos >= 15) break;
      if (!f.plan || (f.resultado && f.resultado.estado !== 'abierta') || Date.now() < f.vela_cierre_t + TFS[f.tf]) continue;
      try { f.resultado = resolver(f.plan, await velas(f.moneda + 'USDT', f.tf, f.horizonte, f.vela_cierre_t), f.horizonte, +f.coste_lado_pct || 0); hechos++; }
      catch { break; }  // sin red: otra vez será
    }
    if (hechos) escribir(REG, reg);
    return reg;
  }

  function grupo(t, gr) {
    const a = gr.sin_diferencial, b = gr.con_diferencial;
    if (!a.n) return `<tr><td>${t}</td><td class="r">0</td><td class="r">—</td><td class="r">—</td></tr>`;
    return `<tr><td>${t}${gr.concluyente ? '' : '<div class="opDim" style="color:var(--orange)">menos de 30: no concluyente</div>'}</td><td class="r">${a.n}</td>
      <td class="r">${pct(a.acierto_pct, 0)} · ${pct(b.acierto_pct, 0)}</td><td class="r">${n2(a.r_medio)} · ${n2(b.r_medio)}</td></tr>`;
  }

  async function pintarRegistro(resolverAntes) {
    const box = o.el.querySelector('#opReg');
    const reg = resolverAntes ? await resolverPendientes() : leer(REG, []);
    const s = estadisticas(reg);
    const est = {abierta: 'abierto', stop: 'stop', objetivo: 'objetivo 2', tiempo: 'por tiempo'};
    box.innerHTML = `<table><tr><th>Cerrados</th><th class="r">N</th><th class="r">Aciertos sin · con dif.</th><th class="r">R medio sin · con</th></tr>
      ${grupo('Todos', s.todos)}${grupo('Solo acuerdo claro', s.claros)}</table>
      <div class="opDim">Abiertos: ${s.pendientes}. Cada análisis se sigue ${cfg().horizonte} velas: objetivo 2 = gana, stop = pierde (los dos en la misma vela cuenta el stop), si no, cierre por tiempo. A los 3 meses se mira si sirve.</div>
      <table style="margin-top:6px"><tr><th>Hora</th><th>Dijo</th><th>Resultado</th><th class="r">R sin · con</th></tr>
      ${reg.slice(-30).reverse().map(f => { const r = f.resultado || {}, ph = f.prob_historica || {};
        return `<tr><td>${hora(f.momento)}<div class="opDim">${esc(f.moneda)} ${esc(f.tf)}</div></td><td style="color:${COLOR[f.veredicto] || 'inherit'}">${esc(f.veredicto)}<div class="opDim">${esc(f.fuerza || '')}${ph.n ? ' · ' + pct(ph.acierto_pct, 0) + ' (' + ph.n + ')' : ''}</div></td>
          <td>${f.plan ? est[r.estado || 'abierta'] : '—'}</td><td class="r">${r.r_neto == null ? '—' : `<span style="color:${colorR(r.r_bruto)}">${n2(r.r_bruto)}</span> · <span style="color:${colorR(r.r_neto)}">${n2(r.r_neto)}</span>`}</td></tr>`; }).join('')}</table>`;
  }

  // ------------------------------------------------------------------------------------------- Posición larga
  const posGuardada = () => { const x = leer(POS, {}); x.abiertas = x.abiertas || {}; x.historial = x.historial || []; return x; };

  async function cargarPosicion() {
    pos = null; pintarPosicion();
    try {
      const sym = sel.larga + 'USDT';
      const [diario, ahora] = await Promise.all([historia(sym, '1d', 1000), o.pedir(`/api/v3/klines?symbol=${sym}&interval=1m&limit=1`)]);
      const datos = posGuardada(), c = cfg();
      pos = posicion(diario, ahora && ahora.length ? +ahora[ahora.length - 1][4] : null,
        (datos.abiertas[sel.larga] || {}).tramos || [], {capital: c.capital, diferencial_pct: c.diferencial_pct});
      pos.historial = datos.historial.filter(h => h.moneda === sel.larga).slice(-20).reverse();
    } catch (e) { pos = {error: 'No se pudo calcular: ' + (e && e.message || e)}; }
    pintarPosicion();
  }

  function pintarPosicion() {
    const box = o.el.querySelector('#opPos'), r = pos;
    if (!r) { box.innerHTML = '<div class="opDim">Cargando…</div>'; return; }
    if (r.error) { box.innerHTML = `<div class="opErr">${esc(r.error)}</div>`; return; }
    if (r.estado !== 'ok') { box.innerHTML = `<div class="opAv">${esc(r.motivo || r.estado)}</div>`; return; }
    const p = r.posicion, cf = r.config;
    let h = `<div class="opAv fijo">⚠ ${esc(r.aviso)}</div>
      <div class="opNum"><div><span>Precio ahora</span><b>${px(r.precio)}</b></div>
        <div><span>Máximo (${dia(r.maximo_t)})</span><b>${px(r.maximo)}</b></div>
        <div><span>Caída desde el máximo</span><b style="color:${r.caida_actual_pct > 0 ? 'var(--down)' : 'inherit'}">${pct(r.caida_actual_pct, 1)}</b></div>
        <div><span>Cierre sobre SMA 200 (C3)</span><b style="color:${r.c3 ? 'var(--up)' : 'var(--down)'}">${r.c3 ? 'sí' : 'no'} · ${px(r.sma200)}</b></div></div>
      <table><tr><th>Tramo</th><th class="r">Precio</th><th>¿Llegó?</th><th>Apuntado</th></tr>
      ${r.tramos.map(t => `<tr><td>${t.tramo} (−${n2(t.caida_pct, 0)} %)</td><td class="r">${px(t.precio)}</td><td>${t.alcanzado ? '<b style="color:var(--up)">sí</b>' : '<span class="opDim">no</span>'}</td>
        <td>${t.apuntado ? px(t.apuntado.precio) + ' · ' + n2(t.apuntado.apalancamiento, 1) + 'x' : '—'}</td></tr>`).join('')}</table>
      <div class="opDim">Cada tramo ${n2(r.tramos[0].importe)} $ a 1x. Precio medio con los 4: <b>${px(r.precio_medio_plan)}</b>. Stop: cierre diario bajo el tramo 4 (${px(r.stop_tramo4)}) o −${n2(cf.perdida_max_pct, 0)} % del capital. Salida: stop que sigue a ${n2(cf.trail_atr, 0)} ATR diarios. Sin objetivo fijo.</div>
      <div class="opDim">Diferencial: ${n2(r.diferencial_pct, 3)} % por lado.</div>`;
    (r.alertas || []).forEach(a => { h += `<div class="opAv${/^[A-ZÁÉÍÓÚ ]{6}/.test(a) || /liquidación/.test(a) ? ' rojo' : ''}">${esc(a)}</div>`; });
    if (p) {
      h += `<div class="opNum"><div><span>Precio medio</span><b>${px(p.precio_medio)}</b></div>
        <div><span>Apalancamiento</span><b>${n2(p.apalancamiento)}x</b></div>
        <div><span>Liquidación</span><b style="color:${p.liquidacion && p.liquidacion >= p.stop ? 'var(--down)' : 'inherit'}">${p.liquidacion ? px(p.liquidacion) : 'ninguna (1x)'}</b></div>
        <div><span>Margen / nocional</span><b>${n2(p.margen, 0)} / ${n2(p.nocional, 0)} $</b></div>
        <div><span>Resultado sin dif.</span><b style="color:${colorR(p.resultado_sin_diferencial)}">${usd(p.resultado_sin_diferencial)}</b></div>
        <div><span>Resultado con dif.</span><b style="color:${colorR(p.resultado)}">${usd(p.resultado)}</b></div>
        <div><span>Stop (tramo 4 / −${n2(cf.perdida_max_pct, 0)} %)</span><b style="color:var(--down)">${px(p.stop)}</b></div>
        <div><span>Stop que sigue · vigente</span><b>${px(p.stop_sigue)} · <span style="color:var(--down)">${px(p.stop_vigente)}</span></b></div></div>
      <table><tr><th>Subir a</th><th class="r">Liquidación</th><th>¿Se puede?</th></tr>
      ${p.subir_apalancamiento.map(x => `<tr><td>${n2(x.apalancamiento, 1)}x</td><td class="r">${px(x.liquidacion)}</td>
        <td>${x.permitido ? '<b style="color:var(--up)">sí</b>' : '<span style="color:var(--down)">no</span><div class="opDim">' + esc(x.motivos.join('; ')) + '</div>'}</td></tr>`).join('')}</table>`;
    }
    h += `<div class="opForm" style="margin-top:8px">
        <label>Tramo<select id="opTr_n"><option>1</option><option>2</option><option>3</option><option>4</option></select></label>
        <label>Apalancamiento<select id="opTr_a"><option value="1">1x</option><option value="1.5">1,5x</option><option value="2">2x</option></select></label>
        <label>Precio de entrada<input id="opTr_p" inputmode="decimal" placeholder="${px(r.precio)}"></label></div>
      <div class="opFila"><button class="chip" id="opTrOk">Apuntar tramo</button>
        ${p ? `<button class="chip" id="opTrCerrar">${cerrarArmado ? '¿Seguro? Pulsa otra vez' : 'Cerrar posición apuntada'}</button>` : ''}</div>
      <div class="opErr" id="opTrErr"></div>`;
    if ((r.historial || []).length) h += `<div class="opDim">Cerradas: ${r.historial.map(x => `${hora(x.cerrada)} (${(x.tramos || []).length} tramos${x.precio_cierre ? ', cierre ' + px(x.precio_cierre) : ''})`).join(' · ')}</div>`;
    box.innerHTML = h;
    box.querySelector('#opTrOk').onclick = apuntarTramo;
    const c = box.querySelector('#opTrCerrar');
    if (c) c.onclick = cerrarPosicion;
  }

  function apuntarTramo() {
    const err = o.el.querySelector('#opTrErr');
    let s = String(o.el.querySelector('#opTr_p').value).trim().replace(/\s/g, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const precio = Number(s);
    if (!(precio > 0)) { err.textContent = 'Pon el precio al que abriste el tramo.'; return; }
    const datos = posGuardada(), n = Number(o.el.querySelector('#opTr_n').value);
    const ab = datos.abiertas[sel.larga] || (datos.abiertas[sel.larga] = {tramos: [], abierta: Date.now()});
    ab.tramos = ab.tramos.filter(t => +t.tramo !== n);
    ab.tramos.push({tramo: n, precio, apalancamiento: Number(o.el.querySelector('#opTr_a').value), t: Date.now()});
    escribir(POS, datos);
    cargarPosicion();
  }

  function cerrarPosicion() {
    if (!cerrarArmado) { cerrarArmado = true; pintarPosicion(); setTimeout(() => { cerrarArmado = false; }, 6000); return; }
    cerrarArmado = false;
    const datos = posGuardada(), ab = datos.abiertas[sel.larga];
    if (ab) { delete datos.abiertas[sel.larga]; datos.historial.push(Object.assign({}, ab, {moneda: sel.larga, cerrada: Date.now(), precio_cierre: pos && pos.precio})); }
    escribir(POS, datos);
    cargarPosicion();
  }

  function abrir(opts) {
    if (!o) { css(); o = Object.assign({}, opts, {el: crear()}); }
    const actual = opts && opts.monedaActual ? String(opts.monedaActual()).replace(/USDT$/, '') : '';
    if (!leer(SEL, null) && MONEDAS.includes(actual)) sel.moneda = actual;
    pintarSel(); pintarAjustes(); pintarResultado(ultimo);
    o.el.classList.add('on');
    pintarRegistro(true).catch(() => {});
    cargarPosicion();
  }

  global.AtlasOperar = Object.assign({abrir}, motor);
})(typeof window !== 'undefined' ? window : globalThis);
