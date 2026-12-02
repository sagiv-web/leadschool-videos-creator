const $ = (id) => document.getElementById(id);
const video = $('video');
const canvas = $('tl');
const wrap = $('tlWrap');
const ctx = canvas.getContext('2d');

const EPS = 0.02;
let D = 0;            // משך מקורי
let peaks = [];
let segs = [];        // [{s, e, keep}]
let undoStack = [], redoStack = [];
let sel = null;       // {a, b} טווח מסומן
let zoom = 1;
let lastOut = null, lastInfo = null;
// תיאור קובץ: "1920×1080 · 30fps · H.264 · 412MB"
const fmtSize = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2) + 'GB' : Math.round(b / 1e6) + 'MB');
const describe = (p) => p && p.w ? `${p.w}×${p.h} · ${p.fps}fps · ${(p.codec || '').toUpperCase().replace('H264', 'H.264')} · ${fmtSize(p.size)}` : '';
let saveTimer = null;
let zooms = [];       // זומים לעכבר שזוהו [{a,b,cx,cy}]

// ---------- מודל הקטעים ----------
const snapshot = () => JSON.stringify(segs);
function commit(fn) {
  undoStack.push(snapshot());
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
  fn();
  changed();
}
function changed() {
  segs = segs.filter((g) => g.e - g.s > 0.005);
  updateStats();
  draw();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.editorSave({ segs, settings: uiSettings() }), 400);
}
function splitAt(t) {
  const i = segs.findIndex((g) => t > g.s + EPS && t < g.e - EPS);
  if (i < 0) return;
  const g = segs[i];
  segs.splice(i, 1, { s: g.s, e: t, keep: g.keep }, { s: t, e: g.e, keep: g.keep });
}
function markRange(a, b, keep) {
  a = Math.max(0, a); b = Math.min(D, b);
  if (b - a < EPS) return;
  splitAt(a); splitAt(b);
  for (const g of segs) if (g.s >= a - EPS && g.e <= b + EPS) g.keep = keep;
}
const segAt = (t) => segs.find((g) => t >= g.s && t < g.e) || segs[segs.length - 1];
function kept() {
  const out = [];
  for (const g of segs) {
    if (!g.keep) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[1] - g.s) < EPS) last[1] = g.e; else out.push([g.s, g.e]);
  }
  return out;
}
// מאחד קטעים סמוכים עם אותו מצב (אחרי ניקוי אוטומטי)
function mergeSame() {
  const out = [];
  for (const g of segs) {
    const last = out[out.length - 1];
    if (last && last.keep === g.keep) last.e = g.e; else out.push({ ...g });
  }
  segs = out;
}

// ---------- פעולות ----------
const actions = {
  split: () => commit(() => splitAt(video.currentTime)),
  del: () => {
    if (sel && sel.b - sel.a > 0.05) {
      const { a, b } = sel;
      const allRemoved = segs.filter((g) => g.e > a && g.s < b).every((g) => !g.keep);
      commit(() => markRange(a, b, allRemoved));
      sel = null;
    } else {
      const g = segAt(video.currentTime);
      if (g) commit(() => { g.keep = !g.keep; });
    }
  },
  trimStart: () => commit(() => markRange(0, video.currentTime, false)),
  trimEnd: () => commit(() => markRange(video.currentTime, D, false)),
  undo: () => { if (!undoStack.length) return; redoStack.push(snapshot()); segs = JSON.parse(undoStack.pop()); changed(); },
  redo: () => { if (!redoStack.length) return; undoStack.push(snapshot()); segs = JSON.parse(redoStack.pop()); changed(); },
  reset: () => { if (confirm('לאפס את כל העריכה?')) commit(() => { segs = [{ s: 0, e: D, keep: true }]; }); },
  play: () => {
    if (video.paused) {
      const g = segAt(video.currentTime);
      if (g && !g.keep) jumpPastRemoved();
      video.play();
    } else video.pause();
  },
};
for (const k of Object.keys(actions)) if ($(k)) $(k).onclick = () => actions[k]();

video.onplay = () => ($('play').textContent = '⏸ עצור');
video.onpause = () => ($('play').textContent = '▶ נגן');

