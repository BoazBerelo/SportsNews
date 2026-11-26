"use client";

import React, { useState, useEffect } from "react";
import { Header } from "@/components/Header";
import { CategoryBar } from "@/components/CategoryBar";
import { StoryCard } from "@/components/StoryCard";
import { StoryDetailModal } from "@/components/StoryDetailModal";
import { BottomNav } from "@/components/BottomNav";
import { SportCategory, Story, SourceArticle } from "@/types/story";
import {
  subscribeToStories,
  getStoriesFromFirestore,
  getStoriesFromCdnFeed,
} from "@/lib/firestoreService";
import { isFreshRealStory, filterStoriesForView, FeedTab } from "@/lib/storyFilters";
import { Filter, Bookmark } from "lucide-react";

const STORIES_CACHE_KEY = "sportpulse_cached_stories_v9";
const INITIAL_LOAD_TIMEOUT_MS = 6000;

/**
 * Main SportPulse feed page component handling instant CDN feed hydration, non-blocking
 * real-time Firestore sync, local cache hydration, bottom navigation filtering, saved
 * bookmarks, and article detail modal state.
 */
export default function Home() {
  const [stories, setStories] = useState<Story[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedCategory, setSelectedCategory] = useState<SportCategory>("all");
  const [currentBottomTab, setCurrentBottomTab] = useState<FeedTab>("feed");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastUpdatedText, setLastUpdatedText] = useState("עודכן עכשיו");
  const [activeModalStory, setActiveModalStory] = useState<Story | null>(null);
  const [activeModalArticle, setActiveModalArticle] = useState<SourceArticle | null>(null);
  const [savedStoryIds, setSavedStoryIds] = useState<string[]>([]);

  // Load saved story IDs and fresh v9 local cache immediately on mount
  useEffect(() => {
    try {
      const raw = localStorage.getItem("sportpulse_saved_stories");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setSavedStoryIds(parsed);
        }
      }
    } catch {
      // Ignore storage read errors
    }

    try {
      const cachedRaw = localStorage.getItem(STORIES_CACHE_KEY);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw);
        if (Array.isArray(parsed)) {
          const freshCached = parsed.filter((st: Story) => isFreshRealStory(st));
          if (freshCached.length > 0) {
            setStories(freshCached);
            setIsLoading(false);
          }
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }, []);

  const handleToggleSave = (storyId: string) => {
    setSavedStoryIds((prev) => {
      const next = prev.includes(storyId)
        ? prev.filter((id) => id !== storyId)
        : [...prev, storyId];
      try {
        localStorage.setItem("sportpulse_saved_stories", JSON.stringify(next));
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  };

  // CDN-first hydration + non-blocking real-time Firestore sync with hard loading timeout
  useEffect(() => {
    let mounted = true;
    let receivedRealtimeSync = false;

    const loadingFailsafe = setTimeout(() => {
      if (mounted) setIsLoading(false);
    }, INITIAL_LOAD_TIMEOUT_MS);

    // WHY: CDN feed resolves in <100ms on Firebase Hosting edge so cold WebChannel never stalls startup.
    getStoriesFromCdnFeed("all", 4000).then((cdnStories) => {
      if (!mounted || receivedRealtimeSync) return;
      const freshCdn = (cdnStories || []).filter((st) => isFreshRealStory(st));
      if (freshCdn.length > 0) {
        setStories(freshCdn);
        setIsLoading(false);
        try {
          localStorage.setItem(STORIES_CACHE_KEY, JSON.stringify(freshCdn));
        } catch {
          // Ignore storage write errors
        }
      }
    });

    const unsubscribe = subscribeToStories(
      (firestoreStories) => {
        if (!mounted) return;
        receivedRealtimeSync = true;
        clearTimeout(loadingFailsafe);
        const fresh = (firestoreStories || []).filter((st) => isFreshRealStory(st));
        if (fresh.length > 0) {
          setStories(fresh);
          try {
            localStorage.setItem(STORIES_CACHE_KEY, JSON.stringify(fresh));
          } catch {
            // Ignore storage write errors
          }
        }
        setIsLoading(false);
      },
      () => {
        if (mounted) {
          clearTimeout(loadingFailsafe);
          setIsLoading(false);
        }
      }
    );

    return () => {
      mounted = false;
      clearTimeout(loadingFailsafe);
      if (typeof unsubscribe === "function") {
        unsubscribe();
      }
    };
  }, []);

  // Handle manual refresh with 6s timeout and CDN fallback
  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      const firestorePromise = getStoriesFromFirestore();
      const timeoutPromise = new Promise<Story[]>((resolve) =>
        setTimeout(() => resolve([]), INITIAL_LOAD_TIMEOUT_MS)
      );
      let latestStories = await Promise.race([firestorePromise, timeoutPromise]);
      if (latestStories.length === 0) {
        latestStories = await getStoriesFromCdnFeed("all", 4000);
      }
      const fresh = (latestStories || []).filter((st) => isFreshRealStory(st));
      if (fresh.length > 0) {
        setStories(fresh);
        setLastUpdatedText("עודכן עכשיו מסונכרן");
        try {
          localStorage.setItem(STORIES_CACHE_KEY, JSON.stringify(fresh));
        } catch {
          // Ignore storage write errors
        }
      }
    } catch (err) {
      console.error("Refresh error:", err);
    } finally {
      setIsLoading(false);
      setTimeout(() => {
        setIsRefreshing(false);
      }, 500);
    }
  };

  const handleOpenDetails = (story: Story, article: SourceArticle) => {
    setActiveModalStory(story);
    setActiveModalArticle(article);
  };

  const handleCloseDetails = () => {
    setActiveModalStory(null);
    setActiveModalArticle(null);
  };

  const handleSelectCategory = (cat: SportCategory) => {
    setSelectedCategory(cat);
  };

  // Filter stories based on selected category and bottom navigation tab
  const filteredStories = filterStoriesForView(
    stories,
    currentBottomTab,
    selectedCategory,
    savedStoryIds
  );

  return (
    <main className="min-h-screen bg-[#0d0f14] pb-24 max-w-2xl mx-auto border-x border-[#212734]/40 shadow-2xl">
      {/* Sleek, clean Header */}
      <Header
        lastUpdatedText={lastUpdatedText}
        isRefreshing={isRefreshing}
        onRefresh={handleRefresh}
      />

      {/* Horizontal Category Chips */}
      <CategoryBar
        selectedCategory={selectedCategory}
        onSelectCategory={handleSelectCategory}
      />

      {/* Live Status Pill */}
      <div className="mx-4 my-2.5 p-2.5 rounded-xl bg-[#161a22] border border-gold/20 flex items-center justify-between text-xs text-gray-300">
        <div className="flex items-center gap-2">
          <span className="flex h-2 w-2 relative">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
          </span>
          <span>
            {currentBottomTab === "breaking" ? "מבזקים אחרונים (שנשמרים ל-12 שעות)" :
             currentBottomTab === "stories" ? "סיפורי עומק, טורי דעה ומגזין" :
             currentBottomTab === "saved" ? "הכתבות ששמרת לקריאה" :
             "כל הפיד המאוחד • ללא כפילויות"}
          </span>
        </div>
        <span className="text-[11px] text-gold font-bold">
          {filteredStories.length} פריטים
        </span>
      </div>

      {/* Story Feed */}
      <div className="px-4 mt-2">
        {isLoading && stories.length === 0 ? (
          <div className="space-y-4">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="rounded-2xl bg-[#161a22] border border-[#212734] overflow-hidden animate-pulse"
              >
                <div className="h-44 bg-[#1d222d]" />
                <div className="p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="h-5 w-24 rounded-full bg-[#242a38]" />
                    <div className="h-4 w-16 rounded bg-[#242a38]" />
                  </div>
                  <div className="h-5 w-4/5 rounded bg-[#242a38]" />
                  <div className="h-4 w-full rounded bg-[#1d222d]" />
                  <div className="h-4 w-2/3 rounded bg-[#1d222d]" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredStories.length > 0 ? (
          filteredStories.map((story) => (
            <StoryCard
              key={story.id}
              story={story}
              onOpenDetails={handleOpenDetails}
              isSaved={savedStoryIds.includes(story.id)}
              onToggleSave={handleToggleSave}
            />
          ))
        ) : (
          <div className="py-20 text-center text-gray-400 px-6">
            {currentBottomTab === "saved" ? (
              <>
                <Bookmark className="w-12 h-12 mx-auto text-gray-600 mb-3" />
                <p className="text-base font-semibold text-gray-200">עדיין לא שמרת כתבות</p>
                <p className="text-xs text-gray-500 mt-1 max-w-xs mx-auto">
                  תוכל לסמן כתבות למועדפים כדי לקרוא אותן מאוחר יותר בכל זמן שתרצה.
                </p>
              </>
            ) : (
              <>
                <Filter className="w-12 h-12 mx-auto text-gray-600 mb-3" />
                <p className="text-base font-semibold text-gray-200">לא נמצאו כתבות במדור זה</p>
                <p className="text-xs text-gray-500 mt-1">
                  נסה לבחור קטגוריה אחרת או לחזור ל&quot;כל הפיד&quot;
                </p>
              </>
            )}
          </div>
        )}
      </div>

      {/* In-App Story Detail / Reader Modal */}
      <StoryDetailModal
        story={activeModalStory}
        initialArticle={activeModalArticle}
        onClose={handleCloseDetails}
        isSaved={activeModalStory ? savedStoryIds.includes(activeModalStory.id) : false}
        onToggleSave={handleToggleSave}
      />

      {/* Permanent Fixed Bottom Navigation */}
      <BottomNav
        currentTab={currentBottomTab}
        onSelectTab={setCurrentBottomTab}
        savedCount={savedStoryIds.length}
      />
    </main>
  );
}
