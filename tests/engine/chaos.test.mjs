/**
 * @fileoverview Chaos & Fault-Injection Resilience Tests (`tests/engine/chaos.test.mjs`).
 * Safely mocks `globalThis.fetch` (always restored in `try/finally`) to verify real resilience against:
 *   - Gemini HTTP 503 overload fallback across `DEFAULT_GEMINI_MODELS` & fast skipping of 400/404
 *   - Truncated / malformed JSON responses and markdown code-fence stripping
 *   - Out-of-order / incomplete `extractArticleEventsWithGemini` batches queuing missing IDs into `pendingIds`
 *   - Post-generation hallucination & script/glued-digit (`"500ערי"`) self-healing in `synthesizeClustersWithGemini`
 *   - Deterministic Hebrew fallback when AI synthesis & retries completely fail
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  callGeminiJson,
  createGeminiCircuitBreaker,
} from "../../src/scripts/engine/geminiClient.mjs";
import { extractArticleEventsWithGemini } from "../../src/scripts/engine/extractEvent.mjs";
import {
  computeEmbeddingsWithGemini,
  judgeCandidatePairsWithGemini,
} from "../../src/scripts/engine/clusterEngine.mjs";
import {
  isPrevHeadlineStaleForStory,
  restoreSynthesisBackupIfNeeded,
} from "../../src/scripts/fetchAndCluster.mjs";
import {
  synthesizeClustersWithGemini,
  verifyGroundedHebrewOutput,
} from "../../src/scripts/engine/synthesizeHebrew.mjs";
import { sanitizeHebrewText, validateHebrewText } from "../../src/scripts/engine/validators.mjs";

async function withMockedFetch(mockFn, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFn;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function makeGeminiResponse(bodyObj, status = 200) {
  const rawText = typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return {
        candidates: [{ content: { parts: [{ text: rawText }] } }],
      };
    },
  };
}

describe("Chaos & Fault-Injection Resilience Suite", () => {
  it("retries transient 503s, skips 404 fast, strips markdown JSON fences, and recovers cleanly", async () => {
    const calls = [];
    await withMockedFetch(async (url) => {
      calls.push(url);
      // Model 1 returns HTTP 404 -> should skip immediately after 1 attempt (not retry)
      if (url.includes("model-404")) {
        return makeGeminiResponse({ error: "not found" }, 404);
      }
      // Model 2 returns HTTP 503 on both attempts -> falls back to model 3
      if (url.includes("model-503")) {
        return makeGeminiResponse({ error: "overloaded" }, 503);
      }
      // Model 3 wraps JSON inside ```json fences
      return makeGeminiResponse('```json\n{"ok":true,"status":"recovered"}\n```', 200);
    }, async () => {
      const res = await callGeminiJson({
        prompt: "test prompt",
        apiKey: "fake-key",
        modelCascade: ["model-404", "model-503", "model-ok"],
        timeoutMs: 3000,
        label: "ChaosTest",
      });

      assert.equal(res.ok, true);
      assert.equal(res.model, "model-ok");
      assert.deepEqual(res.data, { ok: true, status: "recovered" });
      // model-404 called only once, model-503 twice, model-ok once
      assert.equal(calls.filter((u) => u.includes("model-404")).length, 1);
      assert.equal(calls.filter((u) => u.includes("model-503")).length, 2);
      assert.equal(calls.filter((u) => u.includes("model-ok")).length, 1);
    });
  });

  it("handles truncated invalid JSON and empty candidate responses without throwing", async () => {
    await withMockedFetch(async () => {
      return makeGeminiResponse('{"clusters": [{"id": "c1", "headlineHe": "קטוע', 200);
    }, async () => {
      const res = await callGeminiJson({
        prompt: "test malformed",
        apiKey: "fake-key",
        modelCascade: ["single-model-only", "fallback-also-broken"],
        timeoutMs: 2000,
        label: "BrokenJsonTest",
      });
      assert.equal(res.ok, false);
      assert.equal(res.data, null);
      assert.equal(res.model, null);
    });
  });

  it("handles partial/reordered extract batches, strips invalid articleKind enums, and isolates missing IDs into pendingIds", async () => {
    const batch = Array.from({ length: 4 }, (_, i) => ({
      id: `art-chaos-${i}`,
      sourceId: "espn",
      sourceName: "ESPN FC",
      sourceLang: "en",
      headline: `Match report ${i} Barcelona vs Real Madrid`,
      excerpt: "Sample excerpt",
      category: "uefa-tournaments",
    }));

    await withMockedFetch(async () => {
      // Return only 2 of 4 items out-of-order, with an invalid articleKind typo on item 3
      return makeGeminiResponse({
        items: [
          {
            id: "art-chaos-3",
            sport: "football",
            category: "uefa-tournaments",
            competitionBadge: "לה ליגה",
            articleKind: "iffeature_opinion",
            eventPhase: "final_result",
            subEventType: "match_coverage",
            entityKeys: ["football:men:barcelona"],
            people: [],
            eventFingerprintEn: "barcelona beats real madrid",
          },
          {
            id: "art-chaos-0",
            sport: "football",
            category: "uefa-tournaments",
            competitionBadge: "לה ליגה",
            articleKind: "single_event",
            eventPhase: "final_result",
            subEventType: "match_coverage",
            entityKeys: ["football:men:real_madrid"],
            people: [],
            eventFingerprintEn: "real madrid vs barcelona",
          },
        ],
      });
    }, async () => {
      const { extractedById, pendingIds } = await extractArticleEventsWithGemini(batch, "fake-key", [
        "mock-model",
      ]);

      assert.equal(extractedById.size, 2);
      assert.equal(extractedById.get("art-chaos-3").articleKind, undefined);
      assert.deepEqual(extractedById.get("art-chaos-0").entityKeys, ["football:men:real_madrid"]);
      assert.deepEqual([...pendingIds].sort(), ["art-chaos-1", "art-chaos-2"]);
    });
  });

  it("catches glued digits ('500ערי') cleanly in validator and sanitizer", () => {
    const check = validateHebrewText("אגדת ברזיל ניימאר חצה את רף 500ערי הקריירה");
    assert.equal(check.valid, false);
    assert.ok(check.issues.some((i) => i.includes("digits glued")));

    assert.equal(
      sanitizeHebrewText("אגדת ברזיל ניימאר חצה את רף 500ערי הקריירה"),
      "אגדת ברזיל ניימאר חצה את רף 500 ערי הקריירה"
    );

    // Valid numeric expressions must stay untouched
    assert.equal(validateHebrewText("הליגה ב-14, 100% הצלחה ב-2026 בתוצאה 3:1").valid, true);
  });

  it("heals ghost-club hallucinations via GroundedRetry and prevents English summary leaks when Gemini totally fails", async () => {
    const makeStory = (id, heHeadline) => ({
      id,
      headline: heHeadline,
      summary: "Man Utd suffered a 4-0 loss against Brentford in the Premier League.",
      categoryLabel: "כדורגל אירופי ועולמי",
      entityKeys: ["football:men:man_utd", "football:men:brentford"],
      tldrBullets: [],
      articles: [
        {
          sourceId: "bbc",
          sourceName: "BBC Sport",
          headline: "Brentford 4-0 Man Utd: Pochettino endured a difficult afternoon",
          excerpt: "Man Utd lost 4-0 to Brentford in a one-sided match at the Community Stadium.",
        },
      ],
    });

    // Case 1: Initial synthesis hallucinates "טוטנהאם", GroundedRetry repairs cleanly
    let callNum = 0;
    await withMockedFetch(async (url, init) => {
      callNum++;
      const bodyStr = String(init?.body || "");
      if (bodyStr.includes("Chief Hebrew Sports Editor")) {
        return makeGeminiResponse({
          clusters: [
            {
              id: "cluster-hallucinated",
              headlineHe: "מנצ'סטר יונייטד הפסידה לטוטנהאם 4:0",
              summaryHe: "קבוצת טוטנהאם הביסה את מנצ'סטר יונייטד במשחק חד צדדי.",
              tldrBullets: ["יונייטד הובסה מול טוטנהאם", "פוצ'טינו ספג ביקורת"],
            },
          ],
        });
      }
      // GroundedRetry response strictly grounded in Man Utd + Brentford 4:0
      return makeGeminiResponse({
        headlineHe: "ברנטפורד הביסה 0:4 את מנצ'סטר יונייטד",
        summaryHe: "מנצ'סטר יונייטד הובסה 4:0 בחוץ מול ברנטפורד בפרמייר ליג.",
        tldrBullets: ["ברנטפורד ניצחה 0:4", "מנצ'סטר יונייטד נותרה מאוכזבת"],
      });
    }, async () => {
      const story = makeStory("cluster-hallucinated", "Brentford 4-0 Man Utd: Tough match");
      const { stories, repairedCount } = await synthesizeClustersWithGemini([story], "fake-key", [
        "mock-synth",
      ]);

      assert.ok(callNum >= 2);
      assert.ok(repairedCount >= 1);
      assert.equal(verifyGroundedHebrewOutput(stories[0].summary, stories[0].articles, stories[0].entityKeys).grounded, true);
      assert.equal(stories[0].summary.includes("טוטנהאם"), false);
      assert.equal(stories[0].summary.includes("ברנטפורד"), true);
    });

    // Case 2: Total outage -> summary must never remain raw English if a Hebrew headline exists
    await withMockedFetch(async () => makeGeminiResponse({ error: "down" }, 404), async () => {
      const outageStory = makeStory("cluster-outage", "מנצ'סטר יונייטד הובסה 4:0 מול ברנטפורד");
      const { stories } = await synthesizeClustersWithGemini([outageStory], "fake-key", ["mock-404"]);

      assert.match(stories[0].summary, /[\u0590-\u05ff]/);
    });
  });

  it("flags HTTP 429 rate-limit exhaustion and short-circuits redundant GroundedRetry calls", async () => {
    let directCalls = 0;
    await withMockedFetch(async () => {
      directCalls++;
      return makeGeminiResponse({ error: "rate limit" }, 429);
    }, async () => {
      const directRes = await callGeminiJson({
        prompt: "Test 429 cascade",
        apiKey: "fake-key",
        modelCascade: ["mock-429"],
        label: "RateLimitTest",
      });
      assert.equal(directRes.ok, false);
      assert.equal(directRes.rateLimited, true);
      assert.equal(directCalls, 2);
    });

    let synthCalls = 0;
    await withMockedFetch(async () => {
      synthCalls++;
      return makeGeminiResponse({ error: "quota exceeded" }, 429);
    }, async () => {
      const stories = [1, 2, 3].map((i) => ({
        id: `cluster-429-${i}`,
        headline: `כותרת זמנית בעברית ${i}`,
        summary: "English lead awaiting translation.",
        categoryLabel: "NBA",
        entityKeys: ["basketball:men:portland_trail_blazers"],
        tldrBullets: [],
        articles: [{ sourceId: "bbc", sourceName: "BBC", headline: `Game ${i}`, excerpt: "Summary." }],
      }));
      const result = await synthesizeClustersWithGemini(stories, "fake-key", ["mock-429"]);
      // Batch attempt hits 429 twice (for mock-429 attempts 1 & 2), then short-circuits GroundedRetry!
      assert.equal(synthCalls, 2);
      for (const s of result.stories) {
        assert.match(s.summary, /[\u0590-\u05ff]/);
      }
    });

    // Stage A Extract (BATCH_SIZE=16) and Stage B Judge (CHUNK_SIZE=20) also short-circuit remaining batches on 429
    let extractCalls = 0;
    await withMockedFetch(async () => {
      extractCalls++;
      return makeGeminiResponse({ error: "quota exceeded" }, 429);
    }, async () => {
      const arts = Array.from({ length: 20 }, (_, i) => ({
        id: `art-429-${i}`,
        sourceLang: "en",
        feedHint: "nba",
        headline: `Player ${i} scores 20 points`,
        excerpt: "NBA game recap.",
      }));
      const extRes = await extractArticleEventsWithGemini(arts, "fake-key", ["mock-429"]);
      assert.equal(extractCalls, 2); // Only batch 1 runs (2 attempts), batch 2 skipped cleanly
      assert.equal(extRes.pendingIds.size, 20);
    });

    let judgeCalls = 0;
    await withMockedFetch(async () => {
      judgeCalls++;
      return makeGeminiResponse({ error: "quota exceeded" }, 429);
    }, async () => {
      const arts = Array.from({ length: 26 }, (_, i) => ({
        id: `j-art-${i}`,
        sourceId: `src-${i}`,
        category: "nba",
        articleKind: "single_event",
        eventPhase: "final_result",
        subEventType: "match_coverage",
        entityKeys: ["basketball:men:portland_trail_blazers"],
        people: [],
        headline: i === 0 ? "אבדיה הוביל את פורטלנד לניצחון" : `פורטלנד חגגה לאחר הניצחון חלק ${String.fromCharCode(65 + i)}`,
        eventFingerprintEn: `deni avdija portland blazers game recap part ${i}`,
      }));
      const pairs = Array.from({ length: 25 }, (_, i) => ({ i: 0, j: i + 1, similarity: 0.9 }));
      const accepted = await judgeCandidatePairsWithGemini(pairs, arts, "fake-key", ["mock-429"]);
      assert.equal(judgeCalls, 2); // Only chunk 1 runs (2 attempts), chunk 2 falls back deterministically
      assert.ok(Array.isArray(accepted));
    });
  });

  it("createGeminiCircuitBreaker trips on 2 consecutive 503 overloads, resets on success, and enforces wall-clock budget", async () => {
    let fakeNow = 1000;
    const breaker = createGeminiCircuitBreaker({
      budgetMs: 10000,
      maxConsecutiveOverloads: 2,
      minRemainingMs: 2000,
      nowFn: () => fakeNow,
    });

    assert.equal(breaker.isOpen(), false);
    breaker.recordFailure({ overloaded: true });
    assert.equal(breaker.isOpen(), false);
    assert.equal(breaker.getState().consecutiveOverloads, 1);

    // A successful call resets consecutive overload counter
    breaker.recordSuccess();
    assert.equal(breaker.getState().consecutiveOverloads, 0);

    // Two consecutive 503 overloads trip the circuit
    breaker.recordFailure({ overloaded: true });
    assert.equal(breaker.isOpen(), false);
    breaker.recordFailure({ overloaded: true });
    assert.equal(breaker.isOpen(), true);
    assert.equal(breaker.getState().reason, "consecutive_overload");

    // Budget-exceeded check with zero HTTP calls once open
    let budgetNow = 5000;
    const budgetBreaker = createGeminiCircuitBreaker({
      budgetMs: 10000,
      minRemainingMs: 3500,
      nowFn: () => budgetNow,
    });
    assert.equal(budgetBreaker.isOpen(), false);
    budgetNow = 12000; // only 3000ms left < 3500ms minRemainingMs
    let httpCalls = 0;
    await withMockedFetch(async () => {
      httpCalls++;
      return makeGeminiResponse({ ok: true }, 200);
    }, async () => {
      const res = await callGeminiJson({
        prompt: "budget expired",
        apiKey: "fake-key",
        modelCascade: ["mock-a"],
        breaker: budgetBreaker,
      });
      assert.equal(res.ok, false);
      assert.equal(res.circuitOpen, true);
      assert.equal(budgetBreaker.getState().reason, "budget_exceeded");
      assert.equal(httpCalls, 0);
    });

    // Immediate trip on HTTP 429
    const rateBreaker = createGeminiCircuitBreaker();
    rateBreaker.recordFailure({ rateLimited: true, overloaded: true });
    assert.equal(rateBreaker.isOpen(), true);
    assert.equal(rateBreaker.getState().reason, "rate_limited");
  });

  it("callGeminiJson fast-advances past AbortError timeouts after 1 attempt per stalled model", async () => {
    const calledModels = [];
    await withMockedFetch(async (url) => {
      if (url.includes("stalled-model")) {
        calledModels.push("stalled-model");
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      calledModels.push("healthy-fallback");
      return makeGeminiResponse({ recovered: true }, 200);
    }, async () => {
      const res = await callGeminiJson({
        prompt: "timeout fast advance",
        apiKey: "fake-key",
        modelCascade: ["stalled-model", "healthy-fallback"],
        timeoutMs: 1500,
        label: "TimeoutFastAdvance",
      });
      assert.equal(res.ok, true);
      assert.equal(res.model, "healthy-fallback");
      assert.deepEqual(calledModels, ["stalled-model", "healthy-fallback"]);
    });
  });

  it("shares a run-wide breaker across Extract -> Embed -> Judge -> Synthesize on 503 storms with zero cascading calls", async () => {
    const sharedBreaker = createGeminiCircuitBreaker({
      budgetMs: 60000,
      maxConsecutiveOverloads: 2,
    });
    let totalCalls = 0;

    await withMockedFetch(async () => {
      totalCalls++;
      return makeGeminiResponse({ error: "Service Unavailable" }, 503);
    }, async () => {
      // Stage 1: Extract fails with 503 across single-model cascade (2 attempts) -> overload #1
      const extractArts = [
        {
          id: "art-503-1",
          sourceLang: "en",
          feedHint: "nba",
          headline: "Avdija scores 24 as Blazers beat Spurs",
          excerpt: "Portland won in the NBA.",
        },
      ];
      const extRes = await extractArticleEventsWithGemini(
        extractArts,
        "fake-key",
        ["mock-503"],
        { breaker: sharedBreaker }
      );
      assert.equal(extRes.pendingIds.has("art-503-1"), true);
      assert.equal(sharedBreaker.isOpen(), false);
      assert.equal(totalCalls, 2);

      // Stage 2: Judge chunk 1 fails with 503 (2 attempts) -> overload #2 trips breaker!
      // Judge chunk 2 must make 0 HTTP calls and fall back deterministically.
      const judgeArts = Array.from({ length: 26 }, (_, i) => ({
        id: `s503-${i}`,
        sourceId: `src-${i}`,
        category: "nba",
        articleKind: "single_event",
        eventPhase: "final_result",
        subEventType: "match_coverage",
        entityKeys: ["basketball:men:portland_trail_blazers"],
        people: [],
        headline: i === 0 ? "אבדיה קלע 24 בניצחון פורטלנד" : `פורטלנד ניצחה את ספרס דיווח ${String.fromCharCode(65 + i)}`,
        eventFingerprintEn: `deni avdija blazers beat spurs report ${i}`,
      }));
      const pairs = Array.from({ length: 25 }, (_, i) => ({ i: 0, j: i + 1, similarity: 0.9 }));
      const accepted = await judgeCandidatePairsWithGemini(
        pairs,
        judgeArts,
        "fake-key",
        ["mock-503"],
        { breaker: sharedBreaker }
      );
      assert.ok(Array.isArray(accepted));
      assert.equal(sharedBreaker.isOpen(), true);
      assert.equal(sharedBreaker.getState().reason, "consecutive_overload");
      assert.equal(totalCalls, 4);

      // Stage 3 & 4: Embeddings + Synthesis see open breaker and make 0 additional HTTP calls
      const embeds = await computeEmbeddingsWithGemini(["text a", "text b"], "fake-key", {
        breaker: sharedBreaker,
      });
      assert.deepEqual(embeds, [null, null]);

      const synthStories = [
        {
          id: "cluster-503-shared",
          headline: "פורטלנד ניצחה את סן אנטוניו",
          summary: "English summary awaiting translation.",
          categoryLabel: "NBA",
          entityKeys: ["basketball:men:portland_trail_blazers"],
          tldrBullets: [],
          articles: [{ sourceId: "bbc", sourceName: "BBC", headline: "Blazers beat Spurs", excerpt: "Win." }],
        },
      ];
      const synthRes = await synthesizeClustersWithGemini(
        synthStories,
        "fake-key",
        ["mock-503"],
        { breaker: sharedBreaker }
      );
      assert.equal(totalCalls, 4);
      assert.match(synthRes.stories[0].summary, /[\u0590-\u05ff]/);
    });
  });

  it("does not cascade per-story GroundedRetry calls when Synthesize batch hits HTTP 503", async () => {
    let synthBatchCalls = 0;
    await withMockedFetch(async (_url, init) => {
      synthBatchCalls++;
      const bodyStr = String(init?.body || "");
      assert.equal(bodyStr.includes("Chief Hebrew Sports Editor"), true);
      return makeGeminiResponse({ error: "503 overloaded" }, 503);
    }, async () => {
      const stories = [1, 2, 3, 4].map((i) => ({
        id: `cluster-503-batch-${i}`,
        headline: `כותרת זמנית ${i}`,
        summary: "English summary awaiting translation.",
        categoryLabel: "NBA",
        entityKeys: ["basketball:men:portland_trail_blazers"],
        tldrBullets: [],
        articles: [{ sourceId: "bbc", sourceName: "BBC", headline: `Game ${i}`, excerpt: "Recap." }],
      }));
      const result = await synthesizeClustersWithGemini(stories, "fake-key", ["mock-503"]);
      // Only the 2 attempts of the single batch call ran — zero per-story GroundedRetry cascades!
      assert.equal(synthBatchCalls, 2);
      for (const s of result.stories) {
        assert.match(s.summary, /[\u0590-\u05ff]/);
      }
    });
  });

  it("guards stale live/pre_match prev headlines on final_result stories and restores missing tldrBullets/short summaries on synthesis failure", () => {
    const finalStory = {
      id: "cluster-phase-upgrade",
      eventPhase: "final_result",
      headline: "מכבי תל אביב ניצחה 1:3 את הפועל",
      summary: "מכבי ת\"א ניצחה 1:3",
      tldrBullets: [],
      articles: [{ eventPhase: "final_result", headline: "מכבי תל אביב ניצחה 1:3 את הפועל" }],
    };
    const stalePrev = {
      eventPhase: "live",
      headline: "חי: דקה 45 - מכבי תל אביב מול הפועל",
      summary: "מכבי תל אביב מוליכה במשחק המרכזי של המחזור בליגת העל.",
      tldrBullets: ["המחצית הראשונה הסתיימה", "שני שערים במחצית"],
    };

    assert.equal(isPrevHeadlineStaleForStory(finalStory, stalePrev), true);
    restoreSynthesisBackupIfNeeded(finalStory, {
      headline: "",
      summary: stalePrev.summary,
      tldrBullets: stalePrev.tldrBullets,
      stalePhasePrev: true,
    });
    // Preserves fresh final_result headline while restoring >=25-char summary & tldrBullets
    assert.equal(finalStory.headline, "מכבי תל אביב ניצחה 1:3 את הפועל");
    assert.equal(finalStory.summary, stalePrev.summary);
    assert.deepEqual(finalStory.tldrBullets, stalePrev.tldrBullets);

    // Hebrew-headline story whose 1->2 refresh failed restores missing tldrBullets even when summary has Hebrew
    const heRefreshStory = {
      id: "cluster-he-refresh-fail",
      eventPhase: "final_result",
      headline: "פורטלנד ניצחה את סן אנטוניו 110:118",
      summary: "אבדיה קלע 24 נקודות בניצחון ביתי מרשים של פורטלנד.",
      tldrBullets: [],
      articles: [{ eventPhase: "final_result" }],
    };
    assert.equal(isPrevHeadlineStaleForStory(heRefreshStory, { headline: "פורטלנד גברה על הספרס", eventPhase: "final_result" }), false);
    restoreSynthesisBackupIfNeeded(heRefreshStory, {
      headline: "פורטלנד גברה על הספרס",
      summary: "סיכום קודם בעברית מלאה של המשחק.",
      tldrBullets: ["אבדיה הצטיין עם 24 נקודות", "פורטלנד עלתה למאזן חיובי"],
      stalePhasePrev: false,
    });
    assert.deepEqual(heRefreshStory.tldrBullets, [
      "אבדיה הצטיין עם 24 נקודות",
      "פורטלנד עלתה למאזן חיובי",
    ]);
    assert.equal(heRefreshStory.summary, "אבדיה קלע 24 נקודות בניצחון ביתי מרשים של פורטלנד.");
  });
});
