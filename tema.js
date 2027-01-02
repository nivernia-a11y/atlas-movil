/* Atlas 2.12.0 · ASPECTO (MISMO FICHERO en el PC y en el móvil): modo (noche, día o automático por hora), color de acción y «sin desenfoque».
   Va en <head>, antes que nada que pinte, para que la ventana no parpadee al abrir.
   - Pone en <html> data-modo="noche" | "dia", la variable --t-acento y la clase t-sin-desenfoque (modo ligero: fondo liso, sin sombras ni brillos).
     Las reglas están en tema.css (fichas de color) y los gráficos los repinta tema-neon.js.
   - Guarda la elección en localStorage (atlasModo, atlasAcento, atlasSinDesenfoque) con las funciones
     ORIGINALES de Storage: en los gráficos pequeños del multigráfico la terminal antepone «slotN:» a las claves
     y el aspecto es uno solo para toda la ventana.
   - Solo cambia colores: no toca datos, señales, avisos ni dibujos. */
(function () {
  "use strict";
  const ls = window.localStorage, getItem = Storage.prototype.getItem, setItem = Storage.prototype.setItem;
  const leer = k => { try { return getItem.call(ls, k); } catch (e) { return null; } };
  const guardar = (k, v) => { try { setItem.call(ls, k, v); } catch (e) { window.atlasFallo?.("tema", e); } };

  // Colores de acción que se pueden elegir. El primero es el de siempre (azul del cristal 2.4).
  const COLORES = [
    ["Azul", "#4aa8ff"], ["Cian", "#22e6d8"], ["Rojo Tesla", "#e82127"], ["Verde", "#1fd18a"],
    ["Ámbar", "#ffb547"], ["Coral", "#ff7a66"], ["Violeta", "#9b7bff"]];
  const MODOS = ["noche", "dia", "auto"];
  const DIA_DESDE = 8, DIA_HASTA = 20;  // «Automático»: de día de 8:00 a 20:00, hora del PC (España)

  const hexValido = v => /^#[0-9a-f]{6}$/i.test(v || "");
  let modo = MODOS.includes(leer("atlasModo")) ? leer("atlasModo") : "noche";
  let acento = hexValido(leer("atlasAcento")) ? leer("atlasAcento") : COLORES[0][1];
  let sinDesenfoque = leer("atlasSinDesenfoque") === "1";

  const esDeDia = () => { const h = new Date().getHours(); return h >= DIA_DESDE && h < DIA_HASTA; };
  const resuelto = () => (modo === "auto" ? (esDeDia() ? "dia" : "noche") : modo);

  function marcar() {
    const h = document.documentElement, r = resuelto(), antes = h.dataset.modo;
    h.dataset.modo = r;
    h.style.setProperty("--t-acento", acento);
    h.classList.toggle("t-sin-desenfoque", sinDesenfoque);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", r === "dia" ? "#eef1f6" : "#05080d");
    return antes !== r;
  }

  function avisar(cambioModo) {
    // Sin motor de temas (el móvil): los colores de las velas se fijan al crear el gráfico, así que un cambio
    // de noche a día recarga la página (lo demás se guarda en el móvil). El color de acción cambia al momento.
    if (cambioModo && !window.ATLAS_TEMA) { location.reload(); return; }
    // tema-neon.js repinta los gráficos; cualquier otro módulo puede escuchar «atlas:aspecto»
    try { window.ATLAS_TEMA?.aplicar?.(window.ATLAS_TEMA.actual, false); } catch (e) { window.atlasFallo?.("tema", e); }
    try { document.dispatchEvent(new CustomEvent("atlas:aspecto", { detail: { modo: resuelto(), acento, sinDesenfoque, cambioModo } })); }
    catch (e) { window.atlasFallo?.("tema", e); }
    pintarBotones();
  }
  const aplicar = () => avisar(marcar());

  /* Botones de Ajustes → Aspecto (los crea atlas2.js en la paleta Ctrl+K y en el grupo «Aspecto» de Mandos) */
  function pintarBotones() {
    document.querySelectorAll("[data-t-modo]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.tModo === modo)));
    document.querySelectorAll("[data-t-acento]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.tAcento.toLowerCase() === acento.toLowerCase())));
    document.querySelectorAll("[data-t-sin-desenfoque]").forEach(b => b.setAttribute("aria-pressed", String(sinDesenfoque)));
  }

  /** Crea el bloque de controles de aspecto dentro de `caja` (reutilizable en cualquier panel). */
  function controles(caja) {
    if (!caja || caja.querySelector(".tAspecto")) return;
    const div = document.createElement("div"); div.className = "tAspecto";
    const fila = (titulo) => { const f = document.createElement("div"); f.className = "tFila"; f.setAttribute("role", "group");
      f.setAttribute("aria-label", titulo); const s = document.createElement("span"); s.className = "tLbl"; s.textContent = titulo; f.append(s); div.append(f); return f; };
    const fm = fila("Modo");
    [["noche", "Noche"], ["dia", "Día"], ["auto", "Auto (8-20 h)"]].forEach(([v, t]) => {
      const b = document.createElement("button"); b.type = "button"; b.className = "tBtn"; b.dataset.tModo = v; b.textContent = t;
      b.addEventListener("click", () => window.ATLAS_ASPECTO.ponerModo(v)); fm.append(b); });
    const fc = fila("Color");
    COLORES.forEach(([n, c]) => {
      const b = document.createElement("button"); b.type = "button"; b.className = "tMuestra"; b.dataset.tAcento = c;
      b.style.background = c; b.title = n; b.setAttribute("aria-label", n);
      b.addEventListener("click", () => window.ATLAS_ASPECTO.ponerAcento(c)); fc.append(b); });
    const fd = fila("Coche o PC antiguo");
    const bd = document.createElement("button"); bd.type = "button"; bd.className = "tBtn"; bd.dataset.tSinDesenfoque = "1";
    bd.textContent = "Ligero, sin efectos"; bd.title = "Fondo liso, sin sombras ni brillos: va más fluido en el coche y en PC antiguos";
    bd.addEventListener("click", () => window.ATLAS_ASPECTO.ponerSinDesenfoque(!sinDesenfoque)); fd.append(bd);
    caja.append(div); pintarBotones();
  }

  window.ATLAS_ASPECTO = {
    COLORES, get modo() { return modo; }, get modoActivo() { return resuelto(); }, get acento() { return acento; },
    get sinDesenfoque() { return sinDesenfoque; }, controles,
    ponerModo(v) { if (!MODOS.includes(v)) return; modo = v; guardar("atlasModo", v); aplicar(); },
    ponerAcento(c) { if (!hexValido(c)) return; acento = c; guardar("atlasAcento", c); aplicar(); },
    ponerSinDesenfoque(on) { sinDesenfoque = !!on; guardar("atlasSinDesenfoque", on ? "1" : "0"); aplicar(); }
  };

  marcar();
  document.addEventListener("DOMContentLoaded", () => { marcar(); pintarBotones(); });
  // «Automático»: se revisa cada minuto y solo se repinta si toca cambiar
  setInterval(() => { if (modo === "auto" && marcar()) avisar(true); }, 60000);
  // Otra ventana de Atlas (o un gráfico del multigráfico) cambió el aspecto: se sigue
  window.addEventListener("storage", e => {
    if (e.key === "atlasModo" && MODOS.includes(e.newValue)) modo = e.newValue;
    else if (e.key === "atlasAcento" && hexValido(e.newValue)) acento = e.newValue;
    else if (e.key === "atlasSinDesenfoque") sinDesenfoque = e.newValue === "1";
    else return;
    aplicar();
  });
})();
