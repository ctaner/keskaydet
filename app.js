import { openEditor, handleKey, split, pause as pausePlayer, onDownloaded, dirty, exporting } from './editor.js?v=5';

const $ = id => document.getElementById(id);
const status = msg => { $('status').textContent = msg; };
const fmt = t => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/* ---------- Kamera zoom ---------- */
let panX = 0.5, panY = 0.5;          // yakınlaştırılmış kadrajın konumu (0–1)
const zoom = () => Number($('camZoom').value);

function setZoom(value) {
  $('camZoom').value = value;
  $('zoomText').textContent = `${zoom().toFixed(1)}×`;
}
$('camZoom').oninput = () => setZoom($('camZoom').value);
$('zoomReset').onclick = () => { panX = panY = 0.5; setZoom(1); };

// Kamerayı zoom ve kadraj ayarına göre kırparak çizer.
function drawCamera(ctx, v, x, y, w, h) {
  const sw = v.videoWidth / zoom(), sh = v.videoHeight / zoom();
  ctx.drawImage(v, (v.videoWidth - sw) * panX, (v.videoHeight - sh) * panY, sw, sh, x, y, w, h);
}

$('preview').addEventListener('wheel', e => {
  if (!$('useCamera').checked) return;
  e.preventDefault();
  setZoom(zoom() - Math.sign(e.deltaY) * 0.1);
}, { passive: false });
$('preview').addEventListener('pointerdown', e => {
  const box = $('preview');
  box.setPointerCapture(e.pointerId);
  let lx = e.clientX, ly = e.clientY;
  const clamp = v => Math.max(0, Math.min(1, v));
  box.onpointermove = ev => {
    if (zoom() > 1) {
      panX = clamp(panX - (ev.clientX - lx) / (box.clientWidth * (zoom() - 1)));
      panY = clamp(panY - (ev.clientY - ly) / (box.clientHeight * (zoom() - 1)));
    }
    lx = ev.clientX; ly = ev.clientY;
  };
  box.onpointerup = box.onpointercancel = () => { box.onpointermove = null; };
});

const deviceChoice = id => $(id).value ? { deviceId: { exact: $(id).value } } : {};
const cameraConstraints = () => ({ ...deviceChoice('camDevice'), width: { ideal: 1920 }, height: { ideal: 1080 } });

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
navigator.mediaDevices?.addEventListener?.('devicechange', listDevices);

// Tarayıcı aygıt adlarını ancak izin verildikten sonra gösterir.
$('devicesBtn').onclick = async () => {
  let granted = 0;
  for (const kind of ['audio', 'video']) {      // biri yoksa diğeri yine listelensin
    try {
      (await navigator.mediaDevices.getUserMedia({ [kind]: true })).getTracks().forEach(t => t.stop());
      granted++;
    } catch (e) { console.warn(e); }
  }
  await listDevices();
  status(granted ? 'Kaynaklar listelendi; kutulardan seçebilirsiniz.' : 'Kamera/mikrofon izni verilmedi veya aygıt bulunamadı.');
};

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
        drawCamera(ctx, camera, x, y, w, h);
        ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(2, canvas.width / 640); ctx.strokeRect(x, y, w, h);
      }
    } else {
      const k = Math.min(canvas.width / camera.videoWidth, canvas.height / camera.videoHeight);
      const w = camera.videoWidth * k, h = camera.videoHeight * k;
      drawCamera(ctx, camera, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    }
    track?.requestFrame?.();
  };
  draw();
  const manual = 'CanvasCaptureMediaStreamTrack' in window && 'requestFrame' in CanvasCaptureMediaStreamTrack.prototype;
  const stream = canvas.captureStream(manual ? 0 : 30);
  track = stream.getVideoTracks()[0];
  return { canvas, track, stop: ticker(draw, 1000 / 30) };
}

/* ---------- Kaynaklar ve önizleme ---------- */
let studio = null;           // açık kaynaklar: kayıttan önce önizlenen, kayıtta aynen kullanılan

const wanted = () => ({ screen: $('useScreen').checked, camera: $('useCamera').checked, mic: $('useMic').checked, system: $('useSystem').checked });

