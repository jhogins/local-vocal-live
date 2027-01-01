# Captions in OBS

Once set up, captions run the whole time OBS is open. You do not need to stream or record. Subtitles appear only in the scenes you choose; people's phones get the captions in every scene.

## Before the service

1. Open OBS.
2. Check that the microphone is not muted in OBS. **A muted microphone means no captions.**
3. Say a few words in a scene that shows subtitles. They should appear within a few seconds.

Anything the microphone hears while OBS is open goes to people's phones, including conversations before and after the service. Mute the microphone in OBS when that should not happen.

## Set up a computer (once)

You need [OBS Studio](https://obsproject.com), [Node.js](https://nodejs.org) 18.3 or newer, and [LocalVocal](https://github.com/royshil/obs-localvocal/releases). On a PC with an NVIDIA card, install the LocalVocal download with `nvidia` in its name and the latest NVIDIA driver. Otherwise use `generic`.

1. Open OBS once, finish its first-time questions, and create your scenes. Then **close OBS**.
2. Open a terminal in this project's folder and run:

   ```
   node obs/setup.js
   ```

3. Type the numbers of the scenes that should show subtitles.
4. Open OBS. The first time, LocalVocal downloads its speech model, which needs internet.

**With an NVIDIA card**, there is one more step, because LocalVocal uses the processor unless told otherwise. After step 4, close OBS and run this, with your own scene names:

```
node obs/setup.js --scenes "Sermon,Welcome" --gpu auto
```

Setup prints which graphics device it chose. `auto` uses NVIDIA's CUDA if LocalVocal finds it, and otherwise the same card through Vulkan, which needs nothing extra.

**To use CUDA** when `node obs/setup.js --list` shows only Vulkan: close OBS, then copy `cudart64_12.dll`, `cublas64_12.dll` and `cublasLt64_12.dll` from `obs-plugins\64bit` to `bin\64bit` in the OBS program folder (usually `C:\Program Files\obs-studio`; Windows asks for an administrator). Open and close OBS once, then run the `--gpu auto` command again. This worked with a portable OBS 33.1.0 and LocalVocal 0.6.2. After updating or reinstalling OBS or LocalVocal, check `--list` again.

### Which speech model

On a computer with an NVIDIA card, try `--model turbo` first, then `small`, then `base`. Keep the first one that doesn't fall behind while someone talks for at least five minutes, with streaming on if you stream. Without an NVIDIA card, start with `base`; it may still fall behind on a laptop.

| Model | Download | Extra graphics memory | Words that differed from YouTube's captions |
|---|---|---|---|
| `turbo` | 1.6 GB | about 2.3 GB | 3.5% |
| `small` | 465 MB | about 1.2 GB | 4.3% |
| `base` | 141 MB | about 0.6 GB | not tested on the same audio |

These are from an RTX 4070 Ti with CUDA, where all three kept up; a slower card may not. Turbo and Small each captioned 40 minutes from five sermons, once. YouTube's captions are made by a machine too, and results change from run to run, so treat small differences as no difference.

Setup saves a copy of your scenes first and prints where it is. To undo everything, close OBS and put that copy back under its original name. If you move this project's folder, run setup again.

Setup works on the scene collection OBS used last. If you use several, run it for each one with `--collection "Name"`.

## Choose which scenes show subtitles

- **Hide them in one scene:** select the scene and click the eye next to **LocalVocal Subtitles**.
- **Add them to a scene:** under Sources click **+**, **Text (GDI+)**, **Add Existing**, **LocalVocal Subtitles**.
- **Choose again from a list:** close OBS and run `node obs/setup.js`.

Keep LocalVocal Subtitles in at least one scene, hidden if you like. If it is in none, LocalVocal puts it back in whichever scene is open.

You can move, resize and restyle the subtitles in OBS. Setup will not change them back.

## Other options

| Command | What it does |
|---|---|
| `node obs/setup.js --list` | Shows the current setup and graphics devices; changes nothing |
| `--model turbo`, `--model small` | More accurate than the standard `base` model, but need a faster computer |
| `--gpu auto`, `--gpu cpu`, `--gpu 0` | Where speech recognition runs |
| `--prompt "Yahweh, Habakkuk"` | Names and terms to expect. Best left out: in tests, general lists did not help with names, and sometimes added words nobody said or got stuck repeating a phrase. `--prompt ""` removes one |
| `--audio "Mic 2"` | Which microphone, if OBS has several |
| `--caption-file PATH` | Where captions are saved; give the web server the same path in `CAPTION_FILE` |
| `--caption-while-muted` | Keeps captioning a muted microphone |

If you run setup with options, name the scenes too, or it will ask.

## If something is wrong

- **No captions anywhere:** check the mute button first. Then open **Tools > Scripts** and check that `captions-heartbeat.lua` is listed.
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
