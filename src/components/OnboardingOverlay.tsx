"use client";

import React, { useState, useMemo } from "react";
import { Search, Plus, Check, Sparkles, Sun, Moon, X } from "lucide-react";
import {
  ENTITY_GROUP_LABELS,
  EntityGroup,
  searchCatalogEntities,
} from "@/lib/entityCatalog";
import { ThemeMode } from "@/lib/personalization";

interface OnboardingOverlayProps {
  /** Initial list of canonical catalog entity IDs selected by the user. */
  initialFollowedIds: string[];
  /** Initial list of custom Watchlist search strings. */
  initialWatchlistKeywords: string[];
  /** Active display theme so users can preview Dark/Light during onboarding. */
  theme: ThemeMode;
  /** Toggle between Midnight Dark and Warm Editorial Light. */
  onToggleTheme: () => void;
  /** Persist selected followed IDs and custom keywords and close overlay. */
  onComplete: (followedIds: string[], watchlistKeywords: string[]) => void;
  /** Skip onboarding directly to the agnostic default feed. */
  onSkip: () => void;
}

const GROUP_TABS: ("all" | EntityGroup)[] = [
  "all",
  "israeli-football",
  "european-football",
  "nba-basketball",
  "players-sports",
];

/**
 * Single-screen Liquid Glass Onboarding overlay letting new users pick clubs/stars
 * or add free-text Watchlist alerts in 10 seconds — or skip straight to the agnostic feed.
 */
