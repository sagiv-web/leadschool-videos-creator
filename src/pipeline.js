// העריכה האוטומטית – הכל רץ מקומית על המק, בלי שירותים בתשלום
const fs = require('fs');
const path = require('path');
const ff = require('./ffmpeg');
const whisper = require('./whisper');
const reels = require('./reels');
const audio = require('./audio');
const zoom = require('./zoom');
const instructions = require('./instructions');
const ZOOM_LEVEL = { soft: 1.45, normal: 1.8, strong: 2.2 };

// זומים לעכבר מתוך cursor.json (נשמר בזמן הקלטת מסך)
async function zoomInfo(dir, video, strength = 'normal') {
  const zl = ZOOM_LEVEL[strength] || ZOOM_LEVEL.normal;
  const f = path.join(dir, 'cursor.json');
  if (!fs.existsSync(f)) return { segs: [], filter: null };
  try {
    const { aspect, samples } = JSON.parse(fs.readFileSync(f, 'utf8'));
    const segs = zoom.detect(samples, aspect, zl);
    const d = await ff.dimensions(video);
    // גודל הפלט: עד 1920 רוחב, באותו יחס כמו המקור
    const w = d ? Math.min(1920, d.w) : 1920;
    const h = d ? 2 * Math.round((w * d.h / d.w) / 2) : 1080;
    return { segs, filter: d && segs.length ? { segs, w, h, z: zl } : null };
  } catch (_) { return { segs: [], filter: null }; }
}

const SILENCE = { noiseDb: -35, minDur: 0.8, pad: 0.2 };
// ברילס החיתוכים צפופים הרבה יותר ("jump cuts"): כל הפסקה מעל 0.35 שנ' נחתכת, עם מרווח נשימה קטן
const REEL_SILENCE = { noiseDb: -40, minDur: 0.35, pad: 0.08 };

// מהדק טווחים לרילס: מסיר גם הפסקות קצרות בתוך החלון (לרילס מתוך שיעור)
async function tighten(video, ranges) {
  if (!ranges.length) return ranges;
  const a = ranges[0][0], b = ranges[ranges.length - 1][1];
  const list = await ff.silencesWindow(video, a, b, { ...REEL_SILENCE, pre: audio.detectPre() }).catch(() => []);
  const cuts = list.map(([s, e]) => [s <= a + 0.05 ? s : s + REEL_SILENCE.pad, e >= b - 0.05 ? e : e - REEL_SILENCE.pad]).filter(([s, e]) => e - s > 0.15);
  return reels.subtractRanges(ranges, cuts);
}
const statuses = new Map(); // video -> status