// דילוג על קטעים מחוקים בזמן ניגון – כך שהתצוגה = התוצאה הסופית
function jumpPastRemoved() {
  const t = video.currentTime;
  const next = segs.find((g) => g.keep && g.e > t + EPS);
  if (!next) { video.pause(); return; }
  if (t < next.s) video.currentTime = next.s;
}
function loop() {
  if (!video.paused) {
    const g = segAt(video.currentTime);
    if (g && !g.keep) jumpPastRemoved();
    followPlayhead();
  }
  updateTime();
  draw();
  requestAnimationFrame(loop);
}

// ---------- ניקוי שקטים ----------
async function autoSilence() {
  const btn = $('autoSilence');
  btn.disabled = true; btn.textContent = 'מנתח…';
  try {
    const list = await api.editorSilences({ noiseDb: +$('noise').value, minDur: +$('minDur').value });
    const pad = +$('pad').value;
    let removed = 0;
    commit(() => {
      for (const [s, e] of list) {
        const a = s <= 0.05 ? 0 : s + pad;
        const b = e >= D - 0.05 ? D : e - pad;
        if (b - a > 0.15) { markRange(a, b, false); removed += b - a; }
      }
      mergeSame();
    });
    btn.textContent = `✓ הוסרו ${fmt(removed, false)} (${list.length} שקטים)`;
    setTimeout(() => (btn.textContent = 'הסר שקטים'), 3500);
  } catch (e) {
    alert('שגיאה בניתוח: ' + e.message);
    btn.textContent = 'הסר שקטים';
  }
  btn.disabled = false;
}
$('autoSilence').onclick = autoSilence;

// ---------- ייצוא ----------
$('exportBtn').onclick = async () => {
  const ranges = kept();
  if (!ranges.length) { alert('כל הסרטון מסומן למחיקה 🙂'); return; }
  video.pause();
  $('exportBtn').disabled = true;
  $('done').style.display = 'none';
  $('expBar').style.display = 'block';
  $('expBar').firstElementChild.style.width = '0%';
  $('expNote').textContent = 'מייצא…';
  const t0 = Date.now();
  try {
    const res = await api.editorExport({ segments: ranges, enhance: $('enhance').checked, filename: $('outName').value, zoom: zooms.length && $('zoomOn').checked, quality: $('exQuality').value, res: $('exRes').value, codec: $('exCodec').value });
    lastOut = res.path;
    lastInfo = res.info;
    $('expNote').textContent = `✓ נשמר (${Math.round((Date.now() - t0) / 1000)} שנ׳) · ${describe(lastInfo)}`;
    $('done').style.display = 'flex';
  } catch (e) {
    $('expNote').textContent = 'שגיאה: ' + e.message.slice(-300);
  }
  $('expBar').style.display = 'none';
  $('exportBtn').disabled = false;
};
api.onEditorProgress((p) => {
  $('expBar').firstElementChild.style.width = Math.round(p * 100) + '%';
  $('expNote').textContent = `מייצא… ${Math.round(p * 100)}%`;
});
$('openOut').onclick = () => lastOut && api.openPath(lastOut);
$('revealOut').onclick = () => lastOut && api.reveal(lastOut);

// ---------- ציר זמן ----------
const H = 120, RULER = 18;
const xToT = (x) => (x / canvas.clientWidth) * D;
const tToX = (t) => (t / D) * canvas.clientWidth;

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.min(wrap.clientWidth * zoom, 30000 / dpr);
  canvas.style.width = w + 'px';
  canvas.style.height = H + 'px';
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}

