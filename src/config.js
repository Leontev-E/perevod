'use strict';
const path = require('path');

// All configuration in one place. Secrets come from env; sane defaults for the rest.
const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  // Single shared password gate (see PASSWORD env). Sessions are signed cookies.
  password: process.env.APP_PASSWORD || 'changeme',
  sessionSecret: process.env.SESSION_SECRET || 'perevod-dev-secret-change-me',
  publicBaseUrl: process.env.PUBLIC_BASE_URL || 'https://perevod.boostclicks.tech',

  // Where jobs live on disk (uploads, extracted trees, outputs, previews).
  dataDir: process.env.DATA_DIR || path.join(__dirname, '..', 'data'),

  // closerouter.dev — the text/vision provider (one key, every live model).
  // Verified live 2026-09-08 (see src/closerouter.js): Sonnet 5 translates a
  // nutra batch in ~5s as a forced tool call and never refuses that way; Opus 5
  // refuses nutra copy outright, Opus 4.8 complies but costs ~50x Sonnet and is
  // 3x slower; GPT-5.5 is reliable but 45-100s per call; Gemini 3.1 Pro ~12s.
  closerouter: {
    baseUrl: process.env.CLOSEROUTER_BASE_URL || 'https://api.closerouter.dev/v1',
    models: {
      // Main translator / editor / analyst. 1M context, fast, cheap, tool-safe.
      text: process.env.CR_TEXT_MODEL || 'anthropic/claude-sonnet-5',
      // Strong tier for the quality checkbox: independent second reviewer and
      // the hardest single fragments. Opus 4.8 complied on the nutra probe.
      strong: process.env.CR_STRONG_MODEL || 'anthropic/claude-opus-4.8',
      // Whole-site analysis (context artifact, form factor, vertical brief).
      artifact: process.env.CR_ARTIFACT_MODEL || 'anthropic/claude-sonnet-5',
      // Small JSON "brain" steps (locale facts, names, geo map, JS promo, sign-off).
      orchestrator: process.env.CR_ORCHESTRATOR_MODEL || 'anthropic/claude-sonnet-5',
      // Image classification (vision block on /messages, ~4s).
      vision: process.env.CR_VISION_MODEL || 'anthropic/claude-sonnet-5',
      // GPT family via /responses (reasoning effort + function tools) — the
      // second opinion and the fallback when Claude declines a fragment.
      gpt: process.env.CR_GPT_MODEL || 'openai/gpt-5.5',
      gptStrong: process.env.CR_GPT_STRONG_MODEL || 'openai/gpt-5.5',
      // Less-censored chat fallbacks for whatever the main tier declined.
      chatFallbacks: (process.env.CR_CHAT_FALLBACKS || 'google/gemini-3.1-pro,deepseek/deepseek-v4-pro-0813')
        .split(',').map(s => s.trim()).filter(Boolean),
    },
    // kie ids -> closerouter ids, so agents that still name a kie model keep working.
    modelAliases: {
      'claude-sonnet-5': 'anthropic/claude-sonnet-5',
      'claude-sonnet-4-6': 'anthropic/claude-sonnet-4.6',
      'claude-opus-5': 'anthropic/claude-opus-5',
      'claude-opus-4-8': 'anthropic/claude-opus-4.8',
      'claude-opus-4-7': 'anthropic/claude-opus-4.7',
      'claude-haiku-4-5': 'anthropic/claude-haiku-4.5',
      'gpt-5-5': 'openai/gpt-5.5',
      'gpt-5-4': 'openai/gpt-5.4',
      'gpt-5-6-sol': 'openai/gpt-5.6-sol',
      'deepseek-chat': 'deepseek/deepseek-v4-pro-0813',
      'deepseek-reasoner': 'deepseek/deepseek-v4-pro-0813',
    },
  },

  // kie.ai
  kie: {
    key: process.env.KIE_API_KEY || '',
    // chat (orchestrator) — OpenAI "responses" flavored
    gptUrl: 'https://api.kie.ai/codex/v1/responses',
    gptModel: process.env.KIE_GPT_MODEL || 'gpt-5-5',
    // Stronger GPT tier for the shorten planner/writer (the "best models"
    // request). gpt-5-5 verified live 2026-08-05; 5.4 is the same family tier.
    gptStrongModel: process.env.KIE_GPT_STRONG_MODEL || 'gpt-5-5',
    // Whole-site analysis (context artifact, locale audit, form factor). Measured
    // live on a real 118-fragment landing 2026-08-13: gpt-5-5 at effort "high"
    // never returns — Cloudflare cuts the request at 300s with HTTP 524, so the
    // artifact was silently null on EVERY job and the pipeline fell back to the
    // thin 300-sample brief (no person glossary, no terminology, few geo rules).
    // gpt-5-6-sol answers the same prompt in ~112s at "high" with MORE coverage
    // (9 persons / 24 geo rules / 33 terms vs 9 / 6 / 23).
    gptArtifactModel: process.env.KIE_GPT_ARTIFACT_MODEL || 'gpt-5-6-sol',
    gptArtifactEffort: process.env.KIE_GPT_ARTIFACT_EFFORT || 'high',
    // Image classification. Verified live on /codex/v1/responses with
    // input_image; it replaces the Claude-only vision path that failed 24/24
    // images while that endpoint was down.
    gptVisionModel: process.env.KIE_GPT_VISION_MODEL || 'gpt-5-6-sol',
    // Quality tier for the MAIN translation. Claude is the historic quality
    // model, but kie's Claude endpoint has been down since 2026-08-05 (every
    // model, `claude-opus-5` included — re-verified 2026-08-10), which left
    // quality mode with nothing to run on. gpt-5-6-sol verified live the same
    // day: tool calls work, ~3s plain / ~8s tool, and it costs less than
    // gpt-5-5 (0.09 vs 0.28 credits on the probe). Empty string disables.
    gptQualityModel: process.env.KIE_GPT_QUALITY_MODEL || 'gpt-5-6-sol',
    // Reasoning effort for the quality tier (low|medium|high|xhigh).
    gptQualityEffort: process.env.KIE_GPT_QUALITY_EFFORT || 'high',
    // text agent — Anthropic messages flavored
    claudeUrl: 'https://api.kie.ai/claude/v1/messages',
    claudeModel: process.env.KIE_CLAUDE_MODEL || 'claude-sonnet-5',
    // stronger model, tried on the hardest single fragments Sonnet 5 can't
    // resolve (quality tier). Empty string disables it. Opus 4.8 verified live
    // on kie.ai as `claude-opus-4-8` (2026-07-07; slower, so used selectively).
    claudeStrongModel: process.env.KIE_CLAUDE_STRONG_MODEL || 'claude-opus-4-8',
    // Whole-site "Site Context Artifact" pass: reasons over ALL fragments at once
    // to pin one-name-per-person, terminology, tone & offer name. Opus 4.8 (large
    // context) is the point of this pass; its OUTPUT is compact maps, not prose,
    // so the 8000-token output cap is comfortable.
    claudeArtifactModel: process.env.KIE_CLAUDE_ARTIFACT_MODEL || 'claude-opus-4-8',
    // Optional per-job "quality mode": run the MAIN batch translation on Opus 4.8
    // instead of Sonnet 5 (premium offers). Slower/pricier — off by default.
    claudeQualityModel: process.env.KIE_CLAUDE_QUALITY_MODEL || 'claude-opus-4-8',
    // image jobs
    createTaskUrl: 'https://api.kie.ai/api/v1/jobs/createTask',
    recordInfoUrl: 'https://api.kie.ai/api/v1/jobs/recordInfo',
    imageModel: process.env.KIE_IMAGE_MODEL || 'gpt-image-2-image-to-image',
    // ordered, less-censored image fallbacks tried when GPT Image 2 fails/refuses.
    // Grok first (uncensored + clean Cyrillic), then Flux-2 as a last resort.
    imageFallbacks: (process.env.IMAGE_FALLBACK_MODELS || 'grok-imagine/image-to-image,flux-2/pro-image-to-image')
      .split(',').map(s => s.trim()).filter(Boolean),
    // file upload (note: this host lives behind Cloudflare and blocks non-browser UAs)
    uploadUrl: 'https://kieai.redpandaai.co/api/file-base64-upload',
    userAgent: 'Mozilla/5.0 (perevod.boostclicks.tech)'
  },

  // Files whose *basename* is never touched (backend endpoints).
  excludedBasenames: (process.env.EXCLUDE_FILES || 'api.php,error.php,success.php')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  // Whole directories never touched (pre-made success/error localization dictionaries).
  excludedDirs: (process.env.EXCLUDE_DIRS || 'success,error')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean),

  // Limits
  maxUploadMb: parseInt(process.env.MAX_UPLOAD_MB || '80', 10),
  maxImages: parseInt(process.env.MAX_IMAGES || '60', 10),        // hard cap on image edits per job
  // Batch sizing. Measured 2026-09-08: Sonnet 5 on closerouter returns 60
  // fragments in ~19s with full coverage, so batches are now large enough for a
  // section to translate as one coherent piece of copy (a heading with its
  // body, a review with its signature). The kie-only path keeps the old,
  // smaller batches — see ai.batchLimits().
  textBatchChars: parseInt(process.env.TEXT_BATCH_CHARS || '14000', 10),
  textBatchUnits: parseInt(process.env.TEXT_BATCH_UNITS || '40', 10),
  legacyTextBatchChars: 6000,
  legacyTextBatchUnits: 10,
  // Deterministic translation: temperature 0 makes a repeated source string
  // translate identically everywhere (kills tone/wording drift). Overridable.
  textTemperature: (() => { const v = parseFloat(process.env.TEXT_TEMPERATURE); return Number.isFinite(v) ? v : 0; })(),
  claudeConcurrency: parseInt(process.env.CLAUDE_CONCURRENCY || '6', 10),
  imageConcurrency: parseInt(process.env.IMAGE_CONCURRENCY || '3', 10),

  // Feature toggles (can be overridden per-job from the form)
  translateImagesDefault: true,
  // Per-job "quality mode": an independent second review of the finished
  // copy on the strong tier (Opus 4.8) after the native-editor pass. Off = one
  // editor pass on Sonnet 5, which is already the main tier.
  qualityModeDefault: /^(1|true|yes|on)$/i.test(process.env.QUALITY_MODE || ''),
  // Native-editor review of every translated file (the pass that makes the
  // copy read like a native copywriter wrote it, not a translator). On by
  // default; EDITOR_PASS=0 disables it.
  editorPass: !/^(0|false|no|off)$/i.test(process.env.EDITOR_PASS || ''),

  phpBin: process.env.PHP_BIN || 'php'
};

module.exports = config;
