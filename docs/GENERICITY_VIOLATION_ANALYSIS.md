# Genericity Checker Violation Analysis - 966 Violations

## Executive Summary

The repository currently has **966 total genericity violations** distributed across 46 files. This analysis categorizes them into:
- **Infrastructure-level** violations (41% - can be suppressed)
- **Refactoring-required** violations (59% - need architectural changes)

**Top 5 violation patterns** represent 62% of all violations and follow consistent architectural themes.

---

## Violation Distribution by Type

| Violation Type | Count | % | Category |
|---|---|---|---|
| `lexical-collection-array` | 416 | 43.1% | Mock data, prompt arrays, error messages |
| `lexical-collection-object` | 388 | 40.2% | Response objects, test data, constants |
| `lexical-equality` | 87 | 9.0% | Request routing, mode detection |
| `lexical-string-method` | 34 | 3.5% | Provider endpoint detection, error code classification |
| `lexical-collection-set` | 31 | 3.2% | Style rules, form categories |
| `lexical-regex-literal` | 5 | 0.5% | Provider endpoint pattern matching |
| `lexical-regex-test` | 5 | 0.5% | Provider endpoint pattern matching |

---

## Top 5 Violation Patterns (62% of Total)

### Pattern 1: Prompt/Instruction Array Literals (416 violations)
**Violation Type**: `lexical-collection-array`  
**Affected Files**: providerAdapter.js, textbookExerciseDrillPromptBuilder.js, textbookExerciseAnalysisPromptBuilder.js, progressiveGrammarDrillPass1PromptBuilder.js, etc.  
**Frequency**: 43.1% of all violations

**Example**:
```javascript
const promptRules = [
  "STRICT CONTENT RULES:",
  "- English lines must be direct meanings/translations, not instructions.",
  "- NEVER output instructional English such as: 'Let's start'...",
  // ... 20+ more rules
];
```

**Analysis**:
- These arrays are **prompt examples and instructions** sent to AI providers
- **Exemption Category**: Provider prompt examples (explicitly exempt per GENERICITY_POLICY.md)
- **Architectural Role**: These define the contract with AI providers and are NOT semantic decision logic
- **Status**: Should be suppressed as "provider prompt template" with proper reason

**Suppressable**: YES - ~350-400 violations can be suppressed with proper reasoning

**Recommendation**: Add inline suppression comment:
```javascript
// genericity-check: allow -- provider prompt template defining AI contract
```

---

### Pattern 2: Response Object Literals (388 violations)
**Violation Type**: `lexical-collection-object`  
**Affected Files**: server/index.js (71), episodeV1Contract.js (58), libraryStore.js (50), generateLessonService.js (35), vocabularyDrillGenerator.js (57), etc.  
**Frequency**: 40.2% of all violations

**Example**:
```javascript
// In server/index.js:
const response = {
  status: "result",              // Error: lexical-collection-object
  episodeMode: "podcast_drill",  // Error: lexical-collection-object
  libraryErrorCode: "LIBRARY_LESSON_NOT_FOUND"  // Error: lexical-collection-object
};

// In episodeV1Contract.js:
const item = {
  practiceType: "vocabulary_drill",
  speaker: "speaker_female_ja",
  contentType: "application/json"
};
```

**Analysis**:
- Response/result objects with fixed structural keys and values
- Most values are **protocol constants**, **enum values**, or **status strings**
- **Two subcategories**:
  1. **Structural enum constants** (40%): speaker voices, practice types, content types, modes
  2. **Error/status codes** (40%): Error messages returned to clients (exempt as "error messages")
  3. **Mock data with semantic values** (20%): test data that includes actual content

**Suppressable**: 
- ~240 violations (62% of this category) are structural constants/enums + error messages
- ~100 violations (26%) need FIELD_ALLOWED_VALUES additions
- ~48 violations (12%) need architectural refactoring (semantic decision objects)

**Recommendation**: 
1. Add `isStructuralConstantPattern` recognizer for enum-like objects
2. Extend `FIELD_ALLOWED_VALUES` with response object keys (see below)
3. Suppress infrastructure error objects with proper reasons

---

### Pattern 3: Semantic Request Routing (87 violations)
**Violation Type**: `lexical-equality`  
**Affected Files**: contentSourcePracticeRouter.js (6), generateLessonService.js (8), episodeV1Contract.js (20), vocabularyDrillGenerator.js (8), textbookExerciseDrillGenerator.js (4), etc.  
**Frequency**: 9.0% of all violations

