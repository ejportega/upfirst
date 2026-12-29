import path from 'node:path';
import { has, read, list, findFolders } from './project.js';

const EXAMPLES = ['.env.example', '.env.sample', '.env.template', '.env.dist', '.env.local.example', '.env.development.example', '.env.dev.example', '.env.example.local', 'env.example', 'example.env'];
const LOADED = ['.env', '.env.development', '.env.local', '.env.development.local']; // later files win, as in Next.js and Vite
const LINE = /^[ \t]*(#?)[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|`([^`]*)`|([^\n#]*))/gm;

// Tools that pass settings to the app themselves, so an .env file says nothing about what is missing.
const KEEPERS = /\b(doppler|infisical|varlock|dotenvx|chamber|aws-vault|op) (run|exec)\b/;

// { NAME: value }, read the way dotenv reads it. Commented out settings are only included when asked for.
export function parse(text, commented = false) {
  const out = {};
  for (const m of (text ?? '').matchAll(LINE)) {
    if (!m[1] || (commented && !(m[2] in out))) out[m[2]] = (m[3] ?? m[4] ?? m[5] ?? m[6] ?? '').trim();
  }
  return out;
}

// Fills in settings that use other settings, such as DATABASE_URL="postgres://${USER}@localhost/shop"
export function expand(vars) {
  const fill = (value, depth) => depth > 5 ? value : value.replace(/(?<!\\)\$(?:\{(\w+)(?::?-([^}]*))?\}|(\w+))/g, (all, a, fallback, b) => {
    const found = vars[a ?? b];
    return found ? fill(found, depth + 1) : fallback ?? '';
  });
  return Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, k in process.env ? v : fill(v ?? '', 0)]));
}

// The settings an app in this folder would see. What is set in the terminal wins.
export const load = (...dirs) => expand({ ...Object.assign({}, ...dirs.flatMap(dir => LOADED.map(file => parse(read(path.join(dir, file)))))), ...process.env });

const exampleIn = dir => EXAMPLES.map(file => path.join(dir, file)).find(has);
const envFilesIn = dir => list(dir).map(e => e.name).filter(name => /^\.env/.test(name) && !/example|sample|template|dist$|schema|vault/.test(name) && !EXAMPLES.includes(name));
const line = ([name, value]) => `${name}=${!value ? '<your value>' : /^[\w@%./:+<>-]*$/.test(value) ? value : value.includes("'") ? `"${value}"` : `'${value}'`}`;

// Says which settings are missing. It never writes to a settings file, because those belong to the person.
export function env({ cwd, app, root }, command, skip) {
  const keeper = command.match(KEEPERS)?.[1];
  if (keeper) return { notes: [`Settings not checked: this project gets them from ${keeper}`] };

  const here = [...new Set([app, root])];
  const others = findFolders(root, dir => exampleIn(dir), 3).filter(dir => !here.includes(dir) && envFilesIn(dir).length); // apps you have set up before
  const dirs = [...here, ...others].filter(exampleIn);
  return dirs.length ? { checked: 'settings', need: dirs.flatMap(dir => folder(dir, cwd, skip)) } : {};
}

function folder(dir, cwd, skip) {
  const example = path.basename(exampleIn(dir)), files = envFilesIn(dir), show = file => path.relative(cwd, path.join(dir, file)) || file;
  const known = Object.assign({}, ...files.map(file => parse(read(path.join(dir, file)), true)), process.env);
  const missing = Object.entries(parse(read(path.join(dir, example)))).filter(([name]) => !(name in known) && !skip.has(name));
  if (!missing.length) return [];
  const item = (say, tell) => [{ kind: 'settings', say, tell }];

  if (!files.length) return item(`There is no ${show('.env')} file`, [`Make one: ${process.platform === 'win32' ? 'copy' : 'cp'} ${show(example)} ${show('.env')}`, 'Then fill in your own values and run this again']);
  const file = show(LOADED.find(f => files.includes(f)) ?? files[0]), n = missing.length;
  if (n > 10) return item(`${n} settings in ${show(example)} are not in your ${file}`, [`Compare the two files. The first ones are ${missing.slice(0, 5).map(([name]) => name).join(', ')}`]);
  return item(`${n} setting${n > 1 ? 's' : ''} in ${show(example)} ${n > 1 ? 'are' : 'is'} not in your ${file}`, n > 1 ? ['Add these lines:', ...missing.map(m => '  ' + line(m))] : [`Add this line: ${line(missing[0])}`]);
}
