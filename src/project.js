import fs from 'node:fs';
import path from 'node:path';

export const has = file => fs.existsSync(file);
export const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
export const json = file => { try { return JSON.parse(read(file)); } catch { return null; } };
export const list = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

// Text from the project is only put in a command when the shell can't take it for another command.
export const plainText = text => !/[^\p{L}\p{N}\s@%+=:,./_~-]|[\r\n]/u.test(text);

const LOCKFILES = { 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun', 'package-lock.json': 'npm' };

// What each package manager leaves behind in node_modules. It shows which one was really used.
const TRACES = { pnpm: ['.pnpm'], yarn: ['.yarn-integrity', '.yarn-state.yml'], bun: ['.bun'], npm: ['.package-lock.json'] };

const lockfilesIn = dir => Object.keys(LOCKFILES).filter(file => has(path.join(dir, file)));
const installedWith = (dir, pm) => TRACES[pm].some(file => has(path.join(dir, 'node_modules', file)));
const isWorkspace = dir => has(path.join(dir, 'pnpm-workspace.yaml')) || Boolean(json(path.join(dir, 'package.json'))?.workspaces);

// app:  the closest folder with a package.json, like npm uses.
// root: the folder where packages are installed. In a repo with several apps, that is the top one.
export function findProject(cwd) {
  const folders = [];
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    folders.push(dir);
    if (has(path.join(dir, '.git'))) break;
    if (path.dirname(dir) === dir) { // not in a git repo, so don't wander up into someone's home folder
      folders.length = folders.findIndex(d => has(path.join(d, 'package.json'))) + 1 || 1;
      break;
    }
  }
  const app = folders.find(dir => has(path.join(dir, 'package.json'))) ?? cwd;
  const above = folders.slice(folders.indexOf(app));
  const root = above.find(dir => lockfilesIn(dir).some(file => installedWith(dir, LOCKFILES[file])))
    ?? above.findLast(isWorkspace)
    ?? above.find(dir => lockfilesIn(dir).length)
    ?? app;

  const files = lockfilesIn(root);
  const chosen = json(path.join(root, 'package.json'))?.packageManager?.split('@')[0];
  const lock = files.find(file => LOCKFILES[file] === chosen) ?? files.find(file => installedWith(root, LOCKFILES[file])) ?? files[0];
  return { cwd, app, root, lock: lock && path.join(root, lock), pm: lock ? LOCKFILES[lock] : chosen in TRACES ? chosen : 'npm' };
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'target']);

// Every folder below this one that passes the test. It doesn't look inside the ones it finds.
export function findFolders(dir, test, depth = 5) {
  return list(dir).filter(e => e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name)).flatMap(e => {
    const folder = path.join(dir, e.name);
    return test(folder) ? [folder] : depth ? findFolders(folder, test, depth - 1) : [];
  });
}

// What a command really runs: "npm run dev" becomes what "dev" says in package.json.
export function unfold(args, app) {
  const scripts = json(path.join(app, 'package.json'))?.scripts ?? {};
  const names = [];
  let text = args.join(' ');
  for (;;) {
    const call = text.match(/(?:^|[;&|]\s*)(?:npm|pnpm|yarn|bun)(?: run)? ([\w:.-]+)/);
    if (!call || !scripts[call[1]] || names.includes(call[1])) return { text, names };
    names.push(call[1]);
    text = text.replace(call[0], () => ` ${scripts[call[1]]} `);
  }
}
