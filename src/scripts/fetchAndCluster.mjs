/**
 * @fileoverview SportPulse Phase 0 Incremental Scraping, Hybrid Clustering & Firestore Sync Engine.
 * Orchestrates modular stages:
 *   1. Layered RSS + HTML scraping with true HTML datePublished extraction
 *   2. Incremental `raw_articles` cache + `pending_ai` retry queue (O(1) AI cost per article)
 *   3. Context-based Extract (zero person->team hardcoding) -> Vector Search -> Pairwise Judge
 *   4. Grounded Hebrew Synthesis & Self-Healing Validator
 *   5. Universal Story Gravity + Diversity Cap ranking
 *   6. Atomic Firestore batch persistence (long-polling) + CDN JSON feed snapshots
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { pathToFileURL } from "url";
import { XMLParser } from "fast-xml-parser";
import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import * as cheerio from "cheerio";
import { initializeApp } from "firebase/app";
import {
  initializeFirestore,
  collection,
  getDocs,
  doc,
  writeBatch,
  Timestamp,
} from "firebase/firestore";

import {
  SOURCES_REGISTRY,
  SCRAPER_SOURCES,
  CATEGORY_LABELS,
  getSourceMeta,
} from "./engine/sourcesRegistry.mjs";
import {
  BREAKING_NEWS_TTL_MS,
  MAX_STORY_AGE_MS,
  extractTruePublishedTimestamp,
  resolveArticleTimestamp,
  isOffTopicOrPromo,
  validateStoryContract,
} from "./engine/validators.mjs";
import {
  VALID_ARTICLE_KINDS,
  INJURY_RECOVERY_RX,
  detectEventPhase,
  extractEventDeterministic,
  extractArticleEventsWithGemini,
  canonicalizeEntityKeys,
  normalizeStoryCategory,
  validateAndNormalizeCompetitionBadge,
  extractNormalizedContentTokens,
  hasBasketballScoreline,
} from "./engine/extractEvent.mjs";
import {
  DEFAULT_GEMINI_MODELS,
  SYNTHESIS_GEMINI_MODELS,
  createGeminiCircuitBreaker,
} from "./engine/geminiClient.mjs";
import {
  computeEmbeddingsWithGemini,
  findCandidatePairs,
  judgeCandidatePairsWithGemini,
  clusterExtractedArticles,
  applyClusterCapsAndOrigin,
  shouldRefreshSynthesis,
  suppressSupersededPreMatchClusters,
  canArticlesPotentiallyMerge,
  isVagueHeadline,
} from "./engine/clusterEngine.mjs";
import { applyDiversityCap, selectBalancedCuratedPool } from "./engine/rankingEngine.mjs";
import {
  synthesizeClustersWithGemini,
  isStoryGrounded,
  enforceStoryGrounding,
} from "./engine/synthesizeHebrew.mjs";
import {
  quarantineStoriesBeforePublish,
  evaluateQuarantineHealth,
} from "./engine/feedQualityGate.mjs";

function loadLocalEnvKey(name) {
  if (process.env[name]) return process.env[name];
  try {
    const envPath = path.resolve(process.cwd(), ".env.local");
    if (!fs.existsSync(envPath)) return "";
    const content = fs.readFileSync(envPath, "utf8");
    const match = content.match(new RegExp(`^${name}=(.+)$`, "m"));
    return match ? match[1].trim().replace(/^["']|["']$/g, "") : "";
  } catch {
    return "";
  }
}

const firebaseConfig = {
  apiKey: "AIzaSyAf4Tc3sytJsCaolXQtTfvOY8LOcp_JjxY",
  authDomain: "sports-news-pulse-2026.firebaseapp.com",
  projectId: "sports-news-pulse-2026",
  storageBucket: "sports-news-pulse-2026.firebasestorage.app",
  messagingSenderId: "135781768506",
  appId: "1:135781768506:web:a2fc5044dcbbffbc590403",
};

const GEMINI_API_KEY = loadLocalEnvKey("GEMINI_API_KEY");
const GEMINI_MODEL_CASCADE = DEFAULT_GEMINI_MODELS;

const SCHEMA_VERSION = 14;
const EXTRACTION_VERSION = 13;
const RAW_RETENTION_MS = 4 * 24 * 60 * 60 * 1000;

const app = initializeApp(firebaseConfig);
const parser = new XMLParser({ ignoreAttributes: false, textNodeName: "#text" });

const RSS_USER_AGENT = "Mozilla/5.0";
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function canonicalizeUrl(rawUrl) {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl.trim());
    for (const p of [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "at_medium",
      "at_campaign",
      "CMP",
    ]) {
      u.searchParams.delete(p);
    }
    u.hash = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return String(rawUrl).trim();
  }
}

function makeHash(input) {
  return crypto.createHash("sha1").update(String(input)).digest("hex").slice(0, 12);
}

function formatIsraelTime(ms) {
  try {
    return new Date(ms).toLocaleTimeString("he-IL", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Jerusalem",
    });
  } catch {
    return "עכשיו";
  }
}

function computeRelativeHebrewTime(ms) {
  const diffMin = Math.max(1, Math.round((Date.now() - ms) / 60000));
  if (diffMin < 5) return "עודכן עכשיו";
  if (diffMin < 60) return `לפני ${diffMin} דק׳`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `לפני ${diffHours} שע׳`;
  const diffDays = Math.round(diffHours / 24);
  return `לפני ${diffDays} ימים`;
}

function countWords(text = "") {
  return String(text).replace(/\s+/g, " ").trim().split(" ").filter(Boolean).length;
}

function decodeXmlText(val) {
  if (!val) return "";
  if (typeof val === "string") return val;
  if (typeof val === "object" && val["#text"]) return String(val["#text"]);
  return String(val);
}

function extractAtomLink(linkField) {
  if (!linkField) return "";
  if (typeof linkField === "string") return linkField;
  if (Array.isArray(linkField)) {
    const alt = linkField.find((l) => l?.["@_rel"] === "alternate") || linkField[0];
    return alt?.["@_href"] || decodeXmlText(alt);
  }
  return linkField["@_href"] || decodeXmlText(linkField);
}

function cleanText(raw = "") {
  return String(raw)
    .replace(/<[^>]*>?/gm, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&apos;|&#39;|&#8217;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanImageUrl(url, baseOrigin) {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.includes("pixel")) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("http")) return trimmed;
  if (trimmed.startsWith("/") && baseOrigin) return `${baseOrigin}${trimmed}`;
  return "";
}

async function fetchWithTimeout(url, timeoutMs = 8500, isRss = false) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = isRss
      ? {
          "User-Agent": RSS_USER_AGENT,
          Accept: "application/rss+xml, application/xml, text/xml, */*",
        }
      : {
          "User-Agent": BROWSER_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "he-IL,he;q=0.9,en-US;q=0.8,en;q=0.7",
        };
    return await fetch(url, { signal: ctrl.signal, headers });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOneArticles(seenUrls, limit = 12) {
  const meta = SCRAPER_SOURCES.one;
  try {
    console.log("Scanning: ONE (one.co.il)...");
    const res = await fetchWithTimeout(meta.url, 12000, false);
    if (!res.ok) return [];
    const html = await res.text();
    const $ = cheerio.load(html);
    const articles = [];

    $("a").each((_, el) => {
      if (articles.length >= limit) return;
      const href = $(el).attr("href") || "";
      if (!href.toLowerCase().includes("/article/")) return;
      if (href.toLowerCase().includes("/video/") || href.toLowerCase().includes("/live/")) return;

      const fullUrl = canonicalizeUrl(
        href.startsWith("http")
          ? href
          : `https://www.one.co.il${href.startsWith("/") ? "" : "/"}${href}`
      );
      if (!fullUrl || seenUrls.has(fullUrl)) return;

      const rawText = $(el).text().replace(/\s+/g, " ").trim();
      const headline = rawText.split("|")[0].trim().slice(0, 140);
      if (headline.length < 18 || isOffTopicOrPromo(fullUrl, headline)) return;

      seenUrls.add(fullUrl);
      const img =
        $(el).find("img").attr("src") ||
        $(el).find("img").attr("data-src") ||
        $(el).closest("article, div").find("img").first().attr("src") ||
        "";

      articles.push({
        sourceId: meta.sourceId,
        sourceName: meta.sourceName,
        sourceLang: meta.sourceLang,
        isInternational: meta.isInternational,
        sourceTier: meta.tier,
        isPaywalled: meta.isPaywalled,
        feedHint: meta.feedHint,
        headline,
        excerpt: "",
        originalUrl: fullUrl,
        imageUrl: cleanImageUrl(img, meta.url),
        rssTs: null,
      });
    });

    console.log(`  ✓ ${articles.length} items from ONE`);
    return articles;
  } catch (err) {
    console.warn("ONE fetch error:", err.message);
    return [];
  }
}

async function fetchSport5Articles(seenUrls, limit = 10) {
  const meta = SCRAPER_SOURCES.sport5;
  try {
    console.log("Scanning: Sport5 (sport5.co.il)...");
    const res = await fetchWithTimeout(meta.url, 9000, false);
    if (!res.ok) return [];
    const html = await res.text();
    const $ = cheerio.load(html);
    const articles = [];

    $("a").each((_, el) => {
      if (articles.length >= limit) return;
      const href = $(el).attr("href") || "";
      if (!href.includes("articles.aspx?FolderID=")) return;
      if (href.includes("FolderID=8070") || href.includes("FolderID=7423")) return;

      const fullUrl = canonicalizeUrl(
        href.startsWith("http")
          ? href
          : `https://www.sport5.co.il${href.startsWith("/") ? "" : "/"}${href}`
      );
      if (!fullUrl || seenUrls.has(fullUrl)) return;

      const rawText = $(el).text().replace(/\s+/g, " ").trim();
      if (rawText.length < 20 || isOffTopicOrPromo(fullUrl, rawText)) return;

      seenUrls.add(fullUrl);
      const img =
        $(el).find("img").attr("src") ||
        $(el).find("img").attr("data-src") ||
        $(el).closest("div").find("img").first().attr("src") ||
        "";

      articles.push({
        sourceId: meta.sourceId,
        sourceName: meta.sourceName,
        sourceLang: meta.sourceLang,
        isInternational: meta.isInternational,
        sourceTier: meta.tier,
        isPaywalled: meta.isPaywalled,
        feedHint: meta.feedHint,
        headline: rawText.slice(0, 140),
        excerpt: "",
        originalUrl: fullUrl,
        imageUrl: cleanImageUrl(img, meta.url),
        rssTs: null,
      });
    });

    console.log(`  ✓ ${articles.length} items from Sport5`);
    return articles;
  } catch (err) {
    console.warn("Sport5 fetch error:", err.message);
    return [];
  }
}

