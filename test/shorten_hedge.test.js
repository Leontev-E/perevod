'use strict';

// The model legs of the shortener race instead of queueing: a slow first leg
// gets a second one alongside it, a failed one hands over at once, and past
// the deadline the job goes on without them.

const test = require('node:test');
const assert = require('node:assert/strict');
const { firstUsable } = require('../src/agents/shortenAgent');

const wait = (ms, value) => new Promise(resolve => setTimeout(() => resolve(value), ms));

test('a slow first leg gets a second one alongside it, and the first usable answer wins', async () => {
  const started = [];
  const t0 = Date.now();
  const hit = await firstUsable([
    async () => { started.push('a'); return wait(400, { via: 'a' }); },
    async () => { started.push('b'); return wait(20, { via: 'b' }); },
  ], { hedgeAfterMs: 50, deadlineMs: 2000 });
  assert.equal(hit.via, 'b');
  assert.deepEqual(started, ['a', 'b']);
  assert.ok(Date.now() - t0 < 300, 'the answer did not wait for the slow leg');
});

test('a fast answer never starts the second leg', async () => {
  let second = false;
  const hit = await firstUsable([
    async () => ({ via: 'a' }),
    async () => { second = true; return { via: 'b' }; },
  ], { hedgeAfterMs: 30, deadlineMs: 1000 });
  assert.equal(hit.via, 'a');
  await wait(60);
  assert.equal(second, false);
});

test('a failed or unusable leg hands over at once, without waiting for the hedge timer', async () => {
  const t0 = Date.now();
  const failed = await firstUsable([
    async () => { throw new Error('502'); },
    async () => ({ via: 'b' }),
  ], { hedgeAfterMs: 5000, deadlineMs: 10000 });
  assert.equal(failed.via, 'b');
  const unusable = await firstUsable([async () => null, async () => ({ via: 'b' })], { hedgeAfterMs: 5000, deadlineMs: 10000 });
  assert.equal(unusable.via, 'b');
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(await firstUsable([async () => null, async () => null], { hedgeAfterMs: 5000, deadlineMs: 10000 }), null);
});

test('past the deadline the caller goes on without an answer', async () => {
  const t0 = Date.now();
  const hit = await firstUsable([() => wait(600, { via: "a" }), () => wait(600, { via: "b" })], { hedgeAfterMs: 20, deadlineMs: 120 });
  assert.equal(hit, null);
  assert.ok(Date.now() - t0 < 1000);
});

test('a second auditor adds its findings to the first one, and a failed or silent one changes nothing', () => {
  const { withSecondOpinion } = require('../src/shortenPipeline');
  const audit = (verdict, issues, ids) => ({ verdict, coverageOk: verdict === 'ok', coreMessagePreserved: true, persuasionPreserved: true, factualFidelity: verdict === 'ok', issues, repairUnitIds: ids, summary: verdict });
  const first = { complete: true, via: 'gpt-tool', audit: audit('review', [{ severity: 'major', unitIds: ['s1'], problem: 'a' }], ['s1']) };
  const second = { complete: true, via: 'gpt-tool', audit: audit('review', [{ severity: 'major', unitIds: ['s0', 's3'], problem: 'headline' }], ['s0', 's3']) };
  const merged = withSecondOpinion(first, second, null);
  assert.equal(merged.audit.verdict, 'review');
  assert.deepEqual(merged.audit.repairUnitIds.sort(), ['s0', 's1', 's3']);
  assert.equal(merged.audit.issues.length, 2);
  const okFirst = { complete: true, via: 'gpt-tool', audit: audit('ok', [], []) };
  assert.equal(withSecondOpinion(okFirst, second, null).audit.verdict, 'review', 'a missed distortion still reaches the repair');
  assert.equal(withSecondOpinion(first, null, null), first);
  assert.equal(withSecondOpinion(first, { complete: false, audit: audit('review', [], []) }, null), first);
  assert.equal(withSecondOpinion(okFirst, { complete: true, via: 'x', audit: audit('ok', [], []) }, null), okFirst);
});

test('a slow second auditor never holds the job up, and a failed first one is covered by the second', { concurrency: false }, async () => {
  const pipeline = require('../src/shortenPipeline');
  const agent = require('../src/agents/shortenAgent');
  const saved = agent.auditSite;
  const prevGrace = process.env.SHORTEN_SECOND_AUDIT_GRACE_MS;
  process.env.SHORTEN_SECOND_AUDIT_GRACE_MS = '50';
  const audit = (verdict, ids) => ({ verdict, coverageOk: verdict === 'ok', coreMessagePreserved: true, persuasionPreserved: true, factualFidelity: verdict === 'ok', issues: ids.map(id => ({ severity: 'major', unitIds: [id], problem: id })), repairUnitIds: ids, summary: verdict });
  const units = [{ gid: 's1', id: 's1', text: 'Egy mondat a forrásban.', words: 4, sectionId: 'a', relpath: 'index.html' }];
  const budget = { sourceWords: 4, target: 3, lower: 2, upper: 4, candidateWords: 3 };
  try {
    let calls = 0;
    agent.auditSite = async () => {
      calls++;
      return calls === 1
        ? wait(10, { complete: true, via: 'gpt-tool', audit: audit('ok', []) })
        : wait(800, { complete: true, via: 'gpt-tool', audit: audit('review', ['s1']) });
    };
    const t0 = Date.now();
    const quick = await pipeline.runIndependentAudit(units, units, {}, {}, null, budget, { secondOpinion: true });
    assert.equal(quick.audit.verdict, 'ok', 'the late second opinion is not waited for');
    assert.ok(Date.now() - t0 < 500);

    calls = 0;
    agent.auditSite = async () => {
      calls++;
      return calls === 1
        ? wait(40, { complete: true, via: 'gpt-tool', audit: audit('review', ['s1']) })
        : wait(5, { complete: false, via: 'none', audit: audit('review', []) });
    };
    const covered = await pipeline.runIndependentAudit(units, units, {}, {}, null, budget, { secondOpinion: true });
    assert.equal(covered.complete, true, 'the second reader answered for the failed first one');
    assert.deepEqual(covered.audit.repairUnitIds, ['s1']);
  } finally {
    agent.auditSite = saved;
    if (prevGrace === undefined) delete process.env.SHORTEN_SECOND_AUDIT_GRACE_MS; else process.env.SHORTEN_SECOND_AUDIT_GRACE_MS = prevGrace;
  }
});
