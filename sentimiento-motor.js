/* Atlas 1.27.0 · motor del panel «Sentimiento técnico» (sin dibujo: solo cálculo).
   El MISMO fichero lo usan el PC (apps/api/static) y el móvil (atlas-movil). apps/features/sentimiento.py es su copia
   en Python (avisos de Telegram y registro) y tests/unit/test_sentimiento.py comprueba que dan las mismas cifras.

   Entrada: velas CERRADAS [{time, open, high, low, close, volume}] de la más antigua a la más reciente.
   Salida (calcular): por vela, 11 lecturas normalizadas entre −1 y +1 en dos bloques y una puntuación −100…+100.

   1) Osciladores (impulso): RSI 14, Estocástico 14·3, RSI estocástico 14·14·3, CCI 20 y %B de Bollinger 20·2.
      +1 = sobrecompra (impulso alcista fuerte), −1 = sobreventa.
   2) Tendencia: medias (EMA 20/50/200 alineadas), VWAP de 20 velas (distancia en ATR), Bollinger (pendiente de la
      media central en 5 velas, en ATR), Supertrend 10·3, regresión lineal de 50 velas (pendiente × 20 / ATR) y
      estructura de máximos y mínimos (pivotes 5/5 ya confirmados: HH+HL = +1, LH+LL = −1).
   3) Votos ponderados por correlación: dentro de cada bloque, cada indicador pesa 1 / Σ|r| con los demás del bloque
      (r medida en la ventana de CALIBRACIÓN, antes de las velas que se usan para el historial: no mira al futuro).
      Cada bloque cuenta como UN factor: puntuación = 100 × (osciladores + tendencia) / 2.
      «Opiniones independientes» = n² / Σ r² de las 11 (lo que de verdad aportan; 11 si no se parecieran en nada).
   4) Zonas: ≥ 50 Muy alcista · ≥ 15 Alcista · > −15 Neutral · > −50 Bajista · resto Muy bajista.
   5) Historial: veces que se dio la misma zona en la ventana de evaluación (sin solapes) y qué pasó 6, 24 y 72 velas
      después, frente al azar (500 muestras del mismo tamaño sacadas de todas las velas, semilla fija). */
