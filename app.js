import {
  Input, Output, Conversion, ALL_FORMATS, BlobSource, BufferTarget, Mp4OutputFormat, WebMOutputFormat,
  VideoSampleSink, AudioSampleSink, VideoSampleSource, AudioSampleSource, canEncodeVideo, canEncodeAudio, QUALITY_HIGH,
} from 'mediabunny';

const $ = id => document.getElementById(id);
const status = msg => { $('status').textContent = msg; };
const fmt = t => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/* ---------- Kayıt ---------- */
let rec = null;            // etkin kayıt oturumu
let starting = false;
let unsaved = false;

async function listDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const devices = await navigator.mediaDevices.enumerateDevices();
  for (const [id, kind] of [['micDevice', 'audioinput'], ['camDevice', 'videoinput']]) {
    const sel = $(id), current = sel.value;
    sel.length = 1;
    devices.filter(d => d.kind === kind && d.deviceId && d.label).forEach(d => sel.add(new Option(d.label, d.deviceId)));
    sel.value = current;
    if (sel.selectedIndex < 0) sel.value = '';
  }
}
listDevices();

async function videoFor(stream) {
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.srcObject = stream;
  await v.play();
  return v;
}

// Arka plandaki sekmede de çalışan zamanlayıcı (requestAnimationFrame durur).
function ticker(fn, ms) {
  const url = URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${ms})`], { type: 'text/javascript' }));
  const w = new Worker(url);
  w.onmessage = fn;
  return () => { w.terminate(); URL.revokeObjectURL(url); };
}

function compose(screen, camera) {
  const base = screen || camera;
  const scale = Math.min(1, 1920 / base.videoWidth, 1920 / base.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(base.videoWidth * scale / 2) * 2;
  canvas.height = Math.round(base.videoHeight * scale / 2) * 2;
  const ctx = canvas.getContext('2d');
  const contain = v => {
    const k = Math.min(canvas.width / v.videoWidth, canvas.height / v.videoHeight);
    const w = v.videoWidth * k, h = v.videoHeight * k;
    ctx.drawImage(v, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  };
  let track;
  const draw = () => {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (screen) {
      contain(screen);
      if (camera.videoWidth) {
        const w = canvas.width * $('camSize').value / 100;
        const h = w * camera.videoHeight / camera.videoWidth;
        const m = canvas.width * 0.015, p = $('camPos').value;
        const x = p.endsWith('l') ? m : canvas.width - w - m;
        const y = p.startsWith('t') ? m : canvas.height - h - m;
        ctx.drawImage(camera, x, y, w, h);
        ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(2, canvas.width / 640); ctx.strokeRect(x, y, w, h);
      }
    } else contain(camera);
    track?.requestFrame?.();
  };
  draw();
  const manual = 'CanvasCaptureMediaStreamTrack' in window && 'requestFrame' in CanvasCaptureMediaStreamTrack.prototype;
  const stream = canvas.captureStream(manual ? 0 : 30);
  track = stream.getVideoTracks()[0];
  return { canvas, track, stop: ticker(draw, 1000 / 30) };
}

async function start() {
  if (starting || rec) return;
  const want = { screen: $('useScreen').checked, camera: $('useCamera').checked, mic: $('useMic').checked, system: $('useSystem').checked };
  if (!want.screen && !want.camera) return status('En az ekran veya kamerayı seçin.');
  if (unsaved && !confirm('İndirilmemiş kayıt silinecek. Devam edilsin mi?')) return;
  if (!navigator.mediaDevices || !window.MediaRecorder) return status('Bu tarayıcı kayıt yapamıyor. Güncel Chrome veya Edge kullanın.');
  if (want.screen && !navigator.mediaDevices.getDisplayMedia) return status('Bu cihaz ekran kaydını desteklemiyor (mobil tarayıcılar gibi). “Ekran” seçimini kaldırın.');
  starting = true; $('startBtn').disabled = true;
  const streams = [], cleanups = [];
  const cleanup = () => { cleanups.forEach(f => f()); streams.forEach(s => s.getTracks().forEach(t => t.stop())); };
  try {
    let display, user;
    if (want.screen) {
      display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: want.system });
      streams.push(display);
    }
    if (want.camera || want.mic) {
      const dev = id => $(id).value ? { deviceId: { exact: $(id).value } } : {};
      user = await navigator.mediaDevices.getUserMedia({
        video: want.camera ? { ...dev('camDevice'), width: { ideal: 1280 }, height: { ideal: 720 } } : false,
        audio: want.mic ? { ...dev('micDevice'), echoCancellation: true, noiseSuppression: true } : false,
      });
      streams.push(user);
      listDevices();
    }

    let videoTrack, visual;
    if (want.camera) {
      const screenV = display && await videoFor(display);
      const camV = await videoFor(new MediaStream(user.getVideoTracks()));
      const c = compose(screenV, camV);
      cleanups.push(c.stop);
      streams.push(new MediaStream([c.track]));
      videoTrack = c.track; visual = c.canvas;
    } else {
      videoTrack = display.getVideoTracks()[0];
      visual = await videoFor(display);
    }

    const audioTracks = [...(display?.getAudioTracks() ?? []), ...(user?.getAudioTracks() ?? [])];
    const tracks = [videoTrack];
    if (audioTracks.length) {
      const ac = new AudioContext({ sampleRate: 48000 });
      cleanups.push(() => ac.close());
      const dest = ac.createMediaStreamDestination();
      audioTracks.forEach(t => ac.createMediaStreamSource(new MediaStream([t])).connect(dest));
      await ac.resume();
      tracks.push(...dest.stream.getAudioTracks());
    }

    const mimeType = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
      .find(m => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(new MediaStream(tracks), { mimeType, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 160_000 });
    const chunks = [];
    recorder.ondataavailable = e => e.data.size && chunks.push(e.data);

    const session = { recorder, marks: [], elapsed: 0, since: performance.now() };
    session.now = () => (session.elapsed + (session.since ? performance.now() - session.since : 0)) / 1000;
    recorder.onstop = async () => {
      const duration = session.now();
      cleanup(); cleanups.length = 0;
      session.stopTimer();
      session.pip?.close();
      rec = null; setRecordingUI(false);
      $('preview').hidden = true; $('preview').replaceChildren();
      const blob = new Blob(chunks, { type: recorder.mimeType });
      if (!blob.size) return status('Kayıt boş.');
      unsaved = true;
      await openEditor(blob, session.marks, duration);
    };
    recorder.onerror = e => { status('Kayıt hatası: ' + (e.error?.message ?? 'bilinmiyor')); stop(); };
    display?.getVideoTracks()[0].addEventListener('ended', stop);

    recorder.start(1000);
    session.since = performance.now();
    session.stopTimer = ticker(updateTimer, 100);
    rec = session;
    player.pause();
    $('editor').hidden = true;
    $('preview').replaceChildren(visual); $('preview').hidden = false;
    if (visual.tagName === 'VIDEO') visual.play();
    setRecordingUI(true);
    status('Kayıt sürüyor…');
  } catch (e) {
    cleanup();
    $('startBtn').disabled = false;
    status(e.name === 'NotAllowedError' ? 'İzin verilmedi veya paylaşım iptal edildi.' : 'Kayıt başlatılamadı: ' + e.message);
  } finally { starting = false; }
}

function setRecordingUI(on) {
  $('startBtn').disabled = on;
  for (const id of ['pauseBtn', 'markBtn', 'stopBtn']) $(id).disabled = !on;
  $('floatBtn').disabled = !on || !('documentPictureInPicture' in window);
  for (const id of ['useScreen', 'useCamera', 'useMic', 'useSystem', 'micDevice', 'camDevice', 'fileInput']) $(id).disabled = on;
  $('pauseBtn').textContent = 'Duraklat';
}

function updateTimer() {
  if (!rec) return;
  const text = `${fmt(rec.now())}${rec.marks.length ? ` · ${rec.marks.length} ✂` : ''}`;
  $('timer').textContent = text;
  const pipTime = rec.pip?.document.getElementById('t');
  if (pipTime) pipTime.textContent = text;
}

function mark() {
  if (!rec) return;
  rec.marks.push(rec.now());
  status(`Kesme noktası: ${fmt(rec.marks.at(-1))}`);
  updateTimer();
}

function togglePause() {
  if (!rec) return;
  if (rec.recorder.state === 'recording') {
    rec.recorder.pause(); rec.elapsed += performance.now() - rec.since; rec.since = 0;
    $('pauseBtn').textContent = 'Devam et';
  } else if (rec.recorder.state === 'paused') {
    rec.recorder.resume(); rec.since = performance.now();
    $('pauseBtn').textContent = 'Duraklat';
  }
}

function stop() {
  if (!rec || rec.recorder.state === 'inactive') return;
  if (rec.since) { rec.elapsed += performance.now() - rec.since; rec.since = 0; }
  rec.recorder.stop();
}

async function openFloating() {
  if (!rec) return;
  const win = await documentPictureInPicture.requestWindow({ width: 320, height: 130 });
  if (!rec) return win.close();
  rec.pip = win;
  win.document.body.style.cssText = 'margin:0;padding:10px;background:#18202a;color:#fff;font:14px system-ui;text-align:center';
  const time = win.document.createElement('div');
  time.id = 't'; time.style.cssText = 'font:600 20px monospace;margin-bottom:8px';
  win.document.body.append(time);
  for (const [label, fn] of [['✂ Kes (Ctrl+B)', mark], ['Duraklat/Devam', togglePause], ['■ Bitir', stop]]) {
    const b = win.document.createElement('button');
    b.textContent = label; b.onclick = fn; b.style.cssText = 'margin:2px;padding:6px';
    win.document.body.append(b);
  }
  win.addEventListener('keydown', onKey);
  updateTimer();
}

/* ---------- Düzenleyici ---------- */
const player = $('player');
let source = null;         // { blob, duration }
let segments = [];         // { start, end, keep }
let selected = 0;
let history = [];
let exporting = false;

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

async function openEditor(blob, marks = [], fallbackDuration = 0) {
  status('Video hazırlanıyor…');
  try { blob = await makeSeekable(blob); } catch (e) { console.warn(e); }
  let duration = fallbackDuration;
  const input = openInput(blob);
  try {
    if (!await input.getPrimaryVideoTrack()) throw new Error('görüntü izi yok');
    duration = await input.computeDuration();
  } catch (e) {
    return status('Video açılamadı: ' + e.message);
  } finally { input.dispose(); }

  if (player.src) URL.revokeObjectURL(player.src);
  source = { blob, duration };
  player.src = URL.createObjectURL(blob);
  const points = [0, ...marks.filter(m => m > 0.1 && m < duration - 0.1), duration];
  segments = [];
  for (let i = 1; i < points.length; i++)
    if (points[i] - points[i - 1] > 0.05) segments.push({ start: points[i - 1], end: points[i], keep: true });
    else if (segments.length) segments.at(-1).end = points[i];
  selected = 0; history = [];
  $('editor').hidden = false;
  render();
  status('Hazır. Oynatma çizgisini istediğiniz yere getirip Ctrl+B ile bölün.');
  $('editor').scrollIntoView({ behavior: 'smooth' });
}

function render() {
  if (!source) return;
  $('segments').replaceChildren(...segments.map((s, i) => {
    const d = document.createElement('div');
    d.className = 'seg' + (s.keep ? '' : ' off') + (i === selected ? ' sel' : '');
    d.style.left = `${s.start / source.duration * 100}%`;
    d.style.width = `${(s.end - s.start) / source.duration * 100}%`;
    return d;
  }));
  renderTime();
}

function renderTime() {
  if (!source) return;
  const kept = segments.reduce((a, s) => a + (s.keep ? s.end - s.start : 0), 0);
  $('playhead').style.left = `${Math.min(100, player.currentTime / source.duration * 100)}%`;
  $('timeInfo').textContent = `${fmt(player.currentTime)} / ${fmt(source.duration)} · çıktı: ${fmt(kept)}`;
}

const segmentAt = t => { const i = segments.findIndex(s => t < s.end); return i < 0 ? segments.length - 1 : i; };
const snapshot = () => history.push(JSON.stringify(segments));

function split() {
  if (!source) return;
  const t = player.currentTime, i = segmentAt(t), s = segments[i];
  if (t - s.start < 0.05 || s.end - t < 0.05) return status('Parça sınırına çok yakın.');
  snapshot();
  segments.splice(i, 1, { ...s, end: t }, { ...s, start: t });
  selected = i + 1;
  status(`Bölündü: ${fmt(t)}`);
  render();
}

function toggleKeep() {
  if (!segments[selected]) return;
  snapshot();
  segments[selected].keep = !segments[selected].keep;
  render();
}

function undo() {
  if (!history.length) return;
  segments = JSON.parse(history.pop());
  selected = Math.min(selected, segments.length - 1);
  render();
}

function seek(t) {
  player.currentTime = Math.max(0, Math.min(source.duration, t));
  selected = segmentAt(player.currentTime);
  render();
}

function togglePlay() {
  if (!source) return;
  if (!player.paused) return player.pause();
  const last = segments.findLast(s => s.keep);
  if (last && player.currentTime >= last.end - 0.05) player.currentTime = segments.find(s => s.keep).start;
  player.play();
}

// Oynatırken atılan parçaları atla.
function frame() {
  if (source && !player.paused) {
    const t = player.currentTime;
    if (!segments[segmentAt(t)].keep) {
      const next = segments.find(s => s.keep && s.start >= t);
      if (next) player.currentTime = next.start; else player.pause();
    }
    renderTime();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
player.addEventListener('seeked', renderTime);
player.addEventListener('play', () => { $('playBtn').textContent = '❚❚ Durdur (Boşluk)'; });
player.addEventListener('pause', () => { $('playBtn').textContent = '▶ Oynat (Boşluk)'; });
player.addEventListener('click', togglePlay);

$('timeline').addEventListener('pointerdown', e => {
  const move = ev => {
    const r = $('timeline').getBoundingClientRect();
    seek((ev.clientX - r.left) / r.width * source.duration);
  };
  move(e);
  $('timeline').setPointerCapture(e.pointerId);
  $('timeline').onpointermove = move;
  $('timeline').onpointerup = $('timeline').onpointercancel = () => { $('timeline').onpointermove = null; };
});

/* ---------- MP4 dışa aktarma ---------- */
async function ensureAac(channels, sampleRate) {
  const opts = { numberOfChannels: channels, sampleRate, bitrate: 160_000 };
  if (await canEncodeAudio('aac', opts)) return;
  const { registerAacEncoder } = await import('./vendor/mediabunny-aac-encoder.min.mjs');
  registerAacEncoder();
}

async function renderMp4(blob, ranges, maxSide, onProgress) {
  const input = openInput(blob);
  let output;
  try {
    const vTrack = await input.getPrimaryVideoTrack();
    const aTrack = await input.getPrimaryAudioTrack();
    const w = await vTrack.getDisplayWidth(), h = await vTrack.getDisplayHeight();
    const scale = maxSide ? Math.min(1, maxSide / Math.max(w, h)) : 1;
    const width = Math.round(w * scale / 2) * 2, height = Math.round(h * scale / 2) * 2;
    if (!await canEncodeVideo('avc', { width, height }))
      throw new Error('Tarayıcınız bu boyutta H.264 üretemiyor. Daha düşük çözünürlük seçin veya güncel Chrome/Edge kullanın.');

    output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const video = new VideoSampleSource({ codec: 'avc', bitrate: QUALITY_HIGH, keyFrameInterval: 2, transform: { width, height, fit: 'contain' } });
    output.addVideoTrack(video, { frameRate: 30 });
    let audio;
    if (aTrack) {
      await ensureAac(await aTrack.getNumberOfChannels(), await aTrack.getSampleRate());
      audio = new AudioSampleSource({ codec: 'aac', bitrate: 160_000 });
      output.addAudioTrack(audio);
    }
    await output.start();

    const total = ranges.reduce((a, r) => a + r.end - r.start, 0);
    const videoJob = async () => {
      const sink = new VideoSampleSink(vTrack);
      const first = await vTrack.getFirstTimestamp();
      let frameNo = 0, offset = 0;
      for (const r of ranges) {
        offset += r.end - r.start;
        const count = Math.round(offset * 30) - frameNo;   // toplamda kayma olmasın
        const times = Array.from({ length: count }, (_, i) => Math.max(first, r.start + i / 30));
        for await (const sample of sink.samplesAtTimestamps(times)) {
          const t = frameNo++ / 30;
          if (!sample) continue;
          sample.setTimestamp(t);
          sample.setDuration(1 / 30);
          await video.add(sample);
          sample.close();
          onProgress(t / total);
        }
      }
      video.close();
    };
    const audioJob = async () => {
      if (!audio) return;
      const sink = new AudioSampleSink(aTrack);
      let offset = 0;
      for (const r of ranges) {
        for await (const sample of sink.samples(r.start, r.end)) {
          const rate = sample.sampleRate;
          const from = Math.max(0, Math.round((r.start - sample.timestamp) * rate));
          const to = Math.min(sample.numberOfFrames, Math.round((r.end - sample.timestamp) * rate));
          if (to > from) {
            const part = sample.trim(from, to);
            part.setTimestamp(offset + Math.max(0, sample.timestamp + from / rate - r.start));
            await audio.add(part);
            part.close();
          }
          sample.close();
        }
        offset += r.end - r.start;
      }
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
  const ranges = segments.filter(s => s.keep).map(s => ({ start: s.start, end: s.end }));
  // yan yana duran parçaları birleştir
  for (let i = ranges.length - 1; i > 0; i--)
    if (Math.abs(ranges[i].start - ranges[i - 1].end) < 1e-6) { ranges[i - 1].end = ranges[i].end; ranges.splice(i, 1); }
  if (!ranges.length) return status('Tüm parçalar atılmış; aktarılacak bir şey yok.');
  exporting = true;
  const locked = ['exportBtn', 'startBtn', 'fileInput'];
  locked.forEach(id => { $(id).disabled = true; });
  $('progress').hidden = false; $('progress').value = 0;
  player.pause();
  status('MP4 oluşturuluyor… Bu sekmeyi açık tutun.');
  try {
    const mp4 = await renderMp4(source.blob, ranges, Number($('res').value), p => { $('progress').value = p; });
    download(mp4, 'mp4');
    unsaved = false;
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

/* ---------- Olaylar ---------- */
function onKey(e) {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.code === 'KeyB') {
    e.preventDefault();
    if (!e.repeat) rec ? mark() : split();
    return;
  }
  if (rec || !source || exporting || /^(INPUT|SELECT)$/.test(e.target.tagName)) return;
  if (mod && e.code === 'KeyZ') { e.preventDefault(); undo(); }
  else if (mod || e.altKey) return;
  else if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) togglePlay(); }
  else if (e.code === 'Delete' || e.code === 'Backspace') { e.preventDefault(); toggleKeep(); }
  else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
    e.preventDefault();
    seek(player.currentTime + (e.code === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 0.1 : 1));
  }
}
document.addEventListener('keydown', onKey);
// Odak düğmede kalırsa Boşluk hem düğmeyi hem oynatmayı tetiklemesin.
document.addEventListener('click', e => e.target.closest('button')?.blur());

$('startBtn').onclick = start;
$('stopBtn').onclick = stop;
$('pauseBtn').onclick = togglePause;
$('markBtn').onclick = mark;
$('floatBtn').onclick = () => openFloating().catch(e => status('Panel açılamadı: ' + e.message));
$('playBtn').onclick = togglePlay;
$('splitBtn').onclick = split;
$('deleteBtn').onclick = toggleKeep;
$('undoBtn').onclick = undo;
$('exportBtn').onclick = exportMp4;
$('rawBtn').onclick = () => { if (source) { download(source.blob, source.blob.type.includes('mp4') ? 'mp4' : source.blob.type.includes('webm') ? 'webm' : 'video'); unsaved = false; } };
$('fileInput').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || (unsaved && !confirm('İndirilmemiş kayıt silinecek. Devam edilsin mi?'))) return;
  unsaved = false;
  await openEditor(file);
};
window.addEventListener('beforeunload', e => { if (rec || unsaved) { e.preventDefault(); e.returnValue = ''; } });
