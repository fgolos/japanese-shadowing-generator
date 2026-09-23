"use strict";

// Four golden guided-grammar-lesson fixtures.
//
// These are ARCHITECTURE fixtures, not production grammar packs. They exist to
// prove that one generic contract pair and one deterministic builder can render
// structurally different grammar topics:
//
//   1. contrast_set          - six modal constructions (the reference lesson)
//   2. single_pattern        - one construction
//   3. contextual_choice     - choosing between two particles by context
//   4. transformation_system - an adjective conjugation family
//
// Production code must never import this file and must never contain literal
// checks for these grammar names, Japanese strings, or target ids.

function seg(language, text) {
  return { language, text };
}

function drill(type, targetIds, promptSegments, answerSegments) {
  return { type, targetIds, promptSegments, answerSegments };
}

// 1. Contrast set: six modal constructions (reference lesson).
const CONTRAST_SET_PROFILE = {
  schemaVersion: "grammar_profile_v1",
  titleRu: "Шесть модальных конструкций",
  focusKind: "contrast_set",
  scopeRu: "Обязанность, разрешение, запрет и положительные или отрицательные советы",
  targets: [
    {
      id: "target_1",
      labelRu: "обязанность",
      patternJa: "～なければなりません",
      meaningRu: "надо сделать, иначе нельзя",
      usageRu: "Говорим о том, что человек обязан сделать"
    },
    {
      id: "target_2",
      labelRu: "отсутствие обязанности",
      patternJa: "～なくてもいいです",
      meaningRu: "можно не делать",
      usageRu: "Говорим, что действие не обязательно"
    },
    {
      id: "target_3",
      labelRu: "разрешение",
      patternJa: "～てもいいです",
      meaningRu: "можно делать",
      usageRu: "Даём или просим разрешение"
    },
    {
      id: "target_4",
      labelRu: "запрет",
      patternJa: "～てはいけません",
      meaningRu: "делать нельзя",
      usageRu: "Запрещаем действие"
    },
    {
      id: "target_5",
      labelRu: "совет выполнить действие",
      patternJa: "～たほうがいいです",
      meaningRu: "лучше сделать так",
      usageRu: "Даём совет собеседнику"
    },
    {
      id: "target_6",
      labelRu: "совет избегать действия",
      patternJa: "～ないほうがいいです",
      meaningRu: "лучше не делать",
      usageRu: "Советуем собеседнику избегать действия"
    }
  ],
  relationships: [
    {
      kind: "contrast",
      targetIds: ["target_1", "target_2"],
      explanationRu: "Обязанность и её отсутствие отличаются только концовкой"
    },
    {
      kind: "contrast",
      targetIds: ["target_3", "target_4"],
      explanationRu: "Разрешение и запрет строятся от одной и той же формы на て"
    },
    {
      kind: "contrast",
      targetIds: ["target_5", "target_6"],
      explanationRu: "Положительный и отрицательный советы меняют направление рекомендации"
    }
  ],
  commonErrors: [
    {
      descriptionRu: "Путать концовку запрета и концовку разрешения"
    }
  ],
  recommendedDrillCapabilities: ["model", "classify", "compare", "produce"]
};

