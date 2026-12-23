"""2.3.0 · Noticias que mueven el precio: junta lo que dice cada fuente en un solo calendario.

Lee las fuentes que tocan (noticias_fuentes.py y noticias_empresas.py), une la misma cita vista en varias, marca lo que
no está confirmado y dice qué fuente falla. Los avisos los decide noticias.py.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from apps.features import noticias_empresas as ne
from apps.features import noticias_fuentes as nf
from apps.features.hora_espana import MESES, dia_es, dia_ny, fecha_hora_es, hora_es
from apps.features.noticias_fuentes import FUTURO, PASADO, Bajador, Cita, Pagina, bajar, enumerar


def _ts(c: Cita) -> datetime:
    return datetime.fromisoformat(c["ts"])


# ---------------------------------------------------------------- unir la misma cita vista en varias fuentes
def _misma(a: Cita, b: Cita) -> bool:
    if a["tipo"] != b["tipo"]:
        return False
    seg = abs((_ts(a) - _ts(b)).total_seconds())
    if a["tipo"] in nf.UNICAS:
        return seg < 7 * 86400
    if a["tipo"] == "resultados":  # trimestrales: a menos de 45 días son los mismos
        return a["simbolo"] == b["simbolo"] and seg < 45 * 86400
    if a["tipo"] == "fed_presidente":
        return seg <= 5400 or (dia_ny(_ts(a)) == dia_ny(_ts(b)) and (a["hora_pendiente"] or b["hora_pendiente"]))
    return a.get("enlace") == b.get("enlace")


def juntar(citas: list[Cita]) -> list[Cita]:
    """Fecha y hora: las de la fuente oficial; si no hay, Forex Factory o Finnhub; y si no, la semilla. Si la oficial y
    otra no coinciden, se apunta en «conflicto». De los resultados de empresas solo se compara el día."""
    out: list[Cita] = []
    for c in sorted(citas, key=lambda c: (c["rango"], c["ts"])):
        o = next((x for x in out if _misma(x, c)), None)
        if o is None:
            out.append(json.loads(json.dumps(c)))
            continue
        if c["rango"] < 2:
            o["fuentes"] += [f for f in c["fuentes"] if f not in o["fuentes"]]
            a, b = _ts(o), _ts(c)
            distinta = dia_ny(a) != dia_ny(b) if c["tipo"] == "resultados" else abs((a - b).total_seconds()) >= 300
            if o["hora_pendiente"] and not c["hora_pendiente"]:
                o["ts"], o["hora_pendiente"] = c["ts"], False
            elif distinta and not c["hora_pendiente"] and c["tipo"] != "fed_presidente":
                hora = "" if c["tipo"] == "resultados" else f" a las {hora_es(b)}"
                o["conflicto"] = f"{c['fuentes'][0]} la pone el {dia_es(b)}{hora}"
        if c["datos"] and not o["datos"]:
            o["datos"] = c["datos"]
        for k in ("periodo", "estimacion", "enlace", "detalle", "quien"):
            if c.get(k) and not o.get(k):
                o[k] = c[k]
    for c in out:
        _nombrar(c)
        c["id"] = id_cita(c)
    return sorted(out, key=lambda c: c["ts"])


def _nombrar(c: Cita) -> None:
    """«IPC de diciembre», «PIB del 3.er trimestre (3.ª estimación)», «Habla el presidente de la Fed (Warsh)»."""
    p = str(c.get("periodo") or "")
    if c["tipo"] in ("ipc", "pce", "empleo") and re.fullmatch(r"\d{4}-\d{2}", p):
        base = {"ipc": "IPC", "pce": "Inflación PCE", "empleo": "Informe de empleo"}[c["tipo"]]
        c["nombre"] = f"{base} de {MESES[int(p[5:]) - 1]}"
    elif c["tipo"] == "pib":
        trimestre = {"1": " del 1.er trimestre", "2": " del 2.º trimestre", "3": " del 3.er trimestre",
                     "4": " del 4.º trimestre"}.get(p[-1:], "")
        c["nombre"] = "PIB" + trimestre + (f" ({c['estimacion']}.ª estimación)" if c.get("estimacion") else "")
    elif c["tipo"] == "fed_presidente" and c.get("quien"):
        c["nombre"] = f"Habla el presidente de la Fed ({c['quien']})"
    elif c["tipo"] == "fed_imprevisto" and c.get("detalle"):
        c["nombre"] = f"Comunicado de la Fed fuera de calendario: {c['detalle']}"


def id_cita(c: Cita) -> str:
    """Identificador estable: no cambia si la hora se corrige dentro del mismo día de Nueva York."""
    dia = dia_ny(_ts(c)).isoformat()
    if c["tipo"] == "resultados":
        return f"resultados:{c['simbolo']}:{dia}"
    if c["tipo"] == "fed_presidente":
        return f"fed_presidente:{dia}T{_ts(c):%H}"
    return f"{c['tipo']}:{c['ts'][:16]}" if c["tipo"] == "fed_imprevisto" else f"{c['tipo']}:{dia}"


# ---------------------------------------------------------------- qué se lee
@dataclass(frozen=True)
class Fuente:
    nombre: str
    que: str                                      # qué aporta
    si_falla: str                                 # qué se pierde: va en el aviso de fallo
    url: str
    paginas: tuple[Pagina, ...]
    valida: Callable[[str], bool]


def _de_empresa(root: Path, sym: str, empresa: str, ahora: datetime, todas: list[ne.Ficha]) -> Fuente:
    paginas = ne.paginas_empresa(root, sym, ahora, todas)
    anuncio = next((p.url for p in paginas if p.copia.startswith("anuncio-")), "")
    si_falla = f"ha anunciado el día de sus resultados y no he sabido leerlo: {anuncio}" if anuncio else \
        "si anuncia ahora el día de sus resultados, no me entero"
    return Fuente(f"Web de {empresa}", "día y salida de sus resultados", si_falla, ne.WEBS[sym].casa, paginas,
                  ne.es_canal)


def lista_fuentes(root: Path, ahora: datetime, empresas: dict[str, str], clave: str = "") -> dict[str, Fuente]:
    hoy = dia_ny(ahora)
    sig = (hoy.replace(day=1) + timedelta(days=32)).replace(day=1)
    fijas = "las fechas siguen saliendo de la última copia oficial; si cambian una, no me entero"
    fs = {
        "bls": Fuente("BLS", "fechas oficiales de IPC y empleo", fijas, "https://www.bls.gov/schedule/news_release/",
                      (Pagina("bls_ipc", nf.BLS_IPC, 43200), Pagina("bls_empleo", nf.BLS_EMPLEO, 43200)),
                      lambda t: bool(nf.citas_bls(t, "ipc"))),
        "bea": Fuente("BEA", "fechas oficiales de PIB e inflación PCE", fijas, "https://www.bea.gov/news/schedule",
                      (Pagina("bea", nf.BEA_ICS, 43200),), lambda t: bool(nf.citas_bea(t))),
        "fed": Fuente("Fed, reuniones", "decisión de tipos y rueda de prensa", fijas, nf.FED_CAL,
                      (Pagina("fed", nf.FED_CAL, 43200),), lambda t: bool(nf.reuniones_fed(t))),
        "fed_mes": Fuente("Fed, agenda del mes", "actas y discursos de su presidente",
                          "puede faltar un discurso del presidente de la Fed",
                          "https://www.federalreserve.gov/newsevents/calendar.htm",
                          tuple(Pagina(f"fed_{d:%Y-%m}", nf.FED_MES.format(a=d.year, m=nf.MESES_EN[d.month - 1]), 21600)
                                for d in (hoy, sig)),
                          lambda t: "Federal Reserve" in t and bool(re.search(rf"{nf.MES_RE} \d{{4}}", nf.plano(t)))),
        "ff": Fuente("Forex Factory", "previsto, anterior y confirmación de la hora (solo la semana en curso)",
                     "los avisos saldrán sin previsto ni anterior", "https://www.forexfactory.com/calendar",
                     (Pagina("forexfactory", nf.FF, 3600),), lambda t: bool(nf.lista_ff(t))),
        "fed_rss": Fuente("Fed, comunicados", "medidas fuera de calendario",
                          "no me entero de una decisión de urgencia de la Fed", nf.FED_RSS,
                          (Pagina("fed_rss", nf.FED_RSS, 300),), lambda t: bool(nf.comunicados_fed(t))),
    }
    todas = ne.fichas(root)
    fs |= {f"web_{sym}": _de_empresa(root, sym, e, ahora, todas) for sym, e in empresas.items() if sym in ne.WEBS}
    if clave and empresas:
        a, b = hoy - timedelta(days=30), hoy + FUTURO
        fs["finnhub"] = Fuente("Finnhub", "beneficio previsto y publicado de las empresas",
                               "los resultados de empresas saldrán sin previsto ni dato", "https://finnhub.io/",
                               tuple(Pagina(f"finnhub-{sym}", ne.FINNHUB.format(s=sym, a=a, b=b),
                                            ne.refresco_finnhub(root, sym, ahora, empresas)) for sym in empresas),
                               lambda t: '"earningsCalendar"' in t)
    return fs


def forex_factory(root: Path, ahora: datetime, bajador: Bajador = bajar) -> list[dict[str, Any]]:
    """Eventos de la semana para el resto de la pestaña «Semana», con la misma copia que usan los avisos (una sola
    petición por hora). Lanza OSError si no hay nada que enseñar."""
    c = nf.con_copia(root, "forexfactory", nf.FF, ahora, 3600, bajador, lambda t: bool(nf.lista_ff(t)))
    if not (eventos := nf.lista_ff(c["texto"])):
        raise OSError(c["error"])
    return eventos


def _limpiar(root: Path, ahora: datetime) -> None:
    """Borra las copias por día o por mes (resultados-NVDA_2026-11-17, fed_2026-12) de hace más de 90 días. Nunca antes
    de que un anuncio deje de valer: si no, se volvería a bajar en cada vuelta."""
    corte = f"{dia_ny(ahora) - ne.ANUNCIO_VALE - timedelta(days=10)}"
    for f in (root / "data" / "noticias").glob("*_20*.json"):
        if f.stem.partition("_")[2] < corte[:len(f.stem.partition("_")[2])]:
            f.unlink(missing_ok=True)


Leido = list[tuple[str, Pagina, dict[str, Any]]]  # (clave de la fuente, página, copia)


def _descargar(root: Path, ahora: datetime, fs: dict[str, Fuente], bajador: Bajador) -> Leido:
    """Lo que toca bajar va a la vez: una web lenta no retrasa los avisos. A la web de una empresa se le pide una sola
    página por vuelta, porque casi todas piden 10 s entre peticiones. La que acaba de fallar no gasta ese turno."""
    pag = [(clave, p, f) for clave, f in fs.items() for p in f.paginas]
    copias = [nf.copia_fresca(nf.leer_copia(root, p.copia), ahora, p.refresco) for _, p, _ in pag]
    tocan, turno = [], set()
    for i, (clave, p, _) in enumerate(pag):
        if copias[i] is None:
            web = urlsplit(p.url).hostname
            if nf.en_espera(root, p.copia, ahora, p.espera) or (clave.startswith("web_") and web in turno):
                copias[i] = nf.sin_pedir(root, p.copia)
            else:
                turno.add(web)
                tocan.append(i)
    if tocan:
        with ThreadPoolExecutor(max_workers=6) as ex:
            tareas = {i: ex.submit(nf.con_copia, root, p.copia, p.url, ahora, p.refresco, bajador,
                                   p.valida or f.valida, p.espera) for i in tocan for _, p, f in [pag[i]]}
        for i, t in tareas.items():
            copias[i] = t.result()
    return [(clave, p, c or {}) for (clave, p, _), c in zip(pag, copias, strict=True)]


# ---------------------------------------------------------------- estado de cada fuente
def _filas_fuentes(fs: dict[str, Fuente], leido: Leido) -> tuple[list[dict[str, Any]], list[str]]:
    """Cuándo se leyó cada fuente y si falla."""
    filas, errores = [], []
    for clave, f in fs.items():
        suyas = [(p, c) for k, p, c in leido if k == clave]
        # No es un fallo que aún no exista la agenda del mes que viene o la página de unos resultados («nota-»).
        malas = [c for p, c in suyas[:1 if clave == "fed_mes" else None] if c["error"] and p.copia[:5] != "nota-"]
        bajados = [c["bajado"] for p, c in suyas if c["bajado"] and not p.copia.startswith(("anuncio-", "nota-"))]
        error = None
        if malas:
            copia = f"uso la copia del {fecha_hora_es(min(bajados))}" if bajados else "nunca se ha podido leer"
            error = f"{malas[0]['error']}; {copia}"
            errores.append(f"{f.nombre}: {error}")
        filas.append({"clave": clave, "nombre": f.nombre, "que": f.que, "url": f.url, "si_falla": f.si_falla,
                      "bajado": min(bajados) if bajados else None, "error": error,
                      "falla_desde": min(c["falla_desde"] for c in malas).isoformat() if malas else None})
    return filas, errores


def _juntar_webs(filas: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Las webs de empresas que van bien, en una sola línea; las que fallan, cada una en la suya."""
    bien = [f for f in filas if f["clave"].startswith("web_") and not f["error"]]
    if len(bien) < 2:
        return filas
    una = {**bien[0], "clave": "webs", "nombre": f"Webs de {enumerar([f['nombre'][7:] for f in bien])}",
           "bajado": min((f["bajado"] for f in bien if f["bajado"]), default=None)}
    return [*(f for f in filas if f not in bien), una]


