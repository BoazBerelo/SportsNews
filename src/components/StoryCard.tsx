"use client";

import React, { useState } from "react";
import { Story, SourceArticle } from "@/types/story";
import { formatRelativeHebrewTime } from "@/lib/storyFilters";
import {
  Layers,
  Clock,
  Sparkles,
  ChevronLeft,
  BookOpen,
  Bookmark,
  ShieldCheck,
  ShieldAlert,
  Lock,
} from "lucide-react";

interface StoryCardProps {
  /** Clustered Story object rendered in this card. */
  story: Story;
  /** Open the Story-Safe Reader modal focused on a specific source article. */
  onOpenDetails: (story: Story, selectedArticle: SourceArticle) => void;
  /** True when the user bookmarked this story locally. */
  isSaved?: boolean;
  /** Bookmark toggle handler. */
  onToggleSave?: (storyId: string) => void;
  /** True when Spoiler Shield should frost recent <12h result cards until tapped. */
  spoilerMasked?: boolean;
  /** Live current epoch timestamp from parent to compute dynamic relative time. */
  nowTs?: number | null;
}

const SOURCE_BADGE_COLORS: Record<string, string> = {
  sport5: "bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/30",
  one: "bg-red-500/15 text-red-600 dark:text-red-300 border-red-500/30",
  theathletic: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  marca: "bg-orange-500/15 text-orange-600 dark:text-orange-300 border-orange-500/30",
  espn: "bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30",
  bbc: "bg-yellow-500/15 text-yellow-700 dark:text-yellow-300 border-yellow-500/30",
  guardian: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30",
  footballlondon: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
  skysports: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30",
  cartilage: "bg-slate-500/15 text-slate-700 dark:text-slate-200 border-slate-500/30",
  walla: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
  ynet: "bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/30",
  eurohoops: "bg-amber-600/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  yahoonba: "bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30",
  realgm: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
};

/**
 * Dual-theme Liquid Glass Bento story card showing unified headline, factual source verification
 * badges, grounded TL;DR preview, optional Spoiler Shield blur, and source perspective tabs.
 */
