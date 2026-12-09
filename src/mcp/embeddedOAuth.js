// OAuth authorization server owned by the Openfy app, not the relay.
const response=(status,body,headers={})=>({status,body,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8',...headers}});
const safe=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const page=(body,status=200)=>response(status,'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Openfy MCP</title><style>body{font:17px system-ui;background:#121212;color:white;max-width:450px;margin:60px auto;padding:20px}button{padding:12px}code{font-size:24px}</style>'+body,{'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'referrer-policy':'no-referrer','x-content-type-options':'nosniff'});
function createEmbeddedOAuth({random,uuid,digest,getIntegration,onChange,now=Date.now}){
  const clients=new Map(),approvals=new Map(),codes=new Map(),grants=new Map(),refresh=new Map();
  const prune=()=>{for(const map of [clients,approvals,codes,grants,refresh])for(const [key,value] of map)if(value.expires<=now())map.delete(key);};
  const list=()=>{prune();return [...approvals.values()].filter(a=>!a.decision).map(({id,code,name,client,expires})=>({id,code,name,client,expires}));};
  const notify=()=>onChange(list());
  const authorized=(id)=>{prune();return [...refresh.values()].filter(g=>g.integration===id).length;};
  const revoke=id=>{for(const map of [approvals,codes,grants,refresh])for(const [key,value] of map)if(value.integration===id)map.delete(key);notify();};
  const clear=()=>{for(const map of [clients,approvals,codes,grants,refresh])map.clear();notify();};
  const authorize=(i,header)=>{prune();return typeof header==='string'&&header.startsWith('Bearer ')&&grants.get(header.slice(7))?.integration===i.id;};
  const decide=(id,code,approve)=>{
    prune();const a=approvals.get(id);
    if(!a||a.code!==code||a.decision)throw Error('Solicitação expirada.');
    a.decision=approve?'approved':'denied';notify();
  };
  const form=body=>{
    if(typeof body!=='string'||body.length>16384)throw Error('Invalid form');
    const out=Object.create(null);
    for(const part of body.split('&')){
      const index=part.indexOf('=');
      const decode=v=>decodeURIComponent(v.replace(/\+/g,' '));
      const key=decode(index<0?part:part.slice(0,index));
      if(Object.hasOwn(out,key))throw Error('Duplicate parameter');
      out[key]=decode(index<0?'':part.slice(index+1));
    }return out;
  };
  const redirectOk=value=>{try{const u=new URL(value);return !u.username&&!u.password&&!u.hash&&(u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname));}catch{return false;}};
  const handle=async(req,origin)=>{
    const u=new URL(req.path,origin),p=u.pathname;
    const target=id=>origin+'/mcp/'+id;
    const bad=()=>response(400,{error:'invalid_request'});
    // Public health is intentionally cross-origin and carries no credentials.
    if(p==='/health')return null;
    if(req.headers.origin&&req.headers.origin!==origin)return response(403,{error:'Origin denied'});
    prune();
    if(p==='/.well-known/oauth-authorization-server'&&req.method==='GET')return response(200,{issuer:origin,authorization_endpoint:origin+'/authorize',token_endpoint:origin+'/token',registration_endpoint:origin+'/register',response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],scopes_supported:['openfy']});
    const metadata=/^\/\.well-known\/oauth-protected-resource\/mcp\/([a-f0-9-]{36})$/.exec(p);
    if(metadata&&req.method==='GET')return getIntegration(metadata[1])?response(200,{resource:target(metadata[1]),authorization_servers:[origin],scopes_supported:['openfy'],bearer_methods_supported:['header']}):response(404,{error:'Not found'});
    if(p==='/register'&&req.method==='POST'){
      const b=req.body;
      if(!b||typeof b!=='object'||!Array.isArray(b.redirect_uris)||!b.redirect_uris.length||b.redirect_uris.length>5||!b.redirect_uris.every(v=>typeof v==='string'&&v.length<=2048&&redirectOk(v))||b.token_endpoint_auth_method&&b.token_endpoint_auth_method!=='none')return bad();
      if(clients.size>=64)return response(429,{error:'Client limit'});
      const client_id=uuid(),client_name=String(b.client_name||'MCP client').slice(0,80);
      clients.set(client_id,{name:client_name,redirects:b.redirect_uris,expires:now()+86400000});
      return response(201,{client_id,client_name,redirect_uris:b.redirect_uris,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']});
    }
    if(p==='/authorize'&&req.method==='GET'){
      const q=u.searchParams;
      if([...q.keys()].some(key=>q.getAll(key).length!==1))return bad();
      const client=clients.get(q.get('client_id')),redirect=q.get('redirect_uri'),challenge=q.get('code_challenge'),resource=q.get('resource');
      const match=typeof resource==='string'&&resource.startsWith(origin+'/mcp/')?resource.slice((origin+'/mcp/').length):null;
      const i=match&&getIntegration(match);
      if(!client||!client.redirects.includes(redirect)||!i||q.get('response_type')!=='code'||q.get('code_challenge_method')!=='S256'||!/^[-_a-zA-Z0-9]{43}$/.test(challenge||'')||!q.get('state')||q.get('state').length>1024||q.get('scope')&&q.get('scope')!=='openfy')return bad();
      if(approvals.size>=8)return response(429,{error:'Too many approvals'});
      const id=uuid(),ticket=random(),code=random().slice(0,8).toUpperCase();
      approvals.set(id,{id,ticket,code,integration:i.id,name:i.name||'Openfy',client:client.name,clientId:q.get('client_id'),redirect,challenge,state:q.get('state'),expires:now()+300000});
      notify();
      return page('<h1>Autorizar Openfy</h1><p>Cliente: '+safe(client.name)+'</p><p>Confirme este código no aplicativo:</p><code>'+safe(code)+'</code><form action="/authorize/continue" method="post"><input type="hidden" name="id" value="'+safe(id)+'"><input type="hidden" name="ticket" value="'+safe(ticket)+'"><button>Continuar</button></form>');
    }
    if(p==='/authorize/continue'&&req.method==='POST'){
      let b;try{b=form(req.body);}catch{return bad();}
      const a=approvals.get(b.id);
      if(!a||a.ticket!==b.ticket)return bad();
      if(!a.decision)return page('<h1>Aguardando autorização</h1><p>Confira o código no Openfy.</p><form action="/authorize/continue" method="post"><input type="hidden" name="id" value="'+safe(a.id)+'"><input type="hidden" name="ticket" value="'+safe(a.ticket)+'"><button>Continuar</button></form>');
      approvals.delete(a.id);notify();const dest=new URL(a.redirect);
      dest.searchParams.set('state',a.state);dest.searchParams.set('iss',origin);
      if(a.decision==='denied'||!getIntegration(a.integration))dest.searchParams.set('error','access_denied');
      else{const code=random();codes.set(code,{...a,expires:now()+60000});dest.searchParams.set('code',code);}
      return response(303,null,{location:dest.href});
    }
    if(p==='/token'&&req.method==='POST'){
      let b;try{b=form(req.body);}catch{return bad();}
      const isRefresh=b.grant_type==='refresh_token',map=isRefresh?refresh:codes,key=isRefresh?b.refresh_token:b.code,a=map.get(key);
      const invalid=()=>response(400,{error:'invalid_grant'});
      if(!a||!getIntegration(a.integration)||a.clientId!==b.client_id||b.resource&&b.resource!==target(a.integration)||b.scope&&b.scope!=='openfy')return invalid();
      if(!isRefresh&&(b.grant_type!=='authorization_code'||a.redirect!==b.redirect_uri||!/^[-._~a-zA-Z0-9]{43,128}$/.test(b.code_verifier||'')||await digest(b.code_verifier)!==a.challenge))return invalid();
      // Recheck after async digest: simultaneous exchanges must not reuse a code.
      if(map.get(key)!==a||a.expires<=now()||!getIntegration(a.integration))return invalid();
      if(refresh.size>=64&&!isRefresh)return response(429,{error:'Client limit'});
      map.delete(key);
      for(const m of [grants,refresh])for(const [k,g] of m)if(g.integration===a.integration&&g.clientId===a.clientId)m.delete(k);
      const access=random(),next=random(),claim={integration:a.integration,clientId:a.clientId};
      grants.set(access,{...claim,expires:now()+3600000});refresh.set(next,{...claim,expires:now()+86400000});
      notify();return response(200,{access_token:access,refresh_token:next,token_type:'Bearer',expires_in:3600,scope:'openfy'});
    }
    return null;
  };
  return {handle,authorize,decide,list,revoke,clear,authorized};
}
module.exports={createEmbeddedOAuth};
