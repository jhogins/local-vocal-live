#!/usr/bin/env node
'use strict';

// Installs LocalVocal if needed and adds live captions to an existing OBS scene collection. See obs/README.md.
// Safe to run again: it updates what it added and leaves everything else alone.

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline/promises');
const { parseArgs } = require('util');
const localvocal = require('./localvocal');

const FILTER_ID = 'transcription_filter_audio_filter';
// LocalVocal adds its own source with exactly this name to the current scene
// whenever none exists, so reuse the name instead of picking a different one.
const CAPTION_SOURCE = 'LocalVocal Subtitles';
const CAPTIONS_INPUT = 'Captions Audio';
const AUX_KEYS = ['AuxAudioDevice1', 'AuxAudioDevice2', 'AuxAudioDevice3', 'AuxAudioDevice4'];
const GLOBAL_KEYS = ['DesktopAudioDevice1', 'DesktopAudioDevice2', ...AUX_KEYS];
const SCRIPT = path.join(__dirname, 'captions-heartbeat.lua').replace(/\\/g, '/');
const MODELS = {
  base: 'Whisper Base English (141Mb)',
  small: 'Whisper Small English (465Mb)',
  turbo: 'Whisper Large v3 Turbo (1.62Gb)',
};

// How LocalVocal splits speech and shows it (vad_mode: 0 = at pauses, 1 = by length).
// Its defaults, `fast`, show a guess about every second while a sentence is still being
// spoken. Waiting for pauses instead has no time limit: long sentences came up to 8 s
// late and were replaced at once. `steady` cuts every 3 s and rolls two lines of words.
const PACES = {
  steady: {
    partial_group: false,
    vad_mode: 1,
    segment_duration: 3000,
    max_sub_duration: 5000,
    buffered_output: true,
    buffer_output_type: 0, // whole words
    buffer_num_lines: 2,
    buffer_num_chars_per_line: 8, // words, with this output type
  },
  fast: { partial_group: true, vad_mode: 0, segment_duration: 7000, max_sub_duration: 3000, buffered_output: false },
};
// In silence the speech model writes notes such as [BLANK_AUDIO] or (music playing).
const HIDE_NOTES = JSON.stringify([{ key: '\\[[^\\]]*\\]|\\([^)]*\\)', value: '' }]);

const PLATFORM = {
  win32: {
    config: () => path.join(process.env.APPDATA, 'obs-studio'),
    text: ['text_gdiplus', 'text_gdiplus_v3'],
    input: 'wasapi_input_capture',
  },
  darwin: {
    config: () => path.join(os.homedir(), 'Library/Application Support/obs-studio'),
    text: ['text_ft2_source', 'text_ft2_source_v2'],
    input: 'coreaudio_input_capture',
  },
  linux: {
    config: () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'obs-studio'),
    text: ['text_ft2_source', 'text_ft2_source_v2'],
    input: 'pulse_input_capture',
  },
}[process.platform];

const HELP = `Usage: node obs/setup.js [options]      (close OBS first)

  --scenes "A,B"         Scenes that show subtitles. Without this, you are asked.
  --list                 Show the scenes and current caption setup; change nothing.
  --audio "Mic/Aux"      Global audio input to caption, if you have several.
  --model NAME           Speech model: base (lightest), small, or turbo (heaviest,
                         and the most accurate in our tests).
                         Any other model: its exact name in LocalVocal's list.
  --pace steady|fast     steady adds words every 3 seconds and keeps two lines
                         on screen. fast shows guesses while someone is speaking
                         and then corrects them. Default: steady, unless these
                         settings were already changed in OBS.
  --gpu auto|cpu|NUMBER  Where speech recognition runs. Default: the NVIDIA card if
                         the model fits, once OBS has been opened with captions
                         (before that the CPU). --list shows the numbers.
  --prompt "TEXT"        Names and terms to expect, such as "Yahweh, Habakkuk".
  --caption-file PATH    Default: live-captions/captions.txt in your home folder.
  --collection NAME      Scene collection. Default: the one OBS used last.
  --caption-while-muted  Keep captioning while the input is muted in OBS.
  --install yes|no       Install LocalVocal if it is missing, without asking (yes),
                         or leave it alone (no). Windows only.
  --obs-dir PATH         OBS program folder, if it is not in the usual place.
  --config-dir PATH      OBS settings folder, if it is not in the usual place.
`;

class SetupError extends Error {}
const fail = (message) => {
  throw new SetupError(message);
};

