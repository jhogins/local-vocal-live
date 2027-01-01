'use strict';
// All text here is made up.
const test = require('node:test');
const assert = require('node:assert');
const { parseCaptions, selectCues, parseTime } = require('./captions');
const { normalize, align, summarize, parseTerms, scoreTerms } = require('./score');
const { applyCorrections } = require('./apply-corrections');

const words = (s) => normalize(s);
const score = (r, h) => summarize(align(words(r), words(h)));
const textOf = (cues) => cues.map((c) => c.text).join(' ');

test('rolling auto captions are read once, and a line really said twice is kept', () => {
  const vtt = [
    'WEBVTT', '',
    '00:00:01.000 --> 00:00:02.000 align:start', ' ', 'the<00:00:01.300><c> boat</c><00:00:01.600><c> left</c>', '',
    '00:00:02.000 --> 00:00:02.010 align:start', 'the boat left', ' ', '',
    '00:00:02.010 --> 00:00:03.000 align:start', 'the boat left', 'the<00:00:02.300><c> boat</c><00:00:02.600><c> left</c>', '',
    '00:00:03.000 --> 00:00:03.010 align:start', 'the boat left', ' ', '',
    '00:00:03.010 --> 00:00:04.000 align:start', 'the boat left', 'early', '',
  ].join('\n');
  assert.strictEqual(textOf(parseCaptions(vtt)), 'the boat left the boat left early');
});

test('SRT keeps repeated lines, numbers in text, and CRLF', () => {
  const srt = '1\r\n00:00:01,000 --> 00:00:02,000\r\nwe have\r\n12\r\n\r\n2\r\n00:00:02,000 --> 00:00:03,500\r\nwe have\r\n12\r\n';
  const cues = parseCaptions(srt);
  assert.strictEqual(textOf(cues), 'we have 12 we have 12');
  assert.strictEqual(cues[1].end, 3.5);
});

test('SRT without blank lines between cues', () => {
  const srt = '1\n00:00:01,000 --> 00:00:02,000\none fish\n2\n00:00:02,000 --> 00:00:03,000\ntwo fish\n';
  assert.strictEqual(textOf(parseCaptions(srt)), 'one fish two fish');
});

test('json3', () => {
  const j = { events: [{ tStartMs: 0 }, { tStartMs: 1000, dDurationMs: 500, segs: [{ utf8: 'red' }, { utf8: ' kite' }] }, { tStartMs: 1200, aAppend: 1, segs: [{ utf8: '\n' }] }] };
  assert.deepStrictEqual(parseCaptions(JSON.stringify(j)), [{ start: 1, end: 1.5, text: 'red kite' }]);
});

test('plain text as LocalVocal writes it: one sentence a line, CRLF, no times', () => {
  const cues = parseCaptions('\uFEFFRed kite.\r\nRed kite.\r\nBlue d\u00e9j\u00e0 vu.\r\n');
  assert.deepStrictEqual(words(textOf(cues)), ['red', 'kite', 'red', 'kite', 'blue', 'd\u00e9j\u00e0', 'vu']);
  assert.deepStrictEqual(parseCaptions(''), []);
});

test('time ranges', () => {
  const cues = [5, 65, 125].map((start) => ({ start, end: start + 1, text: String(start) }));
  assert.strictEqual(parseTime('1:05'), 65);
  assert.strictEqual(textOf(selectCues(cues, { from: 60, exclude: [[100, 130]] })), '65');
  assert.throws(() => selectCues(parseCaptions('plain'), { from: 60 }), /no timestamps/);
});

test('formatting differences are not errors', () => {
  const same = (a, b) => assert.deepStrictEqual(words(a), words(b));
  same('Turn to Obadiah chapter 1 verse 21.', 'turn to Obadiah 1:21');
  same('verses 18 through 25', 'eighteen through twenty-five');
  same('2 Corinthians', 'Second Corinthians');
  same('2,000 years in the 5th century', 'two thousand years in the fifth century');
  same('in 2026', 'in twenty twenty-six');
  same('Immanuel, our Saviour', 'Emmanuel our savior');
  same('Um, we\u2019re here [music] and can\u2019t go', 'We are here and cannot go');
  same('>> Yes.', 'yes');
});

test('"chapter" stays when no number follows', () => {
  assert.deepStrictEqual(words('the last chapter of it'), ['the', 'last', 'chapter', 'of', 'it']);
});

test('counts each kind of error', () => {
  const s = score('the small boat left the harbor early', 'the small goat left harbor very early');
  assert.deepStrictEqual([s.substitutions, s.deletions, s.insertions, s.refWords], [1, 1, 1, 7]);
  assert.strictEqual(s.wer, 3 / 7);
});

test('empty sides and stutters', () => {
  assert.strictEqual(score('one two', '').deletions, 2);
  assert.strictEqual(score('', 'one two').wer, null);
  const s = score('I I I saw it', 'I saw it');
  assert.deepStrictEqual([s.deletions, s.stutterDeletions], [2, 2]);
});

test('terms need every word, in place; possessives count; false terms are reported', () => {
  const terms = parseTerms('Zion # a place\nred heifer\nheifer\n');
  const r = scoreTerms(align(words("Zion's red heifer came from Zion"), words("Zion's bread heifer came from Zion to Zion")), terms);
  assert.deepStrictEqual([r.spoken, r.recognized], [3, 2]);
  assert.deepStrictEqual(r.byTerm['red heifer'], { spoken: 1, recognized: 0 });
  assert.strictEqual(r.falseTerms.length, 1);
});

test('corrections apply across cues, only when marked, and never by guess', () => {
  const cues = [{ start: 1, end: 2, text: 'we red the' }, { start: 2, end: 3, text: 'book of a mouse' }, { start: 60, end: 61, text: 'red the book' }];
  const fix = (o) => ({ at: '0:02', heard: 'a mouse', corrected: 'Amos', apply: true, ...o });
  assert.strictEqual(textOf(applyCorrections(cues, [fix(), fix({ heard: 'red the book', corrected: 'read the book' })])), 'we read the book of Amos red the book');
  assert.strictEqual(textOf(applyCorrections(cues, [fix({ apply: false })])), textOf(cues));
  assert.throws(() => applyCorrections(cues, [fix({ heard: 'absent' })]), /found 0/);
  assert.throws(() => applyCorrections(cues, [fix(), fix({ heard: 'of a', corrected: 'of' })]), /overlap/);
});

test('a long sermon aligns quickly', () => {
  const ref = Array.from({ length: 9000 }, (_, i) => `w${(i * 7919) % 1200}`);
  const hyp = ref.filter((_, i) => i % 20 !== 0);
  const began = Date.now();
  assert.strictEqual(summarize(align(ref, hyp)).errors, 450);
  assert.ok(Date.now() - began < 10000);
});
