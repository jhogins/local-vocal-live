# Handoff: OBS live captions → audience phones

## Goal
Caption a speaker live with OBS and let people read along on their phones. Captions run whenever OBS is open, subtitles show only in chosen scenes, and phones explain what's happening when captions are off.

## Parts
- `obs/`: `setup.js` installs LocalVocal if it is missing (`localvocal.js`, Windows only, one pinned version with checksums), checks graphics memory, and adds LocalVocal to a global audio input and the subtitles to chosen scenes. `captions-heartbeat.lua` tells the server when OBS is open and prevents the "Crash Detected" question. `live-view-captions.lua` is optional and added by hand: a panel for a captioned projector scene, which hides its captions while chosen scenes are live.
- `server.js`, `public/`: the caption server and phone page. Node, no dependencies.
- `service/`: starts the server at sign-in (Windows Scheduled Task; macOS launchd, untested).
- `test/`: run `npm test`. `test/sermon/` also has the tool that compares LocalVocal's output with other captions.

## Shared files, in `~/live-captions`
- `captions.txt`: LocalVocal adds one finished sentence per line and never clears it.
- `live-view.json`, `live-view-request.json`: how the button docked in OBS (`/control.html`, this computer only) and `live-view-captions.lua` talk through the server.
- `obs-status.json`: `{running, updatedAt, startedAt, captionStartBytes}`, every 2 s while OBS is open. Older than 10 s means OBS is closed. `captionStartBytes` marks where this session's text begins.

## Tested (Windows 11, OBS 33.1.0, LocalVocal 0.6.2 CPU build, portable OBS)
- OBS → LocalVocal → installed server → phone-sized page, including hiding old captions and going off when OBS closes.
- Captions continue across scene changes; subtitles show only in chosen scenes; no "Crash Detected" question after an abrupt end.
- The server restarts after being killed.

Also tested on Windows 10 with an RTX 4070 Ti and the NVIDIA build (portable OBS):
- Base and Small both kept up over 8 minutes of sermon clips. Captions typically appeared within a second of the end of a phrase.
- Turbo (Whisper Large v3 Turbo) kept up too, and was the most accurate: 3.5% of words differed from YouTube's automatic captions, against 4.3% for Small (5,962 words from five sermons, one run). Base and Small have only been compared on one sermon, too little to rank them.
- General lists of names in the prompt did not improve names, and sometimes added false words or repeats. Leave the prompt empty.
- The same settings give different results from run to run, by up to about 4 points on a 4-minute section.
- LocalVocal found no CUDA device until three DLLs were copied beside `obs64.exe`; Vulkan worked as shipped. See `obs/README.md`.
- 20 remote scene switches through obs-websocket while captioning, with no freeze. An earlier test-only script that switched scenes had frozen OBS twice; clicking never did.

On the real computer (Windows 10, i5-4460, GTX 960 with 2 GB, OBS 32.0.1, LocalVocal 0.6.2 NVIDIA build installed by setup):
- Base through Vulkan kept up in tests of about a minute. On the processor it also kept up, but the computer was at full load. CUDA was not offered.
- `--pace`: cutting at pauses was the most accurate on one 50-second passage, but a long sentence came up 8 s late. Cutting every 3 s capped the delay and misheard a few words at the cuts.

- Live View: captions on the projector and not on Program; captions hidden for two chosen scenes and shown again after; the panel's button reopened a closed projector and did not add a second one.

## Not tested yet
- Live View during a real stream or recording, and how far its picture lags Program.
- A live microphone, a real phone, or a full-length service.
- Base on the real computer for a full service or while streaming, and Small there at all. On a 4-core laptop without an NVIDIA card, both Base and Small fell behind.
- Vulkan's accuracy, and CUDA with an installed (not portable) OBS.
- Starting at a real sign-in, captions while streaming or recording, and macOS.

## Design decisions
- Everything stays on the local network; no audio or text goes to a cloud service.
- The page can't be hosted on HTTPS (such as GitHub Pages), because browsers block an HTTPS page from reading a plain-HTTP local server.
- Keep sermon audio, video and transcripts out of this public repository.
