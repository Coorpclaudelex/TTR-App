// Baut aus einer Quelle (src/TTR-App.js + src/web-glue.js) alle Varianten:
//  - android/app/src/main/assets/ttr.js   → wird von der Android-App in myTischtennis eingefügt
//  - dist/TTR-App-iPhone.js               → Scriptable-Skript fürs iPhone
//  - dist/TTR-Lesezeichen.txt             → Lesezeichen für jeden Browser
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(root, "src/TTR-App.js"), "utf8");
const glue = fs.readFileSync(path.join(root, "src/web-glue.js"), "utf8");
const sect = (a, b) => {
  const i = src.indexOf(a), j = src.indexOf(b);
  if (i < 0 || j < 0) throw new Error(`Abschnitt nicht gefunden: ${a} … ${b}`);
  return src.slice(i, j);
};
const web = "(()=>{\n" +
  sect("// ---------- Einstellungen ----------", "// ---------- Speicher ----------") +
  sect("// ---------- TTR-Mathematik ----------", "// ---------- Daten eines Mitspielers") +
  sect("// ---------- Hilfsfunktionen Darstellung ----------", "// ---------- Widget ----------") +
  glue + "\n})();\n";

fs.mkdirSync(path.join(root, "android/app/src/main/assets"), { recursive: true });
fs.mkdirSync(path.join(root, "dist"), { recursive: true });
fs.writeFileSync(path.join(root, "android/app/src/main/assets/ttr.js"), web);
fs.writeFileSync(path.join(root, "dist/TTR-App-iPhone.js"), src);

let min = web;
try {
  const { minify } = await import("terser");
  min = (await minify(web, { compress: { passes: 2 }, mangle: true, format: { ascii_only: true } })).code;
} catch (e) {
  console.warn("terser nicht verfügbar – Lesezeichen unkomprimiert:", e.message);
}
fs.writeFileSync(path.join(root, "dist/TTR-Lesezeichen.txt"), "javascript:" + min.replace(/%/g, "%25").replace(/#/g, "%23"));
console.log(`ttr.js ${web.length} Zeichen · Lesezeichen ${min.length} Zeichen`);