def no_cubre(empresas: dict[str, str], con_clave: bool, con_fecha: set[str]) -> list[str]:
    """Lo que no hay que esperar de los avisos. Se enseña en la pestaña «Semana» y en el móvil."""
    out = ["Noticias imprevistas en general (guerras, quiebras, hackeos, decisiones políticas): no hay una fuente "
           "gratuita y fiable. Solo se vigilan las medidas de la Fed fuera de calendario."]
    sin_web = [e for sym, e in empresas.items() if sym not in ne.WEBS]
    if sin_web and not con_clave:
        out.append(f"Resultados de {enumerar(sin_web)}: su web no se deja leer. Con la clave gratuita de Finnhub, sí.")
    if empresas and not con_clave:
        out.append("El beneficio previsto y el publicado de las empresas: el aviso lleva la nota oficial, no la cifra. "
                   "Con la clave gratuita de Finnhub, sí.")
    if faltan := [e for sym, e in empresas.items() if sym not in con_fecha and (sym in ne.WEBS or con_clave)]:
        out.append(f"Resultados sin fecha todavía: {enumerar(faltan)}. La anuncian entre 1 y 4 semanas antes.")
    return [*out, "Previsto y anterior de los datos de EE. UU.: solo para la semana en curso. Antes sale la fecha "
                  "oficial sin previsión.",
            "Los discursos del presidente de la Fed se conocen con pocos días de antelación."]


