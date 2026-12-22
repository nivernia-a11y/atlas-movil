/* Atlas 1.38.0 · DECISIÓN: tres reglas claras, el MISMO fichero en el PC y en el móvil (cópialo entero si lo cambias).
   1) semaforo(): cierre diario de BTC sobre su media de 200 días → verde; por debajo → rojo.
   2) decidir(): «NO OPERAR» si la lectura es neutral, si el plan no acertó antes más que el azar o si salta el freno.
   3) freno(): pérdida del día (2 %) y de la semana (5 %) en hora de España, como apps/risk/freno.py.
   Solo cuentas: no pide datos, no guarda nada y no toca el motor ni el registro del Sentimiento. */
(function (global) {
  "use strict";
  const DIA = 86400000;
  const f = (x, d) => Number(x).toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });

  /* velas: diarias CERRADAS de BTC, de la más antigua a la más reciente ({time en segundos, close}) */
  function semaforo(velas, ahora) {
    const v = velas || [], n = v.length;
    if (n < 200) return { estado: "sin_datos", motivo: "Faltan velas diarias de BTC." };
    const u = v[n - 1];
    if ((ahora || Date.now()) - u.time * 1000 > 3 * DIA) return { estado: "sin_datos", motivo: "La última vela diaria de BTC es antigua." };
    const media = k => { let s = 0; for (let i = k - 199; i <= k; i++) s += v[i].close; return s / 200; };
    const sma = media(n - 1), verde = u.close > sma;
    let desde = n - 1;  // primer cierre seguido con el mismo color (hasta donde llegan las velas)
    while (desde - 1 >= 199 && (v[desde - 1].close > media(desde - 1)) === verde) desde--;
    return { estado: verde ? "verde" : "rojo", cierre: u.close, media: sma, dist: 100 * (u.close / sma - 1), dia: u.time * 1000,
      dias: n - desde, dias_minimo: desde === 199 };
  }

  /* x: {zona, prob: probabilidad del motor, parar: motivos del freno} → {operar, motivo} */
  function decidir(x) {
    const no = motivo => ({ operar: false, motivo });
    if (x.parar && x.parar.length) return no(x.parar[0]);
    if (!x.zona) return no("Lectura neutral: no hay dirección clara.");
    const p = x.prob;
    if (!p || p.veredicto === "pocos") return no(`Solo ${p ? p.zona.n : 0} casos parecidos: no se puede saber si hay ventaja.`);
    const cifras = `acertó ${f(p.zona.acierto_pct, 0)} de cada 100; al azar, ${f(p.azar.acierto_pct, 0)}`;
    if (p.veredicto !== "mejor") return no(`Este plan antes ${cifras}. Sin ventaja.`);
    if (!(p.zona.r_medio_neto > 0)) return no(`Este plan antes ${cifras}, pero de media perdió dinero.`);
    return { operar: true, motivo: `Este plan antes ${cifras}.` };
  }

  /* Día de España como número de días (para comparar días y semanas sin líos de cambio de hora) */
  const FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" });
  const diaMadrid = ms => { const [a, m, d] = FMT.format(new Date(ms)).split("-").map(Number); return Date.UTC(a, m - 1, d) / DIA; };

  /* filas: [{t: ms, importe: $ (negativo si pierdes)}]; aj: {capital, tope_dia_pct, tope_semana_pct} */
  function freno(filas, aj, ahora) {
    const hoy = diaMadrid(ahora || Date.now()), lunes = hoy - (hoy + 3) % 7;  // el día 0 (1-1-1970) fue jueves
    const td = aj.tope_dia_pct || 2, ts = aj.tope_semana_pct || 5;
    let dia = 0, sem = 0;
    (filas || []).forEach(r => { const k = diaMadrid(r.t); if (k === hoy) dia += r.importe; if (k >= lunes) sem += r.importe; });
    const pd = 100 * dia / aj.capital, ps = 100 * sem / aj.capital, motivos = [];
    if (ps <= -ts + 1e-9) motivos.push(`Has perdido el ${f(-ps, 1)} % esta semana (tope ${f(ts, 0)} %). No operes hasta el lunes.`);
    if (pd <= -td + 1e-9) motivos.push(`Has perdido el ${f(-pd, 1)} % hoy (tope ${f(td, 0)} %). Hoy no operes más.`);
    return { dia, semana: sem, dia_pct: pd, semana_pct: ps, tope_dia_pct: td, tope_semana_pct: ts, parar: motivos.length > 0, motivos };
  }
  /* 1.38.0 · Número escrito a mano: «10.000», «10000», «10.000,00» y «10 000» son diez mil; «0,85» y «0.85», 0,85.
     Con `ref` (el precio de ahora) «1.234» se lee como 1,234 o 1.234, lo que quede más cerca. */
  function numero(texto, ref) {
    const t = String(texto === null || texto === undefined ? "" : texto).trim().replace(/[\s$€%]/g, "");
    if (!t) return NaN;
    if (t.includes(",") && t.lastIndexOf(".") > t.indexOf(",")) return Number(t.replace(/,/g, ""));  // 10,000.50 (inglés)
    if (t.includes(",")) return Number(t.replace(/\./g, "").replace(",", "."));
    if (!/^[+-]?[1-9]\d{0,2}(\.\d{3})+$/.test(t)) return Number(t);
    const miles = Number(t.replace(/\./g, "")), decimal = Number(t);
    if (!(ref > 0) || !isFinite(decimal)) return miles;
    return Math.abs(Math.log(Math.abs(miles) / ref)) <= Math.abs(Math.log(Math.abs(decimal) / ref)) ? miles : decimal;
  }

  /* 1.38.0 · Coste del plan: los ajustes guardados antes llevaban 0 de fábrica. Una sola vez pasan al coste de Atlas
     (0,30 % por lado) hasta que lo midas; después se respeta lo que pongas, también 0. */
  function costeAlDia(guardado, base) {
    if (!guardado || guardado.coste_revisado) return guardado;
    return Object.assign({}, guardado, { coste_revisado: 1 }, Number(guardado.diferencial_pct) > 0 ? {} : { diferencial_pct: base });
  }

  const API = { semaforo, decidir, freno, numero, costeAlDia };
  global.AtlasDecision = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof window !== "undefined" ? window : globalThis);
