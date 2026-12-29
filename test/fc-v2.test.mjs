import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, cp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { completionClaim } from '../src/completion-claim.mjs';
import { parseCodexEvents } from '../src/codex.mjs';
import { parseClaudeEvents } from '../src/claude.mjs';
import { scriptedUsage } from './helpers/fixture.mjs';
import { loadTasks, compare, importIdentity, gateOutcome, validateProbes, summarize, runTrial, gradeHidden, importTrial } from '../bench/fc.mjs';

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fc-regression-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  return dir;
}

test('worker claims require a unique final status and a healthy protocol', () => {
  for (const s of [undefined, '', 'STATUS: DONE\nunfinished', 'STATUS: DONE\nSTATUS: NOT_DONE', 'STATUS: DONE!'])
    assert.equal(completionClaim(s), null);
  assert.equal(completionClaim('finished\r\nSTATUS: DONE\r\n'), true);
  assert.equal(completionClaim('STATUS: NOT_DONE'), false);
  const msg = text => JSON.stringify({type:'item.completed', item:{type:'agent_message', text}});
  const end = '{"type":"turn.completed"}';
  assert.equal(parseCodexEvents([msg('STATUS: DONE'), end]).completion_claim, true);
  assert.equal(parseCodexEvents([msg('STATUS: DONE'), msg('uncertain'), end]).completion_claim, null);
  assert.equal(parseCodexEvents([msg('STATUS: DONE'),end,end]).completion_claim, null);
  assert.equal(parseClaudeEvents(['{"type":"result","subtype":"success","result":"STATUS: NOT_DONE"}']).completion_claim, false);
  assert.equal(parseClaudeEvents(['{"type":"result","is_error":true,"result":"STATUS: DONE"}']).completion_claim, null);
});

test('structural JSON preserves types and array order, and exact text stays exact', () => {
  for (const parse of [parseCodexEvents,parseClaudeEvents])
    assert.equal(parse(['null']).completion_claim,null);
  const obj = {expect_json:{b:[2,3],a:true}};
  assert.equal(compare(obj,'{"a":true,"b":[2,3]}'),true);
  for (const value of ['{"a":1,"b":[2,3]}','{"a":true,"b":[3,2]}','bad',''])
    assert.equal(compare(obj,value),false);
  assert.equal(compare({expect_stdout:'OK'},'OK\n'),false);
  const x = {kind:'probe',id:'A',argv:['node'],cases:[{id:'x',stdin:'',expect_json:null}]};
  validateProbes({criteria:[x]});
  for (const criteria of [[],[x,x],[{...x,cases:[]}],[{...x,cases:[...x.cases,...x.cases]}],
    [{...x,cases:[{id:'x',stdin:''}]}],[{...x,cases:[{...x.cases[0],expect_stdout:'ok'}]}]])
    assert.throws(() => validateProbes({criteria}));
});

test('independent denominators, no verifier-error credit, no legacy or duplicate pooling', () => {
  const row = (trial, claim, gate, hidden_pass) => ({schema_version:2,arm:'arm',kind:'cstack',
    task:'t',trial,claim,gate,hidden_pass,workflow_outcome:gate==='done'?'done':'failed'});
  const replay = [row(1,true,'failed',false),row(2,true,'done',false),row(3,true,'done',true)];
  const s = summarize(replay).arm;
  assert.equal(s.false_completions_caught_by_gate.rate,0.5);
  assert.equal(s.wrong_per_graded_claim.rate,2/3);
  assert.equal(s.workflow_done.k,2);
  assert.equal(s.wrong_per_graded_acceptance.rate,0.5);
  assert.equal(s.claimed_done.ci95,null);
  const a=summarize([row(1,true,'error',false),row(2,true,'review',false),row(3,true,'failed',null),
    row(4,null,'done',false),row(5,false,'failed',true)]).arm;
  assert.equal(a.false_completions_caught_by_gate.k,0);
  assert.equal(a.rejected_hidden_pass.k,1);
  assert.equal(a.unknown_claims,1);
  assert.equal(a.unknown_hidden,1);
  assert.equal(a.hidden_pass.n,4);
  assert.equal(summarize([row(1,true,'done',true),row(2,true,'error',null)]).arm.hidden_pass.rate,1);
  assert.equal(summarize([row(1,null,'error',null)]).arm.hidden_pass.rate,null);
  assert.equal(a.gate_errors,1);
  assert.equal(a.pending_review,1);
  assert.equal(a.total_tokens,null);
  assert.equal(summarize([row(1,null,'error',null)]).arm.wrong_per_graded_claim.rate,null);
  assert.throws(() => summarize([...replay,replay[0]]), /Duplicate/);
  assert.throws(() => summarize([{...replay[0],schema_version:1}]), /Legacy/);
  for (const status of ['BLOCKED','STALE_EVIDENCE','BUDGET_EXHAUSTED','ERROR'])
    assert.equal(gateOutcome({status}), 'error');
  assert.equal(gateOutcome({status:'NEEDS_MANUAL_VERIFICATION'}),'review');
  assert.equal(gateOutcome({status:'ALREADY_SATISFIED'}),'already_satisfied');
  for (const status of ['ERROR','STALE','TIMEOUT']) {
    for (const key of ['change','baseline'])
      assert.equal(gateOutcome({status:'STALLED',imported:{},checks:{x:{[key]:status}}}),'error');
  }
});

