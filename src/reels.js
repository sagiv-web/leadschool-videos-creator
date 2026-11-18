// בניית רילס אנכי 1080x1920 בסגנון הבית: כתוביות Heebo, כותרת על פס שחור, סאונד "פודקאסט"
const fs = require('fs');
const os = require('os');
const path = require('path');
const ff = require('./ffmpeg');
const audio = require('./audio');

const FONTS = path.join(__dirname, 'fonts').replace('app.asar', 'app.asar.unpacked');

// ---------- מיפוי זמן מקורי → זמן בסרטון אחרי חיתוך ----------
function makeMapper(ranges) {
  let acc = 0;
  const table = ranges.map(([s, e]) => { const r = { s, e, off: acc }; acc += e - s; return r; });
  const fn = (t) => {
    for (const r of table) if (t >= r.s - 0.001 && t <= r.e + 0.001) return r.off + Math.min(Math.max(t, r.s), r.e) - r.s;
    return null;
  };
  fn.total = acc;
  return fn;
}

// חותך טווחים לתוך חלון [a,b]
function clipRanges(ranges, a, b) {
  const out = [];
  for (const [s, e] of ranges) {
    const x = Math.max(s, a), y = Math.min(e, b);
    if (y - x > 0.05) out.push([x, y]);
  }
  return out;
}

// ---------- חלוקת מילים לכתוביות (עד 4 מילים / 20 תווים, בלי מילה יתומה) ----------
function balancedSplit(words) {
  const len = (ws) => ws.map((w) => w.w).join(' ').length;
  let k = Math.ceil(words.length / 4);
  while (k < words.length) {
    const per = Math.ceil(words.length / k);
    const chunks = [];
    for (let i = 0; i < words.length; i += per) chunks.push(words.slice(i, i + per));
    // מאזן: אם החלק האחרון בודד – מעביר אליו מילה מהקודם
    const last = chunks[chunks.length - 1], prev = chunks[chunks.length - 2];
    if (last && prev && last.length === 1 && prev.length > 2) last.unshift(prev.pop());
    if (chunks.every((c) => len(c) <= 20 || c.length === 1)) return chunks;
    k++;
  }
  return words.map((w) => [w]);
}

function buildCaptions(words, ranges) {
  const map = makeMapper(ranges);
  const mapped = [];
  for (const w of words) {
    const s = map(w.s), e = map(w.e);
    if (s == null && e == null) continue;
    mapped.push({ w: w.w, s: s ?? e, e: e ?? s });
  }
  // מטבע/אחוז אחרי מספר נשארים צמודים אליו ("1,500 ₪" לא נשבר בין שתי כתוביות)
  for (let i = mapped.length - 1; i > 0; i--) {
    const w = mapped[i], prev = mapped[i - 1];
    if (/^(₪|%|שקלים|שקל|ש"ח|ש״ח)[,.!?]?$/.test(w.w) && /\d$/.test(prev.w)) {
      prev.w += /^%/.test(w.w) ? w.w : ' ₪' + w.w.replace(/^[^,.!?]+/, '');
      prev.e = w.e;
      mapped.splice(i, 1);
    }
  }
  // ביטויים: נשברים בסימני פיסוק או בהפסקה
  const phrases = [];
  let cur = [];
  mapped.forEach((w, i) => {
    cur.push(w);
    const next = mapped[i + 1];
    if (!next || /[,.!?;:]$/.test(w.w) || next.s - w.e > 0.45) { phrases.push(cur); cur = []; }
  });
  const chunks = [];
  for (const p of phrases) {
    for (const c of balancedSplit(p)) {
      // מילה בודדת – מצרפים לקודמת אם יש מקום
      const prev = chunks[chunks.length - 1];
      if (c.length === 1 && prev && prev.ws.length < 4 && c[0].s - prev.ws[prev.ws.length - 1].e < 0.6) { prev.ws.push(c[0]); continue; }
      chunks.push({ ws: c });
    }
  }
  const caps = chunks.map(({ ws }) => ({
    s: ws[0].s, e: ws[ws.length - 1].e,
    text: ws.map((w) => w.w).join(' ').replace(/[,.]+$/, ''),
  }));
  for (let i = 0; i < caps.length; i++) {
    const c = caps[i];
    c.e = Math.max(c.e + 0.15, c.s + 0.6);
    if (caps[i + 1]) c.e = Math.min(c.e, caps[i + 1].s);
    c.e = Math.min(c.e, map.total);
  }
  return caps.filter((c) => c.e > c.s);
}

// ---------- ASS ----------
const assTime = (t) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, s = Math.floor(cs / 100) % 60, c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
};
// RLM בתחילה ובסוף: מכריח כיוון ימין-לשמאל, כך ש-"1,500 ₪" ומספרים מוצגים נכון בתוך משפט עברי
const RLM = '\u200f';
const assText = (s) => RLM + s.replace(/[{}\\]/g, '').replace(/\n/g, ' ') + RLM;

