// Comprueba los cálculos de Atlas móvil contra los resultados del código original (pruebas/esperado.json).
// Uso: node --test pruebas/        (sin instalar nada y sin conexión)
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const RAIZ = new URL('../', import.meta.url);
const leer = f => readFileSync(new URL(f, RAIZ), 'utf8');
const D = JSON.parse(readFileSync(process.env.ESPERADO || new URL('esperado.json', import.meta.url), 'utf8'));

// Cada fichero se ejecuta como en la página: deja su objeto en «window»
const pagina = {console, setTimeout, clearTimeout};
pagina.window = pagina;
vm.createContext(pagina);
const cargar = f => vm.runInContext(leer(f), pagina, {filename: f});
['util.js', 'operar.js', 'velas-delta.js', 'patrones.js', 'ballenas.js'].forEach(cargar);
const plano = x => JSON.parse(JSON.stringify(x));

/** Diferencias entre lo que da el móvil y lo esperado, solo en los campos que tienen los dos. */
function diferencias(movil, bien, ruta = '') {
  if (typeof movil === 'number' && typeof bien === 'number')
    return Math.abs(movil - bien) <= 1e-7 * Math.max(1e-3, Math.abs(bien)) ? [] : [`${ruta}: móvil ${movil}, original ${bien}`];
  if (Array.isArray(movil) && Array.isArray(bien)) {
    if (movil.length !== bien.length) return [`${ruta}: móvil ${movil.length} elementos, original ${bien.length}`];
    return movil.flatMap((x, i) => diferencias(x, bien[i], `${ruta}[${i}]`));
  }
  if (movil && bien && typeof movil === 'object' && typeof bien === 'object')
    return Object.keys(movil).filter(k => k in bien).flatMap(k => diferencias(movil[k], bien[k], `${ruta}.${k}`));
  return movil === bien ? [] : [`${ruta}: móvil ${JSON.stringify(movil)}, original ${JSON.stringify(bien)}`];
}
const iguales = (movil, bien) => assert.deepEqual(diferencias(plano(movil), bien), []);

test('las copias exactas siguen siendo iguales al original', () => {
  for (const [f, huella] of Object.entries(D.copias))
    assert.equal(createHash('sha256').update(leer(f)).digest('hex'), huella, `${f} ya no es igual al de Atlas ${D.version}`);
});

D.casos.forEach(({entrada: e, esperado: b}, i) => {
  const caso = `caso ${i + 1} (${e.tf})`;
  test(`Operar, ${caso}`, () => iguales(pagina.AtlasOperar.analizar(e.velas, e.tf, e.diario, e.btc, e.cfg, ['prueba']), b.operar));
  test(`Liquidez estimada, ${caso}`, () => iguales(pagina.AtlasOperar.liquidezUltima(e.velas), b.liquidez));
  test(`Posición larga, ${caso}`, () =>
    iguales(pagina.AtlasOperar.posicion(e.diario, e.diario.at(-1)[4] * 1.01, e.tramos, {}), b.posicion));
  const filas = e.velas.map(([time, open, high, low, close, volume, vtb]) => ({time, open, high, low, close, volume, vtb}));
  test(`Velas Δ, ${caso}`, () => iguales(pagina.AtlasVelasDelta.calcular(filas, {n: b.n_delta}), b.velas_delta));
  // Los campos que solo tiene uno de los dos (textos del PC) no se comparan
  test(`Patrones y tendencia, ${caso}`, () =>
    iguales(pagina.AtlasPatrones.analizar(filas.map(x => ({...x, time: Math.trunc(x.time / 1000)}))), b.patrones));
  test(`Ballenas, ${caso}`, () => {
    const s = pagina.AtlasBallenas.serie(e.ballenas);
    iguales(s.at(-1), b.ballenas);
    iguales(pagina.AtlasBallenas.resumen(s), b.ballenas);
  });
});
