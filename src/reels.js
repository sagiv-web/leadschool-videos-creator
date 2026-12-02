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

// מחסיר רשימת קטעים [[s,e]] מתוך טווחים שמורים
function subtractRanges(ranges, cuts) {
  let out = ranges.map((r) => [...r]);
  for (const [cs, ce] of cuts) {
    const next = [];
    for (const [s, e] of out) {
      if (ce <= s || cs >= e) { next.push([s, e]); continue; }
      if (cs > s) next.push([s, cs]);
      if (ce < e) next.push([ce, e]);
    }
    out = next;
  }
  return out.filter(([s, e]) => e - s > 0.12);
}

// מילות מילוי בעברית/אנגלית ("אממ", "אהה"...)
const FILLER = /^(א+ה+|אה+ם+|א+מ+|מ+|הממ+|אום+|eh+|uh+|um+|hmm+)[,.!?…]*$/i;
function fillerCuts(words) {
  return words.filter((w) => FILLER.test(w.w.trim())).map((w) => [w.s - 0.03, w.e + 0.03]);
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
    if (FILLER.test(w.w.trim())) continue; // מילת מילוי – לא מופיעה בכתוביות
    mapped.push({ w: w.w, s: s ?? e, e: e ?? s });
  }
  // מטבע/אחוז אחרי מספר נשארים צמודים אליו ("1,500 ₪" לא נשבר בין שתי כתוביות)
  for (let i = mapped.length - 1; i > 0; i--) {
    const w = mapped[i], prev = mapped[i - 1];
    if (/^(₪|%|שקלים|שקל|ש"ח|ש״ח)[,.!?]?$/.test(w.w) && /\d$/.test(prev.w)) {
      prev.w += /^%/.test(w.w) ? w.w : '\u00a0₪' + w.w.replace(/^[^,.!?]+/, '');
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
    words: ws.map((w) => ({ s: +w.s.toFixed(3), e: +w.e.toFixed(3) })), // להדגשת המילה הנאמרת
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

// Encoding=-1: זיהוי אוטומטי של כיוון הטקסט (ימין-לשמאל) – חובה כשיש תגיות צבע באמצע שורה עברית
// "אזורים בטוחים" באינסטגרם/טיקטוק: ~14% למעלה, ~35% למטה ו-~15% מימין מכוסים בממשק.
// לכן הכותרת יורדת מעט, הכתוביות עולות, ושוליים ימניים רחבים יותר.
const HIGHLIGHT = '&H000AD6FF&'; // צהוב (#FFD60A, בפורמט BGR של ASS) למילה הנאמרת עכשיו
// פריסת "אני + מסך": המסך בשני השלישים העליונים, המצלמה בשליש התחתון
const SPLIT_SCREEN_H = 1280;     // גובה אזור המסך (למעלה)
const SPLIT_CAM_H = 1920 - SPLIT_SCREEN_H; // גובה המצלמה (למטה)

function buildAss({ captions, title, duration, layout, style = {} }) {
  const size = { s: 88, m: 104, l: 124 }[style.size || 'm'] || 104;
  const hl = style.highlight === false ? null : (require('./instructions').ASS_COLORS[style.color] || HIGHLIGHT);
  const subMargin = layout === 'split' ? SPLIT_CAM_H + 20 : 720; // ב"אני + מסך" – ממש מעל התפר, בתחתית המסך
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1080', 'PlayResY: 1920', 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Sub,Heebo900,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,7,3,2,90,150,${subMargin},-1`,
    'Style: Title,Heebo800,74,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,3,24,0,8,90,150,290,-1',
    '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  // כותרת ריקה לא נכתבת בכלל: RLM לבדו (לא נחשב רווח ל-trim) צייר קופסה שחורה צרה – "קו שחור" למעלה
  const t = (title || []).map((x) => String(x || '').replace(/[{}\\\u200e\u200f]/g, '').trim()).filter(Boolean).map(assText);
  if (t.length) lines.push(`Dialogue: 1,${assTime(0)},${assTime(duration)},Title,,0,0,0,,${t.join('\\N')}`);
  const POP = '{\\fscx85\\fscy85\\t(0,80,\\fscx100\\fscy100)}';
  const clean = (x) => x.replace(/[{}\\]/g, '');
  for (const c of captions) {
    const tokens = c.text.split(' ').filter(Boolean);
    // הדגשת מילה – רק אם מספר המילים לא השתנה בעריכה ידנית
    if (hl && c.words && c.words.length === tokens.length && tokens.length > 1) {
      for (let i = 0; i < tokens.length; i++) {
        const s0 = i === 0 ? c.s : Math.max(c.s, c.words[i].s);
        const e0 = i === tokens.length - 1 ? c.e : Math.min(c.e, c.words[i + 1].s);
        if (e0 - s0 < 0.02) continue;
        // כל מילה עם תגית צבע משלה: מנוע הכתוביות מסדר כל קטע בנפרד, וקטע של כמה מילים היה מתהפך
        const txt = tokens.map((tk, j) => `{\\c${j === i ? hl : '&HFFFFFF&'}}${clean(tk)}`).join(' ');
        lines.push(`Dialogue: 0,${assTime(s0)},${assTime(e0)},Sub,,0,0,0,,${i === 0 ? POP : ''}${RLM}${txt}${RLM}`);
      }
    } else {
      lines.push(`Dialogue: 0,${assTime(c.s)},${assTime(c.e)},Sub,,0,0,0,,${POP}${assText(c.text)}`);
    }
  }
  return lines.join('\n') + '\n';
}

// ---------- זומים מגוונים ----------
// בכל חיתוך (וכל ~4 שניות בקטע ארוך) רמת הזום מתחלפת במחזור לא צפוי, ובתוך כל קטע יש התקרבות איטית
// ("Ken Burns") – כך שהתמונה תמיד חיה, בלי תבנית שהמוח מזהה.
const LEVELS = [1.0, 1.12, 1.04, 1.16];
const PUSH = 0.035; // התקרבות איטית בתוך כל קטע
function punchIntervals(ranges, captions) {
  const total = ranges.reduce((a, [s, e]) => a + e - s, 0);
  const cuts = [];
  let acc = 0;
  for (const [s, e] of ranges) { acc += e - s; cuts.push(acc); }
  const points = [0];
  const starts = captions.map((c) => c.s);
  let last = 0;
  for (const c of cuts.slice(0, -1)) {
    for (const s of starts) if (s > last + 4 && s < c - 1.5) { points.push(s); last = s; }
    if (c - last > 1.2) { points.push(c); last = c; }
  }
  for (const s of starts) if (s > last + 4 && s < total - 1.5) { points.push(s); last = s; }
  points.push(total);
  const segs = [];
  for (let i = 0; i < points.length - 1; i++) segs.push([points[i], points[i + 1], LEVELS[i % LEVELS.length]]);
  return segs;
}
function punchGraph(segs, W, H, inL, outL) {
  if (!segs.length) return [];
  const z = `(${segs.map(([a, b, lv]) => `gte(t,${a.toFixed(3)})*lt(t,${b.toFixed(3)})*(${lv}+${PUSH}*(t-${a.toFixed(3)})/${Math.max(0.1, b - a).toFixed(3)})`).join('+')}+gte(t,${segs[segs.length - 1][1].toFixed(3)}))`;
  return require('./zoom').zoomGraph({ inL, outL, W, H, z });
}
function withPunch(g, chain, segs, W, H, outL) {
  const parts = punchGraph(segs, W, H, outL + 'p', outL);
  if (!parts.length) { g.push(`${chain}[${outL}]`); return; }
  g.push(`${chain}[${outL}p]`);
  g.push(...parts);
}

// פס התקדמות דק בקצה העליון (התחתית מכוסה בממשק של אינסטגרם/טיקטוק)
const barTrack = 'drawbox=x=0:y=0:w=1080:h=10:color=black@0.35:t=fill';
const barFill = (total) => `color=c=white:s=1080x10:r=30:d=${(total + 1).toFixed(2)}[barsrc]`;
const barOverlay = (total) => `overlay=x='-w+w*t/${total.toFixed(3)}':y=0:shortest=1`;

// מעבר סאונד רך (10ms) בכל נקודת חיתוך – בלי "קליקים"
function cutFades(ranges, stereo = false) {
  const cuts = [];
  let acc = 0;
  for (const [s, e] of ranges.slice(0, -1)) { acc += e - s; cuts.push(acc); }
  if (!cuts.length) return '';
  const env = cuts.reduce((ex, c) => `min(${ex},abs(t-${c.toFixed(4)})/0.01)`, '1');
  const lay = stereo ? 'stereo' : 'mono';
  return `,aformat=channel_layouts=${lay},aeval=exprs='val(ch)*${env}':channel_layout=${lay}`;
}

// ---------- מסך שעוקב אחרי העכבר (פריסת "אני + מסך") ----------
// המסך ממלא 1080x1280, כלומר רואים רק חלק מרוחבו – ה"מצלמה" זזה אופקית אחרי העכבר עם אזור מת ותנועה רכה.
// מחזיר ביטוי x(t) ל-overlay (על ציר הזמן של הרילס אחרי החיתוכים).
function panExpr({ samples, ranges, SW, VW = 1080 }) {
  const max = Math.max(0, SW - VW);
  const center = (max / 2).toFixed(1);
  if (!max) return '0';
  if (!samples || samples.length < 5) return `-${center}`;
  // זמן ברילס -> זמן במקור
  const map = [];
  let acc = 0;
  for (const [s, e] of ranges) { map.push({ o: acc, s, e }); acc += e - s; }
  const total = acc;
  const srcT = (t) => { for (const m of map) if (t <= m.o + (m.e - m.s)) return m.s + Math.max(0, t - m.o); return ranges[ranges.length - 1][1]; };
  let si = 0;
  const cursorAt = (st) => { // ממוצע סביב הזמן (מחליק רעידות)
    while (si > 0 && samples[si].t > st - 0.3) si--;
    while (si < samples.length - 1 && samples[si].t < st - 0.3) si++;
    let sum = 0, n = 0;
    for (let k = si; k < samples.length && samples[k].t <= st + 0.3; k++) { sum += samples[k].x; n++; }
    return n ? sum / n : null;
  };
  const STEP = 0.1;
  let o = max / 2, sm = o, lastX = 0.5;
  const pts = [];
  for (let t = 0; t <= total + STEP; t += STEP) {
    const x = cursorAt(srcT(t));
    if (x != null) lastX = x;
    const cx = lastX * SW;
    if (cx < o + VW * 0.28) o = cx - VW * 0.28;      // אזור מת: זזים רק כשהעכבר מתקרב לקצה
    if (cx > o + VW * 0.72) o = cx - VW * 0.72;
    o = Math.min(max, Math.max(0, o));
    sm += (o - sm) * 0.12;                             // תנועה רכה
    pts.push([+t.toFixed(2), sm]);
  }
  // דילול: נקודה כל 0.5 שנ׳, ומשמיטים נקודות שעל אותו קו
  const kf = pts.filter((_, i) => i % 5 === 0);
  const keep = [kf[0]];
  for (let i = 1; i < kf.length - 1; i++) {
    const a = keep[keep.length - 1], b = kf[i], c = kf[i + 1];
    const lin = a[1] + (c[1] - a[1]) * (b[0] - a[0]) / (c[0] - a[0]);
    if (Math.abs(lin - b[1]) > 1.5) keep.push(b);
  }
  if (kf.length > 1) keep.push(kf[kf.length - 1]);
  if (keep.length === 1) return `-${keep[0][1].toFixed(1)}`;
  const terms = [];
  for (let i = 0; i < keep.length - 1; i++) {
    const [t0, v0] = keep[i], [t1, v1] = keep[i + 1];
    const k = (v1 - v0) / (t1 - t0);
    terms.push(`gte(t,${t0})*lt(t,${t1})*(${v0.toFixed(1)}+(t-${t0})*${k.toFixed(2)})`);
  }
  const [tl, vl] = keep[keep.length - 1];
  terms.push(`gte(t,${tl})*${vl.toFixed(1)}`);
  return `-(${terms.join('+')})`;
}

// ---------- רינדור ----------
// layout: 'cam' (רק מצלמה), 'split' (מסך למעלה – שני שליש, מצלמה למטה – שליש), 'screen' (רק מסך / סרטון מהטלפון)
// cursor: נתיב ל-cursor.json (אם יש) – המסך בפריסת split עוקב אחרי העכבר
// preview: טיוטה מהירה – 540x960, קידוד מהיר (האודיו מעובד כרגיל כדי שהטיוטה תישמע כמו הסופי)
async function renderReel({ screen, camera, ranges, captions, title, layout, out, onProgress, punch = true, bar = true, style = {}, cursor = null, preview = false }) {
  if (!camera || !fs.existsSync(camera)) layout = 'screen';
  const total = ranges.reduce((a, [s, e]) => a + e - s, 0);
  const expr = ranges.map(([s, e]) => `between(t,${s.toFixed(3)},${e.toFixed(3)})`).join('+');
  const sel = `fps=30,select='${expr}',setpts=N/30/TB`;

  const tmp = path.join(os.tmpdir(), `cr-reel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(tmp, { recursive: true });
  const ass = path.join(tmp, 'subs.ass');
  fs.writeFileSync(ass, buildAss({ captions, title, duration: total, layout, style }));

  const segs = punch ? punchIntervals(ranges, captions) : [];
  const g = [];
  if (layout === 'cam') {
    withPunch(g, `[1:v]${sel},scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1`, segs, 1080, 1920, 'base');
  } else if (layout === 'split') {
    const p = await ff.probe(screen);
    const SW = Math.max(1080, Math.round((SPLIT_SCREEN_H * (p.w && p.h ? p.w / p.h : 16 / 9)) / 2) * 2);
    let samples = null;
    try { if (cursor && fs.existsSync(cursor)) samples = JSON.parse(fs.readFileSync(cursor, 'utf8')).samples; } catch (_) {}
    const px = panExpr({ samples, ranges, SW });
    fs.writeFileSync(path.join(tmp, 'pan.txt'), px);
    g.push(`[0:v]${sel},scale=${SW}:${SPLIT_SCREEN_H}:flags=lanczos,setsar=1[scr]`);
    withPunch(g, `[1:v]${sel},scale=1080:${SPLIT_CAM_H}:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:${SPLIT_CAM_H},setsar=1`, segs, 1080, SPLIT_CAM_H, 'bot');
    g.push(`color=c=black:s=1080x1920:r=30[bg]`);
    g.push(`[bg][scr]overlay=x='${px}':y=0:eval=frame:shortest=1[b1]`);
    g.push(`[b1][bot]overlay=0:${SPLIT_SCREEN_H}:shortest=1[base]`);
  } else {
    g.push(`[0:v]${sel},split[a][b]`);
    g.push(`[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=30:5,eq=brightness=-0.12,setsar=1[bg]`);
    g.push(`[b]scale=1080:-2:flags=lanczos,setsar=1[fg]`);
    withPunch(g, `[bg][fg]overlay=0:(H-h)/2`, segs, 1080, 1920, 'base');
  }
  if (bar) {
    g.push(barFill(total));
    g.push(`[base]${barTrack}[bt]`);
    g.push(`[bt][barsrc]${barOverlay(total)}[base2]`);
  }
  g.push(`[${bar ? 'base2' : 'base'}]ass=filename='${ff.fp(ass)}':fontsdir='${ff.fp(FONTS)}'${preview ? ',scale=540:960' : ''},format=yuv420p[v]`);
  const fx = await audio.chain(screen, expr, { I: -14, TP: -1.5, LRA: 7 });
  // סאונד המחשב (אם הוקלט בהקלטת המסך) – מתערבב אחרי ניקוי הקול, עם אותם מעברים רכים בחיתוכים
  const sys = audio.sysFile(screen);
  const sysIdx = layout !== 'screen' ? 2 : 1;
  const mix = sys ? await audio.sysMix(sys, expr, -14, sysIdx, 'vo', 'a', cutFades(ranges, true)) : null;
  g.push(`[0:a]aselect='${expr}',asetpts=N/SR/TB${cutFades(ranges)},${fx},afade=t=in:d=0.05,pan=stereo|c0=c0|c1=c0[${mix ? 'vo' : 'a'}]`);
  if (mix) g.push(...mix);
  const script = path.join(tmp, 'graph.txt');
  fs.writeFileSync(script, g.join(';\n'));

  try {
    if (preview) {
      await ff.run(['-y', '-i', screen, ...(layout !== 'screen' ? ['-i', camera] : []), ...(mix ? ['-i', sys] : []),
        '-filter_complex_script', script, '-map', '[v]', '-map', '[a]',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '27', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out], { total, onProgress });
      return out;
    }
    await ff.encodeWithFallback((enc) => [
      '-i', screen, ...(layout !== 'screen' ? ['-i', camera] : []), ...(mix ? ['-i', sys] : []),
      '-filter_complex_script', script, '-map', '[v]', '-map', '[a]',
      ...enc, '-r', '30', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out,
    ], { total, onProgress });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return out;
}

module.exports = { punchIntervals, makeMapper, clipRanges, subtractRanges, fillerCuts, buildCaptions, buildAss, renderReel };
