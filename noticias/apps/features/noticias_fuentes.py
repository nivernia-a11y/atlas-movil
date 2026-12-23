"""2.3.0 · Noticias que mueven el precio: de dónde salen las fechas y los datos de la Fed y de EE. UU.

Fuentes, todas gratuitas y sin clave (comprobadas el 23-12-2026 desde el PC de casa):
  - BLS (bls.gov/schedule/news_release/cpi.htm y empSit.htm): fechas oficiales de IPC e informe de empleo, todo 2027.
  - BEA (calendario .ics de bea.gov): fechas oficiales de PIB e inflación PCE, todo 2027.
  - Fed (fomccalendars.htm): reuniones; decisión a las 14:00 y rueda de prensa a las 14:30 de Nueva York del 2.º día.
    Agenda del mes (newsevents/AAAA-mes.htm): actas y discursos de su presidente. Comunicados: press_monetary.xml.
  - Forex Factory (JSON público de la semana en curso): confirma la hora y trae el previsto y el anterior.
  - Dato real: API pública del BLS (IPC y empleo), nota de prensa del BEA (PCE y PIB; FRED si la nota cambia de forma)
    y comunicado de la Fed (tipo de interés).
Los resultados de empresas están en noticias_empresas.py; juntar todas las fuentes, en noticias_calendario.py.

Reglas para no equivocar una hora ni inventar una fecha:
  - Manda la fuente oficial; si otra dice algo distinto se enseña la diferencia («conflicto»).
  - Si una fuente oficial no responde se usa la última copia guardada y, si nunca se pudo leer, SEMILLA: las fechas
    oficiales de 2027 leídas a mano el 23-12-2026. Una fecha que solo está en la semilla o que sale de una regla se
    marca «provisional» si Forex Factory cubre ese día y no la trae.
  - Una página de bloqueo o de error nunca pisa la copia buena (cada fuente tiene su comprobación).
Cada fuente guarda su copia en data/noticias/ con la hora en que se bajó. Solo biblioteca estándar.
"""

from __future__ import annotations

import gzip
import html as _html
import json
import re
import threading
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

from apps.features.hora_espana import dia_ny, ny_a_utc

FF = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"
BLS_IPC = "https://www.bls.gov/schedule/news_release/cpi.htm"
BLS_EMPLEO = "https://www.bls.gov/schedule/news_release/empSit.htm"
BEA_ICS = "https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics"
FED_CAL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
FED_MES = "https://www.federalreserve.gov/newsevents/{a}-{m}.htm"
FED_RSS = "https://www.federalreserve.gov/feeds/press_monetary.xml"
FED_NOTA = "https://www.federalreserve.gov/newsevents/pressreleases/monetary{d}a.htm"
BLS_API = "https://api.bls.gov/publicAPI/v1/timeseries/data/"
BEA_PCE = "https://www.bea.gov/news/{a}/personal-income-and-outlays-{mes}-{ref}"
BEA_PIB = "https://www.bea.gov/data/gdp/gross-domestic-product"
FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={s}"
BTC_1M = "https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1m&startTime={t}&limit=61"
UA = {"User-Agent": "Mozilla/5.0 (compatible; Atlas/2.1; uso personal)", "Accept-Language": "en-US,en;q=0.8",
      "Accept": "text/html,application/json,text/calendar,application/xml,*/*"}

PASADO, FUTURO = timedelta(days=60), timedelta(days=45)  # lo que abarca el calendario (marcas del gráfico y próxima)
MESES_EN = ("january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
            "november", "december")

Cita = dict[str, Any]


def enumerar(partes: list[str]) -> str:
    """«Meta», «Meta y Apple», «Meta, Apple y Tesla»."""
    return partes[0] if len(partes) == 1 else ", ".join(partes[:-1]) + " y " + partes[-1] if partes else ""


# ---------------------------------------------------------------- tipos de cita y qué suele significar cada dato
@dataclass(frozen=True)
class Tipo:
    clave: str
    nombre: str
    corto: str            # para la cabecera y las marcas del gráfico
    importancia: str      # «máxima» o «alta»
    explica: str          # qué es, en media frase
    mayor: str = ""       # qué suele significar un dato MAYOR que el previsto (sobre economía y tipos, no el precio)
    menor: str = ""


TIPOS: dict[str, Tipo] = {t.clave: t for t in (
    Tipo("fed_tipos", "Decisión de tipos de la Fed", "Fed: tipos", "máxima",
         "la Fed fija el tipo de interés de EE. UU., lo que cuesta el dinero",
         "política más dura de lo esperado, dinero más caro", "política más suave de lo esperado, dinero más barato"),
    Tipo("fed_rueda", "Rueda de prensa de la Fed", "Fed: rueda", "máxima",
         "su presidente explica la decisión; lo que diga de los próximos meses suele pesar más que la decisión"),
    Tipo("fed_actas", "Actas de la Fed", "Actas Fed", "alta",
         "el detalle de la última reunión: qué piensa cada parte sobre los tipos"),
    Tipo("fed_presidente", "Habla el presidente de la Fed", "Habla la Fed", "alta",
         "solo pesa si da pistas nuevas sobre los tipos"),
    Tipo("fed_imprevisto", "Comunicado de la Fed fuera de calendario", "Fed: imprevisto", "máxima",
         "la Fed publica algo que no estaba previsto"),
    Tipo("ipc", "IPC (inflación)", "IPC", "alta",
         "cuánto suben los precios en EE. UU.; la subyacente quita energía y alimentos",
         "más inflación de la esperada, suele apuntar a tipos más altos",
         "menos inflación de la esperada, suele apuntar a tipos más bajos"),
    Tipo("pce", "Inflación PCE", "PCE", "alta", "la medida de inflación que más mira la Fed",
         "más inflación de la esperada, suele apuntar a tipos más altos",
         "menos inflación de la esperada, suele apuntar a tipos más bajos"),
    Tipo("empleo", "Informe de empleo", "Empleo", "alta", "empleos creados en el mes, tasa de paro y sueldos",
         "más empleo o sueldos de lo esperado, suele apuntar a tipos más altos (el paro, al revés)",
         "menos empleo o sueldos de lo esperado, suele apuntar a tipos más bajos (el paro, al revés)"),
    Tipo("pib", "PIB", "PIB", "alta", "cuánto crece la economía de EE. UU., a ritmo anual",
         "más crecimiento del esperado, suele apuntar a tipos más altos",
         "menos crecimiento del esperado, suele apuntar a tipos más bajos"),
    Tipo("resultados", "Resultados", "Resultados", "alta",
         "beneficio del trimestre; su previsión suele pesar tanto como el dato",
         "la empresa ha ganado más de lo esperado", "la empresa ha ganado menos de lo esperado"),
)}
UNICAS = ("ipc", "pce", "empleo", "pib", "fed_tipos", "fed_rueda", "fed_actas")  # nunca hay dos en la misma semana

