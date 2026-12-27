/* Atlas móvil · «Análogos» de BTC diario (misma vista que la pestaña del PC, Atlas 2.10.0).
 *
 * Todo se calcula en el propio móvil con analogos-motor.js, copia EXACTA del motor del PC (que a su vez es igual al de
 * Python; lo comprueba un test del repositorio atlas-quant):
 * - velas diarias CERRADAS de BTC de Binance spot desde 2017 (copia en este móvil; solo se piden los días que faltan);
 * - los 10 tramos del pasado cuyos 30 días más se parecen a los 30 últimos y, de ellos, 3 escenarios reales
 *   (Alcista, Central, Bajista);
 * - la proyección se CONGELA el día en que se crea y se guarda en este móvil (independiente de la del PC); a los 30
 *   días se termina sola y se congela otra; «Nueva proyección hoy» la sustituye;
 * - base 100 (100 = cierre del día congelado), pasado de cada escenario sobre el pasado real (30 días, 6 meses, 1 año),
 *   línea vertical del día congelado, «Va más cerca», parecido, error medio y % de dirección por escenario,
 *   «Aún no es concluyente» con menos de 10 días cerrados, tocar un escenario para verlo solo.
 * Solo contexto: «No predice la dirección» (ensayo 110). Sin avisos ni señales.
 *
 * Uso: AtlasAnalogosMovil.iniciar({ pedir })  pedir(ruta) = el de la página (espejo de Binance con respaldo).
 */
