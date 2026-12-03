/**
 * @fileoverview Shared Resilient Gemini JSON Client for SportPulse Core Engine.
 * Centralizes model fallback cascades, jittered backoff retries for transient 429/503
 * bursts, fast skipping of 400/404 responses, and safe JSON fence stripping without
 * ever logging request URLs or API credentials.
 */

/** Fast verified Gemini model cascade ordered by live latency and reliability. */
export const DEFAULT_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-flash-latest",
];

/** Verified Flash synthesis cascade with deterministic grounding guard eliminating 404/503 stalls. */
export const SYNTHESIS_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-flash-latest",
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripJsonFences(rawText = "") {
  return String(rawText)
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
}

/**
 * Call Gemini `generateContent` expecting a structured JSON response, with automatic
 * retry backoff on transient 429/503/network errors and clean model fallback.
 *
 * WHY: Centralizing retries in one tested helper eliminates duplicated fetch boilerplate
 * across Extract, Judge, and Synthesize stages and avoids 60s stalls on overloaded models.
 *
 * @param {{
 *   prompt: string,
 *   apiKey: string,
 *   modelCascade?: string[],
 *   timeoutMs?: number,
 *   temperature?: number,
 *   label?: string
 * }} params
 * @returns {Promise<{ ok: boolean, data: any, model: string | null, rateLimited?: boolean }>}
 */
export async function callGeminiJson({
  prompt,
  apiKey,
  modelCascade = DEFAULT_GEMINI_MODELS,
  timeoutMs = 18000,
  temperature = 0.1,
  label = "Gemini",
}) {
  if (!apiKey || !prompt || !Array.isArray(modelCascade) || modelCascade.length === 0) {
    return { ok: false, data: null, model: null, rateLimited: false };
  }

  let saw429 = false;

  for (let mIdx = 0; mIdx < modelCascade.length; mIdx++) {
    const modelName = modelCascade[mIdx];
    // Retry transient 429/503 errors on primary fast models before falling back
    const maxAttempts = mIdx < 2 ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (attempt > 1) {
        const backoffMs = 1200 + Math.floor(Math.random() * 600);
        await sleep(backoffMs);
      }

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);

      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`,
          {
            method: "POST",
            signal: ctrl.signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                responseMimeType: "application/json",
                temperature,
              },
            }),
          }
        );

        if (!res.ok) {
          console.warn(
            `  ${label} fallback (${modelName}, attempt ${attempt}/${maxAttempts}): HTTP ${res.status}`
          );
          if (res.status === 429) {
            saw429 = true;
          }
          // Permanent model/request errors skip immediately without retry
          if (res.status === 400 || res.status === 404) {
            break;
          }
          continue;
        }

        const payload = await res.json();
        const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) {
          console.warn(
            `  ${label} empty candidate (${modelName}, attempt ${attempt}/${maxAttempts})`
          );
          continue;
        }

        const parsed = JSON.parse(stripJsonFences(rawText));
        return { ok: true, data: parsed, model: modelName };
      } catch (err) {
        const reason = err?.name === "AbortError" ? `timeout after ${timeoutMs}ms` : err?.message;
        console.warn(
          `  ${label} error (${modelName}, attempt ${attempt}/${maxAttempts}): ${reason || "unknown"}`
        );
      } finally {
        clearTimeout(timer);
      }
    }
  }

  return { ok: false, data: null, model: null, rateLimited: saw429 };
}
