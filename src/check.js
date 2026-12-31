import path from 'node:path';
import { json, list, findProject, unfold } from './project.js';
import { node } from './node.js';
import { packages } from './packages.js';
import { env, load } from './env.js';
import { services } from './services.js';
import { database } from './database.js';
import { port, appPort } from './port.js';

// What the app still needs, judged by what is really on this computer.
//   need:    things to fix. "run" is a step upfirst can do, and "tell" is something only the person should do.
//   notes:   things that could not be checked
//   checked: what was looked at, so "Ready" never claims more than that
export async function check(args = [], { cwd = process.cwd(), wait } = {}) {
  const project = findProject(cwd), { app, root } = project;
  const config = json(path.join(root, 'package.json'))?.upfirst ?? {}, skip = new Set(config.skip ?? []);
  const command = unfold(args.length ? args : ['npm', 'run', 'dev'], app);

  // From the top of a repo with several apps, look at the settings of all of them.
  const apps = app === root ? ['apps', 'packages'].flatMap(dir => list(path.join(root, dir)).map(e => path.join(root, dir, e.name))) : [];
  const vars = load(...apps, root, app), varsFor = home => load(...apps, root, home, app);

  const own = { folders: [app, ...apps], ports: [appPort(command, app, vars), Number(vars.PORT)].filter(Boolean) }; // where your code is, and the ports it is about to use

  const checks = {
    node: () => node(project),
    packages: () => packages(project),
    settings: () => env(project, command.text, skip),
    services: () => services(project, vars, skip, own),
    database: () => database(project, varsFor, { command: config.database, wait }),
    port: () => args.length ? port(project, command, vars) : {},
  };
  const results = await Promise.all(Object.entries(checks).filter(([name]) => !skip.has(name)).map(([, run]) => run()));
  return { need: results.flatMap(r => r.need ?? []), notes: results.flatMap(r => r.notes ?? []), checked: results.map(r => r.checked).filter(Boolean) };
}
