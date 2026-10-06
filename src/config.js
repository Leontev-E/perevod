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
  // Since 2026-09-23 every role runs on GPT-6 Astra, the newest flagship on the
  // gateway. Measured live that day on a real Hungarian nutra landing (19
  // fragments, prostate/impotence claims): Astra answered every fragment with
  // no refusal, kept "prostate"/"prostatitis" exact, localized people to full
  // Uzbek names and the source university to a local one, and reads image text
  // (tells a news label from a brand) in ~5s. Sonnet 5 returned an unparsable
  // payload on the same batch; Fable 5 was down at its vendor (502); Opus 5
  // still refuses nutra copy; Gemini 3.1 Pro and Grok 4.6 timed out at 240s.
  closerouter: {
    baseUrl: process.env.CLOSEROUTER_BASE_URL || 'https://api.closerouter.dev/v1',
    models: {
      // Main translator / editor / analyst.
      text: process.env.CR_TEXT_MODEL || 'openai/gpt-6-astra',
      // Strong tier for the quality checkbox: independent second reviewer and
      // the hardest single fragments (same model, maximum reasoning).
      strong: process.env.CR_STRONG_MODEL || 'openai/gpt-6-astra',
      // Whole-site analysis (context artifact, form factor, vertical brief).
      artifact: process.env.CR_ARTIFACT_MODEL || 'openai/gpt-6-astra',
      // Small JSON "brain" steps (locale facts, names, geo map, JS promo, sign-off).
      orchestrator: process.env.CR_ORCHESTRATOR_MODEL || 'openai/gpt-6-astra',
      // Image classification (image input on /responses, ~5s).
      vision: process.env.CR_VISION_MODEL || 'openai/gpt-6-astra',
      // The /responses legs: second opinion and auditor.
      gpt: process.env.CR_GPT_MODEL || 'openai/gpt-6-astra',
      gptStrong: process.env.CR_GPT_STRONG_MODEL || 'openai/gpt-6-astra',
      // Same request, next model, when the one above is down (5xx, breaker,
      // unknown id) or slow (see ai.raceChain). Claude Opus 5.5 first, by the
      // owner's choice (2026-09-24): a different vendor than GPT-6 Astra, so a
      // slow or failing Astra does not take its backup down with it.
      // GPT-5.6 Sol: 19/19 on the nutra batch, full local names. Fable 5 joins
      // by itself once its vendor serves it again.
      backups: (process.env.CR_BACKUP_MODELS || 'anthropic/claude-opus-5.5,openai/gpt-5.6-sol,anthropic/claude-fable-5')
        .split(',').map(s => s.trim()).filter(Boolean),
      // Vision backups must take image input (Sol does not).
      visionBackups: (process.env.CR_VISION_BACKUP_MODELS || 'anthropic/claude-opus-5.5,openai/gpt-5.6-terra,anthropic/claude-fable-5')
        .split(',').map(s => s.trim()).filter(Boolean),
      // Last-resort chat legs for whatever every model above declined.
      chatFallbacks: (process.env.CR_CHAT_FALLBACKS || 'openai/gpt-5.6-sol,google/gemini-3.7-flash')
        .split(',').map(s => s.trim()).filter(Boolean),
    },
    // Reasoning effort per role (OpenAI models). The floor below applies to
    // every call, including the legacy "low"/"medium" asks in the agents.
    efforts: {
      text: process.env.CR_TEXT_EFFORT || 'high',
      strong: process.env.CR_STRONG_EFFORT || 'xhigh',
      artifact: process.env.CR_ARTIFACT_EFFORT || 'high',
      orchestrator: process.env.CR_ORCHESTRATOR_EFFORT || 'high',
      vision: process.env.CR_VISION_EFFORT || 'high',
      gpt: process.env.CR_GPT_EFFORT || 'high',
      gptStrong: process.env.CR_GPT_STRONG_EFFORT || 'xhigh',
    },
    minEffort: process.env.CR_MIN_EFFORT || 'high',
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
  imageConcurrency: parseInt(process.env.IMAGE_CONCURRENCY || '6', 10),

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
