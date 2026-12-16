/**
 * @fileoverview Zero-Hardcoding Context-Based Atomic Event Extractor.
 * Eliminates all hardcoded team rosters and player tables: structural helpers determine
 * articleKind (single_event vs roundup_multi_event vs feature_opinion), explicit competition
 * badges, and sport/gender context, while Gemini extracts clubs, people, off-topic/betting
 * flags, and atomic-event fingerprints dynamically from each article's actual text.
 */

import { CATEGORY_LABELS } from "./sourcesRegistry.mjs";
import { callGeminiJson, DEFAULT_GEMINI_MODELS } from "./geminiClient.mjs";

const SPORTS_ASCII_REGEX = /^[a-z0-9\s'-]+$/i;

/** Canonical match/news lifecycle stages used to supersede stale previews and live tickers. */
export const VALID_EVENT_PHASES = new Set([
  "pre_match",
  "live",
  "final_result",
  "aftermath",
  "general",
]);

/** Fine-grained sub-event classes separating incidents/injuries from match recaps. */
export const VALID_SUB_EVENT_TYPES = new Set([
  "match_coverage",
  "fan_violence_incident",
  "injury_report",
  "off_pitch_drama",
  "transfer_contract",
  "general_news",
]);

/** Canonical article kinds accepted from Gemini or deterministic extractors. */
export const VALID_ARTICLE_KINDS = new Set([
  "single_event",
  "roundup_multi_event",
  "feature_opinion",
]);

// WHY: Reject generic league/sport slugs if Gemini mistakenly places them inside club `entityKeys`,
// without maintaining any static player or club list.
const GENERIC_NON_CLUB_ENTITY_SLUGS = new Set([
  "nba",
  "euroleague",
  "eurocup",
  "premier_league",
  "champions_league",
  "europa_league",
  "conference_league",
  "israeli_premier_league",
  "premier_league_referees",
  "la_liga",
  "serie_a",
  "bundesliga",
  "ligue_1",
  "winner_league",
  "football",
  "soccer",
  "basketball",
  "tennis",
  "world_sport",
  "other",
]);

const STOP_WORDS_MULTI = new Set([
  "the", "and", "for", "with", "from", "that", "this", "what", "when", "where", "every",
  "word", "said", "over", "into", "after", "about", "makes", "deals", "puts", "against",
  "versus", "news", "update", "report", "reports", "how", "why", "who", "are", "was", "were",
  "של", "את", "על", "עם", "אל", "לא", "כי", "הוא", "היא", "הם", "הן", "גם", "רק", "כל",
  "אחרי", "לפני", "בין", "כך", "זה", "זאת", "אלה", "מה", "איך", "מי", "צפו", "דיווח",
  "לקראת", "בעקבות", "נגד", "מול", "עוד", "יותר", "דרך", "היום", "אתמול", "כבר", "עדיין",
  "רק", "שוב", "בדרך", "אצל", "תחת", "עד", "או", "אם",
]);

function normalizeTokenMorphology(raw = "") {
  const clean = raw
    .toLowerCase()
    .replace(/['’"״׳]/g, "");
  if (!clean) return "";
  if (/^[\u0590-\u05ff]+$/.test(clean)) {
    if (STOP_WORDS_MULTI.has(clean)) return "";
    // Strip common 2-char or 1-char Hebrew prepositions/articles cleanly without corrupting roots
    if (/^(?:מה|לה|בה|שה|ול|ומ|וב)/.test(clean) && clean.length >= 6) {
      const s2 = clean.slice(2);
      return STOP_WORDS_MULTI.has(s2) ? "" : s2;
    }
    if (/^(?:ה|ב|ל|ו|מ)/.test(clean) && clean.length >= 4) {
      const s1 = clean.slice(1);
      return STOP_WORDS_MULTI.has(s1) ? "" : s1;
    }
    return clean;
  }
  if (/^[a-z0-9_-]{3,}$/.test(clean) && !STOP_WORDS_MULTI.has(clean)) {
    return clean;
  }
  return "";
}

/**
 * Extract normalized multilingual (Hebrew + English) content tokens from sports text
 * with morphological prefix stripping and zero hardcoded club/player dictionaries.
 * WHY: Ensures offline/unextracted Hebrew articles still cluster reliably by atomic event.
 * @param {string} [text=""]
 * @returns {string[]}
 */
export function extractNormalizedContentTokens(text = "") {
  const parts = String(text || "")
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/['’"״׳]/g, "")
    .replace(/[^\u0590-\u05ffa-z0-9_\-\s]/g, " ")
    .split(/[\s-]+/)
    .filter(Boolean);

  const out = new Set();
  for (const part of parts) {
    const norm = normalizeTokenMorphology(part);
    if (norm && norm.length >= 2) {
      out.add(norm);
    }
  }
  return [...out];
}

/**
 * Match a concept term safely: ASCII terms <= 5 chars use regex word boundaries so
 * "nba" or "atp" never collide with substrings inside unrelated words.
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

// Strip generic federation/club suffix drift (`_national_team`, `_nt`, `_fc`, `_bc`, `_cf`, `_sc`)
// WHY: Prevents cross-batch Gemini slug differences (e.g. `israel` vs `israel_national_team`) from splitting identical events.
const ENTITY_SLUG_SUFFIX_RX = /_(?:national_team|nt|fc|bc|cf|sc)$/;

/**
 * Normalize composite `{sport}:{gender}:{club_slug}` entity keys by lowercasing,
 * folding hyphens/whitespace to underscores, stripping generic club/NT suffixes, and filtering generic league/sport slugs.
 * Also drops slugs matching extracted people names so player names never pollute club keys.
 * @param {string[]} [keys=[]]
 * @param {string[]} [people=[]]
 * @returns {string[]}
 */
export function canonicalizeEntityKeys(keys = [], people = []) {
  const peopleSet = new Set(
    (people || []).map((p) => String(p).trim().toLowerCase().replace(/[\s-]+/g, "_"))
  );
  const out = new Set();

  for (const raw of keys || []) {
    if (typeof raw !== "string") continue;
    const parts = raw.trim().toLowerCase().split(":");
    if (parts.length !== 3) continue;
    const sport = parts[0].replace(/[\s-]+/g, "_");
    const gender = parts[1].replace(/[\s-]+/g, "_");
    let slug = parts[2].replace(/[\s-]+/g, "_").replace(/^_+|_+$/g, "");
    const stripped = slug.replace(ENTITY_SLUG_SUFFIX_RX, "");
    if (stripped && !GENERIC_NON_CLUB_ENTITY_SLUGS.has(stripped)) {
      slug = stripped;
    }
    if (!slug || GENERIC_NON_CLUB_ENTITY_SLUGS.has(slug) || peopleSet.has(slug)) continue;
    out.add(`${sport}:${gender}:${slug}`);
  }
  return [...out];
}

/**
 * Detect explicit competition or tournament names in article text without any club->league
 * assumptions. Continental competitions take precedence over domestic league mentions so
 * Champions League matches involving Premier League/La Liga clubs receive "ליגת האלופות".
 * @param {string} [text=""]
 * @returns {string}
 */
export function detectExplicitCompetitionBadge(text = "") {
  const lower = String(text || "").toLowerCase();
  if (lower.includes("ליגת האלופות") || lower.includes("champions league") || /\bucl\b/.test(lower)) {
    return "ליגת האלופות";
  }
  if (lower.includes("ליגה האירופית") || lower.includes("europa league")) {
    return "הליגה האירופית";
  }
  if (lower.includes("קונפרנס ליג") || lower.includes("conference league")) {
    return "קונפרנס ליג";
  }
  if (lower.includes("יורוליג") || lower.includes("euroleague")) {
    return "יורוליג";
  }
  if (lower.includes("יורוקאפ") || lower.includes("eurocup")) {
    return "יורוקאפ";
  }
  if (lower.includes("גביע המדינה")) {
    return "גביע המדינה";
  }
  if (lower.includes("הגביע האנגלי") || /\bfa cup\b/.test(lower)) {
    return "הגביע האנגלי";
  }
  if (lower.includes("ליגת העל")) {
    return "ליגת העל";
  }
  if (lower.includes("נבחרת ישראל") || lower.includes("israel national team")) {
    return "נבחרת ישראל";
  }
  if (lower.includes("ליגת ווינר סל") || lower.includes("ווינר סל")) {
    return "ליגת ווינר סל";
  }
  if (lower.includes("גביע העולם") || lower.includes("world cup") || lower.includes("מונדיאל")) {
    return "גביע העולם";
  }
  if (
    lower.includes("צ'מפיונשיפ") ||
    lower.includes("צ׳מפיונשיפ") ||
    /\b(?:efl|sky bet)\s+championship\b/.test(lower) ||
    (/\bchampionship\b/.test(lower) &&
      /\b(?:efl|promotion|relegation|play-offs|table|fixture|second tier)\b/.test(lower) &&
      !/\b(nba|wnba|euroleague|eurocup|fiba|ncaa|basketball|world|conference)\b|כדורסל/.test(lower) &&
      !/\bchampionships\b/.test(lower))
  ) {
    return "צ'מפיונשיפ";
  }
  if (lower.includes("ליברטדורס") || lower.includes("libertadores")) {
    return "גביע ליברטדורס";
  }
  if (/\bmls\b/.test(lower)) {
    return "MLS";
  }
  if (lower.includes("פרמייר ליג") || lower.includes("premier league")) {
    return "פרמייר ליג";
  }
  if (lower.includes("לה ליגה") || lower.includes("la liga")) {
    return "לה ליגה";
  }
  if (/\bnba\b/.test(lower)) {
    return "NBA";
  }
  return "";
}

/**
 * Ground competition badge strictly against article text so LLM outputs can never attach
 * false Champions League, Europa League, or Premier League badges onto World Cup or Championship items.
 * @param {string} [badge=""]
 * @param {string} [text=""]
 * @param {string} [category="global-stories"]
 * @returns {string}
 */
export function validateAndNormalizeCompetitionBadge(
  badge = "",
  text = "",
  category = "global-stories"
) {
  const lower = String(text || "").toLowerCase();
  const rawExplicitBadge = detectExplicitCompetitionBadge(text);
  const explicitBadge =
    rawExplicitBadge === "צ'מפיונשיפ" && ["nba", "euroleague", "israeli-basketball"].includes(category)
      ? ""
      : rawExplicitBadge;
  const authoritativeExplicit = [
    "ליגת האלופות",
    "הליגה האירופית",
    "קונפרנס ליג",
    "גביע העולם",
    "צ'מפיונשיפ",
    "גביע ליברטדורס",
    "MLS",
  ];

  if (authoritativeExplicit.includes(explicitBadge)) {
    if (
      category === "tottenham" &&
      ["ליגת האלופות", "הליגה האירופית", "קונפרנס ליג", "הגביע האנגלי"].includes(explicitBadge)
    ) {
      return `טוטנהאם · ${explicitBadge}`;
    }
    return explicitBadge;
  }

  const trimmed = String(badge || "").trim();
  const isHallucinatedUcl =
    trimmed === "ליגת האלופות" &&
    !/(?:ליגת האלופות|champions league|\bucl\b)/i.test(lower);
  const isHallucinatedEuropa =
    trimmed === "הליגה האירופית" &&
    !/(?:ליגה האירופית|הליגה האירופית|europa league)/i.test(lower);
  const isHallucinatedConf =
    trimmed === "קונפרנס ליג" &&
    !/(?:קונפרנס ליג|conference league)/i.test(lower);

  const isHallucinatedEflChamp =
    trimmed === "צ'מפיונשיפ" &&
    ["nba", "euroleague", "israeli-basketball"].includes(category);

  if (
    isHallucinatedUcl ||
    isHallucinatedEuropa ||
    isHallucinatedConf ||
    isHallucinatedEflChamp ||
    !trimmed
  ) {
    if (explicitBadge) return explicitBadge;
    return category === "uefa-tournaments"
      ? "כדורגל אירופי ועולמי"
      : CATEGORY_LABELS[category] || "ספורט עולמי";
  }

  return trimmed;
}

/**
 * Determine whether an article covers a single event, a multi-event nightly roundup,
 * or an editorial feature/opinion piece using purely structural cues (no team/player lists).
 * WHY: Prevents multi-game roundup summaries from swallowing single-game coverage.
 * @param {{ headline?: string, excerpt?: string, wordCount?: number }} article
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
    "nba buzz",
    "latest news, including",
    "עדכוני nba",
  ];
  if (explicitRoundupPatterns.some((p) => combined.includes(p))) {
    return "roundup_multi_event";
  }

  // Multi-clause scoreboard headlines: never split inside thousands commas like "33,000".
  const commaSegments = head.split(/(?<!\d),(?!\d)|[;|•]/).filter((s) => s.trim().length > 8);
  if (commaSegments.length >= 2) {
    const statOrMatchClauseRx =
      /(?:טריפל דאבל|דאבל דאבל|\d[\d,]*\s*(?:נק'|נקודות|נק)|סל ניצחון|מול|\d+:\d+|buzzer|win|points)/;
    const matchedClauses = commaSegments.filter((seg) => statOrMatchClauseRx.test(seg));
    if (matchedClauses.length >= 2 || (commaSegments.length >= 3 && matchedClauses.length >= 1)) {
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
 * Extract numeric match progress minute/milestone from a live ticker headline so higher-minute
 * updates (e.g., "דקה 60") always beat earlier snapshots ("דקה 59").
 * @param {string} [headline=""]
 * @returns {number} Minute value (e.g., 45 for halftime, 999 for full-time), or -1 if absent.
 */
export function extractLiveMinute(headline = "") {
  const h = String(headline || "").trim();
  if (!h) return -1;
  if (/(?:(?:^|[\s(:])סיום(?:$|[\s):,])|\bfull[- ]?time\b|\bFT\b)/i.test(h)) return 999;

  const minMatch = h.match(/(?:דקה\s*(\d{1,3})(?:\+(\d{1,2}))?|(\d{1,3})(?:\+(\d{1,2}))?\s*')/i);
  if (minMatch) {
    const base = Number(minMatch[1] || minMatch[3] || 0);
    const added = Number(minMatch[2] || minMatch[4] || 0);
    return base + added;
  }

  if (/(?:^|[\s(])(?:מחצית|half[- ]?time|\bHT\b)(?:$|[\s):])/i.test(h)) return 45;

  const quarterMatch = h.match(/רבע\s*(\d)/);
  if (quarterMatch) return Number(quarterMatch[1]) * 12;

  return -1;
}

/**
 * Strip transient live-ticker markers ("דקה 59", "חי", "מחצית") and live scorelines ("4:1", "3-1")
 * so two evolving snapshots of the same ongoing match produce matching club/event tokens.
 * @param {string} [text=""]
 * @returns {string}
 */
export function stripLiveNoiseForMatchKey(text = "") {
  return String(text || "")
    .replace(/(?<![\u0590-\u05ffa-z0-9_])(?:שידור חי|חי|מחצית)(?![\u0590-\u05ffa-z0-9_])\s*:?/gi, " ")
    .replace(/דקה\s*\d{1,3}(?:\+\d{1,2})?\s*:?/gi, " ")
    .replace(/רבע\s*\d\s*:?/gi, " ")
    .replace(/\b\d{1,3}\s*[:\-]\s*\d{1,3}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// WHY: Enforce Unicode Hebrew boundaries around past-tense result verbs (allowing optional
// conjunction/relativizer prefixes `ו`/`ש`) so `ניצח` can NEVER match inside nouns like
// `ניצחון` ("להשיג ניצחון", "אחרי הניצחון"), which previously broke previews and shadowed aftermath cues.
const HE_FINAL_RESULT_VERB_RX =
  /(?<![\u0590-\u05ff])[וש]?(?:ניצחה|ניצחו|ניצח|גברה|גברו|הביסה|הביסו|הובסה|הובסו|הובס|הפסידה|הפסידו|הפסיד|סיימה בתיקו|סיימו בתיקו|הודחה|הודחו|חזרה לפסגה עם)(?![\u0590-\u05ff])/;
const EN_FINAL_RESULT_RX =
  /\b(?:defeated|beats?|win over|loss to|dumps|ends.*wait|nightmare.*debut|thrashing)\b/i;
const HE_AFTERMATH_RX =
  /(?<![\u0590-\u05ff])(?:הודה|הגיב|לאחר ההפסד|אחרי ההפסד|לאחר הניצחון|אחרי הניצחון|אחרי המשחק)(?![\u0590-\u05ff])/;
const EN_AFTERMATH_RX = /\b(?:admits|following.*loss|after.*defeat|reacts)\b/i;
const PRE_MATCH_CUE_RX =
  /(?:(?<![\u0590-\u05ff])(?:לקראת|מתכוננת|מוכן לבכורה|עשוי לפתוח|בסגל למשחק|צפוי לפתוח|באה לטיול|הדרבי.*חוזר|סופרת לאחור|תתארח אצל|תארח|יארח)(?![\u0590-\u05ff])|\b(?:preview|could miss|ahead of|prepares for|ready for debut)\b)/i;

/**
 * Detect structural match/event lifecycle phase (`live`, `final_result`, `aftermath`,
 * `pre_match`, or `general`) from headline and lead without club hardcoding.
 * WHY: Ensures finished match recaps (`1:3`) always replace stale pre-match previews
 * and mid-game live tickers (`מחצית 2`) in both cluster headers and standalone suppression.
 * @param {{ headline?: string, excerpt?: string }} article
 * @returns {"pre_match"|"live"|"final_result"|"aftermath"|"general"}
 */
export function detectEventPhase(article) {
  const head = String(article?.headline || "").trim();
  const excerpt = String(article?.excerpt || "").trim();
  const headAndLead = `${head} ${excerpt.slice(0, 140)}`;

  // 1. Live in-progress tickers detected strictly from headline markers
  if (
    /^(?:חי(?=[\s:|\-]|$)|שידור חי|דקה \d+|מחצית|רבע \d+)/i.test(head) ||
    /שידור חי/.test(head) ||
    /\((?:מחצית|דקה \d+|סיום חלקי)\)/i.test(head) ||
    /(?:^חי\s+ב[\u0590-\u05ffa-z0-9]+:|\b(?:live|ht|half[- ]?time)\b)/i.test(head)
  ) {
    return "live";
  }

  // 2. Final scorelines and bounded match-result verbs take priority over preview phrasing in quotes
  if (
    HE_FINAL_RESULT_VERB_RX.test(headAndLead) ||
    EN_FINAL_RESULT_RX.test(headAndLead) ||
    /(?:^|[\s,(])\d{1,3}:\d{1,3}(?:[\s),.]|$).*(?:על|מול|נגד|\bover\b|\bagainst\b)/i.test(head)
  ) {
    return "final_result";
  }

  // 3. Explicit post-match reaction/interview aftermath
  if (HE_AFTERMATH_RX.test(headAndLead) || EN_AFTERMATH_RX.test(headAndLead)) {
    return "aftermath";
  }

  // 4. Pre-match preview cues (including leading schedule kickoff times like "01:00: ...")
  if (/^\d{1,2}:\d{2}\s*:/.test(head) || PRE_MATCH_CUE_RX.test(headAndLead)) {
    return "pre_match";
  }

  return "general";
}

// WHY: Distinguish returning/recovered players ("התאושש מהפציעה", "חזר מפציעה") in match
// coverage from actual new injury scares, preventing game recaps from blocking clustering.
export const INJURY_RECOVERY_RX =
  /(?:התאושש מהפציעה|התאוששה מהפציעה|חזר מהפציעה|חזר מפציעה|חזרה מפציעה|שב מהפציעה|שב מפציעה|שבה מפציעה|returns? from injury|recovered from injury|back from injury)/i;
const SEVERE_NEW_INJURY_RX =
  /(?:חשש לקרע|קרע בשריר|נפצע קשה|פציעה חמורה|muscle tear|hamstring tear|ruled out)/i;

/**
 * Classify fine-grained incident sub-event type so fan violence, injuries, or off-pitch
 * controversy stay in dedicated stories rather than collapsing into match recaps.
 * @param {{ headline?: string, excerpt?: string }} article
 * @param {string} [eventPhase="general"]
 * @returns {"match_coverage"|"fan_violence_incident"|"injury_report"|"off_pitch_drama"|"transfer_contract"|"general_news"}
 */
export function detectSubEventType(article, eventPhase = "general") {
  const headlineOnly = String(article?.headline || "");
  const headAndLead = `${headlineOnly} ${String(article?.excerpt || "").slice(0, 140)}`;
  // WHY: Negated statements like "אינה מהווה עבירת שנאה או אלימות" describe legal/police policy,
  // not actual fan violence, and must stay `off_pitch_drama` to cluster cleanly with sibling outlets.
  const strippedForViolence = headAndLead.replace(
    /(?:אינה|אינו|לא|ללא)\s+(?:מהווה|נחשבת?|היתה|נרשמה)[^.!?"'\n]{0,30}אלימות/gi,
    " "
  );

  if (
    /(?:אבנים|סלעים|אוטובוס|שמשות|רימון|אלימות|מהומה|עימותים בין|התנכלו|קטטה|תקפו|תקיפה|הותקף|הותקפו|תוקפים|נדחף על ידי אוהד|shoved by fan|clashes|riot|attacked)/i.test(
      strippedForViolence
    )
  ) {
    return "fan_violence_incident";
  }
  const hasInjuryCue =
    /(?:חשש לקרע|קרע בשריר|נפצע|פציעה|ייעדר|יעדר|הפציעה של|muscle tear|hamstring|injury blow|ruled out)/i.test(
      headAndLead
    );
  const blockInjurySplit =
    INJURY_RECOVERY_RX.test(headAndLead) ||
    (eventPhase === "final_result" && !SEVERE_NEW_INJURY_RX.test(headlineOnly));
  if (hasInjuryCue && !blockInjurySplit) {
    return "injury_report";
  }
  if (
    /(?:הכפישו|ללכלך|שפל|הרגלי הבילוי|תתפטר|שריקות בוז|מתחת לחגורה|הקנטות|חקירה|משטרה|פלילי|accusation|brutal meeting)/i.test(
      headAndLead
    )
  ) {
    return "off_pitch_drama";
  }
  if (
    /(?:בונוס|כספי|חוזה|שכר|גירעון|עסקת|למכירה|מועמד לחתום|חתם רשמית|transfer plans|contract|bonus|salary|signing)/i.test(
      headAndLead
    )
  ) {
    return "transfer_contract";
  }

  if (["pre_match", "live", "final_result", "aftermath"].includes(eventPhase)) {
    return "match_coverage";
  }
  return "general_news";
}

const WORLD_FOOTBALL_BADGES = new Set([
  "לה ליגה",
  "פרמייר ליג",
  "סרייה a",
  "בונדסליגה",
  "ליגת האלופות",
  "הליגה האירופית",
  "קונפרנס ליג",
  "גביע העולם",
  "צ'מפיונשיפ",
  "הגביע האנגלי",
  "גביע ליברטדורס",
  "mls",
  "כדורגל אירופי ועולמי",
]);

// Foreign domestic & FIFA/UK tournaments that must never sit under Israeli football ("ליגת העל ונבחרת")
const STRICT_NON_ISRAELI_FOOTBALL_BADGES = new Set([
  "גביע העולם",
  "פרמייר ליג",
  "לה ליגה",
  "סרייה a",
  "בונדסליגה",
  "צ'מפיונשיפ",
  "הגביע האנגלי",
  "גביע ליברטדורס",
  "mls",
]);

const ISRAELI_FOOTBALL_BADGES = new Set([
  "ליגת העל",
  "ליגה לאומית",
  "גביע המדינה",
  "נבחרת ישראל",
]);

const ISRAELI_BASKETBALL_BADGES = new Set([
  "ליגת ווינר סל",
  "ווינר סל",
  "כדורסל ישראלי",
]);

const SCORELINE_PAIR_RX = /(?<!\d)(\d{2,3})\s*[:\-]\s*(\d{2,3})(?!\d)/g;
const NON_SCORE_UNIT_FOLLOW_RX =
  /^\s*(?:מיליון|אלף|אחוז|אחוזים|שקל|שקלים|דולר|דולרים|אירו|יורו|שעות|ימים|דקות|million|thousand|percent|%|m\b|k\b)/i;

/**
 * Detect structural basketball final/live scorelines (e.g. `84:73`, `126:130`)
 * from headline/lead text without relying on team names.
 * WHY: Mathematically excludes 24h kickoff times (`21:30`, `23:55`), football scores (`3:3`),
 * and currency/percentage ranges (`50-60 מיליון אירו`), preventing unlabelled national-team
 * basketball scores from misrouting into football categories.
 * @param {string} [text=""]
 * @returns {boolean}
 */
export function hasBasketballScoreline(text = "") {
  const str = String(text || "");
  if (!str) return false;
  SCORELINE_PAIR_RX.lastIndex = 0;
  let match;
  while ((match = SCORELINE_PAIR_RX.exec(str)) !== null) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const trailing = str.slice(match.index + match[0].length);
    if (NON_SCORE_UNIT_FOLLOW_RX.test(trailing)) continue;
    if (Math.min(a, b) >= 25 && Math.max(a, b) >= 50 && Math.max(a, b) <= 220) {
      return true;
    }
  }
  return false;
}

/**
 * Normalize resolved category so:
 * - Israeli football badges (`ליגת העל`, `ליגה לאומית`, `גביע המדינה`, `נבחרת ישראל` with football) route to `"israeli-football"`;
 * - European & World football (excluding dedicated Tottenham/Israeli football) routes to `"uefa-tournaments"`;
 * - `"NBA"` routes to `"nba"`, `"יורוליג"`/`"יורוקאפ"` route to `"euroleague"`, Israeli basketball (including basketball `נבחרת ישראל`) routes to `"israeli-basketball"`,
 *   and basketball items can never stay in football categories (`israeli-football`, `uefa-tournaments`, `tottenham`).
 * WHY: Prevents domestic Israeli leagues from leaking into `"uefa-tournaments"`, prevents basketball from leaking into football, and keeps `"global-stories"` strictly for other global sports.
 * @param {string} [sport="football"]
 * @param {string} [category="global-stories"]
 * @param {string} [competitionBadge=""]
 * @returns {string}
 */
export function normalizeStoryCategory(
  sport = "football",
  category = "global-stories",
  competitionBadge = ""
) {
  const safeCat = CATEGORY_LABELS[category] ? category : "global-stories";
  const badgeTrim = String(competitionBadge || "").trim();
  const badgeLower = badgeTrim.toLowerCase();

  if (ISRAELI_FOOTBALL_BADGES.has(badgeLower) && sport === "football" && safeCat !== "tottenham") {
    return "israeli-football";
  }
  if (sport === "football" && safeCat === "israeli-football" && STRICT_NON_ISRAELI_FOOTBALL_BADGES.has(badgeLower)) {
    return "uefa-tournaments";
  }
  if (sport === "football" && safeCat !== "tottenham" && safeCat !== "israeli-football") {
    return "uefa-tournaments";
  }
  if (badgeLower === "nba") {
    return "nba";
  }
  if (["יורוליג", "יורוקאפ"].includes(badgeTrim)) {
    return "euroleague";
  }
  if (ISRAELI_BASKETBALL_BADGES.has(badgeLower)) {
    return "israeli-basketball";
  }
  if (sport === "basketball") {
    if (badgeLower === "נבחרת ישראל" || safeCat === "israeli-basketball") {
      return "israeli-basketball";
    }
    if (safeCat === "israeli-football") {
      return "israeli-basketball";
    }
    if (safeCat === "uefa-tournaments" || safeCat === "tottenham") {
      return "global-stories";
    }
  }
  if (safeCat === "global-stories" && WORLD_FOOTBALL_BADGES.has(badgeLower)) {
    return "uefa-tournaments";
  }
  return safeCat;
}

/**
 * Pure structural deterministic event extractor (safe fallback when Gemini is unavailable
 * and baseline for offline tests). Contains ZERO hardcoded clubs or players.
 * @param {object} article
 * @returns {{
 *   articleKind: "single_event"|"roundup_multi_event"|"feature_opinion",
 *   eventPhase: "pre_match"|"live"|"final_result"|"aftermath"|"general",
 *   subEventType: "match_coverage"|"fan_violence_incident"|"injury_report"|"off_pitch_drama"|"transfer_contract"|"general_news",
 *   sport: "football"|"basketball"|"tennis"|"other",
 *   gender: "men"|"women",
 *   category: string,
 *   categoryLabel: string,
 *   competitionBadge: string,
 *   entityKeys: string[],
 *   people: string[],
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
  const eventPhase = detectEventPhase(article);
  const subEventType = detectSubEventType(article, eventPhase);

  // Classify sport purely from explicit feed hints or generic sport/league keywords (never cities/people)
  let sport = "football";
  const hasEuroleagueCues =
    article.feedHint === "euroleague" ||
    ["יורוליג", "euroleague", "יורוקאפ", "eurocup"].some((t) =>
      matchesTermSafely(fullText, t)
    );
  const hasIsraeliBballCues = [
    "ליגת ווינר סל",
    "ווינר סל",
    "איגוד הכדורסל",
    "יורובאסקט",
    "נבחרת העתודה",
    "כדורסל",
  ].some((t) => matchesTermSafely(fullText, t));

  const hasExplicitNbaCues =
    article.feedHint === "nba" ||
    (article.feedHint !== "football" &&
      article.feedHint !== "tottenham" &&
      ["nba", "על הבאזר", "באזר-ביטר", "buzzer-beater", "triple-double"].some((t) =>
        matchesTermSafely(headAndExcerpt, t)
      ));

  const isNba = hasExplicitNbaCues && !hasEuroleagueCues && !(hasIsraeliBballCues && !matchesTermSafely(headAndExcerpt, "nba"));
  const isEuroleague = hasEuroleagueCues;
  const isIsraeliBball = !isNba && !isEuroleague && (hasIsraeliBballCues || article.feedHint === "basketball");
  const isGenericBasketball =
    !isNba &&
    !isEuroleague &&
    !isIsraeliBball &&
    article.feedHint !== "football" &&
    article.feedHint !== "tottenham" &&
    hasBasketballScoreline(headAndExcerpt);

  if (isNba || isEuroleague || isIsraeliBball || isGenericBasketball) {
    sport = "basketball";
  } else if (
    article.feedHint !== "football" &&
    article.feedHint !== "tottenham" &&
    ["טניס", "atp", "wta", "ווימבלדון", "רולאן גארוס"].some((t) =>
      matchesTermSafely(headAndExcerpt, t)
    )
  ) {
    sport = "tennis";
  } else if (
    article.feedHint !== "football" &&
    article.feedHint !== "tottenham" &&
    ["פורמולה 1", "formula 1", "מרתון", "אולימפיאדה", "olympic"].some((t) =>
      matchesTermSafely(headAndExcerpt, t)
    )
  ) {
    sport = "other";
  }

  let category = "global-stories";
  let competitionBadge = "חדשות ספורט";
  const explicitBadge = detectExplicitCompetitionBadge(fullText);

  if (sport === "basketball") {
    if (isEuroleague) {
      category = "euroleague";
      competitionBadge = explicitBadge === "יורוקאפ" ? "יורוקאפ" : "יורוליג";
    } else if (isNba) {
      category = "nba";
      competitionBadge = "NBA";
    } else if (
      hasIsraeliBballCues ||
      matchesTermSafely(fullText, "ישראל") ||
      explicitBadge === "נבחרת ישראל"
    ) {
      category = "israeli-basketball";
      competitionBadge = explicitBadge || "כדורסל ישראלי";
    } else {
      category = "global-stories";
      competitionBadge = explicitBadge || "כדורסל עולמי";
    }
  } else if (sport === "tennis") {
    category = "global-stories";
    competitionBadge = "טניס עולמי";
  } else if (sport === "other") {
    category = "global-stories";
    competitionBadge = matchesTermSafely(fullText, "פורמולה 1") ? "פורמולה 1" : "ספורט עולמי";
  } else if (
    article.feedHint === "tottenham" &&
    (matchesTermSafely(fullText, "tottenham") ||
      matchesTermSafely(fullText, "spurs") ||
      matchesTermSafely(fullText, "טוטנהאם"))
  ) {
    category = "tottenham";
    competitionBadge = ["ליגת האלופות", "הליגה האירופית", "קונפרנס ליג", "הגביע האנגלי"].includes(explicitBadge)
      ? `טוטנהאם · ${explicitBadge}`
      : "טוטנהאם · פרמייר ליג";
  } else if (["ליגת האלופות", "הליגה האירופית", "קונפרנס ליג"].includes(explicitBadge)) {
    category = "uefa-tournaments";
    competitionBadge = explicitBadge;
  } else if (
    !article.isInternational &&
    ["ליגת העל", "נבחרת ישראל", "גביע המדינה"].includes(explicitBadge)
  ) {
    category = "israeli-football";
    competitionBadge = explicitBadge;
  } else if (article.isInternational || article.feedHint === "football") {
    category = "uefa-tournaments";
    competitionBadge = explicitBadge || "כדורגל אירופי ועולמי";
  }

  const contentTokens = extractNormalizedContentTokens(`${headline} ${excerpt.slice(0, 140)}`);
  const eventFingerprintEn =
    contentTokens.length > 0 ? contentTokens.join(" ") : `${sport} ${category}`;
  const signalScore =
    (article.wordCount || 0) >= 60 ? Math.min(100, Math.round((article.wordCount || 60) / 8)) : 10;

  return {
    articleKind,
    eventPhase,
    subEventType,
    sport,
    gender,
    category,
    categoryLabel: CATEGORY_LABELS[category] || "חדשות ספורט",
    competitionBadge,
    entityKeys: [],
    people: [],
    eventFingerprintEn,
    signalScore,
  };
}

/**
 * Map raw Gemini extraction items back onto their source articles strictly by immutable
 * string `id`, eliminating array/index shift bugs across batches.
 * WHY: LLMs occasionally drop or reorder items in JSON arrays; mutable integer indices `i`
 * previously caused one article's clubs/players to overwrite an adjacent article in Firestore.
 * @param {object[]} items
 * @param {object[]} batch
 * @returns {{ extractedById: Map<string, object>, pendingIds: Set<string> }}
 */
export function mapExtractionBatchItems(items, batch) {
  const extractedById = new Map();
  const pendingIds = new Set();
  if (!Array.isArray(batch) || batch.length === 0) {
    return { extractedById, pendingIds };
  }

  const batchById = new Map();
  for (const art of batch) {
    if (art?.id) batchById.set(art.id, art);
  }

  if (Array.isArray(items)) {
    for (const item of items) {
      const rawId = typeof item?.id === "string" ? item.id.trim() : "";
      const art = rawId ? batchById.get(rawId) : undefined;
      if (!art || extractedById.has(art.id)) continue;

      const people = Array.isArray(item.people)
        ? item.people.map((p) => String(p).trim().toLowerCase().replace(/[\s-]+/g, "_")).filter(Boolean)
        : [];
      const entityKeys = canonicalizeEntityKeys(
        Array.isArray(item.entityKeys) ? item.entityKeys : [],
        people
      );

      const rawCategory = CATEGORY_LABELS[item.category] ? item.category : undefined;
      const normalizedCategory = rawCategory
        ? normalizeStoryCategory(item.sport, rawCategory, item.competitionBadge)
        : undefined;

      extractedById.set(art.id, {
        isOffTopicOrBetting: Boolean(item.isOffTopicOrBetting),
        articleKind: VALID_ARTICLE_KINDS.has(item.articleKind) ? item.articleKind : undefined,
        eventPhase: VALID_EVENT_PHASES.has(item.eventPhase) ? item.eventPhase : undefined,
        subEventType: VALID_SUB_EVENT_TYPES.has(item.subEventType) ? item.subEventType : undefined,
        sport: item.sport,
        gender: item.gender,
        category: normalizedCategory,
        competitionBadge: item.competitionBadge,
        entityKeys,
        people,
        eventFingerprintEn: item.eventFingerprintEn,
      });
    }
  }

  for (const art of batch) {
    if (art?.id && !extractedById.has(art.id)) {
      pendingIds.add(art.id);
    }
  }
  return { extractedById, pendingIds };
}

/**
 * Primary dynamic semantic extraction via Gemini in paced 16-article batches keyed by immutable `id`.
 * Classifies sport, category, competition badge, off-topic/betting promo flag, canonical
 * club entityKeys, key people, and atomic-event fingerprints purely from article text.
 * Failed items return in `pendingIds` to retry incrementally via `pending_ai`.
 * @param {object[]} articles
 * @param {string} apiKey
 * @param {string[]} [modelCascade=DEFAULT_GEMINI_MODELS]
 * @param {{ breaker?: object | null }} [options]
 * @returns {Promise<{ extractedById: Map<string, object>, pendingIds: Set<string> }>}
 */
export async function extractArticleEventsWithGemini(
  articles,
  apiKey,
  modelCascade = DEFAULT_GEMINI_MODELS,
  { breaker = null } = {}
) {
  const extractedById = new Map();
  const pendingIds = new Set();

  if (!apiKey || !Array.isArray(articles) || articles.length === 0) {
    // WHY: Never allow missing API keys (e.g., cron runs without secret) to silently mark
    // unextracted articles as "done" in raw_articles; keep them in pendingIds instead.
    if (Array.isArray(articles)) {
      for (const art of articles) {
        if (art?.id) pendingIds.add(art.id);
      }
    }
    return { extractedById, pendingIds };
  }

  const BATCH_SIZE = 16;
  let quotaExhausted = false;
  let consecutiveOverloads = 0;
  for (let start = 0; start < articles.length; start += BATCH_SIZE) {
    if (quotaExhausted || breaker?.isOpen()) {
      for (const art of articles.slice(start, start + BATCH_SIZE)) {
        if (art?.id) pendingIds.add(art.id);
      }
      continue;
    }
    if (start > 0) {
      // WHY: 1.2s pacing between 16-article batches halves request volume and smooths free-tier RPM spikes.
      await new Promise((r) => setTimeout(r, 1200));
      if (breaker?.isOpen()) {
        for (const art of articles.slice(start, start + BATCH_SIZE)) {
          if (art?.id) pendingIds.add(art.id);
        }
        continue;
      }
    }

    const batch = articles.slice(start, start + BATCH_SIZE);
    const payloadItems = batch.map((art) => ({
      id: art.id,
      lang: art.sourceLang,
      feedHint: art.feedHint,
      headline: art.headline,
      lead: `${art.excerpt || ""} ${(art.contentParagraphs || [])[0] || ""}`.slice(0, 260),
    }));

    const prompt = `Analyze these ${payloadItems.length} sports news articles strictly from each article's own text (make NO outdated assumptions about where a player or coach used to play!).
Copy "id" VERBATIM from each input item (never renumber, truncate, or invent IDs).

Return valid JSON: { "items": [ ... ] }
For each item return:
- "id": exact string id copied verbatim from input
- "isOffTopicOrBetting": boolean (true ONLY for betting odds, Winner/Toto odds promos, quizzes, TV/culture/lifestyle fluff, or non-sports content)
- "articleKind": "single_event" | "roundup_multi_event" (ONLY when covering 2+ DIFFERENT matches; a single-match recap noting a 3-match winless streak is STILL "single_event"!) | "feature_opinion"
- "eventPhase": "pre_match" | "live" (in-progress ticker) | "final_result" | "aftermath" | "general"
- "subEventType": "match_coverage" | "fan_violence_incident" | "injury_report" | "off_pitch_drama" | "transfer_contract" | "general_news"
- "sport": "football" | "basketball" | "tennis" | "other"
- "gender": "men" | "women"
- "category": strictly one of ["tottenham","israeli-football","uefa-tournaments","israeli-basketball","euroleague","nba","global-stories"].
  * Use "tottenham" ONLY if the article is genuinely about Tottenham Hotspur! Never assign "tottenham" to Chelsea, Man Utd, or Arsenal news even if feedHint="tottenham".
  * Use "uefa-tournaments" for ALL European & World Football (Premier League, La Liga, Serie A, Bundesliga, Champions/Europa/Conference League, MLS, Copa Libertadores, World Cup — every football story NOT Tottenham or Israeli football)!
  * Use "israeli-football" ONLY for Israeli domestic football (Ligat HaAl, Liga Leumit, State Cup) or the Israel National Team — NEVER for foreign national teams or World Cup matches not involving Israel!
  * Use "global-stories" ONLY for non-football, non-basketball global sports (Formula 1, Tennis, MMA/UFC, WWE, Athletics, Olympics) — NEVER for Premier League or La Liga!
  * Israeli football clubs in Europa/Conference League may use "uefa-tournaments" or "israeli-football" consistently with the competitionBadge.
- "competitionBadge": crisp Hebrew label of the ACTUAL competition covered today (e.g. "ליגת האלופות", "הליגה האירופית", "קונפרנס ליג", "פרמייר ליג", "לה ליגה", "ליגת העל", "נבחרת ישראל", "טוטנהאם · פרמייר ליג", "NBA", "יורוליג", "ליגת ווינר סל", "טניס עולמי", "ספורט עולמי").
  * CRITICAL: For Champions League / UCL / Europa League / Conference League ties, ALWAYS use "ליגת האלופות" / "הליגה האירופית" / "קונפרנס ליג" — NEVER "פרמייר ליג", "לה ליגה", or "NBA"!
- "entityKeys": array of composite club/national-team slugs "{sport}:{gender}:{snake_case_club}" derived ONLY from clubs/national teams explicitly discussed (use standard English club names such as "man_utd", "sporting_cp", "barcelona", "portland_trail_blazers", "philadelphia_76ers", "hapoel_beer_sheva"). NEVER include league names ("nba") or people names here!
- "people": array of lowercase snake_case key players/coaches mentioned (e.g. ["deni_avdija", "shaquille_oneal", "mauricio_pochettino", "lebron_james"]).
- "eventFingerprintEn": concise 8-14 word factual English atomic-event summary (clubs + people + specific match/interview/event).

Articles: ${JSON.stringify(payloadItems)}`;

    const res = await callGeminiJson({
      prompt,
      apiKey,
      modelCascade,
      timeoutMs: 15000,
      temperature: 0.1,
      label: "Extract",
      breaker,
    });

    if (res.ok) {
      consecutiveOverloads = 0;
    } else if (!breaker && res.overloaded) {
      consecutiveOverloads += 1;
    }

    if (res.rateLimited || res.circuitOpen || (!breaker && consecutiveOverloads >= 2)) {
      // WHY: Circuit-break remaining batches on HTTP 429 or consecutive 503/timeout overloads
      // so Extract queues remaining items as pending_ai instead of burning the 220s watchdog.
      quotaExhausted = true;
    }

    if (res.ok && Array.isArray(res.data?.items)) {
      const mapped = mapExtractionBatchItems(res.data.items, batch);
      for (const [id, ext] of mapped.extractedById.entries()) {
        extractedById.set(id, ext);
      }
      for (const id of mapped.pendingIds) {
        pendingIds.add(id);
      }
    } else {
      for (const art of batch) pendingIds.add(art.id);
    }
  }

  return { extractedById, pendingIds };
}
