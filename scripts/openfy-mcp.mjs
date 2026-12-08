#!/usr/bin/env node
// MCP stdio bridge. The device owns all application state.
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import schema from '../src/mcp/schema.js';

const tokenEqual=(a,b)=>{
  const x=Buffer.from(a||''),y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
};
const MAX_BODY=8*1024*1024;
const MAX_QUEUE=32;
export function createBridge({token=randomBytes(32).toString('hex'),mcpToken,commandTimeoutMs=90000,pollMs=15000,leaseMs=35000,tls,allowedOrigin,allowedHosts=[]}={}) {
  if(!/^[a-f0-9]{64}$/i.test(token))throw Error('Pairing token must be 64 hex characters');
  if(mcpToken!==undefined && (!/^[a-f0-9]{64}$/i.test(mcpToken)||tokenEqual(mcpToken,token)))throw Error('MCP client token must be a distinct 64-character hex secret');
  let device=null, closed=false, lastSeen=0, waiter=null, active=null;
  const queue=[];
  const clients=new Map();
  const sessionTtl=60*60*1000;
  const readBody=async(req)=>{
    let size=0;const chunks=[];
    for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)throw Error('Payload too large');chunks.push(chunk);}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
  const settle=(job,error,result)=>{
    clearTimeout(job.timer);
    if(error)job.reject(error);else job.resolve(result);
  };
  const reset=(reason)=>{
    if(waiter){waiter.send(200,{command:null});waiter=null;}
    if(active){settle(active,Error(reason+'; command outcome may be unknown. Inspect state before retrying.'));active=null;}
    while(queue.length)settle(queue.shift(),Error(reason));
    device=null;lastSeen=0;
  };
  const expired=()=>{if(device && Date.now()-lastSeen>leaseMs && (!active||active.timedOut))reset('Openfy disconnected');};
  const pump=()=>{
    if(!waiter||active||!queue.length)return;
    active=queue.shift();
    const w=waiter;waiter=null;
    w.send(200,{command:{id:active.id,name:active.name,args:active.args}});
  };
  const call=(name,args)=>{
    schema.validateTool(name,args); expired();
    if(closed||!device)throw Error('Openfy not connected. Pair in Settings > AI / MCP.');
    if(queue.length+(active?1:0)>=MAX_QUEUE)throw Error('Openfy command queue is full.');
    return new Promise((resolve,reject)=>{
      const job={id:randomUUID(),name,args,resolve,reject};
      job.timer=setTimeout(()=>{
        if(active===job){
          // Keep active as a barrier until the device reports completion or disconnects.
          job.timedOut=true;reject(Error('Device command timed out; outcome unknown. Inspect state before retrying.'));
        }else{const i=queue.indexOf(job);if(i>=0)queue.splice(i,1);reject(Error('Command expired before delivery.'));}
      },commandTimeoutMs);
      queue.push(job);pump();
    });
  };
  const handler=async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    let hostname;
    try{hostname=new URL('http://'+req.headers.host).hostname.toLowerCase();}catch{res.writeHead(400).end();return;}
    if(!['localhost','127.0.0.1','[::1]',...allowedHosts].includes(hostname)){res.writeHead(403).end();return;}
    const origin=req.headers.origin;
    if(origin && (origin===allowedOrigin || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
      res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');
      res.setHeader('Access-Control-Allow-Headers','authorization, content-type, mcp-session-id, mcp-protocol-version, mcp-method, mcp-name');
      res.setHeader('Access-Control-Allow-Methods','POST, GET, DELETE, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers','mcp-session-id');
    }else if(origin){res.writeHead(403).end();return;}
    if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
    const send=(status,data)=>{if(!res.writableEnded&&!res.destroyed){res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));}};
    if(req.url==='/mcp'&&mcpToken){
      if(!tokenEqual(req.headers.authorization,'Bearer '+mcpToken)){res.setHeader('WWW-Authenticate','Bearer');send(401,{error:'Unauthorized'});return;}
      if(req.method==='GET'){res.writeHead(405,{'Allow':'POST, DELETE'}).end();return;}
      for(const [id,client] of clients)if(Date.now()-client.lastSeen>sessionTtl)clients.delete(id);
      const clientId=req.headers['mcp-session-id'];
      if(req.method==='DELETE'){
        if(!clients.delete(clientId)){send(404,{error:'Unknown MCP session'});return;}
        res.writeHead(204).end();return;
      }
      if(req.method!=='POST'){res.writeHead(405,{'Allow':'POST, DELETE'}).end();return;}
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){send(415,{error:'Expected JSON'});return;}
      let msg;try{msg=await readBody(req);}catch(e){send(e.message==='Payload too large'?413:400,{error:'Invalid MCP request'});return;}
      if(msg?.method==='initialize'&&!clientId){
        if(clients.size>=8){send(429,{error:'Too many MCP sessions'});return;}
        const handle=createMcpHandler(api);
        const result=await handle(msg);
        if(result?.result?.protocolVersion){
          const id=randomUUID();clients.set(id,{handle,version:result.result.protocolVersion,lastSeen:Date.now()});
          res.setHeader('Mcp-Session-Id',id);
        }
        send(200,result);return;
      }
      const client=clients.get(clientId);
      if(!client){send(clientId?404:400,{error:'MCP session required'});return;}
      if(req.headers['mcp-protocol-version']&&req.headers['mcp-protocol-version']!==client.version){send(400,{error:'Unsupported MCP protocol version'});return;}
      client.lastSeen=Date.now();
      const result=await client.handle(msg);
      if(result===null){res.writeHead(202).end();return;}
      send(200,result);return;
    }
    if(req.method!=='POST'||!['/device/connect','/device/poll','/device/result','/device/disconnect'].includes(req.url)){send(404,{error:'Not found'});return;}
    if(!tokenEqual(req.headers.authorization,'Bearer '+token)){send(401,{error:'Unauthorized'});return;}
    try {
      const body=await readBody(req);
      if(typeof body.session!=='string'||!/^[a-zA-Z0-9_-]{16,128}$/.test(body.session)){send(400,{error:'Invalid session'});return;}
      expired();
      if(req.url==='/device/connect'&&!device)device=body.session;
      if(device!==body.session){send(409,{error:'Another device is paired or session expired'});return;}
      lastSeen=Date.now();
      if(req.url==='/device/connect'){send(200,{ok:true});return;}
      if(req.url==='/device/disconnect'){reset('Device disconnected');send(200,{ok:true});return;}
      if(req.url==='/device/result'){
        if(typeof body.id!=='string'||typeof body.ok!=='boolean'){send(400,{error:'Invalid result'});return;}
        if(!active||active.id!==body.id){send(409,{error:'No matching active command'});return;}
        const job=active;active=null;
        if(!job.timedOut)settle(job,body.ok?null:Error(typeof body.error==='string'?body.error.slice(0,500):'Device command failed'),body.result??null);
        send(200,{ok:true});pump();return;
      }
      if(waiter){send(409,{error:'Concurrent device poll'});return;}
      if(active){send(200,{command:null});return;}
      const timer=setTimeout(()=>{if(waiter?.res===res)waiter=null;send(200,{command:null});},pollMs);
      const w={res,send:(...args)=>{clearTimeout(timer);send(...args);}};
      waiter=w;
      res.on('close',()=>{clearTimeout(timer);if(waiter===w)waiter=null;});
      pump();
    }catch(e){send(e.message==='Payload too large'?413:400,{error:'Invalid request'});}
  };
  const server=tls?createTlsServer(tls,handler):createServer(handler);
  server.requestTimeout=30000;server.headersTimeout=10000;server.maxHeadersCount=40;
  const ticker=setInterval(expired,5000);ticker.unref();
  const api={server,token,call,status:()=>{expired();return {connected:!!device,busy:!!active,queued:queue.length};},
    close:()=>{closed=true;clients.clear();clearInterval(ticker);reset('Bridge stopped');server.closeAllConnections?.();return new Promise(resolve=>server.close(resolve));}};
  return api;
}