const sanitize = (s) => (s || '').replace(/[\/\\:*?"<>|]/g, '-').trim().slice(0, 60);
// קובץ העריכה נשמר בתיקיית העבודה (בהקלטות של התוכנה – ליד הסרטון)
const projectFile = (dir, video) => path.join(dir, path.basename(video).replace(/\.[^.]+$/, '') + '.project.json');

function splitTitle(t) {
  if (Array.isArray(t)) return t;
  const parts = (t || '').split('\n').map((x) => x.trim()).filter(Boolean);
  if (parts.length > 1) return parts.slice(0, 2);
  const w = (t || '').split(/\s+/).filter(Boolean);
  if (w.length < 3) return [w.join(' '), ''];
  let best = 1, bestDiff = 1e9;
  for (let i = 1; i < w.length; i++) {
    const d = Math.abs(w.slice(0, i).join(' ').length - w.slice(i).join(' ').length);
    if (d < bestDiff) { bestDiff = d; best = i; }
  }
  return [w.slice(0, best).join(' '), w.slice(best).join(' ')];
}

// תיקונים קבועים בכתוביות (שם הדובר, מספרים כספיים)
function fixText(text, speaker) {
  let t = text;
  if (speaker === 'שגיב') t = t.replace(/סגיב/g, 'שגיב');
  t = t.replace(/(\d[\d,]*)\s*(שקלים|שקל|ש"ח|ש״ח)/g, '$1 ₪');
  return t;
}

function keptFromSilences(list, D, pad = SILENCE.pad) {
  const out = [];
  let t = 0;
  for (const [s, e] of list) {
    const a = s <= 0.05 ? 0 : s + pad;
    const b = e >= D - 0.05 ? D : e - pad;
    if (b - a <= 0.15) continue;
    if (a > t) out.push([t, a]);
    t = b;
  }
  if (D > t) out.push([t, D]);
  return out.filter(([s, e]) => e - s > 0.05);
}

function segsFromKept(kept, D) {
  const segs = [];
  let t = 0;
  for (const [s, e] of kept) {
    if (s > t) segs.push({ s: t, e: s, keep: false });
    segs.push({ s, e, keep: true });
    t = e;
  }
  if (D > t) segs.push({ s: t, e: D, keep: false });
  return segs;
}

function keptFromProject(dir, video, D) {
  try {
    const p = JSON.parse(fs.readFileSync(projectFile(dir, video), 'utf8'));
    const k = [];
    for (const g of p.segs || []) {
      if (!g.keep) continue;
      const last = k[k.length - 1];
      if (last && Math.abs(last[1] - g.s) < 0.02) last[1] = g.e; else k.push([g.s, g.e]);
    }
    if (k.length) return k;
  } catch (_) {}
  return [[0, D]];
}

// ---------- סטטוס ----------
function newStatus(video, steps, notify) {
  const prev = statuses.get(video);
  const st = { video, running: true, steps: steps.map(([id, label]) => ({ id, label, state: 'pending', p: 0, note: '' })), outputs: prev?.outputs || [], error: null };
  statuses.set(video, st);
  const push = () => notify(JSON.parse(JSON.stringify(st)));
  const step = (id) => st.steps.find((s) => s.id === id);
  let lastPush = 0;
  const api = {
    st,
    start(id, note = '') { Object.assign(step(id), { state: 'active', p: 0, note }); push(); },
    progress(id, p, note) { const x = step(id); x.p = p; if (note != null) x.note = note; const n = Date.now(); if (n - lastPush > 400) { lastPush = n; push(); } },
    done(id, note = '') { Object.assign(step(id), { state: 'done', p: 1, note }); push(); },
    skip(id, note) { Object.assign(step(id), { state: 'skip', note }); push(); },
    fail(id, err) { Object.assign(step(id), { state: 'error', note: String(err.message || err).slice(0, 400) }); push(); },
    output(o) {
      const i = st.outputs.findIndex((x) => (x.json && x.json === o.json) || x.path === o.path);
      if (i >= 0) st.outputs[i] = o; else st.outputs.push(o);
      push();
    },
    finish() { st.running = false; push(); },
  };
  push();
  return api;
}

// ---------- שלב 1: ניקוי שקטים (לפני פתיחת העורך) ----------
// רזולוציית ייצוא ברירת מחדל: הקלטת מסך → 1080p; מצלמה ("רק אני") או סרטון מהאייפון → כמו המקור, עד 4K
function defaultMaxWidth(dir, src) {
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (_) {}
  if (meta.source === 'screen' || (!meta.source && fs.existsSync(path.join(dir, 'cursor.json')))) return 1920;
  // סרטון אנכי (טלפון) – מגבילים לפי הצד הארוך
  return src && src.h > src.w ? 2160 : 3840;
}

// קצבי חיתוך לפי ההוראות: auto = לפי סוג הסרטון
const LOOSE_SILENCE = { noiseDb: -38, minDur: 1.3, pad: 0.3 };
async function prepare(dir, video, mode = 'course', opts = instructions.DEFAULTS) {
  const P = opts.silence === 'tight' ? REEL_SILENCE : opts.silence === 'loose' ? LOOSE_SILENCE : mode === 'reel' ? REEL_SILENCE : SILENCE;
  const D = await ff.duration(video);
  const list = opts.silence === 'off' ? [] : await ff.silences(video, { ...P, pre: audio.detectPre() });
  let kept = keptFromSilences(list, D, P.pad);
  // חיתוך התחלה/סוף לפי בקשה ("תוריד 3 שניות מההתחלה")
  if (opts.trimStart || opts.trimEnd) kept = reels.clipRanges(kept, opts.trimStart || 0, D - (opts.trimEnd || 0));
  fs.writeFileSync(projectFile(dir, video), JSON.stringify({
    segs: segsFromKept(kept, D),
    settings: { noise: P.noiseDb, minDur: P.minDur, pad: P.pad, enhance: true },
  }));
}

// תמלול עם דיווח התקדמות (כולל הורדת המודל בפעם הראשונה)
async function transcribeStep(s, video, window) {
  s.start('transcribe', whisper.status().model ? '' : 'מוריד מודל עברית (פעם אחת, ~1.6GB)…');
  const words = await whisper.transcribe(video, {
    start: window ? Math.max(0, window[0] - 0.3) : 0,
    end: window ? window[1] + 0.3 : null,
    onProgress: ({ stage, p }) => s.progress('transcribe', p, stage === 'download' ? `מוריד מודל עברית (פעם אחת)… ${Math.round(p * 100)}%` : `מתמלל… ${Math.round(p * 100)}%`),
  });
  s.done('transcribe', `${words.length} מילים`);
  return words;
}

// ---------- רילס: בנייה, שמירת פרויקט לעריכה, ורינדור מחדש ----------
async function buildReel({ s, id, dir, video, ranges, words, title, layout, speaker, opts = instructions.DEFAULTS, draft = false }) {
  const camera = fs.existsSync(path.join(dir, 'camera.mp4')) ? path.join(dir, 'camera.mp4') : null;
  if (opts.layout) layout = opts.layout;
  const baseRanges = ranges.map((r) => [...r]); // לפני הסרת "אממ" – לשינויים בטיוטה
  // מסירים מילות מילוי ("אממ", "אהה") מהסרטון עצמו – לא רק מהכתוביות
  if (words && opts.fillers !== false) ranges = reels.subtractRanges(ranges, reels.fillerCuts(words));
  const captions = (words && opts.captions !== false ? reels.buildCaptions(words, ranges) : []).map((c) => ({ ...c, text: fixText(c.text, speaker) }));
  const t = opts.titleOn === false ? ['', ''] : splitTitle(title);
  const style = { highlight: opts.highlight !== false, color: opts.color, size: opts.captionSize };
  const punch = opts.punch !== false, bar = opts.bar !== false;
  const reelDir = path.join(dir, 'reels');
  fs.mkdirSync(reelDir, { recursive: true });
  // בלי כותרת – הרילס נקרא בשם התיקייה (השם שנתת לפני ההקלטה)
  const dirName = path.basename(dir).replace(/ - עריכה$/, '');
  const name = sanitize(t.filter(Boolean).join(' ')) || (/^\d{4}-\d\d-\d\d \d\d\.\d\d/.test(dirName) ? `רילס ${new Date().toTimeString().slice(0, 5).replace(':', '.')}` : sanitize(dirName));
  let out = path.join(reelDir, `${speaker ? speaker + ' - ' : ''}${name}${captions.length ? ' - כתוביות' : ''}.mp4`);
  const cursor = fs.existsSync(path.join(dir, 'cursor.json')) ? path.join(dir, 'cursor.json') : null;
  const draftOut = out.replace(/\.mp4$/, ' - טיוטה.mp4');
  const proj = {
    video, camera, ranges, captions, title: t, layout: camera ? layout : 'screen', out, punch, bar, style, cursor,
    // לטיוטה ולשינויים: מה צריך כדי לבנות מחדש
    draft, draftOut, words: words || null, baseRanges, userCuts: [], replacements: [], speaker: speaker || '',
    fillers: opts.fillers !== false, captionsOn: opts.captions !== false, titleText: Array.isArray(title) ? title.filter(Boolean).join('\n') : (title || ''),
  };
  const jsonPath = out.replace(/\.mp4$/, '.reel.json');
  fs.writeFileSync(jsonPath, JSON.stringify(proj, null, 2));
  await renderProj(proj, jsonPath, s, id);
}

// רינדור: טיוטה = מהירה ובאיכות נמוכה (540x960), סופי = איכות מלאה
async function renderProj(proj, jsonPath, s, id) {
  const draft = !!proj.draft;
  const out = draft ? proj.draftOut : proj.out;
  s.start(id, draft ? 'מכין טיוטה…' : 'מייצא רילס סופי…');
  await reels.renderReel({ screen: proj.video, camera: proj.camera, ranges: proj.ranges, captions: proj.captions, title: proj.title, layout: proj.layout, out, punch: proj.punch !== false, bar: proj.bar !== false, style: proj.style || {}, cursor: proj.cursor || null, preview: draft, onProgress: (p) => s.progress(id, p) });
  s.done(id, draft ? 'טיוטה מוכנה – צפה ואשר' : '');
  s.output({ kind: 'reel', draft, path: out, json: jsonPath, title: (proj.title || []).filter(Boolean).join(' ') });
}

// ---------- שינויים בטיוטה ----------
// טווחי זמן בטיוטה (אחרי חיתוך) -> טווחים בסרטון המקורי
function outToSource(ranges, cuts) {
  const res = [];
  for (const [a, b] of cuts) {
    let acc = 0;
    for (const [s, e] of ranges) {
      const len = e - s, x = Math.max(a, acc), y = Math.min(b, acc + len);
      if (y > x) res.push([s + (x - acc), s + (y - acc)]);
      acc += len;
    }
  }
  return res;
}
const LOOSE_REEL = { noiseDb: -38, minDur: 1.3, pad: 0.3 };
async function reviseReel({ jsonPath, text, notify }) {
  const proj = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const c = instructions.parseChanges(text);
  const ch = c.changes;
  const s = newStatus(proj.video, [['reel', 'טיוטה חדשה לפי השינויים']], notify);
  try {
    if (!c.understood.length) throw new Error('לא זיהיתי שינויים מוכרים. נסה ניסוח כמו בכפתורים, למשל: "תחתוך מ-0:05 עד 0:08", "בלי זומים", "כותרת: ..."');
    let rebuild = false;
    // קצב חיתוכים: בונים מחדש את הבסיס מתוך החלון המקורי
    if (ch.silence) {
      const base = proj.baseRanges || proj.ranges;
      const a = base[0][0], b = base[base.length - 1][1];
      if (ch.silence === 'off') proj.baseRanges = [[a, b]];
      else {
        const P = ch.silence === 'tight' ? REEL_SILENCE : LOOSE_REEL;
        const list = await ff.silencesWindow(proj.video, a, b, { ...P, pre: audio.detectPre() }).catch(() => []);
        const cuts = list.map(([x, y]) => [x <= a + 0.05 ? x : x + P.pad, y >= b - 0.05 ? y : y - P.pad]).filter(([x, y]) => y - x > 0.15);
        proj.baseRanges = reels.subtractRanges([[a, b]], cuts);
      }
      rebuild = true;
    }
    if (ch.fillers != null) { proj.fillers = ch.fillers; rebuild = true; }
    // חיתוכים לפי זמן בטיוטה + התחלה/סוף
    const total = proj.ranges.reduce((x, [a, b]) => x + b - a, 0);
    const outCuts = [...c.cuts];
    if (c.trimStart) outCuts.push([0, c.trimStart]);
    if (c.trimEnd) outCuts.push([Math.max(0, total - c.trimEnd), total]);
    if (outCuts.length) { proj.userCuts = [...(proj.userCuts || []), ...outToSource(proj.ranges, outCuts)]; rebuild = true; }
    if (rebuild) {
      let r = proj.baseRanges || proj.ranges;
      if (proj.words && proj.fillers) r = reels.subtractRanges(r, reels.fillerCuts(proj.words));
      if (proj.userCuts?.length) r = reels.subtractRanges(r, proj.userCuts);
      r = r.filter(([a, b]) => b - a > 0.05);
      if (!r.length) throw new Error('אחרי החיתוכים לא נשאר כלום מהסרטון');
      proj.ranges = r;
    }
    // כתוביות
    if (ch.captions != null) proj.captionsOn = ch.captions;
    if (c.replace.length) proj.replacements = [...(proj.replacements || []), ...c.replace];
    const applyRep = (txt) => (proj.replacements || []).reduce((x, [a, b]) => x.split(a).join(b), txt);
    if (rebuild || ch.captions != null) {
      proj.captions = proj.captionsOn && proj.words ? reels.buildCaptions(proj.words, proj.ranges).map((k) => ({ ...k, text: applyRep(fixText(k.text, proj.speaker)) })) : [];
      if (proj.captionsOn && !proj.words) s.progress('reel', 0, 'אין תמלול לסרטון הזה – הכתוביות לא נוספו');
    } else if (c.replace.length) {
      proj.captions = proj.captions.map((k) => { const text = c.replace.reduce((x, [a, b]) => x.split(a).join(b), k.text); return text === k.text ? k : { ...k, text, words: text.split(' ').length === k.text.split(' ').length ? k.words : null }; });
    }
    // סגנון
    proj.style = { ...(proj.style || {}) };
    if (ch.highlight != null) proj.style.highlight = ch.highlight;
    if (ch.color) proj.style.color = ch.color;
    if (ch.captionSize) proj.style.size = ch.captionSize;
    if (ch.punch != null) proj.punch = ch.punch;
    if (ch.bar != null) proj.bar = ch.bar;
    if (ch.layout && proj.camera) proj.layout = ch.layout;
    // כותרת
    if (c.title != null) { proj.titleText = c.title; proj.title = splitTitle(c.title); }
    else if (ch.titleOn === false) proj.title = ['', ''];
    else if (ch.titleOn === true) proj.title = splitTitle(proj.titleText || '');
    proj.draft = true;
    proj.revisions = [...(proj.revisions || []), { at: new Date().toISOString(), text, understood: c.understood }];
    fs.writeFileSync(jsonPath, JSON.stringify(proj, null, 2));
    await renderProj(proj, jsonPath, s, 'reel');
  } catch (e) { s.fail('reel', e); }
  s.finish();
}

// אישור הטיוטה: ייצוא סופי באיכות מלאה, והטיוטה נמחקת
async function approveReel({ jsonPath, notify }) {
  const proj = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const s = newStatus(proj.video, [['reel', 'ייצוא הרילס הסופי']], notify);
  try {
    proj.draft = false;
    await renderProj(proj, jsonPath, s, 'reel');
    fs.writeFileSync(jsonPath, JSON.stringify(proj, null, 2));
    if (proj.draftOut && fs.existsSync(proj.draftOut)) fs.rmSync(proj.draftOut, { force: true });
    s.st.outputs = s.st.outputs.filter((o) => o.path !== proj.draftOut);
    s.output({ kind: 'reel', draft: false, path: proj.out, json: jsonPath, title: (proj.title || []).filter(Boolean).join(' ') });
  } catch (e) { s.fail('reel', e); }
  s.finish();
}

async function rerenderReel({ jsonPath, title, captions, layout, punch, bar, notify }) {
  const proj = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  if (title) proj.title = splitTitle(title);
  if (captions) proj.captions = captions.filter((c) => c.text.trim());
  if (layout && proj.camera) proj.layout = layout;
  if (punch != null) proj.punch = punch;
  if (bar != null) proj.bar = bar;
  if (title) proj.titleText = Array.isArray(title) ? title.filter(Boolean).join('\n') : title;
  fs.writeFileSync(jsonPath, JSON.stringify(proj, null, 2));
  const s = newStatus(proj.video, [['reel', proj.draft ? 'טיוטה חדשה' : 'רינדור מחדש של הרילס']], notify);
  try { await renderProj(proj, jsonPath, s, 'reel'); } catch (e) { s.fail('reel', e); }
  s.finish();
}

// ---------- התהליך המלא אחרי הקלטה ----------
async function run({ dir, video, mode, layout, title, speaker, notify, opts = instructions.DEFAULTS }) {
  const D = await ff.duration(video);
  const kept = keptFromProject(dir, video, D);

  if (mode === 'reel') {
    const s = newStatus(video, [['silence', 'ניקוי שקטים'], ['transcribe', 'תמלול עברית (על המק, חינם)'], ['reel', 'טיוטת רילס – כתוביות, כותרת, סאונד']], notify);
    s.done('silence');
    let words = null;
    if (opts.captions === false && opts.fillers === false) {
      s.skip('transcribe', 'לא נדרש (בלי כתוביות)');
    } else {
      try {
        words = await transcribeStep(s, video, null);
        fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify(words));
      } catch (e) { s.fail('transcribe', e); }
    }
    try { await buildReel({ s, id: 'reel', dir, video, ranges: kept, words, title, layout, speaker, opts, draft: true }); } catch (e) { s.fail('reel', e); }
    s.finish();
    return;
  }

  const s = newStatus(video, [['silence', 'ניקוי שקטים'], ['final', 'ייצוא סרטון השיעור']], notify);
  s.done('silence');
  try {
    s.start('final');
    const out = path.join(dir, `${sanitize(title) || 'שיעור'} - final.mp4`);
    const z = opts.cursorZoom === false ? { segs: [], filter: null } : await zoomInfo(dir, video, opts.zoomStrength);
    s.progress('final', 0, opts.enhance === false ? 'מייצא…' : 'מנתח סאונד…');
    const src = await ff.probe(video);
    const maxWidth = opts.res === '1080' ? 1920 : opts.res === 'source' ? 3840 : defaultMaxWidth(dir, src);
    await ff.exportCut(video, kept, out, { enhance: opts.enhance !== false, zoom: z.filter, fps: ff.editFps(src), quality: opts.quality || 'high', codec: opts.codec || 'h264', maxWidth, onProgress: (p) => s.progress('final', p, `מייצא… ${Math.round(p * 100)}%`) });
    s.done('final', z.segs.length ? `כולל ${z.segs.length} זומים לעכבר` : '');
    s.output({ kind: 'final', path: out, title: 'סרטון השיעור הערוך' });
  } catch (e) { s.fail('final', e); }
  s.finish();
}

// רילס מקטע שסומן בעורך (או מכל הסרטון)
// raw = "רילס לא ערוך": רק חיתוך אנכי (+ כותרת אם נכתבה) – בלי זומים, בלי פס התקדמות; captions=false – בלי תמלול בכלל
async function reelFromEditor({ dir, video, window, title, layout, exact = false, raw = false, captions = true, speaker, notify }) {
  const D = await ff.duration(video);
  const kept = keptFromProject(dir, video, D);
  let ranges = window ? reels.clipRanges(kept, window[0], window[1]) : kept;
  const s = newStatus(video, captions ? [['transcribe', 'תמלול עברית (על המק, חינם)'], ['reel', 'בניית הרילס']] : [['reel', 'בניית הרילס']], notify);
  // exact = עריכה ידנית: שומרים בדיוק את החיתוכים של המשתמש (בלי שקטים ובלי "אממ" אוטומטיים)
  if (!exact) ranges = await tighten(video, ranges); // חיתוכים צפופים בסגנון רילס
  if (!ranges.length) { s.fail('reel', new Error('הקטע שסימנת ריק (כולו מסומן למחיקה)')); s.finish(); return; }
  let words = null;
  if (captions) try {
    const cache = path.join(dir, 'transcript.json');
    if (!window && fs.existsSync(cache)) { words = JSON.parse(fs.readFileSync(cache, 'utf8')); s.done('transcribe', 'נטען תמלול קיים'); }
    else words = await transcribeStep(s, video, window || [0, D]);
  } catch (e) { s.fail('transcribe', e); }
  try { await buildReel({ s, id: 'reel', dir, video, ranges, words, title, layout, speaker, opts: { ...instructions.DEFAULTS, ...(exact ? { fillers: false } : {}), ...(raw ? { punch: false, bar: false } : {}), captions }, draft: !raw }); } catch (e) { s.fail('reel', e); }
  s.finish();
}

function listReels(dir) {
  const rd = path.join(dir, 'reels');
  if (!fs.existsSync(rd)) return [];
  return fs.readdirSync(rd).filter((f) => f.endsWith('.reel.json')).map((f) => {
    const jsonPath = path.join(rd, f);
    try {
      const p = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      return { kind: 'reel', draft: !!p.draft, path: p.draft ? p.draftOut : p.out, json: jsonPath, title: (p.title || []).filter(Boolean).join(' ') };
    } catch (_) { return null; }
  }).filter((x) => x && fs.existsSync(x.path));
}

const readReel = (jsonPath) => JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const getStatus = (video) => statuses.get(video) || null;

module.exports = { defaultMaxWidth, zoomInfo, projectFile, prepare, run, reelFromEditor, rerenderReel, reviseReel, approveReel, listReels, readReel, getStatus, splitTitle };
