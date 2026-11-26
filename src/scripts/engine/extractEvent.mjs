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
  { key: "football:men:maccabi_ta", cat: "israeli-football", badge: "ליגת העל", en: "maccabi tel aviv", terms: ["מכבי תל אביב", "מכבי ת\"א", "maccabi tel aviv"] },
  { key: "football:men:hapoel_bs", cat: "israeli-football", badge: "ליגת העל", en: "hapoel beer sheva", terms: ["הפועל באר שבע", "הפועל ב\"ש", "באר שבע"] },
  { key: "football:men:beitar_jerusalem", cat: "israeli-football", badge: "ליגת העל", en: "beitar jerusalem", terms: ["בית\"ר ירושלים", "ביתר ירושלים"] },
  { key: "football:men:hapoel_jerusalem", cat: "israeli-football", badge: "ליגת העל", en: "hapoel jerusalem", terms: ["הפועל ירושלים"] },
  { key: "football:men:bnei_sakhnin", cat: "israeli-football", badge: "ליגת העל", en: "bnei sakhnin", terms: ["בני סכנין", "סכנין"] },
  { key: "football:men:ironi_k8", cat: "israeli-football", badge: "ליגת העל", en: "ironi kiryat shmona", terms: ["קריית שמונה", "קרית שמונה"] },
  { key: "football:men:israel_nt", cat: "israeli-football", badge: "נבחרת ישראל", en: "israel national team", terms: ["נבחרת ישראל", "נבחרת הנוער", "israel national team"] },
  { key: "football:men:arsenal", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "arsenal", terms: ["ארסנל", "arsenal"] },
  { key: "football:men:liverpool", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "liverpool", terms: ["ליברפול", "liverpool", "anfield"] },
  { key: "football:men:chelsea", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "chelsea", terms: ["צ'לסי", "chelsea"] },
  { key: "football:men:man_city", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "manchester city", terms: ["מנצ'סטר סיטי", "manchester city", "man city"] },
  { key: "football:men:man_utd", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "manchester united", terms: ["מנצ'סטר יונייטד", "manchester united", "man utd"] },
  { key: "football:men:newcastle", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "newcastle", terms: ["ניוקאסל", "newcastle"] },
  { key: "football:men:aston_villa", cat: "uefa-tournaments", badge: "פרמייר ליג", en: "aston villa", terms: ["אסטון וילה", "aston villa"] },
  { key: "football:men:real_madrid", cat: "uefa-tournaments", badge: "לה ליגה", en: "real madrid", terms: ["ריאל מדריד", "real madrid", "ברנבאו", "bernabeu"] },
  { key: "football:men:barcelona", cat: "uefa-tournaments", badge: "לה ליגה", en: "barcelona", terms: ["ברצלונה", "בארסה", "barcelona", "barca"] },
  { key: "football:men:psg", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "psg", terms: ["פריז סן ז'רמן", "פ.ס.ז'", "psg"] },
  { key: "football:men:inter_miami", cat: "uefa-tournaments", badge: "כדורגל אירופי ועולמי", en: "inter miami", terms: ["אינטר מיאמי", "inter miami"] },
  { key: "basketball:men:portland", cat: "nba", badge: "NBA", en: "portland trail blazers", terms: ["פורטלנד", "trail blazers", "blazers"] },
  { key: "basketball:men:san_antonio", cat: "nba", badge: "NBA", en: "san antonio spurs", terms: ["סן אנטוניו", "san antonio"] },
  { key: "basketball:men:hornets", cat: "nba", badge: "NBA", en: "charlotte hornets", terms: ["שארלוט", "הורנטס", "hornets"] },
  { key: "basketball:men:lakers", cat: "nba", badge: "NBA", en: "los angeles lakers", terms: ["לייקרס", "lakers"] },
  { key: "basketball:men:celtics", cat: "nba", badge: "NBA", en: "boston celtics", terms: ["בוסטון", "סלטיקס", "celtics"] },
  { key: "basketball:men:warriors", cat: "nba", badge: "NBA", en: "golden state warriors", terms: ["גולדן סטייט", "ווריורס", "warriors"] },
  { key: "basketball:men:nuggets", cat: "nba", badge: "NBA", en: "denver nuggets", terms: ["דנבר", "נאגטס", "nuggets"] },
  { key: "basketball:men:suns", cat: "nba", badge: "NBA", en: "phoenix suns", terms: ["פיניקס", "סאנס", "suns"] },
  { key: "basketball:men:sixers", cat: "nba", badge: "NBA", en: "philadelphia 76ers", terms: ["פילדלפיה", "76ers", "sixers"] },
  { key: "basketball:men:maccabi_ta_bball", cat: "euroleague", badge: "יורוליג", en: "maccabi tel aviv basketball", terms: ["מכבי ת\"א", "מכבי תל אביב"] },
];

