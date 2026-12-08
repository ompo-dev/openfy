import AsyncStorage from '@react-native-async-storage/async-storage';
import { defaultPolicy } from '../permissions';

jest.mock('../commands',()=>({createOpenfyCommands:jest.fn()}));
jest.mock('expo',()=>({requireOptionalNativeModule:jest.fn()}));
const origin='https://gateway.test';
const id='device-1',token='secret-device-token';
const integration={id:'integration-1',name:'AI',policy:{...defaultPolicy(),playlists:'write'},url:origin+'/mcp/integration-1',createdAt:1,lastAccess:null,authorized:0};
const snapshot={integrations:[integration],approvals:[]};
class Socket {
  static OPEN=1;
  static sockets:Socket[]=[];
  readyState=1;
  sent:any[]=[];
  onopen:()=>void=()=>{};
  onmessage:(event:{data:string})=>unknown=()=>{};
  onclose:()=>void=()=>{};
  onerror:()=>void=()=>{};
  constructor(public url:string){Socket.sockets.push(this);}
  send(data:string){this.sent.push(JSON.parse(data));}
  close(){this.readyState=3;this.onclose();}
  receive(data:unknown){return this.onmessage({data:JSON.stringify(data)});}
}
const originalFetch=global.fetch,originalSocket=global.WebSocket,oldOrigin=process.env.EXPO_PUBLIC_OPENFY_MCP_GATEWAY;
let gateway:typeof import('../gatewayDevice');
let execute:jest.Mock,background:(state:any)=>void,storage:any,requests:{url:string;method:string}[];
beforeEach(async()=>{
  jest.resetModules();
  await AsyncStorage.clear();
  process.env.EXPO_PUBLIC_OPENFY_MCP_GATEWAY=origin;
  Socket.sockets=[];requests=[];execute=jest.fn().mockResolvedValue({saved:true});
  storage={WHEN_UNLOCKED_THIS_DEVICE_ONLY:6,getValueWithKeyAsync:jest.fn().mockResolvedValue(null),setValueWithKeyAsync:jest.fn().mockResolvedValue(undefined),deleteValueWithKeyAsync:jest.fn().mockResolvedValue(undefined)};
  // Load the mocks from the same module registry as gatewayDevice.
  jest.requireMock('expo').requireOptionalNativeModule.mockReturnValue(storage);
  jest.requireMock('../commands').createOpenfyCommands.mockReturnValue(execute);
  const rn=jest.requireActual('react-native');
  jest.spyOn(rn.AppState,'addEventListener').mockImplementation((_type:any,fn:any)=>{background=fn;return {remove:jest.fn()};});
  global.WebSocket=Socket as any;
  global.fetch=jest.fn(async(url,opts)=>{
    const method=opts?.method??'GET';requests.push({url:String(url),method});
    return {ok:true,status:200,url:String(url),json:async()=>({id,token,...snapshot})} as Response;
  }) as typeof fetch;
  gateway=jest.requireActual('../gatewayDevice');
});
afterEach(async()=>{
  await gateway.disableGateway();
  global.fetch=originalFetch;global.WebSocket=originalSocket;
  if(oldOrigin===undefined)delete process.env.EXPO_PUBLIC_OPENFY_MCP_GATEWAY;else process.env.EXPO_PUBLIC_OPENFY_MCP_GATEWAY=oldOrigin;
  jest.restoreAllMocks();
});
it('provisions automatically, uses secure storage, and enforces permissions on the device',async()=>{
  await gateway.enableGateway();
  expect(requests[0]).toEqual({url:origin+'/v1/devices',method:'POST'});
  expect(storage.setValueWithKeyAsync).toHaveBeenCalledWith(expect.stringContaining(token),'openfy.mcp.device.v1',expect.anything());
  const ws=Socket.sockets[0];ws.onopen();
  expect(ws.sent[0]).toEqual({type:'auth',token});
  await ws.receive({type:'state',...snapshot});
  expect(ws.sent[1]).toEqual({type:'ready'});
  await ws.receive({type:'command',id:'one',integration:integration.id,name:'playlist_create',args:{title:'Test'}});
  expect(execute).toHaveBeenCalledWith('playlist_create',{title:'Test'},{write:true,destructive:false});
  await ws.receive({type:'command',id:'two',integration:integration.id,name:'playlist_delete',args:{id:'p',confirm:true}});
  expect(ws.sent.at(-1)).toMatchObject({id:'two',ok:false});
  expect(execute).toHaveBeenCalledTimes(1);
  await gateway.revokeIntegration(integration.id);
  await ws.receive({type:'state',...snapshot});
  await ws.receive({type:'command',id:'three',integration:integration.id,name:'playlist_create',args:{title:'Denied'}});
  expect(ws.sent.at(-1)).toMatchObject({id:'three',ok:false});
  expect(execute).toHaveBeenCalledTimes(1);
});
it('suspends in background, reconnects without replay, and disables even if secure deletion fails',async()=>{
  await gateway.enableGateway();
  const first=Socket.sockets[0];first.onopen();await first.receive({type:'state',...snapshot});
  background('background');
  expect(first.readyState).toBe(3);
  expect(gateway.getGatewayState().phase).toBe('offline');
  background('active');
  const second=Socket.sockets[1];second.onopen();await second.receive({type:'state',...snapshot});
  expect(second.sent).toEqual([{type:'auth',token},{type:'ready'}]);
  storage.deleteValueWithKeyAsync.mockRejectedValueOnce(Error('keychain error'));
  await gateway.disableGateway();
  expect(gateway.getGatewayState().enabled).toBe(false);
  expect(requests.some(r=>r.method==='DELETE')).toBe(true);
  expect(second.readyState).toBe(3);
});
it('restores a saved credential but does not restore after local disabling',async()=>{
  storage.getValueWithKeyAsync.mockResolvedValue(JSON.stringify({origin,id,token}));
  await gateway.restoreGateway();
  expect(gateway.getGatewayState().enabled).toBe(true);
  expect(Socket.sockets).toHaveLength(1);
  await gateway.disableGateway();
  await gateway.restoreGateway();
  expect(gateway.getGatewayState().enabled).toBe(false);
  expect(Socket.sockets).toHaveLength(1);
});
