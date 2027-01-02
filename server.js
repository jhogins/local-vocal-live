#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

// A bad value in the environment must not stop an unattended server.
function num(name, fallback) {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function defaultCaptionFile() {
  const shared = path.join(os.homedir(), 'live-captions', 'captions.txt');
  const local = path.join(__dirname, 'captions.txt');
  return !fs.existsSync(shared) && fs.existsSync(local) ? local : shared;
}

const CAPTION_FILE = path.resolve(process.env.CAPTION_FILE || defaultCaptionFile());
const STATUS_FILE = path.join(path.dirname(CAPTION_FILE), 'obs-status.json');
const SESSION_FILE = path.join(path.dirname(CAPTION_FILE), '.caption-session.json');
// Shared with obs/live-view-captions.lua: what it reports, and what the dock asks of it.
const LIVE_VIEW_FILE = path.join(path.dirname(CAPTION_FILE), 'live-view.json');
const LIVE_VIEW_REQUEST_FILE = path.join(path.dirname(CAPTION_FILE), 'live-view-request.json');
const PORT = num('PORT', 8080);
const HOST = process.env.HOST || '0.0.0.0';
const STALE_SECONDS = num('STALE_SECONDS', 120); // only used when OBS writes no heartbeat
const HEARTBEAT_SECONDS = num('HEARTBEAT_SECONDS', 10); // an older heartbeat means OBS is not running
const QUIET_SECONDS = num('QUIET_SECONDS', 30); // after this, tell viewers it is just a pause
const IDLE_RESET_SECONDS = num('IDLE_RESET_SECONDS', 3600); // OBS left open: drop the old text
const RESUME_SECONDS = num('RESUME_SECONDS', 30); // a heartbeat gap this short is the same session
const POLL_MS = num('POLL_MS', 400);
const PING_MS = num('PING_MS', 5000);
const MAX_CHARS = num('MAX_CHARS', 4000);
const TAIL_BYTES = Math.max(65536, MAX_CHARS * 8); // never read more than this of a huge file
const MAX_CLIENT_BACKLOG = 512 * 1024;
const PUBLIC_DIR = path.join(__dirname, 'public');
const EXIT_PORT_UNAVAILABLE = 3;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const clients = new Set();

// ---------------------------------------------------------------- text

function parseSrt(raw) {
  return raw
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split('\n')
        .filter((line) => line.trim() && !/^\d+$/.test(line.trim()) && !line.includes('-->'))
        .join(' ')
        .trim()
    )
    .filter(Boolean)
    .join('\n');
}

function clean(raw) {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r/g, '');
  const isSrt = /\.srt$/i.test(CAPTION_FILE) || /\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(text);
  return (isSrt ? parseSrt(text) : text).trim();
}

// Keep the newest text, starting on a whole line (or at least a whole word).
function limit(text) {
  if (text.length <= MAX_CHARS) return text;
  const tail = text.slice(-MAX_CHARS).replace(/^[\uDC00-\uDFFF]/, '');
  return tail.includes('\n') ? tail.slice(tail.indexOf('\n') + 1) : tail.replace(/^\S*\s/, '');
}

