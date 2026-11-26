/**
 * @fileoverview Context-Based Atomic Event Extractor (Zero Person -> Team Hardcoding).
 * Derives category, composite entity keys (sport:gender:teamId), articleKind
 * (single_event vs roundup_multi_event vs feature_opinion), and normalized English
 * event fingerprints purely from each article's own content.
 */

import { CATEGORY_LABELS } from "./sourcesRegistry.mjs";

const SPORTS_ASCII_REGEX = /^[a-z0-9\s'-]+$/i;

/**
 * Match a concept term safely: ASCII terms <= 5 chars use regex word boundaries so
 * "nets" cannot match "tournaments"/"planets" and "heat" cannot match "cheated".
 * @param {string} text
 * @param {string} term
 * @returns {boolean}
 */
export function matchesTermSafely(text, term) {
  if (!term) return false;
  if (!/[\u0590-\u05ff]/.test(term) && SPORTS_ASCII_REGEX.test(term) && term.length <= 5) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(text);
  }
  return text.includes(term.toLowerCase());
}

/**
 * Team/club catalog purely mapping club strings to composite sport:gender:teamId keys.
 * INVARIANT: Never embed human names (coaches/players) inside club rules!
 */
const CLUB_ENTITIES = [
  { key: "football:men:tottenham", cat: "tottenham", badge: "טוטנהאם · פרמייר ליג", en: "tottenham hotspur", terms: ["טוטנהאם", "tottenham", "hotspur"] },
  { key: "football:men:maccabi_haifa", cat: "israeli-football", badge: "ליגת העל", en: "maccabi haifa", terms: ["מכבי חיפה", "maccabi haifa"] },
  { key: "football:men:maccabi_ta", cat: "israeli-football", badge: "ליגת העל", en: "maccabi tel aviv", terms: ["מכבי תל אביב", "מכבי ת\"א", "מכבי ת״א", "maccabi tel aviv"] },
  { key: "football:men:hapoel_bs", cat: "israeli-football", badge: "ליגת העל", en: "hapoel beer sheva", terms: ["הפועל באר שבע", "הפועל ב\"ש", "הפועל ב״ש", "באר שבע"] },
  { key: "football:men:beitar_jerusalem", cat: "israeli-football", badge: "ליגת העל", en: "beitar jerusalem", terms: ["בית\"ר ירושלים", "ביתר ירושלים"] },
  { key: "football:men:hapoel_jerusalem", cat: "israeli-football", badge: "ליגת העל", en: "hapoel jerusalem", terms: ["הפועל ירושלים"] },
  { key: "football:men:hapoel_ta", cat: "israeli-football", badge: "ליגת העל", en: "hapoel tel aviv", terms: ["הפועל תל אביב", "הפועל ת\"א", "הפועל ת״א"] },
  { key: "football:men:maccabi_netanya", cat: "israeli-football", badge: "ליגת העל", en: "maccabi netanya", terms: ["מכבי נתניה", "נתניה"] },
  { key: "football:men:hapoel_haifa", cat: "israeli-football", badge: "ליגת העל", en: "hapoel haifa", terms: ["הפועל חיפה"] },
  { key: "football:men:ironi_tiberias", cat: "israeli-football", badge: "ליגת העל", en: "ironi tiberias", terms: ["עירוני טבריה", "טבריה"] },
  { key: "football:men:maccabi_pt", cat: "israeli-football", badge: "ליגת העל", en: "maccabi petah tikva", terms: ["מכבי פתח תקווה", "מכבי פ\"ת", "מכבי פ״ת"] },
  { key: "football:men:hapoel_pt", cat: "israeli-football", badge: "ליגת העל", en: "hapoel petah tikva", terms: ["הפועל פתח תקווה", "הפועל פ\"ת", "הפועל פ״ת"] },
  { key: "football:men:bnei_sakhnin", cat: "israeli-football", badge: "ליגת העל", en: "bnei sakhnin", terms: ["בני סכנין", "סכנין"] },
  { key: "football:men:ironi_k8", cat: "israeli-football", badge: "ליגת העל", en: "ironi kiryat shmona", terms: ["קריית שמונה", "קרית שמונה"] },
  { key: "football:men:ms_ashdod", cat: "israeli-football", badge: "ליגת העל", en: "ashdod", terms: ["מ.ס. אשדוד", "אשדוד"] },
  { key: "football:men:bnei_reineh", cat: "israeli-football", badge: "ליגת העל", en: "bnei reineh", terms: ["בני ריינה", "ריינה"] },
  { key: "football:men:israel_nt", cat: "israeli-football", badge: "נבחרת ישראל", en: "israel national team", terms: ["נבחרת ישראל", "נבחרת הנוער", "israel national team"] },
  { key: "football:men:arsenal", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "arsenal", terms: ["ארסנל", "arsenal"] },
  { key: "football:men:liverpool", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "liverpool", terms: ["ליברפול", "liverpool", "anfield"] },
  { key: "football:men:chelsea", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "chelsea", terms: ["צ'לסי", "chelsea"] },
  { key: "football:men:man_city", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "manchester city", terms: ["מנצ'סטר סיטי", "manchester city", "man city"] },
  { key: "football:men:man_utd", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "manchester united", terms: ["מנצ'סטר יונייטד", "manchester united", "man united", "man utd"] },
  { key: "football:men:newcastle", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "newcastle", terms: ["ניוקאסל", "newcastle"] },
  { key: "football:men:aston_villa", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "aston villa", terms: ["אסטון וילה", "aston villa"] },
  { key: "football:men:real_madrid", cat: "uefa-tournaments", badge: "לה ליגה", en: "real madrid", terms: ["ריאל מדריד", "real madrid", "ברנבאו", "bernabeu"] },
  { key: "football:men:barcelona", cat: "uefa-tournaments", badge: "לה ליגה", en: "barcelona", terms: ["ברצלונה", "בארסה", "barcelona", "barca"] },
  { key: "football:men:atletico_madrid", cat: "uefa-tournaments", badge: "לה ליגה", en: "atletico madrid", terms: ["אתלטיקו מדריד", "atletico"] },
  { key: "football:men:bayern_munich", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "bayern munich", terms: ["באיירן מינכן", "באיירן", "bayern"] },
  { key: "football:men:dortmund", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "borussia dortmund", terms: ["דורטמונד", "dortmund"] },
  { key: "football:men:sporting_cp", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "sporting lisbon", terms: ["ספורטינג ליסבון", "ספורטינג", "sporting"] },
  { key: "football:men:lille", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "lille", terms: ["lille"] },
  { key: "football:men:roma", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "as roma", terms: ["רומא", "as roma", "roma"] },
  { key: "football:men:inter_milan", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "inter milan", terms: ["אינטר מילאנו", "inter milan"] },
  { key: "football:men:ac_milan", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "ac milan", terms: ["מילאן", "ac milan"] },
  { key: "football:men:juventus", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "juventus", terms: ["יובנטוס", "juventus", "juve"] },
  { key: "football:men:psg", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "psg", terms: ["פריז סן ז'רמן", "פ.ס.ז'", "psg"] },
  { key: "football:men:inter_miami", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "inter miami", terms: ["אינטר מיאמי", "inter miami"] },
  { key: "basketball:men:portland", cat: "nba", badge: "NBA", en: "portland trail blazers", terms: ["פורטלנד", "trail blazers", "blazers", "בלייזרס"] },
  { key: "basketball:men:san_antonio", cat: "nba", badge: "NBA", en: "san antonio spurs", terms: ["סן אנטוניו", "san antonio", "הספרס"] },
  { key: "basketball:men:hornets", cat: "nba", badge: "NBA", en: "charlotte hornets", terms: ["שארלוט", "הורנטס", "hornets"] },
  { key: "basketball:men:lakers", cat: "nba", badge: "NBA", en: "los angeles lakers", terms: ["לייקרס", "lakers"] },
  { key: "basketball:men:celtics", cat: "nba", badge: "NBA", en: "boston celtics", terms: ["בוסטון", "סלטיקס", "celtics"] },
  { key: "basketball:men:warriors", cat: "nba", badge: "NBA", en: "golden state warriors", terms: ["גולדן סטייט", "ווריורס", "warriors"] },
  { key: "basketball:men:nuggets", cat: "nba", badge: "NBA", en: "denver nuggets", terms: ["דנבר", "נאגטס", "nuggets"] },
  { key: "basketball:men:suns", cat: "nba", badge: "NBA", en: "phoenix suns", terms: ["פיניקס", "סאנס", "suns"] },
  { key: "basketball:men:sixers", cat: "nba", badge: "NBA", en: "philadelphia 76ers", terms: ["פילדלפיה", "סיקסרס", "76ers", "sixers"] },
  { key: "basketball:men:miami_heat", cat: "nba", badge: "NBA", en: "miami heat", terms: ["מיאמי", "miami", "heat"] },
  { key: "basketball:men:houston_rockets", cat: "nba", badge: "NBA", en: "houston rockets", terms: ["יוסטון", "houston", "rockets"] },
  { key: "basketball:men:ny_knicks", cat: "nba", badge: "NBA", en: "new york knicks", terms: ["ניקס", "knicks", "new york knicks"] },
  { key: "basketball:men:brooklyn_nets", cat: "nba", badge: "NBA", en: "brooklyn nets", terms: ["ברוקלין", "brooklyn", "nets"] },
  { key: "basketball:men:milwaukee_bucks", cat: "nba", badge: "NBA", en: "milwaukee bucks", terms: ["מילווקי", "milwaukee", "bucks"] },
  { key: "basketball:men:minnesota_timberwolves", cat: "nba", badge: "NBA", en: "minnesota timberwolves", terms: ["מינסוטה", "minnesota", "timberwolves"] },
  { key: "basketball:men:okc_thunder", cat: "nba", badge: "NBA", en: "oklahoma city thunder", terms: ["אוקלהומה", "ת'אנדר", "thunder"] },
  { key: "basketball:men:maccabi_ta_bball", cat: "euroleague", badge: "יורוליג", en: "maccabi tel aviv basketball", terms: ["מכבי ת\"א", "מכבי תל אביב"] },
  { key: "basketball:men:hapoel_ta_bball", cat: "euroleague", badge: "יורוליג", en: "hapoel tel aviv basketball", terms: ["הפועל ת\"א", "הפועל ת״א", "הפועל תל אביב"] },
];

