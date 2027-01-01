#!/usr/bin/env node
'use strict';
// Compares a caption file with a reference transcript. Reads .json3, .vtt, .srt and .txt.
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { parseCaptions, selectCues, isTimed, parseTime } = require('./captions');
const { normalize, align, summarize, parseTerms, scoreTerms } = require('./score');

const USAGE = `node compare.js --ref <file> --hyp <file> [options]
  --from, --to <mm:ss>      only this part of the talk
  --exclude <mm:ss-mm:ss>   skip a part, such as singing; repeatable
  --hyp-start <mm:ss>       where the --hyp file's zero falls in the talk (default 0)
  --terms <file>            vocabulary to score separately (default vocabulary.txt)
  --show <n>                also list up to n word differences (prints transcript words)
  --json                    machine-readable totals, without transcript words
An untimed --hyp (.txt) is always used whole, so it must cover exactly the chosen part.`;

const range = (s) => {
  const parts = s.split('-').map(parseTime);
  if (parts.length !== 2 || parts[0] >= parts[1]) throw new Error(`Bad range: ${s}`);
  return parts;
};

function main() {
  const { values: o } = parseArgs({
    options: {
      ref: { type: 'string' }, hyp: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
      'hyp-start': { type: 'string' }, exclude: { type: 'string', multiple: true },
      terms: { type: 'string' }, show: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (o.help || !o.ref || !o.hyp) {
    console.log(USAGE);
    process.exitCode = o.help ? 0 : 2;
    return;
  }
  const sel = {
    from: o.from ? parseTime(o.from) : 0,
    to: o.to ? parseTime(o.to) : Infinity,
    exclude: (o.exclude || []).map(range),
  };
  const partial = sel.from > 0 || sel.to < Infinity || sel.exclude.length > 0;
  const shift = o['hyp-start'] ? parseTime(o['hyp-start']) : 0;
  const load = (f) => parseCaptions(fs.readFileSync(f, 'utf8'));
  const words = (cues) => normalize(cues.map((c) => c.text).join(' '));
  const refCues = load(o.ref);
  const hypCues = load(o.hyp);
  const ref = words(partial ? selectCues(refCues, sel) : refCues);
  const hyp = words(partial && isTimed(hypCues) ? selectCues(hypCues.map((c) => ({ ...c, start: c.start + shift })), sel) : hypCues);
  if (!ref.length) throw new Error('The reference has no words in that range');

  const began = process.hrtime.bigint();
  const ops = align(ref, hyp);
  const alignMs = Number(process.hrtime.bigint() - began) / 1e6;
  const total = summarize(ops);
  const terms = scoreTerms(ops, parseTerms(fs.readFileSync(o.terms || path.join(__dirname, 'vocabulary.txt'), 'utf8')));

  if (o.json) {
    const { spoken, recognized, recall, falseTerms } = terms;
    console.log(JSON.stringify({ ...total, hypWords: hyp.length, alignMs: Math.round(alignMs), terms: { spoken, recognized, recall, falseTerms: falseTerms.length } }, null, 2));
    return;
  }
  const pct = (x) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
  console.log(`Words: ${total.refWords} reference, ${hyp.length} compared (aligned in ${alignMs.toFixed(0)} ms)`);
  console.log(`Word error rate: ${pct(total.wer)}  (${total.substitutions} substituted, ${total.insertions} inserted, ${total.deletions} deleted, of which ${total.stutterDeletions} stutters)`);
  console.log(`Vocabulary terms: ${terms.recognized} of ${terms.spoken} recognized (${pct(terms.recall)}), ${terms.falseTerms.length} false`);
  const show = Number(o.show || 0);
  if (show > 0) {
    for (const x of terms.missed.slice(0, show)) console.log(`  term missed: ${x.ref} -> ${x.hyp}`);
    for (const x of terms.falseTerms.slice(0, show)) console.log(`  term false:  ${x.ref} -> ${x.hyp}`);
    let shown = 0;
    for (let i = 0; i < ops.length && shown < show; i++) {
      if (ops[i].op === '=') continue;
      let end = i;
      while (end + 1 < ops.length && ops[end + 1].op !== '=') end++;
      const part = ops.slice(Math.max(0, i - 2), end + 2);
      const text = (k) => part.map((p) => p[k]).filter((w) => w !== null).join(' ');
      console.log(`  ${text('ref')}  ->  ${text('hyp')}`);
      shown++;
      i = end;
    }
  }
}

try {
  main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
