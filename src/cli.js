#!/usr/bin/env node
import os from 'node:os';
import readline from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { check } from './check.js';
import { json } from './project.js';

const HELP = `upfirst gets your project ready, then starts it.

  upfirst bun run dev     check, fix what it can, then run the command
  upfirst                 check and fix, without starting anything
  upfirst --check         only look, change nothing (exit code 1 if something is missing)

  --yes                   fix without asking, for scripts
  --version, --help`;

const args = process.argv.slice(2), flags = new Set();
while (args[0]?.startsWith('-')) flags.add(args.shift());
const flag = (...names) => names.some(name => flags.has(name));
if (flag('--help', '-h')) { console.log(HELP); process.exit(0); }
if (flag('--version', '-v')) { console.log(json(new URL('../package.json', import.meta.url)).version); process.exit(0); }
const unknown = [...flags].find(f => !['--check', '--yes', '-y'].includes(f));
if (unknown) { console.error(`I don't know ${unknown}.\n\n${HELP}`); process.exit(2); }

const color = process.stdout.isTTY && !process.env.NO_COLOR, paint = code => text => color ? `\x1b[${code}m${text}\x1b[0m` : text;
const green = paint(32), yellow = paint(33), dim = paint(2);
const show = need => { for (const x of need) console.log([`  ${yellow('•')} ${x.say}`, ...(x.tell ?? []).map(line => '    ' + dim(line))].join('\n')); };
const sum = r => {
  if (r.checked.length) console.log(green('✓ Ready') + dim(` (checked ${r.checked.join(', ')})`));
  else console.log(yellow('Nothing to check here') + dim(' (no package.json, .env.example or local services)'));
  notes(r);
};
const notes = r => { for (const text of r.notes) console.log(dim(`  ${text}`)); };

let now = await check(args);
if (flag('--check')) {
  if (!now.need.length) { sum(now); process.exit(0); }
  console.log("What's missing:");
  show(now.need);
  notes(now);
  process.exit(1);
}
if (now.need.length) await fix(); else sum(now);
if (now.need.length && !args.length) process.exit(1);
if (args.length) start();

async function fix() {
  console.log(now.need.some(x => x.run) ? 'Getting this app ready:' : 'Check this first:');
  show(now.need);
  const seen = new Set(now.need.map(x => x.say)), left = new Set();
  let steps = 0;
  for (let x; (x = now.need.find(x => x.run && !left.has(x.say)));) { // one step at a time, because each can reveal the next
    if (!await yes(x)) { left.add(x.say); continue; }
    await run(x);
    steps++;
    now = await check(args, { wait: x.kind === 'services' ? 30_000 : 0 });
    if (now.need.some(y => y.say === x.say)) { left.add(x.say); console.log(yellow('  That step ran, but the problem is still there')); }
    show(now.need.filter(y => !seen.has(y.say)));
    for (const y of now.need) seen.add(y.say);
  }
  if (!now.need.length) sum(now);
  else {
    if (steps) { console.log('Still up to you:'); show(now.need.map(x => x.run ? { ...x, tell: [`To do it yourself: ${x.run}`] } : x)); }
    notes(now);
  }
}

// Nothing runs without a yes.
async function yes(x) {
  if (flag('--yes', '-y') || !process.stdin.isTTY) console.log(`${green('→')} ${x.run}`);
  if (flag('--yes', '-y')) return true;
  if (!process.stdin.isTTY) { console.log(dim('  Not run, because nobody is here to say yes. Use --yes to run it anyway')); return false; }
  const ui = readline.createInterface({ input: process.stdin, output: process.stdout });
  ui.on('SIGINT', () => { console.log(); process.exit(130); });
  const answer = await Promise.race([ui.question(`Run ${green(x.run)}${x.on ? ` on ${x.on}` : ''}? [Y/n] `), new Promise(done => ui.on('close', () => done('n')))]); // Ctrl+D is a no
  ui.close();
  return !/^n/i.test(answer.trim());
}

// Runs one step. It shows how long it has been running, and its output only when it fails.
async function run({ run, cwd, env }) {
  let output = '';
  const started = Date.now(), child = spawn(run, { shell: true, cwd, env: { ...env, ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const clock = process.stdout.isTTY && setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    process.stdout.write(`\r\x1b[K  ${dim(`Running for ${s < 60 ? '' : `${Math.floor(s / 60)}m `}${s % 60}s`)}`);
  }, 1000);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
  const stop = () => { console.log(['', ...output.trim().split('\n').slice(-5), yellow('You stopped it, so your app was not started.')].join('\n')); process.exit(130); };
  process.on('SIGINT', stop);
  const code = await new Promise(done => child.on('close', done));
  process.off('SIGINT', stop);
  if (clock) { clearInterval(clock); process.stdout.write('\r\x1b[K'); }
  if (code === 0) return;
  if (/^docker/.test(run) && /docker (daemon|api|desktop)|docker\.sock|docker: (command )?not found/i.test(output)) console.log(yellow('Docker is not running, or not installed. Start it, then run this again.'));
  else console.log(`${output.trim()}\n\n${yellow('That step failed, so your app was not started.')}`);
  process.exit(1);
}

function start() {
  const child = spawn(args[0], args.slice(1), { stdio: 'inherit', shell: process.platform === 'win32' });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { if (signal !== 'SIGINT') child.kill(signal); }); // Ctrl+C already reaches the app
  child.on('error', () => { console.error(`Could not run "${args[0]}". Is it installed?`); process.exit(127); });
  child.on('exit', (code, signal) => process.exit(signal ? 128 + (os.constants.signals[signal] ?? 0) : code));
}
