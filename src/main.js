const {
  app, BrowserWindow, ipcMain, desktopCapturer, systemPreferences,
  shell, screen, dialog, globalShortcut,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const ff = require('./ffmpeg');
const pipeline = require('./pipeline');
const whisper = require('./whisper');
const instructions = require('./instructions');
const updater = require('./updater');

// סאונד המחשב (loopback) ב-Mac: ScreenCaptureKit (macOS 13+). ב-Windows זה עובד בלי דגלים
app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride');

// ---------- הגדרות ----------
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = {
  outputDir: path.join(app.getPath('videos'), 'Sagiv Roth Videos'), // מק: סרטים · Windows: סרטונים
  sourceId: null,
  cameraId: '',
  micId: '',
  bubbleSize: 220,
  bubbleShape: 'circle',
  saveCamera: true,
  sysAudio: true,        // סאונד המחשב בהקלטות מסך – מסומן כברירת מחדל
  capture: 'screen',     // screen = מסך + אני, camera = רק אני
  countdown: 3,
  mode: 'course',        // course | reel
  reelLayout: 'split',   // cam | split
  speaker: '',           // השם של המשתמש (לכתוביות ולשם הקובץ) – נשאל בפתיחה הראשונה
};
let settings = { ...DEFAULTS };
// מעבר משמות קודמים של התוכנה (Leadschool Videos Creator / Course Recorder): מעתיקים הגדרות קיימות
try {
  if (!fs.existsSync(SETTINGS_FILE)) {
    for (const oldName of ['Leadschool Videos Creator', 'Course Recorder']) {
      const old = path.join(app.getPath('appData'), oldName, 'settings.json');
      if (fs.existsSync(old)) { fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true }); fs.copyFileSync(old, SETTINGS_FILE); break; }
    }
  }
} catch (_) {}
try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }; } catch (_) {}
const saveSettings = () => fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));

let control, bubble;
const editors = new Set();

const PRELOAD = path.join(__dirname, 'preload.js');
// במק: שורת כותרת שקופה עם הכפתורים בפינה. ב-Windows: שורת כותרת רגילה (אחרת כפתורי החלון נעלמים)
const TITLEBAR = process.platform === 'darwin' ? 'hiddenInset' : 'default';
const webPrefs = { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false };

// ---------- חלונות ----------
// ב-Windows/לינוקס כל חלון מקבל שורת תפריט (File/Edit/View) שתופסת מקום – ובסרגל ההקלטה הקטן מסתירה את כפתור "סיום".
// במק התפריט נמצא בראש המסך, אז שם לא נוגעים.
function noMenu(win) { if (process.platform !== 'darwin') win.removeMenu(); }
function createControl() {
  control = new BrowserWindow({
    width: 420, height: 720, minWidth: 380,
    titleBarStyle: TITLEBAR,
    backgroundColor: '#14141a',
    webPreferences: webPrefs,
  });
  // החלון הזה לא יופיע בהקלטה (macOS)
  control.setContentProtection(true);
  noMenu(control);
  control.loadFile(path.join(__dirname, 'control.html'));
  control.on('closed', () => { control = null; if (bubble) bubble.close(); });
}

function createBubble() {
  const { workArea } = screen.getPrimaryDisplay();
  const size = settings.bubbleSize;
  bubble = new BrowserWindow({
    width: size, height: size,
    x: workArea.x + 40, y: workArea.y + workArea.height - size - 40,
    frame: false, transparent: true, resizable: false, hasShadow: false,
    alwaysOnTop: true, skipTaskbar: true, show: false, focusable: false,
    webPreferences: webPrefs,
  });
  bubble.setAlwaysOnTop(true, 'screen-saver');
  bubble.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  noMenu(bubble);
  bubble.loadFile(path.join(__dirname, 'bubble.html'));
  bubble.on('closed', () => { bubble = null; });
}

