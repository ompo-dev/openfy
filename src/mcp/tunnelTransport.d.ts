import type {HttpRequest,HttpResponse} from './embeddedServer';
export function createTunnel(options:{WebSocketImpl:typeof WebSocket;clientId:string;handle:(req:HttpRequest,origin:string)=>Promise<HttpResponse>;onState:(state:{phase:'connecting'|'connected'|'error'|'offline';origin:string|null;message?:string})=>void;verify:(origin:string)=>Promise<void>;endpoint?:string}):{close:()=>void};
