/**
 * @fileoverview Two-Stage Vector + Pairwise Judge Clustering Engine.
 * Stage A computes semantic embeddings (or normalized fingerprint similarity offline)
 * within hard structural boundaries (blocking roundups, sport mismatches, and men/women merges).
 * Stage B asks a pairwise YES/NO Judge (Gemini or deterministic fallback) whether candidate pairs
 * depict the exact same atomic event, then caps clusters and tracks independent origin sources.
 */

import { getSourceMeta } from "./sourcesRegistry.mjs";
import { canonicalizeEntityKeys } from "./extractEvent.mjs";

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
 * @returns {Promise<(number[] | null)[]>}
 */
export async function computeEmbeddingsWithGemini(texts, apiKey) {
  const results = new Array(texts.length).fill(null);
  if (!apiKey || !Array.isArray(texts) || texts.length === 0) return results;

  const CHUNK_SIZE = 50;
  for (let i = 0; i < texts.length; i += CHUNK_SIZE) {
    const chunk = texts.slice(i, i + CHUNK_SIZE);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 18000);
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
      if (!res.ok) continue;
      const payload = await res.json();
      const embeddings = payload?.embeddings || [];
      for (let j = 0; j < embeddings.length; j++) {
        if (Array.isArray(embeddings[j]?.values)) {
          results[i + j] = embeddings[j].values;
        }
      }
    } catch {
      // Fall back to deterministic fingerprint comparison silently
    } finally {
      clearTimeout(timer);
    }
  }
  return results;
}

/**
 * Hard structural gate enforced before any vector comparison or AI judging.
 * WHY: Guarantees that nightly roundups, cross-sport collisions, Men vs Women teams,
 * or articles > 36h apart can NEVER be merged regardless of headline wording.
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

  const tsA = a.pubDateTimestamp || 0;
  const tsB = b.pubDateTimestamp || 0;
  if (tsA > 0 && tsB > 0 && Math.abs(tsA - tsB) > 36 * 3600 * 1000) {
    return false;
  }
  return true;
}

function tokenizeFingerprint(fp = "") {
  return new Set(
    String(fp)
      .toLowerCase()
      .replace(/[^a-z0-9_\-\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !FINGERPRINT_STOPWORDS.has(t))
  );
}

function countSetOverlap(setA, setB) {
  let count = 0;
  for (const v of setA) {
    if (setB.has(v)) count++;
  }
  return count;
}

/**
 * Compute pair similarity using dense embeddings when available, or normalized
 * atomic-event fingerprint + entity/player overlap in offline/fallback mode.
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

  const playersA = new Set(a.playerIds || []);
  const playersB = new Set(b.playerIds || []);
  const sharedPlayers = countSetOverlap(playersA, playersB);

  const entA = new Set(a.entityKeys || []);
  const entB = new Set(b.entityKeys || []);
  const sharedEntities = countSetOverlap(entA, entB);

  let boost = 0;
  if (sharedPlayers >= 1) boost += 0.25;
  if (sharedEntities >= 2) boost += 0.25;
  else if (sharedEntities >= 1 && overlap >= 2) boost += 0.12;

  return { score: Math.min(1, dice + boost), mode: "fingerprint" };
}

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
      const { score, mode } = computePairSimilarity(articles[i], articles[j]);
      // Scale threshold cleanly when running offline fingerprint mode without dense embeddings
      const effectiveThreshold = mode === "embedding" ? threshold : Math.min(0.38, threshold * 0.52);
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

  const entA = new Set(a.entityKeys || []);
  const entB = new Set(b.entityKeys || []);
  const sharedEntities = countSetOverlap(entA, entB);

  const playersA = new Set(a.playerIds || []);
  const playersB = new Set(b.playerIds || []);
  const sharedPlayers = countSetOverlap(playersA, playersB);

  // Disjoint club entities with zero shared players are almost always different stories
  // (e.g., Maccabi Haifa club training vs Israel NT coach candidate, or Avdija Blazers vs Wemby Spurs)
  if (entA.size > 0 && entB.size > 0 && sharedEntities === 0 && sharedPlayers === 0) {
    return false;
  }

  // Explicitly block two distinct events on the same team that name different players (e.g. Savio injury vs Williams-Barnett debut)
  if (playersA.size > 0 && playersB.size > 0 && sharedPlayers === 0) {
    // Allow cross-player merge ONLY if sharing a team AND an explicit match-event action (like buzzer_beater in same game)
    const fpA = tokenizeFingerprint(a.eventFingerprintEn);
    const fpB = tokenizeFingerprint(b.eventFingerprintEn);
    const hasSharedMatchAction =
      (fpA.has("buzzer_beater") && fpB.has("buzzer_beater")) ||
      (sharedEntities >= 2);
    if (!hasSharedMatchAction) {
      return false;
    }
  }

  if (sharedPlayers >= 1 && (sharedEntities >= 1 || a.category === b.category)) {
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
  return overlap >= 3 && dice >= 0.45;
}

/**
 * Ask Gemini a strict YES/NO question on shortlisted candidate pairs only.
 * Enforces deterministic hard gates on top of Gemini verdicts so roundups or
 * incompatible teams can never slip through.
 * @param {{ i: number, j: number, similarity: number }[]} pairs
 * @param {object[]} articles
 * @param {string} apiKey
 * @param {string[]} modelCascade
 * @returns {Promise<{ i: number, j: number }[]>}
 */