export const OnboardingOverlay: React.FC<OnboardingOverlayProps> = ({
  initialFollowedIds,
  initialWatchlistKeywords,
  theme,
  onToggleTheme,
  onComplete,
  onSkip,
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>(initialFollowedIds);
  const [watchlist, setWatchlist] = useState<string[]>(initialWatchlistKeywords);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeGroup, setActiveGroup] = useState<"all" | EntityGroup>("all");

  const filteredEntities = useMemo(() => {
    const byQuery = searchCatalogEntities(searchQuery);
    if (activeGroup === "all" || searchQuery.trim().length > 0) return byQuery;
    return byQuery.filter((e) => e.group === activeGroup);
  }, [searchQuery, activeGroup]);

  const trimmedQuery = searchQuery.trim();
  const canAddCustomWatchlist =
    trimmedQuery.length >= 2 &&
    !watchlist.some((kw) => kw.toLowerCase() === trimmedQuery.toLowerCase());

  const toggleEntity = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleAddWatchlist = () => {
    if (!canAddCustomWatchlist) return;
    setWatchlist((prev) => [...prev, trimmedQuery]);
    setSearchQuery("");
  };

  const handleRemoveWatchlist = (kw: string) => {
    setWatchlist((prev) => prev.filter((item) => item !== kw));
  };

  const totalSelections = selectedIds.length + watchlist.length;

  return (
    <div className="fixed inset-0 z-50 h-[100dvh] w-full flex flex-col bg-[var(--canvas-bg)]/98 backdrop-blur-2xl">
      {/* Top Safe-Area Utility Bar: Brand + Theme Toggle + Prominent Skip */}
      <div className="shrink-0 glass-header border-b border-[var(--glass-border)] px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-3">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-[#0284C7] to-[#38BDF8] flex items-center justify-center text-white font-black text-sm shadow-md">
              SP
            </div>
            <span className="font-bold text-base tracking-tight text-[var(--text-primary)] font-serif">
              SportPulse
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="החלף מצב תצוגה"
              className="p-2 rounded-xl glass-card text-[var(--text-secondary)] hover:text-[var(--accent)] transition"
            >
              {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onSkip}
              className="px-3.5 py-2 rounded-xl glass-card text-xs font-bold text-[var(--text-primary)] hover:border-[var(--accent)] transition"
            >
              דלג — הראה לי את המיטב
            </button>
          </div>
        </div>
      </div>

      {/* Scrollable Middle Region (WHY: avoiding fixed inside backdrop-filter fixes iOS Safari mid-screen CTA bug) */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4">
        <div className="max-w-2xl mx-auto">
          {/* Hero Heading */}
          <div className="mb-5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] mb-2.5">
              <Sparkles className="w-3.5 h-3.5" />
              <span>ללא כפילויות • אגנוסטי כברירת מחדל</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-[var(--text-primary)] leading-tight">
              בנה את הפיד שלך ב-10 שניות
            </h2>
            <p className="mt-1.5 text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed">
              בחר קבוצות, שחקנים או ענפים שמעניינים אותך — או הוסף מעקב חופשי בטקסט. אפשר לדלג בכל רגע, והמנוע ילמד מה מעניין אותך.
            </p>
          </div>

          {/* Smart Search + Custom Keyword Watchlist */}
          <div className="glass-card rounded-2xl p-2 flex items-center gap-2 mb-4">
            <Search className="w-4 h-4 text-[var(--text-secondary)] mr-2 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canAddCustomWatchlist && filteredEntities.length === 0) {
                  e.preventDefault();
                  handleAddWatchlist();
                }
              }}
              placeholder="חפש קבוצה, ליגה או שחקן (למשל: בארסה, ספרס, אבדיה, אוסקר גלוך)..."
              className="w-full bg-transparent text-xs sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none py-1.5"
            />
            {canAddCustomWatchlist && (
              <button
                type="button"
                onClick={handleAddWatchlist}
                className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[var(--accent)] text-slate-950 text-[11px] font-bold hover:opacity-90 transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>מעקב חופשי</span>
              </button>
            )}
          </div>

          {/* Active Custom Watchlist Chips */}
          {watchlist.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 mb-4">
              <span className="text-[11px] text-[var(--text-secondary)] font-medium ml-1">
                מעקב חופשי:
              </span>
              {watchlist.map((kw) => (
                <span
                  key={kw}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/30"
                >
                  <span>{kw}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveWatchlist(kw)}
                    aria-label={`הסר ${kw}`}
                    className="hover:opacity-75"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Group Filter Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-2 mb-3">
            {GROUP_TABS.map((grp) => {
              const active = activeGroup === grp;
              return (
                <button
                  key={grp}
                  type="button"
                  onClick={() => setActiveGroup(grp)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition ${
                    active
                      ? "bg-[var(--accent)] text-slate-950 font-bold"
                      : "glass-card text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {ENTITY_GROUP_LABELS[grp]}
                </button>
              );
            })}
          </div>

          {/* Bento Entity Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pb-2">
            {filteredEntities.map((entity) => {
              const isSelected = selectedIds.includes(entity.id);
              return (
                <button
                  key={entity.id}
                  type="button"
                  onClick={() => toggleEntity(entity.id)}
                  className={`p-3 rounded-2xl text-right transition flex items-center justify-between gap-2 border ${
                    isSelected
                      ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)] shadow-sm"
                      : "glass-card text-[var(--text-primary)] hover:border-[var(--accent)]/50"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-bold truncate">{entity.labelHe}</div>
                    <div className="text-[10px] text-[var(--text-secondary)] truncate">
                      {ENTITY_GROUP_LABELS[entity.group]}
                    </div>
                  </div>
                  <span
                    className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                      isSelected
                        ? "bg-[var(--accent)] border-[var(--accent)] text-slate-950"
                        : "border-[var(--glass-border)] text-transparent"
                    }`}
                  >
                    <Check className="w-3 h-3" />
                  </span>
                </button>
              );
            })}
          </div>

          {filteredEntities.length === 0 && (
            <div className="glass-card rounded-2xl p-6 text-center mt-2">
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                לא נמצאה התאמה ישירה בקטלוג עבור &quot;{trimmedQuery}&quot;
              </p>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                לחץ על &quot;מעקב חופשי&quot; למעלה כדי לסנן את הפיד לפי מילת המפתח הזו בכל האשכולות הקיימים.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Anchored Footer CTA */}
      <div className="shrink-0 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] glass-header border-t border-[var(--glass-border)]">
        <div className="max-w-2xl mx-auto flex items-center gap-3">
          <button
            type="button"
            onClick={() => onComplete(selectedIds, watchlist)}
            className="w-full py-3 rounded-2xl bg-[var(--accent)] text-slate-950 font-extrabold text-sm shadow-lg hover:opacity-95 transition active:scale-[0.99]"
          >
            {totalSelections > 0
              ? `בנה את הפיד שלי (${totalSelections})`
              : "המשך לפיד מאוזן (ללא סינון)"}
          </button>
        </div>
      </div>
    </div>
  );
};
