# Synthetic image fixtures

This folder contains the image inputs used by the standard Phase 6 evaluation
baseline (`evaluation/corpus/phase6-baseline.json`). They exist so that every
ordinary evaluation run exercises image-based episode generation without
requiring any private assets or per-developer setup.

## Layout

- `source/*.svg` — editable source for each worksheet. These are the files a
  maintainer edits to change fixture content or layout.
- `images/*.png` — the canonical input actually consumed by the evaluation
  corpus. Each PNG has all text rasterized into pixels, so reading them at
  evaluation time requires **no** font to be installed.
- `render.ps1` — a provenance/reproducibility helper that regenerates the PNGs
  from the SVGs on Windows using .NET (System.Drawing / GDI+). It is **not** a
  runtime dependency of the evaluation harness or the application; the committed
  PNGs are sufficient on their own.

## Fixtures

| File | Worksheet |
| --- | --- |
| `grammar-nagara` | 〜ながら grammar explanation with examples and a mini exercise |
| `travel-vocabulary` | Travel vocabulary list with example sentences |
| `polite-to-plain` | Transformation drill: polite (丁寧体) → plain (普通体) |
| `present-to-past` | Transformation drill: present → past |
| `affirmative-to-negative` | Transformation drill: affirmative → negative |
| `mixed-transformation` | Worksheet with three labelled transformation sections (A/B/C) |

Each PNG is a portrait worksheet (1200×1600 px) on a white background with
high-contrast dark text and generous spacing, sized so a vision model can read
the Japanese text reliably.

## Provenance

- Every fixture in this folder was authored specifically for this repository.
- All content and layout are synthetic. They contain no third-party textbook
  content, no scanned or copied pages, and no third-party artwork or
  illustrations.
- The SVG files are the editable sources; the PNG renderings are the canonical
  input consumed by the evaluation corpus.
- These fixtures exist only to test the system's image understanding and source
  grounding. They are not learning material and make no textbook or publisher
  claims.
- The optional `evaluation/private-assets/` folder remains available only for a
  maintainer's personal, local experiments. It is **not** part of the standard
  baseline, and no private asset is required to run the standard baseline.

## Regenerating the PNGs

On Windows with a Japanese-capable font installed (Noto Sans JP, Yu Gothic, or
Meiryo):

```powershell
powershell -ExecutionPolicy Bypass -File evaluation/fixtures/render.ps1
```

This re-rasterizes every `source/*.svg` into the matching `images/*.png`.
