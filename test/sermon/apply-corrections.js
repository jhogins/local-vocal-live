#!/usr/bin/env node
'use strict';
// node apply-corrections.js <captions> <corrections.json> <out.srt>
// corrections.json: [{ at: "mm:ss", heard, corrected, reason, confidence, apply }]
// Only entries with apply: true change the text. The rest are for a person to check.
const fs = require('fs');
const { parseCaptions, parseTime, toSrt } = require('./captions');

const NEAR_SECONDS = 6;

function applyCorrections(cues, corrections) {
  const words = cues.flatMap((c, cue) => c.text.split(' ').map((text) => ({ text, cue, start: c.start })));
  const applied = [];
  for (const c of corrections) {
    const find = c.heard.split(/\s+/);
    const at = parseTime(c.at);
    const hits = [];
    for (let i = 0; i + find.length <= words.length; i++) {
      if (Math.abs(words[i].start - at) <= NEAR_SECONDS && find.every((w, k) => words[i + k].text === w)) hits.push(i);
    }
    if (hits.length !== 1) throw new Error(`Correction at ${c.at}: expected "${c.heard}" once nearby, found ${hits.length}`);
    if (c.apply) applied.push({ i: hits[0], length: find.length, corrected: c.corrected });
  }
  applied.sort((x, y) => y.i - x.i);
  applied.forEach((e, k) => {
    if (k && e.i + e.length > applied[k - 1].i) throw new Error(`Corrections overlap near "${e.corrected}"`);
    const { cue, start } = words[e.i];
    words.splice(e.i, e.length, ...e.corrected.split(/\s+/).filter(Boolean).map((text) => ({ text, cue, start })));
  });
  return cues
    .map((c, cue) => ({ ...c, text: words.filter((w) => w.cue === cue).map((w) => w.text).join(' ') }))
    .filter((c) => c.text);
}

module.exports = { applyCorrections };

if (require.main === module) {
  const [src, list, out] = process.argv.slice(2);
  if (!out) {
    console.error('Usage: node apply-corrections.js <captions> <corrections.json> <out.srt>');
    process.exit(2);
  }
  const corrections = JSON.parse(fs.readFileSync(list, 'utf8'));
  fs.writeFileSync(out, toSrt(applyCorrections(parseCaptions(fs.readFileSync(src, 'utf8')), corrections)));
  const done = corrections.filter((c) => c.apply).length;
  console.log(`${done} corrections applied, ${corrections.length - done} left for a person to check`);
}
