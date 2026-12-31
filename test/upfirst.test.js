import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { check } from '../src/check.js';
import { unfold, plainText } from '../src/project.js';
import { parse, expand } from '../src/env.js';
import { addresses, isLocal } from '../src/services.js';
import { fits, node, otherNode } from '../src/node.js';
import { installStarted, installFinished } from '../src/packages.js';
import { appPort, port } from '../src/port.js';

const CLI = path.resolve(import.meta.dirname, '../src/cli.js');
const DB = process.env.UPFIRST_TEST_DB; // such as postgres://me:pw@localhost:5432/postgres
for (const name of ['DATABASE_URL', 'REDIS_URL', 'PORT', 'UPFIRST_TEST_DB']) delete process.env[name];
const has = command => !spawnSync(command, ['--version']).error;

// Makes a small project in a temporary folder.
function app(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upfirst-')));
  fs.mkdirSync(path.join(dir, '.git'));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), typeof text === 'string' ? text : JSON.stringify(text));
  }
  return dir;
}
const look = (dir, ...args) => check(args, { cwd: dir });
const need = async (dir, ...args) => (await look(dir, ...args)).need;
const kinds = async (dir, ...args) => (await need(dir, ...args)).map(x => x.kind);
const upfirst = (dir, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  return { code: r.status, out: r.stdout + r.stderr };
};
const say = text => [process.execPath, '-e', `console.log(${JSON.stringify(text)})`];

// ---------- packages

const npm = (want, got) => ({
  'package.json': { dependencies: { a: '*' } },
  'package-lock.json': { packages: { '': {}, 'node_modules/a': { version: want } } },
  'node_modules/.package-lock.json': { packages: { 'node_modules/a': { version: got } } },
  'node_modules/a/package.json': { version: got },
});

test('npm: installed versions are compared with the lockfile', async () => {
  assert.deepEqual(await need(app(npm('1.0.0', '1.0.0'))), []);
  const [x] = await need(app(npm('2.0.0', '1.0.0')));
  assert.match(x.say, /1 package is missing or out of date \(a\)/);
  assert.equal(x.run, 'npm install --no-save');
});

test('npm: optional packages for other systems are not a problem', async () => {
  const files = npm('1.0.0', '1.0.0');
  files['package-lock.json'].packages['node_modules/only-on-mac'] = { version: '1.0.0', optional: true };
  assert.deepEqual(await need(app(files)), []);
});

test('npm: an install that was cut off is noticed, and started over', async () => {
  const { 'node_modules/.package-lock.json': _, ...files } = npm('1.0.0', '1.0.0');
  const [x] = await need(app(files));
  assert.deepEqual([x.say, x.run], ['The last npm install did not finish', 'npm ci']);
});

test('pnpm and yarn: an install that was cut off is noticed', async () => {
  const files = { 'package.json': { dependencies: { a: '^1.0.0' } }, 'node_modules/a/package.json': { version: '1.0.0' } };
  const yarn1 = 'a@^1.0.0:\n  version "1.0.0"\n  resolved "https://x/a-1.0.0.tgz"\n';
  const cases = [
    [{ 'pnpm-lock.yaml': pnpm('1.0.0'), 'node_modules/.pnpm/lock.yaml': pnpm('1.0.0') }, 'pnpm', 'pnpm install --frozen-lockfile'],
    [{ 'yarn.lock': yarn1 }, 'yarn', 'yarn install --frozen-lockfile'],
    [{ 'yarn.lock': yarn4(''), '.yarnrc.yml': 'nodeLinker: node-modules\n' }, 'yarn', 'yarn install --immutable'],
  ];
  for (const [more, pm, run] of cases) {
    const [x] = await need(app({ ...files, ...more }));
    assert.deepEqual([x?.say, x?.run], [`The last ${pm} install did not finish`, run]);
  }
  assert.deepEqual(await need(app({ ...files, 'yarn.lock': yarn1, 'node_modules/.package-lock.json': {} })), [], 'installed with npm instead');
});

test('bun: an install that upfirst started is remembered until one finishes', async () => {
  const dir = app({ 'package.json': { dependencies: { a: '1.0.0' } }, 'bun.lock': { packages: { a: ['a@1.0.0', '', {}, ''] } }, 'node_modules/a/package.json': { version: '1.0.0' } });
  assert.deepEqual(await need(dir), []);
  installStarted(dir);
  const [x] = await need(dir);
  assert.deepEqual([x.say, x.run], ['The last bun install did not finish', 'bun install --frozen-lockfile --force']);
  installFinished(dir);
  assert.deepEqual(await need(dir), []);
  const old = app({ 'package.json': { dependencies: { a: '^1.0.0' } }, 'pnpm-lock.yaml': pnpm('1.0.0'), 'node_modules/.pnpm/lock.yaml': pnpm('1.0.0'), 'node_modules/.modules.yaml': '', 'node_modules/a/package.json': {} });
  installStarted(old);
  assert.equal((await need(old))[0].run, 'pnpm install --frozen-lockfile && pnpm rebuild', 'pnpm 9 skips the missed setup steps without it');
  fs.writeFileSync(path.join(old, 'node_modules/.modules.yaml'), '{ "packageManager": "pnpm@12.0.0" }');
  assert.deepEqual(await need(old), [], 'pnpm 11 fails when a package is not allowed to run its setup, but the install did finish');
  installFinished(old);
});

