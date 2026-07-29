# Site Copy Shortening — Design

Date: 2026-07-29  
Status: approved

## Goal

Add a separate **Shortening** tab to `perevod.boostclicks.ru`. A buyer uploads a landing-page ZIP and chooses either:

- an approximate target word count; or
- a reduction percentage relative to the source main copy.

The service returns a preview and downloadable ZIP. It shortens persuasive main copy without losing the offer’s meaning, argument sequence, factual content, or persuasive force.

## Scope

The word budget covers:

- advertorial and story copy;
- problem and solution explanations;
- product descriptions and benefits;
- expert and proof sections;
- objections, testimonials, and persuasive transitions;
- marketing headings tied to that copy.

The service excludes these elements from the budget and preserves them verbatim:

- navigation and interface labels;
- buttons, form fields, selectors, prices, discounts, timers, and stock counters;
- legal, privacy, cookie, and terms blocks;
- technical or system messages;
- URLs, placeholders, template tokens, tracking parameters, and code;
- images;
- `api.php`, `error.php`, `success.php`, and protected `error/` and `success/` directories.

Shortening never translates the site and never changes its offer parameters.

## Interface

The authenticated layout receives two primary tabs:

- **Translation**
- **Shortening**

`GET /shorten` renders a light-themed upload form that follows the existing site design. It contains:

- ZIP upload;
- mode switch: “Approximately N words” or “Reduce by N%”;
- target word input, valid from 100 to 20,000;
- percentage slider, valid from 5% to 85%;
- optional “Must preserve” instructions, limited to 2,000 characters;
- a clear note describing excluded functional and legal text.

The job page shows the operation type, source main-copy count, requested target, effective safe target, current stage, and final reduction.

The result page reuses the existing preview, ZIP download, review state, and “Back to start” controls. Its report shows:

- source and final main-copy words;
- requested and achieved reduction;
- target tolerance;
- preserved-fact and argument coverage;
- omitted and rewritten unit counts;
- structural and browser checks;
- warnings that require review.

## Architecture

Translation and shortening share archive handling, protected-file rules, extraction, structure comparison, rendering, preview, and ZIP creation. They use separate orchestration pipelines:

- `pipeline.js` remains the translation pipeline.
- `shortenPipeline.js` owns shortening.
- `shortenPolicy.js` classifies text deterministically and calculates budgets.
- `agents/shortenAgent.js` owns planner, writer, audit, and repair prompts.
- `shortenParams.js` validates and normalizes shortening form input.

Jobs receive `operation: "translate" | "shorten"`. Existing translation jobs remain compatible when the field is absent.

## Main-Copy Classification

The extractor produces stable unit IDs and structural context. A deterministic policy first freezes obvious protected units based on element type, attributes, nearby classes, and content:

- form and interactive controls;
- navigation and footer UI;
- legal and consent copy;
- pure price, percentage, timer, inventory, or technical strings;
- URLs and template-only values.

The remaining candidates go to the lead planner. The planner assigns a semantic role and one action:

- `rewrite`: shorten while preserving its role;
- `keep`: exact wording is essential;
- `omit`: redundant main copy may become empty;
- `protected`: the planner detected a functional or legal block missed by deterministic rules.

An `omit` action may affect only plain visible copy. It can never affect headings that carry the offer, form-related text, prices, legal text, placeholders, or scripts. Markup and attributes remain intact.

## Multi-Agent Shortening

### 1. Lead planner

The strongest configured long-context model, Claude Opus 4.8 by default, reads all candidate main copy with section context. It returns a strict JSON site brief:

- source language;
- core promise and desired reader action;
- narrative and persuasion sequence;
- claims, facts, numbers, names, quotations, and qualifications that must remain accurate;
- objections and proof that must survive;
- repeated or weak material that may be compressed;
- section priorities and minimum viable budgets;
- minimum safe total word count.

Large sites use bounded shards. If any shard fails, the job can continue but must finish in `review`.

### 2. Controlled writer

The writer receives the global brief, source units, section role, and an explicit section word budget. It returns strict JSON keyed by unit ID. It must:

- preserve language, voice, offer, facts, and claims;
- remove repetition, throat-clearing, and weak transitions first;
- keep the strongest proof and emotional progression;
- preserve exact numbers, prices, names, URLs, placeholders, and required phrases;
- never invent facts, dosage, testimonials, guarantees, or claims;
- use explicit `omit` only for genuinely redundant main-copy units.

Claude Opus 4.8 is the primary writer. GPT-5.5 is the cross-family fallback.

### 3. Independent auditor

GPT-5.5 compares the complete source main copy, global brief, and shortened copy. It reports:

- core-message coverage;
- persuasion-sequence coverage;
- factual fidelity;
- preserved required phrases;
- contradictions, inventions, or lost qualifications;
- blocks that need repair.

The pipeline rejects a clean sign-off when factual fidelity fails, essential coverage falls below the contract, or protected tokens change. It repairs only failed blocks and allows at most two repair rounds.

## Budgeting and Word Counting

Word counting is Unicode-aware and supports whitespace-delimited languages plus a conservative fallback for scripts without spaces.

For percentage mode:

`target = round(sourceMainWords × (1 - reductionPercent / 100))`

For target-word mode, the entered number is the target.

The accepted band is ±5%, with an absolute minimum tolerance of 10 words. The planner’s minimum safe count can raise the effective target. The service never pads a concise result with filler. If it cannot safely reach the requested target, it returns the closest safe result with a visible warning.

After the first rewrite:

- over target: only low-priority or repetitive sections receive a tighter second pass;
- under target with full coverage: accept without padding;
- under target with lost coverage: repair missing meaning, not length;
- still over target after two passes: return the best safe result in `review`.

## Safety and Structural Preservation

Every candidate rewrite passes deterministic checks before application:

- unit ID must exist and be eligible;
- protected tokens, HTML entities, URLs, placeholders, template syntax, and numbers must remain;
- an omitted unit must be explicitly marked and eligible;
- no markup, attribute, or code fragment may appear in replacement text;
- file encoding stays unchanged.

After application, the service:

1. compares file structure with the source;
2. restores any file that fails the structural gate;
3. scans raw output for protected-token or source-fact regressions;
4. opens source and result in Chromium;
5. compares forms, interactive funnels, console errors, broken images, and submit behavior;
6. creates ZIP only after these checks.

Any failed or incomplete AI stage produces a review-labelled result, never a false green result.

## Cost Controls

- Images are not analyzed or edited.
- Deterministic classification removes UI and technical text before AI calls.
- The global planner runs once per bounded shard.
- Writers process section-aligned batches.
- Repair calls target only failed blocks.
- Automatic retries and repair rounds are capped.
- Automated tests use local fixtures and mocked model responses.
- Production validation uses one small archive and one shortening job.

## Acceptance Criteria

1. Translation behavior remains unchanged.
2. The new tab accepts both target-word and percentage modes.
3. Only main persuasive copy contributes to the target count.
4. Functional, legal, protected, and technical text stays byte-equivalent at unit level.
5. `api.php`, `error.php`, `success.php`, `error/`, and `success/` remain byte-identical.
6. The result reports source, target, final words, and actual reduction.
7. A too-small request produces the closest safe result and a warning.
8. A model failure or incomplete audit cannot receive a clean sign-off.
9. Preview, download, forms, JS, and layout continue to work.
10. One real small-archive smoke test completes without launching additional paid test jobs.
