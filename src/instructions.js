// פענוח הוראות עריכה בטקסט חופשי (עברית) – לפי ביטויים מוכרים, בלי AI (חינמי ומקומי).
// מחזיר הגדרות עריכה + רשימת "הבנתי" להצגה למשתמש לפני שמתחילים.

const DEFAULTS = {
  silence: 'auto',     // auto | tight | loose | off
  fillers: true,       // הסרת "אממ"/"אהה"
  captions: true,
  highlight: true,
  color: 'yellow',
  captionSize: 'm',    // s | m | l
  titleOn: true,
  punch: true,         // זומים קופצניים ברילס
  bar: true,           // פס התקדמות ברילס
  enhance: true,       // שיפור קול
  cursorZoom: true,    // זום לעכבר בשיעור
  zoomStrength: 'normal', // soft | normal | strong
  layout: null,        // cam | split (ברילס)
  trimStart: 0,
  trimEnd: 0,
  quality: 'high',     // max | high | small
  codec: 'h264',       // h264 | hevc
  res: 'auto',         // auto | 1080 | source
};

const COLORS = {
  'צהוב': 'yellow', 'כחול': 'blue', 'תכלת': 'cyan', 'טורקיז': 'cyan', 'ירוק': 'green', 'אדום': 'red',
  'ורוד': 'pink', 'כתום': 'orange', 'סגול': 'purple', 'לבן': 'white',
};
const COLOR_HE = Object.fromEntries(Object.entries(COLORS).map(([he, en]) => [en, he]));
// צבעי ASS בפורמט &HBBGGRR&
const ASS_COLORS = {
  yellow: '&H000AD6FF&', blue: '&H00FF8A2E&', cyan: '&H00FFE000&', green: '&H0055E04C&', red: '&H004040FF&',
  pink: '&H00B469FF&', orange: '&H00008CFF&', purple: '&H00FF5FA8&', white: '&H00FFFFFF&',
};

// "בלי X", "ללא X", "אל תוסיף X", "לא צריך X", "תוריד את X"...
const NEG = '(?:בלי|ללא|בלא|אל\\s+\\S+|לא\\s+(?:צריך|רוצה|לשים|להוסיף|לעשות)|תוריד|להוריד|תסיר|להסיר|תבטל|לבטל|בלא)';
const neg = (what) => new RegExp(`${NEG}\\s+(?:את\\s+)?(?:ה|ב)?(?:${what})`);

const NUM = '(\\d+(?:[.,]\\d+)?)';
const num = (s) => parseFloat(String(s).replace(',', '.'));