# ---------------------------------------------------------------- el calendario completo
def _todas(root: Path, ahora: datetime, empresas: dict[str, str], textos: dict[str, str | None],
           comunicados: list[dict[str, Any]]) -> list[Cita]:
    """Lo que dice cada fuente, ya unido. La semilla solo entra en los tipos cuya lista oficial no se ha podido leer."""
    oficiales = [*nf.citas_bls(textos.get("bls_ipc"), "ipc"), *nf.citas_bls(textos.get("bls_empleo"), "empleo"),
                 *nf.citas_bea(textos.get("bea")), *nf.citas_reuniones(nf.reuniones_fed(textos.get("fed")))]
    citas = [*nf.citas_ff(textos.get("forexfactory")), *oficiales]
    for tipo in nf.SEMILLA:
        if not any(c["tipo"] == tipo for c in oficiales):
            citas += nf.citas_semilla(tipo)
    for nombre, texto in textos.items():
        if m := re.fullmatch(r"fed_(\d{4})-(\d{2})", nombre):
            citas += nf.citas_fed_mes(texto, int(m.group(1)), int(m.group(2)))
        elif nombre.startswith("finnhub-"):
            citas += ne.citas_finnhub(texto, empresas)
    antes = ne.fichas(root)
    for sym in empresas:
        if sym in ne.WEBS:
            ne.aprender(root, sym, ahora, antes)
    citas += ne.citas_empresas(ne.vigentes(ne.fichas(root)), empresas)
    dias_fed = {dia_ny(_ts(c)) for c in citas if c["tipo"] == "fed_tipos"}
    return juntar([*citas, *nf.imprevistos(comunicados, dias_fed)])


