// שרת העיתון (Netlify Function + Netlify Blobs). אין צורך לפרוס מחדש כשמוסיפים תוכן.
import { getStore } from "@netlify/blobs";

const json = (o, s = 200, h = {}) => new Response(JSON.stringify(o), {
  status: s, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...h } });
const PUBLIC = new Set(["quote", "confession", "pic", "event", "article", "rec", "note", "wqs"]);   // כל אחד יכול להוסיף (כתבה ממתינה לאישור עורך)
const EDITOR = new Set(["horoscope", "birthday", "poll", "conn", "wordle", "song", "charades", "verse", "weekend"]);   // דורש סיסמת עורך
const REPLACE = new Set(["horoscope", "poll"]);                               // אחד בכל פעם: החדש מחליף את הקיים
const GAME_T = new Set(["conn", "wordle", "song", "charades", "verse", "weekend"]);   // משחקים: לכל שפה תור משלהם
const QUEUE = ["wordle", "song", "charades", "rec", "verse", "conn", "weekend"];       // תור: פריט אחד ליום (חידון סופ"ש: אחד לשבוע)
const GAMES = new Set(GAME_T);
const lang = (i) => (i.lang === "en" ? "en" : "he");
const qkey = (i) => i.type + ":" + (GAME_T.has(i.type) ? lang(i) : "he");
// שדות שאפשר לתרגם לאנגלית (מצב מתרגם)
const TR = { quote: ["name", "text"], confession: ["text"], pic: ["caption"], event: ["name"], birthday: ["name"], article: ["title", "text"], rec: ["name", "by", "where", "why", "from"], note: ["text", "name"] };
const CATS = ["ספר", "שיר", "סרט", "תוכנית", "הצגה", "ציטוט", "מפורסם", "מקום", "פתגם", "מאכל"];   // קטגוריות נראהלי
const RECS = ["סרט", "סדרה", "ספר", "משחק", "פודקאסט", "מוזיקה"];                                  // קטגוריות המלצות                                                      // משחקים יומיים: תור, פריט אחד ליום
const HE5 = /^[א-ת]{5}$/, EN5 = /^[a-z]{5}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const cut = (v, n) => String(v ?? "").trim().slice(0, n);
const IL = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(d);   // YYYY-MM-DD לפי שעון ישראל
const todayIL = () => IL(new Date());
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const weekStart = (d) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() - x.getUTCDay()); return x.toISOString().slice(0, 10); };   // תחילת שבוע (ראשון)
const periods = (t, since, today) => t === "weekend" ? Math.round(dayDiff(weekStart(since), weekStart(today)) / 7) : dayDiff(since, today);
// חידון סופ"ש פתוח לקוראים: מחמישי 20:00 ועד סוף שבת (שעון ישראל)
const weekendOpen = () => {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short", hour: "numeric", hour12: false }).formatToParts(new Date());
  const d = f.find((x) => x.type === "weekday").value, h = (+f.find((x) => x.type === "hour").value) % 24;
  return (d === "Thu" && h >= 20) || d === "Fri" || d === "Sat";
};
const byOrd = (a, b) => (a.ord ?? 0) - (b.ord ?? 0) || String(a.created).localeCompare(String(b.created));
// ---- בדיקת מילה מול מילוג (milog.co.il). true/false, או null כשלא ברור (אז לא חוסמים) ----
const MILOG_MARK = /התקבל(?:ו|ה)?\s+(?:\d+\s+|פירוש\s+אחד)?פירוש/;
let milogWindow = { t: 0, n: 0 }, milogHealth = { t: 0, ok: false };
async function milogPage(word) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch("https://milog.co.il/" + encodeURIComponent(word), { signal: ctrl.signal, headers: { "user-agent": "Mozilla/5.0 (compatible; KibbutzonWordCheck/1.0)", "accept-language": "he" } });
    const html = await r.text();
    if (!html.includes("מילון עברי עברי")) return null;            // לא נראה כדף מילוג רגיל (חסימה/שינוי) – לא ברור
    return MILOG_MARK.test(html);
  } catch { return null; } finally { clearTimeout(timer); }
}
async function milogCheck(word) {
  const now = Date.now();
  if (now - milogWindow.t > 60000) milogWindow = { t: now, n: 0 };
  if (++milogWindow.n > 40) return null;                              // הגבלת קצב: מעבר לזה לא בודקים
  if (now - milogHealth.t > 6 * 3600 * 1000) {                        // בדיקת תקינות: מילה מוכרת חייבת להימצא, אחרת הבדיקה כבויה
    milogHealth = { t: now, ok: (await milogPage("שלום")) === true };
  }
  if (!milogHealth.ok) return null;
  const FIN = { כ: "ך", מ: "ם", נ: "ן", פ: "ף", צ: "ץ" };
  const fin = word.slice(0, 4) + (FIN[word[4]] || word[4]);
  const a = await milogPage(fin);
  if (a === true) return true;
  const b = fin === word ? a : await milogPage(word);
  if (b === true) return true;
  return a === false && b === false ? false : null;
}
// ---- בדיקת מילה באנגלית (לינגו באנגלית): dictionaryapi.dev ----
async function enPage(word) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch("https://api.dictionaryapi.dev/v2/entries/en/" + encodeURIComponent(word), { signal: ctrl.signal });
    return r.status === 200 ? true : r.status === 404 ? false : null;
  } catch { return null; } finally { clearTimeout(timer); }
}
let enHealth = { t: 0, ok: false };
async function enCheck(word) {
  const now = Date.now();
  if (now - milogWindow.t > 60000) milogWindow = { t: now, n: 0 };
  if (++milogWindow.n > 40) return null;
  if (now - enHealth.t > 6 * 3600 * 1000) enHealth = { t: now, ok: (await enPage("house")) === true };
  return enHealth.ok ? enPage(word) : null;
}
class Bad extends Error {}
const need = (c, m) => { if (!c) throw new Bad(m); };

