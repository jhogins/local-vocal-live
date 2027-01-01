# Live Captions

Show live captions from OBS + [LocalVocal](https://github.com/royshil/obs-localvocal) on audience members' phones. People open a web page; no app install.

When nobody is captioning, the page tells viewers:

> **Live captioning isn't on right now.** Please check with the sound table to start captioning.

It switches to live captions automatically when they start.

```
Mic → OBS → LocalVocal → captions.txt → server.js → phones (http://<this-computer>:8080)
```

Everything runs on the captioning computer and the local network. No cloud services, and no audio or text leaves the building.

## Requirements

- [Node.js](https://nodejs.org) 18.3 or newer (no npm packages needed)
- OBS Studio with the LocalVocal plugin

## 1. Set up OBS

With OBS closed, run this from the project folder and pick the scenes that should show subtitles:

```
node obs/setup.js
```

Captions then run whenever OBS is open, with or without streaming or recording. See [obs/README.md](obs/README.md) for the full steps, NVIDIA graphics cards and troubleshooting.

## 2. Install the caption server

```
npm run service:install
```

The server now starts by itself when you sign in, runs in the background, and restarts if it stops. It doesn't need OBS to be open. The installer prints the address to share, such as `http://192.168.1.42:8080`. Put it on a slide, or make a QR code for the door. Phones must be on the **same Wi‑Fi** as this computer.

| Command | What it does |
|---|---|
| `npm run service:status` | Shows whether it's running, the address for phones, and firewall problems |
| `npm run service:uninstall` | Removes it; your caption files stay |
| `npm start` | Runs the server in this window only, without installing |

- The server runs only while someone is signed in. A computer that restarts unattended needs automatic sign-in.
- After updating the project, run `npm run service:install` again.
- The macOS version of the installer has not been tested.

## What phones show

Phones change by themselves; nobody needs to refresh.

| Situation | Page |
|---|---|
| OBS is closed | Captioning isn't on; check with the sound table |
| OBS is open, nobody has spoken yet | Ready, waiting for someone to speak |
| Someone is speaking | Live captions |
| A pause, prayer or song | The last captions stay up; they clear after an hour |
| The server can't be reached | Can't connect; keeps trying |

Captions from earlier services stay in the file but are not shown.

## Settings

Set as environment variables for `npm start`. For the installed server, put them under `"env"` in `live-captions/app/config.json` in your home folder, then run `npm run service:install` again.

| Variable | Default | Meaning |
|---|---|---|
| `CAPTION_FILE` | `~/live-captions/captions.txt` | File LocalVocal writes to (`.txt` or `.srt`) |
| `PORT` | `8080` | Web port |
| `QUIET_SECONDS` | `30` | Treat captions as paused after this long with no speech |
| `IDLE_RESET_SECONDS` | `3600` | Clear old captions after this long with no speech |
| `HEARTBEAT_SECONDS` | `10` | Treat OBS as closed after this long without a sign of life |
| `STALE_SECONDS` | `120` | Only without the OBS script: show "captioning isn't on" after this long with no new captions |
| `MAX_CHARS` | `4000` | How much recent transcript to send to viewers |

Example:

```bash
CAPTION_FILE="$HOME/Documents/captions.srt" STALE_SECONDS=60 npm start
```

## Viewer features

- Large, high-contrast text with A−/A+ size buttons and light/dark toggle (remembered per device)
- Auto-scroll with "Jump to live" if the viewer scrolls back
- Clear offline message when captions stop, the file goes stale, or the server is unreachable

## Endpoints

- `/`: viewer page (static files in `public/`)
- `/events`: Server-Sent Events stream of `{ live, text, updatedAt, state, obsRunning }`; `state` is `off`, `waiting`, `live` or `quiet`
- `/status`: current state plus viewer count, as JSON

## Troubleshooting

- **Page always says captioning is off:** check that LocalVocal's output path matches `CAPTION_FILE`, and that the file's modified time updates while someone talks.
- **Phones can't load the page:** make sure they're on the same network, and allow incoming connections for `node` if macOS Firewall asks.
- **Captions show between sessions:** in OBS, check that `captions-heartbeat.lua` is listed under **Tools > Scripts**.
- **Page says captioning is off while OBS is open:** make the same check. If you removed the script on purpose, also delete `obs-status.json` from the captions folder.
