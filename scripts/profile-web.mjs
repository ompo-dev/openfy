// Local Chromium profiling; fresh profile, no credentials or external traffic.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const url = new URL(process.argv[2] || 'http://localhost:8091/library');
if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.protocol !== 'http:') throw Error('Use only a local test URL.');
const binary = process.env.OPENFY_BROWSER || path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe');
if (!existsSync(binary)) throw Error('Set OPENFY_BROWSER to a Chromium executable.');
const dir = await mkdtemp(path.join(os.tmpdir(), 'openfy-profile-'));
const child = spawn(binary, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + dir,
  '--no-first-run', '--disable-background-networking', '--disable-extensions', '--window-size=430,932', 'about:blank'], { stdio: 'ignore' });
const connections = [];
async function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  connections.push(socket);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const waiting = new Map(), listeners = new Map();
  socket.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    if (event.id) { const fn = waiting.get(event.id); waiting.delete(event.id); fn?.(event); }
    else listeners.get(event.method)?.(event.params);
  };
  return {
    on: (name, fn) => listeners.set(name, fn),
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const request = ++id;
      const timeout = setTimeout(() => { waiting.delete(request); reject(Error('Timeout: ' + method)); }, method === 'Page.navigate' ? 240000 : 120000);
      waiting.set(request, (event) => { clearTimeout(timeout); event.error ? reject(Error(event.error.message)) : resolve(event.result); });
      socket.send(JSON.stringify({ id: request, method, params }));
    }),
  };
}
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    try { port = (await readFile(path.join(dir, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]; } catch { await sleep(100); }
  }
  if (!port) throw Error('Browser debug port unavailable');
  const base = 'http://127.0.0.1:' + port;
  const browser = await connect((await (await fetch(base + '/json/version')).json()).webSocketDebuggerUrl);
  const system = await browser.send('SystemInfo.getInfo');
  console.log('GRAPHICS ' + JSON.stringify({ devices:system.gpu?.devices?.map(d=>({vendor:d.vendorString,device:d.deviceString})),featureStatus:system.gpu?.featureStatus }));
  const targets = await (await fetch(base + '/json/list')).json();
  const page = await connect(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  const errors = [];
  page.on('Runtime.exceptionThrown', e => { if (errors.length < 8) errors.push(e.exceptionDetails.exception?.description?.split('\n')[0] || e.exceptionDetails.text); });
  page.on('Fetch.requestPaused', async e => {
    const target = new URL(e.request.url);
    const allowed = (['localhost', '127.0.0.1'].includes(target.hostname) && !target.pathname.startsWith('/api/')) || ['data:', 'blob:'].includes(target.protocol);
    await page.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: e.requestId } : { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
  });
  await page.send('Runtime.enable');
  await page.send('Performance.enable');
  await page.send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
  await page.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 932, deviceScaleFactor: 1, mobile: false });
  await page.send('Page.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `try {
    if(!sessionStorage.getItem('openfy-profile-seeded')){
      const stamp='2026-12-07T00:00:00.000Z';
      const tracks=Array.from({length:300},(_,i)=>({spotifyId:'profile-track-'+i,title:'Profile Track '+i,artistName:'Synthetic Artist '+(i%20),albumName:'Synthetic Album '+(i%30),imageURL:'',duration_ms:180000,sourcePlatform:'spotify',addedAt:stamp,updatedAt:stamp}));
      localStorage.setItem('openfy_catalog_tracks_v1',JSON.stringify(tracks));
      localStorage.setItem('openfy_local_playlists',JSON.stringify([{id:'local_local_profile',sourcePlatform:'local',sourceId:'profile',title:'Profile Playlist',trackIds:tracks.map(t=>t.spotifyId),createdAt:stamp,updatedAt:stamp}]));
      sessionStorage.setItem('openfy-profile-seeded','1');
    }
  } catch {}` });
  await page.send('Page.navigate', { url: url.href });
  const evaluate = async (expression, awaitPromise = false) => {
    const r = await page.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
    return r.result.value;
  };
  let state;
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    try { state = await evaluate("({ready:document.readyState,text:document.body?.innerText?.slice(0,500),nodes:document.querySelectorAll('*').length})"); } catch { continue; }
    if (state?.ready === 'complete' && state.nodes > 25 && /Profile Track|Profile Playlist/.test(state.text || '')) break;
  }
  await sleep(2000);
  console.log('PAGE ' + JSON.stringify({ state, errors }));
  const navigation = await evaluate("({url:location.href,app:!!document.querySelector('#root'),body:document.body?.innerText?.slice(0,500)})");
  if (!navigation.app || errors.length || !/Profile Track|Profile Playlist/.test(navigation.body || '')) throw Error('Openfy did not mount the fixture without errors; discard this profiling run.');
  const cpu = async () => (await browser.send('SystemInfo.getProcessInfo')).processInfo;
  const metrics = async () => Object.fromEntries((await page.send('Performance.getMetrics')).metrics.map(x => [x.name,x.value]));
  const workingSet = list => {
    if(process.platform!=='win32')return null;
    const ids=list.map(p=>Number(p.id)).filter(Number.isSafeInteger);
    if(!ids.length)return null;
    try { return Number(execFileSync('powershell.exe',['-NoProfile','-Command','(Get-Process -Id '+ids.join(',')+' -ErrorAction SilentlyContinue | Measure-Object -Property WorkingSet64 -Sum).Sum'],{encoding:'utf8',timeout:10000}).trim())||null; } catch{return null;}
  };
  for (const mode of ['idle', 'scroll']) {
    const before = await metrics(), cpuBefore = await cpu();
    const rssBefore=workingSet(cpuBefore);
    const sample = await evaluate(`new Promise(resolve => {
      const mode = ${JSON.stringify(mode)};
      const el = [...document.querySelectorAll('*')].filter(e => e.clientHeight>100 && e.scrollHeight>e.clientHeight+20 && /auto|scroll/.test(getComputedStyle(e).overflowY)).sort((a,b)=>b.clientHeight-a.clientHeight)[0] || document.scrollingElement;
      const frames=[]; const start=performance.now(); let last=start; let count=0; let moved=0;
      const initial=el?.scrollTop||0; const max=Math.max(0,(el?.scrollHeight||0)-(el?.clientHeight||0));
      function frame(t) {
        frames.push(t-last); last=t; count++;
        if(mode==='scroll' && max>0) { const before=el.scrollTop; el.scrollTop=(Math.sin((t-start)/850)+1)*max/2; if(el.scrollTop!==before)moved++; }
        if(t-start<10000) requestAnimationFrame(frame);
        else { if(el)el.scrollTop=initial; frames.sort((a,b)=>a-b); resolve({mode,elapsedMs:t-start,frames:count,fps:count*1000/(t-start),p95FrameMs:frames[Math.ceil(frames.length*.95)-1],over33ms:frames.filter(x=>x>33.4).length,scrollRange:max,scrollChanges:moved}); }
      } requestAnimationFrame(frame);
    })`, true);
    const after = await metrics(), cpuAfter = await cpu();
    if(errors.length || (mode==='scroll' && sample.scrollChanges===0)) throw Error('No valid scrolling workload; discard this profiling run.');
    const deltas = Object.fromEntries(['TaskDuration','ScriptDuration','LayoutDuration','RecalcStyleDuration'].map(k=>[k, (after[k]||0)-(before[k]||0)]));
    const processes = cpuAfter.map(p=>({type:p.type,cpuSeconds:Math.max(0,p.cpuTime-(cpuBefore.find(b=>b.id===p.id)?.cpuTime??p.cpuTime))}));
    console.log('PROFILE ' + JSON.stringify({...sample, ...deltas, heapBeforeBytes:before.JSHeapUsedSize, heapAfterBytes:after.JSHeapUsedSize, workingSetBeforeBytes:rssBefore,workingSetAfterBytes:workingSet(cpuAfter),nodes:after.Nodes, processes, errors}));
  }
} finally {
  for (const socket of connections) socket.close();
  child.kill();
  await sleep(500);
  await rm(dir, {recursive:true,force:true,maxRetries:5,retryDelay:250}).catch(()=>{});
}