const NOISE_PARAGRAPH_PATTERNS = [
  /cookie/i, /privacy policy/i, /sign up/i, /subscribe/i, /newsletter/i,
  /follow us/i, /all rights reserved/i, /getty images/i, /read more/i,
  /להורדת האפליקציה/, /כל הזכויות שמורות/, /צפו בתקציר/, /האזינו לפודקאסט/,
  /עקבו אחרינו/, /לכתבה המלאה/, /לחצו כאן/, /הצטרפו לערוץ/,
];

function dedupeParagraphs(list) {
  const seen = new Set();
  const out = [];
  for (const p of list) {
    const cleaned = String(p).replace(/\s+/g, " ").trim();
    if (!cleaned || cleaned.length < 30) continue;
    if (NOISE_PARAGRAPH_PATTERNS.some((rx) => rx.test(cleaned))) continue;
    const key = cleaned.slice(0, 70);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function splitArticleBodyString(bodyStr) {
  if (!bodyStr || typeof bodyStr !== "string") return [];
  const byLine = bodyStr.split(/\n+/).map((s) => s.trim()).filter((s) => s.length >= 30);
  if (byLine.length >= 3) return dedupeParagraphs(byLine);
  const sentences = bodyStr.match(/[^.!?]+[.!?]+/g) || [bodyStr];
  const chunks = [];
  for (let i = 0; i < sentences.length; i += 2) {
    chunks.push(sentences.slice(i, i + 2).join(" ").trim());
  }
  return dedupeParagraphs(chunks);
}

function parseJsonLdMetadata($) {
  const result = { paragraphs: [], imageUrl: "", author: "", description: "" };
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const raw = $(el).html();
      if (!raw) return;
      const json = JSON.parse(raw);
      const nodes = Array.isArray(json)
        ? json
        : Array.isArray(json?.["@graph"])
        ? json["@graph"]
        : [json];

      for (const node of nodes) {
        if (!node || typeof node !== "object") continue;
        if (typeof node.articleBody === "string" && node.articleBody.length > 150) {
          const paras = splitArticleBodyString(node.articleBody);
          if (paras.length > result.paragraphs.length) result.paragraphs = paras;
        }
        if (!result.description && typeof node.description === "string") {
          result.description = cleanText(node.description);
        }
        if (!result.imageUrl && node.image) {
          if (typeof node.image === "string") result.imageUrl = node.image;
          else if (Array.isArray(node.image) && node.image[0]) {
            result.imageUrl = typeof node.image[0] === "string" ? node.image[0] : node.image[0].url || "";
          } else if (node.image.url) {
            result.imageUrl = node.image.url;
          }
        }
        if (!result.author && node.author) {
          if (typeof node.author === "string") result.author = node.author;
          else if (Array.isArray(node.author) && node.author[0]?.name) {
            result.author = node.author.map((a) => a.name).filter(Boolean).join(", ");
          } else if (node.author.name) {
            result.author = node.author.name;
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });
  return result;
}

async function fetchFullArticleDetails(url, sourceId) {
  const empty = { paragraphs: [], wordCount: 0, imageUrl: "", author: "", description: "", htmlTs: null };
  if (!url) return empty;

  try {
    // WHY: ESPN and Football.London reject synthetic Chrome headers without matching TLS fingerprints
    const res = await fetchWithTimeout(
      url,
      8500,
      sourceId === "espn" || sourceId === "footballlondon"
    );
    if (!res.ok) return empty;
    const html = await res.text();
    const origin = new URL(url).origin;
    const htmlTs = extractTruePublishedTimestamp(html);

    const $raw = cheerio.load(html);
    const jsonLd = parseJsonLdMetadata($raw);
    const metaImage =
      $raw('meta[property="og:image"]').attr("content") ||
      $raw('meta[name="twitter:image"]').attr("content") ||
      jsonLd.imageUrl ||
      "";
    const metaDesc =
      $raw('meta[property="og:description"]').attr("content") ||
      $raw('meta[name="description"]').attr("content") ||
      jsonLd.description ||
      "";
    const metaAuthor = jsonLd.author || $raw('meta[name="author"]').attr("content") || "";

    const $sel = cheerio.load(html);
    $sel("script, style, noscript, nav, header, footer, aside, .ad, .ads, .advertisement, .comments, .related-articles, .outbrain").remove();

    const selectorMap = {
      one: ".article-body-container p, .article-body p, #article-body p",
      sport5: ".article-body p, .articleContent p, .text-content p, [itemprop='articleBody'] p",
      guardian: '[data-gu-name="body"] p, #maincontent p, .dcr-1kas69x p',
      bbc: '[data-component="text-block"] p, article p',
      skysports: ".sdc-article-body p, article p",
      cartilage: ".c-entry-content p, article p",
      footballlondon: ".article-body p, [itemprop='articleBody'] p, article p",
      espn: ".article-body p, .story-body p, article p",
      walla: "[itemprop='articleBody'] p, .article-content p, section p",
      ynet: "[data-testid='article-body'] p, .text_editor_paragraph, article p",
    };

    const customSelector =
      selectorMap[sourceId] ||
      "article p, [itemprop='articleBody'] p, .article-body p, .article-content p";
    const selectorParagraphs = dedupeParagraphs(
      $sel(customSelector).map((_, el) => $sel(el).text()).get()
    );

    let readabilityParagraphs = [];
    let readabilityByline = "";
    const preReadabilityWords = Math.max(
      countWords(jsonLd.paragraphs.join(" ")),
      countWords(selectorParagraphs.join(" "))
    );
    // WHY: Skip expensive JSDOM+Readability parsing when JSON-LD or site selectors already captured the full body.
    if (preReadabilityWords < 120) {
      try {
        const dom = new JSDOM(html, { url });
        const reader = new Readability(dom.window.document);
        const parsed = reader.parse();
        if (parsed?.content) {
          const $r = cheerio.load(parsed.content);
          readabilityParagraphs = dedupeParagraphs(
            $r("p, li, h2, h3").map((_, el) => $r(el).text()).get()
          );
        }
        readabilityByline = parsed?.byline || "";
      } catch {
        // Ignore Readability edge failures
      }
    }

    const candidates = [jsonLd.paragraphs, selectorParagraphs, readabilityParagraphs];
    candidates.sort((a, b) => countWords(b.join(" ")) - countWords(a.join(" ")));
    const bestParagraphs = candidates[0].slice(0, 24);
    const wordCount = countWords(bestParagraphs.join(" "));

    return {
      paragraphs: bestParagraphs,
      wordCount,
      imageUrl: cleanImageUrl(metaImage, origin),
      author: cleanText(metaAuthor || readabilityByline).slice(0, 60),
      description: cleanText(metaDesc).slice(0, 260),
      htmlTs,
    };
  } catch {
    return empty;
  }
}

/**
 * Determine whether an article qualifies as a genuine in-depth magazine feature (`story`)
 * rather than breaking news (`breaking`), enforcing the raised V2 depth threshold.
 * WHY: Prevents routine match recaps and pre-match previews (~500-750 words) from polluting
 * the "כתבות עומק" tab (A4: 800+ words general deep features, or 650+ explicit editorials).
 * @param {string} headline
 * @param {string[]} paragraphs
 * @param {number} wordCount
 * @param {string} sourceLang
 * @param {string} [eventPhase="general"]
 * @param {string} [articleKind="single_event"]
 * @returns {"story" | "breaking"}
 */
export function determineStoryType(
  headline,
  paragraphs,
  wordCount,
  sourceLang,
  eventPhase = "general",
  articleKind = "single_event"
) {
  if (articleKind === "roundup_multi_event") {
    return "breaking";
  }
  const h = (headline || "").toLowerCase();
  const safeParagraphs = Array.isArray(paragraphs) ? paragraphs : [];
  const isEditorial = [
    "טור דעה", "טור:", "פרשנות", "ניתוח", "ריאיון", "ראיון", "פרופיל",
    "מאחורי הקלעים", "long read", "in-depth", "analysis", "feature", "opinion", "column",
  ].some((kw) => h.includes(kw));

  const isMatchTickerOrRecap = ["live", "final_result", "pre_match"].includes(eventPhase);
  if (isMatchTickerOrRecap) {
    if (isEditorial && wordCount >= 800 && safeParagraphs.length >= 7) {
      return "story";
    }
    return "breaking";
  }

  if (wordCount >= 800 && safeParagraphs.length >= 7) return "story";
  if (isEditorial && wordCount >= 650 && safeParagraphs.length >= 6) return "story";
  return "breaking";
}

/**
 * Assemble a canonical Story document compliant with the Engine V2 Story Data Contract.
 * @param {object[]} rawGroup
 * @returns {object}
 */
export function buildStoryObject(rawGroup) {
  const { articles: cleanedArticles, originSourceName, independentSourceCount } =
    applyClusterCapsAndOrigin(rawGroup);

  const primary = cleanedArticles[0];
  const withImage = cleanedArticles.find((a) => a.imageUrl) || primary;

  // Majority vote on context-derived category prevents a single outlier article from hijacking the cluster
  const catCounts = new Map();
  for (const a of cleanedArticles) {
    catCounts.set(a.category, (catCounts.get(a.category) || 0) + 1);
  }
  const majorityCat = [...catCounts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  const baseClassArt = cleanedArticles.find((a) => a.category === majorityCat) || primary;

  // WHY: Prefer explicit continental tournament badges (UCL/Europa/Conference) over domestic
  // league labels when a multi-source cluster discusses a European competition tie.
  const EUROPEAN_TOURNAMENT_BADGES = ["ליגת האלופות", "הליגה האירופית", "קונפרנס ליג"];
  const tournamentArt = cleanedArticles.find((a) =>
    EUROPEAN_TOURNAMENT_BADGES.includes(a.competitionBadge)
  );
  const rawBadge =
    tournamentArt?.competitionBadge || baseClassArt.competitionBadge || CATEGORY_LABELS[baseClassArt.category];
  const combinedBadgeText = cleanedArticles
    .map((a) => `${a.headline || ""} ${a.excerpt || ""}`)
    .join(" ");
  const finalBadge = validateAndNormalizeCompetitionBadge(
    rawBadge,
    combinedBadgeText,
    baseClassArt.category
  );
  const finalCategory = normalizeStoryCategory(
    baseClassArt.sport,
    baseClassArt.category,
    finalBadge
  );
  const maxWordCount = Math.max(...cleanedArticles.map((a) => a.wordCount || 0));
  const finalStoryType = primary.storyType || "breaking";
  const latestTs = Math.max(...cleanedArticles.map((a) => a.pubDateTimestamp || Date.now()));

  const entityKeys = canonicalizeEntityKeys(
    cleanedArticles.flatMap((a) => a.entityKeys || [])
  ).slice(0, 8);
  const rawKind = cleanedArticles.some((a) => a.articleKind === "roundup_multi_event")
    ? "roundup_multi_event"
    : primary.articleKind || "single_event";
  const articleKind = VALID_ARTICLE_KINDS.has(rawKind) ? rawKind : "single_event";

  const deterministicKey =
    entityKeys[0] || primary.eventFingerprintEn || primary.headline;
  const storyId = `cluster-${makeHash(
    `${finalCategory}:${deterministicKey}:${primary.id || primary.originalUrl || ""}`
  )}`;

  const sanitizedArticles = cleanedArticles.map((a) => {
    const meta = getSourceMeta(a.sourceId);
    return {
      id: a.id,
      sourceId: a.sourceId,
      sourceName: a.sourceName,
      sourceLang: a.sourceLang,
      sourceTier: a.sourceTier || meta.tier,
      isPaywalled: typeof a.isPaywalled === "boolean" ? a.isPaywalled : meta.isPaywalled,
      headline: a.headline,
      excerpt: a.excerpt || a.contentParagraphs?.[0]?.slice(0, 180) || a.headline,
      author: a.author || "",
      publishedAt: a.publishedAt,
      pubDateTimestamp: a.pubDateTimestamp,
      originalUrl: a.originalUrl,
      contentParagraphs: a.contentParagraphs,
      wordCount: a.wordCount || 0,
      eventPhase: a.eventPhase || "general",
      subEventType: a.subEventType || "general_news",
    };
  });

  const headline = primary.headline;
  const summary =
    primary.excerpt || (primary.contentParagraphs && primary.contentParagraphs[0]) || headline;

  return {
    id: storyId,
    headline,
    summary,
    imageUrl: withImage.imageUrl || "/default-story-bg.jpg",
    category: finalCategory,
    categoryLabel: CATEGORY_LABELS[finalCategory] || "חדשות ספורט",
    competitionBadge: finalBadge,
    storyType: finalStoryType,
    articleKind,
    eventPhase: primary.eventPhase || "general",
    subEventType: primary.subEventType || "general_news",
    primaryArticleId: primary.id,
    entityKeys,
    tldrBullets: [],
    originSourceName,
    independentSourceCount,
    schemaVersion: SCHEMA_VERSION,
    updatedAt: computeRelativeHebrewTime(latestTs),
    readingTimeMinutes: Math.max(1, Math.round(maxWordCount / 220)),
    wordCount: maxWordCount,
    pubDateTimestamp: latestTs,
    articles: sanitizedArticles,
  };
}

/**
 * Determine whether a cached `raw_articles` entry must be busted and re-scraped/re-extracted.
 * WHY: Live-blog URLs mutate over the course of a match (from `דקה 6: 0:0` to final recap `2:2`),
 * so reusing cached `eventPhase: "live"` or stale headlines locks expired tickers into Firestore.
 * @param {object|undefined|null} cached
 * @param {object} freshArt
 * @returns {boolean}
 */
export function shouldBustRawCache(cached, freshArt) {
  if (!cached) return true;
  if (cached.extraction?.eventPhase === "live" || detectEventPhase(cached) === "live") {
    return true;
  }
  if (detectEventPhase(freshArt) === "live") {
    return true;
  }

  const cachedHead = String(cached.headline || "").replace(/\s+/g, " ").trim();
  const freshHead = String(freshArt?.headline || "").replace(/\s+/g, " ").trim();
  if (!freshHead || !cachedHead || freshHead === cachedHead) {
    return false;
  }

  if (/\d{1,3}\s*[:\-]\s*\d{1,3}/.test(freshHead)) {
    return true;
  }

  const tokC = new Set(extractNormalizedContentTokens(cachedHead));
  const tokF = new Set(extractNormalizedContentTokens(freshHead));
  if (tokC.size === 0 || tokF.size === 0) return true;
  let overlap = 0;
  for (const t of tokC) if (tokF.has(t)) overlap++;
  const dice = (2 * overlap) / (tokC.size + tokF.size);
  return dice < 0.75;
}

const ROUNDUP_HEADLINE_RX = /^(?:עדכוני\s+NBA|סיכום\s+(?:הלילה|משחקי)|NBA buzz)/i;

function outranksStory(a, b, idxA, idxB) {
  const indepA = a?.independentSourceCount || a?.articles?.length || 1;
  const indepB = b?.independentSourceCount || b?.articles?.length || 1;
  if (indepA !== indepB) return indepA > indepB;

  const wordsA = a?.wordCount || 0;
  const wordsB = b?.wordCount || 0;
  if (wordsA !== wordsB) return wordsA > wordsB;

  const vagueA = isVagueHeadline(a?.headline || "");
  const vagueB = isVagueHeadline(b?.headline || "");
  if (vagueA !== vagueB) return !vagueA;

  const tsA = a?.pubDateTimestamp || 0;
  const tsB = b?.pubDateTimestamp || 0;
  if (tsA !== tsB) return tsA > tsB;

  return idxA < idxB;
}

function inferSportFromCategory(category = "") {
  if (["nba", "euroleague", "israeli-basketball"].includes(category)) return "basketball";
  if (["tottenham", "israeli-football", "uefa-tournaments"].includes(category)) return "football";
  return "other";
}

function applyArticleRoutingGuards(art) {
  if (!art) return;
  const isIntl = Boolean(art.isInternational ?? (art.sourceLang && art.sourceLang !== "he"));
  if (
    isIntl &&
    art.category === "israeli-football" &&
    !/israel|ישראל/i.test(`${art.headline || ""} ${art.excerpt || ""}`)
  ) {
    art.category = "uefa-tournaments";
  }
  art.category = normalizeStoryCategory(art.sport, art.category, art.competitionBadge);
  art.categoryLabel = CATEGORY_LABELS[art.category] || art.categoryLabel;
}

function hydrateArticlesForMerge(story) {
  const baseSport = inferSportFromCategory(story?.category);
  return (story?.articles || []).map((art) => ({
    ...art,
    category: art.category || story.category,
    competitionBadge: art.competitionBadge || story.competitionBadge,
    articleKind: art.articleKind || story.articleKind,
    storyType: art.storyType || story.storyType,
    entityKeys: art.entityKeys || story.entityKeys || [],
    sport: art.sport || baseSport,
    gender: art.gender || "men",
    eventPhase: art.eventPhase || story.eventPhase || "general",
    subEventType: art.subEventType || story.subEventType || "general_news",
  }));
}

/**
 * Suppress `roundup_multi_event` stories (e.g., "NBA buzz: Wizards fire Keefe") when a dedicated
 * `single_event` story already covers the same topic in the same category, AND deduplicate
 * near-identical multi-event roundup cards within the same category (e.g., Ashdod/Bnei Yehuda recaps).
 * @param {object[]} stories
 * @returns {object[]}
 */
export function suppressRoundupDuplicateStories(stories) {
  if (!Array.isArray(stories) || stories.length === 0) return [];
  const isRoundupStory = (s) =>
    s?.articleKind === "roundup_multi_event" || ROUNDUP_HEADLINE_RX.test(s?.headline || "");
  const singles = stories.filter((s) => !isRoundupStory(s));

  const nonShadowed = stories.filter((st) => {
    if (!isRoundupStory(st)) return true;
    const tokR = new Set(extractNormalizedContentTokens(st.headline || ""));
    if (tokR.size < 3) return true;

    const shadowed = singles.some((sg) => {
      if (sg.category !== st.category) return false;
      const tokS = new Set(extractNormalizedContentTokens(sg.headline || ""));
      let overlap = 0;
      for (const t of tokR) {
        if (tokS.has(t)) overlap++;
      }
      const dice = tokR.size + tokS.size > 0 ? (2 * overlap) / (tokR.size + tokS.size) : 0;
      return overlap >= 3 && dice >= 0.45;
    });
    return !shadowed;
  });

  // Deduplicate surviving same-category roundups covering the same matchday headlines
  return nonShadowed.filter((st, idx) => {
    if (!isRoundupStory(st)) return true;
    const tokA = new Set(extractNormalizedContentTokens(st.headline || ""));
    if (tokA.size < 3) return true;

    return !nonShadowed.some((other, otherIdx) => {
      if (otherIdx === idx || !isRoundupStory(other)) return false;
      if (other.category !== st.category) return false;
      const tokB = new Set(extractNormalizedContentTokens(other.headline || ""));
      let overlap = 0;
      for (const t of tokA) {
        if (tokB.has(t)) overlap++;
      }
      const dice = tokA.size + tokB.size > 0 ? (2 * overlap) / (tokA.size + tokB.size) : 0;
      const isDup = overlap >= 4 || (overlap >= 3 && dice >= 0.45);
      return isDup && outranksStory(other, st, otherIdx, idx);
    });
  });
}

/**
 * Post-clustering safety net that merges or deduplicates surviving non-roundup story cards
 * depicting the exact same event (catching cross-batch entity-slug drift or identical headlines
 * that escaped pairwise verification, as well as cross-category scoreline duplicates).
 * WHY: Guarantees zero duplicate headline cards reach Firestore, CDN feeds, or Live QA.
 * @param {object[]} stories
 * @param {{ preserveSynthesized?: boolean }} [options={}]
 * @returns {object[]}
 */
export function deduplicateFinalStories(stories, { preserveSynthesized = false } = {}) {
  if (!Array.isArray(stories) || stories.length <= 1) return Array.isArray(stories) ? stories : [];

  const isRoundupStory = (s) =>
    s?.articleKind === "roundup_multi_event" || ROUNDUP_HEADLINE_RX.test(s?.headline || "");
  const working = stories.map((st, idx) => ({ st, idx, removed: false }));

  for (let i = 0; i < working.length; i++) {
    if (working[i].removed || isRoundupStory(working[i].st)) continue;
    for (let j = i + 1; j < working.length; j++) {
      if (working[j].removed || isRoundupStory(working[j].st)) continue;

      const stA = working[i].st;
      const stB = working[j].st;
      const numsA = new Set(String(stA.headline || "").match(/\d+/g) || []);
      const numsB = new Set(String(stB.headline || "").match(/\d+/g) || []);
      let sharedNums = 0;
      for (const n of numsA) if (numsB.has(n)) sharedNums++;
      if (numsA.size > 0 && numsB.size > 0 && sharedNums === 0) continue;

      const tokA = new Set(extractNormalizedContentTokens(stA.headline || ""));
      const tokB = new Set(extractNormalizedContentTokens(stB.headline || ""));
      let overlap = 0;
      for (const t of tokA) if (tokB.has(t)) overlap++;
      const dice = tokA.size + tokB.size > 0 ? (2 * overlap) / (tokA.size + tokB.size) : 0;

      const sameCat = stA.category === stB.category;
      const subA = stA.subEventType || "general_news";
      const subB = stB.subEventType || "general_news";
      const incidentPair =
        (subA === "fan_violence_incident" || subA === "off_pitch_drama") &&
        (subB === "fan_violence_incident" || subB === "off_pitch_drama");
      const compatibleSub = subA === subB || incidentPair;

      // WHY: Exact parity with Live QA Invariant #5 (`ov >= 4 || (sameSubEvent && ov >= 3 && dice >= 0.45)`)
      // closes the `0.45 <= dice < 0.55` dead zone on post-synthesis Hebrew duplicate cards.
      const isSameCatDup =
        sameCat && (overlap >= 4 || (compatibleSub && overlap >= 3 && dice >= 0.45));
      const isCrossCatDup = !sameCat && overlap >= 4 && dice >= 0.65;
      if (!isSameCatDup && !isCrossCatDup) continue;

      const aWins = outranksStory(stA, stB, working[i].idx, working[j].idx);
      const winnerSlot = aWins ? working[i] : working[j];
      const loserSlot = aWins ? working[j] : working[i];
      const winArts = hydrateArticlesForMerge(winnerSlot.st);
      const loseArts = hydrateArticlesForMerge(loserSlot.st);

      if (
        winArts.length > 0 &&
        loseArts.length > 0 &&
        canArticlesPotentiallyMerge(winArts[0], loseArts[0])
      ) {
        const merged = buildStoryObject([...winArts, ...loseArts]);
        if (preserveSynthesized) {
          const prevWinner = winnerSlot.st;
          if (/[\u0590-\u05ff]/.test(prevWinner.headline || "")) merged.headline = prevWinner.headline;
          if (/[\u0590-\u05ff]/.test(prevWinner.summary || "")) merged.summary = prevWinner.summary;
          if (Array.isArray(prevWinner.tldrBullets) && prevWinner.tldrBullets.length > 0) {
            merged.tldrBullets = prevWinner.tldrBullets;
          }
        }
        winnerSlot.st = merged;
      }
      loserSlot.removed = true;
      if (!aWins && winnerSlot === working[j]) {
        // i was removed; break inner loop so i no longer absorbs further stories
        break;
      }
    }
  }

  return working.filter((w) => !w.removed).map((w) => w.st);
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ]);
}

/**
 * Trim each article's `contentParagraphs` to 6 paragraphs prior to Firestore persistence.
 * WHY: Keeps `stories` documents aligned 1:1 with `writeCdnFeeds()` and `verifyGroundedHebrewOutput()`,
 * cutting Firestore write bandwidth and mobile query payload sizes roughly in half.
 * @param {object} story - Publishable story object.
 * @returns {object} Shallow-cloned story with `contentParagraphs` capped at 6 entries per article.
 */
export function trimStoryForPersistence(story) {
  return {
    ...story,
    articles: (story.articles || []).map((article) => ({
      ...article,
      contentParagraphs: (article.contentParagraphs || []).slice(0, 6),
    })),
  };
}

/**
 * Determine which publishable `stories` require a Firestore write (`set`) vs. can be skipped
 * because an identical persisted record already exists in `existingDocsById`.
 * WHY: Rewriting all 60 bloated `stories` docs every 15 minutes triggered Firebase
 * `8 RESOURCE_EXHAUSTED` write-bandwidth errors on cron runs; diff-only persistence skips
 * unchanged stories (~80-90% write reduction) while preserving their `createdAt`.
 * @param {Map<string, object>} existingDocsById - Existing Firestore `stories` docs keyed by ID.
 * @param {object[]} publishableStories - Post-quarantine ordered publishable stories.
 * @param {{ schemaVersion?: number, now?: number, gravityDeltaThreshold?: number }} [opts]
 * @returns {{ upserts: Array<{ id: string, story: object, existingCreatedAt: any, fallbackCreatedAtMs: number }>, skippedCount: number }}
 */
export function planStoryUpserts(
  existingDocsById,
  publishableStories,
  { schemaVersion = SCHEMA_VERSION, now = Date.now(), gravityDeltaThreshold = 15 } = {}
) {
  const upserts = [];
  let skippedCount = 0;

  for (let i = 0; i < publishableStories.length; i++) {
    const trimmed = trimStoryForPersistence(publishableStories[i]);
    const prev = existingDocsById.get(trimmed.id);

    const hasLegacyBloatedParagraphs =
      Boolean(prev) &&
      (prev.articles || []).some(
        (a) => Array.isArray(a?.contentParagraphs) && a.contentParagraphs.length > 6
      );

    const prevBullets = Array.isArray(prev?.tldrBullets) ? prev.tldrBullets.join("\n") : "";
    const nextBullets = Array.isArray(trimmed.tldrBullets) ? trimmed.tldrBullets.join("\n") : "";

    const unchanged =
      Boolean(prev) &&
      prev.schemaVersion === schemaVersion &&
      !hasLegacyBloatedParagraphs &&
      Boolean(prev.isHero) === Boolean(trimmed.isHero) &&
      prev.headline === trimmed.headline &&
      prev.summary === trimmed.summary &&
      prevBullets === nextBullets &&
      prev.eventPhase === trimmed.eventPhase &&
      prev.subEventType === trimmed.subEventType &&
      prev.competitionBadge === trimmed.competitionBadge &&
      prev.category === trimmed.category &&
      prev.storyType === trimmed.storyType &&
      prev.primaryArticleId === trimmed.primaryArticleId &&
      (prev.imageUrl || "") === (trimmed.imageUrl || "") &&
      (prev.independentSourceCount || 0) === (trimmed.independentSourceCount || 0) &&
      (prev.articles?.length || 0) === (trimmed.articles?.length || 0) &&
      Math.abs((prev.gravityScore || 0) - (trimmed.gravityScore || 0)) < gravityDeltaThreshold;

    if (unchanged) {
      skippedCount++;
      continue;
    }

    upserts.push({
      id: trimmed.id,
      story: trimmed,
      existingCreatedAt: prev?.createdAt || null,
      fallbackCreatedAtMs: trimmed.pubDateTimestamp || now - i * 60000,
    });
  }

  return { upserts, skippedCount };
}

/**
 * Identify transient Firestore quota/network errors safe to retry with exponential backoff.
 * @param {unknown} err - Error thrown during batch commit.
 * @returns {boolean} True when error indicates `resource-exhausted`, `unavailable`, or timeout.
 */
export function isRetryableFirestoreError(err) {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    code.includes("resource-exhausted") ||
    code.includes("unavailable") ||
    code.includes("deadline-exceeded") ||
    code.includes("aborted") ||
    code.includes("internal") ||
    msg.includes("resource_exhausted") ||
    msg.includes("resource-exhausted") ||
    msg.includes("exceeded their maximum bandwidth") ||
    msg.includes("timed out") ||
    msg.includes("unavailable")
  );
}

/**
 * Commit Firestore write operations in small paced chunks with exponential backoff retries.
 * WHY: Submitting 70+ story/raw writes in one 350-op batch spiked Firestore write bandwidth
 * (`8 RESOURCE_EXHAUSTED`) and hit the 30s timeout; chunking at 20 ops with inter-chunk pacing
 * and constructing a fresh `writeBatch` per retry keeps writes smooth and resilient.
 * @param {import("firebase/firestore").Firestore} db - Initialized Firestore instance.
 * @param {Array<{ type: "set" | "delete", ref: any, data?: object }>} ops - Mutation operations.
 * @param {number} [timeoutMs=30000] - Per-attempt commit timeout in milliseconds.
 * @param {{ chunkSize?: number, chunkDelayMs?: number, maxRetries?: number, retryDelaysMs?: number[], sleep?: (ms: number) => Promise<void>, commitChunk?: (chunk: any[], attempt: number) => Promise<void> }} [opts]
 */
export async function commitBatchOps(db, ops, timeoutMs = 30000, opts = {}) {
  const chunkSize = opts.chunkSize ?? 20;
  const chunkDelayMs = opts.chunkDelayMs ?? 350;
  const maxRetries = opts.maxRetries ?? 3;
  const retryDelaysMs = opts.retryDelaysMs ?? [2000, 5000, 10000];
  const sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const customCommitChunk = opts.commitChunk ?? null;

  for (let i = 0; i < ops.length; i += chunkSize) {
    const chunk = ops.slice(i, i + chunkSize);

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (customCommitChunk) {
          await withTimeout(
            customCommitChunk(chunk, attempt),
            timeoutMs,
            `Firestore batch commit (${chunk.length} ops)`
          );
        } else {
          // Always construct a fresh WriteBatch on each attempt; Firestore throws on reused batches.
          const batch = writeBatch(db);
          for (const op of chunk) {
            if (op.type === "delete") batch.delete(op.ref);
            else batch.set(op.ref, op.data);
          }
          await withTimeout(
            batch.commit(),
            timeoutMs,
            `Firestore batch commit (${chunk.length} ops)`
          );
        }
        break;
      } catch (err) {
        if (attempt >= maxRetries || !isRetryableFirestoreError(err)) {
          throw err;
        }
        const delay = retryDelaysMs[attempt] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 5000;
        console.warn(
          `  ⚠️ Firestore batch chunk (${chunk.length} ops) failed (attempt ${attempt + 1}/${maxRetries + 1}): ${err.message} — retrying in ${delay}ms...`
        );
        await sleep(delay);
      }
    }

    if (chunkDelayMs > 0 && i + chunkSize < ops.length) {
      await sleep(chunkDelayMs);
    }
  }
}

