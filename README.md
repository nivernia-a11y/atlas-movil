# Atlas Terminal móvil

Página para **mirar** los gráficos de Atlas desde el móvil, sin el PC encendido.
Solo lectura: las velas las pide el navegador a la API pública de Binance spot
(`data-api.binance.vision`, con respaldo en `api.binance.com`). No hay cuentas, claves ni datos personales.

Botón **🎯 Operar** (`operar.js`): el botón «Analizar» de la pestaña Operar de Atlas, con el mismo motor traducido
a JavaScript (motor «operar-2»). Siempre da LARGO o CORTO con stop, objetivos, tamaño (cortos con la mitad de riesgo)
y la probabilidad de acierto histórica de las últimas 5.000 velas (casos, IC 95 % y azar), sin y con el diferencial
de Quantfury (sin comisión; campo propio, 0 por defecto). Incluye el modo «Posición larga» para BTC y ADA (4 tramos,
apalancamiento solo con beneficio hasta 2x, stops y liquidación; sin probar). No envía órdenes. El registro de análisis y tramos se guarda solo en el móvil.

Botón **📊 Sentimiento** (`sentimiento.js` + `sentimiento-motor.js`): el panel «Sentimiento técnico» de Atlas con el
MISMO motor que el PC (`sentimiento-motor.js` es copia exacta de `apps/api/static/sentimiento-motor.js` de atlas-quant).
11 indicadores en dos bloques (osciladores y tendencia) con votos ponderados por correlación (cada bloque es un factor),
medidor de cinco zonas, temporalidades 5m-1d con ALINEADO, contexto (delta/CVD, funding, interés abierto, C3), línea en
el tiempo e historial de la misma zona a 6/24/72 velas frente al azar. Lecturas guardadas en el móvil (`atlasSentReg`).

Gráficos: [TradingView Lightweight Charts](https://www.tradingview.com/lightweight-charts/) 5.2.1 (Apache 2.0, ver `LICENSE-lightweight-charts.txt`).
