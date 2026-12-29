import test from 'node:test';
import assert from 'node:assert/strict';
import {hash,digestOf} from '../src/util.mjs';
import {analyse,trace,classify,comparePaths,footprint} from '../bench/evolution.mjs';

const plan={id:'sample',suite:hash('requirements'),alternate:false,database:false,
  starts:{left:hash('L'),right:hash('R')},base:[{name:'original',count:1}],
  changes:['one','two','three'].map(name=>({name,count:1}))};

// A tiny controller double. Real fixtures supply a pinned TypeScript parser.
const parse=text=>({tokens:Array.from(text,(_,start)=>({start,end:start+1,type:{label:'word'}})),program:{body:[]}});
function check(source,round){
  const failures=[];
  const results=plan.base.concat(plan.changes.slice(0,round)).map(({name},i)=>{
    const pass=i?source.includes(String(i)):!source.includes('!');
    if(!pass) failures.push({name,j:0});
    return {name,observed:hash(String(pass)),passed:[pass]};
  });
  return {id:plan.id,suite:plan.suite,alternate:false,round,bundle:hash('file'+source),
    source:hash(source),results,failures,pg:null};
}
const run=(side='left',opts={})=>trace({plan,side,start:side==='left'?'L':'R',parse,check,
  edit:({current,round})=>current+round,...opts});
function reseal({digest,...record}){
  return {...record,digest:digestOf(record)};
}

test('Cumulative evidence distinguishes old failures, new misses and both',()=>{
  for(const [code,status] of [['L12','PASS'],['L2','REGRESSION'],['L1','NEW_MISS'],['L!','BOTH']])
    assert.equal(classify(plan,check(code,2),2,hash(code)).status,status);
});
test('Missing, reordered, malformed and stale evidence is unavailable',()=>{
  for(const change of [
    g=>g.results.pop(),g=>g.results.reverse(),g=>g.results[0].passed.push(true),
    g=>g.results[0].passed[0]='true',g=>g.results[0].passed[0]=false,
    g=>g.results[1].name='original',g=>g.results[0].observed='',
    g=>g.source=hash('other'),g=>g.round=1,g=>g.suite=hash('new'),
    g=>g.id='other',g=>g.alternate=true,g=>g.bundle=null,g=>g.failures.push({name:'one',j:0})
  ]){
    const g=check('L12',2);change(g);
    assert.throws(()=>classify(plan,g,2,hash('L12')));
  }
  assert.throws(()=>classify({...plan,database:true},check('L',0),0,hash('L')));
  assert.throws(()=>classify({...plan,changes:[...plan.changes,...plan.changes]},check('L',0),0,hash('L')));
});
test('Actual failed edit counts even when fixed. Prior bytes go to the repair',async()=>{
  const x=await run('left',{edit:({current,base,round,repair})=>{
    if(round!==2)return current+round;
    if(!repair)return 'L2';
    assert.equal(current,'L2');assert.equal(base,'L1');return 'L12';
  }});
  const {rows}=analyse(plan,x);
  assert.deepEqual(rows.map(r=>[r.attempts,r.regressions,r.misses,r.repairTokens]),
    [[1,0,0,0],[2,1,0,1],[1,0,0,0]]);
  assert.equal(x.steps[2].entry.source,hash('L12'));
});
test('Passing entry skips work and cannot count as a successful edit',async()=>{
  const x=await run('right',{edit:({current,round})=>current+(round===1?'12':'3')});
  assert.deepEqual(analyse(plan,x).rows.map(r=>r.attempts),[1,0,1]);
  x.steps[1].attempts.push(x.steps[2].attempts[0]);
  assert.throws(()=>analyse(plan,reseal(x)),/Unnecessary/);
});
test('Exhausted repair stops this path and holds the comparison',async()=>{
  const x=await run('left',{edit:({current})=>current+'?'});
  const result=comparePaths(plan,x,await run('right'));
  assert.equal(result.status,'HOLD');
  assert.equal(result.paths.left.status,'UNRESOLVED');
  assert.equal(result.paths.left.rows.length,1);
  assert.equal(result.paths.left.rows[0].misses,2);
});
test('Never infer results from a crash, wrong start, broken prior check or no-op',async()=>{
  await assert.rejects(run('left',{check:()=>{throw Error('offline timeout');}}),/timeout/);
  await assert.rejects(run('left',{start:'R'}));
  await assert.rejects(run('left',{edit:({current})=>current}),/unchanged/);
  await assert.rejects(run('left',{check:(s,k)=>{
    const g=check(s,k);
    if(k===2 && s==='L1'){g.results[0].passed=[false];g.failures.unshift({name:'original',j:0});}
    return g;
  }}),/Retained/);
});
test('Check handoffs and history even if a record digest is recomputed',async()=>{
  const x=await run();
  for(const change of [
    p=>p.steps.pop(),p=>p.steps.reverse(),p=>p.steps[2].attempts.pop(),
    p=>p.steps[1].entry.bundle=hash('different'),p=>p.steps[0].to=hash('new'),
    p=>p.steps[0].attempts[0].from=hash('old'),p=>p.steps[1].attempts[0].work.tokens=-1,
    p=>p.steps[1].entry.source=hash('L'),p=>p.steps[1].attempts[0].evidence.results.splice(1,1)
  ]){
    const copy=structuredClone(x);change(copy);
    assert.throws(()=>analyse(plan,reseal(copy)));
  }
  x.steps[0].attempts[0].work.tokens+=7;
  assert.throws(()=>analyse(plan,x),/Changed record/);
});
test('Pinned different starts compare symmetrically. Mixed suites and duplicate sides do not',async()=>{
  const a=await run(),b=await run('right');
  assert.deepEqual(comparePaths(plan,a,b),comparePaths(plan,b,a));
  assert.throws(()=>comparePaths(plan,a,a));
  assert.throws(()=>comparePaths({...plan,suite:hash('other')},a,b));
  assert.throws(()=>comparePaths({...plan,starts:{left:hash('L'),right:hash('L')}},a,b));
});
test('Lexical footprint counts deletes and additions across distinct sites',()=>{
  assert.deepEqual(footprint('abcdb','axcxb',parse),{tokens:4,sites:2,regions:['<module>']});
  assert.deepEqual(footprint('abc','abc',parse),{tokens:0,sites:0,regions:[]});
  assert.throws(()=>footprint('a'.repeat(2000),'b'.repeat(2000),parse),/oversized/);
});