test('a package that is in package.json but not on disk is missing, whatever the lockfile says', async () => {
  const files = npm('1.0.0', '1.0.0');
  files['package.json'].dependencies.b = '1.0.0';
  assert.match((await need(app(files)))[0].say, /\(b\)/);
  delete files['node_modules/a/package.json'];
  assert.match((await need(app(files)))[0].say, /\(b, a\)|\(a, b\)/);
});

const pnpm = (version, extra = '') => `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      a:\n        specifier: ^1.0.0\n        version: ${version}\n\npackages:\n\n  a@${version}:\n    resolution: {integrity: x}\n${extra}`;
test('pnpm: an old version is noticed, and pnpm\'s own tools in the lockfile are not', async () => {
  const f = (want, got) => app({ 'package.json': { dependencies: { a: '^1.0.0' } }, 'pnpm-lock.yaml': want, 'node_modules/.pnpm/lock.yaml': got, 'node_modules/.modules.yaml': '', 'node_modules/a/package.json': {} });
  assert.match((await need(f(pnpm('1.1.0'), pnpm('1.0.0'))))[0].say, /\(a\)/);
  assert.deepEqual(await need(f(`---\npackages:\n\n  pnpm@11.0.0:\n    resolution: {}\n---\n${pnpm('1.0.0')}`, `---\n${pnpm('1.0.0')}`)), []);
});

const yarn4 = packages => `__metadata:\n  version: 8\n\n${packages}\n"shop@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "shop@workspace:."\n  dependencies:\n    a: "npm:^1.0.0"\n  languageName: unknown\n  linkType: soft\n`;

test('yarn 4: a package that only another system needs is not missing', async () => {
  const block = (key, id, rest = '') => `"${key}":\n  version: 1.0.0\n  resolution: "${id}"\n${rest}\n`;
  const lock = yarn4(block('a@npm:^1.0.0', 'a@npm:1.0.0', '  dependencies:\n    a-wasm: "npm:1.0.0"\n    b: "npm:^1.0.0"\n')
    + block('a-wasm@npm:1.0.0', 'a-wasm@npm:1.0.0', '  dependencies:\n    helper: "npm:^1.0.0"\n  conditions: cpu=wasm32\n')
    + block('helper@npm:^1.0.0', 'helper@npm:1.0.0') + block('b@npm:^1.0.0', 'b@npm:1.0.0'));
  const f = (...ids) => app({ 'package.json': { dependencies: { a: '^1.0.0' } }, 'yarn.lock': lock, 'node_modules/a/package.json': {}, 'node_modules/.yarn-state.yml': `__metadata:\n  version: 1\n\n${ids.map(id => `"${id}":\n  locations:\n    - "node_modules/x"\n`).join('\n')}` });
  assert.deepEqual(await need(f('a@npm:1.0.0', 'b@npm:1.0.0')), []);
  assert.match((await need(f('a@npm:1.0.0')))[0].say, /1 package is missing or out of date \(b\)/);
});

test('yarn 4: the pnpm-style layout keeps no record, so the installed packages are read', async () => {
  const f = version => app({ 'package.json': { dependencies: { a: '^1.0.0' } }, 'yarn.lock': yarn4('"a@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "a@npm:1.0.0"\n'), '.yarnrc.yml': 'nodeLinker: pnpm\n', 'node_modules/.yarn-state.yml': '"a@npm:0.9.0":\n', 'node_modules/a/package.json': {}, 'node_modules/.store/a-npm-x/package/package.json': { name: 'a', version } });
  assert.deepEqual(await need(f('1.0.0')), []);
  assert.match((await need(f('0.9.0')))[0].say, /\(a\)/);
});

test('yarn 4: a package installed through a virtual path counts as installed', async () => {
  const lock = yarn4('"a@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "a@npm:1.0.0"\n');
  const f = version => app({ 'package.json': { dependencies: { a: '^1.0.0' } }, 'yarn.lock': lock, 'node_modules/a/package.json': {}, 'node_modules/.yarn-state.yml': `__metadata:\n  version: 1\n\n"a@virtual:0f3e#npm:${version}":\n  locations:\n    - "node_modules/a"\n` });
  assert.deepEqual(await need(f('1.0.0')), []);
  assert.equal((await need(f('0.9.0')))[0].run, 'yarn install --immutable');
});