function writeCdnFeeds(stories, extraAllMeta = {}) {
  try {
    const feedsDir = path.resolve(process.cwd(), "public/feeds");
    fs.mkdirSync(feedsDir, { recursive: true });
    const cleanPayload = (list) =>
      list.map((s) => ({
        ...s,
        // Keep CDN list lightweight while preserving modal paragraphs via articles
        articles: (s.articles || []).map((a) => ({
          ...a,
          contentParagraphs: (a.contentParagraphs || []).slice(0, 6),
        })),
      }));

    const snapshotNow =
      typeof extraAllMeta.generatedAt === "number" && Number.isFinite(extraAllMeta.generatedAt)
        ? extraAllMeta.generatedAt
        : Date.now();

    fs.writeFileSync(
      path.join(feedsDir, "all.json"),
      JSON.stringify(
        { generatedAt: snapshotNow, ...extraAllMeta, stories: cleanPayload(stories) },
        null,
        2
      ),
      "utf8"
    );

    const byCat = new Map();
    for (const s of stories) {
      if (!byCat.has(s.category)) byCat.set(s.category, []);
      byCat.get(s.category).push(s);
    }
    for (const [cat, list] of byCat.entries()) {
      fs.writeFileSync(
        path.join(feedsDir, `${cat}.json`),
        JSON.stringify({ generatedAt: snapshotNow, category: cat, stories: cleanPayload(list) }, null, 2),
        "utf8"
      );
    }
    console.log(`Generated ${byCat.size + 1} CDN JSON feed snapshots under public/feeds/.`);
  } catch (err) {
    console.warn("Could not write CDN JSON feeds:", err.message);
  }
}

