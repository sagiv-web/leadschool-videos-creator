const $ = (id) => document.getElementById(id);

let settings;
let micStream = null;
let analyser = null;
let state = 'idle'; // idle | countdown | recording | paused | processing
let recorders = [];
let writeChain = Promise.resolve();
let elapsed = 0, lastTick = 0, timerHandle = null;
let countdownCancel = null;

// ---------- אתחול ----------
// ב-Windows: Ctrl במקום ⌘ בכיתובי הקיצורים
if (!/Mac/.test(navigator.platform)) {
  document.querySelectorAll('kbd').forEach((k) => { k.textContent = k.textContent.replace('⌘', 'Ctrl+').replace('⇧', 'Shift+'); });
  document.querySelectorAll('[title]').forEach((el) => { el.title = el.title.replace('⌘⇧', 'Ctrl+Shift+'); });
}
api.onUpdateStatus(({ version, p, error }) => {
  const el = $('updating');
  el.hidden = false;
  el.textContent = error ? '⚠️ העדכון נכשל – ננסה שוב בפעם הבאה' : `⬇️ מוריד גרסה חדשה (${version})… ${Math.round((p || 0) * 100)}% – התוכנה תיפתח מחדש לבד`;
});
init();
async function init() {
  api.appInfo().then((i) => { $('ver').textContent = 'v' + i.version; if (i.updated) { $('updated').hidden = false; setTimeout(() => ($('updated').hidden = true), 6000); } });
  settings = await api.getSettings();
  $('dir').textContent = settings.outputDir;
  $('saveCamera').checked = settings.saveCamera;
  $('sysAudio').checked = !!settings.sysAudio;
  setSeg('size', String(settings.bubbleSize));
  setSeg('shape', settings.bubbleShape);
  setSeg('layout', settings.reelLayout);
  $('reelRaw').checked = !!settings.reelRaw; $('reelAutoNote').hidden = !!settings.reelRaw;
  $('reelRawCaps').checked = !!settings.reelRawCaps; $('reelRawCapsRow').hidden = !settings.reelRaw;
  setSeg('captureMain', settings.capture || 'screen');
  $('screenPick').hidden = settings.capture === 'camera';
  $('camOnlyNote').hidden = settings.capture !== 'camera';
  $('gridOn').checked = !!settings.grid;
  $('mirrorOn').checked = settings.mirror !== false;
  $('countdownSel').value = String(settings.countdown || 3);

  // פתיחה ראשונה: שואלים את שם המשתמש (לכתוביות ולשמות הקבצים)
  if (!settings.onboarded && !settings.speaker) {
    $('welcome').classList.add('show');
    $('wName').focus();
    await new Promise((resolve) => {
      const done = () => {
        const name = $('wName').value.trim();
        settings.speaker = name; settings.onboarded = true;
        api.setSettings({ speaker: name, onboarded: true });
        $('welcome').classList.remove('show');
        resolve();
      };
      $('wGo').onclick = done;
      $('wName').onkeydown = (e) => { if (e.key === 'Enter') done(); };
    });
  }
  await api.permRequest();
  await checkPerms();
  await loadDevices();
  await loadSources();
  await probeCamera();
  applyBubble();
  updatePreview(); // "רק מצלמה" – מציגים מיד את הפריים הסופי
  startMicPreview();
}

async function checkPerms() {
  const st = await api.permStatus();
  $('permBanner').hidden = st.screen === 'granted';
}

function setSeg(id, v) {
  for (const b of $(id).querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === v);
}