test('yarn 4: an app that still loads the old version is noticed, even when the new one is there too', async () => {
  const block = (key, id, rest = '') => `"${key}":\n  version: ${id.split(':').at(-1)}\n  resolution: "${id}"\n${rest}\n`;
  const lock = '__metadata:\n  version: 8\n\n' + block('a@npm:^1.0.0', 'a@npm:1.0.0') + block('a@npm:^2.0.0', 'a@npm:2.0.0')
    + block('web@workspace:web', 'web@workspace:web', '  dependencies:\n    a: "npm:^2.0.0"\n') + block('shop@workspace:.', 'shop@workspace:.', '  dependencies:\n    a: "npm:^1.0.0"\n');
  const state = '"a@npm:1.0.0":\n  locations:\n\n"a@npm:2.0.0":\n  locations:\n';
  const f = extra => app({ 'package.json': { workspaces: ['web'], dependencies: { a: '^1.0.0' } }, 'web/package.json': { name: 'web', dependencies: { a: '^2.0.0' } }, 'yarn.lock': lock, 'node_modules/.yarn-state.yml': state, 'node_modules/a/package.json': { version: '1.0.0' }, ...extra });
  assert.deepEqual(await need(f({ 'web/node_modules/a/package.json': { version: '2.0.0' } })), []);
  assert.match((await need(f({})))[0].say, /1 package is .*\(a\)/);
});

test('bun: every app gets its own version, and a package named like the project does not confuse it', async () => {
  const lock = '{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": { "name": "shop", "dependencies": { "a": "^1.0.0" }, },\n    "web": { "name": "web", "dependencies": { "a": "^2.0.0" }, },\n  },\n  "packages": {\n    "a": ["a@1.0.0", "", {}, "sha512-x=="],\n    "shop/a": ["a@0.1.0", "", {}, "sha512-x=="],\n    "web/a": ["a@2.0.0", "", {}, "sha512-x=="],\n    "@o/linux": ["@o/linux@3.0.0", "", { "os": "aix" }, "sha512-x=="],\n    "deep": ["deep@1.1.0", "", {}, "sha512-x=="],\n  },\n}\n';
  const f = (web, deep = '1.1.0') => app({ 'package.json': { name: 'shop', workspaces: ['web'], dependencies: { a: '^1.0.0' } }, 'web/package.json': { name: 'web', dependencies: { a: '^2.0.0' } }, 'bun.lock': lock, 'node_modules/a/package.json': { version: '1.0.0' }, 'node_modules/deep/package.json': { version: deep }, 'web/node_modules/a/package.json': { version: web } });
  assert.deepEqual(await need(f('2.0.0')), []);
  assert.match((await need(f('1.9.0')))[0].say, /\(a\)/);
  assert.match((await need(f('2.0.0', '1.0.0')))[0].say, /\(deep\)/);
});

test('with two lockfiles, the package manager that was really used counts', async () => {
  assert.deepEqual(await need(app({ ...npm('1.0.0', '1.0.0'), 'pnpm-lock.yaml': pnpm('9.0.0') })), []);
});

test('a leftover lockfile in one app doesn\'t hide the real one at the top', async () => {
  const dir = app({ ...npm('2.0.0', '1.0.0'), 'package.json': { workspaces: ['apps/*'], dependencies: { a: '*' } }, 'apps/web/package.json': {}, 'apps/web/yarn.lock': '' });
  assert.equal((await need(path.join(dir, 'apps/web')))[0].cwd, dir);
});

// ---------- settings

test('settings: values are read the way dotenv reads them', () => {
  assert.deepEqual(parse('A=1 # note\nexport B="two words"\nC=\'#x\'\n# D=4\nE=\nF=`it\'s`\nG="line 1\nline 2"\n'), { A: '1', B: 'two words', C: '#x', E: '', F: "it's", G: 'line 1\nline 2' });
  assert.equal(expand({ U: 'me', URL: 'postgres://${U}:$P@${H:-localhost}/x', P: 'pw' }).URL, 'postgres://me:pw@localhost/x');
});

test('settings: shows the lines to add, and never writes to the file', () => {
  const dir = app({ '.env.example': 'OLD=1\nPORT=3000\nTITLE="My shop"\nSTRIPE_KEY=\n', '.env': 'OLD=mine' }), r = upfirst(dir, ...say('app'));
  assert.match(r.out, /3 settings in \.env\.example are not in your \.env\n +Add these lines:\n +PORT=3000\n +TITLE='My shop'\n +STRIPE_KEY=<your value>\n/);
  assert.match(r.out, /app\n$/);
  assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'OLD=mine');
});

test('settings: with no .env at all, it gives the command to make one', () => {
  const dir = app({ '.env.example': 'A=1\n' }), r = upfirst(dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /There is no \.env file\n +Make one: (cp|copy) \.env\.example \.env/);
  assert.ok(!fs.existsSync(path.join(dir, '.env')));
});

test('settings: an example made for development comes before the general one', async () => {
  const dir = app({ '.env.example': 'ADMIN=\n', '.env.dev.example': 'A=1\n', '.env': 'A=1' });
  assert.deepEqual(await need(dir), []);
});

test('settings: a file for tests is not your settings file', async () => {
  const [x] = await need(app({ '.env.example': 'KEY=', '.env.test': 'KEY=1', '.env.production': '' }));
  assert.match(x.say, /There is no \.env file/);
});

