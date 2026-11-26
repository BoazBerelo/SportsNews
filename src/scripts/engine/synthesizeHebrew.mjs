/**
 * @fileoverview Grounded Hebrew Synthesis & Self-Healing Script Validator.
 * Produces Hebrew headlines, concise summaries, 3 factual TL;DR bullets, and per-source angles
 * strictly grounded in the provided cluster articles, then verifies Hebrew purity with `validateHebrewText`.
 */

import { SPORTS_GLOSSARY_HE } from "./sourcesRegistry.mjs";
import { sanitizeHebrewText, validateHebrewText } from "./validators.mjs";

/**
 * Synthesize Hebrew headlines, summaries, and grounded 3-bullet TL;DRs for curated clusters.
 * Runs a targeted self-repair pass if `validateHebrewText` flags CJK or mixed-script corruption.
 * @param {object[]} stories
 * @param {string} apiKey
 * @param {string[]} modelCascade
 * @returns {Promise<{ stories: object[], repairedCount: number }>}
 */
export async function synthesizeClustersWithGemini(stories, apiKey, modelCascade) {
  if (!apiKey || !Array.isArray(stories) || stories.length === 0) {
    return { stories, repairedCount: 0 };
  }

  let repairedCount = 0;
  // WHY: Chunking into 15-story batches prevents single large payloads from triggering timeouts
  // or 503 drops across the cascade, ensuring English stories get cleanly translated into Hebrew.
  const BATCH_SIZE = 15;

  for (let start = 0; start < stories.length; start += BATCH_SIZE) {
    if (start > 0) {
      await new Promise((r) => setTimeout(r, 800));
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
   - "headlineHe": crisp Hebrew headline (only required if needsHeadlineHe=true or >1 sources; omit if existing headline is already good Hebrew single source)
   - "summaryHe": concise 1-2 sentence Hebrew summary
   - "tldrBullets": array of exactly 3 short factual Hebrew bullet points summarizing the verified facts.

Return ONLY valid JSON: { "clusters": [ ... ] }
Stories: ${JSON.stringify(targets)}`;

    for (const modelName of modelCascade) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 35000);
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`,
          {
            method: "POST",
            signal: ctrl.signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: "application/json", temperature: 0.15 },
            }),
          }
        );
        if (!res.ok) {
          console.warn(`  Synthesize batch fallback (${modelName}): HTTP ${res.status}`);
          continue;
        }

        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) continue;

        const parsed = JSON.parse(
          rawText.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim()
        );
        if (!Array.isArray(parsed?.clusters)) continue;

        const brokenFields = [];

        for (const cl of parsed.clusters) {
          const story = batch[cl.idx];
          if (!story) continue;

          const cleanHeadline = sanitizeHebrewText(cl.headlineHe || "");
          const cleanSummary = sanitizeHebrewText(cl.summaryHe || "");
          const cleanBullets = Array.isArray(cl.tldrBullets)
            ? cl.tldrBullets.map((b) => sanitizeHebrewText(b)).filter((b) => /[\u0590-\u05ff]/.test(b)).slice(0, 3)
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

        // Repair any mixed-script tokens (e.g. "אספיליקueta" -> "אספיליקואטה") automatically
        if (brokenFields.length > 0) {
          const repaired = await repairBrokenHebrewTokens(brokenFields, apiKey, modelName);
          for (const fix of repaired) {
            const st = batch[fix.idx];
            if (!st || !validateHebrewText(fix.fixed).valid) continue;
            if (fix.field === "headline") st.headline = fix.fixed;
            if (fix.field === "summary") st.summary = fix.fixed;
            repairedCount++;
          }
        }

        break;
      } catch {
        // Cascade to next model
      } finally {
        clearTimeout(timer);
      }
    }
  }

  return { stories, repairedCount };
}

async function repairBrokenHebrewTokens(brokenItems, apiKey, modelName) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`,
      {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Fix any non-Hebrew characters glued inside Hebrew words in these items (transliterate names cleanly into pure Hebrew). Return JSON: { "fixes": [ { "idx": 0, "field": "headline", "fixed": "..." } ] }\nItems: ${JSON.stringify(brokenItems)}`,
                },
              ],
            },
          ],
          generationConfig: { responseMimeType: "application/json", temperature: 0.1 },
        }),
      }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const parsed = JSON.parse(raw.replace(/^```json\s*/i, "").replace(/```$/i, "").trim());
    return Array.isArray(parsed?.fixes) ? parsed.fixes : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