async function loadDevices() {
  // צריך הרשאה אחת כדי לקבל שמות מכשירים
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    s.getTracks().forEach((t) => t.stop());
  } catch (_) {}
  const devs = await navigator.mediaDevices.enumerateDevices();
  const cams = devs.filter((d) => d.kind === 'videoinput');
  const mics = devs.filter((d) => d.kind === 'audioinput');

  $('camera').innerHTML = '<option value="none">ללא מצלמה</option>' +
    cams.map((d, i) => `<option value="${d.deviceId}">${esc(d.label || 'מצלמה ' + (i + 1))}</option>`).join('');
  $('mic').innerHTML = mics.map((d, i) => `<option value="${d.deviceId}">${esc(d.label || 'מיקרופון ' + (i + 1))}</option>`).join('');

  const pick = (sel, val) => { if ([...sel.options].some((o) => o.value === val)) sel.value = val; };
  if (cams[0]) $('camera').value = cams[0].deviceId;
  if (settings.cameraId) pick($('camera'), settings.cameraId); // המצלמה המועדפת (למשל האייפון) – אם היא מחוברת
  if (settings.micId) pick($('mic'), settings.micId);
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- איכות ושליטה במצלמה (לפי יכולות המצלמה בפועל) ----------
const RES_LADDER = [[3840, 2160, '4K'], [2560, 1440, '1440p'], [1920, 1440, '1440p 4:3 (כל החיישן)'], [1920, 1080, '1080p'], [1280, 720, '720p']];
let camCaps = null;                       // getCapabilities() של המצלמה הנבחרת
let camCtl = { focus: false, exposure: false, wb: false, ev: 0 };

// פותחים את המצלמה לרגע ברזולוציה מקסימלית ובודקים מה היא תומכת בו
async function probeCamera() {
  const id = $('camera').value;
  camCaps = null;
  if (!id || id === 'none') { $('camAdv').hidden = true; return; }
  $('camAdv').hidden = false;
  let s;
  try {
    s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: id }, width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 60 } } });
    const t = s.getVideoTracks()[0];
    camCaps = t.getCapabilities ? t.getCapabilities() : {};
    const st = t.getSettings();
    camCaps._maxW = Math.max(camCaps.width?.max || 0, st.width || 0);
    camCaps._maxH = Math.max(camCaps.height?.max || 0, st.height || 0);
    camCaps._maxFps = Math.max(camCaps.frameRate?.max || 0, st.frameRate || 0);
  } catch (e) { console.warn('probe failed', e); camCaps = { _maxW: 1280, _maxH: 720, _maxFps: 30 }; }
  finally { s && s.getTracks().forEach((t) => t.stop()); }
  buildQualityUI();
  buildControlsUI();
}

