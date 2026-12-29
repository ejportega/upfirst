import fs from 'node:fs';
import path from 'node:path';
import { has, read, findFolders } from './files.js';

const EXAMPLES = ['.env.example', '.env.sample', '.env.template', '.env.local.example'];
export const MINE = ['.env', '.env.development', '.env.local', '.env.development.local']; // later files win
const LINE = /^[ \t]*(#?)[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\n#]*))/gm;

// { NAME: value }. Settings that are commented out are only included when asked for.
export function parse(text, commented = false) {
  const out = {};
  for (const m of (text ?? '').matchAll(LINE)) if (!m[1] || (commented && !(m[2] in out))) out[m[2]] = (m[3] ?? m[4] ?? m[5] ?? '').trim();
  return out;
}
export const load = dir => Object.assign({}, ...MINE.map(f => parse(read(path.join(dir, f)))));

const placeholder = v => !v || /^<.*>$|^(your|change|replace|insert|enter|todo|xxx|\.\.\.)|[_-](here|goes[_-]here)$|\.\.\.$|x{4,}/i.test(v);

function folder(dir, needed, skip) {
  const example = EXAMPLES.map(f => path.join(dir, f)).find(has); if (!example) return [];
  const mine = MINE.map(f => path.join(dir, f)).filter(has), where = path.relative(process.cwd(), dir), at = where && !where.startsWith('..') ? where + '/' : '';
  const want = parse(read(example)), to = mine[0] ?? path.join(dir, '.env');
  if (!mine.length && !needed) return [];
  const known = Object.assign({}, ...mine.map(f => parse(read(f), true)), process.env);
  const add = Object.entries(want).filter(([k]) => !(k in known) && !skip.has(k)); if (!add.length) return [];
  const blank = add.filter(([, v]) => placeholder(v)).map(([k]) => k), names = add.map(([k]) => k);
  return [{ kind: 'env', names, blank, to, example, add: Object.fromEntries(add), fresh: !mine.length,
    say: mine.length ? `${add.length} new setting${add.length > 1 ? 's' : ''} missing from ${at}${path.basename(to)}: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ', …' : ''}` : `There is no ${at}.env file` }];
}

export function env({ root }, cwd, skip = new Set()) {
  const here = new Set([cwd, root]);
  const others = findFolders(root, d => EXAMPLES.some(f => has(path.join(d, f))), 3).filter(d => !here.has(d));
  return [...[...here].flatMap(d => folder(d, true, skip)), ...others.flatMap(d => folder(d, false, skip))];
}

// Settings with a usable default are added. The rest are added as a comment, because an empty value can break an app that a missing one doesn't.
export function addEnv(x) {
  const old = read(x.to), lines = Object.entries(x.add).map(([k, v]) => x.blank.includes(k) ? `# ${k}=` : `${k}=${/^[\w@%./:+-]*$/.test(v) ? v : v.includes("'") ? `"${v}"` : `'${v}'`}`);
  fs.writeFileSync(x.to, (old ? old.replace(/\n*$/, '\n') : '') + lines.join('\n') + '\n');
}
