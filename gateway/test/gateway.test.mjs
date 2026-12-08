import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { createHash,randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from '../server.mjs';
import schema from '../../src/mcp/schema.js';
import permissions from '../../src/mcp/permissions.js';
const {allowed,defaultPolicy,sectionOf}=permissions;
const verifier=randomBytes(32).toString('base64url');
const challenge=createHash('sha256').update(verifier).digest('base64url');
async function fixture(options={}){
  const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');const port=reserve.address().port;await new Promise(r=>reserve.close(r));
  const origin='http://127.0.0.1:'+port,gateway=createGateway({origin,allowLocal:true,...options});
  gateway.server.listen(port,'127.0.0.1');await once(gateway.server,'listening');
  const request=(path,method='GET',token,data,form=false)=>fetch(origin+path,{method,headers:{...(token?{authorization:'Bearer '+token}:{}),...(data!==undefined?{'content-type':form?'application/x-www-form-urlencoded':'application/json'}:{})},...(data!==undefined?{body:form?new URLSearchParams(data):JSON.stringify(data)}:{}),redirect:'manual'});
  async function provision(){
    const r=await request('/v1/devices','POST');assert.equal(r.status,201);const d=await r.json();
    const connect=async()=>{
      const ws=new WebSocket(origin.replace('http','ws')+'/v1/devices/'+d.id+'/socket');
      const messages=[];ws.on('message',raw=>messages.push(JSON.parse(raw)));
      await once(ws,'open');ws.send(JSON.stringify({type:'auth',token:d.token}));
      const wait=async predicate=>{for(let i=0;i<400;i++){const index=messages.findIndex(predicate);if(index>=0)return messages.splice(index,1)[0];await delay(5);}throw Error('Missing message');};
      await wait(m=>m.type==='state');ws.send(JSON.stringify({type:'ready'}));await wait(m=>m.type==='state');
      return {ws,wait};
    };
    return {...d,connect,manage:(path,method='POST',data)=>request('/v1/devices/'+d.id+path,method,d.token,data)};
  }
  async function begin(i){
    const redirect_uri='https://client.example/callback',registered=await request('/register','POST',null,{client_name:'Fixture AI',redirect_uris:[redirect_uri],token_endpoint_auth_method:'none'});
    assert.equal(registered.status,201);const {client_id}=await registered.json();
    const args={response_type:'code',client_id,redirect_uri,code_challenge:challenge,code_challenge_method:'S256',resource:i.url,state:'fixture-state',scope:'openfy'};
    const r=await request('/authorize?'+new URLSearchParams(args));assert.equal(r.status,200);const page=await r.text();
    const id=page.match(/name="id" value="([^"]+)"/)[1],ticket=page.match(/name="ticket" value="([^"]+)"/)[1],code=page.match(/<code>([^<]+)<\/code>/)[1];
    const finish=()=>request('/authorize/continue','POST',null,{id,ticket},true);
    const exchange=(authCode,overrides={})=>request('/token','POST',null,{grant_type:'authorization_code',code:authCode,client_id,redirect_uri,code_verifier:verifier,resource:i.url,...overrides},true);
    return {id,code,finish,exchange,client_id};
  }
  async function authorize(d,i){
    const a=await begin(i);
    assert.equal((await d.manage('/approve/'+a.id,'POST',{code:a.code,approve:true})).status,200);
    const r=await a.finish();assert.equal(r.status,303);const callback=new URL(r.headers.get('location'));assert.equal(callback.searchParams.get('state'),'fixture-state');
    const token=await a.exchange(callback.searchParams.get('code'));assert.equal(token.status,200);
    return {...await token.json(),client_id:a.client_id};
  }
  return {origin,gateway,request,provision,begin,authorize};
}
test('all existing tools are mapped to one of nine permission sections',()=>{
  const names=schema.tools.map(t=>t.name);
  assert.equal(names.length,58);
  assert.ok(names.every(n=>sectionOf(n)));
  assert.equal(sectionOf('player_lyrics_status'),'lyrics');
  const read=defaultPolicy();assert.equal(allowed('library_list',read),true);
  assert.equal(allowed('library_remove',read),false);
  assert.equal(allowed('settings_get',read),false);
  assert.throws(()=>permissions.normalizePolicy(JSON.parse('{"__proto__":"full"}')));
});
test('persists device identity, permissions and token hashes across server restarts',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'openfy-gateway-'));
  const stateFile=join(dir,'state.json');
  const f=await fixture({stateFile});
  let restarted,stopped=false;
  try{
    const d=await f.provision(),s=await d.connect(),i=d.integrations[0];
    const token=await f.authorize(d,i);
    await d.manage('/integrations/'+i.id,'POST',{name:'Persistent',policy:{...defaultPolicy(),mixes:'write'}});
    await f.gateway.close();stopped=true;
    const raw=await readFile(stateFile,'utf8');
    assert.ok(!raw.includes(d.token)&&!raw.includes(token.access_token)&&!raw.includes(token.refresh_token));
    restarted=createGateway({origin:f.origin,allowLocal:true,stateFile});
    restarted.server.listen(Number(new URL(f.origin).port),'127.0.0.1');await once(restarted.server,'listening');
    const data=await (await d.manage('','GET')).json();
    assert.equal(data.integrations[0].name,'Persistent');
    assert.equal(data.integrations[0].policy.mixes,'write');
    assert.equal(data.connected,false);
    const again=await d.connect();
    const client=new Client({name:'restart-test',version:'1'});
    try{
      await client.connect(new StreamableHTTPClientTransport(new URL(i.url),{requestInit:{headers:{authorization:'Bearer '+token.access_token}}}));
      assert.ok((await client.listTools()).tools.some(t=>t.name==='mix_create'));
      assert.equal((await client.callTool({name:'openfy_status',arguments:{}})).structuredContent.result.connected,true);
    }finally{await client.close();}
    await d.manage('','DELETE');
    again.ws.close();s.ws.close();
    assert.equal((await d.manage('','GET')).status,401);
  }finally{if(!stopped)await f.gateway.close();if(restarted)await restarted.close();await rm(dir,{recursive:true,force:true});}
});
test('provisions unique links, OAuth PKCE, official MCP client, live permissions, revocation and isolated devices',async()=>{
  const f=await fixture();
  let client;
  try{
    const a=await f.provision(),b=await f.provision();
    const sa=await a.connect(),sb=await b.connect(),i=a.integrations[0],j=b.integrations[0];
    assert.notEqual(i.id,j.id);assert.ok(!i.url.includes(a.token));
    assert.equal((await b.manage('/integrations/'+i.id,'POST',{name:'bad',policy:defaultPolicy()})).status,404);
    assert.equal((await f.request('/mcp/'+i.id,'POST')).status,401);
    const metadata=await f.request('/.well-known/oauth-protected-resource/mcp/'+i.id);
    assert.equal((await metadata.json()).resource,i.url);
    const auth=await f.begin(i);
    assert.equal((await b.manage('/approve/'+auth.id,'POST',{code:auth.code,approve:true})).status,404);
    assert.equal((await a.manage('/approve/'+auth.id,'POST',{code:'WRONG',approve:true})).status,400);
    assert.equal((await auth.finish()).status,200);
    assert.equal((await a.manage('/approve/'+auth.id,'POST',{code:auth.code,approve:true})).status,200);
    const callback=new URL((await auth.finish()).headers.get('location')),code=callback.searchParams.get('code');
    assert.equal((await auth.exchange(code,{code_verifier:'x'.repeat(43)})).status,400);
    assert.equal((await auth.exchange(code,{resource:j.url})).status,400);
    const tokens=await (await auth.exchange(code)).json();
    assert.equal((await auth.exchange(code)).status,400);
    assert.equal((await f.request('/mcp/'+j.id,'POST',tokens.access_token)).status,401);
    const refreshed=await f.request('/token','POST',null,{grant_type:'refresh_token',client_id:auth.client_id,refresh_token:tokens.refresh_token,resource:i.url},true);
    assert.equal(refreshed.status,200);const fresh=await refreshed.json();
    assert.equal((await f.request('/token','POST',null,{grant_type:'refresh_token',client_id:auth.client_id,refresh_token:tokens.refresh_token},true)).status,400);
    assert.equal((await f.request('/mcp/'+i.id,'POST',tokens.access_token)).status,401);
    client=new Client({name:'test',version:'1'});
    await client.connect(new StreamableHTTPClientTransport(new URL(i.url),{requestInit:{headers:{authorization:'Bearer '+fresh.access_token}}}));
    let tools=(await client.listTools()).tools.map(t=>t.name);
    assert.ok(tools.includes('library_list'));assert.ok(!tools.includes('playlist_create'));
    const status=await client.callTool({name:'openfy_status',arguments:{}});assert.equal(status.structuredContent.result.connected,true);
    const call=client.callTool({name:'library_list',arguments:{limit:1}});
    const cmd=await sa.wait(m=>m.type==='command');assert.equal(cmd.integration,i.id);
    sa.ws.send(JSON.stringify({type:'result',id:cmd.id,ok:true,result:{items:[{id:'a'}]}}));
    assert.equal((await call).structuredContent.result.items[0].id,'a');
    const denied=await client.callTool({name:'playlist_create',arguments:{title:'Not yet'}});assert.equal(denied.isError,true);
    const policy={...defaultPolicy(),playlists:'write',library:'off'};
    assert.equal((await a.manage('/integrations/'+i.id,'POST',{name:'Editor',policy})).status,200);
    tools=(await client.listTools()).tools.map(t=>t.name);
    assert.ok(tools.includes('playlist_create'));assert.ok(!tools.includes('library_list'));assert.ok(!tools.includes('playlist_delete'));
    assert.equal((await client.callTool({name:'library_list',arguments:{}})).isError,true);
    const create=client.callTool({name:'playlist_create',arguments:{title:'New'}});
    const command=await sa.wait(m=>m.type==='command');assert.equal(command.name,'playlist_create');
    sa.ws.send(JSON.stringify({type:'result',id:command.id,ok:true,result:{id:'p'}}));
    assert.equal((await create).structuredContent.result.id,'p');
    const added=await (await a.manage('/integrations','POST',{name:'Outra IA',policy:defaultPolicy()})).json();assert.equal(added.integrations.length,2);
    const other=added.integrations.find(x=>x.id!==i.id);
    const refused=await f.begin(other);await a.manage('/approve/'+refused.id,'POST',{code:refused.code,approve:false});
    assert.equal(new URL((await refused.finish()).headers.get('location')).searchParams.get('error'),'access_denied');
    sa.ws.close();await once(sa.ws,'close');
    assert.equal((await client.callTool({name:'openfy_status',arguments:{}})).structuredContent.result.connected,false);
    const again=await a.connect();assert.equal((await client.callTool({name:'openfy_status',arguments:{}})).structuredContent.result.connected,true);
    await a.manage('/revoke/'+i.id,'POST',{});
    assert.equal((await f.request('/mcp/'+i.id,'POST',fresh.access_token)).status,404);
    assert.equal((await b.manage('','GET')).status,200);
    again.ws.close();sb.ws.close();
  }finally{await client?.close().catch(()=>{});await f.gateway.close();}
});
test('provision rate limit, malformed websocket, and command timeout do not replay mutations',async()=>{
  const f=await fixture({provisionLimit:1,timeoutMs:100});
  let client;
  try{
    const d=await f.provision(),s=await d.connect(),i=d.integrations[0];
    assert.equal((await f.request('/v1/devices','POST')).status,429);
    const bad=new WebSocket(f.origin.replace('http','ws')+'/v1/devices/'+d.id+'/socket');
    await once(bad,'open');bad.send(JSON.stringify({type:'auth',token:'invalid'}));const [close]=await once(bad,'close');assert.equal(close,1008);
    const token=await f.authorize(d,i);
    client=new Client({name:'test',version:'1'});
    await client.connect(new StreamableHTTPClientTransport(new URL(i.url),{requestInit:{headers:{authorization:'Bearer '+token.access_token}}}));
    const pending=client.callTool({name:'library_list',arguments:{}});
    const cmd=await s.wait(m=>m.type==='command');
    assert.match((await pending).content[0].text,/outcome unknown/);
    const blocked=await client.callTool({name:'library_list',arguments:{}});
    assert.match(blocked.content[0].text,/busy/);
    s.ws.send(JSON.stringify({type:'result',id:cmd.id,ok:true,result:{late:true}}));
    await delay(25);
    const next=client.callTool({name:'library_list',arguments:{}});
    const command=await s.wait(m=>m.type==='command');assert.notEqual(command.id,cmd.id);
    s.ws.send(JSON.stringify({type:'result',id:command.id,ok:true,result:{next:true}}));
    assert.equal((await next).structuredContent.result.next,true);
    await d.manage('','DELETE');
    assert.equal((await f.request('/mcp/'+i.id,'POST',token.access_token)).status,404);
  }finally{await client?.close().catch(()=>{});await f.gateway.close();}
});