function buildQualityUI() {
  const c = camCaps;
  // רק רזולוציות שהמצלמה באמת מגיעה אליהן (לפי הצד הארוך והקצר)
  const fits = RES_LADDER.filter(([w, h]) => w <= c._maxW + 1 && h <= c._maxH + 1);
  const list = fits.length ? fits : [RES_LADDER[RES_LADDER.length - 1]];
  $('camRes').innerHTML = list.map(([w, h, l]) => `<option value="${w}x${h}">${l.includes('(') ? l.replace('(', `(${w}×${h}, `) : `${l} (${w}×${h})`}</option>`).join('');
  const want = settings.camRes || '1920x1080';
  $('camRes').value = list.some(([w, h]) => `${w}x${h}` === want) ? want : (list.find(([w]) => w === 1920) ? '1920x1080' : `${list[0][0]}x${list[0][1]}`);
  const fpsList = c._maxFps >= 59 ? [30, 60] : [30];
  $('camFps').innerHTML = fpsList.map((f) => `<option value="${f}">${f}fps</option>`).join('');
  $('camFps').value = fpsList.includes(+settings.camFps) ? String(settings.camFps) : '30';
  $('capsLine').textContent = `– המצלמה הזו: עד ${c._maxW}×${c._maxH} · ${Math.round(c._maxFps) || 30}fps`;
}

// מציגים רק שליטות שהמצלמה תומכת בהן
function buildControlsUI() {
  const c = camCaps || {};
  const can = (k) => Array.isArray(c[k]) && c[k].includes('continuous') && (c[k].includes('single-shot') || c[k].includes('manual'));
  const rows = [];
  if (can('focusMode')) rows.push(`<label class="chk small"><input type="checkbox" data-ctl="focus" ${camCtl.focus ? 'checked' : ''}> 🎯 נעל פוקוס (כוון את הפנים למרכז ואז סמן)</label>`);
  if (can('exposureMode')) rows.push(`<label class="chk small"><input type="checkbox" data-ctl="exposure" ${camCtl.exposure ? 'checked' : ''}> ☀️ נעל חשיפה (בלי שינויי בהירות בזמן הצילום)</label>`);
  if (can('whiteBalanceMode')) rows.push(`<label class="chk small"><input type="checkbox" data-ctl="wb" ${camCtl.wb ? 'checked' : ''}> 🎨 נעל איזון לבן (צבעים יציבים וטבעיים)</label>`);
  const ev = c.exposureCompensation;
  if (ev && ev.max > ev.min) rows.push(`<label class="small">פיצוי חשיפה <span id="evVal">${camCtl.ev.toFixed(1)}</span></label><input type="range" id="evRange" min="${ev.min}" max="${ev.max}" step="${ev.step || 0.1}" value="${camCtl.ev}" style="accent-color:var(--accent)">`);
  $('camCtl').innerHTML = rows.length ? rows.join('') : '<div class="small muted">המצלמה הזו לא מאפשרת נעילת פוקוס/חשיפה מהתוכנה (היא מנהלת אותם לבד).</div>';
  $('camCtl').querySelectorAll('[data-ctl]').forEach((el) => el.onchange = () => { camCtl[el.dataset.ctl] = el.checked; applyBubble(); });
  const r = $('evRange');
  if (r) r.oninput = () => { camCtl.ev = +r.value; $('evVal').textContent = camCtl.ev.toFixed(1); applyBubble(); };
}

// ההגדרות כ-constraints של MediaStreamTrack (נעילה = single-shot אם יש, אחרת manual)
function camConstraints() {
  const c = camCaps || {};
  const mode = (k, lock) => (!Array.isArray(c[k]) ? null : lock ? (c[k].includes('single-shot') ? 'single-shot' : 'manual') : 'continuous');
  const adv = {};
  const f = mode('focusMode', camCtl.focus); if (f) adv.focusMode = f;
  const e = mode('exposureMode', camCtl.exposure); if (e) adv.exposureMode = e;
  const w = mode('whiteBalanceMode', camCtl.wb); if (w) adv.whiteBalanceMode = w;
  if (c.exposureCompensation && c.exposureCompensation.max > c.exposureCompensation.min) adv.exposureCompensation = camCtl.ev;
  return Object.keys(adv).length ? adv : null;
}
async function applyCamControls(track) {
  const adv = camConstraints();
  if (!adv || !track) return;
  try { await track.applyConstraints({ advanced: [adv] }); } catch (e) { console.warn('camera controls', e); }
}
// גודל ההקלטה: ברילס – כל החיישן (בדרך כלל 4:3), כדי שהחיתוך האנכי יהיה רחב ככל האפשר; בשיעור – מה שנבחר
function camSize(mode) {
  const [w, h] = ($('camRes').value || '1920x1080').split('x').map(Number);
  if (mode === 'reel' && camCaps && camCaps._maxH > h) {
    // כל החיישן, בפריים רוחבי (עד 4:3): יש מצלמות שמדווחות גובה מקסימלי שגדול מהרוחב – לא מבקשים פריים "לאורך"
    const H = Math.min(camCaps._maxH, Math.round(camCaps._maxW * 0.75), 2160);
    const W = Math.min(camCaps._maxW, Math.round(H * 4 / 3));
    return { width: { ideal: W }, height: { ideal: H } };
  }
  return { width: { ideal: w }, height: { ideal: h } };
}
const qualityLabel = () => `${($('camRes').selectedOptions[0]?.textContent || '').split(' ')[0]} · ${$('camFps').value}fps`;

$('camRes').onchange = () => { api.setSettings({ camRes: $('camRes').value }); settings.camRes = $('camRes').value; updatePreview(); };
$('camFps').onchange = () => { api.setSettings({ camFps: +$('camFps').value }); settings.camFps = +$('camFps').value; updatePreview(); };
$('gridOn').onchange = () => { api.setSettings({ grid: $('gridOn').checked }); settings.grid = $('gridOn').checked; applyBubble(); };
$('mirrorOn').onchange = () => { api.setSettings({ mirror: $('mirrorOn').checked }); settings.mirror = $('mirrorOn').checked; applyBubble(); };
$('countdownSel').onchange = () => { settings.countdown = +$('countdownSel').value; api.setSettings({ countdown: settings.countdown }); };

// מצלמה/מיקרופון שהתחברו או התנתקו (למשל אייפון כמצלמה) – הרשימה מתעדכנת לבד
let devTimer = null;
navigator.mediaDevices.addEventListener('devicechange', () => {
  clearTimeout(devTimer);
  devTimer = setTimeout(async () => {
    if (state !== 'idle' || !settings) return; // לא משנים מכשירים באמצע הקלטה
    const prevCam = $('camera').value, prevMic = $('mic').value;
    await loadDevices();
    // לא שומרים את ההחלפה האוטומטית בהגדרות: כך כשהאייפון חוזר – הוא נבחר שוב לבד
    if ($('camera').value !== prevCam) await probeCamera();
    applyBubble();
    if ($('mic').value !== prevMic) startMicPreview();
  }, 800);
});

async function loadSources() {
  let list = [];
  try { list = await api.listSources(); } catch (e) { console.error(e); }
  const box = $('sources');
  box.innerHTML = '';
  if (!list.length) {
    box.innerHTML = '<div class="muted small" style="grid-column:1/-1">לא נמצאו מקורות. ודא שאישרת הקלטת מסך.</div>';
    return;
  }
  if (!list.some((s) => s.id === settings.sourceId)) {
    settings.sourceId = (list.find((s) => s.type === 'screen') || list[0]).id;
    api.setSettings({ sourceId: settings.sourceId });
  }
  let screenNo = 0;
  for (const s of list) {
    const el = document.createElement('div');
    el.className = 'src' + (s.id === settings.sourceId ? ' on' : '');
    const name = s.type === 'screen' ? `🖥 מסך ${++screenNo}` : s.name;
    el.innerHTML = `<img src="${s.thumb}"><div title="${esc(s.name)}">${esc(name)}</div>`;
    el.onclick = () => {
      settings.sourceId = s.id;
      api.setSettings({ sourceId: s.id });
      box.querySelectorAll('.src').forEach((x) => x.classList.remove('on'));
      el.classList.add('on');
      $('winNote').hidden = s.type === 'screen';
    };
    box.appendChild(el);
  }
  $('winNote').hidden = !settings.sourceId.startsWith('window');
}

// frameState: null = בועה רגילה; אחרת תצוגה מקדימה של הפריים הסופי ("רק אני")
let frameState = null;
function applyBubble() {
  const cameraId = $('camera').value;
  api.updateBubble({
    cameraId: cameraId === 'none' ? 'none' : cameraId,
    size: settings.bubbleSize, shape: settings.bubbleShape,
    visible: cameraId !== 'none',
    frame: frameState,
    grid: !!settings.grid, mirror: settings.mirror !== false,
    controls: camConstraints(),
  });
}
// ב"רק אני" – הבועה הופכת לפריים הסופי: רוחבי לשיעור, אנכי (עם הכותרת) לרילס
function updatePreview() {
  const recordingCam = camSession;
  const asking = settings.capture === 'camera';
  if (!recordingCam && !asking) { if (frameState) { frameState = null; applyBubble(); } return; }
  const mode = recordingCam ? currentMode : (askMode || 'course');
  frameState = {
    aspect: mode === 'reel' ? '9:16' : '16:9',
    title: mode === 'reel' ? [$('reelT1').value.trim(), $('reelT2').value.trim()] : [],
    hint: !recordingCam,
    badge: recordingCam ? recBadge || `● REC · ${qualityLabel()}` : `תצוגה מקדימה · ${qualityLabel()}`,
  };
  applyBubble();
}
let lastRecInfo = null;
let camSession = false, currentMode = 'course', recBadge = ''; // camSession: הקלטת "רק אני" בתהליך (מהספירה ועד הסוף)

async function startMicPreview() {
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  const id = $('mic').value;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: id ? { exact: id } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, sampleRate: 48000 },
    });
  } catch (e) { console.error(e); micStream = null; return; }
  const ctx = new AudioContext();
  analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(micStream).connect(analyser);
}
(function meterLoop() {
  if (analyser && state !== 'recording-compact-hidden') {
    const d = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(d);
    let peak = 0;
    for (const v of d) peak = Math.max(peak, Math.abs(v - 128));
    $('meter').style.width = Math.min(100, (peak / 128) * 160) + '%';
  }
  requestAnimationFrame(meterLoop);
})();

