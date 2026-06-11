"use strict";

/**
 * Naturalness review validator.
 * 
 * Produces warning-only findings about potential naturalness issues in generated lessons.
 * These are heuristic-based and non-authoritative. They never block generation or trigger repair.
 */

function countSentenceEndings(text) {
  const count = {
    masu: (text.match(/ます/g) || []).length,
    desu: (text.match(/です/g) || []).length,
    ku: (text.match(/く/g) || []).length,
    ta: (text.match(/た/g) || []).length,
    teiru: (text.match(/ている/g) || []).length,
    other: 0
  };
  return count;
}

function hasJapanesePunctuation(text) {
  return /[、。！？（）「」『』・：；【】〜～]/.test(text);
}

function getTextbookMarkers() {
  return [
    "～たり～たり",
    "～ている",
    "～ない",
    "～られ",
    "～させ",
    "～せ",
    "～ぬ",
    "～れ",
    "～ぎ",
    "を練習",
    "を勉強",
    "を学ぶ",
    "について",
    "～こと",
    "～ところ",
    "～ため",
    "～ほう",
    "～すぎる",
    "～そう",
    "～みたい",
    "～らしい",
    "～はず",
    "～ばかり",
    "～ばこそ",
    "～ばかりか"
  ];
}

function reviewRepeatedEndings(lesson) {
  const findings = [];
  const endings = {
    masu: 0,
    desu: 0,
    ku: 0,
    ta: 0,
    teiru: 0
  };

  const allText = [];
  for (const section of lesson.sections || []) {
    for (const segment of section.segments || []) {
      const text = String(segment.text || "");
      allText.push(text);
      const counts = countSentenceEndings(text);
      endings.masu += counts.masu;
      endings.desu += counts.desu;
      endings.ku += counts.ku;
      endings.ta += counts.ta;
      endings.teiru += counts.teiru;
    }
  }

  const total = allText.length;
  const masuRatio = total > 0 ? endings.masu / total : 0;
  
  // If ます ending appears in more than 60% of segments, flag as repetitive
  if (masuRatio > 0.6) {
    findings.push({
      code: "NATURALNESS_REPEATED_MASU_ENDINGS",
      severity: "review",
      message: `ます ending found in ${Math.round(masuRatio * 100)}% of segments (${endings.masu}/${total}). Consider varying sentence endings for more natural pacing.`
    });
  }

  // If 3+ ending types appear in less than 20% total, flag as low variation
  const endingVariety = [
    endings.masu > 0,
    endings.desu > 0,
    endings.ku > 0,
    endings.ta > 0,
    endings.teiru > 0
  ].filter(Boolean).length;

  if (endingVariety <= 2 && total > 5) {
    findings.push({
      code: "NATURALNESS_LOW_ENDING_VARIATION",
      severity: "review",
      message: `Only ${endingVariety} distinct sentence ending type(s) detected. Vary endings (e.g., ます, です, ー, etc.) for more natural Japanese.`
    });
  }

  return findings;
}

function reviewPunctuation(lesson) {
  const findings = [];
  const segmentsWithoutPunctuation = [];

  for (const section of lesson.sections || []) {
    for (const segment of section.segments || []) {
      const text = String(segment.text || "");
      if (text.length > 10 && !hasJapanesePunctuation(text)) {
        segmentsWithoutPunctuation.push({
          id: segment.id || "unknown",
          text,
          length: text.length
        });
      }
    }
  }

  const totalSegments = (lesson.sections || []).reduce((sum, s) => sum + ((s.segments || []).length), 0);
  const missingRatio = segmentsWithoutPunctuation.length / Math.max(1, totalSegments);

  if (missingRatio > 0.5) {
    findings.push({
      code: "NATURALNESS_MISSING_PUNCTUATION",
      severity: "review",
      message: `${segmentsWithoutPunctuation.length} of ${totalSegments} segments lack Japanese punctuation (、。など). Consider adding natural punctuation for spoken pacing.`
    });
  }

  return findings;
}

function reviewSegmentLength(lesson) {
  const findings = [];
  const longSegments = [];

  for (const section of lesson.sections || []) {
    // Don't flag introduction segments as harshly; they can be briefer
    const isIntro = section.type === "introduction";
    const lengthThreshold = isIntro ? 150 : 120;

    for (const segment of section.segments || []) {
      const text = String(segment.text || "");
      if (text.length > lengthThreshold) {
        longSegments.push({
          id: segment.id || "unknown",
          section: section.type,
          length: text.length
        });
      }
    }
  }

  if (longSegments.length > 2) {
    findings.push({
      code: "NATURALNESS_OVERLY_LONG_SEGMENTS",
      severity: "review",
      message: `${longSegments.length} segments are quite long (120+ chars). For shadowing practice, shorter segments are easier to repeat. Consider breaking into 2-3 shorter lines.`
    });
  }

  return findings;
}