test('settings: in a fresh clone with several apps, it shows how to make each file, until you have one', async () => {
  const files = { 'package.json': { workspaces: ['apps/*'] }, 'node_modules/x': '', 'apps/web/package.json': {}, 'apps/web/.env.sample': 'A=1', 'apps/web/.env.test': 'A=1', 'apps/docs/package.json': {}, 'apps/docs/.env.example': 'B=1' };
  const [x] = await need(app(files));
  assert.match(x.tell.join('\n'), /(cp|copy) apps\/docs\/\.env\.example apps\/docs\/\.env\n.*apps\/web\/\.env\.sample apps\/web\/\.env/);
  assert.deepEqual(await need(app({ ...files, 'apps/web/.env': 'A=2' })), []);
});

test('settings: with several apps, one that comes from the terminal or is in "skip" is not missing', t => {
  const dir = app({ 'package.json': { workspaces: ['apps/*'], upfirst: { skip: ['SKIPPED'] } }, 'node_modules/x': '', 'apps/web/package.json': {}, 'apps/web/.env.example': 'SKIPPED=\nIN_TERMINAL=', 'apps/docs/package.json': {}, 'apps/docs/.env.example': 'SKIPPED=' });
  const before = upfirst(dir, '--check');
  assert.equal(before.code, 1);
  assert.match(before.out, /There are no \.env files yet\n.*\n +(cp|copy) apps\/web\/\.env\.example apps\/web\/\.env\n$/, 'only the app that misses something');
  t.after(() => delete process.env.IN_TERMINAL);
  process.env.IN_TERMINAL = '1';
  assert.deepEqual(upfirst(dir, '--check'), { code: 0, out: '✓ Ready (checked packages, settings)\n' });
});

test('settings: one you have in another .env file, or turned off, is not missing', async () => {
  assert.deepEqual(await need(app({ '.env.example': 'A=1\nB=2\nC=3\n', '.env': '# B=2', '.env.local': 'A=9', '.env.dev': 'C=1' })), []);
  const staging = { '.env.example': 'A=1', '.env.staging': 'A=1' };
  assert.equal((await need(app(staging))).length, 1);
  assert.deepEqual(await need(app(staging), 'env-cmd', '-f', '.env.staging', 'node', 'server.js'), []);
});

test('settings: not asked for when a secrets tool provides them', async () => {
  const r = await look(app({ 'package.json': { scripts: { dev: 'doppler run -- node server.js' } }, '.env.example': 'A=1' }), 'npm', 'run', 'dev');
  assert.deepEqual(r.need, []);
  assert.match(r.notes[0], /doppler/);
});

test('it works from a subfolder', async () => {
  const dir = app({ 'package.json': {}, '.env.example': 'A=1', '.env': 'B=1', 'src/deep/file.js': '' });
  assert.deepEqual(await kinds(path.join(dir, 'src/deep')), ['settings']);
});

// ---------- services

test('services: only addresses on this computer, with the usual port when none is given', () => {
  assert.deepEqual(addresses({ A: 'redis://localhost', B: 'postgres://u:p@db.example.com/x', REDIS_HOST: '127.0.0.1', REDIS_PORT: '6380' }).map(a => a.port), [6379, 6380]);
  assert.ok(isLocal('127.0.0.1') && isLocal('[::1]') && !isLocal('localhost.example.com') && !isLocal('10.0.0.5'));
});

test('services: file storage with its address in two settings is found', () => {
  const ports = vars => addresses(vars).map(a => a.port);
  assert.deepEqual(ports({ S3_ENDPOINT: 'localhost', S3_PORT: '9000' }), [9000]);
  assert.deepEqual(ports({ MINIO_ENDPOINT: 'localhost' }), [9000]);
  assert.deepEqual(ports({ S3_ENDPOINT: 'localhost' }), [], 'no port, so no guess');
  assert.deepEqual(ports({ S3_ENDPOINT: 's3.amazonaws.com', S3_PORT: '443' }), []);
});

test('services: a running one is left alone', async () => {
  const server = net.createServer(c => c.on('error', () => {})).listen(0, '127.0.0.1');
  await new Promise(done => server.on('listening', done));
  assert.deepEqual(await need(app({ '.env': `REDIS_URL=redis://127.0.0.1:${server.address().port}` })), []);
  server.close();
});

test('services: starts only what the settings point to, and never the app itself', { skip: !has('docker') && 'needs docker' }, async () => {
  const compose = 'services:\n    db:\n        image: postgres\n        ports: ["${DB_PORT:-59991}:5432"]\n    cache:\n        image: redis\n        ports:\n            - 59992:6379\n    web:\n        image: web\n        ports:\n            - target: 3000\n              published: 59993\n';
  const files = { '.env': 'DATABASE_URL=postgres://a:b@localhost:59991/x\nAPP_URL=http://localhost:59993' };
  const [x, ...rest] = await need(app({ ...files, 'compose.yml': compose }));
  assert.equal(x.run, 'docker compose up -d --wait db');
  assert.equal(rest.length, 0);
  const scripted = app({ ...files, 'infra/dev.yml': compose, 'package.json': { scripts: { up: 'docker compose -p shop -f infra/dev.yml up -d', reset: 'docker compose down -v' } } });
  assert.equal((await need(scripted))[0].run, 'docker compose -p shop -f infra/dev.yml up -d --wait db');
  const live = app({ ...files, 'compose.prod.yml': compose, 'compose.yml': compose.replace('db:', 'devdb:'), 'package.json': { scripts: { live: 'docker compose -f compose.prod.yml up -d' } } });
  assert.equal((await need(live))[0].run, 'docker compose up -d --wait devdb'); // never the file for the live server
  const helper = app({ '.env': 'KV_URL=http://localhost:59994\nAPP_URL=http://localhost:59993', 'compose.dev.yml': 'services:\n  kv: { image: kv, ports: ["59994:80"], profiles: [x] }\n  web: { image: web, ports: ["59993:80"] }\n' });
  assert.deepEqual((await need(helper)).map(x => x.run), ['docker compose -f compose.dev.yml up -d --wait kv']);
});

