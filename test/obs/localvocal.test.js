'use strict';

// Nothing here downloads or installs the real LocalVocal, or asks for an administrator.

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { tempDir } = require('../server/helpers');
const lv = require('../../obs/localvocal');

const TURBO = 'Whisper Large v3 Turbo (1.62Gb)';
const SMALL = 'Whisper Small English (465Mb)';
const BASE = 'Whisper Base English (141Mb)';
const gtx960 = (free) => [{ name: 'NVIDIA GeForce GTX 960', total: 2048, free }];
const DEVICE = 'Vulkan0 (NVIDIA GeForce GTX 960)';

async function serve(t, handler) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return `http://127.0.0.1:${server.address().port}/`;
}

const content = Buffer.alloc(300000, 'captions');
const build = (url, more) => ({
  file: 'installer.exe', url, size: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex'), ...more,
});

// Stands in for the installer: puts the plugin where the real one does.
function fakeRun(file, obsDir) {
  assert.deepEqual(fs.readFileSync(file), content);
  const dir = path.join(obsDir, 'obs-plugins', '64bit');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'obs-localvocal.dll'), '');
  fakeRun.file = file;
}

test('downloads, checks and installs, then removes the download', async (t) => {
  const url = await serve(t, (req, res) => res.end(content));
  const obsDir = tempDir(t);
  const programData = path.join(obsDir, 'none');
  assert.equal(lv.isInstalled(obsDir, programData), false);
  await lv.install(obsDir, build(url), { run: fakeRun, programData });
  assert.equal(lv.isInstalled(obsDir, programData), true);
  assert.equal(fs.existsSync(path.dirname(fakeRun.file)), false);
});

test('never runs a file that is wrong, cut short, missing or stalled', async (t) => {
  const obsDir = tempDir(t);
  const run = () => assert.fail('the installer was run');
  const good = await serve(t, (req, res) => res.end(content));
  const missing = await serve(t, (req, res) => { res.statusCode = 404; res.end(); });
  const stalled = await serve(t, (req, res) => res.write(content.subarray(0, 10)));
  await assert.rejects(lv.install(obsDir, build(good, { sha256: '0'.repeat(64) }), { run }), /checksum/);
  await assert.rejects(lv.install(obsDir, build(good, { size: content.length + 1 }), { run }), /cut short/);
  await assert.rejects(lv.install(obsDir, build(good, { size: 100 }), { run }), /larger/);
  await assert.rejects(lv.install(obsDir, build(missing), { run }), /404/);
  await assert.rejects(lv.install(obsDir, build(stalled), { run, stalledMs: 200 }), /stopped responding/);
  await assert.rejects(lv.install(obsDir, build(good), { run, stillClosed: () => false }), /opened/);
});

test('tries again when the connection fails', async (t) => {
  let tries = 0;
  const url = await serve(t, (req, res) => (++tries < 3 ? req.socket.destroy() : res.end(content)));
  const file = path.join(tempDir(t), 'download');
  await lv.download(build(url), file);
  assert.equal(tries, 3);
  assert.deepEqual(fs.readFileSync(file), content);
});

test('an installer that leaves no plugin behind is a failure', async (t) => {
  const url = await serve(t, (req, res) => res.end(content));
  const obsDir = tempDir(t);
  await assert.rejects(lv.install(obsDir, build(url), { run: () => {}, programData: obsDir }), /not in the OBS folder/);
});

test('starts the installer with the OBS folder intact and reports its exit code', { skip: process.platform !== 'win32' }, (t) => {
  const dir = tempDir(t);
  const script = path.join(dir, 'echo.js');
  const out = path.join(dir, 'args.json');
  fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2))); process.exit(process.argv[2] === 'bad' ? 5 : 0);`);
  const obsDir = "C:\\Program Files\\Sam's $(obs) & studio";
  lv.runInstaller(process.execPath, obsDir, { elevate: false, before: [`"${script}"`, 'ok'] });
  assert.deepEqual(JSON.parse(fs.readFileSync(out)), ['ok', '/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${obsDir}`]);
  assert.throws(() => lv.runInstaller(process.execPath, obsDir, { elevate: false, before: [`"${script}"`, 'bad'] }), /code 5/);
  assert.throws(() => lv.runInstaller(path.join(dir, 'missing.exe'), obsDir, { elevate: false }), /did not start/);
});

test('finds a portable OBS from its settings folder', { skip: process.platform !== 'win32' }, (t) => {
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, 'bin', '64bit'), { recursive: true });
  fs.writeFileSync(path.join(root, 'bin', '64bit', 'obs64.exe'), '');
  assert.equal(lv.findObs(path.join(root, 'config', 'obs-studio')), root);
  assert.equal(lv.findObs(os.tmpdir(), root), root);
  assert.equal(lv.findObs(os.tmpdir(), path.join(root, 'bin')), null);
});

test('picks the build by graphics card', () => {
  assert.match(lv.buildFor(gtx960(1900)).url, /0\.6\.2-windows-x64-nvidia-Installer\.exe$/);
  assert.match(lv.buildFor([]).url, /generic-Installer\.exe$/);
});

test('reads nvidia-smi output', () => {
  assert.deepEqual(lv.parseCards('NVIDIA GeForce GTX 960, 2048, 1097\r\n'), gtx960(1097));
  assert.deepEqual(lv.parseCards('NVIDIA-SMI has failed\n'), []);
});

test('refuses a model larger than the card, and suggests one that fits', () => {
  const turbo = lv.checkMemory(TURBO, DEVICE, gtx960(1900));
  assert.equal(turbo.fatal, true);
  assert.match(turbo.message, /about 2\.3 GB.*has 2\.0 GB.*--model small/);
  assert.match(lv.checkMemory(TURBO, DEVICE, gtx960(1500)).message, /--model base/);
  assert.match(lv.checkMemory(TURBO, DEVICE, gtx960(1000)).message, /--model base is the lightest/);
  assert.match(lv.checkMemory(BASE, DEVICE, gtx960(1000)).message, /now.*Close other programs/);
});

test('warns when free memory is tight, and is quiet when the model fits', () => {
  const small = lv.checkMemory(SMALL, DEVICE, gtx960(1500));
  assert.equal(small.fatal, false);
  assert.match(small.message, /--model base/);
  assert.equal(lv.checkMemory(SMALL, DEVICE, gtx960(1900)), null);
  assert.equal(lv.checkMemory(BASE, DEVICE, gtx960(1500)), null);
});

test('on the CPU only warns about models that can never fit the card', () => {
  assert.equal(lv.checkMemory(TURBO, null, gtx960(1900)).fatal, false);
  assert.equal(lv.checkMemory(SMALL, null, gtx960(100)), null);
});

test('does not guess about unknown models, other cards or no card', () => {
  assert.equal(lv.checkMemory('Whisper Medium English (1.5Gb)', DEVICE, gtx960(100)), null);
  assert.equal(lv.checkMemory(TURBO, 'Vulkan1 (Intel(R) HD Graphics 4600)', gtx960(100)), null);
  assert.equal(lv.checkMemory(TURBO, DEVICE, []), null);
});
