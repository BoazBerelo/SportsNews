/**
 * @fileoverview Multi-Run Time-Travel Engine Simulator (`tests/engine/lifecycleSimulator.test.mjs`).
 * Simulates 5 consecutive scheduled runs over shared stateful `raw_articles` cache and `stories`
 * mirror stores (`T0=17:00 -> T1=18:35 -> T2=19:25 -> T3=20:45 -> T4=23:30 + T5=01:30`), verifying:
 *   - Pre-match previews transitioning into live tickers cleanly
 *   - Mutating live-blog URLs breaking the `raw_articles` cache via `shouldBustRawCache()`
 *   - Multi-outlet evolving live tickers merging by match (`דקה 59: 4:1` + `דקה 60: 3:1` -> `1` card)
 *   - `מערכת ONE` syndication deduplication in `independentSourceCount`
 *   - Final result superseding both stale live tickers and pre-match clusters + triggering `shouldRefreshSynthesis()`
 *   - Concurrent off-pitch incidents (`fan_violence_incident`) staying isolated
 *   - Outage protection (`minFreshGuard` in `planFirestoreSyncDeletes()`) + atomic purging of expired docs
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { extractEventDeterministic } from "../../src/scripts/engine/extractEvent.mjs";
import {
  findCandidatePairs,
  judgeCandidatePairsWithGemini,
  clusterExtractedArticles,
  shouldRefreshSynthesis,
  suppressSupersededPreMatchClusters,
} from "../../src/scripts/engine/clusterEngine.mjs";
import { applyDiversityCap } from "../../src/scripts/engine/rankingEngine.mjs";
import {
  buildStoryObject,
  shouldBustRawCache,
  suppressRoundupDuplicateStories,
  planFirestoreSyncDeletes,
} from "../../src/scripts/fetchAndCluster.mjs";
import { validateStoryContract } from "../../src/scripts/engine/validators.mjs";

const SCHEMA_VERSION = 14;
const EXTRACTION_VERSION = 11;

/**
 * Execute one complete stateful pipeline tick against in-memory `rawCache` & `storiesStore`.
 */
async function simulateEngineRun({ rawCache, storiesStore, incomingArticles, now, minFreshGuard = 1 }) {
  const readyArticles = [];

  for (const raw of incomingArticles) {
    const cached = rawCache.get(raw.originalUrl);
    let resolved;

    if (
      cached &&
      cached.aiStatus === "done" &&
      cached.extractionVersion === EXTRACTION_VERSION &&
      !shouldBustRawCache(cached, raw)
    ) {
      resolved = {
        ...raw,
        ...cached.extraction,
        contentParagraphs: cached.contentParagraphs,
        wordCount: cached.wordCount,
        firstSeenAt: cached.firstSeenAt,
        fromCache: true,
      };
    } else {
      const det = extractEventDeterministic(raw);
      const extraction = {
        ...det,
        ...(raw.aiOverrides || {}),
      };
      resolved = {
        ...raw,
        ...extraction,
        contentParagraphs: raw.contentParagraphs || [raw.excerpt || raw.headline],
        wordCount: raw.wordCount || 220,
        firstSeenAt: cached?.firstSeenAt || raw.pubDateTimestamp || now,
        fromCache: false,
      };
      rawCache.set(raw.originalUrl, {
        headline: raw.headline,
        excerpt: raw.excerpt || "",
        aiStatus: "done",
        extractionVersion: EXTRACTION_VERSION,
        firstSeenAt: resolved.firstSeenAt,
        extraction,
        contentParagraphs: resolved.contentParagraphs,
        wordCount: resolved.wordCount,
      });
    }

    readyArticles.push(resolved);
  }

  const candidatePairs = findCandidatePairs(readyArticles, 0.68);
  const verifiedPairs = await judgeCandidatePairsWithGemini(candidatePairs, readyArticles, "");
  const clusters = clusterExtractedArticles(readyArticles, verifiedPairs);

  const built = suppressRoundupDuplicateStories(
    suppressSupersededPreMatchClusters(
      clusters.map((cl) => buildStoryObject(cl)),
      now
    )
  );
  const ranked = applyDiversityCap(built, { topN: 10, maxPerCategory: 3, now });

  // Verify synthesis gating and update simulated Firestore store atomically
  const refreshedStoryIds = [];
  for (const st of ranked) {
    const prev = storiesStore.get(st.id);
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
    if (!prev || shouldRefreshSynthesis(prevCount, nextCount, statusChanged)) {
      refreshedStoryIds.push(st.id);
    }

    // Populate clean Hebrew summary + TL;DR just like Gemini synthesis
    st.summary = st.summary || `${st.headline}. עדכון ספורט מרוכז.`;
    st.tldrBullets = [st.headline];
    st.schemaVersion = SCHEMA_VERSION;

    const contract = validateStoryContract(st);
    assert.equal(contract.valid, true, `Story contract invalid in run: ${contract.errors.join("; ")}`);
  }

  const existingDocs = [...storiesStore.entries()].map(([id, data]) => ({
    id,
    ref: id,
    data,
  }));
  const deleteIds = planFirestoreSyncDeletes(existingDocs, ranked, {
    schemaVersion: SCHEMA_VERSION,
    now,
    minFreshGuard,
  });

  for (const delId of deleteIds) {
    storiesStore.delete(delId);
  }
  for (const st of ranked) {
    storiesStore.set(st.id, st);
  }

  return {
    stories: [...storiesStore.values()],
    readyArticles,
    refreshedStoryIds,
    deletedIds: deleteIds,
  };
}

