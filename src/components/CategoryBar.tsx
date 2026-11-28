"use client";

import React from "react";
import { SportCategory } from "@/types/story";
import { Flame, Trophy, Globe, Shield, Zap, Activity, BookOpen } from "lucide-react";

interface CategoryBarProps {
  /** Currently active top-level category filter. */
  selectedCategory: SportCategory;
  /** Callback when user taps a category pill. */
  onSelectCategory: (category: SportCategory) => void;
}

const CATEGORY_ITEMS: { id: SportCategory; label: string; icon: React.ReactNode }[] = [
  { id: "all", label: "הכל", icon: <Flame className="w-3.5 h-3.5" /> },
  { id: "israeli-football", label: "ליגת העל ונבחרת", icon: <Trophy className="w-3.5 h-3.5" /> },
  { id: "uefa-tournaments", label: "כדורגל אירופי ועולמי", icon: <Globe className="w-3.5 h-3.5" /> },
  { id: "nba", label: "NBA", icon: <Zap className="w-3.5 h-3.5" /> },
  { id: "euroleague", label: "יורוליג", icon: <Shield className="w-3.5 h-3.5" /> },
  { id: "israeli-basketball", label: "כדורסל ישראלי", icon: <Activity className="w-3.5 h-3.5" /> },
  { id: "tottenham", label: "טוטנהאם", icon: <Trophy className="w-3.5 h-3.5" /> },
  { id: "global-stories", label: "ספורט עולמי", icon: <BookOpen className="w-3.5 h-3.5" /> },
];

/**
 * Horizontal frosted-glass category chip strip supporting both Midnight Dark and Warm Light themes.
 */
export const CategoryBar: React.FC<CategoryBarProps> = ({
  selectedCategory,
  onSelectCategory,
}) => {
  return (
    <div className="w-full overflow-x-auto no-scrollbar py-2.5 px-4">
      <div className="flex items-center gap-2 min-w-max">
        {CATEGORY_ITEMS.map((item) => {
          const isActive = selectedCategory === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectCategory(item.id)}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all ${
                isActive
                  ? "bg-[var(--accent)] text-slate-950 font-bold shadow-sm scale-[1.03]"
                  : "glass-pill hover:text-[var(--text-primary)]"
              }`}
            >
              <span>{item.icon}</span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
