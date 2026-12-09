import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {once} from 'node:events';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {createEmbeddedServer}=require('../../src/mcp/embeddedServer.js');
const {createEmbeddedOAuth}=require('../../src/mcp/embeddedOAuth.js');
const {attachHttpSocket}=require('../../src/mcp/embeddedHttp.js');
const {createTunnel}=require('../../src/mcp/tunnelTransport.js');
const {defaultPolicy}=require('../../src/mcp/permissions.js');
const random=()=>randomBytes(32).toString('base64url');
const digest=async value=>createHash('sha256').update(value).digest('base64url');
const integration={id:randomUUID(),name:'Fixture',token:random(),policy:{...defaultPolicy(),playlists:'write'}};
function fixture(execute=async(name,args)=>({name,args})){
  const integrations=new Map([[integration.id,{...integration}]]);
  const getIntegration=id=>integrations.get(id);
  const oauth=createEmbeddedOAuth({random,uuid:randomUUID,digest,getIntegration,onChange:()=>{}});
  const server=createEmbeddedServer({execute,getIntegration,authorize:oauth.authorize,healthNonce:'fixture'});
  const handle=async(req,origin)=>await oauth.handle(req,origin)||server.handle(req,origin);
  return {oauth,server,handle,integrations};
}
test('embedded MCP owns real HTTP socket, authentication and permissions',async()=>{
  const f=fixture(),s=createServer(socket=>attachHttpSocket(socket,req=>f.server.handle(req)));
  s.listen(0,'127.0.0.1');await once(s,'listening');
  try{
    const base='http://127.0.0.1:'+s.address().port,endpoint=base+'/mcp/'+integration.id;
    const req=(method,params={},token=integration.token)=>fetch(endpoint,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    assert.equal((await(await fetch(base+'/health')).json()).nonce,'fixture');
    const probe=randomUUID();
    assert.equal((await(await fetch(base+'/health?probe='+probe)).json()).probe,probe);
    assert.equal((await req('tools/list',{},'invalid')).status,401);
    const tools=(await(await req('tools/list')).json()).result.tools;
    assert.ok(tools.some(t=>t.name==='playlist_create'));assert.ok(!tools.some(t=>t.name==='playlist_delete'));
    assert.equal((await(await req('tools/call',{name:'playlist_create',arguments:{title:'Test'}})).json()).result.structuredContent.result.name,'playlist_create');
    assert.equal((await(await req('tools/call',{name:'playlist_delete',arguments:{id:'p',confirm:true}})).json()).result.isError,true);
    f.integrations.delete(integration.id);
    assert.equal((await req('tools/list')).status,404);
  }finally{f.server.stop();await new Promise(resolve=>s.close(resolve));}
});
test('on-device OAuth PKCE approval, resource scope, refresh rotation and revocation',async()=>{
  const f=fixture(),origin='https://example.tunnelmole.net',resource=origin+'/mcp/'+integration.id;
  const req=(method,path,body,headers={})=>f.handle({method,path,body,headers},origin);
  const registration=await req('POST','/register',{client_name:'Client',redirect_uris:['https://client.example/callback'],token_endpoint_auth_method:'none'});
  assert.equal(registration.status,201);const client_id=registration.body.client_id;
  const verifier=random(),challenge=await digest(verifier),redirect_uri='https://client.example/callback';
  const page=await req('GET','/authorize?'+new URLSearchParams({client_id,redirect_uri,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',state:'state',resource}));
  assert.equal(page.status,200);const id=page.body.match(/name="id" value="([^"]+)"/)[1],ticket=page.body.match(/name="ticket" value="([^"]+)"/)[1];
  const a=f.oauth.list()[0];assert.equal(a.id,id);assert.throws(()=>f.oauth.decide(id,'wrong',true));
  assert.equal((await req('POST','/authorize/continue',new URLSearchParams({id,ticket}).toString())).status,200);
  f.oauth.decide(id,a.code,true);
  const redirect=await req('POST','/authorize/continue',new URLSearchParams({id,ticket}).toString());
  assert.equal(redirect.status,303);
  const code=new URL(redirect.headers.location).searchParams.get('code');
  const exchange=overrides=>req('POST','/token',new URLSearchParams({grant_type:'authorization_code',client_id,redirect_uri,code,code_verifier:verifier,resource,...overrides}).toString());
  assert.equal((await exchange({code_verifier:random()})).status,400);
  const exchanged=await Promise.all([exchange({}),exchange({})]);assert.deepEqual(exchanged.map(r=>r.status).sort(),[200,400]);
  const tokens=exchanged.find(r=>r.status===200).body;
  assert.equal(f.oauth.authorize(integration,'Bearer '+tokens.access_token),true);
  const refresh=()=>req('POST','/token',new URLSearchParams({grant_type:'refresh_token',client_id,refresh_token:tokens.refresh_token,resource}).toString());
  const rotated=await refresh();assert.equal(rotated.status,200);
  assert.equal((await refresh()).status,400);
  assert.equal(f.oauth.authorize(integration,'Bearer '+tokens.access_token),false);
  f.oauth.revoke(integration.id);assert.equal(f.oauth.authorize(integration,'Bearer '+rotated.body.access_token),false);
});
test('tunnel forwards only validated HTTP envelopes and does not expose tools before health verification',async()=>{
  class Socket{static last;readyState=1;sent=[];constructor(){Socket.last=this;}send(data){this.sent.push(JSON.parse(data));}close(){this.readyState=3;this.onclose?.();}}
  const f=fixture(),states=[];
  let verify;
  const t=createTunnel({WebSocketImpl:Socket,clientId:randomUUID(),handle:f.handle,onState:s=>states.push(s),verify:()=>new Promise(r=>{verify=r;})});
  try{
    const ws=Socket.last;ws.onopen();
    const assigned=ws.onmessage({data:JSON.stringify({type:'hostnameAssigned',hostname:'fixture.tunnelmole.net'})});
    const frame=(requestId,url,body,proto='https')=>ws.onmessage({data:JSON.stringify({type:'forwardedRequest',requestId,url,method:body?'POST':'GET',headers:{authorization:'Bearer '+integration.token,'content-type':'application/json','x-forwarded-proto':proto},body:body?Buffer.from(JSON.stringify(body)).toString('base64'):''})});
    await frame('first','/mcp/'+integration.id,{jsonrpc:'2.0',id:1,method:'tools/list'});assert.equal(ws.sent.at(-1).statusCode,503);
    await frame('health','/health');assert.equal(ws.sent.at(-1).statusCode,200);
    verify();await assigned;assert.equal(states.at(-1).phase,'connected');
    await ws.onmessage({data:JSON.stringify({type:'forwardedRequest',requestId:'head',url:'/health',method:'HEAD',headers:{'x-forwarded-proto':'https'},body:''})});
    assert.equal(ws.sent.at(-1).statusCode,405);assert.equal(ws.readyState,1);
    await ws.onmessage({data:JSON.stringify({type:'forwardedRequest',requestId:'options',url:'/mcp/'+integration.id,method:'OPTIONS',headers:{'x-forwarded-proto':'https'},body:''})});
    assert.equal(ws.sent.at(-1).statusCode,405);assert.equal(ws.readyState,1);
    await frame('insecure','/mcp/'+integration.id,{jsonrpc:'2.0',id:1,method:'tools/list'},'http');assert.equal(ws.sent.at(-1).statusCode,403);
    await frame('second','/mcp/'+integration.id,{jsonrpc:'2.0',id:1,method:'tools/list'});assert.equal(ws.sent.at(-1).statusCode,200);
    const data=JSON.parse(Buffer.from(ws.sent.at(-1).body,'base64').toString());assert.ok(data.result.tools.some(t=>t.name==='playlist_create'));
    await frame('second','/mcp/'+integration.id,{jsonrpc:'2.0',id:2,method:'tools/call'});assert.equal(ws.readyState,3);
  }finally{t.close();}
});
test('public revalidation detects stale OPEN sockets, coalesces checks and invalidates copied links',async()=>{
  class Socket{static last;readyState=1;constructor(){Socket.last=this;}send(){}close(){this.readyState=3;this.onclose?.();}}
  let count=0,finish,fail;
  const states=[];
  const t=createTunnel({WebSocketImpl:Socket,clientId:randomUUID(),handle:async()=>({status:200,body:null,headers:{}}),onState:s=>states.push(s),verify:()=>{count++;return new Promise((resolve,reject)=>{finish=resolve;fail=reject;});}});
  try{
    const ws=Socket.last;ws.onopen();
    const assigned=ws.onmessage({data:JSON.stringify({type:'hostnameAssigned',hostname:'fixture.tunnelmole.net'})});
    finish();await assigned;
    const a=t.recheck(),b=t.recheck();
    assert.equal(a,b);assert.equal(states.at(-1).origin,null);
    await Promise.resolve();assert.equal(count,2);
    finish();assert.equal(await a,true);assert.equal(states.at(-1).origin,'https://fixture.tunnelmole.net');
    const stale=t.recheck();await Promise.resolve();
    assert.equal(ws.readyState,1);
    fail(Error('HTTP 404 No matching tunnelmole domain'));
    assert.equal(await stale,false);
    assert.equal(states.at(-1).phase,'error');assert.equal(states.at(-1).origin,null);assert.equal(ws.readyState,3);
    assert.equal(await t.recheck(),false);
  }finally{t.close();}
});
test('does not duplicate or start a second command while the first is executing',async()=>{
  let finish;const f=fixture(()=>new Promise(r=>{finish=r;}));
  const req={method:'POST',path:'/mcp/'+integration.id,headers:{authorization:'Bearer '+integration.token,'content-type':'application/json'},body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'playlist_create',arguments:{title:'Test'}}}};
  const first=f.server.handle(req);
  assert.equal(f.server.busy(),true);
  assert.equal((await f.server.handle(req)).body.result.isError,true);
  f.server.stop();finish({created:true});
  assert.match((await first).body.result.content[0].text,/outcome may be unknown/);
  assert.equal(f.server.busy(),false);
});