const versions=['2024-11-05','2025-03-26','2025-06-18','2025-11-25'];
export function createMcpHandler(bridge){
  let initialized=false,negotiated=false;
  return async message=>{
    const id=message?.id;
    const response=(result)=>({jsonrpc:'2.0',id,result});
    const error=(code,msg)=>({jsonrpc:'2.0',id:id??null,error:{code,message:msg}});
    if(!message||message.jsonrpc!=='2.0'||typeof message.method!=='string'||(id!==undefined&&id!==null&&typeof id!=='string'&&typeof id!=='number'))return error(-32600,'Invalid Request');
    if(message.method==='notifications/initialized'){if(negotiated&&id===undefined)initialized=true;return null;}
    if(id===undefined)return null;
    if(message.method==='initialize'){
      if(negotiated)return error(-32600,'MCP session already negotiated');
      const version=message.params?.protocolVersion;
      negotiated=true;
      return response({protocolVersion:versions.includes(version)?version:versions.at(-1),capabilities:{tools:{}},serverInfo:{name:'openfy',version:'1.0.0'},instructions:'Connect the Openfy app in Settings > AI / MCP. Use catalog_search before library_add, inspect mix revision before editing, and request user confirmation before destructive operations. Timeouts may have unknown outcomes; inspect state before retrying.'});
    }
    if(message.method==='ping')return response({});
    if(message.method==='server/discover')return error(-32601,'Use the 2025 MCP initialize handshake');
    if(!initialized)return error(-32002,'MCP session not initialized');
    if(message.method==='tools/list')return response({tools:[{name:'openfy_status',description:'Check whether Openfy is paired and ready.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},...schema.tools.map(({scope,...t})=>t)]});
    if(message.method==='tools/call'){
      try{
        const {name,arguments:args={}}=message.params||{};
        if(name==='openfy_status' && (!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length))throw Error('openfy_status expects no arguments');
        const result=name==='openfy_status'?bridge.status():await bridge.call(name,args);
        return response({content:[{type:'text',text:JSON.stringify(result)}],structuredContent:{result},isError:false});
      }catch(e){return response({content:[{type:'text',text:String(e.message||e).slice(0,500)}],isError:true});}
    }
    return error(-32601,'Method not found');
  };
}

async function main(){
  const host=process.env.OPENFY_MCP_HOST||'127.0.0.1';
  const port=Number(process.env.OPENFY_MCP_PORT||8766);
  const cert=process.env.OPENFY_MCP_TLS_CERT,key=process.env.OPENFY_MCP_TLS_KEY;
  if((cert&&!key)||(!cert&&key))throw Error('Both TLS cert and key required');
  const tls=cert?{cert:readFileSync(cert),key:readFileSync(key)}:undefined;
  if(!tls&&!['127.0.0.1','::1','localhost'].includes(host))throw Error('Non-loopback binding requires TLS.');
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid port');
  const httpMode=process.argv.includes('--http');
  const mcpToken=process.env.OPENFY_MCP_CLIENT_TOKEN||undefined;
  if(httpMode&&!mcpToken)throw Error('HTTP MCP requires OPENFY_MCP_CLIENT_TOKEN');
  const allowedHosts=(process.env.OPENFY_MCP_ALLOWED_HOSTS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
  if(!['127.0.0.1','::1','localhost'].includes(host)&&!allowedHosts.length)throw Error('Set OPENFY_MCP_ALLOWED_HOSTS for non-loopback binding');
  const bridge=createBridge({token:process.env.OPENFY_MCP_TOKEN||undefined,mcpToken,tls,allowedOrigin:process.env.OPENFY_MCP_WEB_ORIGIN,allowedHosts});
  await new Promise((resolve,reject)=>{bridge.server.once('error',reject);bridge.server.listen(port,host,resolve);});
  console.error('Openfy device endpoint: '+(tls?'https':'http')+'://'+host+':'+bridge.server.address().port);
  console.error('Openfy pairing token: '+bridge.token);
  if(httpMode){
    console.error('MCP Streamable HTTP endpoint: /mcp (separate Bearer authentication)');
    const stop=()=>void bridge.close().then(()=>process.exit(0));
    process.once('SIGINT',stop);process.once('SIGTERM',stop);return;
  }
  const handle=createMcpHandler(bridge);
  const input=createInterface({input:process.stdin,crlfDelay:Infinity});
  input.on('line',line=>{
    if(Buffer.byteLength(line)>MAX_BODY){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Request too large'}})+'\n');return;}
    let msg;try{msg=JSON.parse(line);}catch{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n');return;}
    void handle(msg).then(r=>{if(r)process.stdout.write(JSON.stringify(r)+'\n');});
  });
  const stop=()=>{input.close();void bridge.close().then(()=>process.exit(0));};
  input.once('close',()=>void bridge.close());process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
