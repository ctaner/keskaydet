// Filmora tarzı iki katmanlı (video + ses) zaman çizelgesi.
import {
  Input, Output, Conversion, ALL_FORMATS, BlobSource, BufferTarget, Mp4OutputFormat, WebMOutputFormat,
  VideoSample, VideoSampleSink, AudioSample, AudioSampleSink, CanvasSink, VideoSampleSource, AudioSampleSource,
  canEncodeVideo, canEncodeAudio, QUALITY_HIGH,
} from 'mediabunny';

const $ = id => document.getElementById(id);
const status = msg => { $('status').textContent = msg; };
const fmt = t => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`;

const player = $('player');            // yalnızca görüntü (sessiz)
const sound = new Audio();             // yalnızca ses
const canvas = $('tl'), ctx = canvas.getContext('2d');
const scroller = $('tlScroll');

const RULER = 26, VY = 30, VH = 62, AY = 98, AH = 56, HEIGHT = 160;
const MIN = 0.1;                       // en kısa parça (sn)

let source = null;                     // { blob, duration, hasAudio }
let tracks = { v: [], a: [] };         // parça: { id, link, in, out, start }
let selected = null;                   // { track, id }
let undoStack = [], redoStack = [];
let time = 0, playing = false, lastTick = 0;
let pps = 80;                          // piksel / saniye
let razor = false, hoverX = null, drag = null;
let thumbs = [], peaks = null, loadId = 0;
let uid = 1;
export let exporting = false;
export let dirty = false;              // indirilmemiş değişiklik

const len = c => c.out - c.in;
const end = c => c.start + len(c);
const total = () => Math.max(0, ...[...tracks.v, ...tracks.a].map(end));
const clipAt = (k, t) => tracks[k].find(c => t >= c.start && t < end(c));
const linked = () => $('linkBtn').getAttribute('aria-pressed') === 'true';
const magnet = () => $('magnetBtn').getAttribute('aria-pressed') === 'true';
const muted = () => $('muteBtn').getAttribute('aria-pressed') === 'true';
const sortTrack = k => tracks[k].sort((a, b) => a.start - b.start);

/* ---------- Yükleme ---------- */
const openInput = blob => new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });

// MediaRecorder çıktısında süre/arama dizini yoktur; yeniden paketleyip aranabilir yapar.
async function makeSeekable(blob) {
  const input = openInput(blob);
  try {
    const format = blob.type.includes('mp4') ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat();
    const output = new Output({ format, target: new BufferTarget() });
    const conversion = await Conversion.init({ input, output, showWarnings: false });
    if (!conversion.isValid || conversion.discardedTracks.length) return blob;
    await conversion.execute();
    return new Blob([output.target.buffer], { type: blob.type });
  } finally { input.dispose(); }
}

export async function openEditor(blob, marks = [], fallbackDuration = 0) {
  status('Video hazırlanıyor…');
  pause();
  try { blob = await makeSeekable(blob); } catch (e) { console.warn(e); }
  let duration = fallbackDuration, hasAudio = false;
  const input = openInput(blob);
  try {
    if (!await input.getPrimaryVideoTrack()) throw new Error('görüntü izi yok');
    hasAudio = !!await input.getPrimaryAudioTrack();
    duration = await input.computeDuration();
  } catch (e) {
    return status('Video açılamadı: ' + e.message);
  } finally { input.dispose(); }

  if (player.src) URL.revokeObjectURL(player.src);
  source = { blob, duration, hasAudio };
  player.src = URL.createObjectURL(blob);
  player.muted = true;
  sound.src = player.src;

  const points = [0];
  for (const m of marks) if (m - points.at(-1) > MIN && duration - m > MIN) points.push(m);
  points.push(duration);
  tracks = { v: [], a: [] };
  for (let i = 1; i < points.length; i++) {
    const link = uid++;
    for (const k of hasAudio ? ['v', 'a'] : ['v'])
      tracks[k].push({ id: uid++, link, in: points[i - 1], out: points[i], start: points[i - 1] });
  }
  selected = null; undoStack = []; redoStack = []; dirty = false;
  thumbs = []; peaks = null;

  $('editor').hidden = false;
  pps = Math.max(4, Math.min(300, (scroller.clientWidth - 40) / duration));
  $('zoom').value = Math.round(Math.log(pps / 4) / Math.log(75) * 100);
  scroller.scrollLeft = 0;
  seek(0);
  status('Hazır. Çizgiyi kesmek istediğiniz yere sürükleyin ve ✂ düğmesine basın.');
  $('editor').scrollIntoView();
  const id = ++loadId;
  loadThumbs(blob, duration, id).catch(e => console.warn(e));
  if (hasAudio) loadPeaks(blob, duration, id).catch(e => console.warn(e));
}

async function loadThumbs(blob, duration, id) {
  const input = openInput(blob);
  try {
    const track = await input.getPrimaryVideoTrack();
    const sink = new CanvasSink(track, { height: VH - 16, poolSize: 0 });
    const step = Math.max(1, duration / 150);
    const times = [];
    for (let t = 0; t < duration; t += step) times.push(t);
    let i = 0;
    for await (const wrapped of sink.canvasesAtTimestamps(times)) {
      if (id !== loadId) break;
      if (wrapped) thumbs.push({ t: times[i], image: wrapped.canvas });
      i++;
      draw();
    }
  } finally { input.dispose(); }
}

const RATE = 100;                      // saniyede dalga şekli noktası
async function loadPeaks(blob, duration, id) {
  const input = openInput(blob);
  try {
    const sink = new AudioSampleSink(await input.getPrimaryAudioTrack());
    const data = new Float32Array(Math.ceil(duration * RATE) + 1);
    peaks = data;
    let n = 0;
    for await (const sample of sink.samples()) {
      const pcm = new Float32Array(sample.numberOfFrames);
      sample.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' });
      for (let i = 0; i < pcm.length; i++) {
        const p = Math.floor((sample.timestamp + i / sample.sampleRate) * RATE);
        if (p >= 0 && p < data.length) data[p] = Math.max(data[p], Math.abs(pcm[i]));
      }
      sample.close();
      if (id !== loadId) return;
      if (++n % 100 === 0) draw();
    }
    draw();
  } finally { input.dispose(); }
}

/* ---------- Çizim ---------- */
const xOf = t => t * pps - scroller.scrollLeft;
const tOf = x => (x + scroller.scrollLeft) / pps;

function drawClip(k, c, y, h, W) {
  const x = xOf(c.start), w = len(c) * pps;
  if (x > W || x + w < 0) return;
  const isSel = selected && (selected.id === c.id || (linked() && c.link === selected.link));
  ctx.save();
  ctx.beginPath(); ctx.roundRect(x + 1, y, Math.max(2, w - 2), h, 5); ctx.clip();
  ctx.fillStyle = k === 'v' ? '#1f6f78' : '#2d5a3d';
  ctx.fillRect(x, y, w, h);
  if (k === 'v' && thumbs.length) {
    const first = thumbs[0].image, tw = first.width * (h - 16) / first.height;
    for (let px = x + Math.max(0, Math.floor(-x / tw)) * tw; px < Math.min(W, x + w); px += tw) {
      const t = c.in + (px - x) / pps;
      let best = thumbs[0];
      for (const th of thumbs) { if (th.t > t) break; best = th; }
      ctx.drawImage(best.image, px, y + 16, tw, h - 16);
    }
  }
  if (k === 'a' && peaks) {
    ctx.fillStyle = muted() ? '#777' : '#8ee6a8';
    const mid = y + h / 2 + 6;
    for (let px = Math.max(0, x); px < Math.min(W, x + w); px++) {
      const from = Math.floor((c.in + (px - x) / pps) * RATE), to = Math.max(from + 1, Math.floor((c.in + (px + 1 - x) / pps) * RATE));
      let p = 0;
      for (let i = from; i < to && i < peaks.length; i++) p = Math.max(p, peaks[i]);
      const a = Math.max(0.5, Math.sqrt(p) * (h - 20) / 2);
      ctx.fillRect(px, mid - a, 1, a * 2);
    }
  }
  ctx.fillStyle = '#0008'; ctx.fillRect(x, y, w, 15);
  ctx.fillStyle = '#fff'; ctx.font = '11px system-ui';
  ctx.fillText(`${k === 'v' ? '🎬 Video' : '🔊 Ses'}  ${fmt(len(c))}`, Math.max(x, 0) + 6, y + 11);
  ctx.restore();
  if (isSel) {
    ctx.strokeStyle = '#ffd33d'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(x + 2, y + 1, Math.max(2, w - 4), h - 2, 5); ctx.stroke();
    ctx.fillStyle = '#ffd33d';
    ctx.fillRect(x + 1, y + h / 2 - 11, 5, 22); ctx.fillRect(x + w - 6, y + h / 2 - 11, 5, 22);
  }
}

function draw() {
  if (!source) return;
  const W = scroller.clientWidth, ratio = devicePixelRatio || 1;
  $('tlSpace').style.width = `${total() * pps + W * 0.5}px`;
  if (canvas.width !== Math.round(W * ratio)) {
    canvas.width = Math.round(W * ratio); canvas.height = HEIGHT * ratio;
    canvas.style.width = `${W}px`;
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, W, HEIGHT);
  ctx.fillStyle = '#10161d';
  ctx.fillRect(0, VY, W, VH); ctx.fillRect(0, AY, W, AH);

  const step = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600].find(s => s * pps >= 70) ?? 1200;
  ctx.strokeStyle = '#506070'; ctx.fillStyle = '#93a3b5'; ctx.font = '10px ui-monospace,monospace'; ctx.lineWidth = 1;
  for (let i = Math.floor(tOf(0) / step); i * step <= tOf(W); i++) {
    const x = Math.round(xOf(i * step)) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, 14); ctx.lineTo(x, RULER); ctx.stroke();
    ctx.fillText(fmt(i * step).slice(0, step < 1 ? 8 : 5), x + 3, 12);
  }
  for (const c of tracks.v) drawClip('v', c, VY, VH, W);
  for (const c of tracks.a) drawClip('a', c, AY, AH, W);

  if (razor && hoverX !== null) {
    ctx.strokeStyle = '#ff6b6b'; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(hoverX + 0.5, VY); ctx.lineTo(hoverX + 0.5, HEIGHT); ctx.stroke();
    ctx.setLineDash([]);
  }
  const px = xOf(time);
  ctx.fillStyle = '#ff4d4f';
  ctx.fillRect(px - 1, 0, 2, HEIGHT);
  ctx.beginPath(); ctx.moveTo(px - 7, 0); ctx.lineTo(px + 7, 0); ctx.lineTo(px, 12); ctx.fill();
  const cut = $('headCut');
  cut.hidden = px < 0 || px > W;
  cut.style.left = `${Math.max(0, Math.min(W - 30, px - 15))}px`;
  $('timeInfo').textContent = `${fmt(time)} / ${fmt(total())}`;
}

/* ---------- Oynatma ---------- */
function syncMedia() {
  for (const [k, el] of [['v', player], ['a', sound]]) {
    const c = source && clipAt(k, Math.min(time, total() - 0.001));
    if (k === 'v') player.style.opacity = c ? 1 : 0;
    if (!c || (k === 'a' && muted())) { el.pause(); continue; }
    const want = c.in + (time - c.start);
    if (Math.abs(el.currentTime - want) > (playing ? 0.2 : 0.01)) el.currentTime = want;
    if (playing && el.paused) el.play().catch(() => {});
    if (!playing && !el.paused) el.pause();
  }
}

export function seek(t) {
  time = Math.max(0, Math.min(total(), t));
  syncMedia(); draw();
}

export function pause() {
  playing = false; player.pause(); sound.pause();
  $('playBtn').textContent = '▶';
}

function togglePlay() {
  if (!source) return;
  if (playing) return pause();
  if (time >= total() - 0.05) time = 0;
  playing = true; lastTick = performance.now();
  $('playBtn').textContent = '❚❚';
  syncMedia();
}

function tick(now) {
  if (playing) {
    // medya konum ararken saati bekletmek görüntü/ses kaymasını önler
    if (!player.seeking && !sound.seeking) time += Math.max(0, now - lastTick) / 1000;
    lastTick = now;
    if (time >= total()) { time = total(); pause(); }
    else syncMedia();
    const x = xOf(time), W = scroller.clientWidth;
    if (x > W - 40 || x < 0) scroller.scrollLeft = time * pps - 60;
    draw();
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
player.addEventListener('seeked', () => { if (!playing) syncMedia(); });

/* ---------- Düzenleme ---------- */
const snapshot = () => JSON.stringify(tracks);
function remember(state = snapshot()) { undoStack.push(state); redoStack = []; dirty = true; }
function restore(from, to) {
  if (!from.length) return;
  to.push(snapshot());
  tracks = JSON.parse(from.pop());
  selected = null; dirty = true;
  seek(time);
}
const undo = () => restore(undoStack, redoStack);
const redo = () => restore(redoStack, undoStack);

// Seçili (veya verilen) parça ile bağlıysa eşini döndürür.
function group(k, clip) {
  const list = [[k, clip]];
  if (linked()) {
    const other = k === 'v' ? 'a' : 'v';
    for (const c of tracks[other]) if (c.link === clip.link) list.push([other, c]);
  }
  return list;
}
const find = sel => sel && tracks[sel.track].find(c => c.id === sel.id);
const select = (k, c) => { selected = c ? { track: k, id: c.id, link: c.link } : null; };

export function split(t = time, only = null) {
  if (!source || exporting) return;
  // Bağlantı açıkken iki katman; kapalıyken seçili (veya tıklanan) katman kesilir.
  const keys = linked() ? ['v', 'a'] : only ? [only] : selected ? [selected.track] : ['v', 'a'];
  const hits = keys.map(k => [k, clipAt(k, t)]).filter(([, c]) => c && t - c.start >= MIN / 2 && end(c) - t >= MIN / 2);
  if (!hits.length) return status('Burada kesilecek parça yok (parçanın kenarında olabilirsiniz).');
  remember();
  const links = new Map();
  for (const [k, c] of hits) {
    if (!links.has(c.link)) links.set(c.link, uid++);
    const at = c.in + (t - c.start);
    tracks[k].push({ id: uid++, link: links.get(c.link), in: at, out: c.out, start: t });
    c.out = at;
    sortTrack(k);
  }
  selected = null;
  status(`Kesildi: ${fmt(t)}`);
  draw();
}

function remove() {
  const clip = find(selected);
  if (!clip || exporting) return status('Önce silinecek parçaya tıklayın.');
  remember();
  for (const [k, c] of group(selected.track, clip)) {
    tracks[k] = tracks[k].filter(x => x !== c);
    if (magnet()) for (const x of tracks[k]) if (x.start >= end(c) - 0.001) x.start -= len(c);
  }
  selected = null;
  seek(time);
}

/* ---------- Fare / dokunma ---------- */
const snapPoints = skip => [0, time, ...[...tracks.v, ...tracks.a].filter(c => !skip.has(c.id)).flatMap(c => [c.start, end(c)])];

function hit(e) {
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const k = y >= VY && y < VY + VH ? 'v' : y >= AY && y < AY + AH ? 'a' : null;
  const t = tOf(x);
  let clip = null, edge = null;
  if (k) {
    // kenar tutma: önce seçili parçanın kenarları
    const near = c => Math.abs(x - xOf(c.start)) <= 7 ? 'l' : Math.abs(x - xOf(end(c))) <= 7 ? 'r' : null;
    const sel = selected?.track === k ? find(selected) : null;
    if (sel && near(sel)) { clip = sel; edge = near(sel); }
    else {
      clip = clipAt(k, t) ?? tracks[k].find(near) ?? null;
      if (clip) edge = near(clip);
    }
  }
  return { x, y, k, t, clip, edge };
}

canvas.addEventListener('pointerdown', e => {
  if (!source || exporting || e.button) return;
  canvas.setPointerCapture(e.pointerId);
  const h = hit(e);
  if (razor && h.clip) { time = h.t; split(h.t, h.k); return seek(h.t); }
  if (h.y < RULER || !h.clip || Math.abs(h.x - xOf(time)) <= 4) {
    if (h.y >= RULER) selected = null;
    drag = { type: 'scrub' };
    return seek(h.t);
  }
  pause();
  select(h.k, h.clip);
  const items = group(h.k, h.clip).map(([k, c]) => ({ k, id: c.id, orig: { ...c } }));
  drag = { type: h.edge ? 'trim' + h.edge : 'move', x: h.x, items, before: snapshot(), moved: false };
  draw();
});

canvas.addEventListener('pointermove', e => {
  if (!source) return;
  const h = hit(e);
  hoverX = h.x;
  if (!drag) {
    canvas.style.cursor = razor ? 'crosshair' : h.edge ? 'ew-resize' : h.clip ? 'grab' : 'pointer';
    if (razor) draw();
    return;
  }
  if (drag.type === 'scrub') return seek(h.t);
  if (!drag.moved && Math.abs(h.x - drag.x) < 4) return;
  drag.moved = true;
  tracks = JSON.parse(drag.before);
  let delta = (h.x - drag.x) / pps;
  const first = drag.items[0].orig;
  const skip = new Set(drag.items.map(i => i.id));

  // mıknatıs: kenarları yakın noktalara yapıştır
  const edges = drag.type === 'triml' ? [first.start] : drag.type === 'trimr' ? [end(first)] : [first.start, end(first)];
  let best = 8 / pps, snap = 0;
  for (const p of snapPoints(skip)) for (const q of edges) if (Math.abs(p - q - delta) < best) { best = Math.abs(p - q - delta); snap = p - q - delta; }
  delta += snap;

  const clips = drag.items.map(i => ({ k: i.k, c: tracks[i.k].find(c => c.id === i.id), o: i.orig }));
  const clamp = (lo, hi) => { delta = Math.max(lo, Math.min(hi, delta)); };
  const prevEnd = ({ k, o }) => Math.max(0, ...tracks[k].filter(c => !skip.has(c.id) && end(c) <= o.start + 0.001).map(end));
  const nextStart = ({ k, o }) => Math.min(Infinity, ...tracks[k].filter(c => !skip.has(c.id) && c.start >= end(o) - 0.001).map(c => c.start));

  if (drag.type === 'move') {
    if (magnet()) {                    // sırayı değiştir, boşluk bırakma
      const center = Math.max(0, first.start + delta) + len(first) / 2;
      for (const { k, c } of clips) {
        const rest = tracks[k].filter(x => x !== c);
        let i = rest.findIndex(x => x.start + len(x) / 2 > center);
        if (i < 0) i = rest.length;
        rest.splice(i, 0, c);
        let t = 0;
        for (const x of rest) { x.start = t; t += len(x); }
        tracks[k] = rest;
      }
    } else {
      for (const it of clips) clamp(prevEnd(it) - it.o.start, nextStart(it) - end(it.o));
      for (const { k, c, o } of clips) { c.start = o.start + delta; sortTrack(k); }
    }
  } else if (drag.type === 'triml') {
    for (const it of clips) clamp(magnet() ? -it.o.in : Math.max(-it.o.in, prevEnd(it) - it.o.start), len(it.o) - MIN);
    for (const { k, c, o } of clips) {
      c.in = o.in + delta;
      if (!magnet()) c.start = o.start + delta;
      else for (const x of tracks[k]) if (x !== c && x.start >= end(o) - 0.001) x.start -= delta;
    }
  } else {
    for (const it of clips) clamp(MIN - len(it.o), Math.min(source.duration - it.o.out, magnet() ? Infinity : nextStart(it) - end(it.o)));
    for (const { k, c, o } of clips) {
      c.out = o.out + delta;
      if (magnet()) for (const x of tracks[k]) if (x !== c && x.start >= end(o) - 0.001) x.start += delta;
    }
  }
  draw();
});

for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => {
  if (drag?.moved && drag.before !== snapshot()) remember(drag.before);
  const edited = drag && drag.type !== 'scrub';
  drag = null;
  if (edited) seek(time);
});
canvas.addEventListener('pointerleave', () => { hoverX = null; draw(); });

function zoomTo(value, anchorT = time) {
  const x = xOf(anchorT);
  $('zoom').value = value;
  pps = 4 * Math.pow(75, $('zoom').value / 100);    // 4 – 300 px/sn
  draw();
  scroller.scrollLeft = anchorT * pps - x;
  draw();
}
scroller.addEventListener('scroll', draw);
scroller.addEventListener('wheel', e => {
  if (!source) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) zoomTo(+$('zoom').value - Math.sign(e.deltaY) * 5, tOf(e.clientX - canvas.getBoundingClientRect().left));
  else scroller.scrollLeft += e.deltaX || e.deltaY;
}, { passive: false });
addEventListener('resize', draw);

/* ---------- Düğmeler ve kısayollar ---------- */
const toggle = (id, after) => { $(id).onclick = () => { $(id).setAttribute('aria-pressed', $(id).getAttribute('aria-pressed') !== 'true'); after?.(); draw(); }; };
toggle('linkBtn', () => { selected = null; });
toggle('magnetBtn');
toggle('muteBtn', () => { dirty = true; syncMedia(); });
toggle('razorBtn', () => { razor = !razor; });
$('playBtn').onclick = togglePlay;
$('splitBtn').onclick = () => split();
$('headCut').onclick = () => split();
$('deleteBtn').onclick = remove;
$('undoBtn').onclick = undo;
$('redoBtn').onclick = redo;
$('zoom').oninput = () => zoomTo($('zoom').value);
$('exportBtn').onclick = exportMp4;
$('rawBtn').onclick = () => { if (source) { download(source.blob, source.blob.type.includes('mp4') ? 'mp4' : source.blob.type.includes('webm') ? 'webm' : 'video'); dirty = false; } };

export function handleKey(e) {
  if (!source || exporting || /^(SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.code === 'KeyB') { e.preventDefault(); if (!e.repeat) split(); return; }
  if (mod && e.code === 'KeyZ') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && e.code === 'KeyY') { e.preventDefault(); return redo(); }
  if (mod || e.altKey) return;
  const step = e.shiftKey ? 1 : 1 / 30;
  const actions = {
    Space: () => !e.repeat && togglePlay(), KeyS: () => !e.repeat && split(), KeyB: () => !e.repeat && split(),
    KeyC: () => $('razorBtn').click(), Delete: remove, Backspace: remove,
    ArrowLeft: () => { pause(); seek(time - step); }, ArrowRight: () => { pause(); seek(time + step); },
    Home: () => seek(0), End: () => seek(total()), Escape: () => { if (razor) $('razorBtn').click(); selected = null; draw(); },
  };
  if (actions[e.code]) { e.preventDefault(); actions[e.code](); }
}

/* ---------- MP4 dışa aktarma ---------- */
async function ensureAac(numberOfChannels, sampleRate) {
  if (await canEncodeAudio('aac', { numberOfChannels, sampleRate, bitrate: 160_000 })) return;
  const { registerAacEncoder } = await import('./vendor/mediabunny-aac-encoder.min.mjs');
  registerAacEncoder();
}

async function renderMp4(blob, edit, maxSide, onProgress) {
  const input = openInput(blob);
  let output;
  try {
    const vTrack = await input.getPrimaryVideoTrack();
    const aTrack = edit.a.length ? await input.getPrimaryAudioTrack() : null;
    const w = await vTrack.getDisplayWidth(), h = await vTrack.getDisplayHeight();
    const scale = maxSide ? Math.min(1, maxSide / Math.max(w, h)) : 1;
    const width = Math.round(w * scale / 2) * 2, height = Math.round(h * scale / 2) * 2;
    if (!await canEncodeVideo('avc', { width, height }))
      throw new Error('Tarayıcınız bu boyutta H.264 üretemiyor. Daha düşük çözünürlük seçin veya güncel Chrome/Edge kullanın.');

    output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const video = new VideoSampleSource({ codec: 'avc', bitrate: QUALITY_HIGH, keyFrameInterval: 2, transform: { width, height, fit: 'contain' } });
    output.addVideoTrack(video, { frameRate: 30 });
    let audio, rate, channels;
    if (aTrack) {
      rate = await aTrack.getSampleRate(); channels = await aTrack.getNumberOfChannels();
      await ensureAac(channels, rate);
      audio = new AudioSampleSource({ codec: 'aac', bitrate: 160_000 });
      output.addAudioTrack(audio);
    }
    await output.start();

    const duration = Math.max(...[...edit.v, ...edit.a].map(end));
    const frames = Math.round(duration * 30);

    const videoJob = async () => {
      const sink = new VideoSampleSink(vTrack);
      const first = await vTrack.getFirstTimestamp();
      const black = new OffscreenCanvas(width, height);
      black.getContext('2d').fillRect(0, 0, width, height);
      let frame = 0;
      const emit = async sample => {
        sample.setTimestamp(frame / 30); sample.setDuration(1 / 30);
        await video.add(sample);
        sample.close();
        onProgress(++frame / frames);
      };
      const fillBlack = async until => { while (frame < until) await emit(new VideoSample(black, { timestamp: 0, duration: 1 / 30 })); };
      for (const c of edit.v) {
        await fillBlack(Math.round(c.start * 30));
        const count = Math.round(end(c) * 30) - frame;
        const times = Array.from({ length: count }, (_, i) => Math.max(first, c.in + i / 30));
        for await (const sample of sink.samplesAtTimestamps(times)) {
          if (sample) await emit(sample); else await fillBlack(frame + 1);
        }
      }
      await fillBlack(frames);
      video.close();
    };

    const audioJob = async () => {
      if (!audio) return;
      const sink = new AudioSampleSink(aTrack);
      let pos = 0;                     // yazılan örnek sayısı
      const emit = async (data, n) => {
        const s = new AudioSample({ data, format: 'f32-planar', numberOfChannels: channels, sampleRate: rate, timestamp: pos / rate });
        await audio.add(s);
        s.close();
        pos += n;
      };
      const silence = async until => {
        while (pos < until) { const n = Math.min(rate, until - pos); await emit(new Float32Array(n * channels), n); }
      };
      for (const c of edit.a) {
        await silence(Math.round(c.start * rate));
        const stopAt = Math.round(end(c) * rate);
        for await (const sample of sink.samples(c.in, c.out)) {
          const from = Math.max(0, Math.round((c.in - sample.timestamp) * rate));
          const n = Math.min(sample.numberOfFrames - from, stopAt - pos);
          if (n > 0) {
            const data = new Float32Array(n * channels);
            for (let ch = 0; ch < channels; ch++)
              sample.copyTo(data.subarray(ch * n, (ch + 1) * n), { planeIndex: ch, format: 'f32-planar', frameOffset: from, frameCount: n });
            await emit(data, n);
          }
          sample.close();
        }
        await silence(stopAt);
      }
      await silence(Math.round(duration * rate));
      audio.close();
    };

    await Promise.all([videoJob(), audioJob()]);
    await output.finalize();
    return new Blob([output.target.buffer], { type: 'video/mp4' });
  } catch (e) {
    await output?.cancel().catch(() => {});
    throw e;
  } finally { input.dispose(); }
}

function download(blob, ext) {
  const a = document.createElement('a');
  const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[:T]/g, '-');
  a.href = URL.createObjectURL(blob);
  a.download = `kayit-${d}.${ext}`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

async function exportMp4() {
  if (!source || exporting) return;
  if (!tracks.v.length && !tracks.a.length) return status('Zaman çizelgesi boş.');
  exporting = true;
  pause();
  const locked = ['exportBtn', 'startBtn', 'fileInput'];
  locked.forEach(id => { $(id).disabled = true; });
  $('progress').hidden = false; $('progress').value = 0;
  status('MP4 oluşturuluyor… Bu sekmeyi açık tutun.');
  try {
    const edit = JSON.parse(snapshot());
    if (muted()) edit.a = [];
    const mp4 = await renderMp4(source.blob, edit, Number($('res').value), p => { $('progress').value = p; });
    download(mp4, 'mp4');
    dirty = false; downloaded();
    status(`MP4 indirildi (${(mp4.size / 1048576).toFixed(1)} MB).`);
  } catch (e) {
    console.error(e);
    status('Dışa aktarma başarısız: ' + e.message);
  } finally {
    exporting = false;
    locked.forEach(id => { $(id).disabled = false; });
    $('progress').hidden = true;
  }
}

let downloadedHandler = () => {};
export const onDownloaded = fn => { downloadedHandler = fn; };
function downloaded() { downloadedHandler(); }
