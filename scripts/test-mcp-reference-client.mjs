// Optional interoperability check with the official SDK, installed outside the app.
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createBridge } from './openfy-mcp.mjs';
import schema from '../src/mcp/schema.js';

const root=process.argv[2];
if(!root)throw Error('Pass the directory containing a separate installation of @modelcontextprotocol/sdk.');
const req=createRequire(path.resolve(root,'package.json'));
const {Client}=req('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=req('@modelcontextprotocol/sdk/client/stdio.js');
const {StreamableHTTPClientTransport}=req('@modelcontextprotocol/sdk/client/streamableHttp.js');
const token=randomBytes(32).toString('hex');
const clientToken=randomBytes(32).toString('hex');
const info={name:'openfy-reference-test',version:'1.0.0'};
const stdio=new Client(info);
try{
  await stdio.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('scripts/openfy-mcp.mjs')],env:{...process.env,OPENFY_MCP_HOST:'127.0.0.1',OPENFY_MCP_PORT:'0',OPENFY_MCP_TOKEN:token,OPENFY_MCP_TLS_CERT:'',OPENFY_MCP_TLS_KEY:'',OPENFY_MCP_CLIENT_TOKEN:''},stderr:'pipe'}));
  assert.equal((await stdio.listTools()).tools.length,schema.tools.length+1);
  const status=await stdio.callTool({name:'openfy_status',arguments:{}});
  assert.equal(JSON.parse(status.content[0].text).connected,false);
  assert.equal((await stdio.callTool({name:'library_list',arguments:{}})).isError,true);
  console.log('OFFICIAL_SDK_STDIO_OK');
}finally{await stdio.close();}
const bridge=createBridge({token,mcpToken:clientToken,pollMs:100});
await new Promise(resolve=>bridge.server.listen(0,'127.0.0.1',resolve));
const url='http://127.0.0.1:'+bridge.server.address().port;
const transport=new StreamableHTTPClientTransport(new URL(url+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+clientToken}}});
const http=new Client(info);
try{
  await http.connect(transport);
  assert.equal((await http.listTools()).tools.length,schema.tools.length+1);
  const session='reference-device-1234567890';
  const post=(route,data={})=>fetch(url+'/device/'+route,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({session,...data})});
  assert.equal((await post('connect')).status,200);
  const call=http.callTool({name:'library_list',arguments:{limit:1}});
  const {command}=await(await post('poll')).json();
  assert.equal(command.name,'library_list');
  await post('result',{id:command.id,ok:true,result:{items:[{id:'fixture'}],total:1}});
  const result=await call;
  assert.equal(JSON.parse(result.content[0].text).items[0].id,'fixture');
  console.log('OFFICIAL_SDK_HTTP_OK');
  await transport.terminateSession();
}finally{await http.close();await bridge.close();}
