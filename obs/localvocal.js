'use strict';

// Installs the LocalVocal plugin for setup.js, and checks that the speech model
// fits on the graphics card. Installing is Windows only.

const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RELEASES = 'https://github.com/royshil/obs-localvocal/releases';
// One tested version, with the checksums GitHub publishes for it, so that only
// these exact files are ever run as administrator. Update all of it together.
const VERSION = '0.6.2';
const BUILDS = {
  nvidia: { size: 605340836, sha256: '6ba284f16bedafddc52ba6294ea4e23e3ecd2aeac2647c9a8bc685b8886ac0ef' },
  generic: { size: 99820386, sha256: 'c8f276ae183b81f4f4fc97bbdb5ce398a3edfd228f562c53c918f565247ca674' },
};
const STALLED_MS = 60000;

// Graphics memory each model added in our tests, in MiB. See obs/README.md.
const MODEL_MEMORY = [
  { option: 'turbo', match: /^Whisper Large v3 Turbo \(1\.62Gb\)/, need: 2355 },
  { option: 'small', match: /^Whisper Small English \(465Mb\)/, need: 1229 },
  { option: 'base', match: /^Whisper Base English \(141Mb\)/, need: 614 },
];
// Left free for OBS, which is closed during setup. An allowance, not a measurement.
const OBS_ALLOWANCE = 512;

const gb = (mib) => `${(mib / 1024).toFixed(1)} GB`;
const mb = (bytes) => `${Math.round(bytes / 1e6)} MB`;

function buildFor(cards) {
  const name = cards.length ? 'nvidia' : 'generic';
  const file = `obs-localvocal-${VERSION}-windows-x64-${name}-Installer.exe`;
  return { name, file, url: `${RELEASES}/download/${VERSION}/${file}`, ...BUILDS[name] };
}

function findObs(configDir, wanted) {
  const hasObs = (dir) => fs.existsSync(path.join(dir, 'bin', '64bit', 'obs64.exe'));
  if (wanted) return hasObs(path.resolve(wanted)) ? path.resolve(wanted) : null;
  // A portable OBS keeps its settings in config\obs-studio inside its own folder.
  const portable = path.resolve(configDir, '..', '..');
  if (hasObs(portable)) return portable;
  const places = [];
  try {
    const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\OBS Studio', '/ve', '/reg:32'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    places.push(out.match(/REG_SZ\s+(.+?)\s*$/m)?.[1]);
  } catch {
    // Not in the registry.
  }
  places.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'obs-studio'));
  return places.filter(Boolean).find(hasObs) || null;
}

function isInstalled(obsDir, programData = process.env.ProgramData || 'C:\\ProgramData') {
  return [
    path.join(obsDir, 'obs-plugins', '64bit', 'obs-localvocal.dll'),
    path.join(programData, 'obs-studio', 'plugins', 'obs-localvocal', 'bin', '64bit', 'obs-localvocal.dll'),
  ].some((file) => fs.existsSync(file));
}

// Node gives up connecting after 10 seconds, and on a slow network the first try can
// take longer than that while the next one is instant.
async function connect(url, signal, tries = 3) {
  for (;;) {
    try {
      return await fetch(url, { signal });
    } catch (e) {
      if (signal.aborted || --tries <= 0) throw e;
    }
  }
}

async function download(build, file, { stalledMs = STALLED_MS, progress = () => {} } = {}) {
  const stop = new AbortController();
  let timer;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error('the download stopped responding')), stalledMs);
  };
  const out = fs.openSync(file, 'wx');
  try {
    alive();
    const res = await connect(build.url, stop.signal);
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    const hash = crypto.createHash('sha256');
    let done = 0;
    for await (const chunk of res.body) {
      alive();
      done += chunk.length;
      if (done > build.size) throw new Error('the file is larger than expected');
      hash.update(chunk);
      fs.writeFileSync(out, chunk);
      progress(done, build.size);
    }
    if (done !== build.size) throw new Error('the download was cut short');
    if (hash.digest('hex') !== build.sha256) throw new Error('the file does not match its published checksum');
  } finally {
    clearTimeout(timer);
    fs.closeSync(out);
  }
}

// Paths travel in environment variables so PowerShell never parses them as code.
function runInstaller(file, obsDir, { elevate = true, before = [] } = {}) {
  const args = [...before, '/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR="${obsDir}"`].join(' ');
  const script =
    `try { $p = Start-Process -FilePath $env:LV_FILE -ArgumentList $env:LV_ARGS ${elevate ? '-Verb RunAs ' : ''}` +
    `-Wait -PassThru -ErrorAction Stop } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1223 }; exit $p.ExitCode`;
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, LV_FILE: file, LV_ARGS: args },
  });
  if (run.error) throw run.error;
  if (run.status === 1223) throw new Error(`Windows did not start it (${run.stderr.trim()})`);
  if (run.status !== 0) throw new Error(`the installer ended with code ${run.status}`);
}

async function install(obsDir, build, { stillClosed = () => true, run = runInstaller, programData, ...options } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'localvocal-'));
  try {
    const file = path.join(dir, build.file);
    await download(build, file, options);
    if (!stillClosed()) throw new Error('OBS was opened in the meantime');
    run(file, obsDir);
    if (!isInstalled(obsDir, programData)) throw new Error('the installer finished, but the plugin is not in the OBS folder');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

const parseCards = (csv) =>
  csv.split(/\r?\n/).flatMap((line) => {
    const m = line.match(/^(.+),\s*(\d+),\s*(\d+)\s*$/);
    return m ? [{ name: m[1].trim(), total: Number(m[2]), free: Number(m[3]) }] : [];
  });

// NVIDIA cards and their memory. Empty without an NVIDIA card or a working driver.
function nvidiaCards() {
  try {
    return parseCards(
      execFileSync('nvidia-smi', ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 15000,
      })
    );
  } catch {
    return [];
  }
}

const modelMemory = (model) => MODEL_MEMORY.find((m) => m.match.test(model))?.need;
const fits = (need, card) => need <= card.total && need + OBS_ALLOWANCE <= card.free;

// `device` is LocalVocal's name for the graphics device, or null for the CPU.
// Returns null when the model fits or there is nothing to compare.
function checkMemory(model, device, cards) {
  const need = modelMemory(model);
  if (!need || !cards.length) return null;
  const named = device === null ? cards : cards.filter((c) => device.includes(c.name));
  if (!named.length) return null;
  const card = named.reduce((a, b) => (b.free > a.free ? b : a));
  if (fits(need, card)) return null;
  const tooBig = need > card.total;
  // On the CPU the model does not use the card, so only mention what can never fit.
  if (device === null && !tooBig) return null;
  const lighter = MODEL_MEMORY.find((m) => m.need < need && fits(m.need, card));
  const lightest = MODEL_MEMORY[MODEL_MEMORY.length - 1];
  const advice = lighter
    ? `Use --model ${lighter.option}.`
    : `${need > lightest.need ? `--model ${lightest.option} is the lightest we tested. ` : ''}Close other programs that use the graphics card, or use --gpu cpu.`;
  return {
    fatal: tooBig && device !== null,
    message:
      `${model} needs about ${gb(need)} of graphics memory. ${card.name} has ${gb(card.total)}` +
      (tooBig ? '' : `, with ${gb(card.free)} free now, and OBS needs some of that`) +
      `. ${advice}`,
  };
}

module.exports = {
  RELEASES, VERSION, buildFor, checkMemory, download, findObs, install, isInstalled, mb, gb, nvidiaCards, parseCards, runInstaller,
};
