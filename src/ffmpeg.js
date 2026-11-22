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
function videoEncoders() {
  const sw = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'];
  if (process.platform === 'darwin') {
    return [['-c:v', 'h264_videotoolbox', '-b:v', '10M', '-pix_fmt', 'yuv420p'], sw];
  }
  return [sw];
}

async function encodeWithFallback(build, opts) {
  const encs = videoEncoders();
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
async function exportCut(input, segments, output, { enhance = true, onProgress, zoom = null } = {}) {
  const audio = await hasAudio(input);
  const expr = segments.map(([s, e]) => `between(t,${s.toFixed(3)},${e.toFixed(3)})`).join('+');
  const total = segments.reduce((a, [s, e]) => a + (e - s), 0);
  const zparts = zoom?.segs?.length ? require('./zoom').graph(zoom.segs, zoom.w, zoom.h, 'v0', 'vz', zoom.z) : [];
  // הפלט הסופי תמיד עד 1920 רוחב (הזום כבר מייצר בגודל הזה, ישירות מהמקור החד)
  let graph = (zparts.length ? `[0:v]fps=30[v0];${zparts.join(';')};[vz]` : '[0:v]fps=30,') +
    `select='${expr}',setpts=N/30/TB,scale='min(1920,iw)':-2:flags=lanczos,format=yuv420p[v]`;
  if (audio) {
    // שיפור קול: אותה שרשרת כמו ברילסים, מנורמל ל-16- LUFS (סטנדרט לקורסים/יוטיוב)
    const fx = enhance ? ',' + (await require('./audio').chain(input, expr, { I: -16, TP: -1.5, LRA: 11 })) : ',aresample=48000';
    graph += `;[0:a]aselect='${expr}',asetpts=N/SR/TB${fx}[a]`;
  }
  const script = path.join(os.tmpdir(), `cr-filter-${Date.now()}.txt`);
  fs.writeFileSync(script, graph);
  try {
    return await encodeWithFallback((enc) => [
      '-i', input, '-filter_complex_script', script,
      '-map', '[v]', ...(audio ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '192k'] : []),
      ...enc, '-movflags', '+faststart', output,
    ], { total, onProgress });
  } finally {
    fs.rmSync(script, { force: true });
  }
}

module.exports = { FFMPEG, run, duration, dimensions, hasAudio, convert, peaks, silences, silencesWindow, exportCut, encodeWithFallback };