(function (global) {
  'use strict';
  const DIA = 86400, DIA_MS = 864e5, INICIO = Date.UTC(2017, 7, 17);  // primera vela diaria de BTCUSDT
  const K_VELAS = 'atlasAnalogosVelas', K_PROY = 'atlasAnalogosMovil', K_ATRAS = 'atlasAnalogosAtras';
  const ATRAS = [['30 días', 30], ['6 meses', 182], ['1 año', 365]];
  const M = () => global.AtlasAnalogosMotor;
  let o = null, chart = null, solo = null, datos = null, pintaLienzo = () => {};
  const $ = id => document.getElementById(id);
  const n = (v, d = 1) => (v === null || v === undefined || !isFinite(v)) ? '—' :
    Number(v).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
  const pct = (v, d = 1) => (v === null || v === undefined || !isFinite(v)) ? '—' : (v > 0 ? '+' : '') + n(100 * v, d) + ' %';
  const col = v => (v === null || v === undefined || !isFinite(v)) ? '' : (v >= 0 ? 'color:#1fd18a' : 'color:#ff4d6a');
  const ts = iso => Math.floor(Date.parse(iso + 'T00:00:00Z') / 1000);
  const fecha = iso => iso ? iso.split('-').reverse().join('-') : '—';
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  const leer = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
  const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  /* ---------- datos ---------- */
  // Velas diarias cerradas de BTC. Se guarda copia y solo se piden los días nuevos (1.000 por petición).
  async function velas() {
    const copia = leer(K_VELAS, { f: [], c: [] });
    let f = copia.f || [], c = copia.c || [];
    let desde = f.length ? Date.parse(f[f.length - 1] + 'T00:00:00Z') + DIA_MS : INICIO;
    const ahora = Date.now();
    try {
      while (desde + DIA_MS <= ahora) {  // queda al menos una vela diaria que ya cerró
        const k = await o.pedir(`/api/v3/klines?symbol=BTCUSDT&interval=1d&startTime=${desde}&limit=1000`);
        const cerradas = k.filter(x => +x[6] < ahora);  // solo velas CERRADAS
        if (!cerradas.length) break;
        cerradas.forEach(x => { f.push(iso(+x[0])); c.push(+x[4]); });
        desde = +cerradas[cerradas.length - 1][0] + DIA_MS;
        if (k.length < 1000) break;
      }
    } catch (e) {
      if (!f.length) throw new Error('no se pudo leer Binance');  // sin red: se sigue con la copia
    }
    guardar(K_VELAS, { f, c });
    return { f, c };
  }

  function resumen(p, s, estado) {
    return { id: p.id, ancla: p.ancla, precio_ancla: p.precio_ancla, estado, dias_pasados: s.dias_pasados,
      analogos: s.analogos, azar: s.azar };
  }

  // Igual que estado_analogos del PC: proyección en curso (congela una si hace falta), seguimiento e historial.
  function estado(v, nueva) {
    const m = M(), d = leer(K_PROY, { activa: null, historial: [] }), post = p => v.f.map((x, i) => [x, v.c[i]]).filter(([x]) => x > p.ancla);
    d.historial = d.historial || [];
    let act = d.activa;
    if (act) {
      const s = m.seguimiento(act, post(act));
      if (s.terminada || (nueva && act.ancla !== v.f[v.f.length - 1])) {
        d.historial.unshift(resumen(act, s, s.terminada ? 'terminada' : 'sustituida'));
        d.historial = d.historial.slice(0, 50); act = null;
      }
    }
    if (!act) act = m.congelar(v.c, v.f, 'BTC');
    d.activa = act; guardar(K_PROY, d);
    act.tramos.forEach(t => { t.antes = m.antes(v.c, v.f, t.hasta, 365); });  // no se guarda: se calcula al abrir
    const desde = Math.max(0, v.f.length - 405);
    return { hasta: v.f[v.f.length - 1], proyeccion: act, seguimiento: m.seguimiento(act, post(act)),
      velas: v.f.slice(desde).map((x, i) => ({ fecha: x, cierre: v.c[desde + i] })), historial: d.historial };
  }

  /* ---------- vista ---------- */
  function css() {
    const st = document.createElement('style');
    st.textContent = `
      #anM{position:fixed;inset:0;z-index:120;display:none;flex-direction:column;background:#05080d;color:#d9e6f2;overflow:auto;-webkit-overflow-scrolling:touch}
      #anM.on{display:flex}
      #anM .anCab{display:flex;align-items:center;gap:8px;padding:10px 12px 4px;flex-wrap:wrap}
      #anM .anCab h2{margin:0;font-size:17px;color:#22e6d8;flex:1 1 auto}
      #anM .anEtq{background:#e8c46a;color:#111;font-size:11px;font-weight:700;padding:2px 7px;border-radius:4px}
      #anM .anFila{display:flex;gap:6px;flex-wrap:wrap;padding:4px 12px;align-items:center;font-size:12px;color:#7d8fa3}
      #anM .anFila button{background:#0d141d;color:#d9e6f2;border:1px solid #1d2b3a;border-radius:14px;padding:5px 11px;font-size:13px}
      #anM .anFila button.on{border-color:currentColor;font-weight:700}
      #anM .anG{position:relative;height:52dvh;min-height:280px;margin:4px 8px;border:1px solid #13202e;border-radius:8px;overflow:hidden;flex:0 0 auto}
      #anM canvas.anL{position:absolute;left:0;top:0;pointer-events:none;z-index:3}
      #anM .anCaja{background:#0b111a;border:1px solid #13202e;border-radius:8px;padding:8px 10px;margin:6px 8px}
      #anM .anCaja h4{margin:0 0 6px;font-size:11px;color:#7d8fa3;text-transform:uppercase;letter-spacing:.04em}
      #anM table{width:100%;border-collapse:collapse;font-size:12px}
      #anM td,#anM th{padding:4px 4px;border-bottom:1px solid #13202e;text-align:right;white-space:nowrap}
      #anM td:first-child,#anM th:first-child{text-align:left}
      #anM th{color:#7d8fa3;font-weight:500}
      #anM .anAun{display:inline-block;border:1px solid #e8c46a;color:#e8c46a;font-weight:700;border-radius:4px;padding:1px 7px;font-size:12px}
      #anM .anNota{color:#7d8fa3;font-size:11px;line-height:1.4}
      #anM .anCerrar{background:#0d141d;color:#d9e6f2;border:1px solid #1d2b3a;border-radius:14px;padding:5px 12px;font-size:14px}`;
    document.head.appendChild(st);
  }

  function esqueleto() {
    const d = document.createElement('div'); d.id = 'anM'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
    d.innerHTML = `<div class="anCab"><h2>Análogos · BTC diario</h2><span class="anEtq">No predice la dirección</span>
        <button class="anCerrar" id="anMCerrar">✕ Cerrar</button></div>
      <div class="anFila anNota" id="anMHasta">Cargando velas diarias de Binance…</div>
      <div class="anFila" id="anMVer"></div><div class="anFila" id="anMAtras"></div>
      <div class="anG" id="anMG"></div>
      <div class="anFila anNota">Base 100 = cierre del día congelado. Naranja = precio real. A la izquierda de la línea, el pasado de
        cada escenario sobre el pasado real; a la derecha, lo que hizo después. Sombreado = donde cayeron 8 de cada 10 tramos.</div>
      <div id="anMPanel"></div>`;
    document.body.appendChild(d);
    $('anMCerrar').onclick = () => { if (history.state && history.state.an) history.back(); else abrir(false); };
  }

  function linea(opts, pts) {
    const LW = global.LightweightCharts;
    const s = chart.addSeries(LW.LineSeries, Object.assign({ priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, opts));
    s.setData(pts); return s;
  }

  function dibujar(d) {
    const LW = global.LightweightCharts, box = $('anMG');
    if (chart) { try { chart.remove(); } catch (e) {} }
    chart = LW.createChart(box, { autoSize: true,
      layout: { background: { type: 'solid', color: '#05080d' }, textColor: '#7d8fa3', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: '#0e1823' }, horzLines: { color: '#0e1823' } },
      rightPriceScale: { borderColor: '#13202e' }, timeScale: { borderColor: '#13202e', rightOffset: 1 },
      localization: { priceFormatter: x => x.toLocaleString('es-ES', { maximumFractionDigits: 1 }) }, crosshair: { mode: 0 } });
    const atras = Number(leer(K_ATRAS, 365)), p = d.proyeccion, t0 = ts(p.ancla), b100 = r => 100 * (1 + r);
    const desde = t0 - (atras - 1) * DIA;
    const curva = k => p.banda[k].map((r, i) => ({ time: t0 + i * DIA, value: b100(r) }));
    const camino = t => { const pre = (t.antes && t.antes.length ? t.antes : t.camino.slice(0, 30)).slice(-atras);
      return { pre: pre.map((r, i) => ({ time: t0 - (pre.length - 1 - i) * DIA, value: b100(r) })),
        post: t.camino.slice(29).map((r, i) => ({ time: t0 + i * DIA, value: b100(r) })) }; };
    if (!solo) linea({ color: 'rgba(61,155,255,0.8)', lineWidth: 1, lineStyle: 1 }, curva('mediana'));
    const cmp = M().comparar(p, d.seguimiento.dias);
    cmp.escenarios.forEach(e => {
      if (solo && solo !== e.nombre) return;
      const c = camino(e.t), gana = cmp.cerca && cmp.cerca.nombre === e.nombre;
      linea({ color: e.color + (solo ? 'cc' : '80'), lineWidth: 1 }, c.pre);
      linea({ color: e.color, lineWidth: gana ? 4 : 2, lastValueVisible: true, title: (gana ? '★ ' : '') + e.nombre }, c.post);
    });
    const real = d.velas.filter(v => ts(v.fecha) >= desde).map(v => ({ time: ts(v.fecha), value: 100 * v.cierre / p.precio_ancla }));
    const sr = linea({ color: '#ffb547', lineWidth: 2, lastValueVisible: true }, real);
    sr.createPriceLine({ price: 100, color: 'rgba(255,181,71,0.35)', lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
    chart.timeScale().setVisibleRange({ from: desde, to: t0 + 31 * DIA });
    // Lienzo: rango 10-90 % sombreado y línea vertical del día congelado (sigue al zoom y al arrastre)
    let cv = box.querySelector('canvas.anL');
    if (!cv) { cv = document.createElement('canvas'); cv.className = 'anL'; box.appendChild(cv); }
    const alto = solo ? [] : curva('p90'), bajo = solo ? [] : curva('p10');
    pintaLienzo = () => {
      if (!chart) return;
      const r = global.devicePixelRatio || 1, w = box.clientWidth, h = box.clientHeight;
      cv.width = w * r; cv.height = h * r; cv.style.width = w + 'px'; cv.style.height = h + 'px';
      const g = cv.getContext('2d'), tsc = chart.timeScale(); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
      const pts = [...alto, ...[...bajo].reverse()].map(q => [tsc.timeToCoordinate(q.time), sr.priceToCoordinate(q.value)]);
      if (pts.length && !pts.some(([a, b]) => a === null || b === null)) {
        g.beginPath(); pts.forEach(([a, b], i) => i ? g.lineTo(a, b) : g.moveTo(a, b)); g.closePath();
        g.fillStyle = 'rgba(61,155,255,0.12)'; g.fill();
      }
      const X = tsc.timeToCoordinate(t0);
      if (X !== null) {
        g.strokeStyle = 'rgba(255,181,71,0.9)'; g.setLineDash([5, 4]); g.lineWidth = 1;
        g.beginPath(); g.moveTo(X, 0); g.lineTo(X, h); g.stroke(); g.setLineDash([]);
        g.fillStyle = '#ffb547'; g.font = '11px system-ui, sans-serif'; g.fillText('Congelado ' + fecha(p.ancla), Math.min(X + 4, w - 130), 13);
      }
    };
    chart.timeScale().subscribeVisibleTimeRangeChange(() => requestAnimationFrame(pintaLienzo));
    setTimeout(pintaLienzo, 80);
  }

  function botones(d) {
    const esc = M().escenarios(d.proyeccion), atras = Number(leer(K_ATRAS, 365));
    $('anMVer').innerHTML = `Ver: <button data-solo="" class="${solo ? '' : 'on'}">Los tres</button>` +
      esc.map(e => `<button data-solo="${e.nombre}" style="color:${e.color}" class="${solo === e.nombre ? 'on' : ''}">${e.nombre}</button>`).join('');
    $('anMAtras').innerHTML = 'Mirar atrás: ' + ATRAS.map(([t, v]) => `<button data-atras="${v}" class="${v === atras ? 'on' : ''}">${t}</button>`).join('');
    $('anMVer').querySelectorAll('button').forEach(b => { b.onclick = () => { solo = b.dataset.solo || null; pintar(datos); }; });
    $('anMAtras').querySelectorAll('button').forEach(b => { b.onclick = () => { guardar(K_ATRAS, Number(b.dataset.atras)); pintar(datos); }; });
  }

  function panel(d) {
    const p = d.proyeccion, s = d.seguimiento, cmp = M().comparar(p, s.dias), a = s.analogos, z = s.azar;
    const ult = s.dias.length ? s.dias[s.dias.length - 1] : null;
    const cab = !cmp.cerca
      ? `<span class="anAun">Aún no es concluyente</span> <span class="anNota">todavía no ha cerrado ninguna vela desde el día congelado</span>`
      : `<div>Va más cerca: <b style="color:${cmp.cerca.color};font-size:16px">★ ${cmp.cerca.nombre}</b> · error medio ${n(cmp.cerca.error_pct, 2)} %</div>
         <div class="anNota">${fecha(cmp.cerca.t.desde)} → ${fecha(cmp.cerca.t.hasta)}</div>
         ${cmp.concluyente ? '' : `<div style="margin-top:4px"><span class="anAun">Aún no es concluyente</span>
           <span class="anNota">${cmp.dias} de 10 días cerrados como mínimo</span></div>`}`;
    const hist = d.historial.slice(0, 6).map(h => `<tr><td>${fecha(h.ancla)}</td><td>${h.dias_pasados}/30</td>
      <td>${n(h.analogos.direccion_pct)} %</td><td>${n(h.azar.direccion_pct)} %</td><td>${h.estado}</td></tr>`).join('');
    $('anMPanel').innerHTML = `
      <div class="anCaja"><h4>Cuál va más cerca · ${cmp.dias} ${cmp.dias === 1 ? 'día cerrado' : 'días cerrados'}</h4>${cab}
        <table style="margin-top:6px"><tr><th>Escenario</th><th>Parecido</th><th>Error medio</th><th>Dirección</th></tr>
        ${cmp.escenarios.map(e => `<tr data-solo="${e.nombre}"><td style="color:${e.color}"><b>${cmp.cerca && cmp.cerca.nombre === e.nombre ? '★ ' : ''}${e.nombre}</b>
          <div class="anNota">${fecha(e.t.desde)} → ${fecha(e.t.hasta)}</div></td><td>${n(e.parecido_pct)} %</td>
          <td>${e.error_pct === null ? '—' : n(e.error_pct, 2) + ' %'}</td><td>${e.direccion_pct === null ? '—' : n(e.direccion_pct, 0) + ' %'}</td></tr>`).join('')}</table>
        <div class="anNota" style="margin-top:4px">Toca un escenario para verlo solo. Parecido = parecido del pasado (sus 30 días frente a
          los 30 reales). Error medio = cuánto se separa de media del precio real cada día. Dirección = % de días en que acertó si el precio
          iba por encima o por debajo del día congelado. Con tres caminos siempre hay uno por delante: que se haya cumplido hasta hoy no
          dice que vaya a seguir.</div></div>
      <div class="anCaja"><h4>Proyección congelada en este móvil</h4>
        <div>Cierre del <b>${fecha(p.ancla)}</b> a <b>${n(p.precio_ancla, 0)} $</b> · día <b>${s.dias_pasados}</b> de 30</div>
        ${ult ? `<div>Hoy: real <b style="${col(ult.real)}">${pct(ult.real)}</b> · mediana ${pct(ult.mediana)} · ${ult.dentro ? 'dentro del rango' : '<b>fuera del rango</b>'}</div>` : ''}
        <div><b>${p.tramos.filter(t => t.camino[59] > 0).length} de ${p.tramos.length}</b> tramos subieron a 30 días · 8 de cada 10 entre
          ${pct(p.banda.p10[30])} y ${pct(p.banda.p90[30])}</div>
        <div style="margin-top:6px" class="anFila" ><button id="anMNueva">Nueva proyección hoy</button></div>
        <div class="anNota">Se guarda solo en este móvil: puede no coincidir con la del PC si se congelaron otro día.</div></div>
      <div class="anCaja"><h4>Cuánto se va cumpliendo (los 10 tramos)</h4>
        <table><tr><th></th><th>Análogos</th><th>Azar</th></tr>
          <tr><td>Parecido del tramo</td><td>${n(a.parecido_pct)} %</td><td>${n(z.parecido_pct)} %</td></tr>
          <tr><td>Días en la dirección de la mediana</td><td>${n(a.direccion_pct)} %</td><td>${n(z.direccion_pct)} %</td></tr>
          <tr><td>Días dentro del rango</td><td>${n(a.dentro_pct)} %</td><td>${n(z.dentro_pct)} %</td></tr></table>
        <div class="anNota" style="margin-top:4px">Azar = 10 tramos elegidos al azar el mismo día. Estudio 2020-2026: acertó la dirección el 51 %
          de los días, igual que el azar. Sirve para ver el rango posible, no hacia dónde va.</div></div>
      <div class="anCaja"><h4>Los 10 tramos más parecidos</h4><table><tr><th>Tramo</th><th>Parecido</th><th>A 30 días</th></tr>
        ${p.tramos.map(t => `<tr><td>${fecha(t.desde)} → ${fecha(t.hasta)}</td><td>${n(100 * t.parecido)} %</td>
          <td style="${col(t.camino[59])}">${pct(t.camino[59])}</td></tr>`).join('')}</table></div>
      ${hist ? `<div class="anCaja"><h4>Proyecciones anteriores</h4><table><tr><th>Creada</th><th>Días</th><th>Dir.</th><th>Azar</th><th></th></tr>${hist}</table></div>` : ''}
      <div style="height:20px"></div>`;
    $('anMNueva').onclick = () => cargar(true);
    $('anMPanel').querySelectorAll('tr[data-solo]').forEach(tr => { tr.onclick = () => { solo = solo === tr.dataset.solo ? null : tr.dataset.solo; pintar(datos); $('anM').scrollTop = 0; }; });
  }

  function pintar(d) {
    datos = d;
    $('anMHasta').textContent = 'Velas cerradas hasta el ' + fecha(d.hasta) + ' · calculado en este móvil';
    botones(d);
    try { dibujar(d); } catch (e) { $('anMG').textContent = 'Gráfico: ' + e.message; }
    panel(d);
  }

  async function cargar(nueva) {
    try {
      if (!M()) throw new Error('falta analogos-motor.js');
      pintar(estado(await velas(), !!nueva));
    } catch (e) { $('anMHasta').textContent = 'Análogos: ' + e.message; }
  }

  function abrir(si) {
    $('anM').classList.toggle('on', si);
    if (si) { cargar(false); try { history.pushState({ an: 1 }, ''); } catch (e) {} }
    else if (chart) { try { chart.remove(); } catch (e) {} chart = null; }
  }

  global.AtlasAnalogosMovil = {
    iniciar(opts) {
      o = opts; css(); esqueleto();
      global.addEventListener('resize', () => setTimeout(pintaLienzo, 60));
      global.addEventListener('popstate', () => { if ($('anM').classList.contains('on')) abrir(false); });  // botón Atrás de Android
    },
    abrir: () => abrir(true),
    _estado: estado,  // para pruebas
  };
})(window);
