"use strict";

// UX preview: demo fixtures. EVERYTHING here is demonstration data.
//
// - Topic ids, lesson numbers and kinds are REAL entries of server/data/minna-catalog.json
//   (a test checks that none is invented). The short labels and Russian hints are
//   display text written for this preview, not the catalog's own labels.
// - The episodes are made up. The real library does not index topics yet, so the
//   matching shown in the preview is a design simulation, not a claim about saved files.
// - The Japanese sentences are short illustrations, not textbook text.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.UxPreviewData = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const COURSE_TITLE = "Minna no Nihongo, 2-е издание";

  // The "current lesson" a Study Context would provide.
  const CURRENT = Object.freeze({
    lesson: 25,
    focusTopicIds: Object.freeze(["mn-25-tara", "mn-25-temo"]),
    reviewTopicIds: Object.freeze(["mn-23-toki-tense", "mn-23-to-conditional"])
  });

  const LESSONS_IN_DEMO = Object.freeze([25, 24, 23, 22, 21]);

  const GOALS = Object.freeze({
    speak: {
      id: "speak",
      label: "Говорю сам",
      hint: "Русская фраза, пауза, чтобы сказать самому, затем образец."
    },
    grammar: {
      id: "grammar",
      label: "Разбираю грамматику",
      hint: "Объяснение по-русски и примеры на японском."
    },
    shadow: {
      id: "shadow",
      label: "Слушаю и повторяю",
      hint: "Фразы от коротких к длинным: повторяйте за диктором."
    },
    dialogue: {
      id: "dialogue",
      label: "Диалоги",
      hint: "Живые ситуации: разговор двух людей."
    }
  });

  // kind: target | supporting | usage_rule, copied from the catalog.
  const TOPICS = [
    { id: "mn-25-tara", lesson: 25, kind: "target", label: "～たら", hint: "если / когда (условие)", ru: "Если завтра будет дождь, я останусь дома.", ja: "明日雨が降ったら、うちにいます。" },
    { id: "mn-25-temo", lesson: 25, kind: "target", label: "～ても", hint: "даже если", ru: "Даже если будет дорого, я это куплю.", ja: "高くても、買います。" },
    { id: "mn-25-moshi", lesson: 25, kind: "supporting", label: "もし", hint: "слово «если», не отдельная тема", ru: "Если вдруг будет время, пойдём вместе.", ja: "もし時間があったら、いっしょに行きましょう。" },
    { id: "mn-25-subordinate-subject", lesson: 25, kind: "usage_rule", label: "Подлежащее в придаточном", hint: "правило, не отдельное упражнение", ru: "Прежде чем придёт друг, я уберу комнату.", ja: "友だちが来る前に、部屋を掃除します。" },
    { id: "mn-24-kuremasu", lesson: 24, kind: "target", label: "～くれます", hint: "мне дали, для меня сделали", ru: "Друг подарил мне цветы.", ja: "友だちが花をくれました。" },
    { id: "mn-24-te-form-give-receive", lesson: 24, kind: "target", label: "～てあげる／もらう／くれる", hint: "делать что-то для кого-то", ru: "Я объяснил другу домашнее задание.", ja: "友だちに宿題を教えてあげました。" },
    { id: "mn-24-wa-ga-v", lesson: 24, kind: "target", label: "N1は N2が V", hint: "тема и подлежащее", ru: null, ja: null },
    { id: "mn-23-toki-noun-adj", lesson: 23, kind: "target", label: "～とき (разные формы)", hint: "когда…", ru: "Когда я свободен, я смотрю фильмы.", ja: "ひまなとき、映画を見ます。" },
    { id: "mn-23-toki-tense", lesson: 23, kind: "target", label: "～とき (время действия)", hint: "когда я иду / когда я пришёл", ru: "Когда я еду в Киото, я езжу на поезде.", ja: "京都へ行くとき、電車で行きます。" },
    { id: "mn-23-to-conditional", lesson: 23, kind: "target", label: "～と", hint: "если… то (всегда так)", ru: "Если повернуть направо, там банк.", ja: "右へ曲がると、銀行があります。" },
    { id: "mn-23-ga-adj", lesson: 23, kind: "target", label: "N が ＋ прилагательное", hint: "у меня болит голова", ru: "У меня болит голова.", ja: "頭が痛いです。" },
    { id: "mn-23-wo-motion", lesson: 23, kind: "target", label: "N を ＋ глагол движения", hint: "идти по парку", ru: "Я каждый день гуляю по парку.", ja: "毎日公園を散歩します。" },
    { id: "mn-22-noun-modifier", lesson: 22, kind: "target", label: "Определение к существительному", hint: "книга, которую я купил", ru: "Это книга, которую я вчера купил.", ja: "これはきのう買った本です。" },
    { id: "mn-22-jikan-yakusoku-youji", lesson: 22, kind: "target", label: "～時間／約束／用事", hint: "время, чтобы…", ru: "У меня нет времени смотреть телевизор.", ja: "テレビを見る時間がありません。" },
    { id: "mn-22-mashouka", lesson: 22, kind: "target", label: "～ましょうか", hint: "предложить помощь", ru: "Может, я понесу вашу сумку?", ja: "荷物を持ちましょうか。" },
    { id: "mn-21-to-omoimasu", lesson: 21, kind: "target", label: "～と思います", hint: "я думаю, что…", ru: "Я думаю, завтра будет дождь.", ja: "あしたは雨だと思います。" },
    { id: "mn-21-to-iimasu", lesson: 21, kind: "target", label: "～と言います", hint: "прямая и косвенная речь", ru: "Учитель сказал: «Завтра выходной».", ja: "先生は「あしたは休みです」と言いました。" },
    { id: "mn-21-deshou", lesson: 21, kind: "target", label: "～でしょう？", hint: "ведь…, да?", ru: "Завтра ведь будет жарко, да?", ja: "あしたは暑いでしょう？" },
    { id: "mn-21-de-event", lesson: 21, kind: "target", label: "N1で N2が あります", hint: "событие в месте", ru: null, ja: null },
    { id: "mn-21-de-situation", lesson: 21, kind: "target", label: "N (ситуация) で", hint: "на собрании, на вечеринке", ru: null, ja: null },
    { id: "mn-21-demo", lesson: 21, kind: "target", label: "N でも V", hint: "предложить «что-нибудь вроде…»", ru: "Может, выпьем кофе или чего-нибудь?", ja: "コーヒーでも飲みませんか。" },
    { id: "mn-21-nai-to", lesson: 21, kind: "target", label: "～ないと……", hint: "если не…, то надо", ru: null, ja: null }
  ];

  const SCENARIOS = [
    {
      id: "meeting",
      title: "Договориться о встрече",
      hint: "Предложить, согласиться, уточнить время.",
      sample: [
        { who: "А", ja: "土曜日の午後、ひまですか。", ru: "В субботу днём вы свободны?" },
        { who: "Б", ja: "ええ、ひまです。", ru: "Да, свободен." },
        { who: "А", ja: "いっしょに映画を見に行きませんか。", ru: "Не сходим вместе в кино?" },
        { who: "Б", ja: "いいですね。何時にしましょうか。", ru: "Отлично. Во сколько?" }
      ]
    },
    {
      id: "cafe",
      title: "В кафе",
      hint: "Сделать заказ и поблагодарить.",
      sample: [
        { who: "А", ja: "コーヒーを一つお願いします。", ru: "Один кофе, пожалуйста." },
        { who: "Б", ja: "はい、かしこまりました。", ru: "Хорошо, сейчас будет." }
      ]
    },
    {
      id: "directions",
      title: "Спросить дорогу",
      hint: "Узнать, где станция или банк.",
      sample: [
        { who: "А", ja: "すみません、駅はどこですか。", ru: "Простите, где станция?" },
        { who: "Б", ja: "この道をまっすぐ行くと、右にあります。", ru: "Если идти по этой улице прямо, она будет справа." }
      ]
    },
    {
      id: "phone",
      title: "Позвонить и перенести встречу",
      hint: "Извиниться и предложить другое время.",
      sample: []
    }
  ];

  const T = (...ids) => ids;

  // order: 1 is the newest. durationSec is the simulated length.
  const EPISODES = [
    { id: "e-25-mixed-1", order: 1, goal: "speak", mixed: true, lesson: 25, title: "Повторение: уроки 23–25", topicIds: T("mn-25-tara", "mn-25-temo", "mn-23-toki-tense", "mn-23-to-conditional", "mn-24-te-form-give-receive"), durationSec: 222, items: 10, when: "сегодня" },
    { id: "e-25-speak-1", order: 2, goal: "speak", lesson: 25, title: "Говорю сам: ～たら и ～ても", topicIds: T("mn-25-tara", "mn-25-temo"), durationSec: 195, items: 10, when: "сегодня" },
    { id: "e-25-grammar-tara", order: 3, goal: "grammar", lesson: 25, title: "Разбираю: ～たら", topicIds: T("mn-25-tara"), durationSec: 540, when: "вчера" },
    { id: "e-25-grammar-temo", order: 4, goal: "grammar", lesson: 25, title: "Разбираю: ～ても и もし", topicIds: T("mn-25-temo", "mn-25-moshi"), durationSec: 510, when: "вчера" },
    { id: "e-25-shadow-tara", order: 5, goal: "shadow", lesson: 25, title: "Повторяю: ～たら", topicIds: T("mn-25-tara"), durationSec: 300, when: "2 дня назад" },
    { id: "e-d-meeting-1", order: 6, goal: "dialogue", scenario: "meeting", lesson: 25, title: "Договариваемся о встрече", topicIds: T(), durationSec: 260, when: "2 дня назад" },
    { id: "e-24-speak", order: 7, goal: "speak", lesson: 24, title: "Говорю сам: давать и получать", topicIds: T("mn-24-kuremasu", "mn-24-te-form-give-receive"), durationSec: 210, items: 10, when: "3 дня назад" },
    { id: "e-23-speak", order: 8, goal: "speak", lesson: 23, title: "Говорю сам: ～とき и ～と", topicIds: T("mn-23-toki-tense", "mn-23-toki-noun-adj", "mn-23-to-conditional"), durationSec: 205, items: 10, when: "4 дня назад" },
    { id: "e-23-grammar-to", order: 9, goal: "grammar", lesson: 23, title: "Разбираю: ～と", topicIds: T("mn-23-to-conditional"), durationSec: 520, when: "5 дней назад" },
    { id: "e-d-directions", order: 10, goal: "dialogue", scenario: "directions", lesson: 25, title: "Спрашиваем дорогу", topicIds: T(), durationSec: 240, when: "5 дней назад" },
    { id: "e-22-speak", order: 11, goal: "speak", lesson: 22, title: "Говорю сам: ～ましょうか и определения", topicIds: T("mn-22-mashouka", "mn-22-noun-modifier"), durationSec: 200, items: 10, when: "неделю назад" },
    { id: "e-d-cafe", order: 12, goal: "dialogue", scenario: "cafe", lesson: 25, title: "В кафе", topicIds: T(), durationSec: 250, when: "неделю назад" },
    { id: "e-d-meeting-2", order: 13, goal: "dialogue", scenario: "meeting", lesson: 25, title: "Меняем время встречи", topicIds: T(), durationSec: 270, when: "неделю назад" },
    { id: "e-21-shadow", order: 14, goal: "shadow", lesson: 21, title: "Повторяю: ～と思います и ～と言います", topicIds: T("mn-21-to-omoimasu", "mn-21-to-iimasu"), durationSec: 330, when: "2 недели назад" }
  ];

  // The very first visit: where "continue" points, and what is already listened to.
  const SEED = Object.freeze({
    resumeId: "e-25-grammar-tara",
    positions: { "e-25-grammar-tara": 192, "e-23-speak": 70 },
    completed: { "e-24-speak": true, "e-21-shadow": true },
    favorites: { "e-25-mixed-1": true, "e-d-meeting-1": true }
  });

  const topicsById = Object.fromEntries(TOPICS.map((topic) => [topic.id, topic]));
  const goalLabels = Object.fromEntries(Object.values(GOALS).map((goal) => [goal.id, goal.label]));
  const scenarioTitles = Object.fromEntries(SCENARIOS.map((scenario) => [scenario.id, scenario.title]));

  // Illustrative sentences for the "show text" toggle in the player.
  function transcriptFor(episode) {
    if (episode.goal === "dialogue") {
      const scenario = SCENARIOS.find((entry) => entry.id === episode.scenario);
      return scenario ? scenario.sample : [];
    }
    return episode.topicIds
      .map((id) => topicsById[id])
      .filter((topic) => topic && topic.ja)
      .map((topic) => ({ who: "", ja: topic.ja, ru: topic.ru }));
  }

  return {
    COURSE_TITLE,
    CURRENT,
    LESSONS_IN_DEMO,
    GOALS,
    TOPICS,
    SCENARIOS,
    EPISODES,
    SEED,
    topicsById,
    goalLabels,
    scenarioTitles,
    transcriptFor
  };
});
