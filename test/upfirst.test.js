import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { check } from '../src/check.js';
import { parse, addEnv } from '../src/env.js';
import { services, addresses, local } from '../src/services.js';
import { fits, node } from '../src/node.js';
import { appPort, port } from '../src/port.js';

const CLI = path.resolve(import.meta.dirname, '../src/cli.js'), DB = process.env.UPFIRST_TEST_DB; // such as postgres://me:pw@localhost:5432/postgres
for (const k of ['DATABASE_URL', 'REDIS_URL']) delete process.env[k];

function app(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upfirst-'))); fs.mkdirSync(path.join(dir, '.git'));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof text === 'string' ? text : JSON.stringify(text)); }
  return dir;
}
const upfirst = (dir, ...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, XDG_CONFIG_HOME: path.join(dir, '.config'), NO_COLOR: '1' } }); return { code: r.status, out: r.stdout + r.stderr }; };
const npm = (want, got) => ({ 'package.json': { dependencies: { a: '*' } }, 'package-lock.json': { packages: { '': {}, 'node_modules/a': { version: want } } }, 'node_modules/.package-lock.json': { packages: { 'node_modules/a': { version: got } } } });
const kinds = async dir => (await check(dir)).map(x => x.kind);

test('a project that needs nothing is ready', async () => assert.deepEqual(await kinds(app(npm('1.0.0', '1.0.0'))), []));

test('npm: an old installed version is noticed', async () => {
  const [x] = await check(app(npm('2.0.0', '1.0.0'))); assert.deepEqual([x.names, x.run], [['a'], 'npm install']);
});

test('npm: optional packages for other systems are not a problem', async () => {
  const f = npm('1.0.0', '1.0.0'); f['package-lock.json'].packages['node_modules/only-on-mac'] = { version: '1.0.0', optional: true };
  assert.deepEqual(await kinds(app(f)), []);
});

const pnpm = (v, extra = '') => `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      a:\n        specifier: ^1.0.0\n        version: ${v}\n\npackages:\n\n  a@${v}:\n    resolution: {integrity: x}\n${extra}\nsnapshots:\n\n  a@${v}: {}\n`;
test('pnpm: an old version is noticed, and an unused optional package is not', async () => {
  const f = (want, got) => app({ 'package.json': { dependencies: { a: '^1.0.0' } }, 'pnpm-lock.yaml': want, 'node_modules/.pnpm/lock.yaml': got });
  assert.deepEqual(await kinds(f(pnpm('1.1.0'), pnpm('1.0.0'))), ['packages']);
  assert.deepEqual(await kinds(f(pnpm('1.0.0', '\n  unused@3.0.0:\n    resolution: {integrity: y}\n'), pnpm('1.0.0'))), []);
  assert.deepEqual(await kinds(f(`---\npackages:\n\n  pnpm@11.0.0:\n    resolution: {}\n---\n${pnpm('1.0.0')}`, pnpm('1.0.0'))), []);
});

test('yarn 4: a package installed through a virtual path counts as installed', async () => {
  const lock = v => `__metadata:\n  version: 8\n\n"a@npm:^1.0.0":\n  version: ${v}\n  resolution: "a@npm:${v}"\n`;
  const f = v => app({ 'package.json': { dependencies: { a: '^1.0.0' } }, 'yarn.lock': lock('1.0.0'), 'node_modules/.yarn-state.yml': `__metadata:\n  version: 1\n\n"a@virtual:0f3e#npm:${v}":\n  locations:\n    - "node_modules/a"\n` });
  assert.deepEqual(await kinds(f('1.0.0')), []); assert.deepEqual(await kinds(f('0.9.0')), ['packages']);
});

test('env: values, quotes and comments are read the way dotenv reads them', () => assert.deepEqual(
  parse('A=1 # note\nexport B="two words"\nC=\'#x\'\n# D=4\nE=\n'), { A: '1', B: 'two words', C: '#x', E: '' }));

test('env: a new setting is added with its default, and a secret is left for you', async () => {
  const dir = app({ '.env.example': 'OLD=1\nPORT=3000\nTITLE="My shop"\nSTRIPE_KEY=\nTOKEN=<your token>\n', '.env': 'OLD=mine' });
  const [x] = await check(dir); assert.deepEqual([x.names, x.blank], [['PORT', 'TITLE', 'STRIPE_KEY', 'TOKEN'], ['STRIPE_KEY', 'TOKEN']]);
  addEnv(x); assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), "OLD=mine\nPORT=3000\nTITLE='My shop'\n# STRIPE_KEY=\n# TOKEN=\n");
  assert.deepEqual(await kinds(dir), []);
});

test('env: a setting you already have in .env.local, or turned off, is not missing', async () => assert.deepEqual(
  await kinds(app({ '.env.example': 'A=1\nB=2\n', '.env': '# B=2', '.env.local': 'A=9' })), []));

