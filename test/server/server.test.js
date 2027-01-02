'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { test } = require('node:test');
const { now, phone, request, setup, sleep, until } = require('./helpers');

// ---------------------------------------------------------------- states

test('a connected phone goes off -> waiting -> live -> quiet -> live -> off by itself', async (t) => {
  const c = setup(t, { QUIET_SECONDS: '0.8' });
  fs.writeFileSync(c.statusFile, JSON.stringify({ running: false, updatedAt: now() }));
  const server = await c.start();
  const p = phone(t, server.port);
  await until(() => p.last()?.state === 'off', 'off');
  assert.equal(p.last().live, false);

  const obs = c.obs();
  await until(() => p.last().state === 'waiting', 'waiting');
  assert.equal(p.last().live, false);
  c.say('Good morning.');
  await until(() => p.last().state === 'live', 'live');
  assert.equal(p.last().text, 'Good morning.');
  await until(() => p.last().state === 'quiet', 'quiet');
  assert.equal(p.last().live, true, 'older pages must not go off during a pause');
  assert.equal(p.last().text, 'Good morning.');
  c.say('Let us pray.');
  await until(() => p.last().state === 'live', 'live again');
  assert.equal(p.last().text, 'Good morning.\nLet us pray.');
  obs.exit();
  await until(() => p.last().state === 'off', 'off again');
  assert.equal(p.last().text, '');
  assert.deepEqual(p.states(), ['off', 'waiting', 'live', 'quiet', 'live', 'off']);
});

test('a long silence never turns captions off while OBS is running', async (t) => {
  const c = setup(t, { STALE_SECONDS: '0.3', QUIET_SECONDS: '0.3' });
  c.obs();
  const server = await c.start();
  await server.state('waiting');
  c.say('Amen.');
  await server.state('quiet');
  await sleep(1000);
  assert.equal((await server.status()).state, 'quiet');
});

test('OBS crashing (heartbeat stops) turns captions off', async (t) => {
  const c = setup(t, { HEARTBEAT_SECONDS: '1' });
  const obs = c.obs();
  const server = await c.start();
  await server.state('waiting');
  c.say('Hello.');
  await server.state('live');
  obs.crash();
  assert.equal((await server.status()).state, 'live');
  await server.state('off');
});

test('OBS left open for hours drops the old text', async (t) => {
  const c = setup(t, { IDLE_RESET_SECONDS: '0.6' });
  c.obs();
  const server = await c.start();
  await server.state('waiting');
  c.say('Last words.');
  await server.state('live');
  await server.state('waiting');
  c.say('Next week.');
  await server.text('Next week.');
});

test('with no heartbeat file it goes by the age of the captions, as before', async (t) => {
  const c = setup(t, { STALE_SECONDS: '1' });
  const server = await c.start();
  assert.equal((await server.status()).state, 'off');
  c.say('Hello.');
  const s = await server.text('Hello.');
  assert.equal(s.live, true);
  assert.equal(s.obsRunning, null);
  assert.equal(typeof s.updatedAt, 'number');
  assert.equal(s.viewers, 0);
  await server.state('off');
  c.say('Again.');
  await server.text('Hello.\nAgain.');
  fs.rmSync(c.file);
  await server.state('off');
});

// ---------------------------------------------------------------- old text

test('last week’s text is never shown when OBS starts again', async (t) => {
  const c = setup(t);
  c.say('Last week.');
  const server = await c.start({ STALE_SECONDS: '0' });
  const p = phone(t, server.port);
  let obs = c.obs();
  await server.state('waiting');
  c.say('This week.');
  await server.text('This week.');
  obs.exit();
  await server.state('off');
  obs = c.obs();
  await server.state('waiting');
  c.say('A third time.');
  await server.text('A third time.');
  assert.ok(!p.seen.some((s) => s.text.includes('Last week')));
  assert.ok(!p.last().text.includes('This week'));
});

