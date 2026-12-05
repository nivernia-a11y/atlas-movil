/* Atlas · Patrones (figuras gráficas clásicas) y lectura de tendencia.
 * Traducción a JavaScript de apps/patterns (core.py, detector.py, trend.py) de Atlas,
 * con la misma lógica y los mismos umbrales. Solo velas CERRADAS.
 * Es contexto, nunca señal: ninguna figura está validada como regla de entrada
 * (estudio de Atlas, 32.504 figuras: ninguna mejor que el azar).
 *
 * Uso: const r = AtlasPatrones.analizar(velas)  // velas = [{time,open,high,low,close,volume}]
 *      r.patterns = figuras ordenadas; r.trend = tendencia; r.summary = lectura conjunta.
 */
(function (global) {
  'use strict';

  // ------------------------------------------------------------------ catálogo
  const CAT = {
    doble_techo: ['Doble techo', 'bajista'], doble_suelo: ['Doble suelo', 'alcista'],
    triple_techo: ['Triple techo', 'bajista'], triple_suelo: ['Triple suelo', 'alcista'],
    hch: ['Hombro-cabeza-hombro', 'bajista'], hch_invertido: ['Hombro-cabeza-hombro invertido', 'alcista'],
    triangulo_ascendente: ['Triángulo ascendente', 'alcista'], triangulo_descendente: ['Triángulo descendente', 'bajista'],
    triangulo_simetrico: ['Triángulo simétrico', 'neutral'], cuna_ascendente: ['Cuña ascendente', 'bajista'],
    cuna_descendente: ['Cuña descendente', 'alcista'], ensanchado: ['Triángulo ensanchado', 'neutral'],
    cuna_ensanchada_asc: ['Cuña ensanchada ascendente', 'bajista'], cuna_ensanchada_desc: ['Cuña ensanchada descendente', 'alcista'],
    diamante_techo: ['Diamante de techo', 'bajista'], diamante_suelo: ['Diamante de suelo', 'alcista'],
    rectangulo: ['Rectángulo (rango lateral)', 'neutral'], canal_alcista: ['Canal alcista', 'alcista'],
    canal_bajista: ['Canal bajista', 'bajista'], bandera_alcista: ['Bandera alcista', 'alcista'],
    bandera_bajista: ['Bandera bajista', 'bajista'], banderin_alcista: ['Banderín alcista', 'alcista'],
    banderin_bajista: ['Banderín bajista', 'bajista'],
  };
  const STATUS = { formando: 'En formación', confirmado: 'Confirmado (roto)', objetivo: 'Objetivo alcanzado',
    fallido: 'Fallido', anulado: 'Anulado antes de romper', caducado: 'Caducado sin romper' };
  const ORDER = { formando: 0, confirmado: 1, objetivo: 2, fallido: 3, anulado: 4, caducado: 5 };
  const SCALES = [2.0, 3.0, 4.5], RECENT_PIVOTS = 10, RECENT_BARS = 80;

  // ------------------------------------------------------------------ piezas básicas (core.py)
  const mk = v => ({ time: v.map(x => x.time), open: v.map(x => +x.open), high: v.map(x => +x.high),
    low: v.map(x => +x.low), close: v.map(x => +x.close), volume: v.map(x => +x.volume || 0), n: v.length });

  function atr(b, n = 14) {
    const out = []; let prev = null, value = 0;
    for (let i = 0; i < b.n; i++) {
      let tr = b.high[i] - b.low[i];
      if (prev !== null) tr = Math.max(tr, Math.abs(b.high[i] - prev), Math.abs(b.low[i] - prev));
      value = i < n ? (value * i + tr) / (i + 1) : (value * (n - 1) + tr) / n;
      out.push(Math.max(value, 1e-12)); prev = b.close[i];
    }
    return out;
  }
  function ema(vals, n) { const k = 2 / (n + 1), out = [];
    vals.forEach((x, i) => out.push(i === 0 ? x : out[i - 1] + k * (x - out[i - 1]))); return out; }
  function adx(b, n = 14) {
    if (b.n < 2) return new Array(b.n).fill(0);
    let trS = 0, pS = 0, mS = 0, dxS = 0; const out = [0];
    for (let i = 1; i < b.n; i++) {
      const up = b.high[i] - b.high[i - 1], dn = b.low[i - 1] - b.low[i];
      const pdm = up > dn && up > 0 ? up : 0, mdm = dn > up && dn > 0 ? dn : 0;
      const tr = Math.max(b.high[i] - b.low[i], Math.abs(b.high[i] - b.close[i - 1]), Math.abs(b.low[i] - b.close[i - 1]));
      if (i <= n) { trS += tr; pS += pdm; mS += mdm; }
      else { trS = trS - trS / n + tr; pS = pS - pS / n + pdm; mS = mS - mS / n + mdm; }
      const pdi = trS ? 100 * pS / trS : 0, mdi = trS ? 100 * mS / trS : 0;
      const dx = pdi + mdi ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0;
      dxS = i === 1 ? dx : (dxS * (n - 1) + dx) / n; out.push(dxS);
    }
    return out;
  }
  const P = (idx, price, kind, confirmed) => ({ idx, price, kind, confirmed });
  // Zigzag causal: un máximo se confirma cuando el precio cae k·ATR desde él (y al revés).
  function zigzag(b, k, a) {
    const n = b.n; if (n < 3) return [];
    const piv = []; let dir = 0, hi = 0, lo = 0;
    for (let i = 1; i < n; i++) {
      if (b.high[i] > b.high[hi]) hi = i;
      if (b.low[i] < b.low[lo]) lo = i;
      if (dir === 0) {
        if (b.high[hi] - b.low[i] >= k * a[hi] && hi < i) { piv.push(P(hi, b.high[hi], 'H', i)); dir = -1; lo = i; }
        else if (b.high[i] - b.low[lo] >= k * a[lo] && lo < i) { piv.push(P(lo, b.low[lo], 'L', i)); dir = 1; hi = i; }
        continue;
      }
      if (dir === 1) {
        if (b.high[i] >= b.high[hi]) hi = i;
        else if (b.high[hi] - b.low[i] >= k * a[hi]) { piv.push(P(hi, b.high[hi], 'H', i)); dir = -1; lo = i; }
      } else {
        if (b.low[i] <= b.low[lo]) lo = i;
        else if (b.high[i] - b.low[lo] >= k * a[lo]) { piv.push(P(lo, b.low[lo], 'L', i)); dir = 1; hi = i; }
      }
    }
    if (dir === 1) piv.push(P(hi, b.high[hi], 'H', null));
    else if (dir === -1) piv.push(P(lo, b.low[lo], 'L', null));
    return piv;
  }
  const L = (i1, p1, i2, p2) => ({ i1, p1, i2, p2 });
  const slope = l => l.i2 !== l.i1 ? (l.p2 - l.p1) / (l.i2 - l.i1) : 0;
  const at = (l, i) => l.p1 + slope(l) * (i - l.i1);
  function fitLine(pts) {
    const m = pts.length;
    if (m === 1) { const [i, p] = pts[0]; return [L(i, p, i + 1, p), 0]; }
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [i, p] of pts) { sx += i; sy += p; sxx += i * i; sxy += i * p; }
    const den = m * sxx - sx * sx, s = den ? (m * sxy - sx * sy) / den : 0, ic = (sy - s * sx) / m;
    const i0 = pts[0][0], i1 = pts[m - 1][0], line = L(i0, ic + s * i0, i1, ic + s * i1);
    let err = 0; for (const [i, p] of pts) err = Math.max(err, Math.abs(p - at(line, i)));
    return [line, err];
  }

  // ------------------------------------------------------------------ utilidades (detector.py)
  const clamp = (x, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
  function volRec(b, s, e) {
    const seg = b.volume.slice(s, e + 1);
    if (seg.length < 6 || !seg.some(x => x)) return false;
    return slope(fitLine(seg.map((v, i) => [i, v]))[0]) < 0;
  }
  const mirror = b => ({ time: b.time, open: b.open.map(x => -x), high: b.low.map(x => -x), low: b.high.map(x => -x),
    close: b.close.map(x => -x), volume: b.volume, n: b.n });
  const mirrorP = p => p.map(x => P(x.idx, -x.price, x.kind === 'L' ? 'H' : 'L', x.confirmed));
  const neg = v => v == null ? null : -v;
  const negL = l => l == null ? null : L(l.i1, -l.p1, l.i2, -l.p2);
  function S(o) { return Object.assign({ void_above: null, void_below: null, target_up_fixed: null, target_down_fixed: null, quality: 50, scale: 0 }, o); }
  function unmirror(st, key) {
    const lines = {}; for (const k in st.lines) lines[k] = negL(st.lines[k]);
    return S({ key, start: st.start, end: st.end, known: st.known, points: st.points.map(([i, p, l]) => [i, -p, l]), lines,
      break_up: negL(st.break_down), break_down: negL(st.break_up), stop_up: neg(st.stop_down), stop_down: neg(st.stop_up),
      measure: st.measure, max_wait: st.max_wait, void_above: neg(st.void_below), void_below: neg(st.void_above),
      target_up_fixed: neg(st.target_down_fixed), target_down_fixed: neg(st.target_up_fixed), quality: st.quality, scale: st.scale });
  }
  const known = (p, j) => p[j].confirmed === null ? p[j].idx : p[j].confirmed;

  // ------------------------------------------------------------------ techos/suelos y HCH
  function doubleTop(b, a, p, j) {
    if (j < 3 || p[j].kind !== 'H') return null;
    const t2 = p[j], v = p[j - 1], t1 = p[j - 2], pre = p[j - 3];
    const h = Math.min(t1.price, t2.price) - v.price, ref = a[v.idx];
    if (h < 2 * ref || Math.abs(t1.price - t2.price) > 0.2 * h || t2.idx - t1.idx < 5) return null;
    if (pre.price >= v.price) return null;
    const top = Math.max(t1.price, t2.price), sym = 1 - Math.abs(t1.price - t2.price) / (0.2 * h);
    const prior = Math.min(1, (v.price - pre.price) / h);
    const q = 35 + 25 * sym + 20 * prior + 10 * Math.min(1, h / (6 * ref)) + (volRec(b, t1.idx, t2.idx) ? 10 : 0);
    const neck = L(t1.idx, v.price, t2.idx, v.price);
    return S({ key: 'doble_techo', start: t1.idx, end: t2.idx, known: known(p, j),
      points: [[t1.idx, t1.price, 'techo 1'], [v.idx, v.price, 'valle'], [t2.idx, t2.price, 'techo 2']],
      lines: { cuello: neck }, break_up: null, break_down: neck, stop_up: null, stop_down: top, measure: h,
      max_wait: Math.max(10, t2.idx - t1.idx), void_above: top, quality: clamp(q) });
  }
  function tripleTop(b, a, p, j) {
    if (j < 5 || p[j].kind !== 'H') return null;
    const t3 = p[j], v2 = p[j - 1], t2 = p[j - 2], v1 = p[j - 3], t1 = p[j - 4], pre = p[j - 5];
    const tops = [t1.price, t2.price, t3.price], mx = Math.max(...tops), mn = Math.min(...tops);
    const neckP = Math.min(v1.price, v2.price), h = mn - neckP, ref = a[v2.idx];
    if (h < 2 * ref || mx - mn > 0.2 * h || pre.price >= neckP) return null;
    const sym = 1 - (mx - mn) / (0.2 * h);
    const q = 45 + 25 * sym + 10 * Math.min(1, h / (6 * ref)) + (volRec(b, t1.idx, t3.idx) ? 10 : 0);
    const neck = L(t1.idx, neckP, t3.idx, neckP);
    return S({ key: 'triple_techo', start: t1.idx, end: t3.idx, known: known(p, j),
      points: [[t1.idx, t1.price, 'techo 1'], [v1.idx, v1.price, 'valle'], [t2.idx, t2.price, 'techo 2'], [v2.idx, v2.price, 'valle'], [t3.idx, t3.price, 'techo 3']],
      lines: { cuello: neck }, break_up: null, break_down: neck, stop_up: null, stop_down: mx, measure: h,
      max_wait: Math.max(10, Math.floor((t3.idx - t1.idx) / 2)), void_above: mx, quality: clamp(q) });
  }
  function headShoulders(b, a, p, j) {
    if (j < 5 || p[j].kind !== 'H') return null;
    const rs = p[j], tr2 = p[j - 1], hd = p[j - 2], tr1 = p[j - 3], ls = p[j - 4], pre = p[j - 5];
    const neck = L(tr1.idx, tr1.price, tr2.idx, tr2.price), hh = hd.price - at(neck, hd.idx), ref = a[hd.idx];
    if (hh < 2.5 * ref) return null;
    const lsH = ls.price - at(neck, ls.idx), rsH = rs.price - at(neck, rs.idx);
    if (!(hd.price > Math.max(ls.price, rs.price) + 0.12 * hh)) return null;
    if (lsH < 0.3 * hh || rsH < 0.3 * hh || Math.abs(ls.price - rs.price) > 0.35 * hh) return null;
    if (Math.abs(tr1.price - tr2.price) > 0.5 * hh) return null;
    const left = hd.idx - ls.idx, right = rs.idx - hd.idx;
    if (right <= 0 || !(0.4 <= left / right && left / right <= 2.5)) return null;
    if (pre.price >= Math.min(tr1.price, tr2.price)) return null;
    const sym = 1 - Math.abs(ls.price - rs.price) / (0.35 * hh), tsym = 1 - Math.abs(1 - left / right) / 1.5;
    const q = 35 + 20 * sym + 15 * clamp(tsym, 0, 1) + 10 * Math.min(1, hh / (8 * ref)) +
      (volRec(b, ls.idx, rs.idx) ? 10 : 0) + 10 * (slope(neck) >= 0 ? 1 : 0.5);
    return S({ key: 'hch', start: ls.idx, end: rs.idx, known: known(p, j),
      points: [[ls.idx, ls.price, 'hombro izq.'], [tr1.idx, tr1.price, 'cuello'], [hd.idx, hd.price, 'cabeza'], [tr2.idx, tr2.price, 'cuello'], [rs.idx, rs.price, 'hombro der.']],
      lines: { cuello: neck }, break_up: null, break_down: neck, stop_up: null, stop_down: rs.price, measure: hh,
      max_wait: Math.max(10, right), void_above: hd.price, quality: clamp(q) });
  }
  const TOP = [[doubleTop, 'doble_suelo'], [tripleTop, 'triple_suelo'], [headShoulders, 'hch_invertido']];

  // ------------------------------------------------------------------ figuras de dos líneas
  function twoLine(b, a, p, j, m) {
    if (j - m + 1 < 0) return null;
    const tail = p.slice(j - m + 1, j + 1);
    const highs = tail.filter(x => x.kind === 'H').map(x => [x.idx, x.price]);
    const lows = tail.filter(x => x.kind === 'L').map(x => [x.idx, x.price]);
    if (highs.length < 2 || lows.length < 2) return null;
    const [up, eu] = fitLine(highs), [lo, el] = fitLine(lows);
    const s = tail[0].idx, e = tail[tail.length - 1].idx, length = e - s;
    if (length < 10) return null;
    const h0 = at(up, s) - at(lo, s), h1 = at(up, e) - at(lo, e);
    if (h0 <= 0 || h1 <= 0) return null;
    const wide = Math.max(h0, h1), ref = a[e];
    if (wide < 2.5 * ref) return null;
    const tol = Math.max(0.3 * ref, 0.12 * wide);
    if (eu > tol || el > tol) return null;
    let outside = 0;
    for (let i = s; i <= e; i++) if (b.close[i] > at(up, i) + tol || b.close[i] < at(lo, i) - tol) outside++;
    if (outside > 0.06 * (length + 1)) return null;
    const su = slope(up) * length / wide, sl = slope(lo) * length / wide;
    const fu = Math.abs(su) < 0.25, fl = Math.abs(sl) < 0.25, ratio = h1 / h0;
    let key = null;
    if (ratio < 0.7) {
      if (fu && sl > 0) key = 'triangulo_ascendente';
      else if (fl && su < 0) key = 'triangulo_descendente';
      else if (su < 0 && 0 < sl) key = 'triangulo_simetrico';
      else if (su > 0 && sl > 0 && !fu) key = 'cuna_ascendente';
      else if (su < 0 && sl < 0 && !fl) key = 'cuna_descendente';
    } else if (ratio > 1.4) {
      if ((su > 0 && 0 > sl) || (fu && sl < 0) || (fl && su > 0)) key = 'ensanchado';
      else if (su > 0 && sl > 0) key = 'cuna_ensanchada_asc';
      else if (su < 0 && sl < 0) key = 'cuna_ensanchada_desc';
    } else if (0.8 <= ratio && ratio <= 1.25) {
      if (fu && fl) key = 'rectangulo';
      else if (su > 0 && sl > 0) key = 'canal_alcista';
      else if (su < 0 && sl < 0) key = 'canal_bajista';
    }
    if (key === null) return null;
    let maxWait = length;
    if (ratio < 0.7 && slope(up) !== slope(lo)) {
      const apex = (at(lo, 0) - at(up, 0)) / (slope(up) - slope(lo));
      maxWait = Math.trunc(Math.max(3, Math.min(length, apex - e)));
    }
    const lastBy = kind => tail.filter(x => x.kind === kind).reduce((m, x) => (m === null || x.idx > m.idx ? x : m), null);
    const lastHi = lastBy('H'), lastLo = lastBy('L');
    const fit = 1 - Math.max(eu, el) / tol;
    const q = 30 + 25 * fit + 6 * (tail.length - 4) + 10 * Math.min(1, wide / (6 * ref)) + (volRec(b, s, e) ? 10 : 0);
    const st = S({ key, start: s, end: e, known: known(p, j), points: tail.map(x => [x.idx, x.price, 'toque']),
      lines: { superior: up, inferior: lo }, break_up: up, break_down: lo, stop_up: lastLo.price, stop_down: lastHi.price,
      measure: ratio < 0.7 ? h0 : (ratio > 1.4 ? h1 : (h0 + h1) / 2), max_wait: maxWait, quality: clamp(q) });
    if (key === 'cuna_ascendente') st.target_down_fixed = Math.min(...lows.map(x => x[1]));
    else if (key === 'cuna_descendente') st.target_up_fixed = Math.max(...highs.map(x => x[1]));
    return st;
  }
  function diamond(b, a, p, j, m) {
    if (j - m + 1 < 1) return null;
    const tail = p.slice(j - m + 1, j + 1), hs = tail.filter(x => x.kind === 'H'), ls = tail.filter(x => x.kind === 'L');
    if (hs.length < 3 || ls.length < 3) return null;
    const top = hs.reduce((m, x) => x.price > m.price ? x : m), bot = ls.reduce((m, x) => x.price < m.price ? x : m);
    if (top === hs[0] || top === hs[hs.length - 1] || bot === ls[0] || bot === ls[ls.length - 1]) return null;
    if (Math.abs(top.idx - bot.idx) > 0.4 * (tail[tail.length - 1].idx - tail[0].idx)) return null;
    const hL = hs[hs.length - 1], lL = ls[ls.length - 1];
    if (!(hs[0].price < top.price && hL.price < top.price && ls[0].price > bot.price && lL.price > bot.price)) return null;
    const width = top.price - bot.price, ref = a[top.idx];
    if (width < 3 * ref) return null;
    if (hs[0].price - ls[0].price > 0.75 * width || hL.price - lL.price > 0.75 * width) return null;
    const s = tail[0].idx, e = tail[tail.length - 1].idx, before = Math.max(0, s - (e - s));
    const key = b.close[s] > b.close[before] ? 'diamante_techo' : 'diamante_suelo';
    const lines = { 'sup. izq.': L(hs[0].idx, hs[0].price, top.idx, top.price), 'inf. izq.': L(ls[0].idx, ls[0].price, bot.idx, bot.price),
      'sup. der.': L(top.idx, top.price, hL.idx, hL.price), 'inf. der.': L(bot.idx, bot.price, lL.idx, lL.price) };
    const q = 45 + 15 * Math.min(1, width / (8 * ref)) + (volRec(b, s, e) ? 10 : 0) + 5 * (tail.length - 6);
    return S({ key, start: s, end: e, known: known(p, j), points: tail.map(x => [x.idx, x.price, 'toque']), lines,
      break_up: lines['sup. der.'], break_down: lines['inf. der.'], stop_up: lL.price, stop_down: hL.price, measure: width,
      max_wait: Math.max(5, Math.floor((e - s) / 2)), quality: clamp(q) });
  }

  // ------------------------------------------------------------------ banderas y banderines
  function flagAt(b, a, i, bull) {
    const loW = i - 25, hiW = i - 5;
    if (loW < 16) return null;
    let e, s, pole;
    const argBest = (from, to, f, better) => { let k = from; for (let x = from + 1; x <= to; x++) if (better(f(x), f(k))) k = x; return k; };
    if (bull) {
      e = argBest(loW, hiW, k => b.high[k], (x, y) => x > y);
      if (Math.max(...b.high.slice(e + 1, i)) > b.high[e]) return null;
      s = argBest(e - 15, e - 1, k => b.low[k], (x, y) => x < y);
      pole = b.high[e] - b.low[s];
    } else {
      e = argBest(loW, hiW, k => b.low[k], (x, y) => x < y);
      if (Math.min(...b.low.slice(e + 1, i)) < b.low[e]) return null;
      s = argBest(e - 15, e - 1, k => b.high[k], (x, y) => x > y);
      pole = b.high[s] - b.low[e];
    }
    const ref = a[e];
    if (pole < 4 * ref || pole / Math.max(1, e - s) < 0.6 * ref) return null;
    const cons = []; for (let k = e + 1; k < i; k++) cons.push(k);
    if (cons.length < 4) return null;
    const loC = Math.min(...cons.map(k => b.low[k])), hiC = Math.max(...cons.map(k => b.high[k]));
    if ((bull && b.high[e] - loC > 0.5 * pole) || (!bull && hiC - b.low[e] > 0.5 * pole)) return null;
    const [up] = fitLine(cons.map(k => [k, b.high[k]])), [lo] = fitLine(cons.map(k => [k, b.low[k]]));
    const h0 = at(up, e + 1) - at(lo, e + 1), h1 = at(up, i - 1) - at(lo, i - 1);
    if (h0 <= 0 || h1 <= 0) return null;
    const mid = (slope(up) + slope(lo)) / 2;
    if ((bull && mid > 0.15 * ref) || (!bull && mid < -0.15 * ref)) return null;
    const pennant = h1 / h0 < 0.6;
    const key = (pennant ? 'banderin_' : 'bandera_') + (bull ? 'alcista' : 'bajista');
    const q = 40 + 20 * Math.min(1, pole / (8 * ref)) + 15 * (1 - Math.min(1, (h0 + h1) / 2 / (0.5 * pole))) + (volRec(b, e, i - 1) ? 10 : 0);
    const pts = [[s, bull ? b.low[s] : b.high[s], 'inicio mástil'], [e, bull ? b.high[e] : b.low[e], 'fin mástil']];
    return S({ key, start: s, end: i - 1, known: i - 1, points: pts,
      lines: { 'mástil': L(s, pts[0][1], e, pts[1][1]), superior: up, inferior: lo },
      break_up: bull ? up : null, break_down: bull ? null : lo, stop_up: bull ? loC : null, stop_down: bull ? null : hiC,
      measure: pole, max_wait: 3, void_below: bull ? loC : null, void_above: bull ? null : hiC, quality: clamp(q) });
  }

  // ------------------------------------------------------------------ seguimiento vela a vela
  function track(st, b) {
    const last = b.n - 1, t = { st, status: 'formando', direction: null, breakout: null, breakout_price: null, target: null, stop: null, resolved: null };
    for (let i = st.end + 1; i <= last; i++) {
      if (t.breakout === null) {
        if (st.void_above !== null && b.high[i] > st.void_above) { t.status = 'anulado'; t.resolved = i; return t; }
        if (st.void_below !== null && b.low[i] < st.void_below) { t.status = 'anulado'; t.resolved = i; return t; }
        const up = st.break_up ? at(st.break_up, i) : null, dn = st.break_down ? at(st.break_down, i) : null;
        if (up !== null && b.close[i] > up) {
          Object.assign(t, { direction: 'alcista', breakout: i, breakout_price: b.close[i] });
          t.target = st.target_up_fixed !== null ? st.target_up_fixed : up + st.measure;
          if (t.target <= b.close[i]) t.target = b.close[i] + st.measure;
          t.stop = st.stop_up; t.status = 'confirmado';
        } else if (dn !== null && b.close[i] < dn) {
          Object.assign(t, { direction: 'bajista', breakout: i, breakout_price: b.close[i] });
          t.target = st.target_down_fixed !== null ? st.target_down_fixed : dn - st.measure;
          if (t.target >= b.close[i]) t.target = b.close[i] - st.measure;
          t.stop = st.stop_down; t.status = 'confirmado';
        } else if (i - st.end > st.max_wait) { t.status = 'caducado'; t.resolved = i; return t; }
        continue;
      }
      if (t.direction === 'alcista') {
        if (t.target !== null && b.high[i] >= t.target) { t.status = 'objetivo'; t.resolved = i; return t; }
        if (t.stop !== null && b.close[i] < t.stop) { t.status = 'fallido'; t.resolved = i; return t; }
      } else {
        if (t.target !== null && b.low[i] <= t.target) { t.status = 'objetivo'; t.resolved = i; return t; }
        if (t.stop !== null && b.close[i] > t.stop) { t.status = 'fallido'; t.resolved = i; return t; }
      }
    }
    return t;
  }

  // ------------------------------------------------------------------ búsqueda
  function structuresAt(b, a, p, j, mb, mp) {
    const out = [];
    for (const [fn, mk2] of TOP) {
      const st = fn(b, a, p, j); if (st) out.push(st);
      const ms = fn(mb, a, mp, j); if (ms) out.push(unmirror(ms, mk2));
    }
    for (const m of [5, 6, 7]) { const st = twoLine(b, a, p, j, m); if (st) out.push(st); }
    for (const m of [7, 8, 9]) { const st = diamond(b, a, p, j, m); if (st) out.push(st); }
    return out;
  }
  const RANK = { triple_techo: 3, triple_suelo: 3, hch: 3, hch_invertido: 3, diamante_techo: 3, diamante_suelo: 3 };
  const GROUPS = { doble_techo: 'techo', triple_techo: 'techo', hch: 'techo', doble_suelo: 'suelo', triple_suelo: 'suelo',
    hch_invertido: 'suelo', diamante_techo: 'diamante', diamante_suelo: 'diamante', bandera_alcista: 'bandera+',
    banderin_alcista: 'bandera+', bandera_bajista: 'bandera-', banderin_bajista: 'bandera-' };
  const grp = k => GROUPS[k] || 'lineas';
  const overlap = (x, y) => { const lo = Math.max(x.start, y.start), hi = Math.min(x.end, y.end);
    return hi <= lo ? 0 : (hi - lo) / Math.max(1, Math.min(x.end - x.start, y.end - y.start)); };
  function dedupe(items) {
    items = items.slice().sort((x, y) => (-(RANK[x.st.key] || 1)) - (-(RANK[y.st.key] || 1)) || (-x.st.quality) - (-y.st.quality));
    const kept = [];
    for (const t of items) if (!kept.some(k => grp(k.st.key) === grp(t.st.key) && overlap(k.st, t.st) > 0.5)) kept.push(t);
    return kept;
  }
  function detect(b) {
    const n = b.n; if (n < 60) return [];
    const a = atr(b), mb = mirror(b); let found = [];
    for (const k of SCALES) {
      const p = zigzag(b, k, a), mp = mirrorP(p);
      for (let j = Math.max(0, p.length - RECENT_PIVOTS); j < p.length; j++)
        for (const st of structuresAt(b, a, p, j, mb, mp)) {
          st.scale = k; const t = track(st, b);
          if (t.resolved !== null && t.resolved < n - RECENT_BARS) continue;
          if (t.breakout !== null && t.status === 'confirmado' && t.breakout < n - RECENT_BARS) continue;
          found.push(t);
        }
    }
    const flags = new Map();
    for (let i = Math.max(30, n - RECENT_BARS); i <= n; i++)
      for (const bull of [true, false]) {
        const st = flagAt(b, a, i, bull); if (!st) continue;
        const id = bull + '|' + st.points[1][0], t = track(st, b), prev = flags.get(id);
        if (!prev || !['confirmado', 'objetivo'].includes(prev.status)) flags.set(id, t);
      }
    found.push(...flags.values());
    found = found.filter(t => !['anulado', 'caducado'].includes(t.status) || (t.resolved || 0) >= n - 12);
    found = found.filter(t => !(t.st.key.startsWith('bander') && ['anulado', 'caducado'].includes(t.status)));
    return dedupe(found);
  }

  // ------------------------------------------------------------------ tendencia (trend.py)
  function readTrend(b) {
    const n = b.n;
    if (n < 60) return { direction: 'sin datos', score: 0, strength: '—', parts: [], text: 'Pocas velas para leer la tendencia.' };
    const c = b.close, a = atr(b), e20 = ema(c, 20), e50 = ema(c, 50), e200 = n >= 220 ? ema(c, 200) : null;
    const ad = adx(b)[n - 1], parts = [], add = (name, points, text) => parts.push({ name, points, text });
    const last = c[n - 1];
    const piv = zigzag(b, 3.0, a).filter(p => p.confirmed !== null);
    const hs = piv.filter(p => p.kind === 'H').map(p => p.price).slice(-2), ls = piv.filter(p => p.kind === 'L').map(p => p.price).slice(-2);
    if (hs.length === 2 && ls.length === 2) {
      const hh = hs[1] > hs[0], hl = ls[1] > ls[0];
      if (hh && hl) add('Estructura', 35, 'Máximos y mínimos crecientes');
      else if (!hh && !hl) add('Estructura', -35, 'Máximos y mínimos decrecientes');
      else if (hl && !hh) add('Estructura', 0, 'Mínimos más altos pero máximos más bajos (se estrecha)');
      else add('Estructura', 0, 'Máximos más altos pero mínimos más bajos (se abre)');
      if (last < ls[1] && hh && hl) Object.assign(parts[parts.length - 1], { points: 0, text: 'Máximos y mínimos crecientes, pero ha perdido el último mínimo' });
      if (last > hs[1] && !hh && !hl) Object.assign(parts[parts.length - 1], { points: 0, text: 'Máximos y mínimos decrecientes, pero ha superado el último máximo' });
    } else add('Estructura', 0, 'Pocos giros claros');
    if (e200) {
      add('Precio vs EMA 200', last > e200[n - 1] ? 20 : -20, `Precio ${last > e200[n - 1] ? 'por encima' : 'por debajo'} de la EMA 200`);
      add('EMA 50 vs EMA 200', e50[n - 1] > e200[n - 1] ? 15 : -15, `EMA 50 ${e50[n - 1] > e200[n - 1] ? 'por encima' : 'por debajo'} de la EMA 200`);
    }
    const sl = (e50[n - 1] - e50[n - 11]) / (10 * a[n - 1]);
    if (Math.abs(sl) < 0.03) add('Pendiente EMA 50', 0, 'EMA 50 plana');
    else add('Pendiente EMA 50', sl > 0 ? 20 : -20, `EMA 50 ${sl > 0 ? 'subiendo' : 'bajando'}`);
    add('Precio vs EMA 20', last > e20[n - 1] ? 10 : -10, `Precio ${last > e20[n - 1] ? 'por encima' : 'por debajo'} de la EMA 20 (corto plazo)`);
    const score = Math.round(parts.reduce((s, p) => s + p.points, 0));
    const direction = score >= 35 ? 'alcista' : score <= -35 ? 'bajista' : 'lateral';
    const strength = ad >= 30 ? 'fuerte' : ad >= 20 ? 'moderada' : 'débil';
    const text = direction === 'lateral'
      ? `Sin tendencia clara (puntuación ${score}). ADX ${Math.round(ad)}: ${ad < 20 ? 'el mercado se mueve en rango' : 'hay movimiento, pero sin dirección definida'}.`
      : `Tendencia ${direction} ${strength} (puntuación ${score}, ADX ${Math.round(ad)}).`;
    return { direction, score, strength, adx: Math.round(ad * 10) / 10, parts, text };
  }

  // ------------------------------------------------------------------ salida
  function describe(t, b) {
    const st = t.st, [name, bias] = CAT[st.key], n = b.n;
    const until = t.breakout !== null ? t.breakout : (t.resolved !== null ? t.resolved : n);
    const lines = [];
    for (const k in st.lines) {
      const l = st.lines[k];
      const end = st.key.startsWith('diamante') ? (k.includes('izq') ? Math.trunc(l.i2) : Math.max(Math.trunc(l.i2), until))
        : (k === 'mástil' ? Math.trunc(l.i2) : Math.max(Math.trunc(l.i2), until));
      const i1 = Math.trunc(l.i1);
      lines.push({ role: k, i1, p1: at(l, i1), i2: end, p2: at(l, end) });  // índices de vela (pueden pasar de la última)
    }
    const pend = () => { const i = n;
      if (bias === 'alcista' && st.break_up) return st.target_up_fixed !== null ? st.target_up_fixed : at(st.break_up, i) + st.measure;
      if (bias === 'bajista' && st.break_down) return st.target_down_fixed !== null ? st.target_down_fixed : at(st.break_down, i) - st.measure;
      return null; };
    const since = n - 1 - (t.resolved !== null ? t.resolved : t.breakout !== null ? t.breakout : st.end);
    return { key: st.key, name, book_bias: bias, status: t.status, status_label: STATUS[t.status],
      direction: t.direction || bias, broken: t.direction, start: st.start, end: st.end, breakout: t.breakout,
      breakout_price: t.breakout_price, target: t.target !== null ? t.target : pend(), stop: t.stop,
      quality: Math.round(st.quality), scale: st.scale, bars_since: since, lines,
      rompe_arriba: st.break_up ? at(st.break_up, n) : null, rompe_abajo: st.break_down ? at(st.break_down, n) : null,
      void_above: st.void_above, void_below: st.void_below };
  }
  function summary(trend, items) {
    const live = items.filter(x => x.status === 'formando' || x.status === 'confirmado');
    const ups = live.filter(x => x.direction === 'alcista'), downs = live.filter(x => x.direction === 'bajista');
    const td = trend.direction; let lean;
    if (!live.length) lean = td === 'alcista' || td === 'bajista' ? td : 'lateral';
    else {
      const w = x => x.status === 'confirmado' ? 1 : 0.4;
      const sc = (trend.score || 0) / 100 + ups.reduce((s, x) => s + w(x), 0) - downs.reduce((s, x) => s + w(x), 0);
      lean = sc > 0.5 ? 'alcista' : sc < -0.5 ? 'bajista' : 'mixta';
    }
    const against = td === 'alcista' ? downs : td === 'bajista' ? ups : [];
    return { lean, aviso: against.some(x => x.status === 'confirmado') ? 'Hay una figura rota en contra de la tendencia.' : '' };
  }
  function analizar(velas) {
    const b = mk(velas), items = detect(b).map(t => describe(t, b));
    items.sort((x, y) => ORDER[x.status] - ORDER[y.status] || x.bars_since - y.bars_since || y.quality - x.quality);
    const trend = readTrend(b);
    return { trend, patterns: items, summary: summary(trend, items), bars: b.n };
  }
  global.AtlasPatrones = { analizar };
})(typeof window !== 'undefined' ? window : globalThis);
