# Captions in OBS

Once set up, captions run the whole time OBS is open. You do not need to stream or record. Subtitles appear only in the scenes you choose; people's phones get the captions in every scene.

## Before the service

1. Open OBS.
2. Check that the microphone is not muted in OBS. **A muted microphone means no captions.**
3. Say a few words in a scene that shows subtitles. They should appear within a few seconds.

Anything the microphone hears while OBS is open goes to people's phones, including conversations before and after the service. Mute the microphone in OBS when that should not happen.

## Set up a computer (once)

You need [OBS Studio](https://obsproject.com) and [Node.js](https://nodejs.org) 18.3 or newer. With an NVIDIA card, also install the latest NVIDIA driver.

On Windows, setup installs [LocalVocal](https://github.com/royshil/obs-localvocal/releases) 0.6.2 if OBS does not have it: the `nvidia` build (605 MB) if it finds an NVIDIA card, otherwise `generic` (100 MB). It asks first, checks the download against its published checksum, and Windows asks for an administrator. It never updates a LocalVocal you already have. On macOS and Linux, install LocalVocal yourself.

1. Open OBS once, finish its first-time questions, and create your scenes. Then **close OBS**.
2. Open a terminal in this project's folder and run:

   ```
   node obs/setup.js
   ```

3. Type the numbers of the scenes that should show subtitles, and answer `y` if setup offers to install LocalVocal.
4. Open OBS. The first time, LocalVocal downloads its speech model, which needs internet.

**With an NVIDIA card**, there is one more step, because LocalVocal only lists the card once OBS has been opened with it. After step 4, close OBS and run `node obs/setup.js` again.

Setup prints which graphics device it chose, and keeps a device you chose before. It uses NVIDIA's CUDA if LocalVocal finds it, and otherwise the same card through Vulkan, which needs nothing extra.

**To use CUDA** when `node obs/setup.js --list` shows only Vulkan: close OBS, then copy `cudart64_12.dll`, `cublas64_12.dll` and `cublasLt64_12.dll` from `obs-plugins\64bit` to `bin\64bit` in the OBS program folder (usually `C:\Program Files\obs-studio`; Windows asks for an administrator). Open and close OBS once, then run `node obs/setup.js --gpu auto`. This worked with a portable OBS 33.1.0 and LocalVocal 0.6.2. After updating or reinstalling OBS or LocalVocal, check `--list` again.

### Which speech model

On a computer with an NVIDIA card, try `--model turbo` first, then `small`, then `base`. Keep the first one that doesn't fall behind while someone talks for at least five minutes, with streaming on if you stream. Without an NVIDIA card, start with `base`; it may still fall behind on a laptop.

| Model | Download | Extra graphics memory | Words that differed from YouTube's captions |
|---|---|---|---|
| `turbo` | 1.6 GB | about 2.3 GB | 3.5% |
| `small` | 465 MB | about 1.2 GB | 4.3% |
| `base` | 141 MB | about 0.6 GB | not tested on the same audio |

Setup compares the model with the NVIDIA card's memory. It refuses to put a model on a card that is too small for it, and warns when the free memory is tight, keeping 0.5 GB aside for OBS (an estimate). Close other programs that use the graphics card first. Models outside this table are not checked.

These are from an RTX 4070 Ti with CUDA, where all three kept up; a slower card may not. Turbo and Small each captioned 40 minutes from five sermons, once. YouTube's captions are made by a machine too, and results change from run to run, so treat small differences as no difference.

Setup saves a copy of your scenes first and prints where it is. To undo everything, close OBS and put that copy back under its original name. If you move this project's folder, run setup again.

Setup works on the scene collection OBS used last. If you use several, run it for each one with `--collection "Name"`.

## Choose which scenes show subtitles

- **Hide them in one scene:** select the scene and click the eye next to **LocalVocal Subtitles**.
- **Add them to a scene:** under Sources click **+**, **Text (GDI+)**, **Add Existing**, **LocalVocal Subtitles**.
- **Choose again from a list:** close OBS and run `node obs/setup.js`.

Keep LocalVocal Subtitles in at least one scene, hidden if you like. If it is in none, LocalVocal puts it back in whichever scene is open.

You can move, resize and restyle the subtitles in OBS. Setup will not change them back.

## Captions on a projector, but not in the stream

A projector can show captions that the stream and recording do not get. It shows a separate scene, **Live View**: the Program picture with the captions on top. Set it up once:

1. Turn on **Main Output** in **Tools > NDI Output settings** (needs the OBS NDI plugin, DistroAV).
2. Add a scene named `Live View`. In it, add an **NDI Source** showing this computer's OBS output, with its audio off. Above that, add the existing **LocalVocal Subtitles**.
3. Hide **LocalVocal Subtitles** in your other scenes.
4. In **Tools > Scripts** click **+** and add `obs/live-view-captions.lua`.

The script's panel in **Tools > Scripts** then has:

- **Display** and **Open Live View**: opens the projector, or brings it back. It replaces any projector already on that display.
- **Show captions in Live View**: turns the projector's captions on or off.
- **Hide captions while these scenes are live**: for example, worship scenes that show lyrics. The change comes when the transition ends.

### An on/off button in the main window

With the caption server installed, a **Captions** button can sit under **Start Streaming** and **Start Recording**. It switches the captions in Live View only; phones keep theirs.

1. In OBS choose **Docks > Custom Browser Docks**, and add `Captions` with the address `http://localhost:8080/control.html`.
2. Drag the new panel below **Controls**.

It works only on the captioning computer. **Hidden for this scene** means captions are on, but the live scene hides them. **Not connected** means the script or the caption server is not running, or their caption folders differ (**Folder of the caption file** in the script's panel).

Never put Live View itself on Program: it would show itself, and the captions would be in the stream. If you run setup again, choose only Live View when it asks about scenes.

## Other options

| Command | What it does |
|---|---|
| `node obs/setup.js --list` | Shows the current setup and graphics devices; changes nothing |
| `--model turbo`, `--model small` | More accurate than the standard `base` model, but need a faster computer |
| `--pace steady`, `--pace fast` | How captions appear; see below |
| `--gpu auto`, `--gpu cpu`, `--gpu 0` | Where speech recognition runs |
| `--prompt "Yahweh, Habakkuk"` | Names and terms to expect. Best left out: in tests, general lists did not help with names, and sometimes added words nobody said or got stuck repeating a phrase. `--prompt ""` removes one |
| `--install yes`, `--install no` | Installs a missing LocalVocal without asking, or skips that check |
| `--obs-dir PATH` | The OBS program folder, if setup cannot find it |
| `--audio "Mic 2"` | Which microphone, if OBS has several |
| `--caption-file PATH` | Where captions are saved; give the web server the same path in `CAPTION_FILE` |
| `--caption-while-muted` | Keeps captioning a muted microphone |

If you run setup with options, name the scenes too, or it will ask.

### How captions appear

- **steady** (the default) adds the new words every 3 seconds and keeps two lines on screen. Words at a 3-second cut are sometimes misheard, because the cut can fall inside a word.
- **fast** (LocalVocal's own settings) shows guesses while a sentence is being spoken and then corrects them, so the text changes a lot.

Setup keeps pace settings you changed in OBS unless you give `--pace`. To adjust the 3 seconds, open the LocalVocal filter in OBS and change **Segment duration**: longer gives fewer misheard words but later captions. Setup also hides notes such as `[BLANK_AUDIO]` that the speech model writes in silence.

## If something is wrong

- **No captions anywhere:** check the mute button first. Then run `node obs/setup.js --list`: if it says LocalVocal is `NOT INSTALLED`, close OBS and run setup again. Then open **Tools > Scripts** and check that `captions-heartbeat.lua` is listed.
- **OBS was started in Safe Mode:** captions are off. Close OBS and open it normally.
- **Captions fall further and further behind:** the computer is too slow for the model. Use `--gpu auto`, or a lighter model (`small`, then `base`).
- **Setup says LocalVocal is already on another source:** remove that LocalVocal filter in OBS. A filter on a microphone inside one scene stops when you leave the scene.

## How it works

- LocalVocal is a filter on a *global* audio device. Global devices are active in every scene; LocalVocal stops when its input is not on air. If OBS has no global microphone, setup adds **Captions Audio**, which feeds only the captions and is not heard in the stream or recording.
- LocalVocal adds each finished sentence to the end of `live-captions/captions.txt` in your home folder and never empties the file. You can delete it while OBS is closed.
- `captions-heartbeat.lua` writes `obs-status.json` next to it every 2 seconds, so the web server knows OBS is open and where this session's captions begin.

### After a crash or power cut

OBS normally stops at a "Crash Detected" question the next time it starts, and captions would wait until somebody answered. The script prevents that by deleting the marker file OBS checks (`run_*` in OBS's `.sentinel` folder).

The trade-off is that OBS no longer offers Safe Mode after a crash. If OBS will not start properly, start it with `--safe-mode`. Error messages shown when OBS really crashes are not affected.

The question can still appear if OBS crashes before its scripts load, or while using a scene collection without captions. Choose **Run in Normal Mode**.