test('services: a container that could be the app itself is never started, whatever its setting is called', { skip: !has('docker') && 'needs docker' }, async () => {
  const runs = async (containers, more = {}, folder = '.', ...args) => {
    const dir = app({ 'package.json': { scripts: { dev: 'node server.js' } }, 'compose.dev.yml': `services:\n  ${containers.join('\n  ')}\n`, '.env': 'API_URL=http://localhost:59995', ...more });
    return (await need(path.join(dir, folder), ...args)).map(x => x.run);
  };
  const starts = ['docker compose -f compose.dev.yml up -d --wait api'];
  const api = more => `api: { image: node, ports: ["59995:3000"]${more} }`;
  // It has the code: all of it, only a part, or that of one of the apps.
  for (const from of ['.', '..', './package.json', './server', './apps', './apps/api']) {
    assert.deepEqual(await runs([api(`, volumes: ["${from}:/app"]`)], { 'server/package.json': {}, 'apps/api/package.json': {} }), [], from);
  }
  assert.deepEqual(await runs([api(', volumes: ["./api.conf:/etc/api.conf", "./data:/data", "cache:/cache"]') + '\nvolumes: { cache: {} }'], { 'api.conf': '', 'data/x': '' }), starts, 'only settings and data');
  // It has the code of another app than the one you are in.
  assert.deepEqual(await runs([api(', volumes: ["./apps/api:/app"]')], { 'package.json': { workspaces: ['apps/*'] }, 'node_modules/x': '', 'apps/api/package.json': {}, 'apps/web/package.json': {} }, 'apps/web'), starts);
  // It takes the port of the app, which .env, the script or the tool says.
  const env = 'API_URL=http://localhost:59995\n';
  assert.deepEqual(await runs([api('')], { '.env': env + 'PORT=59995' }), []);
  assert.deepEqual(await runs([api('')], { 'package.json': { scripts: { dev: 'next dev -p 59995' } } }, '.', 'npm', 'run', 'dev'), []);
  assert.deepEqual(await runs([api('')], { '.env': env + 'PORT=59996' }), starts);
  // Docker starts what a container depends on too.
  assert.deepEqual(await runs([api(', depends_on: [web]'), 'web: { build: . }']), []);
  assert.deepEqual(await runs([api(', depends_on: [kv]'), 'kv: { image: kv }']), starts);
});

// ---------- node

test('node: reads version ranges the way npm does', () => {
  for (const range of ['>=22', '>= 22.19.0', '22', '22.x', '^22.11 || ^24 || >=26', '~22.24', '>=20 <23', '*', 'lts/*', '20 - 22']) assert.ok(fits(range, '22.24.0'), range);
  for (const range of ['>=24', '24', '^22.25.0', '^20.1.0 || >=24', '>=26.0.0 <27', '<22', '~22.23', '>22']) assert.ok(!fits(range, '22.24.0'), range);
});

test('node: a pinned version is only a problem when the range does not allow yours', () => {
  const f = (engines, pinned) => { const root = app({ 'package.json': { engines }, ...(pinned && { '.nvmrc': pinned }) }); return node({ app: root, root }, '22.24.0').need?.[0].tell[0]; };
  assert.equal(f({ node: '>=22' }, '24'), undefined);
  assert.match(f({ node: '>=24' }), /nvm install 24/);
  assert.match(f(undefined, 'v26.15.1'), /nvm install 26/);
  assert.equal(f({}, 'lts/*'), undefined);
});

// ---------- port

test('node: when a step fails, it points to the version the project uses itself', () => {
  const other = files => { const dir = app(files); return otherNode({ app: dir, root: dir }, '26.1.0'); };
  assert.deepEqual(other({ 'docker/Dockerfile': 'FROM node:24-alpine3.23 AS base\n' }), { version: '24', file: path.join('docker', 'Dockerfile') });
  assert.deepEqual(other({ '.nvmrc': 'v22.1.0\n', Dockerfile: 'FROM node:24\n' }), { version: '22', file: '.nvmrc' });
  assert.equal(other({ Dockerfile: 'FROM node:26\n' }), null);
  assert.equal(other({ Dockerfile: 'FROM nginx:24\n' }), null);
  const failed = upfirst(app({ 'package.json': { dependencies: { a: 'file:./gone.tgz' } }, Dockerfile: 'FROM node:1\n' }), '--yes', ...say('app'));
  assert.match(failed.out, /Node may be the reason: Dockerfile uses Node 1, and you have/);
  assert.equal(failed.code, 1);
});