function buildAss({ captions, title, duration, layout }) {
  // מיקום הכתוביות לפי הפריסה
  const subMargin = layout === 'split' ? 760 : layout === 'screen' ? 470 : 560;
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1080', 'PlayResY: 1920', 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Sub,Heebo900,104,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,7,3,2,60,60,${subMargin},177`,
    'Style: Title,Heebo800,74,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,3,24,0,8,60,60,200,177',
    '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const t = (title || []).map((x) => assText(x || '').trim()).filter(Boolean);
  if (t.length) lines.push(`Dialogue: 1,${assTime(0)},${assTime(duration)},Title,,0,0,0,,${t.join('\\N')}`);
  for (const c of captions) {
    lines.push(`Dialogue: 0,${assTime(c.s)},${assTime(c.e)},Sub,,0,0,0,,{\\fscx85\\fscy85\\t(0,80,\\fscx100\\fscy100)}${assText(c.text)}`);
  }
  return lines.join('\n') + '\n';
}

// ---------- זומים קופצניים ----------
// מתחלפים בין 100% ל-112% בכל חיתוך, ובמשפטים ארוכים גם כל ~4 שניות (בתחילת כתובית)
const PUNCH = 1.12;
function punchIntervals(ranges, captions) {
  const total = ranges.reduce((a, [s, e]) => a + e - s, 0);
  const cuts = [];
  let acc = 0;
  for (const [s, e] of ranges) { acc += e - s; cuts.push(acc); }
  const points = [0];
  const starts = captions.map((c) => c.s);
  let last = 0;
  for (const c of cuts.slice(0, -1)) {
    // בתוך קטע ארוך – נקודות החלפה נוספות בתחילת כתוביות
    for (const s of starts) if (s > last + 4 && s < c - 1.5) { points.push(s); last = s; }
    if (c - last > 1.2) { points.push(c); last = c; }
  }
  for (const s of starts) if (s > last + 4 && s < total - 1.5) { points.push(s); last = s; }
  points.push(total);
  const zoomed = [];
  for (let i = 1; i < points.length - 1; i += 2) zoomed.push([points[i], points[i + 1]]);
  return zoomed;
}
// מחזיר חלקי גרף לזום קופצני ממורכז (או [] אם כבוי)
function punchGraph(zoomed, W, H, inL, outL) {
  if (!zoomed.length) return [];
  const z = `(1+${(PUNCH - 1).toFixed(2)}*(${zoomed.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+')}))`;
  return require('./zoom').zoomGraph({ inL, outL, W, H, z });
}
// מוסיף לגרף שלב עם זום (אם יש) – מחזיר את התווית שממנה ממשיכים
function withPunch(g, chain, zoomed, W, H, outL) {
  const parts = punchGraph(zoomed, W, H, outL + 'p', outL);
  if (!parts.length) { g.push(`${chain}[${outL}]`); return; }
  g.push(`${chain}[${outL}p]`);
  g.push(...parts);
}