// Decode UTF-8 that may begin or end in the middle of a character.
function decode(buf) {
  let start = 0;
  while (start < 3 && start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  let end = buf.length;
  for (let back = 1; back <= 3 && back <= buf.length - start; back++) {
    const byte = buf[buf.length - back];
    if ((byte & 0xc0) === 0x80) continue;
    const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    if (need > back) end = buf.length - back;
    break;
  }
  return buf.toString('utf8', start, end);
}

// ---------------------------------------------------------------- caption file

const EMPTY_MARK = { size: 0, print: '' };

// What we know about the caption text being shown. `start` marks where this
// session's text begins in the file, so an earlier service is never shown
// (null = not worked out yet). `seen` marks how far we have read, which tells
// appending (LocalVocal's default) from overwriting.
function newFeed(start) {
  return { start, seen: start, history: '', current: '', textMs: 0 };
}

let feed = newFeed(EMPTY_MARK);
let lastStat = null;
let goneSince = 0;

async function readRange(fh, from, to) {
  const buf = Buffer.alloc(Math.max(0, to - from));
  let done = 0;
  while (done < buf.length) {
    const { bytesRead } = await fh.read(buf, done, buf.length - done, from + done);
    if (!bytesRead) break; // truncated while we were reading
    done += bytesRead;
  }
  return buf.subarray(0, done);
}

// A position in the file plus a fingerprint of the bytes just before it.
async function markAt(fh, size) {
  if (!size) return EMPTY_MARK;
  const bytes = await readRange(fh, Math.max(0, size - 1024), size);
  return { size, print: crypto.createHash('sha1').update(bytes).digest('hex') };
}

async function readText(fh, from, to) {
  const first = Math.max(from, to - TAIL_BYTES);
  const text = decode(await readRange(fh, first, to));
  return clean(first > from && text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : text);
}

// The file is missing or empty. It may be about to be rewritten, and during a
// session viewers should keep what they are reading.
function captionsGone(session) {
  goneSince = goneSince || Date.now();
  if (!feed.start || (!session && Date.now() - goneSince > 2000)) feed = newFeed(EMPTY_MARK);
}

async function readCaptions(session) {
  let fh;
  try {
    const st = await fs.promises.stat(CAPTION_FILE);
    if (st.size === 0) {
      lastStat = null;
      return captionsGone(session);
    }
    goneSince = 0;
    if (lastStat && feed.start && st.mtimeMs === lastStat.mtimeMs && st.size === lastStat.size) return;
    fh = await fs.promises.open(CAPTION_FILE, 'r');
    const { size, mtimeMs } = await fh.stat();

    if (!feed.start) {
      // New session: skip what was already there. OBS may tell us how much that was.
      const { startBytes } = session;
      const known = startBytes !== undefined && (size >= startBytes || mtimeMs >= session.beganMs);
      feed = newFeed(await markAt(fh, known ? (size >= startBytes ? startBytes : 0) : size));
    }

    const mark = await markAt(fh, size);
    const appended = size >= feed.seen.size && (await markAt(fh, feed.seen.size)).print === feed.seen.print;
    if (!appended && session && mtimeMs < session.beganMs - 2000) {
      feed = newFeed(mark); // an old file was put back in place
    } else {
      const old = feed.current;
      if (!appended) feed.start = EMPTY_MARK;
      feed.current = await readText(fh, feed.start.size, size);
      // If the file is overwritten with each sentence, build the transcript here.
      if (!appended && session && old && !feed.current.startsWith(old)) {
        feed.history = limit(`${feed.history}\n${old}`.trim());
      }
      feed.seen = mark;
      if (feed.current) feed.textMs = mtimeMs;
    }
    lastStat = { size, mtimeMs };
  } catch (err) {
    // Any other error (such as a briefly locked file) just means trying again.
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      lastStat = null;
      // If OBS saw earlier text in the file, wait for the file to come back.
      if (feed.start || !session || !session.startBytes) captionsGone(session);
    }
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- OBS heartbeat

let beat = null; // last heartbeat that could be read
let beatFile = false; // whether a heartbeat file exists
let session = null; // { active, clean, beganMs, startedAt, startBytes, lastBeat }
let endedMs = 0;

const isFresh = (b) => Math.abs(Date.now() / 1000 - b.updatedAt) <= HEARTBEAT_SECONDS;

async function readHeartbeat() {
  try {
    const data = JSON.parse((await fs.promises.readFile(STATUS_FILE, 'utf8')).replace(/^\uFEFF/, ''));
    beatFile = true;
    if (data && typeof data.running === 'boolean' && Number.isFinite(data.updatedAt)) beat = data;
  } catch (err) {
    // Half written, locked or being replaced: trust the last good one until it ages out.
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') beatFile = true;
    else if (!beat || !beat.running || !isFresh(beat)) {
      beatFile = false;
      beat = null;
    }
  }
}

// Optional heartbeat fields: `startedAt` (epoch seconds OBS started) and
// `captionStartBytes` (size of the caption file at that moment). With them the
// session is known exactly; without them it is inferred.
function sameSession() {
  if (!session) return false;
  if (beat.startedAt !== undefined && session.startedAt !== undefined) return beat.startedAt === session.startedAt;
  return session.active || (!session.clean && beat.updatedAt - session.lastBeat <= RESUME_SECONDS);
}

function updateSession() {
  if (beat && beat.running && isFresh(beat)) {
    if (!sameSession()) {
      const { startedAt, captionStartBytes } = beat;
      session = {
        beganMs: Number.isFinite(startedAt) ? startedAt * 1000 : Date.now(),
        startedAt,
        startBytes: Number.isInteger(captionStartBytes) && captionStartBytes >= 0 ? captionStartBytes : undefined,
      };
      feed = newFeed(null);
    }
    session.active = true;
    session.lastBeat = beat.updatedAt;
  } else if (session && session.active) {
    session.active = false;
    session.clean = Boolean(beat && !beat.running);
    endedMs = Date.now();
  }
}

// Remember where this session's text starts, so restarting the server in the
// middle of a service neither loses the text nor shows an older service.
let savedStart = null;
let savedMs = 0;
async function saveSession() {
  if (!feed.start || (feed.start === savedStart && Date.now() - savedMs < 5000)) return;
  savedStart = feed.start;
  savedMs = Date.now();
  try {
    await fs.promises.writeFile(`${SESSION_FILE}.tmp`, JSON.stringify({ ...session, start: feed.start }));
    await fs.promises.rename(`${SESSION_FILE}.tmp`, SESSION_FILE);
  } catch {
    // Only a convenience; captions work without it.
  }
}

function loadSession() {
  try {
    const { start, ...saved } = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    if (!Number.isFinite(saved.lastBeat) || !Number.isFinite(saved.beganMs)) return;
    if (!start || !Number.isInteger(start.size) || start.size < 0 || typeof start.print !== 'string') return;
    session = { ...saved, active: false, clean: false };
    feed = newFeed(start);
  } catch {
    // No saved session.
  }
}

// ---------------------------------------------------------------- state

// off:     OBS is not running (or, without a heartbeat, nothing recent)
// waiting: OBS is running, nothing said yet
// live:    words arriving
// quiet:   still running, but nobody has spoken for a while
function snapshot() {
  const text = limit([feed.history, feed.current].filter(Boolean).join('\n'));
  const age = (Date.now() - feed.textMs) / 1000;
  let state = 'off';
  if (beatFile) {
    if (session && session.active) state = !text ? 'waiting' : age < QUIET_SECONDS ? 'live' : 'quiet';
  } else if (text && age < STALE_SECONDS && feed.textMs > endedMs) {
    state = age < QUIET_SECONDS ? 'live' : 'quiet';
  }
  const live = state === 'live' || state === 'quiet';
  return {
    live,
    text: live ? text : '',
    updatedAt: feed.textMs || null,
    state,
    obsRunning: beatFile ? Boolean(session && session.active) : null,
  };
}

function send(res, chunk) {
  // A phone that went to sleep stops reading; don't let its backlog grow forever.
  if (res.writableLength > MAX_CLIENT_BACKLOG) res.destroy();
  else res.write(chunk);
}

let current = snapshot();
function publish() {
  const next = snapshot();
  const changed = next.state !== current.state || next.text !== current.text;
  if (next.state !== current.state) console.log(`Captions: ${current.state} -> ${next.state}`);
  current = next;
  if (changed) for (const res of clients) send(res, `data: ${JSON.stringify(next)}\n\n`);
}

async function poll() {
  await readHeartbeat();
  updateSession();
  if (!beatFile) {
    if (session) {
      session = null; // the heartbeat file was removed: back to judging by file age
      feed = newFeed(EMPTY_MARK);
      lastStat = null;
    }
    await readCaptions(null);
  } else if (session && session.active) {
    await readCaptions(session);
    if (feed.textMs && Date.now() - feed.textMs > IDLE_RESET_SECONDS * 1000) feed = newFeed(feed.seen);
    await saveSession();
  }
  publish();
}

// ---------------------------------------------------------------- web server

// Only files that really are in public/ can be requested.
function listPublic(dir = PUBLIC_DIR, prefix = '/') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listPublic(path.join(dir, entry.name), `${prefix}${entry.name}/`)
      : [[prefix + entry.name, path.join(dir, entry.name)]]
  );
}
const publicFiles = new Map(listPublic());

