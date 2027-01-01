'use strict';

// Keeps the caption server running: starts it, restarts it if it crashes or
// hangs, and writes its output to a log that never grows past two small files.
// It also answers "status" and "stop" on a local pipe, which doubles as the
// lock that stops a second copy from running.

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const EXIT_PORT_UNAVAILABLE = 3; // same value as in server.js
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30000;
const HANG_TICKS = 4;

function pipePath(appDir) {
  if (process.platform !== 'win32') return path.join(appDir, 'supervisor.sock');
  const id = crypto.createHash('sha1').update(path.resolve(appDir).toLowerCase()).digest('hex').slice(0, 16);
  return `\\\\.\\pipe\\live-captions-${id}`;
}

// Ask a running supervisor something. Resolves to null if none is running.
function ask(appDir, command) {
  return new Promise((resolve) => {
    const socket = net.connect(pipePath(appDir));
    let answer = '';
    socket.setTimeout(3000, () => socket.destroy());
    socket.on('connect', () => socket.write(`${command}\n`));
    socket.on('data', (chunk) => (answer += chunk));
    socket.on('error', () => {});
    socket.on('close', () => {
      try { resolve(JSON.parse(answer)); } catch { resolve(null); }
    });
  });
}

class RotatingLog {
  constructor(file, maxBytes) {
    this.file = file;
    this.maxBytes = maxBytes;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { /* write() copes */ }
    try { this.size = fs.statSync(file).size; } catch { this.size = 0; }
  }

  write(text) {
    const lines = text.replace(/\s+$/, '').slice(0, 65536).split(/\r?\n/);
    const stamp = new Date().toISOString();
    const entry = lines.map((line) => `${stamp} ${line}\n`).join('');
    try {
      if (this.size + Buffer.byteLength(entry) > this.maxBytes) {
        fs.rmSync(`${this.file}.1`, { force: true });
        if (fs.existsSync(this.file)) fs.renameSync(this.file, `${this.file}.1`);
        this.size = 0;
      }
      fs.appendFileSync(this.file, entry);
      this.size += Buffer.byteLength(entry);
    } catch {
      // A full disk or a locked log must not stop captions.
    }
  }
}

function readConfig(appDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(appDir, 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}

function supervise(appDir, options = {}) {
  const config = readConfig(appDir);
  const dataDir = path.dirname(appDir);
  const logFile = path.join(dataDir, 'logs', 'server.log');
  const log = new RotatingLog(logFile, options.maxLogBytes || 1024 * 1024);
  const startedAt = Date.now();

  let child = null;
  let port = null;
  let restarts = 0;
  let retryMs = FIRST_RETRY_MS;
  let retryTimer = null;
  let problem = null;
  let stopping = false;
  let missed = 0;

  function start() {
    const began = Date.now();
    let lastError = '';
    let ended = false;
    missed = 0;
    child = spawn(process.execPath, [path.join(appDir, 'server.js')], {
      cwd: appDir,
      env: {
        ...process.env,
        ...config.env,
        PORT: String(config.port ?? 8080),
        CAPTION_FILE: config.captionFile || path.join(dataDir, 'captions.txt'),
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    child.stdout.on('data', (chunk) => log.write(String(chunk)));
    child.stderr.on('data', (chunk) => {
      lastError = String(chunk).trim().split('\n')[0];
      log.write(String(chunk));
    });
    child.on('message', (message) => {
      missed = 0;
      if (message.type === 'listening') {
        port = message.port;
        problem = null;
      }
    });
    const onEnd = (code, signal, err) => {
      if (ended) return;
      ended = true;
      child = null;
      port = null;
      if (stopping) return;
      if (Date.now() - began > 60000) retryMs = FIRST_RETRY_MS;
      if (code === EXIT_PORT_UNAVAILABLE) {
        problem = lastError || `Port ${config.port} is not available.`;
        retryMs = MAX_RETRY_MS; // someone has to close the other program
      } else {
        problem = `The server stopped (${err ? err.message : signal || `code ${code}`}) and is being restarted.`;
      }
      restarts++;
      log.write(`[supervisor] ${problem} Trying again in ${retryMs / 1000}s.`);
      retryTimer = setTimeout(start, retryMs);
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    };
    child.on('error', (err) => onEnd(null, null, err));
    // "close" comes after the last output, so the reason is known by then.
    child.on('close', (code, signal) => onEnd(code, signal));
  }

  // Counting ticks, not elapsed time, so waking from sleep isn't taken for a hang.
  const hangTimer = setInterval(() => {
    if (!child || ++missed < HANG_TICKS) return;
    log.write('[supervisor] The server stopped responding; restarting it.');
    child.kill('SIGKILL');
  }, options.tickMs || 10000);

  const status = () => ({
    supervisorPid: process.pid,
    serverPid: child ? child.pid : null,
    port,
    restarts,
    problem,
    startedAt,
    logFile,
  });

  function stop() {
    if (stopping) return;
    stopping = true;
    log.write('[supervisor] Stopped on request.');
    clearInterval(hangTimer);
    clearTimeout(retryTimer);
    const finish = () => process.exit(0);
    setTimeout(finish, 5000);
    if (!child) return setTimeout(finish, 100);
    child.on('exit', () => setTimeout(finish, 100));
    child.kill();
  }

  const control = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.setTimeout(5000, () => socket.destroy());
    socket.once('data', (data) => {
      socket.end(JSON.stringify(status()));
      if (String(data).trim() === 'stop') stop();
    });
  });

  let clearedStaleSocket = false;
  control.on('error', async (err) => {
    if (err.code === 'EADDRINUSE' && (await ask(appDir, 'status'))) {
      console.log('The caption server is already running.');
      process.exit(0);
    }
    if (process.platform !== 'win32' && !clearedStaleSocket) {
      clearedStaleSocket = true; // left behind by a crash; nobody answers on it
      fs.rmSync(pipePath(appDir), { force: true });
      control.listen(pipePath(appDir));
      return;
    }
    log.write(`[supervisor] Could not start: ${err.message}`);
    process.exit(1);
  });
  control.on('listening', () => {
    log.write(`[supervisor] Started (Node ${process.version}).`);
    start();
  });
  control.listen(pipePath(appDir));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { ask, readConfig, RotatingLog, supervise };

if (require.main === module) supervise(path.dirname(__dirname));