function draw() {
  if (!D) return;
  const W = canvas.clientWidth;
  ctx.clearRect(0, 0, W, H);
  // סרגל זמן
  ctx.fillStyle = '#9a9aab';
  ctx.font = '10px -apple-system, sans-serif';
  const pxPerSec = W / D;
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const step = steps.find((s) => s * pxPerSec > 70) || 900;
  for (let t = 0; t <= D; t += step) {
    const x = tToX(t);
    ctx.fillRect(x, RULER - 6, 1, 6);
    ctx.fillText(fmt(t, false), x + 3, 11);
  }
  // גל קול
  const mid = RULER + (H - RULER) / 2;
  const amp = (H - RULER) / 2 - 6;
  ctx.fillStyle = '#6d6d86';
  if (peaks.length) {
    for (let x = 0; x < W; x++) {
      const i0 = Math.floor((x / W) * peaks.length);
      const i1 = Math.max(i0 + 1, Math.floor(((x + 1) / W) * peaks.length));
      let m = 0;
      for (let i = i0; i < i1 && i < peaks.length; i++) m = Math.max(m, peaks[i]);
      const h = Math.max(1, m * amp);
      ctx.fillRect(x, mid - h, 1, h * 2);
    }
  }
  // זומים לעכבר – פס כחול מתחת לסרגל
  if (zooms.length && $('zoomOn').checked) {
    ctx.fillStyle = 'rgba(80,170,255,.9)';
    for (const z of zooms) ctx.fillRect(tToX(z.a), RULER, Math.max(2, tToX(z.b) - tToX(z.a)), 4);
  }
  // קטעים מחוקים
  for (const g of segs) {
    if (g.keep) continue;
    const x = tToX(g.s), w = Math.max(1, tToX(g.e) - x);
    ctx.fillStyle = 'rgba(255,77,94,.28)';
    ctx.fillRect(x, RULER, w, H - RULER);
    ctx.fillStyle = 'rgba(255,77,94,.9)';
    ctx.fillRect(x, H - 4, w, 4);
  }
  // נקודות חיתוך
  ctx.fillStyle = 'rgba(255,255,255,.55)';
  for (let i = 1; i < segs.length; i++) ctx.fillRect(Math.round(tToX(segs[i].s)), RULER, 1, H - RULER);
  // טווח מסומן
  if (sel) {
    const x = tToX(sel.a), w = tToX(sel.b) - x;
    ctx.fillStyle = 'rgba(124,92,255,.25)';
    ctx.fillRect(x, RULER, w, H - RULER);
    ctx.strokeStyle = '#9b82ff';
    ctx.strokeRect(x + .5, RULER + .5, w - 1, H - RULER - 1);
  }
  // סמן ניגון
  const px = tToX(video.currentTime);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(px - 1, 0, 2, H);
  ctx.beginPath(); ctx.moveTo(px - 6, 0); ctx.lineTo(px + 6, 0); ctx.lineTo(px, 8); ctx.fill();
}

function followPlayhead() {
  const x = tToX(video.currentTime);
  if (x < wrap.scrollLeft + 20 || x > wrap.scrollLeft + wrap.clientWidth - 40) wrap.scrollLeft = x - 60;
}

let drag = null;
canvas.addEventListener('mousedown', (e) => {
  const t = xToT(e.offsetX);
  drag = { x0: e.offsetX, t0: t, moved: false };
  video.currentTime = Math.max(0, Math.min(D, t));
});
window.addEventListener('mousemove', (e) => {
  if (!drag) return;
  const rect = canvas.getBoundingClientRect();
  const x = Math.max(0, Math.min(canvas.clientWidth, e.clientX - rect.left));
  if (Math.abs(x - drag.x0) > 4) drag.moved = true;
  if (drag.moved) {
    const t = xToT(x);
    sel = { a: Math.min(drag.t0, t), b: Math.max(drag.t0, t) };
    video.currentTime = t;
  }
});
window.addEventListener('mouseup', () => {
  if (drag && !drag.moved) sel = null;
  drag = null;
});

function setZoom(z, anchorT = video.currentTime) {
  const before = tToX(anchorT) - wrap.scrollLeft;
  zoom = Math.max(1, Math.min(40, z));
  $('zoom').value = zoom;
  resize();
  wrap.scrollLeft = tToX(anchorT) - before;
}
$('zoom').oninput = () => setZoom(+$('zoom').value);
wrap.addEventListener('wheel', (e) => {
  if (e.ctrlKey || e.metaKey) { // פינץ' בטרקפד
    e.preventDefault();
    setZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), xToT(e.offsetX));
  }
}, { passive: false });
window.addEventListener('resize', resize);

