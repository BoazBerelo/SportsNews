"use client";

import React from "react";
import { Newspaper, Zap, Sparkles, Bookmark } from "lucide-react";

interface BottomNavProps {
  /** Active feed view tab. */
  currentTab: "feed" | "breaking" | "stories" | "saved";
  /** Tab switch handler. */
  onSelectTab: (tab: "feed" | "breaking" | "stories" | "saved") => void;
  /** Number of locally saved bookmarks shown as a pill counter. */
  savedCount?: number;
}

/**
 * Floating Liquid Glass bottom navigation capsule preserving the 4 core views across Dark & Light themes.
 */
export const BottomNav: React.FC<BottomNavProps> = ({
  currentTab,
  onSelectTab,
  savedCount = 0,
}) => {
  return (
    <nav className="fixed bottom-3 left-3 right-3 z-40 max-w-lg mx-auto glass-nav rounded-2xl px-3 py-2 shadow-2xl">
      <div className="flex items-center justify-around">
        {/* 1. All Feed */}
        <button
          type="button"
          onClick={() => onSelectTab("feed")}
          className={`flex flex-col items-center justify-center gap-1 px-3 py-1.5 rounded-xl transition-all duration-200 ${
            currentTab === "feed"
              ? "text-[var(--accent)] font-bold bg-[var(--accent-soft)] border border-[var(--accent)]/30 shadow-sm scale-[1.03]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Newspaper className="w-5 h-5" />
          <span className="text-[11px] tracking-tight">כל הפיד</span>
        </button>

        {/* 2. Breaking News */}
        <button
          type="button"
          onClick={() => onSelectTab("breaking")}
          className={`flex flex-col items-center justify-center gap-1 px-3 py-1.5 rounded-xl transition-all duration-200 ${
            currentTab === "breaking"
              ? "text-amber-500 font-bold bg-amber-500/15 border border-amber-500/30 shadow-sm scale-[1.03]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Zap className="w-5 h-5" />
          <span className="text-[11px] tracking-tight">מבזקים</span>
        </button>

        {/* 3. In-Depth Stories / Magazine */}
        <button
          type="button"
          onClick={() => onSelectTab("stories")}
          className={`flex flex-col items-center justify-center gap-1 px-3 py-1.5 rounded-xl transition-all duration-200 ${
            currentTab === "stories"
              ? "text-[var(--accent)] font-bold bg-[var(--accent-soft)] border border-[var(--accent)]/30 shadow-sm scale-[1.03]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Sparkles className="w-5 h-5" />
          <span className="text-[11px] tracking-tight">סיפורי עומק</span>
        </button>

        {/* 4. Bookmarks / Saved */}
        <button
          type="button"
          onClick={() => onSelectTab("saved")}
          className={`flex flex-col items-center justify-center gap-1 px-3 py-1.5 rounded-xl transition-all duration-200 relative ${
            currentTab === "saved"
              ? "text-[var(--accent)] font-bold bg-[var(--accent-soft)] border border-[var(--accent)]/30 shadow-sm scale-[1.03]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Bookmark className="w-5 h-5" />
          <span className="text-[11px] tracking-tight">שמורים</span>
          {savedCount > 0 && (
            <span className="absolute top-1 right-2 w-4 h-4 rounded-full bg-[var(--accent)] text-slate-950 text-[9px] font-bold flex items-center justify-center">
              {savedCount}
            </span>
          )}
        </button>
      </div>
    </nav>
  );
};
