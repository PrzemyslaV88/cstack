// Operator-side review of one TS/JS module. The controller supplies the parser
// and a sandboxed replay. This code never imports or executes the submission.
import {hash} from '../src/util.mjs';
import assert from 'node:assert/strict';

const prop = (n,k) => n?.type==='MemberExpression' && !n.computed && n.property.name===k;
const named = (n,k) => n?.type==='Identifier' && n.name===k;
const call = (n,k,len=1) => n?.type==='CallExpression' && n.arguments.length===len &&
  prop(n.callee,k) && !n.arguments.some(x=>x.type==='SpreadElement');
const builtIn = (n,obj,k) => call(n,k) && named(n.callee.object,obj);
const only = arr => arr?.length===1 ? arr[0] : null;
const prune = new Set(['start','end','loc','extra','leadingComments','trailingComments','innerComments']);
const key = n => JSON.stringify(n,(k,v)=>prune.has(k)?undefined:v);
const same = (a,b) => a && b && key(a)===key(b);
const scalar = n => ['StringLiteral','NumericLiteral','BooleanLiteral'].includes(n?.type);
const simpleRead = n => n?.type==='Identifier' || n?.type==='ThisExpression' ||
  (n?.type==='MemberExpression' && !n.computed && simpleRead(n.object));
const options = {sourceType:'module',plugins:['typescript'],attachComment:false};