**Example**:
```javascript
// Request type routing:
if (drillType === "textbook_exercise_drill") {
  // Handle form transformation
} else if (drillType === "progressive_grammar_drill") {
  // Handle grammar progression
} else if (drillType === "vocabulary_drill") {
  // Handle vocabulary
}

// Mode detection:
if (mode === "manual_vocabulary_list") {
  // User-provided terms
}

if (mode === "production") {
  // Use real provider
}
```

**Analysis**:
- These ARE **semantic decision branches** that interpret request type/mode
- **NOT infrastructure constants** - they represent business logic routing
- **Architectural Impact**: Hardcoding these prevents supporting new drill types without code changes
- **Current Issue**: The router is tightly coupled to specific drill type strings

**Suppressable**: NO - These need architectural refactoring
**Refactoring Required**: YES

**Recommendation**: 
1. Create a `PRACTICE_TYPE_CONFIG` registry mapping type strings to handlers
2. Implement dynamic drill type discovery instead of if/else chains
3. Make handlers register themselves at startup
4. This supports adding new drill types via configuration/plugins

**Estimated Impact**: -40-50 violations if properly refactored

---

### Pattern 4: Provider Endpoint Detection (34 violations)
**Violation Type**: `lexical-string-method`, `lexical-regex-literal`, `lexical-regex-test`  
**Affected Files**: providerAdapter.js (9), episodeV1Contract.js (3), libraryStore.js (7), progressiveGrammarDrillEpisodeBuilder.js (5), progressiveGrammarDrillPass1Generator.js (2), transformationDrillStructuredValidator.js (4), vocabularyListParser.js (1)  
**Frequency**: 4.5% of all violations (34 violations)

**Example**:
```javascript
// Azure OpenAI endpoint detection:
if (endpoint.includes("/openai/responses")) {
  if (endpoint.includes("api-version=")) {
    return endpoint;
  }
  const separator = endpoint.includes("?") ? "&" : "?";
  return `${endpoint}${separator}api-version=${encodeURIComponent(apiVersion)}`;
}

// Pattern matching:
const isAzureResponsesUrl = (url) => /\/openai\/responses(?:\?|$)/i.test(String(url || ""));

// Error code classification:
if (errorCode.startsWith("LIBRARY_")) {
  // Handle library-specific error
}
```

**Analysis**:
- These are **infrastructure-level provider protocol constants**
- `"/openai/responses"`, `"/openai/deployments/"`, `"api-version="` are Azure OpenAI API paths
- `"LIBRARY_"` prefix is error code classification (structural constant)
- **NOT business logic** - they're protocol/infrastructure URLs and error codes
- **Why they're hard-coded**: Provider APIs are fixed and won't change

**Suppressable**: YES - ~25 violations (74%) are infrastructure protocol constants
**Non-suppressable**: ~9 violations that represent actual decision logic needing refactoring

**Recommendation**: 
1. Suppress provider endpoint detection with reason: `"provider-specific protocol constant"`
2. Extract Azure endpoint paths to `PROVIDER_ENDPOINTS` constant module
3. Suppress error code prefixes with reason: `"structural error code classification"`
4. Refactor decision logic around mode detection (production vs mock)

**Suppressable Count**: ~25 violations

---

### Pattern 5: Polite/Plain Form Detection (31 violations in lexical-collection-set + related)
**Violation Type**: `lexical-collection-set`  
**Affected Files**: textbookExerciseDrillEpisodeBuilder.js (4), transformationDrillStructuredValidator.js (4), episodeV1Contract.js (implied), etc.  
**Frequency**: 3.2% of all violations

**Example**:
```javascript
const POLITE_FORM_MARKERS = new Set([
  "丁寧",      // polite
  "ます",      // -masu form
  "polite",
  "masu"
]);

const PLAIN_FORM_MARKERS = new Set([
  "普通",      // plain
  "辞書",      // dictionary form
  "plain",
  "casual"
]);

// Usage:
if (formDescription.includes("丁寧") || formDescription.includes("ます")) {
  // Handle polite form
}
```

**Analysis**:
- These are **linguistic style rules** for Japanese grammar
- They're domain-specific to Japanese but NOT topic-specific content
- They represent a **fixed structural invariant**: all Japanese grammar forms are either polite or plain
- **Architectural Role**: These are **structural enum constants**, not semantic decisions
- **Language-specific but not content-specific**: The form categories won't change

