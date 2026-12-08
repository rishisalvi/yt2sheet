// notation.js — turns raw note events into ABC notation (rendered by abcjs).
// Notes in:  [{ start, dur, pitch, amp }]  (seconds, MIDI pitch, 0..1 amplitude)

/* ------------------------------------------------------------------ keys */
export const KEYS = (() => {
  const majors = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7 };
  const minors = { Am: 0, Em: 1, Bm: 2, 'F#m': 3, 'C#m': 4, 'G#m': 5, 'D#m': 6, 'A#m': 7, Dm: -1, Gm: -2, Cm: -3, Fm: -4, Bbm: -5, Ebm: -6, Abm: -7 };
  return { ...majors, ...minors };
})();

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const MAJOR_BY_PC = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_BY_PC = ['Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'Bbm', 'Bm'];

export function keyTonicPc(name) {
  const t = name.replace('m', '');
  let pc = PC[t[0]];
  if (t[1] === '#') pc += 1;
  if (t[1] === 'b') pc -= 1;
  return (pc + 12) % 12;
}
export const isMinor = (name) => name.endsWith('m');

export function transposeKey(name, semis) {
  const pc = (keyTonicPc(name) + semis + 1200) % 12;
  return isMinor(name) ? MINOR_BY_PC[pc] : MAJOR_BY_PC[pc];
}

function keyAlters(name) {
  const n = KEYS[name] ?? 0;
  const alters = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  const sharps = 'FCGDAEB', flats = 'BEADGCF';
  if (n > 0) for (let i = 0; i < n; i++) alters[sharps[i]] = 1;
  if (n < 0) for (let i = 0; i < -n; i++) alters[flats[i]] = -1;
  return alters;
}

function spellingTable(name) {
  const alters = keyAlters(name);
  const table = {};
  for (const L of 'CDEFGAB') table[(PC[L] + alters[L] + 12) % 12] = [L, alters[L]];
  const sharp = [['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]];
  const flat = [['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];
  const fallback = (KEYS[name] ?? 0) < 0 ? flat : sharp;
  for (let pc = 0; pc < 12; pc++) if (!table[pc]) table[pc] = fallback[pc];
  return { table, alters };
}

/* Krumhansl–Schmuckler key finding */
export function detectKey(notes) {
  const maj = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const min = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const h = new Array(12).fill(0);
  for (const n of notes) h[n.pitch % 12] += Math.min(n.dur, 0.5) * (0.3 + n.amp); // cap so long bass notes don't dominate
  const corr = (a, b) => {
    const ma = a.reduce((s, x) => s + x, 0) / 12, mb = b.reduce((s, x) => s + x, 0) / 12;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
    return num / Math.sqrt(da * db || 1);
  };
  let best = { r: -2, key: 'C' };
  for (let t = 0; t < 12; t++) {
    const rot = h.map((_, i) => h[(i + t) % 12]);
    const rM = corr(rot, maj), rm = corr(rot, min);
    if (rM > best.r) best = { r: rM, key: MAJOR_BY_PC[t] };
    if (rm > best.r) best = { r: rm, key: MINOR_BY_PC[t] };
  }
  return best.key;
}

/* ------------------------------------------------------------------ tempo */
export function detectTempo(notes) {
  if (notes.length < 4) return { bpm: 120, origin: notes[0]?.start ?? 0 };
  const fps = 200;
  const end = Math.max(...notes.map((n) => n.start)) + 2;
  const T = Math.ceil(end * fps);
  const env = new Float32Array(T);
  for (const n of notes) { const i = Math.round(n.start * fps); if (i < T) env[i] += 0.3 + n.amp; }
  // smooth
  const k = [0.2, 0.5, 1, 0.5, 0.2];
  const sm = new Float32Array(T);
  for (let i = 0; i < T; i++) for (let j = -2; j <= 2; j++) { const x = i + j; if (x >= 0 && x < T) sm[i] += env[x] * k[j + 2]; }
  const R = (lag) => { let s = 0; for (let i = 0; i + lag < T; i++) s += sm[i] * sm[i + lag]; return s / (T - lag); };
  let best = { s: -1, bpm: 120 };
  for (let lag = Math.floor((fps * 60) / 190); lag <= Math.ceil((fps * 60) / 55); lag++) {
    const bpm = (60 * fps) / lag;
    let s = R(lag) + 0.5 * R(2 * lag) + 0.25 * R(Math.round(lag / 2));
    s *= Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2); // gentle preference for ~110 BPM
    if (s > best.s) best = { s, bpm };
  }
  // refine: maximise 16th-note grid coherence near the estimate
  const coh = (bpm) => {
    const f = (4 * bpm) / 60; let re = 0, im = 0;
    for (const n of notes) { const a = 2 * Math.PI * f * n.start, w = 0.3 + n.amp; re += w * Math.cos(a); im += w * Math.sin(a); }
    return { m: Math.hypot(re, im), ph: Math.atan2(im, re) };
  };
  let ref = { m: -1, bpm: best.bpm, ph: 0 };
  for (let b = best.bpm * 0.97; b <= best.bpm * 1.03; b += 0.05) { const c = coh(b); if (c.m > ref.m) ref = { m: c.m, bpm: b, ph: c.ph }; }
  const bpm = Math.round(ref.bpm * 10) / 10;
  return { bpm, origin: gridOrigin(notes, bpm) };
}

/** Where beat 1 falls (seconds), for a given tempo. */
export function gridOrigin(notes, bpm) {
  if (!notes.length) return 0;
  const beat = 60 / bpm, six = beat / 4, f = 1 / six;
  let re = 0, im = 0;
  for (const n of notes) { const a = 2 * Math.PI * f * n.start, w = 0.3 + n.amp; re += w * Math.cos(a); im += w * Math.sin(a); }
  let t0 = ((Math.atan2(im, re) / (2 * Math.PI)) * six + six) % six;
  // which of the 4 sixteenths is the beat?
  const score = [0, 0, 0, 0];
  for (const n of notes) { const g = Math.round((n.start - t0) / six); score[((g % 4) + 4) % 4] += 0.3 + n.amp; }
  t0 += score.indexOf(Math.max(...score)) * six;
  const first = Math.min(...notes.map((n) => n.start));
  t0 -= Math.ceil((t0 - first) / beat - 0.2) * beat; // move back to the beat at (or just before) the first note
  return t0;
}

/* ------------------------------------------------------------------ cleanup */
export function cleanNotes(raw, o) {
  let notes = raw
    .filter((n) => n.pitch >= o.minPitch && n.pitch <= o.maxPitch && n.amp >= o.minAmp);
  if (o.dropOvertones) {
    // Drop notes that are just harmonics (octave, octave+5th, 2 octaves) of a louder note sounding at the same time
    const src = notes;
    notes = src.filter((n) => !src.some((m) => m !== n &&
      [12, 19, 24].includes(n.pitch - m.pitch) &&
      Math.abs(m.start - n.start) < 0.08 &&
      n.amp < m.amp * 0.75));
  }
  notes = notes
    .map((n) => ({ ...n, pitch: n.pitch + o.transpose }))
    .filter((n) => n.pitch >= 21 && n.pitch <= 108);
  if (o.mergeMs > 0) {
    const byPitch = {};
    for (const n of notes.sort((a, b) => a.start - b.start)) (byPitch[n.pitch] ||= []).push(n);
    notes = [];
    for (const list of Object.values(byPitch)) {
      let cur = { ...list[0] };
      for (let i = 1; i < list.length; i++) {
        const n = list[i];
        if (n.start - (cur.start + cur.dur) <= o.mergeMs / 1000) cur.dur = Math.max(cur.dur, n.start + n.dur - cur.start);
        else { notes.push(cur); cur = { ...n }; }
      }
      notes.push(cur);
    }
  }
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/* ------------------------------------------------------------------ ABC */
function abcPitch(midi, spell, barState) {
  const [L, alt] = spell.table[midi % 12];
  const natural = midi - alt;
  const oct = Math.floor(natural / 12) - 1; // MIDI 60 = C4
  const id = L + oct;
  const cur = id in barState ? barState[id] : spell.alters[L];
  let acc = '';
  if (cur !== alt) { acc = alt === 1 ? '^' : alt === -1 ? '_' : alt === 2 ? '^^' : alt === -2 ? '__' : '='; barState[id] = alt; }
  let s = oct >= 5 ? L.toLowerCase() : L;
  if (oct > 5) s += "'".repeat(oct - 5);
  if (oct < 4) s += ','.repeat(4 - oct);
  return acc + s;
}

// representable durations in grid units, given units-per-quarter
function splitDur(len, upq) {
  const vals = [];
  for (const q of [4, 3, 2, 1.5, 1, 0.75, 0.5, 0.375, 0.25, 0.1875, 0.125]) {
    const u = q * upq;
    if (Number.isInteger(u) && u >= 1) vals.push(u);
  }
  if (!vals.includes(1)) vals.push(1);
  const out = [];
  while (len > 0) { const v = vals.find((x) => x <= len); out.push(v); len -= v; }
  return out;
}

function durStr(u) { return u === 1 ? '' : String(u); }

/** Convert notes on one staff into a list of events on the integer grid. */
function staffEvents(notes, o, mode) {
  const groups = new Map();
  for (const n of notes) {
    const on = Math.round((n.start - o.origin) / o.gridSec);
    if (on < 0) continue;
    const off = Math.max(on + 1, Math.round((n.start + n.dur - o.origin) / o.gridSec));
    if (!groups.has(on)) groups.set(on, []);
    groups.get(on).push({ p: n.pitch, off, a: n.amp });
  }
  let onsets = [...groups.keys()].sort((a, b) => a - b);
  if (mode === 'top' || mode === 'bottom') {
    // keep the line coherent: drop onsets far away from the line's typical register
    const pick = (g) => (mode === 'top' ? Math.max(...g.map((x) => x.p)) : Math.min(...g.map((x) => x.p)));
    const line = onsets.map((on) => pick(groups.get(on))).sort((a, b) => a - b);
    const med = line[Math.floor(line.length / 2)];
    onsets = onsets.filter((on) => Math.abs(pick(groups.get(on)) - med) <= 14);
  }
  const ev = [];
  for (let i = 0; i < onsets.length; i++) {
    const on = onsets[i];
    let g = groups.get(on);
    const next = onsets[i + 1];
    let end = Math.max(...g.map((x) => x.off));
    if (next !== undefined) {
      end = Math.min(end, next);
      if (next - end <= o.fillGap) end = next; // absorb tiny rests
    }
    if (mode === 'top') g = [g.reduce((a, b) => (b.p > a.p ? b : a))];
    else if (mode === 'bottom') g = [g.reduce((a, b) => (b.p < a.p ? b : a))];
    else g = g.sort((a, b) => b.a - a.a).slice(0, o.maxChord);
    const pitches = [...new Set(g.map((x) => x.p))].sort((a, b) => a - b);
    ev.push({ on, len: Math.max(1, end - on), pitches });
  }
  return ev;
}

/** Lay events into bars → array of bar strings. */
function barsFor(events, totalUnits, barUnits, upq, spell) {
  const bars = [];
  let barState = {};
  let cur = '';
  let pos = 0; // in units
  const emit = (pitches, len) => {
    // split at barlines and into representable values, tying notes
    while (len > 0) {
      const room = barUnits - (pos % barUnits);
      const chunk = Math.min(len, room);
      const parts = splitDur(chunk, upq);
      parts.forEach((u, idx) => {
        const lastOfNote = idx === parts.length - 1 && chunk === len;
        if (!pitches) cur += 'z' + durStr(u) + ' ';
        else {
          const names = pitches.map((p) => abcPitch(p, spell, barState));
          const body = names.length === 1 ? names[0] : '[' + names.join('') + ']';
          cur += body + durStr(u) + (lastOfNote ? ' ' : '-');
        }
      });
      pos += chunk; len -= chunk;
      if (pos % barUnits === 0) { bars.push(cur.trim()); cur = ''; barState = {}; }
    }
  };
  for (const e of events) {
    if (e.on > pos) emit(null, e.on - pos);
    if (e.on < pos) continue;
    emit(e.pitches, e.len);
  }
  if (pos < totalUnits) emit(null, totalUnits - pos);
  return bars;
}

export function buildAbc(rawNotes, o) {
  const notes = cleanNotes(rawNotes, o);
  const [num, den] = o.timeSig.split('/').map(Number);
  const barQ = (num * 4) / den; // bar length in quarter notes
  const upq = Math.round(1 / o.grid); // units per quarter
  const barUnits = Math.round(barQ * upq);
  const beat = 60 / o.bpm;
  const origin = o.origin - o.pickupBeats * beat;
  const ctx = { ...o, origin, gridSec: beat * o.grid, fillGap: Math.round(o.fillGapQ * upq) };

  const key = o.key;
  const spell = spellingTable(key);

  let staves;
  if (o.layout === 'grand') {
    staves = [
      { id: 'RH', name: o.rhName, clef: 'treble', notes: notes.filter((n) => n.pitch >= o.split), mode: o.voicing },
      { id: 'LH', name: o.lhName, clef: 'bass', notes: notes.filter((n) => n.pitch < o.split), mode: o.voicing === 'top' ? 'bottom' : o.voicing },
    ];
  } else {
    let clef = o.clef;
    if (clef === 'auto') {
      const ps = notes.map((n) => n.pitch).sort((a, b) => a - b);
      clef = ps.length && ps[Math.floor(ps.length / 2)] < 57 ? 'bass' : 'treble';
    }
    staves = [{ id: 'S1', name: o.rhName, clef, notes, mode: o.voicing }];
  }

  const evs = staves.map((s) => staffEvents(s.notes, ctx, s.mode));
  const lastUnit = Math.max(0, ...evs.flat().map((e) => e.on + e.len));
  const totalUnits = Math.max(barUnits, Math.ceil(lastUnit / barUnits) * barUnits);
  const barLists = evs.map((ev) => barsFor(ev, totalUnits, barUnits, upq, spell));

  const L = `1/${4 * upq}`;
  const h = [];
  h.push('X:1');
  h.push(`T:${o.title || 'Untitled'}`);
  if (o.subtitle) h.push(`T:${o.subtitle}`);
  if (o.composer) h.push(`C:${o.composer}`);
  if (o.arranger) h.push(`C:${o.arranger}`);
  h.push(`M:${o.timeSig}`);
  h.push(`L:${L}`);
  if (o.showTempo) h.push(`Q:1/4=${Math.round(o.bpm)}${o.tempoText ? ` "${o.tempoText}"` : ''}`);
  else h.push(`%%MIDI tempo ${Math.round(o.bpm)}`);
  if (o.barNumbers === 'line') h.push('%%barnumbers 0');
  if (o.barNumbers === 'every') h.push('%%barnumbers 1');
  if (o.barNumbers === 'five') h.push('%%barnumbers 5');
  const font = o.font === 'sans' ? 'Helvetica' : 'Times';
  h.push(`%%titlefont ${font}-Bold ${o.titleSize}`, `%%subtitlefont ${font} ${Math.round(o.titleSize * 0.65)}`, `%%composerfont ${font}-Italic 13`, `%%voicefont ${font} 12`);
  if (staves.length === 2) h.push('%%score {RH | LH}');
  for (const s of staves) {
    h.push(`V:${s.id} clef=${s.clef}${s.name ? ` name="${s.name}"` : ''}`);
    h.push(`%%MIDI program ${o.program}`);
  }
  h.push(`K:${key}`);

  const per = o.barsPerLine;
  const lines = [];
  const nBars = barLists[0].length;
  for (let i = 0; i < nBars; i += per) {
    staves.forEach((s, si) => {
      const chunk = barLists[si].slice(i, i + per);
      const last = i + per >= nBars;
      lines.push(`[V:${s.id}] ` + chunk.join(' | ') + (last ? ' |]' : ' |'));
    });
  }
  return {
    abc: h.join('\n') + '\n' + lines.join('\n') + '\n',
    stats: { notes: notes.length, bars: nBars },
  };
}
