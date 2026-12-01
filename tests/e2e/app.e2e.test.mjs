/**
 * @fileoverview Real-Browser Playwright E2E Suite (`tests/e2e/app.e2e.test.mjs`).
 * Serves the static Next.js build (`out/`) over an in-process HTTP server and drives a real
 * headless Chromium/Chrome browser across iPhone mobile (`390x844`) and Desktop (`1280x800`):
 *   1. Mobile Onboarding geometry (`h-[100dvh]`, anchored bottom CTA, zero horizontal overflow, search, Skip)
 *   2. Real live feed rendering (`מבזקים`, zero `Tier 1`, zero raw English prose sentences on cards, valid images + `object-top`)
 *   3. Category filtering, Deep tab (`כתבות עומק`), Verified-Only toggle, Bookmarks (`שמורים`)
 *   4. Dark <-> Light theme toggle persistence + Reader modal (`TL;DR`, source switching, error report)
 *   5. Playwright Browser Clock Time-Travel (`T0` -> `T0 + 4h` -> `T0 + 73h`) proving live-ticker 2.5h expiry and dynamic relative clock
 *   6. Desktop `1280x800` layout & zero uncaught runtime/React `pageerror` exceptions
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { chromium } from "playwright";

const ROOT_DIR = process.cwd();
const OUT_DIR = path.join(ROOT_DIR, "out");
const CHROME_MAC_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

/** Build a fallback fixture payload if `out/feeds/all.json` is not present (e.g. clean CI clone). */
function buildFallbackFeed(now = Date.now()) {
  return {
    schemaVersion: 14,
    generatedAt: new Date(now).toISOString(),
    stories: [
      {
        id: "cluster-e2e-real-football",
        headline: "במשחק ענק: 2:2 בין ארסנל למנצ'סטר סיטי",
        summary: "תיקו דרמטי באמירויות בסיום קרב הצמרת בפרמייר ליג.",
        imageUrl: "/default-story-bg.jpg",
        category: "uefa-tournaments",
        categoryLabel: "כדורגל אירופי ועולמי",
        competitionBadge: "פרמייר ליג",
        storyType: "breaking",
        articleKind: "single_event",
        eventPhase: "final_result",
        subEventType: "match_coverage",
        tldrBullets: [
          "ארסנל ומנצ'סטר סיטי נפרדו ב-2:2 דרמטי בלונדון.",
          "שתי הקבוצות נותרות צמודות בצמרת הפרמייר ליג.",
        ],
        originSourceName: "Ynet ספורט",
        independentSourceCount: 2,
        gravityScore: 780,
        schemaVersion: 14,
        updatedAt: "לפני 15 דק׳",
        pubDateTimestamp: now - 15 * 60 * 1000,
        wordCount: 340,
        readingTimeMinutes: 2,
        articles: [
          {
            id: "art-ynet-arsenal",
            sourceId: "ynet",
            sourceName: "Ynet ספורט",
            sourceLang: "he",
            sourceTier: "tier1",
            headline: "במשחק ענק: 2:2 בין ארסנל למנצ'סטר סיטי",
            excerpt: "סיקור מלא של משחק הצמרת בלונדון.",
            publishedAt: "20:30",
            pubDateTimestamp: now - 15 * 60 * 1000,
            originalUrl: "https://example.com/ynet-arsenal",
            contentParagraphs: ["פסקה ראשונה בעברית מתוך הסיקור המלא של המשחק."],
            wordCount: 340,
          },
          {
            id: "art-fl-arsenal",
            sourceId: "footballlondon",
            sourceName: "Football.London",
            sourceLang: "en",
            sourceTier: "tier2",
            headline: "Arsenal vs Man City analysis and ratings after 2-2 draw",
            excerpt: "Their thrilling clash in North London ended level after stoppage time drama.",
            publishedAt: "20:25",
            pubDateTimestamp: now - 20 * 60 * 1000,
            originalUrl: "https://example.com/fl-arsenal",
            contentParagraphs: ["Full English report from North London."],
            wordCount: 520,
          },
        ],
      },
      {
        id: "cluster-e2e-israel",
        headline: "ירדן שועה ייעדר שלושה שבועות בבית\"ר ירושלים",
        summary: "חלוץ בית\"ר ירושלים סובל ממתיחה וייעדר מהמשחקים הקרובים בליגת העל.",
        imageUrl: "/default-story-bg.jpg",
        category: "israeli-football",
        categoryLabel: "ליגת העל ונבחרת",
        competitionBadge: "ליגת העל",
        storyType: "breaking",
        articleKind: "single_event",
        eventPhase: "general",
        subEventType: "injury_report",
        tldrBullets: ["בדיקת האולטרסאונד אישרה היעדרות של כשלושה שבועות."],
        originSourceName: "ONE",
        independentSourceCount: 1,
        gravityScore: 520,
        schemaVersion: 14,
        updatedAt: "לפני 35 דק׳",
        pubDateTimestamp: now - 35 * 60 * 1000,
        wordCount: 280,
        readingTimeMinutes: 2,
        articles: [
          {
            id: "art-one-shua",
            sourceId: "one",
            sourceName: "ONE",
            sourceLang: "he",
            sourceTier: "tier1",
            headline: "ירדן שועה ייעדר שלושה שבועות",
            excerpt: "שחקן בית\"ר ירושלים סובל ממתיחה בשריר.",
            publishedAt: "20:10",
            pubDateTimestamp: now - 35 * 60 * 1000,
            originalUrl: "https://example.com/one-shua",
            contentParagraphs: ["פרטי הפציעה המלאים של ירדן שועה."],
            wordCount: 280,
          },
        ],
      },
      {
        id: "cluster-e2e-deep-nba",
        headline: "פרופיל עומק: ההתאקלמות של דני אבדיה בפורטלנד",
        summary: "ניתוח מעמיק של ההתקדמות ההתקפית וההגנתית של דני אבדיה בעונת ה-NBA.",
        imageUrl: "/default-story-bg.jpg",
        category: "nba",
        categoryLabel: "NBA",
        competitionBadge: "NBA",
        storyType: "story",
        articleKind: "feature_opinion",
        eventPhase: "general",
        subEventType: "general_news",
        tldrBullets: ["אבדיה מוביל את הקו הקדמי בדקות ובאסיסטים."],
        originSourceName: "וואלה! ספורט",
        independentSourceCount: 1,
        gravityScore: 410,
        schemaVersion: 14,
        updatedAt: "לפני 2 שע׳",
        pubDateTimestamp: now - 2 * 3600 * 1000,
        wordCount: 920,
        readingTimeMinutes: 5,
        articles: [
          {
            id: "art-walla-avdija-deep",
            sourceId: "walla",
            sourceName: "וואלה! ספורט",
            sourceLang: "he",
            sourceTier: "tier1",
            headline: "פרופיל עומק: ההתאקלמות של דני אבדיה בפורטלנד",
            excerpt: "מגזין מקיף עם מספרים מתקדמים.",
            publishedAt: "18:30",
            pubDateTimestamp: now - 2 * 3600 * 1000,
            originalUrl: "https://example.com/walla-avdija",
            contentParagraphs: Array.from(
              { length: 8 },
              (_, idx) => `פסקת עומק מספר ${idx + 1} על דני אבדיה ב-NBA.`
            ),
            wordCount: 920,
          },
        ],
      },
    ],
  };
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      let relPath = decodeURIComponent(reqUrl.pathname);
      if (relPath === "/") relPath = "/index.html";

      const filePath = path.join(OUT_DIR, relPath);
      if (!filePath.startsWith(OUT_DIR)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }

      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      if (relPath === "/feeds/all.json") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(buildFallbackFeed()));
        return;
      }

      res.writeHead(404);
      res.end("Not Found");
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.on("error", reject);
  });
}