/**
 * Plan which existing Firestore `stories` documents must be deleted during atomic sync.
 * WHY: Deleting only expired/older-version docs previously left zombie duplicates in Firestore
 * whenever a story's deterministic cluster ID changed across runs. During healthy runs
 * (>= minFreshGuard), Firestore mirrors `validFinalStories` 1:1; during outages, only expired,
 * stale-version, or URL-superseded docs are removed.
 * @param {{ id: string, ref?: any, data: object }[]} existingDocs
 * @param {object[]} validFinalStories
 * @param {{ schemaVersion?: number, now?: number, minFreshGuard?: number }} [opts]
 * @returns {any[]} References of documents to delete.
 */
export function planFirestoreSyncDeletes(
  existingDocs,
  validFinalStories,
  { schemaVersion = SCHEMA_VERSION, now = Date.now(), minFreshGuard = 10 } = {}
) {
  const freshIds = new Set(validFinalStories.map((s) => s.id));
  const freshUrls = new Set(
    validFinalStories
      .flatMap((s) => (s.articles || []).map((a) => canonicalizeUrl(a.originalUrl)))
      .filter(Boolean)
  );
  const atomicMirror = validFinalStories.length >= minFreshGuard;
  const toDelete = [];

  for (const entry of existingDocs) {
    if (freshIds.has(entry.id)) continue;
    const data = entry.data || {};

    if (atomicMirror) {
      toDelete.push(entry.ref);
      continue;
    }

    const publishedMs = data.pubDateTimestamp || data.createdAt?.toMillis?.() || 0;
    const age = now - publishedMs;
    const staleVersion = entry.id.startsWith("story-") || data.schemaVersion !== schemaVersion;
    const expiredBreaking = data.storyType === "breaking" && age > BREAKING_NEWS_TTL_MS;
    const expiredTooOld = age > MAX_STORY_AGE_MS;
    const supersededByUrl = (data.articles || []).some((a) =>
      freshUrls.has(canonicalizeUrl(a.originalUrl))
    );

    if (staleVersion || expiredBreaking || expiredTooOld || supersededByUrl) {
      toDelete.push(entry.ref);
    }
  }

  return toDelete;
}

