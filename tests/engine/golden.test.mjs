/**
 * @fileoverview Golden Test Suite for SportPulse Zero-Hardcoding Clustering & Structural Extraction.
 * Verifies context-only structural classification (zero hardcoded clubs/players),
 * cross-lingual MUST MERGE clustering, structural/entity MUST NOT MERGE guardrails,
 * tournament badge precedence, and off-topic/betting rejection.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  extractEventDeterministic,
  extractArticleEventsWithGemini,
  extractLiveMinute,
  extractNormalizedContentTokens,
  detectArticleKind,
  detectExplicitCompetitionBadge,
  canonicalizeEntityKeys,
  mapExtractionBatchItems,
  stripLiveNoiseForMatchKey,
  detectEventPhase,
  detectSubEventType,
  hasBasketballScoreline,
  normalizeStoryCategory,
  validateAndNormalizeCompetitionBadge,
} from "../../src/scripts/engine/extractEvent.mjs";
import {
  canArticlesPotentiallyMerge,
  findCandidatePairs,
  judgePairDeterministic,
  clusterExtractedArticles,
  mapJudgeVerdicts,
  applyClusterCapsAndOrigin,
  suppressSupersededPreMatchClusters,
} from "../../src/scripts/engine/clusterEngine.mjs";
import {
  verifyGroundedHebrewOutput,
  isStoryGrounded,
  enforceStoryGrounding,
} from "../../src/scripts/engine/synthesizeHebrew.mjs";
import { isOffTopicOrPromo, validateStoryContract } from "../../src/scripts/engine/validators.mjs";
import { shouldBustRawCache } from "../../src/scripts/fetchAndCluster.mjs";

const NOW = Date.UTC(2026, 10, 26, 10, 0, 0);

/**
 * Enrich an article fixture with structural baseline + explicit extracted metadata (if provided),
 * mirroring Stage 1 (deterministic baseline + dynamic Gemini semantic fields).
 * @param {object} raw
 * @returns {object}
 */
function prepareArticle(raw) {
  const baseline = extractEventDeterministic(raw);
  const extracted = raw.extracted || {};
  return {
    pubDateTimestamp: NOW - 30 * 60 * 1000,
    wordCount: 350,
    excerpt: "",
    ...raw,
    ...baseline,
    ...extracted,
    entityKeys: canonicalizeEntityKeys(
      extracted.entityKeys || baseline.entityKeys || [],
      extracted.people || baseline.people || []
    ),
    people: extracted.people || baseline.people || [],
  };
}

/**
 * Run candidate discovery + deterministic pairwise verification + anti-snowball clustering.
 * @param {object[]} rawArticles
 * @returns {{ extracted: object[], verifiedPairs: {i: number, j: number}[], clusters: object[][] }}
 */
function runDeterministicClustering(rawArticles) {
  const extracted = rawArticles.map(prepareArticle);
  const candidates = findCandidatePairs(extracted, 0.74);
  const verifiedPairs = candidates.filter((p) =>
    judgePairDeterministic(extracted[p.i], extracted[p.j])
  );
  const clusters = clusterExtractedArticles(extracted, verifiedPairs);
  return { extracted, verifiedPairs, clusters };
}

describe("Zero-Hardcoding Structural Extractors", () => {
  it("contains zero hardcoded team or person lists in deterministic baseline extraction", () => {
    const res = extractEventDeterministic({
      headline: "Any Club signs Any Player ahead of league opener",
      excerpt: "Pre-season report without league name.",
    });
    assert.deepEqual(res.entityKeys, []);
    assert.deepEqual(res.people, []);
  });

  it("canonicalizes club keys while stripping generic league names and person slugs", () => {
    const clean = canonicalizeEntityKeys(
      [
        "basketball:men:NBA",
        "basketball:men:Deni Avdija",
        "basketball:men:Portland-Trail-Blazers",
        "football:men:man_utd",
        "football:men:premier_league",
      ],
      ["deni_avdija"]
    );
    assert.deepEqual(clean, [
      "basketball:men:portland_trail_blazers",
      "football:men:man_utd",
    ]);
  });

  it("prioritizes continental tournaments (ליגת האלופות) over domestic leagues in detectExplicitCompetitionBadge", () => {
    assert.equal(
      detectExplicitCompetitionBadge("Premier League club Manchester United in Champions League draw"),
      "ליגת האלופות"
    );
    assert.equal(
      detectExplicitCompetitionBadge("הפועל באר שבע בהכנות למשחק בליגה האירופית ובליגת העל"),
      "הליגה האירופית"
    );
    assert.equal(
      detectExplicitCompetitionBadge("אימון לקראת המחזור בליגת העל"),
      "ליגת העל"
    );
  });

  it("classifies Barcelona Champions League win in Azerbaijan (באזרבייג'אן) as uefa-tournaments, never nba", () => {
    const res = extractEventDeterministic({
      id: "art-ynet-barca-ucl",
      sourceId: "ynet",
      sourceName: "Ynet ספורט",
      sourceLang: "he",
      feedHint: "general",
      headline: "כולל שלושה שערים בתשע דקות: ברצלונה הביסה את סבאח בליגת האלופות",
      excerpt: "הקבוצה של האנזי פליק סגרה עניין עם 1:4 קליל באזרבייג'אן.",
      originalUrl: "https://www.ynet.co.il/sport/worldsoccer/article/barca-sabah",
    });
    assert.equal(res.sport, "football");
    assert.equal(res.category, "uefa-tournaments");
    assert.equal(res.competitionBadge, "ליגת האלופות");
  });

  it("classifies Israeli basketball Eurobasket story mentioning Avdija as israeli-basketball, never nba", () => {
    const res = extractEventDeterministic({
      id: "art-ynet-hanochi",
      sourceId: "ynet",
      sourceName: "Ynet ספורט",
      sourceLang: "he",
      feedHint: "general",
      headline: "יותם חנוכי חולם בגדול: \"אני מוכן לנבחרת. הרווחתי את זה\"",
      excerpt: "נזכר בזכייה עם אבדיה ונבחרת העתודה ביורובאסקט.",
      originalUrl: "https://www.ynet.co.il/sport/israelibasketball/article/hanochi",
    });
    assert.equal(res.sport, "basketball");
    assert.equal(res.category, "israeli-basketball");
  });

  it("keeps focused single-player NBA game as single_event while detecting multi-clause scoreboard roundups", () => {
    assert.equal(
      detectArticleKind({ headline: "50 נק׳ לוומבניאמה במשחק סן אנטוניו", excerpt: "" }),
      "single_event"
    );
    assert.equal(
      detectArticleKind({ headline: "דני אבדיה הצטיין, פורטלנד הפסידה על הבאזר", excerpt: "" }),
      "single_event"
    );
    assert.equal(
      detectArticleKind({ headline: "טריפל דאבל ללברון, דוראנט הגיע ל-33,000 נקודות", excerpt: "" }),
      "roundup_multi_event"
    );
    assert.equal(
      detectArticleKind({ headline: "50 נק' לוומבניאמה, סל ניצחון למארי מול בוסטון ואבדיה נעצר", excerpt: "" }),
      "roundup_multi_event"
    );
  });
});

