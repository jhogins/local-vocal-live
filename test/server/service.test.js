'use strict';

// Nothing here registers automatic starting or touches the real installation:
// everything happens in temporary folders, with a stand-in for auto-start.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { test } = require('node:test');
const { ROOT, request, tempDir, until } = require('./helpers');
const { install, parseArgs, status, uninstall } = require('../../service/cli');
const { ask, RotatingLog } = require('../../service/supervisor');
const { explainFirewall, taskXml } = require('../../service/windows');
const { plist } = require('../../service/macos');

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

function setup(t) {
  const release = async () => {
    if (await ask(options.appDir, 'stop')) await until(async () => !(await ask(options.appDir, 'status')), 'cleanup');
  };
  const dataDir = path.join(tempDir(t, release), "Sam's captions");
  const options = { dataDir, appDir: path.join(dataDir, 'app') };
  const said = [];
  const auto = {
    entry: null,
    starts: 0,
    register(appDir) { this.entry = { enabled: true, action: `"${path.join(appDir, 'service', 'supervisor.js')}"` }; return 'registered'; },
    start() {
      this.starts++;
      spawn(process.execPath, [path.join(options.appDir, 'service', 'supervisor.js')], { stdio: 'ignore', windowsHide: true });
    },
    query() { return this.entry; },
    unregister() { this.entry = null; },
    firewall: () => ({ allowed: true, notes: [] }),
    limits: '',
  };
  return { options, auto, said, say: (line) => said.push(line), dataDir, appDir: options.appDir };
}

test('install, crash, reinstall, status and uninstall', async (t) => {
  const s = setup(t);
  const port = await freePort();
  fs.mkdirSync(s.dataDir, { recursive: true });
  const captions = path.join(s.dataDir, 'captions.txt');
  const notes = path.join(s.dataDir, 'my notes.txt');
  fs.writeFileSync(captions, 'Keep me.\n');
  fs.writeFileSync(notes, 'Keep me too.');

  await install({ ...s.options, port }, s.auto, s.say);
  const first = await ask(s.appDir, 'status');
  assert.equal(first.port, port);
  assert.equal((await request(port, '/')).status, 200);

  // The server process dies: it comes back on the same port.
  process.kill(first.serverPid, 'SIGKILL');
  const second = await until(async () => {
    const now = await ask(s.appDir, 'status');
    return now && now.port && now.serverPid !== first.serverPid && now;
  }, 'the server to be restarted');
  assert.equal(second.restarts, 1);
  assert.equal(second.supervisorPid, first.supervisorPid);
  assert.equal((await request(port, '/status')).status, 200);

  // A second supervisor leaves the first alone.
  const extra = spawn(process.execPath, [path.join(s.appDir, 'service', 'supervisor.js')], { stdio: 'ignore' });
  assert.equal(await new Promise((resolve) => extra.on('exit', resolve)), 0);
  assert.equal((await ask(s.appDir, 'status')).serverPid, second.serverPid);

  // Installing again keeps the port and replaces the running copy.
  fs.writeFileSync(path.join(s.appDir, 'my page.html'), 'mine');
  await install(s.options, s.auto, s.say);
  const third = await ask(s.appDir, 'status');
  assert.equal(third.port, port);
  assert.notEqual(third.supervisorPid, second.supervisorPid);
  assert.ok(!alive(second.supervisorPid));
  assert.equal(await status(s.options, s.auto, s.say), true);

  await uninstall(s.options, s.auto, s.say);
  assert.equal(s.auto.entry, null);
  await until(() => !alive(third.supervisorPid) && !alive(third.serverPid), 'both processes to end');
  assert.deepEqual(fs.readdirSync(s.dataDir).sort(), ['app', 'captions.txt', 'my notes.txt']);
  assert.deepEqual(fs.readdirSync(s.appDir), ['my page.html'], 'files we did not install are kept');
  assert.equal(fs.readFileSync(captions, 'utf8'), 'Keep me.\n');
  assert.equal(await status(s.options, s.auto, s.say), false);
  await uninstall(s.options, s.auto, s.say); // again is harmless
});

test('uninstall leaves nothing behind when there was nothing else', async (t) => {
  const s = setup(t);
  await install({ ...s.options, port: await freePort() }, s.auto, s.say);
  await uninstall(s.options, s.auto, s.say);
  assert.equal(fs.existsSync(s.dataDir), false);
});

test('if the supervisor is killed, the server does not linger', async (t) => {
  const s = setup(t);
  await install({ ...s.options, port: await freePort() }, s.auto, s.say);
  const state = await ask(s.appDir, 'status');
  process.kill(state.supervisorPid, 'SIGKILL');
  await until(() => !alive(state.serverPid), 'the server to end');
  s.auto.start(); // what the every-minute check does
  await until(async () => (await ask(s.appDir, 'status'))?.port, 'captions to come back');
});

