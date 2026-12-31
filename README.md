# Atlas Terminal móvil

Página para **mirar** los gráficos de Atlas desde el móvil, sin el PC encendido.
Solo lectura: las velas las pide el navegador a la API pública de Binance spot
(`data-api.binance.vision`, con respaldo en `api.binance.com`). No hay cuentas, claves ni datos personales.

Portada (`bento.js` + `bento.css`): botón ▦, casillas con la próxima noticia, semáforo, Sentimiento, C3, ballenas, freno y alertas; cada una abre su hoja.

En la pantalla del Tesla (`coche.js` + `coche.css`): si la página va incrustada, o con `?coche=1`, botones de 48 px y los indicadores,
las herramientas de dibujo y los demás tiempos agrupados en menús. En el móvil no cambia nada.

Ballenas (`ballenas.js`, dentro del Sentimiento): % en largo de las cuentas grandes (20 % con más margen, por posiciones) frente a
la multitud en el perpetuo de Binance, con percentil de la diferencia. Mismo cálculo que `apps/features/flujos.py` de atlas-quant.
Es contexto: no mueve la aguja.

Botón **📊 Sentimiento** (`sentimiento.js` + `sentimiento-motor.js`): el panel «Sentimiento técnico» 2.0 de Atlas con
el MISMO motor que el PC (`sentimiento-motor.js` es copia exacta de `apps/api/static/sentimiento-motor.js` de atlas-quant,
motor «senti-2»). 11 indicadores en dos bloques (osciladores y tendencia) con votos ponderados por correlación y peso de
cada bloque según el régimen (tendencia, rango o alta volatilidad, fijado de antemano), divergencias precio-RSI, flecha
de cambio de zona, medidor de cinco zonas y temporalidades 5m-1d con ALINEADO y la fiabilidad de cada una.

Desde el 13-12-2026 incluye todo lo de la antigua pestaña **Operar** (ya sin botón): plan de escenario siempre con
dirección (invalidación entre el último giro y 1,5 ATR, stop, objetivos 1 R y 2 R, niveles cercanos con su
beneficio/riesgo, liquidez estimada), probabilidad de acierto histórica de ese plan con IC 95 % frente al azar y la
etiqueta «no mejor que el azar» cuando toca, todo sin y con el diferencial de Quantfury, tamaño con capital y riesgo
(cortos con la mitad), seguimiento hacia delante de cada lectura apuntada (`atlasSentReg`) y el modo «Posición larga»
para BTC y ADA con los mismos tramos apuntados (`atlasOperarPos`). `operar.js` se carga solo como motor (Posición larga
y liquidez estimada). Flujo aparte (delta/CVD, funding, interés abierto, largos/cortos) y contexto (C3). No envía órdenes.

**Noticias que mueven el precio** (`noticias.js`): próxima cita con cuenta atrás siempre a la vista, lista de los próximos
7 días (previsto, anterior, dato real y movimiento de BTC a los 5 y 60 minutos) y marcas en el gráfico. Cubre la Reserva
Federal, IPC, PCE, empleo y PIB de EE. UU. y los resultados de nueve empresas grandes. Es un calendario: no dice si el
precio subirá o bajará ni da señales. Los avisos los manda Atlas por Telegram desde el PC.

- `.github/workflows/noticias.yml` ejecuta `noticias/generar.py`, que lee calendarios públicos sin claves y deja
  `noticias.json` en la rama `datos` (un solo commit que se sustituye). La app lo lee de ahí: funciona con el PC apagado.
  GitHub retrasa o se salta muchos trabajos con horario, así que la lista se renueva varias veces al día y sin hora fija.
- `noticias/apps/features/` son copias exactas de `hora_espana.py` y de los cuatro `noticias*.py` de atlas-quant. Si cambian
  allí, se copian aquí.
- GitHub puede parar los trabajos con horario de un repositorio que lleva 60 días sin cambios. Si pasa, la app avisa de que
  la lista es antigua (más de 12 h) y se vuelve a poner en marcha en Actions, Noticias, «Enable workflow».
- `noticias.json` (en main) es la reserva: las fechas oficiales de 2027, por si no hay conexión con GitHub. Se rehace con
  `python noticias/generar.py noticias.json --fijas`.

Gráficos: [TradingView Lightweight Charts](https://www.tradingview.com/lightweight-charts/) 5.2.1 (Apache 2.0, ver `LICENSE-lightweight-charts.txt`).