async function isolateExternalApis(context) {
  await context.route("**/firestore.googleapis.com/**", (route) => route.abort());
  await context.route("**/securetoken.googleapis.com/**", (route) => route.abort());
  await context.route("**/identitytoolkit.googleapis.com/**", (route) => route.abort());
}

/** Open an isolated browser context with guaranteed cleanup in `finally`. */
async function withBrowserPage(
  browser,
  { viewport = { width: 390, height: 844 }, skipOnboarding = true, setup } = {},
  fn
) {
  const context = await browser.newContext({ viewport, locale: "he-IL" });
  try {
    await isolateExternalApis(context);
    if (skipOnboarding) {
      await context.addInitScript(() => {
        localStorage.setItem(
          "sportpulse_user_prefs_v1",
          JSON.stringify({
            onboardingCompleted: true,
            followedIds: [],
            watchlistKeywords: [],
            noiseFilter: "all",
            spoilerShield: false,
          })
        );
      });
    }
    if (setup) await setup(context);
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    await fn({ context, page, pageErrors });
  } finally {
    await context.close();
  }
}

describe("Real-Browser Playwright E2E Suite (Mobile 390x844 & Desktop 1280x800)", () => {
  let server;
  let baseUrl;
  let browser;
  const hasRealFeed = fs.existsSync(path.join(OUT_DIR, "feeds/all.json"));

  before(async () => {
    assert.equal(
      fs.existsSync(path.join(OUT_DIR, "index.html")),
      true,
      "Missing out/index.html — run `npm run build` before E2E tests."
    );
    const started = await startStaticServer();
    server = started.server;
    baseUrl = started.baseUrl;

    const launchOpts = { headless: true };
    if (!process.env.CI && fs.existsSync(CHROME_MAC_PATH)) {
      launchOpts.executablePath = CHROME_MAC_PATH;
    }
    browser = await chromium.launch(launchOpts);
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise((r) => server.close(r));
  });

  it("1. Mobile 390x844 Onboarding: anchored bottom CTA, zero horizontal overflow, search, Skip & reload persistence", async () => {
    await withBrowserPage(browser, { skipOnboarding: false }, async ({ page, pageErrors }) => {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

      const ctaBtn = page.getByRole("button", { name: /המשך לפיד מאוזן/ });
      await ctaBtn.waitFor({ state: "visible", timeout: 10000 });

      const box = await ctaBtn.boundingBox();
      assert.ok(box, "Expected visible onboarding CTA bounding box");
      assert.ok(
        box.y >= 700 && box.y + box.height <= 844,
        `Onboarding CTA stuck out of bottom dock: ${JSON.stringify(box)}`
      );

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      assert.equal(overflow <= 1, true, `Horizontal overflow on onboarding: ${overflow}px`);

      const searchInput = page.locator('input[placeholder*="חפש קבוצה"]');
      await searchInput.fill("אבדיה");
      await page.getByRole("button", { name: /דני אבדיה NBA וכדורסל/ }).waitFor({ state: "visible" });

      await page.getByRole("button", { name: /דלג/ }).click();
      await ctaBtn.waitFor({ state: "hidden" });

      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator("article").first().waitFor({ state: "visible", timeout: 10000 });
      assert.equal(await ctaBtn.isVisible(), false, "Onboarding must stay skipped after reload");
      assert.deepEqual(pageErrors, []);
    });
  });

  it("2. Live Feed Hebrew-only card purity, zero Tier-1 pills, valid media & top-biased crop in real browser", async () => {
    await withBrowserPage(browser, {}, async ({ page, pageErrors }) => {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.locator("article").first().waitFor({ state: "visible", timeout: 10000 });

      // Trigger loading on top 4 visible cards (images below fold use loading="lazy")
      for (let i = 0; i < Math.min(4, await page.locator("article").count()); i++) {
        await page.locator("article").nth(i).scrollIntoViewIfNeeded();
      }
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll("article img")]
            .slice(0, 4)
            .every((img) => img.complete && img.naturalWidth > 0),
        undefined,
        { timeout: 10000 }
      );

      const foreignBtn = page
        .locator("article button")
        .filter({ hasText: /BBC Sport|ESPN|Football\.London|Sky Sports|Cartilage/ })
        .first();
      if ((await foreignBtn.count()) > 0) {
        await foreignBtn.click();
      }

      const audit = await page.evaluate(() => {
        const articles = [...document.querySelectorAll("article")];
        const englishProseRx = /\b[a-z]{3,}\s+[a-z]{2,}\s+[a-z]{2,}\s+[a-z]{2,}/;
        const englishLeaks = [];
        const brokenImages = [];
        const badObjectPos = [];

        articles.forEach((art, idx) => {
          const txt = (art.innerText || "").replace(/\s+/g, " ").trim();
          if (englishProseRx.test(txt)) {
            englishProseRx.lastIndex = 0;
            englishLeaks.push(txt.slice(0, 120));
          }
          if (idx < 4) {
            const img = art.querySelector("img");
            if (img) {
              if (!img.complete || img.naturalWidth === 0) {
                brokenImages.push(img.getAttribute("src"));
              }
              const pos = getComputedStyle(img).objectPosition;
              if (pos && !(pos.includes("0%") || pos.includes("top"))) {
                badObjectPos.push(`${img.getAttribute("src")} -> ${pos}`);
              }
            }
          }
        });

        return {
          articleCount: articles.length,
          hasTier1: document.body.innerText.includes("Tier 1"),
          hasAllFeedTab: document.body.innerText.includes("כל הפיד"),
          englishLeaks,
          brokenImages,
          badObjectPos,
        };
      });

      assert.ok(audit.articleCount > 0, "Expected > 0 visible story cards");
      assert.equal(audit.hasTier1, false, "Body must never display Tier 1 pills");
      assert.equal(audit.hasAllFeedTab, false, "Body must never restore 'כל הפיד'");
      assert.deepEqual(audit.englishLeaks, [], `English prose on cards: ${audit.englishLeaks.join("\n")}`);
      assert.deepEqual(audit.brokenImages, [], `Broken hero images: ${audit.brokenImages.join(", ")}`);
      assert.deepEqual(audit.badObjectPos, [], `Non-top object-position: ${audit.badObjectPos.join(", ")}`);
      assert.deepEqual(pageErrors, []);
    });
  });

  it("3. Category filtering, Deep tab (800+w), Verified-only toggle, and Saved bookmarks flow", async () => {
    await withBrowserPage(browser, {}, async ({ page, pageErrors }) => {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.locator("article").first().waitFor({ state: "visible", timeout: 10000 });

      await page.getByRole("button", { name: "כדורגל אירופי ועולמי" }).click();
      assert.ok((await page.locator("article").count()) > 0, "Expected World Football breaking cards > 0");

      await page.getByRole("button", { name: "ליגת העל ונבחרת" }).click();
      assert.ok((await page.locator("article").count()) > 0, "Expected Israeli Football breaking cards > 0");

      await page.getByRole("button", { name: "הכל" }).click();
      const firstHeadline = await page.locator("article h2").first().innerText();
      await page.locator('article button[aria-label="שמור כתבה"]').first().click();

      await page.locator("nav").getByRole("button", { name: /שמורים/ }).click();
      await page.locator("article h2", { hasText: firstHeadline }).first().waitFor({ state: "visible" });

      await page.locator("nav").getByRole("button", { name: /כתבות עומק/ }).click();
      assert.ok((await page.locator("article").count()) > 0, "Expected Deep Articles (800+ words) > 0");

      await page.locator("nav").getByRole("button", { name: /מבזקים/ }).click();
      await page.getByRole("button", { name: /מאומתים בלבד/ }).click();
      if (!hasRealFeed) {
        assert.equal(await page.locator("article").count(), 1);
      }
      assert.deepEqual(pageErrors, []);
    });
  });

  it("4. Dark/Light Theme persistence & Reader Modal TL;DR + error report flow", async () => {
    await withBrowserPage(browser, {}, async ({ page, pageErrors }) => {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.locator("article").first().waitFor({ state: "visible", timeout: 10000 });

      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), true);
      await page.locator('header button[aria-label="החלף מצב תצוגה"]').click();
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), false);

      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator("article").first().waitFor({ state: "visible", timeout: 10000 });
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), false);

      await page.locator("article h2").first().click();
      await page.getByText("השורה התחתונה (TL;DR)").waitFor({ state: "visible" });
      await page.getByRole("button", { name: /דווח על טעות באיחוד\/תגית/ }).click();
      await page.getByRole("button", { name: "כפילות בפיד" }).click();
      await page.getByText("תודה! הדיווח נשמר לשיפור דיוק האיחוד.").waitFor({ state: "visible" });

      await page.locator('button[aria-label="סגור"]').click();
      await page.getByText("השורה התחתונה (TL;DR)").waitFor({ state: "hidden" });
      assert.deepEqual(pageErrors, []);
    });
  });

  it("5. Browser Clock-Drift Time-Travel (T0 -> +4h -> +73h): expires stale live tickers and updates relative clock dynamically", async () => {
    const T0 = Date.UTC(2026, 10, 29, 16, 40, 0);
    const livePlusBreakFeed = {
      schemaVersion: 14,
      generatedAt: new Date(T0).toISOString(),
      stories: [
        {
          id: "cluster-clock-live-arsenal",
          headline: "דקה 6: ארסנל - מנ. סיטי 0:0",
          summary: "משחק צמרת בפרמייר ליג דקות ראשונות בלונדון.",
          imageUrl: "/default-story-bg.jpg",
          category: "uefa-tournaments",
          categoryLabel: "כדורגל אירופי ועולמי",
          competitionBadge: "פרמייר ליג",
          storyType: "breaking",
          eventPhase: "live",
          tldrBullets: ["מחצית ראשונה באמירויות."],
          originSourceName: "Ynet ספורט",
          independentSourceCount: 1,
          schemaVersion: 14,
          updatedAt: "לפני 10 דק׳",
          pubDateTimestamp: T0 - 10 * 60 * 1000,
          articles: [
            {
              id: "art-clock-1",
              sourceId: "ynet",
              sourceName: "Ynet ספורט",
              sourceLang: "he",
              headline: "דקה 6: ארסנל - מנ. סיטי 0:0",
              excerpt: "דקות ראשונות.",
              publishedAt: "18:30",
              pubDateTimestamp: T0 - 10 * 60 * 1000,
              originalUrl: "https://example.com/clock-live",
              contentParagraphs: ["דקות ראשונות."],
            },
          ],
        },
        {
          id: "cluster-clock-normal-breaking",
          headline: "רשמי: יובנטוס פיטרה את המאמן לאחר ההפסד",
          summary: "המועדון האיטלקי הודיע על סיום דרכו של המאמן בעקבות הרצף השלילי.",
          imageUrl: "/default-story-bg.jpg",
          category: "uefa-tournaments",
          categoryLabel: "כדורגל אירופי ועולמי",
          competitionBadge: "סרייה A",
          storyType: "breaking",
          eventPhase: "general",
          tldrBullets: ["ההחלטה התקבלה אחרי ישיבת חירום."],
          originSourceName: "ONE",
          independentSourceCount: 1,
          schemaVersion: 14,
          updatedAt: "לפני 10 דק׳",
          pubDateTimestamp: T0 - 10 * 60 * 1000,
          articles: [
            {
              id: "art-clock-2",
              sourceId: "one",
              sourceName: "ONE",
              sourceLang: "he",
              headline: "רשמי: יובנטוס פיטרה את המאמן לאחר ההפסד",
              excerpt: "פרטים מלאים.",
              publishedAt: "18:30",
              pubDateTimestamp: T0 - 10 * 60 * 1000,
              originalUrl: "https://example.com/clock-normal",
              contentParagraphs: ["פרטים מלאים."],
            },
          ],
        },
      ],
    };

    await withBrowserPage(
      browser,
      {
        setup: async (context) => {
          await context.route("**/feeds/all.json", (route) =>
            route.fulfill({
              status: 200,
              contentType: "application/json; charset=utf-8",
              body: JSON.stringify(livePlusBreakFeed),
            })
          );
          await context.clock.install({ time: T0 });
        },
      },
      async ({ context, page, pageErrors }) => {
        await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

        await page.locator("article h2", { hasText: "דקה 6: ארסנל - מנ. סיטי 0:0" }).waitFor({ state: "visible" });
        await page.locator("article h2", { hasText: "רשמי: יובנטוס פיטרה את המאמן לאחר ההפסד" }).waitFor({ state: "visible" });
        assert.ok((await page.locator("article").getByText("לפני 10 דק׳").count()) >= 1);

        // Jump clock forward +4 hours without any backend sync
        await context.clock.setFixedTime(T0 + 4 * 3600 * 1000);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator("article h2", { hasText: "רשמי: יובנטוס פיטרה את המאמן לאחר ההפסד" }).waitFor({ state: "visible" });

        assert.equal(
          await page.getByText("דקה 6: ארסנל - מנ. סיטי 0:0").count(),
          0,
          "Live match ticker >2.5h old MUST disappear in browser even without server sync"
        );
        assert.equal(
          await page.locator("header").getByText("עודכן עכשיו מסונכרן").count(),
          0,
          "Header must never lie 'עודכן עכשיו מסונכרן' when newest story is 4h old"
        );
        await page.locator("header").getByText("עודכן לפני 4 שע׳").waitFor({ state: "visible" });
        await page.locator("article").getByText("לפני 4 שע׳").first().waitFor({ state: "visible" });

        // Jump clock forward +73 hours -> regular story must also expire cleanly
        await context.clock.setFixedTime(T0 + 73 * 3600 * 1000);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByText("לא נמצאו כתבות בסינון זה").waitFor({ state: "visible" });
        assert.equal(await page.locator("article").count(), 0);
        assert.deepEqual(pageErrors, []);
      }
    );
  });

  it("6. Desktop 1280x800 layout & zero runtime console errors", async () => {
    await withBrowserPage(
      browser,
      { viewport: { width: 1280, height: 800 } },
      async ({ page, pageErrors }) => {
        await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
        await page.locator("article").first().waitFor({ state: "visible", timeout: 10000 });

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        assert.equal(overflow <= 1, true, `Unexpected horizontal overflow on Desktop 1280px: ${overflow}px`);
        assert.deepEqual(pageErrors, []);
      }
    );
  });

  it("7. Manual Refresh forces cache-busted fetch, displays RTL status toast, injects new stories, and handles offline errors safely", async () => {
    const baseNow = Date.now();
    const mkStory = (id, headline, offsetMs = 600_000) => ({
      id,
      headline,
      summary: `${headline} — תקציר מלא בעברית`,
      imageUrl: "/default-story-bg.jpg",
      category: "uefa-tournaments",
      categoryLabel: "כדורגל אירופי ועולמי",
      competitionBadge: "ליגת האלופות",
      storyType: "breaking",
      eventPhase: "final_result",
      tldrBullets: [`נקודה עיקרית עבור ${headline}`],
      originSourceName: "Ynet ספורט",
      independentSourceCount: 2,
      schemaVersion: 14,
      updatedAt: "לפני 10 דק׳",
      pubDateTimestamp: baseNow - offsetMs,
      readingTimeMinutes: 1,
      wordCount: 220,
      articles: [
        {
          id: `art-${id}-1`,
          sourceId: "ynet",
          sourceName: "Ynet ספורט",
          sourceLang: "he",
          headline,
          excerpt: "סיקור משחק מלא",
          publishedAt: "12:50",
          pubDateTimestamp: baseNow - offsetMs,
          originalUrl: `https://ynet.co.il/sport/${id}`,
          contentParagraphs: [`${headline}.`],
          wordCount: 220,
        },
        {
          id: `art-${id}-2`,
          sourceId: "one",
          sourceName: "ONE",
          sourceLang: "he",
          headline,
          excerpt: "סיקור משחק מלא",
          publishedAt: "12:52",
          pubDateTimestamp: baseNow - offsetMs,
          originalUrl: `https://one.co.il/${id}`,
          contentParagraphs: [`${headline}.`],
          wordCount: 210,
        },
      ],
    });

    const initialStories = [
      mkStory("cluster-e2e-ref-1", "ארסנל ניצחה את ליברפול 1:2 במחזור המרכזי"),
      mkStory("cluster-e2e-ref-2", "ברצלונה חזרה לפסגה אחרי 0:3 ביתי", 900_000),
    ];
    let currentFeedStories = initialStories;
    let forceOffline = false;
    const cacheBustedUrls = [];

    await withBrowserPage(
      browser,
      {
        viewport: { width: 390, height: 844 },
        setup: async (ctx) => {
          await ctx.route("**/feeds/all.json*", async (route) => {
            const reqUrl = route.request().url();
            if (reqUrl.includes("?t=")) {
              cacheBustedUrls.push(reqUrl);
            }
            if (forceOffline) {
              await route.abort();
              return;
            }
            await route.fulfill({
              status: 200,
              contentType: "application/json; charset=utf-8",
              body: JSON.stringify({
                generatedAt: new Date().toISOString(),
                stories: currentFeedStories,
              }),
            });
          });
        },
      },
      async ({ page, pageErrors }) => {
        await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
        await page
          .locator("article h2", { hasText: "ארסנל ניצחה את ליברפול" })
          .waitFor({ state: "visible", timeout: 10000 });

        const refreshBtn = page.locator('header button[aria-label="רענן נתונים"]');

        // 1. Unchanged server feed -> cache-busted request + neutral toast + "נבדק עכשיו" header
        await refreshBtn.click();
        const toast = page.locator('[role="status"]');
        await toast.waitFor({ state: "visible", timeout: 8000 });
        assert.ok(cacheBustedUrls.length >= 1, "Expected cache-busted ?t= CDN request on Refresh");
        assert.ok((await toast.innerText()).includes("הפיד כבר מעודכן"));
        await page.locator("header").getByText("נבדק עכשיו · מסונכרן").waitFor({ state: "visible" });

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        assert.equal(overflow <= 1, true, `Unexpected horizontal overflow with toast on Mobile 390px: ${overflow}px`);

        // 2. Server has 1 brand-new story -> renders immediately and toast announces "נוספה כתבה חדשה אחת"
        const newHeadline = "מנצ'סטר סיטי הביסה 0:4 את צ'לסי במשחק הצמרת";
        currentFeedStories = [mkStory("cluster-e2e-ref-new", newHeadline, 60_000), ...initialStories];
        await refreshBtn.click();
        await page.locator("article h2", { hasText: newHeadline }).waitFor({ state: "visible", timeout: 8000 });
        await page.waitForFunction(
          () => {
            const el = document.querySelector('[role="status"]');
            return Boolean(el && el.textContent?.includes("נוספה כתבה חדשה אחת"));
          },
          { timeout: 8000 }
        );

        // 3. Offline network error on refresh -> shows error toast cleanly and preserves existing cards
        forceOffline = true;
        await refreshBtn.click();
        await page.waitForFunction(
          () => {
            const el = document.querySelector('[role="status"]');
            return Boolean(el && el.textContent?.includes("לא ניתן להתחבר לשרת כרגע"));
          },
          { timeout: 8000 }
        );
        assert.equal(await page.locator("article").count(), 3, "Existing stories must remain visible on failed refresh");
        assert.deepEqual(pageErrors, []);
      }
    );
  });
});
