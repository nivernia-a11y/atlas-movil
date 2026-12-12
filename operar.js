/* Atlas · pestaña «Operar» del móvil: botón «Analizar» (LARGO, CORTO o NO OPERAR).
 *
 * Traducción a JavaScript de apps/features/operar.py de Atlas (motor «operar-1»): mismas reglas, mismos valores por
 * defecto y el mismo resultado con las mismas velas (comprobado contra el de Python). Solo velas CERRADAS de Binance
 * spot (1m, 3m, 5m, 15m, 30m y 1h).
 *
 * SIN VENTAJA DEMOSTRADA: ninguno de los elementos que vota ha pasado las pruebas del proyecto y sumarlos no crea
 * ventaja. No es una recomendación y no envía órdenes: la operación la abres tú en Quantfury.
 *
 * Cada análisis se guarda en ESTE móvil (localStorage «atlasOperarReg», últimos 500) y al abrir la pestaña se mira qué
 * pasó después (stop, objetivo 2 o cierre por tiempo) para medir los aciertos reales.
 *
 * Motor: AtlasOperar.analizar(klines, tf, diario, diarioBtc, cfg, parar) · AtlasOperar.resolver(plan, klines, h, coste)
 * (klines = filas de Binance [t, o, h, l, c, v, cierre, cotizado, n, vtb, ...] o cortas [t, o, h, l, c, v, vtb]).
 * Pantalla: AtlasOperar.abrir({ pedir, monedaActual })
 */