const CONTRAST_SET_CONTENT = {
  schemaVersion: "guided_grammar_lesson_content_v1",
  grammarProfile: CONTRAST_SET_PROFILE,
  phases: {
    warmup: {
      sharedAnchor: { ja: "行く", ru: "идти" },
      drills: [
        drill("model", ["target_1"], [seg("ja", "毎日学校に行かなければなりません。")], [seg("ru", "Надо каждый день ходить в школу.")]),
        drill("model", ["target_2"], [seg("ja", "明日は学校に行かなくてもいいです。")], [seg("ru", "Завтра можно не идти в школу.")]),
        drill("model", ["target_3"], [seg("ja", "図書館に行ってもいいです。")], [seg("ru", "Можно пойти в библиотеку.")]),
        drill("model", ["target_4"], [seg("ja", "今日は公園に行ってはいけません。")], [seg("ru", "Сегодня нельзя идти в парк.")]),
        drill("model", ["target_5"], [seg("ja", "早く病院に行ったほうがいいです。")], [seg("ru", "Лучше поскорее пойти в больницу.")]),
        drill("model", ["target_6"], [seg("ja", "夜は一人で行かないほうがいいです。")], [seg("ru", "Ночью лучше не ходить одному.")])
      ]
    },
    recognition: {
      drills: [
        drill("classify", ["target_1"], [seg("ja", "六時に起きなければなりません。")], [seg("ru", "Это обязанность.")]),
        drill("classify", ["target_4"], [seg("ja", "教室で食べてはいけません。")], [seg("ru", "Это запрет.")]),
        drill("classify", ["target_3"], [seg("ja", "この本を借りてもいいです。")], [seg("ru", "Это разрешение.")]),
        drill("classify", ["target_6"], [seg("ja", "夜は一人で歩かないほうがいいです。")], [seg("ru", "Это совет не делать.")]),
        drill("classify", ["target_2"], [seg("ja", "今日は来なくてもいいです。")], [seg("ru", "Это свобода выбора.")]),
        drill("classify", ["target_5"], [seg("ja", "もう少し休んだほうがいいです。")], [seg("ru", "Это совет.")])
      ]
    },
    production: {
      drills: [
        drill("produce", ["target_2"], [seg("ru", "Сегодня можно не работать.")], [seg("ja", "今日は働かなくてもいいです。")]),
        drill("produce", ["target_5"], [seg("ru", "Лучше пойти к врачу.")], [seg("ja", "病院に行ったほうがいいです。")]),
        drill("produce", ["target_1"], [seg("ru", "Надо написать письмо.")], [seg("ja", "手紙を書かなければなりません。")]),
        drill("produce", ["target_3"], [seg("ru", "Можно войти.")], [seg("ja", "入ってもいいです。")]),
        drill("produce", ["target_4"], [seg("ru", "Здесь нельзя фотографировать.")], [seg("ja", "ここで写真をとってはいけません。")]),
        drill("produce", ["target_6"], [seg("ru", "Лучше не пить кофе на ночь.")], [seg("ja", "夜はコーヒーを飲まないほうがいいです。")])
      ]
    },
    contrastOrVariation: {
      sharedAnchor: { ja: "飲む", ru: "пить" },
      drills: [
        drill("compare", ["target_1", "target_2"], [seg("ja", "飲まなければなりません。"), seg("ja", "飲まなくてもいいです。")], [seg("ru", "Первая фраза означает обязанность, а вторая — отсутствие необходимости.")]),
        drill("compare", ["target_3", "target_4"], [seg("ja", "飲んでもいいです。"), seg("ja", "飲んではいけません。")], [seg("ru", "Первая фраза разрешает пить, а вторая запрещает.")]),
        drill("compare", ["target_5", "target_6"], [seg("ja", "飲んだほうがいいです。"), seg("ja", "飲まないほうがいいです。")], [seg("ru", "Первая фраза советует пить, а вторая советует не пить.")])
      ]
    },
    quiz: {
      drills: [
        drill("classify", ["target_2"], [seg("ja", "明日は宿題をしなくてもいいです。")], [seg("ru", "Это отсутствие обязанности.")]),
        drill("classify", ["target_4"], [seg("ja", "ここで走ってはいけません。")], [seg("ru", "Это запрет.")]),
        drill("classify", ["target_5"], [seg("ja", "薬を飲んだほうがいいです。")], [seg("ru", "Это совет.")]),
        drill("classify", ["target_6"], [seg("ja", "夜はコーヒーを飲まないほうがいいです。")], [seg("ru", "Это совет не делать.")]),
        drill("classify", ["target_1"], [seg("ja", "毎日薬を飲まなければなりません。")], [seg("ru", "Это обязанность.")]),
        drill("classify", ["target_3"], [seg("ja", "ここで食べてもいいです。")], [seg("ru", "Это разрешение.")])
      ]
    }
  },
  dialogue: {
    titleRu: "В библиотеке",
    lines: [
      { speaker: "A", ja: "ここで飲み物を飲んでもいいですか。", ru: "Здесь можно пить напитки?", targetIds: ["target_3"] },
      { speaker: "B", ja: "いいえ、ここで飲んではいけません。", ru: "Нет, здесь пить нельзя.", targetIds: ["target_4"] },
      { speaker: "A", ja: "本を返さなければなりませんか。", ru: "Книгу надо вернуть?", targetIds: ["target_1"] },
      { speaker: "B", ja: "今日は返さなくてもいいです。", ru: "Сегодня можно не возвращать.", targetIds: ["target_2"] },
      { speaker: "A", ja: "この古い辞書は使わないほうがいいですか。", ru: "Этим старым словарём лучше не пользоваться?", targetIds: ["target_6"] },
      { speaker: "B", ja: "はい、新しい辞書を使ったほうがいいですよ。", ru: "Да, лучше воспользоваться новым словарём.", targetIds: ["target_5"] }
    ]
  }
};

