/**
 * @fileoverview Modular SportPulse Sources Registry & Hebrew Sports Glossary.
 * Centralizes RSS/Atom feeds, scraper targets, source reliability tiers, paywall flags,
 * and dynamic Google News RSS query builder without coupling entities to people.
 */

/** Canonical Hebrew display labels for every SportCategory. */
export const CATEGORY_LABELS = {
  tottenham: "טוטנהאם",
  "uefa-tournaments": "כדורגל אירופי ועולמי",
  "israeli-football": "ליגת העל ונבחרת",
  euroleague: "יורוליג",
  nba: "NBA",
  "israeli-basketball": "כדורסל ישראלי",
  "global-stories": "ספורט עולמי",
};

/**
 * Tiered international & Israeli RSS/Atom source registry.
 * Dedicated team feeds are ordered first so overlapping BBC/Guardian/Sky articles
 * preserve team-specific context hints cleanly.
 */
export const SOURCES_REGISTRY = [
  // Layer 1: Dedicated Club Beat Sources (Tottenham Hotspur)
  {
    sourceId: "bbc",
    sourceName: "BBC Sport",
    sourceLang: "en",
    isInternational: true,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "tottenham",
    url: "https://feeds.bbci.co.uk/sport/football/teams/tottenham-hotspur/rss.xml",
    limit: 8,
  },
  {
    sourceId: "guardian",
    sourceName: "The Guardian",
    sourceLang: "en",
    isInternational: true,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "tottenham",
    url: "https://www.theguardian.com/football/tottenham-hotspur/rss",
    limit: 8,
  },
  {
    sourceId: "skysports",
    sourceName: "Sky Sports",
    sourceLang: "en",
    isInternational: true,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "tottenham",
    url: "https://www.skysports.com/rss/11675",
    limit: 8,
  },
  {
    sourceId: "cartilage",
    sourceName: "Cartilage Free Captain",
    sourceLang: "en",
    isInternational: true,
    tier: "opinion",
    isPaywalled: false,
    layer: 1,
    feedHint: "tottenham",
    url: "https://cartilagefreecaptain.sbnation.com/rss/current.xml",
    limit: 6,
  },
  {
    sourceId: "footballlondon",
    sourceName: "Football.London",
    sourceLang: "en",
    isInternational: true,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "tottenham",
    url: "https://www.football.london/tottenham-hotspur-fc/?service=rss",
    limit: 8,
  },

  // Layer 1: Israeli Core Feeds
  {
    sourceId: "walla",
    sourceName: "וואלה! ספורט",
    sourceLang: "he",
    isInternational: false,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "general",
    url: "https://rss.walla.co.il/feed/156",
    limit: 15,
  },
  {
    sourceId: "ynet",
    sourceName: "Ynet ספורט",
    sourceLang: "he",
    isInternational: false,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "general",
    url: "https://www.ynet.co.il/Integration/StoryRss3.xml",
    limit: 15,
  },

  // Layer 1: European / World Football & NBA
  {
    sourceId: "guardian",
    sourceName: "The Guardian",
    sourceLang: "en",
    isInternational: true,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "football",
    url: "https://www.theguardian.com/football/rss",
    limit: 12,
  },
  {
    sourceId: "bbc",
    sourceName: "BBC Sport",
    sourceLang: "en",
    isInternational: true,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "football",
    url: "https://feeds.bbci.co.uk/sport/football/rss.xml",
    limit: 10,
  },
  {
    sourceId: "skysports",
    sourceName: "Sky Sports",
    sourceLang: "en",
    isInternational: true,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "football",
    url: "https://www.skysports.com/rss/11095",
    limit: 8,
  },
  {
    sourceId: "espn",
    sourceName: "ESPN FC",
    sourceLang: "en",
    isInternational: true,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "football",
    url: "https://www.espn.com/espn/rss/soccer/news",
    limit: 10,
  },
  {
    sourceId: "espn",
    sourceName: "ESPN NBA",
    sourceLang: "en",
    isInternational: true,
    tier: "tier1",
    isPaywalled: false,
    layer: 1,
    feedHint: "nba",
    url: "https://www.espn.com/espn/rss/nba/news",
    limit: 8,
  },
];