// ---------- שאלה לפני הקלטה: שיעור או רילס ----------
let askMode = null;
function openAsk() {
  if (state !== 'idle') return;
  askMode = null;
  document.querySelectorAll('.choice').forEach((c) => c.classList.remove('on'));
  $('askCourse').hidden = true; $('askReel').hidden = true; $('askGo').disabled = true;
  $('lessonTitle').value = ''; $('recName').value = ''; $('askName').hidden = true;
  applyCapture(settings.capture || 'screen');
  $('ask').classList.add('show');
  api.whisperStatus().then((w) => {
    $('whNote').textContent = !w.binary ? '⚠️ כלי התמלול עוד לא מותקן – הרילס ייבנה בלי כתוביות. הרץ שוב את "התקנה.command".'
      : !w.model ? 'ℹ️ בפעם הראשונה יורד מודל עברית (~1.6GB, פעם אחת בלבד).' : '';
  });
}
function chooseMode(m) {
  askMode = m;
  document.querySelectorAll('.choice').forEach((c) => c.classList.toggle('on', c.dataset.mode === m));
  $('askCourse').hidden = m !== 'course';
  $('askReel').hidden = m !== 'reel';
  $('askName').hidden = false;
  $('recName').placeholder = m === 'reel' ? 'לדוגמה: רילס – 3 טעויות בקמפיין' : 'לדוגמה: שיעור 3 – הגדרת קמפיין';
  $('askGo').disabled = !$('recName').value.trim(); // חובה לתת שם לפני ההקלטה
  $('recName').focus();
  updatePreview();
}
document.querySelectorAll('.choice').forEach((c) => c.onclick = () => chooseMode(c.dataset.mode));
// מה מצלמים: מסך + אני, או רק אני (מצלמה על כל הפריים)
function applyCapture(v) {
  settings.capture = v;
  setSeg('capture', v);
  setSeg('captureMain', v);
  $('screenPick').hidden = v === 'camera';
  $('camOnlyNote').hidden = v !== 'camera';
  $('camNote').hidden = v !== 'camera';
  $('layoutRow').hidden = v === 'camera'; // ברילס של "רק אני" אין צורך לבחור פריסה
  updatePreview();
}
// הבחירה במסך הראשי – אותה הגדרה כמו בחלון השאלה
$('captureMain').onclick = (e) => {
  const v = e.target.closest('button')?.dataset.v;
  if (!v) return;
  if (v === 'camera' && $('camera').value === 'none') { const first = [...$('camera').options].find((o) => o.value !== 'none'); if (first) { $('camera').value = first.value; $('camera').onchange(); } }
  applyCapture(v); api.setSettings({ capture: v });
};
$('reelT1').addEventListener('input', updatePreview);
$('reelT2').addEventListener('input', updatePreview);
$('capture').onclick = (e) => { const v = e.target.closest('button')?.dataset.v; if (v) { applyCapture(v); api.setSettings({ capture: v }); } };
$('askCancel').onclick = () => { $('ask').classList.remove('show'); updatePreview(); };
$('recName').addEventListener('input', () => { $('askGo').disabled = !askMode || !$('recName').value.trim(); });
$('askGo').onclick = async () => {
  const name = $('recName').value.trim();
  if (!name) { $('recName').focus(); return; }
  // בשיעור – השם הוא גם שם השיעור; ברילס – הכותרת על המסך נפרדת (ומופיעה רק אם נכתבה)
  const title = askMode === 'reel' ? [$('reelT1').value.trim(), $('reelT2').value.trim()].filter(Boolean).join('\n') : name;
  $('ask').classList.remove('show');
  await start({ mode: askMode, title, name, capture: settings.capture || 'screen' });
  if (state === 'idle') { camSession = false; updatePreview(); } // ההקלטה בוטלה/נכשלה – חוזרים לבועה
};
$('ask').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('askGo').disabled) $('askGo').click(); if (e.key === 'Escape') $('askCancel').click(); });
// רילס לא ערוך: מיד בסיום ההקלטה נבנה קובץ רילס (אנכי, כותרת, כתוביות) בלי שום חיתוך – אחר כך אפשר לחתוך ולבנות מחדש
$('reelRaw').onchange = () => { settings.reelRaw = $('reelRaw').checked; $('reelAutoNote').hidden = settings.reelRaw; $('reelRawCapsRow').hidden = !settings.reelRaw; api.setSettings({ reelRaw: settings.reelRaw }); };
$('reelRawCaps').onchange = () => { settings.reelRawCaps = $('reelRawCaps').checked; api.setSettings({ reelRawCaps: settings.reelRawCaps }); };
$('layout').onclick = (e) => { const v = e.target.closest('button')?.dataset.v; if (v) { settings.reelLayout = v; setSeg('layout', v); api.setSettings({ reelLayout: v }); } };