const PLAYER_EN_MAP = [
  { id: "luca_williams_barnett", en: "luca williams-barnett", terms: ["williams-barnett", "ויליאמס-בארנט", "ווילאמס-בארנט", "וויליאמס-בארנט"] },
  { id: "deni_wolf", en: "deni wolf", terms: ["דני וולף", "danny wolf", "deni wolf"] },
  { id: "deni_avdija", en: "deni avdija", terms: ["דני אבדיה", "אבדיה", "avdija"] },
  { id: "shaquille_oneal", en: "shaquille o'neal", terms: ["שאקיל אוניל", "שאקיל", "שאק", "shaquille", "shaq"] },
  { id: "charles_barkley", en: "charles barkley", terms: ["צ'ארלס בארקלי", "בארקלי", "barkley"] },
  { id: "lebron_james", en: "lebron james", terms: ["לברון ג'יימס", "לברון", "lebron"] },
  { id: "kevin_durant", en: "kevin durant", terms: ["קווין דוראנט", "דוראנט", "durant"] },
  { id: "jaylen_brown", en: "jaylen brown", terms: ["ג'יילן בראון", "jaylen brown"] },
  { id: "luka_doncic", en: "luka doncic", terms: ["לוקה דונצ'יץ'", "דונצ'יץ'", "doncic"] },
  { id: "stephen_curry", en: "stephen curry", terms: ["סטף קרי", "סטפן קרי", "steph curry", "stephen curry"] },
  { id: "nikola_jokic", en: "nikola jokic", terms: ["ניקולה יוקיץ'", "יוקיץ'", "jokic"] },
  { id: "giannis_antetokounmpo", en: "giannis antetokounmpo", terms: ["יאניס", "giannis", "antetokounmpo"] },
  { id: "joel_embiid", en: "joel embiid", terms: ["ג'ואל אמביד", "אמביד", "embiid"] },
  { id: "damian_lillard", en: "damian lillard", terms: ["דמיאן לילארד", "לילארד", "lillard"] },
  { id: "victor_wembanyama", en: "victor wembanyama", terms: ["וומבניאמה", "וומבי", "wembanyama", "wemby"] },
  { id: "miles_bridges", en: "miles bridges", terms: ["מיקל ברידג'ס", "ברידג'ס", "bridges"] },
  { id: "ran_ben_shimon", en: "ran ben shimon", terms: ["רן בן שמעון", "בן שמעון", "רב\"ש", "ben shimon"] },
  { id: "yossi_abuksis", en: "yossi abuksis", terms: ["יוסי אבוקסיס", "אבוקסיס", "abuksis"] },
  { id: "lionel_messi", en: "lionel messi", terms: ["לאו מסי", "ליאו מסי", "מסי", "messi"] },
  { id: "bruno_fernandes", en: "bruno fernandes", terms: ["ברונו פרננדש", "פרננדש", "bruno fernandes"] },
  { id: "mauricio_pochettino", en: "mauricio pochettino", terms: ["מאוריסיו פוצ'טינו", "פוצ'טינו", "pochettino", "poch"] },
  { id: "senne_lammens", en: "senne lammens", terms: ["לאמנס", "lammens"] },
  { id: "jamal_murray", en: "jamal murray", terms: ["ג'מאל מארי", "מארי", "jamal murray"] },
  { id: "james_harden", en: "james harden", terms: ["ג'יימס הארדן", "הארדן", "harden"] },
  { id: "savinho", en: "savinho injury", terms: ["savio", "savinho", "סאביו"] },
  { id: "roberto_de_zerbi", en: "roberto de zerbi", terms: ["de zerbi", "דה זרבי"] },
];

