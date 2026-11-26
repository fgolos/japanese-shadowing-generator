"use strict";

// Learning app: small text and data helpers shared by the views. Pure functions, no DOM.
// All user-facing strings of the learning app are Russian; Japanese is only learning content.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.LearningFormat = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  // The learner-facing goal behind each real format (the server sends `goal`).
  const GOAL_LABELS = Object.freeze({
    speak: "Говорю сам",
    grammar: "Разбираю грамматику",
    shadow: "Слушаю и повторяю",
    dialogue: "Диалоги"
  });
  const GOALS = Object.freeze(["speak", "grammar", "shadow", "dialogue"]);

  const KIND_HINTS = Object.freeze({
    target: "",
    supporting: "слово-помощник, не отдельная тема",
    usage_rule: "правило, не отдельное упражнение"
  });

  function esc(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function pluralRu(count, one, few, many) {
    const n = Math.abs(count) % 100;
    const last = n % 10;
    if (n > 10 && n < 20) {
      return many;
    }
    if (last === 1) {
      return one;
    }
    return last >= 2 && last <= 4 ? few : many;
  }

  // "03:12", or "1:02:03" for an hour or more.
  function formatTime(totalSeconds) {
    const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    const tail = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    return h > 0 ? `${h}:${tail}` : tail;
  }

  function formatMinutes(totalSeconds) {
    const value = Number(totalSeconds);
    if (!Number.isFinite(value) || value <= 0) {
      return "";
    }
    return `${Math.max(1, Math.round(value / 60))} мин`;
  }

  // "сегодня", "вчера" or "19 нояб.", from an ISO date. `today` is injectable for tests.
  function formatDay(iso, today) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return "";
    }
    const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOf(today || new Date()) - startOf(date)) / 86400000);
    if (days === 0) {
      return "сегодня";
    }
    if (days === 1) {
      return "вчера";
    }
    return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" }).format(date);
  }

  // The short label of a catalog topic: its Japanese heading when it has one.
  function topicLabel(topic) {
    return topic ? (topic.ja || topic.ru || topic.id) : "";
  }

  function normalizeText(text) {
    return String(text || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  }

  return {
    GOAL_LABELS,
    GOALS,
    KIND_HINTS,
    esc,
    pluralRu,
    formatTime,
    formatMinutes,
    formatDay,
    topicLabel,
    normalizeText
  };
});