// ---------- אירועי UI ----------
$('refresh').onclick = loadSources;
$('openPerm').onclick = () => api.openScreenSettings();
$('relaunch').onclick = () => api.relaunch();
$('camera').onchange = async () => { api.setSettings({ cameraId: $('camera').value }); await probeCamera(); applyBubble(); };
$('mic').onchange = () => { api.setSettings({ micId: $('mic').value }); startMicPreview(); };
$('saveCamera').onchange = () => api.setSettings({ saveCamera: $('saveCamera').checked });
$('sysAudio').onchange = () => { settings.sysAudio = $('sysAudio').checked; api.setSettings({ sysAudio: settings.sysAudio }); };
$('chooseDir').onclick = async () => { $('dir').textContent = await api.chooseDir(); };
$('openEditor').onclick = () => api.openEditorDialog();
$('size').onclick = (e) => {
  const v = e.target.dataset.v; if (!v) return;
  settings.bubbleSize = +v; setSeg('size', v); api.setSettings({ bubbleSize: +v }); applyBubble();
};
$('shape').onclick = (e) => {
  const v = e.target.dataset.v; if (!v) return;
  settings.bubbleShape = v; setSeg('shape', v); api.setSettings({ bubbleShape: v }); applyBubble();
};
$('recBtn').onclick = () => openAsk();
$('stopBtn').onclick = () => stop();
$('pauseBtn').onclick = () => togglePause();
$('cancelBtn').onclick = () => { if (confirm('למחוק את ההקלטה הזו?')) cancel(); };
api.onShortcut((k) => {
  if (k === 'toggle') { if (state === 'idle') { if ($('ask').classList.contains('show')) $('askGo').click(); else openAsk(); } else if (state === 'recording' || state === 'paused') stop(); else if (state === 'countdown') countdownCancel?.(); }
  if (k === 'pause') togglePause();
});
window.addEventListener('focus', () => { if (state === 'idle') checkPerms(); });