test('isolates 256 commands across 16 concurrent device connections',async()=>{
  const f=await fixture({timeoutMs:10000});
  const clients=[];
  try{
    const devices=await Promise.all(Array.from({length:16},async(_,index)=>{
      const d=await f.provision(),s=await d.connect(),i=d.integrations[0];
      const token=await f.authorize(d,i),client=new Client({name:'load-'+index,version:'1'});
      clients.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL(i.url),{requestInit:{headers:{authorization:'Bearer '+token.access_token}}}));
      return {s,i,client,index};
    }));
    const start=performance.now(),cpu=process.cpuUsage(),latencies=[],seen=new Set();
    for(let round=0;round<16;round++){
      await Promise.all(devices.map(async({s,i,client,index})=>{
        const t=performance.now();
        const result=client.callTool({name:'library_list',arguments:{offset:round}});
        const cmd=await s.wait(m=>m.type==='command');
        assert.equal(cmd.integration,i.id);assert.ok(!seen.has(cmd.id));seen.add(cmd.id);
        s.ws.send(JSON.stringify({type:'result',id:cmd.id,ok:true,result:{index,round}}));
        assert.deepEqual((await result).structuredContent.result,{index,round});
        latencies.push(performance.now()-t);
      }));
    }
    assert.equal(seen.size,256);
    latencies.sort((a,b)=>a-b);
    const usage=process.cpuUsage(cpu);
    console.log('GATEWAY_LOAD '+JSON.stringify({devices:16,commands:seen.size,errors:0,elapsedMs:Math.round(performance.now()-start),p95Ms:+latencies[Math.ceil(latencies.length*.95)-1].toFixed(2),cpuMs:(usage.user+usage.system)/1000,rssBytes:process.memoryUsage().rss}));
  }finally{await Promise.all(clients.map(c=>c.close().catch(()=>{})));await f.gateway.close();}
});
