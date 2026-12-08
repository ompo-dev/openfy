import type { Policy } from './permissions';
export type EmbeddedIntegration={id:string;token:string;policy:Policy};
export type HttpRequest={method:string;path:string;headers:Record<string,string>;body?:unknown};
export type HttpResponse={status:number;body:unknown;headers:Record<string,string>};
export function createEmbeddedServer(options:{execute:(name:string,args:unknown,permissions:{write:boolean;destructive:boolean})=>Promise<unknown>;getIntegration:(id:string)=>EmbeddedIntegration|undefined;isEnabled?:()=>boolean;healthNonce?:string;authorize?:(integration:EmbeddedIntegration,authorization:string|undefined)=>boolean}):{handle:(req:HttpRequest,origin?:string)=>Promise<HttpResponse>;stop:()=>void;busy:()=>boolean};