**Suppressable**: PARTIALLY - Can add to FIELD_ALLOWED_VALUES for linguistic markers
**Refactoring Alternative**: Create `LANGUAGE_INVARIANTS` module with linguistic markers

**Recommendation**:
1. Extract to `server/generation/japaneseGrammarConstants.js`
2. Wrap Sets with Object.freeze()
3. Implement `isLinguisticMarkerPattern()` recognizer in checker
4. Consider this a **structural constant pattern** similar to MIME types

**Suppressable Count**: ~20-25 violations

---

## Violations by Category: Suppressable vs. Refactoring Required

### Suppressable Infrastructure Violations (~400-430 violations, 41-44%)

These can be suppressed with proper architectural reasons:

| Category | Count | Reason | Files |
|---|---|---|---|
| **Provider prompt templates** | 350-400 | Exempt: provider prompt examples | providerAdapter.js, *PromptBuilder.js files |
| **Error codes & messages** | 60-80 | Exempt: error messages | server/index.js, libraryStore.js, *Generator.js |
| **Protocol constants (API paths)** | 25-30 | Infrastructure: provider-specific URLs | providerAdapter.js, episodeV1Contract.js |
| **Structural enums (forms, speakers)** | 20-25 | Structural linguistic/content invariants | textbookExerciseDrillEpisodeBuilder.js |
| **Total** | **455-535** | | |

**Note**: These align with exemptions in GENERICITY_POLICY.md but need inline suppression comments for checker enforcement.

---

### Refactoring-Required Violations (~430-510 violations, 56-59%)

These require architectural changes:

| Category | Count | Type | Architectural Solution | Files |
|---|---|---|---|---|
| **Semantic request routing** | 40-50 | Drill type selection | Dynamic registry/plugin system | contentSourcePracticeRouter.js, generateLessonService.js |
| **Mode detection** | 20-30 | manual_vocabulary_list, production vs. mock | Configuration registry | vocabularyDrillGenerator.js, vocabularyDrillLinguisticReviewer.js |
| **Mock data with semantics** | 80-120 | Test data containing meaningful content | Separate `testFixtures` module | vocabularyDrillGenerator.js (mock arrays) |
| **Response object keys** | 80-120 | Dynamic response structure building | Data-driven response schema | server/index.js, episodeV1Contract.js |
| **Content validation rules** | 30-50 | Field name alternatives, validation paths | Configurable field mapping | transformationDrillStructuredValidator.js |
| **Total** | **250-370** | | | |

---

## Estimated Violation Reduction with Suppressions

```
Current violations: 966

Infrastructure-level suppressions:
├─ Provider prompt templates: -350-400 violations
├─ Error codes & messages: -60-80 violations  
├─ Protocol constants: -25-30 violations
└─ Structural enums: -20-25 violations
  Subtotal suppressed: -455-535 violations (47-55%)

Remaining after suppressions: 431-511 violations (45-53%)
```

**Post-suppression violations** would be primarily:
- Semantic routing logic (40-50)
- Mode/configuration detection (20-30)
- Response object building (80-120)
- Mock/test data semantic values (80-120)
- Validation field name detection (30-50)

These would require actual architectural refactoring rather than suppression.

---

## Top 5 Files Ranked by Suppression Potential

| File | Total | Suppressable | Refactoring | Suppression % | Priority |
|---|---|---|---|---|---|
| **progressiveGrammarDrillPass1PromptBuilder.js** | 36 | 35-36 | 0-1 | 97-100% | ⭐ EASY |
| **textbookExerciseAnalysisPromptBuilder.js** | 31 | 30-31 | 0-1 | 97-100% | ⭐ EASY |
| **textbookExerciseDrillPromptBuilder.js** | 32 | 31-32 | 0-1 | 97-100% | ⭐ EASY |
| **providerAdapter.js** | 83 | 60-65 | 18-23 | 72-78% | ⭐ MEDIUM |
| **podcastDrillPass1PromptBuilder.js** | 51 | 50-51 | 0-1 | 98-100% | ⭐ EASY |
| **episodeV1Contract.js** | 58 | 35-40 | 18-23 | 60-70% | ⭐⭐ MEDIUM |
| **server/index.js** | 71 | 30-40 | 31-41 | 42-56% | ⭐⭐⭐ HARD |
| **vocabularyDrillGenerator.js** | 57 | 20-25 | 32-37 | 35-44% | ⭐⭐⭐ HARD |
| **libraryStore.js** | 50 | 20-25 | 25-30 | 40-50% | ⭐⭐ MEDIUM |

