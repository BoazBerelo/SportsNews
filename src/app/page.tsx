"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Header } from "@/components/Header";
import { CategoryBar } from "@/components/CategoryBar";
import { StoryCard } from "@/components/StoryCard";
import { StoryDetailModal } from "@/components/StoryDetailModal";
import { BottomNav } from "@/components/BottomNav";
import { OnboardingOverlay } from "@/components/OnboardingOverlay";
import { BentoPulseRow } from "@/components/BentoPulseRow";
import { SportCategory, Story, SourceArticle } from "@/types/story";
import {
  subscribeToStories,
  subscribeToSyncMeta,
  refreshStoriesFromServer,
  getStoriesFromCdnFeedWithMeta,
  fetchStoriesViaFirestoreRest,
} from "@/lib/firestoreService";
import {
  isFreshRealStory,
  filterStoriesForView,
  formatHeaderSyncStatus,
  summarizeFeedRefresh,
  FeedTab,
  RefreshSummary,
} from "@/lib/storyFilters";
import { ENTITY_CATALOG } from "@/lib/entityCatalog";
import {
  applyPersonalizationAndBackfill,
  DEFAULT_USER_PREFERENCES,
  detectStoryImplicitTargets,
  getTopImplicitSuggestion,
  isRecentSpoilerCandidate,
  NoiseFilterMode,
  recordImplicitSignal,
  ThemeMode,
  UserPreferences,
} from "@/lib/personalization";
import { Filter, Bookmark, Sparkles, CheckCircle2, RefreshCw, WifiOff } from "lucide-react";

const STORIES_CACHE_KEY = "sportpulse_cached_stories_v14";
const USER_PREFS_KEY = "sportpulse_user_prefs_v1";
const THEME_STORAGE_KEY = "sportpulse_theme";
const INITIAL_LOAD_TIMEOUT_MS = 6000;

/**
 * Main SportPulse 2.1 Liquid Glass Bento page: combines instant CDN-first hydration,
 * dual Dark/Light theme switching, 1-screen Onboarding (+ Skip), on-device implicit learning,
 * Smart Backfill, verified-only toggle, Spoiler Shield, and Store-Safe TL;DR reader.
 */
