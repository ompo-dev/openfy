import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createBridge, createMcpHandler } from '../openfy-mcp.mjs';
import schema from '../../src/mcp/schema.js';

const token='a'.repeat(64), session='device-session-1234567890';
async function fixture(options={}){
  const bridge=createBridge({token,pollMs:100,commandTimeoutMs:2000,...options});
  await new Promise(resolve=>bridge.server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+bridge.server.address().port;
  const post=(route,data={},overrides={})=>fetch(url+'/device/'+route,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({session,...data}),...overrides});
  return {bridge,url,post};
}

test('shared tool registry strictly rejects invalid, oversized and destructive inputs',()=>{
  assert.equal(new Set(schema.tools.map(t=>t.name)).size,schema.tools.length);
  assert.ok(schema.tools.length>=45);
  for(const t of schema.tools){assert.equal(t.inputSchema.additionalProperties,false);assert.ok(t.description);}
  assert.throws(()=>schema.validateTool('exec_shell',{}),/Unknown/);
  assert.throws(()=>schema.validateTool('library_list',{limit:101}),/range/);
  assert.throws(()=>schema.validateTool('library_list',JSON.parse('{"__proto__":{"x":1}}')),/unknown/);
  assert.throws(()=>schema.validateTool('library_remove',{trackIds:['a'],confirm:false}),/confirmation/);
  assert.throws(()=>schema.validateTool('library_add',{trackIds:['a','a']}),/duplicate/);
  assert.throws(()=>schema.validateTool('mix_edit',{id:'m',revision:1,clipIds:['a'],operation:'effects',volume:Infinity}),/range/);
  assert.throws(()=>schema.validateTool('settings_update',{automaticUpdates:false}),/unknown/);
  assert.equal(schema.validateTool('mix_edit',{id:'m',revision:1,clipIds:['a'],operation:'move',lane:7,positionMs:3000}).scope,'write');
});

test('authenticated bridge delivers concurrent commands serially and rejects cross-device results',async()=>{
  const {bridge,post}=await fixture();
  try{
    assert.throws(()=>bridge.call('library_list',{}),/not connected/);
    assert.equal((await post('connect',{}, {headers:{authorization:'Bearer wrong'}})).status,401);
    assert.equal((await post('connect',{}, {headers:{authorization:'Bearer '+token,origin:'https://evil.example'}})).status,403);
    assert.equal((await post('connect')).status,200);
    assert.equal((await post('connect',{session:'second-device-1234567890'})).status,409);
    const first=bridge.call('playlist_create',{title:'Teste'}),second=bridge.call('library_list',{});
    const rejected=assert.rejects(second,/fixture failure/);
    const {command}=await (await post('poll')).json();
    assert.equal(command.name,'playlist_create');
    assert.equal((await (await post('poll')).json()).command,null);
    assert.equal((await post('result',{id:command.id,ok:true,result:{id:'p'},session:'second-device-1234567890'})).status,409);
    assert.equal((await post('result',{id:'fake',ok:true,result:{}})).status,409);
    assert.equal((await post('result',{id:command.id,ok:true,result:{id:'p'}})).status,200);
    assert.deepEqual(await first,{id:'p'});
    const next=(await (await post('poll')).json()).command;
    assert.equal(next.name,'library_list');
    assert.equal((await post('result',{id:next.id,ok:false,error:'fixture failure'})).status,200);
    await rejected;
    assert.equal((await post('disconnect')).status,200);
    assert.deepEqual(bridge.status(),{connected:false,busy:false,queued:0});
  }finally{await bridge.close();}
});

test('timeout does not redeliver an operation or permit subsequent mutation until outcome is known',async()=>{
  const {bridge,post}=await fixture({commandTimeoutMs:120,pollMs:20,leaseMs:10000});
  try{
    await post('connect');
    const pending=bridge.call('playlist_create',{title:'Once'});
    const timed=assert.rejects(pending,/outcome unknown/);
    const {command}=await (await post('poll')).json();
    await timed;
    const blocked=bridge.call('playlist_create',{title:'Second'});
    const expired=assert.rejects(blocked,/expired before delivery/);
    assert.equal((await (await post('poll')).json()).command,null);
    await expired;
    await post('result',{id:command.id,ok:true,result:{id:'once'}});
    assert.equal(bridge.status().busy,false);
  }finally{await bridge.close();}
});

test('bounded queue handles 512 authenticated commands with no loss or duplicate deliveries',async()=>{
  const {bridge,post}=await fixture({commandTimeoutMs:15000});
  try{
    await post('connect');
    const seen=new Set(),latencies=[];
    const started=performance.now();
    for(let batch=0;batch<16;batch++){
      const requests=Array.from({length:32},(_,i)=>{
        const t=performance.now(),offset=batch*32+i;
        return bridge.call('library_list',{offset}).then(result=>{latencies.push(performance.now()-t);assert.equal(result.offset,offset);});
      });
      assert.throws(()=>bridge.call('library_list',{}),/queue is full/);
      for(let i=0;i<32;i++){
        const {command}=await (await post('poll')).json();
        assert.ok(!seen.has(command.id));seen.add(command.id);
        assert.equal((await post('result',{id:command.id,ok:true,result:{offset:command.args.offset}})).status,200);
      }
      await Promise.all(requests);
    }
    assert.equal(seen.size,512);
    latencies.sort((a,b)=>a-b);
    console.log('MCP_LOAD '+JSON.stringify({commands:512,concurrency:32,errors:0,elapsedMs:Math.round(performance.now()-started),p95Ms:+latencies[Math.ceil(latencies.length*.95)-1].toFixed(2)}));
  }finally{await bridge.close();}
});

