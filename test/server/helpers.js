'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => Date.now() / 1000;

async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await check();
    if (last) return last;
    await sleep(25);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// `release` stops whatever is using the folder before it is deleted.
function tempDir(t, release = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captions-test-'));
  t.after(async () => {
    await release();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return dir;
}

// A caption folder with a pretend OBS, and servers started on it.
function setup(t, env = {}) {
  const children = new Set();
  const dir = tempDir(t, async () => {
    for (const child of children) await stop(child);
  });
  const file = path.join(dir, 'captions.txt');
  const statusFile = path.join(dir, 'obs-status.json');

  async function stop(child) {
    children.delete(child);
    if (child.exitCode !== null || child.signalCode) return;
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await gone;
  }

  async function start(extra = {}) {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: '0',
        CAPTION_FILE: file,
        POLL_MS: '20',
        PING_MS: '200',
        ...env,
        ...extra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.add(child);
    let output = '';
    child.stdout.on('data', (c) => (output += c));
    child.stderr.on('data', (c) => (output += c));
    const port = await until(() => {
      if (child.exitCode !== null) throw new Error(`Server exited: ${output}`);
      const match = output.match(/localhost:(\d+)/);
      return match && Number(match[1]);
    }, 'the server to start');
    const status = async () => JSON.parse((await request(port, '/status')).body);
    return {
      child,
      port,
      status,
      output: () => output,
      stop: () => stop(child),
      state: (name) => until(async () => { const s = await status(); return s.state === name && s; }, `state "${name}"`),
      text: (text) => until(async () => { const s = await status(); return s.text === text && s; }, `text ${JSON.stringify(text)}`),
    };
  }

  // OBS, as the heartbeat script reports it: refreshed continuously until stopped.
  function obs(fields = {}) {
    const beat = (more) => fs.writeFileSync(statusFile, JSON.stringify({ running: true, updatedAt: now(), ...fields, ...more }));
    beat();
    const timer = setInterval(beat, 100);
    const crash = () => clearInterval(timer);
    t.after(crash);
    return { crash, exit: () => { crash(); beat({ running: false }); } };
  }

  const say = (line) => fs.appendFileSync(file, `${line}\r\n`);
  return { dir, file, statusFile, start, obs, say };
}

// Sends the path exactly as given, so malformed ones reach the server.
function request(port, rawPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body, type: res.headers['content-type'] }));
    });
    req.on('error', reject);
    req.end();
  });
}

// A connected phone: collects every state it is sent.
function phone(t, port) {
  const seen = [];
  let buffer = '';
  const req = http.get({ host: '127.0.0.1', port, path: '/events', agent: false }, (res) => {
    res.setEncoding('utf8');
    res.on('error', () => {});
    res.on('data', (chunk) => {
      buffer += chunk;
      const events = buffer.split('\n\n');
      buffer = events.pop();
      for (const event of events) {
        const data = event.match(/^data: (.*)$/m);
        if (data && !event.includes('event: ping')) seen.push(JSON.parse(data[1]));
      }
    });
  });
  req.on('error', () => {});
  t.after(() => req.destroy());
  return { seen, last: () => seen[seen.length - 1], states: () => seen.map((s) => s.state) };
}

module.exports = { ROOT, now, phone, request, setup, sleep, tempDir, until };