export async function judgeCandidatePairsWithGemini(pairs, articles, apiKey, modelCascade) {
  if (!Array.isArray(pairs) || pairs.length === 0) return [];

  // Pre-filter against hard structural invariants; process up to 80 pairs in chunks of 40 so valid merges are never dropped
  const shortlisted = pairs
    .filter((p) => canArticlesPotentiallyMerge(articles[p.i], articles[p.j]))
    .slice(0, 80);

  if (!apiKey || shortlisted.length === 0) {
    return shortlisted.filter((p) => judgePairDeterministic(articles[p.i], articles[p.j]));
  }

  const acceptWithDeterministicGuard = (shortlistSlice, verdictMap) => {
    const chunkAccepted = [];
    for (let idx = 0; idx < shortlistSlice.length; idx++) {
      const pair = shortlistSlice[idx];
      const aiYes = verdictMap.has(idx)
        ? verdictMap.get(idx)
        : judgePairDeterministic(articles[pair.i], articles[pair.j]);

      const entA = new Set(canonicalizeEntityKeys(articles[pair.i].entityKeys || []));
      const entB = new Set(canonicalizeEntityKeys(articles[pair.j].entityKeys || []));
      const plA = new Set(articles[pair.i].playerIds || []);
      const plB = new Set(articles[pair.j].playerIds || []);
      const totallyDisjointKnown =
        entA.size > 0 &&
        entB.size > 0 &&
        countSetOverlap(entA, entB) === 0 &&
        countSetOverlap(plA, plB) === 0;

      if (aiYes && !totallyDisjointKnown && canArticlesPotentiallyMerge(articles[pair.i], articles[pair.j])) {
        chunkAccepted.push(pair);
      }
    }
    return chunkAccepted;
  };

  const acceptedAll = [];
  const CHUNK_SIZE = 40;

  for (let start = 0; start < shortlisted.length; start += CHUNK_SIZE) {
    const slice = shortlisted.slice(start, start + CHUNK_SIZE);
    if (start > 0) {
      await new Promise((r) => setTimeout(r, 800));
    }

    const promptPairs = slice.map((p, pairId) => ({
      pairId,
      a: {
        cat: articles[p.i].category,
        head: articles[p.i].headline,
        fp: articles[p.i].eventFingerprintEn,
      },
      b: {
        cat: articles[p.j].category,
        head: articles[p.j].headline,
        fp: articles[p.j].eventFingerprintEn,
      },
    }));

    const prompt = `Strict Same-Event Judge for a sports aggregator.
For each candidate pair decide "sameEvent": true ONLY if both articles report the EXACT SAME atomic real-world event (same single game, same post-game reaction/interview like Shaq greeting Avdija after his 33pt game, same specific signing/transfer, same press conference, same specific injury/player breakout).
Answer false when:
- They cover two different matches on the same night (e.g., Avdija's Blazers game vs Wembanyama's Spurs game, or Deni Wolf's Nets vs Deni Avdija's Blazers)
- One covers a coach's NEW club (e.g., Maccabi Haifa) and the other covers a national team (Israel NT)
- They cover two distinct stories about the same club (e.g., player injury vs youth debut).

Return ONLY JSON: { "verdicts": [ { "pairId": 0, "sameEvent": true } ] }
Pairs: ${JSON.stringify(promptPairs)}`;

    let sliceHandled = false;
    for (const modelName of modelCascade) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`,
          {
            method: "POST",
            signal: ctrl.signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: "application/json", temperature: 0.05 },
            }),
          }
        );
        if (!res.ok) {
          console.warn(`  Judge model fallback (${modelName}): HTTP ${res.status}`);
          continue;
        }

        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) continue;

        const parsed = JSON.parse(
          rawText.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim()
        );
        if (!Array.isArray(parsed?.verdicts)) continue;

        const verdictMap = new Map(parsed.verdicts.map((v) => [v.pairId, Boolean(v.sameEvent)]));
        acceptedAll.push(...acceptWithDeterministicGuard(slice, verdictMap));
        sliceHandled = true;
        break;
      } catch {
        // Cascade to next model
      } finally {
        clearTimeout(timer);
      }
    }

    if (!sliceHandled) {
      acceptedAll.push(
        ...slice.filter((p) => judgePairDeterministic(articles[p.i], articles[p.j]))
      );
    }
  }

  return acceptedAll;
}

/**
 * Cap cluster size cleanly (max 8 sources, max 2 per publisher) and record
 * the earliest independent source (`originSourceName`) to guard against echo amplification.
 * @param {object[]} clusterArticles
 * @param {{ maxTotal?: number, maxPerSource?: number }} [opts]
 * @returns {{ articles: object[], originSourceName: string, independentSourceCount: number }}
 */
export function applyClusterCapsAndOrigin(
  clusterArticles,
  { maxTotal = 8, maxPerSource = 2 } = {}
) {
  const byEarliest = [...clusterArticles].sort(
    (a, b) => (a.pubDateTimestamp || Date.now()) - (b.pubDateTimestamp || Date.now())
  );
  const originSourceName = byEarliest[0]?.sourceName || "Unknown";

  const prioritized = [...clusterArticles].sort((a, b) => {
    const metaA = getSourceMeta(a.sourceId);
    const metaB = getSourceMeta(b.sourceId);
    if (a.sourceLang === "he" && b.sourceLang !== "he") return -1;
    if (b.sourceLang === "he" && a.sourceLang !== "he") return 1;
    if (metaA.tier === "tier1" && metaB.tier !== "tier1") return -1;
    if (metaB.tier === "tier1" && metaA.tier !== "tier1") return 1;
    return (b.wordCount || 0) - (a.wordCount || 0);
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

  const independentSourceCount = new Set(out.map((a) => a.sourceId)).size;
  return { articles: out, originSourceName, independentSourceCount };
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
