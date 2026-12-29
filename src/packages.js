import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { has, read, json, list } from './project.js';

// None of these change the lockfile.
const INSTALL = {
  npm: 'npm install --no-save',
  pnpm: 'pnpm install --frozen-lockfile',
  yarn: 'yarn install --immutable',
  yarn1: 'yarn install --frozen-lockfile',
  bun: 'bun install --frozen-lockfile',
};

export function packages({ app, root, lock, pm }) {
  const own = json(path.join(root, 'package.json')) ?? json(path.join(app, 'package.json'));
  if (!own) return {};
  if (has(path.join(root, '.pnp.cjs'))) return { notes: ["Packages not checked: this project uses Yarn Plug'n'Play"] };

  const text = lock?.endsWith('.lockb') ? null : lock && read(lock);
  const run = INSTALL[pm === 'yarn' && !/^__metadata:/m.test(text ?? '') ? 'yarn1' : pm];
  const need = (say, how = run) => ({ checked: 'packages', need: [{ kind: 'packages', say, run: how, cwd: root }] });

  if (!has(path.join(root, 'node_modules'))) {
    const uses = own.workspaces || has(path.join(root, 'pnpm-workspace.yaml')) || Object.keys({ ...own.dependencies, ...own.devDependencies }).length;
    return uses ? need('Packages are not installed') : { checked: 'packages' };
  }
  if (lock && cutOff(root, pm, text)) return need(`The last ${pm} install did not finish`, again(root, pm, run));
  const old = [...new Set([...absent(app, root), ...absent(root, root), ...(text ? outdated[pm](root, text) : [])])];
  if (!old.length) return { checked: 'packages' };
  const names = old.filter(Boolean);
  if (!names.length) return need('Packages are out of date');
  return need(`${names.length} package${names.length > 1 ? 's are' : ' is'} missing or out of date (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''})`);
}

// npm, pnpm and yarn write a record at the end of an install, so without one it was cut off.
function cutOff(root, pm, text) {
  const inside = file => has(path.join(root, 'node_modules', file));
  if (has(startedNote(root)) && !inside('.package-lock.json') && !inside('.yarn-integrity') && !(pnpmMajor(root) >= 10)) return true; // newer pnpm keeps a good record itself
  if (pm === 'npm') return !inside('.package-lock.json') && /"(\S*\/)?node_modules\/[^"]+": *\{/.test(text ?? '');
  if (pm === 'pnpm') return inside('.pnpm') && !inside('.modules.yaml');
  if (pm !== 'yarn' || inside('.package-lock.json') || inside('.pnpm')) return false; // installed with something else
  if (!/^__metadata:/m.test(text ?? '')) return !inside('.yarn-integrity') && /^ {2}resolved /m.test(text ?? '');
  return !inside('.yarn-state.yml') && /^nodeLinker: *["']?node-modules\b/m.test(read(path.join(root, '.yarnrc.yml')) ?? '');
}

