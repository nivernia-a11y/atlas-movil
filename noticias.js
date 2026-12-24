/* Atlas · Noticias que mueven el precio, en el móvil (el mismo calendario que Atlas 2.3.0 en el PC).
 *   · Portada: próxima cita con cuenta atrás, siempre a la vista (también a pantalla completa y en la Portada ▦). Al tocarla sale la lista.
 *   · Lista: próximos 7 días con previsto, anterior, dato real y BTC a los 5 y 60 min; fuentes y cuándo se leyeron.
 *   · Gráfico: una línea vertical por cita, pasada o por venir.
 * Datos: noticias.json de la rama «datos» de este repositorio. Lo escribe GitHub varias veces al día, sin hora fija, con
 * el código del PC (carpeta noticias/), así que funciona con el PC apagado. Sin red vale la última copia y, más allá, las
 * fechas oficiales de 2027 que lleva dentro la app (noticias.json). Los avisos los manda Atlas por Telegram: aquí solo se mira.
 * Calendario, no predicción: no dice si el precio subirá o bajará ni da señales.
 * Uso: AtlasNoticias.iniciar({chart, velas, datos(), paso(), pedir(ruta)}) */
(function (global) {
  'use strict';
  const VIVA = 'https://raw.githubusercontent.com/nivernia-a11y/atlas-movil/datos/noticias.json', FIJA = 'noticias.json';
  const COPIA = 'atlasNoticias', MARCAS = 'atlasNoticiasMarcas';
  const DIA = 86400, DIAS = 7;       // segundos de un día y días de la lista
  const ABARCA = 45*DIA;             // hasta dónde llega la lista de GitHub; más allá, las fechas de la app
  const VIEJA = 12*3600;             // GitHub se salta o retrasa trabajos: unas horas son normales, medio día ya no
  const ALTA = '#ffb547', MAXIMA = '#ff4d6a';
  const leer = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
  const escribir = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const may = s => s.charAt(0).toUpperCase() + s.slice(1);
  const ahora = () => Date.now()/1000;
  const madrid = (s, o) => new Date(s*1000).toLocaleString('es-ES', {timeZone:'Europe/Madrid', ...o});
  const fechaDe = s => madrid(s, {day:'2-digit', month:'2-digit', year:'numeric'});
  const fechaHora = s => `${fechaDe(s).slice(0, 5)} ${madrid(s, {hour:'2-digit', minute:'2-digit'})}`;
  // Una lista a medias o de otra cosa no pisa la buena.
  const valida = d => !!d && [d.citas, d.fuentes, d.errores, d.avisos_fuentes, d.no_cubre].every(Array.isArray) && d.citas.length > 0
    && d.citas.every(c => c.epoch > 0 && c.nombre && c.corto && c.hora && Array.isArray(c.datos) && Array.isArray(c.fuentes));

  let o = null, viva = null, fija = null, error = false, citas = [], timer = 0, ultima = 0;
  let conMarcas = leer(MARCAS, true) !== false;
  const BTC = new Map();             // hora de la cita → {m5, m60}

  // ---------------------------------------------------------------- textos
  const falta = s => {
    s = Math.max(0, Math.floor(s));
    const d = Math.floor(s/DIA), h = Math.floor(s%DIA/3600), m = Math.floor(s%3600/60), p = x => String(x).padStart(2, '0');
    return d ? `${d} d ${h} h` : h ? `${h} h ${p(m)} min` : `${p(m)}:${p(s%60)}`;
  };
  const unir = a => a.map((x, i) => i && x.startsWith('Fed: ') && a[0].startsWith('Fed: ') ? x.slice(5) : x).join(' + ');  // «Fed: tipos + rueda»
  const horaDe = c => c.provisional || c.pendiente ? 'por confirmar' : c.hora + (c.aprox ? '~' : '');
  const diaCorto = s => { const d = fechaDe(s); return d === fechaDe(ahora()) ? 'hoy' : d === fechaDe(ahora() + DIA) ? 'mañana'
    : `${madrid(s, {weekday:'short'}).replace('.', '')} ${madrid(s, {day:'numeric'})}`; };
  const pct = v => (v >= 0 ? '+' : '−') + Math.abs(v).toLocaleString('es-ES', {minimumFractionDigits:2, maximumFractionDigits:2}) + ' %';

  // ---------------------------------------------------------------- datos
  // La lista de GitHub manda en los 45 días que abarca; después, las fechas oficiales guardadas en la app.
  const juntar = () => {
    const hasta = viva ? viva.generado + ABARCA : 0;
    citas = (viva ? viva.citas : []).concat((fija ? fija.citas : []).filter(c => c.epoch > hasta)).sort((a, b) => a.epoch - b.epoch);
  };
  const bajar = async url => {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 9000);
    try { const r = await fetch(url, {signal:ctl.signal, cache:'no-store'}); if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json(); if (!valida(d)) throw new Error('lista vacía'); return d; } finally { clearTimeout(to); }
  };
  const cargar = async () => {
    clearTimeout(timer); ultima = Date.now();
    if (!fija) fija = await bajar(FIJA).catch(() => null);
    try { const d = await bajar(VIVA); error = false; if (!viva || d.generado >= viva.generado) { viva = d; escribir(COPIA, d); } }
    catch { error = true; }
    juntar(); await medir(); pintarTodo();
    timer = setTimeout(cargar, error ? 60000 : 600000);
  };
  // BTC a los 5 y a los 60 min de las citas de las últimas 24 h: velas de 1 minuto de Binance, solo las cerradas.
  const medir = async () => {
    const t = ahora(), horas = new Set(citas.filter(c => c.epoch <= t - 300 && c.epoch >= t - DIA && !c.pendiente && !c.provisional).map(c => c.epoch));
    for (const e of horas) {
      if ((BTC.get(e) || {}).m60 != null) continue;
      try {
        const k = await o.pedir(`/api/v3/klines?symbol=BTCUSDT&interval=1m&startTime=${e*1000}&limit=60`);
        if (!k.length || k[0][0] !== e*1000) continue;
        const v = n => k[n-1] && k[n-1][6] < Date.now() ? 100*(k[n-1][4]/k[0][1] - 1) : null;
        BTC.set(e, {m5:v(5), m60:v(60)});
      } catch {}  // Binance no responde: se intenta otra vez en la siguiente carga
    }
  };
  // Lo que ha fallado, en una frase cada cosa. Vacío = todo al día.
  const fallos = () => {
    const out = [];
    if (!viva && error) out.push('No puedo leer la lista en directo: ves las fechas oficiales guardadas, sin previsiones ni resultados de empresas.');
    if (viva && ahora() - viva.generado > VIEJA) out.push(`Sin actualizar desde el ${fechaHora(viva.generado)}: puede faltar un cambio de hora, una previsión o un resultado.`);
    return out.concat(viva ? viva.errores.map(e => 'Puede faltar algo. ' + e) : [], viva ? viva.avisos_fuentes : []);
  };

  // ---------------------------------------------------------------- portada: próxima cita y cuenta atrás
  let fila = null;
  const pintarFila = () => {
    const t = ahora(), c = citas.find(x => x.epoch > t), juntas = c ? citas.filter(x => x.epoch === c.epoch) : [];
    const [b, sp, em] = ['b', 'span', 'em'].map(x => fila.querySelector(x));
    fila.classList.toggle('max', juntas.some(x => x.importancia === 'máxima'));
    fila.classList.toggle('pronto', !!c && c.epoch - t < 3600);
    fila.querySelector('u').hidden = !fallos().length;
    b.textContent = c ? (c.tipo === 'resultados' ? 'Resultados ' : '') + unir(juntas.map(x => x.corto)) : 'Noticias';
    sp.textContent = c ? `${diaCorto(c.epoch)}, ${horaDe(c)}` : fija || viva ? 'sin citas' : 'cargando…';
    em.textContent = c ? falta(c.epoch - t) : '';
    fila.setAttribute('aria-label', c ? `Próxima noticia: ${juntas.map(x => x.nombre).join(' y ')}, ${c.dia}, ${horaDe(c)}. Ver la lista` : 'Noticias que mueven el precio');
  };

  // ---------------------------------------------------------------- lista de los próximos días
  const tabla = c => {
    if (!c.datos.length) return '';
    const real = c.datos.some(d => d.real), antes = c.tipo === 'resultados' ? 'Hace un año' : 'Anterior';
    return `<table><tr><th>${c.empresas ? 'Beneficio por acción' : ''}</th>${real ? '<th>Real</th>' : ''}<th>Previsto</th><th>${antes}</th></tr>${c.datos.map(d =>
      `<tr><td>${esc(d.nombre)}</td>${real ? `<td><b>${esc(d.real || '—')}</b></td>` : ''}<td>${esc(d.previsto || '—')}</td><td>${esc(d.anterior || '—')}</td></tr>`).join('')}</table>`;
  };
  // Los resultados que salen a la vez van en una fila, con una línea por empresa.
  const agrupar = lista => {
    const out = [];
    for (const c of lista) {
      const u = out[out.length - 1], datos = c.datos.map(d => ({...d, nombre:c.corto}));
      if (c.tipo !== 'resultados') { out.push(c); continue; }
      if (!u || !u.empresas || u.epoch !== c.epoch || u.pendiente !== c.pendiente) { out.push({...c, empresas:[c.corto], sueltas:[c], mayor:'', datos}); continue; }
      u.empresas.push(c.corto); u.sueltas.push(c); u.datos = u.datos.concat(datos);
      u.nombre = `Resultados de ${u.empresas.slice(0, -1).join(', ')} y ${c.corto}`;
      u.fuentes = [...new Set(u.fuentes.concat(c.fuentes))];
    }
    return out;
  };
  // Qué suele significar: antes de salir, los dos casos; después, solo el que ha tocado.
  const orientativo = c => {
    const l = c.lectura || [], mas = l.some(x => x > 0), menos = l.some(x => x < 0);
    if (l.length && !mas && !menos) return 'En línea con lo previsto.';
    return 'Orientativo.' + (mas || !menos ? ` Mayor de lo previsto: ${c.mayor}.` : '') + (menos || !mas ? ` Menor: ${c.menor}.` : '');
  };
  // «Conferencia con analistas a las 22:30.» o, si son varias empresas, la hora de cada una.
  const conferencia = c => {
    const v = (c.sueltas || []).filter(x => x.conferencia).sort((a, b) => a.conferencia.localeCompare(b.conferencia)).map(x => `${x.corto} ${x.conferencia}`);
    return !v.length ? '' : c.sueltas.length === 1 ? ` Conferencia con analistas a las ${c.conferencia}.`
      : ` Conferencia con analistas: ${v.slice(0, -1).join(', ')}${v.length > 1 ? ' y ' : ''}${v[v.length - 1]}.`;
  };
  const enlace = (url, texto) => url && url.startsWith('https://') ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(texto)}</a>` : '';
  // La web de cada empresa enlaza con su anuncio o, cuando ha salido, con su nota oficial.
  const fuentes = c => {
    if (!c.sueltas) return `${esc(c.fuentes.join(', '))}${c.fuente_real ? `; dato real, ${esc(c.fuente_real)}` : ''}${c.enlace ? ' · ' + enlace(c.enlace, 'documento') : ''}`;
    const suya = f => { const x = c.sueltas.find(y => f === 'web de ' + y.corto); return x && enlace(x.enlace, `${f} (${x.salio ? 'nota oficial' : 'anuncio'})`); };
    return c.fuentes.map(f => suya(f) || esc(f)).join(', ');
  };
  // Ya ha salido y esta lista aún no trae la cifra: se dice, para que no parezca que no hay dato.
  const sinCifra = c => c.epoch <= ahora() && !c.pendiente && c.datos.length > 0 && !c.datos.some(d => d.real);
  const cita = c => {
    const btc = c.btc || BTC.get(c.epoch) || {}, m = [['m5', 5], ['m60', 60]].filter(([k]) => typeof btc[k] === 'number').map(([k, n]) => `${pct(btc[k])} a los ${n} min`);
    return `<div class="ntC${c.epoch <= ahora() ? ' pasada' : ''}"><div class="h">${c.pendiente ? '—' : esc(c.hora + (c.aprox ? '~' : ''))}</div><div>
      <span class="n">${esc(c.nombre)}</span><span class="i${c.importancia === 'máxima' ? ' max' : ''}">${esc(c.importancia)}</span>
      <div class="d">${esc(may(c.explica))}.${c.momento ? ` ${esc(may(c.momento))}.` : ''}${esc(conferencia(c))}</div>${tabla(c)}
      ${sinCifra(c) ? '<div class="a">El dato real aún no ha llegado a esta lista. Por Telegram sale antes.</div>' : ''}
      ${m.length ? `<div>BTC en Binance: ${m.join(' · ')}</div>` : ''}
      ${c.mayor ? `<div class="d">${esc(orientativo(c))}</div>` : ''}
      ${c.provisional ? '<div class="a">Fecha por confirmar.</div>' : ''}${c.pendiente ? '<div class="a">Hora por confirmar.</div>' : ''}
      ${c.conflicto ? `<div class="a">${esc(c.conflicto)}; se usa la oficial.</div>` : ''}
      <div class="d">Fuente: ${fuentes(c)}</div></div></div>`;
  };
  let hoja = null;
  const pintarHoja = () => {
    const t = ahora(), hoy = fechaDe(t), manana = fechaDe(t + DIA), abierto = !!hoja.querySelector('details[open]');
    let dia = '', filas = '';
    for (const c of agrupar(citas.filter(c => c.epoch >= t - DIA && c.epoch <= t + DIAS*DIA))) {
      if (c.dia !== dia) { dia = c.dia; const d = fechaDe(c.epoch);
        filas += `<h3>${esc(may((d === hoy ? 'Hoy, ' : d === manana ? 'Mañana, ' : '') + dia))}</h3>`; }
      filas += cita(c);
    }
    const luego = citas.filter(c => c.epoch > t + DIAS*DIA && c.tipo !== 'fed_rueda').slice(0, 6);
    const leidas = viva ? viva.fuentes : [], info = viva || fija;
    hoja.querySelector('#ntDet').innerHTML = `<p class="d">Próximos ${DIAS} días, hora de España · ${viva ? `leída el ${fechaHora(viva.generado)}` : error ? 'fechas oficiales guardadas' : 'cargando…'}</p>
      ${fallos().map(e => `<p class="a">⚠ ${esc(e)}</p>`).join('')}
      ${filas || '<p>Ninguna de la lista en estos días.</p>'}
      ${luego.length ? `<h3>Más adelante</h3><div class="ntL">${luego.map(c => `<div>${esc(may(c.dia))}, ${esc(horaDe(c))}: ${esc(c.nombre)}</div>`).join('')}</div>` : ''}
      <label class="alC"><input type="checkbox" id="ntMarcas"${conMarcas ? ' checked' : ''}> Marcas en el gráfico</label>
      <details${abierto ? ' open' : ''}><summary>Fuentes y lo que no cubren</summary>
        ${leidas.map(f => `<div><a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">${esc(f.nombre)}</a>: ${esc(f.que)}. Leída ${esc(f.bajado_es)}${f.error ? ` · ⚠ ${esc(f.error)}` : ''}</div>`).join('')}
        ${info ? info.no_cubre.map(x => `<div>• ${esc(x)}</div>`).join('') : ''}
        <div>• GitHub prepara esta lista varias veces al día, sin hora fija. Los avisos a la hora justa te los manda Atlas por Telegram.</div></details>`;
    hoja.querySelector('#ntMarcas').addEventListener('change', e => { conMarcas = e.target.checked; escribir(MARCAS, conMarcas); repintar(); });
  };

  // ---------------------------------------------------------------- marcas del gráfico
  // Vela en la que cae la cita; a la derecha de la última, por tiempo. Devuelve su x o null.
  const xDe = t => {
    const v = o.datos(), n = v.length; if (!n || t < v[0].time) return null;
    let i;
    if (t >= v[n-1].time) i = n - 1 + Math.floor((t - v[n-1].time)/o.paso());
    else { let a = 0, z = n - 1; while (a < z) { const m = (a + z + 1) >> 1; if (v[m].time <= t) a = m; else z = m - 1; } i = a; }
    return o.chart.timeScale().logicalToCoordinate(i);
  };
  // Varias citas en la misma vela = una línea con todos los nombres. En velas de una semana o más, solo la Fed.
  const columnas = ancho => {
    const out = new Map(), t = ahora(), largas = o.paso() > DIA;
    if (conMarcas) for (const c of citas) {
      if ((c.provisional && c.epoch > t) || (largas && c.importancia !== 'máxima')) continue;
      const x = xDe(c.epoch); if (x == null || x < 0 || x > ancho) continue;
      const k = Math.round(x), lejos = Math.abs(c.epoch - t), q = out.get(k) || {x, nombres:new Set(), max:false, pasada:true, lejos};
      q.nombres.add(c.corto); q.max = q.max || c.importancia === 'máxima'; q.pasada = q.pasada && c.epoch <= t; q.lejos = Math.min(q.lejos, lejos); out.set(k, q);
    }
    return [...out.values()].sort((a, b) => a.lejos - b.lejos);  // primero las más cercanas a hoy
  };
  const enLienzo = pinta => ({draw: target => target.useBitmapCoordinateSpace(({context:g, mediaSize:m, horizontalPixelRatio:hr, verticalPixelRatio:vr}) => {
    g.save(); pinta(g, columnas(m.width), m, hr, vr); g.restore(); })});
  const lineas = {zOrder: () => 'bottom', renderer: () => enLienzo((g, cols, m, hr, vr) => {  // detrás de las velas
    g.lineWidth = Math.max(1, Math.round(hr)); g.setLineDash([4*vr, 4*vr]);
    for (const c of cols) { const x = Math.round(c.x*hr) + (g.lineWidth % 2)/2;
      g.strokeStyle = c.max ? MAXIMA : ALTA; g.globalAlpha = c.pasada ? .5 : .9;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, m.height*vr); g.stroke(); }
  })};
  const nombres = {zOrder: () => 'top', renderer: () => enLienzo((g, cols, m, hr, vr) => {
    g.font = `${Math.round(10*vr)}px "Segoe UI",system-ui,sans-serif`; g.textBaseline = 'middle';
    const puestos = [], y = m.height - 19;  // si no caben todos los nombres, faltan los de las citas más lejanas
    for (const c of cols) {
      const n = [...c.nombres], texto = unir(n.slice(0, 3)) + (n.length > 3 ? ` y ${n.length - 3} más` : ''), w = g.measureText(texto).width/hr + 8;
      const x = [c.x + 3, c.x - w - 3].find(a => a >= 0 && a + w <= m.width && puestos.every(([p, q]) => a + w + 3 < p || a > q + 3));
      if (x === undefined) continue;
      puestos.push([x, x + w]);
      g.globalAlpha = 1; g.fillStyle = 'rgba(5,8,13,.85)'; g.fillRect(x*hr, y*vr, w*hr, 15*vr);
      g.globalAlpha = c.pasada ? .75 : 1; g.fillStyle = c.max ? MAXIMA : ALTA; g.fillText(texto, (x + 4)*hr, (y + 8)*vr);
    }
  })};
  const prim = {attached(p) { this.req = p.requestUpdate; }, detached() { this.req = null; }, updateAllViews() {}, paneViews: () => [lineas, nombres]};
  const repintar = () => { if (prim.req) prim.req(); };

  const pintarTodo = () => { pintarFila(); repintar(); if (hoja.classList.contains('on')) pintarHoja(); };

  // ---------------------------------------------------------------- arranque
  const CSS = `
  #portada{flex-wrap:wrap}#portada #ntBtn{flex:1 0 100%;min-height:32px;gap:7px}
  #portada #ntBtn i{background:${ALTA};box-shadow:0 0 6px ${ALTA}}#portada #ntBtn.max i{background:${MAXIMA};box-shadow:0 0 6px ${MAXIMA}}
  #portada #ntBtn b{flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;letter-spacing:0}#portada #ntBtn span{flex:0 1 auto}
  #portada #ntBtn em{flex:none;margin-left:auto;font-style:normal;font-weight:600;color:${ALTA};font-variant-numeric:tabular-nums}
  #portada #ntBtn.pronto{border-color:${ALTA}}#portada #ntBtn u{flex:none;color:${MAXIMA};text-decoration:none}
  @media (orientation:landscape) and (max-height:520px){#portada #ntBtn{flex:1.7 1 0;min-height:26px}}
  body.foco #portada{display:block;position:fixed;z-index:4;padding:0;top:calc(env(safe-area-inset-top) + 5px);right:calc(env(safe-area-inset-right) + 74px)}
  body.foco #portada button:not(#ntBtn){display:none}body.foco #portada #ntBtn{min-height:28px;background:rgba(10,17,27,.88)}
  body.foco #leyenda,body.foco #toast{top:40px}
  #ntDet{font-size:13px;line-height:1.45}#ntDet p{margin:0 0 8px}#ntDet h3{margin:14px 0 6px;font-size:14px;color:var(--cyan)}
  #ntDet .d{color:var(--suave,var(--dim))}#ntDet .a{color:${ALTA}}#ntDet a{color:var(--cyan)}
  .ntC{display:grid;grid-template-columns:50px 1fr;gap:2px 8px;margin:0 0 14px}.ntC .h{font-weight:700;font-size:15px;font-variant-numeric:tabular-nums}
  .ntC .n{font-weight:600;font-size:14.5px}.ntC.pasada .h,.ntC.pasada .n{opacity:.65}
  .ntC .i{display:inline-block;margin-left:6px;padding:0 5px;border:1px solid ${ALTA};border-radius:4px;font-size:10.5px;color:${ALTA}}.ntC .i.max{border-color:${MAXIMA};color:${MAXIMA}}
  .ntC table{margin:4px 0;border-collapse:collapse;font-variant-numeric:tabular-nums}.ntC td,.ntC th{padding:1px 12px 1px 0;text-align:left;vertical-align:top}.ntC td+td{white-space:nowrap}.ntC th{font-weight:400;font-size:11.5px;color:var(--suave,var(--dim))}
  .ntL div,#ntDet details div{margin:0 0 5px}#ntDet .alC{margin:14px 0 10px}#ntDet details{margin:0 0 14px;color:var(--suave,var(--dim))}#ntDet summary{padding:6px 0;color:var(--ink);cursor:pointer}`;
  const iniciar = opciones => {
    o = opciones;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    fila = document.createElement('button'); fila.id = 'ntBtn';
    fila.innerHTML = '<i></i><u hidden>⚠</u><b>Noticias</b><span>cargando…</span><em></em>';
    document.getElementById('portada').appendChild(fila);
    hoja = document.createElement('div'); hoja.id = 'ntHoja'; hoja.className = 'hojaP';
    for (const [k, v] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', 'ntHojaT']]) hoja.setAttribute(k, v);
    hoja.innerHTML = '<div><h2 id="ntHojaT">Noticias que mueven el precio</h2><div id="ntDet"></div><button class="chip" id="ntOk">Cerrar</button></div>';
    document.body.appendChild(hoja);
    const cerrar = () => hoja.classList.remove('on');
    fila.addEventListener('click', () => { pintarHoja(); hoja.classList.add('on'); hoja.firstElementChild.scrollTop = 0; });
    hoja.querySelector('#ntOk').addEventListener('click', cerrar);
    hoja.addEventListener('click', e => { if (e.target === hoja) cerrar(); });
    o.velas.attachPrimitive(prim);
    const copia = leer(COPIA, null); if (valida(copia)) viva = copia;  // lo último que se leyó, mientras llega lo nuevo
    juntar(); pintarFila(); cargar();
    setInterval(pintarFila, 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - ultima > 60000) cargar(); });
  };
  global.AtlasNoticias = {iniciar};
})(window);
