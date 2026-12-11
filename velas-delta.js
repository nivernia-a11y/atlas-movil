/* Atlas · «Velas con delta» (vídeo de TikTok de marrow_trading, «Volumen delta").
 * Traducción a JavaScript de apps/features/velas_delta.py de Atlas, con la misma lógica y los mismos
 * valores por defecto. Solo velas CERRADAS. SIN VALIDAR: contexto para mirar el gráfico, no es señal
 * de entrada y no genera avisos.
 *
 * Delta de una vela = 2 x volumen comprador agresor (taker buy) - volumen.
 * Venta: máximo nuevo de n velas con delta negativo (|delta| >= umbral % del volumen). Compra: el espejo.
 * Caja: entrada = cierre; stop = mecha +/- margen %; hasta la vela que toca el stop o caja_velas velas.
 *
 * Uso: AtlasVelasDelta.calcular(velas, cfg)  // velas = [{time,open,high,low,close,volume,vtb}]
 */
(function (global) {
  'use strict';

  const DEF = {n: 20, umbral_delta_pct: 0, margen_stop_pct: 0.1, caja_velas: 10, ventas: true, compras: true, lookback: 1000};

  // Velas válidas (con dato de comprador): sin él no hay delta y no se inventa.
  function normalizar(velas) {
    const out = []; let malas = 0, previo = -Infinity;
    for (const x of velas || []) {
      const t = +x.time, o = +x.open, h = +x.high, l = +x.low, c = +x.close, v = +x.volume, vtb = x.vtb == null ? NaN : +x.vtb;
      if (![t, o, h, l, c, v, vtb].every(Number.isFinite) || Math.min(o, h, l, c) <= 0 || h < l || v < 0
          || vtb < 0 || vtb > v * (1 + 1e-9) || t <= previo) { malas++; continue; }
      previo = t;
      out.push({time: t, h, l, c, v, delta: 2*Math.min(vtb, v) - v, pct: v > 0 ? (2*Math.min(vtb, v) - v)/v*100 : 0});
    }
    return {velas: out, malas};
  }

  function senalEn(V, i, cfg) {
    if (i < cfg.n) return null;
    const x = V[i]; let maxH = -Infinity, minL = Infinity;
    for (let j = i - cfg.n; j < i; j++) { if (V[j].h > maxH) maxH = V[j].h; if (V[j].l < minL) minL = V[j].l; }
    if (cfg.ventas && x.h > maxH && x.delta < 0 && x.pct <= -cfg.umbral_delta_pct) return 'venta';
    if (cfg.compras && x.l < minL && x.delta > 0 && x.pct >= cfg.umbral_delta_pct) return 'compra';
    return null;
  }

  function calcular(velas, cfg0) {
    const cfg = Object.assign({}, DEF, cfg0 || {});
    const {velas: V, malas} = normalizar(velas);
    const res = {estado: 'ok', motivo: '', senales: [], cuenta: {venta: 0, compra: 0}, ultima: {}, velas: V.length, velas_descartadas: malas};
    if (V.length < cfg.n + 1) {
      res.estado = 'pocas_velas';
      res.motivo = `hacen falta al menos ${cfg.n + 1} velas cerradas con volumen comprador (hay ${V.length})`;
      return res;
    }
    const m = cfg.margen_stop_pct/100;
    for (let i = Math.max(cfg.n, V.length - cfg.lookback); i < V.length; i++) {
      const sentido = senalEn(V, i, cfg); if (!sentido) continue;
      const x = V[i], venta = sentido === 'venta', stop = venta ? x.h*(1 + m) : x.l*(1 - m);
      let fin = Math.min(V.length - 1, i + cfg.caja_velas), tocado = false;
      for (let j = i + 1; j < Math.min(V.length, i + cfg.caja_velas + 1); j++) {
        if (venta ? V[j].h >= stop : V[j].l <= stop) { fin = j; tocado = true; break; }
      }
      res.senales.push({idx: i, time: x.time, sentido, entrada: x.c, stop, riesgo_pct: Math.abs(stop - x.c)/x.c*100,
        delta: x.delta, delta_pct: x.pct, fin_idx: fin, fin_time: V[fin].time, stop_tocado: tocado});
      res.cuenta[sentido]++;
    }
    const u = V.length - 1;
    res.ultima = {time: V[u].time, delta: V[u].delta, delta_pct: V[u].pct, senal: senalEn(V, u, cfg)};
    return res;
  }

  global.AtlasVelasDelta = {calcular, DEF};
  if (typeof module !== 'undefined' && module.exports) module.exports = global.AtlasVelasDelta;
})(typeof window !== 'undefined' ? window : globalThis);
