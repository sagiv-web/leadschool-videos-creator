// זום אוטומטי לעכבר בהקלטות מסך (בהשראת Screen Studio)
// - מזהה רגעים שבהם העכבר "הגיע" לאזור והתייצב (מצביע על משהו) ומתקרב אליו.
// - בזמן הזום "המצלמה" עוקבת אחרי העכבר בתנועה חלקה, עם אזור מת – כדי שלא תרעד מכל תזוזה קטנה.
// - כניסה ויציאה בעקומה רכה (smootherstep). עכבר שחונה בצד לא מפעיל זום.

const Z = 1.8;            // עוצמת הזום (Screen Studio משתמש בבערך פי 2)
const RAMP_IN = 0.7;      // משך הכניסה לזום
const RAMP_OUT = 0.9;     // משך היציאה – קצת יותר איטית, מרגיש טבעי
const RADIUS = 0.08;      // רדיוס "התייצבות" (חלק מרוחב המסך)
const SETTLE = 0.6;       // כמה זמן העכבר צריך לעמוד כדי להיחשב הצבעה
const TRAVEL = 0.12;      // כמה הוא היה צריך לזוז לפני כן (כדי לא לזהות עכבר חונה)
const MAXLEN = 7;         // זום מקסימלי ברצף
const FOLLOW_RADIUS = 0.2; // כל עוד העכבר נשאר באזור הזה – ממשיכים בזום ועוקבים אחריו

const dist = (a, b, aspect) => Math.hypot((a.x - b.x) * aspect, a.y - b.y) / aspect;

// samples: [{t, x, y}] מנורמלים 0..1, aspect = רוחב/גובה של המסך
function detect(samples, aspect = 16 / 9, z = Z) {
  if (!samples || samples.length < 10) return [];
  const segs = [];
  let i = 0;
  while (i < samples.length) {
    const anchor = samples[i];
    let j = i;
    while (j + 1 < samples.length && dist(samples[j + 1], anchor, aspect) < RADIUS) j++;
    const dwell = samples[j].t - anchor.t;
    if (dwell >= SETTLE && anchor.t > 0.8) {
      let travel = 0;
      for (let k = i; k > 0 && anchor.t - samples[k].t < 1.5; k--) travel += dist(samples[k], samples[k - 1], aspect);
      if (travel >= TRAVEL) {
        // ממשיכים את הזום כל עוד העכבר עובד באותו אזור (קורא, מסמן, מקליד)
        let k = j;
        while (k + 1 < samples.length && dist(samples[k + 1], anchor, aspect) < FOLLOW_RADIUS && samples[k + 1].t - anchor.t < MAXLEN) k++;
        const a = Math.max(0, anchor.t - 0.35);
        segs.push({ a, b: Math.min(samples[k].t + 0.3, a + MAXLEN), i0: Math.max(0, i - 3), i1: k });
        i = k + 1;
        continue;
      }
      i = j + 1;
    } else {
      i++;
    }
  }
  // מסלול מצלמה חלק לכל זום + איחוד זומים צמודים
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && s.a - last.b < 0.8 && s.b - last.a <= MAXLEN + 3) { last.b = s.b; last.i1 = s.i1; continue; }
    if (last && s.a < last.b + RAMP_OUT) last.b = Math.max(last.a + 1, s.a - RAMP_OUT);
    out.push({ ...s });
  }
  return out.filter((s) => s.b - s.a >= 1.2).map((s) => ({ a: s.a, b: s.b, path: cameraPath(samples, s, aspect, z) }));
}

