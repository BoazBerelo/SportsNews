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

const STORIES_COLLECTION = "stories";
const MAX_STORY_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Map a Firestore QuerySnapshot into validated v7 Story records, dropping legacy mock IDs
 * and documents whose real publication timestamp exceeds 3 days.
 * @param snapshot - Firestore snapshot from `stories` collection.
 * @returns Filtered list of fresh Story entities.
 */
function mapSnapshotToFreshStories(snapshot: QuerySnapshot<DocumentData>): Story[] {
  const now = Date.now();
  const stories: Story[] = [];

  snapshot.forEach((docSnap) => {
    if (docSnap.id.startsWith("story-")) return;
    const data = docSnap.data();

    if (
      typeof data.pubDateTimestamp === "number" &&
      now - data.pubDateTimestamp > MAX_STORY_AGE_MS
    ) {
      return;
    }

    stories.push({
      id: docSnap.id,
      headline: data.headline,
      summary: data.summary,
      imageUrl: data.imageUrl,
      imageCaption: data.imageCaption,
      category: data.category,
      categoryLabel: data.categoryLabel,
      competitionBadge: data.competitionBadge,
      storyType: data.storyType,
      articleKind: data.articleKind,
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
    });
  });

  return stories;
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
 * Preserves existing UI state on transient listener errors rather than falling back to mock data.
 * @param callback - Invoked whenever a fresh snapshot arrives.
 * @returns Unsubscribe cleanup function.
 */
export function subscribeToStories(callback: (stories: Story[]) => void) {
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
      }
    );
  } catch (err) {
    console.error("Failed to initialize Firestore listener:", err);
    return () => {};
  }
}
