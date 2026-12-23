"""2.3.0 · Noticias que mueven el precio: avisos por Telegram, próxima cita y lista de 7 días.

Las fechas y los datos salen de noticias_fuentes.py (Fed y EE. UU.) y noticias_empresas.py (resultados), y los junta
noticias_calendario.py. Aquí se decide qué aviso toca, se escribe y se apunta para no repetirlo. Cubre lo que se pidió
el 23-12-2026: Reserva Federal (tipos, rueda de prensa, actas y discursos de su presidente), IPC, PCE, empleo y PIB de
EE. UU., resultados de nueve empresas muy grandes y medidas de la Fed fuera de calendario. No dice si el precio subirá o
bajará ni da señales: lo «orientativo» habla de tipos y economía.

Avisos, uno de cada por cita:
  24h        qué es, hora de España, importancia, previsto y anterior
  30m        lo mismo en corto y qué suele significar que salga mayor o menor
  publicado  a los 5 min: dato real frente al previsto y BTC a los 5 min. Si la fuente oficial va con retraso se
             espera hasta el minuto 12 y sale sin el dato
  60m        BTC a los 60 min
  dato       solo si alguno de los dos anteriores salió sin el dato real: en cuanto aparece (hasta 36 h después)
Las citas a menos de 45 min (decisión y rueda de prensa; PIB y PCE) comparten los avisos de antes. Además: cambio de
hora o de día de una cita ya avisada, y fuente que lleva horas sin responder.
De los resultados de empresas no se sabe la hora exacta hasta que salen (casi siempre entre las 22:00 y las 22:30).
«Publicado» sale cuando la empresa cuelga la nota oficial, con su enlace, y BTC se mide desde esa hora. Donde la web no
da la hora vale la primera vez que se ve la nota; si nadie estaba mirando, el cierre de Wall Street, y se dice.

Configuración: configs/noticias.json. Estado: data/run/noticias.json (qué se avisó y cuándo, datos reales y BTC).
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from apps.features import noticias_calendario as nc
from apps.features import noticias_fuentes as nf
from apps.features.hora_espana import a_madrid, dia_es, fecha_hora_es, hora_es
from apps.features.noticias_empresas import EMPRESAS_DEF
from apps.features.noticias_fuentes import TIPOS, Bajador, Cita, bajar, enumerar

Estado = dict[str, Any]
AVISOS_DEF = {"24h": True, "30m": True, "publicado": True, "60m": True}
MIN, HORA = 60, 3600
JUNTAS = 45 * MIN          # citas tan seguidas van en el mismo aviso previo
ESPERA_DATO = 12 * MIN     # lo que se espera al dato oficial antes de avisar sin él
DATO_TARDE = 36 * HORA     # hasta cuándo se sigue buscando un dato que no salió
GUARDA = timedelta(days=45)
_SIN_GUARDAR: dict[str, Estado] = {}  # estado que no se pudo escribir en disco: manda sobre el fichero


# ---------------------------------------------------------------- configuración y estado
@dataclass(frozen=True)
class NoticiasConfig:
    activo: bool = True
    telegram: bool = True
    dias: int = 7
    avisos: dict[str, bool] = field(default_factory=lambda: dict(AVISOS_DEF))
    empresas: dict[str, str] = field(default_factory=lambda: dict(EMPRESAS_DEF))
    imprevistos_fed: bool = True


def load_config(path: Path) -> NoticiasConfig:
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        d = {}
    d = d if isinstance(d, dict) else {}
    av, emp = d.get("avisos"), d.get("empresas")
    try:
        dias = min(max(int(d.get("dias", 7)), 1), 14)
    except (TypeError, ValueError):
        dias = 7
    return NoticiasConfig(
        activo=bool(d.get("activo", True)), telegram=bool(d.get("telegram", True)), dias=dias,
        avisos={k: bool((av if isinstance(av, dict) else {}).get(k, v)) for k, v in AVISOS_DEF.items()},
        empresas={str(k).upper(): str(v) for k, v in emp.items()} if isinstance(emp, dict) else dict(EMPRESAS_DEF),
        imprevistos_fed=bool(d.get("imprevistos_fed", True)))


def _reserva(path: Path) -> Path:
    return path.with_name(f"{path.stem}.bak.json")


def cargar_estado(path: Path) -> Estado:
    """Lo ya avisado: el fichero o su copia, el más nuevo que se deje leer. Si existe pero está ocupado o a medias se
    reintenta: dar por vacío un estado que no lo está repetiría avisos."""
    copias = []
    for f in (path, _reserva(path)):
        for _ in range(4):
            try:
                copias.append(json.loads(f.read_text(encoding="utf-8")))
                break
            except FileNotFoundError:
                break
            except (OSError, ValueError):
                time.sleep(0.05)
    d = max((c for c in copias if isinstance(c, dict)), key=lambda c: str(c.get("guardado") or ""), default={})
    return {"citas": d.get("citas") or {}, "fallos": d.get("fallos") or {}, "diario": d.get("diario") or [],
            "desde": d.get("desde"), "proxima": d.get("proxima"), "guardado": d.get("guardado")}


def guardar_estado(path: Path, estado: Estado, ahora: datetime) -> bool:
    """Guarda el estado y su copia; se olvidan las citas de hace más de 45 días. En Windows, cambiar un fichero que el
    panel está leyendo falla unos milisegundos: se reintenta. False si no hubo manera."""
    corte = _iso(ahora - GUARDA)
    estado["citas"] = {k: e for k, e in estado["citas"].items() if e["ts"] >= corte}
    estado["diario"] = [x for x in estado["diario"] if x[0] >= corte]
    estado["guardado"] = _iso(ahora)
    texto = json.dumps(estado, ensure_ascii=False, indent=1)
    bien = False
    for f in (_reserva(path), path):
        for _ in range(10):
            try:
                f.parent.mkdir(parents=True, exist_ok=True)
                tmp = f.with_suffix(".tmp")
                tmp.write_text(texto, encoding="utf-8")
                tmp.replace(f)
                bien = True
                break
            except OSError:
                bien = False
                time.sleep(0.05)
    return bien


def _iso(t: datetime) -> str:
    return t.astimezone(UTC).isoformat(timespec="seconds")


def _ts(c: dict[str, Any]) -> datetime:
    return datetime.fromisoformat(c["ts"])


def _dt(c: dict[str, Any], ahora: datetime) -> float:
    """Segundos desde la hora de la cita (negativo = faltan)."""
    return (ahora - _ts(c)).total_seconds()


# ---------------------------------------------------------------- agrupar
def _clase(c: Cita) -> tuple[bool, bool]:
    return c["hora_pendiente"], c["tipo"] == "resultados"


def grupos(citas: list[Cita], hueco: float) -> list[list[Cita]]:
    """Citas separadas por `hueco` segundos o menos de la primera; las empresas van aparte y con 10 min como poco."""
    out: list[list[Cita]] = []
    for c in sorted(citas, key=lambda c: (_clase(c), c["ts"], c["nombre"])):
        margen = max(hueco, 10 * MIN) if c["tipo"] == "resultados" else hueco
        if out and _clase(out[-1][0]) == _clase(c) and (_ts(c) - _ts(out[-1][0])).total_seconds() <= margen:
            out[-1].append(c)
        else:
            out.append([c])
    return sorted(out, key=lambda g: g[0]["ts"])


def importancia(g: list[Cita]) -> str:
    return "máxima" if any(c["importancia"] == "máxima" for c in g) else "alta"


# ---------------------------------------------------------------- textos
ICONO = {"máxima": "🔴", "alta": "🟠"}


def nombres(g: list[Cita]) -> str:
    """«PIB del 3.er trimestre + Inflación PCE de noviembre»; «Resultados de Microsoft, Meta y Tesla»."""
    emp = [c["empresa"] for c in g if c["tipo"] == "resultados"]
    otras = [c["nombre"] for c in g if c["tipo"] != "resultados"]
    return " + ".join(otras + ([f"Resultados de {enumerar(emp)}"] if emp else []))


def cuando(ts: str, ahora: datetime) -> str:
    dias = (a_madrid(datetime.fromisoformat(ts)).date() - a_madrid(ahora).date()).days
    return {0: "Hoy", 1: "Mañana"}.get(dias, dia_es(ts).capitalize())


def falta(segundos: float) -> str:
    m = max(round(segundos / 60), 0)
    if m >= 1440:
        return f"{m // 1440} d {m % 1440 // 60} h"
    return f"{m // 60} h {m % 60} min" if m >= 60 else f"{m} min"


SIN_PREVISTO = "Sin previsto ni anterior en la fuente por ahora"


def _previstos(c: Cita) -> list[str]:
    if c["tipo"] == "resultados":  # solo con la clave de Finnhub
        return [f"{c['empresa']}, {d['nombre'].lower()}: previsto {d['previsto']}" for d in c["datos"] if d["previsto"]]
    out = [f"{d['nombre']}: previsto {d['previsto'] or 'sin publicar'}, anterior {d['anterior'] or 'sin dato'}"
           for d in c["datos"] if d["previsto"] or d["anterior"]]
    return out or ([SIN_PREVISTO] if c["tipo"] in nf.DATOS_BASE else [])


def _conferencias(g: list[Cita]) -> list[str]:
    """Hora a la que cada empresa explica sus resultados: ahí da su previsión, que suele pesar tanto como el dato."""
    c = [f"{c['empresa']} {c['conferencia']}" for c in g if c.get("conferencia")]
    return [f"Conferencia con analistas: {enumerar(c)}"] if c else []


def _lista_fuentes(f: list[str]) -> str:
    """«BLS y Forex Factory»; «web de Meta»; «Finnhub y webs de Meta y Amazon»."""
    f = list(dict.fromkeys(f))
    webs = [x[7:] for x in f if x.startswith("web de ")]
    otras = [x for x in f if not x.startswith("web de ")]
    return enumerar(otras + ([f"web{'s' if len(webs) > 1 else ''} de {enumerar(webs)}"] if webs else []))


def _fuentes(g: list[Cita]) -> str:
    leido = [c["leido"] for c in g if c.get("leido")]
    return f"Fuente: {_lista_fuentes([x for c in g for x in c['fuentes']])}" + (
        f" (leído {fecha_hora_es(min(leido))})" if leido else "")


def _avisos_cita(g: list[Cita]) -> list[str]:
    """Lo que hay que saber de la fecha: fuentes que no coinciden u hora sin confirmar."""
    out = [f"⚠️ {c['conflicto']}; uso la oficial" for c in g if c.get("conflicto")]
    return out + [f"⚠️ {c['momento']}" for c in g if c.get("provisional") and c.get("momento")]


def texto_24h(g: list[Cita], ahora: datetime) -> str:
    hora = "hora por confirmar" if g[0]["hora_pendiente"] else \
        f"{'sobre las ' if g[0]['hora_aprox'] else ''}{hora_es(g[0]['ts'])} (hora de España)"
    imp = importancia(g)
    out = [f"{ICONO[imp]} {cuando(g[0]['ts'], ahora)}, {hora} · importancia {imp}"]
    emp = [c for c in g if c["tipo"] == "resultados"]
    for c in (c for c in g if c["tipo"] != "resultados"):
        otra = f"{hora_es(c['ts'])}, " if c["ts"][:16] != g[0]["ts"][:16] else ""
        out.append(f"• {otra}{c['nombre']}: {c['explica']}")
        out += [f"   {x}" for x in _previstos(c)]
    for momento in dict.fromkeys(c["momento"] for c in emp):
        suyas = [c for c in emp if c["momento"] == momento]
        out.append(f"• {nombres(suyas)}, {momento}: {TIPOS['resultados'].explica}")
        out += [f"   {x}" for c in suyas for x in _previstos(c)]
    return "\n".join([*out, *_conferencias(g), *_avisos_cita(g), _fuentes(g)])


def orientacion_previa(g: list[Cita]) -> str:
    """Qué suele significar que salga mayor o menor de lo previsto. Sobre tipos y economía, nunca sobre el precio."""
    tipos = {c["tipo"] for c in g}
    if tipos & {"ipc", "pce", "empleo", "pib"}:
        paro = " (el paro, al revés)" if "empleo" in tipos else ""
        return f"Orientativo: mayor de lo previsto suele apuntar a tipos más altos; menor, a más bajos{paro}."
    if "fed_tipos" in tipos:
        return "Orientativo: un tipo mayor del previsto es una política más dura; menor, más suave. Lo que diga de " \
               "los próximos meses suele pesar más."
    if "resultados" in tipos:
        return "Orientativo: mayor de lo previsto es que ha ganado más de lo esperado. Su previsión suele pesar igual."
    return "Orientativo: solo suele pesar si da pistas nuevas sobre los próximos tipos."


def texto_30m(g: list[Cita], ahora: datetime) -> str:
    imp, hora = importancia(g), ("sobre las " if g[0]["hora_aprox"] else "") + hora_es(g[0]["ts"])
    out = [f"{ICONO[imp]} En {falta(-_dt(g[0], ahora))} ({hora}), importancia {imp}: "
           f"{nombres([c for c in g if c['ts'][:16] == g[0]['ts'][:16]])}"]
    out += [f"Después, {hora_es(c['ts'])}: {c['nombre']}" for c in g if c["ts"][:16] != g[0]["ts"][:16]]
    lineas = [(c["corto"], x) for c in g for x in _previstos(c)]
    con, sin = [x for _, x in lineas if x != SIN_PREVISTO], [c for c, x in lineas if x == SIN_PREVISTO]
    out += con
    if sin:  # una sola vez, y diciendo a cuál le falta si otra sí lo trae
        out.append(f"{enumerar(sin)}: {SIN_PREVISTO.lower()}" if con else SIN_PREVISTO)
    return "\n".join([*out, *_conferencias(g), orientacion_previa(g), *_avisos_cita(g), _fuentes(g)])


def _reales(c: Cita) -> list[str]:
    if c["tipo"] == "resultados" and not c.get("salio") and not any(d["real"] for d in c["datos"]):
        return [f"{c['empresa']}: todavía no veo la nota oficial"]
    out = []
    for d in c["datos"]:
        lado = nf.comparar(d)
        previsto = f" (previsto {d['previsto']}{', ' + lado if lado else ''})" if d["previsto"] else \
            f" (anterior {d['anterior']})" if d["anterior"] else ""
        nombre = f"{c['empresa']}, {d['nombre'].lower()}" if c["tipo"] == "resultados" else d["nombre"]
        out.append(f"{nombre}: {d['real'] or 'sin dato todavía'}{previsto}")
    return out


def lectura(c: Cita) -> list[int]:
    """Por cada dato con real y previsto: 1 mayor, −1 menor, 0 igual (la tasa de paro cuenta al revés)."""
    out = []
    for d in c["datos"]:
        lado = nf.comparar(d)
        if lado:
            s = {"mayor": 1, "menor": -1, "igual": 0}[lado]
            out.append(-s if d["titulo"] == "Unemployment Rate" else s)
    return out


def orientacion_real(g: list[Cita]) -> str:
    """Qué suele significar lo que ha salido. Vacío si no hay con qué comparar."""
    que = {"ipc": "inflación", "pce": "inflación", "empleo": "empleo", "pib": "crecimiento"}
    macro = {c["tipo"]: lectura(c) for c in g if c["tipo"] in que and lectura(c)}
    frases = []
    if macro:
        lados = {x for v in macro.values() for x in v if x}
        if not lados:
            frases.append("en línea con lo previsto")
        elif len(lados) > 1:
            frases.append("datos mixtos, unos suelen apuntar a tipos más altos y otros a más bajos")
        else:
            mas = lados == {1}
            cosas = enumerar(list(dict.fromkeys(que[t] for t, v in macro.items() if any(v))))
            frases.append(f"{'más' if mas else 'menos'} {cosas} de lo esperado, suele apuntar a tipos de interés más "
                          f"{'altos' if mas else 'bajos'}")
    fed = TIPOS["fed_tipos"]
    for x in (x for c in g if c["tipo"] == "fed_tipos" for x in lectura(c)):
        frases.append({1: fed.mayor, -1: fed.menor, 0: "en línea con lo previsto"}[x])
    for lado, que_tal in ((1, "más de lo esperado"), (-1, "menos de lo esperado"), (0, "lo esperado")):
        quienes = [c["empresa"] for c in g if c["tipo"] == "resultados" and lado in lectura(c)]
        if quienes:
            frases.append(f"{enumerar(quienes)} {'ha' if len(quienes) == 1 else 'han'} ganado {que_tal}")
    return f"Orientativo: {'; '.join(frases)}." if frases else ""


def linea_btc(btc: dict[str, Any] | None, claves: tuple[str, ...], aprox: str = "") -> str:
    """«BTC en Binance: +0,12 % a los 5 min, −0,35 % a los 60 min (desde 88.450 $)»."""
    partes = [f"{btc[k]:+.2f} % a los {k[1:]} min".replace(".", ",").replace("-", "−") for k in claves
              if btc and btc.get(k) is not None]
    if not btc or not partes:
        return "BTC: sin datos de Binance ahora mismo"
    desde = f"{btc['desde']:,.0f}".replace(",", ".")
    return f"BTC en Binance: {', '.join(partes)} (desde {desde} ${aprox})"


def texto_publicado(g: list[Cita], ahora: datetime) -> str:
    """A los 5 min: dato real, frente al previsto, y BTC."""
    c0, hora = g[0], hora_es(g[0]["ts"])
    en_directo = all(c["tipo"] in ("fed_rueda", "fed_presidente") for c in g)  # sale a la hora del calendario
    if c0["tipo"] == "fed_imprevisto":
        out = [f"🚨 La Fed publica algo fuera de calendario ({hora}): «{c0.get('detalle', '')}»"]
    elif en_directo:
        out = [f"🎙️ Ha empezado ({hora}): {nombres(g)}"]
    elif c0["tipo"] == "resultados":  # cada una con su hora, si la da
        cada = [f"{c['empresa']}" + ("" if c["hora_aprox"] else f" ({hora_es(c['ts'])})") for c in g]
        out = [f"📰 Publicado: Resultados de {enumerar(cada)}"]
    else:
        out = [f"📰 Publicado ({hora}): {nombres(g)}"]
    out += [x for c in g for x in _reales(c)]
    out += [x for x in (orientacion_real(g),) if x]
    btc = c0.get("btc") or {}
    if c0["tipo"] != "fed_imprevisto" or btc.get("m5") is not None:  # lo imprevisto sale al momento, sin esperar a BTC
        claves = ("m5",) if _dt(c0, ahora) < HORA else ("m5", "m60")
        out.append(linea_btc(btc, claves, f", a las {hora}, hora aproximada" if c0["hora_aprox"] else ""))
    return "\n".join([*out, *_conferencias(g), *_enlaces(g), *([_fuentes(g)] if en_directo else _fuente_real(g))])


def _enlaces(g: list[Cita]) -> list[str]:
    """Documentos oficiales ya publicados (de una empresa que aún no ha salido no se enlaza el anuncio)."""
    return list(dict.fromkeys(c["enlace"] for c in g if c.get("enlace") and (c["tipo"] != "resultados" or
                                                                             c.get("salio"))))


def _fuente_real(g: list[Cita]) -> list[str]:
    f = []
    for c in g:
        con_dato = any(d["real"] for d in c["datos"])
        f += [c["fuente_real"]] if c.get("fuente_real") and (con_dato or c.get("salio")) else []
        f += ["Finnhub"] if con_dato and c["tipo"] == "resultados" else []
    return [f"Fuente: {_lista_fuentes(f)}"] if f else []


def texto_60m(g: list[Cita], con_dato: bool) -> str:
    """A los 60 min. `con_dato`: «publicado» no llegó a salir (Atlas estaba apagado o la fuente no lo tenía)."""
    hora, aprox = hora_es(g[0]["ts"]), g[0]["hora_aprox"]
    out = [f"⏱️ Una hora después ({'sobre las ' if aprox else ''}{hora}): {nombres(g)}"]
    if con_dato:
        out += [x for c in g for x in _reales(c)]
        out += [x for x in (orientacion_real(g),) if x]
    out.append(linea_btc(g[0].get("btc"), ("m5", "m60"), f", a las {hora}, hora aproximada" if aprox else ""))
    return "\n".join([*out, *([*_enlaces(g), *_fuente_real(g)] if con_dato else [])])


def texto_dato(g: list[Cita]) -> str:
    que = "el dato" if any(c["datos"] for c in g) else "la nota oficial"
    out = [f"📊 Ya está {que}: {nombres(g)}", *[x for c in g for x in _reales(c)]]
    return "\n".join([*out, *[x for x in (orientacion_real(g),) if x], *_enlaces(g), *_fuente_real(g)])


def texto_cambio(c: Cita, antes: str) -> str:
    if not antes:
        return f"🕑 Hora confirmada: {c['nombre']}, {hora_es(c['ts'])} del {dia_es(c['ts'])}\n{_fuentes([c])}"
    mismo_dia = dia_es(c["ts"]) == dia_es(antes)
    hora = f"{'hacia las' if c['hora_aprox'] else 'a las'} {hora_es(c['ts'])}"
    return (f"🔁 Cambio de {'hora' if mismo_dia else 'fecha'}: {c['nombre']} pasa {hora} del "
            f"{dia_es(c['ts'])} (antes: {'' if mismo_dia else dia_es(antes) + ', '}{hora_es(antes)})\n{_fuentes([c])}")


def texto_desaparecida(e: dict[str, Any]) -> str:
    return (f"⚠️ {e['nombre']} ({dia_es(e['ts'])}, {hora_es(e['ts'])}) ya no sale en el calendario: puede estar "
            "aplazada. Si aparece otra fecha, te aviso.")


def texto_inicio(proxima: dict[str, Any] | None) -> str:
    """Una sola vez, al estrenarlo: así se ve que funciona sin esperar a la primera cita."""
    cual = f" Próxima: {proxima['nombre']}, {dia_es(proxima['ts'])} a las {hora_es(proxima['ts'])}." if proxima else ""
    return f"🗓️ Avisos de noticias en marcha.{cual} Escribe /agenda para ver las siguientes."


def texto_agenda(citas: list[Cita], ahora: datetime, dias: int, errores: list[str]) -> str:
    """Respuesta a /agenda: los próximos días y, después, las siguientes citas para que nunca salga vacía."""
    futuras = [c for c in citas if _dt(c, ahora) < 0]
    fin = ahora + timedelta(days=dias)
    cerca = [c for c in futuras if _ts(c) <= fin]
    out = [f"🗓️ Noticias de los próximos {dias} días (hora de España)"]
    dia = ""
    for c in cerca:
        if dia_es(c["ts"]) != dia:
            dia = dia_es(c["ts"])
            out.append(dia.capitalize())
        hora = "hora por confirmar" if c["hora_pendiente"] else hora_es(c["ts"]) + ("~" if c["hora_aprox"] else "")
        prev = ", ".join(f"{d['nombre']} {d['previsto']}" for d in c["datos"][:2] if d["previsto"])
        out.append(f"• {hora} {c['nombre']}" + (" (fecha por confirmar)" if c["provisional"] else "")
                   + (f" · previsto: {prev}" if prev else ""))
    if not cerca:
        out.append("Ninguna de la lista.")
    luego = [c for c in futuras if _ts(c) > fin and c["tipo"] != "fed_rueda"][:4]
    if luego:
        out.append("Después: " + "; ".join(f"{a_madrid(_ts(c)):%d/%m %H:%M} {c['corto']}" for c in luego))
    return "\n".join(out + [f"⚠️ {e}" for e in errores])


# ---------------------------------------------------------------- seguimiento: qué ha pasado con cada cita
def _entrada(estado: Estado, c: Cita, ahora: datetime) -> dict[str, Any]:
    e: dict[str, Any] = estado["citas"].setdefault(c["id"], {
        "ts": c["ts"], "nombre": c["nombre"], "tipo": c["tipo"], "datos": c["datos"], "visto": _iso(ahora),
        "enviados": {}})
    return e


def apuntar(citas: list[Cita], estado: Estado, ahora: datetime) -> None:
    """Cruza el calendario con lo guardado: el previsto se conserva aunque luego falle la fuente, y las citas llevan
    su dato real, su BTC y su enlace."""
    for c in citas:
        if not -8 * 24 * HORA <= _dt(c, ahora) <= 2 * 24 * HORA and c["id"] not in estado["citas"]:
            continue
        if c["provisional"] and c["id"] not in estado["citas"]:
            continue
        e = _entrada(estado, c, ahora)
        viejos = {d["titulo"]: d for d in e.get("datos") or []}
        if c["datos"]:
            for d in c["datos"]:
                v = viejos.get(d["titulo"], {})
                for k in ("previsto", "anterior", "real"):
                    d[k] = d[k] or v.get(k, "")
        else:
            c["datos"] = list(viejos.values())
        if e["ts"] != c["ts"]:  # la hora buena de unos resultados: BTC se vuelve a medir desde ella
            e.pop("btc", None)
            e.get("intentos", {}).pop("btc", None)
        for k in ("btc", "fuente_real", "enlace"):
            if e.get(k):
                c[k] = e[k]
        if c["tipo"] == "resultados":  # completo: ha salido la nota y, con la clave de Finnhub, también la cifra
            e["completo"] = bool(c.get("salio") or c["datos"]) and all(d["real"] for d in c["datos"])
        e.update({"ts": c["ts"], "nombre": c["nombre"], "tipo": c["tipo"], "datos": c["datos"]})


def _toca(e: dict[str, Any], que: str, dt: float, ahora: datetime) -> bool:
    """Reparte los intentos: seguidos al principio y cada vez más separados (la API del BLS admite 25 al día)."""
    ultimo = (e.setdefault("intentos", {})).get(que)
    espera = 110 if dt < 13 * MIN else 10 * MIN if dt < 75 * MIN else 2 * HORA
    if que == "btc":
        espera = 50 if dt < 75 * MIN else 10 * MIN
    if ultimo and (ahora - datetime.fromisoformat(ultimo)).total_seconds() < espera:
        return False
    e["intentos"][que] = _iso(ahora)
    return True


def medir(citas: list[Cita], estado: Estado, ahora: datetime, bajador: Bajador = bajar,
          log: Callable[[str], None] = print) -> None:
    """Busca el dato real y el movimiento de BTC de las citas que acaban de pasar. Funciona igual en los dos PC."""
    for c in citas:
        dt = _dt(c, ahora)
        if c["provisional"] or c["hora_pendiente"] or not 0 <= dt <= DATO_TARDE or c["id"] not in estado["citas"]:
            continue
        e = estado["citas"][c["id"]]
        if c["tipo"] in nf.DATOS_BASE and not e.get("completo") and dt >= MIN and _toca(e, "dato", dt, ahora):
            try:
                e["completo"] = nf.dato_real(c, bajador)
            except Exception as ex:  # noqa: BLE001 - fuente caída: se vuelve a intentar, no se inventa
                log(f"Noticias: sin el dato real de {c['nombre']} todavía ({type(ex).__name__}).")
            e.update({"datos": c["datos"], **{k: c[k] for k in ("fuente_real", "enlace") if c.get(k)}})
        btc = e.get("btc") or {}
        falta_btc = (dt >= 5 * MIN and btc.get("m5") is None) or (dt >= HORA and btc.get("m60") is None)
        if falta_btc and dt < 12 * HORA and _toca(e, "btc", dt, ahora):
            try:
                e["btc"] = c["btc"] = nf.btc_de(_ts(c), ahora, bajador) or btc or None
            except Exception as ex:  # noqa: BLE001
                log(f"Noticias: sin velas de BTC para {c['nombre']} ({type(ex).__name__}).")


# ---------------------------------------------------------------- qué aviso toca
def _espera_dato(c: Cita) -> bool:
    """¿La cita trae una cifra que publicar? (las actas, la rueda de prensa y los discursos, no)."""
    return c["tipo"] in nf.DATOS_BASE or c["tipo"] == "resultados"


def _firmes(cal: dict[str, Any]) -> list[Cita]:
    """Sin las provisionales. Las actas por norma sí cuentan si han fallado las dos fuentes que las confirman."""
    ciegas = {f["clave"] for f in cal["fuentes"] if f["error"] or not f["bajado"]} >= {"fed_mes", "ff"}
    return [c for c in cal["citas"] if not c["provisional"] or (ciegas and c["tipo"] == "fed_actas")]


def pendientes(cal: dict[str, Any], estado: Estado, ahora: datetime,
               cfg: NoticiasConfig) -> list[tuple[str, list[Cita]]]:
    """(tipo de aviso, citas) que tocan ahora y no se han enviado."""
    def env(c: Cita) -> dict[str, str]:
        return (estado["citas"].get(c["id"]) or {}).get("enviados", {})

    def nuevo(g: list[Cita], tipo: str) -> list[Cita]:
        return [c for c in g if tipo not in env(c)] if cfg.avisos.get(tipo, True) else []

    firmes = _firmes(cal)
    out: list[tuple[str, list[Cita]]] = []
    previas = [c for c in firmes if _dt(c, ahora) < 0 and c["tipo"] != "fed_imprevisto" and not c.get("salio")]
    for g in grupos(previas, JUNTAS):
        dt = _dt(g[0], ahora)
        if -24 * HORA <= dt < -2 * HORA:
            out.append(("24h", nuevo(g, "24h")))
        elif -30 * MIN <= dt and not g[0]["hora_pendiente"]:
            out.append(("30m", nuevo(g, "30m")))
    pasadas = [c for c in firmes if 0 <= _dt(c, ahora) <= DATO_TARDE and not c["hora_pendiente"]]
    for g in grupos(pasadas, 5 * MIN):
        dt = _dt(g[0], ahora)
        falta_dato = {c["id"] for c in g if _espera_dato(c)
                      and not (estado["citas"].get(c["id"]) or {}).get("completo")}
        btc = g[0].get("btc") or {}
        if g[0]["tipo"] == "fed_imprevisto":
            if dt < 3 * HORA:
                out.append(("publicado", nuevo(g, "publicado")))
        elif g[0]["tipo"] == "resultados":  # cada empresa cuando sale su nota; la cifra de Finnhub se espera un poco
            listas = [c for c in nuevo(g, "publicado") if _dt(c, ahora) < HORA and (
                c["id"] not in falta_dato or (c.get("salio") and _dt(c, ahora) >= ESPERA_DATO))]
            if any(_dt(c, ahora) >= 5 * MIN for c in listas):
                out.append(("publicado", listas))
        elif 5 * MIN <= dt < 55 * MIN and ((not falta_dato and btc.get("m5") is not None) or dt >= ESPERA_DATO):
            out.append(("publicado", nuevo(g, "publicado")))
        if HORA <= dt < 3 * HORA and (btc.get("m60") is not None or dt >= 75 * MIN):
            # A una empresa que se retrasa se la espera hasta las 2 h: con su nota llega la hora buena.
            out.append(("60m", [c for c in nuevo(g, "60m") if dt >= 2 * HORA or c["id"] not in falta_dato
                                or c["tipo"] != "resultados" or c["rango"] or c.get("salio")]))
        # El dato llegó después de avisar sin él.
        tarde = [c for c in g if (c["datos"] or c.get("salio")) and c["id"] not in falta_dato and "dato" not in env(c)
                 and (estado["citas"].get(c["id"]) or {}).get("sin_dato")
                 and ("publicado" in env(c) or _dt(c, ahora) >= HORA)]
        if cfg.avisos.get("publicado", True) and a_madrid(ahora).hour >= 8:  # de madrugada no despierta a nadie
            out.append(("dato", tarde))
    return [(tipo, g) for tipo, g in out if g]


def _movida(i: str, e: dict[str, Any], cal: dict[str, Any], estado: Estado) -> Cita | None:
    """La cita `i` con otra fecha: mismo tipo (y empresa) a menos de 14 días; un discurso, solo el mismo día."""
    antes = datetime.fromisoformat(e["avisada"])
    for x in cal["citas"]:
        if x["tipo"] != e["tipo"] or x["tipo"] == "fed_imprevisto" or "avisada" in estado["citas"].get(x["id"], {}):
            continue
        cerca = abs((_ts(x) - antes).total_seconds()) < (12 * HORA if x["tipo"] == "fed_presidente" else 14 * 86400)
        if cerca and (x["tipo"] != "resultados" or x["simbolo"] == i.split(":")[1]):
            return x
    return None


def cambios(cal: dict[str, Any], estado: Estado, ahora: datetime) -> list[tuple[str, str, Callable[[], None]]]:
    """Citas ya avisadas que cambian de hora o de día, o que desaparecen: (texto, id, qué apuntar si el mensaje sale).
    Una desaparición se da por cierta tras 10 vueltas con todas las fuentes respondiendo."""
    out: list[tuple[str, str, Callable[[], None]]] = []
    por_id = {c["id"]: c for c in cal["citas"]}
    fallan = {f["clave"] for f in cal["fuentes"] if f["error"]} - {"fed_rss"}
    webs = {k for k in fallan if k.startswith("web") or k == "finnhub"}
    for i, e in list(estado["citas"].items()):
        avisada = e.get("avisada")
        if not avisada or datetime.fromisoformat(avisada) <= ahora:
            continue
        c = por_id.get(i) or _movida(i, e, cal, estado)
        if c is None:
            if not (webs if e["tipo"] == "resultados" else fallan - webs):
                e["ausente"] = int(e.get("ausente", 0)) + 1
            if e.get("ausente", 0) >= 10:
                out.append((texto_desaparecida(e), i, lambda e=e: e.pop("avisada", None)))
            continue
        e.pop("ausente", None)
        if abs((_ts(c) - datetime.fromisoformat(avisada)).total_seconds()) < 5 * MIN and not e.get("sin_hora"):
            continue
        if c["hora_pendiente"] or c.get("salio"):  # unos resultados que salen antes de lo dicho no son un cambio
            continue

        def aplicar(i: str = i, e: dict[str, Any] = e, c: Cita = c) -> None:
            n, dt = _entrada(estado, c, ahora), _dt(c, ahora)
            env = {**e["enviados"], **n["enviados"]}
            # El de 30 min vuelve a tocar con la hora buena; si se aplaza más de un día, también el de 24 h.
            n["enviados"] = {k: v for k, v in env.items()
                             if (k == "24h" and dt >= -24 * HORA) or (k == "30m" and dt >= -30 * MIN)}
            if i != c["id"]:
                e.pop("avisada", None)
            n["avisada"] = c["ts"]
            n.pop("sin_hora", None)

        out.append((texto_cambio(c, "" if e.get("sin_hora") else avisada), i, aplicar))
    return out


AVISAR_FALLO = {"ff": 3, "fed_rss": 6}  # horas seguidas sin responder antes de avisar (las demás, 24)


def fallos(cal: dict[str, Any], estado: Estado, ahora: datetime) -> tuple[str, list[str]] | None:
    """Fuentes que llevan horas sin poder leerse, en un solo mensaje; otro cada 3 días si siguen igual. De día."""
    malas = {f["clave"]: f for f in cal["fuentes"] if f["error"]}
    estado["fallos"] = {k: e for k, e in estado["fallos"].items() if k in malas}
    tocan: dict[str, list[str]] = {}  # qué se pierde → fuentes
    for k, f in malas.items():
        e = estado["fallos"].setdefault(k, {"desde": f["falla_desde"]})
        horas = (ahora - datetime.fromisoformat(e["desde"])).total_seconds() / HORA
        hace = (ahora - datetime.fromisoformat(e["avisado"])).total_seconds() if e.get("avisado") else 1e9
        if horas >= AVISAR_FALLO.get(k, 24) and hace > 3 * 86400:
            tocan.setdefault(f["si_falla"], []).append(k)
    if not tocan or not 9 <= a_madrid(ahora).hour < 22:
        return None
    out = []
    for si_falla, ks in tocan.items():
        quien = re.sub("^web", "la web", re.sub("^webs", "las webs", _lista_fuentes(
            [re.sub("^Web", "web", malas[k]["nombre"]) for k in ks])))
        desde = min(estado["fallos"][k]["desde"] for k in ks)
        fin = "" if "http" in si_falla else "."  # un punto pegado rompería el enlace
        out.append(f"no consigo leer {quien} desde el {fecha_hora_es(desde)}. {si_falla[0].upper()}{si_falla[1:]}{fin}")
    return "⚠️ Noticias: " + "\n⚠️ Además, ".join(out), [k for ks in tocan.values() for k in ks]


# ---------------------------------------------------------------- una vuelta del vigilante
def _texto(tipo: str, g: list[Cita], es: list[dict[str, Any]], ahora: datetime) -> str:
    if tipo == "24h":
        return texto_24h(g, ahora)
    if tipo == "30m":
        return texto_30m(g, ahora)
    if tipo == "publicado":
        return texto_publicado(g, ahora)
    if tipo == "dato":
        return texto_dato(g)
    return texto_60m(g, con_dato=any("publicado" not in e["enviados"] for e in es))


def ciclo(root: Path, ahora: datetime, cfg: NoticiasConfig, enviar: Callable[[str], bool] | None,
          bajador: Bajador = bajar, log: Callable[[str], None] = print) -> list[str]:
    """Lee el calendario, busca datos reales y manda lo que toque. `enviar` = None (PC sin Telegram): solo mide.
    El estado se guarda tras cada envío: si Atlas se cierra a mitad, no se repite nada."""
    ruta = root / "data" / "run" / "noticias.json"
    cal = nc.calendario(root, ahora, cfg.empresas, cfg.imprevistos_fed, bajador)
    estado = _SIN_GUARDAR.get(str(ruta)) or cargar_estado(ruta)
    antes = json.dumps(estado, sort_keys=True)
    apuntar(cal["citas"], estado, ahora)
    medir(_firmes(cal), estado, ahora, bajador, log)
    enviados: list[str] = []

    def guardar() -> None:
        if guardar_estado(ruta, estado, ahora):
            _SIN_GUARDAR.pop(str(ruta), None)
        else:  # disco lleno o bloqueado: lo enviado se recuerda en memoria para no repetirlo cada minuto
            _SIN_GUARDAR[str(ruta)] = estado
            log("Noticias: no he podido guardar lo enviado; lo recuerdo mientras Atlas siga abierto.")

    def mandar(texto: str, tipo: str, ids: list[str]) -> bool:
        if enviar is None or not enviar(texto):
            return False  # si no sale, se intenta otra vez en la vuelta siguiente
        enviados.append(texto)
        estado["diario"] += [[_iso(ahora), tipo, i] for i in ids]
        log(f"Noticias: aviso {tipo} de {', '.join(ids)}.")
        return True

    sig = next((c for c in cal["citas"] if _dt(c, ahora) < 0 and not c["provisional"]), None)
    estado["proxima"] = sig and {"nombre": sig["nombre"], "ts": sig["ts"]}  # para el parte diario
    if enviar is not None:
        if not estado["desde"] and mandar(texto_inicio(estado["proxima"]), "inicio", []):
            estado["desde"] = _iso(ahora)
            guardar()
        for texto, i, aplicar in cambios(cal, estado, ahora):
            if mandar(texto, "cambio", [i]):
                aplicar()
                guardar()
        for tipo, g in pendientes(cal, estado, ahora, cfg):
            es = [_entrada(estado, c, ahora) for c in g]
            if not mandar(_texto(tipo, g, es, ahora), tipo, [c["id"] for c in g]):
                continue
            for c, e in zip(g, es, strict=True):
                e["enviados"][tipo] = _iso(ahora)
                if tipo in ("24h", "30m"):
                    e["avisada"] = c["ts"]
                    if c["hora_pendiente"]:
                        e["sin_hora"] = True
                elif tipo != "dato" and _espera_dato(c) and not e.get("completo"):
                    e["sin_dato"] = True
                elif tipo != "60m":
                    e.pop("sin_dato", None)
            guardar()
        if (f := fallos(cal, estado, ahora)) and mandar(f[0], "fallo", f[1]):
            for k in f[1]:
                estado["fallos"][k]["avisado"] = _iso(ahora)
    if json.dumps(estado, sort_keys=True) != antes:
        guardar()
    return enviados


# ---------------------------------------------------------------- comprobación de las 2 semanas
def informe(estado: Estado, ahora: datetime, cfg: NoticiasConfig, dias: int = 14) -> dict[str, Any]:
    """Mide el criterio de éxito en las citas ya pasadas: avisos que no salieron, que salieron tarde y repetidos."""
    desde = max(_iso(ahora - timedelta(days=dias)), estado.get("desde") or _iso(ahora))
    filas: list[dict[str, Any]] = []
    for i, e in sorted(estado["citas"].items(), key=lambda x: x[1]["ts"]):
        if not desde <= e["ts"] <= _iso(ahora - timedelta(hours=3)) or e["tipo"] == "fed_imprevisto":
            continue
        ts, visto, env = datetime.fromisoformat(e["ts"]), datetime.fromisoformat(e["visto"]), e["enviados"]
        # (aviso, se podía enviar, hasta cuándo va a su hora). Las empresas cuelgan la nota con más o menos retraso. Una
        # cita que se conoció cuando ya había pasado también cuenta como fallo: salió sin avisar antes.
        m = timedelta(minutes=1)
        publicado = ts + (60 if e["tipo"] == "resultados" else 15) * m
        espera = [x for x in (("aviso previo (se supo tarde)", visto >= ts, ts),
                              ("24h", visto <= ts - 120 * m, max(visto, ts - 1440 * m) + 30 * m),
                              ("30m", visto < ts, max(visto, ts - 30 * m) + 5 * m),
                              ("publicado", True, publicado), ("60m", True, ts + 80 * m))
                  if x[1] and cfg.avisos.get(x[0], True)]
        filas.append({"id": i, "nombre": e["nombre"], "ts": e["ts"], "enviados": env,
                      "faltan": [k for k, _, _ in espera if k not in env],
                      "tarde": [k for k, _, fin in espera if k in env and datetime.fromisoformat(env[k]) > fin]})
    vistos: dict[tuple[str, str], int] = {}
    mensajes = set()  # un mensaje puede llevar varias citas
    for t, tipo, i in estado["diario"]:
        if t >= desde and tipo in AVISOS_DEF:
            vistos[(tipo, i)] = vistos.get((tipo, i), 0) + 1
            mensajes.add((t, tipo))
    movidas = {i for t, tipo, i in estado["diario"] if tipo == "cambio" and t >= desde}  # con otra hora, se repite bien
    return {"desde": desde, "citas": filas, "avisos": len(mensajes),
            "faltan": [f"{f['nombre']}: {k}" for f in filas for k in f["faltan"]],
            "tarde": [f"{f['nombre']}: {k}" for f in filas for k in f["tarde"]],
            "repetidos": [f"{i}: {tipo} ×{n}" for (tipo, i), n in vistos.items() if n > 1 and i not in movidas]}


def texto_informe(r: dict[str, Any]) -> str:
    out = [f"Avisos de noticias desde el {fecha_hora_es(r['desde'])}: {len(r['citas'])} citas terminadas, "
           f"{r['avisos']} avisos; {len(r['faltan'])} sin salir, {len(r['tarde'])} tarde y {len(r['repetidos'])} "
           "repetidos."]
    for f in r["citas"]:
        horas = ", ".join(f"{k} {fecha_hora_es(v)}" for k, v in f["enviados"].items()) or "ninguno"
        out.append(f"- {fecha_hora_es(f['ts'])} {f['nombre']}: {horas}")
    out += [f"{que}: {x}" for que in ("faltan", "tarde", "repetidos") for x in r[que]]
    return "\n".join(out)


def linea_parte(root: Path, ahora: datetime) -> str | None:
    """Línea para el parte diario del guardián: cómo van los avisos y la próxima cita. None si aquí no se avisa."""
    estado = cargar_estado(root / "data" / "run" / "noticias.json")
    if not estado["desde"]:
        return None
    r = informe(estado, ahora, load_config(root / "configs" / "noticias.json"))
    p, n = estado["proxima"], len(r["citas"])
    mal = ", ".join(f"{len(r[k])} {t}" for k, t in (("faltan", "sin salir"), ("tarde", "tarde"),
                                                    ("repetidos", "repetidos")) if r[k])
    citas = f"{n} cita{'' if n == 1 else 's'}, " + (f"⚠️ avisos: {mal}" if mal else "avisos a su hora")
    return (f"Noticias, 14 días: {citas if n else 'ninguna cita todavía'}"
            + (f" · próxima: {p['nombre']}, {fecha_hora_es(p['ts'])}" if p else ""))


# ---------------------------------------------------------------- lo que pintan el PC y el móvil
def _fila(c: Cita) -> dict[str, Any]:
    """Una cita lista para pintar, con su día y su hora de España ya escritos."""
    ts, t = _ts(c), TIPOS[c["tipo"]]
    return {**{k: c.get(k) for k in ("id", "tipo", "nombre", "corto", "importancia", "explica", "datos", "fuentes",
                                     "enlace", "conflicto", "btc", "fuente_real")},
            "momento": c.get("momento") or "", "conferencia": c.get("conferencia") or "", "salio": bool(c.get("salio")),
            "epoch": int(ts.timestamp()), "dia": dia_es(ts), "hora": hora_es(ts), "aprox": c["hora_aprox"],
            "pendiente": c["hora_pendiente"], "provisional": c["provisional"], "mayor": t.mayor, "menor": t.menor,
            "lectura": lectura(c)}


def _comun(cal: dict[str, Any]) -> dict[str, Any]:
    """Fuentes con su hora de lectura, fallos y lo que no se cubre."""
    return {"fuentes": [{**f, "bajado_es": fecha_hora_es(f["bajado"])} for f in cal["fuentes"]],
            "errores": cal["errores"], "avisos_fuentes": cal["avisos"], "no_cubre": cal["no_cubre"]}


def para_api(cal: dict[str, Any], ahora: datetime, cfg: NoticiasConfig, estado: Estado | None = None) -> dict[str, Any]:
    """PC: próxima cita, lista de los próximos días (con las últimas 24 h), las siguientes, marcas del gráfico y
    fuentes."""
    if estado:
        apuntar(cal["citas"], estado, ahora)
    fin = ahora + timedelta(days=cfg.dias)
    citas = [_fila(c) for c in cal["citas"]]
    lista = [c for c in citas if ahora.timestamp() - 86400 <= c["epoch"] <= fin.timestamp()]
    futuras = [c for c in citas if c["epoch"] > ahora.timestamp() and not c["provisional"]]
    r = informe(estado, ahora, cfg) if estado and estado.get("desde") else None
    return {"ahora": int(ahora.timestamp()), "dias": cfg.dias, "citas": lista,
            "proximas": futuras[:12],  # la cabecera coge la primera que no haya pasado, aunque el PC pierda la red
            "despues": [c for c in citas if c["epoch"] > fin.timestamp() and c["tipo"] != "fed_rueda"][:6],
            "marcas": [{"epoch": c["epoch"], "corto": c["corto"], "max": c["importancia"] == "máxima"} for c in citas
                       if not c["provisional"] or c["epoch"] < ahora.timestamp()],
            **_comun(cal), "cumplimiento": r and {**r, "desde": fecha_hora_es(r["desde"]), "citas": len(r["citas"])}}


def para_movil(cal: dict[str, Any], ahora: datetime, estado: Estado | None = None) -> dict[str, Any]:
    """Móvil: todas las citas, porque la app puede pasar horas sin red y mira en su reloj cuál es la próxima. Lo usa
    noticias/generar.py de atlas-movil, con copias exactas de este fichero y de los que importa."""
    if estado:
        apuntar(cal["citas"], estado, ahora)
    return {"generado": int(ahora.timestamp()), "citas": [_fila(c) for c in cal["citas"]], **_comun(cal)}


def resumen_api(root: Path, ahora: datetime, cfg: NoticiasConfig, bajador: Bajador = bajar) -> dict[str, Any]:
    """Lo que devuelve /api/noticias: calendario más lo medido por el vigilante de este PC (si lo hay)."""
    cal = nc.calendario(root, ahora, cfg.empresas, cfg.imprevistos_fed, bajador)
    return para_api(cal, ahora, cfg, cargar_estado(root / "data" / "run" / "noticias.json"))
