(function (globalScope) {
  "use strict";

  const SECTION_LABELS = {
    introduction: "Introduction",
    short_practice: "Short practice",
    expanded_practice: "Expanded practice",
    repeat_after: "Repeat-after practice",
    shadowing: "Shadowing",
    natural_speed: "Natural speed"
  };

  function deriveSectionLabel(sectionType) {
    return SECTION_LABELS[sectionType] || "Section";
  }

  function buildLessonRenderModel(lesson, options) {
    const generated = Boolean(options && options.generated);
    return {
      generated,
      audioEnabled: !generated,
      audioNotice: generated ? "Audio generation will be added in Milestone 3." : "",
      sections: (lesson.sections || []).map((section) => ({
        ...section,
        derivedLabel: deriveSectionLabel(section.type)
      }))
    };
  }

  const api = {
    deriveSectionLabel,
    buildLessonRenderModel,
    SECTION_LABELS
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  globalScope.LessonViewModel = api;
})(typeof window !== "undefined" ? window : globalThis);
