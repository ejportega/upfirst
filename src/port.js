import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { read } from './project.js';
import { answers } from './services.js';

// Tools that pick a port by themselves, and the config file where a project can change it.
const USUAL = [
  { is: /\bnext( dev| start)|\breact-scripts start\b/, port: 3000, shell: true },
  { is: /\b(nuxt|nuxi) (dev|start)\b/, port: 3000, shell: true, config: 'nuxt.config' },
  { is: /\bvite( dev| serve|\s*$|\s+-|\s*[&|;])|\breact-router dev\b|\bremix vite:dev\b/, port: 5173, config: 'vite.config' },
  { is: /\bastro dev\b/, port: 4321, config: 'astro.config' },
  { is: /\bng serve\b/, port: 4200 },
  { is: /\bgatsby develop\b/, port: 8000 },
];
const OWN_ADDRESS = /^(\w+_)?(APP|WEBAPP|WEB|SITE|WEBSITE|BASE|NEXTAUTH|AUTH|SERVER)_?(URL|ORIGIN)$/;

// The port the app is about to use, or null. It never guesses, because a wrong port would be a false warning.
export function appPort({ text, names }, dir, vars) {
  const said = text.match(/(?:\s-p|--port)[ =](\d{2,5})(?![\d:])|\bPORT=(\d{2,5})\b/);
  if (said) return Number(said[1] ?? said[2]);
  const usual = USUAL.find(u => u.is.test(text));
  if (usual) {
    if (usual.shell && process.env.PORT) return Number(process.env.PORT);
    const config = usual.config && ['js', 'mjs', 'ts', 'mts'].map(end => read(path.join(dir, `${usual.config}.${end}`))).find(Boolean);
    if (config && /\bport\b/.test(config)) return Number(config.match(/\bport:\s*(\d{2,5})/)?.[1]) || null;
    return usual.port;
  }
  if (!names.some(name => /^(dev|start|serve|develop)\b/.test(name)) && !/^\s*(node|bun|deno|tsx|nodemon)\s/.test(text)) return null; // tests and builds don't need the port
  if (/^\d{2,5}$/.test(vars.PORT ?? '')) return Number(vars.PORT);
  for (const [name, value] of Object.entries(vars)) {
    const port = OWN_ADDRESS.test(name) && value.match(/^https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/)?.[1];
    if (port) return Number(port);
  }
  return null;
}

const ask = (command, ...args) => spawnSync(command, args, { encoding: 'utf8', timeout: 5000 }).stdout ?? '';

// Says what is using the port and how to stop it. It never stops anything itself.
export async function port({ cwd, app }, command, vars) {
  const n = appPort(command, app, vars);
  if (!n) return {};
  if (!await answers('localhost', n)) return { checked: `port ${n}` };
  const found = (say, tell) => ({ checked: `port ${n}`, need: [{ kind: 'port', say, tell: [tell] }] });

  const pid = ask('lsof', '-nP', `-iTCP:${n}`, '-sTCP:LISTEN', '-Fp').match(/^p(\d+)/m)?.[1];
  if (!pid) return found(`Port ${n} is already in use`, 'Stop what is using it, or start your app on another port');
  const what = ask('ps', '-p', pid, '-o', 'args=').trim().replace(/^\/(?:[^\s/]+\/)+/, '').slice(0, 60);
  if (/^ControlC/.test(what)) return found(`Port ${n} is used by AirPlay on your Mac`, 'Turn off AirPlay Receiver in System Settings, or start your app on another port');
  if (/docker|orbstack|colima|podman/i.test(what)) {
    const name = ask('docker', 'ps', '--filter', `publish=${n}`, '--format', '{{.Names}}').split('\n')[0];
    return found(`Port ${n} is used by ${name ? `the Docker container ${name}` : 'Docker'}`, name ? `To stop it: docker stop ${name}` : 'Stop that container, or start your app on another port');
  }
  const where = ask('lsof', '-a', '-p', pid, '-d', 'cwd', '-Fn').match(/^n(.*)$/m)?.[1];
  if (where === app || where === cwd) return found(`This app is already running on port ${n}`, `To stop it: kill ${pid}`);
  return found(`Port ${n} is used by "${what}"${where ? ` in ${where.replace(process.env.HOME ?? '\0', '~')}` : ''}`, `To stop it: kill ${pid}`);
}