function checkSupport(want) {
  if (!want.screen && !want.camera) return 'En az ekran veya kamerayı seçin.';
  if (!navigator.mediaDevices || !window.MediaRecorder) return 'Bu tarayıcı kayıt yapamıyor. Güncel Chrome veya Edge kullanın.';
  if (want.screen && !navigator.mediaDevices.getDisplayMedia) return 'Bu cihaz ekran kaydını desteklemiyor (mobil tarayıcılar gibi). “Ekran” seçimini kaldırın.';
}

// keep: ayar değişince ekran yeniden sorulmasın diye korunan paylaşım
async function buildStudio(want, keep) {
  const own = [], cleanups = [];
  let display = keep, user;
  const release = ({ keepDisplay = false } = {}) => {
    cleanups.splice(0).forEach(f => f());
    own.forEach(s => s.getTracks().forEach(t => t.stop()));
    if (!keepDisplay) display?.getTracks().forEach(t => t.stop());
  };
  try {
    if (want.screen && !display) {
      display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: want.system });
      // tarayıcının "paylaşımı durdur" düğmesi
      display.getVideoTracks()[0].addEventListener('ended', () => {
        if (rec && rec.display === display) stop();
        else if (studio?.display === display) closeStudio();
      });
    }
    if (want.camera || want.mic) {
      user = await navigator.mediaDevices.getUserMedia({
        video: want.camera ? cameraConstraints() : false,
        audio: want.mic ? { ...deviceChoice('micDevice'), echoCancellation: true, noiseSuppression: true } : false,
      });
      own.push(user);
      listDevices();
    }

    let videoTrack, visual;
    if (want.camera) {
      const screenV = display && await videoFor(display);
      const camV = await videoFor(new MediaStream(user.getVideoTracks()));
      const c = compose(screenV, camV);
      cleanups.push(c.stop, () => c.track.stop());
      videoTrack = c.track; visual = c.canvas;
    } else {
      videoTrack = display.getVideoTracks()[0];
      visual = await videoFor(display);
    }

    let audioTracks = [];
    const inputs = [...(display?.getAudioTracks() ?? []), ...(user?.getAudioTracks() ?? [])];
    if (inputs.length) {
      const ac = new AudioContext({ sampleRate: 48000 });
      cleanups.push(() => ac.close());
      const dest = ac.createMediaStreamDestination(), analyser = ac.createAnalyser();
      for (const t of inputs) {
        const node = ac.createMediaStreamSource(new MediaStream([t]));
        node.connect(dest); node.connect(analyser);
      }
      await ac.resume();
      audioTracks = dest.stream.getAudioTracks();
      const data = new Float32Array(analyser.fftSize);
      cleanups.push(ticker(() => {
        analyser.getFloatTimeDomainData(data);
        $('level').value = Math.sqrt(data.reduce((m, v) => Math.max(m, Math.abs(v)), 0));
      }, 100));
    }
    return { want, display, videoTrack, visual, audioTracks, release };
  } catch (e) {
    release({ keepDisplay: !!keep });
    throw e;
  }
}

function showStudio(s) {
  $('preview').replaceChildren(s.visual); $('preview').hidden = false;
  if (s.visual.tagName === 'VIDEO') s.visual.play();
  $('meter').hidden = !s.audioTracks.length;
}
function hideStudio() {
  $('preview').hidden = true; $('preview').replaceChildren();
  $('meter').hidden = true; $('level').value = 0;
}
function closeStudio() {
  studio?.release(); studio = null;
  hideStudio();
  $('previewBtn').textContent = '👁 Önizle';
}

async function openStudio(keep) {
  const want = wanted(), problem = checkSupport(want);
  if (problem) return status(problem);
  starting = true; $('startBtn').disabled = $('previewBtn').disabled = true;
  try {
    studio = await buildStudio(want, keep);
    pausePlayer();
    showStudio(studio);
    $('previewBtn').textContent = '✕ Önizlemeyi kapat';
    status('Önizleme: kayıtta tam olarak bu görüntü alınacak. Hazır olunca “Kaydı başlat”a basın.');
  } catch (e) {
    keep?.getTracks().forEach(t => t.stop());
    closeStudio();
    status(e.name === 'NotAllowedError' ? 'İzin verilmedi veya paylaşım iptal edildi.' : 'Önizleme açılamadı: ' + e.message);
  } finally { starting = false; $('startBtn').disabled = $('previewBtn').disabled = false; }
}