function readIni(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  let section = '';
  for (const line of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const head = line.match(/^\[(.+)\]$/);
    const pair = line.match(/^([^=]+)=(.*)$/);
    if (head) section = head[1];
    else if (pair) (out[section] ||= {})[pair[1]] = pair[2];
  }
  return out;
}

function obsIsRunning() {
  if (process.platform === 'win32') {
    return /obs(64|32)\.exe/i.test(execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' }));
  }
  try {
    execFileSync('pgrep', ['-xi', 'obs'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    if (e.status === 1) return false;
    return fail('Could not check whether OBS is open.');
  }
}

function findCollection(configDir, wanted) {
  const scenesDir = path.join(configDir, 'basic', 'scenes');
  const files = fs.existsSync(scenesDir) ? fs.readdirSync(scenesDir).filter((f) => f.endsWith('.json')) : [];
  if (!files.length) {
    fail(`No OBS scenes found in ${scenesDir}.\nOpen OBS once, finish its first-time setup, close it, then run this again.`);
  }
  const basic = { ...readIni(path.join(configDir, 'global.ini')).Basic, ...readIni(path.join(configDir, 'user.ini')).Basic };
  const all = files.map((f) => {
    const file = path.join(scenesDir, f);
    const raw = fs.readFileSync(file, 'utf8');
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return { file, name: f, broken: true };
    }
    return { file, raw, data, name: data.name || path.basename(f, '.json') };
  });
  const names = all.map((c) => `"${c.name}"`).join(', ');
  let found;
  if (wanted) found = all.find((c) => c.name === wanted);
  else {
    const stem = (basic.SceneCollectionFile || '').replace(/\.json$/, '');
    found = all.find((c) => path.basename(c.file, '.json') === stem) || all.find((c) => c.name === basic.SceneCollection);
    if (!found && all.length === 1) found = all[0];
  }
  if (!found) fail(`Scene collection ${wanted ? `"${wanted}" ` : ''}not found. Choose one with --collection: ${names}`);
  if (found.broken || !Array.isArray(found.data.sources)) fail(`${found.file} is not a readable OBS scene collection.`);
  // JavaScript would round these; OBS does not normally write any.
  if (/[:[,]\s*-?\d{16,}\s*[,\]}]/.test(found.raw)) fail(`${found.file} holds numbers this tool cannot copy exactly.`);
  return found;
}

const hasCaptionFilter = (source) => (source.filters || []).some((f) => f.id === FILTER_ID);

function newSource(ids, name, settings) {
  return {
    name,
    uuid: crypto.randomUUID(),
    id: ids[0],
    versioned_id: ids[1] || ids[0],
    settings,
    mixers: 0,
    sync: 0,
    flags: 0,
    volume: 1.0,
    balance: 0.5,
    enabled: true,
    muted: false,
    hotkeys: {},
    private_settings: {},
  };
}

// The input must be a *global* audio device. LocalVocal stops transcribing when
// its input is not in the scene on air; global devices are on air in every scene.
function chooseInput(data, wanted) {
  const sceneOnly = data.sources.filter(hasCaptionFilter);
  if (sceneOnly.length) {
    fail(
      `LocalVocal is already on "${sceneOnly[0].name}", which only works in scenes containing it, and would\n` +
        `double every caption. In OBS, remove that LocalVocal filter, close OBS, then run this again.`
    );
  }
  const globals = GLOBAL_KEYS.filter((k) => data[k]).map((k) => ({ key: k, source: data[k] }));
  const filtered = globals.filter((g) => hasCaptionFilter(g.source));
  if (filtered.length > 1) fail('LocalVocal is on more than one audio input. Remove all but one in OBS, then run this again.');

  if (wanted) {
    const match = globals.find((g) => g.source.name === wanted);
    if (!match) fail(`No global audio input named "${wanted}". Found: ${globals.map((g) => `"${g.source.name}"`).join(', ') || 'none'}`);
    if (filtered.length && filtered[0] !== match) {
      fail(`LocalVocal is already on "${filtered[0].source.name}". Remove that filter in OBS first.`);
    }
    return match.source;
  }
  if (filtered.length) return filtered[0].source;

  const mics = globals.filter((g) => AUX_KEYS.includes(g.key));
  if (mics.length > 1) {
    fail(`You have several microphones in OBS. Pick one with --audio: ${mics.map((m) => `"${m.source.name}"`).join(', ')}`);
  }
  if (mics.length) return mics[0].source;

  // No global microphone: add one that only feeds captions. mixers 0 keeps its
  // sound out of the stream and recordings, so the existing mix is unchanged.
  const sceneMics = data.sources.filter((s) => s.id === PLATFORM.input && s.settings?.device_id);
  const device = sceneMics.length === 1 ? sceneMics[0].settings.device_id : 'default';
  const source = newSource([PLATFORM.input], CAPTIONS_INPUT, { device_id: device });
  data.AuxAudioDevice1 = source;
  return source;
}

function addFilter(source, opts) {
  let filter = (source.filters || []).find((f) => f.id === FILTER_ID);
  if (!filter) {
    filter = newSource([FILTER_ID], 'LocalVocal Transcription', { whisper_model_path: MODELS.base, whisper_language_select: 'en' });
    source.filters = [...(source.filters || []), filter];
  }
  filter.enabled = true;
  Object.assign(filter.settings, {
    file_output_enable: true,
    subtitle_output_filename: opts.captionFile,
    subtitle_save_srt: false,
    truncate_output_file: false,
    only_while_recording: false,
    subtitle_sources: CAPTION_SOURCE,
  });
  if (opts.model) filter.settings.whisper_model_path = MODELS[opts.model] || opts.model;
  // A filter with none of these settings was never adjusted, so it gets the default too.
  const pace = opts.pace || (Object.keys(PACES.steady).some((k) => k in filter.settings) ? null : 'steady');
  if (pace) Object.assign(filter.settings, PACES[pace]);
  if (['', '[]'].includes(filter.settings.filter_words_replace ?? '')) filter.settings.filter_words_replace = HIDE_NOTES;
  if (opts.gpu !== undefined) filter.settings.backend_device = opts.gpu;
  if (opts.prompt !== undefined) filter.settings.initial_prompt = opts.prompt;
  if (opts.whileMuted) filter.settings.process_while_muted = true;
  return filter;
}

// LocalVocal stores a position in its own list of graphics devices, and only the
// OBS log shows that list. It is written whenever OBS opens with captions set up.
function findGpus(configDir) {
  const dir = path.join(configDir, 'logs');
  const logs = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).sort().reverse() : [];
  for (const log of logs) {
    // One block per start of the filter; the last one is the most recent.
    const start = fs.readFileSync(path.join(dir, log), 'utf8').split('LocalVocal filter create').slice(1).pop();
    if (start) return [...start.matchAll(/Backend device \d+ \(I?GPU\): (.+)/g)].map((m) => m[1].trim());
  }
  return null;
}