test('a new startedAt while phones are connected drops the previous session', async (t) => {
  const c = setup(t);
  const first = c.obs({ startedAt: now() - 5, captionStartBytes: 0 });
  const server = await c.start();
  const p = phone(t, server.port);
  await server.state('waiting');
  c.say('First session.');
  await server.state('live');
  first.crash(); // OBS restarted quickly: never reported as stopped
  c.obs({ startedAt: now(), captionStartBytes: fs.statSync(c.file).size });
  await until(() => p.last().state === 'waiting', 'waiting');
  assert.equal(p.last().text, '');
  c.say('Second session.');
  await until(() => p.last().text === 'Second session.', 'only the new text');
  assert.deepEqual(p.states().slice(-3), ['live', 'waiting', 'live']);
});

test('server first started mid-service shows all of this session and nothing older', async (t) => {
  const c = setup(t);
  c.say('Last week.');
  const captionStartBytes = fs.statSync(c.file).size;
  c.obs({ startedAt: now() - 60, captionStartBytes });
  c.say('Welcome.');
  c.say('Please be seated.');
  const server = await c.start();
  assert.equal((await server.status()).text, 'Welcome.\nPlease be seated.');
});

test('server first started mid-service without the extra fields waits for new text', async (t) => {
  const c = setup(t);
  c.say('Last week.');
  c.obs();
  const server = await c.start();
  await server.state('waiting');
  c.say('New.');
  await server.text('New.');
});

test('caption file smaller than captionStartBytes counts from its beginning', async (t) => {
  const c = setup(t);
  c.obs({ startedAt: now() - 60, captionStartBytes: 50000 });
  c.say('After the file was cleared.');
  const server = await c.start();
  await server.text('After the file was cleared.');
});

test('an older, smaller file is not mistaken for this session', async (t) => {
  const c = setup(t);
  c.say('Restored from a backup.');
  fs.utimesSync(c.file, now() - 9999, now() - 9999);
  c.obs({ startedAt: now() - 60, captionStartBytes: 50000 });
  const server = await c.start();
  await server.state('waiting');
});

for (const fields of [{}, { startedAt: 1790000000, captionStartBytes: 12 }]) {
  test(`restarting the server mid-service keeps this session only (${Object.keys(fields).length ? 'with' : 'without'} startedAt)`, async (t) => {
    const c = setup(t);
    c.say('Last week.'); // 12 bytes
    c.obs(fields);
    let server = await c.start();
    await server.state('waiting');
    c.say('Before.');
    await server.text('Before.');
    await server.stop();
    c.say('During.');
    server = await c.start();
    const p = phone(t, server.port);
    await until(() => p.last(), 'first event');
    assert.equal(p.seen[0].text, 'Before.\nDuring.', 'correct from the very first event');
    c.say('After.');
    await server.text('Before.\nDuring.\nAfter.');
  });
}

test('a server restarted after OBS restarted does not resume the old session', async (t) => {
  const c = setup(t, { RESUME_SECONDS: '0.5' });
  const obs = c.obs();
  let server = await c.start();
  await server.state('waiting');
  c.say('Old.');
  await server.text('Old.');
  await server.stop();
  obs.crash();
  await sleep(700);
  c.obs();
  server = await c.start();
  await server.state('waiting');
});

// ---------------------------------------------------------------- robustness

test('a half-written, empty or briefly missing heartbeat does not flicker', async (t) => {
  const c = setup(t, { HEARTBEAT_SECONDS: '2' });
  const obs = c.obs();
  const server = await c.start();
  await server.state('waiting');
  c.say('Steady.');
  await server.state('live');
  const p = phone(t, server.port);
  await until(() => p.last(), 'first event');
  obs.crash();
  for (const bad of ['{"running":tr', '', 'null', '{"running":"yes"}']) {
    fs.writeFileSync(c.statusFile, bad);
    await sleep(120);
  }
  fs.rmSync(c.statusFile);
  await sleep(120);
  assert.deepEqual(p.states(), ['live']);
  fs.writeFileSync(c.statusFile, '{"running":tr');
  await server.state('off'); // but not forever
});

