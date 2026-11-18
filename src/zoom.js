// זום אוטומטי לעכבר בהקלטות מסך
// מזהה רגעים שבהם העכבר "הגיע" לאזור והתייצב שם (מצביע על משהו) – ומתקרב אליו בעדינות.
// עכבר שחונה בצד לאורך זמן לא מפעיל זום.

const Z = 1.5;          // עוצמת הזום
const RAMP = 0.6;       // משך כניסה/יציאה מהזום (שניות)
const RADIUS = 0.07;    // רדיוס "התייצבות" (חלק מרוחב המסך)
const SETTLE = 0.8;     // כמה זמן העכבר צריך לעמוד כדי להיחשב הצבעה
const TRAVEL = 0.15;    // כמה הוא היה צריך לזוז לפני כן (כדי לא לזהות עכבר חונה)
const MAXLEN = 6;       // זום מקסימלי ברצף

const dist = (a, b, aspect) => Math.hypot((a.x - b.x) * aspect, a.y - b.y) / aspect;

// samples: [{t, x, y}] מנורמלים 0..1, aspect = רוחב/גובה של המסך
function detect(samples, aspect = 16 / 9) {
  const segs = [];
  if (!samples || samples.length < 10) return segs;
  let i = 0;
  while (i < samples.length) {
    // מחפשים נקודת התייצבות
    const anchor = samples[i];
    let j = i;
    while (j + 1 < samples.length && dist(samples[j + 1], anchor, aspect) < RADIUS) j++;
    const dwell = samples[j].t - anchor.t;
    if (dwell >= SETTLE) {
      // האם הייתה תנועה משמעותית ב-1.5 השניות שלפני?
      let travel = 0;
      for (let k = i; k > 0 && anchor.t - samples[k].t < 1.5; k--) travel += dist(samples[k], samples[k - 1], aspect);
      if (travel >= TRAVEL) {
        let cx = 0, cy = 0;
        for (let k = i; k <= j; k++) { cx += samples[k].x; cy += samples[k].y; }
        const n = j - i + 1;
        const a = Math.max(0, anchor.t - 0.3);
        const b = Math.min(samples[j].t + 0.2, a + MAXLEN);
        segs.push({ a, b, cx: cx / n, cy: cy / n });
      }
      i = j + 1;
    } else {
      i++;
    }
  }
  // מאחדים זומים צמודים לאותו אזור, ומסירים קצרים מדי
  const merged = [];
  for (const s of segs) {
    const last = merged[merged.length - 1];
    if (last && s.a - last.b < 1.0 && Math.hypot(s.cx - last.cx, s.cy - last.cy) < 0.12 && s.b - last.a <= MAXLEN + 2) {
      last.b = s.b;
    } else if (last && s.a < last.b + 2 * RAMP) {
      // שני זומים קרובים מדי לאזורים שונים – מקצרים את הקודם כדי שיהיה זמן לצאת ולהיכנס
      last.b = Math.max(last.a + 1, s.a - 2 * RAMP);
      merged.push({ ...s });
    } else {
      merged.push({ ...s });
    }
  }
  return merged.filter((s) => s.b - s.a >= 1.2);
}

// ביטוי ffmpeg: עקומה חלקה (smoothstep) של כניסה ויציאה לכל זום
function rampExpr(s) {
  const up = `clip((t-${s.a.toFixed(2)})/${RAMP},0,1)`;
  const down = `clip((${s.b.toFixed(2)}-t)/${RAMP},0,1)`;
  const r = `min(${up},${down})`;
  return `(3*pow(${r},2)-2*pow(${r},3))`;
}

// גרף זום כללי: מגדיל את התמונה לפי Z(t) ומניח אותה על "קנבס" בגודל קבוע, מוזזת כך שנקודת המוקד במרכז.
// (crop של ffmpeg לא מתעדכן כשגודל התמונה משתנה באמצע, ולכן משתמשים ב-overlay)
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

// זום לעכבר: מחזיר חלקי גרף (או [] אם אין זומים)
function graph(segs, W, H, inL, outL) {
  if (!segs.length) return [];
  const inside = (s) => `between(t,${(s.a - 0.01).toFixed(2)},${(s.b + 0.01).toFixed(2)})`;
  const outside = `(1-(${segs.map(inside).join('+')}))`;
  return zoomGraph({
    inL, outL, W, H,
    z: `(1+${(Z - 1).toFixed(2)}*(${segs.map(rampExpr).join('+')}))`,
    cx: `(${segs.map((s) => `${s.cx.toFixed(3)}*${inside(s)}`).join('+')}+0.5*${outside})`,
    cy: `(${segs.map((s) => `${s.cy.toFixed(3)}*${inside(s)}`).join('+')}+0.5*${outside})`,
  });
}

module.exports = { detect, graph, zoomGraph, Z };
