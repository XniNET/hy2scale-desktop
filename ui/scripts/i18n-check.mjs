// Fails when a translation key is missing in any language, or when a
// key used in the sources (t('…') with a literal) exists in none.
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

const dir = new URL('../src/i18n/locales/', import.meta.url);
const langs = ['en', 'zh', 'ko'];
const toPath = (u) => u.pathname.replace(/^\/([A-Za-z]:)/, '$1');
// every area file must exist in every language; a key may live in one area only
const maps = {};
for (const l of langs) {
  maps[l] = {};
  for (const f of readdirSync(toPath(new URL(`${l}/`, dir)))) {
    for (const o of langs) {
      try { statSync(toPath(new URL(`${o}/${f}`, dir))); } catch { console.error(`missing file ${o}/${f}`); process.exitCode = 1; }
    }
    const m = JSON.parse(readFileSync(toPath(new URL(`${l}/${f}`, dir)), 'utf8'));
    for (const k of Object.keys(m)) {
      if (k in maps[l]) { console.error(`duplicate ${l}: ${k} (${f})`); process.exitCode = 1; }
      maps[l][k] = m[k];
    }
  }
}
const all = new Set(langs.flatMap((l) => Object.keys(maps[l])));
let bad = 0;
for (const l of langs) {
  for (const k of all) {
    if (!(k in maps[l])) { console.error(`missing ${l}: ${k}`); bad++; }
    else if (typeof maps[l][k] !== 'string' || maps[l][k].trim() === '') { console.error(`empty ${l}: ${k}`); bad++; }
  }
}
// literal keys used in code
const used = new Set();
const walk = (p) => {
  for (const f of readdirSync(p)) {
    const q = join(p, f);
    if (statSync(q).isDirectory()) walk(q);
    else if (/\.(tsx?|jsx?)$/.test(f)) {
      const src = readFileSync(q, 'utf8');
      for (const m of src.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]/g)) used.add(m[1]);
    }
  }
};
walk(toPath(new URL('../src/', import.meta.url)));
for (const k of used) {
  // plural forms live as key_one / key_other
  if (!all.has(k) && !all.has(`${k}_one`) && !all.has(`${k}_other`)) { console.error(`unknown key used: ${k}`); bad++; }
}
if (bad || process.exitCode) { console.error(`i18n: ${bad} problem(s)`); process.exit(1); }
console.log(`i18n: ${all.size} keys, ${used.size} used literally, en/zh/ko complete`);