// טיפול בתמונה: מחזיר Buffer חדש (אם נשלחה תמונה) ומעדכן את הפריט
function parseImg(b, it) {
  if (!b.image) return null;
  const m = String(b.image).match(/^data:image\/jpeg;base64,(.+)$/);
  need(m, "התמונה חייבת להיות JPEG");
  const img = Buffer.from(m[1], "base64");
  need(img.length > 0 && img.length < 4_000_000, "התמונה גדולה מדי");
  it.img = true;
  const w = parseInt(b.w), h = parseInt(b.h);
  if (w > 0 && w < 5000 && h > 0 && h < 5000) { it.w = w; it.h = h; }
  return img;
}
// בדיקת תקינות ומילוי שדות לפי סוג הפריט (משמש ליצירה ולעריכה)
function fill(it, b, t, img) {
  if (t === "quote") { it.name = cut(b.name, 80); it.text = cut(b.text, 1200); need(it.name && it.text, "חסר שם או ציטוט"); }
  if (t === "confession") { it.text = cut(b.text, 1500); need(it.text, "חסר וידוי"); }
  if (t === "pic") { need(img || it.img, "חסרה תמונה"); it.caption = cut(b.caption, 80); }
  if (t === "event") { need(img || it.img, "חסרה תמונה"); it.name = cut(b.name, 80); it.date = cut(b.date, 10); need(it.name && ISO.test(it.date), "חסר שם או תאריך סיום"); }
  if (t === "birthday") { need(img || it.img, "חסרה תמונה"); it.name = cut(b.name, 80); it.date = cut(b.date, 10); need(it.name && ISO.test(it.date), "חסר שם או תאריך"); }
  if (t === "article") { if (b.end) { it.end = cut(b.end, 10); need(ISO.test(it.end), "תאריך סיום לא תקין"); } it.title = cut(b.title, 120); it.text = cut(b.text, 12000); need(it.title && it.text, "חסרה כותרת או טקסט"); }
  if (t === "horoscope") {
    it.signs = (Array.isArray(b.signs) ? b.signs : []).slice(0, 12).map((s) => ({ n: cut(s.n, 30), t: cut(s.t, 1500) })).filter((s) => s.n && s.t);
    need(it.signs.length, "חסר טקסט");
  }
  if (t === "poll") {
    it.question = cut(b.question, 200); it.anon = !!b.anon;
    it.options = (Array.isArray(b.options) ? b.options : []).map((o) => cut(o, 80)).filter(Boolean).slice(0, 8);
    need(it.question && it.options.length >= 2, "נדרשות שאלה ולפחות שתי אפשרויות");
  }
  if (t === "conn") {
    it.groups = (Array.isArray(b.groups) ? b.groups : []).slice(0, 4).map((x) => ({ t: cut(x.t, 40), w: (Array.isArray(x.w) ? x.w : []).slice(0, 4).map((w) => cut(w, 30)) }));
    need(it.groups.length === 4 && it.groups.every((x) => x.t && x.w.length === 4 && x.w.every(Boolean)), "נדרשות 4 קבוצות עם 4 מילים");
    need(new Set(it.groups.flatMap((x) => x.w)).size === 16, "כל 16 המילים צריכות להיות שונות");
  }
  if (t === "charades") {
    it.answer = cut(b.answer, 100); it.cat = cut(b.cat, 20);
    need(it.answer && CATS.includes(it.cat), "חסרה מילה/ביטוי או קטגוריה");
    need(img || it.img, "חסרה תמונה");
  }
  if (t === "rec") {
    it.cat = cut(b.cat, 20); it.name = cut(b.name, 100); it.by = cut(b.by, 100); it.where = cut(b.where, 100); it.why = cut(b.why, 600); it.from = cut(b.from, 60);
    need(RECS.includes(it.cat) && it.name && it.why, "חסרים קטגוריה, שם או הסבר");
  }
  if (t === "weekend") {
    it.title = cut(b.title, 60);
    it.questions = (Array.isArray(b.questions) ? b.questions : []).slice(0, 20).map((x) => ({ q: cut(x.q, 300), a: cut(x.a, 200) }));
    need(it.questions.length === 20 && it.questions.every((x) => x.q && x.a), "נדרשות בדיוק 20 שאלות, לכל אחת תשובה");
  }
  if (t === "note") {   // לוח מודעות: פתק שנשאר עד שבוע (ברירת מחדל 4 ימים)
    it.text = cut(b.text, 300); it.name = cut(b.name, 40); need(it.text, "חסר טקסט לפתק");
    if (b.days !== undefined || !it.until) {
      const days = Math.max(1, Math.min(7, parseInt(b.days) || 4)), d = new Date(todayIL() + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() + days); it.days = days; it.until = d.toISOString().slice(0, 10);
    }
  }
  if (t === "wqs") {   // הצעת שאלה לסופ"ש שאלות
    it.q = cut(b.q, 300); it.a = cut(b.a, 200); it.from = cut(b.from, 40); it.lang = lang(b);
    need(it.q && it.a, "נדרשות שאלה ותשובה");
  }
  if (GAME_T.has(t)) it.lang = lang(b);
  if (t === "verse") {
    it.name = cut(b.name, 120); it.artist = cut(b.artist, 80); it.chorus = cut(b.chorus, 3000); it.verse = cut(b.verse, 3000);
    it.show = !(b.show === false || b.show === "0");
    need(it.name && it.chorus && it.verse, "חסר שם שיר, פזמון או בית ראשון");
  }
  if (t === "wordle") { it.word = cut(b.word, 5).toLowerCase(); need(it.lang === "en" ? EN5.test(it.word) : HE5.test(it.word), it.lang === "en" ? "The word must be 5 letters (a-z)" : "המילה חייבת להיות בת 5 אותיות בעברית"); it.strict = !(b.strict === false || b.strict === "0"); }
  if (t === "song") {
    it.songs = (Array.isArray(b.songs) ? b.songs : []).slice(0, 10).map((x) => ({ name: cut(x.name, 120), artist: cut(x.artist, 80), orig: cut(x.orig, 600), tr: cut(x.tr, 600) })).filter((x) => x.name && x.orig && x.tr);
    need(it.songs.length, "חסר שיר (שם, קטע ותרגום)");
  }
}