// 2. Single pattern: experience in the past.
const SINGLE_PATTERN_PROFILE = {
  schemaVersion: "grammar_profile_v1",
  titleRu: "Опыт в прошлом",
  focusKind: "single_pattern",
  scopeRu: "Рассказ о том, что человек когда-либо делал или не делал",
  targets: [
    {
      id: "experience",
      labelRu: "опыт в прошлом",
      patternJa: "～たことがあります",
      meaningRu: "когда-то делал это",
      usageRu: "Говорим о наличии или отсутствии опыта",
      formationRu: "Прошедшая простая форма глагола плюс концовка опыта",
      variationsJa: ["～たことがありません"]
    }
  ],
  relationships: [
    {
      kind: "variation",
      targetIds: ["experience"],
      explanationRu: "Отрицание строится заменой концовки"
    }
  ],
  recommendedDrillCapabilities: ["model", "recognize", "produce", "transform", "compare"]
};

const SINGLE_PATTERN_CONTENT = {
  schemaVersion: "guided_grammar_lesson_content_v1",
  grammarProfile: SINGLE_PATTERN_PROFILE,
  phases: {
    warmup: {
      drills: [
        drill("model", ["experience"], [seg("ja", "日本に行ったことがあります。")], [seg("ru", "Я бывал в Японии.")])
      ]
    },
    recognition: {
      drills: [
        drill("recognize", ["experience"], [seg("ja", "富士山を見たことがあります。")], [seg("ru", "Я видел гору Фудзи.")]),
        drill("recognize", ["experience"], [seg("ja", "着物を着たことがありません。")], [seg("ru", "Я никогда не надевал кимоно.")]),
        drill("recognize", ["experience"], [seg("ja", "この映画を見たことがありますか。")], [seg("ru", "Ты смотрел этот фильм?")])
      ]
    },
    production: {
      drills: [
        drill("produce", ["experience"], [seg("ru", "Я читал эту книгу.")], [seg("ja", "この本を読んだことがあります。")]),
        drill("produce", ["experience"], [seg("ru", "Я никогда не был в Осаке.")], [seg("ja", "大阪に行ったことがありません。")]),
        drill("produce", ["experience"], [seg("ru", "Я бывал в горячем источнике.")], [seg("ja", "温泉に入ったことがあります。")])
      ]
    },
    contrastOrVariation: {
      drills: [
        drill("transform", ["experience"], [seg("ru", "Скажи тот же смысл с отрицанием."), seg("ja", "すしを食べたことがあります。")], [seg("ja", "すしを食べたことがありません。")]),
        drill("compare", ["experience"], [seg("ja", "京都に行ったことがあります。"), seg("ja", "京都に行ったことがありません。")], [seg("ru", "В первой фразе опыт есть, а во второй его нет.")])
      ]
    },
    quiz: {
      drills: [
        drill("recognize", ["experience"], [seg("ja", "新幹線に乗ったことがありますか。")], [seg("ru", "Ты ездил на скоростном поезде?")]),
        drill("recognize", ["experience"], [seg("ja", "日本のお茶を飲んだことがあります。")], [seg("ru", "Я пробовал японский чай.")])
      ]
    }
  },
  dialogue: {
    titleRu: "Разговор о путешествиях",
    lines: [
      { speaker: "A", ja: "日本に行ったことがありますか。", ru: "Ты бывал в Японии?", targetIds: ["experience"] },
      { speaker: "B", ja: "はい、二回行ったことがあります。", ru: "Да, я был там два раза.", targetIds: ["experience"] },
      { speaker: "A", ja: "温泉に入ったことがありますか。", ru: "А в горячем источнике бывал?", targetIds: ["experience"] },
      { speaker: "B", ja: "いいえ、まだ入ったことがありません。", ru: "Нет, пока ни разу.", targetIds: ["experience"] }
    ]
  }
};

