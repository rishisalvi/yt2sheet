// transcribe.js — audio decoding + Spotify Basic Pitch inference, all in the browser.
import { BasicPitch, outputToNotesPoly, addPitchBendsToNoteEvents, noteFramesToTime, tf } from '../vendor/basic-pitch.bundle.js';

const MODEL_URL = new URL('../model/model.json', import.meta.url).href;
const SR = 22050;
const FPS = Math.floor(SR / 256); // model frames per second (86)
let model = null;

export async function decodeFile(file) {
  const buf = await file.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  try {
    return await ctx.decodeAudioData(buf);
  } finally {
    ctx.close?.();
  }
}

/** Mixes to mono, resamples to 22.05 kHz and trims. */
export async function prepare(audio, start = 0, end = null) {
  const s = Math.max(0, start || 0);
  const e = Math.min(audio.duration, end || audio.duration);
  if (e - s < 0.5) throw new Error('The selected range is too short.');
  const off = new OfflineAudioContext(1, Math.ceil((e - s) * SR), SR);
  const src = off.createBufferSource();
  src.buffer = audio;
  src.connect(off.destination);
  src.start(0, s, e - s);
  return off.startRendering();
}

export async function runModel(buffer, onProgress = () => {}) {
  await tf.ready();
  if (!model) model = await tf.loadGraphModel(MODEL_URL);
  const bp = new BasicPitch(model);
  const frames = [], onsets = [], contours = [];
  await bp.evaluateModel(
    buffer,
    (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); },
    (p) => onProgress(p),
  );
  return { frames, onsets, contours, backend: tf.getBackend() };
}

/** Re-runnable note extraction (cheap): thresholds can change without re-running the model. */
export function extractNotes(out, { onset, frame, minNoteMs }) {
  const copy = (a) => a.map((r) => r.slice()); // the decoder mutates its inputs
  const minLen = Math.max(1, Math.round((minNoteMs / 1000) * FPS));
  const ev = outputToNotesPoly(copy(out.frames), copy(out.onsets), onset, frame, minLen, true, null, null, true);
  return noteFramesToTime(addPitchBendsToNoteEvents(out.contours, ev)).map((n) => ({
    start: n.startTimeSeconds,
    dur: n.durationSeconds,
    pitch: n.pitchMidi,
    amp: n.amplitude,
  }));
}
