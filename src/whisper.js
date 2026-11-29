// תמלול עברית מקומי וחינמי עם whisper.cpp (רץ על השבב של המק, בלי אינטרנט ובלי תשלום)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const ff = require('./ffmpeg');

// מודל עברית של ivrit-ai (כמו בסקיל), ואם לא זמין – המודל הרשמי הרב-לשוני
const MODELS = [
  { name: 'ivrit-ai large-v3-turbo', url: 'https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-ggml/resolve/main/ggml-model.bin' },
  { name: 'whisper large-v3-turbo', url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin' },
];
const modelDir = () => path.join(app.getPath('userData'), 'models');
const modelPath = () => {
  const p = path.join(modelDir(), 'ggml-he.bin');
  if (!fs.existsSync(p)) {
    // מודל שירד בגרסה עם שם קודם – מעבירים אותו במקום להוריד שוב
    for (const oldName of ['Leadschool Videos Creator', 'Course Recorder']) {
      const old = path.join(app.getPath('appData'), oldName, 'models', 'ggml-he.bin');
      if (fs.existsSync(old)) {
        try { fs.mkdirSync(modelDir(), { recursive: true }); fs.renameSync(old, p); } catch (_) { return old; }
        break;
      }
    }
  }
  return p;
};

const EXE = process.platform === 'win32' ? '.exe' : '';
function findBinary() {
  const cands = [
    // גרסת התלמידים: כלי התמלול ארוז בתוך התוכנה
    process.resourcesPath && path.join(process.resourcesPath, 'whisper', 'whisper-cli' + EXE),
    path.join(__dirname, '..', 'vendor', 'whisper', 'whisper-cli' + EXE),
    // התקנה דרך Homebrew (מק)
    '/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli',
    '/opt/homebrew/bin/whisper-cpp', '/usr/local/bin/whisper-cpp',
  ].filter(Boolean);
  for (const p of cands) if (fs.existsSync(p)) return p;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const n of ['whisper-cli', 'whisper-cpp']) {
      const p = path.join(dir, n + EXE);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function status() {
  return { binary: !!findBinary(), model: fs.existsSync(modelPath()) };
}

// הורדת המודל (פעם אחת, ~1.6GB) עם התקדמות
async function ensureModel(onProgress) {
  if (fs.existsSync(modelPath())) return modelPath();
  fs.mkdirSync(modelDir(), { recursive: true });
  let lastErr;
  for (const m of MODELS) {
    const tmp = modelPath() + '.part';
    try {
      const res = await fetch(m.url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`${m.name}: HTTP ${res.status}`);
      const total = +res.headers.get('content-length') || 0;
      const out = fs.createWriteStream(tmp);
      let got = 0;
      for await (const chunk of res.body) {
        got += chunk.length;
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        if (total) onProgress?.(got / total);
      }
      await new Promise((r) => out.end(r));
      if (got < 50e6) throw new Error(`${m.name}: הקובץ קטן מדי`);
      fs.renameSync(tmp, modelPath());
      return modelPath();
    } catch (e) {
      lastErr = e;
      fs.rmSync(tmp, { force: true });
    }
  }
  throw new Error('הורדת מודל התמלול נכשלה: ' + (lastErr?.message || ''));
}

// מתמלל טווח זמן מהסרטון ומחזיר מילים עם זמנים (בזמן המקורי של הסרטון)
async function transcribe(video, { start = 0, end = null, onProgress } = {}) {
  const bin = findBinary();
  if (!bin) throw new Error('כלי התמלול לא מותקן. הרץ שוב את "התקנה.command" (הוא מתקין את whisper-cpp).');
  const model = await ensureModel((p) => onProgress?.({ stage: 'download', p }));

  // ב-Windows כלי התמלול לא פותח נתיבים עם עברית (למשל C:\\Users\\דנה) – לכן מריצים מתוך תיקיית המודל
  // ומעבירים לו רק שמות קבצים קצרים באנגלית
  const win = process.platform === 'win32';
  const work = win ? path.dirname(model) : os.tmpdir();
  const name = `cr-wh-${Date.now()}`;
  const base = path.join(work, name);
  const wav = base + '.wav';
  const args = ['-ss', String(start), ...(end ? ['-t', String(end - start)] : []), '-i', video, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav];
  await ff.run(args);
  try {
    await new Promise((resolve, reject) => {
      const rel = (p) => (win ? path.basename(p) : p);
      const p = spawn(bin, ['-m', rel(model), '-f', rel(wav), '-l', 'he', '-oj', '-of', win ? name : base, '-ml', '1', '-sow', '-pp', '-t', String(Math.max(2, os.cpus().length - 2))], { cwd: work });
      let err = '';
      const onData = (d) => {
        const s = d.toString();
        err = (err + s).slice(-4000);
        const m = /progress\s*=\s*(\d+)%/g;
        let x, last;
        while ((x = m.exec(s))) last = +x[1];
        if (last != null) onProgress?.({ stage: 'transcribe', p: last / 100 });
      };
      p.stdout.on('data', onData);
      p.stderr.on('data', onData);
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error('התמלול נכשל: ' + err.slice(-500)))));
    });
    return parseJson(fs.readFileSync(base + '.json', 'utf8'), start);
  } finally {
    for (const f of [wav, base + '.json']) fs.rmSync(f, { force: true });
  }
}

// whisper-cli -oj -ml 1 -sow: כל פריט = מילה, offsets במילישניות
function parseJson(text, offset = 0) {
  const j = JSON.parse(text);
  const words = [];
  for (const it of j.transcription || []) {
    const w = (it.text || '').trim();
    if (!w || /^\[.*\]$/.test(w)) continue;
    const s = it.offsets.from / 1000 + offset, e = it.offsets.to / 1000 + offset;
    // טוקן שלא מתחיל ברווח – מודבק למילה הקודמת (למשל "ה" + "-1,500")
    if (words.length && !/^\s/.test(it.text) && /^[^\u0590-\u05FFa-zA-Z]/.test(w) && s - words[words.length - 1].e < 0.1) {
      words[words.length - 1].w += w; words[words.length - 1].e = e;
    } else {
      words.push({ w, s, e });
    }
  }
  return words;
}

module.exports = { status, ensureModel, transcribe, parseJson };
