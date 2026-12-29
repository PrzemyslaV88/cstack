import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture,probe,scriptedUsage,correct} from './helpers/fixture.mjs';
import {DRAFT_FILE,fixDraft,fixApprove,draftPrompt} from '../src/fix.mjs';
import {beginRun,processRun,promptFor} from '../src/core.mjs';
import {verifyChange} from '../src/verify.mjs';
import * as verification from '../src/verification.mjs';

const saved={id:'saved',stdin:'[8,0]',expect_json:8};
const mixed={...probe,cases:[probe.cases[0],saved,probe.cases[1]]};
const goal='Correct addition without breaking zero';
const broken='export const add=(a,b)=>b===0?0:a+b;\n';
const project=t=>fixture(t,{'package.json':'{"scripts":{"test":"node --test"}}',
  'tests/sample.test.mjs':"import test from 'node:test';test('example',()=>{});"});
const draft=criteria=>async({run})=>{
  await writeFile(join(run.worktree,DRAFT_FILE),JSON.stringify({criteria}));
  return {code:0,...scriptedUsage};
};
test('An all-red automatic draft stops before repair, even with --yes or a green test suite',async t=>{
  const f=await project(t);
  let calls=0;
  const result=await fixDraft({...f,goal,yes:true,draftWorker:draft([probe]),
    fixWorker:async x=>{calls++;return correct(x);}});
  assert.equal(calls,0);
  assert.equal(result.stage,'checks');
  assert.match(result.reason,/already passes/);
  assert.equal(JSON.parse(await readFile(result.plan)).ready,false);
  await assert.rejects(fixApprove(result.id,{home:f.home,fixWorker:correct}),{code:'PLAN_NOT_READY'});
});
test('A renamed copy of an input cannot serve as its own preservation control',async t=>{
  const f=await project(t);
  const result=await fixDraft({...f,goal,draftWorker:draft([{...probe,cases:[probe.cases[0],
    {...probe.cases[0],id:'opposite',expect_json:2}]}])});
  assert.equal(result.stage,'checks');
  assert.match(result.reason,/same input/);
});
test('A distinct preservation case may sit in another required probe. User-specified checks keep their contract',async t=>{
  const f=await project(t);
  const split=await fixDraft({...f,goal,draftWorker:draft([probe,{...probe,id:'HISTORY',cases:[saved,{id:'prev',stdin:'[9,0]',expect_json:9}]}])});
  assert.equal(split.stage,'approve',split.reason);
  const checks=join(f.root,'checks.json');
  await writeFile(checks,JSON.stringify({criteria:[probe]}));
  const result=await fixDraft({...f,goal,checks});
  assert.equal(result.stage,'approve',result.reason);
});
test('FAIL to FAIL on the same probe identifies both rescued cases and the broken promise',async t=>{
  const f=await fixture(t);
  const checks=join(f.root,'checks.json');
  await writeFile(checks,JSON.stringify({goal,criteria:[mixed]}));
  await writeFile(join(f.repo,'calc.mjs'),broken);
  const r=await verifyChange({...f,checks});
  assert.equal(r.outcome,'failed');
  assert.equal(r.checks.AC1.baseline,'FAIL');
  assert.equal(r.checks.AC1.change,'FAIL');
  assert.deepEqual(r.probe_changes.map(c=>[c.id,c.change]),[
    ['positive','FIXED'],['saved','REGRESSION'],['negative','FIXED']]);
});
test('A second attempt gets the regression by case ID and still faces every original check',async t=>{
  const f=await fixture(t),prompts=[];
  const run=await beginRun({...f,contract:{schema_version:3,type:'FIX',goal,criteria:[mixed],attempt_limit:2}});
  await processRun(run,{home:f.home,worker:async x=>{
    prompts.push(x.prompt);
    if(prompts.length===2)return correct(x);
    await writeFile(join(x.run.worktree,'calc.mjs'),broken);
    return {code:0,...scriptedUsage};
  }});
  assert.equal(run.status,'VERIFIED',run.reason);
  assert.equal(prompts.length,2);
  assert.match(prompts[1],/REGRESSION AC1\/saved/);
  assert.ok(prompts[1].indexOf('REGRESSION AC1/saved')<prompts[1].indexOf('Command:'));
  assert.deepEqual(run.results.AC1.details.map(d=>d.pass),[true,true,true]);
});
test('No invented regression for missing, stale, failed execution or partial evidence',()=>{
  const run={contract:{criteria:[{...mixed,required:true}]},baseline:{},results:{}};
  const pass={id:'saved',pass:true,exit_code:0},miss={...pass,pass:false};
  run.baseline.AC1={status:'FAIL',details:[pass]};
  for(const status of ['STALE','NOT_RUN','ERROR','FAIL']){
    run.results.AC1={status,details:[status==='FAIL'?{...miss,exit_code:1}:miss]};
    assert.ok(verification.probeChanges(run).every(c=>c.change==='UNMEASURED'));
  }
  run.results.AC1={status:'FAIL',details:[miss]};
  assert.deepEqual(verification.probeChanges(run).map(x=>x.change),['UNMEASURED','REGRESSION','UNMEASURED']);
});
test('Draft and worker instructions cover interactions, duplicate paths and useful safeguards',()=>{
  assert.match(draftPrompt(goal),/interaction/);
  const task={id:'main',title:goal,criteria:['AC1']};
  for(const schema_version of [2,3]){
    const contract={goal,schema_version,type:'FIX',criteria:[mixed],implementation_paths:[]};
    const p=promptFor({contract,attempts:[],results:{},baseline:{}},task,{files:[],text:''});
    assert.match(p,/same rule/);assert.match(p,/ownership/);
    assert.ok(Buffer.byteLength(p)<=32000);
  }
});

test('A malformed response alongside a good case is not evidence of the requested failure',async t=>{
  const f=await project(t);
  const bad={...mixed,argv:['node','-e',"const x=require('node:fs').readFileSync(0,'utf8');console.log(x==='[8,0]'?'8':'not-json')"]};
  const result=await fixDraft({...f,goal,draftWorker:draft([bad])});
  assert.equal(result.stage,'checks');
  assert.match(result.reason,/malformed/);
  assert.deepEqual(result.cases.map(c=>c.fails_today),[null,false,null]);
  const checks=join(f.root,'checks.json');
  await writeFile(checks,JSON.stringify({goal,criteria:[bad]}));
  await writeFile(join(f.repo,'calc.mjs'),broken);
  const r=await verifyChange({...f,checks});
  assert.equal(r.baseline_reproduced,false);
  assert.equal(r.outcome,'failed');
  assert.deepEqual(r.probe_changes.map(c=>c.change),['UNMEASURED','PRESERVED','UNMEASURED']);
});
test('An optional green case cannot protect an all-failing required draft',async t=>{
  const f=await project(t);
  const result=await fixDraft({...f,goal,draftWorker:draft([probe,{...probe,id:'EXTRA',required:false,cases:[saved,{id:'zero',stdin:'[0,0]',expect_json:0}]}])});
  assert.equal(result.stage,'checks');
  assert.match(result.reason,/already passes/);
});
