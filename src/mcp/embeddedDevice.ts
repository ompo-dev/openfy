import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { Buffer } from 'buffer';
import { createOpenfyCommands } from './commands';
import { defaultPolicy,normalizePolicy,type Policy } from './permissions';
import { createEmbeddedServer,type EmbeddedIntegration,type HttpRequest,type HttpResponse } from './embeddedServer';
import { createEmbeddedOAuth,type Approval } from './embeddedOAuth';
import { attachHttpSocket } from './embeddedHttp';
import { createTunnel } from './tunnelTransport';
import type TcpSocket from 'react-native-tcp-socket';

export type Integration={id:string;name:string;policy:Policy;url:string;createdAt:number;lastAccess:number|null;authorized:number};
type Internal=EmbeddedIntegration&{name:string;createdAt:number;lastAccess:number|null};
type Profile=Pick<Internal,'id'|'name'|'policy'|'createdAt'>;
type Preference={version:1;enabled:boolean;profiles:Profile[]};
const preferenceKey='openfy.mcp.embedded.preference.v1';
let management:Promise<unknown>=Promise.resolve();
function serialize<T>(fn:()=>Promise<T>):Promise<T>{
  const job=management.catch(()=>{}).then(fn);
  management=job;return job;
}
async function readPreference():Promise<Preference|null>{
  const raw=await AsyncStorage.getItem(preferenceKey);
  if(!raw)return null;
  const value=JSON.parse(raw);
  if(value?.version!==1||typeof value.enabled!=='boolean'||!Array.isArray(value.profiles)||value.profiles.length>10)throw Error('Preferências MCP inválidas.');
  const ids=new Set<string>();
  const profiles=value.profiles.map((p:Profile)=>{
    if(typeof p.id!=='string'||!/^[a-f0-9-]{36}$/.test(p.id)||ids.has(p.id)||typeof p.name!=='string'||!p.name.trim()||p.name.length>64||!Number.isFinite(p.createdAt))throw Error('Perfil MCP inválido.');
    ids.add(p.id);return {id:p.id,name:p.name,policy:normalizePolicy(p.policy),createdAt:p.createdAt};
  });
  return {version:1,enabled:value.enabled,profiles};
}
const persist=(enabled:boolean,profiles:Profile[])=>AsyncStorage.setItem(preferenceKey,JSON.stringify({version:1,enabled,profiles}));
const profileOf=({id,name,policy,createdAt}:Internal):Profile=>({id,name,policy,createdAt});
type State={enabled:boolean;restored:boolean;phase:'disabled'|'connecting'|'connected'|'offline'|'error';message:string;integrations:Integration[];approvals:Approval[];localAddress:string|null;nativePhase:'idle'|'starting'|'ready'|'error';nativeError:string|null};
let state:State={enabled:false,restored:false,phase:'disabled',message:'Desativado',integrations:[],approvals:[],localAddress:null,nativePhase:'idle',nativeError:null};
const subscribers=new Set<()=>void>();
export const getEmbeddedState=()=>state;
export const subscribeEmbedded=(fn:()=>void)=>{subscribers.add(fn);return ()=>{subscribers.delete(fn);};};
function publish(patch:Partial<State>){state={...state,...patch};subscribers.forEach(fn=>fn());}
const random=()=>Buffer.from(Crypto.getRandomBytes(32)).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const digest=async(value:string)=>(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,value,{encoding:Crypto.CryptoEncoding.BASE64})).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
type Session={
  integrations:Map<string,Internal>;
  protocol:ReturnType<typeof createEmbeddedServer>;
  oauth:ReturnType<typeof createEmbeddedOAuth>;
  server:ReturnType<typeof TcpSocket.createServer>|null;
  sockets:Set<{destroy:()=>void}>;
  tunnel:ReturnType<typeof createTunnel>|null;
  subscription:{remove:()=>void}|null;
  origin:string|null;
  lastOrigin:string|null;
  nonce:string;
  closed:boolean;
  epoch:number;
  retry:ReturnType<typeof setTimeout>|null;
  healthTimer:ReturnType<typeof setTimeout>|null;
  attempts:number;
  clientId:string;
  starting:boolean;
  nativeReady:boolean;
  cancelNativeStart:(()=>void)|null;
  nativeStarting:boolean;
  nativeRetry:ReturnType<typeof setTimeout>|null;
  nativeAttempts:number;
  diagnostic:Internal|null;
};
let current:Session|null=null,previous:Session|null=null;
const live=(s:Session)=>current===s&&!s.closed;
function sync(s:Session){
  if(!live(s))return;
  publish({integrations:[...s.integrations.values()].map(({token:_,...i})=>({...i,url:s.origin?s.origin+'/mcp/'+i.id:'',authorized:s.oauth.authorized(i.id)})),approvals:s.oauth.list()});
}
function makeIntegration(s:Session,name:string,policy:Policy,id?:string){
  name=name.trim();if(!name||name.length>64)throw Error('Nome inválido.');
  const existing=id?s.integrations.get(id):undefined;
  if(id&&!existing)throw Error('Integração não encontrada.');
  if(!existing&&s.integrations.size>=10)throw Error('Limite de dez integrações.');
  const value:Internal={id:existing?.id??Crypto.randomUUID(),token:existing?.token??random(),name,policy:normalizePolicy(policy),createdAt:existing?.createdAt??Date.now(),lastAccess:existing?.lastAccess??null};
  return value;
}
const profilesOf=(s:Session)=>[...s.integrations.values()].map(profileOf);
function stopNative(s:Session){
  if(s.nativeRetry)clearTimeout(s.nativeRetry);s.nativeRetry=null;
  const server=s.server;s.server=null;s.nativeReady=false;
  s.cancelNativeStart?.();s.cancelNativeStart=null;
  for(const socket of s.sockets){try{socket.destroy();}catch{}}
  s.sockets.clear();try{server?.close();}catch{}
}
function stopTransport(s:Session){
  s.epoch++;
  if(s.retry)clearTimeout(s.retry);s.retry=null;
  if(s.healthTimer)clearTimeout(s.healthTimer);s.healthTimer=null;
  const tunnel=s.tunnel;s.tunnel=null;tunnel?.close();
  s.origin=null;
  stopNative(s);
}
function closeSession(s:Session){
  s.closed=true;s.protocol.stop();stopTransport(s);s.subscription?.remove();
  s.oauth.clear();s.integrations.clear();previous=s;
}
export function disableEmbedded(){
  return serialize(async()=>{
    const s=current;
    const profiles=s?profilesOf(s):(await readPreference())?.profiles??[];
    current=null;if(s)closeSession(s);
    publish({enabled:false,restored:true,phase:'disabled',message:'Servidor e túnel encerrados. Comandos iniciados podem terminar.',integrations:[],approvals:[],localAddress:null,nativePhase:'idle',nativeError:null});
    await persist(false,profiles);
  });
}
async function dispatch(s:Session,req:HttpRequest,origin?:string):Promise<HttpResponse>{
  if(!live(s))return {status:503,body:{error:'Disabled'},headers:{'content-type':'application/json'}};
  // OAuth routes are only exposed through the verified public HTTPS origin.
  if(origin){const oauth=await s.oauth.handle(req,origin);if(oauth)return oauth;}
  const result=await s.protocol.handle(req,origin);
  return result;
}
async function startNative(s:Session){
  if(Platform.OS==='web'||s.nativeReady)return;
  // Lazy load: an older native binary must fail gracefully rather than crash startup.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const module=require('react-native-tcp-socket') as typeof TcpSocket & {default?:typeof TcpSocket};
  const tcp=module.default??module;
  if(!live(s))return;
  await new Promise<void>((resolve,reject)=>{
    const server=tcp.createServer(socket=>{
      if(!live(s)||s.sockets.size>=16){socket.destroy();return;}
      s.sockets.add(socket);socket.on('close',()=>s.sockets.delete(socket));
      attachHttpSocket(socket,req=>dispatch(s,req));
    });
    s.server=server;
    const finish=(error?:Error)=>{
      clearTimeout(timer);s.cancelNativeStart=null;
      if(error)reject(error);else resolve();
    };
    const timer=setTimeout(()=>finish(Error('Servidor local não iniciou.')),8000);
    s.cancelNativeStart=()=>finish(Error('Inicialização cancelada.'));
    server.on('error',e=>{
      clearTimeout(timer);
      if(!live(s)||s.server!==server)return;
      if(!s.nativeReady){finish(e instanceof Error?e:Error(String(e)));return;}
      recoverNative(s,'Listener TCP interrompido.');
    });
    server.on('close',()=>{
      if(live(s)&&s.server===server&&s.nativeReady)recoverNative(s,'Listener TCP encerrado.');
    });
    server.listen({host:'127.0.0.1',port:0},()=>{
      clearTimeout(timer);
      const address=server.address();
      if(!live(s)||s.server!==server||!address?.port){try{server.close();}catch{}reject(Error('Porta local indisponível.'));return;}
      s.nativeReady=true;
      s.nativeAttempts=0;
      publish({localAddress:'http://127.0.0.1:'+address.port,nativePhase:'ready',nativeError:null});finish();
    });
  });
}
function startSession(profiles:Profile[]){
  const integrations=new Map<string,Internal>(profiles.map(p=>[p.id,{...p,token:random(),lastAccess:null}]));
  const nonce=Crypto.randomUUID();
  const commands=createOpenfyCommands();
  let s:Session;
  const getIntegration=(id:string)=>integrations.get(id)??(s?.diagnostic?.id===id?s.diagnostic:undefined);
  const oauth=createEmbeddedOAuth({random,uuid:Crypto.randomUUID,digest,getIntegration,onChange:()=>{if(s)sync(s);}});
  const protocol=createEmbeddedServer({execute:commands,getIntegration,healthNonce:nonce,isEnabled:()=>live(s),authorize:oauth.authorize});
  s={integrations,protocol,oauth,server:null,sockets:new Set(),tunnel:null,subscription:null,origin:null,lastOrigin:null,nonce,closed:false,epoch:0,retry:null,healthTimer:null,attempts:0,clientId:Crypto.randomUUID(),starting:false,nativeReady:false,cancelNativeStart:null,nativeStarting:false,nativeRetry:null,nativeAttempts:0,diagnostic:null};
  current=s;
  publish({enabled:true,restored:true,phase:'connecting',message:'Iniciando servidor MCP no Openfy…',integrations:[],approvals:[],localAddress:null,nativePhase:'idle',nativeError:null});
  sync(s);
  s.subscription=AppState.addEventListener('change',next=>{
    // Switching to the OAuth browser or AI must not revoke the link.
    // iOS may suspend JS/networking; restore availability on foreground.
    if(!live(s))return;
    if(next==='background'){
      if(s.healthTimer)clearTimeout(s.healthTimer);s.healthTimer=null;
      if(s.retry)clearTimeout(s.retry);s.retry=null;
      if(s.nativeRetry)clearTimeout(s.nativeRetry);s.nativeRetry=null;
    }
    if(next==='active'){
      void ensureNative(s);
      if(s.tunnel){void s.tunnel.recheck();}
      else {if(s.retry)clearTimeout(s.retry);s.retry=null;void connect(s);}
    }
  });
  void connect(s);
}
export function enableEmbedded(){
  return serialize(async()=>{
    if(current)return;
    if(previous?.protocol.busy())throw Error('Aguarde o comando anterior terminar.');
    const saved=await readPreference();
    const profiles=saved?.profiles??[{id:Crypto.randomUUID(),name:'Minha IA',policy:defaultPolicy(),createdAt:Date.now()}];
    await persist(true,profiles);
    startSession(profiles);
  });
}
export function restoreEmbedded(){
  return serialize(async()=>{
    if(current||previous?.protocol.busy())return;
    try{
      const saved=await readPreference();
      if(saved?.enabled)startSession(saved.profiles);
    }catch{publish({phase:'error',message:'Não foi possível restaurar as preferências MCP.'});}
    finally{publish({restored:true});}
  });
}
function scheduleRetry(s:Session){
  if(!live(s)||s.retry||AppState.currentState==='background')return;
  // Keep the user's preference enabled; capped exponential backoff avoids
  // hammering an unavailable or rate-limited provider.
  const delay=Math.min(300000,15000*2**Math.min(s.attempts++,5));
  s.retry=setTimeout(()=>{s.retry=null;if(live(s))void connect(s);},delay);
}
function recoverTransport(s:Session,message:string){
  if(!live(s))return;
  s.epoch++;
  s.tunnel?.close();s.tunnel=null;s.origin=null;
  if(s.healthTimer)clearTimeout(s.healthTimer);s.healthTimer=null;
  publish({phase:'error',message});sync(s);
  scheduleRetry(s);
}
function recoverNative(s:Session,message:string){
  if(!live(s))return;
  stopNative(s);
  publish({nativePhase:'error',nativeError:message,localAddress:null});
  if(AppState.currentState==='background')return;
  const delay=Math.min(300000,15000*2**Math.min(s.nativeAttempts++,5));
  s.nativeRetry=setTimeout(()=>{s.nativeRetry=null;void ensureNative(s);},delay);
}
async function ensureNative(s:Session){
  if(Platform.OS==='web'||!live(s)||s.nativeStarting||s.nativeReady||AppState.currentState==='background')return;
  if(s.nativeRetry)clearTimeout(s.nativeRetry);s.nativeRetry=null;
  s.nativeStarting=true;publish({nativePhase:'starting',nativeError:null});
  try{await startNative(s);}
  catch(e){if(live(s))recoverNative(s,e instanceof Error?e.message:'Falha no listener TCP.');}
  finally{s.nativeStarting=false;}
}
async function connect(s:Session){
  if(!live(s)||s.starting||s.tunnel||AppState.currentState==='background')return;
  s.starting=true;
  try{
    // The public relay calls the in-app HTTP handler directly, not the TCP
    // listener. A native bind failure must never take down a healthy tunnel.
    void ensureNative(s);
    if(live(s))startTunnel(s);
  }catch(e){
    if(live(s))recoverTransport(s,e instanceof Error?e.message:'Falha ao iniciar servidor MCP; tentando recuperar.');
  }finally{s.starting=false;}
}
function scheduleHealthCheck(s:Session){
  if(s.healthTimer)clearTimeout(s.healthTimer);s.healthTimer=null;
  if(!live(s)||AppState.currentState==='background')return;
  s.healthTimer=setTimeout(()=>{
    s.healthTimer=null;
    if(live(s)&&AppState.currentState!=='background')void s.tunnel?.recheck();
  },30000);
}
function startTunnel(s:Session){
  if(!live(s)||s.tunnel)return;
  const epoch=++s.epoch;
  const tunnel=createTunnel({WebSocketImpl:WebSocket,clientId:s.clientId,handle:(req,origin)=>dispatch(s,req,origin),verify:async origin=>{
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
    try{
      const probe=Crypto.randomUUID();
      const r=await fetch(origin+'/health?probe='+probe,{redirect:'error',credentials:'omit',cache:'no-store',signal:controller.signal});
      if(!r.ok)throw Error('Endpoint indisponível.');
      const data=await r.json();
      if(data.nonce!==s.nonce||data.probe!==probe)throw Error('O endpoint público não pertence a esta sessão.');
    }finally{clearTimeout(timer);}
  },onState:t=>{
    if(!live(s)||epoch!==s.epoch)return;
    s.origin=t.origin;
    if(t.phase==='connected'){
      if(s.lastOrigin&&s.lastOrigin!==t.origin)s.oauth.clear();
      s.lastOrigin=t.origin;s.attempts=0;scheduleHealthCheck(s);
    }
    if(t.phase==='error'||t.phase==='offline'){
      s.epoch++;
      if(s.healthTimer)clearTimeout(s.healthTimer);s.healthTimer=null;
      s.tunnel=null;scheduleRetry(s);
    }
    publish({phase:t.phase,message:t.message??(t.phase==='connected'?'Servidor MCP ativo · túnel HTTPS verificado':'Criando túnel HTTPS…')});
    sync(s);
  }});
  if(live(s)&&epoch===s.epoch)s.tunnel=tunnel;else tunnel.close();
}
export async function verifiedIntegrationLink(id:string){
  const s=current,tunnel=s?.tunnel;
  if(!s||!tunnel||!await tunnel.recheck()||!live(s)||s.tunnel!==tunnel||!s.origin||!s.integrations.has(id))throw Error('Link indisponível. Aguarde a reconexão do túnel.');
  return s.origin+'/mcp/'+id;
}
export async function reconnectEmbedded(){
  const s=current;if(!s||s.closed)throw Error('MCP desativado.');
  void ensureNative(s);
  if(s.tunnel){if(await s.tunnel.recheck())return;if(!live(s))return;}
  if(s.retry)clearTimeout(s.retry);s.retry=null;s.attempts=0;
  if(!s.tunnel)await connect(s);
}
export function saveEmbeddedIntegration(name:string,policy:Policy,id?:string){
  return serialize(async()=>{
    const s=current;if(!s)throw Error('MCP desativado.');
    const value=makeIntegration(s,name,policy,id);
    const next=[...s.integrations.values()].filter(i=>i.id!==value.id).concat(value);
    await persist(true,next.map(profileOf));
    s.integrations.set(value.id,value);sync(s);
  });
}
export function revokeEmbeddedIntegration(id:string){
  return serialize(async()=>{
    const s=current;if(!s)throw Error('MCP desativado.');
    s.integrations.delete(id);s.oauth.revoke(id);sync(s);
    await persist(true,profilesOf(s));
  });
}
export async function decideEmbeddedApproval(a:Approval,approve:boolean){
  if(!current)throw Error('MCP desativado.');current.oauth.decide(a.id,a.code,approve);sync(current);
}
/** Executes from the actual device using its native networking stack.
 * An ephemeral integration has zero data tools and is never persisted. */
