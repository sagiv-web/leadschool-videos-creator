// כל העבודה עם ffmpeg: המרה, גלי קול, זיהוי שקטים וייצוא סופי
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let FFMPEG = 'ffmpeg';
try {
  const p = require('ffmpeg-static');
  if (p) FFMPEG = p.replace('app.asar', 'app.asar.unpacked');
} catch (_) { /* fallback to system ffmpeg */ }

// נתיב בתוך פילטר של ffmpeg: ב-Windows "C:\\..." – לוכסנים קדימה ונקודתיים מוגנים (C\:/Users/...)
function fp(p) {
  return String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function parseTime(str) {
  const m = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(str);
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : null;
}

// מריץ ffmpeg ומדווח התקדמות (0..1) לפי time= מתוך משך צפוי
function run(args, { total, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG, ['-hide_banner', '-y', ...args]);
    let err = '';
    proc.stderr.on('data', (d) => {
      const s = d.toString();
      err += s;
      if (err.length > 200000) err = err.slice(-100000);
      if (total && onProgress) {
        const m = /time=(\S+)/g;
        let last, x;
        while ((x = m.exec(s))) last = x[1];
        if (last) {
          const t = parseTime(last);
          if (t != null) onProgress(Math.min(1, t / total));
        }
      }
    });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(err.slice(-2000)))));
  });
}

async function duration(file) {
  // ffmpeg -i בלי פלט תמיד "נכשל", אבל מדפיס Duration
  const out = await run(['-i', file, '-f', 'null', '-t', '0', '-']).catch((e) => e.message);
  const m = /Duration:\s*(\d+:\d+:\d+(?:\.\d+)?)/.exec(out);
  return m ? parseTime(m[1]) : 0;
}

async function dimensions(file) {
  const out = await run(['-i', file, '-f', 'null', '-t', '0', '-']).catch((e) => e.message);
  const m = /Stream #.*Video:.*?(\d{2,5})x(\d{2,5})/.exec(out);
  return m ? { w: +m[1], h: +m[2] } : null;
}

async function hasAudio(file) {
  const out = await run(['-i', file, '-f', 'null', '-t', '0', '-']).catch((e) => e.message);
  return /Stream #.*Audio:/.test(out);
}

// מקודד וידאו: על מק משתמשים בהאצת חומרה, ואם לא זמינה – libx264
// איכות ייצוא: max = כמעט ללא איבוד, high = מומלץ, small = קובץ קטן להעלאה
// קצב הנתונים מחושב לפי גודל התמונה וקצב הפריימים (bits per pixel)
const QUALITY = {
  max: { bpp: 0.34, crf: 16, preset: 'medium' },
  high: { bpp: 0.17, crf: 20, preset: 'veryfast' },
  small: { bpp: 0.065, crf: 26, preset: 'veryfast' },
};
function videoEncoders({ quality = 'high', codec = 'h264', w = 1920, h = 1080, fps = 30 } = {}) {
  const q = QUALITY[quality] || QUALITY.high;
  const hevc = codec === 'hevc';
  const mbps = Math.max(4, Math.round((w * h * fps * q.bpp * (hevc ? 0.65 : 1)) / 1e6));
  const sw = hevc
    ? ['-c:v', 'libx265', '-preset', 'fast', '-crf', String(q.crf + 2), '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1']
    : ['-c:v', 'libx264', '-preset', q.preset, '-crf', String(q.crf), '-pix_fmt', 'yuv420p'];
  if (process.platform === 'win32') {
    // Windows: מנסים את כרטיס המסך (NVIDIA → Intel → AMD) ואז קידוד רגיל
    const b = ['-b:v', `${mbps}M`, '-maxrate', `${Math.round(mbps * 1.5)}M`, '-bufsize', `${mbps * 2}M`, '-pix_fmt', 'yuv420p'];
    const c = hevc ? 'hevc' : 'h264';
    return [
      ['-c:v', `${c}_nvenc`, '-preset', 'p5', ...b, ...(hevc ? ['-tag:v', 'hvc1'] : [])],
      ['-c:v', `${c}_qsv`, ...b, ...(hevc ? ['-tag:v', 'hvc1'] : [])],
      ['-c:v', `${c}_amf`, ...b, ...(hevc ? ['-tag:v', 'hvc1'] : [])],
      sw,
    ];
  }
  if (process.platform === 'darwin') {
    const hw = hevc
      ? ['-c:v', 'hevc_videotoolbox', '-b:v', `${mbps}M`, '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1']
      : ['-c:v', 'h264_videotoolbox', '-b:v', `${mbps}M`, '-maxrate', `${Math.round(mbps * 1.5)}M`, '-bufsize', `${mbps * 2}M`, '-pix_fmt', 'yuv420p', '-profile:v', 'high'];
    return [hw, sw];
  }
  return [sw];
}