export default function Home() {
  const [stories, setStories] = useState<Story[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedCategory, setSelectedCategory] = useState<SportCategory>("all");
  const [currentBottomTab, setCurrentBottomTab] = useState<FeedTab>("breaking");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastUpdatedText] = useState("עודכן עכשיו");
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [engineSyncedAt, setEngineSyncedAt] = useState<number | null>(null);
  const [refreshToast, setRefreshToast] = useState<RefreshSummary | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [nowTs, setNowTs] = useState<number | null>(null);
  const [activeModalStory, setActiveModalStory] = useState<Story | null>(null);
  const [activeModalArticle, setActiveModalArticle] = useState<SourceArticle | null>(null);
  const [savedStoryIds, setSavedStoryIds] = useState<string[]>([]);

  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [prefs, setPrefs] = useState<UserPreferences>(DEFAULT_USER_PREFERENCES);
  const [prefsHydrated, setPrefsHydrated] = useState(false);
  const [showOnboardingModal, setShowOnboardingModal] = useState(false);

  const persistPrefs = useCallback((updater: (prev: UserPreferences) => UserPreferences) => {
    setPrefs((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(USER_PREFS_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  }, []);

  // Hydrate theme, local user preferences, saved bookmarks, and v14 cache cleanly on mount
  useEffect(() => {
    try {
      const storedTheme = localStorage.getItem(THEME_STORAGE_KEY);
      if (storedTheme === "light" || storedTheme === "dark") {
        setTheme(storedTheme);
        document.documentElement.classList.toggle("dark", storedTheme === "dark");
      }
    } catch {
      // Ignore storage read errors
    }

    try {
      const rawPrefs = localStorage.getItem(USER_PREFS_KEY);
      if (rawPrefs) {
        const parsed = JSON.parse(rawPrefs);
        if (parsed && typeof parsed === "object") {
          setPrefs({ ...DEFAULT_USER_PREFERENCES, ...parsed });
        }
      }
    } catch {
      // Ignore malformed prefs
    } finally {
      setPrefsHydrated(true);
    }

    try {
      const rawSaved = localStorage.getItem("sportpulse_saved_stories");
      if (rawSaved) {
        const parsed = JSON.parse(rawSaved);
        if (Array.isArray(parsed)) setSavedStoryIds(parsed);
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

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      document.documentElement.classList.toggle("dark", next === "dark");
      return next;
    });
  }, []);

  const bumpImplicitForStory = useCallback(
    (story: Story, points: number) => {
      const targets = detectStoryImplicitTargets(story, ENTITY_CATALOG);
      if (targets.length === 0) return;
      persistPrefs((prev) => {
        let nextScores = prev.implicitScores || {};
        for (const t of targets) {
          nextScores = recordImplicitSignal(nextScores, t.id, t.label, points);
        }
        return { ...prev, implicitScores: nextScores };
      });
    },
    [persistPrefs]
  );

  const handleToggleSave = (storyId: string) => {
    const wasSaved = savedStoryIds.includes(storyId);
    setSavedStoryIds((prev) => {
      const next = wasSaved ? prev.filter((id) => id !== storyId) : [...prev, storyId];
      try {
        localStorage.setItem("sportpulse_saved_stories", JSON.stringify(next));
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
    if (!wasSaved) {
      const targetStory = stories.find((s) => s.id === storyId);
      if (targetStory) bumpImplicitForStory(targetStory, 4);
    }
  };

  // CDN-first instant load + non-blocking real-time Firestore sync + failsafe loading timeout
  useEffect(() => {
    let mounted = true;
    // WHY: Only a non-empty real-time Firestore snapshot may supersede CDN hydration; an early
    // empty/offline snapshot must never cause `/feeds/all.json` stories to be discarded.
    let receivedNonEmptyRealtimeSync = false;
    let receivedMetaSync = false;
    let cdnResolved = false;

    const loadingFailsafe = setTimeout(() => {
      if (mounted) setIsLoading(false);
    }, INITIAL_LOAD_TIMEOUT_MS);

    setNowTs(Date.now());
    const tickerTimer = setInterval(() => {
      if (mounted) setNowTs(Date.now());
    }, 60_000);

    getStoriesFromCdnFeedWithMeta("all", 3000)
      .then(async ({ stories: cdnStories, generatedAt }) => {
        cdnResolved = true;
        if (!mounted) return;
        if (!receivedMetaSync && generatedAt) {
          setEngineSyncedAt(generatedAt);
        }
        if (receivedNonEmptyRealtimeSync) return;
        const freshCdn = (cdnStories || []).filter((st) => isFreshRealStory(st));
        if (freshCdn.length > 0) {
          clearTimeout(loadingFailsafe);
          setStories(freshCdn);
          setIsLoading(false);
          try {
            localStorage.setItem(STORIES_CACHE_KEY, JSON.stringify(freshCdn));
          } catch {
            // Ignore storage errors
          }
          return;
        }

        // WHY: If static CDN snapshot is stale (>72h), hydrate immediately via plain HTTPS
        // Firestore REST without waiting for slow WebChannel handshakes on mobile Safari.
        const restRes = await fetchStoriesViaFirestoreRest(3500);
        if (!mounted || receivedNonEmptyRealtimeSync) return;
        if (typeof restRes.lastSyncedAt === "number" && restRes.lastSyncedAt > 0 && !receivedMetaSync) {
          setEngineSyncedAt(restRes.lastSyncedAt);
        }
        const freshRest = (restRes.stories || []).filter((st) => isFreshRealStory(st));
        if (freshRest.length > 0) {
          clearTimeout(loadingFailsafe);
          setStories(freshRest);
          setIsLoading(false);
          try {
            localStorage.setItem(STORIES_CACHE_KEY, JSON.stringify(freshRest));
          } catch {
            // Ignore storage errors
          }
        }
      })
      .catch(() => {
        cdnResolved = true;
      });

    const unsubscribeMeta = subscribeToSyncMeta((ts) => {
      if (!mounted || !ts) return;
      receivedMetaSync = true;
      setEngineSyncedAt(ts);
    });

    const unsubscribe = subscribeToStories(
      (firestoreStories) => {
        if (!mounted) return;
        const fresh = (firestoreStories || []).filter((st) => isFreshRealStory(st));
        if (fresh.length > 0) {
          receivedNonEmptyRealtimeSync = true;
          clearTimeout(loadingFailsafe);
          setStories(fresh);
          setIsLoading(false);
          try {
            localStorage.setItem(STORIES_CACHE_KEY, JSON.stringify(fresh));
          } catch {
            // Ignore storage errors
          }
        } else if (cdnResolved) {
          clearTimeout(loadingFailsafe);
          setIsLoading(false);
        }
      },
      () => {
        if (mounted && cdnResolved) {
          clearTimeout(loadingFailsafe);
          setIsLoading(false);
        }
      }
    );

    return () => {
      mounted = false;
      clearTimeout(loadingFailsafe);
      clearInterval(tickerTimer);
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      if (typeof unsubscribe === "function") {
        unsubscribe();
      }
      if (typeof unsubscribeMeta === "function") {
        unsubscribeMeta();
      }
    };
  }, []);

  const showToast = useCallback((summary: RefreshSummary) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setRefreshToast(summary);
    toastTimerRef.current = setTimeout(() => {
      setRefreshToast(null);
      toastTimerRef.current = null;
    }, 3800);
  }, []);

  /**
   * Perform an explicit server-first feed refresh (`getDocsFromServer` + cache-busted CDN fallback),
   * update relative timestamps immediately, scroll back to the top if scrolled down, and show a crisp
   * status toast reporting new/updated story counts or connectivity status.
   */
  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    const startedAt = Date.now();
    if (typeof window !== "undefined" && window.scrollY > 120) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }

    try {
      const result = await refreshStoriesFromServer(5000);
      const checkedAt = Date.now();
      setNowTs(checkedAt);

      const fresh = (result.stories || []).filter((st) => isFreshRealStory(st, checkedAt));
      const resolvedSyncedAt =
        typeof result.lastSyncedAt === "number" && result.lastSyncedAt > 0
          ? result.lastSyncedAt
          : engineSyncedAt;
      const summary = summarizeFeedRefresh(
        stories,
        fresh.length > 0 ? fresh : stories,
        result.ok,
        checkedAt,
        resolvedSyncedAt
      );

      // Ensure at least a 350ms spin so the user sees immediate tactile confirmation of the tap
      const elapsed = Date.now() - startedAt;
      if (elapsed < 350) {
        await new Promise((resolve) => setTimeout(resolve, 350 - elapsed));
      }

      if (result.ok) {
        setLastCheckedAt(checkedAt);
        if (typeof result.lastSyncedAt === "number" && result.lastSyncedAt > 0) {
          setEngineSyncedAt(result.lastSyncedAt);
        }
        if (fresh.length > 0) {
          setStories(fresh);
          try {
            localStorage.setItem(STORIES_CACHE_KEY, JSON.stringify(fresh));
          } catch {
            // Ignore storage errors
          }
        }
      }
      showToast(summary);
    } catch (err) {
      console.error("Refresh error:", err);
      showToast(summarizeFeedRefresh(stories, stories, false, Date.now()));
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  const handleOpenDetails = (story: Story, article?: SourceArticle) => {
    setActiveModalStory(story);
    setActiveModalArticle(article || story.articles[0]);
  };

  const handleDwellComplete = useCallback(
    (story: Story) => bumpImplicitForStory(story, 2),
    [bumpImplicitForStory]
  );

  const handleExternalSourceClick = useCallback(
    (story: Story) => bumpImplicitForStory(story, 4),
    [bumpImplicitForStory]
  );

  const handleOnboardingComplete = (followedIds: string[], watchlistKeywords: string[]) => {
    persistPrefs((prev) => ({
      ...prev,
      onboardingCompleted: true,
      followedIds,
      watchlistKeywords,
    }));
    setShowOnboardingModal(false);
  };

  const handleOnboardingSkip = () => {
    persistPrefs((prev) => ({ ...prev, onboardingCompleted: true }));
    setShowOnboardingModal(false);
  };

  const handleSetNoiseFilter = (noiseFilter: NoiseFilterMode) => {
    persistPrefs((prev) => ({ ...prev, noiseFilter }));
  };

  const handleToggleSpoilerShield = () => {
    persistPrefs((prev) => ({ ...prev, spoilerShield: !prev.spoilerShield }));
  };

  const handleAcceptImplicitSuggestion = (entityId: string) => {
    persistPrefs((prev) => ({
      ...prev,
      followedIds: prev.followedIds.includes(entityId)
        ? prev.followedIds
        : [...prev.followedIds, entityId],
    }));
  };

  const handleDismissImplicitSuggestion = (entityId: string) => {
    persistPrefs((prev) => ({
      ...prev,
      dismissedSuggestions: { ...prev.dismissedSuggestions, [entityId]: Date.now() },
    }));
  };

  const viewFiltered = useMemo(() => {
    const freshOnly =
      nowTs === null ? stories : stories.filter((st) => isFreshRealStory(st, nowTs));
    return filterStoriesForView(freshOnly, currentBottomTab, selectedCategory, savedStoryIds);
  }, [stories, currentBottomTab, selectedCategory, savedStoryIds, nowTs]);

  const { text: headerUpdatedText, isStale: isSyncStale } = useMemo(() => {
    const newestStoryTs = stories.reduce(
      (max, st) =>
        typeof st.pubDateTimestamp === "number" && st.pubDateTimestamp > max
          ? st.pubDateTimestamp
          : max,
      0
    );
    return formatHeaderSyncStatus({
      engineSyncedAt,
      newestStoryTs,
      lastCheckedAt,
      nowTs,
      isRefreshing,
      fallbackText: lastUpdatedText,
    });
  }, [isRefreshing, lastCheckedAt, engineSyncedAt, stories, nowTs, lastUpdatedText]);

  const { primaryStories, backfillStories, isPersonalized } = useMemo(() => {
    if (currentBottomTab === "saved" || selectedCategory !== "all") {
      return applyPersonalizationAndBackfill(
        viewFiltered,
        {
          ...prefs,
          noiseFilter: currentBottomTab === "breaking" ? prefs.noiseFilter : "all",
          followedIds: [],
          watchlistKeywords: [],
        },
        ENTITY_CATALOG
      );
    }
    return applyPersonalizationAndBackfill(
      viewFiltered,
      currentBottomTab === "breaking" ? prefs : { ...prefs, noiseFilter: "all" },
      ENTITY_CATALOG
    );
  }, [viewFiltered, prefs, currentBottomTab, selectedCategory]);

  const implicitSuggestion = useMemo(() => getTopImplicitSuggestion(prefs), [prefs]);
  const totalFollowedCount = prefs.followedIds.length + prefs.watchlistKeywords.length;
  const totalRenderedCount = primaryStories.length + backfillStories.length;
  const shouldShowOnboarding = (prefsHydrated && !prefs.onboardingCompleted) || showOnboardingModal;

  return (
    <main className="min-h-screen pb-28 max-w-2xl mx-auto border-x border-[var(--glass-border)] shadow-2xl">
      {shouldShowOnboarding && (
        <OnboardingOverlay
          initialFollowedIds={prefs.followedIds}
          initialWatchlistKeywords={prefs.watchlistKeywords}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onComplete={handleOnboardingComplete}
          onSkip={handleOnboardingSkip}
        />
      )}

      <Header
        lastUpdatedText={headerUpdatedText}
        isSyncStale={isSyncStale}
        isRefreshing={isRefreshing}
        onRefresh={handleRefresh}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onOpenOnboarding={() => setShowOnboardingModal(true)}
        followedCount={totalFollowedCount}
      />

      {refreshToast && (
        <div className="fixed top-[72px] inset-x-0 z-50 flex justify-center px-4 pointer-events-none">
          <button
            type="button"
            role="status"
            aria-live="polite"
            onClick={() => setRefreshToast(null)}
            className={`pointer-events-auto max-w-full inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-xs font-semibold shadow-xl backdrop-blur-md border transition active:scale-95 ${
              refreshToast.tone === "success"
                ? "bg-emerald-950/90 text-emerald-100 border-emerald-400/50"
                : refreshToast.tone === "error"
                ? "bg-rose-950/90 text-rose-100 border-rose-400/50"
                : "bg-slate-900/90 text-slate-100 border-[var(--accent)]/40"
            }`}
          >
            {refreshToast.tone === "success" ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : refreshToast.tone === "error" ? (
              <WifiOff className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            )}
            <span className="truncate">{refreshToast.message}</span>
          </button>
        </div>
      )}

      <CategoryBar
        selectedCategory={selectedCategory}
        onSelectCategory={setSelectedCategory}
      />

      {/* Active View Header + Verified-Only Toggle Strip */}
      <div className="mx-4 my-2 px-3 py-2 rounded-2xl glass-card flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-[12px] font-bold text-[var(--accent)]">
          {currentBottomTab === "breaking" && `מבזקים • ${totalRenderedCount} סיפורים`}
          {currentBottomTab === "stories" && `כתבות עומק (800+ מילים) • ${totalRenderedCount} כתבות`}
          {currentBottomTab === "saved" && `שמורים • ${totalRenderedCount} כתבות`}
        </span>

        {currentBottomTab === "breaking" && (
          <button
            type="button"
            onClick={() =>
              handleSetNoiseFilter(
                prefs.noiseFilter === "verified_or_deep" ? "all" : "verified_or_deep"
              )
            }
            className={`px-2.5 py-1 rounded-xl text-[11px] font-semibold transition border ${
              prefs.noiseFilter === "verified_or_deep"
                ? "bg-[var(--accent)] text-slate-950 font-bold border-transparent shadow-sm"
                : "bg-[var(--glass-subtle)] text-[var(--text-secondary)] border-[var(--glass-border)] hover:text-[var(--text-primary)]"
            }`}
          >
            מאומתים בלבד (2+ מקורות)
          </button>
        )}
      </div>

      {/* Top Bento Row (Daily Pulse + Implicit Suggestion / Personalization Controls) */}
      {currentBottomTab === "breaking" && !isLoading && (
        <BentoPulseRow
          pulseStories={primaryStories.length > 0 ? primaryStories : backfillStories}
          followedCount={totalFollowedCount}
          spoilerShield={prefs.spoilerShield}
          onOpenStory={(st) => handleOpenDetails(st)}
          onToggleSpoilerShield={handleToggleSpoilerShield}
          onOpenOnboarding={() => setShowOnboardingModal(true)}
          implicitSuggestion={implicitSuggestion}
          onAcceptSuggestion={handleAcceptImplicitSuggestion}
          onDismissSuggestion={handleDismissImplicitSuggestion}
        />
      )}

      {/* Story Feed + Smart Backfill */}
      <div className="px-4 mt-1">
        {isLoading && stories.length === 0 ? (
          <div className="space-y-4">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="rounded-2xl glass-card overflow-hidden animate-pulse"
              >
                <div className="h-44 bg-slate-700/20" />
                <div className="p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="h-5 w-24 rounded-full bg-slate-700/30" />
                    <div className="h-4 w-16 rounded bg-slate-700/30" />
                  </div>
                  <div className="h-5 w-4/5 rounded bg-slate-700/30" />
                  <div className="h-4 w-full rounded bg-slate-700/20" />
                </div>
              </div>
            ))}
          </div>
        ) : totalRenderedCount > 0 ? (
          <>
            {isPersonalized && primaryStories.length > 0 && (
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--accent)] mb-2 px-1">
                <Sparkles className="w-3.5 h-3.5" />
                <span>הבחירות שלך ({primaryStories.length})</span>
              </div>
            )}

            {primaryStories.map((story) => (
              <StoryCard
                key={story.id}
                story={story}
                onOpenDetails={handleOpenDetails}
                isSaved={savedStoryIds.includes(story.id)}
                onToggleSave={handleToggleSave}
                spoilerMasked={prefs.spoilerShield && isRecentSpoilerCandidate(story)}
                nowTs={nowTs}
              />
            ))}

            {/* Smart Backfill Divider: never leave a follower with an empty screen */}
            {backfillStories.length > 0 && (
              <>
                <div className="my-5 flex items-center gap-3">
                  <div className="h-px flex-1 bg-[var(--glass-border)]" />
                  <span className="text-[11px] font-bold text-[var(--text-secondary)] px-3 py-1 rounded-full glass-card">
                    עוד כותרות מרכזיות היום
                  </span>
                  <div className="h-px flex-1 bg-[var(--glass-border)]" />
                </div>

                {backfillStories.map((story) => (
                  <StoryCard
                    key={story.id}
                    story={story}
                    onOpenDetails={handleOpenDetails}
                    isSaved={savedStoryIds.includes(story.id)}
                    onToggleSave={handleToggleSave}
                    spoilerMasked={prefs.spoilerShield && isRecentSpoilerCandidate(story)}
                    nowTs={nowTs}
                  />
                ))}
              </>
            )}
          </>
        ) : (
          <div className="py-20 text-center text-[var(--text-secondary)] px-6">
            {currentBottomTab === "saved" ? (
              <>
                <Bookmark className="w-12 h-12 mx-auto opacity-40 mb-3" />
                <p className="text-base font-semibold text-[var(--text-primary)]">
                  עדיין לא שמרת כתבות
                </p>
                <p className="text-xs mt-1 max-w-xs mx-auto">
                  סמן כתבות למועדפים כדי לקרוא אותן מאוחר יותר בכל זמן שתרצה.
                </p>
              </>
            ) : (
              <>
                <Filter className="w-12 h-12 mx-auto opacity-40 mb-3" />
                <p className="text-base font-semibold text-[var(--text-primary)]">
                  לא נמצאו כתבות בסינון זה
                </p>
                <p className="text-xs mt-1">
                  נסה לבחור קטגוריה אחרת או לכבות את סינון &quot;מאומתים בלבד&quot;
                </p>
              </>
            )}
          </div>
        )}
      </div>

      <StoryDetailModal
        story={activeModalStory}
        initialArticle={activeModalArticle}
        onClose={() => {
          setActiveModalStory(null);
          setActiveModalArticle(null);
        }}
        isSaved={activeModalStory ? savedStoryIds.includes(activeModalStory.id) : false}
        onToggleSave={handleToggleSave}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onDwellComplete={handleDwellComplete}
        onExternalSourceClick={handleExternalSourceClick}
      />

      <BottomNav
        currentTab={currentBottomTab}
        onSelectTab={setCurrentBottomTab}
        savedCount={savedStoryIds.length}
      />
    </main>
  );
}
