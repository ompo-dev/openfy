// Real Openfy browser integration: isolated storage, synthetic catalog, local network only.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createGateway } from '../gateway/server.mjs';
const app=new URL(process.argv[2]||'http://localhost:8091/library/settings');
if(app.protocol!=='http:'||!['localhost','127.0.0.1'].includes(app.hostname))throw Error('Use a loopback Openfy web server.');
const binary=process.env.OPENFY_BROWSER||path.join(process.env['ProgramFiles(x86)']||'','Microsoft/Edge/Application/msedge.exe');
if(!existsSync(binary))throw Error('Set OPENFY_BROWSER to a Chromium executable.');
const endpoint='http://127.0.0.1:8766';
const bridge=createGateway({origin:endpoint,allowLocal:true,webOrigins:[app.origin],timeoutMs:20000});
await new Promise((resolve,reject)=>{bridge.server.once('error',reject);bridge.server.listen(8766,'127.0.0.1',resolve);});
const dir=await mkdtemp(path.join(os.tmpdir(),'openfy-mcp-web-'));
const browser=spawn(binary,['--headless=new','--remote-debugging-port=0','--user-data-dir='+dir,'--no-first-run','--disable-background-networking','--disable-extensions','--window-size=430,932','about:blank'],{stdio:'ignore'});
let socket;
const eventually=async(fn,description,tries=100)=>{
  for(let i=0;i<tries;i++){const value=await fn();if(value)return value;await sleep(200);}
  throw Error('Timed out: '+description);
};
try{
  const port=await eventually(async()=>{try{return (await readFile(path.join(dir,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];}catch{return null;}},'browser port');
  const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let id=0;const pending=new Map(),errors=[];
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const req=++id;
    const timer=setTimeout(()=>{pending.delete(req);reject(Error('CDP timeout: '+method));},method==='Page.navigate'?240000:30000);
    pending.set(req,event=>{clearTimeout(timer);event.error?reject(Error(event.error.message)):resolve(event.result);});
    socket.send(JSON.stringify({id:req,method,params}));
  });
  socket.onmessage=({data})=>{
    const e=JSON.parse(data);
    if(e.id){const done=pending.get(e.id);pending.delete(e.id);done?.(e);}
    else if(e.method==='Runtime.exceptionThrown')errors.push(e.params.exceptionDetails.exception?.description?.split('\n')[0]||e.params.exceptionDetails.text);
    else if(e.method==='Fetch.requestPaused'){
      const p=e.params,u=new URL(p.request.url);
      const allowed=(u.origin===app.origin&&!u.pathname.startsWith('/api/'))||u.origin===endpoint;
      void send(allowed?'Fetch.continueRequest':'Fetch.failRequest',allowed?{requestId:p.requestId}:{requestId:p.requestId,errorReason:'BlockedByClient'}).catch(()=>{});
    }
  };
  const evaluate=async(expression)=>{
    const response=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(response.exceptionDetails)throw Error(response.exceptionDetails.text);
    return response.result.value;
  };
  await send('Runtime.enable');await send('Page.enable');
  await send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
  await send('Emulation.setDeviceMetricsOverride',{width:430,height:932,deviceScaleFactor:1,mobile:false});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`try{
    if(!sessionStorage.getItem('mcp-fixture')){
      const stamp='2026-12-08T00:00:00.000Z';
      localStorage.setItem('openfy_catalog_tracks_v1',JSON.stringify(['a','b','c'].map(id=>({spotifyId:'mcp-'+id,title:'MCP Song '+id,artistName:'Synthetic Artist',albumName:'Synthetic Album',imageURL:'',duration_ms:60000,sourcePlatform:'spotify',addedAt:stamp,updatedAt:stamp}))));
      sessionStorage.setItem('mcp-fixture','1');
    }
  }catch{}`});
  await send('Page.navigate',{url:app.href});
  await eventually(async()=>{try{return await evaluate("!!document.querySelector('[aria-label=\\\"Habilitar MCP\\\"]')");}catch{return false;}},'Openfy MCP settings',900);
  const fill=async(label,value)=>evaluate(`(()=>{
    const el=[...document.querySelectorAll('input')].find(x=>x.getAttribute('aria-label')===${JSON.stringify(label)});
    if(!el)throw Error('Input not found');
    el.scrollIntoView({block:'center'});el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});
    el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return true;
  })()`);
  const click=async(label)=>evaluate(`(()=>{
    const el=[...document.querySelectorAll('button,[role=button],[role=switch],[role=radio],input')].find(x=>x.getAttribute('aria-label')===${JSON.stringify(label)}||x.innerText?.trim()===${JSON.stringify(label)});
    if(!el)throw Error('Control not found: '+${JSON.stringify(label)});
    el.scrollIntoView({block:'center'});el.click();return true;
  })()`);
  const hasText=label=>evaluate('document.body.innerText.includes('+JSON.stringify(label)+')');
  await click('Habilitar MCP');
  await eventually(()=>hasText('Disponível para sua IA'),'actual app paired',100);
  const url=await evaluate('document.body.innerText.match(/http:\\/\\/127\\.0\\.0\\.1:8766\\/mcp\\/[a-f0-9-]+/)?.[0]');
  assert.ok(url);
  await click('Permissões');
  for(const label of ['Playlists: Editar','Mixes: Editar','Preferências: Editar'])await click(label);
  await click('Salvar integração');
  await eventually(()=>hasText('+ Nova integração'),'saved permissions');
  const verifier=randomBytes(32).toString('base64url');
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  const redirect_uri='https://client.example/callback';
  const registration=await fetch(endpoint+'/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:'Web test AI',redirect_uris:[redirect_uri],token_endpoint_auth_method:'none'})});
  assert.equal(registration.status,201);
  const {client_id}=await registration.json();
  const auth=await fetch(endpoint+'/authorize?'+new URLSearchParams({client_id,redirect_uri,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource:url,state:'test',scope:'openfy'}));
  assert.equal(auth.status,200);
  const page=await auth.text(),approvalId=page.match(/name="id" value="([^"]+)"/)[1],ticket=page.match(/name="ticket" value="([^"]+)"/)[1],approvalCode=page.match(/<code>([^<]+)<\/code>/)[1];
  await eventually(()=>hasText(approvalCode),'approval code shown in actual app');
  await click('Autorizar');await click('Confirmar código');
  await eventually(async()=>!await hasText(approvalCode),'approval saved');
  const approved=await fetch(endpoint+'/authorize/continue',{method:'POST',body:new URLSearchParams({id:approvalId,ticket}),redirect:'manual'});
  assert.equal(approved.status,303);
  const code=new URL(approved.headers.get('location')).searchParams.get('code');
  const tokenResponse=await fetch(endpoint+'/token',{method:'POST',body:new URLSearchParams({grant_type:'authorization_code',client_id,redirect_uri,code,code_verifier:verifier,resource:url})});
  assert.equal(tokenResponse.status,200);
  const {access_token:clientToken}=await tokenResponse.json();
  console.log('WEB_PAIRING_OK');
  let rpcId=0,sid;
  const rpc=async(method,params={},notification=false)=>{
    const response=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+clientToken,'content-type':'application/json',accept:'application/json, text/event-stream',...(sid?{'mcp-session-id':sid}:{}),'mcp-protocol-version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',...(notification?{}:{id:++rpcId}),method,params})});
    if(method==='initialize')sid=response.headers.get('mcp-session-id');
    if(notification){assert.equal(response.status,202);return;}
    const value=await response.json();assert.equal(response.status,200);if(value.error)throw Error(value.error.message);return value.result;
  };
  await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'web-integration',version:'1'}});
  await rpc('notifications/initialized',{},true);
  const tools=(await rpc('tools/list')).tools;
  const tool=async(name,args={})=>{const result=await rpc('tools/call',{name,arguments:args});if(result.isError)throw Error(result.content[0].text);return result.structuredContent.result;};
  assert.equal((await tool('library_list')).total,3);
  const p=await tool('playlist_create',{title:'MCP Web Playlist',trackIds:['mcp-a','mcp-b']});
  await tool('playlist_add',{id:p.id,trackIds:['mcp-c']});
  await tool('playlist_update',{id:p.id,title:'MCP Web Renamed',trackIds:['mcp-c','mcp-b','mcp-a']});
  let m=await tool('mix_create',{title:'MCP Web Mix'});
  m=await tool('mix_add',{id:m.id,trackIds:['mcp-a','mcp-b']});
  m=await tool('mix_edit',{id:m.id,revision:m.revision,clipIds:[m.clips[0].id],operation:'effects',volume:.4,fadeInMs:500});
  m=await tool('mix_edit',{id:m.id,revision:m.revision,clipIds:[m.clips[0].id],operation:'split',positionMs:15000});
  assert.equal(m.clips.length,3);
  m=await tool('mix_undo',{id:m.id,revision:m.revision});
  assert.equal(m.clips.length,2);
  m=await tool('mix_redo',{id:m.id,revision:m.revision});
  assert.equal(m.clips.length,3);
  const portable=await tool('playlist_export',{id:p.id});
  const imported=await tool('playlist_import_json',{json:portable.json});
  assert.equal(imported.trackCount,3);
  const portableMix=await tool('mix_export',{id:m.id});
  const importedMix=await tool('mix_import_json',{json:portableMix.json});
  assert.equal(importedMix.mix.clips.length,3);
  await tool('settings_update',{playbackSpeed:1.25,reduceAnimations:true});
  const stored=await evaluate(`({playlists:JSON.parse(localStorage.getItem('openfy_local_playlists')||'[]'),mixes:JSON.parse(localStorage.getItem('openfy_mix_projects_v1')||'[]'),settings:JSON.parse(localStorage.getItem('openfy_app_settings_v1')||'{}')})`);
  assert.deepEqual(stored.playlists.find(x=>x.id===p.id).trackIds,['mcp-c','mcp-b','mcp-a']);
  assert.equal(stored.mixes.find(x=>x.id===m.id).clips.length,3);
  assert.equal(stored.settings.playbackSpeed,1.25);
  const denied=await rpc('tools/call',{name:'playlist_delete',arguments:{id:p.id,confirm:true}});
  assert.equal(denied.isError,true);
  assert.match(denied.content[0].text,/not permitted/);
  await click('Permissões');
  for(const label of ['Biblioteca: Total','Playlists: Total','Mixes: Total'])await click(label);
  await click('Salvar integração');
  await eventually(()=>hasText('+ Nova integração'),'updated permissions');
  await tool('playlist_remove',{id:p.id,trackIds:['mcp-a'],confirm:true});
  await tool('playlist_delete',{id:p.id,confirm:true});
  await tool('mix_delete',{id:m.id,confirm:true});
  await tool('library_remove',{trackIds:['mcp-c'],confirm:true});
  assert.equal((await tool('library_list')).total,2);
  const after=await evaluate(`({playlists:JSON.parse(localStorage.getItem('openfy_local_playlists')||'[]'),mixes:JSON.parse(localStorage.getItem('openfy_mix_projects_v1')||'[]')})`);
  assert.ok(!after.playlists.some(x=>x.id===p.id));
  assert.ok(!after.mixes.some(x=>x.id===m.id));
  await click('Revogar');await click('Confirmar revogação');
  await eventually(async()=>!await hasText(url),'revoked link removed');
  assert.equal((await fetch(url,{method:'POST',headers:{authorization:'Bearer '+clientToken}})).status,404);
  await click('Habilitar MCP');
  await eventually(()=>hasText('Desativado'),'final disconnect');
  assert.deepEqual(errors,[]);
  console.log('MCP_WEB_E2E '+JSON.stringify({tools:tools.length,libraryTracks:3,playlistTracks:3,mixClips:3,playbackSpeed:1.25,undoRedo:true,portableImports:true,destructiveDenied:true,destructiveAuthorized:true,remainingLibraryTracks:2,disconnected:true,jsErrors:errors.length}));
}finally{
  socket?.close();browser.kill();await bridge.close();
  await sleep(500);await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:250}).catch(()=>{});
}