// The pnpm version that did the last install.
const pnpmMajor = root => Number(read(path.join(root, 'node_modules/.modules.yaml'))?.match(/packageManager["']?: ["']?pnpm@(\d+)/)?.[1]);

// The command that also runs the setup steps that were missed. A normal install skips those in npm, bun and older pnpm.
function again(root, pm, run) {
  if (pm === 'npm') return 'npm ci';
  if (pm === 'bun') return `${run} --force`;
  return pm === 'pnpm' && has(path.join(root, 'node_modules/.modules.yaml')) ? `${run} && pnpm rebuild${has(path.join(root, 'pnpm-workspace.yaml')) ? ' -r' : ''}` : run;
}

// Some installs leave no sign that they were cut off, so upfirst keeps a note while one that it started is running.
// It is outside the project, because yarn empties node_modules. "wx" never writes through a link that someone else put there.
const startedNote = root => path.join(os.tmpdir(), `upfirst-${createHash('sha256').update(root).digest('hex').slice(0, 16)}`);
export const installStarted = root => { try { fs.writeFileSync(startedNote(root), '', { flag: 'wx' }); } catch {} };
export const installFinished = root => { try { fs.unlinkSync(startedNote(root)); } catch {} };

// Packages named in package.json that are simply not there, whatever the lockfile says.
function absent(dir, root) {
  const own = json(path.join(dir, 'package.json')) ?? {};
  const names = Object.keys({ ...own.dependencies, ...(process.env.NODE_ENV === 'production' ? {} : own.devDependencies) });
  const places = [];
  for (let d = dir; ; d = path.dirname(d)) { places.push(path.join(d, 'node_modules')); if (d === root || path.dirname(d) === d) break; }
  return names.filter(name => !own.optionalDependencies?.[name] && !places.some(place => has(path.join(place, name))));
}

// The version that code in this folder would really load.
function loaded(dir, root, name) {
  for (let d = dir; ; d = path.dirname(d)) {
    const version = json(path.join(d, 'node_modules', name, 'package.json'))?.version;
    if (version || d === root || path.dirname(d) === d) return version?.replace(/^[v=]+/, '');
  }
}

// Compares the lockfile with the record that each package manager keeps in node_modules.
const outdated = {
  npm(root, text) {
    const got = json(path.join(root, 'node_modules/.package-lock.json'))?.packages;
    if (!got) return [];
    return Object.entries(JSON.parse(text).packages ?? {})
      .filter(([where, p]) => where.includes('node_modules/') && !p.link && !p.optional && !p.devOptional && !p.peer)
      .filter(([where, p]) => got[where]?.version !== p.version || (/^git/.test(p.resolved ?? '') && got[where].resolved !== p.resolved))
      .map(([where]) => where.split('node_modules/').at(-1));
  },

  pnpm(root, text) {
    const app = yaml => yaml?.split(/^---\s*$/m).at(-1); // the first part can list pnpm's own tools
    const got = app(read(path.join(root, 'node_modules/.pnpm/lock.yaml')));
    if (got == null || got === app(text)) return [];
    // They can differ for good reasons, such as installing only one app, so pnpm has the last word.
    if (pnpmMajor(root) >= 10) {
      const asked = spawnSync('pnpm', ['--config.verify-deps-before-run=error', 'exec', 'node', '-e', '0'], { cwd: root, stdio: 'ignore', shell: process.platform === 'win32' });
      if (asked.status === 0) return [];
    }
    const direct = yaml => new Map([...(yaml.match(/^importers:\n([\s\S]*?)(?=^\S)/m)?.[1] ?? '').matchAll(/^ {6}'?([^\s':]+)'?:\n {8}specifier: .*\n {8}version: (\S+)/gm)].map(m => [m[1] + ' ' + m[2], m[1]]));
    const have = direct(got);
    const names = [...direct(app(text))].filter(([key]) => !have.has(key) && !/ (link|file|workspace):/.test(key)).map(([, name]) => name);
    return names.length ? names : ['']; // something deeper changed, so there is no useful name to show
  },

  yarn(root, text) {
    const nameOf = key => key.replace(/^(.[^@]*)@.*$/s, '$1');
    const v1 = json(path.join(root, 'node_modules/.yarn-integrity'))?.lockfileEntries;
    if (v1) {
      return [...text.matchAll(/^(\S.*):\n((?:[ \t].*\n?)+)/gm)].flatMap(([, keys, body]) => {
        const url = body.match(/resolved "([^"]+)"/)?.[1];
        return keys.split(', ').map(k => k.replaceAll('"', '')).filter(key => url && v1[key] !== url).map(nameOf);
      });
    }
    // yarn's pnpm-style layout keeps no record, and can leave an old one behind, so there the packages themselves are read
    const pnpmStyle = /^nodeLinker: *["']?pnpm\b/m.test(read(path.join(root, '.yarnrc.yml')) ?? '');
    const state = pnpmStyle ? null : read(path.join(root, 'node_modules/.yarn-state.yml'));
    const clean = id => id.replace(/@virtual:[^#]*#/, '@').replace(/(@npm:[^#]*?)::.*$/, '$1');
    const got = new Set();
    for (const { name: dir } of pnpmStyle ? list(path.join(root, 'node_modules/.store')) : []) {
      const own = json(path.join(root, 'node_modules/.store', dir, 'package/package.json'));
      if (own) got.add(`${own.name}@npm:${own.version}`);
    }
    if (!state && !got.size) return [];
    for (const [, id] of (state ?? '').matchAll(/^"([^"]+)":/gm)) {
      // A patched package stands in for the original, so both count as installed.
      for (let now = clean(id), last; now && now !== last;) {
        got.add(now);
        last = now;
        now = decodeURIComponent(now.match(/@patch:([^#]+)#/)?.[1] ?? '');
      }
    }
    const blocks = text.split(/\n\n/).filter(block => / {2}resolution: /.test(block)).map(block => ({
      keys: block.match(/^"?(.+?)"?:\n/m)[1].split(', '),
      id: clean(block.match(/^ {2}resolution: "([^"]+)"/m)[1]),
      otherSystem: /^ {2}conditions:/m.test(block),
      version: block.match(/^ {2}version: "?([^"\n]+)/m)?.[1],
      needs: [...(block.match(/^ {2}dependencies:\n((?: {4}.*\n?)+)/m)?.[1] ?? '').matchAll(/^ {4}"?([^":]+)"?: "?([^"\n]+)"?/gm)]
        .map(([, name, range]) => `${name}@${/^[a-z+]+:/.test(range) ? range : 'npm:' + range}`),
    }));
    // The lockfile also lists packages for other systems. Only what something installed here asks for is missing.
    const keys = new Map(blocks.flatMap(b => b.keys.map(key => [key, b])));
    const asked = new Set(blocks.filter(b => got.has(b.id) || b.id.includes('@workspace:')).flatMap(b => b.needs));
    const replaced = new Set([...asked].filter(key => !keys.has(key)).map(nameOf)); // by "resolutions" in package.json
    const missing = blocks.filter(b => !b.otherSystem && (state ? /@(npm|patch):/ : /@npm:/).test(b.id) && !got.has(b.id))
      .filter(b => b.keys.some(key => asked.has(key) || replaced.has(nameOf(key))))
      .map(b => nameOf(b.id));
    // Both versions can be there while an app still loads the old one.
    const wrong = blocks.filter(b => b.id.includes('@workspace:')).flatMap(b => b.needs.filter(key => {
      const want = keys.get(key), have = want?.id.includes('@npm:') && loaded(path.join(root, b.id.split('@workspace:')[1]), root, nameOf(key));
      return have && have !== want.version;
    }).map(nameOf));
    return [...missing, ...wrong];
  },

  bun(root, text) {
    let lock;
    try { lock = JSON.parse(text.replace(/,(\s*[\]}])/g, '$1')); } catch { return []; }
    const all = Object.entries(lock.packages ?? {}).map(([key, [id, , info]]) => ({ key, name: id.replace(/(.)@.*$/, '$1'), version: id.replace(/^.[^@]*@/, ''), otherSystem: info?.os || info?.cpu }))
      .filter(p => /^\d/.test(p.version) && !p.otherSystem);
    const find = new Map(all.map(p => [p.key, p]));
    // What each app asks for itself has to be there, in that version.
    const direct = Object.entries(lock.workspaces ?? {}).flatMap(([dir, own]) => Object.keys({ ...own.dependencies, ...own.devDependencies }).filter(name => {
      const want = (dir && find.get(`${own.name}/${name}`)) || find.get(name);
      return want && !own.optionalDependencies?.[name] && loaded(path.join(root, dir), root, name) !== want.version;
    }));
    // Of the rest, it's enough to look for old versions. New ones only come in when something above them changed.
    const store = list(path.join(root, 'node_modules/.bun')).map(e => e.name.replaceAll('+', '/'));
    const deeper = all.filter(p => {
      if (!store.length) { const have = p.key === p.name && json(path.join(root, 'node_modules', p.name, 'package.json'))?.version; return have && have !== p.version; }
      const same = store.filter(dir => dir.startsWith(p.name + '@'));
      return same.length && !same.some(dir => dir === `${p.name}@${p.version}` || dir.startsWith(`${p.name}@${p.version}/`));
    }).map(p => p.name);
    return [...direct, ...deeper];
  },
};
