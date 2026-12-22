/* Atlas 1.28.0 · motor «senti-2» del panel «Sentimiento técnico» (sin dibujo: solo cálculo).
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
      después, frente al azar (500 muestras del mismo tamaño sacadas de todas las velas, semilla fija).
   senti-2 (absorbe «Operar» del móvil):
   6) Régimen por vela, fijado de antemano y sin ajustar después: ALTA VOLATILIDAD si el ATR en % supera 1,5 veces su
      mediana de 100 velas; si no, TENDENCIA con ADX 14 ≥ 25 y RANGO con ADX < 25. Peso de cada bloque según régimen:
      tendencia 0,3 osciladores / 0,7 tendencia · rango 0,7 / 0,3 · alta volatilidad 0,5 / 0,5.
      Puntuación = 100 × (peso_osc × osciladores + peso_ten × tendencia).
   7) Divergencias precio-RSI con los dos últimos giros confirmados (pivotes 5/5) y cambio de zona frente a la vela
      anterior (flecha).
   8) Plan de escenario, nunca «no operar»: dirección = signo de la puntuación (con 0, la tendencia; luego el color de
      la vela). Invalidación entre el último giro (−0,1 ATR) y 1,5 ATR; el stop es el más lejano. Objetivos a 1 R y
      2 R y niveles cercanos (VWAP, EMA 200, máximos y mínimos, giros, POC, Fibonacci y los que pase la pantalla:
      pools, liquidaciones) con su beneficio/riesgo sin y con diferencial de Quantfury.
   9) Probabilidad histórica del plan: el mismo plan en las velas de evaluación con la MISMA zona y dirección (sin
      solapes) frente a TODAS las velas con esa dirección (el azar). Acierto = objetivo 2 o cierre en positivo a las
      «horizonte» velas (stop primero si caen en la misma vela). IC 95 % de Wilson. Etiqueta «no mejor que el azar»
      cuando el intervalo incluye el acierto del azar.
  10) Seguimiento hacia delante: cada lectura apuntada (con su plan) se resuelve con las velas que vienen después. */
