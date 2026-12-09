import { AppState, Platform } from 'react-native';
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
type State={enabled:boolean;phase:'disabled'|'connecting'|'connected'|'offline'|'error';message:string;integrations:Integration[];approvals:Approval[];localAddress:string|null};
let state:State={enabled:false,phase:'disabled',message:'Desativado',integrations:[],approvals:[],localAddress:null};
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
  nonce:string;
  closed:boolean;
  epoch:number;
  retry:ReturnType<typeof setTimeout>|null;
  healthTimer:ReturnType<typeof setTimeout>|null;
  attempts:number;
  clientId:string;
};
let current:Session|null=null,previous:Session|null=null;
const live=(s:Session)=>current===s&&!s.closed;
function sync(s:Session){
  if(!live(s))return;
  publish({integrations:[...s.integrations.values()].map(({token:_,...i})=>({...i,url:s.origin?s.origin+'/mcp/'+i.id:'',authorized:s.oauth.authorized(i.id)})),approvals:s.oauth.list()});
}
function add(s:Session,name:string,policy:Policy,id?:string){
  name=name.trim();if(!name||name.length>64)throw Error('Nome inválido.');
  const existing=id?s.integrations.get(id):undefined;
  if(id&&!existing)throw Error('Integração não encontrada.');
  if(!existing&&s.integrations.size>=10)throw Error('Limite de dez integrações.');
  const value:Internal={id:existing?.id??Crypto.randomUUID(),token:existing?.token??random(),name,policy:normalizePolicy(policy),createdAt:existing?.createdAt??Date.now(),lastAccess:existing?.lastAccess??null};
  s.integrations.set(value.id,value);sync(s);
}
function closeSession(s:Session){
  s.closed=true;s.epoch++;if(s.retry)clearTimeout(s.retry);s.retry=null;if(s.healthTimer)clearTimeout(s.healthTimer);s.healthTimer=null;s.protocol.stop();s.tunnel?.close();s.subscription?.remove();
  for(const socket of s.sockets)socket.destroy();
  s.sockets.clear();try{s.server?.close();}catch{}
  s.oauth.clear();s.integrations.clear();previous=s;
}
export async function disableEmbedded(){
  const s=current;current=null;if(s)closeSession(s);
  publish({enabled:false,phase:'disabled',message:'Servidor e túnel encerrados. Comandos iniciados podem terminar.',integrations:[],approvals:[],localAddress:null});
}
async function dispatch(s:Session,req:HttpRequest,origin?:string):Promise<HttpResponse>{
  if(!live(s))return {status:503,body:{error:'Disabled'},headers:{'content-type':'application/json'}};
  // OAuth routes are only exposed through the verified public HTTPS origin.
  if(origin){const oauth=await s.oauth.handle(req,origin);if(oauth)return oauth;}
  const result=await s.protocol.handle(req,origin);
  return result;
}
async function startNative(s:Session){
  if(Platform.OS==='web')return; // Web cannot bind sockets; its in-app HTTP handler is reached directly via WSS.
  // Lazy load: an older native binary must fail gracefully rather than crash startup.
  const tcp=(await import('react-native-tcp-socket')).default;
  if(!live(s))return;
  await new Promise<void>((resolve,reject)=>{
    const server=tcp.createServer(socket=>{
      if(!live(s)||s.sockets.size>=16){socket.destroy();return;}
      s.sockets.add(socket);socket.on('close',()=>s.sockets.delete(socket));
      attachHttpSocket(socket,req=>dispatch(s,req));
    });
    s.server=server;
    const timer=setTimeout(()=>{try{server.close();}catch{}reject(Error('Servidor local não iniciou.'));},8000);
    server.on('error',e=>{clearTimeout(timer);reject(e);if(live(s)&&state.phase==='connected')void disableEmbedded();});
    server.listen({host:'127.0.0.1',port:0},()=>{
      clearTimeout(timer);
      const address=server.address();
      if(!live(s)||!address?.port){try{server.close();}catch{}reject(Error('Porta local indisponível.'));return;}
      publish({localAddress:'http://127.0.0.1:'+address.port});resolve();
    });
  });
}
export async function enableEmbedded(){
  if(current||previous?.protocol.busy())throw Error('Aguarde o comando anterior terminar.');
  const integrations=new Map<string,Internal>();
  const nonce=Crypto.randomUUID();
  const commands=createOpenfyCommands();
  let s:Session;
  const getIntegration=(id:string)=>integrations.get(id);
  const oauth=createEmbeddedOAuth({random,uuid:Crypto.randomUUID,digest,getIntegration,onChange:()=>{if(s)sync(s);}});
  const protocol=createEmbeddedServer({execute:commands,getIntegration,healthNonce:nonce,isEnabled:()=>live(s),authorize:oauth.authorize});
  s={integrations,protocol,oauth,server:null,sockets:new Set(),tunnel:null,subscription:null,origin:null,nonce,closed:false,epoch:0,retry:null,healthTimer:null,attempts:0,clientId:Crypto.randomUUID()};
  current=s;
  publish({enabled:true,phase:'connecting',message:'Iniciando servidor MCP no Openfy…',integrations:[],approvals:[],localAddress:null});
  try{
    add(s,'Minha IA',defaultPolicy());
    s.subscription=AppState.addEventListener('change',next=>{
      // Switching to the OAuth browser or AI must not revoke the link.
      // iOS may suspend JS/networking; restore availability on foreground.
      if(!live(s))return;
      if(next==='background'&&s.healthTimer){clearTimeout(s.healthTimer);s.healthTimer=null;}
      if(next==='active'){
        if(s.tunnel){void s.tunnel.recheck();}
        else if(!s.retry){s.attempts=0;startTunnel(s);}
      }
    });
    await startNative(s);
    if(!live(s))return;
    startTunnel(s);
  }catch(e){
    if(live(s)){await disableEmbedded();publish({phase:'error',message:e instanceof Error?e.message:'Não foi possível iniciar o servidor.'});}
    throw e;
  }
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
    if(t.phase==='connected'){s.attempts=0;scheduleHealthCheck(s);}
    if(t.phase==='error'||t.phase==='offline'){
      if(s.healthTimer)clearTimeout(s.healthTimer);s.healthTimer=null;
      s.tunnel=null;s.oauth.clear();
      if(AppState.currentState!=='background'&&s.attempts<3){
        const delay=15000*2**s.attempts++;
        s.retry=setTimeout(()=>{s.retry=null;if(live(s)&&AppState.currentState!=='background')startTunnel(s);},delay);
      }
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
  if(s.tunnel){if(await s.tunnel.recheck())return;if(!live(s))return;}
  if(s.retry)clearTimeout(s.retry);s.retry=null;s.attempts=0;
  if(!s.tunnel)startTunnel(s);
}
export async function saveEmbeddedIntegration(name:string,policy:Policy,id?:string){
  if(!current)throw Error('MCP desativado.');add(current,name,policy,id);
}
export async function revokeEmbeddedIntegration(id:string){
  const s=current;if(!s)throw Error('MCP desativado.');
  s.integrations.delete(id);s.oauth.revoke(id);sync(s);
}
export async function decideEmbeddedApproval(a:Approval,approve:boolean){
  if(!current)throw Error('MCP desativado.');current.oauth.decide(a.id,a.code,approve);sync(current);
}
