import { AppState, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SecureStoreOptions } from 'expo-secure-store';
import { createOpenfyCommands } from './commands';
import { allowed, normalizePolicy, type Policy } from './permissions';
import { validateTool } from './schema';

export type Integration={id:string;name:string;policy:Policy;url:string;createdAt:number;lastAccess:number|null;authorized:number};
export type Approval={id:string;code:string;name:string;client:string;expires:number};
type Phase='disabled'|'connecting'|'connected'|'executing'|'offline'|'error';
type State={enabled:boolean;phase:Phase;message:string;integrations:Integration[];approvals:Approval[]};
type Credential={origin:string;id:string;token:string};
type SecureStorage={WHEN_UNLOCKED_THIS_DEVICE_ONLY:number;getValueWithKeyAsync:(key:string,options:SecureStoreOptions)=>Promise<string|null>;setValueWithKeyAsync:(value:string,key:string,options:SecureStoreOptions)=>Promise<void>;deleteValueWithKeyAsync:(key:string,options:SecureStoreOptions)=>Promise<void>};
const credentialKey='openfy.mcp.device.v1';
const disabledKey='openfy.mcp.disabled.v1';
const secure=()=>Platform.OS==='web'?null:requireOptionalNativeModule<SecureStorage>('ExpoSecureStore');
const storageOptions=(module:SecureStorage):SecureStoreOptions=>({keychainAccessible:module.WHEN_UNLOCKED_THIS_DEVICE_ONLY,keychainService:'openfy.mcp'});
export const gatewayPersistent=()=>!!secure();
async function rememberCredential(value:Credential|null){
  const module=secure();if(!module)return;
  if(value)await module.setValueWithKeyAsync(JSON.stringify(value),credentialKey,storageOptions(module));
  else await module.deleteValueWithKeyAsync(credentialKey,storageOptions(module));
}
let state:State={enabled:false,phase:'disabled',message:'Desativado',integrations:[],approvals:[]};
const listeners=new Set<()=>void>();
function publish(patch:Partial<State>){state={...state,...patch};listeners.forEach(fn=>fn());}
export const getGatewayState=()=>state;
export const subscribeGateway=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn);};};
const configuredOrigin=process.env.EXPO_PUBLIC_OPENFY_MCP_GATEWAY;
type Device=Credential&{socket:WebSocket|null;retry:ReturnType<typeof setTimeout>|null;failures:number;commands:ReturnType<typeof createOpenfyCommands>;seen:Set<string>;blocked:Set<string>;subscription:{remove:()=>void}};
let current:Device|null=null;
let generation=0,executing=false;
let enabling=false;
let management:Promise<unknown>=Promise.resolve();
export function gatewayConfigured(){return !!configuredOrigin;}
function originFor(input:string){
  const u=new URL(input);
  if(u.username||u.password||u.pathname!=='/'||u.search||u.hash||u.protocol!=='https:'&&!(Platform.OS==='web'&&u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))throw Error('Gateway HTTPS inválido.');
  return u.origin;
}
async function request(origin:string,path:string,method='GET',token?:string,data?:unknown){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
    const res=await fetch(origin+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(data===undefined?{}:{body:JSON.stringify(data)}),signal:controller.signal,redirect:'error',credentials:'omit'});
    if(res.url&&new URL(res.url).origin!==origin)throw Error('Redirecionamento não autorizado.');
    if(!res.ok)throw Object.assign(Error('Gateway HTTP '+res.status),{status:res.status});
    return await res.json();
  }finally{clearTimeout(timer);}
}
function snapshot(data:any){
  if(!Array.isArray(data.integrations)||!Array.isArray(data.approvals))throw Error('Resposta de integração inválida.');
  const integrations=data.integrations.map((i:Integration)=>({...i,policy:normalizePolicy(i.policy)}));
  publish({integrations,approvals:data.approvals});
}
function clearSocket(d:Device){
  if(d.retry){clearTimeout(d.retry);d.retry=null;}
  const ws=d.socket;d.socket=null;ws?.close();
}
function reconnect(d:Device){
  if(current!==d||AppState.currentState==='background'||d.retry)return;
  const delay=Math.min(30000,1000*2**Math.min(d.failures++,5))+Math.random()*400;
  d.retry=setTimeout(()=>{d.retry=null;openSocket(d);},delay);
}
function openSocket(d:Device){
  if(current!==d||d.socket||AppState.currentState==='background')return;
  const url=d.origin.replace(/^http/,'ws')+'/v1/devices/'+d.id+'/socket';
  const ws=new WebSocket(url);d.socket=ws;
  publish({phase:'connecting',message:'Conectando ao gateway…'});
  let authenticated=false;
  const handshake=setTimeout(()=>ws.close(),12000);
  ws.onopen=()=>ws.send(JSON.stringify({type:'auth',token:d.token}));
  ws.onmessage=async event=>{
    if(current!==d||d.socket!==ws)return;
    try{
      const msg=JSON.parse(String(event.data));
      if(msg.type==='state'){
        snapshot(msg);clearTimeout(handshake);
        if(!authenticated){authenticated=true;d.failures=0;if(!executing)ws.send(JSON.stringify({type:'ready'}));}
        publish({phase:executing?'executing':'connected',message:executing?'Executando comando':'Disponível para sua IA'});
        return;
      }
      if(msg.type!=='command'||!authenticated||typeof msg.id!=='string'||typeof msg.integration!=='string')throw Error('Mensagem inválida.');
      if(executing||d.seen.has(msg.id)){ws.close();return;}
      d.seen.add(msg.id);executing=true;
      if(d.seen.size>10000)d.seen.delete(d.seen.values().next().value!);
      publish({phase:'executing',message:'Executando '+msg.name});
      let result:Record<string,unknown>;
      try{
        const i=state.integrations.find(i=>i.id===msg.integration);
        const tool=validateTool(msg.name,msg.args);
        if(!i||d.blocked.has(i.id)||!allowed(msg.name,i.policy))throw Error('Operação não autorizada no Openfy.');
        result={type:'result',id:msg.id,ok:true,result:await d.commands(msg.name,msg.args,{write:tool.scope!=='read',destructive:tool.scope==='delete'})};
      }catch(e){result={type:'result',id:msg.id,ok:false,error:e instanceof Error?e.message.slice(0,500):'Comando falhou'};}
      finally{executing=false;}
      if(current===d&&d.socket===ws&&ws.readyState===WebSocket.OPEN){
        ws.send(JSON.stringify(result));
        publish({phase:'connected',message:'Disponível para sua IA'});
      }else if(current?.socket?.readyState===WebSocket.OPEN){current.socket.send(JSON.stringify({type:'ready'}));}
    }catch{ws.close();}
  };
  ws.onerror=()=>ws.close();
  ws.onclose=()=>{
    clearTimeout(handshake);
    if(current!==d||d.socket!==ws)return;
    d.socket=null;
    publish({phase:'offline',message:'Conexão interrompida; reconectando sem repetir comandos.'});
    // Probe the management endpoint before retrying indefinitely on revoked/expired sessions.
    void request(d.origin,'/v1/devices/'+d.id,'GET',d.token).then(()=>reconnect(d)).catch(e=>{
      if(current!==d)return;
      if(e.status===401){d.subscription.remove();current=null;void rememberCredential(null).catch(()=>{});publish({enabled:false,phase:'error',message:'Sessão expirada. Habilite novamente.',integrations:[],approvals:[]});}
      else reconnect(d);
    });
  };
}
function attach(credential:Credential,data?:unknown){
  const d:Device={...credential,socket:null,retry:null,failures:0,commands:createOpenfyCommands(),seen:new Set(),blocked:new Set(),subscription:AppState.addEventListener('change',next=>{
    if(current!==d)return;
    if(next==='background'){clearSocket(d);publish({phase:'offline',message:'Openfy em segundo plano. Reconecta ao abrir.'});}
    else if(next==='active')openSocket(d);
  })};
  current=d;if(data)snapshot(data);openSocket(d);
}
export async function restoreGateway(){
  const module=secure();
  if(!module||!configuredOrigin||current||state.enabled)return;
  const attempt=generation;
  try{
    if(await AsyncStorage.getItem(disabledKey)==='1')return;
    const raw=await module.getValueWithKeyAsync(credentialKey,storageOptions(module));
    if(!raw||attempt!==generation||current)return;
    const c=JSON.parse(raw) as Credential;
    if(c.origin!==originFor(configuredOrigin)||typeof c.id!=='string'||typeof c.token!=='string')return;
    publish({enabled:true,phase:'connecting',message:'Restaurando integração…'});
    attach(c);
  }catch{publish({message:'Não foi possível restaurar a integração segura.'});}
}
export async function enableGateway(){
  if(state.enabled||current||executing||enabling)throw Error('A integração já está ativa ou um comando está terminando.');
  if(!configuredOrigin)throw Error('Gateway ainda não publicado nesta versão.');
  const origin=originFor(configuredOrigin),attempt=++generation;
  enabling=true;
  publish({enabled:true,phase:'connecting',message:'Criando integração…',integrations:[],approvals:[]});
  try{
    const data=await request(origin,'/v1/devices','POST');
    if(attempt!==generation){await request(origin,'/v1/devices/'+data.id,'DELETE',data.token).catch(()=>{});return;}
    if(typeof data.id!=='string'||typeof data.token!=='string')throw Error('Credencial inválida.');
    const credential={origin,id:data.id,token:data.token};
    try{await rememberCredential(credential);}catch(e){await request(origin,'/v1/devices/'+data.id,'DELETE',data.token).catch(()=>{});throw e;}
    if(attempt!==generation){await rememberCredential(null);await request(origin,'/v1/devices/'+data.id,'DELETE',data.token).catch(()=>{});return;}
    try{await AsyncStorage.removeItem(disabledKey);}catch(e){await rememberCredential(null).catch(()=>{});await request(origin,'/v1/devices/'+data.id,'DELETE',data.token).catch(()=>{});throw e;}
    if(attempt!==generation){await AsyncStorage.setItem(disabledKey,'1');await rememberCredential(null);await request(origin,'/v1/devices/'+data.id,'DELETE',data.token).catch(()=>{});return;}
    attach(credential,data);
  }catch(e){
    if(attempt===generation){publish({enabled:false,phase:'error',message:e instanceof Error?e.message:'Falha ao habilitar.'});}
    throw e;
  }finally{enabling=false;}
}
export async function disableGateway(){
  generation++;
  const d=current;current=null;
  if(d){clearSocket(d);d.subscription.remove();}
  publish({enabled:false,phase:'disabled',message:'Desativado. Comandos iniciados podem terminar.',integrations:[],approvals:[]});
  const outcomes=await Promise.allSettled([AsyncStorage.setItem(disabledKey,'1'),rememberCredential(null),...(d?[request(d.origin,'/v1/devices/'+d.id,'DELETE',d.token)]:[])]);
  if(!state.enabled&&outcomes.some(o=>o.status==='rejected'))publish({message:'Desativado localmente; não foi possível confirmar a limpeza ou revogação completa.'});
}
function mutate(path:string,data:unknown){
  const d=current;if(!d)return Promise.reject(Error('MCP desativado.'));
  const job=management.catch(()=>{}).then(async()=>{
    if(current!==d)throw Error('Sessão encerrada.');
    const result=await request(d.origin,'/v1/devices/'+d.id+path,'POST',d.token,data);
    if(current===d)snapshot(result);
  });
  management=job;return job;
}
export function saveIntegration(name:string,policy:Policy,id?:string){
  const d=current;if(id)d?.blocked.add(id);
  return mutate('/integrations'+(id?'/'+id:''),{name,policy:normalizePolicy(policy)}).then(()=>{if(id)d?.blocked.delete(id);});
}
export function revokeIntegration(id:string){
  // Deny immediately locally; the server is authoritative for durable revocation.
  current?.blocked.add(id);
  publish({integrations:state.integrations.filter(i=>i.id!==id)});
  return mutate('/revoke/'+id,{});
}
export function decideApproval(approval:Approval,approve:boolean){return mutate('/approve/'+approval.id,{code:approval.code,approve});}
