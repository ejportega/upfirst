import net from 'node:net';
import path from 'node:path';
import { has, read, json } from './files.js';
import { parse } from './env.js';

export const local = host => /^(localhost|127(\.\d+){3}|0\.0\.0\.0|::1|host\.docker\.internal)$/.test(host.replace(/^\[|\]$/g, ''));
export const reachable = (host, port) => new Promise(done => {
  const s = net.connect({ host: host.replace(/^\[|\]$/g, ''), port, timeout: 2000 }), end = v => { s.destroy(); done(v); };
  s.on('connect', () => end(true)).on('error', () => end(false)).on('timeout', () => end(false));
});

const PORT = { postgres: 5432, postgresql: 5432, redis: 6379, rediss: 6379, mysql: 3306, mariadb: 3306, mongodb: 27017, amqp: 5672, nats: 4222, clickhouse: 9000 };
const PAIR = { REDIS: 6379, VALKEY: 6379, POSTGRES: 5432, PG: 5432, MYSQL: 3306, MONGO: 27017, SMTP: 1025 };
// Ports that databases, caches, queues, storage and mail catchers use inside their container. An app's own
// container is never on this list, so upfirst can't start a second copy of the app you are about to run.
const INSIDE = new Set([5432, 3306, 27017, 6379, 5672, 9092, 4222, 11211, 9000, 8123, 9200, 7700, 8108, 6333, 3900, 4566, 10000, 1025, 2379]);

const fill = (s, vars) => s.replace(/\$\{(\w+)(?::?-([^}]*))?[^}]*\}|\$(\w+)/g, (_, a, d, b) => vars[a ?? b] || d || '');

// { name, ports: [[on this machine, in the container]] } for each compose service that starts by default.
export function services(text, vars = {}) {
  const out = []; let now = null, inside = false, key = '';
  for (const raw of (text ?? '').split('\n')) {
    const l = raw.replace(/\s+#.*$/, ''); if (!l.trim() || /^\s*#/.test(l)) continue;
    if (/^\S/.test(l)) { inside = /^services:/.test(l); continue; } if (!inside) continue;
    const s = l.match(/^ {2}["']?([\w.-]+)["']?:\s*$/), k = l.match(/^ {4}([\w-]+):/);
    if (s) { out.push(now = { name: s[1], ports: [] }); key = ''; continue; } if (!now) continue;
    if (k) { key = k[1]; if (key === 'profiles') now.optional = true; }
    if (key !== 'ports') continue;
    const p = fill(l, vars).match(/-\s*["']?(?:[\d.]+:)?(\d+):(\d+)/); if (p) now.ports.push([+p[1], +p[2]]);
    const target = l.match(/target:\s*["']?(\d+)/), published = fill(l, vars).match(/published:\s*["']?(\d+)/);
    if (target) now.ports.push([0, +target[1]]); if (published && now.ports.length) now.ports.at(-1)[0] = +published[1];
  }
  return out.filter(s => !s.optional);
}

// The compose files a developer would start by hand: the ones named in the project's own scripts first.
function composeFiles(root, dirs) {
  const own = dirs.flatMap(d => Object.values(json(path.join(d, 'package.json'))?.scripts ?? {}).filter(s => /\bup\b/.test(s)).flatMap(s => [...s.matchAll(/(?:-f|--file)[ =](\S+\.ya?ml)/g)].map(m => path.join(d, m[1]))));
  const names = ['compose', 'docker-compose'].flatMap(n => ['.dev', '.local', '-dev', '-local', ''].flatMap(k => [`${n}${k}.yml`, `${n}${k}.yaml`]));
  return [...new Set([...own, ...[...dirs, path.join(root, 'docker')].flatMap(d => names.map(n => path.join(d, n)))])].filter(has);
}

// Everything on this machine that the settings point to: [{ name, host, port }]
export function addresses(vars) {
  const out = new Map(), put = (name, host, port, sure) => local(host) && port && !out.has(port) && out.set(port, { name, host, port, sure });
  for (const [k, v] of Object.entries(vars)) {
    const m = v.match(/^([a-z][a-z0-9+]*):\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/?#\s,]+)(?::(\d+))?/i); if (!m) continue;
    const kind = m[1].toLowerCase().replace(/\+.*$/, ''); put(k, m[2], +(m[3] ?? PORT[kind] ?? 0), kind in PORT);
  }
  for (const [k, v] of Object.entries(vars)) {
    const m = k.match(/^(.*_)?HOST$/); if (!m || !m[1]) continue;
    const kind = Object.keys(PAIR).find(n => m[1].split('_').includes(n)); if (kind) put(k, v, +(vars[m[1] + 'PORT'] ?? PAIR[kind]), kind !== 'SMTP');
  }
  return [...out.values()];
}

export async function docker({ root }, dirs, vars, skip = new Set()) {
  const down = (await Promise.all(addresses(vars).filter(a => !skip.has(a.name)).map(async a => await reachable(a.host, a.port) ? null : a))).filter(Boolean); if (!down.length) return [];
  const files = composeFiles(root, dirs).map(f => ({ f, list: services(read(f), { ...parse(read(path.join(path.dirname(f), '.env'))), ...process.env }) })), groups = new Map(), lost = [];
  for (const a of down) {
    const hit = files.map(({ f, list }) => ({ f, s: list.find(s => s.ports.some(([out, into]) => out === a.port && INSIDE.has(into))) })).find(x => x.s);
    if (hit && skip.has(hit.s.name)) continue;
    if (hit) groups.set(hit.f, (groups.get(hit.f) ?? new Map()).set(hit.s.name, a)); else if (a.sure) lost.push(a);
  }
  return [
    ...[...groups].map(([f, m]) => ({ kind: 'services', names: [...m.keys()], say: `${[...m].map(([s, a]) => `${s} (port ${a.port})`).join(', ')} ${m.size > 1 ? 'are' : 'is'} not running`,
      run: `docker compose -f ${/^[\w./-]+$/.test(path.relative(root, f)) ? path.relative(root, f) : JSON.stringify(path.relative(root, f))} up -d --wait ${[...m.keys()].join(' ')}`, cwd: root })),
    ...lost.map(a => ({ kind: 'services', names: [a.name], say: `Nothing is answering at ${a.host}:${a.port}, which ${a.name} points to`, tell: 'Start it, then run this again' })),
  ];
}
