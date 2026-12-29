#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { check } from './check.js';
import { addEnv } from './env.js';
import { json } from './files.js';

const HELP = `upfirst gets your project ready, then starts it.

  upfirst npm run dev     check, fix what's missing, then run the command
  upfirst                 check and fix, without starting anything
  upfirst --check         only look, change nothing (exit code 1 if something is missing)

  --yes                   allow changes to this local database without asking
  --version, --help`;

const args = process.argv.slice(2), flags = new Set();
while (args[0]?.startsWith('-')) flags.add(args.shift());
const self = json(new URL('../package.json', import.meta.url));
if (flags.has('--help') || flags.has('-h')) { console.log(HELP); process.exit(0); }
if (flags.has('--version') || flags.has('-v')) { console.log(self.version); process.exit(0); }
const odd = [...flags].find(f => !['--check', '--yes', '-y'].includes(f)); if (odd) { console.error(`I don't know ${odd}.\n\n${HELP}`); process.exit(2); }

const color = process.stdout.isTTY && !process.env.NO_COLOR, paint = n => s => color ? `\x1b[${n}m${s}\x1b[0m` : s, green = paint(32), yellow = paint(33), dim = paint(2);
const start = performance.now(), show = l => l.forEach(x => console.log(`  ${yellow('•')} ${x.say}${x.tell ? '\n    ' + dim(x.tell) : ''}`));
const run = (cmd, { cwd, env } = {}) => new Promise(done => {
  let out = ''; const c = spawn(cmd, { shell: true, cwd, env: { ...env, ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', d => out += d); c.stderr.on('data', d => out += d); c.on('close', code => done({ ok: code === 0, out }));
});

// Changing a database needs a yes the first time. The answer is kept for that exact database, not just its address.
const memory = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'upfirst', 'databases.json');
async function allowed({ id, name }) {
  const known = json(memory) ?? {}, yes = flags.has('--yes') || flags.has('-y'), save = () => { fs.mkdirSync(path.dirname(memory), { recursive: true }); fs.writeFileSync(memory, JSON.stringify({ ...known, [id]: name }, null, 2) + '\n'); return true; };
  if (known[id]) return true; if (yes) return save();
  if (!process.stdin.isTTY) { console.log(`  ${dim(`Not applied. Run "upfirst --yes" once to allow changes to ${name}`)}`); return false; }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout }), a = await rl.question(`Apply changes to ${name}? I'll remember this. [Y/n] `); rl.close();
  return /^n/i.test(a.trim()) ? false : save();
}

const cwd = process.cwd(); let notes = [], refused = false;
const look = async () => { const all = await check(cwd, args); notes = all.filter(x => x.note); return all.filter(x => !x.note); };
const ready = (extra = '') => { console.log(green('✓ Ready') + dim(extra)); notes.forEach(x => console.log(dim(`  ${x.say}`))); };
let need = await look();
if (flags.has('--check')) { if (need.length) { console.log('Before this app can run:'); show(need); } else ready(); process.exit(need.length ? 1 : 0); }
if (!need.length) ready(` ${Math.round(performance.now() - start)} ms`);
else {
  console.log('Getting this app ready:'); show(need);
  const seen = new Set(need.map(x => x.say));
  for (let round = 0; round < 5; round++) {
    const x = need.find(x => x.add || (x.run && !(x.ask && refused))); if (!x) break; // one step at a time, because each can reveal the next
    if (x.add) {
      addEnv(x); const file = path.relative(cwd, x.to) || x.to, set = x.names.length - x.blank.length;
      console.log(`${green('→')} ${x.fresh ? `made ${file}` : `updated ${file}`}${set ? ` with ${set} default${set > 1 ? 's' : ''}` : ''}`);
      if (x.blank.length) console.log(`  ${yellow('You still need to fill in:')} ${x.blank.join(', ')}`);
    } else {
      if (x.ask && !await allowed(x.ask)) { refused = true; continue; }
      console.log(`${green('→')} ${x.run}`); const r = await run(x.run, x);
      if (!r.ok && /docker/.test(x.run) && /docker (daemon|api|desktop)|docker\.sock|docker: (command )?not found/i.test(r.out)) { console.log(yellow('Docker is not running (or not installed). Start it, then run this again.')); process.exit(1); }
      if (!r.ok) { console.log(r.out.trim() + `\n\n${yellow('That step failed, so I stopped before starting your app.')}`); process.exit(1); }
    }
    const next = await look();
    if (x.run && next.some(y => y.say === x.say)) { console.log(yellow('That step ran, but the problem is still there, so I left it.')); break; }
    show(next.filter(y => !seen.has(y.say))); next.forEach(y => seen.add(y.say)); need = next;
  }
  if (!need.length) ready(); else if (!args.length) process.exit(1);
}
if (args.length) {
  const c = spawn(args[0], args.slice(1), { stdio: 'inherit', shell: process.platform === 'win32' });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { if (s !== 'SIGINT') c.kill(s); });
  c.on('error', () => { console.error(`Could not run "${args[0]}". Is it installed?`); process.exit(127); });
  c.on('exit', (code, sig) => process.exit(sig ? 128 + (os.constants.signals[sig] ?? 0) : code));
}