function chooseGpu(wanted, gpus) {
  if (wanted === 'cpu') return -1;
  if (wanted !== 'auto' && !/^\d+$/.test(wanted)) fail('--gpu must be auto, cpu or a number from --list.');
  if (!gpus) fail('Graphics devices are not known yet. Run this without --gpu, open OBS once, close it, then run it again with --gpu.');
  // The NVIDIA build lists no CUDA device when Windows cannot find its CUDA files,
  // but the same card still works through Vulkan.
  const cuda = gpus.findIndex((g) => /^CUDA/.test(g));
  const index = wanted !== 'auto' ? Number(wanted) : cuda >= 0 ? cuda : gpus.findIndex((g) => /NVIDIA/i.test(g));
  if (gpus[index]) return index;
  const found = gpus.length ? gpus.map((g, i) => `${i}: ${g}`).join('\n  ') : 'none';
  return fail(
    wanted === 'auto'
      ? `LocalVocal found no NVIDIA card. Check that the NVIDIA version of LocalVocal and the latest NVIDIA driver are installed.\nFound:\n  ${found}`
      : `No graphics device ${wanted}. Found:\n  ${found}`
  );
}

function canvasSize(data) {
  return { x: data.resolution?.x || 1920, y: data.resolution?.y || 1080 };
}

function ensureCaptionSource(data) {
  const existing = data.sources.find((s) => s.name === CAPTION_SOURCE);
  if (existing) {
    if (!existing.id.startsWith('text_')) fail(`"${CAPTION_SOURCE}" exists but is not a text source. Rename it in OBS first.`);
    return existing;
  }
  const { x, y } = canvasSize(data);
  const source = newSource(PLATFORM.text, CAPTION_SOURCE, {
    text: '',
    font: { face: 'Arial', style: 'Bold', size: Math.round(y * 0.055), flags: 1 },
    color: 0xffffffff,
    outline: true,
    outline_color: 0xff000000,
    outline_size: Math.max(2, Math.round(y / 180)),
    align: 'center',
    valign: 'bottom',
    extents: true,
    extents_wrap: true,
    extents_cx: Math.round(x * 0.9),
    extents_cy: Math.round(y * 0.25),
    // Used by the macOS/Linux text source, ignored on Windows.
    word_wrap: true,
    custom_width: Math.round(x * 0.9),
  });
  data.sources.push(source);
  return source;
}

