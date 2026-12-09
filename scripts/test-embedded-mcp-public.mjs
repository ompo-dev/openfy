// Explicit end-to-end public probe using synthetic data only. No personal library.
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {createTunnel}=require('../src/mcp/tunnelTransport.js');
const {createEmbeddedServer}=require('../src/mcp/embeddedServer.js');
const {createEmbeddedOAuth}=require('../src/mcp/embeddedOAuth.js');
const {defaultPolicy}=require('../src/mcp/permissions.js');
const {Client}=await import('../gateway/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js');
const {StreamableHTTPClientTransport}=await import('../gateway/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js');
const random=()=>randomBytes(32).toString('base64url');
const digest=async value=>createHash('sha256').update(value).digest('base64url');
const i={id:randomUUID(),name:'Fixture only',token:random(),policy:defaultPolicy()};
const nonce=randomUUID(),getIntegration=id=>id===i.id?i:undefined;
const oauth=createEmbeddedOAuth({random,uuid:randomUUID,digest,getIntegration,onChange:()=>{}});
const server=createEmbeddedServer({execute:async()=>({items:[{id:'fixture',title:'Synthetic track'}],total:1}),getIntegration,authorize:oauth.authorize,healthNonce:nonce});
let tunnel,client;
try{
  const origin=await new Promise((resolve,reject)=>{
    tunnel=createTunnel({WebSocketImpl:WebSocket,clientId:randomUUID(),handle:async(req,origin)=>await oauth.handle(req,origin)||server.handle(req,origin),
      verify:async origin=>{
        const probe=randomUUID();
        const r=await fetch(origin+'/health?probe='+probe,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
        assert.equal(r.status,200);const body=await r.json();assert.equal(body.nonce,nonce);assert.equal(body.probe,probe);
      },onState:s=>{if(s.phase==='connected')resolve(s.origin);else if(s.phase==='error'||s.phase==='offline')reject(Error(s.message));}});
  });
  const resource=origin+'/mcp/'+i.id;
  const request=(path,options={})=>fetch(origin+path,{signal:AbortSignal.timeout(15000),...options});
  const unauthorized=await request('/mcp/'+i.id,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'probe',version:'1'}}})});
  assert.equal(unauthorized.status,401);
  const metadataUrl=unauthorized.headers.get('www-authenticate').match(/resource_metadata="([^"]+)"/)[1];
  const metadata=await(await fetch(metadataUrl,{signal:AbortSignal.timeout(10000)})).json();
  assert.equal(metadata.resource,resource);
  const issuer=await(await request('/.well-known/oauth-authorization-server')).json();
  assert.equal(issuer.issuer,origin);
  const registration=await request('/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:'Official SDK probe',redirect_uris:['https://client.example/callback'],token_endpoint_auth_method:'none'})});
  assert.equal(registration.status,201);const {client_id}=await registration.json();
  const verifier=random(),challenge=await digest(verifier),redirect_uri='https://client.example/callback';
  const a=await request('/authorize?'+new URLSearchParams({client_id,redirect_uri,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource,state:'probe'}));
  assert.equal(a.status,200);const html=await a.text();
  const approval=oauth.list()[0],ticket=html.match(/name="ticket" value="([^"]+)"/)[1];assert.ok(approval);
  oauth.decide(approval.id,approval.code,true); // Synthetic device owner approval only.
  const redirect=await request('/authorize/continue',{method:'POST',body:new URLSearchParams({id:approval.id,ticket}),redirect:'manual'});
  assert.equal(redirect.status,303);
  const code=new URL(redirect.headers.get('location')).searchParams.get('code');
  const token=await request('/token',{method:'POST',body:new URLSearchParams({grant_type:'authorization_code',client_id,redirect_uri,code,code_verifier:verifier,resource})});
  assert.equal(token.status,200);const {access_token}=await token.json();
  client=new Client({name:'openfy-public-probe',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(resource),{requestInit:{headers:{authorization:'Bearer '+access_token}}}));
  const tools=(await client.listTools()).tools;
  assert.ok(tools.some(t=>t.name==='library_list'));assert.ok(!tools.some(t=>t.name==='playlist_delete'));
  const result=await client.callTool({name:'library_list',arguments:{limit:1}});
  assert.equal(result.structuredContent.result.items[0].id,'fixture');
  assert.equal(await tunnel.recheck(),true);
  oauth.revoke(i.id);
  assert.equal((await request('/mcp/'+i.id,{method:'POST',headers:{authorization:'Bearer '+access_token}})).status,401);
  console.log('PUBLIC_MCP_SDK_OK '+JSON.stringify({oauth:true,tools:tools.length,call:true,recheck:true,revocation:true}));
}finally{await client?.close().catch(()=>{});server.stop();tunnel?.close();}
