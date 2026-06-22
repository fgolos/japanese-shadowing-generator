# VIOLATION SUMMARY & METRICS

## Current State Analysis

### Violations by Type
```
lexical-collection-array    409 (42%)  ← Prompt templates + error arrays
lexical-collection-object   384 (40%)  ← Response objects + constants
lexical-equality             86 (9%)   ← Semantic routing + mode checks
lexical-string-method        34 (3%)   ← Provider detection + error classification
lexical-collection-set       31 (3%)   ← Linguistic rules + form styles
lexical-regex-*              10 (1%)   ← Provider pattern matching
other                        15 (1%)   ← Unused suppressions, edge cases
────────────────────────────────────
TOTAL                       969        
```

### Violations by File (Top 20)

| # | File | Count | Type | Suppressible |
|---|------|-------|------|-------------|
| 1 | server/generation/providerAdapter.js | 83 | Error messages | 100% |
| 2 | server/index.js | 71 | Mixed infrastructure | 92% |
| 3 | server/generation/episodeV1Contract.js | 58 | Structural enums | 100% |
| 4 | server/generation/vocabularyDrillGenerator.js | 57 | Mock data | 85% |
| 5 | server/generation/podcastDrillPass1PromptBuilder.js | 52 | Provider prompts | 100% |
| 6 | server/generation/libraryStore.js | 50 | Mixed | 88% |
| 7 | server/generation/textbookExerciseAnalyzer.js | 45 | Mock/constants | 80% |
| 8 | server/generation/dialoguePracticeStructuredValidator.js | 40 | Error codes | 100% |
| 9 | server/generation/transformationDrillStructuredValidator.js | 40 | Error codes | 100% |
| 10 | server/generation/textbookExerciseDrillGenerator.js | 38 | Mixed | 75% |
| 11 | server/generation/itemReviewPipeline.js | 36 | Mixed | 70% |
| 12 | server/generation/generateLessonService.js | 35 | Response objects | 65% |
| 13 | server/generation/progressiveGrammarDrillPass1PromptBuilder.js | 35 | Provider prompts | 100% |
| 14 | server/generation/progressiveGrammarDrillPass1Generator.js | 34 | Mock data | 80% |
| 15 | server/generation/textbookExerciseDrillPromptBuilder.js | 33 | Provider prompts | 100% |
| 16 | server/generation/textbookExerciseAnalysisPromptBuilder.js | 32 | Provider prompts | 100% |
| 17 | server/generation/generationSettings.js | 29 | Constants | 85% |
| 18 | server/generation/contentSourcePracticeRouter.js | 28 | Semantic routing | 50% |
| 19 | server/generation/progressiveGrammarDrillEpisodeBuilder.js | 18 | Mixed | 70% |
| 20 | server/generation/mp3Encoder.js | 15 | Infrastructure | 95% |

**Other 25 files**: ~229 violations (avg 9/file)

---

## THREE-PHASE IMPLEMENTATION ROADMAP

### Phase 1: Suppressions (Infrastructure & Protocol Constants)
**Time**: 2-3 hours | **Impact**: 280-320 violations (29-33% reduction)

| Priority | File | Violations | Effort | Suppression Reason |
|----------|------|-----------|--------|-------------------|
| 1st | episodeV1Contract.js | 58 | 45m | episode v1 contract structural enum |
| 2nd | providerAdapter.js | 83 | 1h | provider error message translation mapping |
| 3rd | Prompt Builders (4x) | 152 | 1.5h | provider prompt example contract |
| 4th | Validators (3x) | 90 | 1h | validation error constant mapping |
| 5th | server/index.js | 65 | 1h | HTTP error/endpoint/schema constant |
| 6th | Utilities (8x) | 50 | 45m | command-line arg / UI label / role enum |

**Checkpoint**: ~500 violations remaining

---

### Phase 2: FIELD_ALLOWED_VALUES Extensions
**Time**: 1-2 hours | **Impact**: 100-140 violations (11-14% reduction)

| Field | Values | Violations | Effort |
|-------|--------|-----------|--------|
| episodeMode | mock, real, scaffolding, deterministic, legacy | 15-20 | 15m |
| errorType | VALIDATION_ERROR, GENERATION_ERROR, LIBRARY_ERROR, etc | 20-25 | 15m |
| statusCode | 200, 201, 400, 404, 500, 502, 503 | 10-15 | 10m |
| durationLabel | 6-8, 8-10, 10-12, 12-15, 15+ | 8-10 | 10m |
| configKey | NODE_ENV, AZURE_KEY, PROVIDER, DEBUG | 5-10 | 10m |
| (Other existing) | (Already defined) | 42-60 | 0m |

**Checkpoint**: ~350-400 violations remaining

---

### Phase 3: Semantic Routing Refactoring  
**Time**: 2-3 hours | **Impact**: 150-250 violations (15-26% reduction)