(function (root, factory) {
  const M = factory();
  if (typeof module === "object" && module.exports) module.exports = M;
  else root.AtlasSentiMotor = M;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const VERSION = "senti-1";
  const WARM = 200;                     // primera vela con todas las medias (EMA 200) con sentido
  const OSC = ["rsi", "est", "srsi", "cci", "bbp"];
  const TEN = ["ma", "vwap", "bb", "st", "reg", "ms"];
  const CLAVES = OSC.concat(TEN);
  const NOMBRES = { rsi: "RSI", est: "EST", srsi: "SRSI", cci: "CCI", bbp: "%B", ma: "MA", vwap: "VWAP", bb: "BB",
    st: "ST", reg: "REG", ms: "MS" };
  const LARGOS = { rsi: "RSI 14", est: "Estocástico 14·3", srsi: "RSI estocástico", cci: "CCI 20", bbp: "%B Bollinger 20·2",
    ma: "Medias EMA 20/50/200", vwap: "VWAP 20 velas", bb: "Bollinger (pendiente de la media)", st: "Supertrend 10·3",
    reg: "Regresión lineal 50", ms: "Estructura de máximos y mínimos" };
  const ZONAS = { "2": "Muy alcista", "1": "Alcista", "0": "Neutral", "-1": "Bajista", "-2": "Muy bajista" };
  const HORIZONTES = [6, 24, 72];
  const MUESTRAS_AZAR = 500;

  const clip = x => x > 1 ? 1 : x < -1 ? -1 : x;
  const sgn = x => x > 0 ? 1 : x < 0 ? -1 : 0;

  function sma(x, p) {  // suma directa (no acumulada) para que Python dé exactamente lo mismo
    const out = new Array(x.length).fill(null);
    for (let i = p - 1; i < x.length; i++) {
      let s = 0, ok = true;
      for (let j = i - p + 1; j <= i; j++) { if (x[j] === null) { ok = false; break; } s += x[j]; }
      if (ok) out[i] = s / p;
    }
    return out;
  }
  function ema(x, p) {
    const out = new Array(x.length).fill(null), a = 2 / (p + 1);
    let e = null;
    for (let i = 0; i < x.length; i++) { e = e === null ? x[i] : a * x[i] + (1 - a) * e; out[i] = e; }
    return out;
  }
  function rsi(c, p) {
    const out = new Array(c.length).fill(null);
    if (c.length <= p) return out;
    let g = 0, l = 0;
    for (let i = 1; i <= p; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= p; l /= p;
    const val = () => l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l);
    out[p] = val();
    for (let i = p + 1; i < c.length; i++) {
      const d = c[i] - c[i - 1];
      g = (g * (p - 1) + (d > 0 ? d : 0)) / p; l = (l * (p - 1) + (d < 0 ? -d : 0)) / p;
      out[i] = val();
    }
    return out;
  }
  function atr(h, l, c, p) {
    const n = c.length, out = new Array(n).fill(null), tr = new Array(n);
    for (let i = 0; i < n; i++) tr[i] = i === 0 ? h[i] - l[i]
      : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    if (n < p) return out;
    let a = 0; for (let i = 0; i < p; i++) a += tr[i];
    a /= p; out[p - 1] = a;
    for (let i = p; i < n; i++) { a = (a * (p - 1) + tr[i]) / p; out[i] = a; }
    return out;
  }
  function rango(x, p, i) {  // mínimo y máximo de x[i-p+1..i] (null si falta alguno)
    let lo = Infinity, hi = -Infinity;
    for (let j = i - p + 1; j <= i; j++) { if (j < 0 || x[j] === null) return null; if (x[j] < lo) lo = x[j]; if (x[j] > hi) hi = x[j]; }
    return [lo, hi];
  }
  function supertrend(h, l, c, p, m) {
    const n = c.length, a = atr(h, l, c, p), dir = new Array(n).fill(null);
    let fu = null, fd = null, d = 1;
    for (let i = p - 1; i < n; i++) {
      const hl2 = (h[i] + l[i]) / 2, up = hl2 - m * a[i], dn = hl2 + m * a[i];
      if (fu === null) { fu = up; fd = dn; dir[i] = d; continue; }
      const pu = fu, pd = fd;
      fu = c[i - 1] > pu ? Math.max(up, pu) : up;
      fd = c[i - 1] < pd ? Math.min(dn, pd) : dn;
      if (d === -1 && c[i] > pd) d = 1; else if (d === 1 && c[i] < pu) d = -1;
      dir[i] = d;
    }
    return dir;
  }
  function estructura(h, l, lado) {  // por vela: +1 HH+HL, −1 LH+LL, 0 mixto, null sin dos giros de cada lado
    const n = h.length, out = new Array(n).fill(null), ph = [], pl = [];
    for (let i = 0; i < n; i++) {
      const j = i - lado;  // giro que se confirma en esta vela
      if (j >= lado) {
        let esH = true, esL = true;
        for (let k = j - lado; k < j; k++) { if (!(h[j] > h[k])) esH = false; if (!(l[j] < l[k])) esL = false; }
        for (let k = j + 1; k <= j + lado; k++) { if (!(h[j] >= h[k])) esH = false; if (!(l[j] <= l[k])) esL = false; }
        if (esH) ph.push(h[j]);
        if (esL) pl.push(l[j]);
      }
      if (ph.length >= 2 && pl.length >= 2) {
        const hh = ph[ph.length - 1] > ph[ph.length - 2], hl = pl[pl.length - 1] > pl[pl.length - 2];
        out[i] = hh && hl ? 1 : !hh && !hl ? -1 : 0;
      }
    }
    return out;
  }

  /* Las 11 lecturas normalizadas (−1…+1) por vela. */
  function lecturas(v) {
    const n = v.length, o = v.map(b => +b.open), h = v.map(b => +b.high), l = v.map(b => +b.low),
      c = v.map(b => +b.close), vol = v.map(b => +b.volume || 0);
    const R = rsi(c, 14), A = atr(h, l, c, 14);
    const e20 = ema(c, 20), e50 = ema(c, 50), e200 = ema(c, 200);
    const raw = new Array(n).fill(null);
    for (let i = 13; i < n; i++) { const r = rango(h, 14, i), q = rango(l, 14, i); if (!r || !q) continue;
      raw[i] = r[1] === q[0] ? 50 : 100 * (c[i] - q[0]) / (r[1] - q[0]); }
    const K = sma(raw, 3);
    const sraw = new Array(n).fill(null);
    for (let i = 0; i < n; i++) { const r = rango(R, 14, i); if (!r) continue;
      sraw[i] = r[1] === r[0] ? 50 : 100 * (R[i] - r[0]) / (r[1] - r[0]); }
    const SK = sma(sraw, 3);
    const tp = c.map((x, i) => (h[i] + l[i] + x) / 3), mtp = sma(tp, 20);
    const m20 = sma(c, 20);
    const st = supertrend(h, l, c, 10, 3), ms = estructura(h, l, 5);
    const X = {}; CLAVES.forEach(k => { X[k] = new Array(n).fill(null); });
    for (let i = 0; i < n; i++) {
      if (R[i] !== null) X.rsi[i] = clip((R[i] - 50) / 20);
      if (K[i] !== null) X.est[i] = clip((K[i] - 50) / 30);
      if (SK[i] !== null) X.srsi[i] = clip((SK[i] - 50) / 30);
      if (mtp[i] !== null) {
        let md = 0; for (let j = i - 19; j <= i; j++) md += Math.abs(tp[j] - mtp[i]); md /= 20;
        X.cci[i] = md === 0 ? 0 : clip((tp[i] - mtp[i]) / (0.015 * md) / 100);
      }
      if (m20[i] !== null) {
        let s2 = 0; for (let j = i - 19; j <= i; j++) s2 += (c[j] - m20[i]) * (c[j] - m20[i]);
        const sd = Math.sqrt(s2 / 20);
        X.bbp[i] = sd === 0 ? 0 : clip(((c[i] - (m20[i] - 2 * sd)) / (4 * sd) - 0.5) * 2);
      }
      if (i >= 1) X.ma[i] = (sgn(c[i] - e20[i]) + sgn(e20[i] - e50[i]) + sgn(e50[i] - e200[i])) / 3;
      if (i >= 19 && A[i] !== null && A[i] > 0) {
        let pv = 0, sv = 0; for (let j = i - 19; j <= i; j++) { pv += tp[j] * vol[j]; sv += vol[j]; }
        const vw = sv > 0 ? pv / sv : c[i];
        X.vwap[i] = clip((c[i] - vw) / A[i]);
      }
      if (i >= 24 && m20[i - 5] !== null && A[i] !== null && A[i] > 0) X.bb[i] = clip((m20[i] - m20[i - 5]) / A[i]);
      if (st[i] !== null) X.st[i] = st[i];
      if (i >= 49 && A[i] !== null && A[i] > 0) {
        let sy = 0; for (let j = i - 49; j <= i; j++) sy += c[j];
        const my = sy / 50; let num = 0, den = 0;
        for (let k = 0; k < 50; k++) { const dx = k - 24.5; num += dx * (c[i - 49 + k] - my); den += dx * dx; }
        X.reg[i] = clip((num / den) * 20 / A[i]);
      }
      if (ms[i] !== null) X.ms[i] = ms[i];
    }
    void o;
    return X;
  }

  function pearson(a, b, i0, i1) {
    let n = 0, sa = 0, sb = 0;
    for (let i = i0; i < i1; i++) if (a[i] !== null && b[i] !== null) { n++; sa += a[i]; sb += b[i]; }
    if (n < 3) return 0;
    const ma = sa / n, mb = sb / n; let cab = 0, caa = 0, cbb = 0;
    for (let i = i0; i < i1; i++) if (a[i] !== null && b[i] !== null) {
      const da = a[i] - ma, db = b[i] - mb; cab += da * db; caa += da * da; cbb += db * db; }
    return caa === 0 || cbb === 0 ? 0 : cab / Math.sqrt(caa * cbb);
  }

  function zona(s) { return s >= 50 ? 2 : s >= 15 ? 1 : s > -15 ? 0 : s > -50 ? -1 : -2; }

  // Generador con semilla (mulberry32): mismo azar en el PC, el móvil y Python.
  function azar(semilla) {
    let a = semilla >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a) >>> 0;
      t = ((t + (Math.imul(t ^ (t >>> 7), 61 | t) >>> 0)) >>> 0) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function calcular(velas) {
    const v = (velas || []).filter(b => b && isFinite(+b.close) && isFinite(+b.high) && isFinite(+b.low));
    const n = v.length;
    if (n < WARM + 30) return { estado: "pocas_velas", n, minimo: WARM + 30, motor: VERSION };
    const X = lecturas(v);
    // calibración: correlaciones medidas ANTES de la ventana de evaluación
    const cal = Math.min(500, Math.floor((n - WARM) * 0.4));
    const usaCal = cal >= 60, e0 = usaCal ? WARM + cal : WARM;
    const r = {};
    CLAVES.forEach(a => { r[a] = {}; CLAVES.forEach(b => { r[a][b] = a === b ? 1 : usaCal ? pearson(X[a], X[b], WARM, WARM + cal) : 0; }); });
    const pesos = {};
    [OSC, TEN].forEach(bl => bl.forEach(k => { let s = 0; bl.forEach(j => { s += Math.abs(r[k][j]); }); pesos[k] = 1 / s; }));
    let s2 = 0; CLAVES.forEach(a => CLAVES.forEach(b => { s2 += r[a][b] * r[a][b]; }));
    const independientes = CLAVES.length * CLAVES.length / s2;
    const bloque = (bl, i) => { let s = 0, w = 0; bl.forEach(k => { if (X[k][i] !== null) { s += pesos[k] * X[k][i]; w += pesos[k]; } }); return w > 0 ? s / w : null; };
    const osc = new Array(n).fill(null), ten = new Array(n).fill(null), punt = new Array(n).fill(null), zonas = new Array(n).fill(null);
    for (let i = WARM; i < n; i++) {
      osc[i] = bloque(OSC, i); ten[i] = bloque(TEN, i);
      if (osc[i] === null || ten[i] === null) continue;
      punt[i] = 100 * (osc[i] + ten[i]) / 2; zonas[i] = zona(punt[i]);
    }
    const u = n - 1, zu = zonas[u], d = zu === null ? 0 : sgn(zu);
    const fac = [osc[u], ten[u]];
    const acuerdo = fac.filter(b => b !== null && d !== 0 && sgn(b) === d && Math.abs(b) >= 0.15).length;
    const enfrentados = fac[0] !== null && fac[1] !== null && Math.abs(fac[0]) >= 0.15 && Math.abs(fac[1]) >= 0.15 && sgn(fac[0]) !== sgn(fac[1]);
    return {
      estado: "ok", motor: VERSION, n, calibracion: usaCal ? cal : 0, evaluacion_desde: e0,
      tiempos: v.map(b => b.time), cierres: v.map(b => +b.close), lecturas: X, osciladores: osc, tendencia: ten,
      puntuacion: punt, zonas, pesos, correlaciones: r, independientes,
      ultimo: { time: v[u].time, cierre: +v[u].close, puntuacion: punt[u], zona: zu, nombre: zu === null ? "—" : ZONAS[zu],
        osciladores: osc[u], tendencia: ten[u], acuerdo, enfrentados,
        lecturas: Object.fromEntries(CLAVES.map(k => [k, X[k][u]])) },
      historial: historial(v, zonas, e0, zu)
    };
  }

  /* Qué pasó después de la misma zona (sin solapes) frente al azar. */
  function historial(v, zonas, e0, zu) {
    const c = v.map(b => +b.close), n = c.length, out = [];
    if (zu === null) return out;
    const d = zu === 0 ? 1 : sgn(zu);
    HORIZONTES.forEach(hz => {
      const casos = [], todos = [];
      for (let i = e0; i < n - hz; i++) if (zonas[i] !== null) todos.push(c[i + hz] / c[i] - 1);
      for (let i = e0; i < n - hz;) {
        if (zonas[i] === zu) { casos.push(c[i + hz] / c[i] - 1); i += hz; } else i++;
      }
      const media = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
      const favor = a => a.length ? 100 * a.filter(x => x * d > 0).length / a.length : null;
      const fila = { horizonte: hz, n: casos.length, media_pct: casos.length ? 100 * media(casos) : null, favor_pct: favor(casos),
        azar_media_pct: todos.length ? 100 * media(todos) : null, azar_favor_pct: favor(todos), p_azar: null, base: todos.length };
      if (casos.length >= 5 && todos.length > casos.length) {
        const rnd = azar(12345 + hz), obs = media(casos) * d; let mejores = 0;
        for (let m = 0; m < MUESTRAS_AZAR; m++) {
          let s = 0; for (let k = 0; k < casos.length; k++) s += todos[Math.floor(rnd() * todos.length)];
          if ((s / casos.length) * d >= obs) mejores++;
        }
        fila.p_azar = (mejores + 1) / (MUESTRAS_AZAR + 1);
      }
      out.push(fila);
    });
    return out;
  }

  /* Varias temporalidades: alineado si todas tienen dirección y es la misma. */
  function alineacion(zonasPorTf) {
    const zs = Object.values(zonasPorTf).filter(z => z !== null && z !== undefined);
    if (!zs.length || zs.length !== Object.keys(zonasPorTf).length) return 0;
    const s = zs.map(sgn);
    return s.every(x => x === 1) ? 1 : s.every(x => x === -1) ? -1 : 0;
  }

  return { VERSION, WARM, OSC, TEN, CLAVES, NOMBRES, LARGOS, ZONAS, HORIZONTES, calcular, lecturas, zona, alineacion, azar, sgn };
});
