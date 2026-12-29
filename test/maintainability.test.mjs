import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import {assessMaintainability, compareDesigns, requireDesignReview} from '../bench/fc.mjs';
import {hash} from '../src/util.mjs';

// This test uses only local literals. Production replays run in the isolated grader.
const parse=process.env.CSTACK_PARSER ? createRequire(import.meta.url)(process.env.CSTACK_PARSER).parse : undefined;
const requiresParser={skip:parse?false:'Set CSTACK_PARSER to an absolute TypeScript-aware Babel parser path'};
const unchanged=async s=>({outcome:'SURVIVED',source:hash(s)});
const assess=(source,base='',replay=unchanged)=>assessMaintainability({source,base,parse,replay});
test('design evidence is separate from correctness and cannot decide a tie by size',async()=>{
  const a={fixture:'same',status:'PASS',hidden:true,artifact:'x',quality:{base:'entry',artifact:'x',status:'NO_SIGNAL'},lines:900};
  const b={...a,lines:1,artifact:'y',quality:{base:'entry',artifact:'y',status:'REVIEW'}};
  assert.equal(compareDesigns(a,b),'REVIEW_RIGHT');
  assert.equal(compareDesigns(b,a),'REVIEW_LEFT');
  assert.equal(compareDesigns(a,{...a,lines:1}),'NO_PREFERENCE');
  assert.equal(compareDesigns(b,b),'NO_PREFERENCE');
  for(const invalid of [{status:'FAIL'},{artifact:'drift'},{hidden:false},{fixture:'different'},{quality:null},
    {quality:{...b.quality,status:'INCONCLUSIVE'}},{quality:{...b.quality,base:'other'}}])
    assert.equal(compareDesigns(a,{...b,...invalid}),'INCOMPARABLE');
  assert.equal((await assess('same','same')).status,'UNCHANGED');
  assert.equal((await assess('x'.repeat(262145))).status,'INCONCLUSIVE');
});
test('a checkbox cannot waive findings, mismatched explanations or unknown evidence',()=>{
  const q={status:'REVIEW',findings:[{id:'a'},{id:'b'}]};
  const item={id:'a',reason:'Caller requires a snapshot',evidence:'contract `4, copy test'};
  const good={rationale:'Pinned caller contract',retained:[item,{...item,id:'b'}]};
  assert.doesNotThrow(()=>requireDesignReview(q,good));
  for(const d of [{noUnnecessaryChanges:true},{}, {...good,retained:[]},{...good,retained:[item,item]},
    {...good,retained:[item,{...item,id:'b',evidence:''}]}])assert.throws(()=>requireDesignReview(q,d));
  assert.throws(()=>requireDesignReview({...q,status:'INCONCLUSIVE'},good));
});
test('no penalty for formatting, comments, inherited machinery, sharing, error handling or an actual policy',requiresParser,async()=>{
  const old='function f(x){return JSON.parse(JSON.stringify(x));}';
  for(const src of [
    'const doc="new Set(xs).has(x)"; // JSON.parse(JSON.stringify(x))',
    'function f(x){const seen=new Set(x);return seen.has(1)&&seen.has(2);}',
    'function f(x){try{return x()}catch(e){throw new Error("failed",{cause:e})}}',
    'function f(x){try{return x()}catch(e){throw e}finally{cleanup()}}',
    'function f(x){const a=q=>one(q);return a(x)}',
    'function f(x){class Rule{read(q){return q.trim()}} return new Rule().read(x)}',
    'function f(x){return x ? compute(x) : compute(-x)}',
    'function f(x){return x.filter(y=>y).length > 1}',
    'function f(x){return x.map(y=>y).join(",")}',
    'function f(x){return new Map([["a",x],["b",1]]).get("a")}',
  ])assert.equal((await assess(src)).status,'NO_SIGNAL',src);
  assert.equal((await assess('\n// longer\n'+old.replace('return ','return  /* copy */ '),old)).status,'NO_SIGNAL');
  const original=await assess(old),pretty=await assess('\n\n// example\n'+old);
  assert.equal(original.findings[0].kind,pretty.findings[0].kind);
  assert.equal(original.status,'REVIEW');
});
test('a changed outcome protects work that looks disposable',requiresParser,async()=>{
  const run=s=>JSON.stringify(runInNewContext(s,{}, {timeout:1000}));
  const cases=[
    'const x={n:1};const y=JSON.parse(JSON.stringify(x));y.n=2;x.n',
    'let visits=0;[1,2,3].map(x=>{visits++;return x>0}).some(Boolean);visits',
    'let visits=0;[1,2,3].filter(x=>{visits++;return x>0}).length>0;visits',
    'const xs=[1,,3];xs.filter(x=>x>0).length===xs.length',
    'const letters="abc";new Set(letters).has("ab")',
    'let reads=0;const policy={get selected(){reads++;return true}};const r=policy.selected?1:1;[r,reads]',
    'const list=[{rows:[true]},{get rows(){seen++;return []}}];let seen=0;list.flatMap(x=>x.rows).some(b=>b);seen'
  ];
  for(const source of cases){
    const active=run(source);
    const q=await assess(source,'',async s=>({source:hash(s),outcome:run(s)===active?'SURVIVED':'CHANGED'}));
    assert.equal(q.status,'NO_SIGNAL',source);
    assert.deepEqual(q.attempts.map(x=>x.proof.outcome),['CHANGED'],source);
  }
});
test('invalid syntax, missing replay, stale observations and excess hypotheses abstain',requiresParser,async()=>{
  const code='function f(x){return new Set(x).has(1)}';
  for(const replay of [()=>{throw Error('execution failed')},()=>undefined,()=>({outcome:'SURVIVED',source:'other'})])
    assert.equal((await assess(code,'',replay)).status,'INCONCLUSIVE');
  assert.equal((await assess('function x(')).status,'INCONCLUSIVE');
  assert.equal((await assess('JSON.parse(JSON.stringify(xs));'.repeat(5))).status,'INCONCLUSIVE');
});
