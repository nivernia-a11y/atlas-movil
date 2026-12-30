/* Atlas en la pantalla del Tesla: allí va dentro de la página de «Tesla Android», así que se reconoce por estar incrustado.
   Con ?coche=1 se ve igual en cualquier navegador y con ?coche=0 se quita. Solo recoloca los botones que ya existen: cada uno sigue haciendo lo mismo. */
(() => {
  const pide = new URLSearchParams(location.search).get('coche');
  if (pide === '0' || (pide !== '1' && window.self === window.top)) return;
  document.documentElement.classList.add('coche');
  const $ = id => document.getElementById(id), tfs = $('tfs'), ind = $('ind');
  const kInd = k => ind.querySelector(`[data-k=${k}]`), puesto = b => b.getAttribute('aria-pressed') === 'true';

  // Monedas y tiempos, en la misma línea
  const fila = document.createElement('div'); fila.className = 'coFila';
  $('monedas').before(fila); fila.append($('monedas'), tfs);

  const menus = [];
  const cerrar = salvo => menus.forEach(m => { if (m !== salvo) { m.caja.classList.remove('on'); m.boton.setAttribute('aria-expanded', 'false'); } });
  /** Mete los botones en una caja que abre otro botón. La caja queda dentro de la misma barra para que sus toques lleguen a donde siempre. */
  function menu(barra, id, nombre, botones, alElegir) {
    const boton = document.createElement('button'), caja = document.createElement('div');
    boton.className = 'chip coBtn'; boton.type = 'button'; boton.setAttribute('aria-expanded', 'false'); boton.setAttribute('aria-controls', id);
    caja.className = 'coMenu'; caja.id = id; caja.setAttribute('role', 'group'); caja.setAttribute('aria-label', nombre);
    caja.append(...botones); barra.append(boton, caja);
    const m = {boton, caja}; menus.push(m);
    boton.addEventListener('click', () => {
      const abre = !caja.classList.contains('on'); cerrar(m);
      caja.classList.toggle('on', abre); boton.setAttribute('aria-expanded', String(abre));
      if (!abre) return;
      // Debajo del botón si está arriba, encima si está abajo, y sin salirse por la derecha
      const r = boton.getBoundingClientRect(), arriba = r.top < innerHeight / 2;
      caja.style.left = `${Math.max(14, Math.min(r.left, innerWidth - caja.offsetWidth - 14))}px`;
      caja.style.top = arriba ? `${r.bottom + 8}px` : ''; caja.style.bottom = arriba ? '' : `${innerHeight - r.top + 8}px`;
    });
    if (alElegir) caja.addEventListener('click', e => { if (e.target.closest('button')) cerrar(); });
    const pintar = () => { const n = botones.filter(puesto); alPintar(n); };
    const alPintar = n => { const t = nombre === 'Más tiempos' ? (n[0] ? n[0].textContent : nombre) : nombre === 'Indicadores' && n.length ? `${nombre} · ${n.length}` : nombre;
      if (boton.textContent !== t) boton.textContent = t; boton.setAttribute('aria-pressed', String(n.length > 0)); };
    new MutationObserver(pintar).observe(caja, {subtree: true, attributes: true, attributeFilter: ['aria-pressed']}); pintar();
    return boton;
  }

  const aLaVista = ['1h', '4h', '1d'];
  menu(tfs, 'coTiempos', 'Más tiempos', [...tfs.children].filter(b => !aLaVista.includes(b.dataset.tf)), true);
  $('ajustesBtn').textContent = 'Ajustes';
  const bInd = menu(ind, 'coInd', 'Indicadores', [...['pat', 'pools', 'vol', 'e20', 'e50', 'e200', 'rsi', 'bb', 'macd', 'perfil', 'vd'].map(kInd), $('ajustesBtn'), $('analogosBtn')]);
  const bDib = menu(ind, 'coDib', 'Dibujar', [$('lineaBtn'), $('medirBtn'), $('tendBtn')], true);
  ind.prepend(bInd, bDib, $('alertaBtn'));
  // Ajustes y Análogos abren su propia hoja: el menú sobra
  [$('ajustesBtn'), $('analogosBtn')].forEach(b => b.addEventListener('click', () => cerrar()));
  document.addEventListener('pointerdown', e => { if (!e.target.closest('.coMenu,.coBtn')) cerrar(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') cerrar(); });
})();
