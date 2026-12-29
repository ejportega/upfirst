import fs from 'node:fs';
import path from 'node:path';

export const has = f => fs.existsSync(f);
export const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
export const json = f => { try { return JSON.parse(read(f)); } catch { return null; } };

const LOCKS = { 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun', 'package-lock.json': 'npm' };

// The top of the project: the closest folder upwards that has a lockfile, without leaving the git repo.
export function project(cwd) {
  for (let d = cwd; ; d = path.dirname(d)) {
    const lock = Object.keys(LOCKS).find(f => has(path.join(d, f)));
    if (lock) return { root: d, lock: path.join(d, lock), pm: LOCKS[lock] };
    if (has(path.join(d, '.git')) || path.dirname(d) === d) return { root: cwd, lock: null, pm: 'npm' };
  }
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'target']);
export function findFolders(dir, want, depth = 5, found = []) {
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* not readable */ }
  for (const e of list) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (want(p)) found.push(p); else if (depth > 0) findFolders(p, want, depth - 1, found);
  }
  return found;
}
