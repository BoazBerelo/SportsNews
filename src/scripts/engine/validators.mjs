/**
 * @fileoverview Guards & Validators for SportPulse Core Engine.
 * Enforces Hebrew script hygiene, real publication timestamp extraction,
 * frozen firstSeenAt locks (stopping homepage scrapers from faking freshness),
 * off-topic/promo rejection, and current story schema checks.
 */

/** Legacy 12h interval constant kept exported for backward-compatible callers/tests. */
export const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
/**
 * Breaking-news retention window (24h) before recaps/articles expire from Firestore & feeds.
 * WHY: A strict 12h TTL expired overnight US NBA recaps (03:00-06:00 UTC) during afternoon
 * European football peaks before the next NBA slate began (18:00+ UTC), starving the NBA vertical;
 * live match tickers still expire strictly at 2.5h via `MAX_LIVE_TICKER_AGE_MS`.
 */
export const BREAKING_NEWS_TTL_MS = 24 * 60 * 60 * 1000;
/** Maximum retention window (72h) for magazine/feature stories and CDN feeds. */
export const MAX_STORY_AGE_MS = 3 * 24 * 60 * 60 * 1000;

const CJK_REGEX = /[\u3000-\u9fff\uff00-\uffef]/;
const ARABIC_REGEX = /[\u0600-\u06ff]/;
const CYRILLIC_REGEX = /[\u0400-\u04ff]/;
// WHY: Catches any unexpected non-Hebrew, non-Latin letter (Thai, Devanagari, Greek, etc.) that slipped out of translation.
const FOREIGN_SCRIPT_LETTER_REGEX = /(?!\p{Script=Hebrew})(?!\p{Script=Latin})\p{L}/u;
// WHY: Catches broken model outputs like "אספיליקueta" while still allowing standalone acronyms like "NBA" or "ב-NBA".
const MIXED_SCRIPT_INSIDE_WORD_REGEX = /[\u0590-\u05ff][a-zA-Z]|[a-zA-Z][\u0590-\u05ff]/;
// WHY: Catches accidental missing spaces between numbers and Hebrew words (e.g. "500ערי").
const GLUED_DIGIT_HEBREW_REGEX = /\d[\u0590-\u05ff]{2,}/;

// WHY: Israeli Winner/Toto betting-odds promos and quiz fillers publish under regular article URLs
// and must be dropped at ingestion so commercial odds never pollute sports journalism.
const PROMO_OR_NOISE_PATTERNS = [
  "סובב כנרת",
  "תוכן מקודם",
  "תוכן שיווקי",
  "תוכן גולשים",
  "בשיתוף",
  "קופון",
  "חנות הספורט",
  "ספורטאי השבוע",
  "לרכישת כרטיסים",
  "הרשמה למרתון",
  "נסגרה ההרשמה",
  "כעת בערוץ one",
  "היחס ב-winner",
  "היחס בווינר",
  "היחס לניצחון",
  "כל היחסים בפנים",
  "יחסי ההימורים",
  "יחסי הימורים",
  "בווינר:",
  "בווינר ",
  "במועצה רואים",
  "המועצה להסדר ההימורים",
  "הימורים:",
  "betting odds",
  "odds to win",
  "who am i?",
  "today's other quizzes",
  "football daily quiz",
  "former bbc radio presenter",
  "tottenham hotspur news",
  "news and links",
  "daily links",
  "promo code",
  "kalshi",
  "tickets for this weekend",
  "how to get tickets",
  "last-minute tickets",
];

const NON_SPORTS_URL_SEGMENTS = [
  "/tv-and-radio/",
  "/culture/",
  "/film/",
  "/music/",
  "/books/",
  "/stage/",
  "/lifeandstyle/",
  "/fashion/",
  "/artanddesign/",
  "/politics/",
  "/money/",
];

