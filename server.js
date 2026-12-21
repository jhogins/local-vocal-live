#!/usr/bin/env node
'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const CAPTION_FILE = path.resolve(process.env.CAPTION_FILE || path.join(__dirname, 'captions.txt'));
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const STALE_SECONDS = Number(process.env.STALE_SECONDS || 120);
const POLL_MS = Number(process.env.POLL_MS || 400);
const MAX_CHARS = Number(process.env.MAX_CHARS || 4000);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const state = { text: '', mtimeMs: 0, size: -1, exists: false };
const clients = new Set();

function parseSrt(raw) {
  return raw
    .replace(/\r/g, '')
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

function normalize(raw) {
  const isSrt = /\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(raw);
  const text = (isSrt ? parseSrt(raw) : raw.replace(/\r/g, '')).trim();
  return text.length > MAX_CHARS ? text.slice(-MAX_CHARS).replace(/^\S*\s/, '') : text;
}

function isLive() {
  return state.exists && state.text.length > 0 && Date.now() - state.mtimeMs < STALE_SECONDS * 1000;
}

function snapshot() {
  return { live: isLive(), text: isLive() ? state.text : '', updatedAt: state.mtimeMs || null };
}

function broadcast() {
  const payload = `data: ${JSON.stringify(snapshot())}\n\n`;
  for (const res of clients) res.write(payload);
}

function poll() {
  fs.stat(CAPTION_FILE, (err, st) => {
    if (err) {
      if (state.exists) {
        Object.assign(state, { exists: false, text: '', mtimeMs: 0, size: -1 });
        broadcast();
      }
      return;
    }
    if (st.mtimeMs === state.mtimeMs && st.size === state.size && state.exists) return;
    fs.readFile(CAPTION_FILE, 'utf8', (readErr, raw) => {
      if (readErr) return;
      Object.assign(state, { exists: true, mtimeMs: st.mtimeMs, size: st.size, text: normalize(raw) });
      broadcast();
    });
  });
}

let lastLive = false;
function heartbeat() {
  const live = isLive();
  if (live !== lastLive) {
    lastLive = live;
    broadcast();
  }
  for (const res of clients) res.write('event: ping\ndata: {}\n\n');
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (pathname === '/status') {
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({ ...snapshot(), viewers: clients.size }));
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  serveStatic(req, res);
});

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

server.listen(PORT, HOST, () => {
  console.log(`Live captions server running`);
  console.log(`  Caption file: ${CAPTION_FILE}`);
  console.log(`  Goes offline after ${STALE_SECONDS}s without new captions`);
  console.log(`  Local:    http://localhost:${PORT}`);
  for (const ip of lanAddresses()) console.log(`  Audience: http://${ip}:${PORT}`);
  poll();
  setInterval(poll, POLL_MS);
  setInterval(heartbeat, 5000);
});