(function (root, factory) {
  const M = factory();
  if (typeof module === "object" && module.exports) module.exports = M;
  else root.AtlasSentiMotor = M;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const VERSION = "senti-2";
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
  const LADO = 5;                       // pivotes 5/5: el giro de la vela j se conoce en la vela j + 5
  const CFG0 = { stop_atr: 1.5, horizonte: 48, diferencial_pct: 0.3, capital: 1000, riesgo_pct: 0.5, apalancamiento_max: 1 };
  const LIMITES = { stop_atr: [0.25, 10], horizonte: [5, 500], diferencial_pct: [0, 2], capital: [1e-6, 1e9], riesgo_pct: [0.01, 5],
    apalancamiento_max: [0.01, 20] };
  const PESOS_REGIMEN = { tendencia: [0.3, 0.7], rango: [0.7, 0.3], volatil: [0.5, 0.5] };
  const REGIMENES = { tendencia: "Tendencia", rango: "Rango", volatil: "Alta volatilidad" };
  const ETIQUETAS = { mejor: "mejor que el azar", igual: "no mejor que el azar", peor: "peor que el azar", pocos: "pocos casos" };
  const MIN_CASOS = 20;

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

  function pivotes(h, l, lado) {  // giros en orden: {j, t: "H" | "L", precio}; mismas reglas que estructura()
    const n = h.length, out = [];
    for (let i = 0; i < n; i++) {
      const j = i - lado;
      if (j < lado) continue;
      let esH = true, esL = true;
      for (let k = j - lado; k < j; k++) { if (!(h[j] > h[k])) esH = false; if (!(l[j] < l[k])) esL = false; }
      for (let k = j + 1; k <= j + lado; k++) { if (!(h[j] >= h[k])) esH = false; if (!(l[j] <= l[k])) esL = false; }
      if (esH) out.push({ j, t: "H", precio: h[j] });
      if (esL) out.push({ j, t: "L", precio: l[j] });
    }
    return out;
  }
  function adx(h, l, c, p) {  // ADX de Wilder
    const n = c.length, out = new Array(n).fill(null);
    if (n < 2 * p + 1) return out;
    const tr = [], pdm = [], mdm = [];
    for (let i = 1; i < n; i++) {
      const up = h[i] - h[i - 1], dn = l[i - 1] - l[i];
      pdm.push(up > dn && up > 0 ? up : 0); mdm.push(dn > up && dn > 0 ? dn : 0);
      tr.push(Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])));
    }
    let st = 0, sp = 0, sm = 0, a = null, sdx = 0, cnt = 0;
    for (let k = 0; k < p; k++) { st += tr[k]; sp += pdm[k]; sm += mdm[k]; }
    for (let k = p - 1; k < tr.length; k++) {
      if (k >= p) { st = st - st / p + tr[k]; sp = sp - sp / p + pdm[k]; sm = sm - sm / p + mdm[k]; }
      const pdi = st > 0 ? 100 * sp / st : 0, mdi = st > 0 ? 100 * sm / st : 0, s = pdi + mdi;
      const dx = s > 0 ? 100 * Math.abs(pdi - mdi) / s : 0;
      if (a === null) { sdx += dx; cnt++; if (cnt === p) { a = sdx / p; out[k + 1] = a; } }
      else { a = (a * (p - 1) + dx) / p; out[k + 1] = a; }
    }
    return out;
  }
  /* Régimen por vela: «volatil» (ATR % > 1,5 × su mediana de 100 velas), «tendencia» (ADX ≥ 25) o «rango». */
  function regimenes(h, l, c, A) {
    const n = c.length, D = adx(h, l, c, 14), out = new Array(n).fill(null);
    const ap = c.map((x, i) => A[i] === null || !(x > 0) ? null : A[i] / x);
    for (let i = 99; i < n; i++) {
      if (D[i] === null || ap[i] === null) continue;
      const w = []; let ok = true;
      for (let j = i - 99; j <= i; j++) { if (ap[j] === null) { ok = false; break; } w.push(ap[j]); }
      if (!ok) continue;
      w.sort((x, y) => x - y);
      const med = (w[49] + w[50]) / 2;
      out[i] = ap[i] > 1.5 * med ? "volatil" : D[i] >= 25 ? "tendencia" : "rango";
    }
    return { regimen: out, adx: D, atrp: ap };
  }
  /* Divergencias precio-RSI en la vela i con los dos últimos giros confirmados de cada lado (el último, de hace
     30 velas como mucho). Alcista: mínimo más bajo con RSI más alto. Bajista: máximo más alto con RSI más bajo. */
  function divergencias(piv, R, i) {
    const conf = piv.filter(p => p.j + LADO <= i), out = [];
    const ult = t => conf.filter(p => p.t === t).slice(-2);
    const L = ult("L"), H = ult("H");
    if (L.length === 2 && R[L[0].j] !== null && R[L[1].j] !== null && i - L[1].j <= 30 && L[1].precio < L[0].precio && R[L[1].j] > R[L[0].j])
      out.push({ sentido: 1, nombre: "Divergencia alcista", texto: "mínimo más bajo con RSI más alto", hace: i - L[1].j,
        precios: [L[0].precio, L[1].precio], rsi: [R[L[0].j], R[L[1].j]] });
    if (H.length === 2 && R[H[0].j] !== null && R[H[1].j] !== null && i - H[1].j <= 30 && H[1].precio > H[0].precio && R[H[1].j] < R[H[0].j])
      out.push({ sentido: -1, nombre: "Divergencia bajista", texto: "máximo más alto con RSI más bajo", hace: i - H[1].j,
        precios: [H[0].precio, H[1].precio], rsi: [R[H[0].j], R[H[1].j]] });
    return out;
  }

  /* ---------------- plan de escenario (lo que hacía «Operar») ---------------- */
  function validar(cfg0) {
    const cfg = Object.assign({}, CFG0);
    Object.keys(CFG0).forEach(k => { if (cfg0 && cfg0[k] !== undefined && cfg0[k] !== null && cfg0[k] !== "") cfg[k] = Number(cfg0[k]); });
    Object.keys(LIMITES).forEach(k => { const [lo, hi] = LIMITES[k], x = cfg[k];
      if (!isFinite(x) || x < lo || x > hi || (k === "horizonte" && Math.floor(x) !== x)) throw new Error(`${k} debe estar entre ${lo} y ${hi}`); });
    return cfg;
  }
  function rrNeto(entrada, stop, objetivo, difLadoPct) {  // beneficio/riesgo con el diferencial de Quantfury en los dos lados
    const c = difLadoPct / 100, d = stop < entrada ? 1 : -1;
    const ganancia = d * (objetivo - entrada) - c * (entrada + objetivo), perdida = Math.abs(entrada - stop) + c * (entrada + stop);
    return perdida > 0 ? ganancia / perdida : 0;
  }
  function wilson(k, n) {  // IC 95 % de una proporción, en %
    if (n <= 0) return null;
    const z = 1.959964, p = k / n, den = 1 + z * z / n, cen = (p + z * z / (2 * n)) / den;
    const marg = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den;
    return [100 * Math.max(0, cen - marg), 100 * Math.min(1, cen + marg)];
  }
  /* Stop, invalidación y objetivos en la vela i con los giros ya confirmados piv[0..kc). d = +1 largo, −1 corto. */
  function geometria(c, A, piv, kc, i, d, stopAtr) {
    const a = A[i];
    if (a === null || !(a > 0)) return null;
    const e = c[i], sAtr = e - d * stopAtr * a, tipo = d > 0 ? "L" : "H";
    let giro = null;
    for (let k = kc - 1; k >= Math.max(0, kc - 60); k--) if (piv[k].t === tipo && d * (e - piv[k].precio) > 0) { giro = piv[k].precio; break; }
    const sGiro = giro === null ? null : giro - d * 0.1 * a;
    let stop = sGiro === null ? sAtr : d > 0 ? Math.min(sAtr, sGiro) : Math.max(sAtr, sGiro);
    if (stop <= 0) stop = e * 0.5;
    const r = Math.abs(e - stop);
    return { sentido: d > 0 ? "LARGO" : "CORTO", d, entrada: e, stop, stop_regla: sGiro !== null && stop === sGiro ? "giro" : "atr",
      stop_atr: sAtr, stop_giro: sGiro, giro, objetivo1: e + d * r, objetivo2: e + d * 2 * r, r, atr: a };
  }
  /* Qué pasó con un plan en las velas v[i0..]: stop antes que objetivo si caen en la misma vela; si no toca ninguno,
     cierre a las «horizonte» velas; «abierta» si aún no hay tantas. */
  function resolverDesde(pl, v, i0, horizonte, dif) {
    const d = pl.sentido === "LARGO" ? 1 : -1, e = +pl.entrada, s = +pl.stop, t1 = +pl.objetivo1, t2 = +pl.objetivo2;
    const fin = Math.min(v.length, i0 + horizonte);
    let t1t = false, salida = null, estado = "abierta", n = fin - i0;
    for (let i = i0; i < fin; i++) {
      const x = v[i], hi = +x.high, lo = +x.low;
      if (d > 0 ? lo <= s : hi >= s) { salida = s; estado = "stop"; n = i - i0 + 1; break; }
      if (d > 0 ? hi >= t1 : lo <= t1) t1t = true;
      if (d > 0 ? hi >= t2 : lo <= t2) { salida = t2; estado = "objetivo"; n = i - i0 + 1; break; }
    }
    if (salida === null && fin - i0 >= horizonte) { salida = +v[i0 + horizonte - 1].close; estado = "tiempo"; }
    const out = { estado, velas: n, objetivo1_tocado: t1t || estado === "objetivo" };
    if (salida !== null) { const r = Math.abs(e - s);
      out.salida = salida; out.r_bruto = r > 0 ? d * (salida - e) / r : 0; out.r_neto = rrNeto(e, s, salida, dif); }
    return out;
  }
  function resolver(pl, posteriores, horizonte, dif) { return resolverDesde(pl, posteriores || [], 0, horizonte, dif || 0); }
  function grupo(casos) {
    const n = casos.length;
    let k = 0, kn = 0, sb = 0, sn = 0, t1 = 0;
    casos.forEach(x => { if (x.r_bruto > 0) k++; if (x.r_neto > 0) kn++; sb += x.r_bruto; sn += x.r_neto; if (x.objetivo1_tocado) t1++; });
    return { n, aciertos: k, acierto_pct: n ? 100 * k / n : null, ic95: wilson(k, n), r_medio: n ? sb / n : null,
      acierto_neto_pct: n ? 100 * kn / n : null, ic95_neto: wilson(kn, n), r_medio_neto: n ? sn / n : null, objetivo1_pct: n ? 100 * t1 / n : null };
  }
  function veredicto(Z, Az) {
    if (Z.n < MIN_CASOS || Az.n === 0) return "pocos";
    return Z.ic95[0] > Az.acierto_pct ? "mejor" : Z.ic95[1] < Az.acierto_pct ? "peor" : "igual";
  }
  /* El plan de hoy aplicado antes: misma zona y dirección (sin solapes) frente a todas las velas con esa dirección. */
  function probabilidad(v, c, A, piv, zonas, dirs, e0, zu, d, cfg) {
    const n = c.length, h = cfg.horizonte, dif = cfg.diferencial_pct, g = { zona: [], azar: [] }, libre = { zona: -1, azar: -1 };
    let kc = 0;
    for (let i = e0; i < n - 1; i++) {
      while (kc < piv.length && piv[kc].j + LADO <= i) kc++;
      if (zonas[i] === null || dirs[i] !== d) continue;
      const en = [];
      if (i > libre.azar) en.push("azar");
      if (zonas[i] === zu && i > libre.zona) en.push("zona");
      if (!en.length) continue;
      const geo = geometria(c, A, piv, kc, i, d, cfg.stop_atr);
      if (!geo) continue;
      const r = resolverDesde(geo, v, i + 1, h, dif);
      if (r.estado === "abierta") continue;
      en.forEach(k => { g[k].push(r); libre[k] = i + r.velas; });
    }
    const Z = grupo(g.zona), Az = grupo(g.azar), ver = veredicto(Z, Az);
    return { sentido: d > 0 ? "LARGO" : "CORTO", horizonte: h, diferencial_pct: dif, desde: e0, zona: Z, azar: Az, veredicto: ver,
      etiqueta: ETIQUETAS[ver] };
  }
  /* Niveles del propio gráfico en la última vela (la pantalla añade pools y liquidaciones con objetivos()). */
  function nivelesInternos(v, c, h, l, piv, kc, i) {
    const out = [], add = (nombre, precio) => { if (precio !== null && isFinite(precio) && precio > 0) out.push({ nombre, precio }); };
    let pv = 0, sv = 0;
    for (let j = Math.max(0, i - 19); j <= i; j++) { const tp = (h[j] + l[j] + c[j]) / 3, vol = +v[j].volume || 0; pv += tp * vol; sv += vol; }
    add("VWAP 20 velas", sv > 0 ? pv / sv : null);
    const e200 = ema(c, 200), e50 = ema(c, 50);
    if (i >= 199) add("EMA 200", e200[i]);
    if (i >= 49) add("EMA 50", e50[i]);
    [24, 100].forEach(p => { if (i + 1 < p) return; let hi = -Infinity, lo = Infinity;
      for (let j = i - p + 1; j <= i; j++) { if (h[j] > hi) hi = h[j]; if (l[j] < lo) lo = l[j]; }
      add(`Máximo ${p} velas`, hi); add(`Mínimo ${p} velas`, lo); });
    const conf = piv.slice(0, kc);
    conf.filter(p => p.t === "H").slice(-2).forEach((p, k, a) => add(a.length === 2 && k === 0 ? "Giro alto anterior" : "Último giro alto", p.precio));
    conf.filter(p => p.t === "L").slice(-2).forEach((p, k, a) => add(a.length === 2 && k === 0 ? "Giro bajo anterior" : "Último giro bajo", p.precio));
    if (i >= 99) {  // POC de 100 velas: casilla de 50 con más volumen al precio típico
      let lo = Infinity, hi = -Infinity;
      for (let j = i - 99; j <= i; j++) { if (l[j] < lo) lo = l[j]; if (h[j] > hi) hi = h[j]; }
      if (hi > lo) { const cas = new Array(50).fill(0), paso = (hi - lo) / 50;
        for (let j = i - 99; j <= i; j++) { const tp = (h[j] + l[j] + c[j]) / 3; cas[Math.min(49, Math.floor((tp - lo) / paso))] += +v[j].volume || 0; }
        let m = 0; for (let k = 1; k < 50; k++) if (cas[k] > cas[m]) m = k;
        add("POC 100 velas", lo + (m + 0.5) * paso); }
    }
    if (conf.length) {  // Fibonacci 38,2 % y 61,8 % del último tramo entre giros opuestos
      const up = conf[conf.length - 1];
      let prev = null; for (let k = conf.length - 2; k >= 0; k--) if (conf[k].t !== up.t) { prev = conf[k]; break; }
      if (prev) { const alto = up.t === "H" ? up.precio : prev.precio, bajo = up.t === "H" ? prev.precio : up.precio;
        if (alto > bajo) [0.382, 0.618].forEach(f => add(`Fibonacci ${f === 0.382 ? "38,2" : "61,8"} %`,
          up.t === "H" ? alto - f * (alto - bajo) : bajo + f * (alto - bajo))); }
    }
    return out;
  }
  /* Reparte los niveles respecto al plan: a favor (con su beneficio/riesgo) y entre la entrada y el stop. */
  function objetivos(pl, niveles, dif) {
    const d = pl.sentido === "LARGO" ? 1 : -1, e = pl.entrada, s = pl.stop, r = Math.abs(e - s), aFavor = [], enMedio = [];
    (niveles || []).forEach(x => {
      const p = +x.precio; if (!(p > 0)) return;
      const dist = d * (p - e);
      if (dist > 0) aFavor.push({ nombre: x.nombre, precio: p, distancia_pct: 100 * dist / e, rr: r > 0 ? dist / r : 0, rr_neto: rrNeto(e, s, p, dif || 0) });
      else if (dist < 0 && d * (p - s) > 0) enMedio.push({ nombre: x.nombre, precio: p, distancia_pct: 100 * -dist / e });
    });
    const juntar = a => {  // ordena por distancia y junta los que caen en el mismo precio
      a.sort((x, y) => x.distancia_pct - y.distancia_pct);
      const out = [];
      a.forEach(x => { const u = out[out.length - 1];
        if (u && Math.abs(u.precio - x.precio) <= 1e-9 * x.precio) u.nombre += " · " + x.nombre; else out.push(x); });
      return out;
    };
    return { a_favor: juntar(aFavor), entre_entrada_y_stop: juntar(enMedio) };
  }
  /* Tamaño con el capital y el riesgo de los ajustes (cortos con la mitad de riesgo, como decidió Jose). */
  function tamano(pl, cfg0) {
    const cfg = validar(cfg0), d = pl.sentido === "LARGO" ? 1 : -1, e = pl.entrada, s = pl.stop, cc = cfg.diferencial_pct / 100;
    const r = Math.abs(e - s), ru = r + cc * (e + s), riesgoPct = d > 0 ? cfg.riesgo_pct : cfg.riesgo_pct / 2;
    let q = ru > 0 ? cfg.capital * riesgoPct / 100 / ru : 0;
    const tope = cfg.capital * cfg.apalancamiento_max, limitado = q * e > tope;
    if (limitado) q = tope / e;
    const gan = (t, k) => q * (d * (t - e) - k * (e + t));
    return { riesgo_pct: riesgoPct, cantidad: q, nocional: q * e, nocional_pct: 100 * q * e / cfg.capital, limitado_por_capital: limitado,
      perdida_si_stop: q * ru, perdida_si_stop_sin_dif: q * r, ganancia1: gan(pl.objetivo1, cc), ganancia2: gan(pl.objetivo2, cc),
      ganancia1_sin_dif: gan(pl.objetivo1, 0), ganancia2_sin_dif: gan(pl.objetivo2, 0), rr1: rrNeto(e, s, pl.objetivo1, 0),
      rr2: rrNeto(e, s, pl.objetivo2, 0), rr_neto1: rrNeto(e, s, pl.objetivo1, cfg.diferencial_pct),
      rr_neto2: rrNeto(e, s, pl.objetivo2, cfg.diferencial_pct), distancia_stop_pct: 100 * r / e,
      diferencial_ida_vuelta_pct: 2 * cfg.diferencial_pct, diferencial_sobre_stop_pct: ru > 0 ? 100 * cc * (e + s) / ru : 0 };
  }
  /* Seguimiento hacia delante: filas apuntadas {t (segundos de la vela), plan, zona} resueltas con las velas v que
     vienen después. Aparte del historial: solo cuenta lo que pasó desde que se apuntó. */
  function seguimiento(filas, v, cfg0) {
    const cfg = validar(cfg0), idx = new Map();
    v.forEach((b, i) => idx.set(+b.time, i));
    const out = [];
    (filas || []).forEach(f => {
      if (!f || !f.plan) return;
      const i = idx.get(+f.t);
      if (i === undefined) { out.push(Object.assign({}, f, { resultado: f.resultado || null })); return; }
      const r = f.resultado && f.resultado.estado !== "abierta" ? f.resultado : resolverDesde(f.plan, v, i + 1, cfg.horizonte, cfg.diferencial_pct);
      out.push(Object.assign({}, f, { resultado: r }));
    });
    const hechas = out.filter(f => f.resultado && f.resultado.estado !== "abierta");
    return { filas: out, todos: grupo(hechas.map(f => f.resultado)),
      fuertes: grupo(hechas.filter(f => Math.abs(+f.zona) === 2).map(f => f.resultado)),
      abiertas: out.filter(f => f.resultado && f.resultado.estado === "abierta").length,
      sin_velas: out.filter(f => !f.resultado).length };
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

  function calcular(velas, cfg0) {
    const cfg = validar(cfg0);
    const v = (velas || []).filter(b => b && isFinite(+b.close) && isFinite(+b.high) && isFinite(+b.low));
    const n = v.length;
    if (n < WARM + 30) return { estado: "pocas_velas", n, minimo: WARM + 30, motor: VERSION };
    const X = lecturas(v);
    const h = v.map(b => +b.high), l = v.map(b => +b.low), c = v.map(b => +b.close), o = v.map(b => +b.open);
    const A = atr(h, l, c, 14), R = rsi(c, 14), RG = regimenes(h, l, c, A), piv = pivotes(h, l, LADO);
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
    const dirs = new Array(n).fill(0);
    for (let i = WARM; i < n; i++) {
      osc[i] = bloque(OSC, i); ten[i] = bloque(TEN, i);
      if (osc[i] === null || ten[i] === null) continue;
      const pw = PESOS_REGIMEN[RG.regimen[i] || "volatil"];
      punt[i] = 100 * (pw[0] * osc[i] + pw[1] * ten[i]); zonas[i] = zona(punt[i]);
      dirs[i] = sgn(punt[i]) || sgn(ten[i]) || (c[i] >= o[i] ? 1 : -1);
    }
    const u = n - 1, zu = zonas[u], d = zu === null ? 0 : sgn(zu);
    const fac = [osc[u], ten[u]];
    const acuerdo = fac.filter(b => b !== null && d !== 0 && sgn(b) === d && Math.abs(b) >= 0.15).length;
    const enfrentados = fac[0] !== null && fac[1] !== null && Math.abs(fac[0]) >= 0.15 && Math.abs(fac[1]) >= 0.15 && sgn(fac[0]) !== sgn(fac[1]);
    const zp = zonas[u - 1], reg = RG.regimen[u];
    let kc = 0; while (kc < piv.length && piv[kc].j + LADO <= u) kc++;
    const du = dirs[u] || (c[u] >= o[u] ? 1 : -1);
    const plan = zu === null ? null : geometria(c, A, piv, kc, u, du, cfg.stop_atr);
    if (plan) plan.invalidacion = plan.stop_giro === null ? [plan.stop_atr, plan.stop_atr]
      : [Math.min(plan.stop_atr, plan.stop_giro), Math.max(plan.stop_atr, plan.stop_giro)];
    const internos = nivelesInternos(v, c, h, l, piv, kc, u);
    return {
      estado: "ok", motor: VERSION, n, calibracion: usaCal ? cal : 0, evaluacion_desde: e0, config: cfg,
      tiempos: v.map(b => b.time), cierres: c, lecturas: X, osciladores: osc, tendencia: ten,
      puntuacion: punt, zonas, regimenes: RG.regimen, direcciones: dirs, pesos, correlaciones: r, independientes,
      ultimo: { time: v[u].time, cierre: c[u], puntuacion: punt[u], zona: zu, nombre: zu === null ? "—" : ZONAS[zu],
        osciladores: osc[u], tendencia: ten[u], acuerdo, enfrentados,
        lecturas: Object.fromEntries(CLAVES.map(k => [k, X[k][u]])),
        regimen: reg, regimen_nombre: reg ? REGIMENES[reg] : "—", adx: RG.adx[u], atr_pct: RG.atrp[u] === null ? null : 100 * RG.atrp[u],
        pesos_bloques: PESOS_REGIMEN[reg || "volatil"], divergencias: divergencias(piv, R, u), rsi: R[u],
        cambio: zp === null || zp === undefined || zu === null ? null : { de: zp, a: zu, flecha: sgn(zu - zp) } },
      plan, niveles: internos, objetivos: plan ? objetivos(plan, internos, cfg.diferencial_pct) : null,
      probabilidad: plan ? probabilidad(v, c, A, piv, zonas, dirs, e0, zu, plan.d, cfg) : null,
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

  return { VERSION, WARM, OSC, TEN, CLAVES, NOMBRES, LARGOS, ZONAS, HORIZONTES, CFG0, LIMITES, PESOS_REGIMEN, REGIMENES, ETIQUETAS,
    MIN_CASOS, calcular, lecturas, zona, alineacion, azar, sgn, validar, rrNeto, wilson, resolver, objetivos, tamano, seguimiento,
    adx, regimenes, pivotes, divergencias };
});
