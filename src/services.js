import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { has, json, plainText } from './project.js';

export const isLocal = host => /^(localhost|127(\.\d+){3}|0\.0\.0\.0|::1)$/.test(host.replace(/^\[|\]$/g, ''));

export const answers = (host, port) => new Promise(done => {
  const socket = net.connect({ host: host.replace(/^\[|\]$/g, ''), port, timeout: 2000 });
  const end = result => { socket.destroy(); done(result); };
  socket.on('connect', () => end(true)).on('error', () => end(false)).on('timeout', () => end(false));
});

// Settings that hold the address of the app itself.
export const OWN_ADDRESS = /^(\w+_)?(APP|WEBAPP|WEB|SITE|WEBSITE|BASE|NEXTAUTH|AUTH|SERVER)_?(URL|ORIGIN)$/;

const USUAL_PORT = { postgres: 5432, postgresql: 5432, redis: 6379, rediss: 6379, mysql: 3306, mariadb: 3306, mongodb: 27017, amqp: 5672, nats: 4222, clickhouse: 9000 };
const HOST_SETTINGS = { REDIS: 6379, VALKEY: 6379, POSTGRES: 5432, PG: 5432, MYSQL: 3306, MONGO: 27017, SMTP: 1025, MINIO: 9000, S3: 0 }; // S3 can be several things, so it has no usual port

// The ports that databases, caches, queues, storage and mail catchers use inside their container.
// Only these are started, so upfirst can't start a second copy of the app you are about to run.
const SERVICE_PORTS = new Set([5432, 3306, 27017, 6379, 5672, 9092, 4222, 11211, 9000, 8123, 9200, 7700, 8108, 6333, 3900, 4566, 10000, 1025, 2379]);

