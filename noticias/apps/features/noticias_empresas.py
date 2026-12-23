"""2.3.0 · Resultados de las empresas grandes de la lista, contados por ellas mismas (los avisos, en noticias.py).

El día sale de donde lo anuncia cada empresa, entre 1 y 4 semanas antes: su canal de notas de prensa y su agenda de
actos (WEBS). Cuando publican, de ahí salen la hora real y el enlace a la nota oficial; donde no ponen la hora, vale la
primera vez que se ve la nota si se estaba mirando. Comprobado desde el PC de casa el 23-12-2026: se dejan leer todas
menos Tesla (403). Nasdaq, que las trae juntas, también responde 403.
Opcional: con una clave gratuita de Finnhub (FINNHUB_API_KEY en .env) salen además el beneficio por acción previsto y el
publicado, y el día de Tesla. Ese día es una estimación: si la empresa no lo confirma, solo vale a menos de una semana.
"""

from __future__ import annotations

import html as _html
import json
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from apps.features.hora_espana import dia_ny, hora_es, ny_a_utc
from apps.features.noticias_fuentes import (
    MES_RE,
    PASADO,
    Cita,
    Pagina,
    cita,
    guardar,
    leer_copia,
    no_estaba,
    num_mes,
    plano,
    un_dato,
)

EMPRESAS_DEF = {"NVDA": "Nvidia", "AAPL": "Apple", "MSFT": "Microsoft", "AMZN": "Amazon", "GOOGL": "Alphabet",
                "META": "Meta", "TSLA": "Tesla", "COIN": "Coinbase", "MSTR": "Strategy"}
FINNHUB = "https://finnhub.io/api/v1/calendar/earnings?symbol={s}&from={a}&to={b}"
# Lo que lee la portada para inversores de Apple para enseñar su próximo acto: los cinco últimos, también los pasados.
APPLE_AGENDA = ("https://investor.apple.com/feed/Event.svc/GetEventList?LanguageId=1&bodyType=0&eventDateFilter=3"
                "&eventSelection=3&excludeSelection=1&includeFinancialReports=false&includePresentations=false"
                "&includePressReleases=false&pageNumber=0&pageSize=5&sortOperator=1&tagList=&year=-1")
APPLE_CHARLA = "https://www.apple.com/investor/earnings-call/"  # donde se escucha su conferencia


@dataclass(frozen=True)
class Web:
    """Canales que la empresa ofrece para leerse con programas: su agenda de actos y sus notas de prensa."""
    canales: tuple[str, ...]
    hora_exacta: bool = True  # las notas traen la hora de salida; las de Strategy, solo el día
    estreno: Callable[[date], str] | None = None  # página de los resultados de ese día: no existe hasta que salen
    agenda: str = ""          # agenda de actos en datos, con el día y la hora de cada conferencia (Apple)

    @property
    def casa(self) -> str:
        return f"https://{urlsplit(self.agenda or self.canales[0]).hostname}"


def _q4(web: str) -> tuple[str, ...]:
    return f"{web}/rss/event.aspx", f"{web}/rss/pressrelease.aspx"


def _de_microsoft(dia: date) -> str:
    """Su año fiscal empieza en julio: lo que publica en enero de 2027 es el 2.º trimestre de 2027."""
    q = (dia.month - 1) // 3  # 0 = de enero a marzo
    return ("https://www.microsoft.com/en-us/Investor/earnings/"
            f"FY-{dia.year + (q == 3)}-Q{(q + 1) % 4 + 1}/press-release-webcast")


