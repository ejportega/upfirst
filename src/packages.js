import path from 'node:path';
import { has, read, json } from './files.js';

// Each function returns the packages whose installed version is not the one in the lockfile.
const compare = {
  npm(root, lock) {
    const want = json(lock)?.packages ?? {}, got = json(path.join(root, 'node_modules/.package-lock.json'))?.packages;
    if (!got) return [];
    return Object.entries(want)
      .filter(([k, v]) => k.includes('node_modules/') && !v.link && !v.optional && !v.devOptional && !v.peer && got[k]?.version !== v.version)
      .map(([k]) => k.split('node_modules/').at(-1));
  },
  pnpm(root, lock) {
    const app = s => s?.split(/^---\s*$/m).at(-1); // the first section can list pnpm's own tools
    const got = app(read(path.join(root, 'node_modules/.pnpm/lock.yaml'))), want = app(read(lock));
    if (got == null || got === want) return [];
    const versions = s => {
      const m = new Map(), body = s.match(/^packages:\n([\s\S]*?)(?=^\S|(?![\s\S]))/m)?.[1] ?? '';
      for (const [, name, v] of body.matchAll(/^  '?(@?[^@'\s]+)@([^:'(]+)[^:]*'?:/gm)) m.set(name, (m.get(name) ?? new Set()).add(v));
      return m;
    };
    const direct = s => new Set([...(s.match(/^importers:\n([\s\S]*?)(?=^\S)/m)?.[1] ?? '').matchAll(/^      '?([^\s':]+)'?:\n        specifier: .*\n        version: (\S+)/gm)].map(m => m[1] + ' ' + m[2]));
    const now = versions(want), old = versions(got), out = new Set(), had = direct(got);
    for (const d of direct(want)) if (!had.has(d) && !/ (link|file|workspace):/.test(d)) out.add(d.split(' ')[0]);
    // pnpm leaves out packages nobody uses, so a missing one only counts when it replaced another version
    for (const [name, vs] of now) if (old.has(name) && [...old.get(name)].some(v => !vs.has(v)) && [...vs].some(v => !old.get(name).has(v))) out.add(name);
    return [...out];
  },
  yarn(root, lock) {
    const text = read(lock), v1 = json(path.join(root, 'node_modules/.yarn-integrity')), state = read(path.join(root, 'node_modules/.yarn-state.yml'));
    const name = s => s.replace(/^"/, '').replace(/(.)@.*$/s, '$1');
    if (v1?.lockfileEntries) {
      const out = new Set();
      for (const [, keys, body] of text.matchAll(/^(\S.*):\n((?:[ \t].*\n?)+)/gm)) {
        const url = body.match(/resolved "([^"]+)"/)?.[1];
        for (const k of keys.split(', ')) { const key = k.replaceAll('"', ''); if (url && v1.lockfileEntries[key] !== url) out.add(name(key)); }
      }
      return [...out];
    }
    if (state) {
      const got = new Set([...state.matchAll(/^"([^"]+)":/gm)].map(m => m[1].replace(/@virtual:[^#]*#/, '@').replace(/::.*$/, ''))), conditional = /^  conditions:/m;
      const names = new Set([...got].map(name)), out = new Set();
      for (const block of text.split(/\n\n/)) {
        const r = block.match(/^  resolution: "([^"]+@npm:[^"]+)"/m)?.[1]?.replace(/::.*$/, '');
        if (r && !conditional.test(block) && !got.has(r) && ![...got].some(g => g.startsWith(r))) out.add(name(r));
      }
      return names.size ? [...out] : [];
    }
    return [];
  },
  bun(root, lock) {
    const text = lock.endsWith('.lock') ? read(lock) : null; if (!text) return [];
    const own = [...Object.keys(json(path.join(root, 'package.json'))?.dependencies ?? {}), ...Object.keys(json(path.join(root, 'package.json'))?.devDependencies ?? {})];
    return own.filter(n => {
      const v = text.match(new RegExp(`^    "${n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}": \\["[^"]*?@(\\d[^"]*)"`, 'm'))?.[1];
      return v && json(path.join(root, 'node_modules', n, 'package.json'))?.version !== v;
    });
  },
};

export function packages({ root, lock, pm }) {
  if (!has(path.join(root, 'package.json')) || has(path.join(root, '.pnp.cjs'))) return [];
  const fix = { run: `${pm} install`, cwd: root };
  const own = json(path.join(root, 'package.json')) ?? {};
  if (!has(path.join(root, 'node_modules'))) return Object.keys({ ...own.dependencies, ...own.devDependencies }).length || own.workspaces || has(path.join(root, 'pnpm-workspace.yaml')) ? [{ kind: 'packages', say: 'Packages are not installed', ...fix }] : [];
  const off = lock ? compare[pm](root, lock) : [];
  if (!off.length) return [];
  return [{ kind: 'packages', names: off, say: `${off.length} package${off.length > 1 ? 's are' : ' is'} missing or out of date (${off.slice(0, 3).join(', ')}${off.length > 3 ? ', …' : ''})`, ...fix }];
}