// ---------- מקלדת ----------
window.addEventListener('keydown', (e) => {
  if ((e.target.tagName === 'INPUT' && e.target.type === 'text') || e.target.tagName === 'TEXTAREA') return;
  const k = e.key.toLowerCase();
  const mod = e.metaKey || e.ctrlKey;
  if (k === ' ') { e.preventDefault(); actions.play(); }
  else if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? actions.redo() : actions.undo(); }
  else if (k === 's' || k === 'ד') actions.split();
  else if (k === 'backspace' || k === 'delete') { e.preventDefault(); actions.del(); }
  else if (k === '[') actions.trimStart();
  else if (k === ']') actions.trimEnd();
  else if (k === 'arrowleft' || k === 'arrowright') {
    e.preventDefault();
    const d = (e.shiftKey ? 5 : 1) * (k === 'arrowright' ? 1 : -1);
    video.currentTime = Math.max(0, Math.min(D, video.currentTime + d));
    followPlayhead();
  }
  else if (k === '=' || k === '+') setZoom(zoom * 1.5);
  else if (k === '-') setZoom(zoom / 1.5);
  else if (k === 'escape') sel = null;
});

// ---------- תצוגה ----------
function fmt(t, frac = true) {
  t = Math.max(0, t || 0);
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = Math.floor(t % 60);
  const base = (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  return frac ? base + '.' + Math.floor((t % 1) * 10) : base;
}
function updateTime() { $('time').textContent = `${fmt(video.currentTime)} / ${fmt(D)}`; }
function updateStats() {
  $('origDur').textContent = fmt(D, false);
  $('finalDur').textContent = fmt(kept().reduce((a, [s, e]) => a + e - s, 0), false);
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
}
function uiSettings() { return { noise: +$('noise').value, minDur: +$('minDur').value, pad: +$('pad').value, enhance: $('enhance').checked, outName: $('outName').value, quality: $('exQuality').value, res: $('exRes').value, codec: $('exCodec').value }; }
for (const [id, unit] of [['noise', 'dB'], ['minDur', 's'], ['pad', 's']]) {
  const upd = () => ($(id + 'V').textContent = $(id).value + unit);
  $(id).addEventListener('input', upd); upd();
}

// ---------- עריכה אוטומטית + רילסים ----------
const esc = (x) => String(x || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let autoState = null;
function renderAuto(st) {
  autoState = st;
  if (!st) return;
  const icon = { pending: '○', active: '<span class="spin">◌</span>', done: '✅', skip: '⏭', error: '⚠️' };
  $('autoSteps').innerHTML = (st.steps || []).map((x) => `
    <div class="step ${x.state}"><span class="ic">${icon[x.state]}</span><span>${esc(x.label)}</span>
      ${x.state === 'active' && x.p > 0 ? `<div class="bar"><div style="width:${Math.round(x.p * 100)}%"></div></div>` : ''}
      ${x.note ? `<span class="nt">${esc(x.note)}</span>` : ''}</div>`).join('');
  $('autoOutputs').innerHTML = (st.outputs || []).map((o, i) => o.draft ? `
    <div class="out draftOut"><div class="t">📝 טיוטה: ${esc(o.title || 'רילס')}</div>
      <div class="row"><button data-draft="${i}" class="primary">👀 צפה, שנה או אשר</button>${o.json ? `<button data-edit="${i}">✏️ כתוביות</button>` : ''}<button data-reveal="${i}" class="ghost">📁</button></div></div>` : `
    <div class="out"><div class="t">${o.kind === 'reel' ? '📱' : '🎬'} ${esc(o.title || 'רילס')}</div>
      <div class="row"><button data-open="${i}">▶ פתח</button>${o.json ? `<button data-edit="${i}">✏️ כתוביות וכותרת</button>` : ''}<button data-reveal="${i}" class="ghost">📁</button></div></div>`).join('');
  const outs = st.outputs || [];
  $('autoOutputs').querySelectorAll('[data-draft]').forEach((b) => b.onclick = () => openDraft(outs[b.dataset.draft]));
  // טיוטה חדשה סיימה להיבנות – פותחים אותה מיד לצפייה ואישור
  const newest = [...outs].reverse().find((o) => o.draft);
  if (wasRunning && !st.running && newest && !(st.steps || []).some((x) => x.state === 'error')) openDraft(newest);
  if (!st.running && draftOpen) { const d = outs.find((o) => o.json === draftOpen.json); if (!d || !d.draft) closeDraft(); }
  wasRunning = !!st.running;
  $('autoOutputs').querySelectorAll('[data-open]').forEach((b) => b.onclick = () => api.openPath(outs[b.dataset.open].path));
  $('autoOutputs').querySelectorAll('[data-reveal]').forEach((b) => b.onclick = () => api.reveal(outs[b.dataset.reveal].path));
  $('autoOutputs').querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => openReelEditor(outs[b.dataset.edit].json));
  $('makeReel').disabled = !!st.running;
}
api.onAutoUpdate((st) => renderAuto({ ...autoState, ...st, outputs: mergeOutputs(autoState?.outputs, st.outputs) }));
// רילס מזוהה לפי קובץ הפרויקט שלו (json) – כך טיוטה שאושרה מתחלפת ברילס הסופי ולא נשארת ברשימה
const outKey = (o) => o.json || o.path;
const mergeOutputs = (a = [], b = []) => { const m = [...a]; for (const o of b) { const i = m.findIndex((x) => outKey(x) === outKey(o)); if (i >= 0) m[i] = o; else m.push(o); } return m; };

// ---------- טיוטת רילס: צפייה, שינויים, אישור ----------
let wasRunning = false, draftOpen = null, dTimer = null;
const fileUrl = (p) => 'file://' + (p.startsWith('/') ? '' : '/') + p.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
const DRAFT_CHIPS = ['תחתוך מ-0:00 עד 0:02', 'חיתוכים יותר מהירים', 'קצב רגוע', 'בלי זומים', 'עם זומים', 'כתוביות גדולות', 'בלי כתוביות', 'הדגשה בכחול', 'בלי פס התקדמות', 'כותרת: ', 'במקום X תכתוב Y', 'תוריד 1 שניות מהסוף'];
function openDraft(o) {
  draftOpen = o;
  $('dVideo').src = fileUrl(o.path) + '?t=' + Date.now();
  $('dText').value = '';
  $('dChips').innerHTML = DRAFT_CHIPS.map((c) => `<button data-chip="${esc(c)}">+ ${esc(c)}</button>`).join('');
  $('dChips').querySelectorAll('[data-chip]').forEach((b) => b.onclick = () => {
    const v = $('dText').value.trim();
    $('dText').value = v ? `${v.replace(/[,،]\s*$/, '')}, ${b.dataset.chip}` : b.dataset.chip;
    $('dText').focus(); showChanges();
  });
  $('draft').classList.add('show');
  showChanges();
}
function closeDraft() { $('dVideo').pause(); $('dVideo').removeAttribute('src'); $('draft').classList.remove('show'); draftOpen = null; }
async function showChanges() {
  const text = $('dText').value.trim();
  const u = text ? await api.parseChanges(text) : [];
  $('dUnderstood').classList.toggle('none', !u.length);
  $('dUnderstood').textContent = !text ? 'כתוב מה לשנות – או לחץ "מאשר" אם הטיוטה טובה.' : u.length ? '✓ הבנתי: ' + u.join(' · ') : 'לא זיהיתי שינויים מוכרים – נסה ניסוח כמו בכפתורים.';
  $('dRevise').disabled = !u.length;
}
$('dText').addEventListener('input', () => { clearTimeout(dTimer); dTimer = setTimeout(showChanges, 250); });
$('dText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !$('dRevise').disabled) $('dRevise').click(); });
$('dClose').onclick = closeDraft;
$('dVideo').addEventListener('timeupdate', () => { $('dHint').textContent = `💡 הזמנים לפי הנגן של הטיוטה (עכשיו ${fmt($('dVideo').currentTime)}). אפשר גם לתקן כתוביות ידנית ב"✏️ כתוביות".`; });
$('dRevise').onclick = async () => {
  const o = draftOpen, text = $('dText').value.trim();
  if (!o || !text) return;
  closeDraft();
  if (!(await api.reelRevise({ jsonPath: o.json, text }))) alert('תהליך אחר עדיין רץ – חכה שיסתיים');
};
$('dApprove').onclick = async () => {
  const o = draftOpen;
  if (!o) return;
  closeDraft();
  if (!(await api.reelApprove({ jsonPath: o.json }))) alert('תהליך אחר עדיין רץ – חכה שיסתיים');
};

// מודאל כללי
let modalGo = null;
function setLayoutSeg(v) { $('mLayout').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === v)); $('mLayout').dataset.v = v; }
$('mLayout').onclick = (e) => { const v = e.target.closest('button')?.dataset.v; if (v) setLayoutSeg(v); };
$('mCancel').onclick = () => $('modal').classList.remove('show');
$('mGo').onclick = async () => { const f = modalGo; $('modal').classList.remove('show'); if (f) await f(); };
function showModal({ title, go, t1 = '', t2 = '', layout = 'split', captions = null }) {
  $('mTitle').textContent = title;
  $('mGo').textContent = go;
  $('mT1').value = t1; $('mT2').value = t2;
  $('mLayoutRow').hidden = !autoState?.hasCamera;
  setLayoutSeg(autoState?.hasCamera ? layout : 'screen');
  $('mCapsRow').hidden = !captions;
  $('mFxRow').hidden = true;
  $('mTightRow').hidden = true;
  $('mCaps').innerHTML = (captions || []).map((c, i) => `<div class="cap"><span>${fmt(c.s)}</span><input type="text" data-i="${i}" value="${esc(c.text)}"></div>`).join('');
  $('modal').classList.add('show');
  $('mT1').focus();
}