export default async (req) => {
  const url = new URL(req.url), path = url.pathname.replace(/^\/api\/?/, "").split("/");
  const store = getStore({ name: "kibbutzon", consistency: "strong" });
  const pw = process.env.EDITOR_PASSWORD || "";
  const isEditor = () => pw !== "" && req.headers.get("x-editor-password") === pw;
  const tpw = process.env.TRANSLATOR_PASSWORD || "";
  const isTranslator = () => tpw !== "" && req.headers.get("x-translator-password") === tpw;
  const canTranslate = () => isEditor() || isTranslator();
  const readIndex = async () => (await store.get("index", { type: "json" })) || [];
  // ניקוי אוטומטי: פריטים שפג תוקפם נמחקים (חוץ מימי הולדת), והתור היומי מתקדם
  const housekeep = async (list) => {
    const today = todayIL(), removed = [];
    let kept = list.filter((i) => {
      let gone = false;   // שוליים של יום-יומיים כדי לא להיות רגישים לאזורי זמן
      if (i.type === "nono") gone = true;   // המשחק הוסר
      else if (["quote", "confession", "pic"].includes(i.type)) gone = dayDiff(IL(new Date(i.created)), today) > 5;
      else if (i.type === "note") gone = dayDiff(i.until || today, today) > 1;
      else if (i.type === "wqs") gone = dayDiff(IL(new Date(i.created)), today) > 30;
      else if (i.type === "event") gone = dayDiff(i.date, today) > 1;
      else if (i.type === "article" && i.status !== "pending" && i.end) gone = dayDiff(i.end, today) > 1;
      if (gone) removed.push(i);
      return !gone;
    });
    const gs = (await store.get("gstate", { type: "json" })) || {};
    let gc = false;
    const groups = new Map();
    for (const i of kept) if (QUEUE.includes(i.type)) { const k = qkey(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
    for (const k of Object.keys(gs)) {   // מפתחות ישנים (בלי שפה) הופכים לעברית; מפתחות של תורים שנעלמו נמחקים
      if (!k.includes(":")) { if (!gs[k + ":he"]) gs[k + ":he"] = gs[k]; delete gs[k]; gc = true; }
    }
    for (const k of Object.keys(gs)) if (!groups.has(k)) { delete gs[k]; gc = true; }
    for (const [k, arr] of groups) {
      const q = arr.sort(byOrd), t = k.split(":")[0];
      if (!gs[k]) { gs[k] = today; gc = true; continue; }
      const n = periods(t, gs[k], today);
      if (n > 0 && q.length > 1) {   // עבר זמן: הפריטים ששוחקו נמחקים והבא בתור עולה. הפריט האחרון לעולם לא נמחק, הוא נשאר עד שיגיע חדש
        const drop = q.slice(0, Math.min(n, q.length - 1));
        removed.push(...drop); kept = kept.filter((i) => !drop.includes(i));
        gs[k] = today; gc = true;
      }
    }
    for (const r of removed) { await store.delete("img:" + r.id); await store.delete("votes:" + r.id); await store.delete("stats:" + r.id); }
    if (gc) await store.setJSON("gstate", gs);
    if (removed.length) await store.setJSON("index", kept);
    return kept;
  };
  const cookie = (req.headers.get("cookie") || "").match(/(?:^|;\s*)kdev=([\w-]+)/);
  const ck = cookie ? cookie[1] : "";
  const dev = cut(req.headers.get("x-device"), 64);
  try {
    if (req.method === "GET" && path[0] === "data") {
      const all = await housekeep(await readIndex());
      let items = isEditor() ? all : all.filter((i) => i.status !== "pending");
      if (!isEditor()) {   // אורחים רואים רק את הפריט של היום בכל תור (לכל שפה), לא את התור
        const firsts = new Set();
        for (const k of new Set(items.filter((i) => QUEUE.includes(i.type)).map(qkey))) firsts.add(items.filter((i) => QUEUE.includes(i.type) && qkey(i) === k).sort(byOrd)[0]);
        items = items.filter((i) => !QUEUE.includes(i.type) || firsts.has(i));
        items = items.filter((i) => i.type !== "wqs");   // הצעות שאלות: רק לעורכים
      }
      if (!isEditor() && !weekendOpen()) items = items.filter((i) => i.type !== "weekend");
      const pi = items.findIndex((i) => i.type === "poll");
      if (pi >= 0) {   // תוצאות הסקר (ההצבעות עצמן נשמרות בנפרד)
        const p = items[pi], votes = (await store.get("votes:" + p.id, { type: "json" })) || [];
        items = [...items];
        items[pi] = { ...p,
          counts: p.options.map((_, k) => votes.filter((v) => v.o === k).length),
          names: p.anon ? null : p.options.map((_, k) => votes.filter((v) => v.o === k).map((v) => v.n)),
          voted: votes.some((v) => (dev && v.d === dev) || (ck && v.c === ck)) };
      }
      return json({ items });
    }

    if (req.method === "GET" && path[0] === "img" && path[1]) {
      const id = path[1].replace(/[^\w-]/g, ""), meta = (await readIndex()).find((i) => i.id === id);
      const pending = meta && meta.status === "pending";
      if (pending && !isEditor()) return new Response("not found", { status: 404 });
      const d = await store.get("img:" + id, { type: "arrayBuffer" });
      if (!d) return new Response("not found", { status: 404 });
      return new Response(d, { headers: { "Content-Type": "image/jpeg", "Cache-Control": pending ? "private, no-store" : "public, max-age=31536000, immutable" } });
    }

    if (req.method === "GET" && path[0] === "version") return json({ v: "2026-12-lang-1", editor: pw !== "", translator: tpw !== "" });

    if (req.method === "POST" && path[0] === "auth") {
      if (url.searchParams.get("as") === "translator") {
        if (!tpw) return json({ error: "לא הוגדרה סיסמת מתרגם (TRANSLATOR_PASSWORD) באתר" }, 503);
        return isTranslator() ? json({ ok: true, role: "translator" }) : json({ error: "סיסמה שגויה" }, 401);
      }
      if (!pw && !tpw) return json({ error: "לא הוגדרה סיסמת עורך (EDITOR_PASSWORD) באתר" }, 503);
      if (pw && isEditor()) return json({ ok: true, role: "editor" });
      if (tpw && isTranslator()) return json({ ok: true, role: "translator" });
      return json({ error: "סיסמה שגויה" }, 401);
    }

    if (req.method === "DELETE" && path[0] === "items" && path[1]) {
      if (!isEditor()) return json({ error: "נדרשת סיסמת עורך" }, 401);
      const list = await readIndex(), id = path[1];
      await store.setJSON("index", list.filter((i) => i.id !== id));
      await store.delete("img:" + id.replace(/[^\w-]/g, ""));
      await store.delete("votes:" + id.replace(/[^\w-]/g, ""));
      await store.delete("stats:" + id.replace(/[^\w-]/g, ""));
      return json({ ok: true });
    }

    if (req.method === "POST" && path[0] === "reorder") {
      if (!isEditor()) return json({ error: "נדרשת סיסמת עורך" }, 401);
      const b = await req.json();
      need(QUEUE.includes(b.type) && Array.isArray(b.ids), "בקשה לא תקינה");
      const list = await readIndex();
      b.ids.forEach((id, k) => { const it = list.find((i) => i.id === id && i.type === b.type); if (it) it.ord = k; });
      await store.setJSON("index", list);
      return json({ ok: true });
    }

    if (req.method === "PUT" && path[0] === "items" && path[1]) {   // עריכת פריט קיים (עורכים)
      if (!isEditor()) return json({ error: "נדרשת סיסמת עורך" }, 401);
      const b = await req.json(), list = await readIndex(), idx = list.findIndex((i) => i.id === path[1]);
      need(idx >= 0, "הפריט לא נמצא");
      const old = list[idx], t = old.type, it = { ...old };
      const img = parseImg(b, it);
      fill(it, b, t, img);
      if (t === "poll") {
        const votes = (await store.get("votes:" + old.id, { type: "json" })) || [];
        need(!votes.length || (it.options.length === old.options.length && it.anon === old.anon), "אחרי שהתחילו להצביע אפשר לשנות רק את הטקסט, לא את מספר האפשרויות או את סוג הסקר");
      }
      it.upd = Date.now();
      if (img) await store.set("img:" + it.id, img.buffer.slice(img.byteOffset, img.byteOffset + img.byteLength));
      list[idx] = it;
      await store.setJSON("index", list);
      return json({ ok: true });
    }

    if (req.method === "PUT" && path[0] === "translate" && path[1]) {   // תרגום תוכן לאנגלית (מתרגמים ועורכים)
      if (!canTranslate()) return json({ error: "נדרשת סיסמת מתרגם" }, 401);
      const b = await req.json(), list = await readIndex(), it = list.find((i) => i.id === path[1]);
      need(it, "הפריט לא נמצא");
      const src = b.en || {}, en = {};
      if (TR[it.type]) for (const f of TR[it.type]) { const v = cut(src[f], f === "text" && it.type === "article" ? 12000 : 1500); if (v) en[f] = v; }
      else if (it.type === "poll") {
        const q = cut(src.question, 200), o = (it.options || []).map((_, k) => cut((src.options || [])[k], 80));
        if (q) en.question = q; if (o.some(Boolean)) en.options = o;
      } else if (it.type === "horoscope") {
        const sg = (it.signs || []).map((_, k) => ({ n: cut(((src.signs || [])[k] || {}).n, 30), t: cut(((src.signs || [])[k] || {}).t, 1500) }));
        if (sg.some((x) => x.n || x.t)) en.signs = sg;
      } else need(false, "אי אפשר לתרגם פריט כזה");
      if (Object.keys(en).length) it.en = en; else delete it.en;
      await store.setJSON("index", list);
      return json({ ok: true });
    }

    if (req.method === "POST" && path[0] === "approve" && path[1]) {
      if (!isEditor()) return json({ error: "נדרשת סיסמת עורך" }, 401);
      const end = cut((await req.json()).end, 10);
      need(ISO.test(end), "חסר תאריך סיום");
      const list = await readIndex(), it = list.find((i) => i.id === path[1] && i.type === "article");
      need(it, "הכתבה לא נמצאה");
      it.status = "approved"; it.end = end;
      await store.setJSON("index", list);
      return json({ ok: true });
    }

    if (req.method === "GET" && path[0] === "word" && path[1]) {
      const en = url.searchParams.get("lang") === "en";
      const w = decodeURIComponent(path[1]).toLowerCase().replace(/[ךםןףץ]$/, (c) => ({ ך: "כ", ם: "מ", ן: "נ", ף: "פ", ץ: "צ" })[c]);
      need(en ? EN5.test(w) : HE5.test(w), "מילה לא תקינה");
      const key = en ? "w:en:" + w : "w:" + w, cached = await store.get(key, { type: "json" });
      if (cached !== null) return json({ ok: cached });
      const ok = en ? await enCheck(w) : await milogCheck(w);
      if (ok !== null) await store.setJSON(key, ok);
      return json({ ok });
    }

    if (req.method === "GET" && path[0] === "stats" && path[1]) {
      const st = (await store.get("stats:" + path[1].replace(/[^\w-]/g, ""), { type: "json" })) || { c: {} };
      return json({ c: st.c });
    }

    if (req.method === "POST" && path[0] === "game" && path[1] && path[2] === "result") {   // תוצאת שחקן (פעם אחת למכשיר)
      const b = await req.json(), k = cut(b.k, 6), id = path[1].replace(/[^\w-]/g, "");
      need(/^[a-z0-9]{1,6}$/.test(k), "בקשה לא תקינה");
      need((await readIndex()).some((i) => i.id === id && GAMES.has(i.type)), "המשחק לא נמצא");
      const st = (await store.get("stats:" + id, { type: "json" })) || { c: {}, d: [] };
      const me = ck || crypto.randomUUID();
      if (!((dev && st.d.includes(dev)) || st.d.includes(me))) {
        st.c[k] = (st.c[k] || 0) + 1;
        if (dev) st.d.push(dev);
        st.d.push(me);
        if (st.d.length > 4000) st.d = st.d.slice(-4000);
        await store.setJSON("stats:" + id, st);
      }
      return json({ c: st.c }, 200, ck ? {} : { "Set-Cookie": `kdev=${me}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure` });
    }

    if (req.method === "POST" && path[0] === "vote" && path[1]) {
      const b = await req.json(), list = await readIndex(), poll = list.find((i) => i.id === path[1] && i.type === "poll");
      need(poll, "הסקר לא נמצא");
      const o = parseInt(b.opt);
      need(Number.isInteger(o) && o >= 0 && o < poll.options.length, "אפשרות לא תקינה");
      const name = cut(b.name, 60);
      if (!poll.anon) need(name, "נא להזין שם");
      const votes = (await store.get("votes:" + poll.id, { type: "json" })) || [];
      need(!votes.some((v) => (dev && v.d === dev) || (ck && v.c === ck)), "כבר הצבעתם בסקר הזה");
      const id = ck || crypto.randomUUID();
      votes.push({ o, n: poll.anon ? "" : name, d: dev, c: id });
      await store.setJSON("votes:" + poll.id, votes);
      return json({ ok: true }, 200, { "Set-Cookie": `kdev=${id}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure` });
    }

    if (req.method === "POST" && path[0] === "items") {
      const b = await req.json(), t = b.type;
      if (EDITOR.has(t)) { if (!isEditor()) return json({ error: "נדרשת סיסמת עורך" }, 401); }
      else need(PUBLIC.has(t), "סוג לא מוכר");
      const it = { id: crypto.randomUUID(), type: t, created: new Date().toISOString() };
      const img = parseImg(b, it);
      fill(it, b, t, img);
      if (t === "article") it.status = "pending";
      let list = await housekeep(await readIndex());
      if (t === "rec") need(list.filter((i) => i.type === "rec").length < 7, "תור ההמלצות מלא: אפשר עד 7 המלצות (היום ו-6 ימים קדימה). נסו שוב מחר");
      if (QUEUE.includes(t)) it.ord = Math.max(-1, ...list.filter((i) => qkey(i) === qkey(it)).map((i) => i.ord ?? 0)) + 1;
      if (t === "wqs") need(list.filter((i) => i.type === "wqs").length < 300, "יש יותר מדי הצעות כרגע");
      if (t === "note") need(list.filter((i) => i.type === "note").length < 120, "לוח המודעות מלא כרגע");
      if (REPLACE.has(t)) {   // החדש מחליף את הקיים
        for (const old of list.filter((i) => i.type === t)) await store.delete("votes:" + old.id);
        list = list.filter((i) => i.type !== t);
      }
      if (t === "article") need(list.filter((i) => i.status === "pending").length < 40, "יש יותר מדי כתבות שממתינות לאישור");
      if (img) await store.set("img:" + it.id, img.buffer.slice(img.byteOffset, img.byteOffset + img.byteLength));
      list.push(it);
      await store.setJSON("index", list);
      return json({ ok: true, id: it.id });
    }
    return json({ error: "לא נמצא" }, 404);
  } catch (e) {
    if (e instanceof Bad) return json({ error: e.message }, 400);
    console.error(e);
    return json({ error: "שגיאת שרת" }, 500);
  }
};
export const config = { path: "/api/*" };