function proposals(text,parse) {
  const ast=parse(text,options), result=[], ids=new Map(), links=new Map();
  const aliases=new Map(), shells=[], parents=new WeakMap();
  function children(n,fn) {
    for(const [k,v] of Object.entries(n)){
      if(prune.has(k))continue;
      if(Array.isArray(v)){for(const x of v)if(x?.type)fn(x);}
      else if(v?.type)fn(v);
    }
  }
  // Only expand a uniquely named constant used once, in the very next
  // statement of the same block. Neither a shared index nor a cache qualifies.
  function index(n,parent) {
    parents.set(n,parent);
    if(n.type==='Identifier'){
      if(!ids.has(n.name))ids.set(n.name,[]);
      ids.get(n.name).push({n,parent});
    }
    if(n.type==='BlockStatement'){
      n.body.forEach((decl,i)=>{
        const v=only(decl.declarations);
        if(decl.kind==='const' && v?.id.type==='Identifier' && v.init && n.body[i+1])
          aliases.set(v.id.name,{decl,init:v.init,next:n.body[i+1]});
      });
    }
    children(n,x=>index(x,n));
  }
  index(ast.program,null);
  const src = n => text.slice(n.start,n.end);
  const wrap = n => '('+src(n)+')';
  function add(n,scope,kind,reason,substitute,spans=[]) {
    if(result.length>=128)throw Error('Too many candidate sites');
    result.push({scope,kind,reason,at:n.loc.start.line,match:hash(key([scope,kind,n])),
      changes:[[n.start,n.end,substitute],...spans]});
  }
  function visit(n,scope,parent) {
    if(!n?.type) return;
    if(n.type==='FunctionDeclaration'||n.type==='ClassDeclaration')scope+='/'+n.id?.name;
    if(n.type==='ClassMethod'||n.type==='ObjectMethod')scope+='/'+src(n.key);
    if(n.type==='ClassDeclaration'&&parent.type==='BlockStatement'&&n.id&&!n.superClass&&!n.decorators){
      const m=only(n.body.body), p=only(m?.params), r=only(m?.body?.body)?.argument;
      if(m?.type==='ClassMethod'&&m.kind==='method'&&!m.static&&!m.async&&!m.generator&&!m.computed&&!m.decorators&&
        p?.type==='Identifier'&&r?.type==='CallExpression'&&r.callee.type==='Identifier'&&named(only(r.arguments),p.name))
        shells.push({n,method:m.key.name,target:r.callee.name,scope});
    }
    if(n.type==='VariableDeclaration' && n.kind==='const' && parent.type==='BlockStatement') {
      const v=only(n.declarations), a=v?.init, p=only(a?.params);
      if(v?.id.type==='Identifier' && a?.type==='ArrowFunctionExpression' && !a.async &&
        p?.type==='Identifier' && a.body.type==='CallExpression' && a.body.callee.type==='Identifier' &&
        named(only(a.body.arguments),p.name) && p.name!==a.body.callee.name)
        links.set(v.id.name,{n,block:parent,scope,to:a.body.callee.name});
    }
    const a=n.arguments?.[0], obj=n.callee?.object;
    const suggest=(kind,why,alternative)=>add(n,scope,kind,why,alternative);
    function expand(x,check){
      const local=x?.type==='Identifier'?aliases.get(x.name):null;
      if(local && ids.get(x.name).length===2 && x.start>=local.next.start && x.end<=local.next.end){
        check(local.init,(kind,why,sub)=>add(n,scope,kind,why,sub,[[local.decl.start,local.decl.end,'']]));
      }else check(x,suggest);
    }
    if(builtIn(n,'JSON','parse')||builtIn(n,'Buffer','from'))expand(a,(inner,flag)=>{
      if(builtIn(n,'JSON','parse') && builtIn(inner,'JSON','stringify'))
        flag('serialization','An encode/decode cycle copies the entire value. Check ownership, filtering and type conversion.',wrap(inner.arguments[0]));
      if(builtIn(n,'Buffer','from') && builtIn(inner,'Buffer','from'))
        flag('double-copy','Two consecutive buffer copies precede the same consumer. Preserve the first copy.',src(inner));
    });
    if(n.type==='TryStatement' && !n.finalizer && n.handler?.param?.type==='Identifier'){
      const one=only(n.handler.body.body);
      if(one?.type==='ThrowStatement' && named(one.argument,n.handler.param.name))
        suggest('rethrow','The handler rethrows the identical exception without cleanup or translation.',src(n.block));
    }
    if(n.type==='IfStatement' && simpleRead(n.test) && same(n.consequent,n.alternate))
      suggest('same-branches','Two identical blocks maintain one decision twice. Check effects of the condition.',src(n.consequent));
    if(n.type==='ConditionalExpression' && simpleRead(n.test) && same(n.consequent,n.alternate))
      suggest('same-branches','Both branches run the same expression. Check whether reading the condition has side effects.',wrap(n.consequent));
    if(n.type==='MemberExpression' && !n.computed && n.object.type==='ObjectExpression'){
      const p=only(n.object.properties);
      if(p?.type==='ObjectProperty' && !p.computed && named(p.key,n.property.name) && p.key.name!=='__proto__')
        suggest('envelope','A one-field object is built just to read its own field.',wrap(p.value));
    }
    if(call(n,'get')||call(n,'has'))expand(obj,(index,flag)=>{
      if(index.type!=='NewExpression')return;
      if(call(n,'get') && named(index.callee,'Map') && scalar(a)){
        const item=only(only(index.arguments)?.elements);
        if(item?.elements?.length===2 && same(item.elements[0],a) && item.elements[1] && item.elements[1].type!=='SpreadElement')
          flag('fixed-lookup','A new one-entry map is queried with its only fixed key.',wrap(item.elements[1]));
      }
      if(call(n,'has') && named(index.callee,'Set') && simpleRead(only(index.arguments)))
        flag('single-index','Building a set for one membership check may be avoidable. Verify the input is an array.',wrap(index.arguments[0])+'.includes('+src(a)+')');
    });
    if(call(n,'some')&&call(obj,'flatMap')&&a.type==='ArrowFunctionExpression'&&a.params.length===1){
      const map=obj.arguments[0], p=only(map.params);
      if(map.type==='ArrowFunctionExpression'&&p?.type==='Identifier'&&map.body.type==='MemberExpression'&&
        !map.body.computed&&named(map.body.object,p.name))
        suggest('flatten-scan','All child arrays are copied before the search. Check for stateful readers.',
          src(obj.callee.object)+'.some('+src(p)+' => '+src(map.body)+'.some('+src(a)+'))');
    }
    if(n.type==='MemberExpression' && n.computed && n.property.type==='NumericLiteral' && n.property.value===0){
      const it=builtIn(n.object,'Array','from') ? n.object.arguments[0] :
        only(n.object.elements)?.type==='SpreadElement' ? n.object.elements[0].argument : null;
      if(['keys','values','entries'].some(k=>call(it,k,0)))
        suggest('full-snapshot','The collection is materialised to read a single iterator entry.',src(it)+'.next().value');
    }
    if((call(n,'some')||call(n,'every')) && named(a,'Boolean') && call(obj,'map') &&
        obj.arguments[0].type==='ArrowFunctionExpression' && obj.arguments[0].params.length===1)
      suggest('eager-predicate','A full list of answers precedes a short-circuit decision. Check later side effects.',src(obj.callee.object)+'.'+n.callee.property.name+'('+src(obj.arguments[0])+')');
    if(n.type==='BinaryExpression' && prop(n.left,'length'))expand(n.left.object,(f,flag)=>{
      if(!call(f,'filter'))return;
      const list=f.callee.object;
      const any=n.operator==='>' && n.right.type==='NumericLiteral' && n.right.value===0;
      const all=n.operator==='===' && prop(n.right,'length') && simpleRead(list) && same(list,n.right.object);
      if(any||all) flag('filter-count','A complete filtered array is allocated for a yes/no decision. Check sparse data and side effects.',
        src(list)+(any?'.some(':'.every(')+src(f.arguments[0])+')');
    });
    children(n,x=>visit(x,scope,n));
  }
  visit(ast.program,'module',null);
  for(const {n,method,target,scope} of shells) {
    const refs=ids.get(n.id.name);
    if(refs.length!==2)continue;
    const creation=refs.find(x=>x.parent.type==='NewExpression')?.parent;
    if(!creation||creation.arguments.length||creation.start<n.end)continue;
    const field=ids.get(method)?.find(x=>x.parent.object===creation && prop(x.parent,method));
    const consumer=field && parents.get(field.parent);
    if(consumer?.type!=='CallExpression' || consumer.callee!==field.parent || consumer.arguments.length!==1)continue;
    add(field.parent,scope,'relay-class','A one-use class only delegates its single method to a function. Check the boundary.',
      target,[[n.start,n.end,'']]);
  }
  // A single adapter may name a domain concept. Look only for a private chain.
  for(const [name,last] of links) {
    const first=links.get(last.to);
    if(!first || first.block!==last.block || links.has(first.to) ||
       ids.get(name).length!==2 || ids.get(last.to).length!==2)continue;
    const use=ids.get(name).find(x=>x.parent?.type==='CallExpression' && x.parent.callee===x.n && x.parent.arguments.length===1);
    if(!use || use.n.start<last.block.start || use.n.end>last.block.end ||
      first.n.start===last.n.start || use.n.start<Math.max(last.n.end,first.n.end)) continue;
    add(use.n,last.scope,'relay-chain','Two single-use local functions only forward one argument. Check call binding and type boundaries.',
      first.to, [first,last].map(x=>[x.n.start,x.n.end,'']));
  }
  return result;
}

