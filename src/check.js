import fs from 'node:fs';
import path from 'node:path';
import { has, read, json, project } from './files.js';
import { node } from './node.js';
import { packages } from './packages.js';
import { env, load } from './env.js';
import { docker } from './services.js';
import { database } from './database.js';
import { port } from './port.js';

// Everything the app still needs, judged by what is really on this machine.
export async function check(cwd = process.cwd(), args = []) {
  const p = project(cwd), config = json(path.join(p.root, 'package.json'))?.upfirst ?? {}, skip = new Set(config.skip ?? []);
  // An app started from the top of a repo reads its own .env, so look at every app's settings, and let the closest ones win.
  const apps = ['apps', 'packages'].flatMap(d => { try { return fs.readdirSync(path.join(p.root, d)).map(n => path.join(p.root, d, n)); } catch { return []; } }).filter(d => has(path.join(d, '.env')) || has(path.join(d, '.env.local')));
  const varsFor = home => Object.assign({}, ...(cwd === p.root ? apps : []).map(load), load(p.root), load(home), load(cwd), process.env);
  const all = [...node(p, cwd), ...packages(p), ...env(p, cwd, skip), ...(skip.has('services') ? [] : await docker(p, [...new Set([cwd, p.root])], varsFor(cwd), skip)), ...(skip.has('database') ? [] : await database(p, cwd, config, varsFor))];
  if (args.length && !skip.has('port')) all.push(...[await port(args, cwd, varsFor(cwd))].filter(Boolean));
  return all.filter(x => !skip.has(x.kind));
}
