'use strict';

// End-to-end run of the whole shortening job on scripted model answers: plan,
// writer, tightening, an audit that asks for a repair, the repair, the second
// audit and the archive. A variable declared in one block and used in another
// (`neighboursOf`, 2026-09-23) crashed every real job at the audit repair while
// all unit tests passed — only a full run catches that class of bug.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-e2e-'));
for (const v of ['KIE_API_KEY', 'KIE_API_KEY_BACKUP', 'CLOSEROUTER_API_KEY', 'CLOSEROUTER_API_KEY_BACKUP']) delete process.env[v];

const AdmZip = require('adm-zip');
const jobs = require('../src/jobs');
const ai = require('../src/ai');
const shortenAgent = require('../src/agents/shortenAgent');
const shortenPipeline = require('../src/shortenPipeline');

function landing() {
  const paragraphs = Array.from({ length: 12 }, (_, i) =>
    `<p>Paragraph ${i + 1} explains how the product restores joint health in many different ways for every reader who tries it for a whole month without any pause.</p>`).join('\n');
  return '<!doctype html><html><head><title>Healthy joints again</title></head><body>' +
    '<h1>Healthy joints again after one month</h1>' + paragraphs +
    '<div id="comments"><div class="item"><span class="name">Anna Kowalska</span>' +
    '<div class="pg">I tried it for a month and my knees stopped hurting completely, highly recommended to everyone I know.</div></div></div>' +
    '<form><input name="phone" placeholder="Phone"><button>Order now</button></form></body></html>';
}

// Halve a fragment, keeping every word with a digit so the number gate passes.
function halve(text) {
  const words = String(text).trim().split(/\s+/);
  const keep = Math.max(1, Math.ceil(words.length / 2));
  const out = [];
  for (const w of words) if (/\d/.test(w) || out.length < keep) out.push(w);
  const joined = out.join(' ');
  return /[.!?]$/.test(joined) ? joined : joined.replace(/[,;:]$/, '') + '.';
}

test('a whole shortening job runs through writer, audit repair and packaging without crashing', { concurrency: false }, async () => {
  const restore = {
    checkBudget: ai.checkBudget,
    planSite: shortenAgent.planSite,
    rewriteBatchWithRetry: shortenAgent.rewriteBatchWithRetry,
    auditSite: shortenAgent.auditSite,
  };
  let audits = 0;
  ai.checkBudget = async () => ({ ok: true, balance: 10 });
  shortenAgent.planSite = async (units) => {
    const sectionIds = [...new Set(units.map(u => String(u.sectionId)))];
    const obj = {
      corePromise: 'Joints heal in a month', readerAction: 'Order', narrativeSequence: [], mustPreserveFacts: [],
      claims: [], qualifications: [], objections: [], proof: [], requiredPhrases: [], repetitionUnitIds: [],
      minimumSafeWords: 0,
      sectionPlans: sectionIds.map(id => ({ sectionId: id, role: 'body', priority: 'medium', minimumWords: 1, requiredUnitIds: [], omitCandidates: [] })),
    };
    return { ...shortenAgent.normalizePlan(obj, units), via: 'scripted' };
  };
  const original = new Map();
  shortenAgent.rewriteBatchWithRetry = async (units, brief, options) => {
    for (const u of units) if (!original.has(String(u.gid))) original.set(String(u.gid), u.text);
    // An audit repair gives the whole section its meaning back (original
    // text), which pushes the copy over the ordered range; everything else is
    // halved.
    const repair = !!(options && options.auditNotes);
    return {
      rewrites: units.map(u => ({ id: String(u.gid), action: 'rewrite', text: repair ? original.get(String(u.gid)) : halve(u.text) })),
      complete: true,
      via: 'scripted',
      errors: [],
    };
  };
  shortenAgent.auditSite = async (sourceUnits) => {
    audits++;
    const ids = sourceUnits.map(u => String(u.gid));
    const first = audits === 1;
    const obj = {
      verdict: first ? 'review' : 'ok',
      coverageOk: !first, coreMessagePreserved: true, persuasionPreserved: !first, factualFidelity: true,
      issues: first ? [{ severity: 'major', unitIds: [ids[1]], problem: 'Потерян довод', requiredRepair: 'Вернуть довод кратко' }] : [],
      repairUnitIds: first ? [ids[1]] : [],
      summary: first ? 'Нужна правка одного блока.' : 'Смысл сохранён.',
    };
    return { ...shortenAgent.normalizeAudit(obj, ids), via: 'scripted' };
  };
  try {
    const job = jobs.createJob({ operation: 'shorten', shortenMode: 'percent', reductionPercent: 40, targetWords: null, mustPreserve: '' });
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from(landing(), 'utf8'));
    zip.writeZip(path.join(jobs.jobDir(job.id), 'upload.zip'));

    await shortenPipeline.runJob(jobs.getJob(job.id));

    const done = jobs.getJob(job.id);
    const errors = (done.events || []).filter(e => e.type === 'error');
    assert.deepEqual(errors, [], JSON.stringify(errors));
    assert.notEqual(done.status, 'error');
    assert.ok(audits >= 2, 'the audit repair round ran and was re-audited');
    assert.ok((done.events || []).some(e => /Ремонт по аудиту/.test(String(e.msg || ''))), 'the repair writer ran');
    assert.ok((done.events || []).some(e => /Уплотнение после ремонта/.test(String(e.msg || ''))), 'the copy was tightened again after the repair');
    assert.ok(fs.existsSync(path.join(jobs.jobDir(job.id), 'result.zip')), 'the archive was packed');
    const report = done.result && done.result.report;
    assert.ok(report && report.finalWords < report.sourceWords, 'the copy got shorter');
    assert.ok(report.finalWords <= report.targetRange.upper, `inside the ordered range after the repair: ${report.finalWords} > ${report.targetRange.upper}`);
    // The reviewer's name is protected copy: it is still on the page.
    const out = new AdmZip(path.join(jobs.jobDir(job.id), 'result.zip'));
    const html = out.getEntries().find(e => /index\.html$/.test(e.entryName)).getData().toString('utf8');
    assert.match(html, /Anna Kowalska/);
  } finally {
    Object.assign(ai, { checkBudget: restore.checkBudget });
    Object.assign(shortenAgent, {
      planSite: restore.planSite,
      rewriteBatchWithRetry: restore.rewriteBatchWithRetry,
      auditSite: restore.auditSite,
    });
  }
});
