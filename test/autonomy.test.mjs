import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {contract,fixture,probe,correct,scriptedUsage} from './helpers/fixture.mjs';
import {fixDraft,fixApprove,draftPrompt,DRAFT_FILE} from '../src/fix.mjs';
import {normalizeContract} from '../src/contracts.mjs';
import {compareDomain} from '../src/challenges.mjs';
import {renderResult} from '../src/cli-output.mjs';

const project=t=>fixture(t,{'package.json':'{"type":"module"}',
  'tests/ok.test.mjs':"import test from 'node:test';test('existing',()=>{});",
  'rule.mjs':'export const allowed=()=>false;\n'});
const goal='Fix addition and preserve zero';
const json=JSON.stringify({criteria:[{...probe,cases:[...probe.cases,{id:'zero',stdin:'[8,0]',expect_json:8}]}]});
const reply=draft_json=>({code:0,usage:[{input_tokens:40,output_tokens:10}],draft_json});
const unused=()=>assert.fail('unexpected worker');

test('Repair one broken draft, keep every expectation and charge both turns through separate approval',async t=>{
  const f=await project(t);
  for(const direct of [true,false]){
    let calls=0;
    const plan=await fixDraft({...f,goal,draftWorker:async({run,prompt,timeoutMs})=>{
      assert.ok(timeoutMs<=600000);
      if(++calls===2)assert.match(prompt,/only the JSON syntax/);
      const body=calls===1?json.slice(0,-2):json;
      if(direct)return reply(body);
      await writeFile(join(run.worktree,DRAFT_FILE),body);
      return {code:0,usage:reply().usage};
    }});
    assert.equal(calls,2);
    assert.equal(plan.draft_tokens,100);
    assert.equal(plan.cases.length,3);
    const result=await fixApprove(plan.id,{home:f.home,fixWorker:correct});
    assert.equal(result.status,'VERIFIED',result.reason);
    assert.equal(result.draft_turns,2);
    assert.equal(result.total_tokens,100);
  }
});

test('A fenced object is parsed locally. A second malformed response or changed answer stops',async t=>{
  const f=await project(t);
  const plan=await fixDraft({...f,goal,draftWorker:async()=>reply('```json\n'+json+'\n```')});
  assert.equal(plan.draft_turns,1);
  for(const second of [json.slice(0,-1),json.replace('"expect_json":6','"expect_json":2'),json.replace('"expect_json":6','"expect_json":[6]')]){
    let calls=0;
    await assert.rejects(fixDraft({...f,goal,yes:true,fixWorker:unused,draftWorker:async()=>reply(++calls===1?json.slice(0,-2):second)}),
      {code:'DRAFT_FAILED',message:/100 draft tokens/});
    assert.equal(calls,2);
  }
});

test('Missing usage, cancellation and worker failure cannot trigger another draft',async t=>{
  const f=await project(t);
  for(const mode of ['unknown','cancel','failed']){
    const abort=new AbortController();
    let calls=0;
    await assert.rejects(fixDraft({...f,goal,yes:true,signal:abort.signal,fixWorker:unused,draftWorker:async()=>{
      calls++;
      if(mode==='cancel')abort.abort();
      return mode==='unknown'?{code:0,draft_json:'{'}:{...reply('{'),code:mode==='failed'?1:0};
    }}),{code:mode==='unknown'?'USAGE_UNRESOLVED':'DRAFT_FAILED'});
    assert.equal(calls,1);
  }
});

const domain=[[0,23],[0,23],[0,23],'boolean'];
const batch={...probe,text:'Check start before end',domain,argv:['node','--input-type=module','-e',
  "import {allowed} from './rule.mjs';import {readFileSync} from 'node:fs';console.log(JSON.stringify(JSON.parse(readFileSync(0,'utf8')).map(x=>allowed(...x))))"],
  cases:[{id:'earlier',stdin:'[[1,3,4,false]]',expect_json:[true]},{id:'later',stdin:'[[1,4,3,false]]',expect_json:[false]}]};
