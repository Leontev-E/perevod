'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-auth-budget-'));
for (const name of ['KIE_API_KEY','KIE_API_KEY_BACKUP','CLOSEROUTER_API_KEY','CLOSEROUTER_API_KEY_BACKUP']) delete process.env[name];
const settings = require('../src/settings');
const cr = require('../src/closerouter');
const reply = (status, body) => ({ok:status<400,status,text:async()=>JSON.stringify(body)});
async function probe(keys, respond) {
  const oldFetch=global.fetch;
  settings.setCloserouterKeys(keys);
  global.fetch=respond;
  try { return await cr.checkBudget(); }
  finally { global.fetch=oldFetch; }
}
for (const status of [401,403]) {
  test(`HTTP ${status} is an authentication error, not zero credit`, async()=>{
    const r=await probe(['invalid-'+status],async()=>reply(status,{error:{message:'Invalid API key'}}));
    assert.equal(r.ok,false);
    assert.equal(r.auth,true);
    assert.equal(r.balance,null);
    assert.match(r.message,/ключ/i);
    assert.doesNotMatch(r.message,/закончились кредиты|\$0\.00|Пополните/);
  });
}
test('a valid second key still permits work after an invalid first key', async()=>{
  const r=await probe(['invalid-first','valid-second'],async(_url,o)=>o.headers.Authorization==='Bearer invalid-first'
    ?reply(401,{error:{message:'Invalid API key'}}):reply(200,{data:{total_credits:110.24,total_usage:163.68}}));
  assert.equal(r.ok,true);
  assert.equal(r.balance,110.24);
  assert.equal(cr.activeKey(),'valid-second');
});
test('a mixed invalid and empty key pool must not report an all-account balance of zero', async()=>{
  const r=await probe(['empty','invalid-mixed'],async(_url,o)=>o.headers.Authorization==='Bearer empty'
    ?reply(200,{data:{total_credits:0,total_usage:10}}):reply(401,{error:{message:'Invalid API key'}}));
  assert.equal(r.ok,false);
  assert.equal(r.auth,true);
  assert.equal(r.balance,null);
});
test('a confirmed zero balance still blocks work with the credit message',async()=>{
  const r=await probe(['zero'],async()=>reply(200,{data:{total_credits:0,total_usage:10}}));
  assert.equal(r.ok,false);
  assert.equal(r.balance,0);
  assert.match(r.message,/закончились кредиты/);
});
test('an unknown balance is still allowed without a false zero',async()=>{
  const r=await probe(['unknown'],async()=>reply(200,{data:{}}));
  assert.equal(r.ok,true);
  assert.equal(r.unknown,true);
  assert.equal(r.balance,null);
});
