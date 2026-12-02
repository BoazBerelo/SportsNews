"use client";

import React from "react";
import { RefreshCw, Sun, Moon, SlidersHorizontal } from "lucide-react";
import { ThemeMode } from "@/lib/personalization";

interface HeaderProps {
  /** Relative status text shown under the SportPulse brand. */
  lastUpdatedText: string;
  /** True when the backend crawl is older than 60 minutes (renders amber status dot). */
  isSyncStale?: boolean;
  /** True while manual feed refresh is in flight. */
  isRefreshing: boolean;
  /** Manual refresh handler. */
  onRefresh: () => void;
  /** Active display theme ("dark" | "light"). */
  theme: ThemeMode;
  /** Toggle between Midnight Dark and Warm Editorial Light. */
  onToggleTheme: () => void;
  /** Open the 1-screen Onboarding & Personalization overlay. */
  onOpenOnboarding: () => void;
  /** Count of followed entities + custom watchlist terms. */
  followedCount: number;
}

/**
 * Sticky Liquid Glass top bar housing SportPulse branding, live pulse indicator,
 * instant Dark/Light theme toggle, Personalization editor button, and refresh action.
 */
export const Header: React.FC<HeaderProps> = ({
  lastUpdatedText,
  isSyncStale = false,
  isRefreshing,
  onRefresh,
  theme,
  onToggleTheme,
  onOpenOnboarding,
  followedCount,
}) => {
  return (
    <header className="sticky top-0 z-40 glass-header px-4 py-3 transition-all">
      <div className="flex items-center justify-between gap-2">
        {/* Brand & Live Status */}
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-[#0284C7] via-[#0EA5E9] to-[#38BDF8] p-0.5 shadow-md flex items-center justify-center">
            <div className="w-full h-full bg-[var(--canvas-bg)] rounded-[10px] flex items-center justify-center">
              <span className="text-[var(--accent)] font-black text-base tracking-wider">SP</span>
            </div>
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <h1 className="text-xl font-bold tracking-tight text-[var(--text-primary)] font-serif">
                SportPulse
              </h1>
              <span className="text-[10px] uppercase tracking-wider font-semibold bg-[var(--accent-soft)] text-[var(--accent)] px-1.5 py-0.5 rounded border border-[var(--accent)]/30">
                2.1
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] flex items-center gap-1.5">
              <span>{isSyncStale ? "סנכרון מושהה" : "איחוד ספורט חי"}</span>
              <span
                data-sync-stale={isSyncStale ? "true" : "false"}
                className={`inline-block w-1.5 h-1.5 rounded-full ${
                  isSyncStale ? "bg-amber-400" : "bg-emerald-500 animate-pulse"
                }`}
              />
              <span>{lastUpdatedText}</span>
            </p>
          </div>
        </div>

        {/* Action Controls: Theme Toggle + Personalize + Refresh */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="החלף מצב תצוגה"
            title={theme === "dark" ? "עבור למצב בהיר" : "עבור למצב כהה"}
            className="p-2 rounded-xl glass-card text-[var(--text-secondary)] hover:text-[var(--accent)] transition active:scale-95"
          >
            {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={onOpenOnboarding}
            aria-label="התאמת פיד וקבוצות"
            title="התאמה אישית ובחירת קבוצות"
            className="relative p-2 rounded-xl glass-card text-[var(--text-secondary)] hover:text-[var(--accent)] transition active:scale-95"
          >
            <SlidersHorizontal className="w-4 h-4" />
            {followedCount > 0 && (
              <span className="absolute -top-1 -left-1 min-w-4 h-4 px-1 rounded-full bg-[var(--accent)] text-slate-950 text-[9px] font-bold flex items-center justify-center">
                {followedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            aria-busy={isRefreshing}
            aria-label="רענן נתונים"
            title="רענן נתונים"
            className={`p-2 rounded-xl glass-card transition active:scale-95 disabled:opacity-70 ${
              isRefreshing
                ? "text-[var(--accent)] border-[var(--accent)]/50"
                : "text-[var(--text-secondary)] hover:text-[var(--accent)]"
            }`}
          >
            <RefreshCw
              className={`w-4 h-4 ${isRefreshing ? "animate-spin text-[var(--accent)]" : ""}`}
            />
          </button>
        </div>
      </div>
    </header>
  );
};