test('compose: finds the database and cache, and never the app itself', () => {
  const list = services('services:\n  db:\n    image: postgres\n    ports:\n      - "${DB_PORT:-5433}:5432"\n  web:\n    build: .\n    ports:\n      - 3000:3000\n  extra:\n    image: redis\n    profiles: [x]\n    ports:\n      - 6379:6379\nvolumes:\n  db: {}\n');
  assert.deepEqual(list, [{ name: 'db', ports: [[5433, 5432]] }, { name: 'web', ports: [[3000, 3000]] }]);
});

test('compose: starts only what your settings point to', async () => {
  const dir = app({ '.env': 'DATABASE_URL=postgres://a:b@localhost:59991/x\nAPP_URL=http://localhost:59993', 'docker-compose.dev.yml': 'services:\n  db:\n    image: postgres\n    ports:\n      - 59991:5432\n  cache:\n    image: redis\n    ports:\n      - 59992:6379\n  web:\n    build: .\n    ports:\n      - 59993:3000\n' });
  const [x, ...rest] = await check(dir); assert.equal(x.run, 'docker compose -f docker-compose.dev.yml up -d --wait db'); assert.equal(rest.length, 0);
});

test('a running service is left alone', async () => {
  const s = net.createServer(c => c.on('error', () => {})).listen(0, '127.0.0.1'); await new Promise(r => s.on('listening', r));
  assert.deepEqual(await kinds(app({ '.env': `REDIS_URL=redis://127.0.0.1:${s.address().port}` })), []); s.close();
});

test('addresses: only this machine, with the usual port when none is given', () => {
  assert.deepEqual(addresses({ A: 'redis://localhost', B: 'postgres://u:p@db.example.com/x', REDIS_HOST: '127.0.0.1', REDIS_PORT: '6380' }).map(x => x.port), [6379, 6380]);
  assert.ok(local('127.0.0.1') && local('[::1]') && !local('localhost.example.com') && !local('10.0.0.5'));
});

test('it says so when the database could not be checked', () => {
  const files = { 'knexfile.js': "module.exports = { connection: require('config').get('db') }", 'migrations/1_a.js': '' };
  const yaml = upfirst(app(files), '--check'); assert.equal(yaml.code, 0); assert.match(yaml.out, /✓ Ready\n  Database not checked: no Postgres address/);
  const inside = upfirst(app({ ...files, 'knexfile.js': '', '.env': 'DATABASE_URL=postgres://a:b@db-in-docker:5432/x' }), '--check'); assert.equal(inside.code, 0); assert.match(inside.out, /"db-in-docker" looks like a container name/);
});

test('--check changes nothing and fails when something is missing', () => {
  const dir = app({ '.env.example': 'A=1\n' }), r = upfirst(dir, '--check'); assert.equal(r.code, 1); assert.ok(!fs.existsSync(path.join(dir, '.env')));
});

test('it fixes, then runs your command and passes on its exit code', () => {
  const dir = app({ '.env.example': 'A=1\n' }), r = upfirst(dir, process.execPath, '-e', 'console.log("app " + require("fs").readFileSync(".env", "utf8")); process.exit(7)');
  assert.equal(r.code, 7); assert.match(r.out, /made \.env with 1 default[\s\S]*✓ Ready[\s\S]*app A=1/);
});

test('a failed step stops before the app starts', () => {
  const dir = app({ 'package.json': { dependencies: { a: 'file:./nowhere/a.tgz' } } }), r = upfirst(dir, process.execPath, '-e', 'console.log("APP STARTED")');
  assert.equal(r.code, 1); assert.doesNotMatch(r.out, /APP STARTED/);
});

test('node: reads the version range the way npm does', () => {
  for (const r of ['>=22', '>= 22.19.0', '22', '22.x', '^22.11 || ^24 || >=26', '~22.24', '>=20 <23', '*', 'lts/*', '20 - 22']) assert.ok(fits(r, '22.24.0'), r);
  for (const r of ['>=24', '24', '^22.25.0', '^20.1.0 || >=24', '>=26.0.0 <27', '<22', '~22.23', '>22']) assert.ok(!fits(r, '22.24.0'), r);
});

test('node: a pinned version is only a problem when the range does not allow yours', () => {
  const f = (engines, rc) => { const root = app({ 'package.json': { engines }, ...(rc && { '.nvmrc': rc }) }); return node({ root }, root, '22.24.0').map(x => x.tell); };
  assert.deepEqual([f({ node: '>=22' }, '24'), f({ node: '>=24' }), f(undefined, 'v26.15.1'), f({}, 'lts/*')], [[], ['Switch with: nvm install 24'], ['Switch with: nvm install 26'], []]);
});

