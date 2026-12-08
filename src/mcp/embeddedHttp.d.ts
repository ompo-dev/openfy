import type { HttpRequest,HttpResponse } from './embeddedServer';
export function attachHttpSocket(socket:unknown,handle:(req:HttpRequest)=>Promise<HttpResponse>):void;