const scenesOf = (data) => {
  const order = (data.scene_order || []).map((s) => s.name);
  const rank = (s) => (order.includes(s.name) ? order.indexOf(s.name) : order.length);
  return data.sources.filter((s) => s.id === 'scene').sort((a, b) => rank(a) - rank(b));
};

const isCaptionItem = (item) => item.name === CAPTION_SOURCE && !item.group_item_backup;
const captionItems = (scene) => (scene.settings?.items || []).filter(isCaptionItem);
const showsCaptions = (scene) => captionItems(scene).some((i) => i.visible);

function placeCaptions(data, source, chosen) {
  const { x, y } = canvasSize(data);
  for (const scene of scenesOf(data)) {
    const settings = (scene.settings ||= {});
    settings.items ||= [];
    if (!chosen.includes(scene.name)) {
      settings.items = settings.items.filter((i) => !isCaptionItem(i));
      continue;
    }
    const items = captionItems(scene);
    if (items.length) {
      if (!showsCaptions(scene)) items[0].visible = true;
      continue;
    }
    const id = Math.max(settings.id_counter || 0, ...settings.items.map((i) => i.id || 0)) + 1;
    settings.id_counter = id;
    // Last in the list is drawn on top. align 8 = bottom centre.
    settings.items.push({
      name: CAPTION_SOURCE,
      source_uuid: source.uuid,
      visible: true,
      locked: false,
      rot: 0,
      pos: { x: x / 2, y: Math.round(y * 0.97) },
      scale: { x: 1, y: 1 },
      align: 8,
      bounds_type: 0,
      bounds_align: 0,
      bounds: { x: 0, y: 0 },
      crop_left: 0,
      crop_top: 0,
      crop_right: 0,
      crop_bottom: 0,
      id,
      group_item_backup: false,
    });
  }
}

function addScript(data, captionFile) {
  const modules = (data.modules ||= {});
  const scripts = (modules['scripts-tool'] ||= []);
  const mine = (s) => path.basename(s.path || '') === path.basename(SCRIPT);
  modules['scripts-tool'] = [
    ...scripts.filter((s) => !mine(s)),
    { path: SCRIPT, settings: { ...scripts.find(mine)?.settings, caption_file: captionFile } },
  ];
}

// Installs LocalVocal when OBS does not have it: without the plugin, OBS silently
// ignores the caption filter.
async function ensureLocalVocal(obsDir, cards, choice) {
  if (process.platform !== 'win32') {
    console.log(`LocalVocal is not installed automatically on this system. If OBS does not have it: ${localvocal.RELEASES}`);
    return;
  }
  if (choice === 'no') return;
  if (!obsDir) fail('Could not find the OBS program folder. Give it with --obs-dir, or use --install no to skip the LocalVocal check.');
  if (localvocal.isInstalled(obsDir)) return;

  const build = localvocal.buildFor(cards);
  const byHand = `To install it yourself: ${localvocal.RELEASES}/tag/${localvocal.VERSION} (${build.file})`;
  console.log(`\nLocalVocal is not installed in ${obsDir}. Captions cannot work without it.`);
  console.log(`Setup can install version ${localvocal.VERSION}, ${build.name} build (${localvocal.mb(build.size)} download), from\n  ${build.url}`);
  console.log('It is free software under the GPL. Windows will ask for an administrator.');
  if (choice !== 'yes') {
    if (!process.stdin.isTTY) fail(`Run this again with --install yes to install it.\n${byHand}`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question('\nInstall it now? (y/n): ').finally(() => rl.close());
    if (!/^y(es)?$/i.test(answer.trim())) fail(`LocalVocal was not installed, and nothing was changed.\n${byHand}`);
  }
  let shown = -1;
  const progress = (done, size) => {
    const percent = Math.floor((done / size) * 10) * 10;
    if (percent === shown) return;
    shown = percent;
    console.log(percent < 100 ? `  Downloading: ${percent}%` : '  Downloaded. Installing; look for the Windows administrator question.');
  };
  try {
    await localvocal.install(obsDir, build, { progress, stillClosed: () => !obsIsRunning() });
  } catch (e) {
    fail(`LocalVocal could not be installed: ${e.cause?.message || e.message}.\nYour scenes were not changed. ${byHand}`);
  }
  console.log('LocalVocal installed.\n');
}

async function askScenes(scenes) {
  if (!process.stdin.isTTY) fail('Say which scenes show subtitles, for example: --scenes "Sermon,Worship"');
  console.log('\nWhich scenes should show subtitles? (* = showing them now)\n');
  scenes.forEach((s, i) => console.log(`  ${i + 1}. ${s.name}${showsCaptions(s) ? ' *' : ''}`));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const answer = (await rl.question('\nType the numbers, separated by commas (for example 1,3): ')).trim();
      const picks = answer.split(/[\s,]+/).filter(Boolean).map(Number);
      if (picks.length && picks.every((n) => scenes[n - 1])) return [...new Set(picks.map((n) => scenes[n - 1].name))];
      console.log('Please type numbers from the list.');
    }
  } finally {
    rl.close();
  }
}

