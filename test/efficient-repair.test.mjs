import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codexArgs, parseCodexEvents } from '../src/codex.mjs';
import { fixDraft, fixApprove, draftPrompt, DRAFT_FILE } from '../src/fix.mjs';
import { beginRun, processRun, loadRun, promptFor } from '../src/core.mjs';
import { fixture, contract, probe, correct, edit } from './helpers/fixture.mjs';

const receipt = (run, usage, text = 'Done', thread_id = 'session') => parseCodexEvents([
  { type: 'thread.started', thread_id },
  { type: 'item.completed', item: { type: 'agent_message', text } },
  { type: 'turn.completed', usage }
].map(x => JSON.stringify(x)), run);
const start = { input_tokens: 100, cached_input_tokens: 60, output_tokens: 10, reasoning_output_tokens: 5 };
const latest = { input_tokens: 160, cached_input_tokens: 98, output_tokens: 14, reasoning_output_tokens: 6 };
const resume = r => ({ thread_id: r.thread_id, codex_total: r.codex_total });
const project = t => fixture(t, { 'package.json': '{"scripts":{"test":"node --test"}}',
  'tests/ok.test.mjs': "import test from 'node:test';test('ok',()=>{});" });
const goal = 'Repair addition and preserve zero';
const checks = { criteria: [{ ...probe, cases: [...probe.cases, {id:'zero',stdin:'[4,0]',expect_json:4}] }] };

test('Codex counts a cumulative receipt once across three turns and isolates new threads', () => {
  const first = receipt({}, start);
  const next = receipt(resume(first), latest);
  assert.equal(next.accounting_source, 'native-delta');
  assert.deepEqual(next.usage, [{input_tokens:60,cached_input_tokens:38,output_tokens:4,reasoning_output_tokens:1}]);
  const last = receipt(resume(next), {input_tokens:200,output_tokens:20});
  assert.deepEqual(last.usage, [{input_tokens:40,output_tokens:6}]);
  assert.deepEqual(receipt({...resume(next),thread_id:null}, start, '', 'other').usage, [start]);
  assert.equal(first.draft_json, undefined);
});

test('Unknown, mismatched, decreasing or inconsistent retry counters cannot admit another turn', () => {
  const run = resume(receipt({}, start));
  for (const r of [receipt({thread_id:run.thread_id},latest),receipt(run,latest,'','other'),
    receipt(run,{...latest,input_tokens:99}),receipt(run,{...latest,cached_input_tokens:59}),
    receipt(run,{...latest,cached_input_tokens:140}),receipt(run,{...latest,reasoning_output_tokens:12})]) {
    assert.equal(r.usage_status,'invalid');
    assert.deepEqual(r.usage,[]);
  }
  assert.equal(receipt(run,undefined).usage_status,'unknown');
});

test('Read-only Codex draft and a resumed correction preserve the working case and report combined usage', async t => {
  const f = await project(t);
  let calls = 0;
  const result = await fixDraft({...f,goal,yes:true,draftWorker:async ({run,prompt})=>{
    const args=codexArgs(run);
    assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
    assert.match(prompt,/Return just the JSON/);
    assert.doesNotMatch(prompt,/cstack-checks\.json/);
    return {code:0,...receipt(run,start,JSON.stringify(checks),'draft')};
  },fixWorker:async x=>{
    const args=codexArgs(x.run);
    assert.equal(args[args.indexOf('--sandbox')+1],'workspace-write');
    if (++calls===1) {
      await edit('export const add=(a,b)=>b===0?0:a+b;')(x);
      return {code:0,...receipt(x.run,start)};
    }
    assert.match(x.prompt,/REGRESSION AC1\/zero/);
    assert.doesNotMatch(x.prompt,/Expected 6; observed 6/);
    assert.equal(x.run.thread_id,'session');
    await correct(x);
    return {code:0,...receipt(x.run,latest)};
  }});
  assert.equal(result.status,'VERIFIED',result.reason);
  assert.equal(result.draft_tokens,110);
  assert.equal(result.total_tokens,284);
  const run=await loadRun(result.run_id,f.home);
  assert.equal(run.accounting.total_tokens,174);
  assert.equal(run.attempts.length,2);
  assert.deepEqual(run.results.AC1.details.map(d=>d.pass),[true,true,true]);
});

