import { decodeFile, prepare, runModel, extractNotes } from './transcribe.js';
import { buildAbc, detectKey, detectTempo, gridOrigin, cleanNotes, KEYS, transposeKey } from './notation.js';
import { makePdf } from './pdf.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const DEFAULTS = {
  trimStart: '', trimEnd: '',
  onset: 0.5, frame: 0.3, minNoteMs: 80, minAmp: 0.1, minPitch: 21, maxPitch: 108, mergeMs: 0, dropOvertones: true,
  bpm: '', timeSig: '4/4', grid: 0.25, fillGapQ: 0.25, pickupBeats: 0,
  key: 'auto', transpose: 0,
  layout: 'grand', clef: 'auto', split: 60, voicing: 'all', maxChord: 4, barsPerLine: 4, staffSize: 1,
  barNumbers: 'line', rhName: '', lhName: '',
  title: '', subtitle: '', composer: '', arranger: 'Transcribed with yt2sheet', tempoText: '', showTempo: true, font: 'serif', titleSize: 22,
  page: 'letter', orientation: 'portrait', marginMm: 15, systemGap: 10, pageNumbers: true, footer: '', program: 0,
};
const STORE = 'yt2sheet-settings-v1';
const PERSIST_SKIP = new Set(['trimStart', 'trimEnd', 'bpm', 'title', 'key']);

let S = { ...DEFAULTS };
try { Object.assign(S, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch {}
for (const k of PERSIST_SKIP) S[k] = DEFAULTS[k];

const state = { audio: null, file: null, model: null, raw: [], detected: { bpm: 120, key: 'C' }, abc: '', edited: false, visual: null };

/* ---------------------------------------------------------- helpers */
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const noteName = (m) => NAMES[m % 12] + (Math.floor(m / 12) - 1);
const fmt = {
  minPitch: noteName, maxPitch: noteName, split: noteName,
  transpose: (v) => (v > 0 ? '+' : '') + v,
  pickupBeats: (v) => (v > 0 ? '+' : '') + v,
  staffSize: (v) => Math.round(v * 100) + '%',
  minAmp: (v) => Math.round(v * 100) + '%',
};
const parseTime = (t) => {
  if (!t || !String(t).trim()) return null;
  return String(t).split(':').reduce((acc, p) => acc * 60 + parseFloat(p || 0), 0);
};
function save() {
  try { const o = { ...S }; for (const k of PERSIST_SKIP) delete o[k]; localStorage.setItem(STORE, JSON.stringify(o)); } catch {}
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function showWarn(msg) { const w = $('#warn'); w.textContent = msg || ''; w.hidden = !msg; }

/* ---------------------------------------------------------- key select */
function fillKeySelect() {
  const sel = $('#key-select');
  const majors = Object.keys(KEYS).filter((k) => !k.endsWith('m'));
  const minors = Object.keys(KEYS).filter((k) => k.endsWith('m'));
  sel.innerHTML =
    `<option value="auto">Auto (detected: ${state.detected.key})</option>` +
    `<optgroup label="Major">${majors.map((k) => `<option value="${k}">${k} major</option>`).join('')}</optgroup>` +
    `<optgroup label="Minor">${minors.map((k) => `<option value="${k}">${k.slice(0, -1)} minor</option>`).join('')}</optgroup>`;
  sel.value = S.key;
}

/* ---------------------------------------------------------- bind controls */
function syncControls() {
  for (const el of $$('[data-k]')) {
    const k = el.dataset.k;
    if (el.type === 'checkbox') el.checked = !!S[k];
    else el.value = S[k];
    const out = el.parentElement.querySelector('output');
    if (out) out.textContent = fmt[k] ? fmt[k](+S[k]) : S[k];
  }
  for (const el of $$('[data-show]')) {
    const [k, v] = el.dataset.show.split('=');
    el.hidden = String(S[k]) !== v;
  }
  $('#bpm-hint').textContent = state.raw.length ? `Detected ${state.detected.bpm} BPM` : '';
}

const DETECT_KEYS = new Set(['onset', 'frame', 'minNoteMs']);
const PDF_ONLY = new Set(['page', 'orientation', 'marginMm', 'systemGap', 'pageNumbers', 'footer', 'trimStart', 'trimEnd']);

for (const el of $$('[data-k]')) {
  const k = el.dataset.k;
  const handler = () => {
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (el.type === 'range' || el.dataset.num !== undefined) v = parseFloat(v);
    S[k] = v;
    const out = el.parentElement.querySelector('output');
    if (out) out.textContent = fmt[k] ? fmt[k](+v) : v;
    if (k === 'minPitch' || k === 'maxPitch') $('#range-preset').value = '';
    save();
    syncControls();
    if (PDF_ONLY.has(k)) return;
    if (k === 'staffSize') return renderPreview();
    if (DETECT_KEYS.has(k)) return reExtractSoon();
    regenerateSoon();
  };
  el.addEventListener(el.type === 'range' || el.type === 'text' || el.type === 'number' ? 'input' : 'change', handler);
}

$('#range-preset').addEventListener('change', (e) => {
  if (!e.target.value) return;
  const [a, b] = e.target.value.split(',').map(Number);
  S.minPitch = a; S.maxPitch = b; save(); syncControls(); regenerate();
  e.target.value = `${a},${b}`;
});
$('#bpm-half').onclick = () => { S.bpm = Math.round(((+S.bpm || state.detected.bpm) / 2) * 10) / 10; syncControls(); regenerate(); };
$('#bpm-double').onclick = () => { S.bpm = Math.round((+S.bpm || state.detected.bpm) * 2 * 10) / 10; syncControls(); regenerate(); };
$('#bpm-auto').onclick = () => { S.bpm = ''; syncControls(); regenerate(); };
$('#btn-reset').onclick = () => {
  if (!confirm('Reset all settings to defaults?')) return;
  const keep = { title: S.title };
  S = { ...DEFAULTS, ...keep }; save(); fillKeySelect(); syncControls(); regenerate(true);
};

for (const sec of $$('.card h2')) sec.onclick = () => sec.parentElement.classList.toggle('open');

/* ---------------------------------------------------------- tabs */
for (const t of $$('.tab')) {
  t.onclick = () => {
    $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
    $('#pane-score').hidden = t.dataset.tab !== 'score';
    $('#pane-edit').hidden = t.dataset.tab !== 'edit';
    renderPreview();
  };
}
$('#abc-text').addEventListener('input', debounce(() => {
  state.abc = $('#abc-text').value;
  state.edited = true;
  renderPreview();
}, 300));
$('#btn-regen').onclick = () => regenerate(true);

/* ---------------------------------------------------------- file input */
const drop = $('#drop');
$('#file').addEventListener('change', (e) => e.target.files[0] && loadFile(e.target.files[0]));
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) loadFile(f); });