// ---------- הקלטה ----------
function pickMime(list) { return list.find((m) => MediaRecorder.isTypeSupported(m)) || ''; }

function overlay(show, { count = '', title = '', note = '', progress = null } = {}) {
  $('overlay').classList.toggle('show', show);
  $('count').textContent = count;
  $('procTitle').textContent = title;
  $('procNote').textContent = note;
  $('procBar').style.display = progress == null ? 'none' : 'block';
  if (progress != null) $('procBar').firstElementChild.style.width = Math.round(progress * 100) + '%';
}

async function countdown(n) {
  state = 'countdown';
  return new Promise((resolve) => {
    let i = n;
    const tick = () => {
      if (i === 0) { clearInterval(h); overlay(false); resolve(true); return; }
      overlay(true, { count: i, note: 'לחץ ⌘⇧R לביטול' });
      i--;
    };
    const h = setInterval(tick, 1000);
    countdownCancel = () => { clearInterval(h); overlay(false); resolve(false); };
    tick();
  });
}

async function start({ mode = 'course', title = '', name = '', capture = 'screen' } = {}) {
  if (state !== 'idle') return;
  const camOnly = capture === 'camera';
  camSession = camOnly; currentMode = mode;
  const camId = $('camera').value;
  if (camOnly && camId === 'none') { alert('בחר מצלמה ברשימה כדי לצלם רק את עצמך'); return; }
  if (!camOnly && !settings.sourceId) { alert('בחר מסך להקלטה'); return; }
  if (!micStream) await startMicPreview();

  // פותחים את מקור הווידאו לפני הספירה, כדי שההקלטה תתחיל מיד בסיומה
  let screenStream;
  try {
    screenStream = camOnly
      ? await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: camId }, ...camSize(mode), frameRate: { ideal: +$('camFps').value || 30, max: +$('camFps').value || 30 } } })
      : await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: settings.sourceId, maxWidth: 3840, maxHeight: 2400, maxFrameRate: 30 } },
      });
  } catch (e) {
    alert(camOnly
      ? 'לא הצלחתי לגשת למצלמה. ודא שהיא לא בשימוש בתוכנה אחרת ושאישרת גישה למצלמה בהגדרות המערכת.\n\n' + e.message
      : 'לא הצלחתי לגשת למסך. ודא שאישרת "הקלטת מסך" בהגדרות המערכת והפעל מחדש את התוכנה.\n\n' + e.message);
    checkPerms();
    return;
  }

  // ב"רק אני": מחילים את נעילות הפוקוס/החשיפה גם על ערוץ ההקלטה, ומציגים את ההגדרות בפועל
  let recInfo = null;
  if (camOnly) {
    const vt = screenStream.getVideoTracks()[0];
    await applyCamControls(vt);
    const st = vt.getSettings();
    recInfo = { w: st.width, h: st.height, fps: Math.round(st.frameRate || +$('camFps').value), device: $('camera').selectedOptions[0]?.textContent || '' };
    recBadge = `● REC · ${recInfo.w}×${recInfo.h} · ${recInfo.fps}fps`;
    $('recInfo').textContent = `${recInfo.w}×${recInfo.h} · ${recInfo.fps}fps`;
  } else { recBadge = ''; $('recInfo').textContent = ''; }
  lastRecInfo = recInfo;
  updatePreview(); // ב"רק אני" – התצוגה המקדימה נשארת לאורך כל ההקלטה
  // סאונד המחשב (סרטונים, דפדפן, אפליקציות) – רק בהקלטת מסך, אם סומן
  let sysStream = null;
  if (!camOnly && settings.sysAudio) {
    try {
      sysStream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: { width: 320, height: 180, frameRate: 1 } });
      if (!sysStream.getAudioTracks().length) { sysStream.getTracks().forEach((t) => t.stop()); sysStream = null; }
    } catch (e) { console.warn('system audio', e); sysStream = null; }
    if (!sysStream) alert('לא הצלחתי להקליט את סאונד המחשב – ההקלטה תמשיך עם המיקרופון בלבד.\nב-Mac צריך macOS 13 ומעלה, ואישור "הקלטת מסך ושמע מערכת" בהגדרות.');
  }
  const ok = await countdown(settings.countdown || 3);
  if (!ok) { screenStream.getTracks().forEach((t) => t.stop()); sysStream?.getTracks().forEach((t) => t.stop()); state = 'idle'; return; }

  // ב"רק אני" ההקלטה הראשית היא המצלמה עצמה – אין צורך בקובץ מצלמה נוסף
  const withCam = !camOnly && (mode === 'reel' || $('saveCamera').checked) && camId !== 'none';
  await api.recStart({
    title, name, camera: withCam, system: !!sysStream, mode, source: capture,
    layout: camOnly ? 'cam' : settings.reelLayout,
    sourceId: camOnly ? null : settings.sourceId,
  });

  const tracks = [...screenStream.getVideoTracks()];
  if (micStream) tracks.push(...micStream.getAudioTracks().map((t) => t.clone()));
  const main = new MediaStream(tracks);
  const mime = pickMime(['video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus', 'video/webm']);
  // קצב נתונים גבוה, לפי גודל התמונה וקצב הפריימים – כדי לא לאבד איכות כבר בהקלטה
  const vbps = camOnly && lastRecInfo ? Math.min(80_000_000, Math.round(lastRecInfo.w * lastRecInfo.h * lastRecInfo.fps * 0.3)) : 14_000_000;
  if (lastRecInfo) { lastRecInfo.mbps = Math.round(vbps / 1e6); lastRecInfo.mime = mime; }
  recorders = [makeRecorder(main, 'screen', mime, vbps, [screenStream])];

  if (withCam) {
    try {
      const cam = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: camId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
      const camMime = pickMime(['video/webm;codecs=h264', 'video/webm;codecs=vp9', 'video/webm']);
      recorders.push(makeRecorder(cam, 'camera', camMime, 8_000_000, [cam]));
    } catch (e) { console.warn('camera record failed', e); }
  }

  if (sysStream) {
    const a = new MediaStream(sysStream.getAudioTracks());
    const rec = new MediaRecorder(a, { mimeType: pickMime(['audio/webm;codecs=opus', 'audio/webm']), audioBitsPerSecond: 192000 });
    const done = new Promise((r) => (rec.onstop = r));
    rec.ondataavailable = (e) => { if (e.data.size) writeChain = writeChain.then(() => e.data.arrayBuffer()).then((buf) => api.recChunk('system', buf)); };
    recorders.push({ rec, done, stream: a, owned: [sysStream] });
  }

  writeChain = Promise.resolve();
  recorders.forEach((r) => r.rec.start(1000));
  state = 'recording';
  elapsed = 0; lastTick = performance.now();
  timerHandle = setInterval(updateTimer, 250);
  updateTimer();
  document.body.classList.add('compact');
  document.body.classList.remove('paused');
  $('pauseBtn').textContent = '⏸';
  await api.compact(true);
}

