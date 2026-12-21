(() => {
  'use strict';

  const SILENCE_TIMEOUT_MS = 20000;
  const MAX_PARAGRAPHS = 200;

  const $ = (id) => document.getElementById(id);
  const captionsEl = $('captions');
  const offlineEl = $('offline');
  const statusEl = $('status');
  const statusText = $('status-text');
  const jumpBtn = $('jump');
  const root = document.documentElement;

  const prefs = JSON.parse(localStorage.getItem('captionPrefs') || '{}');
  let fontSize = prefs.fontSize || 28;
  if (prefs.light) root.classList.add('light');
  applyFont();

  function savePrefs() {
    localStorage.setItem('captionPrefs', JSON.stringify({ fontSize, light: root.classList.contains('light') }));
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
    statusText.textContent = text;
  }

  function showOffline(reason) {
    setStatus('off', reason);
    captionsEl.hidden = true;
    jumpBtn.hidden = true;
    offlineEl.hidden = false;
    document.title = 'Live Captions (off)';
  }

  function render(text) {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-MAX_PARAGRAPHS);
    const existing = captionsEl.children;
    for (let i = 0; i < lines.length; i++) {
      if (existing[i]) {
        if (existing[i].textContent !== lines[i]) existing[i].textContent = lines[i];
      } else {
        const p = document.createElement('p');
        p.textContent = lines[i];
        captionsEl.appendChild(p);
      }
    }
    while (captionsEl.children.length > lines.length) captionsEl.lastChild.remove();
    if (followLive) captionsEl.scrollTop = captionsEl.scrollHeight;
  }

  function showLive(text) {
    setStatus('live', 'Live');
    offlineEl.hidden = true;
    captionsEl.hidden = false;
    document.title = 'Live Captions';
    render(text);
  }

  let watchdog;
  function resetWatchdog() {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => showOffline('Connection lost — reconnecting…'), SILENCE_TIMEOUT_MS);
  }

  function connect() {
    const es = new EventSource('events');
    es.onopen = resetWatchdog;
    es.onmessage = (ev) => {
      resetWatchdog();
      const data = JSON.parse(ev.data);
      if (data.live) showLive(data.text);
      else showOffline('Captions off');
    };
    es.addEventListener('ping', resetWatchdog);
    es.onerror = () => {
      showOffline('Can’t reach caption server — retrying…');
      if (es.readyState === EventSource.CLOSED) setTimeout(connect, 3000);
    };
  }

  connect();
})();
