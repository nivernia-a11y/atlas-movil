"""Genera noticias.json, el calendario de noticias de la app del móvil.

Lo ejecuta GitHub varias veces al día (.github/workflows/noticias.yml), así que funciona con el PC apagado. Usa los mismos
ficheros que el PC: hora_espana.py y los cuatro noticias*.py de apps/features/ son copias exactas de atlas-quant (si
cambian allí, se copian aquí). Lee calendarios y webs públicas, busca el dato real de lo que acaba de salir y lo escribe.
No manda avisos ni usa claves o datos personales.

Uso:
  python generar.py salida.json           calendario en vivo; las copias de cada fuente quedan en noticias/data/
  python generar.py salida.json --fijas   solo las fechas oficiales guardadas: la reserva que va dentro de la app
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

RAIZ = Path(__file__).resolve().parent
sys.path.insert(0, str(RAIZ))

from apps.features import noticias as nt
from apps.features import noticias_calendario as nc
from apps.features import noticias_fuentes as nf

VUELTAS, PAUSA = 6, 11.0  # a la web de una empresa se le pide una página por vuelta: casi todas piden 10 s entre dos


def generar(ahora: datetime, fijas: bool = False, bajador: nf.Bajador = nf.bajar, pausa: float = PAUSA) -> dict:
    """Lista completa de citas; la app decide con su reloj cuál es la próxima y cuáles caen en los 7 días."""
    if fijas:
        return nt.para_movil(nc.fechas_fijas(), ahora)
    cfg, pedidas = nt.NoticiasConfig(), []

    def cuenta(url: str, *a, **k) -> bytes:
        pedidas.append(url)
        return bajador(url, *a, **k)

    nt.ciclo(RAIZ, ahora, cfg, None, cuenta)  # None = sin avisos: lee las fuentes y mide lo recién publicado
    for _ in range(VUELTAS):  # hasta que no queda ninguna página por leer
        n = len(pedidas)
        time.sleep(pausa)
        cal = nc.calendario(RAIZ, ahora, cfg.empresas, cfg.imprevistos_fed, cuenta)
        if len(pedidas) == n:
            break
    return nt.para_movil(cal, ahora, nt.cargar_estado(RAIZ / "data" / "run" / "noticias.json"))


def main() -> None:
    p = argparse.ArgumentParser(description="Genera el calendario de noticias de la app del móvil")
    p.add_argument("salida", type=Path)
    p.add_argument("--fijas", action="store_true", help="solo las fechas oficiales guardadas, sin red")
    a = p.parse_args()
    d = generar(datetime.now(UTC), a.fijas)
    a.salida.write_text(json.dumps(d, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(d['citas'])} citas.")
    for f in d["fuentes"]:  # se ve en el registro de GitHub qué fuente falla
        print(f"{'FALLO' if f['error'] else 'bien ':5} {f['nombre']}: {f['error'] or 'leída ' + f['bajado_es']}")


if __name__ == "__main__":
    main()