const NON_FOOTBALL_TERMS = [
  "star trek",
  "patrick stewart",
  "marina sirtis",
  "william shatner",
  "eastenders",
  "cricket",
  "second odi",
  "test match",
  "innings",
  "wicket",
  "rugby league",
  "lpga",
  "pga tour",
  "lindy duncan",
];

/**
 * Validate Hebrew output string for CJK/Arabic/Cyrillic artifacts or mid-word Latin corruption.
 * Allows clean acronyms/terms such as NBA, WSL, Tier 1, or hyphenated ב-NBA.
 * @param {string} text
 * @returns {{ valid: boolean, issues: string[] }}
 */
export function validateHebrewText(text = "") {
  const str = String(text || "");
  const issues = [];
  if (CJK_REGEX.test(str)) {
    issues.push("contains stray CJK/fullwidth characters");
  }
  if (ARABIC_REGEX.test(str)) {
    issues.push("contains stray Arabic characters inside Hebrew text");
  }
  if (CYRILLIC_REGEX.test(str)) {
    issues.push("contains stray Cyrillic characters inside Hebrew text");
  }
  if (FOREIGN_SCRIPT_LETTER_REGEX.test(str)) {
    issues.push("contains stray non-Hebrew/non-Latin script letters");
  }
  if (MIXED_SCRIPT_INSIDE_WORD_REGEX.test(str)) {
    issues.push("contains mixed Latin/Hebrew characters glued inside a single token");
  }
  if (GLUED_DIGIT_HEBREW_REGEX.test(str)) {
    issues.push("contains digits glued directly to Hebrew letters without whitespace");
  }
  return { valid: issues.length === 0, issues };
}

/**
 * Deterministically strip stray non-Hebrew/non-Latin letters (CJK, Arabic, Cyrillic, Thai, etc.),
 * separate glued digits from Hebrew words (e.g. "500ערי" -> "500 ערי"), and collapse repeated whitespace.
 * @param {string} text
 * @returns {string}
 */
export function sanitizeHebrewText(text = "") {
  return String(text || "")
    .replace(/[\u3000-\u9fff\uff00-\uffef]+/gu, "")
    .replace(/(?:(?!\p{Script=Hebrew})(?!\p{Script=Latin})\p{L})+/gu, "")
    .replace(/(\d)([\u0590-\u05ff]{2,})/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extract real article publication timestamp (ms) from HTML metadata (JSON-LD & OpenGraph).
 * WHY: Homepages scraped directly (ONE, Sport5) lack RSS pubDate; parsing article HTML
 * prevents yesterday's leftover links from posing as "published right now".
 * @param {string} html
 * @returns {number | null}
 */
export function extractTruePublishedTimestamp(html = "") {
  if (!html || typeof html !== "string") return null;

  const parseCandidateDate = (raw) => {
    if (!raw || typeof raw !== "string") return null;
    const ms = new Date(raw.trim()).getTime();
    // Guard against bogus epoch dates before 2020 or absurdly far in the future
    if (!Number.isFinite(ms) || ms < 1577836800000 || ms > Date.now() + 86400000) {
      return null;
    }
    return ms;
  };

  // 1. Check standard meta tags (article:published_time, pubdate, publishdate, date)
  const metaPatterns = [
    /<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']article:published_time["']/i,
    /<meta[^>]+name=["'](?:pubdate|publishdate|publish-date|datePublished|date)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["'](?:pubdate|publishdate|publish-date|datePublished|date)["']/i,
  ];
  for (const rx of metaPatterns) {
    const m = html.match(rx);
    if (m?.[1]) {
      const ts = parseCandidateDate(m[1]);
      if (ts !== null) return ts;
    }
  }

  // 2. Check JSON-LD datePublished / dateCreated
  const jsonLdDateRegex = /"(?:datePublished|dateCreated)"\s*:\s*"([^"]+)"/gi;
  let match;
  while ((match = jsonLdDateRegex.exec(html)) !== null) {
    const ts = parseCandidateDate(match[1]);
    if (ts !== null) return ts;
  }

  // 3. Check <time datetime="...">
  const timeMatch = html.match(/<time[^>]+datetime=["']([^"']+)["']/i);
  if (timeMatch?.[1]) {
    const ts = parseCandidateDate(timeMatch[1]);
    if (ts !== null) return ts;
  }

  return null;
}