const RULES = [
  // חיתוך שקטים
  [/(?:בלי|ללא|לא)\s+(?:ל)?(?:חתוך|לחתוך|חיתוך|חיתוכים)|אל\s+ת(?:חתוך|ערוך)|תשאיר\s+(?:את\s+)?(?:ה)?(?:שקטים|הפסקות)|בלי\s+עריכה/, (o) => { o.silence = 'off'; }, 'בלי חיתוך שקטים'],
  [/(?:חיתוכים|קצב|עריכה)\s+(?:מהיר|מהירים|מהירה|צפוף|צפופים|צפופה|דינמי|דינמית|קצבי|קצבית|אגרסיבי|אגרסיבית)|קצב\s+גבוה|יותר\s+מהיר|סגנון\s+(?:טיקטוק|רילס)/, (o) => { o.silence = 'tight'; }, 'חיתוכים מהירים וצפופים'],
  [/(?:רגוע|רגועה|איטי|איטית|טבעי|טבעית|נינוח|נינוחה|עם\s+נשימות|לא\s+צפוף|פחות\s+חיתוכים)/, (o) => { if (o.silence !== 'off') o.silence = 'loose'; }, 'קצב רגוע (חיתוכים עדינים)'],
  [new RegExp(`${NEG}\\s+(?:ל)?(?:חתוך|הסיר|להסיר|להוריד|לחתוך)?\\s*(?:את\\s+)?(?:ה)?(?:אממ|אמ+|אה+|מילות\\s+מילוי|גמגומים)|תשאיר\\s+(?:את\\s+)?(?:ה)?(?:אממ|אמ+|אה+|מילות\\s+מילוי)`), (o) => { o.fillers = false; }, 'להשאיר "אממ" ומילות מילוי'],

  // כתוביות
  [neg('כתוביות|כיתוביות|טקסט'), (o) => { o.captions = false; }, 'בלי כתוביות'],
  [neg('הדגשה|הדגשות|צבע'), (o) => { o.highlight = false; }, 'בלי הדגשת מילים'],
  [/כתוביות\s+(?:יותר\s+)?(?:גדולות|ענקיות|גדולות\s+יותר)|כתוביות\s+בגדול|(?:גדולות|ענקיות)\s+יותר/, (o) => { o.captionSize = 'l'; }, 'כתוביות גדולות'],
  [/כתוביות\s+(?:יותר\s+)?(?:קטנות|עדינות|קטנות\s+יותר)/, (o) => { o.captionSize = 's'; }, 'כתוביות קטנות'],

  // כותרת
  [neg('כותרת|כותרות'), (o) => { o.titleOn = false; }, 'בלי כותרת'],

  // זומים
  [new RegExp(`${NEG}\\s+(?:את\\s+)?(?:ה)?(?:זום|זומים)(?:\\s+(?:ל|על\\s+)?(?:ה)?עכבר)?`), (o) => { o.punch = false; o.cursorZoom = false; }, 'בלי זומים'],
  [/זום(?:ים)?\s+(?:יותר\s+)?(?:חזק|חזקים|עמוק|עמוקים|גדול|גדולים|חזק\s+יותר)/, (o) => { o.zoomStrength = 'strong'; }, 'זום חזק יותר'],
  [/זום(?:ים)?\s+(?:יותר\s+)?(?:עדין|עדינים|קטן|קטנים|רך|רכים|קל|קלים|עדין\s+יותר)/, (o) => { o.zoomStrength = 'soft'; }, 'זום עדין'],

  // פס התקדמות
  [new RegExp(`${NEG}\\s+(?:את\\s+)?(?:ה)?(?:פס|קו)(?:\\s+(?:ה)?(?:התקדמות|מתקדם))?`), (o) => { o.bar = false; }, 'בלי פס התקדמות'],

  // סאונד
  [new RegExp(`${NEG}\\s+(?:את\\s+)?(?:ה)?(?:שיפור\\s+(?:ה)?(?:קול|סאונד)|עיבוד\\s+(?:ה)?(?:קול|סאונד)|ניקוי\\s+(?:ה)?(?:רעשים|רעש))|סאונד\\s+מקורי|קול\\s+מקורי`), (o) => { o.enhance = false; }, 'סאונד מקורי (בלי שיפור קול)'],

  // איכות ושמירה
  [/איכות\s+(?:מקסימלית|הכי\s+גבוהה|מקסימום|מלאה)|בלי\s+דחיסה|ללא\s+דחיסה|הכי\s+איכותי/, (o) => { o.quality = 'max'; }, 'איכות מקסימלית'],
  [/קובץ\s+קטן|להעלאה|לשרת|דחוס|איכות\s+(?:נמוכה|בינונית)/, (o) => { o.quality = 'small'; }, 'קובץ קטן להעלאה'],
  [/\b4k\b|4K|רזולוציה\s+(?:מלאה|מקורית)|(?:באיכות|ברזולוציית)\s+(?:ה)?מקור/i, (o) => { o.res = 'source'; }, 'רזולוציה כמו המקור (עד 4K)'],
  [/1080p?|פול\s*HD|full\s*hd/i, (o) => { o.res = '1080'; }, 'רזולוציה 1080p'],
  [/hevc|h\.?265/i, (o) => { o.codec = 'hevc'; }, 'קידוד HEVC'],

  // פריסה ברילס
  [/רק\s+אני|בלי\s+(?:ה)?מסך|רק\s+(?:ה)?פנים/, (o) => { o.layout = 'cam'; }, 'פריסה: רק אני'],
  [/אני\s*\+\s*(?:ה)?מסך|אני\s+ו(?:ה)?מסך|עם\s+(?:ה)?מסך|מסך\s+מפוצל|מפוצל/, (o) => { o.layout = 'split'; }, 'פריסה: אני + מסך'],
];

