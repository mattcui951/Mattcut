# MattCut

[Download the desktop app](https://github.com/mattcui951/Mattcut/releases/latest) · [Editing guide and tests](web/README.md)

MattCut is a local-first video editor built with React, TypeScript, Web Audio, WebGL 2 and WebCodecs. Press Space to play the sample or open **Projects** to start an edit.

Local development builds and the downloadable Windows and Mac apps work without a password. Video processing, caption generation and rendering run on the device.

- Import folders or record your screen, camera or both. Review takes before adding them to the timeline.
- Cut, trim, arrange and retime shots across timelines with named markers, layered visuals, blend modes, custom backgrounds, keyframes and transitions.
- Use as many video, title, caption and sound tracks as you need. Hide, mute or lock each one. Select, group, link, copy and move several items together.
- Make several items one compound clip, open it to edit inside and break it apart again. Line up to nine cameras up by their sound and switch between them live or by hand.
- Zoom the preview, place guides, freeze a frame, split a shot at its scene changes, and line cameras and recordings up by their sound.
- Set your own keyboard shortcuts, workspace layout and defaults for new projects. Hear the sound while scrubbing and choose the output device.
- Play heavy projects smoothly with small preview copies of large videos and parts of the timeline that are rendered ahead. Export always reads the originals.
- Duplicate projects, and restore deleted ones for 30 days.
- Mix original sound, local music and microphone recordings. Snap cuts to beats.
- Search color filters with clip previews, blend them with manual adjustments, and customize caption templates, outlines, shadows and spacing.
- Transcribe speech, group voices and translate timed captions on the device. Edit speaker names, original text, translations and timings. Burn captions into a movie or export SRT, WebVTT and timed text.
- Save portable projects, export MP4, MOV or WebM from 480p to 4K, and render WAV audio. Encoder support varies by browser and computer.

## Desktop downloads

[Download the Windows x64 installer or universal Mac disk image](https://github.com/mattcui951/Mattcut/releases/latest). The desktop app includes the editor, demo and speech, speaker and English/Chinese translation models. It opens them locally without a server. See the release notes for signing status and any platform warnings.

While open, the desktop app checks GitHub for stable releases at startup and every 30 minutes. Use **Help > Check for Updates** to check manually. Choose whether to open the download page. The web editor checks its own site for updates and lets you reload after saving. Neither version restarts an edit automatically.

The **Performance** menu of the desktop app turns the graphics card off for drawing or for decoding video, in case its driver causes trouble. Each change needs a restart.

To build the desktop app, build the web version first, then run `npm --prefix desktop ci`, `npm --prefix desktop test` and `npm --prefix desktop run build:win` on Windows or `npm --prefix desktop run build:mac` on macOS with a Developer ID Application certificate. The Mac build creates a universal app. Notarization is a separate release step.

## Run locally

Use Node.js 22.12 or later, npm and current desktop Chrome or Safari. From the repository root run

```sh
npm --prefix web ci
npm --prefix web run dev
```

Open [localhost:5173/mattcut/](http://127.0.0.1:5173/mattcut/). The first development start or build prepares about 430 MB of pinned model and runtime files. Keep the network available for that step. The download scripts check model sizes or hashes and can resume from completed files.

```sh
npm --prefix web test
npm --prefix web run build
npm --prefix web run preview
```

Serve the contents of `web/dist` at `/mattcut/` over HTTPS or localhost. Use the MIME types for JavaScript modules and WebAssembly, including for .mjs and .wasm files. If you set a Content Security Policy, follow the [Safari worker hosting instructions](web/README.md#hosting-the-caption-workers). The production build enables offline caching. No application server, login or API key is required.

## Edit from the command line

People and AI agents can edit projects with commands. No window needs to be open. Without one MattCut runs hidden, and ends by itself 10 minutes after the last command or at once with `quit`.

For now the command runs from the project folder, where it has projects of its own and does not see those of the installed app. The installers do not set it up yet. The macOS part has not been tried on a Mac yet. After `npm --prefix web ci` run

```sh
npm --prefix desktop ci
npm --prefix web run build
```

Then on Windows run

```bat
desktop\bin\mattcut help
```

On macOS and in Git Bash run

```sh
desktop/bin/mattcut help
```

The examples here and in the help write `mattcut` for this path.

```sh
mattcut project new "Summer trip"
mattcut import beach.mp4 --media-only --project "Summer trip"
mattcut state --project "Summer trip"
mattcut add --media a1b2c3d4 --from 2 --to 5.5 --project "Summer trip"
mattcut frame --at 1.5 --out look.png --project "Summer trip"
mattcut export --out trip.mp4 --project "Summer trip"
```

`state` shows the id that `add` needs. `mattcut help <command>` explains each command, and `--json` gives an answer for programs. To add a command, see [The session and its commands](web/README.md#the-session-and-its-commands).

## Privacy and limitations

The browser requests static files and model weights on demand. Project media, voice analysis and caption text stay on the device. Extra language pairs may use the browser's on-device translator and its language packs. The editor has no cloud sync. Keep a portable backup before clearing site data.

Speaker labels group similar voices within the selected audio. They can be wrong, especially when people speak over each other. For isolated microphones, use Separate tracks or Split stereo to keep simultaneous lines. Review translations before publishing.

## Credits

[Demo footage and music](web/public/demo/credits.txt) · [Transcription](web/public/speech/notices.txt) · [Speaker models](web/public/speakers/NOTICE.txt) · [Translation models](web/public/translation/credits.txt)

## Licence

You may use the MattCut app for free, at home or at work. The source code is public to read, but not to reuse. See [LICENSE](LICENSE) and the [terms](https://mattcui.com/terms/).