function checkScenes(names, scenes) {
  const known = scenes.map((s) => s.name);
  // A single scene name may itself contain a comma.
  const list = known.includes(names) ? [names] : names.split(',').map((n) => n.trim()).filter(Boolean);
  const unknown = list.filter((n) => !known.includes(n));
  if (unknown.length) fail(`No scene named ${unknown.map((n) => `"${n}"`).join(', ')}. Scenes: ${known.map((n) => `"${n}"`).join(', ')}`);
  // With no scene at all, LocalVocal would put the source back in the current one.
  if (!list.length) fail('Choose at least one scene.');
  return list;
}

function save(file, raw, data) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${file}.before-captions-${stamp}`;
  fs.writeFileSync(backup, raw, { flag: 'wx' });
  const temp = `${file}.captions-tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 4));
  fs.renameSync(temp, file);
  return backup;
}

// See forget_unclean_shutdown in captions-heartbeat.lua. Only called with OBS closed.
function forgetUncleanShutdown(configDir) {
  const dir = path.join(configDir, '.sentinel');
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.startsWith('run_')) fs.unlinkSync(path.join(dir, entry.name));
  }
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      scenes: { type: 'string' },
      list: { type: 'boolean' },
      audio: { type: 'string' },
      model: { type: 'string' },
      pace: { type: 'string' },
      gpu: { type: 'string' },
      prompt: { type: 'string' },
      'caption-file': { type: 'string' },
      collection: { type: 'string' },
      'caption-while-muted': { type: 'boolean' },
      install: { type: 'string' },
      'obs-dir': { type: 'string' },
      'config-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (args.help) return console.log(HELP);
  if (!PLATFORM) fail(`Unsupported system: ${process.platform}`);
  if (args.model && !MODELS[args.model] && !/^Whisper .+/.test(args.model)) {
    fail('--model must be base, small, turbo, or a full LocalVocal model name such as "Whisper Medium English (1.5Gb)".');
  }

  if (args.pace !== undefined && !Object.hasOwn(PACES, args.pace)) fail('--pace must be steady or fast.');
  if (args.install !== undefined && !['yes', 'no'].includes(args.install)) fail('--install must be yes or no.');

  const configDir = path.resolve(args['config-dir'] || PLATFORM.config());
  const obsDir = process.platform === 'win32' ? localvocal.findObs(configDir, args['obs-dir']) : null;
  if (args['obs-dir'] && process.platform === 'win32' && !obsDir) fail(`OBS is not in ${args['obs-dir']}.`);
  const cards = localvocal.nvidiaCards();
  const collection = findCollection(configDir, args.collection);
  const { data } = collection;
  const scenes = scenesOf(data);
  console.log(`OBS scene collection: ${collection.name}`);

  if (args.list) {
    const input = GLOBAL_KEYS.map((k) => data[k]).find((s) => s && hasCaptionFilter(s));
    console.log(`Captioned audio input: ${input ? input.name : 'not set up'}`);
    scenes.forEach((s) => console.log(`  [${showsCaptions(s) ? 'subtitles' : '         '}] ${s.name}`));
    if (process.platform === 'win32') {
      console.log(`LocalVocal plugin: ${!obsDir ? 'unknown (OBS program folder not found; use --obs-dir)' : localvocal.isInstalled(obsDir) ? 'installed' : 'NOT INSTALLED'}`);
    }
    cards.forEach((c) => console.log(`Graphics memory: ${c.name}, ${localvocal.gb(c.total)}, ${localvocal.gb(c.free)} free now`));
    const gpus = findGpus(configDir);
    console.log(`Graphics devices: ${gpus ? gpus.length || 'none' : 'not known until OBS has been opened with captions set up'}`);
    (gpus || []).forEach((g, i) => console.log(`  --gpu ${i}   ${g}`));
    return;
  }
  // OBS saves its own copy of the scenes on exit and would undo the changes.
  if (obsIsRunning()) fail('OBS is open. Close it, then run this again.');
  if (!scenes.length) fail('This scene collection has no scenes.');

  const captionFile = path
    .resolve(args['caption-file'] || process.env.CAPTION_FILE || path.join(os.homedir(), 'live-captions', 'captions.txt'))
    .replace(/\\/g, '/');
  if (process.platform === 'win32' && /[^\x20-\x7e]/.test(captionFile)) {
    fail(
      `LocalVocal may not be able to write to ${captionFile} because of the special characters.\n` +
        `Use a plain path, such as --caption-file C:/live-captions/captions.txt, and give the web server the same CAPTION_FILE.`
    );
  }

  const gpus = findGpus(configDir);
  const gpu = args.gpu === undefined ? undefined : chooseGpu(args.gpu, gpus);
  const chosen = args.scenes === undefined ? await askScenes(scenes) : checkScenes(args.scenes, scenes);
  const input = chooseInput(data, args.audio);
  const filter = addFilter(input, { captionFile, model: args.model, pace: args.pace, gpu, prompt: args.prompt, whileMuted: args['caption-while-muted'] });
  // Use the NVIDIA card unless a device was already chosen or the model is too big for it.
  if (filter.settings.backend_device === undefined && gpus?.some((g) => /^CUDA|NVIDIA/i.test(g))) {
    const auto = chooseGpu('auto', gpus);
    if (!localvocal.checkMemory(filter.settings.whisper_model_path, gpus[auto], cards)?.fatal) filter.settings.backend_device = auto;
  }
  const device = filter.settings.backend_device ?? -1;
  const memory = localvocal.checkMemory(filter.settings.whisper_model_path, device < 0 ? null : gpus?.[device] || '', cards);
  if (memory?.fatal) fail(memory.message);
  placeCaptions(data, ensureCaptionSource(data), chosen);
  addScript(data, captionFile);

  await ensureLocalVocal(obsDir, cards, args.install);

  fs.mkdirSync(path.dirname(captionFile), { recursive: true });
  // Installing can take minutes, enough to open OBS and close it again.
  if (obsIsRunning() || fs.readFileSync(collection.file, 'utf8') !== collection.raw) {
    fail('OBS was opened in the meantime. Close it, then run this again.');
  }
  const changed = JSON.stringify(data) !== JSON.stringify(JSON.parse(collection.raw));
  const backup = changed ? save(collection.file, collection.raw, data) : null;
  forgetUncleanShutdown(configDir);

  const muted = input.muted && !filter.settings.process_while_muted;
  console.log(`Captions listen to:    ${input.name}${muted ? '  (MUTED in OBS: unmute it or there will be no captions)' : ''}`);
  console.log(`Speech model:          ${filter.settings.whisper_model_path}`);
  console.log(`Pace:                  ${(filter.settings.partial_group ?? true) ? 'fast (guesses while speaking, then corrections)' : 'steady (new words every few seconds)'}`);
  console.log(`Runs on:               ${device < 0 ? 'CPU' : `graphics device ${device}`}`);
  if (memory) console.log(`Graphics memory:       ${device < 0 ? 'This model is too big for --gpu auto. ' : 'MIGHT NOT FIT. '}${memory.message}`);
  console.log(`Caption file:          ${captionFile}`);
  console.log(`Subtitles shown in:    ${chosen.join(', ')}`);
  console.log(backup ? `Backup of old scenes:  ${backup}` : 'Already set up this way; nothing changed.');
  console.log('\nDone. Open OBS and speak: captions start by themselves.');
  if (!gpus && cards.length && filter.settings.backend_device === undefined) {
    console.log('To use the graphics card: open OBS once, close it, then run this again.');
  }
}

main().catch((e) => {
  const expected = e instanceof SetupError || String(e.code).startsWith('ERR_PARSE_ARGS');
  console.error(`\n${expected ? e.message : e.stack}`);
  process.exitCode = 1;
});