(function (global) {
  'use strict';

  const VERSION_MOTOR = 'operar-1';
  const AVISO = 'Sin ventaja demostrada, no es una recomendación. Atlas no envía órdenes: la operación la abres tú en Quantfury.';
  const AVISO_TF_CORTA = 'En velas de menos de 1 h los costes se comen la ventaja: en el estudio del proyecto la ruptura en 1h ' +
    'ganaba +0,036 R por señal en bruto y quedaba a cero con solo 0,036 % de coste por lado.';
  const TFS = {'1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000};
  const APALANCAMIENTOS = [[10, 0.2], [25, 0.3], [50, 0.3], [100, 0.2]];
  const MM = 0.005;
  const NOMBRES = {tendencia: 'Tendencia (EMA 50/200)', ema20: 'EMA 20', rsi: 'RSI 14', cvd: 'Delta / CVD (20 velas)',
    velas_delta: 'Velas Δ', poc: 'POC (100 velas)', estructura: 'Estructura (pivotes 5/5)',
    fibonacci: 'Fibonacci (último tramo)', liquidez: 'Liquidez estimada (pools)', diario: 'Contexto diario (tipo C3)'};
  const PESOS = {tendencia: 2, ema20: 1, rsi: 1, cvd: 1, velas_delta: 1, poc: 1, estructura: 1, fibonacci: 1, liquidez: 1, diario: 1};
  const NO_INCLUIDOS = [
    {nombre: 'Patrones (figuras)', motivo: '33 de 36 figuras sin ventaja en el estudio; míralas con el botón Patrones'},
    {nombre: 'Derivados (OI, funding)', motivo: 'son de futuros, bloqueados en la oficina; D1-D5 rechazados'},
    {nombre: 'D3', motivo: 'regla diaria de 72 h en prueba hacia delante, no sirve para entradas de 1m a 1h'},
  ];
  // Riesgo por operación 0,5 % (ADR-0006) y diferencial supuesto 0,30 % por lado, como en «Mi operativa» del PC.
  const CFG0 = {umbral: 0.4, rr_min: 1.5, stop_atr: 1.5, horizonte: 48, capital: 1000, riesgo_pct: 0.5,
    coste_lado_pct: 0.30, apalancamiento_max: 1.0};
  const LIMITES = {umbral: [0.05, 1], rr_min: [0, 10], stop_atr: [0.25, 10], capital: [1e-6, 1e9], riesgo_pct: [0.01, 2],
    coste_lado_pct: [0, 2], apalancamiento_max: [0.01, 1], horizonte: [5, 500]};

  function validar(cfg0) {
    const cfg = Object.assign({}, CFG0);
    for (const k of Object.keys(CFG0)) if (cfg0 && cfg0[k] !== undefined) cfg[k] = Number(cfg0[k]);
    for (const [k, [lo, hi]] of Object.entries(LIMITES)) {
      const x = cfg[k];
      if (!Number.isFinite(x) || x < lo || x > hi || (k === 'horizonte' && !Number.isInteger(x)))
        throw new Error(`${k} debe estar entre ${lo} y ${hi}`);
    }
    return cfg;
  }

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

  // ------------------------------------------------------------------------------------------- indicadores
  function ema(x, n) {
    const k = 2 / (n + 1), out = [];
    x.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k)));
    return out;
  }
  function rsiWilder(c, n = 14) {
    if (c.length < n + 1) return null;
    let g = 0, p = 0;
    for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; g += Math.max(d, 0); p += Math.max(-d, 0); }
    g /= n; p /= n;
    for (let i = n + 1; i < c.length; i++) {
      const d = c[i] - c[i - 1];
      g = (g * (n - 1) + Math.max(d, 0)) / n; p = (p * (n - 1) + Math.max(-d, 0)) / n;
    }
    if (p === 0) return g > 0 ? 100 : 50;
    return 100 - 100 / (1 + g / p);
  }
  function atrWilder(v, n = 14) {
    if (v.length < n + 1) return null;
    const tr = [v[0].h - v[0].l];
    for (let i = 1; i < v.length; i++) tr.push(Math.max(v[i].h - v[i].l, Math.abs(v[i].h - v[i - 1].c), Math.abs(v[i].l - v[i - 1].c)));
    let a = 0; for (let i = 1; i <= n; i++) a += tr[i]; a /= n;
    for (let i = n + 1; i < tr.length; i++) a = (a * (n - 1) + tr[i]) / n;
    return a;
  }
  function pivotes(v, lado = 5) {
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
  function poc(v, ventana = 100, casillas = 50) {
    const w = v.slice(-ventana);
    if (w.length < 20) return null;
    let lo = Infinity, hi = -Infinity;
    for (const x of w) { if (x.l < lo) lo = x.l; if (x.h > hi) hi = x.h; }
    if (hi <= lo) return null;
    const paso = (hi - lo) / casillas, vol = new Array(casillas).fill(0);
    for (const x of w) { const tip = (x.h + x.l + x.c) / 3; vol[Math.min(casillas - 1, Math.max(0, Math.trunc((tip - lo) / paso)))] += x.v; }
    let k = 0; for (let i = 1; i < casillas; i++) if (vol[i] > vol[k]) k = i;
    return lo + (k + 0.5) * paso;
  }
  // Liquidaciones ESTIMADAS vivas ahora (modelo de Pools de liquidez).
  function liquidez(v, pasoPct = 0.25, rangoPct = 30) {
    const n = v.length, ult = v[n - 1].c, paso = ult * pasoPct / 100, pmin = ult * (1 - rangoPct / 100);
    const nf = Math.ceil(ult * 2 * rangoPct / 100 / paso) + 1;
    const sufMin = new Array(n + 1).fill(Infinity), sufMax = new Array(n + 1).fill(-Infinity);
    for (let i = n - 1; i >= 0; i--) { sufMin[i] = Math.min(sufMin[i + 1], v[i].l); sufMax[i] = Math.max(sufMax[i + 1], v[i].h); }
    const vivo = new Array(nf).fill(0);
    v.forEach((x, i) => {
      const e = (x.h + x.l + x.c) / 3;
      for (const [apal, wa] of APALANCAMIENTOS) for (const largo of [true, false]) {
        const precio = largo ? e * (1 - 1 / apal + MM) : e * (1 + 1 / apal - MM);
        const peso = (largo ? x.vtb : x.v - x.vtb) * e * wa;
        if (peso <= 0) continue;
        if (largo ? sufMin[i + 1] <= precio : sufMax[i + 1] >= precio) continue;
        const f = Math.floor((precio - pmin) / paso);
        if (f >= 0 && f < nf) vivo[f] += peso;
      }
    });
    return {pmin, paso, vivo, ultimo: ult};
  }
  const centro = (liq, f) => liq.pmin + (f + 0.5) * liq.paso;
  const usdt = x => x >= 1e6 ? fmt(x / 1e6) + ' M USDT' : x >= 1e3 ? fmt(x / 1e3) + ' K USDT' : fmt(x) + ' USDT';
  const signo = (x, y) => x ? 1 : y ? -1 : 0;
  const fmt = x => x == null || !isFinite(x) ? '—' : Number(x).toLocaleString('es-ES', {minimumFractionDigits: 2,
    maximumFractionDigits: Math.abs(x) >= 100 ? 2 : Math.abs(x) >= 1 ? 4 : 6});

  // ------------------------------------------------------------------------------------------- votos
  function votar(v, diario, diarioBtc, atr, piv, liq) {
    const c = v.map(x => x.c), ult = c[c.length - 1], votos = [];
    const add = (clave, voto, disponible, detalle) => votos.push({clave, nombre: NOMBRES[clave],
      voto: disponible ? voto : 0, peso: PESOS[clave], disponible, detalle});
    if (c.length >= 200) {
      const e50 = ema(c, 50).at(-1), e200 = ema(c, 200).at(-1);
      add('tendencia', signo(ult > e200 && e50 > e200, ult < e200 && e50 < e200), true,
        `cierre ${fmt(ult)} · EMA 50 ${fmt(e50)} · EMA 200 ${fmt(e200)}`);
    } else add('tendencia', 0, false, 'hacen falta 200 velas');
    const e20 = ema(c, 20), sube = e20.at(-1) > e20.at(-6), baja = e20.at(-1) < e20.at(-6);
    add('ema20', signo(ult > e20.at(-1) && sube, ult < e20.at(-1) && baja), c.length >= 26,
      `EMA 20 ${fmt(e20.at(-1))} ${sube ? 'subiendo' : baja ? 'bajando' : 'plana'}`);
    const r = rsiWilder(c, 14);
    if (r === null) add('rsi', 0, false, 'pocas velas');
    else add('rsi', signo(r > 50 && r < 70, r > 30 && r < 50), true, `RSI ${r.toFixed(1).replace('.', ',')}` + (r >= 70 || r <= 30 ? ' (extremo: no vota)' : ''));
    const u20 = v.slice(-20); let vol20 = 0, del20 = 0;
    for (const x of u20) { vol20 += x.v; del20 += 2 * x.vtb - x.v; }
    const cvd = vol20 > 0 ? 100 * del20 / vol20 : 0;
    add('cvd', signo(cvd > 2, cvd < -2), vol20 > 0, `delta 20 velas ${cvd >= 0 ? '+' : ''}${cvd.toFixed(1).replace('.', ',')} % del volumen`);
    // Velas Δ (n = 20, umbral 0): igual que apps/features/velas_delta.py
    const N = 20; let vd = null, hace = 0;
    for (let i = v.length - 1; i > Math.max(N - 1, v.length - 6); i--) {
      let maxH = -Infinity, minL = Infinity;
      for (let j = i - N; j < i; j++) { if (v[j].h > maxH) maxH = v[j].h; if (v[j].l < minL) minL = v[j].l; }
      const x = v[i], d = 2 * x.vtb - x.v, pc = x.v > 0 ? d / x.v * 100 : 0;
      const s = x.h > maxH && d < 0 && pc <= -0 ? 'venta' : x.l < minL && d > 0 && pc >= 0 ? 'compra' : null;
      if (s) { vd = s; hace = v.length - 1 - i; break; }
    }
    add('velas_delta', vd === 'compra' ? 1 : vd === 'venta' ? -1 : 0, v.length > N,
      vd ? `${vd.toUpperCase()} hace ${hace} velas` : 'sin señal en las 5 últimas velas');
    const p = poc(v);
    if (p === null) add('poc', 0, false, 'pocas velas');
    else add('poc', signo(ult > p + 0.25 * atr, ult < p - 0.25 * atr), true, `POC ${fmt(p)}`);
    const altos = piv.filter(x => x[1] === 'H').slice(-2), bajos = piv.filter(x => x[1] === 'L').slice(-2);
    if (altos.length === 2 && bajos.length === 2) {
      const hh = altos[1][2] > altos[0][2], hl = bajos[1][2] > bajos[0][2], lh = altos[1][2] < altos[0][2], ll = bajos[1][2] < bajos[0][2];
      add('estructura', signo(hh && hl, lh && ll), true, `máximos ${hh ? 'crecientes' : lh ? 'decrecientes' : 'iguales'}, ` +
        `mínimos ${hl ? 'crecientes' : ll ? 'decrecientes' : 'iguales'}`);
    } else add('estructura', 0, false, 'faltan pivotes');
    if (piv.length) {
      const up = piv[piv.length - 1];
      let prev = null; for (let k = piv.length - 2; k >= 0; k--) if (piv[k][1] !== up[1]) { prev = piv[k]; break; }
      if (!prev) add('fibonacci', 0, false, 'falta el tramo');
      else {
        const alto = up[1] === 'H' ? up[2] : prev[2], bajo = up[1] === 'H' ? prev[2] : up[2];
        if (alto <= bajo) add('fibonacci', 0, false, 'sin tramo claro entre los dos últimos giros');
        else if (up[1] === 'H') {
          const nivel = alto - 0.618 * (alto - bajo);
          add('fibonacci', ult >= nivel ? 1 : ult < bajo ? -1 : 0, true, `tramo alcista ${fmt(bajo)} → ${fmt(alto)}, 61,8 % en ${fmt(nivel)}`);
        } else {
          const nivel = bajo + 0.618 * (alto - bajo);
          add('fibonacci', ult <= nivel ? -1 : ult > alto ? 1 : 0, true, `tramo bajista ${fmt(alto)} → ${fmt(bajo)}, 61,8 % en ${fmt(nivel)}`);
        }
      }
    } else add('fibonacci', 0, false, 'faltan pivotes');
    let arriba = 0, abajo = 0;
    liq.vivo.forEach((usdt, f) => { const px = centro(liq, f);
      if (ult < px && px <= ult + 3 * atr) arriba += usdt; else if (ult - 3 * atr <= px && px <= ult) abajo += usdt; });
    add('liquidez', signo(arriba > 1.5 * abajo && arriba > 0, abajo > 1.5 * arriba && abajo > 0), arriba + abajo > 0,
      `a menos de 3 ATR: arriba ${usdt(arriba)}, abajo ${usdt(abajo)}`);
    const sobre = d => { if (!d || d.length < 200) return null; let s = 0; for (const x of d.slice(-200)) s += x.c; s /= 200;
      return [d[d.length - 1].c > s, d[d.length - 1].c < s]; };
    const a = sobre(diario), b = sobre(diarioBtc);
    if (!a || !b) add('diario', 0, false, 'faltan velas diarias');
    else add('diario', signo(a[0] && b[0], a[1] && b[1]), true,
      `moneda ${a[0] ? 'sobre' : 'bajo'} su media de 200 días, BTC ${b[0] ? 'sobre' : 'bajo'} la suya`);
    return votos;
  }

  // ------------------------------------------------------------------------------------------- plan y tamaño
  function rrNeto(entrada, stop, objetivo, costeLadoPct) {
    const c = costeLadoPct / 100, d = stop < entrada ? 1 : -1;
    const ganancia = d * (objetivo - entrada) - c * (entrada + objetivo), perdida = Math.abs(entrada - stop) + c * (entrada + stop);
    return perdida > 0 ? ganancia / perdida : 0;
  }

  function plan(v, d, atr, piv, liq, cfg) {
    const entrada = v[v.length - 1].c, stopAtr = entrada - d * cfg.stop_atr * atr;
    let giro = null;
    for (let k = piv.length - 1; k >= 0; k--) if (piv[k][1] === (d > 0 ? 'L' : 'H') && d * (entrada - piv[k][2]) > 0) { giro = piv[k][2]; break; }
    const stopGiro = giro !== null ? giro - d * 0.1 * atr : null;
    let stop = stopGiro === null ? stopAtr : (d > 0 ? Math.min(stopAtr, stopGiro) : Math.max(stopAtr, stopGiro));
    if (stop <= 0) stop = d > 0 ? entrada * 0.5 : entrada * 1.5;
    const r = Math.abs(entrada - stop), t1 = entrada + d * r;
    let t2 = entrada + d * 2 * r;
    const avisos = [];
    const lado = []; liq.vivo.forEach((u, f) => { if (u > 0 && d * (centro(liq, f) - entrada) > 0) lado.push([f, u]); });
    let nivel = null;
    if (lado.length) {
      const tope = Math.max(...lado.map(x => x[1]));
      const fuertes = lado.filter(x => x[1] >= 0.5 * tope).map(([f]) => [Math.abs(centro(liq, f) - entrada), centro(liq, f)])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      nivel = fuertes[0][1];
    }
    let t2Liq = false;
    if (nivel !== null) {
      const dist = Math.abs(nivel - entrada);
      if (r < dist && dist < 2 * r) { t2 = nivel; t2Liq = true; }
      else if (dist <= r) avisos.push(`Hay liquidez fuerte en ${fmt(nivel)}, antes del objetivo 1: el precio puede girarse ahí.`);
    }
    const c = cfg.coste_lado_pct / 100, riesgoUnidad = r + c * (entrada + stop);
    let cantidad = cfg.capital * cfg.riesgo_pct / 100 / riesgoUnidad;
    const topeNocional = cfg.capital * cfg.apalancamiento_max, limitado = cantidad * entrada > topeNocional;
    if (limitado) {
      cantidad = topeNocional / entrada;
      avisos.push(`El tamaño queda limitado por el capital (sin apalancamiento): arriesgas menos del ${cfg.riesgo_pct} %.`);
    }
    const perdida = cantidad * riesgoUnidad, ganancia = t => cantidad * (d * (t - entrada) - c * (entrada + t));
    const costeStop = 100 * c * (entrada + stop) / riesgoUnidad;
    if (costeStop >= 25) avisos.push(`Los costes son el ${Math.round(costeStop)} % de lo que pierdes en el stop.`);
    return {sentido: d > 0 ? 'LARGO' : 'CORTO', entrada, stop, stop_regla: stopGiro !== null && stop === stopGiro ? 'giro' : 'atr',
      stop_atr: stopAtr, stop_giro: stopGiro, objetivo1: t1, objetivo2: t2, objetivo2_liquidez: t2Liq, nivel_liquidez: nivel,
      distancia_stop_pct: 100 * r / entrada, atr, atr_pct: 100 * atr / entrada,
      rr_neto1: rrNeto(entrada, stop, t1, cfg.coste_lado_pct), rr_neto2: rrNeto(entrada, stop, t2, cfg.coste_lado_pct),
      coste_ida_vuelta_pct: 2 * cfg.coste_lado_pct, coste_sobre_stop_pct: costeStop, cantidad, nocional: cantidad * entrada,
      nocional_pct: 100 * cantidad * entrada / cfg.capital, perdida_si_stop: perdida, perdida_si_stop_pct: 100 * perdida / cfg.capital,
      ganancia_objetivo1: ganancia(t1), ganancia_objetivo2: ganancia(t2), limitado_por_capital: limitado, avisos};
  }

  // ------------------------------------------------------------------------------------------- análisis
  function analizar(velas, tf, diario, diarioBtc, cfg0, parar = []) {
    const cfg = validar(cfg0);
    if (!(tf in TFS)) throw new Error(`temporalidad no soportada: ${tf}`);
    const v = normalizar(velas);
    const base = {motor: VERSION_MOTOR, tf, aviso: AVISO, no_incluidos: NO_INCLUIDOS, aviso_tf: tf !== '1h' ? AVISO_TF_CORTA : '', config: cfg};
    if (v.length < 60) return Object.assign(base, {estado: 'pocas_velas', veredicto: 'NO OPERAR', puntuacion: 0, votos: [],
      motivos: [`Hacen falta al menos 60 velas cerradas con volumen comprador (hay ${v.length}).`], plan: null, velas: v.length});
    const dia = normalizar(diario || []), diaBtc = diarioBtc != null ? normalizar(diarioBtc) : dia;
    const atr = atrWilder(v, 14) || 0, piv = pivotes(v, 5), liq = liquidez(v);
    const votos = votar(v, dia, diaBtc, atr, piv, liq);
    let pesos = 0, suma = 0; for (const x of votos) if (x.disponible) { pesos += x.peso; suma += x.peso * x.voto; }
    const puntuacion = pesos > 0 ? Math.round(suma / pesos * 1e6) / 1e6 : 0;
    const sentido = puntuacion > 0 ? 1 : puntuacion < 0 ? -1 : 0;
    const motivos = [];
    let veredicto = 'NO OPERAR';
    const tend = votos.find(x => x.clave === 'tendencia');
    if (Math.abs(puntuacion) < cfg.umbral) motivos.push(`Sin acuerdo claro: puntuación ${puntuacion >= 0 ? '+' : ''}${puntuacion.toFixed(2).replace('.', ',')} (hace falta ±${String(cfg.umbral).replace('.', ',')}).`);
    else if (tend.disponible && tend.voto === -sentido) motivos.push('Los votos van contra la tendencia de fondo (EMA 200).');
    else veredicto = sentido > 0 ? 'LARGO' : 'CORTO';
    const pl = sentido && atr > 0 ? plan(v, sentido, atr, piv, liq, cfg) : null;
    if (veredicto !== 'NO OPERAR' && pl && pl.rr_neto2 < cfg.rr_min) {
      motivos.push(`Con costes el objetivo 2 solo da ${pl.rr_neto2.toFixed(2).replace('.', ',')} R netos (mínimo ${String(cfg.rr_min).replace('.', ',')}): los costes se comen la operación.`);
      veredicto = 'NO OPERAR';
    }
    if (parar && parar.length) { veredicto = 'NO OPERAR'; parar.forEach(m => motivos.push('Freno de pérdidas: ' + m)); }
    const aFavor = votos.filter(x => x.disponible && sentido && x.voto === sentido).length;
    const enContra = votos.filter(x => x.disponible && sentido && x.voto === -sentido).length;
    return Object.assign(base, {estado: 'ok', veredicto, puntuacion, sentido_bruto: sentido, a_favor: aFavor, en_contra: enContra,
      votos, motivos, plan: pl, velas: v.length, vela_cierre_t: v[v.length - 1].t + TFS[tf], precio: v[v.length - 1].c});
  }

  // ------------------------------------------------------------------------------------------- resultado hacia delante
  function resolver(pl, posteriores, horizonte, costeLadoPct) {
    const v = normalizar(posteriores).slice(0, horizonte), d = pl.sentido === 'LARGO' ? 1 : -1;
    const e = +pl.entrada, s = +pl.stop, t1 = +pl.objetivo1, t2 = +pl.objetivo2;
    let t1t = false, salida = null, estado = 'abierta', n = v.length;
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      if (d > 0 ? x.l <= s : x.h >= s) { salida = s; estado = 'stop'; n = i + 1; break; }
      if (d > 0 ? x.h >= t1 : x.l <= t1) t1t = true;
      if (d > 0 ? x.h >= t2 : x.l <= t2) { salida = t2; estado = 'objetivo'; n = i + 1; break; }
    }
    if (salida === null && v.length >= horizonte) { salida = v[v.length - 1].c; estado = 'tiempo'; }
    const out = {estado, velas: n, objetivo1_tocado: t1t || estado === 'objetivo'};
    if (salida !== null) {
      const r = Math.abs(e - s);
      Object.assign(out, {salida, r_bruto: r > 0 ? d * (salida - e) / r : 0, r_neto: rrNeto(e, s, salida, costeLadoPct)});
    }
    return out;
  }

  function estadisticas(filas) {
    const grupo = sel => { const rs = sel.map(x => +x.resultado.r_neto), n = rs.length, ac = rs.filter(r => r > 0).length;
      const tot = rs.reduce((a, b) => a + b, 0);
      return {n, aciertos: ac, acierto_pct: n ? 100 * ac / n : null, r_neto_medio: n ? tot / n : null, r_neto_total: tot, concluyente: n >= 30}; };
    const hechos = filas.filter(x => x.resultado && x.resultado.r_neto != null);
    return {operar: grupo(hechos.filter(x => x.veredicto === 'LARGO' || x.veredicto === 'CORTO')),
      no_operar: grupo(hechos.filter(x => x.veredicto === 'NO OPERAR')),
      pendientes: filas.filter(x => x.plan && (!x.resultado || x.resultado.estado === 'abierta')).length};
  }

  const motor = {VERSION_MOTOR, AVISO, CFG0, TFS, analizar, resolver, estadisticas, rrNeto, normalizar, validar};
  if (typeof module !== 'undefined' && module.exports) { module.exports = motor; return; }

  // =========================================================================================== pantalla del móvil
  const MONEDAS = ['BTC', 'ADA', 'LINK', 'XRP', 'SOL'];
  const REG = 'atlasOperarReg', AJ = 'atlasOperarCfg', SEL = 'atlasOperarSel';
  const leer = (k, d) => { try { const x = JSON.parse(localStorage.getItem(k) || 'null'); return x == null ? d : x; } catch { return d; } };
  const escribir = (k, x) => { try { localStorage.setItem(k, JSON.stringify(x)); } catch {} };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const n2 = (v, d = 2) => v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('es-ES', {minimumFractionDigits: d, maximumFractionDigits: d});
  const px = v => n2(v, Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 1 ? 4 : 6);
  const pct = (v, d = 2) => v == null || !isFinite(v) ? '—' : n2(v, d) + ' %';
  const hora = ms => new Date(ms).toLocaleString('es-ES', {timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'});
  const COLOR = {LARGO: 'var(--up)', CORTO: 'var(--down)', 'NO OPERAR': 'var(--orange)'};
  let o = null, sel = Object.assign({moneda: 'BTC', tf: '1h'}, leer(SEL, {})), ocupado = false, ultimo = null;
  if (!MONEDAS.includes(sel.moneda)) sel.moneda = 'BTC';
  if (!(sel.tf in TFS)) sel.tf = '1h';
  const cfg = () => Object.assign({}, CFG0, leer(AJ, {}));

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
.opAv.fijo{font-weight:700}
#opBtn{width:100%;margin:8px 0 4px;padding:13px;font-size:18px;font-weight:800;border-radius:12px;border:1px solid var(--cyan);
  background:rgba(34,230,216,.14);color:var(--cyan)}
#opBtn:disabled{opacity:.5}
.opVer{font-size:32px;font-weight:800;letter-spacing:.04em;margin:6px 0 2px}
.opDim{color:var(--dim);font-size:12.5px}
.opBarra{position:relative;height:10px;border-radius:5px;margin:8px 0 2px;background:linear-gradient(90deg,rgba(255,77,106,.55),rgba(255,255,255,.08) 50%,rgba(31,209,138,.55))}
.opBarra i{position:absolute;top:-3px;width:4px;height:16px;border-radius:2px;background:#fff} .opBarra s{position:absolute;top:-2px;width:1px;height:14px;background:rgba(255,255,255,.45)}
.opNum{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;margin:6px 0}
.opNum div{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:6px 8px}
.opNum b{display:block;font-size:15.5px} .opNum span{color:var(--dim);font-size:11px}
#opHoja table{width:100%;border-collapse:collapse;font-size:12.5px} #opHoja td,#opHoja th{padding:5px 4px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
#opHoja th{color:var(--dim);font-weight:600} #opHoja td.r,#opHoja th.r{text-align:right;white-space:nowrap}
.opForm{display:grid;grid-template-columns:1fr 1fr;gap:8px} .opForm label{display:flex;flex-direction:column;gap:3px;color:var(--dim);font-size:12px}
.opForm input{background:var(--panel);border:1px solid var(--line);color:var(--ink);border-radius:8px;padding:8px;font-size:15px}
.opErr{color:var(--down);font-size:13px;min-height:16px}`;
    document.head.appendChild(st);
  }

  function crear() {
    const d = document.createElement('div');
    d.id = 'opHoja'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'opT');
    d.innerHTML = `<div class="opTop"><h2 id="opT">🎯 Operar</h2><button class="chip" id="opCerrar">Cerrar</button></div>
      <div class="opAv fijo">⚠ Sin ventaja demostrada, no es una recomendación. Ninguno de estos elementos ha pasado las pruebas del proyecto y sumarlos no crea ventaja. Atlas no envía órdenes: la operación, si la haces, la abres tú en Quantfury.</div>
      <div class="opFila" id="opMon"></div><div class="opFila" id="opTf"></div>
      <button id="opBtn">Analizar</button><div class="opErr" id="opErr"></div>
      <div id="opRes"></div>
      <h3>Votos de cada elemento</h3><div id="opVotos" class="opDim">—</div>
      <h3>¿Acierta? Registro de este móvil</h3><div id="opReg" class="opDim">—</div>
      <h3>Ajustes</h3>
      <div class="opForm">
        <label>Capital ($)<input id="opA_capital" inputmode="decimal"></label>
        <label>Riesgo por operación (%)<input id="opA_riesgo_pct" inputmode="decimal"></label>
        <label>Diferencial por lado (%)<input id="opA_coste_lado_pct" inputmode="decimal"></label>
        <label>Puntuación mínima<input id="opA_umbral" inputmode="decimal"></label>
        <label>Beneficio/riesgo neto mín.<input id="opA_rr_min" inputmode="decimal"></label>
        <label>Stop mínimo (ATR)<input id="opA_stop_atr" inputmode="decimal"></label>
        <label>Velas que se sigue<input id="opA_horizonte" inputmode="numeric"></label>
      </div>
      <div class="opFila"><button class="chip" id="opAjOk">Guardar ajustes</button><button class="chip" id="opAjDef">Valores normales</button></div>
      <div class="opErr" id="opAjErr"></div>
      <div class="opDim">Riesgo 0,5 % y diferencial 0,30 % por lado son los del PC («Mi operativa»); cámbialos cuando midas tu diferencial real. Se guardan solo en este móvil.</div>`;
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
    h.querySelectorAll('[data-om]').forEach(b => b.onclick = () => { sel.moneda = b.dataset.om; escribir(SEL, sel); pintarSel(); });
    h.querySelectorAll('[data-ot]').forEach(b => b.onclick = () => { sel.tf = b.dataset.ot; escribir(SEL, sel); pintarSel(); });
  }

  function pintarAjustes() {
    const c = cfg();
    for (const k of ['capital', 'riesgo_pct', 'coste_lado_pct', 'umbral', 'rr_min', 'stop_atr', 'horizonte'])
      o.el.querySelector('#opA_' + k).value = String(c[k]).replace('.', ',');
  }

  function guardarAjustes() {
    const err = o.el.querySelector('#opAjErr'), nuevo = {};
    for (const k of ['capital', 'riesgo_pct', 'coste_lado_pct', 'umbral', 'rr_min', 'stop_atr', 'horizonte']) {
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

  function pintarResultado(r) {
    const box = o.el.querySelector('#opRes');
    if (!r) { box.innerHTML = '<div class="opDim">Elige moneda y temporalidad y pulsa «Analizar».</div>'; o.el.querySelector('#opVotos').innerHTML = '—'; return; }
    const p = r.plan, c = r.config, u = c.umbral, pos = Math.max(0, Math.min(100, (r.puntuacion + 1) * 50));
    let h = `<div class="opDim">${esc(r.moneda)} · ${esc(r.tf)} · ${hora(r.momento)} · cierre ${px(r.precio)}</div>
      <div class="opVer" style="color:${COLOR[r.veredicto]}">${esc(r.veredicto)}</div>
      <div class="opDim">Puntuación ${n2(r.puntuacion)} (−1 corto, +1 largo; hace falta ±${n2(u)}) · a favor ${r.a_favor || 0}, en contra ${r.en_contra || 0}</div>
      <div class="opBarra"><s style="left:${(1 - u) * 50}%"></s><s style="left:${(1 + u) * 50}%"></s><i style="left:calc(${pos}% - 2px)"></i></div>`;
    (r.motivos || []).forEach(m => { h += `<div class="opAv">${esc(m)}</div>`; });
    if (r.aviso_tf) h += `<div class="opAv">⚠ ${esc(r.aviso_tf)}</div>`;
    if (p) {
      h += `<h3>${r.veredicto === 'NO OPERAR' ? 'Plan que habría salido (' + p.sentido + '): solo para medirlo, NO para abrirlo' : 'Plan ' + p.sentido}</h3>
      <div class="opNum"><div><span>Entrada (cierre)</span><b>${px(p.entrada)}</b></div>
        <div><span>Stop (${p.stop_regla === 'giro' ? 'último giro' : n2(c.stop_atr, 1) + ' ATR'})</span><b style="color:var(--down)">${px(p.stop)}</b></div>
        <div><span>Objetivo 1 (1 R)</span><b style="color:var(--up)">${px(p.objetivo1)}</b></div>
        <div><span>Objetivo 2 (${p.objetivo2_liquidez ? 'liquidez' : '2 R'})</span><b style="color:var(--up)">${px(p.objetivo2)}</b></div>
        <div><span>Benef./riesgo neto 1 · 2</span><b>${n2(p.rr_neto1)} · <span style="color:${p.rr_neto2 < c.rr_min ? 'var(--down)' : 'inherit'};font-size:inherit">${n2(p.rr_neto2)}</span></b></div>
        <div><span>Distancia al stop · ATR</span><b>${pct(p.distancia_stop_pct)} · ${pct(p.atr_pct)}</b></div>
        <div><span>Costes ida y vuelta</span><b>${pct(p.coste_ida_vuelta_pct)}</b></div>
        <div><span>Costes / pérdida en stop</span><b>${pct(p.coste_sobre_stop_pct, 0)}</b></div></div>
      <h3>Tamaño (${n2(c.riesgo_pct)} % de ${n2(c.capital, 0)} $)</h3>
      <div class="opNum"><div><span>Cantidad</span><b>${n2(p.cantidad, p.cantidad >= 100 ? 2 : 6)}</b></div>
        <div><span>Nocional</span><b>${n2(p.nocional)} $</b></div>
        <div><span>Pierdes si salta el stop</span><b style="color:var(--down)">−${n2(p.perdida_si_stop)} $</b></div>
        <div><span>Ganas obj. 1 / obj. 2</span><b style="color:var(--up)">${n2(p.ganancia_objetivo1)} / ${n2(p.ganancia_objetivo2)} $</b></div></div>`;
      (p.avisos || []).forEach(m => { h += `<div class="opAv">${esc(m)}</div>`; });
    }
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
    b.disabled = true; b.textContent = 'Analizando…'; err.textContent = '';
    try {
      const sym = sel.moneda + 'USDT';
      const [k, d1, dBtc] = await Promise.all([velas(sym, sel.tf, 1000), velas(sym, '1d', 260),
        sel.moneda === 'BTC' ? Promise.resolve(null) : velas('BTCUSDT', '1d', 260)]);
      const r = analizar(k, sel.tf, d1, sel.moneda === 'BTC' ? d1 : dBtc, cfg());
      r.moneda = sel.moneda; r.momento = Date.now();
      ultimo = r;
      if (r.estado === 'ok') {
        const reg = leer(REG, []);
        reg.push({id: r.momento + '-' + sel.moneda + sel.tf, momento: r.momento, moneda: sel.moneda, tf: sel.tf, motor: r.motor,
          veredicto: r.veredicto, puntuacion: r.puntuacion, motivos: r.motivos, vela_cierre_t: r.vela_cierre_t,
          plan: r.plan ? {sentido: r.plan.sentido, entrada: r.plan.entrada, stop: r.plan.stop, objetivo1: r.plan.objetivo1,
            objetivo2: r.plan.objetivo2} : null, coste_lado_pct: r.config.coste_lado_pct, horizonte: r.config.horizonte});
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
      try { f.resultado = resolver(f.plan, await velas(f.moneda + 'USDT', f.tf, f.horizonte, f.vela_cierre_t), f.horizonte, f.coste_lado_pct); hechos++; }
      catch { break; }  // sin red: otra vez será
    }
    if (hechos) escribir(REG, reg);
    return reg;
  }

  function grupo(t, g) {
    if (!g.n) return `<tr><td>${t}</td><td class="r">0</td><td class="r">—</td><td class="r">—</td></tr>`;
    return `<tr><td>${t}${g.concluyente ? '' : '<div class="opDim" style="color:var(--orange)">menos de 30: no concluyente</div>'}</td><td class="r">${g.n}</td><td class="r">${pct(g.acierto_pct, 0)}</td><td class="r">${n2(g.r_neto_medio)}</td></tr>`;
  }

  async function pintarRegistro(resolverAntes) {
    const box = o.el.querySelector('#opReg');
    const reg = resolverAntes ? await resolverPendientes() : leer(REG, []);
    const s = estadisticas(reg);
    const est = {abierta: 'abierto', stop: 'stop', objetivo: 'objetivo 2', tiempo: 'por tiempo'};
    box.innerHTML = `<table><tr><th>Cerrados</th><th class="r">N</th><th class="r">Aciertos</th><th class="r">R neto medio</th></tr>
      ${grupo('Dijo LARGO o CORTO', s.operar)}${grupo('Dijo NO OPERAR (plan que habría salido)', s.no_operar)}</table>
      <div class="opDim">Abiertos: ${s.pendientes}. Cada análisis se sigue ${cfg().horizonte} velas: objetivo 2 = gana, stop = pierde (los dos en la misma vela cuenta el stop), si no, cierre por tiempo. R neto con el diferencial. A los 3 meses se mira si sirve.</div>
      <table style="margin-top:6px"><tr><th>Hora</th><th>Dijo</th><th>Resultado</th><th class="r">R neto</th></tr>
      ${reg.slice(-30).reverse().map(f => { const r = f.resultado || {};
        return `<tr><td>${hora(f.momento)}<div class="opDim">${esc(f.moneda)} ${esc(f.tf)}</div></td><td style="color:${COLOR[f.veredicto]}">${esc(f.veredicto)}${f.veredicto === 'NO OPERAR' && f.plan ? '<div class="opDim">(' + f.plan.sentido + ')</div>' : ''}</td>
          <td>${f.plan ? est[r.estado || 'abierta'] : '—'}</td><td class="r" style="color:${r.r_neto > 0 ? 'var(--up)' : r.r_neto < 0 ? 'var(--down)' : 'inherit'}">${r.r_neto == null ? '—' : n2(r.r_neto)}</td></tr>`; }).join('')}</table>`;
  }

  function abrir(opts) {
    if (!o) { css(); o = Object.assign({}, opts, {el: crear()}); }
    const actual = opts && opts.monedaActual ? String(opts.monedaActual()).replace(/USDT$/, '') : '';
    if (!leer(SEL, null) && MONEDAS.includes(actual)) sel.moneda = actual;
    pintarSel(); pintarAjustes(); pintarResultado(ultimo);
    o.el.classList.add('on');
    pintarRegistro(true).catch(() => {});
  }

  global.AtlasOperar = Object.assign({abrir}, motor);
})(typeof window !== 'undefined' ? window : globalThis);
