const {Buffer}=require('buffer');
const HOST='wss://service.tunnelmole.com:8083';
const MAX_FRAME=12*1024*1024,MAX_PENDING=16;
// The relay forwards HTTP envelopes, not application commands. The app handles
// every route and authorization itself. Never proxy arbitrary URLs or sockets.
function createTunnel({WebSocketImpl,clientId,handle,onState,verify,endpoint=HOST}){
  let ws,stopped=false,origin=null,verified=false;
  const pending=new Set(),seen=new Set();
  const publish=(phase,extra={})=>onState({phase,origin:verified?origin:null,...extra});
  function close(){
    stopped=true;verified=false;origin=null;
    clearTimeout(handshake);ws?.close();
  }
  publish('connecting');
  ws=new WebSocketImpl(endpoint);
  const handshake=setTimeout(()=>{publish('error',{message:'O provedor não disponibilizou um túnel.'});close();},25000);
  ws.onopen=()=>ws.send(JSON.stringify({type:'initialise',clientId,connectionInfo:{isCli:false,isNpm:false,nodeVersion:'React Native / Hermes'}}));
  const send=(m,r)=>{
    if(stopped||ws.readyState!==1)return;
    const payload=r.body===null?'':typeof r.body==='string'?r.body:JSON.stringify(r.body);
    ws.send(JSON.stringify({type:'forwardedResponse',requestId:m.requestId,url:m.url,statusCode:r.status,headers:{...r.headers,'content-length':String(Buffer.byteLength(payload))},body:Buffer.from(payload,'utf8').toString('base64')}));
  };
  ws.onmessage=async event=>{
    if(stopped)return;
    if(typeof event.data!=='string'||event.data.length>MAX_FRAME){close();publish('error',{message:'Mensagem inválida do túnel.'});return;}
    let m;try{m=JSON.parse(event.data);}catch{close();publish('error',{message:'Mensagem inválida do túnel.'});return;}
    if(m.type==='hostnameAssigned'){
      if(origin||typeof m.hostname!=='string'||!/^([a-z0-9-]+\.)+tunnelmole\.net$/i.test(m.hostname)){close();publish('error',{message:'Endereço do provedor inválido.'});return;}
      origin='https://'+m.hostname.toLowerCase();
      try{
        await verify(origin);
        if(stopped)return;
        clearTimeout(handshake);verified=true;publish('connected');
      }catch{publish('error',{message:'O túnel não respondeu à verificação pública.'});close();}
      return;
    }
    if(m.type==='clientMessage')return;
    if(m.type!=='forwardedRequest'){
      publish('error',{message:'O provedor recusou ou encerrou o túnel.'});close();return;
    }
    if(!origin||typeof m.requestId!=='string'||m.requestId.length>256||typeof m.url!=='string'||m.url.length>8192||!m.url.startsWith('/')||m.url.startsWith('//')||!['GET','POST','DELETE'].includes(m.method)||seen.has(m.requestId)){close();publish('error',{message:'Requisição inválida ou repetida.'});return;}
    if(pending.size>=MAX_PENDING||seen.size>=10000){send(m,{status:429,body:{error:'Tunnel busy'},headers:{'content-type':'application/json'}});return;}
    seen.add(m.requestId);pending.add(m.requestId);
    try{
      const headers=Object.create(null);
      for(const [key,value] of Object.entries(m.headers||{})){
        const k=key.toLowerCase();
        if(typeof value!=='string'||Object.hasOwn(headers,k))throw Error('Invalid headers');
        headers[k]=value;
      }
      if(headers['x-forwarded-proto']!=='https'){send(m,{status:403,body:{error:'HTTPS required'},headers:{'content-type':'application/json'}});return;}
      // Until HTTPS verification passes, only the health route can run.
      if(!verified&&m.url!=='/health'){send(m,{status:503,body:{error:'Tunnel not verified'},headers:{'content-type':'application/json'}});return;}
      const bytes=typeof m.body==='string'?Buffer.from(m.body,'base64'):Buffer.alloc(0);
      if(bytes.length>8*1024*1024){send(m,{status:413,body:{error:'Payload too large'},headers:{'content-type':'application/json'}});return;}
      const raw=bytes.toString('utf8');
      let body;
      if(raw){if(/^application\/json(?:;|$)/i.test(headers['content-type']||''))body=JSON.parse(raw);else body=raw;}
      const result=await handle({method:m.method,path:m.url,headers,body},origin);
      send(m,result);
    }catch{send(m,{status:400,body:{error:'Invalid request'},headers:{'content-type':'application/json'}});}
    finally{pending.delete(m.requestId);}
  };
  ws.onerror=()=>{if(!stopped){publish('error',{message:'Falha de conexão com o provedor do túnel.'});close();}};
  ws.onclose=()=>{clearTimeout(handshake);if(!stopped){stopped=true;verified=false;publish('offline',{message:'Túnel encerrado. Habilite novamente para gerar outro link.'});}};
  return {close};
}
module.exports={createTunnel};