# Título de Forex Factory → tipo de cita.
FF_TIPOS: tuple[tuple[str, str], ...] = (
    (r"FOMC Press Conference", "fed_rueda"),
    (r"FOMC (Meeting )?Minutes", "fed_actas"),
    (r"Federal Funds Rate|FOMC Statement|FOMC Economic Projections", "fed_tipos"),
    (r"Fed Chair(man|woman)?\b.*\b(Speaks|Testifies)", "fed_presidente"),
    (r"^(Core )?CPI\b", "ipc"),
    (r"PCE Price Index", "pce"),
    (r"^Non-Farm Employment Change|^Unemployment Rate|^Average Hourly Earnings", "empleo"),
    (r"\bGDP q/q", "pib"),
)
# Título de Forex Factory → cómo se enseña. Sirve también de clave para buscar el dato real.
DATOS_ES = {
    "CPI m/m": "IPC mensual", "CPI y/y": "IPC anual", "Core CPI m/m": "IPC subyacente mensual",
    "Core CPI y/y": "IPC subyacente anual", "PCE Price Index m/m": "PCE mensual", "PCE Price Index y/y": "PCE anual",
    "Core PCE Price Index m/m": "PCE subyacente mensual", "Core PCE Price Index y/y": "PCE subyacente anual",
    "Non-Farm Employment Change": "Empleos creados", "Unemployment Rate": "Tasa de paro",
    "Average Hourly Earnings m/m": "Sueldo por hora, mensual", "GDP q/q": "PIB, ritmo anual",
    "Advance GDP q/q": "PIB, ritmo anual", "Prelim GDP q/q": "PIB, ritmo anual", "Final GDP q/q": "PIB, ritmo anual",
    "Federal Funds Rate": "Tipo de interés (tope del rango)",
}
ESTIMACION = {"advance": 1, "initial": 1, "prelim": 2, "second": 2, "updated": 2, "final": 3, "third": 3}
# Lo que se busca al publicarse si Forex Factory no trajo la cita (sale sin previsto ni anterior).
DATOS_BASE = {"ipc": ("CPI m/m", "Core CPI m/m", "CPI y/y"), "pce": ("PCE Price Index m/m", "Core PCE Price Index m/m"),
              "empleo": ("Non-Farm Employment Change", "Unemployment Rate"), "pib": ("GDP q/q",),
              "fed_tipos": ("Federal Funds Rate",)}

# Fechas oficiales leídas el 23-12-2026 en bls.gov, bea.gov y federalreserve.gov. Solo se usan si la fuente en vivo
# no se ha podido leer nunca; se enseñan como «copia del 23-12-2026».
SEMILLA_LEIDA = "23-12-2026"
SEMILLA: dict[str, str] = {
    "ipc": "2027-01-13 2027-02-11 2027-03-10 2027-04-13 2027-05-12 2027-06-10 2027-07-14 2027-08-11 2027-09-14 "
           "2027-10-14 2027-11-10 2027-12-10",
    "empleo": "2027-01-08 2027-02-05 2027-03-05 2027-04-02 2027-05-07 2027-06-04 2027-07-02 2027-08-06 2027-09-03 "
              "2027-10-08 2027-11-05 2027-12-03",
    "pib": "2026-12-23 2027-01-28 2027-02-25 2027-03-31 2027-04-29 2027-05-27 2027-06-25 2027-07-29 2027-08-25 "
           "2027-09-30 2027-10-28 2027-11-24 2027-12-22",
    "pce": "2026-12-23 2027-01-28 2027-02-25 2027-03-31 2027-04-29 2027-05-27 2027-06-25 2027-07-29 2027-08-25 "
           "2027-09-30 2027-10-28 2027-11-24 2027-12-22",
    "fed_tipos": "2026-07-29 2026-09-16 2026-10-28 2026-12-09 2027-01-27 2027-03-17 2027-04-28 2027-06-09 "
                 "2027-07-28 2027-09-15 2027-11-17",
}
HORA_NY = {"ipc": (8, 30), "empleo": (8, 30), "pib": (8, 30), "pce": (8, 30), "fed_tipos": (14, 0),
           "fed_rueda": (14, 30), "fed_actas": (14, 0)}
OFICIAL = {"ipc": "BLS", "empleo": "BLS", "pib": "BEA", "pce": "BEA", "fed_tipos": "Fed", "fed_rueda": "Fed",
           "fed_actas": "Fed"}


