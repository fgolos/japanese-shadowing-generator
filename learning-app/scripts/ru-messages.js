(function (globalScope) {
  "use strict";

  // Everything the legacy create page says about failures and formats, in Russian.
  // Server messages (userMessage, errorMessage, diagnostics) are English and developer-facing:
  // the page shows the Russian text from here and keeps the technical codes for diagnosis.

  // Russian plural form: 1 -> one, 2-4 -> few, 0 and 5+ -> many (11-14 are always "many").
  function ruPlural(count, one, few, many) {
    const n = Math.abs(Number(count)) % 100;
    const last = n % 10;
    if (n > 10 && n < 20) {
      return many;
    }
    if (last === 1) {
      return one;
    }
    if (last >= 2 && last <= 4) {
      return few;
    }
    return many;
  }

  // The four formats the learner can choose, by their Russian names.
  const PRACTICE_FORMAT_LABELS = Object.freeze({
    auto: "Авто",
    active_production_drill: "Говорю сам",
    guided_grammar_lesson: "Разбираю грамматику",
    progressive_sentence_drill: "Слушаю и повторяю",
    dialogue_practice: "Диалоги",
    own_text_memorization: "Экспериментально: выучить свой текст"
  });

  function describePracticeFormat(formatId) {
    return PRACTICE_FORMAT_LABELS[formatId] || String(formatId || "");
  }

  // First matching rule wins, so specific codes come before their families.
  const FAILURE_RULES = Object.freeze([
    [/^OWN_TEXT_SOURCE_INVALID$/,
      "Вставьте японский текст длиной не более 20 000 символов; каждое предложение должно содержать японский текст."],
    [/^OWN_TEXT_BOUNDARY_AMBIGUOUS$/,
      "Проверьте кавычки и закончите каждое предложение знаком 。, ！ или ？."],
    [/^OWN_TEXT_HINT_INVALID$/,
      "Первое предложение абзаца слишком короткое для подсказки. Дополните текст или используйте ручной план."],
    [/^OWN_TEXT_EPISODE_TOO_LONG$/,
      "Занятие превышает допустимую длину аудио. Сократите текст или число предложений."],
    [/^OWN_TEXT_MEANINGS_(INVALID|UNAVAILABLE|PROVIDER_FAILED)$/,
      "Не удалось получить корректные русские смыслы. Проверьте подключение и настройки модели, затем повторите попытку."],
    [/^EPISODE_PLANNER_PROVIDER_INPUT_TOO_LARGE$/,
      "Текст и картинки вместе больше, чем принимает планировщик. Уберите картинку или сократите текст и попробуйте ещё раз."],
    [/^EPISODE_INPUT_PRACTICE_FORMAT_DISABLED$/,
      "Этот формат занятия недоступен. Выберите один из форматов в списке."],
    [/^EPISODE_INPUT_(MIXED_REVIEW|STUDY_SELECTION)/,
      "Выбранные темы не подходят для этого запроса. Проверьте выбор в карточке «Моё обучение»."],
    [/^EPISODE_INPUT/,
      "Запрос заполнен неверно. Проверьте текст, картинки и настройки."],
    [/^(REQUEST_BODY|INVALID_JSON)/,
      "Запрос не дошёл до сервера целиком. Попробуйте ещё раз."],
    [/^RUNTIME_MODE|^APP_MODE/,
      "Неверно настроен режим работы. Проверьте APP_MODE: подробности в docs/RUSSIAN_CREATION_UX.md."],
    [/SPEECH|AUDIO|MP3|FFMPEG|SYNTHESIS/i,
      "Не удалось озвучить занятие. Текст не потерян, попробуйте ещё раз."],
    [/^(PROVIDER_ERROR|TIMEOUT)$/,
      "Не удалось связаться с сервисом генерации (обрыв сети или нет ответа). Проверьте интернет и попробуйте ещё раз; менять тему или грамматику не нужно."],
    [/PROVIDER|^AI_EPISODE|^EPISODE_PLANNER|^PLANNED_ORCHESTRATION_PLANNER|^episode_plan/i,
      "Не удалось составить план занятия. Попробуйте ещё раз."],
    [/SCENARIO_RU$/,
      "Проблема в служебной подписи к сценарию диалога (она не звучит в аудио), а не в грамматике или теме урока. Попробуйте ещё раз; менять темы не нужно."],
    [/GUIDED_GRAMMAR|PODCAST_DRILL|PROGRESSIVE_GRAMMAR|ACTIVE_PRODUCTION|REVIEW|DIALOGUE|SEMANTIC|NATURAL|CONTRAST|DURATION|RUBY|GROUNDING|TARGET/i,
      "Автоматическая проверка отклонила текст занятия: грамматика, естественность или рамки урока не подошли. Попробуйте ещё раз; если повторяется, выберите меньше тем или упростите запрос."]
  ]);

  const DEFAULT_FAILURE = "Не удалось создать занятие. Ваш запрос сохранён в форме, можно попробовать ещё раз.";

  // One short Russian explanation per distinct cause, in the order the codes were reported.
  function describeFailureCodes(errorCodes) {
    const codes = Array.isArray(errorCodes) ? errorCodes.map(String) : [];
    const messages = [];
    for (const code of codes) {
      const rule = FAILURE_RULES.find(function (entry) {
        return entry[0].test(code);
      });
      if (rule && !messages.includes(rule[1])) {
        messages.push(rule[1]);
      }
    }
    return messages;
  }

  function describeGenerationFailure(payload) {
    const codes = payload && Array.isArray(payload.errorCodes) ? payload.errorCodes : [];
    const messages = describeFailureCodes(codes);
    return {
      headline: messages.length > 0 ? messages[0] : DEFAULT_FAILURE,
      hints: messages.slice(1)
    };
  }

  // For small actions (rename, delete, restore) that report a server problem.
  function describeActionFailure(prefix, payload) {
    const messages = describeFailureCodes(payload && payload.errorCodes);
    return prefix + (messages.length > 0 ? " " + messages[0] : "");
  }

  const api = {
    ruPlural,
    PRACTICE_FORMAT_LABELS,
    describePracticeFormat,
    describeFailureCodes,
    describeGenerationFailure,
    describeActionFailure,
    DEFAULT_FAILURE
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  globalScope.RuMessages = api;
})(typeof window !== "undefined" ? window : globalThis);
