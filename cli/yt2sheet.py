#!/usr/bin/env python3
"""
yt2sheet — turn any YouTube / music video (or local audio/video file) into sheet music.

Pipeline:
  1. Download audio with yt-dlp (or use a local file)
  2. (optional) Isolate one instrument with Demucs  (--stem vocals|bass|other|piano|guitar)
  3. Transcribe audio -> notes with Spotify's Basic Pitch (polyphonic, any instrument)
  4. Detect tempo + key, quantize to a 16th-note grid, split into treble/bass staves
  5. Write .mid, .musicxml and (if MuseScore is installed) .pdf

Examples:
  python yt2sheet.py "https://www.youtube.com/watch?v=XXXX"
  python yt2sheet.py "https://youtu.be/XXXX" --stem vocals --melody     # just the sung melody
  python yt2sheet.py song.mp3 --start 0:30 --end 1:15 --bpm 92
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import warnings
from collections import defaultdict
from pathlib import Path

warnings.filterwarnings("ignore")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

GRID = 0.25  # quantize to 16th notes (in quarter-note units)


# ---------------------------------------------------------------- helpers
def log(msg: str) -> None:
    print(f"▸ {msg}", flush=True)


def parse_time(t: str | None) -> float | None:
    if t is None:
        return None
    parts = [float(p) for p in t.split(":")]
    secs = 0.0
    for p in parts:
        secs = secs * 60 + p
    return secs


def safe_name(s: str) -> str:
    s = re.sub(r"[^\w\s.-]", "", s, flags=re.UNICODE).strip()
    return re.sub(r"\s+", " ", s)[:80] or "transcription"


def is_url(s: str) -> bool:
    return s.startswith(("http://", "https://", "www.", "youtu"))


# ---------------------------------------------------------------- 1. get audio
def download_audio(url: str, workdir: Path) -> tuple[Path, str]:
    try:
        import yt_dlp
    except ImportError:
        sys.exit("yt-dlp is missing:  pip install yt-dlp")
    log("Downloading audio…")
    opts = {
        "format": "bestaudio/best",
        "outtmpl": str(workdir / "source.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "postprocessors": [{"key": "FFmpegExtractAudio", "preferredcodec": "wav"}],
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
    title = info.get("title") or "transcription"
    return workdir / "source.wav", title


def to_wav(src: Path, workdir: Path, start: float | None, end: float | None) -> Path:
    """Convert anything ffmpeg can read to mono 22.05 kHz wav, optionally trimmed."""
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg is required: https://ffmpeg.org/download.html (or `brew install ffmpeg`)")
    out = workdir / "clip.wav"
    cmd = ["ffmpeg", "-y", "-loglevel", "error"]
    if start is not None:
        cmd += ["-ss", str(start)]
    cmd += ["-i", str(src)]
    if end is not None:
        cmd += ["-t", str(end - (start or 0))]
    cmd += ["-ac", "1", "-ar", "44100", str(out)]
    subprocess.run(cmd, check=True)
    return out


# ---------------------------------------------------------------- 2. stem separation
def separate(wav: Path, stem: str, workdir: Path) -> Path:
    try:
        import demucs  # noqa: F401
    except ImportError:
        sys.exit("--stem needs Demucs:  pip install demucs")
    six = stem in ("piano", "guitar")
    model = "htdemucs_6s" if six else "htdemucs"
    log(f"Isolating '{stem}' with Demucs ({model}) — this can take a minute…")
    subprocess.run(
        [sys.executable, "-m", "demucs", "-n", model, "--two-stems", stem,
         "-o", str(workdir / "stems"), str(wav)],
        check=True,
    )
    out = next((workdir / "stems").rglob(f"{stem}.wav"), None)
    if not out:
        sys.exit("Demucs finished but the stem file wasn't found.")
    return out


# ---------------------------------------------------------------- 3. transcribe
def transcribe(wav: Path, onset: float, frame: float, min_ms: float):
    from basic_pitch import ICASSP_2022_MODEL_PATH
    from basic_pitch.inference import predict

    model = ICASSP_2022_MODEL_PATH
    onnx = Path(str(model)).parent / "nmp.onnx"
    try:
        import onnxruntime  # noqa: F401
        if onnx.exists():
            model = onnx
    except ImportError:
        pass

    log("Transcribing notes with Basic Pitch…")
    _, midi, events = predict(
        str(wav), model,
        onset_threshold=onset,
        frame_threshold=frame,
        minimum_note_length=min_ms,
        minimum_frequency=27.5,     # A0
        maximum_frequency=4186.0,   # C8
        multiple_pitch_bends=False,
        melodia_trick=True,
    )
    # events: (start_s, end_s, midi_pitch, amplitude, bends)
    notes = [(float(s), float(e), int(p), float(a)) for s, e, p, a, *_ in events]
    notes.sort()
    return notes, midi


def estimate_tempo(wav: Path) -> float:
    import librosa
    import numpy as np
    y, sr = librosa.load(str(wav), sr=22050, mono=True)
    tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
    bpm = float(np.atleast_1d(tempo)[0])
    # keep it in a readable range
    while bpm < 60:
        bpm *= 2
    while bpm > 180:
        bpm /= 2
    return round(bpm)


# ---------------------------------------------------------------- 4. notation
def q(x: float) -> float:
    return round(x / GRID) * GRID


def build_part(notes, bpm, t0, melody_only, max_chord):
    """Turn (start, end, pitch, amp) into a monophonic-rhythm chord sequence."""
    from music21 import chord, note, stream

    by_onset: dict[float, list[tuple[int, float, float]]] = defaultdict(list)
    for s, e, p, a in notes:
        on = q((s - t0) * bpm / 60.0)
        off = max(on + GRID, q((e - t0) * bpm / 60.0))
        by_onset[on].append((p, off, a))

    part = stream.Part()
    onsets = sorted(by_onset)
    cursor = 0.0
    for i, on in enumerate(onsets):
        group = by_onset[on]
        nxt = onsets[i + 1] if i + 1 < len(onsets) else None
        end = max(off for _, off, _ in group)
        if nxt is not None:
            end = min(end, nxt)
        dur = max(GRID, end - on)

        if on > cursor:
            part.append(note.Rest(quarterLength=on - cursor))

        if melody_only:
            pitches = [max(group)[0]]
        else:
            # strongest notes first, then keep the chord readable
            group = sorted(group, key=lambda g: -g[2])[:max_chord]
            pitches = sorted({p for p, _, _ in group})

        el = note.Note(pitches[0]) if len(pitches) == 1 else chord.Chord(pitches)
        el.quarterLength = dur
        part.append(el)
        cursor = on + dur
    return part


def build_score(notes, bpm, title, timesig, melody_only, split, max_chord, key_override):
    from music21 import clef, key, layout, meter, metadata, stream, tempo

    if not notes:
        sys.exit("No notes detected. Try lowering --sensitivity thresholds or picking a --stem.")
    t0 = min(n[0] for n in notes)

    score = stream.Score()
    score.metadata = metadata.Metadata(title=title, composer="Transcribed by yt2sheet")

    if melody_only:
        groups = [("Melody", notes, clef.TrebleClef())]
    else:
        groups = [
            ("Treble", [n for n in notes if n[2] >= split], clef.TrebleClef()),
            ("Bass", [n for n in notes if n[2] < split], clef.BassClef()),
        ]

    parts = []
    for name, ns, cl in groups:
        p = build_part(ns, bpm, t0, melody_only, max_chord) if ns else stream.Part()
        p.partName = name
        p.insert(0, cl)
        p.insert(0, meter.TimeSignature(timesig))
        parts.append(p)

    # key signature
    if key_override:
        k = key.Key(key_override)
    else:
        tmp = stream.Score(parts)
        try:
            k = tmp.analyze("key")
        except Exception:
            k = key.Key("C")
    for p in parts:
        p.insert(0, key.KeySignature(k.sharps))
    parts[0].insert(0, tempo.MetronomeMark(number=bpm))

    # pad parts to equal length so staves line up
    from music21 import note as m21note
    longest = max(p.highestTime for p in parts)
    for p in parts:
        if p.highestTime < longest:
            p.append(m21note.Rest(quarterLength=longest - p.highestTime))

    for p in parts:
        score.insert(0, p)
    if len(parts) == 2:
        score.insert(0, layout.StaffGroup(parts, symbol="brace", barTogether=True))

    score = score.makeNotation()  # measures, ties across barlines, beams
    return score, k


# ---------------------------------------------------------------- 5. export
def find_musescore() -> str | None:
    for name in ("mscore", "musescore", "mscore4", "musescore4", "MuseScore4", "mscore3", "musescore3"):
        if shutil.which(name):
            return shutil.which(name)
    for p in (
        "/Applications/MuseScore 4.app/Contents/MacOS/mscore",
        "/Applications/MuseScore 3.app/Contents/MacOS/mscore",
        r"C:\Program Files\MuseScore 4\bin\MuseScore4.exe",
        r"C:\Program Files\MuseScore 3\bin\MuseScore3.exe",
    ):
        if Path(p).exists():
            return p
    return None


def main() -> None:
    ap = argparse.ArgumentParser(description="Turn a YouTube/music video or audio file into sheet music.")
    ap.add_argument("source", help="YouTube (or any yt-dlp supported) URL, or a local audio/video file")
    ap.add_argument("-o", "--out", default="sheet_music", help="output folder (default: ./sheet_music)")
    ap.add_argument("--title", help="title on the score (default: video title / file name)")
    ap.add_argument("--start", help="start time, e.g. 0:30")
    ap.add_argument("--end", help="end time, e.g. 1:45")
    ap.add_argument("--stem", choices=["vocals", "bass", "drums", "other", "piano", "guitar"],
                    help="isolate one part first with Demucs (needs `pip install demucs`)")
    ap.add_argument("--melody", action="store_true", help="single-staff melody line only (top note)")
    ap.add_argument("--bpm", type=float, help="tempo override (default: auto-detect)")
    ap.add_argument("--time", default="4/4", help="time signature (default 4/4)")
    ap.add_argument("--key", help="key override, e.g. 'G' or 'e' (lowercase = minor)")
    ap.add_argument("--split", type=int, default=60, help="MIDI pitch splitting treble/bass (60 = middle C)")
    ap.add_argument("--max-chord", type=int, default=4, help="max notes per chord per staff (default 4)")
    ap.add_argument("--onset", type=float, default=0.5, help="note-onset threshold 0-1 (lower = more notes)")
    ap.add_argument("--frame", type=float, default=0.3, help="note-frame threshold 0-1 (lower = longer notes)")
    ap.add_argument("--min-note-ms", type=float, default=80, help="drop notes shorter than this (ms)")
    ap.add_argument("--keep-audio", action="store_true", help="save the (isolated) audio next to the score")
    args = ap.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as td:
        work = Path(td)
        if is_url(args.source):
            src, title = download_audio(args.source, work)
        else:
            src = Path(args.source).expanduser()
            if not src.exists():
                sys.exit(f"File not found: {src}")
            title = src.stem
        title = args.title or title

        wav = to_wav(src, work, parse_time(args.start), parse_time(args.end))
        if args.stem:
            wav = separate(wav, args.stem, work)

        notes, midi = transcribe(wav, args.onset, args.frame, args.min_note_ms)
        log(f"Found {len(notes)} notes")

        bpm = args.bpm or estimate_tempo(wav)
        log(f"Tempo: {bpm:g} BPM")

        score, k = build_score(notes, bpm, title, args.time, args.melody,
                               args.split, args.max_chord, args.key)
        log(f"Key: {k.tonic.name} {k.mode}")

        base = out_dir / safe_name(title)
        midi.write(str(base.with_suffix(".raw.mid")))           # unquantized, real timing
        score.write("midi", fp=str(base.with_suffix(".mid")))   # quantized, matches the score
        xml = score.write("musicxml", fp=str(base.with_suffix(".musicxml")))
        if args.keep_audio:
            shutil.copy(wav, base.with_suffix(".wav"))

    made = [base.with_suffix(".musicxml"), base.with_suffix(".mid"), base.with_suffix(".raw.mid")]

    ms = find_musescore()
    if ms:
        log("Rendering PDF with MuseScore…")
        pdf = base.with_suffix(".pdf")
        r = subprocess.run([ms, "-o", str(pdf), str(xml)], capture_output=True)
        if r.returncode == 0 and pdf.exists():
            made.insert(0, pdf)
        else:
            log("MuseScore couldn't render the PDF; open the .musicxml in it manually.")
    else:
        log("Tip: install MuseScore (free, musescore.org) to get a PDF automatically.")

    print("\nDone! Files:")
    for f in made:
        print(f"  {f}")


if __name__ == "__main__":
    main()
