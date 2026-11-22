import fs from "fs";
import path from "path";
import crypto from "crypto";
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
const GEMINI_MODEL_CASCADE = [
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-flash-lite-latest",
  "gemini-3.5-flash",
];

const app = initializeApp(firebaseConfig);
const parser = new XMLParser({ ignoreAttributes: false, textNodeName: "#text" });

const RSS_USER_AGENT = "Mozilla/5.0";
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// Dedicated Tottenham feeds come FIRST so overlapping Guardian/BBC/Sky articles keep feedHint: "tottenham"
const RSS_FEEDS = [
  // Dedicated Tottenham Hotspur International Sources
  {
    sourceId: "bbc",
    sourceName: "BBC Sport",
    sourceLang: "en",
    isInternational: true,
    feedHint: "tottenham",
    url: "https://feeds.bbci.co.uk/sport/football/teams/tottenham-hotspur/rss.xml",
    limit: 8,
  },
  {
    sourceId: "guardian",
    sourceName: "The Guardian",
    sourceLang: "en",
    isInternational: true,
    feedHint: "tottenham",
    url: "https://www.theguardian.com/football/tottenham-hotspur/rss",
    limit: 8,
  },
  {
    sourceId: "skysports",
    sourceName: "Sky Sports",
    sourceLang: "en",
    isInternational: true,
    feedHint: "tottenham",
    url: "https://www.skysports.com/rss/11675",
    limit: 8,
  },
  {
    sourceId: "cartilage",
    sourceName: "Cartilage Free Captain",
    sourceLang: "en",
    isInternational: true,
    feedHint: "tottenham",
    url: "https://cartilagefreecaptain.sbnation.com/rss/current.xml",
    limit: 6,
  },
  {
    sourceId: "footballlondon",
    sourceName: "Football.London",
    sourceLang: "en",
    isInternational: true,
    feedHint: "tottenham",
    url: "https://www.football.london/tottenham-hotspur-fc/?service=rss",
    limit: 8,
  },
  // Israeli Sources
  {
    sourceId: "walla",
    sourceName: "וואלה! ספורט",
    sourceLang: "he",
    isInternational: false,
    feedHint: "general",
    url: "https://rss.walla.co.il/feed/156",
    limit: 15,
  },
  {
    sourceId: "ynet",
    sourceName: "Ynet ספורט",
    sourceLang: "he",
    isInternational: false,
    feedHint: "general",
    url: "https://www.ynet.co.il/Integration/StoryRss3.xml",
    limit: 15,
  },
  // European / World Football & NBA
  {
    sourceId: "guardian",
    sourceName: "The Guardian",
    sourceLang: "en",
    isInternational: true,
    feedHint: "football",
    url: "https://www.theguardian.com/football/rss",
    limit: 12,
  },
  {
    sourceId: "bbc",
    sourceName: "BBC Sport",
    sourceLang: "en",
    isInternational: true,
    feedHint: "football",
    url: "https://feeds.bbci.co.uk/sport/football/rss.xml",
    limit: 10,
  },
  {
    sourceId: "skysports",
    sourceName: "Sky Sports",
    sourceLang: "en",
    isInternational: true,
    feedHint: "football",
    url: "https://www.skysports.com/rss/11095",
    limit: 8,
  },
  {
    sourceId: "espn",
    sourceName: "ESPN FC",
    sourceLang: "en",
    isInternational: true,
    feedHint: "football",
    url: "https://www.espn.com/espn/rss/soccer/news",
    limit: 10,
  },
  {
    sourceId: "espn",
    sourceName: "ESPN NBA",
    sourceLang: "en",
    isInternational: true,
    feedHint: "nba",
    url: "https://www.espn.com/espn/rss/nba/news",
    limit: 8,
  },
];

const CATEGORY_LABELS = {
  tottenham: "טוטנהאם",
  "uefa-tournaments": "כדורגל אירופי ועולמי",
  "israeli-football": "ליגת העל ונבחרת",
  euroleague: "יורוליג",
  nba: "NBA",
  "israeli-basketball": "כדורסל ישראלי",
  "global-stories": "ספורט עולמי",
};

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
  "who am i?",
  "today's other quizzes",
  "football daily quiz",
  "former bbc radio presenter",
];

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const MAX_STORY_AGE_MS = 3 * 24 * 60 * 60 * 1000;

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

function isPromotionalOrNoise(text = "") {
  const lower = text.toLowerCase();
  return PROMO_OR_NOISE_PATTERNS.some((term) => lower.includes(term));
}

