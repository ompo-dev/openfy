import { AppState, Platform } from 'react-native';
import { createOpenfyCommands } from './commands';

type Config = { endpoint: string; token: string; write: boolean; destructive: boolean };
type State = { phase: 'disconnected'|'connecting'|'connected'|'executing'|'error'; message: string; commands: number };
let state: State = {phase:'disconnected',message:'Desconectado',commands:0};
const listeners=new Set<()=>void>();
const publish=(next:State)=>{state=next;listeners.forEach(fn=>fn());};
export const getMcpState=()=>state;
export const subscribeMcp=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn);};};
let current: { controller:AbortController; disconnect:()=>Promise<void>; subscription:{remove:()=>void} }|null=null;
let executing=false;

export function normalizeMcpEndpoint(input:string) {
  const url=new URL(input.trim());
  const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if((url.protocol!=='https:'&&!(url.protocol==='http:'&&loopback&&Platform.OS==='web'))||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('Use a origem HTTPS confiável do MCP (HTTP local apenas na web).');
  return url.origin;
}
export function disconnectMcp(){
  const session=current;current=null;
  if(session){session.controller.abort();session.subscription.remove();void session.disconnect().catch(()=>{});}
  publish({phase:'disconnected',message:'Desconectado. Comandos já iniciados podem terminar.',commands:state.commands});
}
export async function connectMcp(config:Config){
  if(current)throw Error('Desconecte a sessão anterior.');
  if(executing)throw Error('Um comando anterior ainda está terminando. Aguarde antes de reconectar.');
  const endpoint=normalizeMcpEndpoint(config.endpoint);
  const token=config.token.trim();
  if(!/^[a-f0-9]{64}$/i.test(token))throw Error('Token de pareamento inválido.');
  if(AppState.currentState==='background')throw Error('Abra o Openfy para conectar.');
  const session=Date.now().toString(36)+'_'+Math.random().toString(36).slice(2)+'_'+Math.random().toString(36).slice(2);
  const controller=new AbortController();
  const permissions={write:config.write,destructive:config.write&&config.destructive};
  const commands=createOpenfyCommands();
  const delivered=new Set<string>();
  const post=async(route:string,data:Record<string,unknown>,signal?:AbortSignal)=>{
    const request=new AbortController();
    const abort=()=>request.abort();
    if(signal?.aborted)request.abort();else signal?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(abort,22000);
    try{
      const response=await fetch(endpoint+'/device/'+route,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},body:JSON.stringify({session,...data}),signal:request.signal,redirect:'error',credentials:'omit'});
      if(response.url && new URL(response.url).origin!==endpoint)throw Error('Redirecionamento MCP não autorizado.');
      if(!response.ok)throw Error('MCP HTTP '+response.status);
      return await response.json();
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
  };
  const connection={controller,disconnect:()=>post('disconnect',{}),subscription:AppState.addEventListener('change',next=>{if(next==='background')disconnectMcp();})};
  current=connection;
  publish({phase:'connecting',message:'Conectando…',commands:0});
  const live=()=>current===connection&&!controller.signal.aborted;
  try{
    await post('connect',{},controller.signal);
    if(!live())return;
    publish({phase:'connected',message:'Conectado ao MCP',commands:0});
  }catch(e){
    if(live()){disconnectMcp();publish({phase:'error',message:e instanceof Error?e.message:'Falha ao conectar.',commands:0});}
    throw e;
  }
  // Exactly one command per delivery. Results are sent once; a network failure
  // never causes a mutation to execute again. All permissions are local.
  void (async()=>{
    try{
      while(live()){
        const {command}=await post('poll',{},controller.signal);
        if(!live())break;
        if(!command)continue;
        if(typeof command.id!=='string'||typeof command.name!=='string')throw Error('Comando inválido.');
        if(delivered.has(command.id))throw Error('Entrega repetida; sessão encerrada para preservar o estado.');
        delivered.add(command.id);
        if(delivered.size>1024)throw Error('Limite de comandos por sessão atingido; reconecte.');
        publish({phase:'executing',message:'Executando '+command.name,commands:state.commands});
        let result:Record<string,unknown>;
        executing=true;
        try{result={id:command.id,ok:true,result:await commands(command.name,command.args,permissions)};}
        catch(e){result={id:command.id,ok:false,error:e instanceof Error?e.message.slice(0,500):'Falha no comando'};}
        finally{executing=false;}
        if(!live())break;
        await post('result',result,controller.signal);
        if(live())publish({phase:'connected',message:'Conectado ao MCP',commands:state.commands+1});
      }
    }catch{
      if(live()){const count=state.commands;disconnectMcp();publish({phase:'error',message:'Conexão encerrada. Confira o estado antes de repetir comandos.',commands:count});}
    }
  })();
}