// 3. Contextual choice: topic particle versus subject particle.
const CONTEXTUAL_CHOICE_PROFILE = {
  schemaVersion: "grammar_profile_v1",
  titleRu: "Частицы は и が",
  focusKind: "contextual_choice",
  scopeRu: "Базовый выбор темы и подлежащего на начальном уровне",
  targets: [
    {
      id: "topic",
      labelRu: "тема",
      patternJa: "Xは…",
      meaningRu: "говорим о выбранной теме",
      usageRu: "Тема уже известна или противопоставляется"
    },
    {
      id: "subject",
      labelRu: "новое подлежащее",
      patternJa: "Xが…",
      meaningRu: "выделяем или впервые называем участника",
      usageRu: "Новый фокус или ответ на вопрос кто и что"
    }
  ],
  relationships: [
    {
      kind: "contrast",
      targetIds: ["topic", "subject"],
      explanationRu: "Выбор зависит от информационного фокуса контекста"
    }
  ],
  commonErrors: [
    {
      descriptionRu: "Механически менять частицу без учёта контекста"
    }
  ],
  recommendedDrillCapabilities: ["model", "compare", "produce", "classify"]
};

const CONTEXTUAL_CHOICE_CONTENT = {
  schemaVersion: "guided_grammar_lesson_content_v1",
  grammarProfile: CONTEXTUAL_CHOICE_PROFILE,
  phases: {
    warmup: {
      drills: [
        drill("model", ["topic"], [seg("ja", "私は学生です。")], [seg("ru", "Что касается меня, я студент.")]),
        drill("model", ["subject"], [seg("ja", "だれが学生ですか。")], [seg("ru", "Кто именно студент?")])
      ]
    },
    recognition: {
      drills: [
        drill("classify", ["topic"], [seg("ja", "田中さんは先生です。")], [seg("ru", "Здесь названа тема.")]),
        drill("classify", ["subject"], [seg("ja", "山田さんが来ました。")], [seg("ru", "Здесь выделено новое подлежащее.")]),
        drill("recognize", ["topic"], [seg("ja", "この店は安いです。")], [seg("ru", "Что касается этого магазина, тут дёшево.")])
      ]
    },
    production: {
      drills: [
        drill("produce", ["subject"], [seg("ru", "Кто пришёл?")], [seg("ja", "だれが来ましたか。")]),
        drill("produce", ["topic"], [seg("ru", "Что касается кошки, она любит рыбу.")], [seg("ja", "ねこは魚が好きです。")]),
        drill("produce", ["topic"], [seg("ru", "Что касается меня, я студент.")], [seg("ja", "私は学生です。")])
      ]
    },
    contrastOrVariation: {
      drills: [
        drill("compare", ["topic", "subject"], [seg("ja", "田中さんは来ました。"), seg("ja", "田中さんが来ました。")], [seg("ru", "Первая фраза продолжает известную тему, вторая сообщает новость.")]),
        drill("classify", ["subject"], [seg("ja", "私がしました。")], [seg("ru", "Здесь говорящий выделяет себя как исполнителя.")])
      ]
    },
    quiz: {
      drills: [
        drill("classify", ["topic"], [seg("ja", "その本はおもしろいです。")], [seg("ru", "Здесь книга служит известной темой.")]),
        drill("classify", ["subject"], [seg("ja", "雨が降っています。")], [seg("ru", "Здесь новое подлежащее.")])
      ]
    }
  },
  dialogue: {
    titleRu: "Знакомство",
    lines: [
      { speaker: "A", ja: "だれが学生ですか。", ru: "Кто студент?", targetIds: ["subject"] },
      { speaker: "B", ja: "私が学生です。", ru: "Студент я.", targetIds: ["subject"] },
      { speaker: "A", ja: "田中さんは先生ですか。", ru: "А господин Танака преподаватель?", targetIds: ["topic"] },
      { speaker: "B", ja: "はい、田中さんは先生です。", ru: "Да, господин Танака преподаватель.", targetIds: ["topic"] }
    ]
  }
};