// פס התקדמות לבן בתחתית
// מסלול כהה קבוע + פס לבן שנכנס משמאל לימין לפי הזמן (overlay מחושב בכל פריים)
const barTrack = 'drawbox=x=0:y=1906:w=1080:h=14:color=black@0.35:t=fill';
const barFill = (total) => `color=c=white:s=1080x14:r=30:d=${(total + 1).toFixed(2)}[barsrc]`;
const barOverlay = (total) => `overlay=x='-w+w*t/${total.toFixed(3)}':y=1906:shortest=1`;

// ---------- רינדור ----------
// layout: 'cam' (רק מצלמה), 'split' (מצלמה למעלה + מסך למטה), 'screen' (רק מסך)
async function renderReel({ screen, camera, ranges, captions, title, layout, out, onProgress, punch = true, bar = true }) {
  if (!camera || !fs.existsSync(camera)) layout = 'screen';
  const total = ranges.reduce((a, [s, e]) => a + e - s, 0);
  const expr = ranges.map(([s, e]) => `between(t,${s.toFixed(3)},${e.toFixed(3)})`).join('+');
  const sel = `fps=30,select='${expr}',setpts=N/30/TB`;

  const tmp = path.join(os.tmpdir(), `cr-reel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(tmp, { recursive: true });
  const ass = path.join(tmp, 'subs.ass');
  fs.writeFileSync(ass, buildAss({ captions, title, duration: total, layout }));

  const zoomed = punch ? punchIntervals(ranges, captions) : [];
  const g = [];
  if (layout === 'cam') {
    withPunch(g, `[1:v]${sel},scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1`, zoomed, 1080, 1920, 'base');
  } else if (layout === 'split') {
    withPunch(g, `[1:v]${sel},scale=1080:1000:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1000,setsar=1`, zoomed, 1080, 1000, 'top');
    g.push(`[0:v]${sel},scale=1080:-2:flags=lanczos,setsar=1[scr]`);
    g.push(`color=c=black:s=1080x1920:r=30[bg]`);
    g.push(`[bg][top]overlay=0:0:shortest=1[b1]`);
    g.push(`[b1][scr]overlay=0:1200:shortest=1[base]`);
  } else {
    g.push(`[0:v]${sel},split[a][b]`);
    g.push(`[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=30:5,eq=brightness=-0.12,setsar=1[bg]`);
    g.push(`[b]scale=1080:-2:flags=lanczos,setsar=1[fg]`);
    withPunch(g, `[bg][fg]overlay=0:(H-h)/2`, zoomed, 1080, 1920, 'base');
  }
  if (bar) {
    g.push(barFill(total));
    g.push(`[base]${barTrack}[bt]`);
    g.push(`[bt][barsrc]${barOverlay(total)}[base2]`);
  }
  g.push(`[${bar ? 'base2' : 'base'}]ass=filename='${ass}':fontsdir='${FONTS}',format=yuv420p[v]`);
  const fx = await audio.chain(screen, expr, { I: -14, TP: -1.5, LRA: 7 });
  g.push(`[0:a]aselect='${expr}',asetpts=N/SR/TB,${fx},afade=t=in:d=0.05,pan=stereo|c0=c0|c1=c0[a]`);
  const script = path.join(tmp, 'graph.txt');
  fs.writeFileSync(script, g.join(';\n'));

  try {
    await ff.encodeWithFallback((enc) => [
      '-i', screen, ...(layout !== 'screen' ? ['-i', camera] : []),
      '-filter_complex_script', script, '-map', '[v]', '-map', '[a]',
      ...enc, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out,
    ], { total, onProgress });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return out;
}

module.exports = { punchIntervals, makeMapper, clipRanges, buildCaptions, buildAss, renderReel };
