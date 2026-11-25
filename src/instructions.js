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

module.exports = { parse, DEFAULTS, ASS_COLORS, COLOR_HE };