export async function diagnoseEmbedded():Promise<string>{
  const s=current;
  const lines=[
    'Plataforma: '+Platform.OS+' '+String(Platform.Version),
    'AppState: '+String(AppState.currentState),
    'Preferência: '+(state.enabled?'habilitada':'desabilitada'),
    'Estado: '+state.phase,
    'Listener TCP: '+state.nativePhase,
    'Tentativas do túnel: '+(s?.attempts??0),
    'Perfis: '+state.integrations.length,
  ];
  if(!s||!live(s))return lines.join('\n');
  if(s.diagnostic)return lines.concat('Diagnóstico já em andamento.').join('\n');
  const fixture:Internal={id:Crypto.randomUUID(),token:random(),name:'Diagnostic',policy:normalizePolicy({}),createdAt:Date.now(),lastAccess:null};
  s.diagnostic=fixture;
  const call=async(url:string,options:RequestInit={})=>{
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
    try{return await fetch(url,{...options,signal:controller.signal,redirect:'error',cache:'no-store',credentials:'omit'});}
    finally{clearTimeout(timer);}
  };
  const check=async(label:string,fn:()=>Promise<boolean>)=>{
    try{lines.push(label+': '+(await fn()?'OK':'FALHOU'));}
    catch{lines.push(label+': FALHOU (rede ou resposta inválida)');}
  };
  try{
    const local=state.localAddress;
    if(local)await check('HTTP loopback real',async()=>{
      const probe=Crypto.randomUUID(),r=await call(local+'/health?probe='+probe);
      const data=await r.json();return r.ok&&data.nonce===s.nonce&&data.probe===probe;
    });
    const tunnel=s.tunnel;
    if(!tunnel||!await tunnel.recheck()||!live(s)||s.tunnel!==tunnel||!s.origin)return lines.concat('HTTPS público: INDISPONÍVEL').join('\n');
    const origin=s.origin,resource=origin+'/mcp/'+fixture.id;
    lines.push('HTTPS público: OK');
    await check('Descoberta OAuth pública',async()=>{
      const r=await call(origin+'/.well-known/oauth-protected-resource/mcp/'+fixture.id);
      const data=await r.json();return r.ok&&data.resource===resource;
    });
    const rpc=(method:string,params:object,auth:boolean)=>call(resource,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...(auth?{authorization:'Bearer '+fixture.token}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    const initialize={protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'openfy-device-diagnostic',version:'1'}};
    await check('Bloqueio sem autenticação',async()=>(await rpc('initialize',initialize,false)).status===401);
    await check('Handshake MCP público',async()=>{
      const r=await rpc('initialize',initialize,true),data=await r.json();
      return r.ok&&data.result?.serverInfo?.name==='openfy-embedded';
    });
    await check('Ferramentas e isolamento',async()=>{
      const r=await rpc('tools/list',{},true),data=await r.json();
      return r.ok&&data.result?.tools?.length===1&&data.result.tools[0].name==='openfy_status';
    });
    await check('Comando MCP público',async()=>{
      const r=await rpc('tools/call',{name:'openfy_status',arguments:{}},true),data=await r.json();
      return r.ok&&data.result?.structuredContent?.result?.connected===true;
    });
    return lines.join('\n');
  }finally{s.oauth.revoke(fixture.id);s.diagnostic=null;}
}