test('install refuses a port that is taken, and changes nothing', async (t) => {
  const s = setup(t);
  for (const host of ['127.0.0.1', '0.0.0.0']) {
    const other = http.createServer((req, res) => res.end('other')).listen(0, host);
    await new Promise((resolve) => other.once('listening', resolve));
    await assert.rejects(install({ ...s.options, port: other.address().port }, s.auto, s.say), /already being used by another program/);
    other.close();
  }
  assert.equal(fs.existsSync(s.dataDir), false);
  assert.equal(s.auto.entry, null);
});

test('a port taken later is reported by the running service', async (t) => {
  const s = setup(t);
  const other = net.createServer().listen(0, '0.0.0.0');
  await new Promise((resolve) => other.once('listening', resolve));
  t.after(() => other.close());
  fs.cpSync(path.join(ROOT, 'service'), path.join(s.appDir, 'service'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'public'), path.join(s.appDir, 'public'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(s.appDir, 'server.js'));
  fs.writeFileSync(path.join(s.appDir, 'config.json'), JSON.stringify({ port: other.address().port }));
  s.auto.start();
  const state = await until(async () => { const x = await ask(s.appDir, 'status'); return x?.problem && x; }, 'the problem');
  assert.match(state.problem, /already being used by another program/);
});

test('install refuses an app folder that holds someone else’s files', async (t) => {
  const s = setup(t);
  fs.mkdirSync(s.appDir, { recursive: true });
  fs.writeFileSync(path.join(s.appDir, 'server.js'), 'mine');
  await assert.rejects(install({ ...s.options, port: await freePort() }, s.auto, s.say), /already has other files/);
  assert.equal(fs.readFileSync(path.join(s.appDir, 'server.js'), 'utf8'), 'mine');
});

test('uninstall leaves auto-start alone when it runs another folder', async (t) => {
  const s = setup(t);
  s.auto.register(path.join(s.dataDir, 'elsewhere'));
  await uninstall(s.options, s.auto, s.say);
  assert.ok(s.auto.entry);
});

test('the log never grows past two files of the set size', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'logs', 'server.log');
  const log = new RotatingLog(file, 10000);
  for (let i = 0; i < 2000; i++) log.write(`line ${i}`);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['server.log', 'server.log.1']);
  assert.ok(fs.statSync(file).size <= 10000 && fs.statSync(`${file}.1`).size <= 10000);
  assert.match(fs.readFileSync(file, 'utf8'), /line 1999\n$/);
});

test('command line options are checked', () => {
  assert.equal(parseArgs(['install', '--port', '8090']).port, 8090);
  assert.throws(() => parseArgs(['install', '--port', '99999']), /not a valid port/);
  assert.throws(() => parseArgs(['install', '--prot', '1']), /don't understand/);
});

test('auto-start definitions escape awkward paths', () => {
  const task = taskXml('C:\\Tom & "Jo"\\app', 'S-1-5-21');
  assert.match(task, /Tom &amp; &quot;Jo&quot;/);
  assert.match(task, /<ExecutionTimeLimit>PT0S</);
  assert.match(task, /<DisallowStartIfOnBatteries>false</);
  assert.doesNotMatch(taskXml('C:\\x', 'S', { atLogon: false }), /LogonTrigger/);
  assert.match(plist('/Users/tom & jo/app'), /tom &amp; jo/);
});

test('firewall advice', () => {
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const base = { on: true, blockAll: false, allowByDefault: false, rules: [], publicNetworks: [] };
  const rule = (more) => ({ name: 'Node', allow: true, ports: '*', app: node, service: '', profiles: 2, ...more });
  const check = (more) => explainFirewall({ ...base, ...more }, 8080, node);

  const blocked = check({});
  assert.equal(blocked.allowed, false);
  assert.match(blocked.notes.join('\n'), /-LocalPort 8080 -Program 'C:\\Program Files\\nodejs\\node.exe' -Profile Private -RemoteAddress LocalSubnet/);
  assert.equal(check({ on: false }).allowed, true);
  assert.equal(check({ rules: [rule()] }).allowed, true);
  assert.equal(check({ rules: [rule({ ports: '8000-8100' })] }).allowed, true);
  assert.equal(check({ rules: [rule({ ports: '80,443' })] }).allowed, false);
  assert.equal(check({ rules: [rule({ app: 'C:\\other.exe' })] }).allowed, false);
  assert.equal(check({ rules: [rule({ profiles: 4 })] }).allowed, false, 'a public-only rule does not help');
  const both = check({ rules: [rule(), rule({ name: 'Node block', allow: false })] });
  assert.equal(both.allowed, false);
  assert.match(both.notes.join('\n'), /'Node block'.*Disable-NetFirewallRule/);
  assert.match(check({ rules: [rule()], publicNetworks: ['Guest'] }).notes.join('\n'), /"Guest" is set to Public/);
});
