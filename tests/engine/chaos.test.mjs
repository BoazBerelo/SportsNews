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

import { callGeminiJson } from "../../src/scripts/engine/geminiClient.mjs";
import { extractArticleEventsWithGemini } from "../../src/scripts/engine/extractEvent.mjs";
import { judgeCandidatePairsWithGemini } from "../../src/scripts/engine/clusterEngine.mjs";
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
});
