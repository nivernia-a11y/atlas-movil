"""Vuelve a crear pruebas/esperado.json con los resultados del código ORIGINAL de Atlas (Python, repositorio privado).

Uso: python3 pruebas/generar.py RUTA_DE_ATLAS_QUANT
Las velas son inventadas (azar con semilla fija): así no dependen de Binance y siempre salen iguales.
También apunta la huella de los ficheros que deben ser una copia exacta del original.
"""
import hashlib
import json
import random
import sys
from pathlib import Path

AQUI = Path(__file__).resolve().parent
QUANT = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(QUANT))
from apps.features import flujos, operar, posicion_larga, velas_delta  # noqa: E402
from apps.patterns import analyze  # noqa: E402

COPIAS = {f: f"apps/api/static/{f}" for f in
          ("decision.js", "sentimiento-motor.js", "analogos-motor.js", "cartera-motor.js")}
COPIAS |= {f"noticias/apps/features/{f}": f"apps/features/{f}" for f in
           ("hora_espana.py", "noticias.py", "noticias_calendario.py", "noticias_empresas.py", "noticias_fuentes.py")}


def velas(semilla, n, paso_ms, precio, vol=0.006):
    """n velas [t, o, h, l, c, v, comprador] con tramos de subida, bajada y lateral."""
    r, out, t0, giro = random.Random(semilla), [], 1_780_000_000_000 // paso_ms * paso_ms, 0.0
    for i in range(n):
        if i % 45 == 0:
            giro = r.choice((-1, 0, 1)) * vol * r.uniform(0.1, 0.5)
        o = precio
        c = o * (1 + giro + r.gauss(0, vol))
        h, lo = max(o, c) * (1 + abs(r.gauss(0, vol / 2))), min(o, c) * (1 - abs(r.gauss(0, vol / 2)))
        v = r.uniform(50, 500) * (1 + 40 * abs(c / o - 1))
        out.append([t0 + i * paso_ms, round(o, 5), round(h, 5), round(lo, 5), round(c, 5), round(v, 3),
                    round(v * min(0.95, max(0.05, 0.5 + r.gauss(0, 0.15) + 8 * (c / o - 1))), 3)])
        precio = c
    return out


def caso(s, n=400, precio=60000.0):
    r, tf = random.Random(s * 7), ("1h", "15m", "5m")[s % 3]
    v = velas(s, n, operar.TFS[tf], precio)
    # El diario acaba con la última vela: así cada vela solo ve días ya cerrados
    dia, btc = velas(s + 1000, 260, operar.DIA_MS, precio, 0.02), velas(s + 2000, 260, operar.DIA_MS, 70000.0, 0.02)
    corre = (v[-1][0] - dia[-1][0]) // operar.DIA_MS * operar.DIA_MS
    for x in dia + btc:
        x[0] += corre
    cfg = [{}, {"diferencial_pct": 0.1, "stop_atr": 2.0, "horizonte": 24}, {"umbral": 0.2, "riesgo_pct": 1.0}][s % 3]
    maximo = max(x[2] for x in dia[-180:])
    tramos = [{"precio": round(maximo * (1 - c / 100), 4), "importe": 250.0, "t": dia[-40 + k][0], "tramo": k + 1}
              for k, c in enumerate((10, 20)[:s % 3])]
    bal = [{"t": 1_780_000_000_000 // 3_600_000 * 3_600_000 + i * 3_600_000, "grandes": round(1.8 + r.gauss(0, 0.2), 4),
            "multitud": round(1.5 + r.gauss(0, 0.2), 4)} for i in range(300)]
    patron = [{"time": x[0] // 1000, "open": x[1], "high": x[2], "low": x[3], "close": x[4], "volume": x[5]} for x in v]
    lq = operar.liquidez_serie(operar.normalizar(v), operar.atr_serie(operar.normalizar(v)))[-1]
    u = flujos.resumen_ballenas(flujos.series_ballenas(bal))
    return {
        "entrada": {"tf": tf, "velas": v, "diario": dia, "btc": btc, "cfg": cfg, "tramos": tramos, "ballenas": bal},
        "esperado": {
            "operar": operar.analizar(v, tf, dia, btc, cfg, ["prueba"]),
            "posicion": posicion_larga.calcular(dia, dia[-1][4] * 1.01, tramos, {}),
            "liquidez": lq,
            "n_delta": 10 + s % 3 * 5,
            "velas_delta": velas_delta.calcular(v, {"n": 10 + s % 3 * 5}).to_dict(),
            "patrones": analyze(patron),
            "ballenas": {"grandes": u["largos_grandes_pct"], "multitud": u["largos_multitud_pct"], "t": u["t"],
                         "divergencia": u["divergencia"], "percentil": u["percentil"], "tono": u["tono"], "texto": u["texto"]},
        }}


if __name__ == "__main__":
    semillas = range(int(sys.argv[2])) if len(sys.argv) > 2 else (1, 2, 3)
    salida = Path(sys.argv[3]) if len(sys.argv) > 3 else AQUI / "esperado.json"
    datos = {"version": (QUANT / "VERSION").read_text(encoding="utf-8").split()[0],
             "copias": {m: hashlib.sha256((QUANT / o).read_bytes()).hexdigest() for m, o in COPIAS.items()},
             "casos": [caso(s, precio=(60000.0, 0.76, 142.0)[s % 3]) for s in semillas]}
    salida.write_text(json.dumps(datos, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{salida}: {len(datos['casos'])} casos, Atlas {datos['version']}")
