#!/usr/bin/env node
'use strict';

const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { ask, readConfig } = require('./supervisor');

const SOURCE = path.dirname(__dirname);
const MANIFEST = 'installed-files.json';
const HELP = `Usage: node service/cli.js <install|uninstall|status> [options]

  install     Copy the caption server to a permanent folder and keep it running
  uninstall   Stop it and remove it (your captions file is kept)
  status      Show whether it is running and whether phones can reach it

Options
  --port <number>         Web port (default 8080)
  --caption-file <path>   File LocalVocal writes to (default <folder>/captions.txt)
  --dir <path>            Folder to use (default ~/live-captions)
  --dry-run               With install: show what would happen, change nothing`;

class Problem extends Error {}

function platform() {
  if (process.platform === 'win32') return require('./windows');
  if (process.platform === 'darwin') return require('./macos');
  throw new Problem('Automatic starting is only available on Windows and macOS. Run "npm start" instead.');
}

function parseArgs(argv) {
  const names = { '--port': 'port', '--caption-file': 'captionFile', '--dir': 'dir' };
  const options = { command: argv[0] };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--dry-run') options.dryRun = true;
    else if (names[argv[i]] && argv[i + 1]) options[names[argv[i]]] = argv[++i];
    else throw new Problem(`I don't understand "${argv[i]}".\n\n${HELP}`);
  }
  if (options.port !== undefined) {
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Problem(`"${options.port}" is not a valid port (1 to 65535).`);
    options.port = port;
  }
  const dataDir = path.resolve(options.dir || path.join(os.homedir(), 'live-captions'));
  return { ...options, dataDir, appDir: path.join(dataDir, 'app') };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value || Date.now() > end) return value;
    await sleep(250);
  }
}

// Two checks, because on Windows a program listening only on 127.0.0.1 does not
// stop another from listening on the same port for the whole network.
async function portInUse(port) {
  const answers = await new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.setTimeout(3000, () => { socket.destroy(); resolve(false); });
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('error', () => resolve(false));
  });
  if (answers) return true;
  return new Promise((resolve) => {
    const server = net.createServer();
    server.on('error', () => resolve(true));
    server.listen(port, '0.0.0.0', () => server.close(() => resolve(false)));
  });
}

function getStatus(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/status', timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch { resolve(null); }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

function filesToInstall() {
  const walk = (rel) =>
    fs.readdirSync(path.join(SOURCE, rel), { withFileTypes: true }).flatMap((entry) => {
      const child = `${rel}/${entry.name}`;
      return entry.isDirectory() ? walk(child) : [child];
    });
  return ['server.js', 'package.json', 'LICENSE', ...walk('public'), ...walk('service')];
}

// The list of files we put there. Only these are ever replaced or removed.
function readManifest(appDir) {
  try {
    const { files } = JSON.parse(fs.readFileSync(path.join(appDir, MANIFEST), 'utf8'));
    return files.filter((f) => typeof f === 'string' && !path.isAbsolute(f) && !f.split(/[\\/]/).includes('..'));
  } catch {
    return null;
  }
}

function removeIfEmpty(dir) {
  try { fs.rmdirSync(dir); } catch { /* something else is in there, or it is gone */ }
}

function removeFiles(appDir, files) {
  const folders = new Set();
  for (const file of files) {
    fs.rmSync(path.join(appDir, file), { force: true });
    for (let dir = path.dirname(file); dir !== '.'; dir = path.dirname(dir)) folders.add(dir);
  }
  for (const dir of [...folders].sort((a, b) => b.length - a.length)) removeIfEmpty(path.join(appDir, dir));
}

const installingInPlace = (appDir) => path.resolve(SOURCE).toLowerCase() === path.resolve(appDir).toLowerCase();

// Refuse before anything is stopped or changed if the folder isn't ours.
function checkFolder(appDir) {
  if (!readManifest(appDir) && fs.existsSync(appDir) && fs.readdirSync(appDir).length) {
    throw new Problem(`${appDir} already has other files in it. Nothing was changed. Choose another folder with --dir.`);
  }
}

function copyApp(appDir, config) {
  if (!installingInPlace(appDir)) {
    const files = filesToInstall();
    const old = readManifest(appDir) || [];
    const writeManifest = (list) => fs.writeFileSync(path.join(appDir, MANIFEST), JSON.stringify({ files: list }, null, 2));
    fs.mkdirSync(appDir, { recursive: true });
    // Written first, so an interrupted install can still be repeated or removed.
    writeManifest([...new Set([...files, ...old])]);
    removeFiles(appDir, old.filter((f) => !files.includes(f)));
    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(appDir, file)), { recursive: true });
      fs.copyFileSync(path.join(SOURCE, file), path.join(appDir, file));
    }
    writeManifest(files);
  }
  fs.writeFileSync(path.join(appDir, 'config.json'), JSON.stringify(config, null, 2));
}

async function stopRunning(appDir) {
  if (!(await ask(appDir, 'stop'))) return;
  if (!(await until(async () => !(await ask(appDir, 'status')), 10000))) {
    throw new Problem('The caption server that is already running did not stop. Restart the computer and try again.');
  }
}

function addresses(port) {
  const ips = Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'));
  return ips.length ? ips.map((i) => `  http://${i.address}:${port}`) : ['  (this computer is not on a network right now)'];
}

function firewallLines(autostart, port) {
  try {
    const { allowed, notes } = autostart.firewall(port);
    return allowed ? ['Firewall: phones on this network can connect.'] : ['Firewall:', ...notes.map((n) => `  ${n}`)];
  } catch (err) {
    return [`Firewall: could not be checked (${err.message}).`];
  }
}

