/* Atlas 2.10.0 · Motor de «Análogos» en JavaScript: el MISMO cálculo que apps/features/analogos.py (lo comprueba
 * tests/unit/test_analogos_280.py con node). Lo usan la pestaña del PC (analogos.js) y la página del móvil
 * (atlas-movil, que no tiene motor Python y calcula todo en el propio teléfono).
 *
 * - buscar / alAzar / banda / congelar / seguimiento: copia exacta de las funciones de Python.
 * - escenarios(p): los 3 tramos reales que se dibujan: el que acabó más arriba a 30 días (Alcista), el central y el
 *   que acabó más abajo (Bajista).
 * - comparar(p, dias): para cada escenario, parecido de su pasado (%), error medio frente al precio real desde el día
 *   congelado (puntos de base 100 = % del precio de ese día) y % de días en que acertó la dirección (el real y el
 *   escenario, los dos por encima o los dos por debajo del día congelado). «Va más cerca» = menor error medio.
 *   Con menos de 10 días cerrados: «Aún no es concluyente».
 * Solo contexto: no predice la dirección (ensayo 110). Sin avisos ni señales.
 */
(function (raiz) {
  'use strict';
  const L = 30, K = 10, H = 30, MIN_DIAS = 10;

  function forma(c) {
    const lg = c.map(Math.log), m = lg.reduce((a, b) => a + b, 0) / lg.length;
    const s = Math.sqrt(lg.reduce((a, x) => a + (x - m) ** 2, 0) / lg.length);
    return s > 0 ? lg.map(x => (x - m) / s) : lg.map(() => 0);
  }
  const corr = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0) / a.length;
  const r6 = x => Math.round(x * 1e6) / 1e6, r4 = x => Math.round(x * 1e4) / 1e4, r1 = x => Math.round(x * 10) / 10;

  function elegir(orden, k, l) {
    const sel = [];
    for (const e of orden) {
      if (sel.every(s => Math.abs(e - s) >= l)) { sel.push(e); if (sel.length === k) break; }
    }
    return sel;
  }

  function tramo(c, f, e, fRef) {
    const base = c[e], camino = [];
    for (let d = -L + 1; d <= H; d++) camino.push(r6(c[e + d] / base - 1));
    return { desde: f[e - L + 1], hasta: f[e], parecido: r4(corr(forma(c.slice(e - L + 1, e + 1)), fRef)),
      precio_fin: c[e], camino };
  }

  function buscar(c, f, q) {
    q = q === undefined ? c.length - 1 : q;
    if (q < L - 1) throw new Error('faltan cierres para la forma');
    const fRef = forma(c.slice(q - L + 1, q + 1)), cand = [];
    for (let e = L - 1; e <= q - H; e++) cand.push(e);
    if (!cand.length) throw new Error('no hay historia suficiente');
    const co = {};
    cand.forEach(e => { co[e] = corr(forma(c.slice(e - L + 1, e + 1)), fRef); });
    cand.sort((a, b) => (co[b] - co[a]) || (a - b));
    return elegir(cand, K, L).map(e => tramo(c, f, e, fRef));
  }

  // Generador con semilla (Mulberry32). El azar del móvil NO es el mismo sorteo que el de Python (random.Random):
  // es la misma regla con otra secuencia; por eso los tests comparan buscar/banda/seguimiento, no alAzar.
  function rng(semilla) {
    let a = semilla >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function alAzar(c, f, q, semilla) {
    q = q === undefined ? c.length - 1 : q;
    const fRef = forma(c.slice(q - L + 1, q + 1)), r = rng(semilla || 110), sel = [];
    for (let i = 0; i < 5000 && sel.length < K; i++) {
      const e = L - 1 + Math.floor(r() * (q - H - (L - 1) + 1));
      if (sel.every(s => Math.abs(e - s) >= L)) sel.push(e);
    }
    return sel.map(e => tramo(c, f, e, fRef));
  }

  function cuantil(v, p) {
    const s = [...v].sort((a, b) => a - b), i = (s.length - 1) * p, a = Math.floor(i), b = Math.min(a + 1, s.length - 1);
    return s[a] + (s[b] - s[a]) * (i - a);
  }
  function banda(tramos) {
    const out = { mediana: [], p10: [], p90: [] };
    for (let d = 0; d <= H; d++) {
      const v = tramos.map(t => t.camino[L - 1 + d]);
      out.mediana.push(r6(cuantil(v, 0.5))); out.p10.push(r6(cuantil(v, 0.1))); out.p90.push(r6(cuantil(v, 0.9)));
    }
    return out;
  }

  function congelar(c, f, moneda) {
    const q = c.length - 1, tr = buscar(c, f, q), az = alAzar(c, f, q, Number(f[q].replace(/-/g, '')));
    const media = ts => r1(100 * ts.reduce((s, t) => s + t.parecido, 0) / ts.length);
    return { id: (moneda || 'BTC') + '-' + f[q], moneda: moneda || 'BTC', ancla: f[q], precio_ancla: c[q],
      previos: c.slice(q - L + 1, q + 1).map(x => r6(x / c[q] - 1)), parecido_pct: media(tr), tramos: tr, banda: banda(tr),
      azar: { parecido_pct: media(az), tramos: az.map(t => ({ desde: t.desde, hasta: t.hasta, parecido: t.parecido })), banda: banda(az) } };
  }

  function medir(reales, b) {
    let ok = 0, n = 0, dentro = 0;
    reales.forEach((r, i) => {
      const d = i + 1, m = b.mediana[d];
      if (m !== 0 && r !== 0) { n++; ok += (r > 0) === (m > 0); }
      dentro += b.p10[d] <= r && r <= b.p90[d];
    });
    return { direccion_pct: n ? r1(100 * ok / n) : null, dias_direccion: n,
      dentro_pct: reales.length ? r1(100 * dentro / reales.length) : null };
  }

  // posteriores = [[fecha, cierre], …] de las velas diarias CERRADAS después del ancla, en orden
  function seguimiento(p, posteriores) {
    const pas = posteriores.slice(0, H), reales = pas.map(([, c]) => r6(c / p.precio_ancla - 1));
    const dias = pas.map(([f], i) => ({ dia: i + 1, fecha: f, real: reales[i], mediana: p.banda.mediana[i + 1],
      p10: p.banda.p10[i + 1], p90: p.banda.p90[i + 1], dentro: p.banda.p10[i + 1] <= reales[i] && reales[i] <= p.banda.p90[i + 1] }));
    return { dias_pasados: pas.length, dias_total: H, terminada: pas.length >= H, dias,
      analogos: Object.assign({ parecido_pct: p.parecido_pct }, medir(reales, p.banda)),
      azar: Object.assign({ parecido_pct: p.azar.parecido_pct, direccion_esperada_pct: 50 }, medir(reales, p.azar.banda)) };
  }

  function escenarios(p) {
    const ord = [...p.tramos].sort((a, b) => b.camino[L - 1 + H] - a.camino[L - 1 + H]);
    return [{ t: ord[0], color: '#1fc48d', nombre: 'Alcista' }, { t: ord[Math.floor(ord.length / 2)], color: '#3d9bff', nombre: 'Central' },
      { t: ord[ord.length - 1], color: '#f0566a', nombre: 'Bajista' }];
  }

  // dias = seguimiento(...).dias. Error y dirección en base 100 (100 = cierre del día congelado).
  function comparar(p, dias) {
    const esc = escenarios(p).map(e => {
      if (!dias.length) return Object.assign({}, e, { parecido_pct: r1(100 * e.t.parecido), error_pct: null, direccion_pct: null });
      let err = 0, ok = 0;
      dias.forEach(x => { const v = e.t.camino[L - 1 + x.dia]; err += Math.abs(x.real - v); ok += (x.real > 0) === (v > 0); });
      return Object.assign({}, e, { parecido_pct: r1(100 * e.t.parecido), error_pct: Math.round(1e4 * err / dias.length) / 100,
        direccion_pct: r1(100 * ok / dias.length) });
    });
    const cerca = dias.length ? esc.reduce((a, b) => (b.error_pct < a.error_pct ? b : a)) : null;
    return { escenarios: esc, cerca, dias: dias.length, concluyente: dias.length >= MIN_DIAS,
      nota: dias.length >= MIN_DIAS ? '' : 'Aún no es concluyente' };
  }

  // 2.10.0: el pasado de un tramo hasta n días antes de su final, relativo a su cierre final (para dibujar «lo de atrás»)
  function antes(c, f, hasta, n) {
    const e = f.indexOf(hasta); if (e < 0) return [];
    const out = []; for (let i = Math.max(0, e - (n || 365) + 1); i <= e; i++) out.push(r6(c[i] / c[e] - 1));
    return out;
  }

  const api = { L, K, H, MIN_DIAS, antes, forma, buscar, alAzar, cuantil, banda, congelar, seguimiento, escenarios, comparar };
  if (typeof module === 'object' && module.exports) module.exports = api; else raiz.AtlasAnalogosMotor = api;
})(typeof window !== 'undefined' ? window : globalThis);
