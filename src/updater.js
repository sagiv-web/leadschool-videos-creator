// עדכון אוטומטי לגרסת התלמידים (מותקנת מקובץ zip): בודק את המאגר הציבורי, מוריד, מחליף ונפתח מחדש.
// לא פעיל בגרסת המפתח (שרצה דרך launch.sh ומתעדכנת מ-git).
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const REPO = 'sagiv-web/leadschool-videos-creator-download';

const assetName = () => (process.platform === 'darwin'
  ? `LeadschoolVideosCreator-mac-${process.arch}.zip`
  : `LeadschoolVideosCreator-win-${process.arch}.zip`);

const newer = (a, b) => {
  const pa = a.replace(/^v/, '').split('.').map(Number), pb = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) > (pb[i] || 0)) return true; if ((pa[i] || 0) < (pb[i] || 0)) return false; }
  return false;
};

// היכן התוכנה מותקנת (ושאפשר לכתוב שם)
function installTarget() {
  if (process.platform === 'darwin') {
    const appPath = path.resolve(process.execPath, '..', '..', '..'); // .../X.app/Contents/MacOS/X
    return appPath.endsWith('.app') ? appPath : null;
  }
  if (process.platform === 'win32') return path.dirname(process.execPath);
  return null;
}

const enabled = () => app.isPackaged && !!installTarget() && process.platform !== 'linux';

async function check() {
  if (!enabled()) return null;
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'User-Agent': 'LeadschoolVideosCreator', Accept: 'application/vnd.github+json' } });
  if (!res.ok) return null;
  const rel = await res.json();
  if (!rel.tag_name || !newer(rel.tag_name, app.getVersion())) return null;
  const asset = (rel.assets || []).find((a) => a.name === assetName());
  return asset ? { version: rel.tag_name.replace(/^v/, ''), url: asset.browser_download_url, size: asset.size } : null;
}

async function download(url, dest, onProgress) {
  const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'LeadschoolVideosCreator' } });
  if (!res.ok || !res.body) throw new Error(`הורדת העדכון נכשלה (${res.status})`);
  const total = +res.headers.get('content-length') || 0;
  const out = fs.createWriteStream(dest);
  let got = 0;
  for await (const chunk of res.body) {
    got += chunk.length;
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    if (total) onProgress?.(got / total);
  }
  await new Promise((r) => out.end(r));
}

const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { maxBuffer: 1 << 24 }, (e) => (e ? reject(e) : resolve())));

// מוריד ומחליף. התוכנה נסגרת, סקריפט קטן מחליף את הקבצים ופותח אותה מחדש.
async function apply(info, onProgress) {
  const target = installTarget();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lvc-update-'));
  const zip = path.join(tmp, 'update.zip');
  await download(info.url, zip, onProgress);
  const extracted = path.join(tmp, 'new');
  fs.mkdirSync(extracted);
  if (process.platform === 'darwin') {
    await run('/usr/bin/ditto', ['-xk', zip, extracted]);
    const newApp = fs.readdirSync(extracted).map((n) => path.join(extracted, n)).find((p) => p.endsWith('.app'));
    if (!newApp) throw new Error('קובץ העדכון לא תקין');
    const script = path.join(tmp, 'apply.sh');
    fs.writeFileSync(script, [
      '#!/bin/bash',
      `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.5; done`,
      `rm -rf "${target}.old"; mv "${target}" "${target}.old" && mv "${newApp}" "${target}" && rm -rf "${target}.old"`,
      `xattr -cr "${target}" 2>/dev/null`,
      `open "${target}"`,
    ].join('\n'));
    spawn('/bin/bash', [script], { detached: true, stdio: 'ignore' }).unref();
  } else {
    await run('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${extracted}' -Force`]);
    // אם בתוך ה-zip יש תיקייה אחת – זו התוכנה
    const items = fs.readdirSync(extracted);
    const src = items.length === 1 && fs.statSync(path.join(extracted, items[0])).isDirectory() ? path.join(extracted, items[0]) : extracted;
    const exe = path.join(target, path.basename(process.execPath));
    const script = path.join(tmp, 'apply.ps1');
    // BOM: כדי ש-PowerShell יקרא נכון נתיבים עם עברית
    fs.writeFileSync(script, '\ufeff' + [
      `while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 500 }`,
      `robocopy "${src}" "${target}" /MIR /NFL /NDL /NJH /NJS /NP | Out-Null`,
      `Start-Process -FilePath "${exe}"`,
    ].join('\r\n'), 'utf8');
    spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script], { detached: true, stdio: 'ignore' }).unref();
  }
  setTimeout(() => app.quit(), 300);
}

module.exports = { enabled, check, apply };
