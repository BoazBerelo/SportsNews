import {
  collection,
  doc,
  getDocs,
  getDocFromServer,
  getDocsFromServer,
  limit,
  query,
  orderBy,
  onSnapshot,
  QuerySnapshot,
  DocumentData,
} from "firebase/firestore";
import app, { db } from "./firebase";
import { Story } from "@/types/story";
import { isLiveTickerStory, MAX_LIVE_TICKER_AGE_MS } from "./storyFilters";
import { decodeFirestoreRestDocument, sortFirestoreStories } from "./firestoreRest";

/** Outcome returned by an explicit manual server refresh request. */
export interface RefreshFeedResult {
  stories: Story[];
  source: "firestore" | "cdn" | "offline";
  ok: boolean;
  lastSyncedAt?: number | null;
}

const SYNC_META_COLLECTION = "meta";
const SYNC_META_DOC_ID = "sync";

const STORIES_COLLECTION = "stories";
const MAX_STORY_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_STORIES_QUERY_LIMIT = 65;

/**
 * Normalize raw Firestore or CDN JSON story data into a typed v9 Story object.
 * @param id - Canonical cluster document ID.
 * @param data - Raw story fields.
 */
function normalizeStoryRecord(id: string, data: DocumentData): Story {
  return {
    id,
    headline: data.headline,
    summary: data.summary,
    imageUrl: data.imageUrl,
    imageCaption: data.imageCaption,
    category: data.category,
    categoryLabel: data.categoryLabel,
    competitionBadge: data.competitionBadge,
    storyType: data.storyType,
    articleKind: data.articleKind,
    eventPhase: data.eventPhase,
    subEventType: data.subEventType,
    primaryArticleId: data.primaryArticleId,
    entityKeys: Array.isArray(data.entityKeys) ? data.entityKeys : undefined,
    tldrBullets: Array.isArray(data.tldrBullets) ? data.tldrBullets : undefined,
    originSourceName: data.originSourceName,
    independentSourceCount: data.independentSourceCount,
    gravityScore: data.gravityScore,
    schemaVersion: data.schemaVersion,
    updatedAt: data.updatedAt,
    pubDateTimestamp: data.pubDateTimestamp,
    readingTimeMinutes: data.readingTimeMinutes,
    wordCount: data.wordCount,
    isHero: data.isHero,
    articles: data.articles || [],
  };
}

/**
 * Filter stale/mock records and defensively deduplicate overlapping URLs across snapshots.
 * WHY: Prevents transient zombie duplicates from appearing twice in the feed UI if a prior
 * run wrote an updated cluster ID before cleanup finished.
 * @param rawStories - Candidate normalized stories.
 * @returns Fresh, deduplicated stories preserving rank order.
 */
function filterAndDedupeStories(rawStories: Story[]): Story[] {
  const now = Date.now();
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const valid: Story[] = [];

  for (const st of rawStories) {
    if (!st?.id || st.id.startsWith("story-")) continue;
    if (seenIds.has(st.id)) continue;

    if (typeof st.pubDateTimestamp === "number") {
      if (now - st.pubDateTimestamp > MAX_STORY_AGE_MS) {
        continue;
      }
      if (isLiveTickerStory(st) && now - st.pubDateTimestamp > MAX_LIVE_TICKER_AGE_MS) {
        continue;
      }
    }

    const primaryUrl = st.articles?.[0]?.originalUrl;
    if (primaryUrl && seenUrls.has(primaryUrl)) continue;

    seenIds.add(st.id);
    if (primaryUrl) seenUrls.add(primaryUrl);
    valid.push(st);
  }

  return valid;
}

/**
 * Map a Firestore QuerySnapshot into validated, deduplicated Story records.
 * @param snapshot - Firestore snapshot from `stories` collection.
 * @returns Filtered list of fresh Story entities.
 */
function mapSnapshotToFreshStories(snapshot: QuerySnapshot<DocumentData>): Story[] {
  const mapped: Story[] = [];
  snapshot.forEach((docSnap) => {
    mapped.push(normalizeStoryRecord(docSnap.id, docSnap.data()));
  });
  return sortFirestoreStories(filterAndDedupeStories(mapped));
}