const GENERIC_NON_CLUB_ENTITY_SLUGS = new Set([
  "nba",
  "euroleague",
  "premier_league",
  "champions_league",
  "europa_league",
  "conference_league",
  "israeli_premier_league",
  "premier_league_referees",
  "football",
  "basketball",
  "tennis",
  ...PLAYER_EN_MAP.map((p) => p.id),
]);

const CLUB_SLUG_ALIASES = {
  portland_trail_blazers: "portland",
  san_antonio_spurs: "san_antonio",
  charlotte_hornets: "hornets",
  los_angeles_lakers: "lakers",
  la_lakers: "lakers",
  boston_celtics: "celtics",
  golden_state_warriors: "warriors",
  denver_nuggets: "nuggets",
  phoenix_suns: "suns",
  philadelphia_76ers: "sixers",
  philadelphia: "sixers",
  "76ers": "sixers",
  miami: "miami_heat",
  houston: "houston_rockets",
  new_york_knicks: "ny_knicks",
  brooklyn_nets: "brooklyn_nets",
  milwaukee_bucks: "milwaukee_bucks",
  manchester_united: "man_utd",
  manchester_city: "man_city",
  tottenham_hotspur: "tottenham",
  hapoel_beer_sheva: "hapoel_bs",
  maccabi_tel_aviv: "maccabi_ta",
  hapoel_tel_aviv: "hapoel_ta",
  sporting_lisbon: "sporting_cp",
  sporting: "sporting_cp",
  bayern: "bayern_munich",
};

