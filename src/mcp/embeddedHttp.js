// One HTTP request per socket; no proxying arbitrary hosts or paths.
const { Buffer }=require('buffer');
const maxHeaders=16*1024,maxBody=8*1024*1024;
const reason={200:'OK',201:'Created',202:'Accepted',303:'See Other',400:'Bad Request',401:'Unauthorized',403:'Forbidden',404:'Not Found',405:'Method Not Allowed',408:'Request Timeout',413:'Payload Too Large',415:'Unsupported Media Type',429:'Too Many Requests',500:'Internal Server Error',503:'Service Unavailable'};
function attachHttpSocket(socket,handle){
  let data=Buffer.alloc(0),finished=false,headerEnd=-1,headers,method,path,length=0;
  let timer;
  const finish=(status,body,extra={})=>{
    if(finished)return;finished=true;clearTimeout(timer);
    const payload=body===null?'':typeof body==='string'?body:JSON.stringify(body);
    const head='HTTP/1.1 '+status+' '+(reason[status]||'Response')+'\r\nConnection: close\r\nContent-Length: '+Buffer.byteLength(payload)+'\r\n'+Object.entries(extra).map(([k,v])=>k+': '+v+'\r\n').join('')+'\r\n';
    if(!socket.destroyed)socket.end(head+payload);
  };
  const reject=(status,message)=>finish(status,{error:message},{'Content-Type':'application/json','Cache-Control':'no-store'});
  timer=setTimeout(()=>reject(408,'Request timeout'),10000);
  socket.on('error',()=>{clearTimeout(timer);finished=true;socket.destroy();});
  socket.on('close',()=>{clearTimeout(timer);finished=true;});
  let dispatched=false;
  socket.on('data',chunk=>{
    if(finished||dispatched)return;
    const incoming=Buffer.from(chunk);
    if(data.length+incoming.length>maxHeaders+maxBody){reject(413,'Payload too large');return;}
    data=Buffer.concat([data,incoming]);
    if(headerEnd<0){
      headerEnd=data.indexOf('\r\n\r\n');
      if(headerEnd<0){if(data.length>maxHeaders)reject(413,'Headers too large');return;}
      if(headerEnd>maxHeaders){reject(413,'Headers too large');return;}
      const lines=data.subarray(0,headerEnd).toString('latin1').split('\r\n');
      const first=/^(GET|POST|DELETE) (\/[^\s]*) HTTP\/1\.[01]$/.exec(lines.shift()||'');
      if(!first){reject(400,'Invalid request line');return;}
      [,method,path]=first;headers=Object.create(null);
      for(const line of lines){
        const match=/^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*([^\r\n]*)$/.exec(line);
        if(!match){reject(400,'Invalid header');return;}
        const key=match[1].toLowerCase();
        if(Object.hasOwn(headers,key)){reject(400,'Duplicate header');return;}
        headers[key]=match[2].trim();
      }
      if(!headers.host||!['127.0.0.1','localhost'].includes(headers.host.split(':')[0])||headers['transfer-encoding']){reject(400,'Invalid host or framing');return;}
      if(headers['content-length']!==undefined&&!/^\d{1,8}$/.test(headers['content-length'])){reject(400,'Invalid content length');return;}
      length=Number(headers['content-length']||0);
      if(length>maxBody){reject(413,'Payload too large');return;}
    }
    const bodyBytes=data.subarray(headerEnd+4);
    if(bodyBytes.length<length)return;
    if(bodyBytes.length!==length){reject(400,'Unexpected extra data');return;}
    let body;
    if(length){try{const raw=bodyBytes.toString('utf8');body=/^application\/json(?:;|$)/i.test(headers['content-type']||'')?JSON.parse(raw):raw;}catch{reject(400,'Invalid JSON');return;}}
    data=Buffer.alloc(0);dispatched=true;clearTimeout(timer);
    // A timeout must not lead to automatic replay of a mutation.
    timer=setTimeout(()=>reject(503,'Command outcome unknown; inspect state'),90000);
    Promise.resolve().then(()=>handle({method,path,headers,body})).then(r=>finish(r.status,r.body,r.headers)).catch(()=>reject(500,'Request failed'));
  });
}
module.exports={attachHttpSocket};
