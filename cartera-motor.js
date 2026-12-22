/* Atlas 1.36.0 · MOTOR DE CARTERA C3/C3V: el MISMO fichero en el PC y en el móvil (cópialo entero si lo cambias).
   Mismas cuentas que apps/features/cartera_c3.py y apps/signals/forward.c3_positions (lo comprueba
   tests/unit/test_cartera_c3.py). Protocolo del ensayo 109 en research/c3v/protocolo.md.
   - C3: fracción de horizontes 14/28/56/112 días con cierre mayor que entonces, solo si BTC cierra sobre su media de 200.
   - C3V: C3 × min(1, 40 % / volatilidad de 30 días de la moneda), con banda de 0,10.
   - Cartera 1/5 por moneda; posición del cierre de d desde la apertura de d+1 a la de d+2; 0,30 % por lado.
   Solo cuentas: no pide datos ni guarda nada, y no toca la prueba hacia delante de C3. */
(function (global) {
  "use strict";
  const LBS = [14, 28, 56, 112], SMA = 200, VOL_OBJ = 0.40, VOL_DIAS = 30, BANDA = 0.10, COSTE = 0.003;

  /* velas[s]: diarias CERRADAS de la más antigua a la más reciente, {dia: días desde 1970 (UTC), open, close}.
     simbolos: BTC primero (es el filtro de mercado). Devuelve, por moneda, [{dia, p, vol, w_obj, w, ready}]. */
  function pesos(velas, simbolos) {
    const btc = velas[simbolos[0]] || [];
    const btcOk = new Map(), btcListo = new Map();
    let suma = 0;
    for (let i = 0; i < btc.length; i++) {  // media de 200 FILAS, incluida la de hoy (como rolling_mean de polars)
      suma += btc[i].close; if (i >= SMA) suma -= btc[i - SMA].close;
      const lista = i >= SMA - 1;
      btcListo.set(btc[i].dia, lista); btcOk.set(btc[i].dia, lista && btc[i].close > suma / SMA);
    }
    const out = {};
    for (const s of simbolos) {
      const v = velas[s] || [], cierre = new Map(v.map(x => [x.dia, x.close]));
      const filas = [];
      let wPrev = 0, pPrev = 0;
      for (const x of v) {
        const atras = LBS.map(L => cierre.get(x.dia - L));
        const raw = atras.filter(c => c !== undefined && x.close / c - 1 > 0).length / LBS.length;
        const ok = btcOk.get(x.dia) === true, hist = atras[LBS.length - 1] !== undefined;
        const p = hist && ok ? raw : 0;
        const vol = volatilidad(cierre, x.dia), wObj = objetivo(p, vol);
        if (wObj === 0 || p !== pPrev || Math.abs(wObj - wPrev) >= BANDA - 1e-12) wPrev = wObj;  // banda
        pPrev = p;
        filas.push({ dia: x.dia, p, vol, w_obj: wObj, w: wPrev,
          ready: atras.every(c => c !== undefined) && btcListo.get(x.dia) === true });
      }
      out[s] = filas;
    }
    return out;
  }

  function volatilidad(cierre, dia) {  // anual, 30 rendimientos logarítmicos seguidos; null si falta un cierre
    const r = [];
    for (let k = 0; k < VOL_DIAS; k++) {
      const a = cierre.get(dia - k), b = cierre.get(dia - k - 1);
      if (a === undefined || b === undefined || !(a > 0) || !(b > 0)) return null;
      r.push(Math.log(a / b));
    }
    const m = r.reduce((x, y) => x + y, 0) / VOL_DIAS;
    return Math.sqrt(r.reduce((x, y) => x + (y - m) ** 2, 0) / (VOL_DIAS - 1)) * Math.sqrt(365);
  }

  function objetivo(p, vol) {
    if (!(p > 0) || vol === null) return 0;
    return vol > 0 ? p * Math.min(1, VOL_OBJ / vol) : p;
  }

  /* Rendimientos diarios netos de C3, C3V y comprar y mantener entre los días desde..hasta (incluidos, o null).
     Una moneda sin velas cuenta como liquidez; un día sin la apertura de salida de una moneda con posición se salta. */
  function rendimientos(velas, tabla, simbolos, desde, hasta, coste) {
    const c = coste === undefined ? COSTE : coste, n = simbolos.length;
    const ap = {}, porDia = {};
    for (const s of simbolos) { ap[s] = new Map((velas[s] || []).map(x => [x.dia, x.open])); porDia[s] = new Map(tabla[s].map(f => [f.dia, f])); }
    const todos = [...new Set(simbolos.flatMap(s => tabla[s].map(f => f.dia)))].sort((a, b) => a - b);
    const pp = {}, pw = {}, dentro = {};
    for (const s of simbolos) { pp[s] = 0; pw[s] = 0; dentro[s] = false; }
    const res = { dias: [], c3: [], c3v: [], bh: [], expo_c3: [], expo_c3v: [] };
    for (const d of todos) {
      if (hasta != null && d > hasta) break;
      const medir = desde == null || d >= desde, filas = {};
      let ok = true;
      for (const s of simbolos) {
        const f = porDia[s].get(d) || { p: 0, w: 0 };
        const o1 = ap[s].get(d + 1), o2 = ap[s].get(d + 2);
        const ret = o1 && o2 ? o2 / o1 - 1 : null;
        if (ret === null && (f.p > 0 || f.w > 0 || pp[s] > 0 || pw[s] > 0)) ok = false;
        filas[s] = [f, ret];
      }
      if (!ok) continue;
      let rc = 0, rv = 0, rb = 0;
      for (const s of simbolos) {
        const [f, ret] = filas[s], r = ret || 0;
        if (medir) {
          rc += (f.p * r - Math.abs(f.p - pp[s]) * c) / n;
          rv += (f.w * r - Math.abs(f.w - pw[s]) * c) / n;
          if (ret !== null) { rb += (r - (dentro[s] ? 0 : c)) / n; dentro[s] = true; }
        }
        pp[s] = f.p; pw[s] = f.w;
      }
      if (medir) {
        res.dias.push(d); res.c3.push(rc); res.c3v.push(rv); res.bh.push(rb);
        res.expo_c3.push(simbolos.reduce((x, s) => x + pp[s], 0) / n); res.expo_c3v.push(simbolos.reduce((x, s) => x + pw[s], 0) / n);
      }
    }
    return res;
  }

  function sharpe(x) {
    if (x.length < 2) return 0;
    const m = x.reduce((a, b) => a + b, 0) / x.length, sd = Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / (x.length - 1));
    return sd > 0 ? m / sd * Math.sqrt(365) : 0;
  }
  function caidaMaxima(x) { let eq = 1, pico = 1, peor = 0; for (const v of x) { eq *= 1 + v; pico = Math.max(pico, eq); peor = Math.min(peor, eq / pico - 1); } return peor; }
  const neto = x => x.length ? x.reduce((a, v) => a * (1 + v), 1) - 1 : 0;
  function resumen(x, expo) {
    const o = { dias: x.length, neto: neto(x), sharpe: sharpe(x), caida_maxima: caidaMaxima(x) };
    if (expo && expo.length) o.exposicion_media = expo.reduce((a, b) => a + b, 0) / expo.length;
    return o;
  }

  /* % del capital en cada moneda el último día que tienen todas (1/5 por moneda) */
  function hoy(tabla, simbolos) {
    if (simbolos.some(s => !tabla[s] || !tabla[s].length)) return { dia: null, monedas: [] };
    const dia = Math.min(...simbolos.map(s => tabla[s][tabla[s].length - 1].dia)), n = simbolos.length;
    const monedas = simbolos.map(s => {
      const f = [...tabla[s]].reverse().find(x => x.dia <= dia);
      return { simbolo: s, c3_pct: 100 * f.p / n, c3v_pct: 100 * f.w / n, vol_pct: f.vol === null ? null : 100 * f.vol, ready: f.ready };
    });
    return { dia, monedas, total_c3_pct: monedas.reduce((a, m) => a + m.c3_pct, 0), total_c3v_pct: monedas.reduce((a, m) => a + m.c3v_pct, 0) };
  }

  /* Klines de Binance (1d) → velas cerradas del motor */
  function deKlines(k, ahora) {
    return k.filter(x => +x[6] < (ahora || Date.now())).map(x => ({ dia: Math.round(+x[0] / 86400000), open: +x[1], close: +x[4] }));
  }

  const API = { pesos, rendimientos, resumen, sharpe, caidaMaxima, neto, hoy, deKlines, volatilidad,
    INICIO_SEGUIMIENTO: Date.UTC(2026, 9, 20) / 86400000, VOL_OBJ, BANDA, COSTE };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else global.AtlasCarteraMotor = API;
})(typeof window !== "undefined" ? window : globalThis);
