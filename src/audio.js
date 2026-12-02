// שרשרת הסאונד: ניקוי רעשים ב-AI (RNNoise) + סאונד "פודקאסט" + נרמול עוצמה בשני מעברים
const fs = require('fs');
const os = require('os');
const path = require('path');
const ff = require('./ffmpeg');

const MODEL = path.join(__dirname, 'models', 'sh.rnnn').replace('app.asar', 'app.asar.unpacked');

// ניקוי רעשים נוירוני – mix=0.85 משאיר מעט מהמקור כדי שהקול יישמע טבעי
const denoise = () => (fs.existsSync(MODEL) ? `aresample=48000,arnndn=m='${ff.fp(MODEL)}':mix=0.85,` : 'afftdn=nr=12:nf=-55:tn=1,');

// עיבוד דיבור לפי סגנון הבית (בלי הנרמול – הוא מתווסף בנפרד)
const voice = () =>
  'highpass=f=75,' + denoise() +
  'agate=threshold=0.015:ratio=1.8:range=0.4:attack=5:release=180,' +
  'equalizer=f=110:t=q:w=0.9:g=3,equalizer=f=320:t=q:w=1.2:g=-3.5,equalizer=f=4200:t=q:w=1.0:g=2.5,equalizer=f=11000:t=q:w=0.8:g=1.5,' +
  'deesser=i=0.35:f=0.55,acompressor=threshold=-21dB:ratio=3.5:attack=6:release=90:makeup=4:knee=4,alimiter=limit=0.89:level=false';

// מעבר ראשון: מודד את העוצמה של הקול המעובד, כדי שהמעבר השני ינרמל ליניארית (בלי "נשימות")
async function measure(input, selectExpr, target) {
  const sel = selectExpr ? `aselect='${selectExpr}',asetpts=N/SR/TB,` : '';
  const script = path.join(os.tmpdir(), `cr-meas-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.txt`);
  fs.writeFileSync(script, `[0:a]${sel}${voice()},loudnorm=I=${target.I}:TP=${target.TP}:LRA=${target.LRA}:print_format=json[a]`);
  try {
    const err = await ff.run(['-i', input, '-filter_complex_script', script, '-map', '[a]', '-f', 'null', '-']);
    const m = err.match(/\{[^{}]*"input_i"[^{}]*\}/);
    return m ? JSON.parse(m[0]) : null;
  } catch (_) {
    return null;
  } finally {
    fs.rmSync(script, { force: true });
  }
}

// מחזיר את שרשרת הפילטרים המלאה לשימוש בגרף (אחרי aselect/asetpts)
async function chain(input, selectExpr, { I = -14, TP = -1.5, LRA = 7 } = {}) {
  const target = { I, TP, LRA };
  const m = await measure(input, selectExpr, target);
  let ln = `loudnorm=I=${I}:TP=${TP}:LRA=${LRA}`;
  if (m && isFinite(+m.input_i) && +m.input_i > -70) {
    ln += `:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  }
  return `${voice()},${ln},aresample=48000`;
}

// ניקוי רעשים מלא (בלי mix) – לזיהוי שקטים בלבד
const detectPre = () => (fs.existsSync(MODEL) ? `highpass=f=75,aresample=48000,arnndn=m='${ff.fp(MODEL)}'` : 'highpass=f=75,afftdn=nr=20:nf=-50');

// ---------- סאונד המחשב (system.m4a ליד ההקלטה) ----------
// מתערבב אחרי עיבוד הקול: בלי RNNoise/gate (שהיו מוחקים מוזיקה וסרטונים), מנורמל מעט מתחת לקול
const sysFile = (video) => { const f = path.join(path.dirname(video), 'system.m4a'); return fs.existsSync(f) ? f : null; };
async function sysMix(sys, selectExpr, voiceI, idx, inL, outL, extra = '') {
  const I = voiceI - 2;
  const script = path.join(os.tmpdir(), `cr-sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.txt`);
  fs.writeFileSync(script, `[0:a]aselect='${selectExpr}',asetpts=N/SR/TB,loudnorm=I=${I}:TP=-3:LRA=11:print_format=json[a]`);
  let m = null;
  try {
    const err = await ff.run(['-i', sys, '-filter_complex_script', script, '-map', '[a]', '-f', 'null', '-']);
    const j = err.match(/\{[^{}]*"input_i"[^{}]*\}/);
    m = j ? JSON.parse(j[0]) : null;
  } catch (_) {} finally { fs.rmSync(script, { force: true }); }
  if (!m || !isFinite(+m.input_i) || +m.input_i < -60) return null; // לא נוגן שום סאונד במחשב – לא מערבבים
  const ln = `loudnorm=I=${I}:TP=-3:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  return [
    `[${idx}:a]aselect='${selectExpr}',asetpts=N/SR/TB${extra},aresample=48000,${ln},aresample=48000,aformat=channel_layouts=stereo[sys${outL}]`,
    `[${inL}]aformat=channel_layouts=stereo[vo${outL}]`,
    `[vo${outL}][sys${outL}]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89:level=false[${outL}]`,
  ];
}

module.exports = { chain, detectPre, MODEL, sysFile, sysMix };
