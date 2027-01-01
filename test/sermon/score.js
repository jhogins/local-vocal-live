'use strict';

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = '. . twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const ORDINALS = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };

function numberWords(n) {
  if (n < 20) return [ONES[n]];
  if (n < 100) return [TENS[Math.floor(n / 10)], ...(n % 10 ? [ONES[n % 10]] : [])];
  for (const [size, name] of [[1e9, 'billion'], [1e6, 'million'], [1000, 'thousand'], [100, 'hundred']]) {
    if (n >= size) return [...numberWords(Math.floor(n / size)), name, ...(n % size ? numberWords(n % size) : [])];
  }
}

// "1999" and "2026" are read as years; "2,000" and "2005" as plain numbers.
function spokenNumber(digits) {
  const n = Number(digits);
  if (digits.length > 12) return digits.split('').map((d) => ONES[d]);
  if (digits.length === 4 && n % 100 >= 10 && ((n >= 1100 && n < 2000) || (n >= 2010 && n < 2100))) {
    return [...numberWords(Math.floor(n / 100)), ...numberWords(n % 100)];
  }
  return numberWords(n);
}

function ordinalWords(n) {
  const words = numberWords(n);
  const last = words.pop();
  return [...words, ORDINALS[last] || (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th')];
}

const NUMBERED_BOOKS = 'samuel|kings|chronicles|corinthians|thessalonians|timothy|peter|john';
const SAME = {
  immanuel: 'emmanuel', saviour: 'savior', hallelujah: 'alleluia', ok: 'okay', gonna: 'going to', wanna: 'want to',
  gotta: 'got to', "can't": 'can not', cannot: 'can not', "won't": 'will not', "i'm": 'i am', "let's": 'let us',
  worshipping: 'worshiping', worshipped: 'worshiped',
};
const FILLERS = new Set(['uh', 'um', 'uhm', 'er', 'erm', 'hmm', 'mm']);
const NUMBER_WORD = new Set([...ONES, ...TENS.slice(2)]);

// Turns text into comparable words, so that only wording counts, not formatting.
function normalize(text) {
  const words = text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[\u266a\u266b]/g, ' ')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(new RegExp(`\\b([123])(?:st|nd|rd)?\\s+(?=(?:${NUMBERED_BOOKS})\\b)`, 'g'), (_, d) => `${ordinalWords(+d)[0]} `)
    .replace(/\b(\d{1,9})(?:st|nd|rd|th)\b/g, (_, d) => ` ${ordinalWords(+d).join(' ')} `)
    .replace(/%/g, ' percent ')
    .replace(/&/g, ' and ')
    .replace(/\d+/g, (d) => ` ${spokenNumber(d).join(' ')} `)
    .replace(/[^\p{L}\p{M}' ]+/gu, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^'+/, '').replace(/^(.*[^s])'+$/, '$1'))
    .flatMap((w) => (Object.hasOwn(SAME, w) ? SAME[w] : w.replace(/n't$/, ' not').replace(/'re$/, ' are').replace(/'ll$/, ' will').replace(/'ve$/, ' have')).split(' '))
    .filter((w) => w && !FILLERS.has(w));
  // "Matthew chapter 1 verse 21" and "Matthew 1:21" are the same reference.
  return words.filter((w, i) => !(/^(chapter|verses?)$/.test(w) && NUMBER_WORD.has(words[i + 1])));
}

// Fewest errors, and among equals the one that matches most words. Returns [{ op: '=' | 'S' | 'D' | 'I', ref, hyp }].
function align(ref, hyp) {
  const n = ref.length;
  const m = hyp.length;
  const width = m + 1;
  if ((n + 1) * width > 1e9 || Math.max(n, m) > 60000) throw new Error('Too long to align in one go; compare shorter time ranges');
  const ERR = 32768; // one error; a substitution costs 1 more, which only settles ties
  const ids = new Map();
  const id = (w) => {
    if (!ids.has(w)) ids.set(w, ids.size);
    return ids.get(w);
  };
  const a = Int32Array.from(ref, id);
  const b = Int32Array.from(hyp, id);
  const move = new Uint8Array((n + 1) * width); // 0 diagonal, 1 delete, 2 insert
  let prev = Int32Array.from({ length: width }, (_, j) => j * ERR);
  let cur = new Int32Array(width);
  move.fill(2, 1, width);
  for (let i = 1; i <= n; i++) {
    cur[0] = i * ERR;
    move[i * width] = 1;
    for (let j = 1; j <= m; j++) {
      let best = prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : ERR + 1);
      let step = 0;
      if (prev[j] + ERR < best) { best = prev[j] + ERR; step = 1; }
      if (cur[j - 1] + ERR < best) { best = cur[j - 1] + ERR; step = 2; }
      cur[j] = best;
      move[i * width + j] = step;
    }
    [prev, cur] = [cur, prev];
  }
  const ops = [];
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const step = move[i * width + j];
    if (step === 0) {
      i--; j--;
      ops.push({ op: a[i] === b[j] ? '=' : 'S', ref: ref[i], hyp: hyp[j] });
    } else if (step === 1) ops.push({ op: 'D', ref: ref[--i], hyp: null });
    else ops.push({ op: 'I', ref: null, hyp: hyp[--j] });
  }
  return ops.reverse();
}

function summarize(ops) {
  const count = (k) => ops.filter((o) => o.op === k).length;
  const [correct, substitutions, deletions, insertions] = ['=', 'S', 'D', 'I'].map(count);
  const refWords = correct + substitutions + deletions;
  const errors = substitutions + deletions + insertions;
  const refOps = ops.filter((o) => o.ref !== null);
  // Stutters ("I I I will") that the engine tidied away: errors by count, harmless to readers.
  const stutterDeletions = refOps.filter((o, i) => o.op === 'D' && (refOps[i - 1]?.ref === o.ref || refOps[i + 1]?.ref === o.ref)).length;
  return { refWords, correct, substitutions, deletions, insertions, errors, wer: refWords ? errors / refWords : null, stutterDeletions };
}

const stem = (w) => w.replace(/'s?$/, '');

function parseTerms(raw) {
  const terms = new Map();
  for (const line of raw.split(/\r?\n/)) {
    const name = line.replace(/#.*/, '').trim();
    const words = normalize(name).map(stem);
    if (words.length) terms.set(words.join(' '), { name, words });
  }
  return [...terms.values()].sort((x, y) => y.words.length - x.words.length);
}

// Longest match first, never overlapping. Returns [{ term, at, length }].
function findTerms(words, terms) {
  const stems = words.map(stem);
  const found = [];
  for (let i = 0; i < stems.length; ) {
    const t = terms.find((x) => x.words.every((w, k) => stems[i + k] === w));
    if (t) found.push({ term: t.name, at: i, length: t.words.length });
    i += t ? t.words.length : 1;
  }
  return found;
}

// A term is a hit only if every word of it came through at that place in the talk.
function scoreTerms(ops, terms) {
  const side = (key) => {
    const own = ops.filter((o) => o[key] !== null);
    return findTerms(own.map((o) => o[key]), terms).map((f) => {
      const slice = own.slice(f.at, f.at + f.length);
      const ok = slice.every((o) => o.ref !== null && o.hyp !== null && stem(o.ref) === stem(o.hyp));
      return { ...f, ok, ref: slice.map((o) => o.ref ?? '-').join(' '), hyp: slice.map((o) => o.hyp ?? '-').join(' ') };
    });
  };
  const inRef = side('ref');
  const inHyp = side('hyp');
  const byTerm = {};
  for (const f of inRef) {
    const t = (byTerm[f.term] ??= { spoken: 0, recognized: 0 });
    t.spoken++;
    if (f.ok) t.recognized++;
  }
  const recognized = inRef.filter((f) => f.ok).length;
  return {
    spoken: inRef.length,
    recognized,
    recall: inRef.length ? recognized / inRef.length : null,
    missed: inRef.filter((f) => !f.ok).map(({ term, ref, hyp }) => ({ term, ref, hyp })),
    falseTerms: inHyp.filter((f) => !f.ok).map(({ term, ref, hyp }) => ({ term, ref, hyp })),
    byTerm,
  };
}

module.exports = { normalize, align, summarize, parseTerms, findTerms, scoreTerms };