/**
 * Canonicalize composite `sport:gender:slug` entity keys by folding club aliases
 * and stripping generic league names or leaked player slugs.
 * WHY: Prevents Gemini from emitting player names or `"basketball:men:nba"` into
 * `entityKeys`, which previously blocked legitimate cross-outlet merges.
 * @param {string[]} [keys=[]]
 * @returns {string[]}
 */
export function canonicalizeEntityKeys(keys = []) {
  const out = new Set();
  for (const raw of keys || []) {
    if (typeof raw !== "string") continue;
    const parts = raw.trim().toLowerCase().split(":");
    if (parts.length !== 3) continue;
    const [sport, gender, slug] = parts;
    if (!slug || GENERIC_NON_CLUB_ENTITY_SLUGS.has(slug)) continue;
    const canonicalSlug = CLUB_SLUG_ALIASES[slug] || slug;
    if (GENERIC_NON_CLUB_ENTITY_SLUGS.has(canonicalSlug)) continue;
    out.add(`${sport}:${gender}:${canonicalSlug}`);
  }
  return [...out];
}

const NBA_CONTEXT_TERMS = [
  "nba",
  "דני אבדיה",
  "אבדיה",
  "avdija",
  "דני וולף",
  "שאקיל",
  "שאק",
  "בארקלי",
  "לברון",
  "lebron",
  "דוראנט",
  "durant",
  "דונצ'יץ'",
  "doncic",
  "וומבניאמה",
  "וומבי",
  "wembanyama",
  "wemby",
  "פורטלנד",
  "blazers",
  "בלייזרס",
  "לייקרס",
  "lakers",
  "בוסטון",
  "celtics",
  "ווריורס",
  "warriors",
  "נאגטס",
  "nuggets",
  "סיקסרס",
  "76ers",
  "miami heat",
  "heat",
  "ברוקלין",
  "מילווקי",
  "מינסוטה",
  "ניקס",
  "knicks",
  "סן אנטוניו",
  "הספרס",
  "san antonio",
  "הארדן",
  "harden",
  // WHY: Use multi-word "על הבאזר"/"באזר-ביטר" instead of bare "באזר", which falsely
  // matched "באזרבייג'אן" inside European football articles.
  "על הבאזר",
  "באזר-ביטר",
  "buzzer-beater",
];

const EUROLEAGUE_TERMS = [
  "יורוליג",
  "euroleague",
  "יורוקאפ",
  "eurocup",
  "פנאתינייקוס",
  "אולימפיאקוס",
  "פנרבחצ'ה",
];

/**
 * Determine whether an article covers a single event, a multi-event nightly roundup,
 * or an editorial feature/opinion piece.
 * WHY: Prevents multi-game roundup summaries (e.g., "50 pts Wemby, Murray buzzer-beater vs Boston")
 * from absorbing single-game stories about Deni Avdija or other players.
 * @param {{ headline?: string, excerpt?: string, wordCount?: number, sourceLang?: string }} article
 * @returns {"single_event" | "roundup_multi_event" | "feature_opinion"}
 */
