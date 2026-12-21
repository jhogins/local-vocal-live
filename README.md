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

- [Node.js](https://nodejs.org) 18 or newer (no npm packages needed)
- OBS Studio with the LocalVocal plugin

## 1. Set up LocalVocal in OBS

1. In OBS, select your microphone / audio input source → **Filters** → **+** → **LocalVocal Transcription**.
2. Pick a model (e.g. *Whisper Base English* for speed, *Small* for accuracy). It downloads on first use.
3. Under output options, enable **Save to file**:
   - Output file: `~/live-captions/captions.txt` (or any path; see `CAPTION_FILE` below)
   - Format: plain text (`.txt`). SRT also works.
4. Optional: also send captions to an OBS Text source if you want them on the stream.

## 2. Run the caption server

```bash
cd ~/live-captions
npm start
```

It prints the addresses to share, for example:

```
Audience: http://192.168.1.42:8080
```

Put that URL on a slide, or as a QR code by the door. Audience phones must be on the **same Wi‑Fi** as this computer.

## Settings

Set as environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `CAPTION_FILE` | `./captions.txt` | File LocalVocal writes to (`.txt` or `.srt`) |
| `PORT` | `8080` | Web port |
| `STALE_SECONDS` | `120` | Show "captioning isn't on" after this long with no new captions |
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
- `/events`: Server-Sent Events stream of `{ live, text, updatedAt }`
- `/status`: current state plus viewer count, as JSON

## Troubleshooting

- **Page always says captioning is off:** check that LocalVocal's output path matches `CAPTION_FILE`, and that the file's modified time updates while someone talks.
- **Phones can't load the page:** make sure they're on the same network, and allow incoming connections for `node` if macOS Firewall asks.
- **Captions show between sessions:** lower `STALE_SECONDS`.
