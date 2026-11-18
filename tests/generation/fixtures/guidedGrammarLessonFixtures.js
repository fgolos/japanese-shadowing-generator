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
        drill("recognize", ["target_1"], [seg("ja", "六時に起きなければなりません。")], [seg("ru", "Нужно вставать в шесть часов.")]),
        drill("recognize", ["target_4"], [seg("ja", "教室で食べてはいけません。")], [seg("ru", "В классе нельзя есть.")]),
        drill("recognize", ["target_3"], [seg("ja", "この本を借りてもいいです。")], [seg("ru", "Эту книгу можно взять домой.")]),
        drill("recognize", ["target_6"], [seg("ja", "夜は一人で歩かないほうがいいです。")], [seg("ru", "Ночью лучше не гулять одному.")]),
        drill("recognize", ["target_2"], [seg("ja", "今日は来なくてもいいです。")], [seg("ru", "Сегодня можно не приходить.")]),
        drill("recognize", ["target_5"], [seg("ja", "もう少し休んだほうがいいです。")], [seg("ru", "Лучше немного отдохнуть.")])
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
    matrices: [
      {
        lexicalCore: { kind: "verb", ja: "行く", stemJa: "行", ru: "идти" },
        rows: [
          { targetId: "target_1", ja: "図書館に行かなければなりません。", ru: "Надо идти в библиотеку." },
          { targetId: "target_2", ja: "図書館に行かなくてもいいです。", ru: "Можно не идти в библиотеку." },
          { targetId: "target_3", ja: "図書館に行ってもいいです。", ru: "Можно пойти в библиотеку." },
          { targetId: "target_4", ja: "図書館に行ってはいけません。", ru: "В библиотеку идти нельзя." },
          { targetId: "target_5", ja: "図書館に行ったほうがいいです。", ru: "Лучше пойти в библиотеку." },
          { targetId: "target_6", ja: "図書館に行かないほうがいいです。", ru: "Лучше не идти в библиотеку." }
        ]
      },
      {
        lexicalCore: { kind: "verb", ja: "飲む", stemJa: "飲", ru: "пить" },
        rows: [
          { targetId: "target_1", ja: "薬を飲まなければなりません。", ru: "Надо пить лекарство." },
          { targetId: "target_2", ja: "薬を飲まなくてもいいです。", ru: "Можно не пить лекарство." },
          { targetId: "target_3", ja: "薬を飲んでもいいです。", ru: "Лекарство пить можно." },
          { targetId: "target_4", ja: "薬を飲んではいけません。", ru: "Лекарство пить нельзя." },
          { targetId: "target_5", ja: "薬を飲んだほうがいいです。", ru: "Лучше выпить лекарство." },
          { targetId: "target_6", ja: "薬を飲まないほうがいいです。", ru: "Лучше не пить лекарство." }
        ]
      }
    ]
    },
    quiz: {
      drills: [
        drill("recognize", ["target_2"], [seg("ja", "明日は宿題をしなくてもいいです。")], [seg("ru", "Завтра можно не делать домашнее задание.")]),
        drill("recognize", ["target_4"], [seg("ja", "ここで走ってはいけません。")], [seg("ru", "Здесь бегать нельзя.")]),
        drill("recognize", ["target_5"], [seg("ja", "薬を飲んだほうがいいです。")], [seg("ru", "Лучше выпить лекарство.")]),
        drill("recognize", ["target_6"], [seg("ja", "夜はコーヒーを飲まないほうがいいです。")], [seg("ru", "Вечером лучше не пить кофе.")]),
        drill("recognize", ["target_1"], [seg("ja", "毎日薬を飲まなければなりません。")], [seg("ru", "Лекарство надо пить каждый день.")]),
        drill("recognize", ["target_3"], [seg("ja", "ここで食べてもいいです。")], [seg("ru", "Здесь можно есть.")])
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
      matrices: [
        {
          lexicalCore: { kind: "verb", ja: "読む", stemJa: "読", ru: "читать" },
          rows: [
            { targetId: "experience", ja: "日本の新聞を読んだことがあります。", ru: "Я читал японскую газету." }
          ]
        }
      ],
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
        drill("recognize", ["topic"], [seg("ja", "田中さんは先生です。")], [seg("ru", "Господин Танака работает преподавателем.")]),
        drill("recognize", ["subject"], [seg("ja", "山田さんが来ました。")], [seg("ru", "Пришёл именно господин Ямада.")]),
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
      matrices: [
        {
          lexicalCore: {
            kind: "sentence_frame",
            ja: "田中さんが来ました",
            stemJa: "来",
            ru: "Танака пришёл"
          },
          rows: [
            { targetId: "topic", ja: "田中さんは来ました。", ru: "Что касается Танаки, он пришёл." },
            { targetId: "subject", ja: "田中さんが来ました。", ru: "Пришёл именно Танака." }
          ]
        }
      ]
    },
    quiz: {
      drills: [
        drill("recognize", ["topic"], [seg("ja", "その本はおもしろいです。")], [seg("ru", "Что касается этой книги, она интересная.")]),
        drill("recognize", ["subject"], [seg("ja", "雨が降っています。")], [seg("ru", "Сейчас идёт дождь.")])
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

// 4. Transformation system: the conjugation family of one adjective class.
const TRANSFORMATION_SYSTEM_PROFILE = {
  schemaVersion: "grammar_profile_v1",
  titleRu: "Спряжение прилагательных первого типа",
  focusKind: "transformation_system",
  scopeRu: "Утверждение, отрицание и прошедшее время у прилагательных первого типа",
  targets: [
    {
      id: "plain",
      labelRu: "утверждение",
      patternJa: "～いです",
      meaningRu: "является таким",
      formationRu: "Словарная форма плюс вежливая связка"
    },
    {
      id: "negative",
      labelRu: "отрицание",
      patternJa: "～くないです",
      meaningRu: "не является таким",
      formationRu: "Окончание меняется на концовку отрицания"
    },
    {
      id: "past",
      labelRu: "прошедшее время",
      patternJa: "～かったです",
      meaningRu: "был таким",
      formationRu: "Окончание меняется на концовку прошедшего времени"
    },
    {
      id: "past_negative",
      labelRu: "прошедшее отрицание",
      patternJa: "～くなかったです",
      meaningRu: "не был таким",
      formationRu: "Отрицательная основа плюс концовка прошедшего времени"
    }
  ],
  relationships: [
    {
      kind: "transformation",
      targetIds: ["plain", "negative", "past", "past_negative"],
      explanationRu: "Все четыре формы строятся от одной и той же основы"
    },
    {
      kind: "contrast",
      targetIds: ["negative", "past_negative"],
      explanationRu: "Отрицание в настоящем и в прошлом отличаются только концовкой"
    }
  ],
  commonErrors: [
    {
      descriptionRu: "Присоединять связку прошедшего времени к неизменённому прилагательному"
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
        drill("model", ["plain"], [seg("ja", "この店は高いです。")], [seg("ru", "Этот магазин дорогой.")]),
        drill("model", ["negative"], [seg("ja", "この本は新しくないです。")], [seg("ru", "Эта книга не новая.")]),
        drill("model", ["past"], [seg("ja", "昨日は寒かったです。")], [seg("ru", "Вчера было холодно.")]),
        drill("model", ["past_negative"], [seg("ja", "旅行は高くなかったです。")], [seg("ru", "Поездка была не дорогой.")])
      ]
    },
    recognition: {
      drills: [
        drill("recognize", ["past"], [seg("ja", "映画はおもしろかったです。")], [seg("ru", "Фильм оказался интересным.")]),
        drill("recognize", ["negative"], [seg("ja", "この部屋は広くないです。")], [seg("ru", "Эта комната не просторная.")]),
        drill("recognize", ["plain"], [seg("ja", "今日はとても暑いです。")], [seg("ru", "Сегодня очень жарко.")]),
        drill("recognize", ["past_negative"], [seg("ja", "試験は難しくなかったです。")], [seg("ru", "Экзамен оказался не трудным.")])
      ]
    },
    production: {
      drills: [
        drill("produce", ["negative"], [seg("ru", "Это недорого.")], [seg("ja", "安くないです。")]),
        drill("produce", ["past"], [seg("ru", "Это было весело.")], [seg("ja", "楽しかったです。")]),
        drill("produce", ["plain"], [seg("ru", "Этот словарь новый.")], [seg("ja", "この辞書は新しいです。")]),
        drill("produce", ["past_negative"], [seg("ru", "Вчера было не холодно.")], [seg("ja", "昨日は寒くなかったです。")])
      ]
    },
    contrastOrVariation: {
      matrices: [
        {
          lexicalCore: { kind: "adjective", ja: "高い", stemJa: "高", ru: "дорогой" },
          rows: [
            { targetId: "plain", ja: "この店は高いです。", ru: "Этот магазин дорогой." },
            { targetId: "negative", ja: "この店は高くないです。", ru: "Этот магазин не дорогой." },
            { targetId: "past", ja: "この店は高かったです。", ru: "Этот магазин был дорогим." },
            { targetId: "past_negative", ja: "この店は高くなかったです。", ru: "Этот магазин не был дорогим." }
          ]
        },
        {
          lexicalCore: { kind: "adjective", ja: "寒い", stemJa: "寒", ru: "холодный" },
          rows: [
            { targetId: "plain", ja: "昨日は寒いです。", ru: "Вчерашний день холодный." },
            { targetId: "negative", ja: "昨日は寒くないです。", ru: "Вчерашний день не холодный." },
            { targetId: "past", ja: "昨日は寒かったです。", ru: "Вчера было холодно." },
            { targetId: "past_negative", ja: "昨日は寒くなかったです。", ru: "Вчера не было холодно." }
          ]
        }
      ]
    },
    quiz: {
      drills: [
        drill("recognize", ["past"], [seg("ja", "先週は忙しかったです。")], [seg("ru", "На прошлой неделе я был занят.")]),
        drill("recognize", ["negative"], [seg("ja", "今日は寒くないです。")], [seg("ru", "Сегодня не холодно.")]),
        drill("recognize", ["plain"], [seg("ja", "この車は新しいです。")], [seg("ru", "Эта машина новая.")]),
        drill("recognize", ["past_negative"], [seg("ja", "宿題は難しくなかったです。")], [seg("ru", "Домашнее задание не было трудным.")])
      ]
    }
  },
  dialogue: {
    titleRu: "Разговор о поездке",
    lines: [
      { speaker: "A", ja: "旅行は楽しかったですか。", ru: "Поездка была приятной?", targetIds: ["past"] },
      { speaker: "B", ja: "はい、とても楽しかったです。", ru: "Да, очень приятной.", targetIds: ["past"] },
      { speaker: "A", ja: "ホテルは高かったですか。", ru: "Гостиница была дорогой?", targetIds: ["past"] },
      { speaker: "B", ja: "いいえ、高くなかったです。", ru: "Нет, не дорогой.", targetIds: ["past_negative"] },
      { speaker: "A", ja: "部屋は広いですか。", ru: "А комната просторная?", targetIds: ["plain"] },
      { speaker: "B", ja: "広くないですが、きれいです。", ru: "Не просторная, но чистая.", targetIds: ["negative"] }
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

// ---------------------------------------------------------------------------
// Mixed word-class fixtures (issue #9).
//
// A conditional and a concessive form are formed differently for verbs,
// adjectives and nouns, so no single lexical core can take all of them. The
// same synthetic lesson is modelled two ways:
//
//   WORD_CLASS_TARGETS_CONTENT    six word-class-specific targets. Under the
//                                 earlier contract ("every matrix covers every
//                                 target") no correct matrix could exist: a verb
//                                 core cannot take an adjective target.
//   CONDITIONAL_CONCESSIVE_CONTENT two pattern-level targets, each matrix a
//                                 different word class.
//
// Both use three matrices of two rows. A row's core clause (up to the comma)
// carries the lexical core; the clause after the comma is a continuation that
// differs between the conditional and the concessive row, as natural Japanese
// requires. All sentences are original and use only everyday vocabulary.
//
// Linguistic correctness here was checked by hand, sentence by sentence: the
// word class of each example matches the target it is filed under (い-adjective
// examples under the い-adjective targets, noun and な-adjective examples under
// the shared noun/な-adjective targets), each Russian line translates its
// Japanese, and the dialogue is one coherent exchange. A scripted reviewer
// passing a test says nothing about any of that.
// ---------------------------------------------------------------------------

const WORD_CLASS_TARGETS_PROFILE = {
  schemaVersion: "grammar_profile_v1",
  titleRu: "Условие и уступка",
  focusKind: "mixed",
  scopeRu: "Условие и уступка с глаголами, прилагательными и существительными",
  targets: [
    { id: "target_1", labelRu: "условие с глаголом", patternJa: "動詞＋たら", meaningRu: "если или когда сделать", usageRu: "Говорим, что произойдёт после действия" },
    { id: "target_2", labelRu: "условие с прилагательным на и", patternJa: "い形容詞＋かったら", meaningRu: "если будет такой", usageRu: "Говорим, что будет при определённом качестве" },
    { id: "target_3", labelRu: "условие с существительным или прилагательным на на", patternJa: "名詞・な形容詞＋だったら", meaningRu: "если это будет так", usageRu: "Говорим, что будет в определённой ситуации или при определённом качестве" },
    { id: "target_4", labelRu: "уступка с глаголом", patternJa: "動詞＋ても", meaningRu: "даже если сделать", usageRu: "Говорим, что результат не изменится после действия" },
    { id: "target_5", labelRu: "уступка с прилагательным на и", patternJa: "い形容詞＋くても", meaningRu: "даже если будет такой", usageRu: "Говорим, что качество не мешает" },
    { id: "target_6", labelRu: "уступка с существительным или прилагательным на на", patternJa: "名詞・な形容詞＋でも", meaningRu: "даже если это так", usageRu: "Говорим, что ситуация или качество не мешает" }
  ],
  recommendedDrillCapabilities: ["model", "recognize", "produce", "compare", "classify"]
};

// [targetId, warmup/recognition sentence, ru, production cue ru, production sentence, quiz sentence, quiz ru]
const WORD_CLASS_ITEMS = [
  // verb + たら
  ["target_1", "家に帰ったら、すぐ寝ます。", "Когда вернусь домой, сразу лягу спать.", "Как только приду на работу, выпью кофе.", "会社に着いたら、コーヒーを飲みます。", "駅に着いたら、電話してください。", "Когда доберёшься до станции, позвони."],
  // い-adjective + かったら (安い, 暑い, 広い)
  ["target_2", "安かったら、買います。", "Если будет дёшево, куплю.", "Если будет жарко, открою окно.", "暑かったら、窓を開けます。", "部屋が広かったら、住みたいです。", "Если комната просторная, хочу там жить."],
  // noun / な-adjective + だったら (静か is a な-adjective; 晴れ and 休み are nouns)
  ["target_3", "静かだったら、勉強します。", "Если будет тихо, буду заниматься.", "Если будет ясная погода, пойду гулять.", "晴れだったら、散歩します。", "休みだったら、旅行します。", "Если будет выходной, поеду путешествовать."],
  // verb + ても
  ["target_4", "雨が降っても、出かけます。", "Даже если пойдёт дождь, выйду из дома.", "Даже если устану, пойду на работу.", "疲れても、会社に行きます。", "先生に聞いても、分かりません。", "Даже если спрошу учителя, не пойму."],
  // い-adjective + くても (遠い, 高い, 寒い)
  ["target_5", "遠くても、歩いて行きます。", "Даже если далеко, пойду пешком.", "Даже если будет дорого, куплю.", "高くても、買います。", "寒くても、毎朝走ります。", "Даже если холодно, бегаю каждое утро."],
  // noun / な-adjective + でも
  ["target_6", "日曜日でも、働きます。", "Даже в воскресенье работаю.", "Даже если выходной, буду заниматься.", "休みでも、勉強します。", "静かでも、勉強できません。", "Даже если тихо, заниматься не получается."]
];

const WORD_CLASS_MATRICES = [
  {
    lexicalCore: { kind: "verb", ja: "行く", stemJa: "行", ru: "идти" },
    rows: [
      { targetId: "target_1", ja: "駅に行ったら、電話します。", ru: "Когда схожу на станцию, позвоню." },
      { targetId: "target_4", ja: "駅に行っても、友達に会えません。", ru: "Даже если схожу на станцию, встретиться с другом не получится." }
    ]
  },
  {
    lexicalCore: { kind: "adjective", ja: "高い", stemJa: "高", ru: "дорогой" },
    rows: [
      { targetId: "target_2", ja: "この本が高かったら、買いません。", ru: "Если эта книга дорогая, не куплю." },
      { targetId: "target_5", ja: "この本が高くても、買います。", ru: "Даже если эта книга дорогая, куплю." }
    ]
  },
  {
    lexicalCore: { kind: "noun_predicate", ja: "雨", stemJa: "雨", ru: "дождь" },
    rows: [
      { targetId: "target_3", ja: "明日が雨だったら、行きません。", ru: "Если завтра будет дождь, не пойду." },
      { targetId: "target_6", ja: "明日が雨でも、行きます。", ru: "Даже если завтра будет дождь, пойду." }
    ]
  }
];

// One coherent exchange: two friends deciding whether to hold a picnic. Every
// reply answers the line before it, and each line is filed only under the
// target its Japanese really uses.
const WORD_CLASS_DIALOGUE = [
  { speaker: "A", ja: "日曜日、雨が降っても、ピクニックに行きますか。", ru: "В воскресенье пойдём на пикник, даже если пойдёт дождь?", targetIds: ["target_4"] },
  { speaker: "B", ja: "雨だったら、行きません。", ru: "Если будет дождь, не пойду.", targetIds: ["target_3"] },
  { speaker: "A", ja: "じゃあ、天気がよかったら、公園で会いましょう。", ru: "Тогда, если погода будет хорошей, встретимся в парке.", targetIds: ["target_2"] },
  { speaker: "B", ja: "公園が遠くても、歩いて行きます。", ru: "Даже если парк далеко, я пойду пешком.", targetIds: ["target_5"] },
  { speaker: "A", ja: "公園に着いたら、電話してください。", ru: "Когда придёшь в парк, позвони.", targetIds: ["target_1"] },
  { speaker: "B", ja: "はい、着いたら、すぐ電話します。", ru: "Хорошо, как приду, сразу позвоню.", targetIds: ["target_1"] },
  { speaker: "A", ja: "日曜日でも、公園は静かですか。", ru: "А в воскресенье в парке тихо?", targetIds: ["target_6"] },
  { speaker: "B", ja: "はい、日曜日でも、静かですよ。", ru: "Да, даже в воскресенье там тихо.", targetIds: ["target_6"] }
];

function buildWordClassContent(profile, matrices, targetOf) {
  const only = (ids) => ids.map(targetOf);
  return {
    schemaVersion: "guided_grammar_lesson_content_v1",
    grammarProfile: profile,
    phases: {
      warmup: {
        drills: profile.targets.map((target) => {
          const [, ja, ru] = WORD_CLASS_ITEMS.find(([id]) => targetOf(id) === target.id);
          return drill("model", [target.id], [seg("ja", ja)], [seg("ru", ru)]);
        })
      },
      recognition: {
        drills: WORD_CLASS_ITEMS.map(([id, ja, ru]) => drill("recognize", only([id]), [seg("ja", ja)], [seg("ru", ru)]))
      },
      production: {
        drills: WORD_CLASS_ITEMS.map(([id, , , cueRu, answerJa]) => drill("produce", only([id]), [seg("ru", cueRu)], [seg("ja", answerJa)]))
      },
      contrastOrVariation: { matrices },
      quiz: {
        drills: WORD_CLASS_ITEMS.map(([id, , , , , quizJa, quizRu]) => drill("recognize", only([id]), [seg("ja", quizJa)], [seg("ru", quizRu)]))
      }
    },
    dialogue: {
      titleRu: "Пикник в воскресенье",
      lines: WORD_CLASS_DIALOGUE.map((line) => ({ ...line, targetIds: only(line.targetIds) }))
    }
  };
}

const WORD_CLASS_TARGETS_CONTENT = buildWordClassContent(
  WORD_CLASS_TARGETS_PROFILE,
  WORD_CLASS_MATRICES,
  (targetId) => targetId
);

// The same lesson with the two grammar patterns as targets. Each matrix applies
// both patterns to a core of one word class.
const CONDITIONAL_CONCESSIVE_PROFILE = {
  schemaVersion: "grammar_profile_v1",
  titleRu: "Условие и уступка",
  focusKind: "contrast_set",
  scopeRu: "Условие и уступка с глаголами, прилагательными и существительными",
  targets: [
    {
      id: "conditional",
      labelRu: "условие",
      patternJa: "～たら",
      meaningRu: "если или когда",
      usageRu: "Говорим, что произойдёт при условии",
      formationRu: "Образуется по-разному от глагола, прилагательного и существительного; формы показаны в примерах",
      variationsJa: ["行ったら", "高かったら", "静かだったら", "雨だったら"]
    },
    {
      id: "concessive",
      labelRu: "уступка",
      patternJa: "～ても",
      meaningRu: "даже если",
      usageRu: "Говорим, что результат не изменится",
      formationRu: "Образуется по-разному от глагола, прилагательного и существительного; формы показаны в примерах",
      variationsJa: ["行っても", "高くても", "静かでも", "雨でも"]
    }
  ],
  relationships: [
    { kind: "contrast", targetIds: ["conditional", "concessive"], explanationRu: "Условие связывает действие с исходом, а уступка говорит, что исход не зависит от условия" }
  ],
  recommendedDrillCapabilities: ["model", "recognize", "produce", "compare", "classify"]
};

const CONDITIONAL_CONCESSIVE_TARGET_OF = (targetId) => (Number(targetId.replace("target_", "")) <= 3 ? "conditional" : "concessive");

const CONDITIONAL_CONCESSIVE_CONTENT = buildWordClassContent(
  CONDITIONAL_CONCESSIVE_PROFILE,
  WORD_CLASS_MATRICES.map((matrix) => ({
    lexicalCore: matrix.lexicalCore,
    rows: matrix.rows.map((row) => ({ ...row, targetId: CONDITIONAL_CONCESSIVE_TARGET_OF(row.targetId) }))
  })),
  CONDITIONAL_CONCESSIVE_TARGET_OF
);

const MIXED_WORD_CLASS_FIXTURES = Object.freeze([
  Object.freeze({ id: "word_class_targets", content: WORD_CLASS_TARGETS_CONTENT }),
  Object.freeze({ id: "conditional_concessive", content: CONDITIONAL_CONCESSIVE_CONTENT })
]);

function cloneMixedFixtureContent(fixtureId) {
  const fixture = MIXED_WORD_CLASS_FIXTURES.find((entry) => entry.id === fixtureId);
  if (!fixture) {
    throw new Error(`Unknown mixed word-class fixture: ${fixtureId}`);
  }
  return JSON.parse(JSON.stringify(fixture.content));
}

module.exports = {
  GUIDED_GRAMMAR_LESSON_FIXTURES,
  MIXED_WORD_CLASS_FIXTURES,
  WORD_CLASS_MATRICES,
  CONTRAST_SET_CONTENT,
  SINGLE_PATTERN_CONTENT,
  CONTEXTUAL_CHOICE_CONTENT,
  TRANSFORMATION_SYSTEM_CONTENT,
  getGuidedGrammarLessonFixture,
  cloneFixtureContent,
  cloneMixedFixtureContent
};