function parse(text) {
  const t = (text || '').replace(/[״"]/g, '"').replace(/\s+/g, ' ').trim();
  const opts = { ...DEFAULTS };
  const understood = [];
  if (!t) return { opts, understood };
  for (const [re, apply, label] of RULES) {
    if (re.test(t)) { apply(opts); understood.push(label); }
  }
  // "בלי חיתוכים מהירים" = קצב רגוע (לא "בלי חיתוך" וגם לא "מהיר")
  if (/(?:בלי|ללא|לא)\s+(?:חיתוכים|קצב|עריכה)\s+(?:מהיר|מהירים|מהירה|צפוף|צפופים|צפופה|דינמי)/.test(t)) {
    opts.silence = 'loose';
    for (const l of ['בלי חיתוך שקטים', 'חיתוכים מהירים וצפופים']) { const i = understood.indexOf(l); if (i >= 0) understood.splice(i, 1); }
    if (!understood.includes('קצב רגוע (חיתוכים עדינים)')) understood.push('קצב רגוע (חיתוכים עדינים)');
  }
  // צבע הדגשה: "הדגשה בכחול", "בצבע ירוק", "מילה בורוד"
  const colorRe = new RegExp(`(?:הדגשה|הדגשות|צבע|מילה|מודגש|מודגשת)\\s*(?:ב|של\\s+|-)?\\s*(${Object.keys(COLORS).join('|')})`);
  const cm = colorRe.exec(t) || new RegExp(`ב(${Object.keys(COLORS).join('|')})\\b`).exec(t);
  if (cm && opts.highlight) { opts.color = COLORS[cm[1]]; understood.push(`הדגשה ב${cm[1]}`); }
  // חיתוך התחלה/סוף: "תוריד 3 שניות מההתחלה", "חתוך את 5 השניות האחרונות"
  const start = new RegExp(`${NUM}\\s*(?:ה)?שניות?\\s+(?:ה)?(?:ראשונות|מההתחלה|מתחילת)|(?:מההתחלה|בהתחלה)\\s+${NUM}\\s*שניות?`).exec(t);
  if (start) { opts.trimStart = num(start[1] || start[2]); understood.push(`חיתוך ${opts.trimStart} שנ' מההתחלה`); }
  const end = new RegExp(`${NUM}\\s*(?:ה)?שניות?\\s+(?:ה)?(?:אחרונות|מהסוף|מסוף)|(?:מהסוף|בסוף)\\s+${NUM}\\s*שניות?`).exec(t);
  if (end) { opts.trimEnd = num(end[1] || end[2]); understood.push(`חיתוך ${opts.trimEnd} שנ' מהסוף`); }
  return { opts, understood };
}

// ---------- שינויים בטיוטה ("מה לשנות?") ----------
// מחזיר רק את מה שביקשת לשנות (לא ברירות מחדל), + חיתוכים לפי זמן, תיקוני מילים וכותרת חדשה.
// זמנים הם לפי הטיוטה עצמה (מה שרואים בנגן), למשל "תחתוך מ-0:12 עד 0:15".
const POS = '(?:עם|תחזיר|להחזיר|תוסיף|להוסיף|תשים|לשים|כן)';
const pos = (what) => new RegExp(`${POS}\\s+(?:את\\s+)?(?:ה)?(?:${what})`);
const ON_RULES = [
  [pos('כתוביות|כיתוביות'), { captions: true }, 'עם כתוביות'],
  [pos('כותרת'), { titleOn: true }, 'עם כותרת'],
  [pos('זום|זומים'), { punch: true }, 'עם זומים'],
  [pos('פס\\s+(?:ה)?התקדמות|פס'), { bar: true }, 'עם פס התקדמות'],
  [pos('הדגשה|הדגשות'), { highlight: true }, 'עם הדגשת מילים'],
  [/(?:תוריד|להוריד|תחתוך|לחתוך|תנקה)\s+(?:את\s+)?(?:ה)?(?:אממ|אמ+|אה+|מילות\s+מילוי|גמגומים)/, { fillers: true }, 'להוריד "אממ"'],
  [/כתוביות\s+(?:בגודל\s+)?(?:רגיל|בינוני|רגילות|בינוניות)/, { captionSize: 'm' }, 'כתוביות בגודל רגיל'],
];
const TIME = '(\\d{1,2}:\\d{1,2}(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?)';
const toSec = (s) => { s = String(s).replace(',', '.'); if (s.includes(':')) { const [m, x] = s.split(':'); return +m * 60 + parseFloat(x); } return parseFloat(s); };
const fmtT = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(t % 1 ? 1 : 0).padStart(t % 1 ? 4 : 2, '0')}`;
const clean = (s) => s.trim().replace(/^["'״׳]+|["'״׳]+$/g, '').trim();

function parseChanges(text) {
  const raw = (text || '').replace(/[״]/g, '"');
  const t = raw.replace(/\s+/g, ' ').trim();
  const out = { changes: {}, understood: [], cuts: [], replace: [], title: null, trimStart: 0, trimEnd: 0 };
  if (!t) return out;
  // כותרת חדשה: "כותרת: ..." / "תשנה את הכותרת ל..."
  const tm = /(?:כותרת(?:\s+חדשה)?\s*[:：]\s*|(?:תשנה|לשנות|תחליף|להחליף)\s+(?:את\s+)?(?:ה)?כותרת\s+(?:ל|ב)[-\s]?)([^\n]+?)(?=\s*(?:[,،]\s*(?:ו?(?:בלי|עם|תוריד|תחתוך|תתקן|במקום|כתוביות|זום|פס))|\n|$))/.exec(raw);
  if (tm) { out.title = clean(tm[1]); out.understood.push(`כותרת: "${out.title}"`); }
  // תיקוני מילים: "במקום X תכתוב Y", "תתקן X ל-Y", "תחליף X ב-Y"
  const reps = [
    /במקום\s+"?([^"]+?)"?\s+(?:תכתוב|לכתוב|שיהיה|יהיה|תרשום)\s+"?([^",.\n]+)"?/g,
    /(?:תתקן|לתקן)\s+(?:את\s+)?(?!(?:ה)?כותרת)"?([^"]+?)"?\s+ל[-\s]?"?([^",.\n]+)"?/g,
    /(?:תחליף|להחליף)\s+(?:את\s+)?(?!(?:ה)?כותרת)"?([^"]+?)"?\s+ב[-\s]"?([^",.\n]+)"?/g,
  ];
  for (const re of reps) for (const m of raw.matchAll(re)) {
    const a = clean(m[1]), b = clean(m[2]);
    if (a && b && a !== b && !out.replace.some(([x]) => x === a)) { out.replace.push([a, b]); out.understood.push(`לתקן "${a}" ← "${b}"`); }
  }
  // חיתוך לפי זמן: "תחתוך מ-0:12 עד 0:15", "תוריד בין 5 ל-8"
  const cutRe = new RegExp(`(?:תחתוך|לחתוך|תוריד|להוריד|תמחק|למחוק|תעיף|להעיף)\\s+(?:את\\s+)?(?:ה?קטע\\s+)?(?:מ[-\\s]?|בין\\s+)?(?:שנייה\\s+|דקה\\s+)?${TIME}\\s*(?:שניות?\\s*)?(?:עד|ל|-|–|ו)\\s*[-\\s]?${TIME}`, 'g');
  for (const m of t.matchAll(cutRe)) {
    const a = toSec(m[1]), b = toSec(m[2]);
    if (b > a) { out.cuts.push([a, b]); out.understood.push(`לחתוך מ-${fmtT(a)} עד ${fmtT(b)}`); }
  }
  // שאר ההוראות (אותם ביטויים כמו ב"איך לערוך?") – רק מה שנאמר במפורש
  const tNoCuts = t.replace(cutRe, ' ');
  for (const [re, apply, label] of RULES) {
    if (re.test(tNoCuts)) { const o = {}; apply(o); Object.assign(out.changes, o); out.understood.push(label); }
  }
  for (const [re, ch, label] of ON_RULES) {
    if (re.test(tNoCuts)) { Object.assign(out.changes, ch); out.understood.push(label); }
  }
  const colorRe = new RegExp(`(?:הדגשה|הדגשות|צבע|מילה|מודגש|מודגשת)\\s*(?:ב|של\\s+|-)?\\s*(${Object.keys(COLORS).join('|')})`);
  const cm = colorRe.exec(tNoCuts);
  if (cm) { out.changes.color = COLORS[cm[1]]; out.changes.highlight = true; out.understood.push(`הדגשה ב${cm[1]}`); }
  const start = new RegExp(`${NUM}\\s*(?:ה)?שניות?\\s+(?:ה)?(?:ראשונות|מההתחלה|מתחילת)|(?:מההתחלה|בהתחלה)\\s+${NUM}\\s*שניות?`).exec(tNoCuts);
  if (start) { out.trimStart = num(start[1] || start[2]); out.understood.push(`חיתוך ${out.trimStart} שנ' מההתחלה`); }
  const end = new RegExp(`${NUM}\\s*(?:ה)?שניות?\\s+(?:ה)?(?:אחרונות|מהסוף|מסוף)|(?:מהסוף|בסוף)\\s+${NUM}\\s*שניות?`).exec(tNoCuts);
  if (end) { out.trimEnd = num(end[1] || end[2]); out.understood.push(`חיתוך ${out.trimEnd} שנ' מהסוף`); }
  return out;
}

module.exports = { parse, parseChanges, DEFAULTS, ASS_COLORS, COLOR_HE };