$('makeReel').onclick = () => {
  const win = sel && sel.b - sel.a > 3 ? [sel.a, sel.b] : null;
  const len = win ? kept().reduce((a, [s, e]) => a + Math.max(0, Math.min(e, win[1]) - Math.max(s, win[0])), 0) : null;
  showModal({
    title: win ? `רילס מהקטע המסומן (${fmt(len, false)} אחרי חיתוך)` : 'רילס מכל הסרטון',
    go: '📱 בנה רילס', layout: manualCtx?.layout || autoState?.meta?.layout || 'split',
    t1: reelTitle[0] || '', t2: reelTitle[1] || '',
  });
  // עריכה ידנית: הרילס נבנה בדיוק לפי החיתוכים שלך (אנכי, כותרת, כתוביות, זומים) – בלי חיתוכים אוטומטיים
  $('mTightRow').hidden = false;
  $('mTight').checked = !manualCtx;
  $('mCapsOn').checked = !manualCtx?.raw; // רילס לא ערוך – בלי כתוביות כברירת מחדל
  modalGo = async () => {
    clearTimeout(saveTimer);
    await api.editorSave({ segs, settings: uiSettings() }); // הרילס מתחשב בחיתוכים שלך
    const title = [$('mT1').value.trim(), $('mT2').value.trim()];
    if (!(await api.reelCreate({ window: win, title, layout: $('mLayout').dataset.v, exact: !$('mTight').checked, captions: $('mCapsOn').checked }))) alert('תהליך אחר עדיין רץ – חכה שיסתיים');
  };
};