const PLAYER_EN_MAP = [
  { id: "luca_williams_barnett", en: "luca williams-barnett", terms: ["williams-barnett", "ויליאמס-בארנט", "ווילאמס-בארנט", "וויליאמס-בארנט"] },
  { id: "deni_avdija", en: "deni avdija", terms: ["דני אבדיה", "אבדיה", "avdija"] },
  { id: "victor_wembanyama", en: "victor wembanyama", terms: ["וומבניאמה", "וומבי", "wembanyama", "wemby"] },
  { id: "miles_bridges", en: "miles bridges", terms: ["מיקל ברידג'ס", "ברידג'ס", "bridges"] },
  { id: "ran_ben_shimon", en: "ran ben shimon", terms: ["רן בן שמעון", "בן שמעון", "רב\"ש", "ben shimon"] },
  { id: "yossi_abuksis", en: "yossi abuksis", terms: ["יוסי אבוקסיס", "אבוקסיס", "abuksis"] },
  { id: "lionel_messi", en: "lionel messi", terms: ["לאו מסי", "ליאו מסי", "מסי", "messi"] },
  { id: "bruno_fernandes", en: "bruno fernandes", terms: ["ברונו פרננדש", "פרננדש", "bruno fernandes"] },
  { id: "jamal_murray", en: "jamal murray", terms: ["ג'מאל מארי", "מארי", "jamal murray"] },
  { id: "james_harden", en: "james harden", terms: ["ג'יימס הארדן", "הארדן", "harden"] },
  { id: "savinho", en: "savinho injury", terms: ["savio", "savinho", "סאביו"] },
  { id: "roberto_de_zerbi", en: "roberto de zerbi", terms: ["de zerbi", "דה זרבי"] },
];

const NBA_CONTEXT_TERMS = [
  "nba",
  "דני אבדיה",
  "אבדיה",
  "avdija",
  "וומבניאמה",
  "וומבי",
  "wembanyama",
  "wemby",
  "פורטלנד",
  "blazers",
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
  "ניקס",
  "knicks",
  "סן אנטוניו",
  "san antonio",
  "הארדן",
  "harden",
  "באזר",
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

  // Multi-comma NBA/match multi-clause scoreboard headlines: e.g. "50 נק' לוומבניאמה, סל ניצחון למארי מול בוסטון..."
  const commaSegments = head.split(/[,;|•]/).filter((s) => s.trim().length > 8);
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
      (/\d+\s*נק/.test(commaSegments[0]) && /\d+\s*נק|סל ניצחון|הביסה/.test(commaSegments[1]));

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

  // Determine sport cleanly from explicit feedHint or strong lexical context
  let sport = "football";
  const isNba =
    article.feedHint === "nba" ||
    (article.feedHint !== "football" &&
      article.feedHint !== "tottenham" &&
      NBA_CONTEXT_TERMS.some((t) => matchesTermSafely(headAndExcerpt, t)));
  const isEuroleague = EUROLEAGUE_TERMS.some((t) => matchesTermSafely(fullText, t));
  const isIsraeliBball =
    !isNba &&
    !isEuroleague &&
    ["ליגת ווינר סל", "ווינר סל", "איגוד הכדורסל", "כדורסל", "היכל מנורה", "גליל עליון", "הפועל חולון"].some(
      (t) => matchesTermSafely(fullText, t)
    );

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

  // Add normalized English headline action/topic keywords to differentiate two events for same club
  const actionMap = [
    { token: "buzzer_beater", terms: ["buzzer", "באזר", "הכריע", "סל ניצחון"] },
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

  const entityKeys = [...new Set(matchedEntities.map((e) => e.resolvedKey))];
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
- "competitionBadge": short crisp Hebrew competition/club badge (e.g. "ליגת העל", "נבחרת ישראל", "טוטנהאם · פרמייר ליג", "פרמייר ליג", "לה ליגה", "ליגת האלופות", "NBA", "יורוליג", "ליגת ווינר סל", "טניס עולמי", "ספורט עולמי")
- "entityKeys": array of composite keys formatted "{sport}:{gender}:{snake_case_team}" derived ONLY from what the article talks about today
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
        if (!res.ok) continue;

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
