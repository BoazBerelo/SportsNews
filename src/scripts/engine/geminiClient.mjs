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
 * Create a run-wide Gemini circuit breaker + wall-clock time budget guard.
 *
 * WHY: On `:00` global cron peaks, Gemini can return consecutive HTTP 503s or 22s+ timeouts
 * across all fallback models. Without a shared run-wide breaker and AI time budget, Stage A/B/Synthesis
 * burn past the 220s pipeline watchdog (`exit code 1`) instead of cleanly finishing with
 * `pending_ai` queuing + deterministic Hebrew/cluster fallbacks.
 *
 * @param {{
 *   budgetMs?: number,
 *   maxConsecutiveOverloads?: number,
 *   minRemainingMs?: number,
 *   nowFn?: () => number
 * }} [options]
 * @returns {{
 *   remainingMs: () => number,
 *   isOpen: () => boolean,
 *   getState: () => { open: boolean, reason: string | null, consecutiveOverloads: number, remainingMs: number },
 *   recordSuccess: () => void,
 *   recordFailure: (info?: { rateLimited?: boolean, overloaded?: boolean }) => void,
 *   trip: (reason?: string) => void
 * }}
 */
export function createGeminiCircuitBreaker({
  budgetMs = 135000,
  maxConsecutiveOverloads = 2,
  minRemainingMs = 3500,
  nowFn = () => Date.now(),
} = {}) {
  const deadlineMs = nowFn() + budgetMs;
  let open = false;
  let reason = null;
  let consecutiveOverloads = 0;

  function remainingMs() {
    return Math.max(0, deadlineMs - nowFn());
  }

  function trip(tripReason = "manual") {
    if (open) return;
    open = true;
    reason = tripReason;
    console.warn(
      `⚠️ Gemini circuit breaker opened (${tripReason}, remaining=${remainingMs()}ms) — switching remaining AI stages to deterministic/pending_ai fallback.`
    );
  }

  function isOpen() {
    if (open) return true;
    if (remainingMs() < minRemainingMs) {
      trip("budget_exceeded");
      return true;
    }
    return false;
  }

  function getState() {
    return {
      open,
      reason,
      consecutiveOverloads,
      remainingMs: remainingMs(),
    };
  }

  function recordSuccess() {
    consecutiveOverloads = 0;
  }

  function recordFailure({ rateLimited = false, overloaded = false } = {}) {
    if (rateLimited) {
      trip("rate_limited");
      return;
    }
    if (overloaded) {
      consecutiveOverloads += 1;
      if (consecutiveOverloads >= maxConsecutiveOverloads) {
        trip("consecutive_overload");
      }
    }
  }

  return {
    remainingMs,
    isOpen,
    getState,
    recordSuccess,
    recordFailure,
    trip,
  };
}

/**
 * Call Gemini `generateContent` expecting a structured JSON response, with automatic
 * retry backoff on transient 429/503/network errors, timeout fast-advance, and optional
 * run-wide circuit breaker integration.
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
 *   label?: string,
 *   breaker?: ReturnType<typeof createGeminiCircuitBreaker> | null
 * }} params
 * @returns {Promise<{
 *   ok: boolean,
 *   data: any,
 *   model: string | null,
 *   rateLimited?: boolean,
 *   overloaded?: boolean,
 *   circuitOpen?: boolean
 * }>}
 */
export async function callGeminiJson({
  prompt,
  apiKey,
  modelCascade = DEFAULT_GEMINI_MODELS,
  timeoutMs = 18000,
  temperature = 0.1,
  label = "Gemini",
  breaker = null,
}) {
  if (!apiKey || !prompt || !Array.isArray(modelCascade) || modelCascade.length === 0) {
    return {
      ok: false,
      data: null,
      model: null,
      rateLimited: false,
      overloaded: false,
      circuitOpen: Boolean(breaker?.isOpen()),
    };
  }

  if (breaker?.isOpen()) {
    return {
      ok: false,
      data: null,
      model: null,
      rateLimited: breaker.getState().reason === "rate_limited",
      overloaded: true,
      circuitOpen: true,
    };
  }

  let saw429 = false;
  let sawOverload = false;

  outer: for (let mIdx = 0; mIdx < modelCascade.length; mIdx++) {
    const modelName = modelCascade[mIdx];
    // Retry transient 429/503 errors on primary fast models before falling back
    const maxAttempts = mIdx < 2 ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (breaker?.isOpen()) {
        break outer;
      }

      if (attempt > 1) {
        const backoffMs = 1200 + Math.floor(Math.random() * 600);
        await sleep(backoffMs);
        if (breaker?.isOpen()) {
          break outer;
        }
      }

      const effectiveTimeoutMs = breaker
        ? Math.min(timeoutMs, Math.max(1000, breaker.remainingMs()))
        : timeoutMs;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), effectiveTimeoutMs);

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
            sawOverload = true;
          } else if (res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) {
            sawOverload = true;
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
        breaker?.recordSuccess();
        return {
          ok: true,
          data: parsed,
          model: modelName,
          rateLimited: false,
          overloaded: false,
          circuitOpen: false,
        };
      } catch (err) {
        const isTimeout = err?.name === "AbortError";
        const reason = isTimeout ? `timeout after ${effectiveTimeoutMs}ms` : err?.message;
        console.warn(
          `  ${label} error (${modelName}, attempt ${attempt}/${maxAttempts}): ${reason || "unknown"}`
        );
        if (isTimeout) {
          sawOverload = true;
          // WHY: A hung endpoint that already timed out advances straight to the next fallback model
          // rather than burning a second full timeout on the exact same stalled model.
          break;
        }
        if (!(err instanceof SyntaxError)) {
          sawOverload = true;
        }
      } finally {
        clearTimeout(timer);
      }
    }
  }

  breaker?.recordFailure({ rateLimited: saw429, overloaded: sawOverload });
  return {
    ok: false,
    data: null,
    model: null,
    rateLimited: saw429,
    overloaded: sawOverload,
    circuitOpen: Boolean(breaker?.isOpen()),
  };
}
