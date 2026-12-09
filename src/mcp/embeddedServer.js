// Portable MCP HTTP endpoint. The app owns credentials, permissions and commands.
// No Node HTTP server, database or gateway is needed to execute a tool.
const { tools, validateTool } = require('./schema');
const { allowed, normalizePolicy } = require('./permissions');
const versions = ['2024-11-05','2025-03-26','2025-06-18','2025-11-25'];
const response = (status, body, headers={}) => ({status, body, headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8',...headers}});
const rpc = (id,result) => response(200,{jsonrpc:'2.0',id,result});
const error = (id,code,message) => response(200,{jsonrpc:'2.0',id:id??null,error:{code,message}});
function constantEqual(a,b){
  if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;
  let mismatch=0;for(let i=0;i<a.length;i++)mismatch|=a.charCodeAt(i)^b.charCodeAt(i);
  return mismatch===0;
}
function createEmbeddedServer({execute,getIntegration,isEnabled=()=>true,healthNonce='local',authorize=()=>null}){
  let active=false,closed=false;
  const stop=()=>{closed=true;};
  const handle=async({method,path,headers={},body},origin)=>{
    if(closed||!isEnabled())return response(503,{error:'Openfy is disabled'});
    const health=/^\/health(?:\?probe=([a-f0-9-]{36}))?$/.exec(path);
    if(method==='GET'&&health)return response(200,{ok:true,service:'openfy',nonce:healthNonce,...(health[1]?{probe:health[1]}:{})},{'access-control-allow-origin':'*'});
    if(headers.origin&&headers.origin!==origin)return response(403,{error:'Browser origin not allowed'});
    const match=/^\/mcp\/([a-f0-9-]{36})$/.exec(path);
    const integration=match&&getIntegration(match[1]);
    if(!integration)return response(404,{error:'Not found'});
    if(!constantEqual(headers.authorization,'Bearer '+integration.token)&&!authorize(integration,headers.authorization))return response(401,{error:'Unauthorized'},{'www-authenticate':origin?'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource'+path+'"':'Bearer'});
    if(method!=='POST')return response(405,{error:'Method not allowed'},{allow:'POST'});
    if(!/^application\/json(?:;|$)/i.test(headers['content-type']||''))return response(415,{error:'Expected JSON'});
    const m=body;
    if(!m||typeof m!=='object'||Array.isArray(m)||m.jsonrpc!=='2.0'||typeof m.method!=='string'||(m.id!==undefined&&typeof m.id!=='string'&&typeof m.id!=='number'))return error(null,-32600,'Invalid Request');
    if(m.id===undefined)return response(202,null);
    if(m.method==='initialize'){
      const requested=m.params?.protocolVersion;
      return rpc(m.id,{protocolVersion:versions.includes(requested)?requested:versions.at(-1),capabilities:{tools:{}},serverInfo:{name:'openfy-embedded',version:'1.0.0'},instructions:'The Openfy application is the server. Respect permissions and ask before destructive operations. A disconnected request may have an unknown outcome; inspect state before retrying.'});
    }
    if(m.method==='ping')return rpc(m.id,{});
    const policy=normalizePolicy(integration.policy);
    if(m.method==='tools/list')return rpc(m.id,{tools:[{name:'openfy_status',description:'Check server availability and execution state',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},...tools.filter(t=>allowed(t.name,policy)).map(({scope,...t})=>t)]});
    if(m.method!=='tools/call')return error(m.id,-32601,'Method not found');
    const failed=message=>rpc(m.id,{isError:true,content:[{type:'text',text:message}]});
    try{
      const {name,arguments:args={}}=m.params||{};
      if(name==='openfy_status'){
        if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length)throw Error('No arguments expected');
        const result={connected:true,busy:active};
        return rpc(m.id,{content:[{type:'text',text:JSON.stringify(result)}],structuredContent:{result}});
      }
      const tool=validateTool(name,args);
      if(!allowed(name,policy))throw Error('Tool not permitted');
      if(active)throw Error('Openfy busy; inspect state before retrying');
      active=true;
      try{
        const result=await execute(name,args,{write:tool.scope!=='read',destructive:tool.scope==='delete'});
        if(closed||!isEnabled()||getIntegration(match[1])!==integration)throw Error('Integration changed; command outcome may be unknown');
        return rpc(m.id,{content:[{type:'text',text:JSON.stringify(result??null)}],structuredContent:{result:result??null}});
      }finally{active=false;}
    }catch(e){return failed(String(e.message||e).slice(0,500));}
  };
  return {handle,stop,busy:()=>active};
}
module.exports={createEmbeddedServer};