export function detectArticleKind(article) {
  const head = (article.headline || "").toLowerCase();
  const excerpt = (article.excerpt || "").toLowerCase();
  const combined = `${head} ${excerpt}`;

  const explicitRoundupPatterns = [
    "talking points",
    "things to look out for",
    "roundup",
    "hits and misses",
    "what the first month has revealed",
    "all 30",
    "power rankings",
    "סיכום משחקי",
    "סיכום הלילה",
    "כל התוצאות",
    "ציוני המחזור",
    "open thread",
  ];
  if (explicitRoundupPatterns.some((p) => combined.includes(p))) {
    return "roundup_multi_event";
  }

  // Multi-comma NBA/match multi-clause scoreboard headlines (never split numbers like 33,000)
  const commaSegments = head.split(/(?<!\d),(?!\d)|[;|•]/).filter((s) => s.trim().length > 8);
  if (commaSegments.length >= 2) {
    // Count how many distinct players or teams appear across separate clauses
    const distinctClubsPerClause = new Set();
    for (const seg of commaSegments) {
      for (const c of CLUB_ENTITIES) {
        if (c.terms.some((t) => matchesTermSafely(seg, t))) distinctClubsPerClause.add(c.key);
      }
      for (const p of PLAYER_EN_MAP) {
        if (p.terms.some((t) => matchesTermSafely(seg, t))) distinctClubsPerClause.add(p.id);
      }
    }
    const multiTeamScoreboard =
      (head.includes("מול") && commaSegments.length >= 2 && distinctClubsPerClause.size >= 2) ||
      (commaSegments.length >= 3 && distinctClubsPerClause.size >= 3) ||
      (/\d+\s*נק/.test(commaSegments[0]) && /\d+\s*נק|סל ניצחון|הביסה/.test(commaSegments[1])) ||
      (distinctClubsPerClause.size >= 2 &&
        /טריפל דאבל|דאבל דאבל|\d[\d,]*\s*נק/.test(commaSegments[0]) &&
        /טריפל דאבל|דאבל דאבל|\d[\d,]*\s*נק|סל ניצחון|הביסה/.test(commaSegments[1]));

    if (multiTeamScoreboard) {
      return "roundup_multi_event";
    }
  }

  const editorialCues = [
    "טור דעה",
    "פרשנות",
    "ראיון",
    "ריאיון",
    "long read",
    "opinion",
    "column",
    "interview",
    "meet ",
    "what happens when",
  ];
  if (editorialCues.some((c) => head.includes(c)) && (article.wordCount || 0) >= 500) {
    return "feature_opinion";
  }

  return "single_event";
}

/**
 * Detect explicit competition/cup mentions in article text so continental tournaments
 * override a participating club's default domestic league badge.
 * WHY: English or Spanish clubs playing Champions League ties must be badged "ליגת האלופות",
 * never mislabeled "פרמייר ליג" or "לה ליגה".
 * @param {string} [text=""]
 * @returns {string}
 */
export function detectExplicitCompetitionBadge(text = "") {
  const lower = String(text || "").toLowerCase();
  if (lower.includes("ליגת האלופות") || lower.includes("champions league") || /\bucl\b/.test(lower)) {
    return "ליגת האלופות";
  }
  if (lower.includes("הליגה האירופית") || lower.includes("europa league")) {
    return "הליגה האירופית";
  }
  if (lower.includes("קונפרנס ליג") || lower.includes("conference league")) {
    return "קונפרנס ליג";
  }
  if (lower.includes("גביע המדינה")) {
    return "גביע המדינה";
  }
  if (lower.includes("הגביע האנגלי") || /\bfa cup\b/.test(lower)) {
    return "הגביע האנגלי";
  }
  return "";
}

/**
 * Pure context-based deterministic event extractor (safe fallback when Gemini is rate-limited
 * and deterministic baseline for offline Golden Tests).
 * Never encodes person -> team static assumptions.
 * @param {object} article
 * @returns {{
 *   articleKind: "single_event"|"roundup_multi_event"|"feature_opinion",
 *   sport: "football"|"basketball"|"tennis"|"other",
 *   gender: "men"|"women",
 *   category: string,
 *   categoryLabel: string,
 *   competitionBadge: string,
 *   entityKeys: string[],
 *   playerIds: string[],
 *   eventFingerprintEn: string,
 *   signalScore: number
 * }}
 */
