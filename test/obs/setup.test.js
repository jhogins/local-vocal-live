'use strict';

// Runs the real setup.js on a made-up scene collection, as if OBS were closed.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { ROOT, tempDir } = require('../server/helpers');

function setup(t, filterSettings, log) {
  const dir = tempDir(t);
  if (log) {
    fs.mkdirSync(path.join(dir, 'logs'));
    fs.writeFileSync(path.join(dir, 'logs', 'a.txt'), `LocalVocal filter create\n${log}`);
  }
  const file = path.join(dir, 'basic', 'scenes', 'Test.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const filters = filterSettings
    ? [{ id: 'transcription_filter_audio_filter', name: 'LocalVocal Transcription', settings: filterSettings }]
    : [];
  fs.writeFileSync(file, JSON.stringify({
    name: 'Test',
    AuxAudioDevice1: { name: 'Mic', id: 'wasapi_input_capture', settings: {}, filters },
    sources: [{ id: 'scene', name: 'Main', settings: { items: [] } }],
  }));
  // The check for a running OBS must not depend on the computer running the tests.
  const closed = path.join(dir, 'closed.js');
  fs.writeFileSync(closed, `const cp = require('child_process'); const real = cp.execFileSync;
    cp.execFileSync = (cmd, ...rest) => {
      if (cmd === 'tasklist') return '';
      if (cmd === 'pgrep') throw Object.assign(new Error('none'), { status: 1 });
      return real(cmd, ...rest);
    };`);
  return (...args) => {
    const run = spawnSync(process.execPath, ['-r', closed, path.join(ROOT, 'obs', 'setup.js'), '--config-dir', dir,
      '--caption-file', path.join(dir, 'captions.txt'), '--scenes', 'Main', '--install', 'no', ...args], { encoding: 'utf8' });
    return { ...run, settings: JSON.parse(fs.readFileSync(file, 'utf8')).AuxAudioDevice1.filters[0]?.settings };
  };
}

test('new setups cut every 3 seconds without guesses and keep two lines', (t) => {
  const { settings, stderr } = setup(t)();
  assert.equal(stderr, '');
  assert.equal(settings.partial_group, false);
  assert.equal(settings.vad_mode, 1);
  assert.equal(settings.segment_duration, 3000);
  assert.equal(settings.buffered_output, true);
});

test('a filter that was never adjusted gets the default pace, and keeps its model', (t) => {
  const { settings } = setup(t, { whisper_model_path: 'Whisper Medium English (1.5Gb)' })();
  assert.equal(settings.segment_duration, 3000);
  assert.equal(settings.whisper_model_path, 'Whisper Medium English (1.5Gb)');
});

test('the NVIDIA card is used once OBS has listed it, unless a device was chosen', (t) => {
  const log = 'Backend device 0 (ACCEL): BLAS - OpenBLAS\nBackend device 1 (IGPU): Vulkan0 - Intel(R) HD Graphics\nBackend device 2 (GPU): Vulkan1 - NVIDIA Test Card\n';
  assert.equal(setup(t, undefined, log)().settings.backend_device, 1);
  assert.equal(setup(t, { backend_device: -1 }, log)().settings.backend_device, -1);
  assert.equal(setup(t)().settings.backend_device, undefined);
  assert.equal(setup(t, undefined, 'Backend device 0 (IGPU): Vulkan0 - Intel(R) HD Graphics\n')().settings.backend_device, undefined);
});

test('the pace only changes when asked, and can be changed back', (t) => {
  const run = setup(t, { partial_group: true, segment_duration: 9000 });
  assert.equal(run().settings.segment_duration, 9000);
  assert.equal(run('--pace', 'steady').settings.segment_duration, 3000);
  const fast = run('--pace', 'fast').settings;
  assert.deepEqual([fast.partial_group, fast.vad_mode, fast.segment_duration, fast.buffered_output], [true, 0, 7000, false]);
  assert.match(run('--pace', 'slow').stderr, /steady or fast/);
});

test('notes about silence are hidden, ordinary speech is not', (t) => {
  const [{ key, value }] = JSON.parse(setup(t)().settings.filter_words_replace);
  const filter = (text) => text.replace(new RegExp(key, 'gi'), value);
  assert.equal(filter('[BLANK_AUDIO]'), '');
  assert.equal(filter('(music playing)'), '');
  assert.equal(filter('Matthew chapter 1, verses 18 through 25'), 'Matthew chapter 1, verses 18 through 25');
});

test('word filters someone already made in LocalVocal are kept', (t) => {
  const mine = JSON.stringify([{ key: 'foo', value: 'bar' }]);
  assert.equal(setup(t, { filter_words_replace: mine })().settings.filter_words_replace, mine);
});
