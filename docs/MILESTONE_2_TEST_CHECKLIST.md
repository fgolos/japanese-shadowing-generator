# Milestone 2 Test Checklist

## Automated test suite

- `npm run test:m1`: pass (13/13)
- `npm run test:m2`: pass (61/61)

Automated coverage:

- schema/Ajv validation
- section ordering and required-section checks
- ID uniqueness checks
- language contamination and spoken numbering checks
- topic handling metadata (`requestedTopic` preservation, mismatch non-rejection)
- objective pedagogical structure checks (`introduction` 1..2, `natural_speed` 2..4)
- objective warning checks (`SPOKEN_GRAMMAR_NOTATION`, long-segment signals, duration warning)
- experimental lexical-overlap diagnostics separation
- duration estimate classification and repair gating
- malformed/refusal/repair flow and error mapping
- frontend render-model assertions (generated lesson has no attached audio)

## Local mock-mode smoke checks (manual)

- `npm run dev`: server starts on same-origin app (`http://localhost:3000`)
- `GET /api/health`: `status=ok`
- `POST /api/generate-lesson` in mock mode: `status=ok`

These smoke checks are local manual checks and are not real-provider quality validation.

## Real Azure manual review (manual, not automated)

Manually reviewed generated lessons:

- `пЅћгЃџг‚ЉпЅћгЃџг‚ЉгЃ™г‚‹`: pass
- `talking about things I did last weekend`: pass
- `РєР°Рє СЂР°СЃСЃРєР°Р·Р°С‚СЊ Рѕ РїР»Р°РЅР°С… РЅР° РІС‹С…РѕРґРЅС‹Рµ`: pass
- `ж—…иЎЊгЃ«гЃ¤гЃ„гЃ¦и©±гЃ™`: pass with minor level/naturalness concern
- `ordering food at a Japanese restaurant`: pass structurally, minor naturalness issues
- `пЅћгЃџгЃ“гЃЁгЃЊгЃ‚г‚‹`: structurally coherent; requires human review for experiential-usage naturalness

Manual review summary:

- 5/6 lessons pass acceptance.
- 1/6 requires language-quality revision.
- Structural validation passed for all six reviewed outputs.

## Duration notes for Milestone 2

- All six real lessons were estimated below `270..330` seconds.
- Duration is heuristic only in Milestone 2.
- Real timing validation is deferred to Azure Speech integration in Milestone 3.
- Duration warnings are provisional and do not block Milestone 2 acceptance for slight/moderate deviations.

## Security checks

- `.env` ignored: pass
- `.env.example` placeholders only: pass
- debug prompt logging default disabled (`DEBUG_MODEL_PROMPTS=false`): pass
- no full prompts/model outputs logged by default: pass
- no credentials committed in tracked files: pass