test('overwriting the file with each sentence builds up a transcript', async (t) => {
  const c = setup(t);
  fs.writeFileSync(c.file, 'Last week.');
  c.obs();
  const server = await c.start();
  await server.state('waiting');
  fs.writeFileSync(c.file, 'In the beginning');
  await server.text('In the beginning');
  fs.writeFileSync(c.file, 'In the beginning was the Word.');
  await server.text('In the beginning was the Word.');
  fs.writeFileSync(c.file, '');
  await sleep(150);
  assert.equal((await server.status()).text, 'In the beginning was the Word.', 'clearing keeps what people are reading');
  fs.writeFileSync(c.file, 'He was with God.');
  await server.text('In the beginning was the Word.\nHe was with God.');
  fs.rmSync(c.file);
  await sleep(150);
  assert.equal((await server.status()).live, true);
});

test('a character split between two writes is never shown broken', async (t) => {
  const c = setup(t);
  c.obs();
  const server = await c.start();
  await server.state('waiting');
  const p = phone(t, server.port);
  for (const char of ['é', '“', '🙏']) {
    const bytes = Buffer.from(`Jos${char} `);
    for (let cut = 4; cut < 3 + Buffer.byteLength(char); cut++) {
      fs.appendFileSync(c.file, bytes.subarray(0, cut));
      await sleep(80);
      fs.appendFileSync(c.file, bytes.subarray(cut));
      await sleep(80);
    }
  }
  await until(() => p.last()?.text.includes('🙏'), 'all text');
  assert.ok(!p.seen.some((s) => s.text.includes('\uFFFD')));
});

test('a huge caption file is read from the end only', async (t) => {
  const c = setup(t);
  const line = 'Grace and peace to you — from God our Father.\r\n';
  fs.writeFileSync(c.file, line.repeat(Math.ceil((60 * 1024 * 1024) / Buffer.byteLength(line))));
  c.obs({ startedAt: now(), captionStartBytes: 0 });
  const server = await c.start();
  c.say('The end.');
  const s = await until(async () => { const x = await server.status(); return x.text.endsWith('The end.') && x; }, 'the last line');
  assert.ok(s.text.length <= 4000);
  assert.ok(s.text.startsWith('Grace and peace'), 'starts on a whole line');
  const began = Date.now();
  c.say('Truly the end.');
  await until(async () => (await server.status()).text.endsWith('Truly the end.'), 'the next line');
  assert.ok(Date.now() - began < 1500);
});

test('SRT files lose their numbers and times', async (t) => {
  const c = setup(t);
  c.obs();
  const server = await c.start();
  await server.state('waiting');
  fs.writeFileSync(c.file, '1\r\n00:00:01,000 --> 00:00:02,000\r\nHello there.\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nWelcome.\r\n\r\n');
  await server.text('Hello there.\nWelcome.');
});

test('the caption path being a folder does not stop the server', async (t) => {
  const c = setup(t);
  fs.mkdirSync(c.file);
  c.obs();
  const server = await c.start();
  await sleep(150);
  assert.equal((await server.status()).live, false);
});

