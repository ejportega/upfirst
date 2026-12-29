import path from 'node:path';
import { read, json } from './files.js';

// Does this version fit a range such as ">=22.12.0", "^22.11 || >=24" or "22.x"? Anything unusual counts as a yes, so it can't cause a false warning.
export function fits(range, version) {
  const have = version.split('.').map(Number), one = t => {
    const m = t.match(/^(>=|<=|>|<|\^|~|=)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.?[x*])*$/); if (!m) return true;
    const want = m.slice(2).filter(x => x !== undefined).map(Number), i = want.findIndex((n, i) => n !== have[i]), diff = i < 0 ? 0 : have[i] - want[i];
    return { '>=': diff >= 0, '<=': diff <= 0, '>': diff > 0, '<': diff < 0, '^': have[0] === want[0] && diff >= 0, '~': diff >= 0 && have[0] === want[0] && (want.length < 2 || have[1] === want[1]) }[m[1]] ?? diff === 0;
  };
  return / - /.test(range) || range.split('||').some(p => p.replace(/([<>=^~])\s+/g, '$1').trim().split(/\s+/).every(t => !t || one(t)));
}

export function node({ root }, cwd, have = process.versions.node) {
  const pinned = [cwd, root].flatMap(d => ['.nvmrc', '.node-version'].map(f => read(path.join(d, f)))).find(Boolean)?.trim().match(/^v?(\d+)/)?.[1];
  const range = [cwd, root].map(d => json(path.join(d, 'package.json'))?.engines?.node).find(Boolean), want = range ?? pinned; // the range says what works, the pinned version is only a preference
  return !want || fits(want, have) ? [] : [{ kind: 'node', say: `This project needs Node ${want}, and you have ${have}`, tell: `Switch with: nvm install ${pinned ?? want.match(/\d+/g).find(n => +n >= have.split('.')[0]) ?? want}` }];
}