function reply(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);
}

// The on/off button docked in OBS. Phones on the network must not reach it, nor may
// another website open on this computer: so only this computer, by a local name
// (which stops a foreign name pointed here), and only JSON from our own page.
function isLocal(req) {
  const from = req.socket.remoteAddress;
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(from) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
}

async function readLiveView() {
  try {
    const { show, visible, updatedAt } = JSON.parse(await fs.promises.readFile(LIVE_VIEW_FILE, 'utf8'));
    if (typeof show === 'boolean' && isFresh({ updatedAt })) return { connected: true, show, visible: Boolean(visible) };
  } catch {
    // Not written yet, or being replaced.
  }
  return { connected: false };
}

async function liveView(req, res) {
  if (req.method !== 'POST') {
    const state = JSON.stringify(await readLiveView());
    return res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' }).end(state);
  }
  const { origin } = req.headers;
  if ((origin && origin !== `http://${req.headers.host}`) || !/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    return reply(res, 403, 'Not allowed');
  }
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1000) return reply(res, 413, 'Too long');
  }
  let show;
  try {
    ({ show } = JSON.parse(body));
  } catch {
    // Answered below.
  }
  if (typeof show !== 'boolean') return reply(res, 400, 'Bad request');
  if (!(await readLiveView()).connected) return reply(res, 409, 'OBS is not connected');
  await fs.promises.writeFile(`${LIVE_VIEW_REQUEST_FILE}.tmp`, JSON.stringify({ show }));
  await fs.promises.rename(`${LIVE_VIEW_REQUEST_FILE}.tmp`, LIVE_VIEW_REQUEST_FILE);
  reply(res, 202, 'Asked OBS');
}

