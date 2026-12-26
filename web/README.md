# MattCut Web

The Tonalette site uses a shared password for the editor and review. Sign in online once per browser session, which lasts up to seven days. **Help > Log out** ends access to both. Local drafts stay in the browser profile. Use separate browser profiles on shared computers. Self-hosted builds and desktop apps work independently.

Open [MattCut](https://tonalette.com/mattcut/) in current desktop Safari on macOS or Chrome on macOS or Windows. The built-in Teton Sunrise example is immediately playable with Space. Open **Projects** next to Undo for a new project, another browser draft, the sample, or a portable project file. On a narrow screen use the project name for the same menu.

## Check a browser

Open [Browser check](https://tonalette.com/mattcut/?check=1) on the computer you plan to use and select **Run check**. Keep the tab visible. MattCut imports a sample video, photo and soundtrack, cuts on a beat, adds a caption, saves and reopens a temporary project, mixes audio and exports a two-second 720p video. It checks playback and decodes the sound. Press play and unmute to hear the result.

The test uses a separate temporary database and leaves your drafts closed. **Copy results** lets you share the text yourself. It does not test camera permissions, speech models, long projects or every codec. Try current desktop Chrome if your browser cannot complete a step.

## Import and record

- The folder icon beside **Import** adds videos and images from a folder and its subfolders in natural filename order. Hidden files and folders are skipped. Use **Import** for individual files, soundtracks and subtitles.
- Choose **Media > Record media** to capture a screen, window, tab, camera or screen with a camera inset. Pick an optional microphone. For shared sound, enable it both in MattCut and in the browser picker if offered. Available sources depend on the browser and OS.
- When a file cannot be added, a dialog names it and the reason, for example a codec that this browser cannot play. The other files are added as usual. A video whose sound cannot be decoded is added without sound.
- After granting access, wait for the three-second countdown. Stop to review the recording. Download a copy, save to a file where supported, retake or add it to Media. Save before leaving the review if you want to keep the take. All recording and processing happen in the browser.

## Automatic captions

Open **Text > Caption templates** to search six styles and preview them. Choose a preset before creating captions or importing LRC lyrics. For an existing caption, select it and use **Apply to selected caption**. Under **Appearance**, control outline, shadow, letter spacing and line spacing separately. Copy the style to selected lines in **Manage captions**. Portable projects and rendered movies preserve appearance. SRT carries timing and text only.

Import footage with speech or a voice recording. Open **Text > Auto captions**, choose the source and language, then choose **Generate captions**. Selecting a single source isolates it from the rest of the mix, even when muted. Full timeline mix uses the audible levels and fades. You can keep or replace existing captions without removing titles.

The default [Whisper Base](https://huggingface.co/Xenova/whisper-base) loads about 80 MB plus runtime files on first use. Choose [Whisper Tiny](https://huggingface.co/Xenova/whisper-tiny) for faster recognition with a smaller download (about 66 MB including the runtime). Both run with WebAssembly on the device. See the [small English accuracy benchmark](test/speech-accuracy.md). Source audio and text stay local. After the editor and speech files finish caching, reopen the same [editor URL](https://tonalette.com/mattcut/) offline in that browser. Storage eviction, private browsing or disabled service workers can require another download. See [speech credits](public/speech/notices.txt).

For simultaneous voices, choose **Speaker recording > Separate tracks** and select one audible recording per speaker, or use **Split stereo** with one microphone on each channel. Labels follow the recordings. Keep both cues when their times overlap. A single mixed recording can lose words or assign the wrong speaker. Splitting ordinary stereo music does not separate the voices.

In **Manage captions > Review captions**, filter for overlapping times, possible English fillers or translations whose original text has changed. Check the wording and timing before publishing. Click a caption to edit or split it at the playhead. Use **Manage captions** to select lines, replace words, copy the active style or export timed TXT and WebVTT. The down arrow beside **Titles & captions** exports SRT. The up arrow imports SRT, ASS, LRC, WebVTT and timed TXT. Import brings in text and timings. Source styling may differ.

## Speakers and translation

In **Text > Auto captions**, select the spoken language and optionally enable speaker identification or translation. For existing captions, use **Text > Speakers** or **Text > Translate**. Imported subtitle files can be translated without a recording.

- Speaker identification groups similar voices by caption. Choose automatic grouping or a known speaker count. Each cue can have one speaker. Split mixed cues first, and review short or overlapping lines. Assign a cue to a different speaker or use **Rename all** to name every instance of the same speaker. Show or hide names in the output. The first multi-speaker run loads about 42 MB. See [model credits](public/speakers/NOTICE.txt).
- English-to-Chinese and Chinese-to-English use local OPUS-MT models, about 120 MB for each direction, plus the shared runtime. Select the spoken language explicitly for translation during generation. Other language pairs are available for existing captions when Chrome provides an on-device translator. Chrome may download language packs. See [translation credits](public/translation/credits.txt).
- **Preview and export** switches between original, translated and bilingual captions. The setting applies to video and subtitle downloads. The portable project retains the original and one translation per cue. Repeating translation replaces that translation. If the source changes, review the translation before export.

## Edit a video

Select a shot, open **Clip > Color** and browse Natural, Film or Black & white. Search by name and preview each look on the clip's poster frame. **Filter intensity** at 0% keeps your manual adjustments alone. At 100% the full preset is added. Brightness, hue, exposure, contrast and saturation remain editable.

- Under **Projects**, choose the duration of newly added photos and the number of frames to jump. Existing shots keep their lengths.
- Use the bookmark button on the timeline to name, color, visit or remove markers. Right-click a marker to edit it. Markers are independent of music beats.
- Use **Clip > Canvas background** to choose a solid color, blurred video, a picture or a pattern. Set framing to Fit to see the background around a differently shaped clip. Flip either axis or set a blend mode on an overlay. A chosen background picture is embedded at a reduced size in the project.
- Drop sources into Media. A fresh project places videos and images end to end. Importing footage over the untouched demo replaces the sample sequence and bundled music. Importing your own song preserves manual cuts. The first song is the beat soundtrack. Use Audio to add independent tracks.
- Click a shot to select it. Set the working resolution and frame rate in **Projects**. Use the Clip inspector for source in, length, playback speed, framing, color, opacity, crop, rotation and alignment. Drag or resize on the paused monitor. Set the canvas ratio and the preview quality above the preview. Preview quality changes only what you see while editing. Export always uses its own resolution. Animate position, scale, opacity or rotation with keyframes. Shorter sources loop if a shot extends past available footage.
- Move a cut between adjacent shots by dragging its handle. **Snap** lets cuts, edges and dragged items stop at the playhead, other items, markers and beats. Use the arrow controls to reorder full shots. A shot lock preserves timing during recuts. A video track lock prevents timing edits to the primary sequence.
- Click the layers icon on a thumbnail to place it above the main video at the playhead. Use Send back and Bring forward to change drawing order. The camera audio of an imported video layer can be muted from Audio.
- In Audio, set clip volume, mute or extract the original sound, add multiple local audio tracks, split and retime tracks, set fades, or record from the microphone. Recording starts only after the user presses Record and permits microphone access. Stop recording before switching tools.
- In Text, create titles or captions and edit their style and timing. The video export burns all visible text into the picture.
- Beat Cut can rearrange unlocked shots to the song. Choose 1, 2, 4 or 8 beats, emphasis and shot lengths. Bass accents and energy changes come from signal analysis. They do not identify lyrics or verse/chorus structure. Use Recut to beat to apply. Choose a transition for the edit, or override the incoming transition on individual shots. Click **Preview transition** to play across a selected cut.
- Export renders the composition at 480, 720, 1080, 1440 or 2160 on the short edge, with 24, 25, 30 or 60 fps. Sizes the browser cannot encode in the chosen format are marked **not supported here**. **Encoder** chooses between the graphics card and the processor and is remembered on the device. Choose MP4, MOV or WebM and an automatic or custom bitrate. Automatic format prefers H.264/AAC in MP4 and tries VP9/Opus in WebM when needed. Save the finished download. Save audio as WAV renders the mix separately.

## Work with tracks

- Titles, captions, overlays and sounds each have their own tracks. A higher track is drawn over a lower one, and text is drawn over all pictures. The buttons beside a track hide, mute or lock it. Two items on one track never overlap. An item that lands on an occupied place goes to a new track.
- While **Main track magnet** is on, the main track closes its gaps, and a dragged shot goes in at the nearest cut. Turn it off to leave gaps, which show the canvas background.
- Drag an item in time or to another track of its kind. Drop it between two rows for a new track. Shots can move between the main track and overlay tracks. Drag either edge to trim. Escape gives a drag up.
- Hold Ctrl or Command and click to select several items. Hold Shift and click to select everything between two items, or draw a box on an empty place. **Group** keeps items together. Right-click an item, or choose **More**, for every command.
- **Linked items** chooses whether titles and captions, sound and overlays move with the shot in which they start. If that shot is deleted, its linked items are deleted as well.
- **Split** cuts the selection at the playhead. The **Blade** cuts where you click, and with Shift through all unlocked tracks. **Ripple trim** also moves the later items on that track.
- **Copy attributes** and **Paste attributes** carry a look, sound settings, speed or text style over to other items.
- The wheel scrolls through the rows, or through time when all rows fit. Shift and the wheel scroll through time. Ctrl or Command and the wheel zoom. **Preview under pointer** shows the time under the mouse without moving the playhead.
- On a touch screen, tap to select and drag a selected item to move it. **More** contains Select all.

### Freeze, scenes and sync

- **Freeze frame** puts the picture at the playhead into the timeline as a still of three seconds, with the look of the shot. The shot is split there and everything later on its track moves. The still is saved in the project's media as a PNG in the size of the source.
- **Split at scene changes** reads every frame of the selected shot and looks for hard cuts. Choose the sensitivity, check the number and choose **Split**. A camera flash can count as a cut. Cross-fades and fast pans do not, but a cut right beside a fast pan can be missed at Low.
- **Sync by sound** lines up several recordings of one event. Select at least two videos or audio items and choose it in the panel or under **More**. The selected main shot stays in place, or else the item that starts first. Put other cameras on overlay tracks, and set the speed to 1x first. An item without a clear match stays where it is. The clocks of two devices can drift apart in long recordings. Sync finds one shift for the whole file and does not stretch the sound.

### Compound clips

- **Make compound clip** turns the selected items into one clip that you trim, move and style like a shot. Selected shots of the main track must follow each other, and everything else must lie within their time. Compound clips can be nested up to 4 levels.
- **Open compound clip**, a double-click or Enter shows its own timeline. **Back to** above the timeline leaves it. When its length changes, shots that showed all of it take the new length. Both halves of a split compound clip share one timeline. A copy gets its own.
- **Break apart compound clip** puts the items back, cut to the part that was shown. Set the speed to 1x first. The clip's own look, keyframes and sound settings are removed.
- Background blur and beat zoom treat a compound clip as one picture, and the incoming transition applies to the whole picture of the compound. At its end, a transition goes on with the last main shot inside.
- Freeze frame, Split at scene changes, Sync by sound, Extract audio and replacing media work inside a compound clip, not on it.

### Switch between cameras

- Select two to nine videos of one event and choose **Make multicamera clip**. Line them up by their sound or by their place on the timeline, and choose the camera whose sound is heard. Set the speed to 1x first.
- **Angles** above the preview shows all cameras beside the program. When stopped, click an angle or press 1 to 9 to change the part under the playhead. Hold Shift to cut there and change only what follows.
- During playback the same keys switch at once. The switches become cuts when playback stops, in one undo step. Escape stops and throws them away. After the last switch, that angle stays until playback stops.
- The cuts are ordinary cuts: drag them or add transitions. The sound runs on without a break. **Clip** has the angle of a part and the camera for the sound.
- Open the clip to line a camera up by hand, trim it or change its color. The track of an angle in use cannot be removed. Breaking a part of a multicamera clip apart brings back the shown camera and the one with the sound.

### See the picture better

- **Preview zoom** enlarges the picture without changing its resolution or the export. Hold Ctrl or Command and turn the wheel, or use two fingers. Scroll an enlarged picture with the wheel, the middle mouse button, one finger or the arrow keys.
- **Rulers and guides** adds lines that help you place things. Drag one out of a ruler, or add it from the menu. A focused guide moves with the arrow keys, by 10 pixels with Shift, and Delete removes it. Guides belong to their timeline and are never exported.
- **Layout** gives more room to the media, to the timeline, or to a tall preview. It is hidden in narrow windows.

### Play heavy projects smoothly

- A **preview copy** is a small version of a video that only the preview shows. The gauge button on a thumbnail makes it, shows how far it is, and removes it again. It is there for videos whose short edge is above 540 pixels, and always in view on large ones: more than Full HD, or more than 40 Mbps. Other editors call it a proxy. Transparent videos cannot have one.
- **Smooth playback** above the preview renders the timeline ahead in parts of 5 seconds, or only the selected part. Lines on the ruler show what is ready. An edit that changes a picture makes its part invalid, and undo brings it back. Parts are used while the video plays forward. A stopped preview, scrubbing and the angles are always drawn live.
- The work waits during playback, recording and export. **Cancel** stops all of it.
- Export, freeze frame, scene changes and sync always read your originals. With the preview quality **Full** the preview does too.
- Copies and rendered parts lie in the browser's private storage, not in the project. The files used longest ago go first when the limit is reached.

Projects from earlier versions are upgraded in a copy when you open them. The original stays under **Projects > Originals from before the update**. Earlier versions of MattCut cannot open files saved in the new format.

## Settings

**Settings** at the top has four sections. They are kept on the device, not in the project.

- **Playback**: hear a short piece of the mix while you move the playhead, and choose the output device. Browsers hide the names of devices until you allow the microphone. MattCut stops the microphone at once. Browsers that cannot choose a device use the system's.
- **Performance**: make preview copies when you ask or automatically for large videos, set the storage limit from 2 to 50 GB, and remove all copies or rendered parts. It also names the graphics card that draws the video.
- **New projects**: ratio, resolution, frame rate, still duration, frame jump, magnet and linked items for projects you create from now on.
- **Shortcuts**: search a command, choose **Change** and press the new keys. A command has one key. Undo, redo, cut, copy, paste, select all, delete and a few others are fixed. In the browser some keys, such as Ctrl+T, belong to the browser.

## Organize projects

- **Projects** lists every draft with its last change. **Duplicate** beside a draft saves a copy without opening it. **Delete** moves it to **Recently deleted**, where it can be restored for 30 days. **Delete forever** and **Empty** free the storage at once. Files in a drafts folder and saved .mattcut files are never deleted. A deleted draft that is still open in another tab comes back when that tab saves it.
- The desktop app keeps the earlier state of a project before the first change by a command, and again before a command when you edited the project in the window in between or the newest version is 24 hours old. A restore keeps the state before it too. The newest 3 stay for up to 30 days. **Versions** in the Projects dialog lists them, and **Restore** puts one back, which Undo takes back.

- Open **Projects** to start from a template. Replace the shots and adjust framing in each slot. Click the timeline name to create, duplicate, rename, switch or delete timelines that share the media bin.
- **Media > Linked media** can reference local originals without copying them into browser storage. Restore permission or relink moved files from a folder. MattCut checks the file contents before accepting a match.
- **Projects > Choose drafts folder** also writes portable copies of the current and future drafts to a local folder. These include original media and can be large. Check the folder save status before leaving. Stop folder saves to disconnect. Existing files remain. Folder and direct-save controls require a browser supporting the file system pickers.

## Hand off a project

Choose **Projects > Save file** and send the resulting .mattcut file yourself. It contains the original media, including unused bin items and original camera sound even when muted. To share only the finished cut, use Export. A recipient can drag the project onto MattCut or choose **Projects > Open file**. The editor creates a separate draft. Changes stay on that device until the recipient saves and returns a new copy.

The portable format consists of a magic header, a big-endian manifest length, UTF-8 JSON, then uncompressed file slices. It includes still previews for unsupported video. A still preview is labeled and blocks rendering that video until the source is relinked. The circular-arrow button by a filename replaces that source throughout the project.

## Shortcuts

These are the defaults. Change them in **Settings > Shortcuts**.

| Keys | Action |
| --- | --- |
| Space | Play or pause |
| J / K / P | Play backward silently, pause, play forward |
| Home / End or Command + Left / Right | Start or end of timeline |
| Alt or Option + Left / Right | Jump by the configured number of frames |
| Alt or Option + Up / Down | Previous or next marker |
| Left / Right | Step one frame |
| Shift + Left / Right | Jump between cuts |
| B, or Ctrl or Command + B | Split the selection |
| Ctrl or Command + Shift + B | Split all tracks |
| Shift + F | Freeze frame |
| = / - / 0 | Zoom the preview in or out, fit it |
| A / C | Select tool, blade |
| [ / ] | Trim start or end to the playhead |
| Q / W | Ripple trim start or end |
| L | Lock or unlock the selection |
| V | Disable or enable the selection |
| , / . | Move the selection by one frame |
| Shift + , / . | Move the selection by the configured number of frames |
| Alt or Option + Shift + Up / Down | Move the selection to the next track |
| Ctrl or Command + A | Select all |
| Ctrl or Command + click, Shift + click | Add or take out an item, select everything between two items |
| Ctrl or Command + G | Group, with Shift ungroup |
| Alt or Option + G | Make compound clip, with Shift break apart |
| Enter | Open the selected compound clip |
| 1 to 9 | Switch to an angle while the angles are shown, with Shift cut there |
| Menu key or Shift + F10 | Open the item menu |
| Delete or Backspace | Delete the selection |
| S | Preview under pointer |
| Ctrl or Command + wheel, Shift + wheel | Zoom, scroll through time |
| M | Toggle beat on music, otherwise toggle marker |
| Shift + M | Toggle timeline marker |
| Ctrl or Command + C, X, V, D | Copy, cut, paste or duplicate the selection |
| Ctrl or Command + Alt or Option + C, V | Copy or paste attributes |
| Ctrl or Command + Z | Undo |
| Ctrl + Y, or Ctrl or Command + Shift + Z | Redo |
| Ctrl or Command + S | Save portable project file |

## Browser and storage limits

MattCut loads static assets, sample footage and media code from the site. Imported media, decoding, audio mixing, compositing and encoding stay inside the browser. There are no editor accounts, remote rendering jobs or cloud draft sync.

Drafts use IndexedDB. Clearing site data, storage eviction or running out of quota can remove or prevent saves. Watch the save indicator and keep project backups. Browser and device codecs determine media compatibility. H.264 MP4, JPEG, PNG, WAV and MP3 are good starting formats. The preview and export draw with WebGL 2, so graphics acceleration must be available. Export runs in a background worker and writes the video to the browser's private storage, so it needs free disk space for the whole file. The browser can limit that space. The file is removed when you close the export panel, or at the next start if the page was closed first. Where private storage is unavailable, the encoded video stays in memory. The app always holds decoded audio in memory, so very long edits can exceed browser limits. WebKit on Windows is suitable for testing layout and timeline logic but lacks Web Audio and video encoders. Native macOS Safari export has not been verified.

When a command writes a file, these limits apply. The file gets its name only when it is complete. Until then its name is 22 characters longer, so a path close to 260 characters can fail on Windows. On a disk without hard links, such as exFAT, do not let another program write the same file at the same time. It could be replaced. The file passes through the Downloads folder for a moment while it is written.

Speaker labels apply to the current timeline. Translation applies to caption text only.

## Develop and verify

From the project root in PowerShell, with Node and npm installed, run the following.

```powershell
npm --prefix web ci
npm --prefix web run dev
```

Open [the local editor](http://127.0.0.1:5173/mattcut/). In another terminal run the test suites. The browser suites use Playwright with its Chromium headless shell and WebKit installed. Test output goes to .audit.

```powershell
npm --prefix web test
npm --prefix web run build
$env:NODE_PATH = npm root -g
node web/test/offline-rollout.cjs
node web/test/offline-signout.cjs
node web/test/browser-check.cjs http://127.0.0.1:5173/mattcut/
node web/test/markers.cjs http://127.0.0.1:5173/mattcut/
node web/test/capture.cjs http://127.0.0.1:5173/mattcut/
node web/test/canvas-fill.cjs http://127.0.0.1:5173/mattcut/
node web/test/studio.cjs http://127.0.0.1:4173/mattcut/
node web/test/editor.cjs
node web/test/settings.cjs http://127.0.0.1:5173/mattcut/
node web/test/linked.cjs http://127.0.0.1:5173/mattcut/
node web/test/draft-folder.cjs http://127.0.0.1:5173/mattcut/
powershell -NoProfile -File web/test/speech-fixtures.ps1
node web/test/speech.cjs http://127.0.0.1:5173/mattcut/
node web/test/dialogue.cjs http://127.0.0.1:5173/mattcut/
node web/test/webkit-workers.cjs http://127.0.0.1:4173/mattcut/
node web/test/overlap.cjs http://127.0.0.1:4173/mattcut/
node web/test/color-filters.cjs http://127.0.0.1:4173/mattcut/
```

The capture suite simulates devices and permissions. The canvas suite requires the Vite development server and FFmpeg to inspect exported pixels. The speech fixtures use the local Windows Zira and David voices and FFmpeg. Set ASR_OFFLINE=1 for a production build served over HTTPS or localhost to test offline reload, recognition and export. The development server does not install an offline worker.

The overlap test loads two simultaneous microphone tracks, exports timed SRT and checks the overlap review filter. It then disconnects the browser and repeats with a split-stereo WAV. Run this test against a production build with an active service worker.

The WebKit worker test uses the same four-line fixture and checks recognition, alternating speaker labels and both bundled translation directions. It feeds decoded samples straight to the workers so the test also runs on WebKit builds without Web Audio. Run it against the intended host to test that host's HTTP headers. To check native Safari, also use a fresh Safari automation window to import a local clip with speech, generate bilingual captions with speaker detection, save, reopen and export.

Only one full run of the browser or desktop tests in e2e goes at a time on a PC. A second one stops at once and names the first. Beside a full run, start a smaller one with its own E2E_PORT and E2E_RUN.

To time a long 4K export on Windows, build the editor and run `node web/scripts/measure-export.mjs both 10`. It makes a 10 minute 3840 x 2160 clip with FFmpeg, exports it in the Chromium headless shell and in the desktop app, and prints the time, memory, file size and probe results. It needs the packages of `e2e` and `desktop` and about 10 GB of free disk space.

Pass an editor URL as the last argument to check a deployed build in isolated browser contexts. The tests exercise the sample, real file imports, editing, portable transfer, IndexedDB recovery, SRT and WAV downloads, mixed layers, and video rendering. The portrait test disconnects the network after loading the export module.

### The session and its commands

`src/session.ts` holds the open project with its history and its saving, without React. The interface reads it and passes it every edit together with the project that the edit was made from. All edits go through `advance`, which has the rules for locked items, tracks and compound clips. `revision` grows with every change.

Edits that also have a name on the command line are entries in `src/commands`. Buttons and keys run them with `session.run(name, values)`, so there is one place for the logic. To add a command:

1. Add an entry to the file of its subject and to the list there. A new file goes into `src/commands/index.ts`.
2. Give it a sentence, an example and its parameters. The checks, the parser and the help come from these.
3. Write `apply` without side effects. It gets the project and the values and returns the new project with the ids it made or changed. Files are read before that in `load`, which does not see the project. Refuse with an `Error` for a rule of editing, or a `CommandError` with a code for wrong use.
4. Call it from the interface with `act` in `src/App.tsx`, which only sets the selection, the panel, the playhead and the message.
5. Test it in `test/commands.test.ts`. The help and the state are compared with the texts in `test/saved`. After a change that is meant, run the tests once with `UPDATE_SAVED=1` and read the difference in git.

A command that works on the library goes into `libraryCommands` in `src/commands/library.ts`, and `src/commands/page.ts` carries it out. Test it in `test/library.test.ts`.
A command that writes a file goes into `outputCommands` in `src/commands/output.ts`, has `write` in place of `apply` and takes the shared `details`. Test it in `test/output.test.ts`.
`test/command-line.test.ts` compares both kinds with `test/saved/commands.json`.

### Hosting the caption workers

Serve the following JavaScript entry points with a policy that permits their same-origin module imports. WebKit checks these imports against `worker-src`. Setting it to `'none'` on these responses prevents all three tools from starting.

- `/mattcut/speech/recognize.js`
- `/mattcut/speakers/identify.js`
- `/mattcut/translation/translate.js`

```http
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'
```

Keep this policy scoped to the worker scripts. Serve WebAssembly as `application/wasm`. The offline installer refreshes the three entry points when the build changes, including their response headers, while keeping the versioned model caches. After changing headers alone, release a new offline manifest version so browsers with the previous policy refresh it.
