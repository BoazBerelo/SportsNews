"use client";

import React, { useState } from "react";
import { Story } from "@/types/story";
import {
  Sparkles,
  SlidersHorizontal,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  Check,
  X,
} from "lucide-react";

interface BentoPulseRowProps {
  /** Top 3-5 stories feeding the text-based Daily Pulse summary tile. */
  pulseStories: Story[];
  /** Number of followed entities + custom watchlist terms. */
  followedCount: number;
  /** Active spoiler shield flag hiding recent <12h scores/results. */
  spoilerShield: boolean;
  /** Callback when user clicks a Daily Pulse headline to open the reader modal. */
  onOpenStory: (story: Story) => void;
  /** Toggle Spoiler Shield on/off. */
  onToggleSpoilerShield: () => void;
  /** Open the 1-screen Onboarding/Personalization editor. */
  onOpenOnboarding: () => void;
  /** Optional subtle on-device implicit suggestion banner after sustained reading. */
  implicitSuggestion: { id: string; label: string; score: number } | null;
  /** Pin the implicitly detected club/athlete to followed interests. */
  onAcceptSuggestion: (id: string) => void;
  /** Dismiss the suggestion for 30 days. */
  onDismissSuggestion: (id: string) => void;
}

/**
 * Top Asymmetric Liquid Glass Bento row:
 * 1) Daily Pulse text brief (top 3-5 verified headlines)
 * 2) Subtle Implicit Learning suggestion OR Personalization + Spoiler Shield quick controls.
 */
export const BentoPulseRow: React.FC<BentoPulseRowProps> = ({
  pulseStories,
  followedCount,
  spoilerShield,
  onOpenStory,
  onToggleSpoilerShield,
  onOpenOnboarding,
  implicitSuggestion,
  onAcceptSuggestion,
  onDismissSuggestion,
}) => {
  const [expandedPulse, setExpandedPulse] = useState(false);
  const topDigest = pulseStories.slice(0, expandedPulse ? 5 : 2);

  if (pulseStories.length === 0 && !implicitSuggestion) return null;

  return (
    <section
      aria-label="בנטו פולס והתאמה אישית"
      className="px-4 mt-2 mb-3 grid grid-cols-1 sm:grid-cols-12 gap-2.5"
    >
      {/* Card A: Daily Pulse (MVP text digest) */}
      <div className="sm:col-span-7 glass-card rounded-2xl p-3.5 flex flex-col justify-between">
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-1.5 text-xs font-extrabold text-[var(--accent)]">
              <Sparkles className="w-3.5 h-3.5" />
              <span>הדיילי פולס • קצר ולעניין</span>
            </div>
            {pulseStories.length > 2 && (
              <button
                type="button"
                onClick={() => setExpandedPulse((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition"
              >
                <span>{expandedPulse ? "פחות" : `כל ${Math.min(5, pulseStories.length)} הכותרות`}</span>
                {expandedPulse ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            )}
          </div>

          <ul className="space-y-1.5">
            {topDigest.map((st, idx) => (
              <li key={st.id}>
                <button
                  type="button"
                  onClick={() => onOpenStory(st)}
                  className="w-full text-right group flex items-start gap-2 py-0.5"
                >
                  <span className="text-[11px] font-bold text-[var(--accent)] shrink-0 mt-0.5">
                    0{idx + 1}
                  </span>
                  <span className="text-xs font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)] line-clamp-1 transition">
                    {st.headline}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Card B: Implicit Personalization Card OR Hub Control Tile */}
      <div className="sm:col-span-5 glass-card rounded-2xl p-3.5 flex flex-col justify-between">
        {implicitSuggestion ? (
          <div className="flex flex-col justify-between h-full gap-2.5">
            <div>
              <span className="inline-block text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] mb-1.5">
                למידה סמויה
              </span>
              <p className="text-xs font-semibold text-[var(--text-primary)] leading-snug">
                שמנו לב שאתה קורא הרבה על{" "}
                <span className="text-[var(--accent)] font-extrabold">
                  {implicitSuggestion.label}
                </span>{" "}
                — לקבע למעלה?
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onAcceptSuggestion(implicitSuggestion.id)}
                className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-xl bg-[var(--accent)] text-slate-950 text-xs font-bold hover:opacity-90 transition"
              >
                <Check className="w-3.5 h-3.5" />
                <span>כן, קבע</span>
              </button>
              <button
                type="button"
                onClick={() => onDismissSuggestion(implicitSuggestion.id)}
                className="inline-flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-xl glass-pill text-xs font-semibold hover:text-[var(--text-primary)] transition"
              >
                <X className="w-3.5 h-3.5" />
                <span>לא עכשיו</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col justify-between h-full gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-[var(--text-primary)]">
                  {followedCount > 0 ? `עוקב אחרי ${followedCount} תחומי עניין` : "פיד אגנוסטי מאוזן"}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {followedCount > 0
                    ? "לצד השלמה חכמה מהמיטב"
                    : "מותאם אובייקטיבית לפי עוצמת הסיפור"}
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenOnboarding}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl glass-pill text-[11px] font-bold text-[var(--text-primary)] hover:border-[var(--accent)] transition"
              >
                <SlidersHorizontal className="w-3 h-3 text-[var(--accent)]" />
                <span>עריכה</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleSpoilerShield}
              aria-pressed={spoilerShield}
              className={`w-full flex items-center justify-between px-3 py-1.5 rounded-xl text-[11px] font-semibold border transition ${
                spoilerShield
                  ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)]"
                  : "glass-pill hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <ShieldAlert
                  className={`w-3.5 h-3.5 ${
                    spoilerShield ? "text-[var(--accent)]" : "text-[var(--text-secondary)]"
                  }`}
                />
                <span>מגן ספוילרים (12 שע׳)</span>
              </span>
              <span className="font-bold">{spoilerShield ? "פעיל" : "כבוי"}</span>
            </button>
          </div>
        )}
      </div>
    </section>
  );
};
