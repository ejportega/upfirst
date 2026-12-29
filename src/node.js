import path from 'node:path';
import { read, json, list } from './project.js';

// Does this version fit a range such as ">=22.12.0", "^22.11 || >=24" or "22.x"?
// Anything unusual counts as a yes, so it can't cause a false warning.
export function fits(range, version) {
  const have = version.split('.').map(Number);
  const one = part => {
    const m = part.match(/^(>=|<=|>|<|\^|~|=)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.?[x*])*$/);
    if (!m) return true;
    const want = m.slice(2).filter(n => n !== undefined).map(Number);
    const at = want.findIndex((n, i) => n !== have[i]);
    const diff = at < 0 ? 0 : have[at] - want[at];
    switch (m[1]) {
      case '>=': return diff >= 0;
      case '<=': return diff <= 0;
      case '>': return diff > 0;
      case '<': return diff < 0;
      case '^': return diff >= 0 && have[0] === want[0];
      case '~': return diff >= 0 && have[0] === want[0] && (want.length < 2 || have[1] === want[1]);
      default: return diff === 0;
    }
  };
  if (/ - /.test(range)) return true;
  return range.split('||').some(option => option.replace(/([<>=^~])\s+/g, '$1').trim().split(/\s+/).every(part => !part || one(part)));
}

// The Node version that the project's own files use, when it isn't yours. It is only a hint for when a step fails.
export function otherNode({ app, root }, have = process.versions.node) {
  const files = [app, root].flatMap(dir => ['.nvmrc', '.node-version'].map(file => path.join(dir, file)));
  for (const dir of [app, root, path.join(root, 'docker')]) files.push(...list(dir).filter(e => /^Dockerfile\b|\.Dockerfile$/i.test(e.name)).map(e => path.join(dir, e.name)));
  for (const file of files) {
    const version = read(file)?.match(/Dockerfile/i.test(path.basename(file)) ? /^FROM\s+(?:--platform=\S+\s+)?(?:\S+\/)?node:(\d+)/mi : /^\s*v?(\d+)/)?.[1];
    if (version) return version === have.split('.')[0] ? null : { version, file: path.relative(root, file) };
  }
  return null;
}

export function node({ app, root }, have = process.versions.node) {
  const dirs = [app, root];
  const pinned = dirs.flatMap(dir => ['.nvmrc', '.node-version'].map(file => read(path.join(dir, file)))).find(Boolean)?.trim().match(/^v?(\d+)/)?.[1];
  const range = dirs.map(dir => json(path.join(dir, 'package.json'))?.engines?.node).find(Boolean);
  const want = range ?? pinned; // the range says what works, and the pinned version is only a preference
  if (!want) return {};
  if (fits(want, have)) return { checked: 'Node' };
  const major = pinned ?? want.match(/\d+/g).find(n => Number(n) >= Number(have.split('.')[0])) ?? want;
  return { checked: 'Node', need: [{ kind: 'node', say: `This project needs Node ${want}, and you have ${have}`, tell: [`Switch with your version manager, such as: nvm install ${major}`] }] };
}