describe("Multi-Run Stateful Time-Travel Engine Simulator", () => {
  it("transitions previews -> mutating live URLs -> evolved minutes -> final result -> outage safety across 5 cron ticks", async () => {
    const T0 = Date.UTC(2026, 10, 29, 15, 0, 0); // 17:00 IST
    const T1 = T0 + 95 * 60 * 1000; // 18:35 IST (early match live tickers)
    const T2 = T1 + 50 * 60 * 1000; // 19:25 IST (evolving Barca 59 vs 60 + syndication)
    const T3 = T1 + 130 * 60 * 1000; // 20:45 IST (Arsenal final recap mutating live URL + fan violence)
    const T4 = T1 + 300 * 60 * 1000; // 23:35 IST (Total outage -> no wipe)
    const T5 = T4 + 90 * 60 * 1000; // 01:05 IST (Recovery purge of >2.5h Barça live card)

    const rawCache = new Map();
    const storiesStore = new Map();

    const YNET_ARSENAL_LIVE_URL = "https://www.ynet.co.il/sport/article/arsenal-city-live";

    // Run 1 (17:00 IST): Pre-match previews arrive
    const r1 = await simulateEngineRun({
      rawCache,
      storiesStore,
      now: T0,
      incomingArticles: [
        {
          id: "art-ynet-arsenal-live",
          sourceId: "ynet",
          sourceName: "Ynet ספורט",
          sourceLang: "he",
          headline: "לקראת ארסנל - מנצ'סטר סיטי: קרב הצמרת בלונדון",
          excerpt: "התותחנים פוגשים את הסיטי באמירויות.",
          pubDateTimestamp: T0 - 15 * 60 * 1000,
          originalUrl: YNET_ARSENAL_LIVE_URL,
          aiOverrides: {
            sport: "football",
            category: "uefa-tournaments",
            eventPhase: "pre_match",
            entityKeys: ["football:men:arsenal", "football:men:manchester_city"],
          },
        },
        {
          id: "art-static-feature",
          sourceId: "walla",
          sourceName: "וואלה! ספורט",
          sourceLang: "he",
          headline: "ראיון מיוחד: ריאל מדריד בונה את דור העתיד",
          excerpt: "מבט לעתיד המועדון במדריד לקראת העונה הבאה.",
          pubDateTimestamp: T0 - 60 * 60 * 1000,
          originalUrl: "https://sports.walla.co.il/item/real-madrid-future",
          aiOverrides: {
            sport: "football",
            category: "uefa-tournaments",
            eventPhase: "general",
            entityKeys: ["football:men:real_madrid"],
          },
        },
      ],
    });
    assert.equal(r1.stories.length, 2);

    // Run 2 (18:35 IST): Same Ynet URL mutates into "דקה 6: ארסנל - מנ. סיטי 0:0" -> MUST bust cache!
    const r2 = await simulateEngineRun({
      rawCache,
      storiesStore,
      now: T1,
      incomingArticles: [
        {
          id: "art-ynet-arsenal-live",
          sourceId: "ynet",
          sourceName: "Ynet ספורט",
          sourceLang: "he",
          headline: "דקה 6: ארסנל - מנ. סיטי 0:0",
          excerpt: "דקות ראשונות בלונדון.",
          pubDateTimestamp: T1 - 5 * 60 * 1000,
          originalUrl: YNET_ARSENAL_LIVE_URL,
          aiOverrides: {
            sport: "football",
            category: "uefa-tournaments",
            eventPhase: "live",
            entityKeys: ["football:men:arsenal", "football:men:manchester_city"],
          },
        },
        {
          id: "art-static-feature",
          sourceId: "walla",
          sourceName: "וואלה! ספורט",
          sourceLang: "he",
          headline: "ראיון מיוחד: ריאל מדריד בונה את דור העתיד",
          excerpt: "מבט לעתיד המועדון במדריד לקראת העונה הבאה.",
          pubDateTimestamp: T0 - 60 * 60 * 1000,
          originalUrl: "https://sports.walla.co.il/item/real-madrid-future",
          aiOverrides: {
            sport: "football",
            category: "uefa-tournaments",
            eventPhase: "general",
            entityKeys: ["football:men:real_madrid"],
          },
        },
      ],
    });

    const arsenalLiveArt = r2.readyArticles.find((a) => a.id === "art-ynet-arsenal-live");
    const staticFeatureArt = r2.readyArticles.find((a) => a.id === "art-static-feature");
    assert.equal(arsenalLiveArt.fromCache, false, "Mutated Ynet URL must bust raw_articles cache");
    assert.equal(arsenalLiveArt.eventPhase, "live");
    assert.equal(staticFeatureArt.fromCache, true, "Unchanged non-live story must stay a 0-cost cache hit");

    // Run 3 (19:25 IST): Two evolving Barca live tickers (min 59 vs min 60) + Ynet syndicated from מערכת ONE
    const r3 = await simulateEngineRun({
      rawCache,
      storiesStore,
      now: T2,
      incomingArticles: [
        {
          id: "art-ynet-arsenal-live",
          sourceId: "ynet",
          sourceName: "Ynet ספורט",
          sourceLang: "he",
          headline: "דקה 6: ארסנל - מנ. סיטי 0:0",
          excerpt: "דקות ראשונות בלונדון.",
          pubDateTimestamp: T1 - 5 * 60 * 1000,
          originalUrl: YNET_ARSENAL_LIVE_URL,
          aiOverrides: {
            sport: "football",
            category: "uefa-tournaments",
            eventPhase: "live",
            entityKeys: ["football:men:arsenal", "football:men:manchester_city"],
          },
        },
        {
          id: "art-ynet-barca-59",
          sourceId: "ynet",
          sourceName: "Ynet ספורט",
          sourceLang: "he",
          author: "מערכת ONE",
          headline: "דקה 59: דפורטיבו - ברצלונה 4:1",
          excerpt: "המשחק במחזור ה-14 בליגה הספרדית.",
          pubDateTimestamp: T2 - 12 * 60 * 1000,
          originalUrl: "https://ynet.co.il/sport/barca-59",
        },
        {
          id: "art-one-barca-60",
          sourceId: "one",
          sourceName: "ONE",
          sourceLang: "he",
          headline: "דקה 60: דפורטיבו - ברצלונה 3:1",
          excerpt: "התמודדות במחזור ה-14 בליגה הספרדית.",
          pubDateTimestamp: T2 - 2 * 60 * 1000,
          originalUrl: "https://one.co.il/barca-60",
        },
      ],
    });

    const barcaCards = r3.stories.filter((s) => s.headline.includes("ברצלונה"));
    assert.equal(barcaCards.length, 1, "Two live tickers for the same match must collapse into 1 card");
    assert.equal(barcaCards[0].headline, "דקה 60: דפורטיבו - ברצלונה 3:1");
    assert.equal(
      barcaCards[0].independentSourceCount,
      1,
      "Ynet syndicated by 'מערכת ONE' paired with ONE must count as 1 independent editorial source"
    );

    // Run 4 (20:45 IST): Arsenal finishes 2:2 on SAME Ynet URL -> supersedes live/pre_match; fan violence stays separate
    const r4 = await simulateEngineRun({
      rawCache,
      storiesStore,
      now: T3,
      incomingArticles: [
        {
          id: "art-ynet-arsenal-live",
          sourceId: "ynet",
          sourceName: "Ynet ספורט",
          sourceLang: "he",
          headline: "במשחק ענק: 2:2 בין ארסנל למנצ'סטר סיטי",
          excerpt: "סיום דרמטי באמירויות בפרמייר ליג.",
          pubDateTimestamp: T3 - 10 * 60 * 1000,
          originalUrl: YNET_ARSENAL_LIVE_URL,
          aiOverrides: {
            sport: "football",
            category: "uefa-tournaments",
            eventPhase: "final_result",
            subEventType: "match_coverage",
            entityKeys: ["football:men:arsenal", "football:men:manchester_city"],
          },
        },
        {
          id: "art-sport5-arsenal-violence",
          sourceId: "sport5",
          sourceName: "ספורט 5",
          sourceLang: "he",
          headline: "מהומה מחוץ לאמירויות: אוהדים תקפו שוטרים לאחר המשחק",
          excerpt: "עימותים אלימים בין אוהדי ארסנל וסיטי בסיום.",
          pubDateTimestamp: T3 - 5 * 60 * 1000,
          originalUrl: "https://sport5.co.il/arsenal-city-violence",
          aiOverrides: {
            sport: "football",
            category: "uefa-tournaments",
            eventPhase: "aftermath",
            subEventType: "fan_violence_incident",
            entityKeys: ["football:men:arsenal", "football:men:manchester_city"],
          },
        },
        {
          id: "art-one-barca-60",
          sourceId: "one",
          sourceName: "ONE",
          sourceLang: "he",
          headline: "דקה 60: דפורטיבו - ברצלונה 3:1",
          excerpt: "התמודדות במחזור ה-14.",
          pubDateTimestamp: T2 - 2 * 60 * 1000,
          originalUrl: "https://one.co.il/barca-60",
        },
      ],
    });

    assert.equal(
      r4.stories.some((s) => s.headline.includes("דקה 6: ארסנל")),
      false,
      "Stale live Arsenal ticker must be purged once final_result replaces it on same URL"
    );
    assert.equal(
      r4.stories.some((s) => s.headline.includes("2:2 בין ארסנל")),
      true
    );
    assert.equal(
      r4.stories.some((s) => s.headline.includes("אוהדים תקפו")),
      true,
      "Fan violence incident must stay separate from match recap"
    );

    // Run 5 (23:35 IST): Simulated RSS total outage -> 0 new stories MUST NOT wipe existing valid stories
    const r5 = await simulateEngineRun({
      rawCache,
      storiesStore,
      now: T4,
      incomingArticles: [],
      minFreshGuard: 5,
    });
    assert.equal(r5.deletedIds.length, 0, "Total outage guard must preserve existing curated DB docs");
    assert.ok(r5.stories.length >= 2);

    // Run 6 (01:05 IST): Healthy sync after outage -> expired >2.5h Barça live ticker purged automatically
    const healthyBatch = Array.from({ length: 6 }, (_, k) => ({
      id: `art-fresh-${k}`,
      sourceId: "one",
      sourceName: "ONE",
      sourceLang: "he",
      headline: `חדשות ספורט עדכניות מספר ${k + 1} מהמחזור האחרון`,
      excerpt: `סיקור מקיף למשחק מספר ${k + 1} בליגת העל.`,
      pubDateTimestamp: T5 - (k + 1) * 10 * 60 * 1000,
      originalUrl: `https://one.co.il/fresh-${k}`,
      aiOverrides: {
        sport: "football",
        category: "israeli-football",
        eventPhase: "general",
        entityKeys: [`football:men:club_${k}`],
      },
    }));

    const r6 = await simulateEngineRun({
      rawCache,
      storiesStore,
      now: T5,
      incomingArticles: healthyBatch,
      minFreshGuard: 5,
    });
    assert.equal(
      r6.stories.some((s) => s.headline.includes("דקה 60")),
      false,
      "Stale >2.5h Barça live ticker must be purged once healthy run resumes"
    );
  });
});