function handle(req, res) {
  res.on('error', () => {});
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    return reply(res, 400, 'Bad request');
  }
  if (pathname === '/live-view' || pathname === '/control.html') {
    if (!isLocal(req)) return reply(res, 403, 'Only available on the captioning computer');
    if (pathname === '/live-view' && ['GET', 'POST'].includes(req.method)) {
      return liveView(req, res).catch(() => (res.headersSent ? res.destroy() : reply(res, 500, 'Could not reach OBS')));
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, 'Method not allowed');

  if (pathname === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (req.method === 'HEAD') return res.end();
    res.write(`retry: 3000\n\ndata: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    res.on('close', () => clients.delete(res));
    return;
  }
  if (pathname === '/status') {
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify({ ...snapshot(), viewers: clients.size }));
  }

  const file = publicFiles.get(pathname === '/' ? '/index.html' : pathname);
  if (!file) return reply(res, 404, 'Not found');
  fs.readFile(file, (err, data) => {
    if (err) return reply(res, 404, 'Not found');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'))
    .map((i) => i.address);
}

// When service/supervisor.js runs us, report to it and never outlive it.
function tellSupervisor(message) {
  if (process.connected) process.send(message, () => {});
}

const server = http.createServer(handle);

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already being used by another program, so captions can't be served there. Close that program, or choose another port with the PORT setting.`);
  } else if (err.code === 'EACCES') {
    console.error(`This computer doesn't allow port ${PORT} to be used. Choose another with the PORT setting.`);
  } else {
    console.error(err);
    process.exit(1);
  }
  process.exit(EXIT_PORT_UNAVAILABLE);
});

// Find this session's text before answering anyone, so a phone reconnecting
// after a restart goes straight back to its captions.
loadSession();
const pollSafely = () => poll().catch((err) => console.error('Could not update captions:', err.message));
pollSafely().then(() => {
  const loop = () => pollSafely().then(() => setTimeout(loop, POLL_MS));
  server.listen(PORT, HOST, () => {
    const { port } = server.address();
    console.log(`Live captions server running`);
    console.log(`  Caption file: ${CAPTION_FILE}`);
    console.log(`  OBS status:   ${STATUS_FILE} (if absent, offline after ${STALE_SECONDS}s without new captions)`);
    console.log(`  Local:    http://localhost:${port}`);
    const everywhere = HOST === '0.0.0.0' || HOST === '::';
    const reachable = lanAddresses().filter((ip) => everywhere || ip === HOST);
    for (const ip of reachable) console.log(`  Audience: http://${ip}:${port}`);
    if (!reachable.length) console.log('  Phones cannot connect: no network address is available with the current HOST setting.');
    tellSupervisor({ type: 'listening', port });
    if (process.send) {
      process.on('disconnect', () => process.exit(0));
      setInterval(() => tellSupervisor({ type: 'alive' }), 5000);
    }
    loop();
    setInterval(() => {
      for (const res of clients) send(res, 'event: ping\ndata: {}\n\n');
    }, PING_MS);
  });
});