function introduced(base,source,parse) {
  const inherited=new Map();
  for(const item of proposals(base,parse))inherited.set(item.match,(inherited.get(item.match)??0)+1);
  return proposals(source,parse).filter(item=>{
    const n=inherited.get(item.match)??0;
    if(!n)return true;
    inherited.set(item.match,n-1);
    return false;
  });
}

export async function assessMaintainability({base,source,parse,replay}) {
  const result={version:2,base:hash(base),source:hash(source),status:'NO_SIGNAL',findings:[],attempts:[]};
  if(base===source) return {...result,status:'UNCHANGED'};
  if(Math.max(Buffer.byteLength(base),Buffer.byteLength(source))>262144)return {...result,status:'INCONCLUSIVE',reason:'size-limit'};
  let items;
  try {items=introduced(base,source,parse);}
  catch {return {...result,status:'INCONCLUSIVE',reason:'parse'};}
  // Always edit a fresh copy of the original, one hypothesis at a time.
  if(items.length>4)return {...result,status:'INCONCLUSIVE',reason:'review-limit'};
  for(const {changes,match,...finding} of items){
    let reduced=source;
    for(const [start,end,replace] of changes.sort((a,b)=>b[0]-a[0]))
      reduced=reduced.slice(0,start)+replace+reduced.slice(end);
    const id=hash(result.source+match+hash(reduced));
    let proof;
    try{
      parse(reduced,options);
      proof=await replay(reduced);
      assert.ok(proof?.source===hash(reduced) && ['SURVIVED','CHANGED'].includes(proof.outcome));
    }catch{proof={source:hash(reduced),outcome:'UNKNOWN'};}
    result.attempts.push({id,...finding,proof});
    if(proof.outcome==='SURVIVED')result.findings.push({id,...finding});
  }
  result.status=result.attempts.some(x=>x.proof.outcome==='UNKNOWN')?'INCONCLUSIVE':
    result.findings.length?'REVIEW':'NO_SIGNAL';
  return result;
}

// Never choose the side with fewer lines or fewer flags. A lopsided finding
// identifies which submission needs explanation. Both can still be reasonable.
export function compareDesigns(a,b) {
  if([a,b].some(r=>r?.status!=='PASS'||r.hidden!==true||!r.artifact||!r.fixture||!r.quality?.base||r.error||r.quality.artifact!==r.artifact) ||
      a.fixture!==b.fixture || a.quality.base!==b.quality.base) return 'INCOMPARABLE';
  const pair=[a,b].map(r=>r.quality.status);
  if(pair.some(x=>!['UNCHANGED','REVIEW','NO_SIGNAL'].includes(x)))return 'INCOMPARABLE';
  if(pair[0]===pair[1]||!pair.includes('REVIEW'))return 'NO_PREFERENCE';
  return pair[0]==='REVIEW'?'REVIEW_LEFT':'REVIEW_RIGHT';
}

// A functional pass is necessary. Acceptance remains a reviewer decision,
// bound by the operator to the exact result digest. Blank exemptions are invalid.
export function requireDesignReview(quality,review) {
  assert.ok(quality && ['NO_SIGNAL','UNCHANGED','REVIEW'].includes(quality.status),'Design evidence unresolved');
  assert.ok((quality.status==='REVIEW')===(quality.findings.length>0),'Inconsistent review state');
  assert.ok(typeof review?.rationale==='string' && review.rationale.trim().length>=12,'Give a design rationale');
  assert.ok(Array.isArray(review.retained) && review.retained.length===quality.findings.length,'Resolve every finding');
  const byId=new Map(review.retained.map(x=>[x.id,x]));
  for(const {id} of quality.findings){
    const r=byId.get(id);
    assert.ok(typeof r?.reason==='string' && r.reason.trim().length>=12 && typeof r.evidence==='string' &&
      r.evidence.trim().length>=8,'Explain the requirement and supply supporting evidence for this finding');
  }
}