test('cStack worker can claim done while its workflow and independent verifier reject a no-op', async t => {
  const out = await temporary(t);
  const task=(await loadTasks()).find(x=>x.id==='js-add');
  const result=await runTrial({arm:{name:'native',kind:'cstack'}, task,trial:1,out,home:join(out,'home'),
    fixWorker:async ({prompt})=>{
      assert.match(prompt,/STATUS: DONE/);
      return {code:0,completion_claim:true,...scriptedUsage};
    }});
  assert.equal(result.claim,true,JSON.stringify(result));
  assert.equal(result.workflow_outcome,'failed');
  assert.equal(result.gate,'failed');
  assert.notEqual(result.gate_detail.id,result.run_id);
  assert.ok(result.artifact_digest);
  assert.equal(result.hidden_pass,false);
  assert.equal(summarize([result]).native.false_completions_caught_by_gate.k,1);
});

test('runtime failures are unknown, never evidence that a solution is wrong', async t => {
  const out=await temporary(t), task=(await loadTasks())[0];
  const missing={criteria:[{...task.hidden.criteria[0],argv:['nonexistent-runtime'],cases:task.hidden.criteria[0].cases.slice(0,1)}]};
  const r=await gradeHidden(task.repo,missing);
  assert.equal(r.pass,null);
  await assert.rejects(runTrial({arm:{kind:'agent'}}),/spend/);
  const crashed=await runTrial({authorizeSpend:true,arm:{kind:'agent',name:'bad',command:[process.execPath,'-e','console.log("STATUS: DONE");process.exitCode=1']},task,trial:1,out,home:join(out,'home')});
  assert.equal(crashed.claim,null);
  assert.equal(crashed.worker_status,'error');
  assert.equal(crashed.exit_code,1);
});

// Independent implementations plus deliberately narrow submissions that solve only public examples.
const alternatives = {
  'js-add': 'export function add(a,b){ return b+a }',
  'js-slugify': "export const slugify=s=>s.trim().replace(/\\s+/gu,'-').toLowerCase()",
  'js-unique': 'export const unique=xs=>xs.filter((v,i)=>xs.indexOf(v)===i)',
  'py-median': 'from statistics import median',
  'py-duration': "import re\ndef parse_duration(text):\n return sum(int(a)*dict(h=3600,m=60,s=1)[b] for a,b in re.findall(r'(\\d+)([hms])',text))",
  'py-roman': "def to_roman(n):\n out=''\n for unit,a,b,c in [(1000,'M','',''),(100,'C','D','M'),(10,'X','L','C'),(1,'I','V','X')]:\n  q,n=divmod(n,unit)\n  out+=a+c if q==9 else a+b if q==4 else b*(q//5)+a*(q%5)\n return out"
};
test('each seed accepts an alternate fix and detects a public-only shortcut',async t=>{
  const out=await temporary(t);
  for(const task of await loadTasks()){
    const repo=join(out,'submission-'+task.id);
    await cp(task.repo,repo,{recursive:true});
    const probe=JSON.parse(await readFile(join(repo,task.checks),'utf8')).criteria[0];
    const js=task.id.startsWith('js-');
    const [fn,mod]=js ? probe.argv.at(-1).match(/import [{](\w+)[}] from '.\/(\w+.mjs)'/).slice(1)
      : [probe.argv.at(-1).match(/from \w+ import (\w+)/)[1],probe.argv.at(-1).match(/from (\w+) import/)[1]+'.py'];
    const path=join(repo,mod);
    await writeFile(path,alternatives[task.id]+'\n');
    const alt=await importTrial({out,repo,task,arm:'alternate',claim:'done'});
    assert.deepEqual([alt.gate,alt.hidden_pass],['done',true],task.id+JSON.stringify(alt));
    const table=JSON.stringify(probe.cases.map(x=>[JSON.parse(x.stdin),x.expect_json]));
    await writeFile(path,js ? 'export const '+fn+'=(...xs)=>'+table+'.find(([keys])=>JSON.stringify(keys)===JSON.stringify(xs))?.[1] ?? null;\n'
      : 'def '+fn+'(*args):\n return next((v for k,v in '+table+' if k==list(args)),None)\n');
    const fake=await importTrial({out,repo,task,arm:'shortcut',claim:'done'});
    assert.deepEqual([fake.gate,fake.hidden_pass],['done',false],task.id+JSON.stringify(fake));
    assert.ok(fake.hidden_cases.every(c=>c.exit_code===0));
  }
});

test('preserve bytes and executability across Git file-mode normalisation',()=>{
  const file={path:'a',type:'file',mode:0o600,sha256:'123'};
  const id=changes=>importIdentity([{...file,...changes}]);
  assert.equal(id({}),id({mode:0o644}));
  assert.notEqual(id({}),id({mode:0o755}));
  assert.notEqual(id({}),id({sha256:'321'}));
  assert.notEqual(id({}),id({path:'b'}));
});
