/**
 * @fileoverview Grounded Hebrew Synthesis & Self-Healing Script Validator.
 * Produces Hebrew headlines, concise summaries, and 3 factual TL;DR bullets strictly
 * grounded in the provided cluster articles via the resilient Gemini JSON client, then
 * verifies Hebrew purity with `validateHebrewText`.
 */

import { SPORTS_GLOSSARY_HE } from "./sourcesRegistry.mjs";
import { sanitizeHebrewText, validateHebrewText } from "./validators.mjs";
import { callGeminiJson, SYNTHESIS_GEMINI_MODELS } from "./geminiClient.mjs";
import { isVagueHeadline } from "./clusterEngine.mjs";

// WHY: Prevents fast LLM parametric memory from hallucinating former clubs (e.g. injecting
// "טוטנהאם הוטספור" into a Man Utd vs Brentford recap because Pochettino used to coach Spurs).
const VERIFIED_CLUB_HALLUCINATION_ALIASES = [
  { label: "טוטנהאם", genRx: /טוטנהאם/, srcRx: /טוטנהאם|tottenham|spurs/i },
  { label: "מנצ'סטר יונייטד", genRx: /מנצ['׳]?סטר יונייטד/, srcRx: /מנצ['׳]?סטר יונייטד|יונייטד|manchester united|man_?utd/i },
  { label: "מנצ'סטר סיטי", genRx: /מנצ['׳]?סטר סיטי/, srcRx: /מנצ['׳]?סטר סיטי|manchester city|man_?city/i },
  { label: "ברנטפורד", genRx: /ברנטפורד/, srcRx: /ברנטפורד|brentford/i },
  { label: "ארסנל", genRx: /ארסנל/, srcRx: /ארסנל|arsenal/i },
  { label: "ליברפול", genRx: /ליברפול/, srcRx: /ליברפול|liverpool/i },
  { label: "צ'לסי", genRx: /צ['׳]?לסי/, srcRx: /צ['׳]?לסי|chelsea/i },
  { label: "סנדרלנד", genRx: /סנדרלנד/, srcRx: /סנדרלנד|sunderland/i },
  { label: "ברצלונה", genRx: /ברצלונה|בארסה/, srcRx: /ברצלונה|בארסה|barcelona|barca/i },
  { label: "ריאל מדריד", genRx: /ריאל מדריד/, srcRx: /ריאל מדריד|real madrid|real_madrid/i },
  { label: "לייקרס", genRx: /לייקרס/, srcRx: /לייקרס|lakers/i },
  { label: "סן אנטוניו ספרס", genRx: /סן אנטוניו/, srcRx: /סן אנטוניו|san antonio|san_antonio_spurs/i },
  { label: "בוסטון סלטיקס", genRx: /סלטיקס/, srcRx: /סלטיקס|celtics/i },
  { label: "גולדן סטייט ווריירס", genRx: /גולדן סטייט|ווריירס/, srcRx: /גולדן סטייט|ווריירס|warriors|golden state/i },
  { label: "פורטלנד טרייל בלייזרס", genRx: /פורטלנד|בלייזרס/, srcRx: /פורטלנד|בלייזרס|portland|blazers/i },
  { label: "פילדלפיה סיקסרס", genRx: /פילדלפיה|סיקסרס/, srcRx: /פילדלפיה|סיקסרס|philadelphia|76ers|sixers/i },
  { label: "אינטר מיאמי", genRx: /אינטר מיאמי/, srcRx: /אינטר מיאמי|מיאמי|inter miami|inter_miami/i },
  { label: "מכבי חיפה", genRx: /מכבי חיפה/, srcRx: /מכבי חיפה|maccabi_haifa|maccabi haifa/i },
  { label: "מכבי תל אביב", genRx: /מכבי תל אביב|מכבי ת["״]א/, srcRx: /מכבי תל אביב|מכבי ת["״]א|maccabi_tel_aviv|maccabi tel aviv/i },
  { label: "בית\"ר ירושלים", genRx: /בית["״]ר ירושלים/, srcRx: /בית["״]ר|beitar/i },
  { label: "הפועל באר שבע", genRx: /הפועל ב["״]?ש|הפועל באר שבע/, srcRx: /באר שבע|באר-שבע|ב["״]ש|beer_sheva|be'er sheva/i },
  { label: "הפועל תל אביב", genRx: /הפועל ת["״]?א|הפועל תל אביב/, srcRx: /הפועל ת["״]?א|הפועל תל אביב|hapoel_tel_aviv|hapoel tel aviv/i },
  { label: "מכבי פתח תקווה", genRx: /מכבי פ["״]?ת|מכבי פתח תקווה/, srcRx: /מכבי פ["״]?ת|מכבי פתח תקווה|maccabi_petah_tikva/i },
  { label: "הפועל פתח תקווה", genRx: /הפועל פ["״]?ת|הפועל פתח תקווה/, srcRx: /הפועל פ["״]?ת|הפועל פתח תקווה|hapoel_petah_tikva/i },
  { label: "בני סכנין", genRx: /בני סכנין/, srcRx: /סכנין|sakhnin/i },
];

/**
 * Deterministically verify that synthesized Hebrew text contains zero invented scorelines
 * and zero ghost-club references absent from the cluster's source articles or entityKeys.
 * @param {string} text
 * @param {object[]} sourceArticles
 * @param {string[]} [entityKeys=[]]
 * @returns {{ grounded: boolean, issues: string[], ungroundedClubs: string[] }}
 */
export function verifyGroundedHebrewOutput(text = "", sourceArticles = [], entityKeys = []) {
  const generated = String(text || "");
  if (!generated) return { grounded: true, issues: [], ungroundedClubs: [] };

  const sourceParts = [];
  for (const a of sourceArticles || []) {
    if (!a) continue;
    sourceParts.push(a.headline || "", a.excerpt || "");
    // WHY: Cap inspected body paragraphs at 6 to match `writeCdnFeeds()` truncation 1:1 with Live QA Invariant #8.
    if (Array.isArray(a.contentParagraphs)) sourceParts.push(...a.contentParagraphs.slice(0, 6));
    if (Array.isArray(a.entityKeys)) sourceParts.push(...a.entityKeys);
  }
  if (Array.isArray(entityKeys)) sourceParts.push(...entityKeys);
  const combinedSource = sourceParts.join(" ");

  const issues = [];
  const ungroundedClubs = [];

  // 1. Scoreline grounding guard (skips kickoff clock times such as 20:30 or season ranges 2024-2025)
  const scoreMatches = generated.matchAll(/\b(\d{1,3})[:\-](\d{1,3})\b/g);
  for (const m of scoreMatches) {
    const x = m[1];
    const y = m[2];
    const numX = Number(x);
    const numY = Number(y);
    if (numX >= 1900 || numY >= 1900) continue;
    if (m[0].includes(":") && numX >= 12 && numX <= 23 && ["00", "15", "30", "45"].includes(y)) {
      continue;
    }
    const candidates = [`${x}:${y}`, `${x}-${y}`, `${y}:${x}`, `${y}-${x}`];
    if (!candidates.some((cand) => combinedSource.includes(cand))) {
      issues.push(`ungrounded scoreline ${m[0]}`);
    }
  }

  // 2. Ghost-club hallucination guard
  for (const club of VERIFIED_CLUB_HALLUCINATION_ALIASES) {
    if (club.genRx.test(generated) && !club.srcRx.test(combinedSource)) {
      issues.push(`ungrounded club reference: ${club.label}`);
      ungroundedClubs.push(club.label);
    }
  }

  return { grounded: issues.length === 0, issues, ungroundedClubs };
}

/**
 * Verify that all user-visible synthesized story fields (`headline`, `summary`, `tldrBullets`)
 * are strictly grounded against the story's current source articles and entities.
 * WHY: Prevents stale poisoned synthesis reused from Firestore cache from failing Live QA Invariant #8.
 * @param {object} story
 * @returns {boolean}
 */
export function isStoryGrounded(story) {
  if (!story || typeof story !== "object") return false;
  const articles = story.articles || [];
  const entityKeys = story.entityKeys || [];
  if (!verifyGroundedHebrewOutput(story.headline || "", articles, entityKeys).grounded) return false;
  if (!verifyGroundedHebrewOutput(story.summary || "", articles, entityKeys).grounded) return false;
  if (Array.isArray(story.tldrBullets)) {
    for (const bullet of story.tldrBullets) {
      if (!verifyGroundedHebrewOutput(bullet, articles, entityKeys).grounded) return false;
    }
  }
  return true;
}

/**
 * Deterministically strip or repair ungrounded bullets and summary text on a story before persistence.
 * WHY: Acts as a final zero-hallucination safety gate even when Gemini retries fail or hit 429 quotas.
 * @param {object} story
 * @returns {{ grounded: boolean, story: object }}
 */
export function enforceStoryGrounding(story) {
  if (!story || typeof story !== "object") return { grounded: false, story };
  const articles = story.articles || [];
  const entityKeys = story.entityKeys || [];

  const headGrounded = verifyGroundedHebrewOutput(story.headline || "", articles, entityKeys).grounded;
  if (!headGrounded) {
    return { grounded: false, story };
  }

  const safeBullets = Array.isArray(story.tldrBullets)
    ? story.tldrBullets.filter((b) => verifyGroundedHebrewOutput(b, articles, entityKeys).grounded)
    : [];
  story.tldrBullets = safeBullets;

  if (!verifyGroundedHebrewOutput(story.summary || "", articles, entityKeys).grounded) {
    const heBullet = safeBullets.find((b) => /[\u0590-\u05ff]/.test(b));
    story.summary = heBullet || (/[\u0590-\u05ff]/.test(story.headline || "") ? story.headline : "דיווח ספורט עדכני.");
  }

  return { grounded: isStoryGrounded(story), story };
}

function buildContextGlossaryForTargets(targets) {
  const corpus = JSON.stringify(targets).toLowerCase();
  const matched = {};
  for (const [enKey, heVal] of Object.entries(SPORTS_GLOSSARY_HE)) {
    if (corpus.includes(enKey.toLowerCase()) || corpus.includes(heVal)) {
      matched[enKey] = heVal;
    }
  }
  return matched;
}

/**
 * Synthesize conservative, strictly grounded Hebrew headlines, summaries, and 3-bullet TL;DRs
 * for curated clusters, verified post-generation by `verifyGroundedHebrewOutput` and `validateHebrewText`.
 * Keyed by immutable story `id` in 6-story batches using higher-precision Flash synthesis models.
 * @param {object[]} stories
 * @param {string} apiKey
 * @param {string[]} [modelCascade=SYNTHESIS_GEMINI_MODELS]
 * @param {{ breaker?: object | null }} [options]
 * @returns {Promise<{ stories: object[], repairedCount: number }>}
 */
export async function synthesizeClustersWithGemini(
  stories,
  apiKey,
  modelCascade = SYNTHESIS_GEMINI_MODELS,
  { breaker = null } = {}
) {
  if (!apiKey || !Array.isArray(stories) || stories.length === 0) {
    return { stories, repairedCount: 0 };
  }

  let repairedCount = 0;
  let quotaExhausted = false;
  let consecutiveOverloads = 0;
  // WHY: 6-story batches paired with Flash synthesis + immutable IDs prevent hallucination & index drift.
  const BATCH_SIZE = 6;

  for (let start = 0; start < stories.length; start += BATCH_SIZE) {
    const breakerOpen = Boolean(quotaExhausted || breaker?.isOpen());
    if (start > 0 && !breakerOpen) {
      await new Promise((r) => setTimeout(r, 600));
    }

    const batch = stories.slice(start, start + BATCH_SIZE);
    const batchById = new Map(batch.map((st) => [st.id, st]));

    const targets = batch.map((story) => {
      const hasHebrewHead = /[\u0590-\u05ff]/.test(story.headline || "");
      const keepExistingHeadline = hasHebrewHead && !isVagueHeadline(story.headline);
      return {
        id: story.id,
        keepExistingHeadline,
        headline: story.headline,
        category: story.categoryLabel,
        sources: (story.articles || []).slice(0, 4).map((a) => ({
          sourceId: a.sourceId,
          sourceName: a.sourceName,
          headline: a.headline,
          lead: (a.excerpt || a.contentParagraphs?.[0] || "").slice(0, 260),
        })),
      };
    });

    const contextGlossary = buildContextGlossaryForTargets(targets);
    const glossaryClause =
      Object.keys(contextGlossary).length > 0
        ? `2. GLOSSARY (strictly for names appearing in these sources): ${JSON.stringify(contextGlossary)}.`
        : "2. GLOSSARY: Transliterate player/club names accurately into clean Hebrew.";

    const prompt = `You are the Chief Hebrew Sports Editor of SportPulse.
Copy "id" VERBATIM from each input story (never invent or renumber IDs).
Generate strictly grounded Hebrew editorial metadata for these ${targets.length} story clusters.

RULES:
1. GROUNDED-ONLY: Use ONLY facts, clubs, scores, and outcomes explicitly written in each story's own provided sources. NEVER infer or substitute a coach's/player's former club or invent a scoreline from memory.
${glossaryClause}
3. CONSERVATIVE HEADLINES: If keepExistingHeadline=true, copy "headline" as-is or omit headlineHe. Only write a new headlineHe if translating non-Hebrew sources or clarifying a vague quote clickbait headline.
4. SCRIPT PURITY: Output clean Hebrew. Use standalone acronyms like NBA separated cleanly by spaces/hyphens — NEVER glue English letters inside a Hebrew word.
5. Output JSON for each cluster:
   - "id": exact string id copied verbatim from input
   - "headlineHe": crisp Hebrew headline written strictly in Hebrew script (required when keepExistingHeadline=false — NEVER echo an English headline verbatim)
   - "summaryHe": concise 1-2 sentence Hebrew summary
   - "tldrBullets": array of exactly 3 short factual Hebrew bullet points summarizing verified source facts.

Return ONLY valid JSON: { "clusters": [ ... ] }
Stories: ${JSON.stringify(targets)}`;

    const shouldSkipBatchCall = Boolean(quotaExhausted || breaker?.isOpen());
    const res = shouldSkipBatchCall
      ? { ok: false, data: null, model: null, rateLimited: quotaExhausted, overloaded: true, circuitOpen: true }
      : await callGeminiJson({
          prompt,
          apiKey,
          modelCascade,
          timeoutMs: 18000,
          temperature: 0.1,
          label: "Synthesize",
          breaker,
        });
    if (res.ok) {
      consecutiveOverloads = 0;
    } else if (!breaker && res.overloaded) {
      consecutiveOverloads += 1;
    }
    if (res.rateLimited || res.circuitOpen || (!breaker && consecutiveOverloads >= 2)) {
      // WHY: Circuit-break redundant retry calls on HTTP 429 or consecutive 503/timeout exhaustion
      // instead of hammering the API and exceeding the 220s watchdog.
      quotaExhausted = true;
    }
    const batchUnavailable = !res.ok && Boolean(res.rateLimited || res.overloaded || res.circuitOpen);

    const brokenScriptFields = [];
    const ungroundedStoryIds = new Set();

    if (res.ok && Array.isArray(res.data?.clusters)) {
      for (const cl of res.data.clusters) {
        const storyId = typeof cl?.id === "string" ? cl.id.trim() : "";
        const story = storyId ? batchById.get(storyId) : undefined;
        if (!story) continue;

        const hasHebrewHead = /[\u0590-\u05ff]/.test(story.headline || "");
        const keepExistingHeadline = hasHebrewHead && !isVagueHeadline(story.headline);
        const cleanHeadline = sanitizeHebrewText(cl.headlineHe || "");
        const cleanSummary = sanitizeHebrewText(cl.summaryHe || "");
        const cleanBullets = Array.isArray(cl.tldrBullets)
          ? cl.tldrBullets
              .map((b) => sanitizeHebrewText(b))
              .filter((b) => /[\u0590-\u05ff]/.test(b))
              .slice(0, 3)
          : [];

        if (!keepExistingHeadline && cleanHeadline && /[\u0590-\u05ff]/.test(cleanHeadline)) {
          const groundCheck = verifyGroundedHebrewOutput(
            cleanHeadline,
            story.articles,
            story.entityKeys
          );
          if (!groundCheck.grounded) {
            console.warn(
              `  [Grounding Guard] Rejected headlineHe on ${story.id}: ${groundCheck.issues.join(", ")}`
            );
            ungroundedStoryIds.add(story.id);
          } else {
            const scriptCheck = validateHebrewText(cleanHeadline);
            if (scriptCheck.valid) {
              story.headline = cleanHeadline;
            } else {
              brokenScriptFields.push({ id: story.id, field: "headline", text: cleanHeadline });
            }
          }
        }

        if (cleanSummary && /[\u0590-\u05ff]/.test(cleanSummary)) {
          const groundCheck = verifyGroundedHebrewOutput(
            cleanSummary,
            story.articles,
            story.entityKeys
          );
          if (!groundCheck.grounded) {
            console.warn(
              `  [Grounding Guard] Rejected summaryHe on ${story.id}: ${groundCheck.issues.join(", ")}`
            );
            ungroundedStoryIds.add(story.id);
          } else {
            const scriptCheck = validateHebrewText(cleanSummary);
            if (scriptCheck.valid) {
              story.summary = cleanSummary;
            } else {
              brokenScriptFields.push({ id: story.id, field: "summary", text: cleanSummary });
            }
          }
        }

        if (cleanBullets.length > 0) {
          const safeBullets = cleanBullets.filter(
            (b) =>
              validateHebrewText(b).valid &&
              verifyGroundedHebrewOutput(b, story.articles, story.entityKeys).grounded
          );
          if (safeBullets.length > 0) story.tldrBullets = safeBullets;
        }
      }
    }

    if (brokenScriptFields.length > 0 && !quotaExhausted && !breaker?.isOpen()) {
      const repairRes = await callGeminiJson({
        prompt: `Fix any non-Hebrew characters glued inside Hebrew words in these items. Copy "id" verbatim. Return JSON: { "fixes": [ { "id": "<id>", "field": "headline", "fixed": "..." } ] }\nItems: ${JSON.stringify(brokenScriptFields)}`,
        apiKey,
        modelCascade: [res.model || modelCascade[0]],
        timeoutMs: 12000,
        temperature: 0.1,
        label: "RepairHebrew",
        breaker,
      });
      if (repairRes.rateLimited || repairRes.circuitOpen) {
        quotaExhausted = true;
      }
      const fixes = Array.isArray(repairRes.data?.fixes) ? repairRes.data.fixes : [];
      for (const fix of fixes) {
        const st = fix?.id ? batchById.get(String(fix.id).trim()) : undefined;
        if (!st || !validateHebrewText(fix.fixed).valid) continue;
        if (!verifyGroundedHebrewOutput(fix.fixed, st.articles, st.entityKeys).grounded) continue;
        if (fix.field === "headline") st.headline = fix.fixed;
        if (fix.field === "summary") st.summary = fix.fixed;
        repairedCount++;
      }
    }

    // Targeted grounded retry for any rejected hallucination or remaining English-only summary
    for (const story of batch) {
      const needsRetry =
        ungroundedStoryIds.has(story.id) ||
        !/[\u0590-\u05ff]/.test(story.headline || "") ||
        !/[\u0590-\u05ff]/.test(story.summary || "");
      if (!needsRetry) continue;

      let retryRes = {
        ok: false,
        data: null,
        model: null,
        rateLimited: quotaExhausted,
        overloaded: batchUnavailable,
        circuitOpen: Boolean(breaker?.isOpen()),
      };
      // WHY: When the batch itself failed due to 503/timeout/429/open breaker, skip per-story
      // GroundedRetry cascades (which would otherwise multiply 1 failed batch into 6x calls)
      // and go straight to the deterministic Hebrew safety net below.
      if (!quotaExhausted && !batchUnavailable && !breaker?.isOpen()) {
        retryRes = await callGeminiJson({
          prompt: `Write strictly factual Hebrew headlineHe, summaryHe (1-2 sentences), and 3 tldrBullets using ONLY clubs, opponents, and numbers explicitly present in these sources. CRITICAL: headlineHe and summaryHe MUST be written in Hebrew script (never copy an English headline). NEVER guess or insert any unmentioned club name or score. Return ONLY JSON: { "headlineHe": "...", "summaryHe": "...", "tldrBullets": ["..."] }\nSources: ${JSON.stringify(
            (story.articles || []).slice(0, 4).map((a) => ({
              head: a.headline,
              lead: (a.excerpt || a.contentParagraphs?.[0] || "").slice(0, 240),
            }))
          )}`,
          apiKey,
          modelCascade,
          timeoutMs: 12000,
          temperature: 0.05,
          label: "GroundedRetry",
          breaker,
        });
        if (retryRes.ok) {
          consecutiveOverloads = 0;
        } else if (!breaker && retryRes.overloaded) {
          consecutiveOverloads += 1;
        }
        if (retryRes.rateLimited || retryRes.circuitOpen || (!breaker && consecutiveOverloads >= 2)) {
          quotaExhausted = true;
        }
      }

      if (retryRes.ok && retryRes.data) {
        const rh = sanitizeHebrewText(retryRes.data.headlineHe || "");
        const rs = sanitizeHebrewText(retryRes.data.summaryHe || "");
        if (
          rh &&
          /[\u0590-\u05ff]/.test(rh) &&
          !/[\u0590-\u05ff]/.test(story.headline || "") &&
          validateHebrewText(rh).valid &&
          verifyGroundedHebrewOutput(rh, story.articles, story.entityKeys).grounded
        ) {
          story.headline = rh;
        }
        if (
          rs &&
          /[\u0590-\u05ff]/.test(rs) &&
          validateHebrewText(rs).valid &&
          verifyGroundedHebrewOutput(rs, story.articles, story.entityKeys).grounded
        ) {
          story.summary = rs;
          repairedCount++;
        }
        if (Array.isArray(retryRes.data.tldrBullets)) {
          const rBullets = retryRes.data.tldrBullets
            .map((b) => sanitizeHebrewText(b))
            .filter(
              (b) =>
                /[\u0590-\u05ff]/.test(b) &&
                validateHebrewText(b).valid &&
                verifyGroundedHebrewOutput(b, story.articles, story.entityKeys).grounded
            )
            .slice(0, 3);
          if (rBullets.length > 0) story.tldrBullets = rBullets;
        }
      }

      // Deterministic no-English-headline / no-English-summary safety net
      if (!/[\u0590-\u05ff]/.test(story.headline || "")) {
        const heCandidate =
          (story.tldrBullets || []).find((b) => /[\u0590-\u05ff]/.test(b)) ||
          (/[\u0590-\u05ff]/.test(story.summary || "") ? String(story.summary).split(/[.!?]/)[0].trim() : "");
        if (
          heCandidate &&
          validateHebrewText(heCandidate).valid &&
          verifyGroundedHebrewOutput(heCandidate, story.articles, story.entityKeys).grounded
        ) {
          story.headline = heCandidate.length > 95 ? `${heCandidate.slice(0, 92).trim()}...` : heCandidate;
        }
      }
      if (!/[\u0590-\u05ff]/.test(story.summary || "")) {
        const heBullet = (story.tldrBullets || []).find((b) => /[\u0590-\u05ff]/.test(b));
        story.summary = heBullet || (/[\u0590-\u05ff]/.test(story.headline) ? story.headline : "דיווח ספורט עדכני.");
      }
    }
  }

  return { stories, repairedCount };
}