test('MCP initialize, list, tool errors and results use JSON-RPC framing',async()=>{
  const {bridge,post}=await fixture();
  try{
    const handle=createMcpHandler(bridge);
    const rpc=(method,params={},id=1)=>handle({jsonrpc:'2.0',id,method,params});
    assert.equal((await rpc('tools/list')).error.code,-32002);
    assert.equal((await rpc('initialize',{protocolVersion:'2025-11-25'})).result.protocolVersion,'2025-11-25');
    assert.equal(await handle({jsonrpc:'2.0',method:'notifications/initialized'}),null);
    assert.equal((await rpc('tools/list')).result.tools.length,schema.tools.length+1);
    assert.equal((await rpc('tools/call',{name:'library_list',arguments:{}})).result.isError,true);
    await post('connect');
    const call=rpc('tools/call',{name:'library_list',arguments:{limit:1}});
    const {command}=await (await post('poll')).json();
    await post('result',{id:command.id,ok:true,result:{items:[{id:'one'}]}});
    assert.deepEqual((await call).result.structuredContent,{result:{items:[{id:'one'}]}});
    assert.equal((await rpc('tools/call',{name:'unknown',arguments:{}})).result.isError,true);
  }finally{await bridge.close();}
});

test('Streamable HTTP uses separate client credentials, session IDs and bounded JSON responses',async()=>{
  const clientToken='b'.repeat(64);
  const {bridge,post,url}=await fixture({mcpToken:clientToken});
  try{
    const rpc=(method,params={},headers={},id=1)=>fetch(url+'/mcp',{method:'POST',headers:{authorization:'Bearer '+clientToken,'content-type':'application/json',accept:'application/json, text/event-stream',...headers},body:JSON.stringify({jsonrpc:'2.0',...(method.startsWith('notifications/')?{}:{id}),method,params})});
    assert.equal((await rpc('initialize',{protocolVersion:'2025-11-25'},{authorization:'Bearer '+token})).status,401);
    assert.equal((await post('connect',{}, {headers:{authorization:'Bearer '+clientToken}})).status,401);
    const response=await rpc('initialize',{protocolVersion:'2025-11-25'});
    assert.equal(response.status,200);
    const sid=response.headers.get('mcp-session-id');assert.ok(sid);
    const headers={'mcp-session-id':sid,'mcp-protocol-version':'2025-11-25'};
    assert.equal((await (await rpc('tools/list',{},headers)).json()).error.code,-32002);
    assert.equal((await rpc('notifications/initialized',{},headers,undefined)).status,202);
    assert.equal((await rpc('tools/list',{}, {...headers,'mcp-session-id':'invalid'})).status,404);
    assert.equal((await rpc('tools/list',{}, {...headers,'mcp-protocol-version':'bad'})).status,400);
    assert.equal((await (await rpc('tools/list',{},headers)).json()).result.tools.length,schema.tools.length+1);
    await post('connect');
    const pending=rpc('tools/call',{name:'library_list',arguments:{}},headers);
    const {command}=await (await post('poll')).json();
    await post('result',{id:command.id,ok:true,result:{total:1}});
    assert.equal((await (await pending).json()).result.structuredContent.result.total,1);
    assert.equal((await fetch(url+'/mcp',{method:'DELETE',headers:{authorization:'Bearer '+clientToken,...headers}})).status,204);
    assert.equal((await rpc('tools/list',{},headers)).status,404);
  }finally{await bridge.close();}
});

test('real stdio child process pairs over HTTP and executes a tool round trip',async()=>{
  const child=spawn(process.execPath,['scripts/openfy-mcp.mjs'],{env:{...process.env,OPENFY_MCP_HOST:'127.0.0.1',OPENFY_MCP_PORT:'0',OPENFY_MCP_TOKEN:token,OPENFY_MCP_TLS_CERT:'',OPENFY_MCP_TLS_KEY:''},stdio:['pipe','pipe','pipe']});
  const stderr=createInterface({input:child.stderr}),stdout=createInterface({input:child.stdout});
  let endpoint;
  const requests=new Map();
  stdout.on('line',line=>{const result=JSON.parse(line);requests.get(result.id)?.(result);});
  let id=0;
  const rpc=(method,params={})=>new Promise(resolve=>{const requestId=++id;requests.set(requestId,resolve);child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:requestId,method,params})+'\n');});
  stderr.on('line',line=>{if(line.startsWith('Openfy device endpoint: '))endpoint=line.split('endpoint: ')[1];});
  try{
    for(let i=0;i<100&&!endpoint;i++)await delay(20);
    assert.ok(endpoint);
    const post=(route,data={})=>fetch(endpoint+'/device/'+route,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({session,...data})});
    assert.equal((await rpc('initialize',{protocolVersion:'2025-06-18'})).result.protocolVersion,'2025-06-18');
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
    assert.equal((await rpc('tools/list')).result.tools.length,schema.tools.length+1);
    await post('connect');
    const pending=rpc('tools/call',{name:'player_status',arguments:{}});
    const {command}=await (await post('poll')).json();
    assert.equal(command.name,'player_status');
    await post('result',{id:command.id,ok:true,result:{playing:false}});
    assert.equal((await pending).result.structuredContent.result.playing,false);
  }finally{const exited=once(child,'exit');child.stdin.end();await Promise.race([exited,delay(1000)]);if(child.exitCode===null)child.kill();}
},{timeout:10000});