function reviewTextbookMarkers(lesson) {
  const findings = [];
  const markers = getTextbookMarkers();
  const segmentsWithMarkers = [];

  for (const section of lesson.sections || []) {
    for (const segment of section.segments || []) {
      const text = String(segment.text || "");
      for (const marker of markers) {
        if (text.includes(marker)) {
          segmentsWithMarkers.push({
            id: segment.id || "unknown",
            marker,
            text: text.substring(0, 80)
          });
          break;
        }
      }
    }
  }

  if (segmentsWithMarkers.length > 2) {
    findings.push({
      code: "NATURALNESS_TEXTBOOK_MARKERS",
      severity: "review",
      message: `${segmentsWithMarkers.length} segments contain textbook grammar notation or learning markers (e.g., ～たり～たり, ～ている, etc.). Spoken Japanese typically omits these explicit markers. Consider using more conversational equivalents.`
    });
  }

  return findings;
}

function reviewNaturalSpeedIntroduction(lesson) {
  const findings = [];
  const sections = (lesson.sections || []).reduce((acc, s) => {
    acc[s.type] = s;
    return acc;
  }, {});

  const naturalSpeedSection = sections.natural_speed;
  const shadowing = sections.shadowing;
  const repeatAfter = sections.repeat_after;

  if (!naturalSpeedSection || !shadowing || !repeatAfter) {
    return findings;
  }

  // Extract tokens from earlier sections
  const earlierTokens = new Set();
  for (const section of [shadowing, repeatAfter]) {
    for (const segment of section.segments || []) {
      const text = String(segment.text || "");
      const tokens = text.split(/[\s、。，。!?！？「」『』（）()\[\]【】・:;\-]/)
        .map(t => t.trim())
        .filter(t => t.length >= 2 && /[\u3040-\u30ff\u3400-\u9fff]/.test(t));
      tokens.forEach(t => earlierTokens.add(t));
    }
  }

  // Check natural_speed tokens
  const newTokensInNaturalSpeed = [];
  for (const segment of naturalSpeedSection.segments || []) {
    const text = String(segment.text || "");
    const tokens = text.split(/[\s、。，。!?！？「」『』（）()\[\]【】・:;\-]/)
      .map(t => t.trim())
      .filter(t => t.length >= 2 && /[\u3040-\u30ff\u3400-\u9fff]/.test(t));
    
    for (const token of tokens) {
      if (!earlierTokens.has(token)) {
        newTokensInNaturalSpeed.push(token);
      }
    }
  }

  const uniqueNewTokens = new Set(newTokensInNaturalSpeed);
  const totalTokens = (naturalSpeedSection.segments || [])
    .reduce((sum, seg) => {
      const tokens = String(seg.text || "")
        .split(/[\s、。，。!?！？「」『』（）()\[\]【】・:;\-]/)
        .map(t => t.trim())
        .filter(t => t.length >= 2 && /[\u3040-\u30ff\u3400-\u9fff]/.test(t));
      return sum + tokens.length;
    }, 0);

  const noveltyRatio = totalTokens > 0 ? uniqueNewTokens.size / totalTokens : 0;

  if (noveltyRatio > 0.5) {
    findings.push({
      code: "NATURALNESS_ABRUPT_NATURAL_SPEED",
      severity: "review",
      message: `Natural speed section introduces ~${Math.round(noveltyRatio * 100)}% new vocabulary. Learners may struggle. Consider using more vocabulary from earlier sections to reinforce learning.`
    });
  }

  return findings;
}

function reviewNaturalness(lesson) {
  if (!lesson || typeof lesson !== "object") {
    return {
      warningCodes: [],
      findings: []
    };
  }

  const allFindings = [];

  // Collect findings from all heuristics
  allFindings.push(...reviewRepeatedEndings(lesson));
  allFindings.push(...reviewPunctuation(lesson));
  allFindings.push(...reviewSegmentLength(lesson));
  allFindings.push(...reviewTextbookMarkers(lesson));
  allFindings.push(...reviewNaturalSpeedIntroduction(lesson));

  // Deduplicate by code
  const findingsByCode = {};
  for (const finding of allFindings) {
    if (!findingsByCode[finding.code]) {
      findingsByCode[finding.code] = finding;
    }
  }

  const uniqueFindings = Object.values(findingsByCode);
  const warningCodes = uniqueFindings.map(f => f.code);

  return {
    warningCodes: Array.from(new Set(warningCodes)),
    findings: uniqueFindings,
    caveat: "Heuristic review only. Do not treat as authoritative Japanese correctness judgment."
  };
}

module.exports = {
  reviewNaturalness,
  // Exported for testing
  countSentenceEndings,
  hasJapanesePunctuation,
  getTextbookMarkers,
  reviewRepeatedEndings,
  reviewPunctuation,
  reviewSegmentLength,
  reviewTextbookMarkers,
  reviewNaturalSpeedIntroduction
};