test('malformed requests get an error and the server keeps running', async (t) => {
  const c = setup(t);
  const server = await c.start();
  for (const bad of ['/%', '/%E0%A4%A', '//', '//[', '/%00', '/..%5c..%5cserver.js', '/../server.js', '/%2e%2e/package.json', '/con', '/app.js::$DATA', '/public', '/server.js']) {
    const { status } = await request(server.port, bad);
    assert.ok([400, 404].includes(status), `${bad} gave ${status}`);
  }
  const raw = net.connect(server.port, '127.0.0.1');
  raw.on('error', () => {});
  raw.end('NOT HTTP\r\n\r\n');
  const reset = net.connect(server.port, '127.0.0.1', () => {
    reset.write('GET /events HTTP/1.1\r\nHost: x\r\n\r\n');
    setTimeout(() => reset.resetAndDestroy(), 50);
  });
  reset.on('error', () => {});
  assert.equal((await request(server.port, '/status', 'POST')).status, 405);
  await sleep(200);
  const page = await request(server.port, '/');
  assert.equal(page.status, 200);
  assert.match(page.type, /text\/html/);
  assert.equal((await request(server.port, '/app.js?v=1')).status, 200);
  await until(async () => (await server.status()).viewers === 0, 'the dropped phone to be forgotten');
  assert.equal(server.child.exitCode, null);
});

function control(port, { method = 'POST', body = '{"show":false}', headers = {}, path: where = '/live-view' } = {}) {
  return new Promise((resolve, reject) => {
    const type = method === 'POST' ? { 'Content-Type': 'application/json' } : {};
    const req = http.request({ host: '127.0.0.1', port, path: where, method, agent: false, headers: { ...type, ...headers } }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: text }));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? body : undefined);
  });
}

test('the button in OBS passes its request on, only while OBS is there', async (t) => {
  const c = setup(t);
  const server = await c.start();
  const request = path.join(c.dir, 'live-view-request.json');
  const report = (updatedAt) => fs.writeFileSync(path.join(c.dir, 'live-view.json'), JSON.stringify({ show: true, visible: false, updatedAt }));
  const state = async () => JSON.parse((await control(server.port, { method: 'GET' })).body);

  assert.deepEqual(await state(), { connected: false });
  assert.equal((await control(server.port)).status, 409);
  report(now() - 60);
  assert.deepEqual(await state(), { connected: false });
  assert.equal((await control(server.port)).status, 409);
  assert.equal(fs.existsSync(request), false);

  report(now());
  assert.deepEqual(await state(), { connected: true, show: true, visible: false });
  assert.equal((await control(server.port)).status, 202);
  assert.deepEqual(JSON.parse(fs.readFileSync(request, 'utf8')), { show: false });
});

test('other websites and names cannot use the button in OBS', async (t) => {
  const c = setup(t);
  const server = await c.start();
  fs.writeFileSync(path.join(c.dir, 'live-view.json'), JSON.stringify({ show: true, visible: true, updatedAt: now() }));
  const refused = [
    [{ headers: { Origin: 'https://example.com' } }, 403],
    [{ headers: { 'Content-Type': 'text/plain' } }, 403],
    [{ headers: { Host: 'example.com' } }, 403],
    [{ method: 'GET', headers: { Host: 'example.com' } }, 403],
    [{ method: 'GET', path: '/control.html', headers: { Host: '192.168.1.5:8080' } }, 403],
    [{ body: '{"show":"no"}' }, 400],
    [{ body: 'null' }, 400],
    [{ body: 'x'.repeat(2000) }, 413],
  ];
  for (const [options, status] of refused) assert.equal((await control(server.port, options)).status, status, JSON.stringify(options).slice(0, 80));
  assert.equal(fs.existsSync(path.join(c.dir, 'live-view-request.json')), false);
  assert.equal((await control(server.port, { headers: { Origin: `http://127.0.0.1:${server.port}` } })).status, 202);
  assert.equal((await control(server.port, { method: 'GET', path: '/control.html' })).status, 200);
});

test('a port that is taken gives a clear message', async (t) => {
  const c = setup(t);
  const other = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => other.once('listening', resolve));
  t.after(() => other.close());
  await assert.rejects(c.start({ PORT: String(other.address().port) }), /already being used by another program/);
});

test('nonsense settings fall back to the defaults', async (t) => {
  const c = setup(t);
  const server = await c.start({ STALE_SECONDS: 'soon', MAX_CHARS: '-5' });
  c.say('Hello.');
  await server.text('Hello.');
});