test('port: found in the script, the framework, PORT or the app address, and never guessed', () => {
  const dir = app({ 'package.json': { scripts: { dev: 'npm run codegen && npm run web', codegen: 'x', web: 'next dev -p 3100', plain: 'next dev', api: 'node server.js', build: 'vite build' } } }), p = (args, vars = {}) => appPort(args.split(' '), dir, vars);
  assert.deepEqual([p('npm run web'), p('pnpm plain'), p('npm run api', { PORT: '8080' }), p('npm run api', { APP_URL: 'http://localhost:4000' })], [3100, 3000, 8080, 4000]);
  assert.deepEqual([p('npm run api'), p('npm run build'), p('npm run api', { STRIPE_URL: 'http://localhost:4000', APP_URL: 'https://example.com' })], [null, null, null]);
});

test('port: says what is using it and how to stop it, and leaves it running', async () => {
  const s = net.createServer(c => c.on('error', () => {})).listen(0); await new Promise(r => s.on('listening', r)); const n = s.address().port;
  const x = await port(['node', 'x.js', '--port', String(n)], os.tmpdir(), {}); assert.match(x.say, new RegExp(`^Port ${n} is`)); assert.ok(x.tell && !x.run); assert.ok(s.listening);
  if (!spawnSync('lsof', ['-v']).error) assert.equal(x.tell, `To stop it: kill ${process.pid}`);
  assert.equal(await port(['node', 'x.js', '--port', '1'], os.tmpdir(), {}), null); s.close();
});

test('"skip" in package.json turns a check off', async () => assert.deepEqual(
  await kinds(app({ 'package.json': { upfirst: { skip: ['env'] } }, '.env.example': 'A=1' })), []));

test('"skip" can also name one setting or one service', async () => {
  const dir = app({ 'package.json': { upfirst: { skip: ['B', 'cache', 'QUEUE'] } }, '.env.example': 'A=1\nB=2\n', '.env': 'X=redis://localhost:59992\nQUEUE=amqp://localhost:59994', 'compose.yml': 'services:\n  cache:\n    image: redis\n    ports:\n      - 59992:6379\n' });
  const all = await check(dir); assert.deepEqual(all.map(x => x.names), [['A']]);
});

test('database', { skip: !DB && 'set UPFIRST_TEST_DB to run these' }, async t => {
  const { default: pg } = await import('pg'), name = `upfirst_test_${process.pid}`, admin = new pg.Client(DB); await admin.connect(); await admin.query(`create database ${name}`);
  const url = Object.assign(new URL(DB), { pathname: `/${name}` }).href, db = new pg.Client(url); await db.connect();
  const knex = { '.env': `DATABASE_URL=${url}`, 'knexfile.js': 'export default { connection: process.env.DATABASE_URL }', 'migrations/1_a.js': '', 'migrations/2_b.js': '' };
  t.after(async () => { await db.end(); await admin.query(`drop database ${name} with (force)`); await admin.end(); });

  await t.test('an empty database needs every change', async () => { const [x] = await check(app(knex)); assert.deepEqual([x.names, x.ask], [['1_a.js', '2_b.js'], null]); });
  await t.test('tables made another way are left alone', async () => { await db.query('create table orders(id int)'); const [x, ...rest] = await check(app(knex)); assert.ok(x.note && !x.run); assert.equal(rest.length, 0); });
  await t.test('only the new change is reported', async () => { await db.query("create table knex_migrations(name text); insert into knex_migrations values ('1_a.js')"); assert.deepEqual((await check(app(knex)))[0].names, ['2_b.js']); });
  await t.test('without a yes, a database with tables in it is not changed', () => { const r = upfirst(app(knex)); assert.equal(r.code, 1); assert.match(r.out, /Not applied/); assert.doesNotMatch(r.out, /→/); });
  await t.test("another project's database on the same address is never touched", () => { const { 'migrations/1_a.js': _, 'migrations/2_b.js': __, ...rest } = knex, r = upfirst(app({ ...rest, 'migrations/9_mine.js': '' }), '--yes'); assert.equal(r.code, 1); assert.match(r.out, /looks like another project's/); assert.doesNotMatch(r.out, /→/); });
  await t.test('Prisma: a failed or rolled back change is not applied', async () => {
    await db.query("create table _prisma_migrations(migration_name text, finished_at timestamptz, rolled_back_at timestamptz); insert into _prisma_migrations values ('1_a', now(), null), ('2_b', null, null)");
    const [x] = await check(app({ '.env': `MAIN_DB=${url}`, 'prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n  url = env("MAIN_DB")\n}', 'prisma/migrations/migration_lock.toml': '', 'prisma/migrations/1_a/migration.sql': '', 'prisma/migrations/2_b/migration.sql': '' }));
    assert.deepEqual([x.names, x.run], [['2_b'], 'npx prisma migrate deploy && npx prisma generate']);
  });
});