function makeRecorder(stream, kind, mimeType, vbps, owned) {
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: vbps, audioBitsPerSecond: 192000 });
  const done = new Promise((r) => (rec.onstop = r));
  // כותבים לדיסק כל שנייה, לפי הסדר – כך שגם קריסה לא מאבדת את ההקלטה
  rec.ondataavailable = (e) => {
    if (!e.data.size) return;
    writeChain = writeChain.then(() => e.data.arrayBuffer()).then((buf) => api.recChunk(kind, buf));
  };
  return { rec, done, stream, owned };
}

function updateTimer() {
  const now = performance.now();
  if (state === 'recording') elapsed += now - lastTick;
  lastTick = now;
  const s = Math.floor(elapsed / 1000);
  const fmt = (n) => String(n).padStart(2, '0');
  $('timer').textContent = (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + fmt(Math.floor(s / 60) % 60) + ':' + fmt(s % 60);
}

function togglePause() {
  if (state === 'recording') {
    updateTimer();
    recorders.forEach((r) => r.rec.pause());
    api.recPause(true);
    state = 'paused';
    document.body.classList.add('paused');
    $('pauseBtn').textContent = '▶️';
  } else if (state === 'paused') {
    recorders.forEach((r) => r.rec.resume());
    api.recPause(false);
    state = 'recording';
    lastTick = performance.now();
    document.body.classList.remove('paused');
    $('pauseBtn').textContent = '⏸';
  }
}

async function finishRecorders() {
  clearInterval(timerHandle);
  for (const r of recorders) if (r.rec.state !== 'inactive') r.rec.stop();
  await Promise.all(recorders.map((r) => r.done));
  await writeChain;
  for (const r of recorders) {
    r.stream.getTracks().forEach((t) => t.stop());
    r.owned.forEach((s) => s.getTracks().forEach((t) => t.stop()));
  }
  recorders = [];
  camSession = false;
  updatePreview(); // חוזרים לבועה הרגילה
  document.body.classList.remove('compact', 'paused');
  await api.compact(false);
}

async function stop() {
  if (state !== 'recording' && state !== 'paused') return;
  updateTimer();
  const seconds = elapsed / 1000;
  state = 'processing';
  await finishRecorders();
  overlay(true, { title: 'שומר את ההקלטה…', progress: 0, note: 'אחרי זה העורך ייפתח אוטומטית' });
  try {
    await api.recStop({ seconds, recInfo: lastRecInfo });
  } catch (e) {
    alert('שגיאה בשמירה: ' + e.message);
  }
  overlay(false);
  state = 'idle';
}

async function cancel() {
  if (state !== 'recording' && state !== 'paused') return;
  state = 'processing';
  await finishRecorders();
  await api.recCancel();
  state = 'idle';
}

api.onRecProgress(({ stage, p }) => {
  if (stage === 'done') return;
  overlay(true, { title: stage + '…', progress: p, note: 'אחרי זה העורך ייפתח אוטומטית' });
});