$('previewBtn').onclick = () => { if (!rec && !starting && !exporting) { if (studio) { closeStudio(); status(''); } else openStudio(); } };

// Ayar değişince önizlemeyi yenile.
for (const id of ['useScreen', 'useCamera', 'useMic', 'useSystem', 'micDevice', 'camDevice']) {
  $(id).addEventListener('change', () => {
    if (!studio || rec || starting) return;
    const old = studio, want = wanted();
    const keep = want.screen && want.system === old.want.system ? old.display : undefined;
    studio = null;
    old.release({ keepDisplay: !!keep });
    hideStudio();
    $('previewBtn').textContent = '👁 Önizle';
    // yeni ekran seçimi gerekiyorsa tarayıcı tıklama ister; o durumda "Önizle"ye yeniden basılır
    if (!want.screen || keep) openStudio(keep);
    else status('Ayar değişti. Ekranı yeniden seçmek için “Önizle”ye basın.');
  });
}

async function start() {
  if (starting || rec || exporting) return;
  const want = wanted(), problem = checkSupport(want);
  if (problem) return status(problem);
  if ((unsaved || dirty) && !confirm('İndirilmemiş kayıt silinecek. Devam edilsin mi?')) return;
  starting = true; $('startBtn').disabled = $('previewBtn').disabled = true;
  let src = studio;
  studio = null;
  const cleanup = () => { src?.release(); hideStudio(); };
  try {
    src ??= await buildStudio(want);
    const tracks = [src.videoTrack, ...src.audioTracks];

    const mimeType = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
      .find(m => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(new MediaStream(tracks), { mimeType, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 160_000 });
    const chunks = [];
    recorder.ondataavailable = e => e.data.size && chunks.push(e.data);

    const session = { recorder, marks: [], elapsed: 0, since: performance.now(), display: src.display };
    session.now = () => (session.elapsed + (session.since ? performance.now() - session.since : 0)) / 1000;
    recorder.onstop = async () => {
      const duration = session.now();
      cleanup();
      session.stopTimer();
      session.pip?.close();
      rec = null; setRecordingUI(false);
      const blob = new Blob(chunks, { type: recorder.mimeType });
      if (!blob.size) return status('Kayıt boş.');
      unsaved = true;
      await openEditor(blob, session.marks, duration);
    };
    recorder.onerror = e => { status('Kayıt hatası: ' + (e.error?.message ?? 'bilinmiyor')); stop(); };
    recorder.start(1000);
    session.since = performance.now();
    session.stopTimer = ticker(updateTimer, 100);
    rec = session;
    pausePlayer();
    $('editor').hidden = true;
    showStudio(src);
    $('previewBtn').textContent = '👁 Önizle';
    setRecordingUI(true);
    status('Kayıt sürüyor…');
  } catch (e) {
    cleanup();
    $('startBtn').disabled = $('previewBtn').disabled = false;
    status(e.name === 'NotAllowedError' ? 'İzin verilmedi veya paylaşım iptal edildi.' : 'Kayıt başlatılamadı: ' + e.message);
  } finally { starting = false; }
}

function setRecordingUI(on) {
  $('startBtn').disabled = on;
  for (const id of ['pauseBtn', 'markBtn', 'stopBtn']) $(id).disabled = !on;
  $('floatBtn').disabled = !on || !('documentPictureInPicture' in window);
  for (const id of ['useScreen', 'useCamera', 'useMic', 'useSystem', 'micDevice', 'camDevice', 'fileInput']) $(id).disabled = on;
  $('previewBtn').disabled = $('devicesBtn').disabled = on;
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
  const win = await documentPictureInPicture.requestWindow({ width: 320, height: 160 });
  if (!rec) return win.close();
  rec.pip = win;
  win.document.body.style.cssText = 'margin:0;padding:10px;background:#18202a;color:#fff;font:14px system-ui;text-align:center';
  const time = win.document.createElement('div');
  time.id = 't'; time.style.cssText = 'font:600 20px monospace;margin-bottom:8px';
  win.document.body.append(time);
  for (const [label, fn] of [['✂ Kes (Ctrl+B)', mark], ['Duraklat/Devam', togglePause], ['■ Bitir', stop], ['🔍 +', () => setZoom(zoom() + 0.2)], ['🔍 −', () => setZoom(zoom() - 0.2)]]) {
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