# ---------------------------------------------------------------- red y copias locales
CLAVES: dict[str, str] = {}  # clave de Finnhub leída de .env; va en una cabecera para que no salga en ningún registro


def leer_clave(root: Path) -> str:
    """FINNHUB_API_KEY de .env, o «». Se mira en cada vuelta: al ponerla no hay que reiniciar Atlas."""
    try:
        lineas = (root / ".env").read_text(encoding="utf-8-sig").splitlines()
    except (OSError, ValueError):
        return ""
    return next((x.split("=", 1)[1].strip(" \t\"'") for x in lineas if x.startswith("FINNHUB_API_KEY=")), "")


def bajar(url: str, timeout: float = 15.0, datos: bytes | None = None, json_ct: bool = False) -> bytes:
    h = {**UA, "Content-Type": "application/json"} if json_ct else UA
    if url.startswith("https://finnhub.io/"):
        h = {**h, "X-Finnhub-Token": CLAVES.get("finnhub", "")}
    req = urllib.request.Request(url, data=datos, headers=h)  # noqa: S310 - solo URLs de estos módulos
    with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310
        b = r.read(8_000_000)
    return gzip.decompress(b) if b[:2] == b"\x1f\x8b" else b  # hay webs que comprimen aunque no se les pida


Bajador = Callable[..., bytes]
ESPERA_FALLO = 300  # tras un fallo no se insiste antes de 5 min
NO_TRAE = "la página no trae lo que tenía que traer"
_FALLOS: dict[str, dict[str, Any]] = {}  # copia → {"desde": primer fallo seguido, "ultimo": último intento, "error"}


def guardar(f: Path, texto: str) -> None:
    """Escritura atómica. En Windows puede fallar si el otro proceso la está leyendo: ya se guardará a la próxima."""
    tmp = f.with_name(f"{f.name}.{threading.get_ident()}.tmp")
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(texto, encoding="utf-8")
        tmp.replace(f)
    except OSError:
        tmp.unlink(missing_ok=True)


def leer_copia(root: Path, nombre: str) -> dict[str, Any]:
    """Última copia guardada: {"texto", "bajado"}; los dos None si no hay."""
    try:
        d = json.loads((root / "data" / "noticias" / f"{nombre}.json").read_text(encoding="utf-8"))
        return {"texto": str(d["texto"]), "bajado": datetime.fromisoformat(d["bajado"]).isoformat()}
    except (OSError, ValueError, KeyError, TypeError):
        return {"texto": None, "bajado": None}


def copia_fresca(c: dict[str, Any], ahora: datetime, refresco: int) -> dict[str, Any] | None:
    """La copia, si es de hace menos de `refresco` segundos."""
    if not c["bajado"] or not 0 <= (ahora - datetime.fromisoformat(c["bajado"])).total_seconds() < refresco:
        return None
    return {**c, "error": None, "falla_desde": None}


def sin_pedir(root: Path, nombre: str) -> dict[str, Any]:
    """La última copia, sin pedir nada: a esa web ya se le ha pedido otra página en esta vuelta."""
    fallo = _FALLOS.get(str(root / "data" / "noticias" / f"{nombre}.json"), {})
    return {**leer_copia(root, nombre), "error": fallo.get("error"), "falla_desde": fallo.get("desde")}


def no_estaba(root: Path, nombre: str) -> datetime | None:
    """Última vez que se pidió esa página y todavía no existía o no traía lo que se busca. Una caída de la web o de la
    red no cuenta: no se sabe si estaba."""
    fallo = _FALLOS.get(str(root / "data" / "noticias" / f"{nombre}.json"), {})
    return fallo["ultimo"] if fallo.get("error") in ("error 404", NO_TRAE) else None


def en_espera(root: Path, nombre: str, ahora: datetime, espera: int) -> bool:
    """¿Falló hace menos de `espera` segundos? Entonces todavía no toca volver a pedirla."""
    fallo = _FALLOS.get(str(root / "data" / "noticias" / f"{nombre}.json"))
    return bool(fallo) and 0 <= (ahora - fallo["ultimo"]).total_seconds() < espera


def con_copia(root: Path, nombre: str, url: str, ahora: datetime, refresco: int, bajador: Bajador = bajar,
              valida: Callable[[str], bool] = bool, espera: int = ESPERA_FALLO) -> dict[str, Any]:
    """Texto de la fuente con copia en data/noticias/<nombre>.json; no se vuelve a pedir antes de `refresco` segundos
    (tras un fallo, `espera`). `valida` rechaza lo que no es la fuente (bloqueo o error): no pisa la copia buena.
    Devuelve {"texto", "bajado", "error", "falla_desde"}: si falla se usa la copia y se dice."""
    f = root / "data" / "noticias" / f"{nombre}.json"
    copia = leer_copia(root, nombre)
    if fresca := copia_fresca(copia, ahora, refresco):
        return fresca
    fallo = _FALLOS.get(str(f))
    if not fallo or not en_espera(root, nombre, ahora, espera):
        try:
            nuevo = bajador(url).decode("utf-8", "replace")
            if not valida(nuevo):
                raise ValueError(NO_TRAE)
        except Exception as e:  # noqa: BLE001 - sin red, bloqueada o página cambiada: se usa la copia
            motivo = f"error {e.code}" if isinstance(e, urllib.error.HTTPError) else \
                str(e) if type(e) is ValueError else "sin respuesta"
            fallo = {"desde": fallo["desde"] if fallo else ahora, "ultimo": ahora, "error": motivo}
            _FALLOS[str(f)] = fallo
        else:
            _FALLOS.pop(str(f), None)
            bajado = ahora.astimezone(UTC).isoformat(timespec="seconds")
            guardar(f, json.dumps({"bajado": bajado, "url": url, "texto": nuevo}, ensure_ascii=False))
            return {"texto": nuevo, "bajado": bajado, "error": None, "falla_desde": None}
    return {**copia, "error": fallo["error"], "falla_desde": fallo["desde"]}


