'use strict';
// Reads caption files into [{ start, end, text }] (seconds). start is null for plain text.

function parseTime(s) {
  const parts = String(s).trim().replace(',', '.').split(':').map(Number);
  if (!parts.length || parts.length > 3 || parts.some((n) => !Number.isFinite(n))) throw new Error(`Bad time: ${s}`);
  return parts.reduce((total, n) => total * 60 + n, 0);
}

function formatSrtTime(sec) {
  const ms = Math.round(sec * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

const clean = (s) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

function parseJson3(raw) {
  const cues = [];
  for (const e of JSON.parse(raw).events || []) {
    if (!e.segs || e.aAppend) continue;
    const text = clean(e.segs.map((s) => s.utf8 || '').join(''));
    const start = e.tStartMs / 1000;
    if (text) cues.push({ start, end: start + (e.dDurationMs || 0) / 1000, text });
  }
  return cues;
}

function parseTimed(raw) {
  const rows = raw.replace(/\r/g, '').split('\n');
  // YouTube auto captions scroll: each cue repeats the line above it. They are
  // recognisable by inline word times. Other files keep their repeats, because
  // there a repeated line is something the engine really output.
  const rolling = /<\d{2}:\d{2}:\d{2}\.\d{3}>/.test(raw);
  const timing = /^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})/;
  const cues = [];
  let prev = [];
  for (let i = 0; i < rows.length; i++) {
    const m = timing.exec(rows[i]);
    if (!m) continue;
    let lines = [];
    // A cue ends at an empty row; YouTube uses a single space for a blank line inside one.
    for (i++; i < rows.length && rows[i] !== '' && !timing.test(rows[i]); i++) lines.push(rows[i]);
    if (i < rows.length && timing.test(rows[i])) {
      i--;
      if (/^\d+$/.test(lines[lines.length - 1] || '')) lines.pop();
    }
    lines = lines.map(clean).filter(Boolean);
    let fresh = lines;
    if (rolling) {
      let k = Math.min(prev.length, lines.length);
      while (k > 0 && prev.slice(-k).join('\n') !== lines.slice(0, k).join('\n')) k--;
      fresh = lines.slice(k);
      if (lines.length) prev = lines;
    }
    if (fresh.length) cues.push({ start: parseTime(m[1]), end: parseTime(m[2]), text: fresh.join(' ') });
  }
  return cues;
}

function parseCaptions(input) {
  const raw = input.replace(/^\uFEFF/, '');
  if (/^\s*\{/.test(raw) && raw.includes('"events"')) return parseJson3(raw);
  if (raw.includes('-->')) return parseTimed(raw);
  const text = clean(raw);
  return text ? [{ start: null, end: null, text }] : [];
}

const isTimed = (cues) => cues.every((c) => c.start !== null);

// Keeps cues that start in [from, to) and outside every [a, b) in exclude.
function selectCues(cues, { from = 0, to = Infinity, exclude = [] } = {}) {
  if (!isTimed(cues)) throw new Error('This file has no timestamps, so a time range cannot be applied to it');
  return cues.filter((c) => c.start >= from && c.start < to && !exclude.some(([a, b]) => c.start >= a && c.start < b));
}

const toSrt = (cues) =>
  cues.map((c, i) => `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}\n`).join('\n');

module.exports = { parseCaptions, selectCues, isTimed, parseTime, formatSrtTime, toSrt };
