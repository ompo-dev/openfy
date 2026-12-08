// CPU and memory of the actual gain interpolation implementation, in isolated Node processes.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const file = 'services/mix/mixEffects.ts';
const ref = process.argv[2] || 'HEAD';
if (process.argv[3] === '--worker') {
  const count = Number(process.argv[4]);
  const raw = ref === 'current' ? readFileSync(file, 'utf8') :
    execFileSync('git', ['show', ref + ':' + file], { encoding: 'utf8' });
  // The timeline import is used exclusively as a type in both revisions.
  const js = stripTypeScriptTypes(raw.replace(/^import .* from '.\/mixTimeline';\r?\n/m, ''));
  const { envelopeGain } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
  const points = Array.from({ length: count }, (_, i) => ({ ms: i * 3, gain: (i % 31) / 30 }));
  const samples = 250000;
  let sum = 0, seed = 123;
  const next = () => { seed = (Math.imul(seed,1664525)+1013904223) >>> 0; return seed / 2**32 * (count-1)*3; };
  for (let i=0;i<10000;i++) sum += envelopeGain(points,next());
  global.gc?.();
  const before = process.memoryUsage(), cpuBefore = process.cpuUsage(), start = performance.now();
  let peakHeap = before.heapUsed, peakRss = before.rss;
  seed=123; sum=0;
  for(let i=0;i<samples;i++){
    sum+=envelopeGain(points,next());
    if(i%4096===0){const m=process.memoryUsage();peakHeap=Math.max(peakHeap,m.heapUsed);peakRss=Math.max(peakRss,m.rss);}
  }
  const elapsed = performance.now()-start, cpu = process.cpuUsage(cpuBefore);
  global.gc?.();
  const after = process.memoryUsage();
  console.log(JSON.stringify({ref,points:count,samples,elapsedMs:elapsed,cpuMs:(cpu.user+cpu.system)/1000,peakHeapBytes:peakHeap,peakRssBytes:peakRss,heapAfterGcBytes:after.heapUsed,heapBeforeBytes:before.heapUsed,checksum:sum}));
} else {
  const script = fileURLToPath(import.meta.url);
  for (const count of [65,4096]) {
    const runs={};
    for(let i=0;i<3;i++){
      for(const name of i%2?['current',ref]:[ref,'current']){
        const output=execFileSync(process.execPath,['--expose-gc','--disable-warning=ExperimentalWarning',script,name,'--worker',String(count)],{encoding:'utf8'});
        const r=JSON.parse(output); (runs[name]??=[]).push(r);
      }
    }
    const median=(arr,k)=>arr.map(x=>x[k]).sort((a,b)=>a-b)[1];
    for(const [name,arr] of Object.entries(runs)) console.log('MIX_ENGINE '+JSON.stringify({ref:name,points:count,samplesPerRun:250000,runs:arr.map(r=>({elapsedMs:r.elapsedMs,cpuMs:r.cpuMs})),medianElapsedMs:median(arr,'elapsedMs'),medianCpuMs:median(arr,'cpuMs'),medianPeakHeapBytes:median(arr,'peakHeapBytes'),medianPeakRssBytes:median(arr,'peakRssBytes'),medianHeapAfterGcBytes:median(arr,'heapAfterGcBytes'),checksum:arr[0].checksum}));
    if(ref!=='current' && Math.abs(runs[ref][0].checksum-runs.current[0].checksum)>1e-8) throw Error('Interpolation regression');
  }
}