// 4. Transformation system: adjective conjugation family.
const TRANSFORMATION_SYSTEM_PROFILE = {
  schemaVersion: "grammar_profile_v1",
  titleRu: "Спряжение прилагательных",
  focusKind: "transformation_system",
  scopeRu: "Отрицание и прошедшее время у двух типов прилагательных",
  targets: [
    {
      id: "i_negative",
      labelRu: "отрицание у прилагательных первого типа",
      patternJa: "たかい → たかくない",
      meaningRu: "не является таким",
      formationRu: "Окончание меняется на концовку отрицания"
    },
    {
      id: "i_past",
      labelRu: "прошедшее у прилагательных первого типа",
      patternJa: "たかい → たかかった",
      meaningRu: "был таким",
      formationRu: "Окончание меняется на концовку прошедшего времени"
    },
    {
      id: "na_negative",
      labelRu: "отрицание у прилагательных второго типа",
      patternJa: "しずかだ → しずかじゃない",
      meaningRu: "не является таким",
      formationRu: "После основы ставится отрицательная связка"
    },
    {
      id: "na_past",
      labelRu: "прошедшее у прилагательных второго типа",
      patternJa: "しずかだ → しずかでした",
      meaningRu: "был таким",
      formationRu: "После основы ставится связка прошедшего времени"
    }
  ],
  relationships: [
    {
      kind: "transformation",
      targetIds: ["i_negative", "i_past"],
      explanationRu: "Обе формы строятся от одной основы"
    },
    {
      kind: "contrast",
      targetIds: ["i_negative", "na_negative"],
      explanationRu: "Два типа прилагательных отрицаются по-разному"
    }
  ],
  commonErrors: [
    {
      descriptionRu: "Присоединять связку к прилагательному на い"
    }
  ],
  recommendedDrillCapabilities: ["model", "transform", "produce", "compare", "classify"]
};

