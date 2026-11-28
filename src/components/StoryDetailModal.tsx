"use client";

import React, { useState, useEffect, useRef } from "react";
import { Story, SourceArticle } from "@/types/story";
import {
  ArrowRight,
  Clock,
  Sparkles,
  BookOpen,
  ExternalLink,
  X,
  Bookmark,
  Sun,
  Moon,
  ShieldCheck,
  Flag,
  Check,
  Lock,
} from "lucide-react";
import { StoryReportReason, ThemeMode } from "@/lib/personalization";

interface StoryDetailModalProps {
  /** Active story cluster open in the reader modal (null when closed). */
  story: Story | null;
  /** Optional initial publisher tab highlighted by the caller. */
  initialArticle: SourceArticle | null;
  /** Close handler. */
  onClose: () => void;
  /** Bookmark state & toggle callback. */
  isSaved?: boolean;
  onToggleSave?: (storyId: string) => void;
  /** Current theme & toggle callback inside reader header. */
  theme?: ThemeMode;
  onToggleTheme?: () => void;
  /** Invoked when the reader stays open >= 15s (implicit personalization +2 signal). */
  onDwellComplete?: (story: Story) => void;
  /** Invoked when the user clicks out to the original publisher (+4 signal). */
  onExternalSourceClick?: (story: Story) => void;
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
};

const REPORT_REASONS: { id: StoryReportReason; label: string }[] = [
  { id: "duplicate", label: "כפילות בפיד" },
  { id: "wrong_merge", label: "אוחד בטעות" },
  { id: "wrong_tag", label: "תגית/ליגה שגויה" },
];

const FEEDBACK_REPORTS_KEY = "sportpulse_feedback_reports_v1";

/**
 * Store-Safe Dual-Theme Reader Modal presenting Grounded `TL;DR` synthesis, factual source
 * tier indicators, multi-source perspective switching, >=15s dwell tracking, and local
 * merge/tag error reporting to feed future Golden Tests.
 */
