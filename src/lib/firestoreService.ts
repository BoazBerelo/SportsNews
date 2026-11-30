import {
  collection,
  getDocs,
  query,
  orderBy,
  onSnapshot,
  QuerySnapshot,
  DocumentData,
} from "firebase/firestore";
import { db } from "./firebase";
import { Story } from "@/types/story";
import { isLiveTickerStory, MAX_LIVE_TICKER_AGE_MS } from "./storyFilters";

const STORIES_COLLECTION = "stories";
const MAX_STORY_AGE_MS = 3 * 24 * 60 * 60 * 1000;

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
  return filterAndDedupeStories(mapped);
}

/**
 * Fetch static CDN JSON feed snapshot (`/feeds/{category}.json`) with strict timeout.
 * WHY: CDN JSON loads in <100ms from Firebase Hosting edge cache so the UI never stalls
 * on cold Firestore WebChannel handshakes during startup.
 * @param category - Feed slug (`all` or SportCategory).
 * @param timeoutMs - Abort timeout in milliseconds.
 * @returns Validated Story array, or `[]` if unavailable.
 */
export async function getStoriesFromCdnFeed(
  category: string = "all",
  timeoutMs: number = 4000
): Promise<Story[]> {
  const safeCat = encodeURIComponent(category || "all");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const res = await fetch(`/feeds/${safeCat}.json`, {
      cache: "no-cache",
      signal: ctrl.signal,
    });
    if (!res.ok) return [];
    const payload = await res.json();
    const list = Array.isArray(payload?.stories) ? payload.stories : [];
    const normalized = list.map((item: DocumentData) =>
      normalizeStoryRecord(String(item.id || ""), item)
    );
    return filterAndDedupeStories(normalized);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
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
    const q = query(storiesRef, orderBy("createdAt", "desc"));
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
    const q = query(storiesRef, orderBy("createdAt", "desc"));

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
