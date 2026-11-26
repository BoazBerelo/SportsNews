/**
 * @fileoverview Golden Test Suite for SportPulse Phase 0 Clustering & Context Extraction.
 * Verifies deterministic event extraction, cross-lingual MUST MERGE clusters,
 * structural/entity MUST NOT MERGE guardrails, and off-topic/promo rejection.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { extractEventDeterministic } from "../../src/scripts/engine/extractEvent.mjs";
import {
  findCandidatePairs,
  judgePairDeterministic,
  clusterExtractedArticles,
} from "../../src/scripts/engine/clusterEngine.mjs";
import { isOffTopicOrPromo } from "../../src/scripts/engine/validators.mjs";

const NOW = Date.UTC(2026, 10, 26, 10, 0, 0);

/**
 * Enrich a raw article fixture with deterministic context extraction metadata.
 * @param {object} raw
 * @returns {object}
 */
function prepareArticle(raw) {
  return {
    pubDateTimestamp: NOW - 30 * 60 * 1000,
    wordCount: 350,
    excerpt: "",
    ...raw,
    ...extractEventDeterministic(raw),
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

describe("Golden Test Suite — MUST MERGE Cases", () => {
  it("merges Luca Williams-Barnett across 5 Tottenham outlets (including possessive 's and hyphenated surname)", () => {
    const articles = [
      {
        id: "art-bbc-1",
        sourceId: "bbc",
        sourceName: "BBC Sport",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Tottenham's Luca Williams-Barnett shines in senior breakout",
        excerpt: "Teenager Luca Williams-Barnett impressed in Tottenham Hotspur training.",
        originalUrl: "https://bbc.co.uk/sport/football/tottenham-williams-barnett",
      },
      {
        id: "art-guardian-2",
        sourceId: "guardian",
        sourceName: "The Guardian",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Luca Williams-Barnett's Tottenham rise continues after standout display",
        excerpt: "Spurs academy graduate Luca Williams-Barnett is pushing for minutes.",
        originalUrl: "https://theguardian.com/football/tottenham-williams-barnett",
      },
      {
        id: "art-sky-3",
        sourceId: "skysports",
        sourceName: "Sky Sports",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Who is Tottenham prospect Luca Williams-Barnett?",
        excerpt: "A closer look at Tottenham Hotspur midfielder Luca Williams-Barnett.",
        originalUrl: "https://skysports.com/football/tottenham-williams-barnett",
      },
      {
        id: "art-cartilage-4",
        sourceId: "cartilage",
        sourceName: "Cartilage Free Captain",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Williams-Barnett's breakout gives Tottenham fans reason for optimism",
        excerpt: "Luca Williams-Barnett stood out again for Tottenham.",
        originalUrl: "https://cartilagefreecaptain.sbnation.com/williams-barnett",
      },
      {
        id: "art-fl-5",
        sourceId: "footballlondon",
        sourceName: "Football.London",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "What Tottenham boss said about Luca Williams-Barnett's debut",
        excerpt: "Tottenham Hotspur manager praised Williams-Barnett after the match.",
        originalUrl: "https://football.london/tottenham-williams-barnett",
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
        feedHint: "general",
        headline: "דני אבדיה הצטיין, פורטלנד הפסידה על הבאזר",
        excerpt: "פורטלנד טרייל בלייזרס נכנעה לסל ניצחון דרמטי על הבאזר.",
        originalUrl: "https://one.co.il/article/avdija-portland-buzzer",
      },
      {
        id: "art-espn-bridges",
        sourceId: "espn",
        sourceName: "ESPN NBA",
        sourceLang: "en",
        feedHint: "nba",
        headline: "Miles Bridges hits buzzer-beater vs Trail Blazers",
        excerpt: "Charlotte Hornets beat Portland Trail Blazers on a late buzzer-beater.",
        originalUrl: "https://espn.com/nba/story/miles-bridges-buzzer-beater-blazers",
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
        feedHint: "general",
        headline: "50 נק׳ לוומבניאמה במשחק סן אנטוניו",
        excerpt: "ויקטור וומבניאמה סיפק הצגה היסטורית של 50 נקודות במדי סן אנטוניו.",
        originalUrl: "https://sports.walla.co.il/item/wemby-50",
      },
      {
        id: "art-espn-wemby",
        sourceId: "espn",
        sourceName: "ESPN NBA",
        sourceLang: "en",
        feedHint: "nba",
        headline: "Wembanyama scores 50 for San Antonio Spurs",
        excerpt: "Victor Wembanyama reached 50 points for the San Antonio Spurs.",
        originalUrl: "https://espn.com/nba/story/wembanyama-50-spurs",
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
        feedHint: "general",
        headline: "הסערה סביב הכרטיס האדום למסי",
        excerpt: "באינטר מיאמי זועמים אחרי ההחלטה להרחיק את ליאו מסי.",
        originalUrl: "https://ynet.co.il/sport/article/messi-red-card",
      },
      {
        id: "art-espn-messi",
        sourceId: "espn",
        sourceName: "ESPN FC",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "Lionel Messi red-card controversy",
        excerpt: "Inter Miami react to the red card shown to Lionel Messi.",
        originalUrl: "https://espn.com/soccer/story/messi-red-card-controversy",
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
        feedHint: "general",
        headline: "שאקיל לאבדיה בעברית: שלום, ברוך ה', שבת שלום",
        excerpt: "אחרי שקלע 33 נק' ב-111:116 של פורטלנד על סן אנטוניו, הישראלי התראיין אצל האגדות.",
        originalUrl: "https://www.one.co.il/Article/539883.html",
      },
      {
        id: "art-sport5-shaq",
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        feedHint: "general",
        headline: "\"שלום, ברוך השם\": שאק פנה לאבדיה בעברית",
        excerpt: "שאקיל אוניל וצ'ארלס בארקלי הרעיפו מחמאות על כוכב פורטלנד.",
        originalUrl: "https://www.sport5.co.il/articles.aspx?FolderID=8166&docID=1",
      },
      {
        id: "art-ynet-shaq",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        feedHint: "general",
        headline: "\"שלום, ברוך השם\": שאקיל אוניל בירך בעברית, בארקלי התלהב | צפו",
        excerpt: "אחרי עוד הצגה, שאק הפתיע את הכוכב בפנייה בעברית והוסיף עקיצה.",
        contentParagraphs: ["דני אבדיה שמע בשידור חי את הברכה של שאקיל אוניל ב-ESPN."],
        originalUrl: "https://www.ynet.co.il/sport/worldbasketball/article/shaq-avdija",
      },
      {
        id: "art-sport5-shimi",
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        feedHint: "general",
        headline: "\"חולה עליך\": תגובת שימי לסל הענק של דני",
        excerpt: "הישראלי סגר סיפור מול הספרס עם שלשת קלאץ' עם הלוח.",
        originalUrl: "https://www.sport5.co.il/articles.aspx?FolderID=8166&docID=2",
      },
      {
        id: "art-ynet-wolf",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        feedHint: "general",
        headline: "5 נקודות לדני וולף, ברוקלין עצרה את רצף ההפסדים מול מילווקי",
        excerpt: "ברוקלין ניצחה את מילווקי ב-NBA.",
        originalUrl: "https://www.ynet.co.il/sport/worldbasketball/article/deni-wolf",
      },
    ];

    const { clusters } = runDeterministicClustering(articles);
    assert.equal(clusters.length, 2);
    const avdijaCluster = clusters.find((cl) => cl.some((a) => a.id === "art-one-shaq"));
    const wolfCluster = clusters.find((cl) => cl.some((a) => a.id === "art-ynet-wolf"));
    assert.equal(avdijaCluster?.length, 4);
    assert.equal(wolfCluster?.length, 1);
  });

  it("badges Man Utd Champions League articles as ליגת האלופות, merges them, and isolates CL roundup", () => {
    const articles = [
      {
        id: "art-bbc-manutd-ucl",
        sourceId: "bbc",
        sourceName: "BBC Sport",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "Divots, howlers and bad decisions - dissecting Man Utd's draw in Lisbon",
        excerpt: "BBC Sport breaks down the chaos amid Manchester United's rollercoaster Champions League draw against Sporting in Lisbon.",
        originalUrl: "https://bbc.co.uk/sport/football/man-utd-sporting-draw",
      },
      {
        id: "art-sky-manutd-ucl",
        sourceId: "skysports",
        sourceName: "Sky Sports",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "Poch denied first Man Utd win by Lammens howler at Sporting",
        excerpt: "Mauricio Pochettino was denied a first victory as Manchester United head coach in Champions League action against Sporting.",
        originalUrl: "https://skysports.com/football/poch-man-utd-sporting",
      },
      {
        id: "art-espn-manutd-ucl",
        sourceId: "espn",
        sourceName: "ESPN FC",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "New coach, same mayhem: Man United remain their own worst enemy",
        excerpt: "Man United showed signs of progress under Mauricio Pochettino, but familiar mistakes cost them a UCL win against Sporting.",
        originalUrl: "https://espn.com/soccer/story/man-united-ucl-sporting",
      },
      {
        id: "art-espn-ucl-roundup",
        sourceId: "espn",
        sourceName: "ESPN FC",
        sourceLang: "en",
        feedHint: "football",
        isInternational: true,
        headline: "Champions League talking points: Should Man United be happy with chaotic draw?",
        excerpt: "Run the rule over Man United's draw with Sporting plus all the other moments from Matchday.",
        originalUrl: "https://espn.com/soccer/story/ucl-talking-points",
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
        excerpt: "LeBron James put the 76ers on his back with a 25-point triple-double in Wednesday's NBA Cup win over Miami.",
        originalUrl: "https://espn.com/nba/story/lebron-76ers-triple-double",
      },
      {
        id: "art-one-lebron",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        feedHint: "general",
        headline: "טריפל דאבל ללברון ג'יימס בניצחון פילדלפיה על מיאמי",
        excerpt: "לברון הוביל את הסיקסרס לניצחון 104:111 בגביע ה-NBA.",
        originalUrl: "https://one.co.il/Article/lebron-76ers-miami",
      },
      {
        id: "art-ynet-nba-roundup",
        sourceId: "ynet",
        sourceName: "Ynet ספורט",
        sourceLang: "he",
        feedHint: "general",
        headline: "טריפל דאבל ללברון, דוראנט הגיע ל-33,000 נקודות",
        excerpt: "25 נקודות לכוכב פילדלפיה על מיאמי, 20 לכוכב יוסטון מול פיניקס, ניצחון לניקס.",
        originalUrl: "https://www.ynet.co.il/sport/worldbasketball/article/lebron-durant-roundup",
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

  it("classifies Ironi Tiberias vs Hapoel Haifa preview as israeli-football (ליגת העל)", () => {
    const res = extractEventDeterministic({
      id: "art-one-tiberias",
      sourceId: "one",
      sourceName: "ONE",
      sourceLang: "he",
      feedHint: "general",
      headline: "זיו: \"מכוונים ל-3 נקודות, חייבים להתחיל לנצח\"",
      excerpt: "מאמן עירוני טבריה מתכונן למשחק נגד הפועל חיפה (שבת, 18:00).",
      originalUrl: "https://www.one.co.il/Article/539902.html",
    });
    assert.equal(res.category, "israeli-football");
    assert.equal(res.competitionBadge, "ליגת העל");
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

  it("classifies Yotam Hanochi national-team / Eurobasket interview mentioning Avdija as israeli-basketball, never nba", () => {
    const res = extractEventDeterministic({
      id: "art-ynet-hanochi",
      sourceId: "ynet",
      sourceName: "Ynet ספורט",
      sourceLang: "he",
      feedHint: "general",
      headline: "יותם חנוכי חולם בגדול: \"אני מוכן לנבחרת. הרווחתי את זה\"",
      excerpt: "יותם חנוכי מחבק כל זימון, נזכר בזכייה עם אבדיה והעתודה ביורובאסקט בירושלים.",
      originalUrl: "https://www.ynet.co.il/sport/israelibasketball/article/hanochi",
    });
    assert.equal(res.sport, "basketball");
    assert.equal(res.category, "israeli-basketball");
    assert.equal(res.competitionBadge, "ליגת ווינר סל");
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
        feedHint: "general",
        headline: "דני אבדיה ופורטלנד רשמו הפסד דרמטי",
        excerpt: "דני אבדיה קלע 22 נקודות במדי פורטלנד.",
        originalUrl: "https://one.co.il/article/avdija-portland",
      },
      {
        id: "art-wemby-2",
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        feedHint: "general",
        headline: "וומבניאמה להט עם 50 נק׳ בניצחון סן אנטוניו",
        excerpt: "סן אנטוניו חגגה ערב היסטורי של וומבניאמה.",
        originalUrl: "https://sport5.co.il/articles.aspx?FolderID=403&docID=2",
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    assert.equal(judgePairDeterministic(extracted[0], extracted[1]), false);
    assert.equal(clusters.length, 2);
  });

  it("classifies Ran Ben Shimon at Maccabi Haifa as ליגת העל and never merges with Yossi Abuksis Israel NT", () => {
    const articles = [
      {
        id: "art-haifa-rbs",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        feedHint: "general",
        headline: "רן בן שמעון העביר אימון בכורה במכבי חיפה",
        excerpt: "המאמן החדש של מכבי חיפה שוחח עם השחקנים לקראת המשחק הקרוב בליגת העל.",
        originalUrl: "https://one.co.il/article/rbs-maccabi-haifa",
      },
      {
        id: "art-nt-abuksis",
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        feedHint: "general",
        headline: "יוסי אבוקסיס מועמד לאמן את נבחרת ישראל",
        excerpt: "בהתאחדות שוקלים למנות את יוסי אבוקסיס למאמן נבחרת ישראל.",
        originalUrl: "https://sport5.co.il/articles.aspx?FolderID=64&docID=3",
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    assert.equal(extracted[0].category, "israeli-football");
    assert.equal(extracted[0].competitionBadge, "ליגת העל");
    assert.notEqual(extracted[0].competitionBadge, "נבחרת ישראל");
    assert.equal(extracted[1].competitionBadge, "נבחרת ישראל");
    assert.equal(judgePairDeterministic(extracted[0], extracted[1]), false);
    assert.equal(clusters.length, 2);
  });

  it("marks NBA nightly roundup as roundup_multi_event and blocks merging with a single-game Avdija article", () => {
    const articles = [
      {
        id: "art-roundup",
        sourceId: "walla",
        sourceName: "וואלה! ספורט",
        sourceLang: "he",
        feedHint: "general",
        headline: "50 נק' לוומבניאמה, סל ניצחון למארי מול בוסטון ואבדיה נעצר",
        excerpt: "לילה עמוס ב-NBA עם שלל משחקים ותוצאות.",
        originalUrl: "https://sports.walla.co.il/item/nba-roundup-1",
      },
      {
        id: "art-avdija-single",
        sourceId: "sport5",
        sourceName: "ספורט 5",
        sourceLang: "he",
        feedHint: "general",
        headline: "דני אבדיה נעצר בהפסד פורטלנד",
        excerpt: "פורטלנד התקשתה בהתקפה ודני אבדיה סיים עם 11 נקודות.",
        originalUrl: "https://sport5.co.il/articles.aspx?FolderID=403&docID=4",
      },
    ];

    const { extracted, clusters } = runDeterministicClustering(articles);
    assert.equal(extracted[0].articleKind, "roundup_multi_event");
    assert.equal(extracted[1].articleKind, "single_event");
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
        excerpt: "Tottenham Hotspur train ahead of weekend Premier League fixture.",
        originalUrl: "https://bbc.co.uk/sport/football/tottenham-men-preview",
      },
      {
        id: "art-spurs-women",
        sourceId: "guardian",
        sourceName: "The Guardian",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Tottenham Women earn crucial WSL point in London derby",
        excerpt: "Tottenham Women battled back in the WSL clash.",
        originalUrl: "https://theguardian.com/football/tottenham-women-wsl",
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
        excerpt: "Tottenham Hotspur winger Savio faces weeks out with a hamstring injury.",
        originalUrl: "https://football.london/tottenham-savio-hamstring",
      },
      {
        id: "art-spurs-lwb",
        sourceId: "skysports",
        sourceName: "Sky Sports",
        sourceLang: "en",
        feedHint: "tottenham",
        headline: "Luca Williams-Barnett breakout excites Tottenham supporters",
        excerpt: "Tottenham teenager Luca Williams-Barnett earned rave reviews.",
        originalUrl: "https://skysports.com/football/tottenham-williams-barnett-breakout",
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
