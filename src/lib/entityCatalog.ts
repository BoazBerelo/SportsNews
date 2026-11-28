/**
 * @fileoverview Normalized Client Entity Catalog for SportPulse Onboarding & Watchlists.
 * Provides fast Hebrew/English alias lookup across Israeli clubs, European giants,
 * NBA/Euroleague franchises, key athletes, and major global sports without altering
 * engine-level clustering independence.
 */

import type { SportCategory } from "../types/story";

/** Logical grouping tab shown inside the 1-screen Onboarding selector. */
export type EntityGroup =
  | "israeli-football"
  | "european-football"
  | "nba-basketball"
  | "players-sports";

/** Single followable sports club, league, athlete, or sport topic. */
export interface CatalogEntity {
  /** Stable canonical identifier saved in local preferences. */
  id: string;
  /** Hebrew display title rendered on Bento onboarding chips and suggestion cards. */
  labelHe: string;
  /** Logical filter group in Onboarding UI. */
  group: EntityGroup;
  /** Primary SportCategory mapping for instant category alignment. */
  category: SportCategory;
  /** Search aliases (Hebrew nicknames, abbreviations, and English names). */
  aliases: string[];
  /** Case-insensitive tokens matched against story entityKeys, badges, headlines, and summaries. */
  matchTerms: string[];
}

/** Localized section labels for Onboarding filter chips. */
export const ENTITY_GROUP_LABELS: Record<"all" | EntityGroup, string> = {
  all: "הכל",
  "israeli-football": "ליגת העל ונבחרת",
  "european-football": "כדורגל אירופי",
  "nba-basketball": "NBA וכדורסל",
  "players-sports": "שחקנים וענפים",
};

