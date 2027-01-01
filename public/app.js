(() => {
  'use strict';

  const SILENCE_TIMEOUT_MS = 12000; // the server sends something at least every 5 s
  const RETRY_MS = 2000;
  const UNREACHABLE_AFTER_MS = 6000; // ride out a quick server restart without hiding captions
  const MAX_PARAGRAPHS = 200;

  const MESSAGES = {
    connecting: {
      status: 'Connecting…',
      title: 'Connecting to captions…',
      body: 'This should only take a moment.',
      hint: '',
    },
    off: {
      status: 'Captions off',
      title: 'Live captioning isn’t on right now',
      body: 'Please check with the <strong>sound table</strong> to start captioning.',
      hint: 'Keep this page open. Captions will appear by themselves as soon as they begin.',
    },
    waiting: {
      status: 'Ready',
      title: 'Captions are on',
      body: 'Waiting for someone to speak.',
      hint: 'Keep this page open. Words will appear here by themselves.',
    },
    unreachable: {
      status: 'Reconnecting…',
      title: 'Can’t connect to captions',
      body: 'Check that your phone is on the <strong>same Wi‑Fi</strong> as the captions. If it is, please let the <strong>sound table</strong> know.',
      hint: 'This page keeps trying by itself. There’s no need to refresh.',
    },
  };

  const $ = (id) => document.getElementById(id);
  const captionsEl = $('captions');
  const messageEl = $('message');
  const statusEl = $('status');
  const jumpBtn = $('jump');
  const root = document.documentElement;

  // Storage can be blocked or hold something unexpected; captions still have to work.
  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem('captionPrefs')) || {}; } catch { /* use defaults */ }
  let fontSize = Number(prefs.fontSize) || 28;
  if (prefs.light) root.classList.add('light');
  applyFont();

  function savePrefs() {
    try {
      localStorage.setItem('captionPrefs', JSON.stringify({ fontSize, light: root.classList.contains('light') }));
    } catch { /* not remembered */ }
  }

  function applyFont() {
    root.style.setProperty('--font-size', `${fontSize}px`);
  }

  $('smaller').onclick = () => { fontSize = Math.max(16, fontSize - 4); applyFont(); savePrefs(); };
  $('larger').onclick = () => { fontSize = Math.min(72, fontSize + 4); applyFont(); savePrefs(); };
  $('theme').onclick = () => { root.classList.toggle('light'); savePrefs(); };

  let followLive = true;
  captionsEl.addEventListener('scroll', () => {
    const atBottom = captionsEl.scrollHeight - captionsEl.scrollTop - captionsEl.clientHeight < 40;
    followLive = atBottom;
    jumpBtn.hidden = atBottom || captionsEl.hidden;
  });
  jumpBtn.onclick = () => {
    followLive = true;
    captionsEl.scrollTop = captionsEl.scrollHeight;
    jumpBtn.hidden = true;
  };

  function setStatus(kind, text) {
    statusEl.className = `status ${kind}`;
    if ($('status-text').textContent !== text) $('status-text').textContent = text;
  }

  function showMessage(name) {
    const message = MESSAGES[name];
    setStatus(name, message.status);
    captionsEl.hidden = true;
    captionsEl.replaceChildren();
    jumpBtn.hidden = true;
    if (messageEl.dataset.state !== name) {
      messageEl.dataset.state = name;
      $('message-title').textContent = message.title;
      $('message-body').innerHTML = message.body;
      $('message-hint').textContent = message.hint;
    }
    messageEl.hidden = false;
    document.title = name === 'off' ? 'Live Captions (off)' : 'Live Captions';
  }

  function render(text) {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-MAX_PARAGRAPHS);
    const existing = captionsEl.children;
    // Old lines drop off the top; remove them rather than rewriting every line below.
    const gone = [...existing].findIndex((p) => p.textContent === lines[0]);
    for (let i = 0; i < gone; i++) existing[0].remove();
    for (let i = 0; i < lines.length; i++) {
      if (existing[i]) {
        if (existing[i].textContent !== lines[i]) existing[i].textContent = lines[i];
      } else {
        const p = document.createElement('p');
        p.textContent = lines[i];
        captionsEl.appendChild(p);
      }
    }
    while (existing.length > lines.length) captionsEl.lastChild.remove();
    if (followLive) captionsEl.scrollTop = captionsEl.scrollHeight;
  }

  function showCaptions(data) {
    if (data.state === 'quiet') setStatus('quiet', 'On, quiet right now');
    else setStatus('live', 'Live');
    messageEl.hidden = true;
    if (captionsEl.hidden) followLive = true;
    captionsEl.hidden = false;
    document.title = 'Live Captions';
    render(data.text);
  }

  // The connection is managed here rather than left to EventSource, which gives
  // up on some errors and can sit on a dead connection after a phone wakes.
  let source;
  let timer;
  let lastHeard = 0;
  let troubleSince = 0;

  function heard() {
    lastHeard = Date.now();
    troubleSince = 0;
    clearTimeout(timer);
    timer = setTimeout(lost, SILENCE_TIMEOUT_MS);
  }

  function lost() {
    source.close();
    clearTimeout(timer);
    troubleSince = troubleSince || Date.now();
    if (!captionsEl.hidden && Date.now() - troubleSince < UNREACHABLE_AFTER_MS) setStatus('unreachable', 'Reconnecting…');
    else showMessage('unreachable');
    // Spread out a room full of phones reconnecting at once.
    timer = setTimeout(connect, RETRY_MS + Math.random() * 1000);
  }

  function connect() {
    if (source) source.close();
    clearTimeout(timer);
    timer = setTimeout(lost, SILENCE_TIMEOUT_MS / 2);
    source = new EventSource('events');
    source.onmessage = (ev) => {
      heard();
      const data = JSON.parse(ev.data);
      if (data.live) showCaptions(data);
      else showMessage(data.state === 'waiting' ? 'waiting' : 'off');
    };
    source.addEventListener('ping', heard);
    source.onerror = lost;
  }

  // Timers stop while a phone sleeps, so check as soon as it is back.
  function wake() {
    if (document.visibilityState === 'visible' && Date.now() - lastHeard > 6000) connect();
  }
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) connect(); });
  window.addEventListener('online', connect);

  showMessage('connecting');
  connect();
})();
