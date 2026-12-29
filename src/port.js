import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { json } from './files.js';
import { reachable } from './services.js';

const USUAL = [[/\b(next|nuxt|nuxi)( dev| start|$)|\breact-scripts start\b/, 3000], [/\bvite( dev| serve|$|\s+-)|\b(react-router|remix vite:)\s?dev\b/, 5173], [/\bastro dev\b/, 4321], [/\bng serve\b/, 4200], [/\bgatsby develop\b/, 8000]];
const OWN_URL = /^(\w+_)?(APP|WEBAPP|WEB|SITE|WEBSITE|BASE|NEXTAUTH|AUTH|SERVER)_?(URL|ORIGIN)$/;

// The command as it will really run: "npm run dev" becomes what "dev" says in package.json.
function unfold(args, cwd) {
  const scripts = json(path.join(cwd, 'package.json'))?.scripts ?? {}, seen = new Set(); let text = args.join(' ');
  for (let m; (m = text.match(/(?:^|&&\s*)(?:npm|pnpm|yarn|bun)(?: run)? ([\w:.-]+)/)) && scripts[m[1]] && !seen.has(m[1]);) { seen.add(m[1]); text = text.replace(m[0], () => ` ${scripts[m[1]]} `); }
  return text;
}

// The port your app is about to use. It only answers when something says so, and returns null rather than guess.
export function appPort(args, cwd, vars) {
  const text = unfold(args, cwd), said = text.match(/(?:\s-p|--port)[ =](\d{2,5})\b|\bPORT=(\d{2,5})\b/); if (said) return +(said[1] ?? said[2]);
  const usual = USUAL.find(([is]) => is.test(text))?.[1]; if (usual) return usual;
  if (/^\d{2,5}$/.test(vars.PORT ?? '')) return +vars.PORT;
  for (const [k, v] of Object.entries(vars)) { const m = OWN_URL.test(k) && v.match(/^https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/); if (m) return +m[1]; }
  return null;
}

const ask = (cmd, ...a) => spawnSync(cmd, a, { encoding: 'utf8', timeout: 5000 }).stdout ?? '';

// Says what is using the port and how to stop it. It never stops anything itself.
export async function port(args, cwd, vars) {
  const n = appPort(args, cwd, vars); if (!n || !await reachable('localhost', n)) return null;
  const out = (say, tell) => ({ kind: 'port', say, tell }), pid = ask('lsof', '-nP', `-iTCP:${n}`, '-sTCP:LISTEN', '-Fp').match(/^p(\d+)/m)?.[1];
  if (!pid) return out(`Port ${n} is already in use`, 'Stop what is using it, or start your app on another port');
  const what = ask('ps', '-p', pid, '-o', 'args=').trim().replace(/^\/(?:[^\s/]+\/)+/, '').slice(0, 60);
  if (/^ControlC/.test(what)) return out(`Port ${n} is used by AirPlay on your Mac`, 'Turn off AirPlay Receiver in System Settings, or start your app on another port');
  if (/docker|orbstack|colima|podman/i.test(what)) { const name = ask('docker', 'ps', '--filter', `publish=${n}`, '--format', '{{.Names}}').split('\n')[0]; return out(`Port ${n} is used by ${name ? `the Docker container ${name}` : 'Docker'}`, name ? `To stop it: docker stop ${name}` : 'Stop that container, or start your app on another port'); }
  const where = ask('lsof', '-a', '-p', pid, '-d', 'cwd', '-Fn').match(/^n(.*)$/m)?.[1];
  return out(where === cwd ? `This app is already running on port ${n}` : `Port ${n} is used by "${what}"${where ? ` in ${where.replace(process.env.HOME ?? '\0', '~')}` : ''}`, `To stop it: kill ${pid}`);
}