function openEditor(target) {
  const win = new BrowserWindow({
    width: 1280, height: 840, minWidth: 900, minHeight: 600,
    titleBarStyle: TITLEBAR, backgroundColor: '#14141a',
    webPreferences: webPrefs,
  });
  win.__target = target; // { dir, video }
  noMenu(win);
  win.loadFile(path.join(__dirname, 'editor.html'));
  editors.add(win);
  win.on('closed', () => editors.delete(win));
}

// ---------- הרשאות ----------
ipcMain.handle('perm:status', () => {
  if (process.platform !== 'darwin') return { screen: 'granted', camera: 'granted', microphone: 'granted' };
  return {
    screen: systemPreferences.getMediaAccessStatus('screen'),
    camera: systemPreferences.getMediaAccessStatus('camera'),
    microphone: systemPreferences.getMediaAccessStatus('microphone'),
  };
});
ipcMain.handle('perm:request', async () => {
  if (process.platform !== 'darwin') return true;
  await systemPreferences.askForMediaAccess('camera').catch(() => {});
  await systemPreferences.askForMediaAccess('microphone').catch(() => {});
  return true;
});
ipcMain.handle('perm:open-screen', () =>
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'));
ipcMain.handle('app:relaunch', () => { app.relaunch(); app.exit(0); });

// ---------- הגדרות ומקורות ----------
ipcMain.handle('settings:get', () => settings);
// גרסה + האם התוכנה התעדכנה עכשיו (launch.sh משאיר סימן אחרי עדכון)
ipcMain.handle('app:info', () => {
  const flag = path.join(__dirname, '..', '.just-updated');
  const updated = fs.existsSync(flag);
  if (updated) fs.rmSync(flag, { force: true });
  return { version: app.getVersion(), updated };
});
ipcMain.handle('whisper:status', () => whisper.status());
ipcMain.handle('settings:set', (_e, patch) => { settings = { ...settings, ...patch }; saveSettings(); return settings; });
ipcMain.handle('settings:choose-dir', async () => {
  const r = await dialog.showOpenDialog(control, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.outputDir });
  if (!r.canceled && r.filePaths[0]) { settings.outputDir = r.filePaths[0]; saveSettings(); }
  return settings.outputDir;
});

ipcMain.handle('sources:list', async () => {
  const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: false });
  return sources
    .filter((s) => !/Sagiv Roth Video Creator|Leadschool Videos Creator|Course Recorder|Electron/.test(s.name) || s.id.startsWith('screen'))
    .map((s) => ({ id: s.id, name: s.name, type: s.id.startsWith('screen') ? 'screen' : 'window', thumb: s.thumbnail.toDataURL() }));
});

// ---------- בועת מצלמה ----------
// frame: null = בועה רגילה; { aspect: '16:9' | '9:16', title, hint } = תצוגה מקדימה של הפריים הסופי ("רק אני")
ipcMain.handle('bubble:update', (_e, { cameraId, size, shape, visible, frame = null, grid = false, mirror = true, controls = null }) => {
  if (!bubble) createBubble();
  if (size) {
    const [x, y] = bubble.getPosition();
    const [, h] = bubble.getSize();
    let W = size, H = size;
    if (frame) {
      const L = { 160: 440, 220: 580, 320: 780 }[size] || Math.round(size * 2.6);
      if (frame.aspect === '9:16') { H = L; W = Math.round(L * 9 / 16); } else { W = L; H = Math.round(L * 9 / 16); }
      W += 12; H += 12; // מרווח השוליים של המסגרת
    }
    // שומר על הפינה התחתונה במקום, ולא חורג מהמסך
    const { workArea } = screen.getDisplayMatching(bubble.getBounds());
    const nx = Math.min(Math.max(workArea.x, x), workArea.x + workArea.width - W);
    const ny = Math.min(Math.max(workArea.y, y + h - H), workArea.y + workArea.height - H);
    bubble.setBounds({ x: nx, y: ny, width: W, height: H });
  }
  bubble.webContents.send('bubble:config', { cameraId, shape, frame, grid, mirror, controls });
  if (visible) bubble.showInactive(); else bubble.hide();
});