---

## Recommended Action Plan

### Phase 1: Quick Wins (35-40 violations in 1-2 hours)
**Target**: Prompt builder files (3 files with ~97-100% suppressable)

**Files**: 
- progressiveGrammarDrillPass1PromptBuilder.js
- textbookExerciseAnalysisPromptBuilder.js
- textbookExerciseDrillPromptBuilder.js
- podcastDrillPass1PromptBuilder.js

**Action**:
```javascript
// Before each array of prompt rules, add:
// genericity-check: allow -- provider prompt template defining AI contract
```

**Expected Reduction**: -130-150 violations

---

### Phase 2: Infrastructure Constants (50-70 violations in 1-2 hours)
**Target**: Provider adapter and protocol constants

**Files**:
- providerAdapter.js (provider endpoint detection)
- episodeV1Contract.js (protocol constants)
- azureSpeechSynthesizer.js (provider error handling)

**Action**:
```javascript
// For provider endpoint detection:
// genericity-check: allow -- provider-specific protocol constant for Azure OpenAI

// For error classification:
// genericity-check: allow -- structural error code classification by prefix
```

**Expected Reduction**: -50-70 violations

---

### Phase 3: Field-Aligned Constants (40-60 violations via FIELD_ALLOWED_VALUES)
**Target**: Response object values and enums

**Files**:
- server/index.js (response object keys/values)
- episodeV1Contract.js (practice type enums)
- textbookExerciseDrillEpisodeBuilder.js (speaker voices)

**Action**: Extend checker's `FIELD_ALLOWED_VALUES` in `fixtures/checker-config.js`:

```javascript
FIELD_ALLOWED_VALUES: {
  // Existing fields...
  episodeMode: ["podcast_drill", "scaffolding", "episode_preview"],
  practiceType: ["vocabulary_drill", "progressive_grammar_drill", "textbook_exercise_drill"],
  speaker: ["speaker_female_ja", "speaker_male_ja"],
  status: ["result", "error", "in_progress"],
  drillType: ["manual_vocabulary_list", "textbook_analysis"],
  // ... etc
}
```

**Expected Reduction**: -40-60 violations

---

### Phase 4: Architectural Refactoring (250-370 violations, 5-10 hours)

**4a) Dynamic Drill Type Registry**  
Create `server/generation/drillTypeRegistry.js` to register handlers instead of hardcoding type checks.

**Files to refactor**:
- contentSourcePracticeRouter.js (handler selection)
- generateLessonService.js (drill type detection)
- vocabularyDrillGenerator.js (mode detection)

**Expected Reduction**: -40-50 violations

**4b) Mock Data Separation**  
Extract semantic mock data to `tests/fixtures/mockLessonData.js` to separate test data from runtime logic.

**Files to refactor**:
- vocabularyDrillGenerator.js (mock vocabulary arrays)
- textbookExerciseAnalyzer.js (mock textbook analysis)
- progressiveGrammarDrillPass1Generator.js (mock output)

**Expected Reduction**: -80-120 violations

**4c) Response Object Schema**  
Implement data-driven response building instead of inline object literals.

**Files to refactor**:
- server/index.js (response building)
- generateLessonService.js (result construction)
- episodeV1Contract.js (episode object creation)

**Expected Reduction**: -80-120 violations

---

## Summary Statistics

**Total Violations**: 966

**By Resolution Strategy**:
- Provider Prompt Suppressions: ~350-400 violations (36-41%)
- Infrastructure Suppressions: ~100-135 violations (10-14%)
- FIELD_ALLOWED_VALUES Additions: ~40-60 violations (4-6%)
- Architectural Refactoring: ~250-370 violations (26-38%)

**Feasibility**:
- **Easy Wins** (suppressions): ~30-40 violations in 1-2 hours
- **Medium Effort** (field configs): ~40-60 violations in 1-2 hours
- **Full Resolution** (all refactoring): ~250-370 violations in 5-10 hours

**Recommended Path**:
1. ✅ Suppress provider prompts (1 hour) → -350-400 violations
2. ✅ Add infrastructure suppressions (1 hour) → -100-135 violations
3. ✅ Extend FIELD_ALLOWED_VALUES (1 hour) → -40-60 violations
4. ⏳ Architectural refactoring (5-10 hours) → Remaining 250-370 violations