/**
 * Fetch static CDN JSON feed snapshot (`/feeds/{category}.json`) with strict timeout.
 * WHY: CDN JSON loads in <100ms from Firebase Hosting edge cache so the UI never stalls
 * on cold Firestore WebChannel handshakes during startup. Pass `bustCache=true` during manual refresh
 * to bypass browser/edge HTTP caches.
 * @param category - Feed slug (`all` or SportCategory).
 * @param timeoutMs - Abort timeout in milliseconds.
 * @param bustCache - Append cache-busting query param and use `cache: "no-store"` when true.
 * @returns Validated Story array, or `[]` if unavailable (or `null` when internal flag distinguishes network failure).
 */
async function fetchCdnFeedInternal(
  category: string = "all",
  timeoutMs: number = 4000,
  bustCache: boolean = false
): Promise<{ stories: Story[]; generatedAt: number | null; ok: boolean }> {
  const safeCat = encodeURIComponent(category || "all");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const url = bustCache ? `/feeds/${safeCat}.json?t=${Date.now()}` : `/feeds/${safeCat}.json`;

  try {
    const res = await fetch(url, {
      cache: bustCache ? "no-store" : "no-cache",
      signal: ctrl.signal,
    });
    if (!res.ok) return { stories: [], generatedAt: null, ok: false };
    const payload = await res.json();
    const list = Array.isArray(payload?.stories) ? payload.stories : [];
    const normalized = list.map((item: DocumentData) =>
      normalizeStoryRecord(String(item.id || ""), item)
    );
    const rawGen = payload?.generatedAt;
    const genMs =
      typeof rawGen === "number"
        ? rawGen
        : typeof rawGen === "string"
        ? new Date(rawGen).getTime()
        : NaN;
    const generatedAt = Number.isFinite(genMs) && genMs > 0 ? genMs : null;
    return { stories: filterAndDedupeStories(normalized), generatedAt, ok: true };
  } catch {
    return { stories: [], generatedAt: null, ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch static CDN JSON feed snapshot (`/feeds/{category}.json`) along with its `generatedAt`
 * snapshot timestamp for honest sync-freshness rendering on initial hydration.
 */
export async function getStoriesFromCdnFeedWithMeta(
  category: string = "all",
  timeoutMs: number = 4000,
  bustCache: boolean = false
): Promise<{ stories: Story[]; generatedAt: number | null; ok: boolean }> {
  return fetchCdnFeedInternal(category, timeoutMs, bustCache);
}

/**
 * Fetch static CDN JSON feed snapshot (`/feeds/{category}.json`) with strict timeout.
 * @param category - Feed slug (`all` or SportCategory).
 * @param timeoutMs - Abort timeout in milliseconds.
 * @param bustCache - Bypass browser HTTP cache on manual refresh.
 * @returns Validated Story array, or `[]` if unavailable.
 */
export async function getStoriesFromCdnFeed(
  category: string = "all",
  timeoutMs: number = 4000,
  bustCache: boolean = false
): Promise<Story[]> {
  const res = await fetchCdnFeedInternal(category, timeoutMs, bustCache);
  return res.stories;
}

/**
 * Fetch live `stories` and `meta/sync.lastSyncedAt` directly over Firestore's HTTPS REST v1 API
 * without using WebChannel/long-polling streams.
 * WHY: Mobile Safari and strict cellular proxies occasionally stall or fail Firebase SDK
 * WebChannel connections within short interactive timeouts; a plain HTTPS `fetch` resolves
 * in <400ms and prevents false offline errors when static CDN JSON is stale (>72h).
 * @param timeoutMs - Request abort timeout in milliseconds.
 * @returns Structured REST fetch result with sorted fresh stories and `lastSyncedAt`.
 */
export async function fetchStoriesViaFirestoreRest(
  timeoutMs: number = 3500
): Promise<{ stories: Story[]; lastSyncedAt: number | null; ok: boolean }> {
  const projectId = app?.options?.projectId;
  if (!projectId) {
    return { stories: [], lastSyncedAt: null, ok: false };
  }

  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/(default)/documents`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const [storiesRes, metaRes] = await Promise.all([
      fetch(`${base}/${STORIES_COLLECTION}?pageSize=${MAX_STORIES_QUERY_LIMIT}`, {
        cache: "no-store",
        signal: ctrl.signal,
      }),
      fetch(`${base}/${SYNC_META_COLLECTION}/${SYNC_META_DOC_ID}`, {
        cache: "no-store",
        signal: ctrl.signal,
      }).catch(() => null),
    ]);

    if (!storiesRes.ok) {
      return { stories: [], lastSyncedAt: null, ok: false };
    }

    const storiesJson = await storiesRes.json();
    const docs = Array.isArray(storiesJson?.documents) ? storiesJson.documents : [];
    const normalized: Story[] = [];
    for (const rawDoc of docs) {
      const decoded = decodeFirestoreRestDocument(rawDoc);
      if (decoded) {
        normalized.push(normalizeStoryRecord(decoded.id, decoded.data));
      }
    }

    let lastSyncedAt: number | null = null;
    if (metaRes && metaRes.ok) {
      const metaJson = await metaRes.json().catch(() => null);
      const decodedMeta = decodeFirestoreRestDocument(metaJson);
      const ts = decodedMeta?.data?.lastSyncedAt;
      if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
        lastSyncedAt = ts;
      }
    }

    return {
      stories: sortFirestoreStories(filterAndDedupeStories(normalized)),
      lastSyncedAt,
      ok: true,
    };
  } catch {
    return { stories: [], lastSyncedAt: null, ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Force an authoritative server refresh bypassing local Firestore persistence cache (`getDocsFromServer` +
 * direct Firestore REST fallback + `meta/sync.lastSyncedAt`) and finally falling back to a cache-busted
 * CDN JSON fetch if Firestore is unreachable.
 * WHY: `getDocs()` can return stale/unchanged local cache while `onSnapshot` is mounted, and
 * WebChannel streams can stall on cellular iOS connections; adding bounded queries + REST fallback
 * ensures reliable real-time refresh within the interactive toast budget.
 * @param timeoutMs - Total interactive budget in ms across SDK + REST attempts.
 * @returns Structured `RefreshFeedResult` with `stories`, `source`, `ok`, and `lastSyncedAt`.
 */
export async function refreshStoriesFromServer(
  timeoutMs: number = 5000
): Promise<RefreshFeedResult> {
  const storiesRef = collection(db, STORIES_COLLECTION);
  const q = query(storiesRef, orderBy("createdAt", "desc"), limit(MAX_STORIES_QUERY_LIMIT));
  const metaRef = doc(db, SYNC_META_COLLECTION, SYNC_META_DOC_ID);
  const sdkTimeoutMs = Math.min(timeoutMs, 3500);

  let timer: ReturnType<typeof setTimeout> | null = null;
  const serverAttempt = Promise.all([
    getDocsFromServer(q),
    getDocFromServer(metaRef).catch(() => null),
  ])
    .then(([snap, metaSnap]) => {
      const rawSync = metaSnap?.exists?.() ? metaSnap.data()?.lastSyncedAt : null;
      const lastSyncedAt = typeof rawSync === "number" && Number.isFinite(rawSync) ? rawSync : null;
      return {
        ok: true as const,
        empty: snap.empty,
        stories: snap.empty ? [] : mapSnapshotToFreshStories(snap),
        lastSyncedAt,
      };
    })
    .catch(() => null)
    .finally(() => {
      if (timer) clearTimeout(timer);
    });

  const timeoutAttempt = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), sdkTimeoutMs);
  });

  const fsResult = await Promise.race([serverAttempt, timeoutAttempt]);
  if (fsResult && fsResult.ok && fsResult.stories.length > 0) {
    return {
      stories: fsResult.stories,
      source: "firestore",
      ok: true,
      lastSyncedAt: fsResult.lastSyncedAt,
    };
  }

  const restResult = await fetchStoriesViaFirestoreRest(Math.min(timeoutMs, 3500));
  if (restResult.ok && restResult.stories.length > 0) {
    return {
      stories: restResult.stories,
      source: "firestore",
      ok: true,
      lastSyncedAt: restResult.lastSyncedAt ?? fsResult?.lastSyncedAt ?? null,
    };
  }

  const cdnRes = await fetchCdnFeedInternal("all", 2500, true);
  if (cdnRes.ok && cdnRes.stories.length > 0) {
    return {
      stories: cdnRes.stories,
      source: "cdn",
      ok: true,
      lastSyncedAt: restResult.lastSyncedAt ?? fsResult?.lastSyncedAt ?? cdnRes.generatedAt,
    };
  }

  if ((fsResult && fsResult.ok) || restResult.ok) {
    return {
      stories: [],
      source: "firestore",
      ok: true,
      lastSyncedAt: restResult.lastSyncedAt ?? fsResult?.lastSyncedAt ?? null,
    };
  }

  return { stories: [], source: "offline", ok: false, lastSyncedAt: null };
}

/**
 * Subscribe to `meta/sync` so the header reports the real backend crawl timestamp (`lastSyncedAt`)
 * rather than conflating client polling with fresh sports ingestion.
 * @param callback - Invoked with epoch ms of latest backend sync, or `null`.
 * @returns Unsubscribe cleanup function.
 */
export function subscribeToSyncMeta(callback: (lastSyncedAt: number | null) => void) {
  try {
    const metaRef = doc(db, SYNC_META_COLLECTION, SYNC_META_DOC_ID);
    return onSnapshot(
      metaRef,
      (snap) => {
        const ts = snap.exists() ? snap.data()?.lastSyncedAt : null;
        callback(typeof ts === "number" && Number.isFinite(ts) ? ts : null);
      },
      () => {
        // Non-fatal if meta/sync does not exist yet
      }
    );
  } catch {
    return () => {};
  }
}

/**
 * Fetch fresh clustered stories from Firestore ordered by creation time descending.
 * Never falls back to mock seed data.
 * @returns Promise resolving to an array of Story items (empty array on error or empty DB).
 */
export async function getStoriesFromFirestore(): Promise<Story[]> {
  try {
    const storiesRef = collection(db, STORIES_COLLECTION);
    const q = query(storiesRef, orderBy("createdAt", "desc"), limit(MAX_STORIES_QUERY_LIMIT));
    const snapshot = await getDocs(q);

    if (snapshot.empty) {
      return [];
    }

    return mapSnapshotToFreshStories(snapshot);
  } catch (error) {
    console.error("Error fetching stories from Firestore:", error);
    return [];
  }
}

/**
 * Subscribe to real-time updates on the Firestore `stories` collection.
 * Preserves existing UI state on transient errors and invokes `onError` so callers
 * can exit loading spinners gracefully instead of stalling.
 * @param callback - Invoked whenever a fresh snapshot arrives.
 * @param onError - Optional callback invoked on listener initialization/stream error.
 * @returns Unsubscribe cleanup function.
 */
export function subscribeToStories(
  callback: (stories: Story[]) => void,
  onError?: (error: unknown) => void
) {
  try {
    const storiesRef = collection(db, STORIES_COLLECTION);
    const q = query(storiesRef, orderBy("createdAt", "desc"), limit(MAX_STORIES_QUERY_LIMIT));

    return onSnapshot(
      q,
      (snapshot) => {
        if (snapshot.empty) {
          callback([]);
          return;
        }
        callback(mapSnapshotToFreshStories(snapshot));
      },
      (error) => {
        console.error("Firestore listener error:", error);
        onError?.(error);
      }
    );
  } catch (err) {
    console.error("Failed to initialize Firestore listener:", err);
    onError?.(err);
    return () => {};
  }
}