test('port: found in the script, the tool\'s config, PORT or the app\'s address, and never guessed', () => {
  const dir = app({ 'vite.config.ts': 'export default { server: { port: 3999 } }', 'package.json': { scripts: { dev: 'npm run codegen && npm run web', codegen: 'x', web: 'next dev -p 3100', plain: 'next dev', vite: 'vite', start: 'node server.js', test: 'vitest', build: 'vite build' } } });
  const p = (command, vars = {}) => appPort(unfold(command.split(' '), dir), dir, vars);
  assert.deepEqual([p('npm run web'), p('npm run dev'), p('pnpm plain'), p('npm run vite'), p('npm start', { PORT: '8080' }), p('npm start', { APP_URL: 'http://localhost:4000' })], [3100, 3100, 3000, 3999, 8080, 4000]);
  assert.deepEqual([p('npm start'), p('npm run build'), p('npm test', { PORT: '8080' }), p('npm start', { STRIPE_URL: 'http://localhost:4000', APP_URL: 'https://example.com' }), p('docker run -p 3000:80 x')], [null, null, null, null, null]);
});

test('port: says what is using it and how to stop it, and leaves it running', async () => {
  const server = net.createServer(c => c.on('error', () => {})).listen(0);
  await new Promise(done => server.on('listening', done));
  const n = server.address().port, f = p => port({ cwd: os.tmpdir(), app: os.tmpdir() }, { text: `node x.js --port ${p}`, names: [] }, {});
  const [x] = (await f(n)).need;
  assert.match(x.say, new RegExp(`^Port ${n} is`));
  assert.ok(!x.run && server.listening);
  if (has('lsof') || !spawnSync('lsof', ['-v']).error) assert.equal(x.tell[0], `To stop it: kill ${process.pid}`);
  assert.equal((await f(1)).need, undefined);
  server.close();
});

// ---------- the command

test('it says what it checked, and never says Ready when it checked nothing', () => {
  assert.match(upfirst(app(npm('1.0.0', '1.0.0')), '--check').out, /^✓ Ready \(checked packages\)\n$/);
  assert.match(upfirst(app({ 'main.py': '' }), '--check').out, /^Nothing to check here/);
});

