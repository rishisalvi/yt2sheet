# 🎼 yt2sheet

**Turn any song, music video or recording into printable sheet music, right in your browser.**

**Live site:** https://rishisalvi.github.io/yt2sheet/

Drop in an audio or video file → an AI model (Spotify's [Basic Pitch](https://github.com/spotify/basic-pitch)) listens for every note → you get an editable score you can customize and download as a PDF. Everything runs locally in the browser. Nothing is uploaded anywhere.

## Features
- **Any audio or video file:** mp3, wav, m4a, mp4, webm, flac… with optional start/end trimming
- **Polyphonic transcription:** chords, melody and bass, for any instrument
- **Auto-detects** tempo, key and the beat grid
- **Full customization, with a live preview**
  - Detection: sensitivity, sustain, shortest note, quiet-note filter, pitch range (with instrument presets), overtone-ghost removal, merging chopped notes
  - Rhythm: tempo (with ÷2 / ×2), time signature, smallest note (8th/16th/32nd), rest cleanup, barline shift
  - Pitch: key signature (auto or any of 30), transposition (for B♭/E♭/F instruments, or octaves)
  - Layout: piano grand staff or single staff, clef, hand-split point, chords vs. melody-only vs. bass-line-only, max chord size, bars per line, staff size, bar numbers, staff names
  - Text: title, subtitle, composer, arranger, tempo text, font, title size
  - PDF: Letter/A4/Legal/A3, portrait/landscape, margins, system spacing, page numbers, footer
- **Hand-edit the notes** in ABC notation, with a live re-render
- **Play it back** in the browser with a choice of instrument
- **Export:** vector **PDF**, **MIDI**, **ABC**

## YouTube links
A static site can't download from YouTube (browsers block it), so:
1. Save the audio first, e.g. `yt-dlp -x --audio-format mp3 "https://youtu.be/…"`, then drop the file in, **or**
2. Use the Python CLI in [`cli/`](cli/), which does the whole pipeline from a URL and can isolate vocals or instruments with Demucs.

Only download audio you have the right to use.

## Run locally
It's a static site with no build step:
```bash
python3 -m http.server 8000   # then open http://localhost:8000
```
(Opening `index.html` straight from disk won't work, because ES modules and the model need to be served over HTTP.)

## How it works
| Step | Library |
|---|---|
| Decode + resample audio to 22.05 kHz mono | Web Audio API |
| Note detection | Basic Pitch + TensorFlow.js (WebGL), bundled in `vendor/` and `model/` |
| Tempo / key / quantization / notation | `js/notation.js` (autocorrelation tempo, Krumhansl-Schmuckler key finding) → ABC notation |
| Engraving + playback + MIDI | [abcjs](https://www.abcjs.net/) |
| PDF | [jsPDF](https://github.com/parallax/jsPDF) + [svg2pdf.js](https://github.com/yWorks/svg2pdf.js) (true vector output) |

## Tips for better results
- Solo instruments and clear recordings transcribe best.
- Full band mix? Choose **Melody only**, narrow the pitch range, or isolate a stem first (`cli/yt2sheet.py --stem vocals`).
- Rhythm looks doubled or halved? Use **÷2 / ×2** on the tempo.
- Downbeat in the wrong place? Use **Shift barlines**.

MIT licensed. See [LICENSE](LICENSE).
