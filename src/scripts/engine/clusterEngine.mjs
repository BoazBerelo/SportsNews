/**
 * @fileoverview Two-Stage Vector + Pairwise Judge Clustering Engine.
 * Stage A computes semantic embeddings (or normalized fingerprint similarity offline)
 * within hard structural boundaries (blocking roundups, sport mismatches, and men/women merges).
 * Stage B asks a pairwise YES/NO Judge (Gemini or deterministic fallback) whether candidate pairs
 * depict the exact same atomic event, then caps clusters and tracks independent origin sources.
 */

import { getSourceMeta } from "./sourcesRegistry.mjs";
import {
  canonicalizeEntityKeys,
  detectEventPhase,
  extractLiveMinute,
  extractNormalizedContentTokens,
  stripLiveNoiseForMatchKey,
} from "./extractEvent.mjs";
import { callGeminiJson, DEFAULT_GEMINI_MODELS } from "./geminiClient.mjs";

const FINGERPRINT_STOPWORDS = new Set([
  "with", "from", "that", "this", "what", "when", "where", "every", "word", "said",
  "over", "into", "after", "about", "makes", "deals", "puts", "against", "versus",
  "the", "and", "for", "news", "update", "report", "reports",
]);

/**
 * Compute cosine similarity between two numeric vectors.
 * @param {number[]} vecA
 * @param {number[]} vecB
 * @returns {number} Similarity in [-1, 1], or 0 for invalid inputs.
 */
export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Batch compute dense text embeddings via Gemini `gemini-embedding-001`.
 * Fails gracefully by returning null entries so offline/test runs use fingerprint similarity.
 * @param {string[]} texts
 * @param {string} apiKey
 * @param {{ breaker?: object | null }} [options]
 * @returns {Promise<(number[] | null)[]>}
 */