/**
 * Detect whether a cached Firestore `prev.headline` belongs to an obsolete `live` or `pre_match`
 * phase while the current cluster has already progressed to `final_result`.
 * WHY: Prevents circuit-breaker `prev` reuse from overwriting a fresh final-score headline with
 * `"חי:"` / `"לקראת:"`, which triggers `STALE_HEAD_OVER_FINAL` quarantine in Invariant #7.
 * @param {object} st
 * @param {object} prev
 * @returns {boolean}
 */
export function isPrevHeadlineStaleForStory(st, prev) {
  if (!st || !prev) return false;
  const storyHasFinal =
    st.eventPhase === "final_result" ||
    (st.articles || []).some((a) => (a.eventPhase || detectEventPhase(a)) === "final_result");
  if (!storyHasFinal) return false;

  const prevHeadPhase = detectEventPhase({ headline: prev.headline || "", excerpt: "" });
  return Boolean(
    prev.eventPhase === "live" ||
      prev.eventPhase === "pre_match" ||
      prevHeadPhase === "live" ||
      prevHeadPhase === "pre_match" ||
      /^(?:חי\b|דקה \d+)|באה לטיול|לקראת/.test(prev.headline || "")
  );
}

/**
 * Restore grounded cached Firestore synthesis fields when AI synthesis was skipped or
 * failed mid-run, preserving valid final-result headlines, >= 25-char summaries, and TL;DR bullets.
 * @param {object} st
 * @param {{ headline?: string, summary?: string, tldrBullets?: string[], stalePhasePrev?: boolean } | undefined} backup
 */
export function restoreSynthesisBackupIfNeeded(st, backup) {
  if (!st || !backup) return;
  const needsHeadline = !/[\u0590-\u05ff]/.test(st.headline || "");
  const summaryStr = String(st.summary || "").trim();
  const needsSummary = !/[\u0590-\u05ff]/.test(summaryStr) || summaryStr.length < 25;
  const needsBullets = !Array.isArray(st.tldrBullets) || st.tldrBullets.length === 0;

  if (needsHeadline && backup.headline && !backup.stalePhasePrev) {
    st.headline = backup.headline;
  }
  if (needsSummary && backup.summary) {
    st.summary = backup.summary;
  }
  if (needsBullets && Array.isArray(backup.tldrBullets) && backup.tldrBullets.length > 0) {
    st.tldrBullets = backup.tldrBullets;
  }
}

/**
 * Execute the full Phase 0 incremental ingestion, clustering, synthesis, and persistence run.
 */
