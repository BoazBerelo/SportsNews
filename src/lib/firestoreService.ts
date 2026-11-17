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
 * Fetch fresh stories from Firestore.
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
 * Real-time listener for fresh stories from Firestore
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
