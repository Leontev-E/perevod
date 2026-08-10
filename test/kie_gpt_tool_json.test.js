'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const kie = require('../src/kie');

test('gptToolJson sends a forced function schema and parses function_call arguments', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  let requestBody = null;
  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        status: 'completed',
        output: [{
          type: 'function_call',
          name: 'emit_test_payload',
          arguments: JSON.stringify({ value: 'ok' }),
        }],
      }),
    };
  };

  try {
    assert.equal(typeof kie.gptToolJson, 'function');
    const schema = {
      type: 'object',
      additionalProperties: false,
      properties: { value: { type: 'string' } },
      required: ['value'],
    };
    const result = await kie.gptToolJson({
      instructions: 'Return the payload.',
      input: 'Test input',
      toolName: 'emit_test_payload',
      description: 'Emit test data.',
      schema,
      effort: 'high',
      retries: 0,
    });

    assert.deepEqual(result.obj, { value: 'ok' });
    assert.equal(requestBody.tools[0].type, 'function');
    assert.equal(requestBody.tools[0].name, 'emit_test_payload');
    assert.deepEqual(requestBody.tools[0].parameters, schema);
    // strict is OFF by default: kie's /codex/v1/responses answers {"code":500}
    // instantly for a strict function tool (isolated live 2026-08-05). Callers
    // validate the payload deterministically instead.
    assert.equal(requestBody.tools[0].strict, undefined);
    assert.deepEqual(requestBody.tool_choice, { type: 'function', name: 'emit_test_payload' });
  } finally {
    global.fetch = previousFetch;
  }
});

test('gptToolJson can still opt into a strict schema explicitly', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  let requestBody = null;
  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        status: 'completed',
        output: [{ type: 'function_call', name: 'emit_test_payload', arguments: '{"value":"ok"}' }],
      }),
    };
  };
  try {
    await kie.gptToolJson({
      instructions: 'Return the payload.',
      input: 'Test input',
      toolName: 'emit_test_payload',
      schema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
      retries: 0,
      strict: true,
    });
    assert.equal(requestBody.tools[0].strict, true);
  } finally {
    global.fetch = previousFetch;
  }
});