export async function run() {
  const watchdog = setTimeout(() => {
    console.error("Pipeline exceeded 220s watchdog — exiting.");
    process.exit(1);
  }, 220000);
  watchdog.unref();

  const now = Date.now();
  // WHY: Shared run-wide AI budget (135s) + 2-overload circuit breaker leave ~85s before the 220s
  // watchdog so transient `:00` Gemini 503 storms finish cleanly via pending_ai + deterministic fallback.
  const aiBreaker = createGeminiCircuitBreaker({ budgetMs: 135000, maxConsecutiveOverloads: 2 });
  console.log("=== SportPulse Phase 0 Incremental Engine (Extract -> Embed -> Judge) ===");
  if (!GEMINI_API_KEY) {
    console.warn(
      "⚠️  WARNING: GEMINI_API_KEY is not set — running multilingual offline clustering fallback; configure GEMINI_API_KEY in GitHub Secrets for full AI extraction & Hebrew synthesis."
    );
  }

  // Initialize Firestore with long-polling so Node.js gRPC streams cannot stall on ECONNRESET
  const db = initializeFirestore(app, { experimentalForceLongPolling: true });

  // 0. Load incremental `raw_articles` cache to enforce O(1) AI per article and frozen `firstSeenAt`
  const cachedRawByHash = new Map();
  const rawDocsToPrune = [];
  try {
    const rawSnap = await withTimeout(
      getDocs(collection(db, "raw_articles")),
      25000,
      "Firestore getDocs(raw_articles)"
    );
    for (const d of rawSnap.docs) {
      const data = d.data();
      const seenMs = data.firstSeenAt || 0;
      if (now - seenMs > RAW_RETENTION_MS) {
        rawDocsToPrune.push(d.ref);
      } else {
        cachedRawByHash.set(d.id, { ref: d.ref, ...data });
      }
    }
    console.log(
      `Loaded ${cachedRawByHash.size} cached raw_articles (${rawDocsToPrune.length} stale queued for prune).`
    );
  } catch (err) {
    console.warn("raw_articles cache unavailable (continuing statelessly):", err.message);
  }

  const rawArticles = [];
  const seenUrls = new Set();

  // 1 & 2. Fetch ALL RSS + Atom feeds AND HTML scrapers in parallel for fast startup
  const feedScanResults = await Promise.allSettled(
    SOURCES_REGISTRY.map(async (feed) => {
      try {
        const res = await fetchWithTimeout(feed.url, 9000, true);
        if (!res.ok) {
          console.warn(`  Feed HTTP ${res.status} for ${feed.sourceName}`);
          return [];
        }
        const xml = await res.text();
        if (!xml || xml.length < 100) {
          console.warn(`  Feed empty/blocked for ${feed.sourceName} (${feed.feedHint})`);
          return [];
        }

        const parsed = parser.parse(xml);
        const rssItems = parsed?.rss?.channel?.item;
        const atomEntries = parsed?.feed?.entry;
        const rawList = rssItems || atomEntries || [];
        const list = Array.isArray(rawList) ? rawList : [rawList];
        if (list.length === 0) {
          console.warn(`  Feed empty/blocked for ${feed.sourceName} (${feed.feedHint})`);
          return [];
        }

        const feedItems = [];
        for (const item of list) {
          if (!item || feedItems.length >= feed.limit) break;
          const headline = cleanText(decodeXmlText(item.title));
          const descRaw = item.description || item.summary || item.content || "";
          const excerpt = cleanText(decodeXmlText(descRaw)).slice(0, 240);
          const linkRaw = rssItems ? decodeXmlText(item.link) : extractAtomLink(item.link);
          const originalUrl = canonicalizeUrl(linkRaw);

          if (!headline || headline.length < 8 || !originalUrl) continue;

          const dateStr = item.pubDate || item.published || item.updated;
          const rawTs = dateStr ? new Date(dateStr).getTime() : null;
          const rssTs = rawTs && Number.isFinite(rawTs) ? rawTs : null;
          if (rssTs && now - rssTs > MAX_STORY_AGE_MS) continue;
          if (isOffTopicOrPromo(originalUrl, `${headline} ${excerpt}`)) continue;

          let imageUrl = "";
          if (item.enclosure?.["@_url"]) imageUrl = item.enclosure["@_url"];
          else if (item["media:content"]?.["@_url"]) imageUrl = item["media:content"]["@_url"];
          else if (Array.isArray(item["media:content"]) && item["media:content"][0]?.["@_url"]) {
            imageUrl = item["media:content"][0]["@_url"];
          } else if (item["media:thumbnail"]?.["@_url"]) {
            imageUrl = item["media:thumbnail"]["@_url"];
          }

          feedItems.push({
            sourceId: feed.sourceId,
            sourceName: feed.sourceName,
            sourceLang: feed.sourceLang,
            isInternational: feed.isInternational,
            sourceTier: feed.tier,
            isPaywalled: feed.isPaywalled,
            feedHint: feed.feedHint,
            headline,
            excerpt,
            originalUrl,
            imageUrl: cleanImageUrl(imageUrl),
            rssTs,
          });
        }
        if (feedItems.length === 0) {
          console.warn(`  Feed empty/blocked for ${feed.sourceName} (${feed.feedHint})`);
        } else {
          console.log(`  ✓ ${feedItems.length} items from ${feed.sourceName} (${feed.feedHint})`);
        }
        return feedItems;
      } catch (err) {
        console.warn(`Feed error (${feed.sourceName}):`, err.message);
        return [];
      }
    })
  );

  const [oneScraped, sport5Scraped] = await Promise.all([
    fetchOneArticles(new Set(), 16),
    fetchSport5Articles(new Set(), 16),
  ]);

  const orderedSources = [
    ...feedScanResults.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
    ...oneScraped,
    ...sport5Scraped,
  ];
  for (const art of orderedSources) {
    if (!art?.originalUrl || seenUrls.has(art.originalUrl)) continue;
    seenUrls.add(art.originalUrl);
    rawArticles.push(art);
  }

  console.log(`\nTotal unique queued: ${rawArticles.length}. Resolving cache & full articles...`);

  // 3. Incremental HTML extraction & true datePublished resolution
  const freshOrPendingArticles = [];
  const cachedReadyArticles = [];
  const rawDocsToWrite = [];

  const BATCH_SIZE = 8;
  for (let i = 0; i < rawArticles.length; i += BATCH_SIZE) {
    const batch = rawArticles.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (art) => {
        const urlHash = makeHash(art.originalUrl);
        art.urlHash = urlHash;
        art.id = `art-${art.sourceId}-${urlHash}`;
        const cached = cachedRawByHash.get(urlHash);

        if (
          cached &&
          cached.aiStatus === "done" &&
          cached.extractionVersion === EXTRACTION_VERSION &&
          !shouldBustRawCache(cached, art)
        ) {
          if (cached.isOffTopicOrBetting) {
            art.skipReason = "cached ai off-topic / betting";
            return;
          }
          if (cached.extraction) {
            // Reuse cached article + extraction at 0 AI cost
            const resolvedTs = resolveArticleTimestamp({
              rssTs: art.rssTs,
              htmlTs: cached.htmlTs || null,
              firstSeenAt: cached.firstSeenAt,
              now,
            });
            Object.assign(art, {
              contentParagraphs: cached.contentParagraphs || [art.excerpt || art.headline],
              wordCount: cached.wordCount || 120,
              excerpt: cached.excerpt || art.excerpt,
              imageUrl: art.imageUrl || cached.imageUrl || "",
              author: cached.author || "",
              firstSeenAt: cached.firstSeenAt || now,
              pubDateTimestamp: resolvedTs,
              publishedAt: formatIsraelTime(resolvedTs),
              ...cached.extraction,
            });
            applyArticleRoutingGuards(art);
            art.eventPhase = art.eventPhase || detectEventPhase(art);
            art.storyType = determineStoryType(
              art.headline,
              art.contentParagraphs,
              art.wordCount,
              art.sourceLang,
              art.eventPhase,
              art.articleKind
            );
            if (now - art.pubDateTimestamp > MAX_STORY_AGE_MS) {
              art.skipReason = "cached article > 3d";
              return;
            }
            if (art.storyType === "breaking" && now - art.pubDateTimestamp > BREAKING_NEWS_TTL_MS) {
              art.skipReason = "expired breaking news (>24h)";
              return;
            }
            cachedReadyArticles.push(art);
            return;
          }
        }

        // Fetch full HTML details for new or previously pending_ai URLs
        const details = await fetchFullArticleDetails(art.originalUrl, art.sourceId);
        const firstSeenAt = cached?.firstSeenAt || now;
        const resolvedTs = resolveArticleTimestamp({
          rssTs: art.rssTs,
          htmlTs: details.htmlTs,
          firstSeenAt,
          now,
        });

        art.firstSeenAt = firstSeenAt;
        art.htmlTs = details.htmlTs;
        art.pubDateTimestamp = resolvedTs;
        art.publishedAt = formatIsraelTime(resolvedTs);

        if (details.paragraphs.length > 0) {
          art.contentParagraphs = details.paragraphs;
          art.wordCount = details.wordCount;
        } else {
          const fallbackText = art.excerpt || art.headline;
          art.contentParagraphs = [fallbackText];
          art.wordCount = countWords(fallbackText);
        }
        if (!art.excerpt || art.excerpt.length < 30) {
          art.excerpt = (details.description || art.contentParagraphs[0] || art.headline).slice(0, 220);
        }
        if (!art.imageUrl && details.imageUrl) art.imageUrl = details.imageUrl;
        if (!art.author && details.author) art.author = details.author;

        const headExcerptLower = `${art.headline} ${art.excerpt}`.toLowerCase();
        if (isOffTopicOrPromo(art.originalUrl, headExcerptLower, art.isInternational ? art.wordCount : 999)) {
          art.skipReason = "off-topic / promo / stub";
          return;
        }
        if (
          art.feedHint === "tottenham" &&
          !headExcerptLower.includes("tottenham") &&
          !headExcerptLower.includes("טוטנהאם") &&
          !headExcerptLower.includes("spurs") &&
          !headExcerptLower.includes("williams-barnett")
        ) {
          art.skipReason = "non-spurs item in Spurs feed";
          return;
        }

        // Baseline deterministic extraction (guaranteed safe fallback even if AI fails)
        Object.assign(art, extractEventDeterministic(art));
        art.storyType = determineStoryType(
          art.headline,
          art.contentParagraphs,
          art.wordCount,
          art.sourceLang,
          art.eventPhase,
          art.articleKind
        );
        if (now - art.pubDateTimestamp > MAX_STORY_AGE_MS) {
          art.skipReason = "expired article (>3d)";
          return;
        }
        if (art.storyType === "breaking" && now - art.pubDateTimestamp > BREAKING_NEWS_TTL_MS) {
          art.skipReason = "expired breaking news (>24h)";
          return;
        }

        freshOrPendingArticles.push(art);
      })
    );
  }

  // Re-hydrate valid 1-3 day cached magazine stories that rotated off RSS frontpages
  for (const [urlHash, cached] of cachedRawByHash.entries()) {
    const canonUrl = canonicalizeUrl(cached.originalUrl);
    if (!canonUrl || seenUrls.has(canonUrl)) continue;
    if (
      cached.aiStatus !== "done" ||
      cached.isOffTopicOrBetting ||
      cached.extractionVersion !== EXTRACTION_VERSION ||
      !cached.extraction ||
      !cached.headline
    ) {
      continue;
    }
    const resolvedTs = resolveArticleTimestamp({
      rssTs: null,
      htmlTs: cached.htmlTs || null,
      firstSeenAt: cached.firstSeenAt,
      now,
    });
    if (now - resolvedTs > MAX_STORY_AGE_MS) continue;
    const paragraphs = cached.contentParagraphs || [cached.excerpt || cached.headline];
    const wordCount = cached.wordCount || 120;
    const cachedPhase = cached.extraction.eventPhase || detectEventPhase(cached);
    const storyType = determineStoryType(
      cached.headline,
      paragraphs,
      wordCount,
      cached.sourceLang || "en",
      cachedPhase,
      cached.extraction.articleKind || "single_event"
    );
    if (storyType !== "story") continue;

    const meta = getSourceMeta(cached.sourceId);
    seenUrls.add(canonUrl);
    const cachedArt = {
      id: `art-${cached.sourceId}-${urlHash}`,
      urlHash,
      sourceId: cached.sourceId,
      sourceName: cached.sourceName || cached.sourceId,
      sourceLang: cached.sourceLang || "en",
      sourceTier: cached.sourceTier || meta.tier,
      isPaywalled: typeof cached.isPaywalled === "boolean" ? cached.isPaywalled : meta.isPaywalled,
      headline: cached.headline,
      excerpt: cached.excerpt || "",
      imageUrl: cached.imageUrl || "",
      author: cached.author || "",
      originalUrl: canonUrl,
      contentParagraphs: paragraphs,
      wordCount,
      firstSeenAt: cached.firstSeenAt || now,
      pubDateTimestamp: resolvedTs,
      publishedAt: formatIsraelTime(resolvedTs),
      storyType,
      ...cached.extraction,
    };
    applyArticleRoutingGuards(cachedArt);
    cachedReadyArticles.push(cachedArt);
  }

  // 4. Context-based AI Event Extraction (`Extract`) on new/pending articles ONLY
  console.log(
    `Incremental Cache Hit: ${cachedReadyArticles.length} cached | New/Pending Extract: ${freshOrPendingArticles.length}`
  );
  const { extractedById, pendingIds } = await extractArticleEventsWithGemini(
    freshOrPendingArticles,
    GEMINI_API_KEY,
    GEMINI_MODEL_CASCADE,
    { breaker: aiBreaker }
  );

  for (const art of freshOrPendingArticles) {
    const detBadge = art.competitionBadge;
    const isDetTournamentBadge = [
      "ליגת האלופות",
      "הליגה האירופית",
      "קונפרנס ליג",
      "גביע המדינה",
      "הגביע האנגלי",
    ].includes(detBadge);
    const aiExt = extractedById.get(art.id);
    if (aiExt) {
      if (aiExt.isOffTopicOrBetting) {
        art.skipReason = "ai off-topic / betting odds";
      }
      // Preserve structural multi-event roundup classification so AI opinion tags cannot re-admit buzz roundups as deep features
      if (aiExt.articleKind && art.articleKind !== "roundup_multi_event") {
        art.articleKind = aiExt.articleKind;
      }
      // Preserve explicit deterministic live tickers / final scorelines when present, else adopt AI phase
      const detPhase = art.eventPhase || detectEventPhase(art);
      if (detPhase === "live" || detPhase === "final_result") {
        art.eventPhase = detPhase;
      } else if (aiExt.eventPhase) {
        art.eventPhase = aiExt.eventPhase;
      }
      const detSub = art.subEventType || "general_news";
      const isRecoveryRecap =
        detSub === "match_coverage" &&
        INJURY_RECOVERY_RX.test(`${art.headline || ""} ${String(art.excerpt || "").slice(0, 140)}`);
      if (detSub !== "general_news" && detSub !== "match_coverage") {
        art.subEventType = detSub;
      } else if (isRecoveryRecap && aiExt.subEventType === "injury_report") {
        // WHY: Returning-from-injury match recaps must stay `match_coverage` even if Stage A LLM sees injury words.
        art.subEventType = "match_coverage";
      } else if (aiExt.subEventType) {
        art.subEventType = aiExt.subEventType;
      }
      if (aiExt.sport) art.sport = aiExt.sport;
      if (hasBasketballScoreline(art.headline) && art.feedHint !== "football" && art.feedHint !== "tottenham") {
        art.sport = "basketball";
      }
      if (aiExt.gender) art.gender = aiExt.gender;
      if (aiExt.category) art.category = aiExt.category;
      const candidateBadge = isDetTournamentBadge ? detBadge : (aiExt.competitionBadge || art.competitionBadge);
      art.competitionBadge = validateAndNormalizeCompetitionBadge(
        candidateBadge,
        `${art.headline || ""} ${art.excerpt || ""}`,
        art.category
      );
      applyArticleRoutingGuards(art);
      art.storyType = determineStoryType(
        art.headline,
        art.contentParagraphs,
        art.wordCount,
        art.sourceLang,
        art.eventPhase,
        art.articleKind
      );
      if (Array.isArray(aiExt.people)) {
        art.people = aiExt.people;
      }
      art.entityKeys = canonicalizeEntityKeys(
        [...(art.entityKeys || []), ...(Array.isArray(aiExt.entityKeys) ? aiExt.entityKeys : [])],
        art.people || []
      );
      if (aiExt.eventFingerprintEn) art.eventFingerprintEn = aiExt.eventFingerprintEn;
    } else {
      art.entityKeys = canonicalizeEntityKeys(art.entityKeys || [], art.people || []);
    }

    rawDocsToWrite.push({
      type: "set",
      ref: doc(db, "raw_articles", art.urlHash),
      data: {
        urlHash: art.urlHash,
        originalUrl: art.originalUrl,
        sourceId: art.sourceId,
        sourceName: art.sourceName,
        sourceLang: art.sourceLang,
        sourceTier: art.sourceTier,
        isPaywalled: Boolean(art.isPaywalled),
        headline: art.headline,
        firstSeenAt: art.firstSeenAt,
        htmlTs: art.htmlTs || null,
        pubDateTimestamp: art.pubDateTimestamp,
        excerpt: art.excerpt,
        imageUrl: art.imageUrl,
        author: art.author || "",
        wordCount: art.wordCount,
        contentParagraphs: (art.contentParagraphs || []).slice(0, 8),
        extractionVersion: EXTRACTION_VERSION,
        isOffTopicOrBetting: Boolean(aiExt?.isOffTopicOrBetting),
        aiStatus: extractedById.has(art.id) ? "done" : "pending_ai",
        extraction: {
          articleKind: art.articleKind,
          eventPhase: art.eventPhase || "general",
          subEventType: art.subEventType || "general_news",
          sport: art.sport,
          gender: art.gender,
          category: art.category,
          categoryLabel: art.categoryLabel,
          competitionBadge: art.competitionBadge,
          entityKeys: art.entityKeys || [],
          people: art.people || [],
          eventFingerprintEn: art.eventFingerprintEn || "",
          signalScore: art.signalScore || 50,
        },
      },
    });
  }

  const validArticles = [...cachedReadyArticles, ...freshOrPendingArticles].filter(
    (a) => !a.skipReason
  );
  console.log(`${validArticles.length} valid articles entering Embed -> Judge stage (${pendingIds.size} marked pending_ai).`);

  // 5. Two-Stage Vector Search (`Embed`) + Pairwise Verification (`Judge`)
  const fingerprints = validArticles.map((a) => a.eventFingerprintEn || a.headline);
  const embeddings = await computeEmbeddingsWithGemini(fingerprints, GEMINI_API_KEY, {
    breaker: aiBreaker,
  });
  for (let i = 0; i < validArticles.length; i++) {
    if (embeddings[i]) validArticles[i].embedding = embeddings[i];
  }

  const candidatePairs = findCandidatePairs(validArticles, 0.68);
  const verifiedPairs = await judgeCandidatePairsWithGemini(
    candidatePairs,
    validArticles,
    GEMINI_API_KEY,
    GEMINI_MODEL_CASCADE,
    { breaker: aiBreaker }
  );

  for (const p of verifiedPairs) {
    console.log(
      `  🔗 VERIFIED MERGE: [${validArticles[p.i].sourceName}] "${validArticles[p.i].headline.slice(0, 28)}..." + [${validArticles[p.j].sourceName}] "${validArticles[p.j].headline.slice(0, 28)}..."`
    );
  }

  const clusters = clusterExtractedArticles(validArticles, verifiedPairs);
  const builtStories = deduplicateFinalStories(
    suppressRoundupDuplicateStories(
      suppressSupersededPreMatchClusters(
        clusters.map((cl) => buildStoryObject(cl)),
        now
      )
    )
  );

  // 6. League-Agnostic Universal Story Gravity Ranking + Diversity Cap + Vertical Floor
  const rankedStories = applyDiversityCap(builtStories, { topN: 10, maxPerCategory: 3, now });
  const curatedStories = selectBalancedCuratedPool(rankedStories, {
    maxTotal: 60,
    minPerCategory: 3,
  });

  // Load existing Firestore stories early so shouldRefreshSynthesis avoids redundant AI calls
  let existingStories = { docs: [] };
  const existingStoriesById = new Map();
  try {
    existingStories = await withTimeout(
      getDocs(collection(db, "stories")),
      30000,
      "Firestore getDocs(stories)"
    );
    for (const d of existingStories.docs) {
      existingStoriesById.set(d.id, d.data());
    }
  } catch (err) {
    console.warn("Could not load existing stories before synthesis:", err.message);
  }

  // 7. Grounded Hebrew Synthesis & Self-Healing Script Validator (gated by lifecycle & milestone changes)
  const storiesToSynthesize = [];
  const prevSynthBackup = new Map();
  for (const st of curatedStories) {
    const prev = existingStoriesById.get(st.id);
    const hasPrevSynth =
      prev &&
      prev.schemaVersion === SCHEMA_VERSION &&
      typeof prev.summary === "string" &&
      prev.summary.length > 10 &&
      /[\u0590-\u05ff]/.test(prev.summary) &&
      Array.isArray(prev.tldrBullets) &&
      prev.tldrBullets.length > 0 &&
      // WHY: Never reuse stale Firestore synthesis whose scores/clubs aren't grounded in current sources.
      isStoryGrounded({
        ...st,
        headline: prev.headline || st.headline,
        summary: prev.summary,
        tldrBullets: prev.tldrBullets,
      });
    const prevCount = prev?.independentSourceCount || prev?.articles?.length || 0;
    const nextCount = st.independentSourceCount || st.articles?.length || 1;
    const statusChanged = Boolean(
      prev &&
        (prev.storyType !== st.storyType ||
          prev.eventPhase !== st.eventPhase ||
          prev.primaryArticleId !== st.primaryArticleId ||
          (st.eventPhase === "final_result" &&
            /^(?:חי\b|דקה \d+)|באה לטיול|לקראת/.test(prev.headline || "")))
    );

    const stalePhasePrev = isPrevHeadlineStaleForStory(st, prev);

    if (hasPrevSynth && (!shouldRefreshSynthesis(prevCount, nextCount, statusChanged) || (aiBreaker.isOpen() && !stalePhasePrev))) {
      st.headline = prev.headline || st.headline;
      st.summary = prev.summary;
      st.tldrBullets = prev.tldrBullets;
    } else {
      if (hasPrevSynth) {
        prevSynthBackup.set(st.id, {
          headline: stalePhasePrev ? "" : prev.headline || st.headline,
          summary: prev.summary,
          tldrBullets: prev.tldrBullets,
          stalePhasePrev,
        });
      }
      storiesToSynthesize.push(st);
    }
  }

  let repairedCount = 0;
  if (storiesToSynthesize.length > 0) {
    // WHY: Prioritize untranslated non-Hebrew stories ahead of nice-to-have refreshes so any
    // remaining AI time budget translates English-only stories first.
    storiesToSynthesize.sort((a, b) => {
      const aNeedsHe = /[\u0590-\u05ff]/.test(a.headline || "") ? 1 : 0;
      const bNeedsHe = /[\u0590-\u05ff]/.test(b.headline || "") ? 1 : 0;
      return aNeedsHe - bNeedsHe;
    });
    const synthResult = await synthesizeClustersWithGemini(
      storiesToSynthesize,
      GEMINI_API_KEY,
      SYNTHESIS_GEMINI_MODELS,
      { breaker: aiBreaker }
    );
    repairedCount = synthResult.repairedCount;
    for (const st of storiesToSynthesize) {
      restoreSynthesisBackupIfNeeded(st, prevSynthBackup.get(st.id));
    }
  }
  const finalStories = curatedStories;

  const validFinalStories = [];
  for (const st of finalStories) {
    const groundResult = enforceStoryGrounding(st);
    if (!groundResult.grounded) {
      console.warn(`Skipping ungrounded story ${st.id}: "${String(st.headline || "").slice(0, 60)}"`);
      continue;
    }
    const check = validateStoryContract(st);
    if (!check.valid) {
      console.warn(`Skipping invalid story ${st.id}: ${check.errors.join("; ")}`);
      continue;
    }
    validFinalStories.push(st);
  }

  const finalOutputStories = deduplicateFinalStories(
    suppressRoundupDuplicateStories(validFinalStories),
    { preserveSynthesized: true }
  );

  // WHY: Capture `publishNow` right before quarantine AND reuse it identically for `generatedAt`,
  // preventing ~90s scraping/synthesis runtime drift from letting a 2.5h live ticker pass
  // quarantine under start-of-run `now` and then fail Live QA under end-of-run `generatedAt`.
  const publishNow = Date.now();
  const { accepted: publishableStories, quarantined } = quarantineStoriesBeforePublish(
    finalOutputStories,
    { now: publishNow }
  );
  for (const q of quarantined) {
    console.warn(`  ⚠️ Quarantined ${q.id} ("${q.headline}"): ${q.reasons.join(" | ")}`);
  }
  const quarantineHealth = evaluateQuarantineHealth({
    acceptedCount: publishableStories.length,
    quarantinedCount: quarantined.length,
  });
  const quarantineSummary = {
    count: quarantined.length,
    ratio: Number(quarantineHealth.ratio.toFixed(3)),
    healthy: quarantineHealth.healthy,
    samples: quarantined.slice(0, 10).map((q) => ({
      id: q.id,
      headline: q.headline,
      reasons: q.reasons.slice(0, 2),
    })),
  };

  console.log(
    `\nFinal Curated: ${publishableStories.length} stories published, ${quarantined.length} quarantined (multi-source: ${
      publishableStories.filter((s) => s.articles.length > 1).length
    }, synthesized: ${storiesToSynthesize.length}, repaired Hebrew: ${repairedCount}).`
  );

  // 8. Diff-Only Atomic Firestore Persistence (Exact 1:1 Mirror on Healthy Runs) + CDN JSON Export
  const batchOps = [...rawDocsToWrite];
  for (const ref of rawDocsToPrune) batchOps.push({ type: "delete", ref });

  const deleteRefs = planFirestoreSyncDeletes(
    existingStories.docs.map((d) => ({ id: d.id, ref: d.ref, data: d.data() })),
    publishableStories,
    { schemaVersion: SCHEMA_VERSION, now: publishNow }
  );
  for (const ref of deleteRefs) {
    batchOps.push({ type: "delete", ref });
  }
  const purgedCount = deleteRefs.length;

  const { upserts: storyUpserts, skippedCount: unchangedStoryCount } = planStoryUpserts(
    existingStoriesById,
    publishableStories,
    { schemaVersion: SCHEMA_VERSION, now: publishNow }
  );
  for (const u of storyUpserts) {
    batchOps.push({
      type: "set",
      ref: doc(db, "stories", u.id),
      data: {
        ...u.story,
        schemaVersion: SCHEMA_VERSION,
        createdAt: u.existingCreatedAt || Timestamp.fromMillis(u.fallbackCreatedAtMs),
      },
    });
  }

  console.log(
    `Firestore Diff Plan: ${storyUpserts.length} story upserts (${unchangedStoryCount} unchanged skipped), ${purgedCount} deleted, ${rawDocsToWrite.length} raw upserts, ${rawDocsToPrune.length} raw pruned.`
  );

  if (publishableStories.length > 0) {
    // WHY: Record authoritative backend crawl timestamp + quarantine metrics in `meta/sync`.
    batchOps.push({
      type: "set",
      ref: doc(db, "meta", "sync"),
      data: {
        lastSyncedAt: publishNow,
        storyCount: publishableStories.length,
        multiSourceCount: publishableStories.filter((s) => s.articles.length > 1).length,
        categoriesPresent: [...new Set(publishableStories.map((s) => s.category))],
        quarantineSummary,
        schemaVersion: SCHEMA_VERSION,
      },
    });
  }

  await commitBatchOps(db, batchOps, 30000);
  writeCdnFeeds(publishableStories, { generatedAt: publishNow, quarantineSummary });

  const breakerState = aiBreaker.getState();
  if (breakerState.open) {
    console.warn(
      `AI Fallback Mode: Gemini circuit breaker opened (${breakerState.reason}, remaining=${breakerState.remainingMs}ms).`
    );
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      const summaryLines = [
        `### SportPulse Feed Sync Report`,
        `- **Published:** ${publishableStories.length} stories | **Quarantined:** ${quarantined.length} (${(quarantineHealth.ratio * 100).toFixed(1)}%) | **Gate Health:** ${quarantineHealth.healthy ? "HEALTHY" : `ALERT (${quarantineHealth.reason})`}`,
        ...(breakerState.open
          ? [
              `- **AI Circuit Breaker:** Triggered (\`${breakerState.reason}\`, \`${breakerState.remainingMs}ms\` AI budget remaining) — finished cleanly via \`pending_ai\` & deterministic fallback.`,
            ]
          : []),
        ...(quarantined.length > 0
          ? [
              "",
              "| Quarantined Story | Reason |",
              "| :--- | :--- |",
              ...quarantined
                .slice(0, 10)
                .map((q) => `| \`${q.id}\` ${q.headline} | ${q.reasons.join("; ")} |`),
            ]
          : []),
        "",
      ];
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summaryLines.join("\n")}\n`, "utf8");
    } catch {
      // Non-fatal if CI summary path is unwritable
    }
  }

  console.log(`Purged ${purgedCount} expired/legacy docs.`);
  for (const story of publishableStories) {
    console.log(
      `✓ Saved [g:${story.gravityScore}] [${story.categoryLabel}] [${story.competitionBadge}] [${story.articleKind}] "${story.headline.slice(0, 44)}..." (${story.independentSourceCount} indep/${story.articles.length} arts)`
    );
  }
  console.log("=== Synchronization complete! ===");
  process.exit(0);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((err) => {
    console.error("Fatal pipeline error:", err);
    process.exit(1);
  });
}