async function loadFile(file) {
  showWarn('');
  $('#file-info').textContent = `Loading ${file.name}…`;
  try {
    state.file = file;
    state.audio = await decodeFile(file);
    const p = $('#player');
    p.src = URL.createObjectURL(file);
    p.hidden = false;
    const d = state.audio.duration;
    $('#file-info').textContent = `${file.name} · ${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, '0')}`;
    S.title = file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ');
    syncControls();
    $('#btn-run').disabled = false;
    if (d > 240) showWarn('Long file: transcription may take a minute or two. Set Start/End to do just a section.');
  } catch (err) {
    console.error(err);
    $('#file-info').textContent = '';
    showWarn(`Couldn't read that file (${err.message || err}). Try converting it to mp3 or wav.`);
  }
}

$('#btn-sample').onclick = async () => {
  const res = await fetch('examples/sample.mp3');
  const blob = await res.blob();
  await loadFile(new File([blob], 'Sample melody.mp3', { type: 'audio/mpeg' }));
  run();
};

/* ---------------------------------------------------------- transcription */
$('#btn-run').onclick = () => run();

async function run() {
  if (!state.audio) return;
  const btn = $('#btn-run'), prog = $('#progress');
  btn.disabled = true; prog.hidden = false; showWarn('');
  const setP = (p, label) => { prog.firstElementChild.style.width = `${Math.round(p * 100)}%`; prog.lastElementChild.textContent = label; };
  try {
    setP(0, 'Preparing audio…');
    const buf = await prepare(state.audio, parseTime(S.trimStart), parseTime(S.trimEnd));
    setP(0.02, 'Loading AI model…');
    state.model = await runModel(buf, (p) => setP(p, `Listening for notes… ${Math.round(p * 100)}%`));
    setP(1, 'Writing the score…');
    extract(true);
    $('#sec-audio').classList.remove('open');
    for (const id of ['#sec-rhythm', '#sec-layout']) $(id).classList.add('open');
  } catch (err) {
    console.error(err);
    showWarn(`Transcription failed: ${err.message || err}`);
  } finally {
    btn.disabled = false;
    setTimeout(() => (prog.hidden = true), 600);
  }
}

