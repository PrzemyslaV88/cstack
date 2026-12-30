import {json} from './util.mjs';
export const html = value => plain(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
export const plain = value => String(value ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g,'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'');
export function cleanDisplay(value){if(typeof value==='string')return plain(value);if(Array.isArray(value))return value.map(cleanDisplay);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[plain(k),cleanDisplay(v)]));return value;}
export function evidenceLines(review) {
  const confidence=review.confidence;
  return [
    ...(review.allowed_paths ? ['Allowed files — '+review.allowed_paths.join(', ')] : []),
    ...(review.out_of_scope?.length ? ['Outside scope — '+review.out_of_scope.join(', ')] : []),
    ...(review.requirements || []).map(r=>
      `${r.source} ${r.id} [${r.status}] ${r.text} — ${r.checks.map(c=>c.criterion+'/'+c.case).join(', ') || 'no required case'}`),
    ...(review.coverage?.groups || []).map(g=>'Baseline — change: '+(g.change.join(', ') || 'none')+
      ' · preserve: '+(g.preserve.join(', ') || 'none')+(g.contrasting?'':' · no contrasting answers')),
    ...(confidence ? ['Probe evidence — '+confidence.level,
      ...confidence.requirements.map(r=>r.id+' '+r.level+' — '+r.examples+' examples, '+r.detected+' variants detected'+
        (r.reasons.length?' · '+r.reasons.join(' · '):'')),
      ...(confidence.challenge?.trials || []).map(t=>confidence.challenge.path+' line '+t.line+' · '+(t.operation || t.kind)+' '+t.status+
        (t.domain?' · '+t.domain.inputs+' combinations'+(t.domain.difference?' · differs at '+JSON.stringify(t.domain.difference):''):'')),
      ...(confidence.challenge?.trials.some(t=>t.status==='SURVIVED') ?
        ['Review the surviving edit. Add a distinguishing example if the change affects required behavior.'] : []),
    ] : []),
  ];
}
export function renderResult(value, format='markdown') {
  value=cleanDisplay(value);
  if(format==='json') return json(value);
  if(format==='jsonl') return JSON.stringify({kind:'result',...value})+'\n';
  if(Array.isArray(value.requirements) || value.confidence?.requirements) {
    const {requirements,allowed_paths,out_of_scope,cases,confidence,coverage,...rest}=value;
    const details=evidenceLines({requirements,allowed_paths,out_of_scope,confidence,coverage});
    for(const c of cases || []) details.push(c.criterion+'/'+c.case+(c.domain?' domain '+JSON.stringify(c.domain):'')+'  '+JSON.stringify(c.input)+' → '+JSON.stringify(c.expected)+'  (baseline '+JSON.stringify(c.today)+')');
    value={...rest, evidence:'\n'+details.map(line=>'- '+line).join('\n')};
  }
  return value.markdown || Object.entries(value).filter(([k])=>k!=='markdown').map(([k,v])=>`${k.replaceAll('_',' ')}: ${plain(typeof v==='object'?JSON.stringify(v):v)}`).join('\n')+'\n';
}
export function errorResult(error) {
  return {status:'ERROR',code:error.code || 'INVALID',message:plain(error.message),...(error.review?{review:error.review}:{}),next_action:error.next_action || 'Correct the stated input or prerequisite and repeat this command.'};
}