export function extractEventDeterministic(article) {
  const headline = String(article.headline || "");
  const excerpt = String(article.excerpt || "");
  const bodySample = Array.isArray(article.contentParagraphs)
    ? article.contentParagraphs.slice(0, 2).join(" ")
    : "";
  const headAndExcerpt = `${headline} ${excerpt}`.toLowerCase();
  const fullText = `${headAndExcerpt} ${bodySample.toLowerCase()}`;

  const gender = /\b(women|wsl|nwsl)\b|נשים/i.test(headAndExcerpt) ? "women" : "men";
  const articleKind = detectArticleKind(article);

  // Determine sport cleanly from explicit feedHint or strong lexical context.
  // WHY: Check Israeli basketball / Eurobasket cues before NBA terms so Israeli stories
  // mentioning Deni Avdija's youth/Eurobasket past aren't pulled into NBA.
  const hasExplicitIsraeliOrEuroBballCues = [
    "ליגת ווינר סל",
    "ווינר סל",
    "איגוד הכדורסל",
    "יורובאסקט",
    "העתודה",
    "הפועל ירושלים",
    "היכל מנורה",
    "גליל עליון",
    "הפועל חולון",
  ].some((t) => matchesTermSafely(fullText, t));
  const hasExplicitNbaAnchor = ["nba", "פורטלנד", "blazers", "בלייזרס"].some((t) =>
    matchesTermSafely(headAndExcerpt, t)
  );

  let sport = "football";
  const isNba =
    article.feedHint === "nba" ||
    (article.feedHint !== "football" &&
      article.feedHint !== "tottenham" &&
      !(hasExplicitIsraeliOrEuroBballCues && !hasExplicitNbaAnchor) &&
      (NBA_CONTEXT_TERMS.some((t) => matchesTermSafely(headAndExcerpt, t)) ||
        ["שלשת קלאץ'", "סל הענק"].some((t) => matchesTermSafely(headAndExcerpt, t))));
  const isEuroleague = EUROLEAGUE_TERMS.some((t) => matchesTermSafely(fullText, t));
  const isIsraeliBball =
    !isNba &&
    !isEuroleague &&
    (hasExplicitIsraeliOrEuroBballCues || matchesTermSafely(fullText, "כדורסל"));

  if (isNba || isEuroleague || isIsraeliBball) {
    sport = "basketball";
  } else if (
    article.feedHint !== "football" &&
    article.feedHint !== "tottenham" &&
    ["טניס", "atp", "wta", "ווימבלדון", "רולאן גארוס", "מדורגת", "סבאלנקה"].some((t) =>
      matchesTermSafely(headAndExcerpt, t)
    )
  ) {
    sport = "tennis";
  } else if (
    article.feedHint !== "football" &&
    article.feedHint !== "tottenham" &&
    ["פורמולה 1", "formula 1", "מרתון", "אולימפיאדה", "olympic", "פוקר"].some((t) =>
      matchesTermSafely(headAndExcerpt, t)
    )
  ) {
    sport = "other";
  }

  // Extract entityKeys strictly from the current text's matched clubs in headline + excerpt
  const matchedEntities = [];
  for (const club of CLUB_ENTITIES) {
    const clubSport = club.key.split(":")[0];
    if (clubSport !== sport) continue;
    if (club.terms.some((t) => matchesTermSafely(headAndExcerpt, t))) {
      const resolvedKey = club.key.replace(/:(men|women):/, `:${gender}:`);
      matchedEntities.push({ ...club, resolvedKey });
    }
  }

  // Handle ambiguous English "Spurs" safely
  if (matchesTermSafely(headAndExcerpt, "spurs")) {
    if (sport === "basketball" || headAndExcerpt.includes("san antonio")) {
      if (!matchedEntities.some((e) => e.resolvedKey.includes("san_antonio"))) {
        matchedEntities.push({
          resolvedKey: `basketball:${gender}:san_antonio`,
          cat: "nba",
          badge: "NBA",
          en: "san antonio spurs",
        });
      }
    } else if (!matchedEntities.some((e) => e.resolvedKey.includes("tottenham"))) {
      matchedEntities.push({
        resolvedKey: `football:${gender}:tottenham`,
        cat: "tottenham",
        badge: "טוטנהאם · פרמייר ליג",
        en: "tottenham hotspur",
      });
    }
  }

  // Fallback for Tottenham feed if body confirms Spurs cleanly
  if (
    article.feedHint === "tottenham" &&
    sport === "football" &&
    matchedEntities.length === 0 &&
    (matchesTermSafely(fullText, "tottenham") || matchesTermSafely(fullText, "טוטנהאם"))
  ) {
    matchedEntities.push({
      resolvedKey: `football:${gender}:tottenham`,
      cat: "tottenham",
      badge: "טוטנהאם · פרמייר ליג",
      en: "tottenham hotspur",
    });
  }

  // Score context categories without any hardcoded person -> team bias
  let category = "global-stories";
  let competitionBadge = "חדשות ספורט";

  if (sport === "basketball") {
    if (isEuroleague) {
      category = "euroleague";
      competitionBadge = fullText.includes("יורוקאפ") ? "יורוקאפ" : "יורוליג";
    } else if (isNba) {
      category = "nba";
      competitionBadge = "NBA";
    } else {
      category = "israeli-basketball";
      competitionBadge = "ליגת ווינר סל";
    }
  } else if (sport === "tennis") {
    category = "global-stories";
    competitionBadge = "טניס עולמי";
  } else if (sport === "other") {
    category = "global-stories";
    competitionBadge = matchesTermSafely(fullText, "פורמולה 1") ? "פורמולה 1" : "ספורט עולמי";
  } else {
    // Football category detection purely from context
    const clubMatch = matchedEntities.find((e) => !e.resolvedKey.endsWith(":israel_nt"));
    const explicitNtInHeadline =
      matchesTermSafely(headAndExcerpt, "נבחרת ישראל") ||
      matchesTermSafely(headAndExcerpt, "נבחרת הנוער") ||
      (matchesTermSafely(headAndExcerpt, "נבחרת") &&
        ["מונדיאל", "יורו", "אוסטריה", "ליגת האומות", "רומניה", "מאמן הנבחרת"].some((w) =>
          headAndExcerpt.includes(w)
        ));

    if (
      matchedEntities.some((e) => e.resolvedKey.includes("tottenham")) ||
      article.feedHint === "tottenham"
    ) {
      category = "tottenham";
      competitionBadge = "טוטנהאם · פרמייר ליג";
    } else if (explicitNtInHeadline && !clubMatch) {
      category = "israeli-football";
      competitionBadge = "נבחרת ישראל";
      if (!matchedEntities.some((e) => e.resolvedKey.endsWith(":israel_nt"))) {
        matchedEntities.push({
          resolvedKey: `football:${gender}:israel_nt`,
          cat: "israeli-football",
          badge: "נבחרת ישראל",
          en: "israel national team",
        });
      }
    } else if (clubMatch) {
      category = clubMatch.cat;
      competitionBadge = clubMatch.badge;
    } else if (
      !article.isInternational &&
      ["ליגת העל", "הליגה הלאומית", "גביע המדינה", "פגרת השזרוע"].some((t) => fullText.includes(t))
    ) {
      category = "israeli-football";
      competitionBadge = "ליגת העל";
    } else if (article.isInternational || article.feedHint === "football") {
      category = "uefa-tournaments";
      if (fullText.includes("ליגת האלופות") || fullText.includes("champions league")) {
        competitionBadge = "ליגת האלופות";
      } else if (fullText.includes("פרמייר ליג") || fullText.includes("premier league")) {
        competitionBadge = "פרמייר ליג";
      } else if (fullText.includes("לה ליגה") || fullText.includes("la liga")) {
        competitionBadge = "לה ליגה";
      } else {
        competitionBadge = "כדורגל אירופי ועולמי";
      }
    }

    // Override domestic league badges whenever an explicit continental tournament or cup is named
    const explicitTournament = detectExplicitCompetitionBadge(fullText);
    if (["ליגת האלופות", "הליגה האירופית", "קונפרנס ליג"].includes(explicitTournament)) {
      if (category === "tottenham") {
        competitionBadge = `טוטנהאם · ${explicitTournament}`;
      } else if (category === "israeli-football") {
        competitionBadge = explicitTournament;
      } else {
        category = "uefa-tournaments";
        competitionBadge = explicitTournament;
      }
    } else if (
      ["גביע המדינה", "הגביע האנגלי"].includes(explicitTournament) &&
      category !== "tottenham"
    ) {
      competitionBadge = explicitTournament;
    }
  }

  // Extract player IDs
  const playerIds = [];
  const fingerprintParts = [];
  for (const e of matchedEntities) {
    if (e.en) fingerprintParts.push(e.en);
  }
  for (const p of PLAYER_EN_MAP) {
    if (p.terms.some((t) => matchesTermSafely(headAndExcerpt, t))) {
      playerIds.push(p.id);
      fingerprintParts.push(p.en);
    }
  }

  // WHY: Israeli sports headlines often write "דני" without "אבדיה" or praise "הישראלי" with
  // Shaq/Barkley while naming "אבדיה" in body paragraphs. Never confuse Deni Avdija with Deni Wolf.
  const hasDeniWolf =
    playerIds.includes("deni_wolf") ||
    headAndExcerpt.includes("דני וולף") ||
    fullText.includes("deni wolf");
  if (sport === "basketball" && !hasDeniWolf && !playerIds.includes("deni_avdija")) {
    const hasBareDeniWithAvdijaCues =
      /(?:^|[\s"״'.,:;!?-])דני(?:$|[\s"״'.,:;!?-])/.test(headAndExcerpt) &&
      ["סל הענק", "שימי", "שאק", "שאקיל", "בארקלי", "וושינגטון", "פורטלנד", "ספרס", "בלייזרס", "שלשת"].some(
        (cue) => headAndExcerpt.includes(cue)
      );
    const hasShaqBarkleyAboutAvdija =
      (playerIds.includes("shaquille_oneal") || playerIds.includes("charles_barkley")) &&
      (fullText.includes("אבדיה") || fullText.includes("avdija") || headAndExcerpt.includes("הישראלי"));
    if (hasBareDeniWithAvdijaCues || hasShaqBarkleyAboutAvdija) {
      playerIds.push("deni_avdija");
      fingerprintParts.push("deni avdija");
    }
  }

  // Add normalized English headline action/topic keywords to differentiate two events for same club
  const actionMap = [
    { token: "buzzer_beater", terms: ["buzzer", "על הבאזר", "באזר-ביטר", "הכריע", "סל ניצחון"] },
    { token: "50_points", terms: ["50 נק", "50 points", "history in 18"] },
    { token: "red_card", terms: ["אדום", "להרחיק", "red card", "red-card"] },
    { token: "injury", terms: ["פציעה", "נפצע", "hamstring", "injury", "reinjures", "התמוטט"] },
    { token: "first_training", terms: ["אימון בכורה", "עידן חדש", "שכל אחד יגיע", "first training"] },
    { token: "coach_candidate", terms: ["מועמד לאמן", "candidate"] },
    { token: "contract_offer", terms: ["חוזה", "contract", "new deal"] },
  ];
  for (const act of actionMap) {
    if (act.terms.some((t) => headAndExcerpt.includes(t))) {
      fingerprintParts.push(act.token);
    }
  }

  // Append clean English content tokens for unlisted topics
  const asciiTokens = headline
    .toLowerCase()
    .replace(/['’]s/g, "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !["with", "from", "that", "this", "what", "every", "word", "said", "over", "into", "after", "about", "makes", "deals", "puts"].includes(w));

  const fingerprintSet = new Set([...fingerprintParts, ...asciiTokens]);
  const eventFingerprintEn = [...fingerprintSet].join(" ").trim() || `${sport} ${category}`;

  const entityKeys = canonicalizeEntityKeys(matchedEntities.map((e) => e.resolvedKey));
  const signalScore = (article.wordCount || 0) >= 60 ? Math.min(100, Math.round((article.wordCount || 60) / 8)) : 10;

  return {
    articleKind,
    sport,
    gender,
    category,
    categoryLabel: CATEGORY_LABELS[category] || "חדשות ספורט",
    competitionBadge,
    entityKeys,
    playerIds,
    eventFingerprintEn,
    signalScore,
  };
}

/**
 * Batch semantic extraction via Gemini for newly ingested articles.
 * Never breaks pipeline on 503/429: returns failed items in `pendingIds` so they
 * can enter the `pending_ai` retry queue safely while fallback metadata keeps flow intact.
 * @param {object[]} articles
 * @param {string} apiKey
 * @param {string[]} modelCascade
 * @returns {Promise<{ extractedById: Map<string, object>, pendingIds: Set<string> }>}
 */
export async function extractArticleEventsWithGemini(articles, apiKey, modelCascade) {
  const extractedById = new Map();
  const pendingIds = new Set();

  if (!apiKey || !Array.isArray(articles) || articles.length === 0) {
    return { extractedById, pendingIds };
  }

  const BATCH_SIZE = 15;
  for (let start = 0; start < articles.length; start += BATCH_SIZE) {
    if (start > 0) {
      // WHY: Brief pacing between batches avoids free-tier RPM/503 spikes that push articles into pending_ai.
      await new Promise((r) => setTimeout(r, 1000));
    }
    const batch = articles.slice(start, start + BATCH_SIZE);
    const payloadItems = batch.map((art, localIdx) => ({
      i: localIdx,
      lang: art.sourceLang,
      feedHint: art.feedHint,
      headline: art.headline,
      lead: `${art.excerpt || ""} ${(art.contentParagraphs || [])[0] || ""}`.slice(0, 220),
    }));

    const prompt = `Analyze these ${payloadItems.length} sports news articles and return compact JSON strictly from each article's text (NO outdated assumptions about which club a coach or player used to be at!).
For each item return:
- "i": index
- "articleKind": "single_event" | "roundup_multi_event" (nightly scores/multi-game recap/10 talking points) | "feature_opinion"
- "sport": "football" | "basketball" | "tennis" | "other"
- "gender": "men" | "women"
- "category": one of ["tottenham","israeli-football","uefa-tournaments","israeli-basketball","euroleague","nba","global-stories"]
- "competitionBadge": short crisp Hebrew competition/club badge (e.g. "ליגת העל", "נבחרת ישראל", "טוטנהאם · פרמייר ליג", "פרמייר ליג", "לה ליגה", "ליגת האלופות", "הליגה האירופית", "NBA", "יורוליג", "ליגת ווינר סל", "טניס עולמי", "ספורט עולמי"). IMPORTANT: if the match/tie is in Champions League / UCL / Europa League / Conference League, ALWAYS use "ליגת האלופות" / "הליגה האירופית" / "קונפרנס ליג" — NEVER "פרמייר ליג" or "לה ליגה" just because an English or Spanish club is playing!
- "entityKeys": array of composite club/national-team keys formatted "{sport}:{gender}:{snake_case_team}" derived ONLY from the clubs discussed today. NEVER put league names (like nba) or player names here.
- "eventFingerprintEn": concise 6-14 word factual English summary of the exact atomic event (team names + player names + action)

Return ONLY valid JSON: { "items": [ ... ] }
Articles: ${JSON.stringify(payloadItems)}`;

    let batchOk = false;
    for (const modelName of modelCascade) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30000);
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`,
          {
            method: "POST",
            signal: ctrl.signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: "application/json", temperature: 0.1 },
            }),
          }
        );
        if (!res.ok) {
          console.warn(`  Extract batch fallback (${modelName}): HTTP ${res.status}`);
          continue;
        }

        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) continue;

        const parsed = JSON.parse(
          rawText.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim()
        );
        if (!Array.isArray(parsed?.items)) continue;

        for (const item of parsed.items) {
          const art = batch[item.i];
          if (!art) continue;
          extractedById.set(art.id, {
            articleKind: item.articleKind,
            sport: item.sport,
            gender: item.gender,
            category: CATEGORY_LABELS[item.category] ? item.category : undefined,
            competitionBadge: item.competitionBadge,
            entityKeys: Array.isArray(item.entityKeys) ? item.entityKeys : undefined,
            eventFingerprintEn: item.eventFingerprintEn,
          });
        }
        batchOk = true;
        break;
      } catch {
        // Cascade to next model
      } finally {
        clearTimeout(timer);
      }
    }

    if (!batchOk) {
      for (const art of batch) pendingIds.add(art.id);
    }
  }

  return { extractedById, pendingIds };
}