async function openReelEditor(jsonPath) {
  const r = await api.reelRead(jsonPath);
  showModal({ title: '✏️ כתוביות וכותרת', go: '🔄 בנה מחדש', t1: r.title?.[0] || '', t2: r.title?.[1] || '', layout: r.layout, captions: r.captions });
  $('mFxRow').hidden = false;
  $('mTightRow').hidden = true;
  $('mPunch').checked = r.punch !== false;
  $('mBar').checked = r.bar !== false;
  modalGo = async () => {
    const captions = r.captions.map((c, i) => ({ ...c, text: $('mCaps').querySelector(`[data-i="${i}"]`).value.trim() }));
    const ok = await api.reelRerender({ jsonPath, title: [$('mT1').value.trim(), $('mT2').value.trim()], captions, layout: $('mLayout').dataset.v, punch: $('mPunch').checked, bar: $('mBar').checked });
    if (!ok) alert('תהליך אחר עדיין רץ – חכה שיסתיים');
  };
}
api.autoGet().then(renderAuto);

// ---------- סרטון קיים: שואלים שיעור/רילס ומתחילים עריכה אוטומטית ----------
let aeMode = null;
function openAskEd(name) {
  $('aeLesson').value = name;
  $('askEd').classList.add('show');
}
document.querySelectorAll('#askEd .choice').forEach((c) => c.onclick = () => {
  aeMode = c.dataset.mode;
  document.querySelectorAll('#askEd .choice').forEach((x) => x.classList.toggle('on', x === c));
  $('aeCourse').hidden = aeMode !== 'course';
  $('aeReel').hidden = aeMode !== 'reel';
  $('aeGo').disabled = false;
  (aeMode === 'course' ? $('aeLesson') : $('aeT1')).focus();
});
$('aeSkip').onclick = () => $('askEd').classList.remove('show');
$('aeGo').onclick = () => {
  const title = aeMode === 'reel' ? [$('aeT1').value.trim(), $('aeT2').value.trim()].filter(Boolean).join('\n') : $('aeLesson').value.trim();
  $('askEd').classList.remove('show');
  openInstr({ mode: aeMode, title, layout: 'split' });
};