def calendario(root: Path, ahora: datetime, empresas: dict[str, str] | None = None, imprevistos_fed: bool = True,
               bajador: Bajador = bajar) -> dict[str, Any]:
    """Todas las fuentes → citas de los últimos 60 días y de los próximos 45, ya unidas.
    Devuelve {"citas", "fuentes", "errores", "avisos", "no_cubre"}."""
    empresas = ne.EMPRESAS_DEF if empresas is None else empresas
    clave = nf.CLAVES["finnhub"] = nf.leer_clave(root)
    fs = lista_fuentes(root, ahora, empresas, clave)
    if not imprevistos_fed:
        fs.pop("fed_rss")
    leido = _descargar(root, ahora, fs, bajador)
    _limpiar(root, ahora)
    filas, errores = _filas_fuentes(fs, leido)
    textos = {p.copia: c["texto"] for _, p, c in leido}
    com = nf.comunicados_fed(textos.get("fed_rss"))
    citas = _todas(root, ahora, empresas, textos, com)

    avisos: list[str] = []
    fila_ff = next(f for f in filas if f["clave"] == "ff")
    ff_al_dia = fila_ff["bajado"] and ahora - datetime.fromisoformat(fila_ff["bajado"]) < timedelta(hours=12)
    semana = nf.semana_ff(textos.get("forexfactory")) if ff_al_dia else None
    paginas = {"BLS": ("bls",), "BEA": ("bea",), "Fed": ("fed", "fed_mes"), "Forex Factory": ("ff",),
               "Finnhub": ("finnhub",), **{f"web de {e}": (f"web_{sym}",) for sym, e in empresas.items()}}
    leidas = {n: min((f["bajado"] for f in filas if f["clave"] in claves and f["bajado"]), default=None)
              for n, claves in paginas.items()}
    for c in citas:
        c["leido"] = min((leidas[n] for n in c["fuentes"] if leidas.get(n)), default=None)
        ts = _ts(c)
        dia = dia_ny(ts)
        if c["rango"] == 2:  # semilla o regla: se da por buena salvo que Forex Factory cubra ese día y no la traiga
            c["provisional"] = c["tipo"] == "fed_actas" or bool(semana and semana[0] <= dia <= semana[1])
        elif c["tipo"] in nf.UNICAS and semana and semana[0] <= dia <= semana[1] \
                and "Forex Factory" not in c["fuentes"]:
            avisos.append(f"{c['nombre']}: Forex Factory no la trae esta semana; se usa la fecha oficial.")
        elif c["tipo"] == "resultados" and c["rango"] == 1 and ts > ahora:  # Finnhub pone fechas estimadas
            c["provisional"] = ts - ahora > timedelta(days=7)
            c["momento"] += "; fecha según Finnhub, sin confirmar en la web de la empresa"
        if c.get("conflicto"):
            avisos.append(f"{c['nombre']}: {c['conflicto']}; se usa la fecha oficial.")
        documento = {"fed_tipos": "FOMC statement", "fed_actas": "Minutes of the Federal Open Market"}.get(c["tipo"])
        for x in com:  # enlace al documento oficial cuando ya ha salido
            if documento and not c.get("enlace") and dia_ny(x["ts"]) == dia and documento in x["titulo"]:
                c["enlace"] = x["enlace"]
    citas = [c for c in citas if ahora - PASADO <= _ts(c) <= ahora + FUTURO]
    con_fecha = {c["simbolo"] for c in citas if c["tipo"] == "resultados" and _ts(c) > ahora}
    return {"citas": citas, "fuentes": _juntar_webs(filas), "errores": errores, "avisos": avisos,
            "no_cubre": no_cubre(empresas, bool(clave), con_fecha)}


def fechas_fijas() -> dict[str, Any]:
    """Todas las fechas oficiales guardadas, sin red. Es la lista de reserva que lleva dentro la app del móvil."""
    citas = juntar([c for tipo in nf.SEMILLA for c in nf.citas_semilla(tipo)])
    for c in citas:
        c["provisional"] = c["tipo"] == "fed_actas"
    return {"citas": citas, "fuentes": [], "errores": [], "avisos": [], "no_cubre": no_cubre({}, False, set())}
