# yt2sheet: YouTube / music video to sheet music

## Setup (one time)
1. Install Python 3.10+ and ffmpeg (`brew install ffmpeg`, `winget install ffmpeg`, or `apt install ffmpeg`).
2. `pip install -r requirements.txt`
   - If pip fails building numpy/tensorflow on Python 3.12+, run:
     `pip install --no-deps basic-pitch` and then `pip install yt-dlp onnxruntime music21 librosa pretty_midi mir_eval resampy scipy`
3. Optional: install MuseScore (free, musescore.org) to get a PDF automatically.
4. Optional: `pip install demucs` to isolate one instrument first.

## Use
    python yt2sheet.py "https://www.youtube.com/watch?v=..."
    python yt2sheet.py "https://youtu.be/..." --stem vocals --melody      # sung melody only
    python yt2sheet.py "https://youtu.be/..." --stem piano                 # piano part only
    python yt2sheet.py song.mp3 --start 0:30 --end 1:30 --bpm 92 --key G

Output goes to ./sheet_music/: a .pdf (if MuseScore is installed), a .musicxml (opens in MuseScore, Finale, Sibelius, Flat.io or Noteflight), a quantized .mid and the raw .raw.mid.

## Tips
- Full band mixes produce cluttered scores. `--stem` plus `--melody` gives the cleanest results.
- Too many stray notes: raise `--onset` (e.g. 0.6). Missing notes: lower it (e.g. 0.4).
- If the rhythm looks doubled or halved, set the right `--bpm`.
- Run `python yt2sheet.py -h` to see every option.