export async function computeEmbeddingsWithGemini(texts, apiKey, { breaker = null } = {}) {
  const results = new Array(texts.length).fill(null);
  if (!apiKey || !Array.isArray(texts) || texts.length === 0) return results;

  const CHUNK_SIZE = 50;
  for (let i = 0; i < texts.length; i += CHUNK_SIZE) {
    if (breaker?.isOpen()) break;
    const chunk = texts.slice(i, i + CHUNK_SIZE);
    const timeoutMs = breaker ? Math.min(12000, Math.max(1000, breaker.remainingMs())) : 12000;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents?key=${apiKey}`,
        {
          method: "POST",
          signal: ctrl.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requests: chunk.map((text) => ({
              model: "models/gemini-embedding-001",
              content: { parts: [{ text: String(text || "").slice(0, 500) }] },
            })),
          }),
        }
      );
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) {
          breaker?.recordFailure({ rateLimited: res.status === 429, overloaded: true });
          break;
        }
        continue;
      }
      const payload = await res.json();
      const embeddings = payload?.embeddings || [];
      for (let j = 0; j < embeddings.length; j++) {
        if (Array.isArray(embeddings[j]?.values)) {
          results[i + j] = embeddings[j].values;
        }
      }
      breaker?.recordSuccess();
    } catch {
      // Fall back to deterministic fingerprint comparison silently
      breaker?.recordFailure({ rateLimited: false, overloaded: true });
      break;
    } finally {
      clearTimeout(timer);
    }
  }
  return results;
}

const FINANCIAL_OFFPITCH_RX =
  /(?:בונוס|כספי|חוזה|שכר|גירעון|מיליון|דולר|\bbonus\b|\bsalary\b|\bcontract\b|\bdeficit\b)/i;

/** Lifecycle ranking so finished match recaps always supersede live tickers and pre-match previews. */
export const EVENT_PHASE_RANK = {
  final_result: 4,
  aftermath: 3,
  general: 2,
  live: 1,
  pre_match: 0,
};

const STRICT_INCIDENT_SUB_EVENTS = new Set([
  "fan_violence_incident",
  "injury_report",
  "off_pitch_drama",
]);

/**
 * Detect ambiguous or quote-only clickbait headlines lacking clear team/player context
 * (e.g., `"הכפישו אותי. להרים טלפון וללכלך זה שפל"`), so clear informative headlines
 * win cluster selection cleanly.
 * @param {string} [headline=""]
 * @returns {boolean}
 */
export function isVagueHeadline(headline = "") {
  const h = String(headline || "").trim();
  if (!h) return true;
  if (h.length < 28 && !/\d/.test(h)) return true;

  // Starts with an opening quote and has no clear colon + explanatory subject outside quotes
  if (/^["'״׳]/.test(h)) {
    const lastQuote = Math.max(h.lastIndexOf('"'), h.lastIndexOf("״"), h.lastIndexOf("'"));
    const trailing = lastQuote >= 0 ? h.slice(lastQuote + 1).replace(/^[\s:|—-]+/, "").trim() : "";
    if (trailing.length < 12) {
      return true;
    }
  }
  return false;
}

/**
 * Hard structural gate enforced before any vector comparison or AI judging.
 * WHY: Guarantees that nightly roundups, cross-sport collisions, Men vs Women teams,
 * separate off-pitch incidents (violence/injury/drama/contract) vs match coverage,
 * disjoint extracted clubs/players, or articles > 36h apart can NEVER merge.
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function canArticlesPotentiallyMerge(a, b) {
  if (!a || !b) return false;
  if (a.articleKind === "roundup_multi_event" || b.articleKind === "roundup_multi_event") {
    return false;
  }
  if ((a.sport || "football") !== (b.sport || "football")) return false;
  if ((a.gender || "men") !== (b.gender || "men")) return false;

  // WHY: Isolate off-pitch violence, player injuries, and personal controversies into dedicated
  // stories; isolate contract/transfer pieces against actual match/result coverage, while letting
  // non-match `general_news` vs LLM-guessed `transfer_contract` defer to Stage B Pairwise Judge.
  const subA = a.subEventType || "general_news";
  const subB = b.subEventType || "general_news";
  if ((STRICT_INCIDENT_SUB_EVENTS.has(subA) || STRICT_INCIDENT_SUB_EVENTS.has(subB)) && subA !== subB) {
    return false;
  }
  const phaseA = a.eventPhase || "general";
  const phaseB = b.eventPhase || "general";
  if ((subA === "transfer_contract" || subB === "transfer_contract") && subA !== subB) {
    if (
      subA === "match_coverage" ||
      subB === "match_coverage" ||
      phaseA === "live" ||
      phaseB === "live" ||
      phaseA === "final_result" ||
      phaseB === "final_result"
    ) {
      return false;
    }
  }

  // WHY: Prevent off-pitch financial/bonus/contract articles from merging into
  // on-pitch game recaps even when both reference the same club/player/competition.
  if (FINANCIAL_OFFPITCH_RX.test(a.headline || "") !== FINANCIAL_OFFPITCH_RX.test(b.headline || "")) {
    return false;
  }

  // WHY: When both articles have extracted clubs or people, zero overlap proves they cover
  // distinct teams/actors (blocks same-night NBA Cup cross-game collisions like Lakers vs Blazers),
  // unless normalized headlines exhibit strong lexical overlap across drifted entity slugs.
  const entA = new Set(canonicalizeEntityKeys(a.entityKeys || [], getPersonIds(a)));
  const entB = new Set(canonicalizeEntityKeys(b.entityKeys || [], getPersonIds(b)));
  const peopleA = new Set(getPersonIds(a));
  const peopleB = new Set(getPersonIds(b));
  if ((entA.size > 0 || peopleA.size > 0) && (entB.size > 0 || peopleB.size > 0)) {
    if (
      countSetOverlap(entA, entB) === 0 &&
      countSetOverlap(peopleA, peopleB) === 0 &&
      !hasStrongHeadlineOverlap(a, b, { minOverlap: 3, minDice: 0.65, highDiceThreshold: 0.85 })
    ) {
      return false;
    }
  }

  const tsA = a.pubDateTimestamp || 0;
  const tsB = b.pubDateTimestamp || 0;
  if (tsA > 0 && tsB > 0 && Math.abs(tsA - tsB) > 36 * 3600 * 1000) {
    return false;
  }
  return true;
}

function tokenizeFingerprint(fp = "") {
  const tokens = extractNormalizedContentTokens(fp).filter((t) => !FINGERPRINT_STOPWORDS.has(t));
  return new Set(tokens);
}

function countSetOverlap(setA, setB) {
  let count = 0;
  for (const v of setA) {
    if (setB.has(v)) count++;
  }
  return count;
}

function getPersonIds(article) {
  return Array.isArray(article?.people) && article.people.length > 0
    ? article.people
    : Array.isArray(article?.playerIds)
    ? article.playerIds
    : [];
}

/**
 * Check whether two article/story headlines share high normalized content-token overlap
 * without conflicting explicit numbers (e.g. different matchday/game numbers "1" vs "2").
 * WHY: Prevents entity-slug drift from hard-blocking identical headlines and fast-tracks
 * verbatim syndications past Judge shortlist caps, without collapsing distinct numbered items.
 * @param {object} a
 * @param {object} b
 * @param {{ minOverlap?: number, minDice?: number, highDiceMinOverlap?: number, highDiceThreshold?: number }} [opts]
 * @returns {boolean}
 */
export function hasStrongHeadlineOverlap(
  a,
  b,
  { minOverlap = 4, minDice = 0.7, highDiceMinOverlap = 3, highDiceThreshold = 0.92 } = {}
) {
  const numsA = new Set(String(a?.headline || "").match(/\d+/g) || []);
  const numsB = new Set(String(b?.headline || "").match(/\d+/g) || []);
  if (numsA.size > 0 && numsB.size > 0 && countSetOverlap(numsA, numsB) === 0) {
    return false;
  }

  const tokA = new Set(extractNormalizedContentTokens(a?.headline || ""));
  const tokB = new Set(extractNormalizedContentTokens(b?.headline || ""));
  if (tokA.size === 0 || tokB.size === 0) return false;
  const overlap = countSetOverlap(tokA, tokB);
  const dice = (2 * overlap) / (tokA.size + tokB.size);
  return (
    (overlap >= minOverlap && dice >= minDice) ||
    (overlap >= highDiceMinOverlap && dice >= highDiceThreshold)
  );
}

/**
 * Compute pair similarity using dense embeddings when available, or normalized
 * atomic-event fingerprint + entity/person overlap in offline/fallback mode.
 * @param {object} a
 * @param {object} b
 * @returns {{ score: number, mode: "embedding"|"fingerprint" }}
 */
export function computePairSimilarity(a, b) {
  if (Array.isArray(a.embedding) && Array.isArray(b.embedding)) {
    return { score: cosineSimilarity(a.embedding, b.embedding), mode: "embedding" };
  }

  const tokensA = tokenizeFingerprint(a.eventFingerprintEn || a.headline || "");
  const tokensB = tokenizeFingerprint(b.eventFingerprintEn || b.headline || "");
  const overlap = countSetOverlap(tokensA, tokensB);
  const dice =
    tokensA.size + tokensB.size > 0 ? (2 * overlap) / (tokensA.size + tokensB.size) : 0;

  const peopleA = new Set(getPersonIds(a));
  const peopleB = new Set(getPersonIds(b));
  const sharedPeople = countSetOverlap(peopleA, peopleB);

  const entA = new Set(a.entityKeys || []);
  const entB = new Set(b.entityKeys || []);
  const sharedEntities = countSetOverlap(entA, entB);

  let boost = 0;
  if (sharedPeople >= 1) boost += 0.25;
  if (sharedEntities >= 2) boost += 0.25;
  else if (sharedEntities >= 1 && overlap >= 2) boost += 0.12;

  return { score: Math.min(1, dice + boost), mode: "fingerprint" };
}

/** Maximum client/engine retention age for in-progress live tickers (2.5 hours). */
export const MAX_LIVE_TICKER_AGE_MS = 2.5 * 3600 * 1000;

/**
 * Determine whether two live tickers/stories describe the exact same ongoing match
 * even when evolving minutes (`דקה 59` vs `דקה 60`) or changing live scorelines (`4:1` vs `3:1`)
 * alter the literal headline text.
 * WHY: Prevents duplicate cards for the same live match across different minutes/sources.
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function isSameLiveMatch(a, b) {
  if (!a || !b) return false;
  const phaseA = a.eventPhase || detectEventPhase(a);
  const phaseB = b.eventPhase || detectEventPhase(b);
  if (phaseA !== "live" || phaseB !== "live") return false;
  if ((a.sport || "football") !== (b.sport || "football")) return false;
  if ((a.gender || "men") !== (b.gender || "men")) return false;

  const tsA = a.pubDateTimestamp || 0;
  const tsB = b.pubDateTimestamp || 0;
  if (tsA > 0 && tsB > 0 && Math.abs(tsA - tsB) > 4 * 3600 * 1000) {
    return false;
  }

  const entA = new Set(canonicalizeEntityKeys(a.entityKeys || [], getPersonIds(a)));
  const entB = new Set(canonicalizeEntityKeys(b.entityKeys || [], getPersonIds(b)));
  if (countSetOverlap(entA, entB) >= 2) {
    return true;
  }

  const tokA = new Set(extractNormalizedContentTokens(stripLiveNoiseForMatchKey(a.headline || "")));
  const tokB = new Set(extractNormalizedContentTokens(stripLiveNoiseForMatchKey(b.headline || "")));
  if (tokA.size < 2 || tokB.size < 2) return false;
  const ov = countSetOverlap(tokA, tokB);
  const dice = (2 * ov) / (tokA.size + tokB.size);
  return ov >= 2 && dice >= 0.5;
}

const isVerbatimHeadlinePair = (a, b) =>
  hasStrongHeadlineOverlap(a, b, {
    minOverlap: 4,
    minDice: 0.85,
    highDiceMinOverlap: 3,
    highDiceThreshold: 0.92,
  });

/**
 * Find candidate pairs within structural constraints exceeding similarity threshold.
 * @param {object[]} articles
 * @param {number} [threshold=0.74] - Cosine threshold for real embeddings (auto-scaled for fingerprint mode).
 * @returns {{ i: number, j: number, similarity: number }[]}
 */
export function findCandidatePairs(articles, threshold = 0.74) {
  const candidates = [];
  for (let i = 0; i < articles.length; i++) {
    for (let j = i + 1; j < articles.length; j++) {
      if (!canArticlesPotentiallyMerge(articles[i], articles[j])) continue;
      if (isSameLiveMatch(articles[i], articles[j]) || isVerbatimHeadlinePair(articles[i], articles[j])) {
        candidates.push({ i, j, similarity: 0.99 });
        continue;
      }
      const { score, mode } = computePairSimilarity(articles[i], articles[j]);
      // Scale threshold cleanly when running offline multilingual fingerprint mode without dense embeddings
      const effectiveThreshold = mode === "embedding" ? threshold : Math.min(0.32, threshold * 0.48);
      if (score >= effectiveThreshold) {
        candidates.push({ i, j, similarity: Number(score.toFixed(4)) });
      }
    }
  }
  candidates.sort((x, y) => y.similarity - x.similarity);
  return candidates;
}

/**
 * Strict deterministic atomic-event verifier used both offline in Golden Tests
 * and as the fallback whenever Gemini Judge is unavailable.
 * WHY: Prevents same-night basketball roundups or same-club separate news items
 * from falsely clustering together.
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function judgePairDeterministic(a, b) {
  if (!canArticlesPotentiallyMerge(a, b)) return false;
  if (isSameLiveMatch(a, b) || isVerbatimHeadlinePair(a, b)) return true;

  const entA = new Set(canonicalizeEntityKeys(a.entityKeys || [], getPersonIds(a)));
  const entB = new Set(canonicalizeEntityKeys(b.entityKeys || [], getPersonIds(b)));
  const sharedEntities = countSetOverlap(entA, entB);

  const peopleA = new Set(getPersonIds(a));
  const peopleB = new Set(getPersonIds(b));
  const sharedPeople = countSetOverlap(peopleA, peopleB);

  // Disjoint club entities with zero shared people are almost always different stories
  // (e.g., Maccabi Haifa club training vs Israel NT coach candidate, or Avdija Blazers vs Wemby Spurs)
  if (entA.size > 0 && entB.size > 0 && sharedEntities === 0 && sharedPeople === 0) {
    return false;
  }

  // Block two distinct events on the same team that name different players (e.g. Savio injury vs Williams-Barnett debut)
  if (peopleA.size > 0 && peopleB.size > 0 && sharedPeople === 0) {
    const fpA = tokenizeFingerprint(a.eventFingerprintEn);
    const fpB = tokenizeFingerprint(b.eventFingerprintEn);
    const hasSharedMatchAction =
      (fpA.has("buzzer_beater") && fpB.has("buzzer_beater")) || sharedEntities >= 2;
    if (!hasSharedMatchAction) {
      return false;
    }
  }

  if (sharedPeople >= 1 && (sharedEntities >= 1 || a.category === b.category)) {
    return true;
  }
  if (sharedEntities >= 2) {
    return true;
  }

  const fpA = tokenizeFingerprint(a.eventFingerprintEn);
  const fpB = tokenizeFingerprint(b.eventFingerprintEn);
  const overlap = countSetOverlap(fpA, fpB);
  const dice = fpA.size + fpB.size > 0 ? (2 * overlap) / (fpA.size + fpB.size) : 0;

  if (sharedEntities >= 1 && overlap >= 2) return true;
  if (entA.size === 0 && entB.size === 0) {
    // WHY: Unextracted multilingual offline mode relies cleanly on shared morphologically normalized tokens
    return overlap >= 3 || (overlap >= 2 && dice >= 0.34);
  }
  return overlap >= 3 && dice >= 0.45;
}

/**
 * Map raw Gemini pairwise Judge verdicts onto candidate pairs strictly by immutable
 * `"${idA}::${idB}"` pair keys, re-enforcing `canArticlesPotentiallyMerge`.
 * WHY: Prevents JSON ordering or `pairId` off-by-one hallucinations from merging unrelated pairs.
 * @param {object[]} verdicts
 * @param {{ i: number, j: number, similarity: number }[]} slice
 * @param {object[]} articles
 * @returns {{ i: number, j: number, similarity: number }[]}
 */
export function mapJudgeVerdicts(verdicts, slice, articles) {
  if (!Array.isArray(slice) || slice.length === 0) return [];
  const verdictByKey = new Map();
  if (Array.isArray(verdicts)) {
    for (const v of verdicts) {
      const key = typeof v?.pairKey === "string" ? v.pairKey.trim() : "";
      if (key) verdictByKey.set(key, Boolean(v.sameEvent));
    }
  }

  const accepted = [];
  for (const pair of slice) {
    const a = articles[pair.i];
    const b = articles[pair.j];
    const pairKey = `${a?.id || ""}::${b?.id || ""}`;
    const aiYes = verdictByKey.has(pairKey)
      ? verdictByKey.get(pairKey)
      : judgePairDeterministic(a, b);
    if (aiYes && canArticlesPotentiallyMerge(a, b)) {
      accepted.push(pair);
    }
  }
  return accepted;
}

/**
 * Ask Gemini a strict YES/NO question on shortlisted candidate pairs only.
 * Keys pairs by immutable `${idA}::${idB}` `pairKey` and enforces deterministic structural
 * gates (`canArticlesPotentiallyMerge`) on top of Gemini verdicts.
 * @param {{ i: number, j: number, similarity: number }[]} pairs
 * @param {object[]} articles
 * @param {string} apiKey
 * @param {string[]} [modelCascade=DEFAULT_GEMINI_MODELS]
 * @param {{ breaker?: object | null }} [options]
 * @returns {Promise<{ i: number, j: number }[]>}
 */
export async function judgeCandidatePairsWithGemini(
  pairs,
  articles,
  apiKey,
  modelCascade = DEFAULT_GEMINI_MODELS,
  { breaker = null } = {}
) {
  if (!Array.isArray(pairs) || pairs.length === 0) return [];

  // Auto-accept deterministic same-match live tickers and verbatim headline syndications BEFORE
  // capping the AI Judge shortlist so duplicates never slip past cap limits or Judge flakiness.
  const acceptedAll = [];
  const remaining = [];
  for (const p of pairs) {
    const a = articles[p.i];
    const b = articles[p.j];
    if (!canArticlesPotentiallyMerge(a, b)) continue;
    if (isSameLiveMatch(a, b) || isVerbatimHeadlinePair(a, b)) {
      acceptedAll.push(p);
    } else {
      remaining.push(p);
    }
  }
  const shortlisted = remaining.slice(0, 120);

  if (!apiKey || shortlisted.length === 0) {
    return [
      ...acceptedAll,
      ...shortlisted.filter((p) => judgePairDeterministic(articles[p.i], articles[p.j])),
    ];
  }

  const CHUNK_SIZE = 20;
  let quotaExhausted = false;
  let consecutiveOverloads = 0;

  for (let start = 0; start < shortlisted.length; start += CHUNK_SIZE) {
    const slice = shortlisted.slice(start, start + CHUNK_SIZE);
    if (quotaExhausted || breaker?.isOpen()) {
      acceptedAll.push(
        ...slice.filter((p) => judgePairDeterministic(articles[p.i], articles[p.j]))
      );
      continue;
    }
    if (start > 0) {
      // WHY: 1.2s pacing between 20-pair Judge chunks avoids RPM bursts on free/tier-1 quotas.
      await new Promise((r) => setTimeout(r, 1200));
      if (breaker?.isOpen()) {
        acceptedAll.push(
          ...slice.filter((p) => judgePairDeterministic(articles[p.i], articles[p.j]))
        );
        continue;
      }
    }

    const promptPairs = slice.map((p) => ({
      pairKey: `${articles[p.i].id}::${articles[p.j].id}`,
      a: {
        cat: articles[p.i].category,
        kind: articles[p.i].articleKind,
        phase: articles[p.i].eventPhase,
        sub: articles[p.i].subEventType,
        ent: articles[p.i].entityKeys || [],
        people: getPersonIds(articles[p.i]),
        head: articles[p.i].headline,
        fp: articles[p.i].eventFingerprintEn,
      },
      b: {
        cat: articles[p.j].category,
        kind: articles[p.j].articleKind,
        phase: articles[p.j].eventPhase,
        sub: articles[p.j].subEventType,
        ent: articles[p.j].entityKeys || [],
        people: getPersonIds(articles[p.j]),
        head: articles[p.j].headline,
        fp: articles[p.j].eventFingerprintEn,
      },
    }));

    const prompt = `Strict Same-Event Judge for a sports aggregator.
Copy "pairKey" VERBATIM from each input pair (never renumber, truncate, or invent keys).
For each candidate pair decide "sameEvent": true when both articles cover the EXACT SAME real-world event or direct reactions/angles of that same event:
- Same single match (including different recaps, tactical analysis, OR live tickers of the same match at different minutes/scores such as minute 59 4:1 vs minute 60 3:1)
- Same player injury report or medical diagnosis across outlets
- Same off-pitch fan clash or travel incident (e.g. airport clashes around the same tie, or bus rock-throwing incident across outlets)
- Same player bonus/contract milestone or same personal/coach controversy
- Multiple previews of the same coach's debut at the same club (ONLY if the match has not finished yet).

Answer false when:
- They cover two different matches on the same night (e.g., Avdija's Blazers vs Wembanyama's Spurs, or Deni Wolf's Nets vs Avdija's Blazers)
- A player's game performance recap vs a separate financial bonus announcement story (unless both are primarily about the bonus)
- One article is match coverage/scoreline and the other is a separate fan violence incident, injury report, or personal/coach off-pitch controversy
- One covers a coach's NEW club (e.g., Maccabi Haifa) and the other covers a national team (Israel NT)
- A match result/post-match coach reaction vs a separate player transfer/sale negotiation between the same two clubs, or a player injury news item vs a coach's pre-match debut preview
- They cover two distinct unrelated stories about the same club (e.g., player injury vs youth debut).

Return ONLY JSON: { "verdicts": [ { "pairKey": "<exact pairKey>", "sameEvent": true } ] }
Pairs: ${JSON.stringify(promptPairs)}`;

    const res = await callGeminiJson({
      prompt,
      apiKey,
      modelCascade,
      timeoutMs: 15000,
      temperature: 0.05,
      label: "Judge",
      breaker,
    });

    if (res.ok) {
      consecutiveOverloads = 0;
    } else if (!breaker && res.overloaded) {
      consecutiveOverloads += 1;
    }

    if (res.rateLimited || res.circuitOpen || (!breaker && consecutiveOverloads >= 2)) {
      // WHY: Circuit-break remaining Judge chunks on HTTP 429 or consecutive 503/timeout overloads
      // and finish deterministically without hammering the API or hitting the 220s watchdog.
      quotaExhausted = true;
    }

    if (res.ok && Array.isArray(res.data?.verdicts)) {
      acceptedAll.push(...mapJudgeVerdicts(res.data.verdicts, slice, articles));
    } else {
      acceptedAll.push(
        ...slice.filter((p) => judgePairDeterministic(articles[p.i], articles[p.j]))
      );
    }
  }

  return acceptedAll;
}

/**
 * Resolve canonical editorial origin of an article so wire syndication
 * (e.g., Ynet publishing `author: "מערכת ONE"` alongside `ONE`) does not inflate consensus.
 * WHY: Prevents syndicated identical agency articles from being counted as 2 independent sources.
 * @param {object} article
 * @returns {string}
 */
export function getCanonicalEditorialOrigin(article) {
  if (!article) return "unknown";
  if (article.sourceId !== "one" && /מערכת\s+ONE/i.test(String(article.author || ""))) {
    return "one";
  }
  return article.sourceId || "unknown";
}

/**
 * Cap cluster size cleanly (max 8 sources, strictly 1 article per publisher to prevent duplicate
 * same-outlet pills in one card), prune obsolete live/pre-match articles once a final result exists (A1),
 * prioritize clear final-result Hebrew headlines over vague clickbait or stale previews,
 * and record the earliest independent source (`originSourceName`).
 * @param {object[]} clusterArticles
 * @param {{ maxTotal?: number, maxPerSource?: number }} [opts]
 * @returns {{ articles: object[], originSourceName: string, independentSourceCount: number }}
 */
export function applyClusterCapsAndOrigin(
  clusterArticles,
  { maxTotal = 8, maxPerSource = 1 } = {}
) {
  const byEarliest = [...clusterArticles].sort(
    (a, b) => (a.pubDateTimestamp || Date.now()) - (b.pubDateTimestamp || Date.now())
  );
  const originSourceName = byEarliest[0]?.sourceName || "Unknown";

  const hasFinal = clusterArticles.some((a) => a.eventPhase === "final_result");
  const hasPostMatch = hasFinal || clusterArticles.some((a) => a.eventPhase === "aftermath");

  // WHY: Once post-match/final coverage arrives, mid-game live tickers and pre-match previews
  // are strictly obsolete noise and must never resurface under or above the result card.
  const activeArticles = clusterArticles.filter((a) => {
    const phase = a.eventPhase || "general";
    if (hasPostMatch && phase === "live") return false;
    if (hasFinal && phase === "pre_match") return false;
    return true;
  });
  const pool = activeArticles.length > 0 ? activeArticles : clusterArticles;

  const prioritized = [...pool].sort((a, b) => {
    const phaseA = a.eventPhase || "general";
    const phaseB = b.eventPhase || "general";
    const rankA = EVENT_PHASE_RANK[phaseA] ?? EVENT_PHASE_RANK.general;
    const rankB = EVENT_PHASE_RANK[phaseB] ?? EVENT_PHASE_RANK.general;
    if (rankB !== rankA) return rankB - rankA;

    if (phaseA === "live" && phaseB === "live") {
      const minDiff = extractLiveMinute(b.headline) - extractLiveMinute(a.headline);
      if (minDiff !== 0) return minDiff;
    }

    const vagueA = isVagueHeadline(a.headline);
    const vagueB = isVagueHeadline(b.headline);
    if (vagueA !== vagueB) return vagueA ? 1 : -1;

    if (a.sourceLang === "he" && b.sourceLang !== "he") return -1;
    if (b.sourceLang === "he" && a.sourceLang !== "he") return 1;

    const metaA = getSourceMeta(a.sourceId);
    const metaB = getSourceMeta(b.sourceId);
    if (metaA.tier === "tier1" && metaB.tier !== "tier1") return -1;
    if (metaB.tier === "tier1" && metaA.tier !== "tier1") return 1;

    return (b.pubDateTimestamp || 0) - (a.pubDateTimestamp || 0);
  });

  const seenUrls = new Set();
  const out = [];
  for (const art of prioritized) {
    if (out.length >= maxTotal) break;
    const key = `${art.sourceId}:${art.originalUrl || art.headline?.slice(0, 40)}`;
    if (seenUrls.has(key)) continue;
    const perSource = out.filter((x) => x.sourceId === art.sourceId).length;
    if (perSource >= maxPerSource) continue;
    seenUrls.add(key);
    out.push(art);
  }

  const independentSourceCount = new Set(out.map(getCanonicalEditorialOrigin)).size;
  return { articles: out, originSourceName, independentSourceCount };
}

/**
 * Remove standalone obsolete live tickers (>2.5h old), deduplicate surviving same-match live
 * cards (keeping the highest-minute/newest card), and drop standalone pre-match/live clusters
 * whose teams already have a newer `final_result` cluster in the curated feed.
 * @param {object[]} stories
 * @param {number} [now=Date.now()]
 * @returns {object[]}
 */
export function suppressSupersededPreMatchClusters(stories, now = Date.now()) {
  if (!Array.isArray(stories) || stories.length === 0) return [];

  const finalClusters = stories.filter(
    (s) => s.eventPhase === "final_result" && Array.isArray(s.entityKeys) && s.entityKeys.length >= 2
  );

  const nonExpired = stories.filter((st) => {
    const phase = st.eventPhase || detectEventPhase(st);
    if (phase === "live" && now - (st.pubDateTimestamp || 0) > MAX_LIVE_TICKER_AGE_MS) {
      return false;
    }

    if ((phase === "pre_match" || phase === "live") && Array.isArray(st.entityKeys) && st.entityKeys.length >= 2) {
      const stEnts = new Set(st.entityKeys);
      const superseded = finalClusters.some((fin) => {
        if (fin.id === st.id) return false;
        let overlap = 0;
        for (const k of fin.entityKeys) {
          if (stEnts.has(k)) overlap++;
        }
        return (
          overlap >= 2 &&
          (fin.pubDateTimestamp || 0) >= (st.pubDateTimestamp || 0) - 2 * 3600 * 1000
        );
      });
      if (superseded) return false;
    }

    return true;
  });

  // Deduplicate surviving live stories covering the same ongoing match (keep highest minute / newest)
  const outranksLive = (a, b, idxA, idxB) => {
    const minA = extractLiveMinute(a.headline);
    const minB = extractLiveMinute(b.headline);
    if (minA !== minB) return minA > minB;
    const tsA = a.pubDateTimestamp || 0;
    const tsB = b.pubDateTimestamp || 0;
    if (tsA !== tsB) return tsA > tsB;
    const indepA = a.independentSourceCount || a.articles?.length || 1;
    const indepB = b.independentSourceCount || b.articles?.length || 1;
    if (indepA !== indepB) return indepA > indepB;
    return idxA < idxB;
  };

  return nonExpired.filter((st, idx) => {
    const phase = st.eventPhase || detectEventPhase(st);
    if (phase !== "live") return true;
    return !nonExpired.some((other, otherIdx) => {
      if (otherIdx === idx) return false;
      const otherPhase = other.eventPhase || detectEventPhase(other);
      if (otherPhase !== "live") return false;
      return isSameLiveMatch(st, other) && outranksLive(other, st, otherIdx, idx);
    });
  });
}

/**
 * Cost control: only re-run Gemini TL;DR synthesis on cluster growth milestones
 * (`1 -> 2 -> 4 -> 8` sources) or when story status changes.
 * @param {number} prevSourceCount
 * @param {number} nextSourceCount
 * @param {boolean} [statusChanged=false]
 * @returns {boolean}
 */
export function shouldRefreshSynthesis(prevSourceCount, nextSourceCount, statusChanged = false) {
  if (statusChanged) return true;
  if (prevSourceCount <= 0 && nextSourceCount >= 1) return true;
  const milestones = [2, 4, 8];
  return milestones.some((m) => prevSourceCount < m && nextSourceCount >= m);
}

/**
 * Group articles via Union-Find over verified pairs while re-checking anchor compatibility
 * to guarantee zero transitive snowball merges.
 * @param {object[]} articles
 * @param {{ i: number, j: number }[]} verifiedPairs
 * @returns {object[][]}
 */
export function clusterExtractedArticles(articles, verifiedPairs) {
  const parent = articles.map((_, idx) => idx);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };

  for (const { i, j } of verifiedPairs) {
    const rootA = find(i);
    const rootB = find(j);
    if (rootA === rootB) continue;

    // Anti-snowball guard: every member in group B must stay structurally compatible with group A
    const groupA = articles.filter((_, k) => find(k) === rootA);
    const groupB = articles.filter((_, k) => find(k) === rootB);
    const compatible = groupA.every((artA) =>
      groupB.every((artB) => canArticlesPotentiallyMerge(artA, artB))
    );
    if (compatible) {
      parent[rootB] = rootA;
    }
  }

  const groups = new Map();
  for (let i = 0; i < articles.length; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(articles[i]);
  }
  return [...groups.values()];
}