// ---------- מצב קומפקטי בזמן הקלטה ----------
let fullBounds = null;
ipcMain.handle('control:compact', (_e, on) => {
  if (!control) return;
  if (on) {
    fullBounds = control.getBounds();
    const { workArea } = screen.getDisplayMatching(fullBounds);
    const w = 420, h = 64;
    control.setMinimumSize(200, 50);
    control.setBounds({ x: Math.round(workArea.x + (workArea.width - w) / 2), y: workArea.y + workArea.height - h - 24, width: w, height: h });
    control.setAlwaysOnTop(true, 'floating');
    control.setWindowButtonVisibility?.(false);
  } else {
    control.setAlwaysOnTop(false);
    control.setMinimumSize(380, 500);
    if (fullBounds) control.setBounds(fullBounds);
    control.setWindowButtonVisibility?.(true);
  }
});

// ---------- הקלטה ----------
let session = null; // { dir, title, streams: {screen, camera}, started }

const sanitize = (s) => (s || '').replace(/[\/\\:*?"<>|]/g, '-').trim().slice(0, 80);
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}`;
}

// getDisplayMedia מה-renderer – משמש רק כדי לקבל את סאונד המחשב (המסך עצמו מוקלט כמו קודם)
app.whenReady().then(() => {
  require('electron').session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
      const src = sources.find((s) => s.id === settings.sourceId) || sources.find((s) => s.id.startsWith('screen')) || sources[0];
      cb(src ? { video: src, audio: 'loopback' } : {});
    } catch (e) { console.error('display media', e); cb({}); }
  });
});

ipcMain.handle('rec:start', async (_e, { title, name: given, camera, system, mode, layout, sourceId, source }) => {
  const oneLine = (title || '').replace(/\s*\n\s*/g, ' ').trim();
  // התיקייה נקראת בשם שנתת לפני ההקלטה (אם כבר קיימת – מוסיפים (2), (3)…)
  let name = sanitize(given) || `${stamp()}${mode === 'reel' ? ' - רילס' : ''}${oneLine ? ' - ' + sanitize(oneLine) : ''}`;
  if (sanitize(given)) for (let i = 2; fs.existsSync(path.join(settings.outputDir, name)); i++) name = `${sanitize(given)} (${i})`;
  const dir = path.join(settings.outputDir, name);
  fs.mkdirSync(dir, { recursive: true });
  session = {
    dir, named: !!sanitize(given), title: (title || '').trim(), mode: mode || 'course', layout: layout || 'split', source: source || 'screen', streams: {
      screen: fs.createWriteStream(path.join(dir, 'raw-screen.webm')),
      ...(camera ? { camera: fs.createWriteStream(path.join(dir, 'raw-camera.webm')) } : {}),
      ...(system ? { system: fs.createWriteStream(path.join(dir, 'raw-system.webm')) } : {}),
    },
  };
  session.cursor = await startCursor(sourceId);
  return dir;
});

ipcMain.handle('rec:chunk', (_e, kind, buf) => new Promise((resolve) => {
  const s = session?.streams[kind];
  if (!s) return resolve(false);
  s.write(Buffer.from(buf), () => resolve(true));
}));

const closeStream = (s) => new Promise((r) => (s ? s.end(r) : r()));

// ---------- מעקב עכבר (לזום אוטומטי בשיעורים) ----------
async function startCursor(sourceId) {
  if (!sourceId || !sourceId.startsWith('screen')) return null; // הקלטת חלון – בלי זום
  let display = screen.getPrimaryDisplay();
  try {
    const src = (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })).find((x) => x.id === sourceId);
    const d = src && screen.getAllDisplays().find((x) => String(x.id) === String(src.display_id));
    if (d) display = d;
  } catch (_) {}
  const b = display.bounds;
  const c = { bounds: b, samples: [], start: Date.now(), pausedTotal: 0, pausedAt: null };
  c.timer = setInterval(() => {
    if (c.pausedAt) return;
    const p = screen.getCursorScreenPoint();
    const t = (Date.now() - c.start - c.pausedTotal) / 1000;
    c.samples.push({ t: +t.toFixed(2), x: +((p.x - b.x) / b.width).toFixed(4), y: +((p.y - b.y) / b.height).toFixed(4) });
  }, 100);
  return c;
}
function stopCursor(c, dir) {
  if (!c) return;
  clearInterval(c.timer);
  const samples = c.samples.filter((s) => s.x >= 0 && s.x <= 1 && s.y >= 0 && s.y <= 1);
  fs.writeFileSync(path.join(dir, 'cursor.json'), JSON.stringify({ aspect: c.bounds.width / c.bounds.height, samples }));
}
ipcMain.handle('rec:pause', (_e, paused) => {
  const c = session?.cursor;
  if (!c) return;
  if (paused && !c.pausedAt) c.pausedAt = Date.now();
  if (!paused && c.pausedAt) { c.pausedTotal += Date.now() - c.pausedAt; c.pausedAt = null; }
});

ipcMain.handle('rec:stop', async (e, { seconds, recInfo } = {}) => {
  if (!session) return null;
  const { dir, streams, title, mode, layout, cursor, source, named } = session;
  stopCursor(cursor, dir);
  await Promise.all(Object.values(streams).map(closeStream));
  session = null;
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title, mode, layout, source }, null, 2));
  const send = (stage, p) => e.sender.send('rec:progress', { stage, p });

  const raw = path.join(dir, 'raw-screen.webm');
  // הסרטון נקרא כמו התיקייה (השם שנתת לפני ההקלטה)
  const out = path.join(dir, named ? `${path.basename(dir)}.mp4` : 'recording.mp4');
  // ל-webm שיוצא מ-MediaRecorder אין משך; נעריך לפי זמן ההקלטה מה-renderer
  const total = (await ff.duration(raw)) || seconds || 0;
  if (source === 'camera') {
    // "רק אני": שומרים באיכות המקור – בלי דחיסה נוספת (רק אריזה מחדש ל-MP4)
    send('שמירה באיכות המקור', 0);
    await ff.keepOriginal(raw, out, { total: total || undefined, onProgress: (p) => send('שמירה באיכות המקור', p) });
  } else {
    send('המרה לקובץ MP4', 0);
    await ff.convert(raw, out, { total: total || undefined, onProgress: (p) => send('המרה לקובץ MP4', p) });
  }
  // הגדרות ההקלטה בפועל (רזולוציה, קצב פריימים, קידוד, גודל) – מוצגות בעורך
  try {
    const p = await ff.probe(out);
    const metaFile = path.join(dir, 'meta.json');
    const m = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    fs.writeFileSync(metaFile, JSON.stringify({ ...m, rec: { w: p.w, h: p.h, fps: p.fps, codec: p.codec, kbps: p.kbps, ...(recInfo || {}) } }, null, 2));
  } catch (_) {}

  // סאונד המחשב נשמר כקובץ נפרד (system.m4a) – מתערבב בייצוא אחרי ניקוי הקול, כדי ש-RNNoise לא "ינקה" אותו
  const rawSys = path.join(dir, 'raw-system.webm');
  if (fs.existsSync(rawSys)) {
    send('שמירת סאונד המחשב', 0);
    if (fs.statSync(rawSys).size > 2000) await ff.run(['-y', '-fflags', '+genpts', '-i', rawSys, '-vn', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', path.join(dir, 'system.m4a')]).catch((err) => console.error('system audio', err));
    fs.rmSync(rawSys, { force: true });
  }
  const rawCam = path.join(dir, 'raw-camera.webm');
  if (fs.existsSync(rawCam)) {
    send('המרת קובץ המצלמה', 0);
    await ff.convert(rawCam, path.join(dir, 'camera.mp4')).catch(() => {});
    fs.rmSync(rawCam, { force: true });
  }
  fs.rmSync(raw, { force: true });
  // "רק אני": ההקלטה עצמה היא המצלמה – קישור (בלי להכפיל מקום בדיסק) כדי שהרילס ישתמש בה בפריסת "רק אני"
  if (source === 'camera') {
    const cam = path.join(dir, 'camera.mp4');
    try { fs.linkSync(out, cam); } catch (_) { try { fs.copyFileSync(out, cam); } catch (__) {} }
  }
  // העורך נפתח ושואל איך לערוך – העריכה האוטומטית מתחילה אחרי התשובה
  send('done', 1);
  if (mode === 'reel' && settings.reelRaw) {
    // "לשמור מיד כרילס לא ערוך": בונים את הרילס מכל ההקלטה, בדיוק כמו שצולמה (בלי חיתוך שקטים/"אממ")
    openEditor({ dir, video: out, pending: { mode, title, layout, raw: true } });
    pipeline.reelFromEditor({ dir, video: out, window: null, title, layout, exact: true, raw: true, captions: !!settings.reelRawCaps, speaker: settings.speaker, notify: notifyEditors }).catch((err) => console.error(err));
  } else openEditor({ dir, video: out, pending: { mode, title, layout } });
  return dir;
});

ipcMain.handle('rec:cancel', async () => {
  if (!session) return;
  const { dir, streams } = session;
  if (session.cursor) clearInterval(session.cursor.timer);
  await Promise.all(Object.values(streams).map(closeStream));
  session = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- עורך ----------
ipcMain.handle('editor:open-dialog', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openFile'], defaultPath: settings.outputDir, filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv'] }] });
  if (r.canceled || !r.filePaths[0]) return false;
  openExisting(r.filePaths[0]);
  return true;
});
function openExisting(video) {
  const src = path.dirname(video);
  // הקלטה של התוכנה – עובדים בתיקייה שלה. סרטון חיצוני – תיקיית עבודה מסודרת לידו
  const own = fs.existsSync(path.join(src, 'meta.json')) || path.basename(video) === 'recording.mp4';
  const dir = own ? src : path.join(src, `${path.basename(video).replace(/\.[^.]+$/, '')} - עריכה`);
  fs.mkdirSync(dir, { recursive: true });
  openEditor({ dir, video, ask: !fs.existsSync(path.join(dir, 'meta.json')) });
}

// עריכה אוטומטית לסרטון קיים, אחרי שהמשתמש בחר שיעור/רילס
// פענוח הוראות העריכה (לתצוגה "הבנתי: ..." בזמן הקלדה)
ipcMain.handle('instr:parse', (_e, text) => instructions.parse(text).understood);
ipcMain.handle('changes:parse', (_e, text) => instructions.parseChanges(text).understood);

ipcMain.handle('auto:start', async (e, { mode, title, layout, text = '' }) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const { dir, video } = win.__target;
  if (pipeline.getStatus(video)?.running) return false;
  win.__target.ask = false;
  win.__target.pending = null;
  const { opts, understood } = instructions.parse(text);
  // זוכרים את ההוראות האחרונות לכל סוג סרטון
  settings.lastInstr = { ...(settings.lastInstr || {}), [mode]: text };
  saveSettings();
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (_) {}
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ ...meta, title, mode, layout, sourceFile: video, instructions: text, understood }, null, 2));
  await pipeline.prepare(dir, video, mode, opts);
  pipeline.run({ dir, video, mode, layout, title, speaker: settings.speaker, notify: notifyEditors, opts }).catch((err) => console.error('pipeline', err));
  return true;
});


ipcMain.handle('editor:load', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const { dir, video } = win.__target;
  const name = path.basename(video) === 'recording.mp4' ? path.basename(dir) : path.basename(video).replace(/\.[^.]+$/, '');
  win.setTitle(name);
  const [dur, pk] = await Promise.all([ff.duration(video), ff.peaks(video)]);
  let project = null;
  try { project = JSON.parse(fs.readFileSync(pipeline.projectFile(dir, video), 'utf8')); } catch (_) {}
  const sys = path.join(path.dirname(video), 'system.m4a');
  return { dir, video, name, sysUrl: fs.existsSync(sys) ? pathToFileURL(sys).href : null, url: pathToFileURL(video).href, duration: dur, peaks: pk, project, ask: !!win.__target.ask, pending: win.__target.pending || null, lastInstr: settings.lastInstr || {} };
});

ipcMain.handle('editor:zooms', async (e) => {
  const { dir, video } = BrowserWindow.fromWebContents(e.sender).__target;
  return (await pipeline.zoomInfo(dir, video)).segs;
});
ipcMain.handle('editor:save', (e, project) => {
  const { dir, video } = BrowserWindow.fromWebContents(e.sender).__target;
  fs.writeFileSync(pipeline.projectFile(dir, video), JSON.stringify(project));
});

ipcMain.handle('editor:silences', (e, opts) => {
  const { video } = BrowserWindow.fromWebContents(e.sender).__target;
  return ff.silences(video, { ...opts, pre: require('./audio').detectPre() });
});

ipcMain.handle('editor:export', async (e, { segments, enhance, filename, zoom, quality = 'high', codec = 'h264', res = 'auto' }) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const { dir, video } = win.__target;
  const out = path.join(dir, `${sanitize(filename) || 'final'}.mp4`);
  const z = zoom ? await pipeline.zoomInfo(dir, video) : { filter: null };
  const src = await ff.probe(video);
  const maxWidth = res === '1080' ? 1920 : res === 'source' ? 3840 : pipeline.defaultMaxWidth(dir, src);
  await ff.exportCut(video, segments, out, { enhance, zoom: z.filter, fps: ff.editFps(src), quality, codec, maxWidth, onProgress: (p) => e.sender.send('editor:progress', p) });
  const o = await ff.probe(out);
  return { path: out, info: o };
});
// מידע על המקור (לתצוגה בעורך)
ipcMain.handle('editor:info', async (e) => {
  const { video } = BrowserWindow.fromWebContents(e.sender).__target;
  return ff.probe(video);
});

// ---------- עיבוד אוטומטי ----------
function notifyEditors(status) {
  for (const w of editors) if (w.__target?.video === status.video && !w.isDestroyed()) w.webContents.send('auto:update', status);
}
ipcMain.handle('auto:get', (e) => {
  const { dir, video } = BrowserWindow.fromWebContents(e.sender).__target;
  const st = pipeline.getStatus(video) || { video, running: false, steps: [], outputs: [] };
  // מוסיף רילסים שנשמרו בעבר בתיקייה
  for (const r of pipeline.listReels(dir)) if (!st.outputs.some((o) => (o.json && o.json === r.json) || o.path === r.path)) st.outputs.push(r);
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (_) {}
  return { ...st, meta, hasCamera: fs.existsSync(path.join(dir, 'camera.mp4')) };
});
ipcMain.handle('reel:create', (e, { window, title, layout, exact, captions }) => {
  const { dir, video } = BrowserWindow.fromWebContents(e.sender).__target;
  if (pipeline.getStatus(video)?.running) return false;
  pipeline.reelFromEditor({ dir, video, window, title, layout, exact, captions, speaker: settings.speaker, notify: notifyEditors }).catch((err) => console.error(err));
  return true;
});
ipcMain.handle('reel:read', (_e, jsonPath) => pipeline.readReel(jsonPath));
// טיוטת רילס: שינויים בטקסט חופשי, ואישור לייצוא סופי
ipcMain.handle('reel:revise', (e, { jsonPath, text }) => {
  const { video } = BrowserWindow.fromWebContents(e.sender).__target;
  if (pipeline.getStatus(video)?.running) return false;
  pipeline.reviseReel({ jsonPath, text, notify: notifyEditors }).catch((err) => console.error(err));
  return true;
});
ipcMain.handle('reel:approve', (e, { jsonPath }) => {
  const { video } = BrowserWindow.fromWebContents(e.sender).__target;
  if (pipeline.getStatus(video)?.running) return false;
  pipeline.approveReel({ jsonPath, notify: notifyEditors }).catch((err) => console.error(err));
  return true;
});
ipcMain.handle('reel:rerender', (e, { jsonPath, title, captions, layout, punch, bar }) => {
  const { video } = BrowserWindow.fromWebContents(e.sender).__target;
  if (pipeline.getStatus(video)?.running) return false;
  pipeline.rerenderReel({ jsonPath, title, captions, layout, punch, bar, notify: notifyEditors }).catch((err) => console.error(err));
  return true;
});

ipcMain.handle('reveal', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
ipcMain.handle('open-url', (_e, u) => { if (/^https:\/\//.test(u)) shell.openExternal(u); });

// ---------- הפעלה ----------
// עותק אחד בלבד: פתיחה נוספת מציגה את החלון הקיים (במקום עותק נסתר ברקע)
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showControl());
}
function showControl() {
  if (!control) createControl();
  if (control.isMinimized()) control.restore();
  control.show();
  control.focus();
  app.focus({ steal: true });
}
app.whenReady().then(() => {
  if (!gotLock) return;
  console.log('ready', app.getVersion());
  createControl();
  createBubble();
  // קיצורי מקלדת מכל מקום במחשב
  globalShortcut.register('CommandOrControl+Shift+R', () => control?.webContents.send('shortcut', 'toggle'));
  globalShortcut.register('CommandOrControl+Shift+P', () => control?.webContents.send('shortcut', 'pause'));
  if (process.env.CR_EDIT) openExisting(process.env.CR_EDIT);
  app.on('activate', () => { showControl(); if (!bubble) createBubble(); });
});
// ---------- בדיקה עצמית (לאבחון התקנות: CR_SELFTEST=<קובץ פלט>) ----------
if (process.env.CR_SELFTEST) {
  app.whenReady().then(async () => {
    const r = { platform: process.platform, arch: process.arch, packaged: app.isPackaged, version: app.getVersion() };
    try { r.ffmpeg = ff.FFMPEG; r.ffmpegOk = require('child_process').spawnSync(ff.FFMPEG, ['-version']).stdout.toString().startsWith('ffmpeg version'); } catch (e) { r.ffmpegErr = e.message; }
    r.whisper = whisper.status();
    r.fonts = fs.existsSync(path.join(__dirname, 'fonts').replace('app.asar', 'app.asar.unpacked'));
    r.rnnoise = fs.existsSync(require('./audio').MODEL);
    r.videosDir = DEFAULTS.outputDir;
    r.updater = updater.enabled();
    fs.writeFileSync(process.env.CR_SELFTEST, JSON.stringify(r, null, 2));
    app.exit(0);
  });
}

// ---------- עדכון אוטומטי (גרסת התלמידים) ----------
// בודק בפתיחה וכל 3 שעות; מתעדכן רק כשלא מקליטים ולא עורכים
async function autoUpdate() {
  if (!updater.enabled()) return;
  let info = null;
  try { info = await updater.check(); } catch (e) { console.warn('update check', e.message); }
  if (!info) return;
  const busy = () => !!session || [...editors].some((w) => pipeline.getStatus(w.__target?.video)?.running);
  if (busy()) { setTimeout(autoUpdate, 10 * 60 * 1000); return; }
  const send = (p) => control?.webContents.send('update:status', { version: info.version, p });
  send(0);
  try { await updater.apply(info, (p) => send(p)); } catch (e) { control?.webContents.send('update:status', { error: e.message }); }
}
app.whenReady().then(() => { setTimeout(autoUpdate, 8000); setInterval(autoUpdate, 3 * 60 * 60 * 1000); });

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