/** HTML scraper outlet metadata for publishers without stable public RSS feeds. */
export const SCRAPER_SOURCES = {
  one: {
    sourceId: "one",
    sourceName: "ONE",
    sourceLang: "he",
    isInternational: false,
    tier: "tier1",
    isPaywalled: false,
    layer: 2,
    feedHint: "general",
    url: "https://www.one.co.il",
  },
  sport5: {
    sourceId: "sport5",
    sourceName: "ספורט 5",
    sourceLang: "he",
    isInternational: false,
    tier: "tier1",
    isPaywalled: false,
    layer: 2,
    feedHint: "general",
    url: "https://www.sport5.co.il",
  },
};

/** Metadata lookup table including subscription/paywall outlets such as The Athletic. */
const EXTRA_SOURCE_META = {
  theathletic: {
    sourceId: "theathletic",
    sourceName: "The Athletic",
    sourceLang: "en",
    tier: "tier1",
    isPaywalled: true,
  },
  marca: {
    sourceId: "marca",
    sourceName: "Marca",
    sourceLang: "es",
    tier: "tier2",
    isPaywalled: false,
  },
};

/**
 * Look up factual tier & paywall metadata for a publisher ID.
 * @param {string} sourceId
 * @returns {{ sourceId: string, tier: "tier1"|"tier2"|"opinion", isPaywalled: boolean }}
 */
export function getSourceMeta(sourceId) {
  if (EXTRA_SOURCE_META[sourceId]) return EXTRA_SOURCE_META[sourceId];
  if (SCRAPER_SOURCES[sourceId]) {
    return {
      sourceId,
      tier: SCRAPER_SOURCES[sourceId].tier,
      isPaywalled: SCRAPER_SOURCES[sourceId].isPaywalled,
    };
  }
  const rssMatch = SOURCES_REGISTRY.find((s) => s.sourceId === sourceId);
  if (rssMatch) {
    return {
      sourceId,
      tier: rssMatch.tier || "tier2",
      isPaywalled: Boolean(rssMatch.isPaywalled),
    };
  }
  return { sourceId, tier: "tier2", isPaywalled: false };
}

/**
 * Layer 2 helper: build a Google News RSS search feed URL for onboarding new teams/topics
 * without writing brittle site-specific HTML scrapers.
 * @param {string} query - Search query (team, league, or player name).
 * @param {"he"|"en"} [lang="he"] - Feed language/region locale.
 * @returns {string}
 */
export function buildGoogleNewsRssUrl(query, lang = "he") {
  const encoded = encodeURIComponent(String(query || "").trim());
  if (lang === "he") {
    return `https://news.google.com/rss/search?q=${encoded}&hl=he&gl=IL&ceid=IL:he`;
  }
  return `https://news.google.com/rss/search?q=${encoded}&hl=en-US&gl=US&ceid=US:en`;
}

/**
 * Canonical Hebrew transliteration glossary passed to Gemini synthesis prompts
 * so recurring names never suffer mixed-script corruption or inconsistent spelling.
 */
export const SPORTS_GLOSSARY_HE = {
  "Tottenham Hotspur": "טוטנהאם הוטספור",
  "Manchester United": "מנצ'סטר יונייטד",
  "Sporting Lisbon": "ספורטינג ליסבון",
  "Philadelphia 76ers": "פילדלפיה סיקסרס",
  "Luca Williams-Barnett": "לוקה ויליאמס-בארנט",
  "Roberto De Zerbi": "רוברטו דה זרבי",
  "Mauricio Pochettino": "מאוריסיו פוצ'טינו",
  "Victor Wembanyama": "ויקטור וומבניאמה",
  "Deni Avdija": "דני אבדיה",
  "LeBron James": "לברון ג'יימס",
  "Shaquille O'Neal": "שאקיל אוניל",
  "Charles Barkley": "צ'ארלס בארקלי",
  "Jaylen Brown": "ג'יילן בראון",
  "Ran Ben Shimon": "רן בן שמעון",
  "Maccabi Haifa": "מכבי חיפה",
  "Maccabi Tel Aviv": "מכבי תל אביב",
  "Premier League": "פרמייר ליג",
  "Champions League": "ליגת האלופות",
  "Kobe Bryant": "קובי בראיינט",
  "César Azpilicueta": "ססאר אספיליקואטה",
};