test('it says so when the database could not be checked', () => {
  const f = files => upfirst(app({ 'migrations/1_a.js': '', ...files }), '--check').out;
  assert.match(f({ 'knexfile.js': "module.exports = { connection: require('config').get('db') }" }), /Database not checked: no Postgres address/);
  assert.match(f({ 'knexfile.js': '', '.env': 'DATABASE_URL=postgres://a:b@db-in-docker:5432/x' }), /"db-in-docker" looks like a container name/);
  assert.match(f({ 'knexfile.js': '', '.env.example': 'KEY=', '.env': 'A=1' }), /KEY[^]*Database not checked/); // also when something else is missing
  assert.match(f({}), /Database not checked: upfirst doesn't know the tool that made migrations/);
  assert.match(f({ 'prisma/migrations/migration_lock.toml': '', 'node_modules/prisma/package.json': { version: '8.0.1' } }), /doesn't support Prisma 8 yet/);
});

test('--check changes nothing and fails when something is missing', () => {
  const dir = app({ 'package.json': { dependencies: { tiny: 'file:./tiny' } }, 'tiny/package.json': { name: 'tiny', version: '1.0.0' } });
  assert.equal(upfirst(dir, '--check').code, 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.git', 'package.json', 'tiny']);
});

test('it fixes, says what is left, runs your command and passes on its exit code', () => {
  const dir = app({ 'package.json': { dependencies: { tiny: 'file:./tiny' } }, 'tiny/package.json': { name: 'tiny', version: '1.0.0' }, '.env.example': 'A=1\n', '.env': '' });
  const r = upfirst(dir, '--yes', process.execPath, '-e', 'console.log("app"); process.exit(7)');
  assert.equal(r.code, 7);
  assert.match(r.out, /→ npm install --no-save[\s\S]*Still up to you:\n {2}• 1 setting in \.env\.example is not in your \.env\n +Add this line: A=1\napp\n$/);
  assert.ok(!fs.existsSync(path.join(dir, 'package-lock.json')));
});

test('nothing runs without a yes, and the app still starts', () => {
  const dir = app({ 'package.json': { dependencies: { tiny: 'file:./tiny' } }, 'tiny/package.json': { name: 'tiny', version: '1.0.0' } });
  assert.match(upfirst(dir, ...say('app')).out, /→ npm install[^\n]*\n {2}Not run, because nobody is here to say yes\. Use --yes to run it anyway\napp\n$/);
  assert.ok(!fs.existsSync(path.join(dir, 'node_modules')));
});

test('a failed step stops before the app starts', () => {
  const r = upfirst(app({ 'package.json': { dependencies: { a: 'file:./nowhere/a.tgz' } } }), '--yes', ...say('APP STARTED'));
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /APP STARTED/);
});

test('"skip" turns off a check, one setting or one service', async () => {
  assert.deepEqual(await need(app({ 'package.json': { upfirst: { skip: ['settings'] } }, '.env.example': 'A=1' })), []);
  const dir = app({ 'package.json': { upfirst: { skip: ['B', 'QUEUE'] } }, '.env.example': 'A=1\nB=2\n', '.env': 'QUEUE=amqp://localhost:59994' });
  assert.deepEqual((await need(dir)).map(x => x.tell[0]), ['Add this line: A=1']);
});

test('text from the project can not smuggle a command into the shell', async () => {
  for (const fine of ['-f docker-compose.dev.yml -p app_1', 'my files/schema.prisma', 'packages/@org/db']) assert.ok(plainText(fine), fine);
  for (const bad of ['a;b', 'a&b', 'a|b', '$(a)', '`a`', '"a', "'a", 'a>b', 'a\nb', '${A}', 'a\\b']) assert.ok(!plainText(bad), bad);
  const dir = app({ 'package.json': { scripts: { db: 'docker compose -f $(touch${IFS}pwned) up' } }, '.env': 'DATABASE_URL=postgres://localhost:59993/x' });
  await look(dir);
  assert.ok(!fs.existsSync(path.join(dir, 'pwned')));
});

// ---------- database

test('database', { skip: !DB && 'set UPFIRST_TEST_DB to run these' }, async t => {
  const { default: pg } = await import('pg'), name = `upfirst_test_${process.pid}`;
  const admin = new pg.Client(DB);
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = Object.assign(new URL(DB), { pathname: `/${name}` }).href, db = new pg.Client(url);
  await db.connect();
  t.after(async () => { await db.end(); await admin.query(`drop database ${name} with (force)`); await admin.end(); });

  const config = "export default { connection: process.env.DATABASE_URL }";
  const knex = { '.env': `DATABASE_URL=${url}`, 'knexfile.js': config, 'migrations/1_a.js': '', 'migrations/2_b.js': '' };
  const found = async files => (await need(app(files)))[0]?.say.match(/\((.*)\)/)?.[1];

  await t.test('an empty database needs every change, and has nothing to lose', async () => {
    const [x] = await need(app(knex));
    assert.match(x.say, /2 database changes have not been applied \(1_a\.js, 2_b\.js\)/);
  });
  await t.test('tables made another way are left alone', async () => {
    await db.query('create table orders(id int)');
    const r = await look(app(knex));
    assert.deepEqual(r.need, []);
    assert.match(r.notes[0], /nothing to compare/);
  });
  await t.test('only the new change is reported', async () => {
    await db.query("create table knex_migrations(name text); insert into knex_migrations values ('1_a.js')");
    assert.equal(await found(knex), '2_b.js');
  });
  await t.test('a database with tables in it is not changed without a yes', () => {
    const r = upfirst(app(knex));
    assert.equal(r.code, 1);
    assert.match(r.out, /→ npx --no knex migrate:latest\n {2}Not run, because nobody is here to say yes/);
  });
  await t.test('a database that does not exist is explained', async () => {
    const [x] = await need(app({ ...knex, '.env': `DATABASE_URL=${url.replace(name, 'not_there')}` }));
    assert.match(x.say, /There is no database called not_there/);
  });
  await t.test("another project's database is never touched", () => {
    const r = upfirst(app({ '.env': knex['.env'], 'knexfile.js': config, 'migrations/9_mine.js': '' }), '--yes');
    assert.equal(r.code, 1);
    assert.match(r.out, /looks like another project's/);
    assert.doesNotMatch(r.out, /→/);
  });
  await t.test('Knex: its own table name is read from the config', async () => {
    await db.query("create table changes(name text); insert into changes values ('1_a.js'), ('2_b.js')");
    assert.equal(await found({ ...knex, 'knexfile.js': `${config}\n// \nconst migrations = { tableName: 'changes' }` }), undefined);
  });
  await t.test('Knex: changes left over from another branch are mentioned, and Knex refuses to go on without them', async () => {
    const f = { '.env': knex['.env'], 'knexfile.js': `const migrations = { tableName: 'changes' }; ${config}`, 'migrations/1_a.ts': '' };
    const r = await look(app(f));
    assert.deepEqual(r.need, []);
    assert.match(r.notes.join(), /also has 1 newer change that is not in this branch \(2_b\.js\)/);
    const [x] = await need(app({ ...f, 'migrations/3_c.ts': '' }));
    assert.match(x.tell[0], /2_b\.js was applied before and is not in this branch/);
    assert.ok(!x.run);
  });
  await t.test('Prisma: reads the setting and the schema it uses, and never retries a change that failed halfway', async () => {
    await db.query("create schema shop; create table shop._prisma_migrations(migration_name text, finished_at timestamptz, rolled_back_at timestamptz); insert into shop._prisma_migrations values ('1_a', now(), null), ('2_b', null, null)");
    const files = { '.env': `MAIN_DB=${url}?schema=shop`, 'prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n  url = env("MAIN_DB")\n}', 'prisma/migrations/migration_lock.toml': '', 'prisma/migrations/1_a/migration.sql': '', 'prisma/migrations/2_b/migration.sql': '' };
    const [failed] = await need(app(files));
    assert.match(failed.say, /2_b failed halfway/);
    assert.ok(!failed.run);
    await db.query("update shop._prisma_migrations set rolled_back_at = now() where migration_name = '2_b'");
    const [x] = await need(app(files));
    assert.match(x.say, /\(2_b\)/);
    assert.equal(x.run, 'npx --no prisma generate && npx --no prisma migrate deploy');
  });
  await t.test('Prisma: changes go through directUrl, which must be on this computer too', async () => {
    const schema = 'datasource db {\n  provider = "postgresql"\n  url = env("MAIN_DB")\n  directUrl = env("DIRECT_DB")\n}';
    const files = direct => ({ '.env': `MAIN_DB=${url}?schema=shop\nDIRECT_DB=${direct}`, 'prisma/schema.prisma': schema, 'prisma/migrations/migration_lock.toml': '', 'prisma/migrations/1_a/migration.sql': '', 'prisma/migrations/2_b/migration.sql': '' });
    const [x] = await need(app(files(`${url}?schema=shop`)));
    assert.deepEqual(Object.keys(x.env).sort(), ['DIRECT_DB', 'MAIN_DB']);
    const far = await look(app(files('postgres://me:pw@db.example.invalid:5432/live')));
    assert.ok(!far.need.some(x => x.run));
    assert.match(far.notes.join(), /db\.example\.invalid/);
  });
  await t.test('Prisma: a schema in an unusual place is named in the command', async () => {
    const files = { 'package.json': {}, '.env': `MAIN_DB=${url}?schema=shop`, 'postgresql/schema.prisma': '', 'prisma.config.ts': 'export default { datasource: { url: process.env.MAIN_DB } }', 'postgresql/migrations/migration_lock.toml': '', 'postgresql/migrations/1_a/migration.sql': '', 'postgresql/migrations/2_b/migration.sql': '' };
    assert.equal((await need(app(files)))[0].run, 'npx --no prisma generate --schema "postgresql/schema.prisma" && npx --no prisma migrate deploy --schema "postgresql/schema.prisma"');
    const [own] = await need(app({ ...files, 'prisma.config.ts': "export default { schema: 'postgresql/schema.prisma', datasource: { url: process.env.MAIN_DB } }" }));
    assert.doesNotMatch(own.run, /--schema/);
  });
  await t.test('Drizzle: both the old and the new folder layout', async () => {
    await db.query('create schema drizzle; create table drizzle.__drizzle_migrations(created_at bigint, hash text); insert into drizzle.__drizzle_migrations values (1000)');
    assert.equal(await found({ '.env': knex['.env'], 'drizzle/meta/_journal.json': { entries: [{ tag: '0000_a', when: 1000 }, { tag: '0001_b', when: 2000 }] } }), '0001_b');
    const [old] = await need(app({ '.env': knex['.env'], 'drizzle/meta/_journal.json': { entries: [{ tag: '0000_a', when: 1000 }, { tag: '0001_older', when: 500 }] } }));
    assert.match(old.say, /0001_older was skipped/);
    assert.ok(!old.run);
    await db.query("alter table drizzle.__drizzle_migrations add name text; update drizzle.__drizzle_migrations set name = '20260101000000_a'");
    const folder = name => ({ [`drizzle/${name}/migration.sql`]: '', [`drizzle/${name}/snapshot.json`]: '' });
    assert.equal(await found({ '.env': knex['.env'], ...folder('20260101000000_a'), ...folder('20260102000000_b') }), '20260102000000_b');
  });
  await t.test('Drizzle: a skipped change that you ran yourself stops showing once you add it to the list', async () => {
    await db.query("create table drizzle.by_hand(id serial, hash text not null, created_at bigint); insert into drizzle.by_hand(hash, created_at) values ('a', 1000), ('from another branch', 3000)");
    const dir = app({ '.env': knex['.env'], 'drizzle.config.ts': "export default { migrations: { schema: 'drizzle', table: 'by_hand' } }", 'drizzle/0001_older.sql': 'create table older(id int)', 'drizzle/meta/_journal.json': { entries: [{ tag: '0000_a', when: 1000 }, { tag: '0001_older', when: 500 }] } });
    const before = await look(dir);
    assert.deepEqual(before.need.map(x => x.say), ['The database change 0001_older was skipped']);
    await db.query(fs.readFileSync(path.join(dir, 'drizzle/0001_older.sql'), 'utf8'));
    await db.query(before.need[0].tell.at(-1));
    assert.deepEqual((await db.query("select hash = encode(sha256('create table older(id int)'), 'hex') as same from drizzle.by_hand where created_at = 500")).rows, [{ same: true }]);
    const after = await look(dir);
    assert.deepEqual(after.need, []);
    assert.match(before.notes.join(), /also has 1 newer change/);
    assert.deepEqual(after.notes, before.notes);
  });
});
