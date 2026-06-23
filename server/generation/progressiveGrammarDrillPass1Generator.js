"use strict";

const { buildProgressiveGrammarDrillPass1Prompt } = require("./progressiveGrammarDrillPass1PromptBuilder");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");
const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");

function createProgressiveGrammarDrillPass1Generator(env, options) {
    function resolveExpectedPairCount(targetDurationSec) {
      if (targetDurationSec <= 180) {
        return 8;
      }
      if (targetDurationSec <= 300) {
        return 12;
      }
      return 17;
    }

  const adapter = (options && options.adapter) || null;
  const mode = (env && env.GENERATION_MODE) || "mock";

  function extractGrammarNeedles(grammarTarget) {
    const target = String(grammarTarget || "").trim();
    if (!target) {
      return [];
    }
    const compact = target.replace(/\s+/g, "");
    const explicit = (compact.match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF々ヶー〜～]+/g) || [])
      .map((value) => String(value || "").trim())
      .filter(Boolean);

    const set = new Set(explicit);
    if (compact.includes("たり")) {
      set.add("たり");
    }
    if (compact.includes("といい")) {
      set.add("といい");
    }
    if (compact.includes("たい")) {
      set.add("たい");
    }
    return Array.from(set);
  }

  function usesGrammarTarget(japaneseSentence, grammarTarget) {
    const sentence = String(japaneseSentence || "").replace(/\s+/g, "");
    const needles = extractGrammarNeedles(grammarTarget);
    if (!sentence || needles.length === 0) {
      return true;
    }

    if (needles.includes("たり")) {
      const tariMatches = sentence.match(/(?:たり|だり)/g) || [];
      if (tariMatches.length >= 2) {
        return true;
      }
    }

    return needles.some((needle) => needle && sentence.includes(needle));
  }

  function grammarTargetUsesTari(grammarTarget) {
    return extractGrammarNeedles(grammarTarget).includes("たり");
  }

  function countNonDecreasingLengths(pairs) {
    const lengths = (Array.isArray(pairs) ? pairs : []).map((pair) =>
      String(pair && pair.japaneseSentence || "").replace(/\s+/g, "").length
    );
    let nonDecreasing = 0;
    for (let i = 1; i < lengths.length; i += 1) {
      if (lengths[i] >= lengths[i - 1]) {
        nonDecreasing += 1;
      }
    }
    return nonDecreasing;
  }

  function extractSentenceComplexityFeatures(sentence) {
    const value = String(sentence || "").trim();
    const compact = value.replace(/\s+/g, "");
    const charCount = compact.length;
    const commaCount = (value.match(/[、,]/g) || []).length;
    const tariCount = (value.match(/たり/g) || []).length;
    const advancedMarkerCount = (value.match(/(ときは|ときに|とき、|前に|あとで|後で|ながら|けれど|ので|から|ために|について|ことが|ように)/g) || []).length;

    return {
      charCount,
      commaCount,
      tariCount,
      advancedMarkerCount
    };
  }

  function sentenceComplexityScore(sentence) {
    const features = extractSentenceComplexityFeatures(sentence);
    return (
      features.charCount
      + (features.commaCount * 4)
      + (Math.max(0, features.tariCount - 2) * 5)
      + (features.advancedMarkerCount * 7)
    );
  }

  function countNonDecreasingScores(scores) {
    let nonDecreasing = 0;
    for (let index = 1; index < scores.length; index += 1) {
      if (scores[index] >= scores[index - 1]) {
        nonDecreasing += 1;
      }
    }
    return nonDecreasing;
  }

  function hasStrongProgression(pairs) {
    if (!Array.isArray(pairs) || pairs.length < 4) {
      return true;
    }

    const scores = pairs.map((pair) => sentenceComplexityScore(pair && pair.japaneseSentence));
    const threshold = Math.ceil((scores.length - 1) * 0.75);
    const nonDecreasing = countNonDecreasingScores(scores);
    const minScore = Math.min(...scores);
    const maxScore = Math.max(...scores);
    const spread = maxScore - minScore;

    const firstWindowSize = Math.max(2, Math.floor(scores.length / 3));
    const lastWindowSize = Math.max(2, Math.floor(scores.length / 3));
    const firstWindow = scores.slice(0, firstWindowSize);
    const lastWindow = scores.slice(scores.length - lastWindowSize);
    const firstMean = firstWindow.reduce((sum, value) => sum + value, 0) / firstWindow.length;
    const lastMean = lastWindow.reduce((sum, value) => sum + value, 0) / lastWindow.length;

    return nonDecreasing >= threshold && spread >= 10 && (lastMean - firstMean) >= 8;
  }

  function isSeverelyFlatProgression(pairs, grammarTarget) {
    if (!Array.isArray(pairs) || pairs.length < 4) {
      return false;
    }

    // Hard rejection is currently scoped to longer ～たり～たり outputs where
    // noun-substitution flatness most strongly hurts progressive sentence drills.
    if (pairs.length < 8 || !grammarTargetUsesTari(grammarTarget)) {
      return false;
    }

    const featureList = pairs.map((pair) => extractSentenceComplexityFeatures(pair && pair.japaneseSentence));
    const scores = pairs.map((pair) => sentenceComplexityScore(pair && pair.japaneseSentence));
    const spread = Math.max(...scores) - Math.min(...scores);
    const advancedTotal = featureList.reduce((sum, feature) => sum + feature.advancedMarkerCount, 0);
    const allTwoAction = featureList.every((feature) => feature.tariCount <= 2);
    const maxCommaCount = Math.max(...featureList.map((feature) => feature.commaCount));

    return spread < 8 && advancedTotal === 0 && allTwoAction && maxCommaCount <= 1;
  }

  function resolveStageBucketProfile(pairCount) {
    const total = Number.isFinite(Number(pairCount)) ? Math.max(0, Math.trunc(Number(pairCount))) : 0;
    if (total <= 0) {
      return null;
    }

    const simpleCount = Math.max(2, Math.floor(total / 3));
    const complexCount = Math.max(2, Math.floor(total / 3));
    const mediumCount = Math.max(0, total - simpleCount - complexCount);

    return {
      simpleStart: 0,
      simpleEnd: simpleCount,
      mediumStart: simpleCount,
      mediumEnd: simpleCount + mediumCount,
      complexStart: simpleCount + mediumCount,
      complexEnd: total
    };
  }

  function average(values) {
    if (!Array.isArray(values) || values.length === 0) {
      return 0;
    }
    return values.reduce((sum, value) => sum + Number(value || 0), 0) / values.length;
  }

  function validateStageBuckets(pairs, grammarTarget) {
    if (!Array.isArray(pairs) || pairs.length < 8 || !grammarTargetUsesTari(grammarTarget)) {
      return { valid: true };
    }

    const bucket = resolveStageBucketProfile(pairs.length);
    const features = pairs.map((pair) => extractSentenceComplexityFeatures(pair && pair.japaneseSentence));

    const simple = features.slice(bucket.simpleStart, bucket.simpleEnd);
    const medium = features.slice(bucket.mediumStart, bucket.mediumEnd);
    const complex = features.slice(bucket.complexStart, bucket.complexEnd);

    const simpleChars = simple.map((item) => item.charCount);
    const mediumChars = medium.map((item) => item.charCount);
    const complexChars = complex.map((item) => item.charCount);

    const simpleAvg = average(simpleChars);
    const mediumAvg = average(mediumChars);
    const complexAvg = average(complexChars);

    const simpleAdvanced = simple.reduce((sum, item) => sum + item.advancedMarkerCount, 0);
    const complexAdvanced = complex.reduce((sum, item) => sum + item.advancedMarkerCount, 0);
    const complexWithMarker = complex.filter((item) => item.advancedMarkerCount > 0).length;

    if (simpleAdvanced > 0) {
      return { valid: false, reason: "simple_bucket_has_advanced_markers" };
    }

    if (medium.length > 0 && (mediumAvg - simpleAvg) < 2) {
      return { valid: false, reason: "medium_bucket_not_above_simple" };
    }

    if ((complexAvg - mediumAvg) < 2 || (complexAvg - simpleAvg) < 5) {
      return { valid: false, reason: "complex_bucket_not_sufficiently_harder" };
    }

    if (complexAdvanced < 1 || complexWithMarker < 1) {
      return { valid: false, reason: "complex_bucket_missing_subordinate_structure" };
    }

    return { valid: true };
  }

  function sortPairsForProgression(pairs) {
    return (Array.isArray(pairs) ? pairs : []).slice().sort((left, right) => {
      const leftScore = sentenceComplexityScore(left && left.japaneseSentence);
      const rightScore = sentenceComplexityScore(right && right.japaneseSentence);
      if (leftScore !== rightScore) {
        return leftScore - rightScore;
      }

      const leftLen = String(left && left.japaneseSentence || "").replace(/\s+/g, "").length;
      const rightLen = String(right && right.japaneseSentence || "").replace(/\s+/g, "").length;
      if (leftLen !== rightLen) {
        return leftLen - rightLen;
      }
      const leftMeaningLen = String(left && left.englishMeaning || "").length;
      const rightMeaningLen = String(right && right.englishMeaning || "").length;
      if (leftMeaningLen !== rightMeaningLen) {
        return leftMeaningLen - rightMeaningLen;
      }
      return String(left && left.japaneseSentence || "").localeCompare(String(right && right.japaneseSentence || ""), "ja");
    });
  }

  function normalizeInput(input) {
    const source = input && typeof input === "object" ? input : {};
    const grammarTarget = String(source.grammarTarget || "").trim();
    const learnerLevel = String(source.learnerLevel || "").trim();
    if (!grammarTarget) {
      const error = new Error("grammarTarget is required for progressive grammar drill pass1");
      error.code = "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INPUT_INVALID";
      throw error;
    }
    if (!learnerLevel) {
      const error = new Error("learnerLevel is required for progressive grammar drill pass1");
      error.code = "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INPUT_INVALID";
      throw error;
    }

    const targetDurationSec = Number(source.targetDurationSec);
    const duration = Number.isFinite(targetDurationSec) && targetDurationSec > 0 ? Math.round(targetDurationSec) : 300;

    return {
      topic: String(source.topic || "").trim(),
      grammarTarget,
      learnerLevel,
      targetDurationSec: duration,
      topicPreferences: Array.isArray(source.topicPreferences) ? source.topicPreferences : []
    };
  }

  function validateOutput(rawOutput, expectedPairCount, grammarTarget) {
    if (!rawOutput) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_EMPTY_OUTPUT" };
    }

    let parsed;
    try {
      parsed = JSON.parse(stripMarkdownFence(rawOutput));
    } catch (_error) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_JSON" };
    }

    const explicitExpectedPairCount = parsed && typeof parsed === "object" && Number.isFinite(Number(parsed.targetPairCount))
      ? Math.round(Number(parsed.targetPairCount))
      : null;

    if (!Array.isArray(parsed.sentencePairs) || parsed.sentencePairs.length < 4 || parsed.sentencePairs.length > 24) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR_COUNT" };
    }

    const effectiveExpectedPairCount = Number.isFinite(Number(expectedPairCount))
      ? Math.round(Number(expectedPairCount))
      : explicitExpectedPairCount;

    if (effectiveExpectedPairCount !== null && parsed.sentencePairs.length !== effectiveExpectedPairCount) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR_COUNT" };
    }

    const pairs = [];
    const seenPairKeys = new Set();
    const seenJapanese = new Set();
    for (let index = 0; index < parsed.sentencePairs.length; index += 1) {
      const pair = parsed.sentencePairs[index] && typeof parsed.sentencePairs[index] === "object"
        ? parsed.sentencePairs[index]
        : null;
      if (!pair) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR" };
      }
      const englishMeaning = String(pair.englishMeaning || "").trim();
      const japaneseSentence = String(pair.japaneseSentence || "").trim();
      if (!englishMeaning || !japaneseSentence) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR" };
      }
      if (detectJapaneseMetaLanguage(japaneseSentence)) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_META_TALK" };
      }
      if (!usesGrammarTarget(japaneseSentence, grammarTarget)) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_MISSING_GRAMMAR_TARGET" };
      }

      const pairKey = `${englishMeaning}::${japaneseSentence}`;
      if (seenPairKeys.has(pairKey) || seenJapanese.has(japaneseSentence)) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_DUPLICATE_PAIR" };
      }
      seenPairKeys.add(pairKey);
      seenJapanese.add(japaneseSentence);

      const estimated = Number(pair.estimatedJapaneseSpeechDurationMs);
      pairs.push({
        englishMeaning,
        japaneseSentence,
        estimatedJapaneseSpeechDurationMs: Number.isFinite(estimated) && estimated > 0 ? Math.round(estimated) : null
      });
    }

    // If provider order is weak, recover by sorting pairs for complexity progression.
    let normalizedPairs = pairs;
    const warnings = Array.isArray(parsed.warnings) ? parsed.warnings.map((w) => String(w || "")).filter(Boolean) : [];
    if (pairs.length >= 3) {
      const threshold = Math.floor((pairs.length - 1) * 0.6);
      const nonDecreasingLengths = countNonDecreasingLengths(pairs);
      const strongProgression = hasStrongProgression(pairs);
      if (nonDecreasingLengths < threshold || !strongProgression) {
        normalizedPairs = sortPairsForProgression(pairs);
        if (!warnings.includes("PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION_REPAIRED")) {
          warnings.push("PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION_REPAIRED");
        }

        if (!hasStrongProgression(normalizedPairs) && isSeverelyFlatProgression(normalizedPairs, grammarTarget)) {
          return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION" };
        }
      }

      const stageCheck = validateStageBuckets(normalizedPairs, grammarTarget);
      if (!stageCheck.valid) {
        const reSorted = sortPairsForProgression(normalizedPairs);
        const repairedStageCheck = validateStageBuckets(reSorted, grammarTarget);
        if (repairedStageCheck.valid) {
          normalizedPairs = reSorted;
          if (!warnings.includes("PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION_REPAIRED")) {
            warnings.push("PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION_REPAIRED");
          }
        } else {
          return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION" };
        }
      }
    }

    return {
      valid: true,
      parsed: {
        sentencePairs: normalizedPairs,
        diagnostics: Array.isArray(parsed.diagnostics) ? parsed.diagnostics.map((d) => String(d || "")).filter(Boolean) : [],
        warnings
      }
    };
  }

  function pickPrimaryGrammarNeedle(grammarTarget) {
    const needles = extractGrammarNeedles(grammarTarget);
    return needles.length > 0 ? needles[0] : "";
  }

  function pickUniqueMockSentence(pool, index) {
    if (index < pool.length) {
      return pool[index];
    }
    const base = pool[index % pool.length];
    const cycle = Math.floor(index / pool.length) + 1;
    return base.replace(/。$/, `（${cycle}）。`);
  }

  // Builds deterministic, validator-clean sentence pairs for mock generation.
  // The pairs avoid Japanese meta-language, embed the grammar target, and follow
  // the simple -> medium -> complex progression that validateOutput enforces.
  function buildMockSentencePairs(expectedPairCount, grammarTarget) {
    if (grammarTargetUsesTari(grammarTarget)) {
      return buildMockTariPairs(expectedPairCount);
    }
    return buildMockNeedlePairs(expectedPairCount, grammarTarget);
  }

  function buildMockTariPairs(expectedPairCount) {
    const simplePool = [
      "朝は走ったり、歌ったりします。",
      "昼は休んだり、話したりします。",
      "夜は読んだり、書いたりします。",
      "家で歌ったり、踊ったりします。",
      "公園で歩いたり、座ったりします。",
      "週末に寝たり、休んだりします。",
      "朝に作ったり、食べたりします。"
    ];
    const mediumPool = [
      "週末は買い物をしたり、店で昼ごはんを食べたりします。",
      "休みの日は部屋を片づけたり、服を洗ったりします。",
      "午前中は公園で散歩をしたり、写真をとったりします。",
      "夕方は台所で料理をしたり、音楽を聞いたりします。",
      "今日は友だちに手紙を書いたり、荷物を送ったりします。",
      "明日は朝早く起きたり、軽い運動をしたりします。",
      "連休は電車で旅行に行ったり、海で泳いだりします。"
    ];
    const complexPool = [
      "時間があるときは、料理をしたり、写真をとったり、友だちを家に呼んだりします。",
      "疲れたときは、温かいお茶を飲んだり、好きな音楽を聞いたり、少し体を休めたりします。",
      "天気がいいときは、近くの公園を歩いたり、ベンチで本を読んだり、空をながめたりします。",
      "週末に余裕があるときは、家を掃除したり、料理を作ったり、買い物に行ったりします。",
      "学校が終わったあとで、友だちと話したり、宿題をしたり、夕ごはんを作ったりします。",
      "雨が降っているときは、家で映画を見たり、ゆっくり料理をしたり、早めに休んだりします。",
      "朝早く起きたときは、軽く散歩したり、コーヒーを飲んだり、今日の計画を立てたりします。"
    ];

    const profile = resolveStageBucketProfile(expectedPairCount) || {
      simpleStart: 0,
      simpleEnd: expectedPairCount,
      mediumStart: expectedPairCount,
      mediumEnd: expectedPairCount,
      complexStart: expectedPairCount,
      complexEnd: expectedPairCount
    };
    const simpleCount = profile.simpleEnd - profile.simpleStart;
    const mediumCount = profile.mediumEnd - profile.mediumStart;
    const complexCount = profile.complexEnd - profile.complexStart;

    const pairs = [];
    const pushTier = (pool, count, estimatedMs) => {
      for (let index = 0; index < count; index += 1) {
        pairs.push({
          englishMeaning: `Daily routine sentence ${pairs.length + 1} using the target grammar.`,
          japaneseSentence: pickUniqueMockSentence(pool, index),
          estimatedJapaneseSpeechDurationMs: estimatedMs
        });
      }
    };
    pushTier(simplePool, simpleCount, 2400);
    pushTier(mediumPool, mediumCount, 3000);
    pushTier(complexPool, complexCount, 3800);
    return pairs;
  }

  function buildMockNeedlePairs(expectedPairCount, grammarTarget) {
    const needle = pickPrimaryGrammarNeedle(grammarTarget);
    const activities = [
      "散歩し",
      "料理し",
      "運動し",
      "買い物し",
      "掃除し",
      "電話し",
      "音楽を聞い",
      "写真をとっ",
      "手紙を書い",
      "公園を歩い"
    ];

    const pairs = [];
    for (let index = 0; index < expectedPairCount; index += 1) {
      const activity = activities[index % activities.length];
      const tail = needle ? `${needle}と思います。` : "楽しく過ごします。";
      pairs.push({
        englishMeaning: `Target-grammar practice sentence ${index + 1}.`,
        japaneseSentence: `${index + 1}日目は${activity}て、${tail}`,
        estimatedJapaneseSpeechDurationMs: 2600 + (index * 20)
      });
    }
    return pairs;
  }

  async function generatePass1(input) {
    const normalized = normalizeInput(input);
    const expectedPairCount = resolveExpectedPairCount(normalized.targetDurationSec);
    const prompt = buildProgressiveGrammarDrillPass1Prompt(normalized);

    let rawOutput;
    if (mode === "mock" || !adapter) {
      rawOutput = JSON.stringify({
        sentencePairs: buildMockSentencePairs(expectedPairCount, normalized.grammarTarget),
        diagnostics: ["mock_progressive_pairs"],
        warnings: []
      });
    } else {
      try {
        const providerResult = await adapter.generatePass1({
          prompt,
          input: normalized
        });
        rawOutput = providerResult && providerResult.rawOutput ? String(providerResult.rawOutput) : null;
      } catch (error) {
        return {
          ok: false,
          errorCode: error.code || ERROR_CODES.PROVIDER_ERROR,
          diagnostics: [String(error.message || "Provider error")]
        };
      }
    }

    const validation = validateOutput(rawOutput, expectedPairCount, normalized.grammarTarget);
    if (!validation.valid) {
      return {
        ok: false,
        errorCode: validation.errorCode,
        diagnostics: [validation.errorCode]
      };
    }

    return {
      ok: true,
      pass1Result: {
        ...normalized,
        ...validation.parsed
      }
    };
  }

  return {
    normalizeInput,
    validateOutput,
    generatePass1
  };
}

module.exports = {
  createProgressiveGrammarDrillPass1Generator
};