function isOffTopicOrEntertainment(url = "", text = "") {
  const lowerUrl = String(url).toLowerCase();
  if (NON_SPORTS_URL_SEGMENTS.some((seg) => lowerUrl.includes(seg))) return true;
  const lowerText = String(text).toLowerCase();
  return NON_FOOTBALL_TERMS.some((term) => lowerText.includes(term));
}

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
  return String(text)
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean).length;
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
      ? { "User-Agent": RSS_USER_AGENT }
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
  try {
    console.log("Scanning: ONE (one.co.il)...");
    const res = await fetchWithTimeout("https://www.one.co.il", 12000, false);
    if (!res.ok) {
      console.warn(`ONE HTTP ${res.status}`);
      return [];
    }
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
      if (headline.length < 18 || isPromotionalOrNoise(headline)) return;

      seenUrls.add(fullUrl);
      const img =
        $(el).find("img").attr("src") ||
        $(el).find("img").attr("data-src") ||
        $(el).closest("article, div").find("img").first().attr("src") ||
        "";

      articles.push({
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        isInternational: false,
        feedHint: "general",
        headline,
        excerpt: "",
        originalUrl: fullUrl,
        imageUrl: cleanImageUrl(img, "https://www.one.co.il"),
        publishedAt: formatIsraelTime(Date.now()),
        pubDateTimestamp: Date.now(),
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
  try {
    console.log("Scanning: Sport5 (sport5.co.il)...");
    const res = await fetchWithTimeout("https://www.sport5.co.il", 9000, false);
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
      if (rawText.length < 20 || isPromotionalOrNoise(rawText)) return;

      seenUrls.add(fullUrl);
      const img =
        $(el).find("img").attr("src") ||
        $(el).find("img").attr("data-src") ||
        $(el).closest("div").find("img").first().attr("src") ||
        "";

      articles.push({
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        isInternational: false,
        feedHint: "general",
        headline: rawText.slice(0, 140),
        excerpt: "",
        originalUrl: fullUrl,
        imageUrl: cleanImageUrl(img, "https://www.sport5.co.il"),
        publishedAt: formatIsraelTime(Date.now()),
        pubDateTimestamp: Date.now(),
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
  /cookie/i,
  /privacy policy/i,
  /sign up/i,
  /subscribe/i,
  /newsletter/i,
  /follow us/i,
  /all rights reserved/i,
  /getty images/i,
  /read more/i,
  /להורדת האפליקציה/,
  /כל הזכויות שמורות/,
  /צפו בתקציר/,
  /האזינו לפודקאסט/,
  /עקבו אחרינו/,
  /לכתבה המלאה/,
  /לחצו כאן/,
  /הצטרפו לערוץ/,
];

function isValidParagraph(text) {
  if (!text || text.length < 30) return false;
  return !NOISE_PARAGRAPH_PATTERNS.some((rx) => rx.test(text));
}

function dedupeParagraphs(list) {
  const seen = new Set();
  const out = [];
  for (const p of list) {
    const cleaned = p.replace(/\s+/g, " ").trim();
    if (!isValidParagraph(cleaned)) continue;
    const key = cleaned.slice(0, 70);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function splitArticleBodyString(bodyStr) {
  if (!bodyStr || typeof bodyStr !== "string") return [];
  const byLine = bodyStr
    .split(/\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 30);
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
            result.imageUrl =
              typeof node.image[0] === "string" ? node.image[0] : node.image[0].url || "";
          } else if (node.image.url) {
            result.imageUrl = node.image.url;
          }
        }
        if (!result.author && node.author) {
          if (typeof node.author === "string") result.author = node.author;
          else if (Array.isArray(node.author) && node.author[0]?.name) {
            result.author = node.author
              .map((a) => a.name)
              .filter(Boolean)
              .join(", ");
          } else if (node.author.name) {
            result.author = node.author.name;
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  });
  return result;
}

async function fetchFullArticleDetails(url, sourceId) {
  const empty = { paragraphs: [], wordCount: 0, imageUrl: "", author: "", description: "" };
  if (!url) return empty;

  try {
    // ESPN and Football.London work reliably with simple UA without Chrome TLS/he-IL heuristics triggering 202/403
    const res = await fetchWithTimeout(
      url,
      8500,
      sourceId === "espn" || sourceId === "footballlondon"
    );
    if (!res.ok) return empty;
    const html = await res.text();
    const origin = new URL(url).origin;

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
    const metaAuthor =
      jsonLd.author || $raw('meta[name="author"]').attr("content") || "";

    const $sel = cheerio.load(html);
    $sel(
      "script, style, noscript, nav, header, footer, aside, .ad, .ads, .advertisement, .comments, .related-articles, .outbrain"
    ).remove();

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
      $sel(customSelector)
        .map((_, el) => $sel(el).text())
        .get()
    );

    let readabilityParagraphs = [];
    let readabilityByline = "";
    try {
      const dom = new JSDOM(html, { url });
      const reader = new Readability(dom.window.document);
      const parsed = reader.parse();
      if (parsed?.content) {
        const $r = cheerio.load(parsed.content);
        readabilityParagraphs = dedupeParagraphs(
          $r("p, li, h2, h3")
            .map((_, el) => $r(el).text())
            .get()
        );
      }
      readabilityByline = parsed?.byline || "";
    } catch {
      // Ignore DOM parsing errors on atypical layouts
    }

    const candidates = [jsonLd.paragraphs, selectorParagraphs, readabilityParagraphs];
    candidates.sort((a, b) => countWords(b.join(" ")) - countWords(a.join(" ")));
    const bestParagraphs = candidates[0].slice(0, 30);
    const wordCount = countWords(bestParagraphs.join(" "));

    return {
      paragraphs: bestParagraphs,
      wordCount,
      imageUrl: cleanImageUrl(metaImage, origin),
      author: cleanText(metaAuthor || readabilityByline).slice(0, 60),
      description: cleanText(metaDesc).slice(0, 260),
    };
  } catch {
    return empty;
  }
}

function determineStoryType(headline, paragraphs, wordCount, sourceLang) {
  const h = (headline || "").toLowerCase();
  const isExplicitEditorial =
    h.includes("טור דעה") ||
    h.includes("טור:") ||
    h.includes("פרשנות") ||
    h.includes("ניתוח") ||
    h.includes("ריאיון") ||
    h.includes("ראיון מיוחד") ||
    h.includes("ראיון בלעדי") ||
    h.includes("פרופיל") ||
    h.includes("מאחורי הקלעים") ||
    h.includes("הסיפור") ||
    h.includes("long read") ||
    h.includes("in-depth") ||
    h.includes("analysis") ||
    h.includes("feature") ||
    h.includes("opinion") ||
    h.includes("column") ||
    h.includes("the big interview");

  if (sourceLang === "he") {
    if (wordCount >= 520 && paragraphs.length >= 6) return "story";
    if (isExplicitEditorial && wordCount >= 350) return "story";
    return "breaking";
  }

  if (wordCount >= 650 && paragraphs.length >= 6) return "story";
  if (isExplicitEditorial && wordCount >= 380) return "story";
  return "breaking";
}

function hasAny(text, terms) {
  return terms.some((t) => text.includes(t));
}

const NBA_TERMS = [
  "nba",
  "דני אבדיה",
  "אבדיה",
  "avdija",
  "דני וולף",
  "בן שרף",
  "פורטלנד",
  "blazers",
  "לייקרס",
  "lakers",
  "סלטיקס",
  "celtics",
  "ווריורס",
  "גולדן סטייט",
  "warriors",
  "נאגטס",
  "nuggets",
  "באקס",
  "bucks",
  "מאבריקס",
  "mavericks",
  "ת'אנדר",
  "אוקלהומה סיטי",
  "thunder",
  "ניקס",
  "knicks",
  "ברוקלין",
  "נטס",
  "nets",
  "ממפיס",
  "גריזליס",
  "grizzlies",
  "דטרויט",
  "פיסטונס",
  "pistons",
  "סן אנטוניו",
  "san antonio",
  "אטלנטה הוקס",
  "שארלוט הורנטס",
  "שיקגו בולס",
  "קליבלנד קאבלירס",
  "יוסטון רוקטס",
  "אינדיאנה פייסרס",
  "קליפרס",
  "מיאמי היט",
  "מינסוטה טימברוולבס",
  "ניו אורלינס פליקנס",
  "אורלנדו מג'יק",
  "פילדלפיה סיקסרס",
  "פיניקס סאנס",
  "סקרמנטו קינגס",
  "טורונטו ראפטורס",
  "יוטה ג'אז",
  "וושינגטון וויזארדס",
  "לברון ג'יימס",
  "lebron",
  "סטף קרי",
  "סטפן קרי",
  "stephen curry",
  "לוקה דונצ'יץ'",
  "דונצ'יץ'",
  "דונציץ",
  "doncic",
  "יוקיץ'",
  "jokic",
  "יאניס",
  "giannis",
  "וומבניאמה",
  "wembanyama",
  "שיי גילג'ס",
  "gilgeous",
];

const TOTTENHAM_TERMS = [
  "טוטנהאם",
  "tottenham",
  "hotspur",
  "פוסטקוגלו",
  "postecoglou",
  "סולאנקה",
  "solanke",
  "קולוסבסקי",
  "kulusevski",
  "מדיסון",
  "maddison",
  "יונג מין סון",
  "heung-min son",
  "כריסטיאן רומרו",
  "cristian romero",
  "ואן דה ון",
  "van de ven",
  "ויקאריו",
  "vicario",
  "דניאל לוי",
  "daniel levy",
  "איגור טודור",
  "igor tudor",
  "פדרו פורו",
  "pedro porro",
];

function classifyCategoryAndBadge(article) {
  const headAndExcerpt = `${article.headline} ${article.excerpt}`.toLowerCase();
  const bodySample = (article.contentParagraphs || []).slice(0, 2).join(" ").toLowerCase();
  const text = `${headAndExcerpt} ${bodySample}`;

  const isNbaContext =
    article.feedHint === "nba" ||
    (article.feedHint !== "football" &&
      article.feedHint !== "tottenham" &&
      NBA_TERMS.some((term) => matchesConceptTerm(text, term)));

  // 1. Tottenham Hotspur (strictly headline/excerpt for non-Spurs feeds so Chelsea/Barca rumors stay accurate)
  const spursInHeadOrExcerpt =
    !isNbaContext &&
    (hasAny(headAndExcerpt, TOTTENHAM_TERMS) ||
      (headAndExcerpt.includes("spurs") &&
        !headAndExcerpt.includes("san antonio") &&
        !headAndExcerpt.includes("basketball")) ||
      (headAndExcerpt.includes("פוצ'טינו") &&
        hasAny(headAndExcerpt, ["טוטנהאם", "tottenham", "לונדון"])));

  const spursConfirmedInFeed =
    article.feedHint === "tottenham" &&
    !isNbaContext &&
    (hasAny(text, TOTTENHAM_TERMS) || text.includes("spurs"));

  if (spursInHeadOrExcerpt || spursConfirmedInFeed) {
    return {
      category: "tottenham",
      categoryLabel: CATEGORY_LABELS.tottenham,
      competitionBadge: "טוטנהאם · פרמייר ליג",
    };
  }

  // 2. Israel National Football Team
  if (
    hasAny(text, ["נבחרת ישראל", "נבחרת הנוער", "רן בן שמעון", "בן שמעון", "גאנדלמן", "אלי דסה"]) ||
    (text.includes("ישראל") && hasAny(text, ["מוקדמות מונדיאל", "ליגת האומות", "מוקדמות היורו"])) ||
    (text.includes("נבחרת") && hasAny(text, ["אוסקר גלוך", "גלוך", "מנור סולומון", "דניאל פרץ", "ענאן חלאילי", "התאחדות"]))
  ) {
    return {
      category: "israeli-football",
      categoryLabel: CATEGORY_LABELS["israeli-football"],
      competitionBadge: "נבחרת ישראל",
    };
  }

  // 3. EuroLeague & European Basketball
  if (
    hasAny(text, [
      "יורוליג",
      "euroleague",
      "יורוקאפ",
      "eurocup",
      "פיינל פור",
      "עודד קטש",
      "בולדווין",
      "ווייד בולדווין",
      "תמיר בלאט",
      "סורקין",
      "ג'יילן הורד",
      "איטודיס",
      "itoudis",
      "ג'ונתן מוטלי",
      "עופר ינאי",
      "פנרבחצ'ה",
      "פנאתינייקוס",
      "פנאתינאיקוס",
    ]) ||
    (text.includes("קטש") && text.includes("מכבי")) ||
    (text.includes("אולימפיאקוס") && hasAny(text, ["כדורסל", "יורוליג", "מכבי", "ברצוקאס"]))
  ) {
    return {
      category: "euroleague",
      categoryLabel: CATEGORY_LABELS.euroleague,
      competitionBadge:
        text.includes("יורוקאפ") || text.includes("eurocup") ? "יורוקאפ" : "יורוליג",
    };
  }

  // 4. NBA
  if (isNbaContext) {
    return {
      category: "nba",
      categoryLabel: CATEGORY_LABELS.nba,
      competitionBadge: "NBA",
    };
  }

  // 5. Israeli Basketball
  if (
    hasAny(text, [
      "ליגת ווינר סל",
      "ווינר סל",
      "איגוד הכדורסל",
      "גביע המדינה בכדורסל",
      "הפועל חולון",
      "בני הרצליה",
      "עירוני נס ציונה",
      "מכבי רמת גן",
      "הפועל גליל עליון",
      "אליצור נתניה",
      "הפועל עפולה",
      "גיא גודס",
      "דני פרנקו",
      "יונתן אלון",
      "קרוניץ'",
      "פיני גרשון",
      "דייויד בלאט",
    ]) ||
    hasAny(text, ["כדורסל", "ריבאונדים", "שלשות", "היכל מנורה", "דאנק"])
  ) {
    return {
      category: "israeli-basketball",
      categoryLabel: CATEGORY_LABELS["israeli-basketball"],
      competitionBadge: "ליגת ווינר סל",
    };
  }

  // 6. Global Individual / Other Sports (Check European football stars first so Ronaldinho never matches Tennis!)
  const isClearFootballEntity = hasAny(text, [
    "רונאלדיניו",
    "רונאלדו",
    "מסי",
    "אמבפה",
    "ויניסיוס",
    "ברצלונה",
    "ריאל מדריד",
    "פרמייר ליג",
    "ליגת האלופות",
    "כדורגל",
  ]);
  const isAfcWimbledon = text.includes("afc wimbledon") || text.includes("league one") || text.includes("efl");
  if (
    !isAfcWimbledon &&
    !isClearFootballEntity &&
    article.feedHint !== "football" &&
    (hasAny(text, [
      "טניס",
      "ווימבלדון",
      "רולאן גארוס",
      "אוסטרליה הפתוחה",
      "גראנד סלאם",
      "מדורגת",
      "אלקראס",
      "ג'וקוביץ'",
      "סבאלנקה",
      "שוויונטק",
      "אנדרייבה",
      "סביטולינה",
    ]) || /\b(tennis|atp|wta|wimbledon)\b/i.test(text))
  ) {
    return {
      category: "global-stories",
      categoryLabel: CATEGORY_LABELS["global-stories"],
      competitionBadge: "טניס עולמי",
    };
  }

  if (
    article.feedHint !== "football" &&
    hasAny(text, ["פורמולה 1", "formula 1", "ורסטאפן", "verstappen", "המילטון", "hamilton"])
  ) {
    return {
      category: "global-stories",
      categoryLabel: CATEGORY_LABELS["global-stories"],
      competitionBadge: "פורמולה 1",
    };
  }

  if (
    article.feedHint !== "football" &&
    hasAny(text, ["אולימפיאדה", "olympic", "אתלטיקה", "athletics", "מרתון", "שחייה", "ג'ודו", "התעמלות"])
  ) {
    return {
      category: "global-stories",
      categoryLabel: CATEGORY_LABELS["global-stories"],
      competitionBadge: "ספורט עולמי",
    };
  }

  // 7. Explicit Israeli Domestic Football (Checked on headline/excerpt + reliable keywords)
  const isExplicitIsraeliFootball = hasAny(text, [
    "ליגת העל",
    "הליגה הלאומית",
    "גביע המדינה",
    "מכבי חיפה",
    "מכבי תל אביב",
    "מכבי ת\"א",
    "הפועל באר שבע",
    "הפועל ב\"ש",
    "בית\"ר ירושלים",
    "ביתר ירושלים",
    "הפועל תל אביב",
    "הפועל ת\"א",
    "הפועל חיפה",
    "מכבי נתניה",
    "בני סכנין",
    "מ.ס. אשדוד",
    "עירוני טבריה",
    "קריית שמונה",
    "מכבי פתח תקווה",
    "הפועל ירושלים",
    "הפועל פתח תקווה",
    "התאחדות הכדורגל",
    "ליאור רפאלוב",
    "רפאלוב",
    "ברק בכר",
    "רוני לוי",
    "יוסי אבוקסיס",
    "ברק יצחקי",
    "ערן זהבי",
    "דיא סבע",
    "ירדן שועה",
    "דור תורג'מן",
    "אליניב ברדה",
    "מסאי דגו",
    "רן קוז'וק",
  ]);

  if (isExplicitIsraeliFootball && article.feedHint !== "football" && !article.isInternational) {
    return {
      category: "israeli-football",
      categoryLabel: CATEGORY_LABELS["israeli-football"],
      competitionBadge: "ליגת העל",
    };
  }

  // 8. European & World Football (Clubs + Foreign National Teams)
  const isEuropeanFootball =
    article.feedHint === "football" ||
    hasAny(text, [
      "ליגת האלופות",
      "champions league",
      "הליגה האירופית",
      "europa league",
      "פרמייר ליג",
      "premier league",
      "לה ליגה",
      "la liga",
      "סרייה א",
      "serie a",
      "בונדסליגה",
      "bundesliga",
      "ארסנל",
      "arsenal",
      "ליברפול",
      "liverpool",
      "מנצ'סטר סיטי",
      "manchester city",
      "man city",
      "מנצ'סטר יונייטד",
      "manchester united",
      "man utd",
      "צ'לסי",
      "chelsea",
      "ניוקאסל",
      "newcastle",
      "אסטון וילה",
      "aston villa",
      "ריאל מדריד",
      "real madrid",
      "ברצלונה",
      "barcelona",
      "אתלטיקו מדריד",
      "atletico",
      "באיירן מינכן",
      "bayern",
      "דורטמונד",
      "dortmund",
      "פ.ס.ז'",
      "psg",
      "יובנטוס",
      "juventus",
      "אינטר",
      "inter milan",
      "מילאן",
      "ac milan",
      "נאפולי",
      "napoli",
      "ריינג'רס",
      "rangers",
      "סלטיק",
      "celtic",
      "גווארדיולה",
      "guardiola",
      "ארטטה",
      "arteta",
      "ארנה סלוט",
      "arne slot",
      "מרסקה",
      "maresca",
      "אמורים",
      "amorim",
      "אמבפה",
      "mbappe",
      "ויניסיוס",
      "vinicius",
      "בלינגהאם",
      "bellingham",
      "יאמאל",
      "yamal",
      "פליק",
      "flick",
      "אנצ'לוטי",
      "ancelotti",
      "רונאלדו",
      "ronaldo",
      "רונאלדיניו",
      "מסי",
      "messi",
      "מו סאלח",
      "salah",
      "הולאנד",
      "haaland",
      "טוכל",
      "tuchel",
      "הארי קיין",
      "kane",
      "נבחרת איטליה",
      "נבחרת פורטוגל",
      "נבחרת אנגליה",
      "נבחרת ספרד",
      "נבחרת צרפת",
      "נבחרת גרמניה",
      "נבחרת ברזיל",
      "נבחרת ארגנטינה",
      "נבחרת הולנד",
      "מונדיאל",
      "world cup",
      "ליגת האומות",
      "nations league",
      "fa cup",
    ]);

  if (isEuropeanFootball) {
    let badge = "כדורגל אירופי ועולמי";
    if (hasAny(text, ["ליגת האלופות", "champions league"])) badge = "ליגת האלופות";
    else if (hasAny(text, ["fa cup", "הגביע האנגלי"])) badge = "הגביע האנגלי · FA Cup";
    else if (
      hasAny(text, [
        "פרמייר ליג",
        "premier league",
        "ארסנל",
        "arsenal",
        "ליברפול",
        "liverpool",
        "מנצ'סטר סיטי",
        "man city",
        "מנצ'סטר יונייטד",
        "man utd",
        "צ'לסי",
        "chelsea",
        "ניוקאסל",
        "אסטון וילה",
        "גווארדיולה",
        "מרסקה",
        "הארי קיין",
      ])
    ) {
      badge = "פרמייר ליג";
    } else if (
      hasAny(text, [
        "לה ליגה",
        "la liga",
        "ריאל מדריד",
        "real madrid",
        "ברצלונה",
        "barcelona",
        "אמבפה",
        "ויניסיוס",
        "יאמאל",
      ])
    ) {
      badge = "לה ליגה";
    } else if (
      hasAny(text, [
        "נבחרת",
        "מונדיאל",
        "world cup",
        "ליגת האומות",
        "nations league",
        "פורטוגל",
        "portugal",
        "ספרד",
        "spain",
        "איטליה",
      ])
    ) {
      badge = "נבחרות ומונדיאל";
    }

    return {
      category: "uefa-tournaments",
      categoryLabel: CATEGORY_LABELS["uefa-tournaments"],
      competitionBadge: badge,
    };
  }

  // Safe fallbacks — never label unknown news as ליגת העל
  if (article.isInternational) {
    return {
      category: "uefa-tournaments",
      categoryLabel: CATEGORY_LABELS["uefa-tournaments"],
      competitionBadge: "כדורגל עולמי",
    };
  }

  return {
    category: "global-stories",
    categoryLabel: CATEGORY_LABELS["global-stories"],
    competitionBadge: "חדשות ספורט",
  };
}

// =========================================================================
// Bilingual Canonical Feature Extractor (Headline-Focused to stop snowballs)
// =========================================================================
const BILINGUAL_CONCEPTS = [
  // Clubs & National Teams
  { id: "TEAM_TOTTENHAM", type: "team", terms: ["טוטנהאם", "tottenham", "hotspur", "spurs"] },
  { id: "TEAM_ISRAEL_NT", type: "team", terms: ["נבחרת ישראל", "נבחרת הנוער", "בן שמעון", "israel national"] },
  { id: "TEAM_MACCABI_HAIFA", type: "team", terms: ["מכבי חיפה", "ליאור רפאלוב", "רפאלוב", "maccabi haifa"] },
  { id: "TEAM_MACCABI_TA", type: "team", terms: ["מכבי תל אביב", "מכבי ת\"א", "maccabi tel aviv"] },
  { id: "TEAM_HAPOEL_TA", type: "team", terms: ["הפועל תל אביב", "הפועל ת\"א", "hapoel tel aviv"] },
  { id: "TEAM_HAPOEL_BS", type: "team", terms: ["הפועל באר שבע", "הפועל ב\"ש", "באר שבע"] },
  { id: "TEAM_BEITAR", type: "team", terms: ["בית\"ר ירושלים", "ביתר ירושלים"] },
  { id: "TEAM_HAPOEL_HOLON", type: "team", terms: ["הפועל חולון"] },
  { id: "TEAM_REAL_MADRID", type: "team", terms: ["ריאל מדריד", "real madrid"] },
  { id: "TEAM_BARCELONA", type: "team", terms: ["ברצלונה", "בארסה", "barcelona", "barca"] },
  { id: "TEAM_LIVERPOOL", type: "team", terms: ["ליברפול", "liverpool", "anfield"] },
  { id: "TEAM_MAN_CITY", type: "team", terms: ["מנצ'סטר סיטי", "manchester city", "man city"] },
  { id: "TEAM_MAN_UTD", type: "team", terms: ["מנצ'סטר יונייטד", "manchester united", "man utd"] },
  { id: "TEAM_ARSENAL", type: "team", terms: ["ארסנל", "arsenal"] },
  { id: "TEAM_CHELSEA", type: "team", terms: ["צ'לסי", "chelsea"] },
  { id: "TEAM_ASTON_VILLA", type: "team", terms: ["אסטון וילה", "aston villa"] },
  { id: "TEAM_LEEDS", type: "team", terms: ["לידס", "leeds"] },
  { id: "TEAM_CRYSTAL_PALACE", type: "team", terms: ["קריסטל פאלאס", "crystal palace"] },
  { id: "TEAM_EVERTON", type: "team", terms: ["אברטון", "everton"] },
  { id: "TEAM_PORTUGAL", type: "team", terms: ["פורטוגל", "portugal"] },
  { id: "TEAM_DENMARK", type: "team", terms: ["דנמרק", "denmark"] },
  { id: "TEAM_SPAIN", type: "team", terms: ["נבחרת ספרד", "spain"] },
  { id: "TEAM_ENGLAND", type: "team", terms: ["נבחרת אנגליה", "england"] },
  { id: "TEAM_BRAZIL", type: "team", terms: ["ברזיל", "brazil"] },
  { id: "TEAM_JAPAN", type: "team", terms: ["יפן", "japan"] },
  { id: "TEAM_BLAZERS", type: "team", terms: ["פורטלנד", "blazers"] },
  { id: "TEAM_LAKERS", type: "team", terms: ["לייקרס", "lakers"] },
  { id: "TEAM_WARRIORS", type: "team", terms: ["גולדן סטייט", "warriors"] },
  { id: "TEAM_CELTICS", type: "team", terms: ["סלטיקס", "celtics"] },

  { id: "TEAM_NETS", type: "team", terms: ["brooklyn nets", "nets", "ברוקלין", "נטס"] },
  { id: "TEAM_BULLS", type: "team", terms: ["bulls", "שיקגו בולס"] },
  { id: "TEAM_SAN_ANTONIO", type: "team", terms: ["san antonio", "סן אנטוניו"] },
  { id: "TEAM_TIMBERWOLVES", type: "team", terms: ["timberwolves", "wolves", "מינסוטה"] },
  { id: "TEAM_SIXERS", type: "team", terms: ["76ers", "sixers", "פילדלפיה", "סיקסרס"] },
  { id: "TEAM_NUGGETS", type: "team", terms: ["nuggets", "דנבר", "נאגטס"] },
  { id: "TEAM_SUNS", type: "team", terms: ["suns", "פיניקס", "סאנס"] },
  { id: "TEAM_BUCKS", type: "team", terms: ["bucks", "מילווקי", "באקס"] },
  { id: "TEAM_KNICKS", type: "team", terms: ["knicks", "ניקס"] },
  { id: "TEAM_MAVERICKS", type: "team", terms: ["mavericks", "mavs", "דאלאס", "מאבריקס"] },
  { id: "TEAM_THUNDER", type: "team", terms: ["thunder", "אוקלהומה", "ת'אנדר"] },
  { id: "TEAM_CAVALIERS", type: "team", terms: ["cavaliers", "cavs", "קליבלנד", "קאבלירס"] },
  { id: "TEAM_HEAT", type: "team", terms: ["miami heat", "מיאמי היט"] },
  { id: "TEAM_GRIZZLIES", type: "team", terms: ["grizzlies", "ממפיס", "גריזליס"] },
  { id: "TEAM_GERMANY", type: "team", terms: ["germany", "נבחרת גרמניה", "גרמניה"] },
  { id: "TEAM_NETHERLANDS", type: "team", terms: ["netherlands", "holland", "נבחרת הולנד", "הולנד"] },
  { id: "TEAM_FRANCE", type: "team", terms: ["france", "נבחרת צרפת", "צרפת"] },
  { id: "TEAM_SCOTLAND", type: "team", terms: ["scotland", "נבחרת סקוטלנד", "סקוטלנד"] },
  { id: "TEAM_SWITZERLAND", type: "team", terms: ["switzerland", "נבחרת שוויץ", "שוויץ"] },
  { id: "TEAM_USMNT", type: "team", terms: ["usmnt", "נבחרת ארה\"ב", "ארצות הברית"] },

  // Specific People
  { id: "PERSON_BEN_SHIMON", type: "person", terms: ["רן בן שמעון", "בן שמעון", "ben shimon"] },
  { id: "PERSON_GLOUKH", type: "person", terms: ["גלוך", "gloukh"] },
  { id: "PERSON_DANIEL_PERETZ", type: "person", terms: ["דניאל פרץ"] },
  { id: "PERSON_BACHAR", type: "person", terms: ["ברק בכר", "בכר"] },
  { id: "PERSON_KATASH", type: "person", terms: ["עודד קטש", "קטש", "kattash"] },
  { id: "PERSON_ITOUDIS", type: "person", terms: ["איטודיס", "itoudis"] },
  { id: "PERSON_POCHETTINO", type: "person", terms: ["פוצ'טינו", "פוצ'", "pochettino", "poch"] },
  { id: "PERSON_POSTECOGLOU", type: "person", terms: ["פוסטקוגלו", "postecoglou"] },
  { id: "PERSON_TUDOR", type: "person", terms: ["איגור טודור", "tudor"] },
  { id: "PERSON_DE_LA_FUENTE", type: "person", terms: ["דה לה פואנטה", "de la fuente"] },
  { id: "PERSON_TUCHEL", type: "person", terms: ["טוכל", "tuchel"] },
  { id: "PERSON_KANE", type: "person", terms: ["הארי קיין", "harry kane"] },
  { id: "PERSON_MARESCA", type: "person", terms: ["מרסקה", "maresca"] },
  { id: "PERSON_GUARDIOLA", type: "person", terms: ["גווארדיולה", "פפ", "guardiola", "pep"] },
  { id: "PERSON_SALAH", type: "person", terms: ["מו סאלח", "סאלח", "salah"] },
  { id: "PERSON_YAMAL", type: "person", terms: ["יאמאל", "yamal"] },
  { id: "PERSON_RONALDO", type: "person", terms: ["רונאלדו", "ronaldo"] },
  { id: "PERSON_RONALDINHO", type: "person", terms: ["רונאלדיניו", "ronaldinho"] },
  { id: "PERSON_WIRTZ", type: "person", terms: ["wirtz", "וירץ", "וויריץ'"] },
  { id: "PERSON_POCOGNOLI", type: "person", terms: ["pocognoli", "פוקוניולי"] },
  { id: "PERSON_RICE", type: "person", terms: ["declan rice", "rice", "דקלן רייס"] },
  { id: "PERSON_KLOPP", type: "person", terms: ["klopp", "קלופ"] },
  // Tottenham Squad & Academy
  { id: "PERSON_WILLIAMS_BARNETT", type: "person", terms: ["williams-barnett", "williams barnett", "ווילאמס-בארנט", "וויליאמס בארנט", "וויליאמס-בארנט"] },
  { id: "PERSON_BERGVALL", type: "person", terms: ["bergvall", "ברגוואל"] },
  { id: "PERSON_ARCHIE_GRAY", type: "person", terms: ["archie gray", "ארצ'י גריי"] },
  { id: "PERSON_MIKEY_MOORE", type: "person", terms: ["mikey moore", "מייקי מור"] },
  { id: "PERSON_SOLANKE", type: "person", terms: ["solanke", "סולאנקה"] },
  { id: "PERSON_SON", type: "person", terms: ["son heung-min", "heung-min son", "יונג מין סון"] },
  { id: "PERSON_MADDISON", type: "person", terms: ["maddison", "מדיסון"] },
  { id: "PERSON_KULUSEVSKI", type: "person", terms: ["kulusevski", "קולוסבסקי"] },
  { id: "PERSON_PORRO", type: "person", terms: ["pedro porro", "porro", "פדרו פורו"] },
  { id: "PERSON_ROMERO", type: "person", terms: ["cristian romero", "romero", "רומרו"] },
  { id: "PERSON_VAN_DE_VEN", type: "person", terms: ["van de ven", "ואן דה ון"] },
  { id: "PERSON_VICARIO", type: "person", terms: ["vicario", "ויקאריו"] },
  { id: "PERSON_RICHARLISON", type: "person", terms: ["richarlison", "רישארליסון"] },
  { id: "PERSON_BENTANCUR", type: "person", terms: ["bentancur", "בנטנקור"] },
  { id: "PERSON_LANGE", type: "person", terms: ["johan lange", "lange"] },
  { id: "PERSON_FRANK", type: "person", terms: ["thomas frank", "תומאס פרנק"] },
  // NBA Stars
  { id: "PERSON_WEMBANYAMA", type: "person", terms: ["wembanyama", "wemby", "וומבניאמה", "וומבי"] },
  { id: "PERSON_AVDIJA", type: "person", terms: ["דני אבדיה", "אבדיה", "avdija"] },
  { id: "PERSON_DONCIC", type: "person", terms: ["דונצ'יץ'", "דונציץ", "doncic"] },
  { id: "PERSON_CURRY", type: "person", terms: ["סטף קרי", "סטפן קרי", "stephen curry"] },
  { id: "PERSON_LEBRON", type: "person", terms: ["לברון ג'יימס", "לברון", "lebron"] },
  { id: "PERSON_JOKIC", type: "person", terms: ["יוקיץ'", "jokic"] },
  { id: "PERSON_GIANNIS", type: "person", terms: ["יאניס", "giannis"] },
  { id: "PERSON_EMBIID", type: "person", terms: ["embiid", "אמביד"] },
  { id: "PERSON_EDWARDS", type: "person", terms: ["anthony edwards", "edwards", "אנתוני אדוורדס", "אדוורדס"] },
  { id: "PERSON_TATUM", type: "person", terms: ["tatum", "טייטום"] },
  { id: "PERSON_JAYLEN_BROWN", type: "person", terms: ["jaylen brown", "ג'יילן בראון"] },
  { id: "PERSON_MORANT", type: "person", terms: ["morant", "מוראנט"] },
  { id: "PERSON_SHAI", type: "person", terms: ["gilgeous-alexander", "shai", "שיי גילג'ס", "אלכסנדר"] },
  { id: "PERSON_BRUNSON", type: "person", terms: ["brunson", "בראנסון"] },
  { id: "PERSON_DURANT", type: "person", terms: ["durant", "דוראנט"] },
  { id: "PERSON_AD", type: "person", terms: ["anthony davis", "אנתוני דייויס"] },
];

const STOPWORDS = new Set([
  // Generic Hebrew & sports filler
  "את", "של", "על", "עם", "לא", "כי", "אם", "גם", "רק", "עוד", "אחר", "אחרי",
  "לפני", "תחת", "בין", "אל", "מן", "זה", "זאת", "אלה", "הוא", "היא", "הם", "הן",
  "אני", "אנחנו", "כל", "כבר", "מאוד", "יותר", "פחות", "נגד", "מול", "אצל", "כמו",
  "אבל", "או", "אז", "פה", "שם", "שוב", "תוך", "עד", "יכול", "צריך", "רוצה", "אמר",
  "אומרת", "טוען", "דיווח", "פרסום", "ראשון", "רשמי", "צפו", "ספורט", "כדורגל", "כדורסל",
  "נבחרת", "ליגת", "האומות", "מוקדמות", "מונדיאל", "יורו", "פרמייר", "הליגה", "מחזור",
  "משחק", "ניצחון", "הפסד", "תיקו", "שער", "דקות", "נקודות", "כדור", "שחקן", "קבוצה",
  "ישראל", "משחקים", "עונה", "עונתי",
  "חיפה", "מכבי", "הפועל", "תל", "אביב", "ברצלונה", "בארסה", "מדריד", "טוטנהאם",
  "פורטוגל", "אנגליה", "ספרד", "צרפת", "צ'לסי", "ארסנל", "ליברפול", "סיטי", "יונייטד",
  "barca", "barcelona", "tottenham", "spurs", "hotspur", "chelsea", "arsenal",
  // Generic English & sports filler
  "the", "and", "for", "with", "that", "this", "from", "have", "has", "will", "are",
  "was", "were", "been", "about", "after", "before", "over", "under", "into", "your",
  "their", "our", "they", "what", "when", "where", "who", "how", "why", "could",
  "would", "should", "says", "said", "report", "news", "latest", "update", "watch",
  "talking", "points", "premier", "league", "nations", "world", "cup", "football",
  "soccer", "match", "manager", "coach", "player", "win", "loss", "draw", "against",
  "over", "under", "weekend", "things", "look", "out", "live", "roundup",
  "star", "stars", "former", "player", "players", "club", "team", "game", "games",
  "deal", "transfer", "season", "first", "time", "back", "make", "makes", "made",
  "explain", "explains", "boss", "chief", "women", "men", "manage", "managing",
]);

const PROPER_NOUN_IGNORE = new Set([
  ...STOPWORDS,
  "united", "city", "real", "madrid", "hotspur", "crystal", "palace", "aston",
  "villa", "leeds", "everton", "liverpool", "manchester", "london", "north",
  "west", "east", "south", "golden", "state", "san", "antonio", "los",
  "angeles", "new", "york", "miami", "heat", "brooklyn", "memphis", "minnesota",
  "philadelphia", "denver", "phoenix", "milwaukee", "dallas", "oklahoma",
  "cleveland", "chicago", "boston", "portland", "atlanta", "indiana", "orlando",
  "toronto", "utah", "detroit", "houston", "charlotte", "sacramento",
  "england", "spain", "france", "germany", "portugal", "scotland", "switzerland",
  "netherlands", "holland", "brazil", "japan", "italy", "israel", "romania",
  "european", "british", "english", "spanish", "french", "german", "scottish",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december", "champions", "europa",
  "conference", "super", "academy", "wonderkid", "teen", "teenage", "young",
  "future", "contract", "injury", "return", "inside", "meet", "reveal",
  "reveals", "agree", "agrees", "agreed", "amid", "despite", "following",
  "three", "four", "five", "seven", "eight", "nine", "ten", "best", "top", "big",
]);

function normalizeToken(token) {
  let t = token
    .toLowerCase()
    .replace(/['’]s$/i, "")
    .replace(/s['’]$/i, "s")
    .replace(/["'״׳.,:;!?()[\]{}–—\-/\\]/g, "")
    .trim();
  if (!t || t.length < 3) return "";

  const isHebrew = /[\u0590-\u05ff]/.test(t);
  if (isHebrew && t.length >= 5) {
    for (const prefix of ["וה", "שה", "בה", "לה", "מה", "כה"]) {
      if (t.startsWith(prefix) && t.length - prefix.length >= 3) {
        t = t.slice(prefix.length);
        break;
      }
    }
  }
  if (isHebrew && t.length >= 4) {
    for (const prefix of ["ה", "ו", "ש", "ב", "ל", "מ", "כ"]) {
      if (t.startsWith(prefix) && t.length - 1 >= 3) {
        t = t.slice(1);
        break;
      }
    }
  }

  if (t.length < 3 || STOPWORDS.has(t)) return "";
  return t;
}

function tokenizeRoots(text = "") {
  const roots = new Set();
  for (const w of String(text).split(/\s+/)) {
    const norm = normalizeToken(w);
    if (norm) roots.add(norm);
    if (/[-–—]/.test(w)) {
      for (const part of w.split(/[-–—]+/)) {
        const partNorm = normalizeToken(part);
        if (partNorm) roots.add(partNorm);
      }
    }
  }
  return roots;
}

function extractProperNouns(headline = "") {
  const nouns = new Set();
  if (!headline) return nouns;
  const rawTokens = String(headline).split(/\s+/);
  for (const raw of rawTokens) {
    const cleaned = raw
      .replace(/^["'“‘(\[]+|["'”’.,:;!?)\]]+$/g, "")
      .replace(/['’]s$/i, "")
      .replace(/s['’]$/i, "s");
    if (!cleaned || cleaned.length < 4) continue;
    // Match capitalized words or hyphenated capitalized surnames (e.g. Williams-Barnett)
    if (!/^[A-Z][a-zA-Z]{2,}(?:-[A-Z][a-zA-Z]{2,})*$/.test(cleaned)) continue;
    // Skip all-caps short acronyms (NBA, VAR, UEFA, USMNT)
    if (cleaned === cleaned.toUpperCase()) continue;

    const lower = cleaned.toLowerCase();
    if (PROPER_NOUN_IGNORE.has(lower)) continue;
    nouns.add(lower);
    if (lower.includes("-")) {
      for (const part of lower.split("-")) {
        if (part.length >= 4 && !PROPER_NOUN_IGNORE.has(part)) {
          nouns.add(part);
        }
      }
    }
  }
  return nouns;
}

function matchesConceptTerm(text, term) {
  if (!/[\u0590-\u05ff]/.test(term) && /^[a-z0-9\s'-]+$/i.test(term) && term.length <= 5) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(text);
  }
  return text.includes(term);
}

function extractCanonicalFeatures(article) {
  // Match concepts strictly on headline (+ short excerpt for Hebrew) so passing rival mentions don't pollute English clusters
  const focusText =
    article.sourceLang === "he"
      ? `${article.headline} ${(article.excerpt || "").slice(0, 60)}`.toLowerCase()
      : (article.headline || "").toLowerCase();
  const isNba = article.category === "nba";
  const concepts = new Set();
  const teamConcepts = [];
  const personConcepts = [];

  for (const entry of BILINGUAL_CONCEPTS) {
    if (entry.id === "TEAM_TOTTENHAM" && isNba) continue;
    if (
      entry.terms.some((term) => {
        if (term === "spurs" && focusText.includes("san antonio")) return false;
        return matchesConceptTerm(focusText, term);
      })
    ) {
      concepts.add(entry.id);
      if (entry.type === "team" && !teamConcepts.includes(entry.id)) teamConcepts.push(entry.id);
      if (entry.type === "person" && !personConcepts.includes(entry.id)) {
        personConcepts.push(entry.id);
      }
    }
  }

  if (article.category === "tottenham" && !concepts.has("TEAM_TOTTENHAM")) {
    concepts.add("TEAM_TOTTENHAM");
    teamConcepts.push("TEAM_TOTTENHAM");
  }

  const headlineRoots = tokenizeRoots(article.headline);
  const properNouns = extractProperNouns(article.headline);

  return {
    concepts,
    teamConcepts,
    personConcepts,
    headlineRoots,
    properNouns,
    primaryTeamConcept: teamConcepts[0] || null,
  };
}

function countIntersection(setA, setB) {
  let c = 0;
  for (const item of setA) {
    if (setB.has(item)) c++;
  }
  return c;
}

function areCategoriesCompatible(catA, catB) {
  if (catA === catB) return true;
  const footballCats = new Set(["israeli-football", "uefa-tournaments", "tottenham"]);
  return footballCats.has(catA) && footballCats.has(catB);
}

function isWomenHeadline(headline = "") {
  return /\b(women|wsl)\b|נשים/i.test(headline);
}

function shouldMergeArticles(anchor, candidate) {
  if (!areCategoriesCompatible(anchor.category, candidate.category)) return false;

  if (
    Math.abs((anchor.pubDateTimestamp || Date.now()) - (candidate.pubDateTimestamp || Date.now())) >
    36 * 3600 * 1000
  ) {
    return false;
  }

  if (isWomenHeadline(anchor.headline) !== isWomenHeadline(candidate.headline)) {
    return false;
  }

  const fA = anchor.features;
  const fB = candidate.features;

  // All Israel National Team coverage groups cleanly under a unified topic cluster
  if (fA.concepts.has("TEAM_ISRAEL_NT") && fB.concepts.has("TEAM_ISRAEL_NT")) {
    return true;
  }

  const sharedPersons = fA.personConcepts.filter((p) => fB.personConcepts.includes(p));
  const sharedHeadlineRoots = countIntersection(fA.headlineRoots, fB.headlineRoots);
  const sharedTeams = fA.teamConcepts.filter((t) => fB.teamConcepts.includes(t));
  const sharedProperNouns = countIntersection(fA.properNouns || new Set(), fB.properNouns || new Set());

  if (sharedTeams.length >= 2) return true;
  if (
    sharedPersons.length >= 1 &&
    (sharedTeams.length >= 1 || sharedHeadlineRoots >= 1 || anchor.category === candidate.category)
  ) {
    return true;
  }
  if (
    sharedProperNouns >= 1 &&
    (anchor.category === candidate.category || sharedTeams.length >= 1 || sharedHeadlineRoots >= 2)
  ) {
    return true;
  }

  const unionSize = fA.headlineRoots.size + fB.headlineRoots.size - sharedHeadlineRoots;
  const jaccard = unionSize > 0 ? sharedHeadlineRoots / unionSize : 0;
  if (sharedHeadlineRoots >= 2 && jaccard >= 0.18) return true;

  return false;
}

function dedupeClusterArticles(articles) {
  const seen = new Set();
  const out = [];
  const sorted = [...articles].sort((a, b) => {
    if (a.sourceLang === "he" && b.sourceLang !== "he") return -1;
    if (b.sourceLang === "he" && a.sourceLang !== "he") return 1;
    return (b.wordCount || 0) - (a.wordCount || 0);
  });

  for (const art of sorted) {
    const key = `${art.sourceId}:${canonicalizeUrl(art.originalUrl) || art.headline.slice(0, 40)}`;
    if (seen.has(key)) continue;
    const sameSourceCount = out.filter((x) => x.sourceId === art.sourceId).length;
    if (sameSourceCount >= 2) continue;
    seen.add(key);
    out.push(art);
  }
  return out;
}

function consolidateIsraelNtFloods(clusters) {
  const ntClusters = [];
  const others = [];
  for (const cl of clusters) {
    if (cl.some((a) => a.features?.concepts?.has("TEAM_ISRAEL_NT"))) {
      ntClusters.push(cl);
    } else {
      others.push(cl);
    }
  }
  if (ntClusters.length > 1) {
    const merged = dedupeClusterArticles(ntClusters.flat()).slice(0, 8);
    console.log(
      `  🔗 Consolidated ${ntClusters.length} Israel NT clusters -> 1 unified card (${merged.length} sources)`
    );
    others.push(merged);
  } else {
    others.push(...ntClusters);
  }
  return others;
}

function clusterDeterministically(articles) {
  const clusters = [];
  const assigned = new Set();

  for (let i = 0; i < articles.length; i++) {
    if (assigned.has(i)) continue;
    assigned.add(i);
    const anchor = articles[i];
    const group = [anchor];

    // Compare against the cluster ANCHOR only (prevents transitive snowball merges)
    for (let j = i + 1; j < articles.length; j++) {
      if (assigned.has(j)) continue;
      if (shouldMergeArticles(anchor, articles[j])) {
        group.push(articles[j]);
        assigned.add(j);
        console.log(
          `  🔗 MERGE: [${anchor.sourceName}] "${anchor.headline.slice(0, 28)}..." + [${articles[j].sourceName}] "${articles[j].headline.slice(0, 28)}..."`
        );
      }
    }
    clusters.push(group);
  }

  return consolidateIsraelNtFloods(clusters);
}

// =========================================================================
// Fast Gemini Semantic Cross-Language Deduplication & Hebrew Translation
// =========================================================================
function mergeStoriesGroup(groupStories) {
  const combinedArticles = dedupeClusterArticles(groupStories.flatMap((s) => s.articles || []));
  const withImage =
    groupStories.find((s) => s.imageUrl && s.imageUrl !== "/default-story-bg.jpg") ||
    groupStories[0];
  const anchor = groupStories[0];
  const maxWordCount = Math.max(...groupStories.map((s) => s.wordCount || 0));
  const latestTs = Math.max(...groupStories.map((s) => s.pubDateTimestamp || Date.now()));
  const finalStoryType = groupStories.some((s) => s.storyType === "story")
    ? "story"
    : "breaking";

  return {
    ...anchor,
    imageUrl: withImage.imageUrl || "/default-story-bg.jpg",
    storyType: finalStoryType,
    wordCount: maxWordCount,
    readingTimeMinutes: Math.max(1, Math.round(maxWordCount / 220)),
    pubDateTimestamp: latestTs,
    updatedAt: computeRelativeHebrewTime(latestTs),
    articles: combinedArticles,
  };
}

async function dedupeAndTranslateWithGemini(curatedStories) {
  if (!GEMINI_API_KEY) {
    console.log("No GEMINI_API_KEY configured — skipping Gemini semantic merge & translation pass.");
    return curatedStories;
  }
  if (!curatedStories || curatedStories.length === 0) return curatedStories;

  const inputItems = curatedStories.map((story, idx) => ({
    idx,
    cat: story.category,
    isHe: /[\u0590-\u05ff]/.test(story.headline),
    headline: story.headline,
    summary: (story.summary || "").slice(0, 120),
  }));
  const englishCount = inputItems.filter((item) => !item.isHe).length;

  const prompt = `You are the Chief Sports Editor of SportPulse, a Hebrew sports app.
Analyze these ${inputItems.length} stories and return compact JSON with TWO fields:
1. "merges": Array of index groups (ONLY groups of 2+ indices) where stories cover the EXACT SAME real-world match, transfer story, player performance, or specific news event (across EN+HE or same language). NEVER include singletons. Do NOT merge unrelated stories just because they share a team or league.
2. "translations": ONLY for items with isHe=false, translate headline & summary into crisp, factual journalistic Hebrew. Do NOT include items where isHe=true.

Return ONLY valid JSON:
{
  "merges": [[0, 4], [12, 31]],
  "translations": [
    { "idx": 0, "headlineHe": "...", "summaryHe": "..." }
  ]
}

Stories:
${JSON.stringify(inputItems)}`;

  for (const modelName of GEMINI_MODEL_CASCADE) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      console.log(`Calling ${modelName} to deduplicate & translate ${englishCount} English / ${inputItems.length} total stories...`);
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: "POST",
          signal: ctrl.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.15,
            },
          }),
        }
      );

      if (!res.ok) {
        const errBody = await res.text();
        console.warn(`${modelName} HTTP ${res.status}: ${errBody.slice(0, 180)}`);
        continue;
      }

      const payload = await res.json();
      const rawJsonText = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawJsonText) continue;

      const cleanedJson = rawJsonText
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```$/i, "")
        .trim();
      const parsed = JSON.parse(cleanedJson);
      const merges = Array.isArray(parsed?.merges) ? parsed.merges : [];
      const translations = Array.isArray(parsed?.translations) ? parsed.translations : [];
      if (englishCount > 0 && translations.length === 0) continue;

      const sanitizeCjk = (str = "") =>
        String(str)
          .replace(/[\u3000-\u9fff\uff00-\uffef]+/g, "")
          .replace(/\s+/g, " ")
          .trim();

      const usedIdxs = new Set();
      const idxToFinalStory = new Map();
      const mergedStories = [];
      let semanticMergesCount = 0;

      for (const group of merges) {
        if (!Array.isArray(group)) continue;
        const candidates = group.filter(
          (i) => Number.isInteger(i) && curatedStories[i] && !usedIdxs.has(i)
        );
        if (candidates.length < 2) continue;

        const heCandidate = candidates.find((i) =>
          /[\u0590-\u05ff]/.test(curatedStories[i].headline)
        );
        const anchorIdx = heCandidate !== undefined ? heCandidate : candidates[0];
        const anchorStory = curatedStories[anchorIdx];

        const compatibleIdxs = [anchorIdx];
        for (const idx of candidates) {
          if (idx === anchorIdx) continue;
          if (areCategoriesCompatible(anchorStory.category, curatedStories[idx].category)) {
            compatibleIdxs.push(idx);
          }
        }
        if (compatibleIdxs.length < 2) continue;

        for (const idx of compatibleIdxs) usedIdxs.add(idx);
        const merged = mergeStoriesGroup(compatibleIdxs.map((i) => curatedStories[i]));
        semanticMergesCount++;
        console.log(
          `  🤖 Gemini SEMANTIC MERGE: ${compatibleIdxs
            .map((i) => `[${i}] "${curatedStories[i].headline.slice(0, 28)}..."`)
            .join(" + ")}`
        );

        mergedStories.push(merged);
        for (const idx of compatibleIdxs) {
          idxToFinalStory.set(idx, merged);
        }
      }

      // Add all unmerged stories without ever dropping an item
      for (let i = 0; i < curatedStories.length; i++) {
        if (!usedIdxs.has(i)) {
          const copy = { ...curatedStories[i] };
          mergedStories.push(copy);
          idxToFinalStory.set(i, copy);
        }
      }

      let translatedCount = 0;
      const appliedTargets = new Set();
      for (const tr of translations) {
        const target = idxToFinalStory.get(tr.idx);
        if (!target || appliedTargets.has(target)) continue;

        const cleanHeadline = sanitizeCjk(tr.headlineHe || "");
        const cleanSummary = sanitizeCjk(tr.summaryHe || "");
        const needsHeadline = !/[\u0590-\u05ff]/.test(target.headline);
        const needsSummary = !/[\u0590-\u05ff]/.test(target.summary);

        if (needsHeadline && cleanHeadline && /[\u0590-\u05ff]/.test(cleanHeadline)) {
          target.headline = cleanHeadline;
          translatedCount++;
        }
        if ((needsHeadline || needsSummary) && cleanSummary && /[\u0590-\u05ff]/.test(cleanSummary)) {
          target.summary = cleanSummary;
        }
        appliedTargets.add(target);
      }

      console.log(
        `✨ ${modelName}: ${curatedStories.length} -> ${mergedStories.length} unique stories (${semanticMergesCount} semantic merges, ${translatedCount}/${englishCount} EN translated).`
      );
      return mergedStories;
    } catch (err) {
      console.warn(`${modelName} error:`, err.message);
    } finally {
      clearTimeout(timer);
    }
  }

  console.warn("Gemini dedupe/translation unavailable — keeping deterministic clusters.");
  return curatedStories;
}

function buildStoryObject(clusterArticles, overrides = {}) {
  const cleanedArticles = dedupeClusterArticles(clusterArticles);
  const hebrewArticle = cleanedArticles.find((a) => a.sourceLang === "he");
  const primary = hebrewArticle || cleanedArticles[0];
  const withImage = cleanedArticles.find((a) => a.imageUrl) || primary;

  // Choose category by majority/anchor vote rather than letting 1 outlier article hijack a cluster
  const catCounts = new Map();
  for (const a of cleanedArticles) {
    catCounts.set(a.category, (catCounts.get(a.category) || 0) + 1);
  }
  const majorityCategory = [...catCounts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  const baseClassArt =
    cleanedArticles.find((a) => a.category === majorityCategory) || primary;

  const allowedCategories = new Set(Object.keys(CATEGORY_LABELS));
  const finalCategory =
    overrides.category && allowedCategories.has(overrides.category)
      ? overrides.category
      : baseClassArt.category;

  let finalBadge = overrides.competitionBadge || baseClassArt.badge;
  if (finalCategory !== "israeli-football" && String(finalBadge).includes("ליגת העל")) {
    finalBadge = baseClassArt.badge;
  }
  if (finalCategory === "tottenham") {
    finalBadge = "טוטנהאם · פרמייר ליג";
  }

  const maxWordCount = Math.max(...cleanedArticles.map((a) => a.wordCount || 0));
  const finalStoryType = cleanedArticles.some((a) => a.storyType === "story")
    ? "story"
    : "breaking";

  const headline = overrides.headlineHe || primary.headline;
  const summary =
    overrides.summaryHe ||
    primary.excerpt ||
    (primary.contentParagraphs && primary.contentParagraphs[0]) ||
    headline;

  const latestTs = Math.max(...cleanedArticles.map((a) => a.pubDateTimestamp || Date.now()));
  const deterministicKey =
    cleanedArticles
      .map((a) => (a.features?.concepts ? [...a.features.concepts].sort().join("+") : ""))
      .find(Boolean) || headline;

  const storyId = `cluster-${makeHash(
    finalCategory + ":" + deterministicKey + ":" + primary.originalUrl.slice(0, 60)
  )}`;

  const sanitizedArticles = cleanedArticles.map((a) => ({
    id: a.id,
    sourceId: a.sourceId,
    sourceName: a.sourceName,
    sourceLang: a.sourceLang,
    headline: a.headline,
    excerpt: a.excerpt || a.contentParagraphs?.[0]?.slice(0, 180) || a.headline,
    author: a.author || "",
    publishedAt: a.publishedAt,
    originalUrl: a.originalUrl,
    contentParagraphs: a.contentParagraphs,
    wordCount: a.wordCount || 0,
  }));

  return {
    id: storyId,
    headline,
    summary,
    imageUrl: withImage.imageUrl || "/default-story-bg.jpg",
    category: finalCategory,
    categoryLabel: CATEGORY_LABELS[finalCategory] || baseClassArt.categoryLabel,
    competitionBadge: finalBadge,
    storyType: finalStoryType,
    updatedAt: computeRelativeHebrewTime(latestTs),
    readingTimeMinutes: Math.max(1, Math.round(maxWordCount / 220)),
    wordCount: maxWordCount,
    pubDateTimestamp: latestTs,
    articles: sanitizedArticles,
  };
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ]);
}

async function commitBatchOps(db, ops, timeoutMs = 30000) {
  const CHUNK_SIZE = 350;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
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
}

async function run() {
  const watchdog = setTimeout(() => {
    console.error("Pipeline exceeded 220s watchdog — exiting.");
    process.exit(1);
  }, 220000);
  watchdog.unref();

  console.log("=== SportPulse v2.1 Dynamic Bilingual Scraping & Clustering Engine ===");

  const rawArticles = [];
  const seenUrls = new Set();

  // 1. Fetch RSS + Atom Feeds
  for (const feed of RSS_FEEDS) {
    try {
      console.log(`Scanning: ${feed.sourceName} (${feed.feedHint})...`);
      const res = await fetchWithTimeout(feed.url, 9000, true);
      if (!res.ok) {
        console.warn(`  Feed HTTP ${res.status} for ${feed.sourceName}`);
        continue;
      }
      const xml = await res.text();
      if (!xml || xml.length < 100) {
        console.warn(`  Empty XML body for ${feed.sourceName}`);
        continue;
      }
      const parsed = parser.parse(xml);

      const rssItems = parsed?.rss?.channel?.item;
      const atomEntries = parsed?.feed?.entry;
      const rawList = rssItems || atomEntries || [];
      const list = Array.isArray(rawList) ? rawList : [rawList];

      let added = 0;
      for (const item of list) {
        if (!item || added >= feed.limit) break;
        const headline = cleanText(decodeXmlText(item.title));
        const descRaw = item.description || item.summary || item.content || "";
        const excerpt = cleanText(decodeXmlText(descRaw)).slice(0, 240);
        const linkRaw = rssItems ? decodeXmlText(item.link) : extractAtomLink(item.link);
        const originalUrl = canonicalizeUrl(linkRaw);

        if (!headline || headline.length < 8 || !originalUrl) continue;
        if (seenUrls.has(originalUrl)) continue;

        const dateStr = item.pubDate || item.published || item.updated;
        const rawTs = dateStr ? new Date(dateStr).getTime() : Date.now();
        const validTs = Number.isFinite(rawTs) ? rawTs : Date.now();
        if (dateStr && Date.now() - validTs > MAX_STORY_AGE_MS) continue;

        if (
          isPromotionalOrNoise(headline) ||
          isPromotionalOrNoise(excerpt) ||
          isOffTopicOrEntertainment(originalUrl, `${headline} ${excerpt}`)
        ) {
          continue;
        }

        seenUrls.add(originalUrl);

        let imageUrl = "";
        if (item.enclosure?.["@_url"]) imageUrl = item.enclosure["@_url"];
        else if (item["media:content"]?.["@_url"]) imageUrl = item["media:content"]["@_url"];
        else if (Array.isArray(item["media:content"]) && item["media:content"][0]?.["@_url"]) {
          imageUrl = item["media:content"][0]["@_url"];
        } else if (item["media:thumbnail"]?.["@_url"]) {
          imageUrl = item["media:thumbnail"]["@_url"];
        }

        rawArticles.push({
          sourceId: feed.sourceId,
          sourceName: feed.sourceName,
          sourceLang: feed.sourceLang,
          isInternational: feed.isInternational,
          feedHint: feed.feedHint,
          headline,
          excerpt,
          originalUrl,
          imageUrl: cleanImageUrl(imageUrl),
          publishedAt: formatIsraelTime(validTs),
          pubDateTimestamp: validTs,
        });
        added++;
      }
      console.log(`  ✓ ${added} items from ${feed.sourceName}`);
    } catch (err) {
      console.warn(`Feed error (${feed.sourceName}):`, err.message);
    }
  }

  // 2. Scrape ONE & Sport5
  const oneArticles = await fetchOneArticles(seenUrls, 12);
  rawArticles.push(...oneArticles);

  const sport5Articles = await fetchSport5Articles(seenUrls, 10);
  rawArticles.push(...sport5Articles);

  console.log(`\nTotal unique queued: ${rawArticles.length}. Extracting full articles...`);

  // 3. Extract full articles & filter out empty/video-clip stubs (< 60 words) or stray off-topic Spurs RSS items
  const BATCH_SIZE = 8;
  for (let i = 0; i < rawArticles.length; i += BATCH_SIZE) {
    const batch = rawArticles.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (art) => {
        const details = await fetchFullArticleDetails(art.originalUrl, art.sourceId);
        art.id = `art-${art.sourceId}-${makeHash(art.originalUrl)}`;
        if (details.paragraphs.length > 0) {
          art.contentParagraphs = details.paragraphs;
          art.wordCount = details.wordCount;
        } else {
          const fallbackText = art.excerpt || art.headline;
          art.contentParagraphs = [fallbackText];
          art.wordCount = countWords(fallbackText);
        }

        if (!art.excerpt || art.excerpt.length < 30) {
          art.excerpt = (details.description || art.contentParagraphs[0] || art.headline).slice(
            0,
            220
          );
        }
        if (!art.imageUrl && details.imageUrl) art.imageUrl = details.imageUrl;
        if (!art.author && details.author) art.author = details.author;

        // Reject entertainment / non-football items and stray non-Spurs RSS items
        const headAndExcerptLower = `${art.headline} ${art.excerpt}`.toLowerCase();
        if (isOffTopicOrEntertainment(art.originalUrl, headAndExcerptLower)) {
          art.skipReason = "off-topic / entertainment / non-football";
          return;
        }
        if (
          art.feedHint === "tottenham" &&
          !hasAny(headAndExcerptLower, TOTTENHAM_TERMS) &&
          !headAndExcerptLower.includes("spurs")
        ) {
          art.skipReason = "non-spurs stray item in Spurs feed";
          return;
        }
        if (art.isInternational && art.wordCount < 60) {
          art.skipReason = `too short (${art.wordCount}w video/clip stub)`;
          return;
        }

        const cls = classifyCategoryAndBadge(art);
        art.category = cls.category;
        art.categoryLabel = cls.categoryLabel;
        art.badge = cls.competitionBadge;
        art.storyType = determineStoryType(
          art.headline,
          art.contentParagraphs,
          art.wordCount,
          art.sourceLang
        );
        if (
          art.storyType === "breaking" &&
          Date.now() - art.pubDateTimestamp > TWELVE_HOURS_MS
        ) {
          art.skipReason = "expired breaking news (>12h)";
          return;
        }
        art.features = extractCanonicalFeatures(art);
      })
    );
  }

  const validArticles = rawArticles.filter((a) => !a.skipReason);
  console.log(
    `Filtered out ${rawArticles.length - validArticles.length} thin stubs / off-topic items -> ${validArticles.length} rich articles ready.`
  );

  for (const art of validArticles) {
    console.log(
      `• [${art.sourceName}] (${art.wordCount}w) [${art.category}] [${art.badge}] [${art.storyType}] "${art.headline.slice(0, 44)}..."`
    );
  }

  // 4. Deterministic Bilingual Concept & Topic Graph Clustering + Fast Gemini Translation
  console.log("Running Deterministic Bilingual Concept & Topic Graph Clusterer...");
  const finalStories = clusterDeterministically(validArticles).map((cl) =>
    buildStoryObject(cl)
  );

  // Sort high-signal stories first
  finalStories.sort((a, b) => {
    const score = (s) => {
      let pts = 0;
      if (s.articles.length > 1) pts += 500 + s.articles.length * 100;
      if (s.category === "tottenham") pts += 260;
      if (s.storyType === "story") pts += 130;
      const ageHours = Math.max(
        0,
        (Date.now() - (s.pubDateTimestamp || Date.now())) / 3600000
      );
      pts -= ageHours * 5;
      return pts;
    };
    return score(b) - score(a);
  });

  let curatedStories = [];
  let singleBreakingCount = 0;
  for (const s of finalStories) {
    if (s.articles.length === 1 && s.storyType === "breaking" && s.category !== "tottenham") {
      if (singleBreakingCount >= 18) continue;
      singleBreakingCount++;
    }
    curatedStories.push(s);
    if (curatedStories.length >= 45) break;
  }

  curatedStories = await dedupeAndTranslateWithGemini(curatedStories);

  console.log(
    `\nCurated ${curatedStories.length} final stories (multi-source: ${
      curatedStories.filter((s) => s.articles.length > 1).length
    }, tottenham: ${
      curatedStories.filter((s) => s.category === "tottenham").length
    }, magazine stories: ${curatedStories.filter((s) => s.storyType === "story").length}).`
  );

  // 5. Non-Destructive Firestore Persistence (Breaking: 12h, Stories: 3d max)
  // Initialize lazily using HTTP long-polling so Node.js gRPC streams cannot hang on ECONNRESET
  const db = initializeFirestore(app, { experimentalForceLongPolling: true });
  const now = Date.now();
  const freshIds = new Set(curatedStories.map((s) => s.id));

  console.log("Applying retention policy to Firestore (breaking > 12h deleted, story > 3d deleted)...");
  const existingDocs = await withTimeout(
    getDocs(collection(db, "stories")),
    30000,
    "Firestore getDocs(stories)"
  );

  const batchOps = [];
  let purgedCount = 0;

  for (const docSnap of existingDocs.docs) {
    if (freshIds.has(docSnap.id)) continue;
    const data = docSnap.data();
    const publishedMs = data.pubDateTimestamp || data.createdAt?.toMillis?.() || 0;
    const age = now - publishedMs;

    const isLegacyOrStaleVersion =
      docSnap.id.startsWith("story-") || data.schemaVersion !== 6;
    const expiredBreaking = data.storyType === "breaking" && age > TWELVE_HOURS_MS;
    const expiredTooOld = age > MAX_STORY_AGE_MS;

    // Clean out pre-v6 docs, expired breaking news (>12h), and stories older than 3 days
    if (isLegacyOrStaleVersion || expiredBreaking || expiredTooOld) {
      batchOps.push({ type: "delete", ref: docSnap.ref });
      purgedCount++;
    }
  }

  for (let i = 0; i < curatedStories.length; i++) {
    const story = curatedStories[i];
    const storyRef = doc(db, "stories", story.id);
    batchOps.push({
      type: "set",
      ref: storyRef,
      data: {
        ...story,
        schemaVersion: 6,
        createdAt: Timestamp.fromMillis(now - i * 60000),
      },
    });
  }

  await commitBatchOps(db, batchOps, 30000);
  console.log(`Purged ${purgedCount} expired/legacy docs.`);

  for (const story of curatedStories) {
    console.log(
      `✓ Saved [${story.categoryLabel}] [${story.competitionBadge}] [${story.storyType}] "${story.headline.slice(
        0,
        46
      )}..." (${story.articles.length} sources, ${story.wordCount}w)`
    );
  }

  console.log("=== Synchronization complete! ===");
  process.exit(0);
}

run().catch((err) => {
  console.error("Fatal pipeline error:", err);
  process.exit(1);
});