// מידע על קובץ וידאו: קידוד, רזולוציה, קצב פריימים, HDR, גודל
async function probe(file) {
  const out = await run(['-i', file, '-f', 'null', '-t', '0', '-']).catch((e) => e.message);
  const v = /Stream #[^\n]*Video: ([a-z0-9]+)[^\n]*?(\d{2,5})x(\d{2,5})[^\n]*/.exec(out);
  const fpsM = v && /([\d.]+) fps/.exec(v[0]);
  const br = /bitrate: (\d+) kb\/s/.exec(out);
  let size = 0;
  try { size = fs.statSync(file).size; } catch (_) {}
  return {
    codec: v ? v[1] : '', w: v ? +v[2] : 0, h: v ? +v[3] : 0,
    fps: fpsM ? Math.round(parseFloat(fpsM[1])) : 0,
    hdr: /bt2020|arib-std-b67|smpte2084/.test(v ? v[0] : ''),
    kbps: br ? +br[1] : 0, size,
    duration: (() => { const m = /Duration:\s*(\d+:\d+:\d+(?:\.\d+)?)/.exec(out); return m ? parseTime(m[1]) : 0; })(),
  };
}
// קצב פריימים "נקי" לעריכה: 60 אם המקור 50+, אחרת 30
const editFps = (p) => (p && p.fps >= 50 ? 60 : 30);

// שמירה באיכות המקור להקלטת מצלמה: אם הווידאו כבר H.264 – רק אורזים מחדש (בלי דחיסה נוספת), אחרת דחיסה באיכות מקסימלית
async function keepOriginal(input, output, { onProgress, total } = {}) {
  const p = await probe(input);
  const audio = await hasAudio(input);
  const a = audio ? ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000'] : ['-an'];
  if (p.codec === 'h264' || p.codec === 'hevc') {
    try {
      return await run(['-fflags', '+genpts', '-i', input, '-map', '0:v:0', ...(audio ? ['-map', '0:a:0'] : []), '-c:v', 'copy', ...(p.codec === 'hevc' ? ['-tag:v', 'hvc1'] : []), ...a, '-movflags', '+faststart', output], { total, onProgress });
    } catch (_) { /* אריזה מחדש נכשלה – ממשיכים לדחיסה */ }
  }
  return encodeWithFallback((enc) => ['-fflags', '+genpts', '-i', input, ...enc, ...a, '-movflags', '+faststart', output],
    { total, onProgress }, { quality: 'max', w: p.w || 1920, h: p.h || 1080, fps: p.fps || 30 });
}

