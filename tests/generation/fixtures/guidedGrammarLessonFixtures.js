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
  scopeRu: "Обязанность, разрешение, запрет, совет и возможность на среднем уровне",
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
      labelRu: "совет",
      patternJa: "～ほうがいいです",
      meaningRu: "лучше сделать так",
      usageRu: "Даём совет собеседнику"
    },
    {
      id: "target_6",
      labelRu: "возможность",
      patternJa: "～ことができます",
      meaningRu: "умею, могу сделать",
      usageRu: "Говорим об умении или возможности"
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
    }
  ],
  commonErrors: [
    {
      descriptionRu: "Путать концовку запрета и концовку разрешения"
    }
  ],
  recommendedDrillCapabilities: ["model", "classify", "choose", "compare", "produce"]
};

const CONTRAST_SET_CONTENT = {
  schemaVersion: "guided_grammar_lesson_content_v1",
  grammarProfile: CONTRAST_SET_PROFILE,
  phases: {
    warmup: {
      drills: [
        drill("model", ["target_1"], [seg("ja", "毎日日本語を勉強しなければなりません。")], [seg("ru", "Надо каждый день учить японский язык.")]),
        drill("model", ["target_2"], [seg("ja", "明日は来なくてもいいです。")], [seg("ru", "Завтра можно не приходить.")]),
        drill("model", ["target_3"], [seg("ja", "ここで写真をとってもいいです。")], [seg("ru", "Здесь можно фотографировать.")]),
        drill("model", ["target_4"], [seg("ja", "ここでたばこをすってはいけません。")], [seg("ru", "Здесь нельзя курить.")]),
        drill("model", ["target_5"], [seg("ja", "早く寝たほうがいいです。")], [seg("ru", "Лучше лечь спать пораньше.")]),
        drill("model", ["target_6"], [seg("ja", "日本語を話すことができます。")], [seg("ru", "Я умею говорить по-японски.")])
      ]
    },
    recognition: {
      drills: [
        drill("classify", ["target_1"], [seg("ja", "六時に起きなければなりません。")], [seg("ru", "Это обязанность.")]),
        drill("classify", ["target_4"], [seg("ja", "教室で食べてはいけません。")], [seg("ru", "Это запрет.")]),
        drill("classify", ["target_3"], [seg("ja", "この本を借りてもいいです。")], [seg("ru", "Это разрешение.")]),
        drill("classify", ["target_6"], [seg("ja", "漢字を読むことができます。")], [seg("ru", "Это возможность.")]),
        drill("classify", ["target_2"], [seg("ja", "今日は来なくてもいいです。")], [seg("ru", "Это свобода выбора.")]),
        drill("classify", ["target_5"], [seg("ja", "もう少し休んだほうがいいです。")], [seg("ru", "Это совет.")])
      ]
    },
    production: {
      drills: [
        drill("produce", ["target_2"], [seg("ru", "Скажи по-японски: сегодня можно не работать.")], [seg("ja", "今日は働かなくてもいいです。")]),
        drill("produce", ["target_5"], [seg("ru", "Скажи по-японски: лучше пойти к врачу.")], [seg("ja", "病院に行ったほうがいいです。")]),
        drill("produce", ["target_1"], [seg("ru", "Скажи по-японски: надо написать письмо.")], [seg("ja", "手紙を書かなければなりません。")]),
        drill("produce", ["target_3"], [seg("ru", "Скажи по-японски: можно войти.")], [seg("ja", "入ってもいいです。")]),
        drill("produce", ["target_4"], [seg("ru", "Скажи по-японски: здесь нельзя фотографировать.")], [seg("ja", "ここで写真をとってはいけません。")]),
        drill("produce", ["target_6"], [seg("ru", "Скажи по-японски: я умею читать по-японски.")], [seg("ja", "日本語を読むことができます。")])
      ]
    },
    contrastOrVariation: {
      drills: [
        drill("compare", ["target_1", "target_2"], [seg("ja", "行かなければなりません。"), seg("ja", "行かなくてもいいです。")], [seg("ru", "Первая фраза об обязанности, вторая о свободе выбора.")]),
        drill("compare", ["target_3", "target_4"], [seg("ja", "飲んでもいいです。"), seg("ja", "飲んではいけません。")], [seg("ru", "Первая фраза даёт разрешение, вторая запрещает.")]),
        drill("choose", ["target_5", "target_6"], [seg("ru", "Собеседник простудился. Что уместнее: совет или рассказ об умении?")], [seg("ja", "休んだほうがいいです。")])
      ]
    },
    quiz: {
      drills: [
        drill("classify", ["target_2"], [seg("ja", "明日は宿題をしなくてもいいです。")], [seg("ru", "Это отсутствие обязанности.")]),
        drill("produce", ["target_4"], [seg("ru", "Скажи по-японски: здесь нельзя бегать.")], [seg("ja", "ここで走ってはいけません。")]),
        drill("classify", ["target_5"], [seg("ja", "薬を飲んだほうがいいです。")], [seg("ru", "Это совет.")]),
        drill("produce", ["target_6"], [seg("ru", "Скажи по-японски: я умею готовить.")], [seg("ja", "料理をすることができます。")]),
        drill("classify", ["target_1"], [seg("ja", "毎日薬を飲まなければなりません。")], [seg("ru", "Это обязанность.")]),
        drill("produce", ["target_3"], [seg("ru", "Скажи по-японски: здесь можно есть.")], [seg("ja", "ここで食べてもいいです。")])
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
      { speaker: "A", ja: "この辞書を使うことができますか。", ru: "Этим словарём можно пользоваться?", targetIds: ["target_6"] },
      { speaker: "B", ja: "はい、でも静かにしたほうがいいですよ。", ru: "Да, но лучше вести себя тихо.", targetIds: ["target_5"] }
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
  recommendedDrillCapabilities: ["model", "recognize", "produce", "complete"]
};

const SINGLE_PATTERN_CONTENT = {
  schemaVersion: "guided_grammar_lesson_content_v1",
  grammarProfile: SINGLE_PATTERN_PROFILE,
  phases: {
    warmup: {
      drills: [
        drill("model", ["experience"], [seg("ja", "日本に行ったことがあります。")], [seg("ru", "Я бывал в Японии.")]),
        drill("model", ["experience"], [seg("ja", "すしを食べたことがありません。")], [seg("ru", "Я никогда не ел суши.")])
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
        drill("produce", ["experience"], [seg("ru", "Скажи по-японски: я читал эту книгу.")], [seg("ja", "この本を読んだことがあります。")]),
        drill("produce", ["experience"], [seg("ru", "Скажи по-японски: я никогда не был в Осаке.")], [seg("ja", "大阪に行ったことがありません。")]),
        drill("complete", ["experience"], [seg("ja", "温泉に入った…"), seg("ru", "Закончи фразу так, чтобы получился опыт.")], [seg("ja", "温泉に入ったことがあります。")])
      ]
    },
    contrastOrVariation: {
      drills: [
        drill("transform", ["experience"], [seg("ja", "すしを食べたことがあります。"), seg("ru", "Сделай отрицание.")], [seg("ja", "すしを食べたことがありません。")]),
        drill("correct", ["experience"], [seg("ru", "Исправь ошибку и скажи правильный вариант."), seg("ja", "日本に行くことがあります。")], [seg("ja", "日本に行ったことがあります。")])
      ]
    },
    quiz: {
      drills: [
        drill("recognize", ["experience"], [seg("ja", "新幹線に乗ったことがありますか。")], [seg("ru", "Ты ездил на скоростном поезде?")]),
        drill("produce", ["experience"], [seg("ru", "Скажи по-японски: я пробовал японский чай.")], [seg("ja", "日本のお茶を飲んだことがあります。")])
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
  recommendedDrillCapabilities: ["model", "compare", "choose", "complete", "correct"]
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
        drill("complete", ["subject"], [seg("ja", "だれ…来ましたか。"), seg("ru", "Подставь нужную частицу.")], [seg("ja", "だれが来ましたか。")]),
        drill("produce", ["topic"], [seg("ru", "Скажи по-японски: что касается кошки, она любит рыбу.")], [seg("ja", "ねこは魚が好きです。")]),
        drill("correct", ["topic"], [seg("ru", "Исправь ошибку и скажи правильный вариант."), seg("ja", "私が学生です。今日はじめて会いました。")], [seg("ja", "私は学生です。")])
      ]
    },
    contrastOrVariation: {
      drills: [
        drill("compare", ["topic", "subject"], [seg("ja", "田中さんは来ました。"), seg("ja", "田中さんが来ました。")], [seg("ru", "Первая фраза продолжает известную тему, вторая сообщает новость.")]),
        drill("choose", ["subject"], [seg("ru", "Отвечаешь на вопрос кто сделал. Какую частицу выберешь?")], [seg("ja", "私がしました。")])
      ]
    },
    quiz: {
      drills: [
        drill("choose", ["topic"], [seg("ru", "Тема разговора уже известна. Какую частицу выберешь?")], [seg("ja", "その本はおもしろいです。")]),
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
      labelRu: "отрицание у прилагательных на い",
      patternJa: "たかい → たかくない",
      meaningRu: "не является таким",
      formationRu: "Окончание меняется на концовку отрицания"
    },
    {
      id: "i_past",
      labelRu: "прошедшее у прилагательных на い",
      patternJa: "たかい → たかかった",
      meaningRu: "был таким",
      formationRu: "Окончание меняется на концовку прошедшего времени"
    },
    {
      id: "na_negative",
      labelRu: "отрицание у прилагательных на な",
      patternJa: "しずかだ → しずかじゃない",
      meaningRu: "не является таким",
      formationRu: "После основы ставится отрицательная связка"
    },
    {
      id: "na_past",
      labelRu: "прошедшее у прилагательных на な",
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
  recommendedDrillCapabilities: ["model", "transform", "produce", "correct"]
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
        drill("classify", ["i_past"], [seg("ja", "おもしろかったです。")], [seg("ru", "Это прошедшее время у прилагательного на и.")]),
        drill("classify", ["na_negative"], [seg("ja", "ひまじゃないです。")], [seg("ru", "Это отрицание у прилагательного на на.")]),
        drill("recognize", ["i_negative"], [seg("ja", "この本は新しくないです。")], [seg("ru", "Эта книга не новая.")]),
        drill("classify", ["na_past"], [seg("ja", "その公園はきれいでした。")], [seg("ru", "Это прошедшее время у прилагательного на на.")])
      ]
    },
    production: {
      drills: [
        drill("transform", ["i_negative"], [seg("ja", "安い"), seg("ru", "Сделай отрицание.")], [seg("ja", "安くないです。")]),
        drill("transform", ["i_past"], [seg("ja", "楽しい"), seg("ru", "Поставь в прошедшее время.")], [seg("ja", "楽しかったです。")]),
        drill("transform", ["na_past"], [seg("ja", "便利だ"), seg("ru", "Поставь в прошедшее время.")], [seg("ja", "便利でした。")]),
        drill("transform", ["na_negative"], [seg("ja", "有名だ"), seg("ru", "Сделай отрицание.")], [seg("ja", "有名じゃないです。")])
      ]
    },
    contrastOrVariation: {
      drills: [
        drill("correct", ["i_negative"], [seg("ru", "Исправь ошибку и скажи правильный вариант."), seg("ja", "この店は高いじゃないです。")], [seg("ja", "この店は高くないです。")]),
        drill("compare", ["i_past", "na_past"], [seg("ja", "寒かったです。"), seg("ja", "元気でした。")], [seg("ru", "Два типа прилагательных дают разные концовки прошедшего времени.")])
      ]
    },
    quiz: {
      drills: [
        drill("transform", ["i_past"], [seg("ja", "忙しい"), seg("ru", "Поставь в прошедшее время.")], [seg("ja", "忙しかったです。")]),
        drill("transform", ["na_negative"], [seg("ja", "親切だ"), seg("ru", "Сделай отрицание.")], [seg("ja", "親切じゃないです。")]),
        drill("classify", ["i_negative"], [seg("ja", "寒くないです。")], [seg("ru", "Это отрицание у прилагательного на и.")]),
        drill("classify", ["na_past"], [seg("ja", "静かでした。")], [seg("ru", "Это прошедшее время у прилагательного на на.")])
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
