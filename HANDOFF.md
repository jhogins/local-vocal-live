# Handoff: OBS live captions → audience phones

## Goal
Caption a speaker live with OBS and let people read along on their phones. Captions run whenever OBS is open, subtitles show only in chosen scenes, and phones explain what's happening when captions are off.

## Parts
- `obs/`: `setup.js` adds LocalVocal to a global audio input and the subtitles to chosen scenes. `captions-heartbeat.lua` tells the server when OBS is open and prevents the "Crash Detected" question.
- `server.js`, `public/`: the caption server and phone page. Node, no dependencies.
- `service/`: starts the server at sign-in (Windows Scheduled Task; macOS launchd, untested).
- `test/`: run `npm test`. `test/sermon/` also has the tool that compares LocalVocal's output with other captions.

## Shared files, in `~/live-captions`
- `captions.txt`: LocalVocal adds one finished sentence per line and never clears it.
- `obs-status.json`: `{running, updatedAt, startedAt, captionStartBytes}`, every 2 s while OBS is open. Older than 10 s means OBS is closed. `captionStartBytes` marks where this session's text begins.

## Tested (Windows 11, OBS 33.1.0, LocalVocal 0.6.2 CPU build, portable OBS)
- OBS → LocalVocal → installed server → phone-sized page, including hiding old captions and going off when OBS closes.
- Captions continue across scene changes; subtitles show only in chosen scenes; no "Crash Detected" question after an abrupt end.
- The server restarts after being killed.

## Not tested yet
- A live microphone, a real phone, or a full-length service.
- The NVIDIA build, and which speech model keeps up on the real computer. On a 4-core laptop without an NVIDIA card, both Base and Small fell behind.
- Switching scenes by Stream Deck or other remote control (obs-websocket). A test-only script that switched scenes froze OBS twice; clicking did not. Check this before relying on it.
- Starting at a real sign-in, captions while streaming or recording, and macOS.

## Design decisions
- Everything stays on the local network; no audio or text goes to a cloud service.
- The page can't be hosted on HTTPS (such as GitHub Pages), because browsers block an HTTPS page from reading a plain-HTTP local server.
- Keep sermon audio, video and transcripts out of this public repository.