function extract(fresh = false) {
  if (!state.model) return;
  state.raw = extractNotes(state.model, S);
  const base = cleanNotes(state.raw, { ...S, transpose: 0 });
  const t = detectTempo(base);
  state.detected.bpm = t.bpm;
  state.detected.key = detectKey(base);
  fillKeySelect();
  syncControls();
  regenerate(fresh);
}
const reExtractSoon = debounce(() => extract(), 150);

/* ---------------------------------------------------------- notation */
function regenerate(force = false) {
  if (!state.raw.length && !state.model) return;
  if (state.edited && !force && !confirm('Regenerating will discard your hand edits to the notes. Continue?')) return;
  const base = cleanNotes(state.raw, { ...S, transpose: 0 });
  if (!base.length) {
    showWarn('No notes left with these settings. Try lowering "Ignore quiet notes" or widening the pitch range.');
    return;
  }
  showWarn('');
  const bpm = +S.bpm || state.detected.bpm;
  const origin = gridOrigin(base, bpm);
  const key = S.key === 'auto' ? transposeKey(state.detected.key, S.transpose) : S.key;
  const { abc, stats } = buildAbc(state.raw, { ...S, bpm, origin, key, title: S.title || 'Untitled' });
  state.abc = abc;
  state.edited = false;
  $('#abc-text').value = abc;
  $('#stats').textContent = `${stats.notes} notes · ${stats.bars} bars · ${Math.round(bpm)} BPM · ${key.endsWith('m') ? key.slice(0, -1) + ' minor' : key + ' major'}`;
  renderPreview();
}
const regenerateSoon = debounce(() => regenerate(), 120);

function renderPreview() {
  if (!state.abc) return;
  $('#empty').hidden = true;
  $('#paper').hidden = false;
  const target = $('#pane-edit').hidden ? '#score' : '#score-edit';
  const visual = window.ABCJS.renderAbc(target.slice(1), state.abc, {
    responsive: 'resize',
    staffwidth: Math.round(760 / S.staffSize),
    add_classes: true,
    paddingtop: 10, paddingbottom: 10,
  });
  state.visual = visual[0];
  for (const b of ['#btn-pdf', '#btn-midi', '#btn-abc']) $(b).disabled = false;
  setupSynth();
}

/* ---------------------------------------------------------- playback */
let synthCtl = null;
function setupSynth() {
  if (!window.ABCJS.synth.supportsAudio()) return;
  const el = $('#synth');
  el.hidden = false;
  if (!synthCtl) {
    synthCtl = new window.ABCJS.synth.SynthController();
    synthCtl.load('#synth', null, { displayLoop: true, displayRestart: true, displayPlay: true, displayProgress: true, displayWarp: true });
  }
  synthCtl.setTune(state.visual, false, { program: S.program }).catch((e) => console.warn('synth', e));
}

/* ---------------------------------------------------------- downloads */
const fileBase = () => (S.title || 'sheet-music').replace(/[^\w\s.-]/g, '').trim().replace(/\s+/g, ' ') || 'sheet-music';
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('#btn-pdf').onclick = async () => {
  const btn = $('#btn-pdf');
  btn.disabled = true; btn.textContent = 'Making PDF…';
  try {
    const doc = await makePdf(state.abc, S);
    doc.save(`${fileBase()}.pdf`);
  } catch (err) {
    console.error(err);
    showWarn(`PDF failed: ${err.message || err}`);
  } finally {
    btn.disabled = false; btn.textContent = 'Download PDF';
  }
};
$('#btn-midi').onclick = () => {
  const bin = window.ABCJS.synth.getMidiFile(state.abc, { midiOutputType: 'binary' });
  download(new Blob([bin[0] || bin], { type: 'audio/midi' }), `${fileBase()}.mid`);
};
$('#btn-abc').onclick = () => download(new Blob([state.abc], { type: 'text/plain' }), `${fileBase()}.abc`);

/* ---------------------------------------------------------- init */
fillKeySelect();
syncControls();
window.__yt2sheet = { state, S }; // handy for debugging in the console
