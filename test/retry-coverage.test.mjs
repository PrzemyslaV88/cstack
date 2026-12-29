import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { beginRun, processRun, promptFor } from '../src/core.mjs';
import { draftPrompt } from '../src/fix.mjs';
import { buildContext } from '../src/context.mjs';
import { normalizeContract } from '../src/contracts.mjs';
import { fixture, contract, probe, scriptedUsage } from './helpers/fixture.mjs';

const evidence = { schema_version:3, context:{policy:'evidence-v1'} };
const task = {id:'T', title:'Check addition', criteria:['AC1']};

test('Both draft formats and both repair schemas ask for stable behavior checks within scope', () => {
  for (const direct of [true,false]) {
    const p = draftPrompt(task.title,{direct});
    assert.match(p,/descriptive ID/);
    assert.match(p,/only the requested public behavior/);
    assert.match(p,/Vary one input/);
  }
  for (const schema_version of [2,3]) {
    const prompt = type => promptFor({contract:contract({type,schema_version,implementation_paths:[]}),
      attempts:[],results:{},baseline:{}},task,{text:'',files:[]});
    assert.match(prompt('FIX'),/When tests are in scope.*standalone regression test.*fails by assertion.*requested public behavior/);
    assert.doesNotMatch(prompt('INVESTIGATE'),/add a regression test/);
  }
});

test('A correction pairs a failure with a measured working case without revealing private examples', () => {
  const ids = [...Array.from({length:8},(_,i)=>'other-'+i),'refund-blocked','refund-allowed','refund-unknown'];
  const cases = ids.map(id=>({id,stdin:'private-input',expect_json:'private-output'}));
  const proof = (failing=false) => ({AC1:{status:failing?'FAIL':'PASS',details:ids.map(id=>({
    id,pass:!(failing && id==='refund-blocked'),exit_code:id==='refund-unknown'?1:0,
    diagnostic:failing && id==='refund-blocked'?'Expected false, observed true':'private-output'
  }))}});
  const run = {contract:contract({...evidence,criteria:[{...probe,required:true,cases}],implementation_paths:[]}),
    attempts:[{task_id:task.id}],results:proof(true),baseline:proof()};
  const before = structuredClone(run);
  const p = promptFor(run,task,{files:[],text:''});
  assert.match(p,/REGRESSION AC1\/refund-blocked/);
  const keep = p.split('\n').find(l=>l.startsWith('Keep passing:'));
  assert.match(keep,/^Keep passing: AC1\/refund-allowed/);
  assert.equal(keep.split(', ').length,6);
  assert.doesNotMatch(p,/private-input|private-output|refund-unknown/);
  assert.deepEqual(run,before);
});

test('A retry shows the changed decision deep in a file, then rechecks every case against the fix',async t=>{
  const prefix='// unrelated\n'.repeat(115);
  const f=await fixture(t,{'calc.mjs':prefix+'export const add=(a,b)=>a-b;\n'});
  const cases=[...probe.cases,{id:'zero',stdin:'[4,0]',expect_json:4}];
  const r=await beginRun({...f,contract:contract({...evidence,criteria:[{...probe,cases}]})});
  const messages=[];
  await processRun(r,{home:f.home,worker:async ({run,prompt})=>{
    messages.push(prompt);
    const body=messages.length===1?'b===0?0:a+b':'a+b';
    await writeFile(join(run.worktree,'calc.mjs'),prefix+'export const add=(a,b)=>'+body+';\n');
    return {code:0,...scriptedUsage,thread_id:'worker'};
  }});
  assert.equal(r.status,'VERIFIED',r.reason);
  assert.equal(messages.length,2);
  assert.doesNotMatch(messages[0],/last-edit lines/);
  assert.match(messages[1],/last-edit lines 116/);
  assert.match(messages[1],/116\| export const add=.*b===0/);
  assert.match(messages[1],/REGRESSION AC1\/zero/);
  assert.doesNotMatch(messages[1],/File "check.mjs"/);
  const context=JSON.parse(await readFile(r.attempts[1].context_artifact,'utf8'));
  assert.ok(context.bytes<=16000 && context.manifest.every(m=>m.emitted_bytes<=2000));
  assert.ok(Buffer.byteLength(messages[1])<=32000);
  assert.deepEqual(r.results.AC1.details.map(d=>d.pass),[true,true,true]);
});

test('Missing old source falls back to normal excerpts and respects disabled context and exclusions',async t=>{
  const f=await fixture(t,{'.env':'SECRET=never'});
  const retry={before:join(f.root,'missing'),after:f.repo,paths:['calc.mjs','.env']};
  const c=normalizeContract(contract(evidence));
  const a=await buildContext(f.repo,c,{retry});
  assert.match(a.text,/a-b/);
  assert.doesNotMatch(a.text,/SECRET|last-edit/);
  for(const policy of ['filename-v1','none']){
    const b=await buildContext(f.repo,{...c,context:{policy}},{retry});
    assert.equal(b.text,'');
  }
});
