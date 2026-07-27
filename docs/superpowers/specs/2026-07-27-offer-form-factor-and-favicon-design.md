# Offer form factor and animated favicon

## Goal

Let a buyer optionally replace the advertised product's form factor during localization. When the field is empty, the service preserves the source form factor. Add a lightweight animated favicon to the service UI.

## User interface

The upload form receives an optional `offerForm` field labeled **Новый форм-фактор**. It uses a text input with suggestions rather than a closed select, so buyers can choose a common value or enter a custom one.

Suggested values:

- гель;
- крем;
- мазь;
- капсулы;
- таблетки;
- свечи;
- саше;
- порошок;
- капли;
- спрей;
- сироп;
- пластырь;
- чай или сбор.

An empty value means **keep the source form factor**. The task page shows the selected target form only when it is set.

## Localization artifact

When `offerForm` is set, the controller extends the site artifact with:

- `sourceProductForms`: source words and phrases that describe the product form;
- `targetProductForm`: the natural target-language name of the requested form;
- `targetProductFormVariants`: grammatical variants needed for detection and consistency checks;
- `usageGuidance`: a short instruction for rewriting incompatible administration directions;
- `packageGuidance`: a short instruction for neutralizing incompatible counts or package units.

The artifact must describe the advertised product only. It must exclude unrelated uses of words such as “cream,” “candle,” “tablet,” or “spray.”

When `offerForm` is empty, the controller skips this analysis and all form-factor behavior remains disabled.

## Translation behavior

Every translation path receives the same form-factor directive:

- batch translation;
- quality-mode translation;
- single-fragment refusal fallback;
- file polish;
- JavaScript promo adaptation;
- image text editing.

The translator rewrites product-form references in context. It must not perform blind noun replacement.

Examples:

- “take two capsules twice daily” → a natural target-language equivalent of “use according to the instructions” for a gel;
- “pack of 60 capsules” → a neutral package reference unless a compatible quantity is already present;
- an unrelated phrase such as “cream-colored background” remains unchanged.

The system never invents grams, milliliters, dose counts, or treatment schedules.

## Consistency enforcement

After translation and polish, a dedicated form-factor verifier examines user-facing units only. It checks:

- whether source product-form terms remain in product contexts;
- whether the target form is present where a product form is stated;
- whether incompatible administration verbs or package units remain.

The verifier returns exact fragment corrections. The pipeline applies them through the existing extractor and structural gates. It never rewrites whole files or PHP code.

If the verifier cannot safely correct a fragment, it leaves the original translated fragment intact and records a warning in the report.

The final sign-off includes form-factor consistency. A detected unresolved contradiction blocks a clean sign-off and appears in the task report.

## Images

When an image is already selected for text editing, the image prompt also uses the target form factor. Product-photo replacement still follows the existing rules:

- uploaded offer photos remain the visual source of truth;
- lifestyle composites use the uploaded package;
- the model must not invent a new package solely from the form-factor field.

## Reporting

The task report includes:

- requested target form factor;
- detected source forms;
- number of corrected fragments;
- unresolved warnings.

No form-factor section appears when the field is empty.

## Favicon

The UI uses an animated SVG favicon with a soft language-switch motif (`A` and `Я`) and the existing violet/cyan palette. Animation stays subtle and stops under `prefers-reduced-motion`.

A static PNG favicon provides a fallback. Both assets are served locally and referenced from every page through the shared layout.

## Tests

Automated tests cover:

1. Empty `offerForm` preserves existing behavior.
2. The server trims and persists the field.
3. UI suggestions and task summary render correctly.
4. Form directives reach batch, single-fragment, polish, JS, and image prompts.
5. Capsule-to-gel conversion neutralizes incompatible administration and package wording.
6. Unrelated lexical matches remain unchanged.
7. Source-form leakage produces a correction or warning.
8. PHP, DOM, forms, JavaScript syntax, and protected files remain intact.
9. SVG and PNG favicons exist and the shared layout references them.
10. A real archived landing passes the browser render comparison after conversion.

## Deployment

Run the unit suite, syntax checks, a real archive conversion, structural verification, and browser render comparison. Then rebuild the Docker service, verify `/health`, inspect the live form and favicon responses, and run one production job with a changed form factor.
