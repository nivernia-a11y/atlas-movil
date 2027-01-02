/* Atlas móvil · ayudas que usan todos los ficheros. Se carga antes que los demás. */
(function (global) {
  'use strict';
  const CARACTER = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
  /** Texto que se puede meter en la página sin que se lea como código. */
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => CARACTER[c]);
  /** Deja escrito en la consola un fallo que no impide seguir; cada uno, una sola vez. */
  const vistos = new Set();
  const fallo = (donde, e) => {
    const t = `${donde}: ${(e && e.message) || e}`;
    if (vistos.has(t)) return;
    vistos.add(t); console.warn('Atlas ·', t);
  };
  /** Lee un dato guardado en este móvil; si no está o está roto, da el valor por defecto. */
  const leer = (k, d) => {
    try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch (e) { fallo('no se pudo leer ' + k, e); return d; }
  };
  /** Guarda un dato en este móvil. Devuelve false si el navegador no deja. */
  const escribir = (k, v) => {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { fallo('no se pudo guardar ' + k, e); return false; }
  };
  global.AtlasUtil = {esc, leer, escribir, fallo};
})(typeof window !== 'undefined' ? window : globalThis);