const TRANSFORMATION_SYSTEM_CONTENT = {
  schemaVersion: "guided_grammar_lesson_content_v1",
  grammarProfile: TRANSFORMATION_SYSTEM_PROFILE,
  phases: {
    warmup: {
      drills: [
        drill("model", ["i_negative"], [seg("ja", "この店は高くないです。")], [seg("ru", "Этот магазин не дорогой.")]),
        drill("model", ["i_past"], [seg("ja", "昨日は寒かったです。")], [seg("ru", "Вчера было холодно.")]),
        drill("model", ["na_negative"], [seg("ja", "この町は静かじゃないです。")], [seg("ru", "Этот городок не тихий.")]),
        drill("model", ["na_past"], [seg("ja", "昨日は元気でした。")], [seg("ru", "Вчера я был бодр.")])
      ]
    },
    recognition: {
      drills: [
        drill("classify", ["i_past"], [seg("ja", "おもしろかったです。")], [seg("ru", "Это прошедшее время у прилагательного первого типа.")]),
        drill("classify", ["na_negative"], [seg("ja", "ひまじゃないです。")], [seg("ru", "Это отрицание у прилагательного второго типа.")]),
        drill("recognize", ["i_negative"], [seg("ja", "この本は新しくないです。")], [seg("ru", "Эта книга не новая.")]),
        drill("classify", ["na_past"], [seg("ja", "その公園はきれいでした。")], [seg("ru", "Это прошедшее время у прилагательного второго типа.")])
      ]
    },
    production: {
      drills: [
        drill("produce", ["i_negative"], [seg("ru", "Это недорого.")], [seg("ja", "安くないです。")]),
        drill("produce", ["i_past"], [seg("ru", "Это было весело.")], [seg("ja", "楽しかったです。")]),
        drill("produce", ["na_past"], [seg("ru", "Это было удобно.")], [seg("ja", "便利でした。")]),
        drill("produce", ["na_negative"], [seg("ru", "Он не знаменит.")], [seg("ja", "有名じゃないです。")])
      ]
    },
    contrastOrVariation: {
      drills: [
        drill("transform", ["i_negative"], [seg("ru", "Скажи ту же фразу с отрицанием."), seg("ja", "この店は高いです。")], [seg("ja", "この店は高くないです。")]),
        drill("compare", ["i_negative", "na_negative"], [seg("ja", "高くないです。"), seg("ja", "静かじゃないです。")], [seg("ru", "Два типа прилагательных образуют отрицание по-разному.")]),
        drill("compare", ["i_past", "na_past"], [seg("ja", "寒かったです。"), seg("ja", "元気でした。")], [seg("ru", "Два типа прилагательных дают разные концовки прошедшего времени.")])
      ]
    },
    quiz: {
      drills: [
        drill("classify", ["i_past"], [seg("ja", "忙しかったです。")], [seg("ru", "Это прошедшее время у прилагательного первого типа.")]),
        drill("classify", ["na_negative"], [seg("ja", "親切じゃないです。")], [seg("ru", "Это отрицание у прилагательного второго типа.")]),
        drill("classify", ["i_negative"], [seg("ja", "寒くないです。")], [seg("ru", "Это отрицание у прилагательного первого типа.")]),
        drill("classify", ["na_past"], [seg("ja", "静かでした。")], [seg("ru", "Это прошедшее время у прилагательного второго типа.")])
      ]
    }
  },
  dialogue: {
    titleRu: "Разговор о поездке",
    lines: [
      { speaker: "A", ja: "旅行は楽しかったですか。", ru: "Поездка была приятной?", targetIds: ["i_past"] },
      { speaker: "B", ja: "はい、とても楽しかったです。", ru: "Да, очень приятной.", targetIds: ["i_past"] },
      { speaker: "A", ja: "ホテルは高くなかったですか。", ru: "Гостиница была не дорогой?", targetIds: ["i_negative"] },
      { speaker: "B", ja: "高くなかったですが、静かじゃなかったです。", ru: "Не дорогой, но не тихой.", targetIds: ["i_negative", "na_negative"] },
      { speaker: "A", ja: "町は便利でしたか。", ru: "А городок был удобным?", targetIds: ["na_past"] },
      { speaker: "B", ja: "はい、とても便利でした。", ru: "Да, очень удобным.", targetIds: ["na_past"] }
    ]
  }
};

const GUIDED_GRAMMAR_LESSON_FIXTURES = Object.freeze([
  Object.freeze({ id: "contrast_set_reference", content: CONTRAST_SET_CONTENT }),
  Object.freeze({ id: "single_pattern", content: SINGLE_PATTERN_CONTENT }),
  Object.freeze({ id: "contextual_choice", content: CONTEXTUAL_CHOICE_CONTENT }),
  Object.freeze({ id: "transformation_system", content: TRANSFORMATION_SYSTEM_CONTENT })
]);

function getGuidedGrammarLessonFixture(fixtureId) {
  const fixture = GUIDED_GRAMMAR_LESSON_FIXTURES.find((entry) => entry.id === fixtureId);
  if (!fixture) {
    throw new Error(`Unknown guided grammar lesson fixture: ${fixtureId}`);
  }
  return fixture;
}

function cloneFixtureContent(fixtureId) {
  return JSON.parse(JSON.stringify(getGuidedGrammarLessonFixture(fixtureId).content));
}

module.exports = {
  GUIDED_GRAMMAR_LESSON_FIXTURES,
  CONTRAST_SET_CONTENT,
  SINGLE_PATTERN_CONTENT,
  CONTEXTUAL_CHOICE_CONTENT,
  TRANSFORMATION_SYSTEM_CONTENT,
  getGuidedGrammarLessonFixture,
  cloneFixtureContent
};