async function install(options, autostart, say) {
  const { appDir, dataDir } = options;
  const old = readConfig(appDir);
  const config = {
    ...old,
    port: options.port ?? old.port ?? 8080,
    captionFile: options.captionFile ? path.resolve(options.captionFile) : old.captionFile || path.join(dataDir, 'captions.txt'),
  };
  checkFolder(appDir);
  const running = await ask(appDir, 'status');
  const taken = !(running && running.port === config.port) && (await portInUse(config.port));

  if (options.dryRun) {
    say(`Would copy the app to ${appDir}`);
    say(`Would serve ${config.captionFile} on port ${config.port}, which is ${taken ? 'in use by another program' : 'available'}`);
    say('Would register automatic starting, then start the server. Nothing was changed.');
    return;
  }
  if (taken) {
    throw new Problem(
      `Port ${config.port} is already being used by another program. Nothing was changed.\n` +
        `Close that program, or choose another port, for example:\n  node service/cli.js install --port 8090`
    );
  }

  if (running) await stopRunning(appDir);
  copyApp(appDir, config);
  const when = autostart.register(appDir);
  autostart.start();

  const up = await until(async () => {
    const state = await ask(appDir, 'status');
    return state && state.port && (await getStatus(state.port)) ? state : null;
  }, 20000);
  if (!up) {
    const state = await ask(appDir, 'status');
    throw new Problem(
      `It was installed but isn't answering yet. ${(state && state.problem) || ''}\nSee ${path.join(dataDir, 'logs', 'server.log')}`
    );
  }
  say('The caption server is installed and running.');
  say(when);
  say(autostart.limits);
  say(`\nAddress for phones on the same Wi-Fi:\n${addresses(up.port).join('\n')}`);
  say(`\nLocalVocal should write to: ${config.captionFile}`);
  say(`Log: ${up.logFile}\n`);
  for (const line of firewallLines(autostart, up.port)) say(line);
}

async function uninstall(options, autostart, say) {
  const { appDir, dataDir } = options;
  const registered = autostart.query();
  // There is one auto-start entry per user; don't remove one that runs another folder.
  const ours = registered && registered.action.toLowerCase().includes(`${appDir}${path.sep}`.toLowerCase());
  if (ours) autostart.unregister();
  await stopRunning(appDir);
  const files = readManifest(appDir);
  const captionFile = readConfig(appDir).captionFile || path.join(dataDir, 'captions.txt');
  if (files) {
    removeFiles(appDir, [...files, 'config.json', 'supervisor.sock', MANIFEST]);
    removeIfEmpty(appDir);
    for (const name of ['server.log', 'server.log.1']) fs.rmSync(path.join(dataDir, 'logs', name), { force: true });
    removeIfEmpty(path.join(dataDir, 'logs'));
    for (const name of ['.caption-session.json', '.caption-session.json.tmp']) {
      const captionDir = path.dirname(captionFile);
      fs.rmSync(path.join(captionDir, name), { force: true });
    }
    removeIfEmpty(dataDir);
  }
  if (!files && !ours) say(`Nothing is installed in ${dataDir}.`);
  else say('The caption server was stopped and removed.');
  if (files && fs.existsSync(dataDir)) say(`Other files in ${dataDir} were kept.`);
  if (registered && !ours) say('Automatic starting belongs to an installation in another folder, so it was left alone.');
  if (files) say('If you added a firewall rule for it, you can remove that in Windows Defender Firewall.');
}

// Returns true when captions are being served and will be after a restart.
async function status(options, autostart, say) {
  const { appDir } = options;
  const registered = autostart.query();
  const state = await ask(appDir, 'status');
  const web = state && state.port ? await getStatus(state.port) : null;
  say(`Installed:        ${readManifest(appDir) ? `yes, in ${appDir}` : 'no'}`);
  say(`Starts by itself: ${registered ? (registered.enabled ? 'yes' : 'no, it has been turned off') : 'no'}`);
  say(`Running:          ${web ? `yes, on port ${state.port}` : 'no'}`);
  if (state) {
    if (state.problem) say(`Problem:          ${state.problem}`);
    say(`Restarts:         ${state.restarts} since ${new Date(state.startedAt).toLocaleString()}`);
    say(`Log:              ${state.logFile}`);
  }
  if (web) {
    const obs = {
      off: web.obsRunning === null ? 'nothing recent' : 'OBS is not running',
      waiting: 'OBS is running, nothing said yet',
      live: 'live now',
      quiet: 'on, quiet right now',
    };
    say(`Captions:         ${obs[web.state]}`);
    say(`Phones viewing:   ${web.viewers}`);
    say(`\nAddress for phones on the same Wi-Fi:\n${addresses(state.port).join('\n')}\n`);
    for (const line of firewallLines(autostart, state.port)) say(line);
  }
  return Boolean(web && registered && registered.enabled);
}

async function main(argv) {
  const options = parseArgs(argv);
  const commands = { install, uninstall, status };
  if (!commands[options.command]) {
    console.log(HELP);
    return options.command === undefined || options.command === 'help' ? 0 : 1;
  }
  const result = await commands[options.command](options, platform(), console.log);
  return result === false ? 1 : 0;
}

module.exports = { install, uninstall, status, parseArgs, portInUse, Problem };

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (err) => {
      console.error(err instanceof Problem ? err.message : err);
      process.exitCode = 1;
    }
  );
}
