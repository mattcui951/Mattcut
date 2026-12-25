# Local caption accuracy check

Run from `web/` with Playwright, its Chromium headless shell, and the existing `.audit/mic-test.wav` and `.audit/dialogue.wav` fixtures.

```sh
npm run models
npm exec -- vite --host 127.0.0.1 --port 5191 --strictPort
```

In a second terminal, run `node test/speech-accuracy.cjs http://127.0.0.1:5191/mattcut/`. Add `--tiny` to test Tiny alone. The check uses the production audio preparation, speech worker and caption formatting in a clean context of the headless shell. It checks model requests, same-origin GET-only traffic and cue timing bounds. Single-digit numerals and their spoken equivalents count as the same word.

| Fixture | Tiny word errors | Base word errors | Tiny time | Base time |
| --- | ---: | ---: | ---: | ---: |
| Mic at normal speed | 0 / 15 | 0 / 15 | 3.20 s | 5.79 s |
| Dialogue at normal speed | 0 / 24 | 0 / 24 | 5.31 s | 9.86 s |
| Dialogue at 2× playback speed | 24 / 24 | 7 / 24 | 2.01 s | 4.38 s |
| Dialogue with mic mixed in at 25% volume, delayed by 1.1 s | 0 / 24 | 0 / 24 | 3.50 s | 6.08 s |

At 2× speed Tiny produced “Thanks for watching.” Base recovered the garden and flowers lines and made errors in the train and ticket lines. The times include fetching local model files and recognition. The reference set contains two short English synthetic-voice recordings. Chinese audio, natural speech and broader accuracy are outside this sample.

The microphone ticket cue originally ended at 4.84 s with Base, and the same line from the dialogue at 6.94 s. The cues now end at 5.20 s and 7.30 s. `ffmpeg -i <fixture.wav> -af silencedetect=noise=-45dB:d=0.15 -f null -` measured audible activity through 5.209 s and 7.309 s, respectively.

## Overlapping voices

The Windows Chrome editor test recognized the four expected lines from two separate tracks, then from a left/right microphone recording offline. Both exported SRT files preserved the two speaker labels and simultaneous timestamps. Run `node web/test/overlap.cjs http://127.0.0.1:4173/mattcut/` after preparing the [speech fixtures](speech-fixtures.ps1).

A separate Mac Mini test used two synthetic voices with 1.00 second of simultaneous speech. On the split-stereo recording, Base preserved four lines and measured 1.04 seconds of overlap. On the mixed MP4, the earlier Tiny pipeline missed the last line. Base recovered all four lines but changed “the station” to “this place” and started the last line 0.68 seconds late. For interviews, recording one microphone per channel or track is the more reliable option.
