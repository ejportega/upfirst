import path from 'node:path';
import { createHash } from 'node:crypto';
import { has, read, json, list, findFolders, plainText } from './project.js';
import { isLocal, answers } from './services.js';

const EXEC = { npm: 'npx --no', pnpm: 'pnpm exec', yarn: 'yarn', bun: 'bunx --no-install' }; // never downloads another version of the tool
const files = (dir, test) => list(dir).map(e => e.name).filter(test).sort();
const time = name => Date.UTC(name.slice(0, 4), name.slice(4, 6) - 1, name.slice(6, 8), name.slice(8, 10), name.slice(10, 12), name.slice(12, 14));
const hashOf = (dir, name) => createHash('sha256').update(read(path.join(dir, `${name}.sql`)) ?? '').digest('hex'); // the way Drizzle does it

// How each tool names its changes on disk, and where it writes down the ones it has applied.
const TOOLS = [
  {
    name: 'Prisma', before: 'prisma generate', command: 'prisma migrate deploy', config: /^(schema\.prisma|prisma\.config\.\w+)$/,
    is: dir => path.basename(dir) === 'migrations' && has(path.join(dir, 'migration_lock.toml')),
    changes: dir => files(dir, name => has(path.join(dir, name, 'migration.sql'))).map(name => ({ name })),
    table: (config, url) => [url.searchParams.get('schema') ?? 'public', '_prisma_migrations'],
    applied: rows => rows.filter(r => r.finished_at && !r.rolled_back_at).sort((a, b) => a.started_at - b.started_at).map(r => r.migration_name),
    failed: rows => rows.find(r => !r.finished_at && !r.rolled_back_at)?.migration_name,
    // Prisma only looks in two places by itself, so a schema anywhere else has to be named, unless the project's own config does.
    flags: (dir, home, config) => {
      const schema = path.join(path.dirname(dir), 'schema.prisma'), usual = ['schema.prisma', 'prisma/schema.prisma'].some(file => has(path.join(home, file)));
      const at = path.relative(home, schema).split(path.sep).join('/');
      return !usual && has(schema) && !/\bschema\s*:/.test(config) && !json(path.join(home, 'package.json'))?.prisma?.schema && plainText(at) ? ` --schema "${at}"` : '';
    },
    until: { package: 'prisma', major: 8 }, // Prisma 8 replaced its whole way of working
  },
  {
    name: 'Drizzle', command: 'drizzle-kit migrate', config: /^drizzle[\w.-]*\.config\.\w+$|^drizzle\.config\.\w+$/,
    is: dir => has(path.join(dir, 'meta/_journal.json')) || list(dir).some(e => e.isDirectory() && has(path.join(dir, e.name, 'snapshot.json')) && has(path.join(dir, e.name, 'migration.sql'))),
    changes: dir => json(path.join(dir, 'meta/_journal.json'))?.entries.map(e => ({ name: e.tag, at: e.when })) ?? files(dir, name => has(path.join(dir, name, 'migration.sql'))).map(name => ({ name, at: time(name) })),
    table: config => [config.match(/migrations:\s*\{[^}]*schema:\s*['"](\w+)/)?.[1] ?? 'drizzle', config.match(/migrations:\s*\{[^}]*table:\s*['"](\w+)/)?.[1] ?? '__drizzle_migrations'],
    // The stable version applies changes in the order of their time. One that was added by hand has a later id, but isn't newer.
    applied: rows => rows.some(r => r.name) ? rows.sort((a, b) => a.id - b.id).map(r => r.name ?? Number(r.created_at)) : rows.map(r => Number(r.created_at)).sort((a, b) => a - b),
    // The stable version only runs changes newer than the last one it applied, and silently skips the rest.
    skipped: (dir, changes, rows) => {
      if (rows.some(r => r.name)) return []; // newer versions keep the name, and skip nothing
      const last = Math.max(0, ...rows.map(r => Number(r.created_at))), times = new Set(rows.map(r => Number(r.created_at))), hashes = new Set(rows.map(r => r.hash));
      return changes.filter(c => c.at <= last && !times.has(c.at) && !hashes.has(hashOf(dir, c.name)));
    },
  },
  {
    name: 'Knex', command: 'knex migrate:latest', config: /^knexfile\.\w+$/,
    is: dir => path.basename(dir) === 'migrations' && [dir, path.dirname(dir), path.dirname(path.dirname(dir))].some(d => files(d, name => /^knexfile\.\w+$/.test(name)).length),
    changes: dir => files(dir, name => /\.[cm]?[jt]s$/.test(name) && !name.endsWith('.d.ts')).map(name => ({ name })),
    table: config => [config.match(/\bschemaName:\s*['"](\w+)/)?.[1] ?? null, config.match(/\btableName:\s*['"](\w+)/)?.[1] ?? 'knex_migrations'],
    applied: rows => rows.sort((a, b) => a.id - b.id).map(r => r.name),
    strict: true, // refuses to run when a change it applied before is gone
  },
];
const plain = name => String(name).replace(/\.[cm]?[jt]s$/, ''); // the same change can be recorded as .ts or .js
const note = text => ({ notes: [`Database not checked: ${text}`] });

export async function database(project, varsFor, options = {}) {
  const { app, root } = project, known = dir => TOOLS.some(t => t.is(dir));
  let found = [];
  for (const from of new Set([app, root])) if (!found.length) found = known(from) ? [from] : findFolders(from, known); // the app you are in comes first
  if (!found.length) {
    const other = findFolders(root, dir => /^migrations?$/.test(path.basename(dir)) && files(dir, name => !name.startsWith('.')).length)[0];
    return other ? note(`upfirst doesn't know the tool that made ${path.relative(root, other)}`) : {};
  }
  const results = await Promise.all(found.map(dir => one(project, dir, varsFor, options, found.length === 1)));
  const without = results.map(r => r.noAddress).filter(Boolean);
  const notes = without.length ? note(`no Postgres address in your settings for ${without[0]}${without.length > 1 ? ` and ${without.length - 1} more` : ''}`).notes : [];
  return { checked: results.some(r => r.checked) && 'database', need: results.flatMap(r => r.need ?? []), notes: [...new Set([...notes, ...results.flatMap(r => r.notes ?? [])])] };
}

async function one({ root, pm }, dir, varsFor, options, only) {
  const tool = TOOLS.find(t => t.is(dir)), shown = path.relative(root, dir) || '.';
  let home = path.dirname(dir);
  while (home !== root && home !== path.dirname(home) && !has(path.join(home, 'package.json'))) home = path.dirname(home);
  if (tool.until) {
    const version = [home, root].map(d => json(path.join(d, 'node_modules', tool.until.package, 'package.json'))?.version).find(Boolean);
    if (parseInt(version) >= tool.until.major) return note(`upfirst doesn't support ${tool.name} ${parseInt(version)} yet`);
  }

  const vars = varsFor(home), places = [...new Set([dir, path.dirname(dir), path.dirname(path.dirname(dir)), path.join(home, 'prisma'), home])];
  const config = places.flatMap(d => files(d, name => tool.config.test(name)).map(name => read(path.join(d, name)))).join('\n').replace(/^\s*\/\/.*$/gm, '');
  const named = namesIn(config), setting = findSetting(named, vars, only);
  if (!setting) return { noAddress: shown };

  let url;
  try { url = new URL(vars[setting]); } catch { return note(`${setting} is not an address upfirst can read`); }
  const mine = isLocal(url.hostname), port = Number(url.port) || 5432, name = decodeURIComponent(url.pathname.slice(1)), where = `${url.hostname}:${port}`;
  if (!url.hostname) return note(`${setting} doesn't say which computer the database is on`);
  if (!await answers(url.hostname, port)) {
    if (mine) return {}; // the services check already says so
    return note(/[.:]/.test(url.hostname) ? `${where} is not answering` : `"${url.hostname}" looks like a container name, which only works inside Docker`);
  }

  let db;
  try { db = await connect(vars[setting], options.wait); } catch (error) {
    if (!mine) return note(`${error.message || error.code} (${where})`);
    if (error.code === '3D000') return { checked: 'database', need: [{ kind: 'database', say: `There is no database called ${name} on ${where}`, tell: [`Create it: createdb -h ${url.hostname} -p ${port}${url.username ? ` -U ${decodeURIComponent(url.username)}` : ''} ${name}`, `If you expected it to be there, another project's database may be using port ${port}`] }] };
    return { checked: 'database', need: [{ kind: 'database', say: `The database on ${where} refused the connection: ${error.message || error.code}`, tell: [`Check ${setting} in your .env file, or see if another project's database is using port ${port}`] }] };
  }
  try {
    const [schema, table] = tool.table(config, url), full = [schema, table].filter(Boolean).map(part => `"${part}"`).join('.');
    const { rows: [state] } = await db.query(`select to_regclass($1) is not null as recorded, exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r' and n.nspname !~ '^pg_' and n.nspname <> 'information_schema') as used`, [full]);
    if (!state.recorded && state.used) return note(`its tables were not made by ${tool.name}'s change files, so there is nothing to compare`);

    const changes = tool.changes(dir), rows = state.recorded ? (await db.query(`select * from ${full}`)).rows : [], order = tool.applied(rows), applied = new Set(order.map(plain));
    const isApplied = c => applied.has(plain(c.name)) || applied.has(String(c.at));
    if (applied.size && changes.length && !changes.some(isApplied)) {
      return { checked: 'database', need: [{ kind: 'database', say: `The database ${name} on ${where} looks like another project's: none of the ${applied.size} change${applied.size > 1 ? 's' : ''} applied to it ${applied.size > 1 ? 'are' : 'is'} in this project`,
        tell: [`upfirst won't touch it. Check ${setting} in your .env file, or stop the other project's database`] }] };
    }
    const failed = tool.failed?.(rows);
    if (failed) {
      return { checked: 'database', need: [{ kind: 'database', say: `The database change ${failed} failed halfway, and ${tool.name} won't apply anything until you settle it`,
        tell: [`If you undid it: ${EXEC[pm]} prisma migrate resolve --rolled-back ${failed}`, `If you finished it by hand: ${EXEC[pm]} prisma migrate resolve --applied ${failed}`] }] };
    }
    const skipped = tool.skipped?.(dir, changes, rows) ?? [], last = Math.max(0, ...rows.map(r => Number(r.created_at) || 0));
    const byTime = tool.skipped && rows.every(r => !r.name);
    const missing = changes.filter(c => byTime ? c.at > last : !isApplied(c)).map(c => c.name);
    const need = skipped.map(c => ({ kind: 'database', say: `The database change ${c.name} was skipped`,
      tell: [`${tool.name} never runs a change that is older than the last one it applied. This happens after merging branches`, `Run ${path.relative(root, path.join(dir, `${c.name}.sql`))} on ${name} yourself, or delete it and generate it again`,
        `Once you have run it, run this on ${name} too, so it counts as applied:`, `  insert into ${full} (hash, created_at) values ('${hashOf(dir, c.name)}', ${c.at});`] }));
    // Changes applied after the last one this branch knows: left over from another branch.
    const known = new Set(changes.flatMap(c => [plain(c.name), String(c.at)]));
    const extra = order.slice(order.findLastIndex(name => known.has(plain(name))) + 1);
    const notes = extra.length ? [`The database ${name} also has ${extra.length} newer change${extra.length > 1 ? 's' : ''} that ${extra.length > 1 ? 'are' : 'is'} not in this branch${typeof extra[0] === 'string' ? ` (${extra.slice(0, 2).join(', ')}${extra.length > 2 ? ', …' : ''})` : ''}`] : [];
    if (!missing.length) return { checked: 'database', need, notes };

    // If the first part fails, the change stays unapplied, so the next run tries both again.
    const run = options.command ?? [tool.before, tool.command].filter(Boolean).map(c => `${EXEC[pm]} ${c}${tool.flags?.(dir, home, config) ?? ''}`).join(' && ');
    const say = `${missing.length} database change${missing.length > 1 ? 's have' : ' has'} not been applied (${missing.slice(0, 2).join(', ')}${missing.length > 2 ? ', …' : ''})`;
    const gone = tool.strict && order.filter(name => !known.has(plain(name)));
    if (gone?.length) return { checked: 'database', need: [{ kind: 'database', say, tell: [`${tool.name} won't apply it, because ${gone[0]} was applied before and is not in this branch`, `Switch to the branch that has it and undo it there: ${EXEC[pm]} knex migrate:rollback`] }] };
    if (!mine) return { checked: 'database', notes, need: [...need, { kind: 'database', say, tell: [`This database is on ${url.hostname}, not on your computer, so upfirst won't change it`, `To do it yourself: ${run}`] }] };
    return { checked: 'database', notes, need: [...need, { kind: 'database', say, run, cwd: options.command ? root : home, env: Object.fromEntries([setting, ...named.filter(n => isLocal(hostOf(vars[n])))].map(n => [n, vars[n]])), on: `${name} at ${where}` }] };
  } catch (error) { return note(error.message); } finally { await db.end().catch(() => {}); }
}

// The settings named in the tool's own config. Prisma makes its changes through directUrl when there is one, so that comes first.
const namesIn = config => [/\bdirectUrl\s*=\s*env\(\s*["'](\w+)/, /\benv(?:\(\s*["']|\.|\[\s*["'])(\w+)/].flatMap(find => [...config.matchAll(new RegExp(find, 'g'))].map(m => m[1]));
const hostOf = address => { try { return new URL(address).hostname; } catch { return ''; } };

// The setting that holds the address: the one named in the tool's own config, or the usual names when there is only one place it can be.
function findSetting(named, vars, only) {
  const isPostgres = name => /^postgres(ql)?:\/\//.test(vars[name] ?? '');
  const found = named.find(isPostgres);
  if (found || !only || named.some(name => /URL|URI|DATABASE|PG|POSTGRES/i.test(name))) return found;
  const usual = Object.keys(vars).filter(name => /DATABASE|POSTGRES|DB/.test(name) && !/TEST|SHADOW|REPLICA|READ/.test(name));
  return ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URI', 'DB_URL', ...usual].find(isPostgres);
}

// A database that was just started may need a few seconds before it lets anyone in.
async function connect(connectionString, wait = 0) {
  const { default: pg } = await import('pg'), end = Date.now() + wait;
  for (;;) {
    const db = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
    db.on('error', () => {});
    try { await db.connect(); return db; } catch (error) {
      await db.end().catch(() => {});
      const starting = ['ECONNREFUSED', 'ECONNRESET', '57P03'].includes(error.code) || /terminated|starting up/.test(error.message);
      if (!starting || Date.now() > end) throw error;
      await new Promise(done => setTimeout(done, 300));
    }
  }
}