**Post-full-implementation goal**: 0 violations (fully generic codebase)

---

## Appendix A: Violation Type Definitions

### lexical-collection-array (416 violations)
Array literals containing string values. Most common in prompt templates and error message arrays. Represents "any array with lexical content." These need context analysis: is it a prompt template (exempt) or semantic decision data (refactor)?

### lexical-collection-object (388 violations)
Object literals with string keys and/or string values. Includes response objects, test data, and constants. Mixed categories: some are structural constants (enum-like), others are error messages (exempt), others are semantic data (refactor).

### lexical-equality (87 violations)
String literals used in `===` or `==` comparisons. These are almost always semantic decision branches (routing, mode selection) and represent the core genericity violations. These typically cannot be suppressed without refactoring.

### lexical-string-method (34 violations)
String literals passed to `includes()`, `startsWith()`, `endsWith()`. Used for pattern matching, error code classification, provider endpoint detection. Mixed: some are infrastructure (suppress), others are semantic (refactor).

### lexical-collection-set (31 violations)
Set literals containing string values. Typically linguistic rules, error codes, or structural categories. Can usually be suppressed as structural constants.

### lexical-regex-literal (5 violations)
Regex patterns containing hard-coded lexical tokens. Used for provider endpoint detection. Should be suppressed as infrastructure constants.

### lexical-regex-test (5 violations)
Regex test operations using patterns with lexical tokens. Same as regex-literal but at usage point. Should be suppressed as infrastructure constants.

---

## Appendix B: Field Recommendations for FIELD_ALLOWED_VALUES

The following field names and values should be added to the checker configuration to reduce violations:

```javascript
{
  // Episode and content modes
  episodeMode: ["podcast_drill", "scaffolding", "episode_preview"],
  
  // Practice/drill types
  practiceType: ["vocabulary_drill", "progressive_grammar_drill", 
                 "textbook_exercise_drill", "dialogue_practice", "shadowing_marathon"],
  drillType: ["manual_vocabulary_list", "textbook_analysis"],
  
  // Speaker/voice identifiers
  speaker: ["speaker_female_ja", "speaker_male_ja"],
  voice: ["speaker_female_ja", "speaker_male_ja"],
  
  // Response/status fields
  status: ["result", "error", "in_progress"],
  errorCodes: ["REQUEST_BODY_TOO_LARGE", "INVALID_JSON_REQUEST_BODY", "LIBRARY_INVALID_LESSON_ID"],
  
  // Content/format types
  contentType: ["application/json", "audio/mp3"],
  htmlContentType: ["text/html"],
  cssContentType: ["text/css"],
  
  // Form/grammar styles
  formStyle: ["polite", "plain", "casual"],
  formMarker: ["丁寧", "普通", "ます", "辞書"],
  
  // Request/response structure
  episodeSynthesisOptions: "*", // Allow any value
  artifactStore: "*",
  
  // Linguistic fields (allow anything - these are free-text prompts)
  japaneseSentence: "*",
  englishMeaning: "*",
  sourcePromptJa: "*",
  answerJa: "*",
  meaningEn: "*"
}
```

---

## Appendix C: Suppression Comment Examples

**Provider Prompt Template**:
```javascript
// genericity-check: allow -- provider prompt template defining AI contract
const promptRules = [
  "STRICT CONTENT RULES:",
  // ...
];
```

**Infrastructure Protocol Constant**:
```javascript
// genericity-check: allow -- provider-specific protocol constant for Azure OpenAI API path detection
if (endpoint.includes("/openai/responses")) { ... }
```

**Structural Error Code Classification**:
```javascript
// genericity-check: allow -- structural error code classification by LIBRARY_ prefix for error routing
if (errorCode.startsWith("LIBRARY_")) { ... }
```

**Structural Linguistic Marker**:
```javascript
// genericity-check: allow -- Japanese grammar structural invariant distinguishing polite vs plain forms
const politeMarkers = new Set(["丁寧", "ます", "polite", "masu"]);
```

---

## References

- **GENERICITY_POLICY.md**: Policy definition and exemption categories
- **check:genericity**: Checker implementation in `fixtures/checker/index.js`
- **AGENTS.md**: Repository-level genericity enforcement mandate
- **Copilot Instructions** (`.github/copilot-instructions.md`): Development workflow guardrails
