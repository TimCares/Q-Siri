import './paths.mjs';
// Synthetic integration: actual OMP AsyncJobManager, safe local job bodies, no model.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
const bun = process.env.BUN_BIN ?? 'bun';
const root = resolve(import.meta.dirname);
mkdirSync(join(root, '.state'), { recursive: true });
const dir = mkdtempSync(join(root, '.state/check-'));
const delay = ms => new Promise(r => setTimeout(r, ms));
const children = new Set();
function launch() {
  const child = spawn(bun, [join(root, 'controller.ts'), dir], { cwd: root, env: {...process.env, CAR4_CONCURRENCY: '2', CAR4_MAX_QUEUED: '4'}, stdio: ['pipe','pipe','pipe'] });
  children.add(child);
  let stderr = '', seq = 0;
  child.stderr.on('data', b => stderr += b);
  const pending = new Map();
  let readyResolve, readyReject;
  const ready = new Promise((r,j) => { readyResolve=r; readyReject=j; });
  const readyTimeout = setTimeout(() => readyReject(Error('Ready timeout: '+stderr)), 20000);
  createInterface({input:child.stdout}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.ready) { clearTimeout(readyTimeout); readyResolve(msg); }
    else { const entry=pending.get(msg.id); if(entry) { clearTimeout(entry.timer); pending.delete(msg.id); entry.resolve(msg); } }
  });
  const exit = new Promise(r => child.on('exit', (code,signal) => {
    children.delete(child); clearTimeout(readyTimeout); readyReject(Error(`Exited ${code}/${signal}: ${stderr}`));
    for(const p of pending.values()) { clearTimeout(p.timer); p.reject(Error('Controller exited')); }
    r({code,signal,stderr});
  }));
  ready.catch(()=>{});
  return { child, ready, exit, async send(op, args={}) {
    const id=String(++seq);
    const response = new Promise((resolve,reject) => {
      const timer=setTimeout(()=> { pending.delete(id); reject(Error('Command timeout '+op)); },5000);
      pending.set(id,{resolve,reject,timer});
    });
    child.stdin.write(JSON.stringify({id,op,...args})+'\n');
    return response;
  } };
}
async function ok(p) { const r=await p; assert.equal(r.ok,true,JSON.stringify(r)); return r.data; }
async function until(fn) { const end=Date.now()+10000; do { const v=await fn(); if(v) return v; await delay(20); } while(Date.now()<end); throw Error('Condition timeout'); }
let a;
try {
  a=launch(); await a.ready;
  // Concurrent ownership must be refused without interrupting the first owner.
  const competitor=launch(); const denied=await competitor.exit;
  assert.notEqual(denied.code,0); assert.match(denied.stderr,/already owns/);
  const submit=(key,spec)=>ok(a.send('submit',{key,spec}));
  const long={steps:100,delayMs:20};
  const j1=await submit('long-a',long), j2=await submit('long-b',long);
  const start=performance.now(); const quick=await ok(a.send('quick')); const quickMs=performance.now()-start;
  assert.equal(quick.answer,42); assert.equal(quick.running,2); assert.ok(quickMs<250,`Quick request took ${quickMs}ms`);
  const failure=await submit('failure',{steps:2,delayMs:10,fail:true});
  const cancelled=await submit('queued-cancel',{steps:3,delayMs:10});
  const result=await submit('result',{steps:3,delayMs:10});
  const extra=await submit('extra',{steps:3,delayMs:10});
  assert.equal(failure.status,'queued');
  assert.equal((await a.send('submit',{key:'overflow',spec:long})).ok,false);
  assert.equal((await submit('long-a',long)).id,j1.id);
  assert.equal((await a.send('submit',{key:'long-a',spec:{steps:1,delayMs:1}})).ok,false);
  assert.equal((await a.send('submit',{key:'invalid',spec:{steps:0,delayMs:1}})).ok,false);
  await until(async()=> (await ok(a.send('status',{jobId:j1.id}))).progress);
  assert.equal((await ok(a.send('cancel',{jobId:cancelled.id}))).cancelled,true);
  assert.equal((await ok(a.send('cancel',{jobId:j1.id}))).cancelled,true);
  assert.equal((await ok(a.send('cancel',{jobId:'unknown'}))).cancelled,false);
  const final=await until(async()=> { const rows=await ok(a.send('status')); return rows.every(r=>['completed','cancelled','failed'].includes(r.status)) && rows; });
  const byId=Object.fromEntries(final.map(r=>[r.id,r]));
  assert.equal(byId[j1.id].status,'cancelled'); assert.equal(byId[j2.id].status,'completed');
  assert.equal(byId[cancelled.id].status,'cancelled'); assert.equal(byId[failure.id].status,'failed');
  assert.match(byId[failure.id].error,/Deliberate/);
  assert.equal(JSON.parse(byId[result.id].result).records,3000);
  assert.equal(JSON.parse(byId[extra.id].result).sha256,JSON.parse(byId[result.id].result).sha256);
  const readEvents=async()=>{ let events=[],after=0; for(;;){const page=await ok(a.send('events',{after}));if(!page.length)return events;events.push(...page);after=page.at(-1).seq;} };
  const firstEvents=await readEvents(); let running=new Set(),maxRunning=0;
  for(const e of firstEvents) {if(e.status==='running')running.add(e.job_id);if(['completed','failed','cancelled'].includes(e.status))running.delete(e.job_id);maxRunning=Math.max(maxRunning,running.size);}
  assert.equal(maxRunning,2);
  assert.deepEqual(firstEvents.filter(e=>e.status==='running').map(e=>e.job_id),[j1.id,j2.id,failure.id,result.id,extra.id]);
  const crashA=await submit('crash-a',long),crashB=await submit('crash-b',long),parked=await submit('crash-queued',long);
  await until(async()=> (await ok(a.send('status',{jobId:crashA.id}))).progress);
  const beforeCrash=await readEvents();
  a.child.kill('SIGKILL'); await a.exit;
  a=launch(); await a.ready;
  const recovered=await ok(a.send('status'));
  for(const id of [crashA.id,crashB.id,parked.id]) { const row=recovered.find(r=>r.id===id); assert.equal(row.status,'interrupted'); assert.equal(row.result,null); }
  assert.equal((await ok(a.send('quick'))).running,0);
  assert.equal((await ok(a.send('submit',{key:'crash-a',spec:long}))).id,crashA.id);
  assert.equal((await ok(a.send('status',{jobId:result.id}))).result,byId[result.id].result);
  const recoveredEvents=await readEvents(); assert.deepEqual(recoveredEvents.slice(0,beforeCrash.length),beforeCrash);
  await delay(100); assert.equal((await ok(a.send('quick'))).running,0);
  const newJob=await submit('explicit-new-request',{steps:1,delayMs:1});
  await until(async()=> (await ok(a.send('status',{jobId:newJob.id}))).status==='completed');
  const evidence={kind:'SYNTHETIC_NATIVE_MANAGER_INTEGRATION_NO_MODEL',platform:process.platform,arch:process.arch,node:process.version,quickMs,maxRunning,limit:2,maxQueued:4,passed:['responsive quick request during two jobs','bounded queue rejects overflow','duplicate request key and conflict','safe spec validation','FIFO admission','progress and hash result artifacts','targeted running and queued cancellation; unrelated job completes','worker failure releases slot','second controller refused','SIGKILL restart preserves results/events and marks running plus queued interrupted','no replay; explicit new request succeeds'],jobs:final,recovered,events:recoveredEvents};
  writeFileSync(join(root,'evidence/synthetic.json'),JSON.stringify(evidence,null,2)+'\n');
  a.child.stdin.end(); assert.equal((await a.exit).code,0);
  console.log(JSON.stringify({passed:true,quickMs,maxRunning,evidence:'evidence/synthetic.json'}));
} finally { for(const child of children) child.kill('SIGKILL'); rmSync(dir,{recursive:true,force:true}); }