export const StoryCard: React.FC<StoryCardProps> = ({
  story,
  onOpenDetails,
  isSaved = false,
  onToggleSave,
  spoilerMasked = false,
  nowTs = null,
}) => {
  const [selectedSourceIndex, setSelectedSourceIndex] = useState(0);
  const [spoilerRevealed, setSpoilerRevealed] = useState(false);

  const currentArticle = story.articles[selectedSourceIndex] || story.articles[0];
  const isMultiSource = story.articles.length > 1;
  const indepCount = story.independentSourceCount || story.articles.length;
  const hasPaywalledSource = story.articles.some((a) => a.isPaywalled === true);
  const isMasked = spoilerMasked && !spoilerRevealed;
  const wordCount = currentArticle?.wordCount || story.wordCount;

  return (
    <article className="group relative glass-card rounded-2xl overflow-hidden transition-all duration-300 hover:border-[var(--accent)]/60 shadow-lg mb-4">
      {/* Media & Top Factual Badges Section */}
      <div
        className="relative h-48 sm:h-52 w-full overflow-hidden bg-slate-900/50 cursor-pointer"
        onClick={() => onOpenDetails(story, currentArticle)}
      >
        {/* WHY: object-top prevents slicing off players' or coaches' heads on portrait photos */}
        <img
          src={story.imageUrl || "/default-story-bg.jpg"}
          alt={story.headline}
          onError={(e) => {
            e.currentTarget.src = "/default-story-bg.jpg";
          }}
          className={`w-full h-full object-cover object-top transition-transform duration-500 group-hover:scale-105 ${
            isMasked ? "blur-md scale-105" : ""
          }`}
          loading="lazy"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-black/50" />

        {/* Top Badges */}
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {story.competitionBadge && (
              <span className="text-[11px] font-semibold bg-black/70 backdrop-blur-md text-slate-100 px-2.5 py-1 rounded-full border border-white/15">
                {story.competitionBadge}
              </span>
            )}
            {story.storyType === "story" ? (
              <span className="text-[10px] font-bold bg-[#38BDF8] text-slate-950 px-2 py-0.5 rounded-full flex items-center gap-1 shadow-sm">
                <Sparkles className="w-2.5 h-2.5" />
                מגזין עומק
              </span>
            ) : (
              <span className="text-[10px] font-bold bg-rose-500/90 text-white px-2 py-0.5 rounded-full">
                מבזק
              </span>
            )}
            {hasPaywalledSource && (
              <span className="text-[10px] font-bold bg-amber-500/90 text-slate-950 px-2 py-0.5 rounded-full flex items-center gap-1">
                <Lock className="w-2.5 h-2.5" />
                למנויים
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <div className="flex items-center gap-1 bg-black/65 backdrop-blur-md px-2 py-1 rounded-full text-[11px] text-slate-200 border border-white/15">
              <Clock className="w-3 h-3 text-[#38BDF8]" />
              <span>{formatRelativeHebrewTime(story.pubDateTimestamp, story.updatedAt, nowTs)}</span>
            </div>
            {onToggleSave && (
              <button
                type="button"
                aria-label={isSaved ? "הסר מהשמורים" : "שמור כתבה"}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSave(story.id);
                }}
                className={`p-1.5 rounded-full backdrop-blur-md border transition ${
                  isSaved
                    ? "bg-[#38BDF8] text-slate-950 border-[#38BDF8] shadow-sm"
                    : "bg-black/65 text-slate-200 border-white/15 hover:text-[#38BDF8]"
                }`}
              >
                <Bookmark className={`w-3.5 h-3.5 ${isSaved ? "fill-current" : ""}`} />
              </button>
            )}
          </div>
        </div>

        {/* Bottom-right Factual Multi-Source Consensus Pill */}
        <div className="absolute bottom-3 right-3 left-3 flex items-center justify-between gap-2">
          {indepCount >= 2 ? (
            <div className="inline-flex items-center gap-1.5 bg-slate-950/85 backdrop-blur-md text-emerald-300 px-2.5 py-1 rounded-full border border-emerald-400/35 text-[11px] font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>אומת ב-{indepCount} מקורות</span>
            </div>
          ) : (
            <span />
          )}

          {isMultiSource && (
            <span className="inline-flex items-center gap-1 bg-slate-950/80 backdrop-blur-md text-[#38BDF8] px-2.5 py-0.5 rounded-full border border-[#38BDF8]/30 text-[10px] font-semibold">
              <Layers className="w-3 h-3" />
              <span>{story.articles.length} זוויות</span>
            </span>
          )}
        </div>
      </div>

      {/* Main Card Body */}
      <div className="p-4 sm:p-5 relative">
        {isMasked ? (
          <div className="rounded-xl p-4 bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-center space-y-2.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--accent)]">
              <ShieldAlert className="w-4 h-4" />
              <span>מגן ספוילרים פעיל (תוצאה/דיווח מה-12 שע׳ האחרונות)</span>
            </div>
            <p className="text-[11px] text-[var(--text-secondary)]">
              הכותרת והתקציר מוסתרים כדי לא לחשוף את תוצאת המשחק.
            </p>
            <button
              type="button"
              onClick={() => setSpoilerRevealed(true)}
              className="px-3.5 py-1.5 rounded-xl bg-[var(--accent)] text-slate-950 text-xs font-bold hover:opacity-90 transition"
            >
              חשוף כתבה בכל זאת
            </button>
          </div>
        ) : (
          <>
            <h2
              className="text-lg sm:text-xl font-bold text-[var(--text-primary)] tracking-tight leading-snug hover:text-[var(--accent)] transition-colors cursor-pointer"
              onClick={() => onOpenDetails(story, currentArticle)}
            >
              {story.headline}
            </h2>

            {Array.isArray(story.tldrBullets) && story.tldrBullets.length > 0 ? (
              <ul className="mt-2 space-y-1 text-xs sm:text-[13px] text-[var(--text-secondary)] leading-relaxed">
                {story.tldrBullets.slice(0, 2).map((bullet, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <span className="text-[var(--accent)] font-bold">•</span>
                    <span className="line-clamp-1">{bullet}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed line-clamp-2">
                {story.summary}
              </p>
            )}
          </>
        )}

        {/* Source Perspective Tabs (Hidden while Spoiler Shield covers the card) */}
        {!isMasked && isMultiSource ? (
          <div className="mt-4 pt-3 border-t border-[var(--glass-border)]">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1">
              {story.articles.map((article, idx) => {
                const isSelected = idx === selectedSourceIndex;
                return (
                  <button
                    key={article.id || article.sourceId + idx}
                    type="button"
                    onClick={() => setSelectedSourceIndex(idx)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all border ${
                      isSelected
                        ? "bg-[var(--accent)] text-slate-950 border-[var(--accent)] font-bold shadow-sm"
                        : "glass-pill hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {article.sourceName}
                    {article.isPaywalled ? " 🔒" : ""}
                  </button>
                );
              })}
            </div>

            <div
              onClick={() => onOpenDetails(story, currentArticle)}
              className="mt-2.5 p-3 rounded-xl bg-[var(--glass-subtle)] border border-[var(--glass-border)] hover:border-[var(--accent)]/50 cursor-pointer transition-all"
            >
              <div className="flex items-center justify-between text-[11px] mb-1.5">
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] font-bold ${
                    SOURCE_BADGE_COLORS[currentArticle.sourceId] ||
                    "bg-slate-500/15 text-[var(--text-secondary)] border-[var(--glass-border)]"
                  }`}
                >
                  {currentArticle.sourceName}
                </span>
                <span className="text-[var(--text-secondary)]">
                  {currentArticle.author ? `${currentArticle.author} • ` : ""}
                  {currentArticle.publishedAt}
                </span>
              </div>

              {/* WHY: Keep main Hebrew feed cards strictly in Hebrew (A2); foreign-language articles open in the reader modal. */}
              {currentArticle.sourceLang === "en" || currentArticle.sourceLang === "es" ? (
                <p className="text-xs text-[var(--text-secondary)]">
                  סיקור בינלאומי מאת {currentArticle.sourceName} — לחץ לקריאה ותרגום במודאל
                </p>
              ) : (
                <>
                  <h4
                    className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] line-clamp-2"
                    dir="rtl"
                  >
                    {currentArticle.headline}
                  </h4>

                  <p className="mt-1 text-xs text-[var(--text-secondary)] line-clamp-2" dir="rtl">
                    {currentArticle.excerpt}
                  </p>
                </>
              )}
            </div>
          </div>
        ) : (
          !isMasked &&
          currentArticle && (
            <div className="mt-3 pt-2.5 border-t border-[var(--glass-border)] flex items-center justify-between text-[11px]">
              <div className="flex items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] font-bold ${
                    SOURCE_BADGE_COLORS[currentArticle.sourceId] ||
                    "bg-slate-500/15 text-[var(--text-secondary)] border-[var(--glass-border)]"
                  }`}
                >
                  {currentArticle.sourceName}
                </span>
                <span className="text-[var(--text-secondary)]">
                  {currentArticle.author ? `${currentArticle.author} • ` : ""}
                  {currentArticle.publishedAt}
                </span>
              </div>
              {wordCount && wordCount > 0 ? (
                <span className="text-[var(--text-secondary)]">{wordCount} מילים</span>
              ) : null}
            </div>
          )
        )}

        {/* Card Footer */}
        <div className="mt-3.5 pt-2.5 border-t border-[var(--glass-border)] flex items-center justify-between">
          <button
            type="button"
            onClick={() => onOpenDetails(story, currentArticle)}
            className="flex items-center gap-1.5 text-xs font-bold text-[var(--accent)] hover:opacity-80 transition"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>{isMultiSource ? "לסיכום TL;DR וזוויות" : "לקריאה וסיכום TL;DR"}</span>
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>

          <span className="text-[11px] text-[var(--text-secondary)]">
            {story.originSourceName
              ? `מקור ראשון: ${story.originSourceName}`
              : `${story.readingTimeMinutes || 2} דק׳ קריאה`}
          </span>
        </div>
      </div>
    </article>
  );
};