describe("Golden Test Suite — MUST MERGE Cases", () => {
  it("merges Luca Williams-Barnett across 5 Tottenham outlets (including possessive 's and hyphenated surname)", () => {
    const sharedExt = {
      sport: "football",
      category: "tottenham",
      entityKeys: ["football:men:tottenham"],
      people: ["luca_williams_barnett"],
    };
    const articles = [
      {
        id: "art-bbc-1",
        sourceId: "bbc",
        sourceName: "BBC Sport",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Tottenham's Luca Williams-Barnett shines in senior breakout",
        originalUrl: "https://bbc.co.uk/sport/football/tottenham-williams-barnett",
        extracted: { ...sharedExt, eventFingerprintEn: "tottenham luca williams-barnett shines senior breakout" },
      },
      {
        id: "art-guardian-2",
        sourceId: "guardian",
        sourceName: "The Guardian",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Luca Williams-Barnett's Tottenham rise continues after standout display",
        originalUrl: "https://theguardian.com/football/tottenham-williams-barnett",
        extracted: { ...sharedExt, eventFingerprintEn: "luca williams-barnett tottenham breakout standout display" },
      },
      {
        id: "art-sky-3",
        sourceId: "skysports",
        sourceName: "Sky Sports",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Who is Tottenham prospect Luca Williams-Barnett?",
        originalUrl: "https://skysports.com/football/tottenham-williams-barnett",
        extracted: { ...sharedExt, eventFingerprintEn: "tottenham prospect luca williams-barnett breakout profile" },
      },
      {
        id: "art-cartilage-4",
        sourceId: "cartilage",
        sourceName: "Cartilage Free Captain",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Williams-Barnett's breakout gives Tottenham fans reason for optimism",
        originalUrl: "https://cartilagefreecaptain.sbnation.com/williams-barnett",
        extracted: { ...sharedExt, eventFingerprintEn: "luca williams-barnett breakout tottenham" },
      },
      {
        id: "art-fl-5",
        sourceId: "footballlondon",
        sourceName: "Football.London",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "What Tottenham boss said about Luca Williams-Barnett's debut",
        originalUrl: "https://football.london/tottenham-williams-barnett",
        extracted: { ...sharedExt, eventFingerprintEn: "tottenham boss praises luca williams-barnett debut breakout" },
      },
    ];

    const { clusters } = runDeterministicClustering(articles);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].length, 5);
  });

  it("merges HE Deni Avdija / Portland buzzer-beater loss with EN Miles Bridges buzzer-beater vs Trail Blazers", () => {
    const articles = [
      {
        id: "art-one-avdija",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        headline: "דני אבדיה הצטיין, פורטלנד הפסידה על הבאזר",
        originalUrl: "https://one.co.il/article/avdija-portland-buzzer",
        extracted: {
          sport: "basketball",
          category: "nba",
          competitionBadge: "NBA",
          entityKeys: ["basketball:men:portland_trail_blazers", "basketball:men:charlotte_hornets"],
          people: ["deni_avdija"],
          eventFingerprintEn: "portland trail blazers lose on charlotte hornets buzzer_beater",
        },
      },
      {
        id: "art-espn-bridges",
        sourceId: "espn",
        sourceName: "ESPN NBA",
        sourceLang: "en",
        feedHint: "nba",
        headline: "Miles Bridges hits buzzer-beater vs Trail Blazers",
        originalUrl: "https://espn.com/nba/story/miles-bridges-buzzer-beater-blazers",
        extracted: {
          sport: "basketball",
          category: "nba",
          competitionBadge: "NBA",
          entityKeys: ["basketball:men:charlotte_hornets", "basketball:men:portland_trail_blazers"],
          people: ["miles_bridges"],
          eventFingerprintEn: "charlotte hornets miles bridges hits buzzer_beater vs portland trail blazers",
        },
      },
    ];

    const { clusters } = runDeterministicClustering(articles);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].length, 2);
  });

  it("merges focused HE Wembanyama 50-point Spurs game with EN Wembanyama scores 50 for San Antonio Spurs", () => {
    const articles = [
      {
        id: "art-walla-wemby",
        sourceId: "walla",
        sourceName: "וואלה! ספורט",
        sourceLang: "he",
        headline: "50 נק׳ לוומבניאמה במשחק סן אנטוניו",
        originalUrl: "https://sports.walla.co.il/item/wemby-50",
        extracted: {
          sport: "basketball",
          category: "nba",
          competitionBadge: "NBA",
          entityKeys: ["basketball:men:san_antonio_spurs"],
          people: ["victor_wembanyama"],
          eventFingerprintEn: "victor wembanyama scores 50 points for san antonio spurs",
        },
      },
      {
        id: "art-espn-wemby",
        sourceId: "espn",
        sourceName: "ESPN NBA",
        sourceLang: "en",
        feedHint: "nba",
        headline: "Wembanyama scores 50 for San Antonio Spurs",
        originalUrl: "https://espn.com/nba/story/wembanyama-50-spurs",
        extracted: {
          sport: "basketball",
          category: "nba",
          competitionBadge: "NBA",
          entityKeys: ["basketball:men:san_antonio_spurs"],
          people: ["victor_wembanyama"],
          eventFingerprintEn: "victor wembanyama reaches 50 points san antonio spurs",
        },
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    assert.equal(extracted[0].articleKind, "single_event");
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].length, 2);
  });

  it("merges HE Messi red-card controversy with EN Lionel Messi red-card controversy", () => {
    const articles = [
      {
        id: "art-ynet-messi",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        headline: "הסערה סביב הכרטיס האדום למסי",
        excerpt: "באינטר מיאמי זועמים אחרי ההחלטה להרחיק את ליאו מסי.",
        originalUrl: "https://ynet.co.il/sport/article/messi-red-card",
        extracted: {
          sport: "football",
          category: "uefa-tournaments",
          entityKeys: ["football:men:inter_miami"],
          people: ["lionel_messi"],
          eventFingerprintEn: "inter miami lionel messi red card controversy",
        },
      },
      {
        id: "art-espn-messi",
        sourceId: "espn",
        sourceName: "ESPN FC",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "Lionel Messi red-card controversy",
        originalUrl: "https://espn.com/soccer/story/messi-red-card-controversy",
        extracted: {
          sport: "football",
          category: "uefa-tournaments",
          entityKeys: ["football:men:inter_miami"],
          people: ["lionel_messi"],
          eventFingerprintEn: "lionel messi red card controversy inter miami",
        },
      },
    ];

    const { clusters } = runDeterministicClustering(articles);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].length, 2);
  });

  it("merges Shaq Hebrew greeting + Deni Avdija articles while isolating Deni Wolf (Brooklyn Nets)", () => {
    const articles = [
      {
        id: "art-one-shaq",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        headline: "שאקיל לאבדיה בעברית: שלום, ברוך ה', שבת שלום",
        originalUrl: "https://www.one.co.il/Article/539883.html",
        extracted: {
          sport: "basketball",
          category: "nba",
          entityKeys: ["basketball:men:portland_trail_blazers", "basketball:men:san_antonio_spurs"],
          people: ["deni_avdija", "shaquille_oneal"],
          eventFingerprintEn: "shaquille oneal greets deni avdija in hebrew after 33 points vs spurs",
        },
      },
      {
        id: "art-sport5-shaq",
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        headline: "\"שלום, ברוך השם\": שאק פנה לאבדיה בעברית",
        originalUrl: "https://www.sport5.co.il/articles.aspx?FolderID=8166&docID=1",
        extracted: {
          sport: "basketball",
          category: "nba",
          entityKeys: ["basketball:men:portland_trail_blazers"],
          people: ["deni_avdija", "shaquille_oneal", "charles_barkley"],
          eventFingerprintEn: "shaquille oneal charles barkley praise deni avdija in hebrew interview",
        },
      },
      {
        id: "art-ynet-shaq",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        headline: "\"שלום, ברוך השם\": שאקיל אוניל בירך בעברית, בארקלי התלהב | צפו",
        originalUrl: "https://www.ynet.co.il/sport/worldbasketball/article/shaq-avdija",
        extracted: {
          sport: "basketball",
          category: "nba",
          entityKeys: ["basketball:men:portland_trail_blazers"],
          people: ["deni_avdija", "shaquille_oneal", "charles_barkley"],
          eventFingerprintEn: "shaquille oneal greets deni avdija in hebrew barkley praises",
        },
      },
      {
        id: "art-ynet-wolf",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        headline: "5 נקודות לדני וולף, ברוקלין עצרה את רצף ההפסדים מול מילווקי",
        originalUrl: "https://www.ynet.co.il/sport/worldbasketball/article/deni-wolf",
        extracted: {
          sport: "basketball",
          category: "nba",
          entityKeys: ["basketball:men:brooklyn_nets", "basketball:men:milwaukee_bucks"],
          people: ["deni_wolf"],
          eventFingerprintEn: "brooklyn nets defeat milwaukee bucks deni wolf scores 5 points",
        },
      },
    ];

    const { clusters } = runDeterministicClustering(articles);
    assert.equal(clusters.length, 2);
    const avdijaCluster = clusters.find((cl) => cl.some((a) => a.id === "art-one-shaq"));
    const wolfCluster = clusters.find((cl) => cl.some((a) => a.id === "art-ynet-wolf"));
    assert.equal(avdijaCluster?.length, 3);
    assert.equal(wolfCluster?.length, 1);
  });

  it("badges Man Utd Champions League articles as ליגת האלופות, merges them, and isolates CL roundup", () => {
    const uclExt = {
      sport: "football",
      category: "uefa-tournaments",
      competitionBadge: "ליגת האלופות",
      entityKeys: ["football:men:man_utd", "football:men:sporting_cp"],
      people: ["mauricio_pochettino", "senne_lammens"],
    };
    const articles = [
      {
        id: "art-bbc-manutd-ucl",
        sourceId: "bbc",
        sourceName: "BBC Sport",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "Divots, howlers and bad decisions - dissecting Man Utd's draw in Lisbon",
        excerpt: "Manchester United's Champions League draw against Sporting in Lisbon.",
        originalUrl: "https://bbc.co.uk/sport/football/man-utd-sporting-draw",
        extracted: { ...uclExt, eventFingerprintEn: "man utd draw sporting lisbon champions league pochettino" },
      },
      {
        id: "art-sky-manutd-ucl",
        sourceId: "skysports",
        sourceName: "Sky Sports",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "Poch denied first Man Utd win by Lammens howler at Sporting",
        excerpt: "Champions League action against Sporting.",
        originalUrl: "https://skysports.com/football/poch-man-utd-sporting",
        extracted: { ...uclExt, eventFingerprintEn: "pochettino man utd draw sporting lammens howler champions league" },
      },
      {
        id: "art-espn-manutd-ucl",
        sourceId: "espn",
        sourceName: "ESPN FC",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "New coach, same mayhem: Man United remain their own worst enemy",
        excerpt: "Familiar mistakes cost Man United a UCL win against Sporting.",
        originalUrl: "https://espn.com/soccer/story/man-united-ucl-sporting",
        extracted: { ...uclExt, eventFingerprintEn: "man utd pochettino ucl draw sporting chaos" },
      },
      {
        id: "art-espn-ucl-roundup",
        sourceId: "espn",
        sourceName: "ESPN FC",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "Champions League talking points: Should Man United be happy with chaotic draw?",
        excerpt: "Plus all the other moments from Matchday.",
        originalUrl: "https://espn.com/soccer/story/ucl-talking-points",
        extracted: {
          sport: "football",
          category: "uefa-tournaments",
          competitionBadge: "ליגת האלופות",
          entityKeys: ["football:men:man_utd"],
          people: [],
          eventFingerprintEn: "champions league matchday talking points man utd",
        },
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    for (const ex of extracted) {
      assert.equal(ex.competitionBadge, "ליגת האלופות");
      assert.notEqual(ex.competitionBadge, "פרמייר ליג");
    }
    assert.equal(extracted[3].articleKind, "roundup_multi_event");
    assert.equal(clusters.length, 2);
    const mergedUcl = clusters.find((cl) => cl.some((a) => a.id === "art-bbc-manutd-ucl"));
    assert.equal(mergedUcl?.length, 3);
  });

  it("merges single-event LeBron triple-double coverage while isolating LeBron+Durant NBA roundup", () => {
    const articles = [
      {
        id: "art-espn-lebron",
        sourceId: "espn",
        sourceName: "ESPN NBA",
        sourceLang: "en",
        feedHint: "nba",
        headline: "LeBron dusts 'off the cape' to save 76ers with triple-double",
        originalUrl: "https://espn.com/nba/story/lebron-76ers-triple-double",
        extracted: {
          sport: "basketball",
          category: "nba",
          entityKeys: ["basketball:men:philadelphia_76ers", "basketball:men:miami_heat"],
          people: ["lebron_james"],
          eventFingerprintEn: "lebron james triple double saves philadelphia 76ers vs miami heat",
        },
      },
      {
        id: "art-one-lebron",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        headline: "טריפל דאבל ללברון ג'יימס בניצחון פילדלפיה על מיאמי",
        originalUrl: "https://one.co.il/Article/lebron-76ers-miami",
        extracted: {
          sport: "basketball",
          category: "nba",
          entityKeys: ["basketball:men:philadelphia_76ers", "basketball:men:miami_heat"],
          people: ["lebron_james"],
          eventFingerprintEn: "lebron james triple double philadelphia 76ers win over miami heat",
        },
      },
      {
        id: "art-ynet-nba-roundup",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        headline: "טריפל דאבל ללברון, דוראנט הגיע ל-33,000 נקודות",
        originalUrl: "https://www.ynet.co.il/sport/worldbasketball/article/lebron-durant-roundup",
        extracted: {
          sport: "basketball",
          category: "nba",
          entityKeys: ["basketball:men:philadelphia_76ers", "basketball:men:houston_rockets"],
          people: ["lebron_james", "kevin_durant"],
          eventFingerprintEn: "nba nightly roundup lebron triple double durant 33000 points",
        },
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    assert.equal(extracted[0].articleKind, "single_event");
    assert.equal(extracted[1].articleKind, "single_event");
    assert.equal(extracted[2].articleKind, "roundup_multi_event");
    assert.equal(clusters.length, 2);
    const lebronCluster = clusters.find((cl) => cl.some((a) => a.id === "art-espn-lebron"));
    assert.equal(lebronCluster?.length, 2);
  });
});

describe("Golden Test Suite — MUST NOT MERGE & Off-Topic Guardrails", () => {
  it("never merges Deni Avdija / Portland game with Wembanyama 50 pts / San Antonio game", () => {
    const articles = [
      {
        id: "art-avdija-1",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        headline: "דני אבדיה ופורטלנד רשמו הפסד דרמטי",
        originalUrl: "https://one.co.il/article/avdija-portland",
        extracted: {
          sport: "basketball",
          category: "nba",
          entityKeys: ["basketball:men:portland_trail_blazers"],
          people: ["deni_avdija"],
          eventFingerprintEn: "deni avdija scores 22 in portland trail blazers loss",
        },
      },
      {
        id: "art-wemby-2",
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        headline: "וומבניאמה להט עם 50 נק׳ בניצחון סן אנטוניו",
        originalUrl: "https://sport5.co.il/articles.aspx?FolderID=403&docID=2",
        extracted: {
          sport: "basketball",
          category: "nba",
          entityKeys: ["basketball:men:san_antonio_spurs"],
          people: ["victor_wembanyama"],
          eventFingerprintEn: "victor wembanyama 50 points san antonio spurs win",
        },
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    assert.equal(judgePairDeterministic(extracted[0], extracted[1]), false);
    assert.equal(clusters.length, 2);
  });

  it("never merges Ran Ben Shimon at Maccabi Haifa with Yossi Abuksis Israel NT", () => {
    const articles = [
      {
        id: "art-haifa-rbs",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        headline: "רן בן שמעון העביר אימון בכורה במכבי חיפה",
        excerpt: "המאמן החדש של מכבי חיפה לקראת המשחק הקרוב בליגת העל.",
        originalUrl: "https://one.co.il/article/rbs-maccabi-haifa",
        extracted: {
          sport: "football",
          category: "israeli-football",
          competitionBadge: "ליגת העל",
          entityKeys: ["football:men:maccabi_haifa"],
          people: ["ran_ben_shimon"],
          eventFingerprintEn: "ran ben shimon first training maccabi haifa",
        },
      },
      {
        id: "art-nt-abuksis",
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        headline: "יוסי אבוקסיס מועמד לאמן את נבחרת ישראל",
        excerpt: "בהתאחדות שוקלים למנות את יוסי אבוקסיס למאמן נבחרת ישראל.",
        originalUrl: "https://sport5.co.il/articles.aspx?FolderID=64&docID=3",
        extracted: {
          sport: "football",
          category: "israeli-football",
          competitionBadge: "נבחרת ישראל",
          entityKeys: ["football:men:israel_national_team"],
          people: ["yossi_abuksis"],
          eventFingerprintEn: "yossi abuksis candidate israel national team coach",
        },
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    assert.equal(extracted[0].competitionBadge, "ליגת העל");
    assert.equal(extracted[1].competitionBadge, "נבחרת ישראל");
    assert.equal(judgePairDeterministic(extracted[0], extracted[1]), false);
    assert.equal(clusters.length, 2);
  });

  it("blocks merging Tottenham Men articles with Tottenham Women (WSL) articles", () => {
    const articles = [
      {
        id: "art-spurs-men",
        sourceId: "bbc",
        sourceName: "BBC Sport",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Tottenham prepare for Premier League clash at home",
        originalUrl: "https://bbc.co.uk/sport/football/tottenham-men-preview",
        extracted: {
          sport: "football",
          gender: "men",
          category: "tottenham",
          entityKeys: ["football:men:tottenham"],
          people: [],
          eventFingerprintEn: "tottenham men premier league training clash",
        },
      },
      {
        id: "art-spurs-women",
        sourceId: "guardian",
        sourceName: "The Guardian",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Tottenham Women earn crucial WSL point in London derby",
        originalUrl: "https://theguardian.com/football/tottenham-women-wsl",
        extracted: {
          sport: "football",
          gender: "women",
          category: "tottenham",
          entityKeys: ["football:women:tottenham"],
          people: [],
          eventFingerprintEn: "tottenham women wsl london derby point",
        },
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    assert.equal(extracted[0].gender, "men");
    assert.equal(extracted[1].gender, "women");
    assert.equal(judgePairDeterministic(extracted[0], extracted[1]), false);
    assert.equal(clusters.length, 2);
  });

  it("never merges Savio reinjures hamstring (Tottenham) with Luca Williams-Barnett breakout (Tottenham)", () => {
    const articles = [
      {
        id: "art-spurs-savio",
        sourceId: "footballlondon",
        sourceName: "Football.London",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Savio reinjures hamstring in Tottenham training session",
        originalUrl: "https://football.london/tottenham-savio-hamstring",
        extracted: {
          sport: "football",
          category: "tottenham",
          entityKeys: ["football:men:tottenham"],
          people: ["savinho"],
          eventFingerprintEn: "savinho reinjures hamstring tottenham training",
        },
      },
      {
        id: "art-spurs-lwb",
        sourceId: "skysports",
        sourceName: "Sky Sports",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Luca Williams-Barnett breakout excites Tottenham supporters",
        originalUrl: "https://skysports.com/football/tottenham-williams-barnett-breakout",
        extracted: {
          sport: "football",
          category: "tottenham",
          entityKeys: ["football:men:tottenham"],
          people: ["luca_williams_barnett"],
          eventFingerprintEn: "luca williams-barnett breakout excites tottenham fans",
        },
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    assert.equal(judgePairDeterministic(extracted[0], extracted[1]), false);
    assert.equal(clusters.length, 2);
  });

  it("rejects Star Trek / Patrick Stewart TV-and-radio culture article via isOffTopicOrPromo", () => {
    const rejected = isOffTopicOrPromo(
      "https://www.theguardian.com/tv-and-radio/2026/nov/25/patrick-stewart-star-trek-reunion",
      "Patrick Stewart reflects on Star Trek legacy in new television special",
      650
    );
    assert.equal(rejected, true);
  });

  it("marks every article in pendingIds when GEMINI_API_KEY is missing (prevents permanent empty-entity poisoning)", async () => {
    const sample = [
      { id: "a1", headline: "טוטנהאם נגד סנדרלנד", sourceLang: "he" },
      { id: "a2", headline: "דני אבדיה הצטיין בפורטלנד", sourceLang: "he" },
    ];
    const { extractedById, pendingIds } = await extractArticleEventsWithGemini(sample, "");
    assert.equal(extractedById.size, 0);
    assert.equal(pendingIds.has("a1"), true);
    assert.equal(pendingIds.has("a2"), true);
  });

  it("clusters unextracted Hebrew news dynamically without hardcoded teams (Avdija, Batumi, Ben Shimon, Messi)", () => {
    const offlineOnly = (articles) => {
      const extracted = articles.map((raw) => ({
        pubDateTimestamp: NOW - 20 * 60 * 1000,
        wordCount: 300,
        excerpt: "",
        ...raw,
        ...extractEventDeterministic(raw),
      }));
      const candidates = findCandidatePairs(extracted, 0.68);
      const verifiedPairs = candidates.filter((p) =>
        judgePairDeterministic(extracted[p.i], extracted[p.j])
      );
      return clusterExtractedArticles(extracted, verifiedPairs);
    };

    // 1. Batumi airport clashes between Be'er Sheva and Besiktas fans (3+ outlets)
    const batumiClusters = offlineOnly([
      {
        id: "batumi-1",
        sourceId: "walla",
        headline: "צפו: עימותים בין נוסעים ישראלים לטורקים בבטומי",
        excerpt: "אוהדי הפועל ב\"ש ובשיקטאש התעמתו בשדה התעופה בבאטומי.",
      },
      {
        id: "batumi-2",
        sourceId: "one",
        headline: "צפו: מהומה בשדה בבאטומי בין אוהדי ב\"ש לבשיקטאש",
        excerpt: "עימותים קשים בשדה התעופה בבאטומי בין אוהדי הפועל ב\"ש לבשיקטאש.",
      },
      {
        id: "batumi-3",
        sourceId: "sport5",
        headline: "צפו: עימותים בין אוהדי ב\"ש לבשיקטאש בשדה יומיים אחרי המשחק",
        excerpt: "עימותים בנמל התעופה בבאטומי בין אוהדי הפועל באר שבע לבשיקטאש.",
      },
      {
        id: "batumi-4",
        sourceId: "ynet",
        headline: "מהומה בנמל התעופה בבאטומי: אוהדי בשיקטאש התנכלו לאוהדי ב\"ש",
        excerpt: "אוהדי בשיקטאש התעמתו בשדה התעופה בבאטומי.",
      },
    ]);
    assert.equal(batumiClusters.length, 1);
    assert.equal(batumiClusters[0].length, 4);

    // 2. Ran Ben Shimon Maccabi Haifa debut
    const haifaClusters = offlineOnly([
      {
        id: "haifa-1",
        sourceId: "ynet",
        headline: "רן בן שמעון מוכן לבכורה במכבי חיפה: \"בפתח של שבוע חשוב\"",
        excerpt: "מאמן מכבי חיפה מדבר לקראת משחק הבכורה.",
      },
      {
        id: "haifa-2",
        sourceId: "one",
        headline: "איך תיראה הבכורה של רן בן שמעון במכבי חיפה?",
        excerpt: "המאמן רן בן שמעון יעמוד לראשונה על הקווים במכבי חיפה.",
      },
    ]);
    assert.equal(haifaClusters.length, 1);
    assert.equal(haifaClusters[0].length, 2);

    // 3. Deni Avdija game cluster + Deni Avdija bonus cluster stay cleanly grouped (4 articles -> 2 clusters)
    const avdijaClusters = offlineOnly([
      {
        id: "av-game-1",
        sourceId: "sport5",
        feedHint: "general",
        headline: "אבדיה בלט בניצחון פורטלנד על הווריורס בדרך לרבע גמר גביע ה-NBA",
        excerpt: "דני אבדיה קלע 26 נקודות והוביל את פורטלנד לרבע גמר גביע ה-NBA.",
      },
      {
        id: "av-game-2",
        sourceId: "ynet",
        feedHint: "general",
        headline: "26 נקודות לדני אבדיה, פורטלנד ניצחה ועלתה לרבע גמר גביע ה-NBA",
        excerpt: "אבדיה הוביל את פורטלנד בניצחון על גולדן סטייט ווריורס בדרך לרבע הגמר.",
      },
      {
        id: "av-bonus-1",
        sourceId: "sport5",
        feedHint: "general",
        headline: "בעקבות ההעפלה: הבונוס הכספי הענק שקיבל דני אבדיה ב-NBA",
        excerpt: "דני אבדיה הרוויח בונוס כספי משמעותי בגביע ה-NBA.",
      },
      {
        id: "av-bonus-2",
        sourceId: "ynet",
        feedHint: "general",
        headline: "רבע הגמר הוא רק ההתחלה: הבונוס הענק שמחכה לדני אבדיה בגביע ה-NBA",
        excerpt: "דני אבדיה זכה לבונוס כספי על העלייה בגביע ה-NBA.",
      },
    ]);
    assert.equal(avdijaClusters.length, 2);
    assert.equal(avdijaClusters[0].length, 2);
    assert.equal(avdijaClusters[1].length, 2);

    // 4. Messi + Inter Miami MLS playoff elimination
    const messiClusters = offlineOnly([
      {
        id: "messi-mls-1",
        sourceId: "one",
        headline: "מסי סיים את 2026: אינטר מיאמי הודחה מפלייאוף ה-MLS",
        excerpt: "ליאו מסי ואינטר מיאמי סיימו את העונה בפלייאוף.",
      },
      {
        id: "messi-mls-2",
        sourceId: "ynet",
        headline: "האלופה בחוץ: מסי ואינטר מיאמי הודחו מפלייאוף ה-MLS",
        excerpt: "אינטר מיאמי של ליאו מסי הודחה מהפלייאוף.",
      },
    ]);
    assert.equal(messiClusters.length, 1);
    assert.equal(messiClusters[0].length, 2);
    assert.ok(extractNormalizedContentTokens("בבאטומי").includes("באטומי"));
  });

  it("rejects Israeli betting odds promos such as Hapoel Beer Sheva vs Besiktas odds", () => {
    const rejected = isOffTopicOrPromo(
      "https://www.one.co.il/Article/539899.html",
      "תנצח בבאטומי? היחס לניצחון של ב\"ש על בשיקטאש כל היחסים בפנים ובמועצה רואים בה אנדרדוג",
      220
    );
    assert.equal(rejected, true);
  });

  it("blocks disjoint-club NBA Cup merges (Lakers vs Avdija) and extracted bonus vs game merges", () => {
    const avdijaGame = prepareArticle({
      id: "extracted-av-game",
      sourceId: "sport5",
      feedHint: "nba",
      headline: "אבדיה בלט בניצחון על הווריירס בדרך לרבע",
      extracted: {
        sport: "basketball",
        category: "nba",
        articleKind: "single_event",
        entityKeys: ["basketball:men:portland_trail_blazers", "basketball:men:golden_state_warriors"],
        people: ["deni_avdija"],
        eventFingerprintEn: "Deni Avdija leads Portland Trail Blazers past Golden State Warriors in NBA Cup",
      },
    });
    const lakersSpurs = prepareArticle({
      id: "extracted-lakers-spurs",
      sourceId: "espn",
      feedHint: "nba",
      headline: "The Lakers just got an important playoff lesson from the Spurs",
      extracted: {
        sport: "basketball",
        category: "nba",
        articleKind: "single_event",
        entityKeys: ["basketball:men:los_angeles_lakers", "basketball:men:san_antonio_spurs"],
        people: ["luka_doncic", "victor_wembanyama"],
        eventFingerprintEn: "Spurs defeat Lakers and Luka Doncic in NBA Cup matchup",
      },
    });
    const avdijaBonus = prepareArticle({
      id: "extracted-av-bonus",
      sourceId: "ynet",
      feedHint: "nba",
      headline: "רבע הגמר הוא רק ההתחלה: הבונוס הענק שמחכה לדני אבדיה",
      extracted: {
        sport: "basketball",
        category: "nba",
        articleKind: "feature_opinion",
        entityKeys: ["basketball:men:portland_trail_blazers"],
        people: ["deni_avdija"],
        eventFingerprintEn: "Financial bonus awaiting Deni Avdija and Portland in NBA Cup quarterfinals",
      },
    });

    assert.equal(canArticlesPotentiallyMerge(avdijaGame, lakersSpurs), false);
    assert.equal(canArticlesPotentiallyMerge(avdijaGame, avdijaBonus), false);
  });

  it("maps out-of-order Gemini extractions strictly by immutable string id without drifting onto neighbors", () => {
    const batch = [
      { id: "art-tottenham-1" },
      { id: "art-haifa-2" },
    ];
    const items = [
      {
        id: "art-haifa-2",
        sport: "football",
        category: "israeli-football",
        entityKeys: ["football:men:maccabi_haifa"],
        people: ["ran_ben_shimon"],
        eventFingerprintEn: "Ran Ben Shimon debut at Maccabi Haifa",
      },
      {
        id: "hallucinated-999",
        sport: "football",
        category: "global-stories",
        entityKeys: ["football:men:real_madrid"],
        people: [],
        eventFingerprintEn: "Should never attach to Tottenham",
      },
    ];

    const { extractedById, pendingIds } = mapExtractionBatchItems(items, batch);
    assert.equal(extractedById.has("art-haifa-2"), true);
    assert.equal(extractedById.get("art-haifa-2").people[0], "ran_ben_shimon");
    assert.equal(extractedById.has("art-tottenham-1"), false);
    assert.equal(pendingIds.has("art-tottenham-1"), true);
    assert.equal(extractedById.size, 1);
  });

  it("maps Judge verdicts strictly by immutable pairKey without index drift", () => {
    const articles = [
      prepareArticle({
        id: "art-a",
        sourceId: "one",
        headline: "בני סכנין נגד מכבי חיפה: בכורה לבן שמעון",
        extracted: {
          sport: "football",
          category: "israeli-football",
          entityKeys: ["football:men:maccabi_haifa", "football:men:bnei_sakhnin"],
          people: ["ran_ben_shimon"],
        },
      }),
      prepareArticle({
        id: "art-b",
        sourceId: "ynet",
        headline: "מכבי חיפה מתכוננת לסכנין עם רן בן שמעון",
        extracted: {
          sport: "football",
          category: "israeli-football",
          entityKeys: ["football:men:maccabi_haifa", "football:men:bnei_sakhnin"],
          people: ["ran_ben_shimon"],
        },
      }),
      prepareArticle({
        id: "art-c",
        sourceId: "sport5",
        headline: "ברוניניו נפצע באימון מכבי חיפה",
        extracted: {
          sport: "football",
          category: "israeli-football",
          entityKeys: ["football:men:maccabi_haifa"],
          people: ["baroninho"],
        },
      }),
    ];
    const slice = [
      { i: 0, j: 1, similarity: 0.9 },
      { i: 0, j: 2, similarity: 0.8 },
    ];
    // Swapped order + explicit false verdict for unrelated injury story
    const verdicts = [
      { pairKey: "art-a::art-c", sameEvent: false },
      { pairKey: "art-a::art-b", sameEvent: true },
    ];

    const accepted = mapJudgeVerdicts(verdicts, slice, articles);
    assert.equal(accepted.length, 1);
    assert.deepEqual({ i: accepted[0].i, j: accepted[0].j }, { i: 0, j: 1 });
  });
});

describe("Engine V2 Event Lifecycle, Sub-Event Split & Grounding Guard", () => {
  it("handles Beitar Derby lifecycle and splits bus rock-throwing & injury into separate stories", () => {
    const articles = [
      prepareArticle({
        id: "beitar-preview",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        pubDateTimestamp: NOW - 8 * 3600 * 1000,
        wordCount: 733,
        headline: '"אם בית"ר חושבת שהיא באה לטיול, היא תופתע": הדרבי הירושלמי חוזר',
        extracted: {
          sport: "football",
          category: "israeli-football",
          entityKeys: ["football:men:beitar_jerusalem", "football:men:hapoel_jerusalem"],
          eventFingerprintEn: "Beitar Jerusalem visits Hapoel Jerusalem in Jerusalem Derby preview",
        },
      }),
      prepareArticle({
        id: "beitar-final",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        pubDateTimestamp: NOW - 2 * 3600 * 1000,
        wordCount: 250,
        headline: "העיר שלה: בית\"ר ירושלים גברה 1:3 על הפועל ירושלים בדרבי",
        extracted: {
          sport: "football",
          category: "israeli-football",
          entityKeys: ["football:men:beitar_jerusalem", "football:men:hapoel_jerusalem"],
          eventFingerprintEn: "Beitar Jerusalem beats Hapoel Jerusalem 3-1 in Jerusalem Derby",
        },
      }),
      prepareArticle({
        id: "beitar-bus-walla",
        sourceId: "walla",
        sourceName: "וואלה! ספורט",
        sourceLang: "he",
        pubDateTimestamp: NOW - 90 * 60 * 1000,
        headline: "צפו: אוהדים של בית\"ר השליכו סלעים על אוטובוס הפועל ירושלים, שמשות נופצו",
        extracted: {
          sport: "football",
          category: "israeli-football",
          entityKeys: ["football:men:beitar_jerusalem", "football:men:hapoel_jerusalem"],
          eventFingerprintEn: "Beitar fans throw rocks shattering Hapoel Jerusalem bus windows",
        },
      }),
      prepareArticle({
        id: "beitar-bus-one",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        pubDateTimestamp: NOW - 80 * 60 * 1000,
        headline: "אבנים הושלכו לעבר אוטובוס אוהדי הפועל ירושלים בדרבי",
        extracted: {
          sport: "football",
          category: "israeli-football",
          entityKeys: ["football:men:beitar_jerusalem", "football:men:hapoel_jerusalem"],
          eventFingerprintEn: "Rocks thrown at Hapoel Jerusalem fan bus after derby",
        },
      }),
      prepareArticle({
        id: "beitar-injury-shua",
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        pubDateTimestamp: NOW - 60 * 60 * 1000,
        headline: "ההסבר של בית\"ר י-ם לפציעה של ירדן שועה",
        extracted: {
          sport: "football",
          category: "israeli-football",
          entityKeys: ["football:men:beitar_jerusalem"],
          people: ["yarden_shua"],
          eventFingerprintEn: "Beitar Jerusalem explains Yarden Shua injury",
        },
      }),
    ];

    assert.equal(detectEventPhase(articles[0]), "pre_match");
    assert.equal(detectEventPhase(articles[1]), "final_result");
    assert.equal(detectSubEventType(articles[2], "general"), "fan_violence_incident");
    assert.equal(detectSubEventType(articles[4], "general"), "injury_report");

    assert.equal(canArticlesPotentiallyMerge(articles[1], articles[2]), false);
    assert.equal(canArticlesPotentiallyMerge(articles[1], articles[4]), false);
    assert.equal(canArticlesPotentiallyMerge(articles[2], articles[3]), true);

    const matchGroup = applyClusterCapsAndOrigin([articles[0], articles[1]]);
    assert.equal(matchGroup.articles[0].id, "beitar-final");
    assert.equal(
      matchGroup.articles.some((a) => a.id === "beitar-preview"),
      false,
      "Stale pre-match preview must be pruned once final result arrives"
    );
  });

  it("prunes live tickers once final score arrives and isolates Omer Peretz off-pitch drama", () => {
    const liveArt = prepareArticle({
      id: "mta-live",
      sourceId: "sport5",
      sourceLang: "he",
      pubDateTimestamp: NOW - 3 * 3600 * 1000,
      headline: "חי בספורט4: מכבי ת\"א - הפועל פ\"ת 0:2 (מחצית 2)",
      extracted: {
        sport: "football",
        category: "israeli-football",
        entityKeys: ["football:men:maccabi_tel_aviv", "football:men:hapoel_petah_tikva"],
      },
    });
    const finalArt = prepareArticle({
      id: "mta-final",
      sourceId: "walla",
      sourceLang: "he",
      pubDateTimestamp: NOW - 30 * 60 * 1000,
      headline: "מצאה את הפתח: מכבי ת\"א חזרה לפסגה עם 1:3 על הפועל פ\"ת",
      extracted: {
        sport: "football",
        category: "israeli-football",
        entityKeys: ["football:men:maccabi_tel_aviv", "football:men:hapoel_petah_tikva"],
      },
    });
    const peretzDrama1 = prepareArticle({
      id: "peretz-sport5",
      sourceId: "sport5",
      sourceLang: "he",
      headline: "\"הכפישו אותי. להרים טלפון וללכלך זה שפל\"",
      extracted: {
        sport: "football",
        category: "israeli-football",
        entityKeys: ["football:men:hapoel_petah_tikva"],
        people: ["omer_peretz"],
      },
    });
    const peretzDrama2 = prepareArticle({
      id: "peretz-walla",
      sourceId: "walla",
      sourceLang: "he",
      headline: "עומר פרץ על הדיווחים עליו: \"מתחת לחגורה, רמה נמוכה\" | צפו",
      extracted: {
        sport: "football",
        category: "israeli-football",
        entityKeys: ["football:men:hapoel_petah_tikva"],
        people: ["omer_peretz"],
      },
    });

    assert.equal(detectEventPhase(liveArt), "live");
    assert.equal(detectEventPhase(finalArt), "final_result");
    assert.equal(canArticlesPotentiallyMerge(finalArt, peretzDrama1), false);
    assert.equal(canArticlesPotentiallyMerge(peretzDrama1, peretzDrama2), true);

    const prunedMatch = applyClusterCapsAndOrigin([liveArt, finalArt]);
    assert.equal(prunedMatch.articles.length, 1);
    assert.equal(prunedMatch.articles[0].id, "mta-final");

    // In off-pitch drama cluster, clear named headline beats vague quote-only headline
    const dramaGroup = applyClusterCapsAndOrigin([peretzDrama1, peretzDrama2]);
    assert.equal(dramaGroup.articles[0].id, "peretz-walla");
  });

  it("blocks Tottenham/score hallucinations in Man Utd vs Brentford synthesis via verifyGroundedHebrewOutput", () => {
    const sources = [
      {
        headline: "Poch suffers nightmare Old Trafford debut as brilliant Brentford pile on misery",
        excerpt: "Manchester United lost 4-0 to Brentford at Old Trafford under Mauricio Pochettino.",
        entityKeys: ["football:men:man_utd", "football:men:brentford"],
      },
      {
        headline: "Brentford aim for 'special things' after ending 89-year Old Trafford wait",
        excerpt: "Brentford thrashed Man Utd at Old Trafford.",
        entityKeys: ["football:men:man_utd", "football:men:brentford"],
      },
    ];

    const ghostClubCheck = verifyGroundedHebrewOutput(
      "מנצ'סטר יונייטד הובסה 4:0 לטוטנהאם הוטספור בבכורה של פוצ'טינו",
      sources,
      ["football:men:man_utd", "football:men:brentford"]
    );
    assert.equal(ghostClubCheck.grounded, false);
    assert.ok(ghostClubCheck.ungroundedClubs.includes("טוטנהאם"));

    const ghostScoreCheck = verifyGroundedHebrewOutput(
      "מנצ'סטר יונייטד הפסידה 5:0 לברנטפורד",
      sources
    );
    assert.equal(ghostScoreCheck.grounded, false);

    const validCheck = verifyGroundedHebrewOutput(
      "מנצ'סטר יונייטד הובסה 4:0 לברנטפורד בבכורה של פוצ'טינו באולד טראפורד",
      sources
    );
    assert.equal(validCheck.grounded, true);
  });

  it("suppresses superseded standalone pre-match clusters and stale >3h standalone live tickers", () => {
    const stories = [
      {
        id: "cluster-preview",
        eventPhase: "pre_match",
        pubDateTimestamp: NOW - 4 * 3600 * 1000,
        entityKeys: ["football:men:beitar_jerusalem", "football:men:hapoel_jerusalem"],
      },
      {
        id: "cluster-final",
        eventPhase: "final_result",
        pubDateTimestamp: NOW - 60 * 60 * 1000,
        entityKeys: ["football:men:beitar_jerusalem", "football:men:hapoel_jerusalem"],
      },
      {
        id: "cluster-stale-live",
        eventPhase: "live",
        pubDateTimestamp: NOW - 4 * 3600 * 1000,
        entityKeys: ["football:men:maccabi_haifa"],
      },
    ];

    const kept = suppressSupersededPreMatchClusters(stories, NOW);
    assert.deepEqual(kept.map((s) => s.id), ["cluster-final"]);
  });

  it("routes all non-Tottenham/non-Israeli football (La Liga, Premier League) to uefa-tournaments and detects 'תקפו' violence", () => {
    assert.equal(normalizeStoryCategory("football", "global-stories", "לה ליגה"), "uefa-tournaments");
    assert.equal(normalizeStoryCategory("football", "global-stories", "פרמייר ליג"), "uefa-tournaments");
    assert.equal(normalizeStoryCategory("basketball", "israeli-basketball", "יורוליג"), "euroleague");
    assert.equal(normalizeStoryCategory("football", "tottenham", "פרמייר ליג"), "tottenham");
    assert.equal(normalizeStoryCategory("football", "israeli-football", "ליגת העל"), "israeli-football");
    assert.equal(normalizeStoryCategory("other", "global-stories", "ספורט עולמי"), "global-stories");

    assert.equal(
      validateAndNormalizeCompetitionBadge(
        "ליגת האלופות",
        "קנדה ומקסיקו הבטיחו את מקומן בגביע העולם ובאולימפיאדה",
        "uefa-tournaments"
      ),
      "גביע העולם"
    );
    assert.equal(
      validateAndNormalizeCompetitionBadge(
        "פרמייר ליג",
        "סוונסי נגד קארדיף בצ'מפיונשיפ: חדשות הרכבים",
        "uefa-tournaments"
      ),
      "צ'מפיונשיפ"
    );
    assert.equal(
      detectEventPhase({ headline: "סוונסי נגד קארדיף: חדשות הרכבים ושידור חי" }),
      "live"
    );

    assert.equal(
      detectSubEventType(
        { headline: "הפועל ירושלים סוערת: אוהדי בית\"ר תקפו ללא בושה, איפה המשטרה?" },
        "aftermath"
      ),
      "fan_violence_incident"
    );
  });

  it("merges same-match live tickers across evolving minutes/scores and enforces 2.5h expiry + dedupe", () => {
    const articles = [
      {
        id: "art-barca-59",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        headline: "דקה 59: דפורטיבו - ברצלונה 4:1",
        excerpt: "המשחק מתקיים במסגרת המחזור ה-14 בליגה הספרדית.",
        pubDateTimestamp: NOW - 15 * 60 * 1000,
        originalUrl: "https://ynet.co.il/sport/barca-59",
      },
      {
        id: "art-barca-60",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        headline: "דקה 60: דפורטיבו - ברצלונה 3:1",
        excerpt: "התמודדות בליגה הספרדית במסגרת המחזור ה-14.",
        pubDateTimestamp: NOW - 5 * 60 * 1000,
        originalUrl: "https://one.co.il/barca-60",
      },
    ];

    const { clusters } = runDeterministicClustering(articles);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].length, 2);

    assert.equal(extractLiveMinute("סיום: ברצלונה - דפורטיבו 3:1"), 999);
    assert.equal(stripLiveNoiseForMatchKey("חי: מכבי חיפה - ברצלונה 1:0"), "מכבי חיפה - ברצלונה");
    assert.equal(stripLiveNoiseForMatchKey("מחצית בלונדון: ארסנל - סיטי 0:0"), "בלונדון: ארסנל - סיטי");

    const capped = applyClusterCapsAndOrigin(clusters[0]);
    assert.equal(capped.articles[0].headline, "דקה 60: דפורטיבו - ברצלונה 3:1");

    const surviving = suppressSupersededPreMatchClusters(
      [
        {
          id: "cluster-barca-59",
          headline: "דקה 59: דפורטיבו - ברצלונה 4:1",
          eventPhase: "live",
          sport: "football",
          gender: "men",
          pubDateTimestamp: NOW - 15 * 60 * 1000,
          independentSourceCount: 1,
          entityKeys: ["football:men:deportivo", "football:men:barcelona"],
          articles: [articles[0]],
        },
        {
          id: "cluster-barca-60",
          headline: "דקה 60: דפורטיבו - ברצלונה 3:1",
          eventPhase: "live",
          sport: "football",
          gender: "men",
          pubDateTimestamp: NOW - 5 * 60 * 1000,
          independentSourceCount: 1,
          entityKeys: ["football:men:deportivo", "football:men:barcelona"],
          articles: [articles[1]],
        },
        {
          id: "cluster-arsenal-stale",
          headline: "דקה 6: ארסנל - מנ. סיטי 0:0",
          eventPhase: "live",
          sport: "football",
          gender: "men",
          pubDateTimestamp: NOW - 3 * 3600 * 1000,
          entityKeys: ["football:men:arsenal", "football:men:manchester_city"],
          articles: [],
        },
      ],
      NOW
    );
    assert.deepEqual(surviving.map((s) => s.id), ["cluster-barca-60"]);
  });

  it("busts raw_articles cache on live tickers or mutated headlines, validates articleKind enum, and flags schedule times as pre_match", () => {
    assert.equal(
      shouldBustRawCache(
        { headline: "דקה 6: ארסנל - מנ. סיטי 0:0", extraction: { eventPhase: "live" } },
        { headline: "דקה 6: ארסנל - מנ. סיטי 0:0" }
      ),
      true
    );
    assert.equal(
      shouldBustRawCache(
        { headline: "דקה 6: ארסנל - מנ. סיטי 0:0", extraction: { eventPhase: "general" } },
        { headline: "במשחק ענק: 2:2 בין ארסנל למנ. סיטי" }
      ),
      true
    );
    assert.equal(
      shouldBustRawCache(
        { headline: "ריאל מדריד סיכמה עם בלם חדש", extraction: { eventPhase: "general" } },
        { headline: "ריאל מדריד סיכמה עם בלם חדש" }
      ),
      false
    );

    const mapped = mapExtractionBatchItems(
      [
        {
          id: "art-typo-kind",
          sport: "football",
          category: "uefa-tournaments",
          articleKind: "iffeature_opinion",
          eventPhase: "general",
          subEventType: "general_news",
        },
      ],
      [{ id: "art-typo-kind", headline: "בחינת שופטי ה-VAR" }]
    );
    assert.equal(mapped.extractedById.get("art-typo-kind").articleKind, undefined);

    const contractErr = validateStoryContract({
      id: "cluster-bad-kind",
      headline: "כותרת תקינה בעברית",
      summary: "תקציר תקין בעברית מלאה של הכתבה",
      category: "nba",
      storyType: "breaking",
      articleKind: "iffeature_opinion",
      pubDateTimestamp: NOW,
      articles: [{ id: "a1" }],
    });
    assert.equal(contractErr.valid, false);
    assert.ok(contractErr.errors.some((e) => e.includes("articleKind")));

    assert.equal(detectEventPhase({ headline: "01:00: ג'ה מוראנט חוזר מול ניו אורלינס" }), "pre_match");
  });

  it("allows Stage B Judge to merge non-match general_news + transfer_contract pairs while blocking transfer_contract vs match results", () => {
    const ronaldoGeneral = {
      id: "art-one-ronaldo",
      sourceId: "one",
      sourceName: "ONE",
      sourceLang: "he",
      headline: "רונאלדו עומד להתאמן עם בנו לראשונה באל נאסר",
      pubDateTimestamp: NOW - 30 * 60 * 1000,
      extracted: {
        sport: "football",
        category: "uefa-tournaments",
        eventPhase: "pre_match",
        subEventType: "general_news",
        entityKeys: ["football:men:al_nassr"],
        people: ["cristiano_ronaldo"],
        eventFingerprintEn: "cristiano ronaldo set to train with son at al nassr",
      },
    };
    const ronaldoTransferTag = {
      id: "art-ynet-ronaldo",
      sourceId: "ynet",
      sourceName: "Ynet ספורט",
      sourceLang: "he",
      headline: "הרגע ההיסטורי מתקרב? כריסטיאנו רונאלדו ובנו יתאמנו יחד באל-נאסר",
      pubDateTimestamp: NOW - 2 * 3600 * 1000,
      extracted: {
        sport: "football",
        category: "uefa-tournaments",
        eventPhase: "general",
        subEventType: "transfer_contract",
        entityKeys: ["football:men:al_nassr"],
        people: ["cristiano_ronaldo"],
        eventFingerprintEn: "cristiano ronaldo and son expected to train together at al nassr",
      },
    };

    const { clusters } = runDeterministicClustering([ronaldoGeneral, ronaldoTransferTag]);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].length, 2);

    assert.equal(
      canArticlesPotentiallyMerge(
        {
          headline: "בונוס של מיליון דולר לאבדיה בעקבות השיא",
          sport: "basketball",
          gender: "men",
          eventPhase: "general",
          subEventType: "transfer_contract",
          entityKeys: ["basketball:men:portland_trail_blazers"],
        },
        {
          headline: "פורטלנד ניצחה את בוסטון 110:104",
          sport: "basketball",
          gender: "men",
          eventPhase: "final_result",
          subEventType: "match_coverage",
          entityKeys: ["basketball:men:portland_trail_blazers"],
        }
      ),
      false
    );
  });

  it("detects basketball scorelines, prevents basketball->football misrouting, and merges drifted NT entity slugs (run 46535631883 regression)", () => {
    // 1. Structural basketball scoreline detection (excluding clock times, football scores, and financial ranges)
    assert.equal(hasBasketballScoreline("חזרה לסורה: ישראל הפסידה 84:73 ללטביה"), true);
    assert.equal(hasBasketballScoreline("אחרי 3 הארכות: 126:130 לצרפת על שבדיה"), true);
    assert.equal(hasBasketballScoreline("21:30: מכבי תל אביב מול הפועל באר שבע"), false);
    assert.equal(hasBasketballScoreline("23:55: ריאל מדריד נגד ברצלונה"), false);
    assert.equal(hasBasketballScoreline("מ.ס. אשדוד חזרה לפסגה, בני יהודה חילצה 3:3 בעפולה"), false);
    assert.equal(hasBasketballScoreline("דרישת השחרור עומדת על 50-60 מיליון אירו"), false);

    // 2. Deterministic extractor & normalizeStoryCategory never strand basketball in football categories
    const ilBasketball = extractEventDeterministic({
      headline: "חזרה לסורה: ישראל הפסידה 84:73 ללטביה",
      excerpt: "נבחרת ישראל נכנעה במשחק הכדור בלטביה.",
      feedHint: "general",
    });
    assert.equal(ilBasketball.sport, "basketball");
    assert.equal(ilBasketball.category, "israeli-basketball");

    const globalBasketball = extractEventDeterministic({
      headline: "אחרי 3 הארכות: 126:130 לצרפת על שבדיה",
      excerpt: "מותחן ענק במוקדמות.",
      feedHint: "general",
    });
    assert.equal(globalBasketball.sport, "basketball");
    assert.equal(globalBasketball.category, "global-stories");

    assert.equal(normalizeStoryCategory("basketball", "israeli-football", "נבחרת ישראל"), "israeli-basketball");
    assert.equal(normalizeStoryCategory("basketball", "uefa-tournaments", "ספורט עולמי"), "global-stories");
    assert.equal(normalizeStoryCategory("football", "israeli-football", "גביע העולם"), "uefa-tournaments");
    assert.equal(normalizeStoryCategory("football", "israeli-football", "פרמייר ליג"), "uefa-tournaments");

    // 3. Entity-slug drift across Gemini batches still canonicalizes and merges verbatim duplicate cards
    assert.deepEqual(
      canonicalizeEntityKeys(["basketball:men:israel_national_team", "basketball:men:latvia_nt"]),
      ["basketball:men:israel", "basketball:men:latvia"]
    );

    const dupBasketballArticles = [
      {
        id: "art-ynet-il-latvia",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        headline: "ממשיכה לאכזב: ישראל הפסידה 84:73 ללטביה",
        pubDateTimestamp: NOW - 20 * 60 * 1000,
        extracted: {
          sport: "basketball",
          category: "israeli-basketball",
          competitionBadge: "נבחרת ישראל",
          eventPhase: "final_result",
          subEventType: "match_coverage",
          entityKeys: ["basketball:men:israel_national_team", "basketball:men:latvia_national_team"],
          eventFingerprintEn: "israel loses 84-73 to latvia",
        },
      },
      {
        id: "art-one-il-latvia",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        headline: "ממשיכה לאכזב: ישראל הפסידה 84:73 ללטביה",
        pubDateTimestamp: NOW - 15 * 60 * 1000,
        extracted: {
          sport: "basketball",
          category: "israeli-basketball",
          competitionBadge: "ספורט עולמי",
          eventPhase: "final_result",
          subEventType: "match_coverage",
          entityKeys: ["basketball:men:israel", "basketball:men:latvia"],
          eventFingerprintEn: "israel national team beaten 84-73 by latvia",
        },
      },
    ];

    const { clusters } = runDeterministicClustering(dupBasketballArticles);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].length, 2);
  });

  it("enforces Hebrew boundaries in detectEventPhase() so 'ניצחון' never triggers final_result over pre_match/aftermath (run 46641599294 regression)", () => {
    assert.equal(
      detectEventPhase({
        headline:
          "טוטנהאם הוטספור תארח את פולהאם במסגרת הפרמייר ליג ביום חמישי באצטדיון טוטנהאם הוטספור, במטרה להשיג ניצחון שישי מדביק מתוך שבעה משחקים.",
      }),
      "pre_match"
    );
    assert.equal(
      detectEventPhase({ headline: "אחרי הניצחון הגדול: המאמן מגיב לשאלות העיתונאים" }),
      "aftermath"
    );
    assert.equal(detectEventPhase({ headline: "מכבי חיפה ניצחה 1:3" }), "final_result");
    assert.equal(detectEventPhase({ headline: "ברצלונה שלטה וניצחה 0:2" }), "final_result");
    assert.equal(detectEventPhase({ headline: "חי: ארסנל - מנ. סיטי 0:0" }), "live");
    assert.notEqual(detectEventPhase({ headline: "חיפה מתכוננת למשחק הליגה" }), "live");
  });

  it("merges injury-recovery match recaps (Avdija returns from injury + 20pts/15reb) and drops link-digest/promo stubs", () => {
    const recoveryRecap = {
      id: "art-ynet-avdija-recovery",
      sourceId: "ynet",
      sourceName: "Ynet ספורט",
      sourceLang: "he",
      feedHint: "nba",
      headline: "אבדיה התאושש מהפציעה עם דאבל-דאבל, פורטלנד הפסידה למינסוטה",
      excerpt: "פורטלנד טרייל בלייזרס נכנעה למינסוטה טימברוולבס.",
      pubDateTimestamp: NOW - 30 * 60 * 1000,
      extracted: {
        sport: "basketball",
        category: "nba",
        competitionBadge: "NBA",
        eventPhase: "final_result",
        subEventType: detectSubEventType(
          { headline: "אבדיה התאושש מהפציעה עם דאבל-דאבל, פורטלנד הפסידה למינסוטה" },
          "final_result"
        ),
        entityKeys: ["basketball:men:portland_trail_blazers", "basketball:men:minnesota_timberwolves"],
        people: ["deni_avdija"],
        eventFingerprintEn: "deni avdija returns from injury with double double in portland loss to minnesota",
      },
    };
    const boxRecap = {
      id: "art-sport5-avdija-20",
      sourceId: "sport5",
      sourceName: "ספורט 5",
      sourceLang: "he",
      feedHint: "nba",
      headline: "20 נק' ו-15 ריב' לאבדיה בהפסד למינסוטה",
      excerpt: "פורטלנד נוצחה על ידי מינסוטה למרות משחק גדול של הפורוורד הישראלי.",
      pubDateTimestamp: NOW - 20 * 60 * 1000,
      extracted: {
        sport: "basketball",
        category: "nba",
        competitionBadge: "NBA",
        eventPhase: "final_result",
        subEventType: "match_coverage",
        entityKeys: ["basketball:men:portland_trail_blazers", "basketball:men:minnesota_timberwolves"],
        people: ["deni_avdija"],
        eventFingerprintEn: "deni avdija 20 points 15 rebounds in blazers loss to minnesota",
      },
    };

    assert.equal(recoveryRecap.extracted.subEventType, "match_coverage");
    const { clusters } = runDeterministicClustering([recoveryRecap, boxRecap]);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].length, 2);

    assert.equal(isOffTopicOrPromo("https://cfc.example/1", "Tottenham Hotspur News: Links and updates"), true);
    assert.equal(isOffTopicOrPromo("https://cbs.example/2", "Best Kalshi promo code CBSSPORTS55: Claim $55"), true);
  });

  it("prevents NBA 'championship' from triggering EFL צ'מפיונשיפ and keeps negated non-violence statements as off_pitch_drama", () => {
    assert.equal(
      detectExplicitCompetitionBadge("Doncic eyeing an NBA championship with the Los Angeles Lakers"),
      "NBA"
    );
    assert.equal(
      validateAndNormalizeCompetitionBadge("צ'מפיונשיפ", "Luka Doncic eyeing a championship with Lakers", "nba"),
      "NBA"
    );
    assert.equal(
      detectExplicitCompetitionBadge("Leeds climb top of EFL Championship table"),
      "צ'מפיונשיפ"
    );

    const policySub = detectSubEventType({
      headline: 'תתאפשר הכנסת דגלי פלסטין נגד מכבי ת"א',
      excerpt: "המשטרה בספרד חזרה בה: ''הצגת דגל רשמי אינה מהווה עבירת שנאה או אלימות''",
    });
    assert.equal(policySub, "off_pitch_drama");
  });

  it("blocks stale ungrounded 1:2 scoreline reuse, matches 6-paragraph CDN truncation parity, and self-heals via enforceStoryGrounding (run 47058451553 regression)", () => {
    const palaceArticles = [
      {
        sourceId: "bbc",
        sourceName: "BBC Sport",
        headline: "Estevao's escape act drags Chelsea manager Alonso back from crisis point",
        excerpt: "Chelsea manager Xabi Alonso is pulled back from crisis point by a late win against Crystal Palace.",
        contentParagraphs: [
          "Heartbreak for Palace as Chelsea end losing streak in dramatic fashion.",
          "Crystal Palace led through Jean-Philippe Mateta before Chelsea struck twice in added time.",
          "Levi Colwill and Estevao scored late at Stamford Bridge.",
          "Alonso celebrated on the pitch.",
          "Chelsea face Liverpool next.",
          "Fans praised the dramatic comeback.",
          // Paragraph 7+ is stripped by writeCdnFeeds() -> must NOT ground a 1:2 summary scoreline
          "Final result Chelsea 2-1 Crystal Palace.",
        ],
      },
    ];

    const poisonedCachedStory = {
      id: "cluster-2e24e26874f7",
      headline: "אסטבאו מציל את צ'לסי עם ניצחון דרמטי על קריסטל פאלאס",
      summary: "צ'לסי רשמה ניצחון דרמטי בדרך ל-1:2 על קריסטל פאלאס בסטמפורד ברידג'.",
      tldrBullets: [
        "צ'לסי גברה 1:2 על קריסטל פאלאס בבית.",
        "לוי קולוויל ואסטבאו כבשו בתוספת הזמן.",
      ],
      entityKeys: ["football:men:chelsea", "football:men:crystal_palace"],
      articles: palaceArticles,
    };

    // 1. Cached `1:2` must fail `isStoryGrounded` (6-paragraph parity with `writeCdnFeeds()`)
    assert.equal(isStoryGrounded(poisonedCachedStory), false);
    assert.equal(
      verifyGroundedHebrewOutput("1:2", palaceArticles, poisonedCachedStory.entityKeys).grounded,
      false
    );

    // 2. Deterministic enforcement strips ungrounded 1:2 bullet and heals summary to grounded Hebrew
    const repaired = enforceStoryGrounding({ ...poisonedCachedStory });
    assert.equal(repaired.grounded, true);
    assert.equal(isStoryGrounded(repaired.story), true);
    assert.deepEqual(repaired.story.tldrBullets, ["לוי קולוויל ואסטבאו כבשו בתוספת הזמן."]);
    assert.equal(repaired.story.summary.includes("1:2"), false);

    // 3. Ungrounded headline cannot pass enforceStoryGrounding
    const ungroundedHead = enforceStoryGrounding({
      ...poisonedCachedStory,
      headline: "צ'לסי ניצחה 1:5 את קריסטל פאלאס",
    });
    assert.equal(ungroundedHead.grounded, false);
  });
});