@dataclass(frozen=True)
class Pagina:
    copia: str                                    # nombre de su copia en data/noticias/
    url: str
    refresco: int                                 # cada cuántos segundos se vuelve a pedir
    valida: Callable[[str], bool] | None = None   # si no vale la de su fuente
    espera: int = ESPERA_FALLO                    # y tras un fallo


# ---------------------------------------------------------------- cifras
def _cifra(s: Any) -> str:
    """«0.2%» → «0,2 %»; «50K» → «50 mil»; «$1.23» → «1,23 $»; «($0.10)» → «−0,10 $»; vacío o «N/A» → «»."""
    t = str(s or "").strip()
    if not re.search(r"\d", t):
        return ""
    neg = t.startswith("(") and t.endswith(")")
    dolar = "$" in t
    t = t.strip("()").replace("$", "").replace(",", "").replace(".", ",").replace("-", "−")
    t = re.sub(r"(\d)\s*%", r"\1 %", t)
    t = re.sub(r"(\d)\s*K\b", r"\1 mil", t)
    t = re.sub(r"(\d)\s*M\b", r"\1 millones", t)
    return ("−" if neg else "") + t + (" $" if dolar else "")


def _num(s: Any) -> float | None:
    """Número de una cifra tal como la da la fuente (o ya en castellano), para comparar real y previsto."""
    t = str(s or "").replace("−", "-")
    m = re.search(r"-?\d+(?:[.,]\d+)?", t.replace("$", "").strip("( )"))
    if not m:
        return None
    v = float(m.group(0).replace(",", "."))
    v *= 1e3 if re.search(r"\d\s*(K\b|mil\b)", t) else 1e6 if re.search(r"\d\s*(M\b|millones)", t) else 1
    return -v if t.strip().startswith("(") else v


def un_dato(titulo: str, previsto: Any = "", anterior: Any = "", real: Any = "", nombre: str = "") -> dict[str, Any]:
    return {"titulo": titulo, "nombre": nombre or DATOS_ES.get(titulo, titulo), "previsto": _cifra(previsto),
            "anterior": _cifra(anterior), "real": _cifra(real)}


def comparar(d: dict[str, Any]) -> str | None:
    """«mayor», «menor» o «igual» (real frente a previsto); None si falta alguno."""
    r, p = _num(d.get("real")), _num(d.get("previsto"))
    if r is None or p is None:
        return None
    return "igual" if abs(r - p) < 1e-9 else "mayor" if r > p else "menor"


# ---------------------------------------------------------------- lectores (reciben el texto: se prueban sin red)
def cita(tipo: str, ts: datetime, fuente: str, rango: int = 0, **extra: Any) -> Cita:
    """rango: 0 = fuente oficial en vivo, 1 = Forex Factory o Finnhub, 2 = semilla o regla (si no hay nada mejor)."""
    t = TIPOS[tipo]
    return {"tipo": tipo, "nombre": t.nombre, "corto": t.corto, "importancia": t.importancia, "explica": t.explica,
            "ts": ts.astimezone(UTC).isoformat(timespec="seconds"), "fuentes": [fuente], "rango": rango, "datos": [],
            "hora_aprox": False, "hora_pendiente": False, "provisional": rango == 2, **extra}


def _trozos(h: str | None) -> list[str]:
    """Textos de una página en el orden en que salen, sin etiquetas ni espacios de más."""
    h = re.sub(r"(?is)<(script|style)\b.*?</\1\s*>|<!--.*?-->", " ", h or "")
    limpio = (re.sub(r"\s+", " ", _html.unescape(x)).strip() for x in re.split(r"<[^>]*>", h))
    return [re.sub(r"[\u2010-\u2015]", "-", t) for t in limpio if t]


def plano(h: str | None) -> str:
    return " ".join(_trozos(h))


MES_RE = r"(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|" \
       r"Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
_MES3 = [m[:3] for m in MESES_EN]


def num_mes(nombre: str) -> int:
    return _MES3.index(nombre[:3].lower()) + 1


def _mes_antes(periodo: str, n: int = 1) -> str:
    a, m = (int(x) for x in periodo.split("-"))
    t = a * 12 + m - 1 - n
    return f"{t // 12}-{t % 12 + 1:02d}"


def tipo_ff(titulo: str) -> str | None:
    return next((clave for patron, clave in FF_TIPOS if re.search(patron, titulo, flags=re.I)), None)


def lista_ff(texto: str | None) -> list[dict[str, Any]]:
    try:
        d = json.loads(texto or "[]")
    except ValueError:
        return []
    return [e for e in d if isinstance(e, dict)] if isinstance(d, list) else []


def citas_ff(texto: str | None) -> list[Cita]:
    """Forex Factory: solo EE. UU. y solo los tipos pedidos. Trae previsto y anterior, no el dato real. Una hora
    00:00 significa «sin hora»: se dice que está por confirmar en vez de avisar de madrugada."""
    out: dict[tuple[str, str], Cita] = {}
    for e in lista_ff(texto):
        titulo = str(e.get("title", "")).strip()
        tipo = tipo_ff(titulo)
        if not tipo or str(e.get("country", "")).upper() != "USD":
            continue
        try:
            t = datetime.fromisoformat(str(e["date"]))
            ts = t.astimezone(UTC) if t.tzinfo else ny_a_utc(t.date(), t.hour, t.minute)
        except (KeyError, ValueError):
            continue
        sin_hora = t.hour == t.minute == 0
        c = out.setdefault((tipo, ts.isoformat()), cita(tipo, ny_a_utc(t.date(), 9, 0) if sin_hora else ts,
                                                       "Forex Factory", 1, hora_pendiente=sin_hora))
        if tipo == "fed_presidente":
            c["quien"] = re.sub(r"^Fed Chair(man|woman)?\s*|\s+(Speaks|Testifies).*$", "", titulo, flags=re.I).strip()
        elif tipo == "pib":
            c["estimacion"] = ESTIMACION.get(titulo.split()[0].lower())
        if titulo in DATOS_ES:  # el comunicado y las previsiones de la Fed no traen cifra
            c["datos"].append(un_dato(titulo, e.get("forecast"), e.get("previous")))
    return list(out.values())


