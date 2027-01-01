'use strict';

// UNTESTED: written from Apple's launchd documentation, never run on a Mac.
// A per-user launchd agent: starts at login, and launchd restarts it if it dies.

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const LABEL = 'local-vocal-live.captions';
const plistPath = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const domain = () => `gui/${process.getuid()}`;
const xml = (text) => String(text).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);

function plist(appDir) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(process.execPath)}</string>
    <string>${xml(path.join(appDir, 'service', 'supervisor.js'))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(appDir)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`;
}

function launchctl(...args) {
  return spawnSync('launchctl', args, { encoding: 'utf8' });
}

function register(appDir) {
  launchctl('bootout', `${domain()}/${LABEL}`);
  fs.mkdirSync(path.dirname(plistPath()), { recursive: true });
  fs.writeFileSync(plistPath(), plist(appDir));
  return 'It starts when this Mac user logs in. (The macOS installer has not been tested yet.)';
}

function start() {
  const result = launchctl('bootstrap', domain(), plistPath());
  if (result.status !== 0) throw new Error(`launchctl could not start it: ${(result.stderr || '').trim()}`);
}

function query() {
  if (!fs.existsSync(plistPath())) return null;
  return { enabled: true, action: fs.readFileSync(plistPath(), 'utf8') };
}

function unregister() {
  launchctl('bootout', `${domain()}/${LABEL}`);
  fs.rmSync(plistPath(), { force: true });
}

function firewall() {
  return {
    allowed: null,
    notes: ['If macOS asks whether "node" may accept incoming connections, choose Allow so phones can connect.'],
  };
}

const limits = 'It does not run before someone logs in, and stops if that user logs out.';

module.exports = { register, start, query, unregister, firewall, plist, limits };
