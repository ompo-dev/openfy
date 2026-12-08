// Explicit external connectivity probe. Exposes only a synthetic health endpoint.
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {createTunnel}=require('../src/mcp/tunnelTransport.js');
const nonce=randomUUID();
let tunnel;
const protocolHeaders=[];
try{
  const result=await new Promise((resolve,reject)=>{
    tunnel=createTunnel({WebSocketImpl:WebSocket,clientId:randomUUID(),handle:async req=>{
      protocolHeaders.push({forwardedProto:req.headers['x-forwarded-proto']??null,forwardedSsl:req.headers['x-forwarded-ssl']??null,scheme:req.headers['x-forwarded-scheme']??null});
      return req.method==='GET'&&req.path==='/health'?{status:200,headers:{'content-type':'application/json','cache-control':'no-store'},body:{nonce}}:{status:404,headers:{'content-type':'application/json'},body:{error:'Not found'}};
    },
      verify:async origin=>{
        const r=await fetch(origin+'/health',{redirect:'error',signal:AbortSignal.timeout(10000)});
        if(!r.ok||(await r.json()).nonce!==nonce)throw Error('Health mismatch');
      },
      onState:s=>{if(s.phase==='connected')resolve(s);else if(s.phase==='error'||s.phase==='offline')reject(Error(s.message));}});
  });
  console.log('PUBLIC_TUNNEL_HEALTH_OK',new URL(result.origin).hostname.endsWith('.tunnelmole.net'));
  const insecure=await fetch(result.origin.replace(/^https:/,'http:')+'/health',{redirect:'manual',signal:AbortSignal.timeout(10000)});
  console.log('PUBLIC_HTTP_POLICY',JSON.stringify({status:insecure.status,protocolHeaders}));
}finally{tunnel?.close();}