/**
 * Resolve final canonical article timestamp safely.
 * Priority: explicit HTML datePublished -> explicit RSS pubDate -> frozen firstSeenAt -> now.
 * Caps timestamps to `now` so timezone misconfigurations cannot push future-dated stories.
 * @param {{ rssTs?: number|null, htmlTs?: number|null, firstSeenAt?: number|null, now?: number }} params
 * @returns {number}
 */
export function resolveArticleTimestamp({
  rssTs = null,
  htmlTs = null,
  firstSeenAt = null,
  now = Date.now(),
}) {
  const valid = (v) => (typeof v === "number" && Number.isFinite(v) && v > 1577836800000 ? v : null);
  const chosen = valid(htmlTs) ?? valid(rssTs) ?? valid(firstSeenAt) ?? now;
  return Math.min(chosen, now);
}

/**
 * Detect promotional filler, TV/culture articles, betting odds, or thin stubs.
 * @param {string} [url=""]
 * @param {string} [text=""]
 * @param {number} [wordCount=999]
 * @returns {boolean}
 */
export function isOffTopicOrPromo(url = "", text = "", wordCount = 999) {
  const lowerUrl = String(url || "").toLowerCase();
  if (NON_SPORTS_URL_SEGMENTS.some((seg) => lowerUrl.includes(seg))) return true;

  const lowerText = String(text || "").toLowerCase();
  if (PROMO_OR_NOISE_PATTERNS.some((term) => lowerText.includes(term))) return true;
  if (NON_FOOTBALL_TERMS.some((term) => lowerText.includes(term))) return true;

  if (typeof wordCount === "number" && wordCount > 0 && wordCount < 60) {
    return true;
  }
  return false;
}

/**
 * Validate a serialized Story object against the Data Contract before saving.
 * @param {object} story
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateStoryContract(story) {
  const errors = [];
  if (!story || typeof story !== "object") {
    return { valid: false, errors: ["story is not an object"] };
  }
  for (const field of ["id", "headline", "summary", "category", "storyType"]) {
    if (!story[field] || typeof story[field] !== "string") {
      errors.push(`missing or invalid string field: ${field}`);
    }
  }
  if (
    story.articleKind !== undefined &&
    !["single_event", "roundup_multi_event", "feature_opinion"].includes(story.articleKind)
  ) {
    errors.push(`invalid articleKind enum: ${story.articleKind}`);
  }
  if (!Array.isArray(story.articles) || story.articles.length === 0) {
    errors.push("story.articles must be a non-empty array");
  }
  if (typeof story.pubDateTimestamp !== "number" || !Number.isFinite(story.pubDateTimestamp)) {
    errors.push("missing numeric pubDateTimestamp");
  }
  const headCheck = validateHebrewText(story.headline);
  if (!headCheck.valid) {
    errors.push(`headline validation failed: ${headCheck.issues.join(", ")}`);
  } else if (typeof story.headline === "string" && story.headline && !/[\u0590-\u05ff]/.test(story.headline)) {
    errors.push("headline missing required Hebrew characters");
  }
  const sumCheck = validateHebrewText(story.summary);
  if (!sumCheck.valid) {
    errors.push(`summary validation failed: ${sumCheck.issues.join(", ")}`);
  } else if (typeof story.summary === "string" && story.summary && !/[\u0590-\u05ff]/.test(story.summary)) {
    errors.push("summary missing required Hebrew characters");
  }
  return { valid: errors.length === 0, errors };
}
