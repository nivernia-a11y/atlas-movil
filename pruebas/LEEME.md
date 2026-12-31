# Pruebas de los cálculos

`node --test pruebas/*.mjs` compara lo que calcula el móvil con lo que da el Atlas del PC (guardado en `esperado.json`)
y avisa si una copia exacta (decisión, sentimiento, análogos, cartera y noticias) deja de ser igual al original.

Si se cambia un cálculo en el PC: copiar los ficheros, traducir el cambio y crear de nuevo los resultados con
`python3 pruebas/generar.py RUTA_DE_ATLAS_QUANT`. Las velas son inventadas con una semilla fija.