def semana_ff(texto: str | None) -> tuple[date, date] | None:
    """Primer y último día (de Nueva York) que trae el fichero de Forex Factory."""
    dias = []
    for e in lista_ff(texto):
        try:
            dias.append(datetime.fromisoformat(str(e["date"])).date())
        except (KeyError, ValueError):
            continue
    return (min(dias), max(dias)) if dias else None


def citas_bls(texto: str | None, tipo: str) -> list[Cita]:
    """Tabla oficial del BLS: «December 2026 | Jan. 13, 2027 | 08:30 AM» (mes del dato, día y hora de salida)."""
    out = []
    fila = rf"\b{MES_RE}\.? (\d{{4}}) {MES_RE}\.? (\d{{1,2}}), (\d{{4}}) (\d{{1,2}}):(\d{{2}}) ([AP])\.?M"
    for m in re.finditer(fila, plano(texto)):
        hh = int(m.group(6)) % 12 + (12 if m.group(8) == "P" else 0)
        try:
            dia = date(int(m.group(5)), num_mes(m.group(3)), int(m.group(4)))
        except ValueError:
            continue
        out.append(cita(tipo, ny_a_utc(dia, hh, int(m.group(7))), "BLS",
                        periodo=f"{m.group(2)}-{num_mes(m.group(1)):02d}"))
    return out


def leer_ics(texto: str | None) -> list[dict[str, Any]]:
    """VEVENT → {"resumen", "ts"}. Horas en UTC («Z») o de Nueva York; sin hora, o con otra zona, o cancelados: se
    saltan (no se inventa la hora)."""
    out: list[dict[str, Any]] = []
    ev: dict[str, tuple[str, str]] = {}
    for ln in re.sub(r"\r?\n[ \t]", "", texto or "").splitlines():
        if ln.startswith("BEGIN:VEVENT"):
            ev = {}
        elif ln.startswith("END:VEVENT"):
            par, v = ev.get("DTSTART", ("", ""))
            m = re.match(r"(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})\d{0,2}(Z?)$", v)
            zona = re.search(r"TZID=\"?([^;:\"]+)", par)
            de_ny = zona is None or re.search(r"New_York|US-Eastern|Eastern", zona.group(1))
            if m and (m.group(6) or de_ny) and ev.get("STATUS", ("", ""))[1].upper() != "CANCELLED":
                a, mes, d, hh, mm = (int(x) for x in m.groups()[:5])
                ts = datetime(a, mes, d, hh, mm, tzinfo=UTC) if m.group(6) else ny_a_utc(date(a, mes, d), hh, mm)
                resumen = re.sub(r"\\([,;])", r"\1", ev.get("SUMMARY", ("", ""))[1]).strip()
                out.append({"resumen": _html.unescape(resumen), "ts": ts})
            ev = {}
        elif ":" in ln:
            k, v = ln.split(":", 1)
            nombre, _, par = k.partition(";")
            ev.setdefault(nombre.upper(), (par, v.strip()))
    return out


def citas_bea(texto: str | None) -> list[Cita]:
    """PIB nacional (las tres estimaciones; no «GDP by State/County») e ingresos y gastos personales (inflación PCE)."""
    out = []
    for e in leer_ics(texto):
        r = e["resumen"]
        pib = re.search(r"\b(?:GDP|Gross Domestic Product)\b.*?\b(Advance|Initial|Second|Updated|Third)\b.*?Estimate",
                        r, re.I)
        pce = re.search(rf"Personal Income and Outlays(?:, {MES_RE} (\d{{4}}))?", r, re.I)
        if pib:
            q = re.search(r"(\d)(?:st|nd|rd|th) Quarter(?: and Year)? (\d{4})", r, re.I)
            out.append(cita("pib", e["ts"], "BEA", estimacion=ESTIMACION[pib.group(1).lower()],
                            **({"periodo": f"{q.group(2)}-T{q.group(1)}"} if q else {})))
        elif pce:
            out.append(cita("pce", e["ts"], "BEA",
                            **({"periodo": f"{pce.group(2)}-{num_mes(pce.group(1)):02d}"} if pce.group(2) else {})))
    return out


def reuniones_fed(texto: str | None) -> list[date]:
    """Segundo día de cada reunión (el de la decisión). La página lista «2027 FOMC Meetings» y debajo mes y días
    («January 26-27», «Apr/May 30-1»). No cuentan las fechas sueltas («Released February 18»), los rangos con año
    («January 25-26, 2028», una nota al pie) ni las reuniones sin decisión: canceladas o «Strategy Meeting»."""
    out: set[date] = set()
    partes = re.split(r"(\d{4}) FOMC Meetings", plano(texto))
    for i in range(1, len(partes) - 1, 2):
        t = partes[i + 1]
        for m in re.finditer(rf"\b{MES_RE}(?:/{MES_RE})? (\d{{1,2}}) ?- ?(\d{{1,2}})\b\*?(?! ?, \d{{4}})", t):
            detras = t[m.end():m.end() + 60]
            if re.match(r"\W*(Monetary Policy )?(Strategy Meeting|cancell?ed|unscheduled|notation vote)", detras, re.I):
                continue
            try:
                out.add(date(int(partes[i]), num_mes(m.group(2) or m.group(1)), int(m.group(4))))
            except ValueError:
                continue
    return sorted(out)


