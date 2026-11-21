"use strict";

// Learning app, Home: ideas for the NEXT podcast to create. A pure function over data the app
// already has: the saved Study Context, the verified Minna catalog and the lean metadata of the
// saved episodes. No model call, no network, no DOM, and nothing is ever generated here: an idea
// only describes a request that the generator page can prepare (and the owner can edit) when the
// idea is opened. Generating stays an explicit click on that page.
//
// Honesty rules:
// - Only STUDY-READY episodes (real speech) count. A mock tone is never "coverage".
// - "Covered" always means "chosen as a topic when an episode was created". The server stores what
//   was requested, not what was proven to be spoken, and the wording says so.
// - An idea is never invented: a topic comes from the Study Context (current focus, chosen review
//   topics) or, as a clearly labelled fallback, from the catalog's nearest earlier lesson.
// Presentation: a title is short and names lessons («Повторение уроков 24–25»); the topics themselves are
// listed in `topicGroups`, all of them, so nothing is hidden by the shorter heading.
// All visible text is Russian; Japanese appears only as learning content (topic labels).

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.NextIdeas = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const MAX_IDEAS = 3;
  const MAX_CURRENT_TOPICS = 3;
  const MAX_REVIEW_TOPICS = 3;
  const MAX_DIALOGUE_TOPICS = 3;
  const MAX_LABEL_LENGTH = 36;

  const FORMAT_DRILL = "active_production_drill";
  const FORMAT_DIALOGUE = "dialogue_practice";
  const FORMAT_LABELS = Object.freeze({
    [FORMAT_DRILL]: "Говорю сам",
    [FORMAT_DIALOGUE]: "Диалоги"
  });

  const KIND_LABELS = Object.freeze({
    current: "Текущий урок",
    review: "Повторение",
    dialogue: "Разговор",
    setup: "Сначала настройка"
  });

  const plural = (count, one, few, many) => {
    const n = Math.abs(count) % 100;
    const last = n % 10;
    if (n > 10 && n < 20) return many;
    if (last === 1) return one;
    return last >= 2 && last <= 4 ? few : many;
  };

  const labelOf = (topic) => {
    const text = String((topic && (topic.ja || topic.ru || topic.id)) || "").replace(/\s+/g, " ").trim();
    return text.length > MAX_LABEL_LENGTH ? `${text.slice(0, MAX_LABEL_LENGTH - 1).trimEnd()}…` : text;
  };
  // At most two names, then "и ещё N": a reason that names topics must not turn into a paragraph.
  const MAX_NAMES = 2;
  const names = (topics) => topics.slice(0, MAX_NAMES).map(labelOf).join(", ") + (topics.length > MAX_NAMES ? ` и ещё ${topics.length - MAX_NAMES}` : "");
  const topicWord = (count) => (count === 1 ? "теме" : "темам");

  // A title names lessons, never grammar patterns: "урока 24", "уроков 24–25" (consecutive lessons) or "уроков 20, 23 и 25".
  function lessonsPhrase(numbers) {
    const list = [...new Set(numbers)].sort((a, b) => a - b);
    if (list.length === 1) return `урока ${list[0]}`;
    const consecutive = list.every((number, index) => index === 0 || number === list[index - 1] + 1);
    return consecutive
      ? `уроков ${list[0]}–${list[list.length - 1]}`
      : `уроков ${list.slice(0, -1).join(", ")} и ${list[list.length - 1]}`;
  }

  // The topics of an idea, for the supporting line under its short title. Every chosen topic is listed, none is dropped.
  const topicGroup = (label, topics) => ({ label, topics: topics.map(labelOf) });

  // "Nothing was created with these topics": for all of them, or for the named ones when only some are missing.
  // `subject` is «Занятий» or «Диалогов». "Created with" is all the app knows; it never says a topic was heard or learned.
  function gapSentence(gaps, chosen, subject) {
    const which = gaps.length === chosen.length ? "этим темам" : `${topicWord(gaps.length)} ${names(gaps)}`;
    return `${subject}, созданных по ${which}, ещё нет.`;
  }

  // How many study-ready episodes were created with each topic, overall and as dialogues.
  function coverageOf(records) {
    const any = new Map();
    const dialogue = new Map();
    for (const record of Array.isArray(records) ? records : []) {
      if (!record || record.studyReady !== true) continue;
      const ids = new Set(Array.isArray(record.requestedTopicIds) ? record.requestedTopicIds : []);
      for (const id of ids) {
        any.set(id, (any.get(id) || 0) + 1);
        if (record.goal === "dialogue") dialogue.set(id, (dialogue.get(id) || 0) + 1);
      }
    }
    return { any, dialogue };
  }

  // Topics with the fewest recordings first; ties keep the catalog order. Every topic nobody has
  // recorded yet is a gap and is taken first, with at least `floor` topics so an idea is never a single scrap.
  function pickByGap(topics, counts, max, floor) {
    const ranked = topics.map((topic, index) => ({ topic, index, count: counts.get(topic.id) || 0 }))
      .sort((a, b) => a.count - b.count || a.index - b.index);
    const gaps = ranked.filter((entry) => entry.count === 0);
    const take = Math.min(max, topics.length, Math.max(gaps.length, Math.min(floor, topics.length)));
    const chosen = ranked.slice(0, take).sort((a, b) => a.index - b.index).map((entry) => entry.topic);
    return { chosen, gaps: gaps.filter((entry) => chosen.includes(entry.topic)).map((entry) => entry.topic) };
  }

  function recordsUsing(records, topicIds, onlyDialogues) {
    const wanted = new Set(topicIds);
    return (Array.isArray(records) ? records : []).filter((record) => record && record.studyReady === true
      && (!onlyDialogues || record.goal === "dialogue")
      && (record.requestedTopicIds || []).some((id) => wanted.has(id))).length;
  }

  const lessonSelection = (lessonNumber, topics, format) => ({
    lessonNumber,
    topicIds: topics.map((topic) => topic.id),
    ...(format ? { format } : {})
  });

  function setupIdea(id, title, why, cta, href) {
    return { id, kind: "setup", kindLabel: KIND_LABELS.setup, title, why, cta, href, gapCount: 0, topicIds: [], topicGroups: [], selection: null, format: null, formatLabel: "" };
  }

  // input: { context, topics: Map(id -> { id, kind, ja, ru, lessonNumber }), lessons: [{ lessonNumber, topics }],
  //          records: lean library records, isSeed, catalogLoaded (false when the catalog request failed) }
  // Returns { ideas: [...], notes: [...] }. `ideas` is at most three, best gap first.
  function suggestNext(input) {
    const source = input || {};
    const context = source.context || null;
    const topics = source.topics instanceof Map ? source.topics : new Map();
    const lessons = Array.isArray(source.lessons) ? source.lessons : [];
    const records = Array.isArray(source.records) ? source.records : [];
    const notes = [];

    if (!context || !Number.isInteger(context.currentLesson)) {
      return {
        ideas: [setupIdea("setup-context", "Укажите, на каком вы уроке",
          "Данные об обучении недоступны, поэтому предложить занятие по вашим темам пока нельзя. На странице создания можно выбрать текущий урок и темы.",
          "Открыть страницу создания", "/create")],
        notes
      };
    }
    if (source.isSeed) {
      notes.push("Данные об обучении пока стартовые, вы их ещё не сохраняли. Проверьте урок и темы на странице создания (кнопка «Изменить»).");
    }

    // A catalog that did not load is not the same as a lesson without topics: say which one it is.
    if (source.catalogLoaded === false) {
      return {
        ideas: [setupIdea("setup-catalog", "Каталог тем не загрузился",
          "Без каталога тем предложить занятие нельзя. Обновите страницу; если не поможет, проверьте, что сервер приложения запущен.",
          "Обновить страницу", "/app/")],
        notes
      };
    }

    const lesson = context.currentLesson;
    const lessonEntry = lessons.find((entry) => entry.lessonNumber === lesson);
    if (!lessonEntry) {
      return {
        ideas: [setupIdea("setup-lesson", `Для урока ${lesson} в каталоге ещё нет тем`,
          "Приложение не придумывает темы за учебник: пока в каталоге нет проверенных тем этого урока. Занятие можно создать вручную, написав свой запрос.",
          "Написать запрос вручную", "/create")],
        notes
      };
    }

    const { any: counts, dialogue: dialogueCounts } = coverageOf(records);
    const focus = (context.currentFocusTopicIds || []).map((id) => topics.get(id)).filter((topic) => topic && topic.lessonNumber === lesson);
    const currentTargets = focus.filter((topic) => topic.kind === "target");
    const reviewChosen = (context.reviewTopicIds || []).map((id) => topics.get(id)).filter((topic) => topic && topic.lessonNumber < lesson);
    const reviewTargets = reviewChosen.filter((topic) => topic.kind === "target");

    const ideas = [];
    let currentPick = null;

    // 1. The current lesson.
    if (currentTargets.length > 0) {
      currentPick = pickByGap(currentTargets, counts, MAX_CURRENT_TOPICS, 2);
      const { chosen, gaps } = currentPick;
      const used = recordsUsing(records, chosen.map((topic) => topic.id), false);
      ideas.push({
        id: "current", kind: "current", kindLabel: KIND_LABELS.current,
        title: `Практика урока ${lesson}`,
        topicGroups: [topicGroup("Темы", chosen)],
        why: gaps.length > 0
          ? gapSentence(gaps, chosen, "Занятий")
          : `По этим темам уже есть готовые занятия (${used}). Новое даст другие примеры.`,
        topicIds: chosen.map((topic) => topic.id), gapCount: gaps.length,
        selection: lessonSelection(lesson, chosen), format: FORMAT_DRILL, formatLabel: FORMAT_LABELS[FORMAT_DRILL]
      });
    } else {
      const supportOnly = focus.length > 0;
      ideas.push(setupIdea("setup-focus", `Выберите тему урока ${lesson}`,
        supportOnly
          ? "Среди выбранного нет самостоятельной грамматической темы: слова-помощники и правила отдельным занятием не бывают. Отметьте хотя бы одну грамматическую тему."
          : "Номер урока сам по себе не говорит, что именно тренировать. Отметьте темы урока, и появятся предложения по ним.",
        "Выбрать темы", "#/practice/lesson"));
    }

    // 2. Review of earlier grammar.
    if (reviewTargets.length > 0 && currentTargets.length > 0) {
      const review = pickByGap(reviewTargets, counts, MAX_REVIEW_TOPICS, 2);
      const current = currentPick.chosen;
      ideas.push({
        id: "review", kind: "review", kindLabel: KIND_LABELS.review,
        title: `Повторение ${lessonsPhrase(review.chosen.map((topic) => topic.lessonNumber).concat(lesson))}`,
        topicGroups: [topicGroup("Прошлые темы", review.chosen), topicGroup(`Урок ${lesson}`, current)],
        why: `Прошлые темы вы отметили для повторения. ${review.gaps.length > 0 ? `${gapSentence(review.gaps, review.chosen, "Занятий")} ` : ""}Занятие смешает их с темами урока ${lesson}.`,
        topicIds: review.chosen.map((topic) => topic.id).concat(current.map((topic) => topic.id)), gapCount: review.gaps.length,
        selection: { mixedReview: { currentTopicIds: current.map((topic) => topic.id), reviewTopicIds: review.chosen.map((topic) => topic.id) } },
        format: FORMAT_DRILL, formatLabel: `${FORMAT_LABELS[FORMAT_DRILL]}, смешанное повторение`
      });
    } else if (reviewTargets.length > 0) {
      // One ordinary request covers one lesson: the lesson of the least-recorded chosen topic (the nearer lesson on a tie).
      const neediest = reviewTargets.slice().sort((a, b) => (counts.get(a.id) || 0) - (counts.get(b.id) || 0) || b.lessonNumber - a.lessonNumber)[0];
      const reviewLesson = neediest.lessonNumber;
      const review = pickByGap(reviewTargets.filter((topic) => topic.lessonNumber === reviewLesson), counts, MAX_REVIEW_TOPICS, 2);
      ideas.push({
        id: "review", kind: "review", kindLabel: KIND_LABELS.review,
        title: `Повторение урока ${reviewLesson}`,
        topicGroups: [topicGroup("Темы", review.chosen)],
        why: `Вы отметили эти темы для повторения. ${review.gaps.length > 0 ? gapSentence(review.gaps, review.chosen, "Занятий") : "Новое занятие вернёт их в речь."}`,
        topicIds: review.chosen.map((topic) => topic.id), gapCount: review.gaps.length,
        selection: lessonSelection(reviewLesson, review.chosen), format: FORMAT_DRILL, formatLabel: FORMAT_LABELS[FORMAT_DRILL]
      });
    } else {
      // Nothing chosen for review: say so and offer the nearest earlier lesson that has grammar topics.
      const earlier = lessons.filter((entry) => entry.lessonNumber < lesson && (entry.topics || []).some((topic) => topic.kind === "target"))
        .sort((a, b) => b.lessonNumber - a.lessonNumber)[0];
      if (earlier) {
        const targets = earlier.topics.filter((topic) => topic.kind === "target").map((topic) => topics.get(topic.id) || { ...topic, lessonNumber: earlier.lessonNumber });
        const review = pickByGap(targets, counts, MAX_REVIEW_TOPICS, 2);
        ideas.push({
          id: "review", kind: "review", kindLabel: KIND_LABELS.review,
          title: `Повторение урока ${earlier.lessonNumber}`,
          topicGroups: [topicGroup("Темы", review.chosen)],
          why: `Вы пока не отметили темы для повторения, поэтому это ближайший прошлый урок. ${review.gaps.length > 0
            ? gapSentence(review.gaps, review.chosen, "Занятий")
            : "Готовые занятия по этим темам уже есть."} Свои темы отмечаются на странице создания (кнопка «Изменить»).`,
          topicIds: review.chosen.map((topic) => topic.id), gapCount: review.gaps.length,
          selection: lessonSelection(earlier.lessonNumber, review.chosen), format: FORMAT_DRILL, formatLabel: FORMAT_LABELS[FORMAT_DRILL]
        });
      }
    }

    // 3. A natural conversation, on the current topics (or the reviewed lesson when none is selected).
    let dialogueTopics = null;
    let dialogueLesson = lesson;
    if (currentTargets.length > 0) {
      dialogueTopics = currentTargets;
    } else if (reviewTargets.length > 0) {
      dialogueLesson = reviewTargets.slice().sort((a, b) => b.lessonNumber - a.lessonNumber)[0].lessonNumber;
      dialogueTopics = reviewTargets.filter((topic) => topic.lessonNumber === dialogueLesson);
    }
    if (dialogueTopics && dialogueTopics.length > 0) {
      const pick = pickByGap(dialogueTopics, dialogueCounts, MAX_DIALOGUE_TOPICS, 1);
      const existing = recordsUsing(records, pick.chosen.map((topic) => topic.id), true);
      ideas.push({
        id: "dialogue", kind: "dialogue", kindLabel: KIND_LABELS.dialogue,
        title: `Диалог по уроку ${dialogueLesson}`,
        topicGroups: [topicGroup("Темы", pick.chosen)],
        why: pick.gaps.length > 0
          ? `${gapSentence(pick.gaps, pick.chosen, "Диалогов")} Это живой разговор, где грамматика звучит в понятной ситуации.`
          : `Диалоги по этим темам уже есть (${existing}). Новый даст другую ситуацию и другие реплики.`,
        topicIds: pick.chosen.map((topic) => topic.id), gapCount: pick.gaps.length,
        selection: lessonSelection(dialogueLesson, pick.chosen, FORMAT_DIALOGUE), format: FORMAT_DIALOGUE, formatLabel: FORMAT_LABELS[FORMAT_DIALOGUE]
      });
    }

    // Real gaps first. Equal gaps keep the natural order: current lesson, review, conversation.
    const order = ["setup", "current", "review", "dialogue"];
    const ranked = ideas.map((idea, index) => ({ idea, index }))
      .sort((a, b) => (a.idea.kind === "setup" ? -1 : 0) - (b.idea.kind === "setup" ? -1 : 0)
        || b.idea.gapCount - a.idea.gapCount
        || order.indexOf(a.idea.kind) - order.indexOf(b.idea.kind) || a.index - b.index)
      .map((entry) => entry.idea);
    return { ideas: ranked.slice(0, MAX_IDEAS), notes };
  }

  return { suggestNext, coverageOf, pickByGap, lessonsPhrase, plural, MAX_IDEAS, FORMAT_DIALOGUE, FORMAT_DRILL, KIND_LABELS, FORMAT_LABELS };
});
