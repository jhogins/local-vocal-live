# Handoff: OBS live captions → audience phones

## Goal
Live-caption a speaker with OBS and let audience members read the captions on their own phones by visiting a web page. When captioning isn't running, the page tells people to check with the sound table to start it.

## Done so far (macOS, Apple Silicon, macOS 26)
- **OBS Studio 33.0.3**: installed with `brew install --cask obs` → `/Applications/OBS.app`. Not launched or configured yet.
- **LocalVocal 0.6.2**: OBS plugin that transcribes speech with Whisper on the Mac, offline. Installed from the signed GitHub release `obs-localvocal-0.6.2-macos-15-arm64.pkg` into `~/Library/Application Support/obs-studio/plugins/obs-localvocal.plugin`. Not configured yet. The installer is still at `~/Downloads/localvocal-pkg/`.
- **Caption web app**: built in `~/live-captions`, pushed to https://github.com/jhogins/local-vocal-live (public, Apache-2.0, branch `main`).

## How the app works
- `server.js`: Node ≥18, no dependencies. Polls the caption file LocalVocal writes (`.txt`, or `.srt` with cue numbers and timestamps stripped). Pushes `{live, text, updatedAt}` to browsers over Server-Sent Events at `/events`. `/status` returns the same as JSON plus a viewer count. Serves the static files in `public/` and blocks path traversal. On startup it prints the LAN addresses.
- `public/`: viewer page with large text, A−/A+ size buttons, a light/dark toggle (saved in localStorage), auto-scroll with a "Jump to live" button, and a pulsing Live indicator.
- **Offline state**: shows "Live captioning isn't on right now. Please check with the sound table to start captioning." This appears when the file is missing or hasn't changed for `STALE_SECONDS` (default 120), or when the browser can't reach the server (20-second watchdog on ping events).
- Settings (environment variables): `CAPTION_FILE` (default `./captions.txt`), `PORT` (8080), `HOST`, `STALE_SECONDS` (120), `MAX_CHARS` (4000), `POLL_MS` (400).
- Run it with `cd ~/live-captions && npm start`, then share `http://<mac-lan-ip>:8080` (QR code or slide). Phones must be on the same Wi-Fi.

## Tested
- Missing or stale file shows the offline message; new lines appear live (checked on a phone-sized screen); SRT parsing works; `..` paths can't escape `public/`.
- Not yet checked on screen: the "can't reach caption server" message. Not yet tested end to end with real OBS and LocalVocal.

## Design decisions
- Everything stays on the local network: no audio or text goes to a cloud service.
- The page can't be hosted on GitHub Pages or any other HTTPS site, because browsers block an HTTPS page from reading data from a plain-HTTP local server. The Mac serves the page itself; GitHub only holds the code.
- Alternatives considered: caption.ninja (free, but uses Chrome's speech recognition, which sends audio to Google); paid services Stage Captions, SCAPTION (from €99) and SyncWords (about $30–108 per hour).
- LocalVocal also works on Windows (separate installers for CPU-only and NVIDIA GPU).

## Next steps
1. Open OBS, select the mic source → Filters → + → **LocalVocal Transcription**. Choose a Whisper model (Base English for speed, Small for accuracy) and turn on file output to `~/live-captions/captions.txt`. Confirm how LocalVocal writes the file (whole transcript or only the latest sentence) and adjust `normalize()` in `server.js` if needed.
2. Run `npm start`, open the printed LAN URL on a phone, and speak to test.
3. Allow incoming connections for `node` if the macOS Firewall asks.
4. Optional: QR code for the audience URL, an operator start/stop control, a launchd auto-start script.
