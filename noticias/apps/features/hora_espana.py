"""2.3.0 · Horas de España y de Nueva York sin depender de Windows.

Las fuentes de EE. UU. dan las horas de Nueva York y aquí se enseñan en hora de España. La diferencia casi siempre es de
6 horas, pero en marzo y en noviembre hay unos días en que es de 5 (EE. UU. y Europa cambian la hora en fechas
distintas). Aquí se pasa siempre por UTC, así que esos días salen bien solos. Si Windows no trae la base de zonas
horarias (paquete tzdata), se aplican a mano las reglas de cada país.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta, timezone, tzinfo

DIAS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")
MESES = ("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre",
         "noviembre", "diciembre")


def _zona(nombre: str) -> tzinfo | None:
    try:
        from zoneinfo import ZoneInfo

        return ZoneInfo(nombre)
    except Exception:  # noqa: BLE001 - Windows sin tzdata: se calcula a mano abajo
        return None


_MADRID = _zona("Europe/Madrid")
_NY = _zona("America/New_York")


def _domingo(anio: int, mes: int, n: int) -> date:
    """Domingo n.º `n` del mes; con n = 0, el último (solo se usa en marzo y octubre, que tienen 31 días)."""
    if n:
        d = date(anio, mes, 1)
        return d + timedelta(days=(6 - d.weekday()) % 7 + 7 * (n - 1))
    d = date(anio, mes, 31)
    return d - timedelta(days=(d.weekday() + 1) % 7)


def _a_las(d: date, horas: int, zona: tzinfo | None = None) -> datetime:
    return datetime(d.year, d.month, d.day, horas, tzinfo=zona)


def a_madrid(t: datetime) -> datetime:
    """Hora peninsular. Regla de la UE: el cambio es el último domingo de marzo y de octubre a la 01:00 UTC."""
    t = t.astimezone(UTC)
    if _MADRID is not None:
        return t.astimezone(_MADRID)
    verano = _a_las(_domingo(t.year, 3, 0), 1, UTC) <= t < _a_las(_domingo(t.year, 10, 0), 1, UTC)
    return t.astimezone(timezone(timedelta(hours=2 if verano else 1)))


def _ny_verano(local: datetime) -> bool:
    """Regla de EE. UU.: del 2.º domingo de marzo al 1.º de noviembre, a las 2:00 de Nueva York."""
    return _a_las(_domingo(local.year, 3, 2), 2) <= local < _a_las(_domingo(local.year, 11, 1), 2)


def ny_a_utc(d: date, hh: int, mm: int) -> datetime:
    """Hora de Nueva York → UTC."""
    local = datetime(d.year, d.month, d.day, hh, mm)  # noqa: DTZ001 - hora local de Nueva York
    if _NY is not None:
        return local.replace(tzinfo=_NY).astimezone(UTC)
    return local.replace(tzinfo=timezone(timedelta(hours=-4 if _ny_verano(local) else -5))).astimezone(UTC)


def dia_ny(t: datetime) -> date:
    """Día de Nueva York de un instante (el día con el que las fuentes de EE. UU. fechan sus datos)."""
    t = t.astimezone(UTC)
    if _NY is not None:
        return t.astimezone(_NY).date()
    return (t - timedelta(hours=4 if _ny_verano(t.replace(tzinfo=None) - timedelta(hours=5)) else 5)).date()


def leer(ts: str | datetime) -> datetime:
    return datetime.fromisoformat(ts) if isinstance(ts, str) else ts


def hora_es(ts: str | datetime) -> str:
    """«14:30», en hora de España."""
    return a_madrid(leer(ts)).strftime("%H:%M")


def dia_es(ts: str | datetime) -> str:
    """«miércoles 23 de diciembre», en hora de España."""
    t = a_madrid(leer(ts))
    return f"{DIAS[t.weekday()]} {t.day} de {MESES[t.month - 1]}"


def fecha_hora_es(ts: str | datetime | None) -> str:
    """«23/12 14:05» para enseñar cuándo se leyó una fuente; «nunca» si no se ha leído."""
    return a_madrid(leer(ts)).strftime("%d/%m %H:%M") if ts else "nunca"
