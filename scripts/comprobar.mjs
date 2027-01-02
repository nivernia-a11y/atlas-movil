// Auditoría 30-12: comprobación antes de publicar. Lee cada .js y cada <script> de index.html y falla si alguno no
// compila (un error de sintaxis dejaría el móvil en blanco). Comprueba también que index.html declara la CSP.
// Uso: node scripts/comprobar.mjs
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";

let fallos = 0;
const compila = (codigo, nombre) => {
  try { new vm.Script(codigo, { filename: nombre }); }
  catch (e) { fallos++; console.error(`NO COMPILA ${nombre}: ${e.message}`); }
};
for (const f of readdirSync(".").filter(f => f.endsWith(".js"))) compila(readFileSync(f, "utf8"), f);
const html = readFileSync("index.html", "utf8");
[...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].forEach((m, i) => compila(m[1], `index.html <script> nº ${i + 1}`));
if (!/http-equiv="Content-Security-Policy"/.test(html)) { fallos++; console.error("index.html no declara la CSP"); }
console.log(fallos ? `${fallos} fallos` : "Todo compila y la CSP está puesta.");
process.exit(fallos ? 1 : 0);