// Everything on this computer that the settings point to. "certain" means the app can't use it for anything but a service.
export function addresses(vars) {
  const found = new Map();
  const add = (name, host, port, certain) => { if (isLocal(host) && port && !found.has(port)) found.set(port, { name, host, port, certain }); };
  for (const [name, value] of Object.entries(vars)) {
    const m = value.match(/^([a-z][a-z0-9]*)(?:\+[a-z]+)?:\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/?#\s,]+)(?::(\d+))?/i);
    if (!m) continue;
    const usual = USUAL_PORT[m[1].toLowerCase()];
    if (usual || !(name in process.env)) add(name, m[2], Number(m[3] ?? usual ?? 0), Boolean(usual)); // a web address in the terminal is often a proxy, not a service
  }
  for (const [name, value] of Object.entries(vars)) { // such as REDIS_HOST and REDIS_PORT, or S3_ENDPOINT and S3_PORT
    const start = name.match(/^(.+_|PG)(?:HOST|ENDPOINT)$/)?.[1], kind = start && Object.keys(HOST_SETTINGS).find(k => start.split('_').includes(k));
    if (kind) add(name, value, Number(vars[start + 'PORT'] ?? HOST_SETTINGS[kind]), kind !== 'SMTP');
  }
  return [...found.values()];
}

// The ways this project starts its services: first the ones written in its own scripts, then the usual file names.
function composeSetups({ app, root }) {
  const dirs = [...new Set([app, root])];
  const flag = /\s+(?:-f|--file|-p|--project-name|--project-directory|--env-file)[ =]\S+/;
  const command = new RegExp(`docker[ -]compose((?:${flag.source})+)\\s+up\\b`, 'g');
  const scripted = dirs.flatMap(dir => Object.values(json(path.join(dir, 'package.json'))?.scripts ?? {}).flatMap(text => [...text.matchAll(command)].map(m => ({ cwd: dir, flags: m[1].trim() })))).filter(s => !/\b(prod\w*|staging|tests?|e2e|ci)\b/.test(s.flags) && plainText(s.flags));

  const usual = [...dirs, path.join(root, 'docker')].flatMap(dir => ['.dev', '.local', '-dev', '-local', ''].flatMap(kind =>
    ['compose', 'docker-compose'].flatMap(name => ['.yaml', '.yml'].map(end => name + kind + end)).filter(file => has(path.join(dir, file))).map(file => ({ cwd: dir, flags: kind ? `-f ${file}` : '' }))));
  const seen = new Set();
  return [...scripted, ...usual].filter(s => { const key = s.cwd + ' ' + s.flags; return !seen.has(key) && seen.add(key); });
}

const inside = (place, dir) => (place + path.sep).startsWith(dir + path.sep);

// Is this the app's own folder, one around it, or a package in it?
function hasCode(place, folders) {
  try { place = fs.realpathSync(place); } catch {}
  const isPackage = path.basename(place) === 'package.json' || has(path.join(place, 'package.json'));
  return folders.some(own => inside(own, place) || (isPackage && inside(place, own)));
}

// Could this container be the app you are about to run? Then it has your code or takes your port. Docker also starts what it depends on, so that counts too.
function couldBeApp(containers, name, own) {
  const s = containers[name] ?? {}, places = [s.build?.context, ...(s.volumes ?? []).filter(v => v.type === 'bind').map(v => v.source)].filter(Boolean);
  return (s.ports ?? []).some(p => own.ports.includes(Number(p.published))) || places.some(place => hasCode(place, own.folders)) || Object.keys(s.depends_on ?? {}).some(other => couldBeApp(containers, other, own));
}

// Asks Docker itself how it reads the files, so anything Docker understands works here too.
function askCompose({ cwd, flags }, own) {
  const r = spawnSync(`docker compose ${flags} --profile "*" config --format json`, { cwd, shell: true, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) return { error: r.stderr.trim().split('\n').at(-1) || 'docker compose failed' };
  const containers = JSON.parse(r.stdout).services ?? {};
  return { services: Object.entries(containers).flatMap(([name, s]) => (s.ports ?? []).map(p => ({ name, port: Number(p.published), inside: p.target, maybeApp: Boolean(s.build) || couldBeApp(containers, name, own) }))) };
}

export async function services(project, vars, skip, own) {
  const all = addresses(vars).filter(a => !skip.has(a.name)), need = [], notes = [], starts = new Map();
  if (!all.length) return {};
  const up = await Promise.all(all.map(a => answers(a.host, a.port))), down = all.filter((_, i) => !up[i]);
  const setups = down.length ? composeSetups(project).map(setup => ({ setup, ...askCompose(setup, own) })) : [];

  for (const a of down) {
    // On other ports, only start what a file made for development takes ready-made, and never what could be the app itself.
    const fits = setup => s => s.port === a.port && (SERVICE_PORTS.has(s.inside) || (setup.flags && !s.maybeApp && !OWN_ADDRESS.test(a.name)));
    const from = setups.find(s => s.services?.some(fits(s.setup))), service = from?.services.find(fits(from.setup)).name;
    if (service && !skip.has(service)) starts.set(from.setup, new Map(starts.get(from.setup)).set(service, a.port));
    else if (!service && a.certain) need.push({ kind: 'services', say: `Nothing is answering at ${a.host}:${a.port}, which ${a.name} points to`, tell: ['Start it, then run this again'] });
  }
  if (need.length) for (const { setup, error } of setups) if (error) notes.push(`Could not read the Docker Compose file${setup.flags ? ` (${setup.flags})` : ''}: ${error}`);
  for (const [setup, found] of starts) {
    need.unshift({ kind: 'services', say: `${[...found].map(([name, port]) => `${name} (port ${port})`).join(', ')} ${found.size > 1 ? 'are' : 'is'} not running`,
      run: ['docker compose', setup.flags, 'up -d --wait', ...found.keys()].filter(Boolean).join(' '), cwd: setup.cwd });
  }
  return { checked: (starts.size || all.some((a, i) => a.certain || (up[i] && !OWN_ADDRESS.test(a.name)))) && 'services', need, notes };
}