// מצלמה וירטואלית: נעה רק כשהעכבר יוצא מהאזור המרכזי של התמונה המוגדלת, ובהחלקה
function cameraPath(samples, seg, aspect, z = Z) {
  const view = 1 / z;                 // גודל התמונה המוגדלת (חלק מהמסך)
  const dead = view * 0.28;           // אזור מת סביב המרכז
  const pts = samples.slice(seg.i0, seg.i1 + 1);
  let cx = pts[0].x, cy = pts[0].y;
  // מתחילים ממרכז ההתייצבות (ממוצע של הדגימות הראשונות)
  const first = pts.slice(3, 12);
  if (first.length) { cx = first.reduce((a, p) => a + p.x, 0) / first.length; cy = first.reduce((a, p) => a + p.y, 0) / first.length; }
  const path = [{ t: seg.a, x: cx, y: cy }];
  for (const p of pts) {
    if (p.t < seg.a || p.t > seg.b) continue;
    const dx = p.x - cx, dy = (p.y - cy);
    const tx = Math.abs(dx) > dead ? p.x - Math.sign(dx) * dead : cx;
    const ty = Math.abs(dy) > dead * aspect / (16 / 9) ? p.y - Math.sign(dy) * dead : cy;
    cx += (tx - cx) * 0.18; cy += (ty - cy) * 0.18; // החלקה
    const lastP = path[path.length - 1];
    if (p.t - lastP.t >= 0.25 && (Math.abs(cx - lastP.x) > 0.004 || Math.abs(cy - lastP.y) > 0.004)) path.push({ t: p.t, x: cx, y: cy });
  }
  path.push({ t: seg.b + 0.05, x: cx, y: cy });
  return path.map((p) => ({ t: +p.t.toFixed(2), x: +p.x.toFixed(4), y: +p.y.toFixed(4) }));
}

// ---------- ביטויי ffmpeg ----------
const f2 = (n) => n.toFixed(2);
// smootherstep לכניסה וליציאה
function rampExpr(s) {
  const up = `clip((t-${f2(s.a)})/${RAMP_IN},0,1)`;
  const down = `clip((${f2(s.b)}-t)/${RAMP_OUT},0,1)`;
  const r = `min(${up},${down})`;
  return `(${r}*${r}*${r}*(${r}*(6*${r}-15)+10))`;
}
const inside = (s) => `gte(t,${f2(s.a)})*lt(t,${f2(s.b + 0.01)})`;
// מיקום המצלמה לאורך המסלול (אינטרפולציה ליניארית בין נקודות)
function pathExpr(s, key) {
  const p = s.path;
  if (p.length === 1) return `${p[0][key]}`;
  const parts = [];
  for (let k = 0; k < p.length - 1; k++) {
    const A = p[k], B = p[k + 1];
    const v = Math.abs(B[key] - A[key]) < 1e-4 ? `${A[key]}` : `(${A[key]}+${(B[key] - A[key]).toFixed(4)}*(t-${f2(A.t)})/${Math.max(0.01, B.t - A.t).toFixed(2)})`;
    parts.push(`gte(t,${f2(A.t)})*lt(t,${f2(B.t)})*${v}`);
  }
  // אחרי הנקודה האחרונה – נשארים במקום
  const L = p[p.length - 1];
  parts.push(`gte(t,${f2(L.t)})*${L[key]}`);
  return `(${parts.join('+')})`;
}

// גרף זום כללי: מגדיל את התמונה לפי Z(t) ל-W*Z x H*Z (ישירות מהמקור, כך שהקלטה ברזולוציה גבוהה נשארת חדה)
// ומניח אותה על קנבס בגודל קבוע WxH. (crop לא מתעדכן כשגודל התמונה משתנה באמצע – לכן overlay)
let gid = 0;
function zoomGraph({ inL, outL, W, H, z, cx = '0.5', cy = '0.5' }) {
  const k = ++gid;
  const zw = `(${W}*${z})`, zh = `(${H}*${z})`;
  return [
    `color=c=black:s=${W}x${H}:r=30:d=36000[zc${k}]`,
    `[${inL}]scale=w='2*trunc(${zw}/2)':h='2*trunc(${zh}/2)':eval=frame:flags=bicubic[zs${k}]`,
    `[zc${k}][zs${k}]overlay=x='-clip(${cx}*${zw}-${W}/2,0,${zw}-${W})':y='-clip(${cy}*${zh}-${H}/2,0,${zh}-${H})':eval=frame:shortest=1[${outL}]`,
  ];
}

// זום לעכבר: מחזיר חלקי גרף (או [] אם אין זומים). W,H = גודל הפלט
function graph(segs, W, H, inL, outL, zl = Z) {
  if (!segs.length) return [];
  const outside = `(1-(${segs.map(inside).join('+')}))`;
  return zoomGraph({
    inL, outL, W, H,
    z: `(1+${(zl - 1).toFixed(2)}*(${segs.map(rampExpr).join('+')}))`,
    cx: `(${segs.map((s) => `${inside(s)}*${pathExpr(s, 'x')}`).join('+')}+0.5*${outside})`,
    cy: `(${segs.map((s) => `${inside(s)}*${pathExpr(s, 'y')}`).join('+')}+0.5*${outside})`,
  });
}

module.exports = { detect, graph, zoomGraph, Z };
