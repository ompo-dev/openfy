import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import schema from '../src/mcp/schema.js';
import permissions from '../src/mcp/permissions.js';

const {allowed,normalizePolicy,defaultPolicy}=permissions;
const secret=()=>randomBytes(32).toString('base64url');
const hash=s=>createHash('sha256').update(s).digest('base64url');
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const bearer=req=>/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization||'')?.[1]||'';
const limit=8*1024*1024;
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fail=(status,message)=>Object.assign(Error(message),{status});
const json=(res,status,data,headers={})=>{if(!res.writableEnded&&!res.destroyed){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...headers});res.end(JSON.stringify(data));}};
const html=(res,body,status=200)=>{res.writeHead(status,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'referrer-policy':'no-referrer','x-content-type-options':'nosniff'});res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Openfy MCP</title><style>body{font:17px system-ui;max-width:460px;margin:60px auto;padding:20px;background:#121212;color:white}a,button{color:#b6e4c0}code{font-size:24px}button{background:#333;border:0;padding:14px;border-radius:8px}</style>'+body);};
async function body(req,form=false,max=limit){
  let bytes=0;const chunks=[];
  for await(const chunk of req){bytes+=chunk.length;if(bytes>max)throw fail(413,'Request too large');chunks.push(chunk);}
  const raw=Buffer.concat(chunks).toString('utf8');
  try{
    if(form){const p=new URLSearchParams(raw);if(new Set(p.keys()).size!==[...p.keys()].length)throw Error();return Object.fromEntries(p);}
    const value=JSON.parse(raw);if(!value||typeof value!=='object'||Array.isArray(value))throw Error();return value;
  }catch{throw fail(400,'Invalid body');}
}
function redirectUri(input,local){
  try{const u=new URL(input);return !u.username&&!u.password&&!u.hash&&(u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)));}catch{return false;}
}
export function createGateway({origin,allowLocal=false,webOrigins=[],now=Date.now,timeoutMs=90000,maxDevices=500,provisionLimit=20,trustProxy=false,stateFile}={}){
  const base=new URL(origin);
  if(base.pathname!=='/'||base.search||base.hash||base.username||base.password||(!allowLocal&&base.protocol!=='https:'))throw Error('Public HTTPS origin required');
  if(allowLocal&&base.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(base.hostname))throw Error('Local HTTP must be loopback');
  origin=base.origin;
  const devices=new Map(), integrations=new Map(), clients=new Map(), pending=new Map(), codes=new Map(), grants=new Map(), refreshTokens=new Map(), rate=new Map();
  const idleTtl=24*60*60*1000, accessTtl=60*60*1000;
  const persistent={devices,integrations,clients,grants,refreshTokens};
  if(stateFile){
    stateFile=resolve(stateFile);mkdirSync(dirname(stateFile),{recursive:true,mode:0o700});
    if(existsSync(stateFile)){
      const saved=JSON.parse(readFileSync(stateFile,'utf8'));
      if(saved.version!==1||saved.origin!==origin)throw Error('Gateway state format/origin mismatch');
      for(const [name,map] of Object.entries(persistent)){
        if(!Array.isArray(saved[name]))throw Error('Invalid gateway state');
        for(const [key,value] of saved[name])map.set(key,name==='devices'?{...value,ws:null,ready:false,active:null}:value);
      }
    }
  }
  function persist(){
    if(!stateFile)return;
    const data={version:1,origin,...Object.fromEntries(Object.entries(persistent).map(([name,map])=>[name,[...map].map(([key,value])=>[key,name==='devices'?{id:value.id,secretHash:value.secretHash,seen:value.seen}:value])]))};
    const tmp=stateFile+'.tmp';
    writeFileSync(tmp,JSON.stringify(data),{mode:0o600});chmodSync(tmp,0o600);renameSync(tmp,stateFile);
  }
  const resource=i=>origin+'/mcp/'+i.id;
  const ip=req=>trustProxy?String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',').at(-1).trim():req.socket.remoteAddress;
  function throttle(key,max,window=60000){
    const t=now();let bucket=rate.get(key);
    if(!bucket||bucket.until<=t){if(rate.size>=20000)throw fail(429,'Rate capacity reached');bucket={count:0,until:t+window};rate.set(key,bucket);}
    if(++bucket.count>max)throw fail(429,'Too many requests');
  }
  const getDevice=(req,id)=>{
    const d=devices.get(id);if(!d||!same(hash(bearer(req)),d.secretHash))throw fail(401,'Unauthorized');
    d.seen=now();return d;
  };
  const getIntegration=(d,id)=>{const i=integrations.get(id);if(!i||i.device!==d.id)throw fail(404,'Integration not found');return i;};
  const send=(d,data)=>{if(d?.ws?.readyState!==WebSocket.OPEN)return false;if(d.ws.bufferedAmount>limit){d.ws.close(1013,'Backpressure');return false;}d.ws.send(JSON.stringify(data));return true;};
  function rejectJob(d,reason,unknown=false){
    if(!d.active)return;
    clearTimeout(d.active.timer);d.active.reject(Error(reason+(unknown?'; outcome unknown. Inspect state before retrying.':'')));d.active=null;
  }
  function revoke(i){
    integrations.delete(i.id);
    for(const [k,g] of grants)if(g.integration===i.id)grants.delete(k);
    for(const [k,g] of refreshTokens)if(g.integration===i.id)refreshTokens.delete(k);
    for(const [k,p] of pending)if(p.integration===i.id)pending.delete(k);
    for(const [k,c] of codes)if(c.integration===i.id)codes.delete(k);
  }
  function removeDevice(d){
    rejectJob(d,'Device disabled',true);d.ws?.close(1000,'Disabled');
    for(const i of integrations.values())if(i.device===d.id)revoke(i);
    devices.delete(d.id);
  }
  function prune(){
    const t=now();for(const [k,b] of rate)if(b.until<=t)rate.delete(k);
    for(const map of [pending,codes,grants,refreshTokens,clients])for(const [k,v] of map)if(v.expires<=t)map.delete(k);
    for(const d of devices.values())if(!d.ws&&d.seen+idleTtl*30<=t)removeDevice(d);
  }
  const state=d=>({integrations:[...integrations.values()].filter(i=>i.device===d.id).map(i=>({id:i.id,name:i.name,policy:i.policy,url:resource(i),createdAt:i.createdAt,lastAccess:i.lastAccess,authorized:[...grants.values()].filter(g=>g.integration===i.id&&g.expires>now()).length})),approvals:[...pending.values()].filter(p=>p.device===d.id&&!p.decision&&p.expires>now()).map(p=>({id:p.id,code:p.code,name:p.name,client:p.clientName,expires:p.expires})),connected:!!d.ws});
  const publish=d=>send(d,{type:'state',...state(d)});
  function call(i,name,args){
    schema.validateTool(name,args);
    if(!allowed(name,i.policy))throw Error('Tool not permitted');
    const d=devices.get(i.device);
    if(!d?.ws||!d.ready)throw Error('Openfy offline. Open the application and try again.');
    if(d.active)throw Error('Openfy busy. Try again after the current command completes.');
    return new Promise((resolve,reject)=>{
      const id=randomUUID(),job={id,integration:i.id,resolve,reject,timer:null};
      job.timer=setTimeout(()=>{
        reject(Error('Command timed out; outcome unknown. Inspect state before retrying.'));
        // Keep the barrier until the device reports completion or reconnects.
      },timeoutMs);
      d.active=job;
      if(!send(d,{type:'command',id,integration:i.id,name,args})){rejectJob(d,'Device disconnected',true);}
    });
  }
  function authenticate(req,i){
    const g=grants.get(hash(bearer(req)));
    return g&&g.integration===i.id&&g.expires>now()?g:null;
  }
  async function handleMcp(req,res,i){
    const g=authenticate(req,i);
    if(!g){json(res,401,{error:'Unauthorized'},{'www-authenticate':'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp/'+i.id+'"'});return;}
    throttle('grant:'+g.id,180);
    if(req.method!=='POST'){res.writeHead(405,{allow:'POST'}).end();return;}
    i.lastAccess=now();const d=devices.get(i.device);
    const server=new Server({name:'openfy',version:'2.0.0'},{capabilities:{tools:{}}});
    server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'openfy_status',description:'Check availability of this Openfy integration',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},...schema.tools.filter(t=>allowed(t.name,i.policy)).map(({scope,...t})=>t)]}));
    server.setRequestHandler(CallToolRequestSchema,async({params})=>{
      try{
        if(!integrations.has(i.id)||!authenticate(req,i))throw Error('Integration revoked or expired');
        const args=params.arguments??{};
        let result;
        if(params.name==='openfy_status'){if(Object.keys(args).length)throw Error('No arguments expected');result={connected:!!d?.ws&&!!d.ready,busy:!!d?.active};}
        else result=await call(i,params.name,args);
        return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:{result},isError:false};
      }catch(e){return {content:[{type:'text',text:String(e.message).slice(0,500)}],isError:true};}
    });
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    try{await server.connect(transport);await transport.handleRequest(req,res,req.method==='POST'?await body(req):undefined);}
    finally{await server.close().catch(()=>{});await transport.close().catch(()=>{});}
  }
  async function route(req,res){
    res.setHeader('cache-control','no-store');
    res.setHeader('x-content-type-options','nosniff');
    const requestOrigin=req.headers.origin;
    if(requestOrigin){
      if(!webOrigins.includes(requestOrigin)&&requestOrigin!==origin)throw fail(403,'Origin denied');
      res.setHeader('access-control-allow-origin',requestOrigin);res.setHeader('vary','Origin');
      res.setHeader('access-control-allow-headers','authorization, content-type, mcp-protocol-version, mcp-session-id');
      res.setHeader('access-control-allow-methods','GET, POST, DELETE, OPTIONS');
    }
    if(req.headers.host!==base.host&&!allowLocal&&!(req.url==='/health'&&req.socket.remoteAddress&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)))throw fail(403,'Host denied');
    if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
    const u=new URL(req.url,origin),p=u.pathname;
    if(req.url.length>8192)throw fail(414,'URI too long');
    if(p==='/health'&&req.method==='GET'){json(res,200,{ok:true});return;}
    if(p==='/v1/devices'&&req.method==='POST'){
      throttle('provision:'+ip(req),provisionLimit);
      prune();if(devices.size>=maxDevices)throw fail(503,'Device capacity reached');
      const key=secret(),id=randomUUID();
      const d={id,secretHash:hash(key),ws:null,ready:false,seen:now(),active:null};
      devices.set(id,d);
      const i={id:randomUUID(),device:id,name:'Minha IA',policy:defaultPolicy(),createdAt:now(),lastAccess:null};
      integrations.set(i.id,i);
      persist();
      json(res,201,{id,token:key,...state(d)});return;
    }
    const dm=/^\/v1\/devices\/([a-f0-9-]+)(?:\/(integrations|approve|revoke)(?:\/([a-f0-9-]+))?)?$/.exec(p);
    if(dm){
      const d=getDevice(req,dm[1]);throttle('device:'+d.id,180);
      if(!dm[2]&&req.method==='GET'){json(res,200,state(d));return;}
      if(!dm[2]&&req.method==='DELETE'){removeDevice(d);persist();json(res,200,{ok:true});return;}
      if(dm[2]==='integrations'&&req.method==='POST'){
        const b=await body(req,false,8192);const name=typeof b.name==='string'?b.name.trim():'';
        if(!name||name.length>64)throw fail(400,'Invalid integration name');
        let policy;try{policy=normalizePolicy(b.policy);}catch{throw fail(400,'Invalid policy');}
        let i;
        if(dm[3]){i=getIntegration(d,dm[3]);i.name=name;i.policy=policy;}
        else{if(state(d).integrations.length>=10)throw fail(429,'Integration limit');i={id:randomUUID(),device:d.id,name,policy,createdAt:now(),lastAccess:null};integrations.set(i.id,i);}
        persist();publish(d);json(res,200,state(d));return;
      }
      if(dm[2]==='revoke'&&req.method==='POST'){revoke(getIntegration(d,dm[3]));persist();publish(d);json(res,200,state(d));return;}
      if(dm[2]==='approve'&&req.method==='POST'){
        const b=await body(req,false,8192),a=pending.get(dm[3]);
        if(!a||a.device!==d.id||a.expires<=now()||a.decision)throw fail(404,'Approval expired');
        if(typeof b.approve!=='boolean'||b.code!==a.code)throw fail(400,'Approval code mismatch');
        a.decision=b.approve?'approved':'denied';publish(d);json(res,200,state(d));return;
      }
      throw fail(405,'Method not allowed');
    }
    if(p==='/.well-known/oauth-authorization-server'&&req.method==='GET'){
      json(res,200,{issuer:origin,authorization_endpoint:origin+'/authorize',token_endpoint:origin+'/token',registration_endpoint:origin+'/register',response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],scopes_supported:['openfy']});return;
    }
    const pm=/^\/\.well-known\/oauth-protected-resource\/mcp\/([a-f0-9-]+)$/.exec(p);
    if(pm&&req.method==='GET'){const i=integrations.get(pm[1]);if(!i)throw fail(404,'Not found');json(res,200,{resource:resource(i),authorization_servers:[origin],scopes_supported:['openfy'],bearer_methods_supported:['header']});return;}
    if(p==='/register'&&req.method==='POST'){
      throttle('register:'+ip(req),60);prune();if(clients.size>=2000)throw fail(429,'Client capacity');
      const b=await body(req,false,16384);
      if(!Array.isArray(b.redirect_uris)||!b.redirect_uris.length||b.redirect_uris.length>5||!b.redirect_uris.every(x=>typeof x==='string'&&x.length<=2048&&redirectUri(x,allowLocal))||b.token_endpoint_auth_method&&b.token_endpoint_auth_method!=='none')throw fail(400,'Invalid client metadata');
      const client_id=randomUUID(),client_name=String(b.client_name||'MCP client').slice(0,80);
      clients.set(client_id,{redirects:b.redirect_uris,name:client_name,expires:now()+idleTtl*7});
      persist();
      json(res,201,{client_id,client_name,redirect_uris:b.redirect_uris,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']});return;
    }
    if(p==='/authorize'&&req.method==='GET'){
      throttle('authorize:'+ip(req),60);prune();
      const q=u.searchParams;
      if(new Set(q.keys()).size!==[...q.keys()].length)throw fail(400,'Duplicate parameters');
      const client=clients.get(q.get('client_id')),redir=q.get('redirect_uri'),challenge=q.get('code_challenge'),target=q.get('resource');
      const i=[...integrations.values()].find(x=>resource(x)===target);
      if(!client||client.expires<=now()||!client.redirects.includes(redir)||!i||q.get('response_type')!=='code'||q.get('code_challenge_method')!=='S256'||!/^[A-Za-z0-9_-]{43}$/.test(challenge||'')||!q.get('state')||(q.get('scope')&&!['openfy'].includes(q.get('scope'))))throw fail(400,'Invalid authorization request');
      const d=devices.get(i.device);
      if(!d?.ws||!d.ready){html(res,'<h1>Abra o Openfy</h1><p>O aplicativo precisa estar conectado para autorizar esta IA. Recarregue esta página depois.</p>',409);return;}
      if([...pending.values()].filter(a=>a.device===d.id&&a.expires>now()).length>=5)throw fail(429,'Too many pending approvals');
      const id=randomUUID(),ticket=secret(),code=randomBytes(4).toString('hex').toUpperCase();
      pending.set(id,{id,ticketHash:hash(ticket),code,integration:i.id,device:d.id,name:i.name,clientName:client.name,clientId:q.get('client_id'),redirect: redir,challenge,state:q.get('state'),expires:now()+300000});
      publish(d);
      html(res,'<h1>Autorizar '+escape(i.name)+'</h1><p>Cliente: '+escape(client.name)+'</p><p>Confira este código no Openfy antes de aprovar:</p><code>'+code+'</code><p>Depois, volte aqui e continue.</p><form action="/authorize/continue" method="post"><input type="hidden" name="id" value="'+id+'"><input type="hidden" name="ticket" value="'+ticket+'"><button>Continuar</button></form>');return;
    }
    if(p==='/authorize/continue'&&req.method==='POST'){
      const b=await body(req,true,8192),a=pending.get(b.id);
      if(!a||a.expires<=now()||!same(hash(b.ticket||''),a.ticketHash))throw fail(400,'Approval expired');
      if(!a.decision){html(res,'<h1>Aguardando autorização</h1><p>Confira o código <code>'+escape(a.code)+'</code> no Openfy.</p><form action="/authorize/continue" method="post"><input type="hidden" name="id" value="'+escape(a.id)+'"><input type="hidden" name="ticket" value="'+escape(b.ticket)+'"><button>Continuar</button></form>');return;}
      pending.delete(a.id);
      const dest=new URL(a.redirect);dest.searchParams.set('state',a.state);dest.searchParams.set('iss',origin);
      if(a.decision==='denied')dest.searchParams.set('error','access_denied');
      else{const code=secret();codes.set(hash(code),{...a,expires:now()+60000});dest.searchParams.set('code',code);}
      res.writeHead(303,{location:dest.href}).end();return;
    }
    if(p==='/token'&&req.method==='POST'){
      throttle('token:'+ip(req),120);
      const b=await body(req,true,16384),refresh=b.grant_type==='refresh_token';
      const key=hash((refresh?b.refresh_token:b.code)||''),a=(refresh?refreshTokens:codes).get(key);
      if(!a||a.expires<=now()||a.clientId!==b.client_id||!integrations.has(a.integration)||b.resource&&b.resource!==resource(integrations.get(a.integration))||b.scope&&b.scope!=='openfy'||(!refresh&&(b.grant_type!=='authorization_code'||a.redirect!==b.redirect_uri||!/^[A-Za-z0-9._~-]{43,128}$/.test(b.code_verifier||'')||!same(hash(b.code_verifier),a.challenge)))){json(res,400,{error:'invalid_grant'});return;}
      // Rotate refresh tokens and invalidate earlier access tokens for this client/integration.
      (refresh?refreshTokens:codes).delete(key);
      for(const map of [grants,refreshTokens])for(const [k,g] of map)if(g.integration===a.integration&&g.clientId===a.clientId)map.delete(k);
      if([...refreshTokens.values()].filter(g=>g.integration===a.integration).length>=16)throw fail(429,'Authorized client limit');
      const access=secret(),nextRefresh=secret(),claim={id:randomUUID(),integration:a.integration,device:a.device,clientId:a.clientId};
      grants.set(hash(access),{...claim,expires:now()+accessTtl});
      refreshTokens.set(hash(nextRefresh),{...claim,expires:now()+idleTtl*7});
      persist();
      publish(devices.get(a.device));json(res,200,{access_token:access,refresh_token:nextRefresh,token_type:'Bearer',expires_in:accessTtl/1000,scope:'openfy'});return;
    }
    const mm=/^\/mcp\/([a-f0-9-]+)$/.exec(p);
    if(mm){const i=integrations.get(mm[1]);if(!i)throw fail(404,'Integration not found');await handleMcp(req,res,i);return;}
    throw fail(404,'Not found');
  }
  const server=createServer((req,res)=>{void route(req,res).catch(e=>json(res,e.status||500,{error:e.status?e.message:'Gateway request failed'}));});
  server.requestTimeout=30000;server.headersTimeout=10000;server.maxHeadersCount=60;
  const wss=new WebSocketServer({noServer:true,maxPayload:limit,perMessageDeflate:false});
  server.on('upgrade',(req,socket,head)=>{
    const match=/^\/v1\/devices\/([a-f0-9-]+)\/socket$/.exec(req.url);
    if(!match||!allowLocal&&req.headers.host!==base.host||req.headers.origin&&!webOrigins.includes(req.headers.origin)&&req.headers.origin!==origin){socket.destroy();return;}
    try{throttle('socket:'+ip(req),Math.max(60,maxDevices*2));}catch{socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');return;}
    if(wss.clients.size>=maxDevices*2+32){socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');return;}
    const d=devices.get(match[1]);
    if(!d){socket.destroy();return;}
    // Token is sent in the first frame, not URL/query string. No work before auth.
    wss.handleUpgrade(req,socket,head,ws=>{
      let authenticated=false;
      ws.alive=true;
      ws.on('pong',()=>{ws.alive=true;});
      const timer=setTimeout(()=>ws.close(1008,'Authentication required'),5000);
      ws.on('error',()=>{});
      ws.on('message',raw=>{
        let msg;try{msg=JSON.parse(raw.toString());}catch{ws.close(1008,'Invalid message');return;}
        if(!authenticated){
          if(msg?.type!=='auth'||typeof msg.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(msg.token)||!same(hash(msg.token),d.secretHash)||devices.get(d.id)!==d){ws.close(1008,'Unauthorized');return;}
          clearTimeout(timer);authenticated=true;
          if(d.ws&&d.ws!==ws){rejectJob(d,'Device reconnected',true);d.ws.close(1000,'Replaced');}
          d.ws=ws;d.ready=false;d.seen=now();publish(d);return;
        }
        if(d.ws!==ws)return;
        d.seen=now();
        if(msg?.type==='ready'&&!d.active){d.ready=true;publish(d);return;}
        if(msg?.type==='result'&&d.active?.id===msg.id&&typeof msg.ok==='boolean'){
          const job=d.active;clearTimeout(job.timer);d.active=null;
          if(!integrations.has(job.integration))job.reject(Error('Integration revoked; outcome may be unknown'));
          else if(msg.ok)job.resolve(msg.result??null);
          else job.reject(Error(typeof msg.error==='string'?msg.error.slice(0,500):'Device command failed'));
        }
      });
      ws.on('close',()=>{clearTimeout(timer);if(d.ws===ws){d.ws=null;d.ready=false;d.seen=now();rejectJob(d,'Device disconnected',true);}});
    });
  });
  const heartbeat=setInterval(()=>{prune();for(const ws of wss.clients){if(ws.alive===false){ws.terminate();continue;}ws.alive=false;ws.ping();}},20000);heartbeat.unref();
  const checkpoint=setInterval(()=>{try{persist();}catch{console.error('Gateway checkpoint failed');}},60000);checkpoint.unref();
  return {server,close:async()=>{clearInterval(heartbeat);clearInterval(checkpoint);persist();for(const d of devices.values())rejectJob(d,'Gateway stopped',true);for(const ws of wss.clients)ws.terminate();wss.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const origin=process.env.OPENFY_GATEWAY_ORIGIN;
  if(!origin)throw Error('Set OPENFY_GATEWAY_ORIGIN to the public HTTPS origin');
  const allowLocal=process.env.OPENFY_GATEWAY_LOCAL==='1';
  const gateway=createGateway({origin,allowLocal,webOrigins:(process.env.OPENFY_GATEWAY_WEB_ORIGINS||'').split(',').filter(Boolean),trustProxy:process.env.OPENFY_GATEWAY_TRUST_PROXY==='1',stateFile:process.env.OPENFY_GATEWAY_STATE_FILE});
  gateway.server.listen(Number(process.env.PORT||8766),allowLocal?'127.0.0.1':'0.0.0.0',()=>console.log('Openfy gateway listening'));
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void gateway.close());
}
