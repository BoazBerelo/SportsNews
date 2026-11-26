/** Supported top-level feed categories across SportPulse. */
export type SportCategory =
  | "all"
  | "tottenham"
  | "israeli-football"
  | "european-football"
  | "uefa-tournaments"
  | "israeli-basketball"
  | "euroleague"
  | "nba"
  | "global-stories";

/** Classification distinguishing magazine depth features from fast breaking updates. */
export type StoryType = "story" | "breaking";

/** Factual editorial source reliability tier (never synthetic AI percentages). */
export type SourceTier = "tier1" | "tier2" | "opinion";

/** Structural classification used to block nightly roundups from swallowing single games. */
export type ArticleKind =
  | "single_event"
  | "roundup_multi_event"
  | "feature_opinion";

/** Individual source article attached to a unified clustered story card. */
export interface SourceArticle {
  /** Deterministic hashed identifier derived from sourceId and canonical URL. */
  id?: string;
  /** Canonical outlet identifier mapped in sourcesRegistry. */
  sourceId:
    | "sport5"
    | "one"
    | "walla"
    | "ynet"
    | "theathletic"
    | "espn"
    | "bbc"
    | "marca"
    | "guardian"
    | "footballlondon"
    | "skysports"
    | "cartilage";
  /** Human-readable publisher name. */
  sourceName: string;
  /** Original article language code. */
  sourceLang: "he" | "en" | "es";
  /** Factual source tier indicator used by UI badges. */
  sourceTier?: SourceTier;
  /** True when the original publisher requires a paid subscription. */
  isPaywalled?: boolean;
  /** Headline of this individual source article. */
  headline: string;
  /** Short lead excerpt from the source article. */
  excerpt: string;
  /** Reporter or columnist name if detected. */
  author?: string;
  /** Formatted local Israel publication time string (HH:MM). */
  publishedAt: string;
  /** Real epoch timestamp (ms) resolved from RSS/HTML/firstSeenAt. */
  pubDateTimestamp?: number;
  /** Canonical link back to the original publisher article. */
  originalUrl?: string;
  /** Concise Hebrew angle note explaining what this source emphasizes. */
  takeaway?: string;
  /** Extracted plain paragraphs used by the reader modal. */
  contentParagraphs?: string[];
  /** Word count of extracted article body. */
  wordCount?: number;
}

/** Unified, deduplicated story cluster served to the SportPulse UI and CDN JSON feeds. */
export interface Story {
  /** Deterministic cluster identifier. */
  id: string;
  /** Primary Hebrew headline shown on cards. */
  headline: string;
  /** Concise factual Hebrew summary. */
  summary: string;
  /** Validated hero image URL or category fallback. */
  imageUrl: string;
  /** Optional editorial caption for hero image. */
  imageCaption?: string;
  /** Resolved category identifier derived dynamically from article context. */
  category: SportCategory;
  /** Localized Hebrew category label. */
  categoryLabel: string;
  /** Competition or club badge displayed on the card header. */
  competitionBadge?: string;
  /** Distinguishes deep stories (3d retention) from breaking news (12h retention). */
  storyType: StoryType;
  /** Structural kind used to keep roundups isolated from single-game clusters. */
  articleKind?: ArticleKind;
  /** Composite normalized entity keys (e.g., football:men:maccabi_haifa). */
  entityKeys?: string[];
  /** Three grounded Hebrew TL;DR bullet points for Store-Safe synthesis. */
  tldrBullets?: string[];
  /** First detected publisher name to guard against echo-chamber amplification. */
  originSourceName?: string;
  /** Count of distinct independent publishers covering this atomic event. */
  independentSourceCount?: number;
  /** Universal Story Gravity rank score computed without static league bias. */
  gravityScore?: number;
  /** Schema version integer for safe retention cleanup in Firestore. */
  schemaVersion?: number;
  /** Relative Hebrew timestamp label ("עודכן עכשיו", "לפני 2 שע׳"). */
  updatedAt: string;
  /** Original latest article publication epoch timestamp (ms). */
  pubDateTimestamp?: number;
  /** Estimated reading time in minutes based on richest article body. */
  readingTimeMinutes?: number;
  /** Maximum word count across merged source articles. */
  wordCount?: number;
  /** Optional flag marking featured top card. */
  isHero?: boolean;
  /** Grouped source articles (capped for cost and readability). */
  articles: SourceArticle[];
}