def citas_reuniones(dias: list[date], fuente: str = "Fed", rango: int = 0) -> list[Cita]:
    """Decisión y rueda de prensa de cada reunión y, tres semanas después, sus actas. Lo de las actas es la norma
    de la Fed: queda provisional hasta que las confirma la agenda del mes o Forex Factory."""
    out = []
    for d in dias:
        out.append(cita("fed_tipos", ny_a_utc(d, *HORA_NY["fed_tipos"]), fuente, rango))
        out.append(cita("fed_rueda", ny_a_utc(d, *HORA_NY["fed_rueda"]), fuente, rango))
        out.append(cita("fed_actas", ny_a_utc(d + timedelta(days=21), *HORA_NY["fed_actas"]), "Fed", 2,
                        momento="fecha según la norma de la Fed: tres semanas después de la decisión"))
    return out


def _presidente(txt: list[str]) -> str | None:
    """Apellido si la entrada es un acto del presidente («Speech - Chairman Kevin Warsh»); None si es de otro."""
    for i, t in enumerate(txt[:2]):
        m = re.match(r"(?:[\w ]{3,40} ?- ?)?Chair(?:man|woman)?(?: (?!for\b)(.+))?$", t)
        if m:
            nombre = (m.group(1) or (txt[i + 1] if len(txt) > i + 1 else "")).split(",")[0].split()
            return nombre[-1] if nombre else ""
    return None


def citas_fed_mes(texto: str | None, anio: int, mes: int) -> list[Cita]:
    """Agenda mensual de la Fed. Cada entrada es: hora, («Watch Live»), título, tema, lugar y, al final, el día solo.
    De los discursos solo interesan los del presidente («Speech - Chairman …»), no los de los vicepresidentes."""
    out: list[Cita] = []
    hora: tuple[int, int] | None = None
    txt: list[str] = []
    for t in _trozos(texto):
        h = re.fullmatch(r"(?:(\d{1,2}):(\d{2}) ?([ap])\.? ?m\.?|(noon))", t, re.I)
        if h:
            hora = (12, 0) if h.group(4) else (int(h.group(1)) % 12 + (12 if h.group(3).lower() == "p" else 0),
                                               int(h.group(2)))
            txt = []
        elif hora and re.fullmatch(r"\d{1,2}", t):
            txt = [x for x in txt if not re.match(r"Watch Live", x, re.I)]
            todo, quien = " ".join(txt), _presidente(txt)
            tipo = ("fed_actas" if todo.startswith("FOMC Minutes") else
                    "fed_rueda" if todo.startswith("FOMC Press Conference") else
                    "fed_tipos" if todo.startswith("FOMC Meeting") and not re.search(r"cancel|strategy", todo, re.I)
                    else "fed_presidente" if quien is not None else None)
            try:
                ts = ny_a_utc(date(anio, mes, int(t)), *hora)
            except ValueError:
                tipo = None
            if tipo:
                out.append(cita(tipo, ts, "Fed", **({"quien": quien} if quien else {})))
            hora = None
        elif hora:
            txt.append(t)
    return out


def comunicados_fed(xml: str | None) -> list[dict[str, Any]]:
    """Comunicados de política monetaria de la Fed: {"titulo", "enlace", "ts"}, del más nuevo al más viejo."""
    out = []
    for item in re.findall(r"<item\b[^>]*>(.*?)</item>", xml or "", flags=re.S):
        campos = {n: _html.unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", v)).strip()
                  for n, v in re.findall(r"<(title|link|pubDate)>(.*?)</\1>", item, flags=re.S)}
        try:
            ts = parsedate_to_datetime(campos["pubDate"]).astimezone(UTC)
        except (KeyError, TypeError, ValueError):
            continue
        if campos.get("title"):
            out.append({"titulo": campos["title"], "enlace": campos.get("link", ""), "ts": ts})
    return out


# Lo que la Fed publica en su canal de política monetaria y no es una medida: actas, calendarios, previsiones, normas…
_RUTINA = re.compile(r"\bminutes\b|beige book|\bschedules?\b|calendar|survey|\breports?\b|projections|longer-run|"
                     r"task forces?|proposal|\bcomments?\b|public input|anniversary|conference|nominat|appoint|swear|"
                     r"sworn|\boath\b|final rule|frequently asked|term sheet|illustrative", re.I)


def imprevistos(comunicados: list[dict[str, Any]], reuniones: set[date]) -> list[Cita]:
    """Comunicados de política monetaria de la Fed en un día sin reunión, salvo los de trámite. Se avisa de todo lo que
    no se reconoce como trámite: salen uno o dos al mes, y callarse una medida de urgencia es peor que uno de más."""
    if not reuniones:  # sin saber qué días hay reunión, mejor callar que dar una falsa alarma
        return []
    return [cita("fed_imprevisto", c["ts"], "Fed", enlace=c["enlace"], detalle=c["titulo"]) for c in comunicados
            if dia_ny(c["ts"]) not in reuniones and not _RUTINA.search(c["titulo"])]