export const StoryDetailModal: React.FC<StoryDetailModalProps> = ({
  story,
  initialArticle,
  onClose,
  isSaved = false,
  onToggleSave,
  theme = "dark",
  onToggleTheme,
  onDwellComplete,
  onExternalSourceClick,
}) => {
  const [activeTabIdx, setActiveTabIdx] = useState(0);
  const [showReportMenu, setShowReportMenu] = useState(false);
  const [reportedReason, setReportedReason] = useState<StoryReportReason | null>(null);
  const openedAtRef = useRef<number>(0);

  useEffect(() => {
    setShowReportMenu(false);
    setReportedReason(null);
    if (!story) return;

    openedAtRef.current = Date.now();
    if (initialArticle) {
      const idx = story.articles.findIndex(
        (a) =>
          (a.id && initialArticle.id && a.id === initialArticle.id) ||
          (a.sourceId === initialArticle.sourceId && a.headline === initialArticle.headline)
      );
      setActiveTabIdx(idx >= 0 ? idx : 0);
    } else {
      setActiveTabIdx(0);
    }

    // WHY: Record implicit engagement (+2) only when dwell exceeds 15s, ignoring <3s accidental taps.
    return () => {
      if (!openedAtRef.current) return;
      const elapsed = Date.now() - openedAtRef.current;
      if (elapsed >= 15000) {
        onDwellComplete?.(story);
      }
    };
  }, [story, initialArticle, onDwellComplete]);

  if (!story) return null;

  const currentArticle = story.articles[activeTabIdx] || story.articles[0];
  const isForeignLang =
    currentArticle.sourceLang === "en" || currentArticle.sourceLang === "es";
  const indepCount = story.independentSourceCount || story.articles.length;

  const paragraphs =
    currentArticle.contentParagraphs && currentArticle.contentParagraphs.length > 0
      ? currentArticle.contentParagraphs
      : currentArticle.excerpt
      ? [currentArticle.excerpt]
      : [story.summary];

  const handleSubmitReport = (reason: StoryReportReason) => {
    try {
      const raw = localStorage.getItem(FEEDBACK_REPORTS_KEY);
      const prev = raw ? JSON.parse(raw) : [];
      const next = [
        ...(Array.isArray(prev) ? prev : []),
        {
          storyId: story.id,
          headline: story.headline,
          category: story.category,
          reason,
          reportedAt: Date.now(),
        },
      ].slice(-50);
      localStorage.setItem(FEEDBACK_REPORTS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage write errors
    }
    setReportedReason(reason);
    setShowReportMenu(false);
  };

  const renderTierLabel = (art: SourceArticle): string | null => {
    if (art.isPaywalled) return "🔒 מקור למנויים";
    if (art.sourceTier === "opinion") return "טור דעה / פרשנות";
    return null;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-3xl h-full sm:h-[94vh] bg-[var(--canvas-bg)] sm:rounded-3xl border border-[var(--glass-border)] overflow-hidden flex flex-col shadow-2xl">
        {/* Top Sticky Reader Header */}
        <div className="sticky top-0 z-30 glass-header px-4 sm:px-6 py-3 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] transition active:scale-95"
          >
            <ArrowRight className="w-4 h-4 text-[var(--accent)]" />
            <span>חזרה לפיד</span>
          </button>

          {story.articles.length > 1 && (
            <div className="hidden sm:flex items-center gap-1 glass-card p-1 rounded-xl">
              {story.articles.map((art, idx) => (
                <button
                  key={art.id || art.sourceId + idx}
                  type="button"
                  onClick={() => setActiveTabIdx(idx)}
                  className={`px-2.5 py-1 text-xs rounded-lg font-medium transition ${
                    activeTabIdx === idx
                      ? "bg-[var(--accent)] text-slate-950 font-bold shadow-sm"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {art.sourceName}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-semibold text-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-0.5 rounded-full border border-[var(--accent)]/25">
              {story.categoryLabel}
            </span>
            {onToggleTheme && (
              <button
                type="button"
                onClick={onToggleTheme}
                aria-label="החלף מצב תצוגה"
                className="p-1.5 rounded-full glass-card text-[var(--text-secondary)] hover:text-[var(--accent)] transition"
              >
                {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            )}
            {onToggleSave && (
              <button
                type="button"
                aria-label={isSaved ? "הסר מהשמורים" : "שמור כתבה"}
                onClick={() => onToggleSave(story.id)}
                className={`p-1.5 rounded-full border transition ${
                  isSaved
                    ? "bg-[var(--accent)] text-slate-950 border-[var(--accent)]"
                    : "glass-card text-[var(--text-secondary)] hover:text-[var(--accent)]"
                }`}
              >
                <Bookmark className={`w-4 h-4 ${isSaved ? "fill-current" : ""}`} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="סגור"
              className="p-1.5 rounded-full glass-card text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Reader Body */}
        <div className="overflow-y-auto flex-1 px-4 sm:px-10 py-6 space-y-5">
          {/* Hero Banner */}
          <div className="relative h-56 sm:h-72 w-full rounded-2xl overflow-hidden shadow-xl bg-slate-900">
            {/* WHY: object-top keeps faces and heads intact on vertical/square hero crops */}
            <img
              src={story.imageUrl || "/default-story-bg.jpg"}
              alt={story.headline}
              onError={(e) => {
                e.currentTarget.src = "/default-story-bg.jpg";
              }}
              className="w-full h-full object-cover object-top"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />

            <div className="absolute bottom-4 right-4 left-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold bg-[#38BDF8] text-slate-950 px-2.5 py-1 rounded-full">
                  {story.competitionBadge || story.categoryLabel}
                </span>
                {indepCount >= 2 && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold bg-black/70 text-emerald-300 px-2.5 py-1 rounded-full border border-emerald-400/35">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>אומת ב-{indepCount} מקורות עצמאיים</span>
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-200 mt-2 line-clamp-1">
                {story.imageCaption || story.headline}
              </p>
            </div>
          </div>

          {/* Grounded Store-Safe TL;DR Synthesis Box */}
          <section
            aria-label="השורה התחתונה TL;DR"
            className="p-4 sm:p-5 rounded-2xl glass-card border-[var(--accent)]/30"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-2 text-[var(--accent)] font-extrabold text-xs uppercase tracking-wider">
                <Sparkles className="w-4 h-4" />
                <span>השורה התחתונה (TL;DR)</span>
              </div>
              {story.originSourceName && (
                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                  מקור ראשוני: {story.originSourceName}
                </span>
              )}
            </div>

            {Array.isArray(story.tldrBullets) && story.tldrBullets.length > 0 ? (
              <ul className="space-y-2 text-sm text-[var(--text-primary)] leading-relaxed">
                {story.tldrBullets.map((bullet, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      {idx + 1}
                    </span>
                    <span>{bullet}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm sm:text-base text-[var(--text-primary)] leading-relaxed">
                {story.summary}
              </p>
            )}
          </section>

          {/* Multi-Source Angle Selector */}
          {story.articles.length > 1 && (
            <div>
              <div className="text-xs font-semibold text-[var(--text-secondary)] mb-2">
                זוויות סיקור ({story.articles.length} מקורות):
              </div>
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                {story.articles.map((art, idx) => {
                  const isActive = activeTabIdx === idx;
                  return (
                    <button
                      key={art.id || art.sourceId + idx}
                      type="button"
                      onClick={() => setActiveTabIdx(idx)}
                      className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all border flex items-center gap-1.5 ${
                        isActive
                          ? "bg-[var(--accent)] text-slate-950 border-[var(--accent)] font-bold shadow-sm"
                          : "glass-card text-[var(--text-primary)] hover:border-[var(--accent)]/50"
                      }`}
                    >
                      <span>{art.sourceName}</span>
                      {art.isPaywalled && <Lock className="w-3 h-3" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Selected Publisher Perspective Container */}
          <article className="p-5 sm:p-7 rounded-2xl glass-card shadow-md">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)] pb-3 mb-4 border-b border-[var(--glass-border)]">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded border text-[11px] font-bold ${
                    SOURCE_BADGE_COLORS[currentArticle.sourceId] ||
                    "bg-slate-500/15 text-[var(--text-secondary)] border-[var(--glass-border)]"
                  }`}
                >
                  {currentArticle.sourceName}
                </span>
                {renderTierLabel(currentArticle) && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--verified-bg)] text-[var(--verified)]">
                    {renderTierLabel(currentArticle)}
                  </span>
                )}
                {currentArticle.author && <span>• כתב: {currentArticle.author}</span>}
              </div>

              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>פורסם ב-{currentArticle.publishedAt}</span>
                {currentArticle.wordCount ? (
                  <span>• {currentArticle.wordCount} מילים</span>
                ) : null}
              </div>
            </div>

            <h1
              className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] mb-4 leading-snug tracking-tight"
              dir={isForeignLang ? "ltr" : "rtl"}
            >
              {currentArticle.headline}
            </h1>

            {currentArticle.takeaway && (
              <div className="mb-5 p-3.5 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-xs sm:text-sm text-[var(--accent)]">
                <span className="font-bold">דגש הסיקור: </span>
                {currentArticle.takeaway}
              </div>
            )}

            <div
              className="space-y-4 text-sm sm:text-base text-[var(--text-primary)] leading-relaxed"
              dir={isForeignLang ? "ltr" : "rtl"}
            >
              {paragraphs.map((para, idx) => (
                <p key={idx} className="text-justify leading-7 sm:leading-8">
                  {para}
                </p>
              ))}
            </div>

            {/* Footer: External Original Link + Feedback Report Trigger */}
            <div className="mt-8 pt-4 border-t border-[var(--glass-border)] flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="flex items-center gap-1.5 text-[var(--accent)] font-semibold">
                <BookOpen className="w-3.5 h-3.5" />
                <span>תמצית בטוחה + קרדיט מלא למקור</span>
              </span>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setShowReportMenu((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-amber-500 transition"
                >
                  <Flag className="w-3 h-3" />
                  <span>דווח על טעות באיחוד/תגית</span>
                </button>

                {currentArticle.originalUrl && (
                  <a
                    href={currentArticle.originalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => onExternalSourceClick?.(story)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[var(--accent)] text-slate-950 font-bold text-xs hover:opacity-90 transition"
                  >
                    <span>לכתבה המלאה במקור</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            </div>

            {/* Inline Report Reason Picker */}
            {showReportMenu && (
              <div className="mt-3 p-3 rounded-xl glass-pill flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                  מה לא תקין בכרטיסייה הזו? (נשמר לשיפור ה-Golden Tests):
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {REPORT_REASONS.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => handleSubmitReport(r.id)}
                      className="px-2.5 py-1 rounded-lg glass-card text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)] transition"
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {reportedReason && (
              <div className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--verified-bg)] text-[var(--verified)] text-xs font-bold">
                <Check className="w-3.5 h-3.5" />
                <span>תודה! הדיווח נשמר לשיפור דיוק האיחוד.</span>
              </div>
            )}
          </article>
        </div>
      </div>
    </div>
  );
};
