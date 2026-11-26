/**
 * @fileoverview Grounded Hebrew Synthesis & Self-Healing Script Validator.
 * Produces Hebrew headlines, concise summaries, and 3 factual TL;DR bullets strictly
 * grounded in the provided cluster articles via the resilient Gemini JSON client, then
 * verifies Hebrew purity with `validateHebrewText`.
 */

import { SPORTS_GLOSSARY_HE } from "./sourcesRegistry.mjs";
import { sanitizeHebrewText, validateHebrewText } from "./validators.mjs";
import { callGeminiJson, DEFAULT_GEMINI_MODELS } from "./geminiClient.mjs";

/**
 * Synthesize Hebrew headlines, summaries, and grounded 3-bullet TL;DRs for curated clusters.
 * Processes 12-story paced batches with automatic backoff retries so English articles are
 * reliably translated and summarized without hitting timeouts or rate limits.
 * @param {object[]} stories
 * @param {string} apiKey
 * @param {string[]} [modelCascade=DEFAULT_GEMINI_MODELS]
 * @returns {Promise<{ stories: object[], repairedCount: number }>}
 */
export async function synthesizeClustersWithGemini(
  stories,
  apiKey,
  modelCascade = DEFAULT_GEMINI_MODELS
) {
  if (!apiKey || !Array.isArray(stories) || stories.length === 0) {
    return { stories, repairedCount: 0 };
  }

  let repairedCount = 0;
  // WHY: 12-story batches stay well under output token & latency caps on fast flash-lite models.
  const BATCH_SIZE = 12;

  for (let start = 0; start < stories.length; start += BATCH_SIZE) {
    if (start > 0) {
      await new Promise((r) => setTimeout(r, 600));
    }

    const batch = stories.slice(start, start + BATCH_SIZE);
    const targets = batch.map((story, idx) => ({
      idx,
      needsHeadlineHe: !/[\u0590-\u05ff]/.test(story.headline),
      headline: story.headline,
      category: story.categoryLabel,
      sources: (story.articles || []).slice(0, 4).map((a) => ({
        sourceId: a.sourceId,
        sourceName: a.sourceName,
        headline: a.headline,
        lead: (a.excerpt || a.contentParagraphs?.[0] || "").slice(0, 180),
      })),
    }));

    const prompt = `You are the Chief Hebrew Sports Editor of SportPulse.
Generate crisp, grounded Hebrew editorial metadata for these ${targets.length} story clusters.

RULES:
1. GROUNDED-ONLY: Use ONLY facts explicitly written in the provided source headlines/leads. NEVER invent scores, club moves, or historical facts from memory.
2. GLOSSARY: Use consistent Hebrew spelling for recurring names: ${JSON.stringify(SPORTS_GLOSSARY_HE)}.
3. SCRIPT PURITY: Output clean Hebrew. Use standalone acronyms like NBA or Tier 1 separated cleanly by spaces/hyphens — NEVER attach English letters directly inside a Hebrew word (never write "אספיליקueta").
4. Output JSON for each story:
   - "idx": number
   - "headlineHe": crisp Hebrew headline (REQUIRED if needsHeadlineHe=true or >1 sources; omit if existing single-source headline is already good Hebrew)
   - "summaryHe": concise 1-2 sentence Hebrew summary
   - "tldrBullets": array of exactly 3 short factual Hebrew bullet points summarizing the verified facts.

Return ONLY valid JSON: { "clusters": [ ... ] }
Stories: ${JSON.stringify(targets)}`;

    const res = await callGeminiJson({
      prompt,
      apiKey,
      modelCascade,
      timeoutMs: 25000,
      temperature: 0.15,
      label: "Synthesize",
    });

    if (!res.ok || !Array.isArray(res.data?.clusters)) continue;

    const brokenFields = [];

    for (const cl of res.data.clusters) {
      const story = batch[cl.idx];
      if (!story) continue;

      const cleanHeadline = sanitizeHebrewText(cl.headlineHe || "");
      const cleanSummary = sanitizeHebrewText(cl.summaryHe || "");
      const cleanBullets = Array.isArray(cl.tldrBullets)
        ? cl.tldrBullets
            .map((b) => sanitizeHebrewText(b))
            .filter((b) => /[\u0590-\u05ff]/.test(b))
            .slice(0, 3)
        : [];

      if (cleanHeadline && /[\u0590-\u05ff]/.test(cleanHeadline)) {
        const check = validateHebrewText(cleanHeadline);
        if (check.valid) {
          if (!/[\u0590-\u05ff]/.test(story.headline) || story.articles.length > 1) {
            story.headline = cleanHeadline;
          }
        } else {
          brokenFields.push({ idx: cl.idx, field: "headline", text: cleanHeadline });
        }
      }

      if (cleanSummary && /[\u0590-\u05ff]/.test(cleanSummary)) {
        const check = validateHebrewText(cleanSummary);
        if (check.valid) {
          story.summary = cleanSummary;
        } else {
          brokenFields.push({ idx: cl.idx, field: "summary", text: cleanSummary });
        }
      }

      if (cleanBullets.length > 0) {
        story.tldrBullets = cleanBullets.filter((b) => validateHebrewText(b).valid);
      }
    }

    if (brokenFields.length > 0) {
      const repairRes = await callGeminiJson({
        prompt: `Fix any non-Hebrew characters glued inside Hebrew words in these items (transliterate names cleanly into pure Hebrew). Return JSON: { "fixes": [ { "idx": 0, "field": "headline", "fixed": "..." } ] }\nItems: ${JSON.stringify(brokenFields)}`,
        apiKey,
        modelCascade: [res.model || modelCascade[0]],
        timeoutMs: 12000,
        temperature: 0.1,
        label: "RepairHebrew",
      });
      const fixes = Array.isArray(repairRes.data?.fixes) ? repairRes.data.fixes : [];
      for (const fix of fixes) {
        const st = batch[fix.idx];
        if (!st || !validateHebrewText(fix.fixed).valid) continue;
        if (fix.field === "headline") st.headline = fix.fixed;
        if (fix.field === "summary") st.summary = fix.fixed;
        repairedCount++;
      }
    }
  }

  return { stories, repairedCount };
}