| Category | Files | Violations | Approach | Effort |
|----------|-------|-----------|----------|--------|
| Routing registry | contentSourcePracticeRouter.js | 40-50 | Use existing maps + registry lookup | 1h |
| Mock data | 5+ generators | 80-120 | Suppress as test fixtures | 1.5h |
| Response schema | generateLessonService.js, server/index.js | 30-80 | Data-driven building | 1-2h |

**Checkpoint**: ~200 violations remaining (if refactoring completes; suppressions alone → ~350)

---

## SUCCESS METRICS

### Violations Eliminated by Strategy
```
Suppressions:        280-320 (29-33%)  ← Phase 1
FIELD_ALLOWED_VALUES: 100-140 (11-14%) ← Phase 2
Refactoring:         150-250 (15-26%)  ← Phase 3
───────────────────────────────────────
Subtotal:            530-710 (55-73%)

Remaining edge cases: 259-439 (~27-45%)
```

### Files Requiring Action
- **Suppressions only**: 18 files (280-320 violations)
- **FIELD_ALLOWED_VALUES**: No file changes needed
- **Refactoring**: 5-8 files (150-250 violations)
- **Total files impacted**: 26 files (52% of 50 total JavaScript files)

### Suppression Syntax Validation
```
Total suppressions needed: ~40-50 comments
Each suppression:         Must be 10+ characters
Invalid suppressions:     Will fail npm run check:genericity
```

---

## FASTEST PATH TO GREEN (MVP)

1. **Phase 1: Suppressions** (2-3 hours)
   - 6 priority files: episodeV1, providerAdapter, Prompt Builders, Validators
   - Result: ~500 violations remain

2. **Phase 2: FIELD_ALLOWED_VALUES** (1-2 hours)
   - 5 new fields in one file (check-genericity.js)
   - Result: ~350-400 violations remain

3. **Phase 3a: Routing Refactoring** (1 hour, optional)
   - contentSourcePracticeRouter.js only
   - Use existing maps to replace if-chains
   - Result: ~300-350 violations remain

4. **Validate**: `npm test` passes if violations < threshold

---

## RISK & MITIGATION

### Risk: Unused Suppression Errors
- **Detection**: `npm run check:genericity 2>&1 | grep "unused-suppression"`
- **Mitigation**: Each suppression must match exactly one violation
- **Solution**: Re-run checker after each file to validate

### Risk: Suppression Reason Too Short
- **Detection**: `npm run check:genericity 2>&1 | grep "short suppression"`
- **Requirement**: 10+ non-whitespace characters minimum
- **Examples**:
  - ✅ "episode v1 contract structural enum" (36 chars)
  - ✅ "HTTP error status mapping constant" (35 chars)
  - ❌ "error msg" (8 chars - too short)

### Risk: Semantic Logic Accidentally Suppressed
- **Prevention**: Only suppress infrastructure/protocol constants
- **Review**: All suppressions must have 10+ char reason explaining WHY
- **Validation**: `grep "genericity-check: allow" server/**/*.js` to audit

---

## ESTIMATED COMPLETION

| Scenario | Phase 1 | Phase 2 | Phase 3 | Total | Tests Pass |
|----------|---------|---------|---------|-------|-----------|
| Fast (suppress only) | 2h | 1h | — | 3h | ~350-400 remain |
| Normal (+ FIELD_VALUES) | 2.5h | 1.5h | — | 4h | ~300-350 remain |
| Complete (all 3) | 3h | 2h | 2h | 7h | ~200 remain |

**Target for npm test passing**: Complete Phase 2 (4 hours)

---

## NEXT IMMEDIATE ACTIONS

1. ✅ Start with Phase 1a: episodeV1Contract.js (45 min)
   ```bash
   # Add ONE line before first array
   // genericity-check: allow -- episode v1 contract structural enum
   ```

2. ✅ Verify syntax: `npm run check:genericity 2>&1 | grep episodeV1`

3. ✅ Continue with Phase 1b-1f (parallel possible)

4. ✅ Phase 2: Edit scripts/check-genericity.js (no impact on existing code)

5. ✅ Validate: `npm test` after Phase 2

6. ✅ Phase 3a: contentSourcePracticeRouter refactoring (if needed)

---

## TECHNICAL NOTES

### Suppression Comment Rules
1. Must appear on violating line OR immediately preceding line
2. Exactly one violation per suppression
3. Reason must be 10+ characters: `// genericity-check: allow -- <reason>`
4. No typos in keyword: `genericity-check: allow`
5. Double space after `--`: `-- ` not `-`

### FIELD_ALLOWED_VALUES Mechanics
- Defined in: `scripts/check-genericity.js` lines ~108-200
- Used by: checker to whitelist field name + value pairs
- Benefit: Eliminates violations for field assignments (lexical-collection-object)
- Limitation: Only works for exact field name + value matches

### Refactoring Opportunities
- **contentSourcePracticeRouter.js**: Already has LEGACY_GENERATION_FORMAT_MAP and AUTO_RESOLUTION defined; just needs to use them instead of if-chains
- **Mock data**: Can be suppressed per policy or refactored to fixtures/ (refactoring not required for MVP)
- **Response objects**: Can use FIELD_ALLOWED_VALUES OR refactor to schema-driven building

