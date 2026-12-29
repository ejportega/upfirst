import fs from 'node:fs';
import path from 'node:path';
import { has, read, json, findFolders } from './files.js';
import { local, reachable } from './services.js';

const EXEC = { npm: 'npx', pnpm: 'pnpm exec', yarn: 'yarn', bun: 'bunx' }, list = (d, want) => { try { return fs.readdirSync(d).filter(want).sort(); } catch { return []; } };

// Every migration tool: where its files are, what it calls them, and how to ask the database which ones ran.
const TOOLS = [
  { name: 'Prisma', is: d => path.basename(d) === 'migrations' && has(path.join(d, 'migration_lock.toml')), files: d => list(d, f => has(path.join(d, f, 'migration.sql'))),
    table: '_prisma_migrations', sql: 'select migration_name n from _prisma_migrations where finished_at is not null and rolled_back_at is null', run: 'prisma migrate deploy', then: 'prisma generate', setup: /^(schema\.prisma|prisma\.config\.\w+)$/ },
  { name: 'Drizzle', is: d => has(path.join(d, 'meta/_journal.json')), files: d => json(path.join(d, 'meta/_journal.json')).entries.map(e => ({ n: e.tag, at: e.when })),
    table: 'drizzle.__drizzle_migrations', sql: 'select created_at at from drizzle.__drizzle_migrations', run: 'drizzle-kit migrate', setup: /^drizzle[\w.-]*\.config\.\w+$|^drizzle\.config\.\w+$/ },
  { name: 'Knex', is: d => path.basename(d) === 'migrations' && ['js', 'cjs', 'mjs', 'ts'].some(x => has(path.join(d, `../knexfile.${x}`))), files: d => list(d, f => /\.(c|m)?(js|ts)$/.test(f) && !f.endsWith('.d.ts')),
    table: 'knex_migrations', sql: 'select name n from knex_migrations', run: 'knex migrate:latest', setup: /^knexfile\.\w+$/ },
];

// The setting this folder's own config reads its address from, such as env("DATABASE_URL") or process.env.DATABASE_URL
function setting(dir, home, tool, vars) {
  const isPg = k => /^postgres(ql)?:\/\//.test(vars[k] ?? ''), places = [...new Set([dir, path.dirname(dir), path.join(home, 'prisma'), home])];
  const text = places.flatMap(d => list(d, f => tool.setup.test(f)).map(f => read(path.join(d, f)))).join('\n').replace(/^\s*\/\/.*$/gm, '');
  const named = [...text.matchAll(/\benv(?:\(\s*["']|\.|\[\s*["'])(\w+)/g)].map(m => m[1]);
  return { named: named.find(isPg), guess: named.some(n => /URL|URI|DATABASE|PG|POSTGRES/i.test(n)) ? null : ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URI', 'DB_URL', ...Object.keys(vars).filter(k => /DATABASE|POSTGRES|DB/.test(k) && !/TEST|SHADOW|REPLICA|READ/.test(k))].find(isPg) };
}

export async function database(project, cwd, config, varsFor) {
  const { root } = project, found = new Map();
  for (const s of new Set([cwd, root])) { for (const t of TOOLS) for (const d of t.is(s) ? [s] : findFolders(s, t.is)) found.set(d, t); if (found.size) break; } // the app you are in wins over the rest of the repo
  const out = await Promise.all([...found].map(([dir, tool]) => one(project, dir, tool, config, varsFor, found.size === 1)));
  const all = out.flat(), lost = all.filter(x => x.lost);
  return lost.length > 1 ? [...all.filter(x => !x.lost), note(`no Postgres address found for ${lost.length} folders of database changes`)] : all;
}

// Something that could not be checked. It is not a problem to fix, but "Ready" alone would claim too much.
const note = (why, more) => ({ kind: 'database', note: true, say: `Database not checked: ${why}`, ...more });

async function one({ root, pm }, dir, tool, config, varsFor, only) {
  let home = path.dirname(dir); while (home !== root && !has(path.join(home, 'package.json'))) home = path.dirname(home);
  const vars = varsFor(home), { named, guess } = setting(dir, home, tool, vars), pick = named ?? (only ? guess : null);
  if (!pick) return [note(`no Postgres address in your .env files or terminal for ${path.relative(root, dir)}`, { lost: true })];
  let url; try { url = new URL(vars[pick]); } catch { return [{ kind: 'database', say: `${pick} is not a valid address`, tell: 'Fix it in your .env file' }]; }
  const port = +url.port || 5432, mine = local(url.hostname);
  if (!await reachable(url.hostname, port)) return mine ? [] : !/[.:]/.test(url.hostname) ? [note(`"${url.hostname}" looks like a container name, which only works inside Docker`)] : [{ kind: 'database', say: `The database at ${url.hostname}:${port} is not answering`, tell: `Check ${pick} in your .env file` }]; // docker() reports the ones on this machine
  const { default: pg } = await import('pg'), db = new pg.Client({ connectionString: vars[pick], connectionTimeoutMillis: 5000 });
  db.on('error', () => {});
  try {
    await db.connect();
    const files = tool.files(dir), { rows: [{ there, used }] } = await db.query(`select to_regclass($1) is not null there, exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and n.nspname not in ('pg_catalog','information_schema') and n.nspname !~ '^pg_') used`, [tool.table]);
    if (!there && used) return [note(`its tables were not made by ${tool.name}'s change files, so there is nothing to compare`)]; // such as "db push"
    const rows = there ? (await db.query(tool.sql)).rows : [];
    const done = new Set(rows.map(r => r.n ?? Number(r.at))), last = Math.max(0, ...rows.map(r => Number(r.at ?? 0)));
    // Two projects often use the same address, such as localhost:5432. If nothing matches, this is most likely the other one's database.
    if (rows.length && files.length && !files.some(f => done.has(f.n ? f.at : f))) return [{ kind: 'database', say: `The database at ${url.host}${url.pathname} looks like another project's: none of the ${rows.length} change${rows.length > 1 ? 's' : ''} applied to it ${rows.length > 1 ? 'are' : 'is'} in this project`, tell: `I won't touch it. Check ${pick} in your .env file, or stop the other project's database` }];
    const miss = tool.name === 'Drizzle' ? files.filter(f => f.at > last).map(f => f.n) : files.filter(f => !done.has(f));
    if (!miss.length) return [];
    let id = url.host + url.pathname;
    try { id = (await db.query('select (select system_identifier from pg_control_system())::text || $1 || oid id from pg_database where datname=current_database()', ['/'])).rows[0].id; } catch { /* not allowed to ask the server for its id */ }
    const run = config.database ?? [tool.run, tool.then].filter(Boolean).map(c => `${EXEC[pm]} ${c}`).join(' && ');
    return [{ kind: 'database', names: miss, say: `${miss.length} database change${miss.length > 1 ? 's have' : ' has'} not been applied (${miss.slice(0, 2).join(', ')}${miss.length > 2 ? ', …' : ''})`,
      ...(mine ? { run, cwd: config.database ? root : home, env: { [pick]: vars[pick] }, ask: used ? { id: `${id} ${root}`, name: `${url.pathname.slice(1) || 'database'} on ${url.hostname}:${port}` } : null } : { tell: `This database is on ${url.hostname}, not on your machine, so I won't change it. To do it yourself: ${run}` }) }];
  } catch (e) { return [{ kind: 'database', say: `Could not check the database: ${e.message || e.code}`, tell: `Check ${pick} in your .env file${mine ? `, or see if another project's database is using port ${port}` : ''}` }]; }
  finally { await db.end().catch(() => {}); }
}