async function encodeWithFallback(build, opts, encOpts) {
  const encs = videoEncoders(encOpts);
  let lastErr;
  for (const enc of encs) {
    try { return await run(build(enc), opts); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// המרת ה-webm הגולמי ל-mp4 תקין: 30fps קבוע, עד 1080p, AAC
async function convert(input, output, { onProgress, total } = {}) {
  const audio = await hasAudio(input);
  return encodeWithFallback((enc) => [
    '-fflags', '+genpts', '-i', input,
    // שומרים רזולוציה מקורית (עד 3456 – מסך Retina), כדי שזום לעכבר יישאר חד. הייצוא הסופי יורד ל-1080p
    '-vf', "fps=30,scale='min(3456,iw)':-2:flags=lanczos",
    ...enc,
    ...(audio ? ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'] : ['-an']),
    '-movflags', '+faststart', output,
  ], { total, onProgress });
}

// גל קול מוקטן לציור בציר הזמן
function peaks(file, buckets = 4000) {
  return new Promise((resolve) => {
    const proc = spawn(FFMPEG, ['-hide_banner', '-i', file, '-vn', '-ac', '1', '-ar', '4000', '-f', 's16le', 'pipe:1']);
    const chunks = [];
    proc.stdout.on('data', (d) => chunks.push(d));
    proc.stderr.on('data', () => {});
    proc.on('error', () => resolve([]));
    proc.on('close', () => {
      const buf = Buffer.concat(chunks);
      const n = Math.floor(buf.length / 2);
      if (!n) return resolve([]);
      const per = Math.max(1, Math.floor(n / buckets));
      const out = [];
      let max = 1;
      for (let i = 0; i < n; i += per) {
        let m = 0;
        const end = Math.min(n, i + per);
        for (let j = i; j < end; j++) {
          const v = Math.abs(buf.readInt16LE(j * 2));
          if (v > m) m = v;
        }
        out.push(m);
        if (m > max) max = m;
      }
      resolve(out.map((v) => v / max));
    });
  });
}

// זיהוי קטעי שקט: מחזיר [[start,end],...]
// זיהוי שקטים בחלון זמן בלבד (מהיר בשיעור ארוך). מחזיר זמנים מקוריים
async function silencesWindow(file, a, b, opts = {}) {
  const pre = opts.pre ? opts.pre + ',' : '';
  const out = await run(['-ss', String(a), '-t', String(b - a), '-i', file, '-vn', '-af', `${pre}silencedetect=noise=${opts.noiseDb ?? -40}dB:d=${opts.minDur ?? 0.35}`, '-f', 'null', '-']);
  const res = [];
  let start = null;
  for (const line of out.split('\n')) {
    let m = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (m) { start = Math.max(0, parseFloat(m[1])); continue; }
    m = /silence_end:\s*([\d.]+)/.exec(line);
    if (m && start != null) { res.push([start + a, parseFloat(m[1]) + a]); start = null; }
  }
  if (start != null) res.push([start + a, b]);
  return res;
}

// pre: פילטר שרץ לפני הזיהוי (ניקוי רעשים) – כך גם בחדר רועש השקטים מזוהים נכון
async function silences(file, { noiseDb = -35, minDur = 0.7, pre = '' } = {}) {
  const out = await run(['-i', file, '-vn', '-af', `${pre ? pre + ',' : ''}silencedetect=noise=${noiseDb}dB:d=${minDur}`, '-f', 'null', '-']);
  const res = [];
  let start = null;
  for (const line of out.split('\n')) {
    let m = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (m) { start = Math.max(0, parseFloat(m[1])); continue; }
    m = /silence_end:\s*([\d.]+)/.exec(line);
    if (m && start != null) { res.push([start, parseFloat(m[1])]); start = null; }
  }
  if (start != null) res.push([start, await duration(file)]);
  return res;
}

// ייצוא סופי: שומר רק את הקטעים שנבחרו, במעבר אחד
// zoom: { segs, w, h } – זומים לעכבר (אופציונלי)
// fps: קצב הפלט (30/60) · quality: max/high/small · codec: h264/hevc · maxWidth: 1920 או 3840 (4K)
async function exportCut(input, segments, output, { enhance = true, onProgress, zoom = null, fps = 30, quality = 'high', codec = 'h264', maxWidth = 1920 } = {}) {
  const audio = await hasAudio(input);
  const src = await probe(input);
  const expr = segments.map(([s, e]) => `between(t,${s.toFixed(3)},${e.toFixed(3)})`).join('+');
  const total = segments.reduce((a, [s, e]) => a + (e - s), 0);
  const zparts = zoom?.segs?.length ? require('./zoom').graph(zoom.segs, zoom.w, zoom.h, 'v0', 'vz', zoom.z) : [];
  // הפלט הסופי תמיד עד 1920 רוחב (הזום כבר מייצר בגודל הזה, ישירות מהמקור החד)
  let graph = (zparts.length ? `[0:v]fps=${fps}[v0];${zparts.join(';')};[vz]` : `[0:v]fps=${fps},`) +
    `select='${expr}',setpts=N/${fps}/TB,scale='min(${maxWidth},iw)':-2:flags=lanczos,format=yuv420p[v]`;
  let extraIn = [];
  const ow = Math.min(maxWidth, zparts.length ? zoom.w : src.w || 1920);
  const oh = Math.round(ow * ((src.h || 1080) / (src.w || 1920)));
  if (audio) {
    // שיפור קול: אותה שרשרת כמו ברילסים, מנורמל ל-16- LUFS (סטנדרט לקורסים/יוטיוב)
    const fx = enhance ? ',' + (await require('./audio').chain(input, expr, { I: -16, TP: -1.5, LRA: 11 })) : ',aresample=48000';
    // סאונד המחשב (אם הוקלט) – מתערבב אחרי ניקוי הקול
    const A = require('./audio');
    const sys = A.sysFile(input);
    const mix = sys ? await A.sysMix(sys, expr, -16, 1, 'vo', 'a') : null;
    if (mix) { extraIn = ['-i', sys]; graph += `;[0:a]aselect='${expr}',asetpts=N/SR/TB${fx}[vo];${mix.join(';')}`; }
    else graph += `;[0:a]aselect='${expr}',asetpts=N/SR/TB${fx}[a]`;
  }
  const script = path.join(os.tmpdir(), `cr-filter-${Date.now()}.txt`);
  fs.writeFileSync(script, graph);
  try {
    return await encodeWithFallback((enc) => [
      '-i', input, ...extraIn, '-filter_complex_script', script,
      '-map', '[v]', ...(audio ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '192k'] : []),
      ...enc, '-r', String(fps), '-movflags', '+faststart', output,
    ], { total, onProgress }, { quality, codec, w: ow, h: oh, fps });
  } finally {
    fs.rmSync(script, { force: true });
  }
}

module.exports = { fp, FFMPEG, run, duration, dimensions, probe, editFps, keepOriginal, hasAudio, convert, peaks, silences, silencesWindow, exportCut, encodeWithFallback };