const runRule=(f,c,expr)=>fixDraft({...f,goal:'Only edit rule.mjs. Accept earlier starts.',yes:true,
  draftWorker:async()=>reply(JSON.stringify({criteria:[c]})),fixWorker:async({run})=>{
    await writeFile(join(run.worktree,'rule.mjs'),'export const allowed='+expr+';\n');
    return {code:0,...scriptedUsage};
  }});

test('Every combination agrees for a redundant comparison. A real boundary difference still needs review',async t=>{
  const f=await project(t);
  const same=await runRule(f,batch,'(h,s,e,u)=>s===e?false:s<e');
  assert.equal(same.status,'VERIFIED',same.reason);
  const trial=same.confidence.challenge.trials[0];
  assert.equal(trial.status,'EQUIVALENT_ON_DOMAIN');
  assert.equal(trial.domain.inputs,27648);
  assert.match(renderResult(same),/27648 combinations/);
  const different=await runRule(f,batch,'(h,s,e,u)=>s<e');
  assert.equal(different.status,'NEEDS_MANUAL_VERIFICATION',different.reason);
  assert.deepEqual(different.confidence.challenge.trials[0].domain.difference,[0,0,0,false]);
  assert.match(different.reason,/differing input/);
});

test('Finite domains are bounded and frozen. No partial or malformed measurement gives equivalence',async()=>{
  const normalize=d=>normalizeContract(contract({schema_version:3,criteria:[{...batch,domain:d}]}));
  for(const d of [[],[[2,1]],[[1,40000]],['bool'],[[0,1.5]]])assert.throws(()=>normalize(d));
  const d=[[0,1]],c=normalize(d).criteria[0];
  d[0][1]=7;
  assert.deepEqual(c.domain,[[0,1]]);
  c.cases=[{stdin:'[[0],[1]]',expect_json:[false,true]}];
  for(const bad of [{code:1},{truncated:true},{timedOut:true},{stdout:'[]'},{stdout:'bad'},{stdout:'[false,false]'}]){
    const runner={execute:async(_,opts)=>({code:0,stdout:'[false,true]',...(opts.cwd==='after'?bad:{})})};
    assert.equal(await compareDomain([c],runner,'before','after',Date.now()+1000),undefined);
  }
  const runner={execute:unused};
  assert.equal(await compareDomain([c],runner,'before','after',0),undefined);
  assert.equal(await compareDomain([c,{...c,argv:['other']}],runner,'before','after',Infinity),undefined);
});

test('One surviving edit is advisory with contrasting cases that catch another change. All surviving still blocks',async t=>{
  const f=await project(t);
  const criterion={...probe,text:'Accept the exact word',argv:['node','--input-type=module','-e',
    "import {allowed} from './rule.mjs';import {readFileSync} from 'node:fs';console.log(allowed(readFileSync(0,'utf8')))"],
    cases:[{id:'valid',stdin:'pay',expect_json:true},{id:'other',stdin:'refund',expect_json:false}]};
  const expr='s=>/^pay$/.test(s)';
  const weak=await runRule(f,criterion,expr);
  assert.equal(weak.status,'NEEDS_MANUAL_VERIFICATION');
  criterion.cases.push({id:'prefix',stdin:'repay',expect_json:false});
  const mixed=await runRule(f,criterion,expr);
  assert.equal(mixed.status,'VERIFIED',mixed.reason);
  assert.equal(mixed.confidence.level,'LIMITED');
  assert.deepEqual(mixed.confidence.challenge.trials.map(t=>t.status),['DETECTED','SURVIVED']);
  assert.match(renderResult(mixed),/SURVIVED/);
});

test('Complex requests carry action, subject, exceptions and order into check design',()=>{
  for(const direct of [true,false]){
    const prompt=draftPrompt('Send the parcel unless cancelled',{direct});
    assert.match(prompt,/action, subject, exclusions and precedence/);
    assert.match(prompt,/Swap clause order/);
  }
});