test('An invalid direct draft cannot fall back to a file or authorize work', async t => {
  const f=await project(t);
  await assert.rejects(fixDraft({...f,goal,yes:true,draftWorker:async ({run})=>{
    await writeFile(join(run.worktree,DRAFT_FILE),JSON.stringify(checks));
    return {code:0,...receipt(run,start,'Malformed')};
  },fixWorker:()=>assert.fail('Invalid draft ran a worker')}),{code:'DRAFT_FAILED'});
});

test('Missing draft usage cannot authorize a repair, even with automatic approval',async t=>{
  const f=await project(t);
  for (const yes of [false,true]) {
    await assert.rejects(fixDraft({...f,goal,yes,
      draftWorker:async()=>({code:0,draft_json:JSON.stringify(checks)}),
      fixWorker:()=>assert.fail('unexpected repair')}), {code:'USAGE_UNRESOLVED'});
  }
});

test('Separate approval keeps the draft receipt and explicit checks cost no draft tokens', async t=>{
  const f=await project(t), path=join(f.root,'checks.json');
  await writeFile(path,JSON.stringify(checks));
  const provided=await fixDraft({...f,goal,checks:path});
  assert.equal(provided.draft_tokens,0);
  const plan=await fixDraft({...f,goal,draftWorker:async ({run})=>({code:0,...receipt(run,start,JSON.stringify(checks))})});
  assert.equal(plan.stage,'approve');
  assert.equal(plan.draft_tokens,110);
  const result=await fixApprove(plan.id,{home:f.home,fixWorker:correct});
  assert.equal(result.total_tokens,110);
});

test('A failed attempt cannot launch alternates with unresolved usage or at the token ceiling', async t=>{
  const f=await fixture(t);
  for (const [usage,expected] of [[[],'BLOCKED'],[[start],'BUDGET_EXHAUSTED']]) {
    const run=await beginRun({...f,contract:contract({schema_version:3,alternates:{count:1},budget:{max_observed_tokens:110}})});
    await processRun(run,{home:f.home,worker:async x=>{
      assert.equal(x.alternate,undefined);
      await edit('export const add=(a,b)=>a*b;')(x);
      return {code:0,usage};
    }});
    assert.equal(run.attempts.length,1);
    assert.equal(run.status,expected,run.reason);
  }
});

test('Drafts target new boundaries while preserving the file interface for other workers', () => {
  const prompt=draftPrompt(goal,{direct:true,retained:23});
  assert.match(prompt,/replay 23 earlier cases/);
  assert.match(prompt,/direct and indirect refusal/);
  assert.match(prompt,/change only the person or scope/);
  assert.match(draftPrompt(goal),/cstack-checks\.json/);
});

test('Long drivers cannot hide a lost case. The prompt omits private input and never mutates the proof', () => {
  const task={id:'T',title:goal,criteria:['AC1']};
  const item={id:'secret',stdin:'sensitive-input',expect_json:1};
  const c={...probe,required:true,argv:['node','-e','x'.repeat(12000)],cases:[item]};
  const detail={id:item.id,pass:true,exit_code:0};
  const run={attempts:[{task_id:'T',after:'v1'}],thread_id:'one',snapshot:{source_digest:'v1'},
    contract:{schema_version:3,type:'FIX',goal,criteria:[c],implementation_paths:[]},
    baseline:{AC1:{status:'PASS',details:[detail]}},
    results:{AC1:{status:'FAIL',details:[{...detail,pass:false,diagnostic:'Expected 1; observed 2'}]}}};
  const frozen=structuredClone(run);
  const p=promptFor(run,task,{text:'',files:[]});
  assert.match(p,/REGRESSION AC1\/secret.*Expected 1; observed 2/);
  assert.doesNotMatch(p,/sensitive-input/);
  assert.ok(Buffer.byteLength(p)<3000);
  assert.deepEqual(run,frozen);
  assert.ok(!p.includes(goal));
  for (const extra of [{thread_id:null},{snapshot:{source_digest:'changed'}}]) {
    const fresh=promptFor({...run,...extra},task,{text:'',files:[]});
    assert.ok(fresh.includes(goal));
  }
});
