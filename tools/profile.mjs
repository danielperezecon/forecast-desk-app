import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { summarize } from '../core.ts'
const rows=Array.from({length:10000},(_,i)=>({id:'m'+i,kind:i%10===0?'sandbox':'production',day:i%20+1,units:10}))
const batch=rows.concat(rows.slice(0,2000))
function run(){const s=summarize(batch,1500);assert.equal(s.eligible,90000);assert.equal(s.forecast,135000)}
for(let i=0;i<10;i++)run()
const samples=[]
for(let i=0;i<100;i++){const start=performance.now();run();samples.push(performance.now()-start)}
samples.sort((a,b)=>a-b)
console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,
  scope:'One process. Pure JS engine with assertions. No network, UI or database. No comparison to production.',
  fixture:{deliveries:batch.length,distinct:rows.length},warmups:10,runs:100,
  median_ms:+((samples[49]+samples[50])/2).toFixed(3),p95_ms:+samples[94].toFixed(3)},null,2))
