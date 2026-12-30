import { openEditor, handleKey, split, pause as pausePlayer, onDownloaded, dirty, exporting } from './editor.js';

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
  if (starting || rec || exporting) return;
  const want = { screen: $('useScreen').checked, camera: $('useCamera').checked, mic: $('useMic').checked, system: $('useSystem').checked };
  if (!want.screen && !want.camera) return status('En az ekran veya kamerayı seçin.');
  if ((unsaved || dirty) && !confirm('İndirilmemiş kayıt silinecek. Devam edilsin mi?')) return;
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
    pausePlayer();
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

/* ---------- Olaylar ---------- */
function onKey(e) {
  if (!rec) return handleKey(e);
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyB') { e.preventDefault(); if (!e.repeat) mark(); }
}
document.addEventListener('keydown', onKey);
// Odak düğmede kalırsa Boşluk hem düğmeyi hem oynatmayı tetiklemesin.
document.addEventListener('click', e => e.target.closest('button')?.blur());

$('startBtn').onclick = start;
$('stopBtn').onclick = stop;
$('pauseBtn').onclick = togglePause;
$('markBtn').onclick = mark;
$('floatBtn').onclick = () => openFloating().catch(e => status('Panel açılamadı: ' + e.message));
$('rawBtn').addEventListener('click', () => { unsaved = false; });
onDownloaded(() => { unsaved = false; });
$('fileInput').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || ((unsaved || dirty) && !confirm('İndirilmemiş çalışma silinecek. Devam edilsin mi?'))) return;
  unsaved = false;
  await openEditor(file);
};
window.addEventListener('beforeunload', e => { if (rec || unsaved || dirty) { e.preventDefault(); e.returnValue = ''; } });
