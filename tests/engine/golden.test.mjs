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
  detectArticleKind,
  detectExplicitCompetitionBadge,
  canonicalizeEntityKeys,
} from "../../src/scripts/engine/extractEvent.mjs";
import {
  findCandidatePairs,
  judgePairDeterministic,
  clusterExtractedArticles,
} from "../../src/scripts/engine/clusterEngine.mjs";
import { isOffTopicOrPromo } from "../../src/scripts/engine/validators.mjs";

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

  it("rejects Israeli betting odds promos such as Hapoel Beer Sheva vs Besiktas odds", () => {
    const rejected = isOffTopicOrPromo(
      "https://www.one.co.il/Article/539899.html",
      "תנצח בבאטומי? היחס לניצחון של ב\"ש על בשיקטאש כל היחסים בפנים ובמועצה רואים בה אנדרדוג",
      220
    );
    assert.equal(rejected, true);
  });
});