def citas_semilla(tipo: str) -> list[Cita]:
    """Fechas oficiales leídas el 23-12-2026, con el periodo de cada dato (siempre el mes o el trimestre anterior)."""
    dias = [date.fromisoformat(d) for d in SEMILLA[tipo].split()]
    fuente = f"{OFICIAL[tipo]} (copia del {SEMILLA_LEIDA})"
    if tipo == "fed_tipos":
        return citas_reuniones(dias, fuente, 2)
    out = []
    for d in dias:
        mes = f"{d.year}-{d.month:02d}"
        extra: dict[str, Any] = {"periodo": _mes_antes(mes)}
        if tipo == "pib":  # enero, abril, julio y octubre traen la 1.ª estimación; los dos meses siguientes, 2.ª y 3.ª
            t = (d.year * 12 + d.month - 1) // 3 - 1
            extra = {"periodo": f"{t // 4}-T{t % 4 + 1}", "estimacion": (d.month - 1) % 3 + 1}
        out.append(cita(tipo, ny_a_utc(d, *HORA_NY[tipo]), fuente, 2, **extra))
    return out


# ---------------------------------------------------------------- dato real al publicarse
BLS_SERIES = {  # título de Forex Factory → (serie del BLS, cálculo)
    "CPI m/m": ("CUSR0000SA0", "mm"), "Core CPI m/m": ("CUSR0000SA0L1E", "mm"),
    "CPI y/y": ("CUUR0000SA0", "yy"), "Core CPI y/y": ("CUUR0000SA0L1E", "yy"),
    "Non-Farm Employment Change": ("CES0000000001", "dif"), "Unemployment Rate": ("LNS14000000", "nivel"),
    "Average Hourly Earnings m/m": ("CES0500000003", "mm"),
}
FRED_SERIES = {"PCE Price Index m/m": ("PCEPI", "mm"), "Core PCE Price Index m/m": ("PCEPILFE", "mm"),
               "PCE Price Index y/y": ("PCEPI", "yy"), "Core PCE Price Index y/y": ("PCEPILFE", "yy")}


def calcular(obs: dict[str, float], periodo: str, modo: str) -> float | None:
    """Cifra del `periodo` («AAAA-MM»): nivel, diferencia con el mes anterior o variación en % mensual o anual.
    None si falta alguno de los dos meses (no se compara con otro mes)."""
    v = obs.get(periodo)
    if v is None or modo == "nivel":
        return v
    antes = obs.get(_mes_antes(periodo, 12 if modo == "yy" else 1))
    if not antes:
        return None
    return v - antes if modo == "dif" else 100 * (v / antes - 1)


def formato_real(titulo: str, v: float) -> str:
    if "Employment Change" in titulo:
        return _cifra(f"{round(v)}K")
    return _cifra(f"{round(v, 1) + 0.0:.1f}%")


def obs_bls(texto: str) -> dict[str, dict[str, float]]:
    """Respuesta de la API del BLS → {serie: {«AAAA-MM»: valor}}. «Results» viene como objeto o como lista."""
    res = json.loads(texto).get("Results") or {}
    out: dict[str, dict[str, float]] = {}
    for r in res if isinstance(res, list) else [res]:
        for s in r.get("series") or []:
            filas = out.setdefault(str(s.get("seriesID", "")), {})
            for d in s.get("data") or []:
                if re.fullmatch(r"M(0[1-9]|1[0-2])", str(d.get("period", ""))):
                    try:
                        filas[f"{d['year']}-{d['period'][1:]}"] = float(d["value"])
                    except (KeyError, ValueError):
                        continue
    return out


def obs_fred(texto: str) -> dict[str, float]:
    """CSV público de FRED: «observation_date,SERIE» y una línea por mes."""
    out = {}
    for ln in texto.splitlines()[1:]:
        fecha, _, v = ln.partition(",")
        try:
            out[fecha[:7]] = float(v)
        except ValueError:
            continue
    return out


_CAMBIO = r"(?:also )?(increased|rose|decreased|fell|declined|was unchanged|remained unchanged)(?: by)?( less than)?" \
          r"(?: ([\d.]+) percent)?"


def _cambio(g: tuple[str | None, str | None, str | None]) -> float | None:
    verbo, menos_de, n = g
    if "unchanged" in str(verbo) or menos_de:
        return 0.0
    if not n:
        return None
    return float(n.rstrip(".")) * (-1 if verbo in ("decreased", "fell", "declined") else 1)


def pce_del_bea(html: str, periodo: str) -> dict[str, float]:
    """Cifras de inflación PCE de la nota de prensa del BEA. {} si la nota no es la del mes `periodo`.
    Frases reales: «From the preceding month, the PCE price index for November increased 0.1 percent. Excluding food
    and energy, the PCE price index increased 0.2 percent.»"""
    t = plano(html)
    mes = MESES_EN[int(periodo[5:]) - 1].capitalize()
    out: dict[str, float] = {}
    for clave, frase in (("m/m", rf"preceding month, the PCE price index for {mes} {_CAMBIO}"),
                         ("y/y", rf"one year ago, the PCE price index for {mes} {_CAMBIO}")):
        m = re.search(frase, t)
        if not m:
            continue
        sub = re.match(rf"[^.]*?\. Excluding food and energy, the PCE price index {_CAMBIO}", t[m.end():])
        for titulo, x in ((f"PCE Price Index {clave}", m), (f"Core PCE Price Index {clave}", sub)):
            v = _cambio(x.groups()) if x else None
            if v is not None:
                out[titulo] = v
    return out


def pib_del_bea(html: str, dia: date) -> float | None:
    """Ritmo anual del PIB en la página fija del BEA, solo si «Current release» ya es la de hoy (`dia`)."""
    t = plano(html)
    f = re.search(rf"Current release ?: ?{MES_RE} (\d{{1,2}}), (\d{{4}})", t, re.I)
    m = re.search(r"\(GDP\) (increased|decreased) at an annual rate of ([\d.]+) percent in the \w+ quarter of \d{4}", t)
    if not f or not m or date(int(f.group(3)), num_mes(f.group(1)), int(f.group(2))) != dia:
        return None
    return float(m.group(2)) * (-1 if m.group(1) == "decreased" else 1)