def _de_apple(dia: date) -> str:
    """La nota de su sala de prensa siempre se llama igual. Lo que publica de enero a marzo es su primer trimestre."""
    q = ("first", "second", "third", "fourth")[(dia.month - 1) // 3]
    return f"https://www.apple.com/newsroom/{dia:%Y/%m}/apple-reports-{q}-quarter-results/"


# Tesla no está: ir.tesla.com responde 403 a los programas. Nvidia lleva dos canales de notas: el de su web para
# inversores solo guarda 10 y el de su sala de prensa, 20.
WEBS: dict[str, Web] = {
    "NVDA": Web((*_q4("https://investor.nvidia.com"), "https://nvidianews.nvidia.com/cats/press_release.xml")),
    "AAPL": Web(("https://www.apple.com/newsroom/rss-feed.rss",), estreno=_de_apple, agenda=APPLE_AGENDA),
    "AMZN": Web(_q4("https://ir.aboutamazon.com")),
    "GOOGL": Web(_q4("https://abc.xyz")),
    "META": Web(_q4("https://investor.atmeta.com")),
    "COIN": Web(_q4("https://investor.coinbase.com")),
    "MSFT": Web(("https://news.microsoft.com/source/search/earnings+press+release/feed/rss2/",), estreno=_de_microsoft),
    "MSTR": Web(("https://www.strategy.com/press",), False),
}
_TRIMESTRE = r"\b(?:(?:first|second|third|fourth|[1-4](?:st|nd|rd|th))[ -]quarter|Q[1-4])\b"
_ANUNCIA = re.compile(r"(?=.*\b(?:results|earnings)\b).*(?:sets conference call|to webcast|announces? date of|"
                      r"\bto announce\b|earnings release date)", re.I)
_PUBLICA = re.compile(rf"{_TRIMESTRE}.*\b(?:results|earnings)\b|\b(?:results|earnings)\b.*{_TRIMESTRE}|"
                      r"\bearnings press release available\b", re.I)
# La página ya trae los resultados: «results for the quarter ended…» (Microsoft) o «results for its fiscal 2026 fourth
# quarter ended…» (Apple).
_ESTRENADA = re.compile(r"\bresults for (?:the|its) [\w ]*quarter ended\b", re.I)
_HORA_US = r"(\d{1,2})(?::(\d{2}))? ?([ap])\.?m\.?,? ?(PT|ET|Pacific|Eastern)"
_DIA_US = rf"\b(Mon|Tues|Wednes|Thurs|Fri)day,? {MES_RE}\.? (\d{{1,2}})(?:st|nd|rd|th)?(?:,? (\d{{4}}))?"
ANUNCIO_VALE = timedelta(days=80)  # ninguna anuncia sus resultados con más antelación
RECIEN = timedelta(minutes=5)      # el día de los resultados se mira cada 2 min


# ---------------------------------------------------------------- lectores (reciben el texto: se prueban sin red)
def notas(texto: str | None) -> list[dict[str, Any]]:
    """Entradas de un canal RSS o Atom, o de la página de notas de Strategy («/press/titulo-de-la-nota_10-08-2026»):
    {"titulo", "enlace", "ts", "cuerpo"}. El cuerpo va sin limpiar; muchas veces viene vacío."""
    out: list[dict[str, Any]] = []
    for item in re.findall(r"<(?:item|entry)\b[^>]*>(.*?)</(?:item|entry)>", texto or "", flags=re.S):
        def campo(nombre: str, item: str = item) -> str:
            m = re.search(rf"<{nombre}\b[^>]*>(.*?)</{nombre}>", item, flags=re.S)
            return re.sub(r"<!\[CDATA\[|\]\]>", "", m.group(1)).strip() if m else ""
        atom = re.search(r"<link\b[^>]*\bhref=\"([^\"]+)\"", item)
        cuando = campo("pubDate") or campo("published") or campo("updated")
        try:
            ts = parsedate_to_datetime(cuando) if "," in cuando else datetime.fromisoformat(cuando)
        except (TypeError, ValueError):
            continue
        out.append({"titulo": plano(_html.unescape(campo("title"))), "ts": ts.astimezone(UTC),
                    "enlace": _html.unescape(campo("link") or (atom.group(1) if atom else "")),
                    "cuerpo": campo("description") + " " + campo("content:encoded") + " " + campo("content")})
    if not out:
        for ruta, titulo, m, d, a in re.findall(r"\"(/press/([a-z0-9-]+)_(\d\d)-(\d\d)-(20\d\d))\"", texto or ""):
            try:
                ts = ny_a_utc(date(int(a), int(m), int(d)), 16, 0)
            except ValueError:
                continue
            out.append({"titulo": titulo.replace("-", " "), "ts": ts, "cuerpo": "",
                        "enlace": f"https://www.strategy.com{ruta}"})
    return out


def dia_anunciado(texto: str, anunciado: date) -> date | None:
    """Día en que la empresa dice que publica: «…on Wednesday, Oct. 28, 2026». Se exige el día de la semana y que cuadre
    con la fecha: así no se confunde con el cierre del trimestre («ended October 25, 2026»). Sin año, el siguiente."""
    for m in re.finditer(_DIA_US, texto, re.I):
        if not re.search(r"results|earnings|conference call", texto[max(0, m.start() - 400):m.start()], re.I):
            continue
        for a in ([int(m.group(4))] if m.group(4) else [anunciado.year, anunciado.year + 1]):
            try:
                d = date(a, num_mes(m.group(2)), int(m.group(3)))
            except ValueError:
                continue
            if f"{d:%A}".lower().startswith(m.group(1).lower()) and timedelta(0) <= d - anunciado <= ANUNCIO_VALE:
                return d
    return None


def horas_anunciadas(texto: str) -> tuple[str, str]:
    """(hora de salida, hora de la conferencia) en hora de Nueva York, «HH:MM»; «» si no lo dice."""
    def hora(m: re.Match[str] | None) -> str:
        if not m:
            return ""
        h = int(m.group(1)) % 12 + (12 if m.group(3).lower() == "p" else 0) + (3 if m.group(4)[0] in "Pp" else 0)
        return f"{h:02d}:{int(m.group(2) or 0):02d}" if h < 24 else ""
    sale = hora(re.search(rf"\bat approximately {_HORA_US}", texto, re.I))
    if not sale and re.search(r"(before|prior to) (the )?(U\.S\. )?(financial |stock )?markets? opens?|pre-?market",
                              texto, re.I):
        sale = "07:00"
    charla = r"(?:conference call|webinar|webcast|question (?:&|and) answer session|Q&A)"
    return sale, hora(re.search(rf"{charla}[^!?]{{0,220}}?\bat {_HORA_US}", texto, re.I))


def acto_anunciado(titulo: str) -> date | None:
    """Agenda de actos: «2/24/2027 : NVIDIA 4th Quarter FY27 Financial Results» (mes/día/año) → el día."""
    m = re.match(r"(\d{1,2})/(\d{1,2})/(20\d\d) ?: ?(.*)", titulo)
    if not m or not _PUBLICA.search(m.group(4)):
        return None
    try:
        return date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
    except ValueError:
        return None


def agenda_apple(texto: str | None) -> list[tuple[date, str]]:
    """(día, hora de la conferencia en Nueva York) de cada acto de resultados: «"StartDate":"11/02/2026 14:00:00",
    "TimeZone":"PT","Title":"FY 26 Fourth Quarter Results"». Unas veces la escriben en hora de California y otras no."""
    try:
        filas = json.loads(texto or "{}")["GetEventListResult"]
    except (ValueError, KeyError, TypeError):
        return []
    out = []
    for x in filas or []:
        m = re.match(r"(\d\d/\d\d/20\d\d) (\d\d):(\d\d)", str(x.get("StartDate")))
        if m and (dia := acto_anunciado(f"{m.group(1)} : {x.get('Title')}")):
            h = int(m.group(2)) + {"PT": 3, "ET": 0}.get(str(x.get("TimeZone")), 24)
            out.append((dia, f"{h}:{m.group(3)}" if 16 <= h < 24 else ""))  # siempre es tras el cierre
    return out


# ---------------------------------------------------------------- fichas: lo que se sabe de cada resultado
# data/noticias/resultados-SYM_DÍA.json. Se guarda aparte porque el anuncio puede desaparecer de la web de la empresa
# antes de que llegue el día. «leidos» son los anuncios de los que ya se ha sacado la fecha; «mirado», la última vez que
# se miró y los resultados aún no estaban (para saber a qué hora salen donde la web no la dice).
Ficha = dict[str, str]
_FICHA = ("simbolo", "dia", "anunciado", "leidos", "hora", "conferencia", "enlace", "mirado", "publicado", "nota")


def _iso(t: datetime) -> str:
    return t.astimezone(UTC).isoformat(timespec="seconds")


def _a_hora(dia: date | str, hhmm: str) -> datetime:
    """«2026-10-28» y «16:20» de Nueva York → instante. Sin hora, el cierre de Wall Street."""
    h, m = (int(x) for x in (hhmm or "16:00").split(":"))
    return ny_a_utc(date.fromisoformat(str(dia)), h, m)


def fichas(root: Path) -> list[Ficha]:
    out = []
    for f in sorted((root / "data" / "noticias").glob("resultados-*_20*.json")):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
            date.fromisoformat(d["dia"])
            out.append({k: str(d.get(k, "")) for k in _FICHA})
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    return out


def vigentes(todas: list[Ficha]) -> dict[str, list[Ficha]]:
    """Por empresa. Si cambia el día vale el último anuncio: no hay dos resultados en menos de 45 días."""
    out: dict[str, list[Ficha]] = {}
    for d in sorted(todas, key=lambda d: d["anunciado"], reverse=True):
        dia, suyas = date.fromisoformat(d["dia"]), out.setdefault(d["simbolo"], [])
        if all(abs((dia - date.fromisoformat(x["dia"])).days) > 45 for x in suyas):
            suyas.append(d)
    return out


def _anotar(root: Path, sym: str, dia: date, leido: str = "", **datos: str) -> None:
    """Crea o completa una ficha. Lo que ya se sabía no se pisa, salvo «anunciado» y «mirado» si son más nuevos."""
    f = root / "data" / "noticias" / f"resultados-{sym}_{dia}.json"
    try:
        antes = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        antes = {}
    d = {**dict.fromkeys(_FICHA, ""), **antes, "simbolo": sym, "dia": str(dia)}
    d.update({k: v for k, v in datos.items() if v and (not d[k] or (k in ("anunciado", "mirado") and v > d[k]))})
    if leido and leido not in d["leidos"]:
        d["leidos"] = f"{d['leidos']} {leido}".strip()
    if d != antes:
        guardar(f, json.dumps(d, ensure_ascii=False))


def _hasta(ns: list[dict[str, Any]], ahora: datetime, vale: timedelta) -> list[dict[str, Any]]:
    """Las notas de los últimos `vale` días. Una con fecha de más tarde todavía no cuenta."""
    return [n for n in ns if timedelta(minutes=-1) <= ahora - n["ts"] < vale]


def _anuncios(ns: list[dict[str, Any]], leidos: str, ahora: datetime) -> list[dict[str, Any]]:
    """Notas que anuncian el día de unos resultados y de las que aún no se ha sacado la fecha."""
    return [n for n in _hasta(ns, ahora, ANUNCIO_VALE) if _ANUNCIA.search(n["titulo"]) and _iso(n["ts"]) not in leidos]


def _hora_salida(ts: datetime) -> datetime:
    """Abc.xyz escribe las 13:01 de California como si fueran de Nueva York. Ninguna publica con la bolsa abierta: si
    con tres horas más cae tras el cierre, es eso."""
    dia, bien = dia_ny(ts), ts + timedelta(hours=3)
    return bien if ts < ny_a_utc(dia, 16, 0) <= bien < ny_a_utc(dia, 19, 0) and ts >= ny_a_utc(dia, 9, 30) else ts


def _de_agenda(root: Path, sym: str, ahora: datetime) -> None:
    """Próximos resultados según la agenda de actos de Apple. Si cambia el día, vale el de la última lectura."""
    copia, hoy = leer_copia(root, f"web-{sym}-a"), dia_ny(ahora)
    for dia, hora in agenda_apple(copia["texto"]):
        if timedelta(0) <= dia - hoy < ANUNCIO_VALE:
            _anotar(root, sym, dia, anunciado=copia["bajado"], enlace=APPLE_CHARLA, conferencia=hora)


def _sale(n: dict[str, Any]) -> bool:
    """¿La nota son los resultados mismos, no el anuncio de su fecha?"""
    return bool(_PUBLICA.search(n["titulo"])) and not _ANUNCIA.search(n["titulo"])


def _recien(mirado: str, visto: str) -> str:
    """Hora de salida donde la web no la dice: cuando se ve por primera vez, si 5 min antes aún no estaba."""
    if not mirado or not timedelta(0) < datetime.fromisoformat(visto) - datetime.fromisoformat(mirado) <= RECIEN:
        return ""
    return visto


def _de_estreno(root: Path, sym: str, url: str, x: Ficha) -> None:
    """Página de los resultados de ese día. La de Microsoft sale antes que la nota de su sala de prensa; la de Apple es
    la propia nota, por si su canal tarda en traerla."""
    copia, dia = leer_copia(root, f"nota-{sym}_{x['dia']}"), date.fromisoformat(x["dia"])
    if copia["texto"]:
        _anotar(root, sym, dia, nota=url, publicado=_recien(x["mirado"], copia["bajado"]))
    elif cuando := no_estaba(root, f"nota-{sym}_{x['dia']}"):
        _anotar(root, sym, dia, mirado=_iso(cuando))


def aprender(root: Path, sym: str, ahora: datetime, todas: list[Ficha]) -> None:
    """Apunta en sus fichas lo que la empresa anuncia (qué día publica) y, cuando salen, la hora y la nota oficial."""
    web, hoy, suyas = WEBS[sym], dia_ny(ahora), {x["dia"]: x for x in todas if x["simbolo"] == sym}
    leidos = " ".join(x["leidos"] for x in suyas.values())
    for x in suyas.values():
        if web.estreno and not x["nota"]:
            _de_estreno(root, sym, web.estreno(date.fromisoformat(x["dia"])), x)
    for i in range(len(web.canales)):
        copia = leer_copia(root, f"web-{sym}-{i}")
        ns = notas(copia["texto"])
        for n in _anuncios(ns, leidos, ahora):
            cuando = dia_ny(n["ts"])
            pagina = leer_copia(root, f"anuncio-{sym}_{cuando}")["texto"]
            for t in (plano(_html.unescape(n["cuerpo"])), plano(pagina)):
                if dia := dia_anunciado(t, cuando):
                    sale, charla = horas_anunciadas(t)
                    _anotar(root, sym, dia, _iso(n["ts"]), anunciado=_iso(n["ts"]), hora=sale, conferencia=charla,
                            enlace=n["enlace"])
                    break
        for n in sorted(_hasta(ns, ahora, ANUNCIO_VALE), key=lambda n: n["ts"]):  # la primera que sale pone la hora
            if (dia := acto_anunciado(n["titulo"])) and abs(dia - hoy) < ANUNCIO_VALE:
                _anotar(root, sym, dia, anunciado=_iso(n["ts"]), enlace=n["enlace"])
            elif _sale(n) and ahora - n["ts"] < PASADO:
                dia, ts = dia_ny(n["ts"]), _hora_salida(n["ts"])
                if not web.hora_exacta:
                    publicado = _recien(suyas.get(str(dia), {}).get("mirado", ""), copia["bajado"])
                else:
                    publicado = _iso(ts) if ts <= ahora + timedelta(minutes=1) else ""
                _anotar(root, sym, dia, anunciado=_iso(n["ts"]), nota=n["enlace"], publicado=publicado)
        if not web.hora_exacta and str(hoy) in suyas and copia["bajado"] and \
                not any(_sale(n) and dia_ny(n["ts"]) == hoy for n in ns):
            _anotar(root, sym, hoy, mirado=copia["bajado"])
    if web.agenda:
        _de_agenda(root, sym, ahora)


# ---------------------------------------------------------------- citas
def _de_resultados(sym: str, empresa: str, ts: datetime, fuente: str, rango: int, momento: str) -> Cita:
    c = cita("resultados", ts, fuente, rango, hora_aprox=True, simbolo=sym, empresa=empresa, momento=momento)
    c["nombre"], c["corto"] = f"Resultados de {empresa}", empresa
    if sym in ("COIN", "MSTR"):
        c["explica"] += "; su negocio depende de bitcoin"
    return c


def citas_empresas(conocidas: dict[str, list[Ficha]], empresas: dict[str, str]) -> list[Cita]:
    """Resultados anunciados por la propia empresa. Hasta que salen, la hora es aproximada: el cierre de Wall Street
    o la que diga ella; después, la de la nota oficial."""
    out = []
    for sym, empresa in empresas.items():
        for d in conocidas.get(sym, []):
            ts = _a_hora(d["dia"], d["hora"])
            momento = "tras el cierre de Wall Street" if ts >= _a_hora(d["dia"], "16:00") else \
                "antes de abrir Wall Street"
            if d["hora"] > "16:00":
                momento += f", hacia las {hora_es(ts)} según la empresa"
            c = _de_resultados(sym, empresa, ts, f"web de {empresa}", 0, momento)
            if d["conferencia"]:
                c["conferencia"] = hora_es(_a_hora(d["dia"], d["conferencia"]))
            if d["publicado"]:
                c.update({"ts": d["publicado"], "hora_aprox": False, "momento": ""})
            if d["nota"]:  # ya han salido
                c.update({"salio": True, "enlace": d["nota"], "fuente_real": f"web de {empresa}"})
            elif d["enlace"]:
                c["enlace"] = d["enlace"]
            out.append(c)
    return out


def citas_finnhub(texto: str | None, empresas: dict[str, str]) -> list[Cita]:
    """Calendario de Finnhub: día, si es antes de abrir («bmo») o tras el cierre («amc») y beneficio por acción
    ajustado, previsto y publicado."""
    try:
        filas = json.loads(texto or "{}").get("earningsCalendar") or []
    except (ValueError, AttributeError):
        return []
    out = []
    for r in filas:
        try:
            sym, dia = str(r["symbol"]).upper(), date.fromisoformat(str(r["date"]))
        except (KeyError, TypeError, ValueError):
            continue
        if sym not in empresas:
            continue
        antes = r.get("hour") == "bmo"
        c = _de_resultados(sym, empresas[sym], ny_a_utc(dia, 7 if antes else 16, 0), "Finnhub", 1,
                           "antes de abrir Wall Street" if antes else "tras el cierre de Wall Street")
        previsto, real = (f"${v:.2f}" if isinstance(v, int | float) else ""
                          for v in (r.get("epsEstimate"), r.get("epsActual")))
        c["datos"].append(un_dato("EPS", previsto, "", real, nombre="Beneficio por acción"))
        out.append(c)
    return out


# ---------------------------------------------------------------- qué páginas hay que leer y cada cuánto
def es_canal(t: str) -> bool:
    return bool(re.search(r"<(rss|feed)\b", t[:3000]))


def paginas_empresa(root: Path, sym: str, ahora: datetime, todas: list[Ficha]) -> tuple[Pagina, ...]:
    """Las notas, cada 3 h: el canal de Nvidia solo guarda las 10 últimas, y en una feria las publica en un rato. El día
    de sus resultados, cada 2 min desde que toca hasta que salen (a las 3 h, cada hora). La agenda de actos, cada 12 h.
    Si una nota anuncia fecha y el canal no la trae, también la página de esa nota."""
    web, suyas = WEBS[sym], [x for x in todas if x["simbolo"] == sym]
    esperas = {x["dia"]: ahora - _a_hora(x["dia"], x["hora"]) for x in suyas if not x["nota"]}
    esperas = {d: e for d, e in esperas.items() if timedelta(minutes=-2) <= e < timedelta(hours=36)}
    prisa = 10800 if not esperas else 120 if min(esperas.values()) < timedelta(hours=3) else 3600
    leidos = " ".join(x["leidos"] for x in suyas)
    out = [Pagina(f"nota-{sym}_{d}", web.estreno(date.fromisoformat(d)), 30 * 86400,
                  lambda t: bool(_ESTRENADA.search(plano(t))), prisa) for d in esperas if web.estreno]
    for i, url in enumerate(web.canales):
        if url.endswith("/event.aspx"):  # la agenda puede estar vacía: solo trae actos futuros
            out.append(Pagina(f"web-{sym}-{i}", url, 43200, es_canal, 3600))
        else:
            out.append(Pagina(f"web-{sym}-{i}", url, prisa, lambda t: bool(notas(t)), 3600 if prisa > 120 else 300))
        for n in _anuncios(notas(leer_copia(root, f"web-{sym}-{i}")["texto"]), leidos, ahora):
            cuando = dia_ny(n["ts"])
            if not dia_anunciado(plano(_html.unescape(n["cuerpo"])), cuando):
                out.append(Pagina(f"anuncio-{sym}_{cuando}", n["enlace"], 30 * 86400,
                                  lambda t, c=cuando: dia_anunciado(plano(t), c) is not None, 3600))
    if web.agenda:
        out.append(Pagina(f"web-{sym}-a", web.agenda, 43200, lambda t: bool(agenda_apple(t)), 3600))
    return tuple(out)


def refresco_finnhub(root: Path, sym: str, ahora: datetime, empresas: dict[str, str]) -> int:
    """Cada 12 h; el día de los resultados, cada 10 min desde que toca hasta que trae el dato (a las 4 h, cada hora)."""
    citas = citas_finnhub(leer_copia(root, f"finnhub-{sym}")["texto"], empresas)
    esperas = [ahora - datetime.fromisoformat(c["ts"]) for c in citas if not c["datos"][0]["real"]]
    falta = [e for e in esperas if timedelta(0) <= e < timedelta(hours=36)]
    return 43200 if not falta else 600 if min(falta) < timedelta(hours=4) else 3600