/** Curated catalog of popular clubs, competitions, stars, and global sports. */
export const ENTITY_CATALOG: CatalogEntity[] = [
  // Israeli Football
  {
    id: "maccabi_haifa",
    labelHe: "מכבי חיפה",
    group: "israeli-football",
    category: "israeli-football",
    aliases: ["חיפה", "ירוקים", "maccabi haifa"],
    matchTerms: ["maccabi_haifa", "מכבי חיפה"],
  },
  {
    id: "maccabi_ta",
    labelHe: "מכבי תל אביב",
    group: "israeli-football",
    category: "israeli-football",
    aliases: ["מכבי ת\"א", "ת\"א", "צהובים", "maccabi tel aviv"],
    matchTerms: ["maccabi_ta", "maccabi_tel_aviv", "מכבי תל אביב", "מכבי ת\"א", "מכבי ת״א"],
  },
  {
    id: "hapoel_bs",
    labelHe: "הפועל באר שבע",
    group: "israeli-football",
    category: "israeli-football",
    aliases: ["ב\"ש", "באר שבע", "hapoel beer sheva"],
    matchTerms: ["hapoel_bs", "hapoel_beer_sheva", "הפועל באר שבע", "הפועל ב\"ש", "הפועל ב״ש"],
  },
  {
    id: "beitar_jerusalem",
    labelHe: "בית\"ר ירושלים",
    group: "israeli-football",
    category: "israeli-football",
    aliases: ["ביתר", "בית\"ר", "beitar jerusalem"],
    matchTerms: ["beitar_jerusalem", "בית\"ר ירושלים", "ביתר ירושלים"],
  },
  {
    id: "hapoel_ta",
    labelHe: "הפועל תל אביב",
    group: "israeli-football",
    category: "israeli-football",
    aliases: ["הפועל ת\"א", "הפועל ת״א", "אדומים", "hapoel tel aviv"],
    matchTerms: ["hapoel_ta", "hapoel_tel_aviv", "הפועל תל אביב", "הפועל ת\"א", "הפועל ת״א"],
  },
  {
    id: "maccabi_netanya",
    labelHe: "מכבי נתניה",
    group: "israeli-football",
    category: "israeli-football",
    aliases: ["נתניה", "היהלומים", "maccabi netanya"],
    matchTerms: ["maccabi_netanya", "מכבי נתניה"],
  },
  {
    id: "israel_nt",
    labelHe: "נבחרת ישראל",
    group: "israeli-football",
    category: "israeli-football",
    aliases: ["נבחרת", "israel national team"],
    matchTerms: ["israel_nt", "israel_national_team", "נבחרת ישראל"],
  },

  // European Football & Competitions
  {
    id: "tottenham",
    labelHe: "טוטנהאם הוטספור",
    group: "european-football",
    category: "tottenham",
    aliases: ["טוטנהאם", "ספרס", "tottenham", "hotspur", "spurs"],
    matchTerms: ["tottenham", "טוטנהאם"],
  },
  {
    id: "arsenal",
    labelHe: "ארסנל",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["תותחנים", "arsenal", "gunners"],
    matchTerms: ["arsenal", "ארסנל"],
  },
  {
    id: "liverpool",
    labelHe: "ליברפול",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["אנפילד", "liverpool", "reds"],
    matchTerms: ["liverpool", "ליברפול"],
  },
  {
    id: "man_utd",
    labelHe: "מנצ'סטר יונייטד",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["יונייטד", "מנצ'סטר", "man utd", "manchester united", "man united"],
    matchTerms: ["man_utd", "manchester_united", "מנצ'סטר יונייטד"],
  },
  {
    id: "man_city",
    labelHe: "מנצ'סטר סיטי",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["סיטי", "man city", "manchester city"],
    matchTerms: ["man_city", "manchester_city", "מנצ'סטר סיטי"],
  },
  {
    id: "chelsea",
    labelHe: "צ'לסי",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["בלוז", "chelsea"],
    matchTerms: ["chelsea", "צ'לסי"],
  },
  {
    id: "real_madrid",
    labelHe: "ריאל מדריד",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["ריאל", "ברנבאו", "real madrid"],
    matchTerms: ["real_madrid", "ריאל מדריד"],
  },
  {
    id: "barcelona",
    labelHe: "ברצלונה",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["בארסה", "barca", "barcelona"],
    matchTerms: ["barcelona", "ברצלונה", "בארסה"],
  },
  {
    id: "bayern_munich",
    labelHe: "באיירן מינכן",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["באיירן", "bayern", "bayern munich"],
    matchTerms: ["bayern_munich", "באיירן"],
  },
  {
    id: "psg",
    labelHe: "פריז סן ז'רמן",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["פ.ס.ז'", "פריז", "psg", "paris saint-germain"],
    matchTerms: ["psg", "paris_saint_germain", "פריז סן ז'רמן", "פ.ס.ז'"],
  },
  {
    id: "champions_league",
    labelHe: "ליגת האלופות",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["צ'מפיונס", "אלופות", "ucl", "champions league"],
    matchTerms: ["ליגת האלופות", "champions league"],
  },
  {
    id: "premier_league",
    labelHe: "פרמייר ליג",
    group: "european-football",
    category: "uefa-tournaments",
    aliases: ["הליגה האנגלית", "אנגליה", "premier league", "epl"],
    matchTerms: ["פרמייר ליג", "premier league"],
  },

  // NBA & Basketball
  {
    id: "deni_avdija",
    labelHe: "דני אבדיה",
    group: "nba-basketball",
    category: "nba",
    aliases: ["אבדיה", "דני", "פורטלנד", "avdija", "deni avdija", "blazers"],
    matchTerms: ["דני אבדיה", "אבדיה", "portland_trail_blazers", "portland"],
  },
  {
    id: "nba_league",
    labelHe: "NBA",
    group: "nba-basketball",
    category: "nba",
    aliases: ["נבא", "כדורסל אמריקאי", "nba"],
    matchTerms: ["nba"],
  },
  {
    id: "lakers",
    labelHe: "לוס אנג'לס לייקרס",
    group: "nba-basketball",
    category: "nba",
    aliases: ["לייקרס", "lakers", "los angeles lakers"],
    matchTerms: ["lakers", "los_angeles_lakers", "לייקרס"],
  },
  {
    id: "celtics",
    labelHe: "בוסטון סלטיקס",
    group: "nba-basketball",
    category: "nba",
    aliases: ["בוסטון", "סלטיקס", "celtics", "boston celtics"],
    matchTerms: ["celtics", "boston_celtics", "סלטיקס"],
  },
  {
    id: "sixers",
    labelHe: "פילדלפיה סיקסרס",
    group: "nba-basketball",
    category: "nba",
    aliases: ["פילדלפיה", "סיקסרס", "76ers", "sixers"],
    matchTerms: ["sixers", "philadelphia_76ers", "פילדלפיה", "סיקסרס"],
  },
  {
    id: "spurs_nba",
    labelHe: "סן אנטוניו ספרס",
    group: "nba-basketball",
    category: "nba",
    aliases: ["ספרס", "סן אנטוניו", "san antonio spurs", "spurs"],
    matchTerms: ["san_antonio", "san_antonio_spurs", "סן אנטוניו"],
  },
  {
    id: "warriors",
    labelHe: "גולדן סטייט ווריורס",
    group: "nba-basketball",
    category: "nba",
    aliases: ["גולדן סטייט", "ווריורס", "warriors", "curry"],
    matchTerms: ["warriors", "golden_state_warriors", "גולדן סטייט", "ווריורס"],
  },
  {
    id: "euroleague_comp",
    labelHe: "יורוליג",
    group: "nba-basketball",
    category: "euroleague",
    aliases: ["יורוליג", "euroleague"],
    matchTerms: ["יורוליג", "euroleague"],
  },
  {
    id: "maccabi_ta_bball",
    labelHe: "מכבי ת\"א (כדורסל)",
    group: "nba-basketball",
    category: "euroleague",
    aliases: ["מכבי תל אביב כדורסל", "יד אליהו", "היכל מנורה"],
    matchTerms: ["maccabi_ta_bball", "מכבי תל אביב", "מכבי ת\"א"],
  },
  {
    id: "hapoel_ta_bball",
    labelHe: "הפועל ת\"א (כדורסל)",
    group: "nba-basketball",
    category: "euroleague",
    aliases: ["הפועל תל אביב כדורסל", "הפועל ת\"א כדורסל"],
    matchTerms: ["hapoel_ta_bball", "הפועל ת\"א", "הפועל ת״א"],
  },
  {
    id: "hapoel_jerusalem_bball",
    labelHe: "הפועל ירושלים (כדורסל)",
    group: "nba-basketball",
    category: "israeli-basketball",
    aliases: ["הפועל ירושלים", "ארנה"],
    matchTerms: ["hapoel_jerusalem", "הפועל ירושלים"],
  },

  // Players & Global Sports
  {
    id: "lebron_james",
    labelHe: "לברון ג'יימס",
    group: "players-sports",
    category: "nba",
    aliases: ["לברון", "lebron", "lebron james"],
    matchTerms: ["לברון", "lebron"],
  },
  {
    id: "victor_wembanyama",
    labelHe: "ויקטור וומבניאמה",
    group: "players-sports",
    category: "nba",
    aliases: ["וומבניאמה", "וומבי", "wembanyama", "wemby"],
    matchTerms: ["וומבניאמה", "וומבי", "wembanyama"],
  },
  {
    id: "lionel_messi",
    labelHe: "ליאו מסי",
    group: "players-sports",
    category: "uefa-tournaments",
    aliases: ["מסי", "לאו מסי", "messi", "lionel messi"],
    matchTerms: ["מסי", "messi"],
  },
  {
    id: "danny_wolf",
    labelHe: "דני וולף",
    group: "players-sports",
    category: "nba",
    aliases: ["וולף", "דני וולף", "danny wolf", "deni wolf"],
    matchTerms: ["דני וולף", "danny wolf", "deni wolf"],
  },
  {
    id: "tennis_global",
    labelHe: "טניס עולמי",
    group: "players-sports",
    category: "global-stories",
    aliases: ["טניס", "וימבלדון", "רולאן גארוס", "tennis", "atp", "wta"],
    matchTerms: ["טניס", "atp", "wta", "טניס עולמי"],
  },
  {
    id: "formula_1",
    labelHe: "פורמולה 1",
    group: "players-sports",
    category: "global-stories",
    aliases: ["פ1", "formula 1", "f1", "מרוצים"],
    matchTerms: ["פורמולה 1", "formula 1"],
  },
];

/**
 * Search the normalized entity catalog by Hebrew label, English name, or common alias.
 * Supports multi-word substring queries in RTL/LTR seamlessly.
 * @param {string} query - User input from onboarding/personalization search box.
 * @returns {CatalogEntity[]} Matching entities preserving catalog order.
 */
export function searchCatalogEntities(query: string): CatalogEntity[] {
  const normalized = String(query || "").trim().toLowerCase();
  if (!normalized) return ENTITY_CATALOG;

  return ENTITY_CATALOG.filter((entity) => {
    if (entity.labelHe.toLowerCase().includes(normalized)) return true;
    return entity.aliases.some((alias) => alias.toLowerCase().includes(normalized));
  });
}

/**
 * Look up a catalog entity cleanly by canonical ID.
 * @param {string} id - Canonical entity identifier.
 * @returns {CatalogEntity | undefined}
 */
export function getCatalogEntityById(id: string): CatalogEntity | undefined {
  return ENTITY_CATALOG.find((entity) => entity.id === id);
}