// ---------- "איך לערוך?" – הוראות עריכה בטקסט חופשי ----------
const CHIPS = {
  reel: ['חיתוכים מהירים', 'קצב רגוע', 'בלי כתוביות', 'כתוביות גדולות', 'הדגשה בכחול', 'בלי הדגשה', 'בלי זומים', 'בלי פס התקדמות', 'בלי כותרת', 'תשאיר את האממ', 'תוריד 2 שניות מההתחלה'],
  course: ['בלי חיתוך שקטים', 'קצב רגוע', 'חיתוכים מהירים', 'בלי זומים', 'זום עדין', 'זום חזק', 'סאונד מקורי', 'תוריד 3 שניות מההתחלה', 'תוריד 3 שניות מהסוף'],
};
let instrCtx = null, lastInstr = {}, parseTimer = null;
function openInstr(ctx) {
  instrCtx = ctx;
  $('inTitle').textContent = ctx.mode === 'reel' ? '✨ איך לערוך את הרילס?' : '✨ איך לערוך את השיעור?';
  $('inText').value = lastInstr[ctx.mode] || '';
  $('inChips').innerHTML = CHIPS[ctx.mode === 'reel' ? 'reel' : 'course'].map((c) => `<button data-chip="${esc(c)}">+ ${esc(c)}</button>`).join('');
  $('inChips').querySelectorAll('[data-chip]').forEach((b) => b.onclick = () => {
    const v = $('inText').value.trim();
    $('inText').value = v ? `${v.replace(/[,،]\s*$/, '')}, ${b.dataset.chip}` : b.dataset.chip;
    showUnderstood();
  });
  $('instr').classList.add('show');
  showUnderstood();
  $('inText').focus();
}
async function showUnderstood() {
  const text = $('inText').value.trim();
  const u = await api.parseInstructions(text);
  const el = $('inUnderstood');
  el.classList.toggle('none', !u.length);
  el.textContent = !text ? 'עריכה רגילה (ברירת המחדל).' : u.length ? '✓ הבנתי: ' + u.join(' · ') : 'לא זיהיתי הוראות מוכרות – אערוך כרגיל. נסה ניסוח כמו בכפתורים.';
}
$('inText').addEventListener('input', () => { clearTimeout(parseTimer); parseTimer = setTimeout(showUnderstood, 250); });
$('inText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('inGo').click(); });
// "אערוך בעצמי": בלי עריכה אוטומטית. בשיעור – חותכים ומייצאים כרגיל; ברילס – חותכים ואז "בנה רילס מהעריכה שלי"
let manualCtx = null, reelTitle = [];
function enterManual(ctx) {
  manualCtx = ctx;
  $('instr').classList.remove('show');
  if (!ctx.raw) $('autoSteps').innerHTML = '<div class="small muted">✂️ עריכה ידנית – התוכנה לא חתכה כלום.</div>';
  if (manualCtx.mode === 'reel') {
    reelTitle = String(manualCtx.title || '').split('\n');
    $('makeReel').textContent = '📱 בנה רילס מהעריכה שלי';
    $('makeReelHint').textContent = ctx.raw
      ? 'הרילס הלא ערוך נשמר אוטומטית. רוצה לחתוך? חתוך על ציר הזמן ולחץ – ייבנה רילס חדש לפי החיתוכים שלך.'
      : 'חתוך בעצמך על ציר הזמן, ואז לחץ. הרילס ייבנה בדיוק לפי החיתוכים שלך: אנכי, כותרת, כתוביות וזומים.';
  }
}
$('inManual').onclick = () => enterManual(instrCtx);
$('inDefault').onclick = () => { $('inText').value = ''; $('inGo').click(); };
$('inGo').onclick = async () => {
  const ctx = instrCtx;
  $('instr').classList.remove('show');
  $('autoSteps').innerHTML = '<div class="small muted"><span class="spin">◌</span> מנקה שקטים…</div>';
  if (!(await api.autoStart({ ...ctx, text: $('inText').value.trim() }))) return alert('תהליך אחר עדיין רץ');
  // טוען את החיתוכים שהתוכנה סימנה
  const d = await api.editorLoad();
  if (d.project?.segs?.length) { undoStack.push(snapshot()); segs = d.project.segs; changed(); }
};

// ב-Windows: Ctrl במקום ⌘
if (!/Mac/.test(navigator.platform)) document.querySelectorAll('kbd').forEach((k) => { k.textContent = k.textContent.replace('⌘', 'Ctrl+').replace('⇧', 'Shift+'); });

// ---------- טעינה ----------
(async function load() {
  const data = await api.editorLoad();
  D = data.duration;
  peaks = data.peaks;
  $('name').textContent = data.name;
  $('outName').value = data.name.replace(/^\d{4}-\d\d-\d\d \d\d\.\d\d - /, '') + ' - final';
  segs = [{ s: 0, e: D, keep: true }];
  if (data.project) {
    if (Array.isArray(data.project.segs) && data.project.segs.length) segs = data.project.segs;
    const st = data.project.settings || {};
    for (const k of ['noise', 'minDur', 'pad']) if (st[k] != null) { $(k).value = st[k]; $(k).dispatchEvent(new Event('input')); }
    if (st.enhance != null) $('enhance').checked = st.enhance;
    for (const k of ['quality', 'res', 'codec']) if (st[k]) $('ex' + k[0].toUpperCase() + k.slice(1)).value = st[k];
    if (st.outName) $('outName').value = st.outName;
  }
  lastInstr = data.lastInstr || {};
  api.editorInfo().then((p) => {
    $('srcInfo').textContent = describe(p);
    if (p.hdr) $('expNote').textContent = '⚠️ הסרטון צולם ב-HDR – הצבעים עלולים לצאת דהויים. מומלץ לכבות HDR באייפון: הגדרות ← מצלמה ← הקלטת וידאו ← וידאו HDR.';
  });
  if (data.ask) openAskEd(data.name);
  else if (data.pending?.raw) enterManual(data.pending); // רילס לא ערוך – כבר נבנה ברקע, בלי לשאול
  else if (data.pending) openInstr(data.pending);
  api.editorZooms().then((z) => {
    zooms = z || [];
    $('zoomRow').hidden = !zooms.length;
    $('zoomLabel').textContent = `🔍 זום אוטומטי לעכבר (${zooms.length} זומים – מסומנים בכחול)`;
    draw();
  });
  $('zoomOn').onchange = draw;
  video.src = data.url;
  // סאונד המחשב (קובץ נפרד) – מתנגן בעורך מסונכרן עם הסרטון
  if (data.sysUrl) {
    const sa = new Audio(data.sysUrl);
    sa.preload = 'auto';
    const sync = () => { if (Math.abs(sa.currentTime - video.currentTime) > 0.12) sa.currentTime = video.currentTime; };
    video.addEventListener('play', () => { sync(); sa.play().catch(() => {}); });
    video.addEventListener('pause', () => sa.pause());
    video.addEventListener('seeked', sync);
    video.addEventListener('timeupdate', () => { if (!video.paused) sync(); });
    video.addEventListener('volumechange', () => { sa.muted = video.muted; });
  }
  video.addEventListener('loadedmetadata', () => {
    if (!D && isFinite(video.duration)) { D = video.duration; segs = [{ s: 0, e: D, keep: true }]; }
    $('loading').style.display = 'none';
    resize(); updateStats();
  }, { once: true });
  video.addEventListener('error', () => { $('loading').textContent = 'לא הצלחתי לפתוח את הקובץ.'; });
  requestAnimationFrame(loop);
})();