def tipo_del_comunicado(html: str) -> float | None:
    """Tope del rango en el comunicado de la Fed: «…by 1/4 percentage point to 4 to 4-1/4 percent» → 4,25."""
    m = re.search(r"target range for the federal funds rate (?:by [\d\-/ ]+ percentage points?,? )?(?:at|to) "
                  r"([\d\-/]+) to ([\d\-/]+) percent", plano(html))
    if not m:
        return None
    n = re.fullmatch(r"(?:(\d+)(?:-|$))?(?:(\d+)/(\d+))?", m.group(2))
    if not n or not n.group(0):
        return None
    return int(n.group(1) or 0) + (int(n.group(2)) / int(n.group(3)) if n.group(2) else 0)


def periodo_de(c: Cita) -> str:
    """Mes del dato: el que dice la fuente oficial o, si no lo dice, el anterior a la publicación."""
    p = str(c.get("periodo") or "")
    return p if re.fullmatch(r"\d{4}-\d{2}", p) else _mes_antes(f"{dia_ny(datetime.fromisoformat(c['ts'])):%Y-%m}")


def _leer(bajador: Bajador, url: str) -> str:
    """Página o «»: un documento que aún no está publicado no es un error."""
    try:
        return bajador(url).decode("utf-8", "replace")
    except Exception:  # noqa: BLE001 - 404 hasta que sale, o sin red: se vuelve a intentar en la vuelta siguiente
        return ""


def dato_real(c: Cita, bajador: Bajador = bajar) -> bool:
    """Rellena c["datos"][i]["real"] con la fuente oficial. True si ya están todos los que se pueden saber.
    No inventa: si la fuente todavía no tiene el periodo nuevo, se queda vacío."""
    if c["tipo"] not in DATOS_BASE:
        return True
    c["datos"] = c["datos"] or [un_dato(t) for t in DATOS_BASE[c["tipo"]]]  # sin Forex Factory, sale sin previsto
    faltan = [d for d in c["datos"] if not d["real"]]
    if not faltan:
        return True
    dia, per = dia_ny(datetime.fromisoformat(c["ts"])), periodo_de(c)
    valores: dict[str, float | None] = {}
    if c["tipo"] in ("ipc", "empleo"):
        c["fuente_real"] = "BLS"
        series = sorted({BLS_SERIES[d["titulo"]][0] for d in faltan if d["titulo"] in BLS_SERIES})
        cuerpo = json.dumps({"seriesid": series, "startyear": str(int(per[:4]) - 1), "endyear": per[:4]}).encode()
        obs = obs_bls(bajador(BLS_API, 20.0, cuerpo, True).decode("utf-8", "replace"))
        for d in faltan:
            serie, modo = BLS_SERIES.get(d["titulo"], ("", ""))
            valores[d["titulo"]] = calcular(obs.get(serie, {}), per, modo)
    elif c["tipo"] == "pce":
        url = BEA_PCE.format(a=dia.year, mes=MESES_EN[int(per[5:]) - 1], ref=per[:4])
        valores = dict(pce_del_bea(_leer(bajador, url), per))
        c["fuente_real"] = "BEA"
        if valores:
            c["enlace"] = url
        for d in faltan:  # la nota aún no está o cambió la redacción: el índice que publica FRED
            if valores.get(d["titulo"]) is None and d["titulo"] in FRED_SERIES:
                serie, modo = FRED_SERIES[d["titulo"]]
                v = calcular(obs_fred(_leer(bajador, FRED_CSV.format(s=serie))), per, modo)
                if v is not None:
                    valores[d["titulo"]], c["fuente_real"] = v, "FRED"
    elif c["tipo"] == "pib":
        c["fuente_real"], c["enlace"] = "BEA", BEA_PIB
        v = pib_del_bea(_leer(bajador, BEA_PIB), dia)
        valores = {d["titulo"]: v for d in faltan}
    else:
        url = FED_NOTA.format(d=f"{dia:%Y%m%d}")
        c["fuente_real"] = "Fed"
        v = tipo_del_comunicado(_leer(bajador, url))
        if v is not None:
            valores["Federal Funds Rate"], c["enlace"] = v, url
    for d in faltan:
        x = valores.get(d["titulo"])
        if x is not None:
            d["real"] = _cifra(f"{x:.2f}%") if c["tipo"] == "fed_tipos" else formato_real(d["titulo"], x)
    return all(d["real"] for d in c["datos"])


def mover_btc(velas: list[list[Any]], ts: datetime) -> dict[str, float | None] | None:
    """Precio de BTC al abrir el minuto de la cita y cambio en % a los 5 y a los 60 minutos (velas de 1 minuto)."""
    t0 = int(ts.timestamp() * 1000)
    por_min = {(int(v[0]) - t0) // 60_000: v for v in velas if int(v[0]) >= t0}
    if 0 not in por_min:
        return None
    p0 = float(por_min[0][1])
    fin = {n: float(por_min[n - 1][4]) if n - 1 in por_min else None for n in (5, 60)}
    return {"desde": p0, **{f"m{n}": None if v is None else 100 * (v / p0 - 1) for n, v in fin.items()}}


def btc_de(ts: datetime, ahora: datetime, bajador: Bajador = bajar) -> dict[str, float | None] | None:
    """Movimiento de BTC desde `ts`, solo con velas ya cerradas (la del minuto en curso no cuenta)."""
    velas = json.loads(bajador(BTC_1M.format(t=int(ts.timestamp() * 1000))))
    return mover_btc([v for v in velas if int(v[0]) + 60_000 <= ahora.timestamp() * 1000], ts)
