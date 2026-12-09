import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { createTunnel } from '../tunnelTransport';
import { enableEmbedded, disableEmbedded, getEmbeddedState, verifiedIntegrationLink, reconnectEmbedded, restoreEmbedded, saveEmbeddedIntegration, revokeEmbeddedIntegration, diagnoseEmbedded } from '../embeddedDevice';
import { defaultPolicy } from '../permissions';

jest.mock('expo-crypto',()=>({
  randomUUID:jest.fn(()=> '11111111-1111-4111-8111-111111111111'),
  getRandomBytes:jest.fn(()=>new Uint8Array(32).fill(42)),
}));
jest.mock('../commands',()=>({createOpenfyCommands:()=>jest.fn()}));
jest.mock('../tunnelTransport',()=>({createTunnel:jest.fn()}));
const makeTunnel=jest.mocked(createTunnel);
type Options=Parameters<typeof createTunnel>[0];
let appChange:(state:any)=>void;
let options:Options;
let tunnel:ReturnType<typeof createTunnel>;
const fakeOrigin='https://fixture.tunnelmole.net';
const originalOS=Platform.OS;
const preferenceKey='openfy.mcp.embedded.preference.v1';
const mockNativeServers:any[]=[];
let mockFailNativeStart=false;
jest.mock('react-native-tcp-socket',()=>({
  createServer:()=>{
    const listeners:Record<string,(...args:any[])=>void>={};
    const server={
      on:jest.fn((event:string,fn:(...args:any[])=>void)=>{listeners[event]=fn;}),
      listen:jest.fn((_options:unknown,ready:()=>void)=>{if(mockFailNativeStart)listeners.error?.(Error('Bind failed'));else ready();}),
      address:()=>({port:12345}),
      close:jest.fn(()=>listeners.close?.()),
      emit:(event:string,...args:any[])=>listeners[event]?.(...args),
    };
    mockNativeServers.push(server);return server;
  },
}));

beforeEach(async()=>{
  await AsyncStorage.clear();
  mockNativeServers.length=0;
  mockFailNativeStart=false;
  jest.useFakeTimers();
  Object.defineProperty(Platform,'OS',{configurable:true,value:'web'});
  jest.spyOn(AppState,'addEventListener').mockImplementation((_event,callback)=>{
    appChange=callback;
    return {remove:jest.fn()};
  });
  makeTunnel.mockImplementation(o=>{
    options=o;
    o.onState({phase:'connecting',origin:null});
    tunnel={close:jest.fn(),recheck:jest.fn(async()=>true)};
    return tunnel;
  });
});
afterEach(async()=>{
  await disableEmbedded();
  Object.defineProperty(Platform,'OS',{configurable:true,value:originalOS});
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
});

it('checks the public route on foreground, periodically and before copying',async()=>{
  await enableEmbedded();
  options.onState({phase:'connected',origin:fakeOrigin});
  const id=getEmbeddedState().integrations[0].id;
  expect(getEmbeddedState().integrations[0].url).toBe(fakeOrigin+'/mcp/'+id);
  appChange('background');
  jest.advanceTimersByTime(30000);
  expect(tunnel.recheck).not.toHaveBeenCalled();
  appChange('active');
  expect(tunnel.recheck).toHaveBeenCalledTimes(1);
  options.onState({phase:'connected',origin:fakeOrigin});
  jest.advanceTimersByTime(30000);
  expect(tunnel.recheck).toHaveBeenCalledTimes(2);
  expect(await verifiedIntegrationLink(id)).toBe(fakeOrigin+'/mcp/'+id);
  expect(tunnel.recheck).toHaveBeenCalledTimes(3);
  expect(Crypto.randomUUID).toHaveBeenCalled();
});

it('hides an unavailable link, rejects copying, and reconnects without restarting the app',async()=>{
  await enableEmbedded();
  options.onState({phase:'connected',origin:fakeOrigin});
  const id=getEmbeddedState().integrations[0].id,old=tunnel;
  jest.mocked(old.recheck).mockImplementationOnce(async()=>{
    options.onState({phase:'error',origin:null,message:'404'});
    return false;
  });
  await expect(verifiedIntegrationLink(id)).rejects.toThrow('Link indisponível');
  expect(getEmbeddedState().integrations[0].url).toBe('');
  expect(getEmbeddedState().phase).toBe('error');
  await reconnectEmbedded();
  expect(makeTunnel).toHaveBeenCalledTimes(2);
  options.onState({phase:'connected',origin:'https://replacement.tunnelmole.net'});
  expect(getEmbeddedState().integrations[0].id).toBe(id);
  expect(await verifiedIntegrationLink(id)).toBe('https://replacement.tunnelmole.net/mcp/'+id);
  const count=makeTunnel.mock.calls.length;
  await disableEmbedded();
  jest.advanceTimersByTime(120000);
  expect(makeTunnel.mock.calls.length).toBe(count);
});

it('restores opt-in and saved profiles after restart without persisting credentials',async()=>{
  await enableEmbedded();
  const id=getEmbeddedState().integrations[0].id;
  await saveEmbeddedIntegration('Meu perfil',{...defaultPolicy(),playlists:'write'},id);
  const saved=await AsyncStorage.getItem(preferenceKey);
  expect(JSON.parse(saved!)).toEqual({version:1,enabled:true,profiles:[{id,name:'Meu perfil',policy:{...defaultPolicy(),playlists:'write'},createdAt:expect.any(Number)}]});
  expect(saved).not.toContain('token');
  expect(saved).not.toContain('tunnelmole');
  await disableEmbedded();
  await AsyncStorage.setItem(preferenceKey,saved!); // Simulate process restart after opt-in.
  await restoreEmbedded();
  expect(getEmbeddedState().enabled).toBe(true);
  expect(getEmbeddedState().integrations[0]).toMatchObject({id,name:'Meu perfil',authorized:0});
  await disableEmbedded();
  await restoreEmbedded();
  expect(getEmbeddedState().enabled).toBe(false);
});

it('never turns off on tunnel failure, even after exceeding the old three-retry limit',async()=>{
  await enableEmbedded();
  const id=getEmbeddedState().integrations[0].id;
  for(const delay of [15000,30000,60000,120000,240000,300000]){
    options.onState({phase:'error',origin:null,message:'Network unavailable'});
    expect(getEmbeddedState().enabled).toBe(true);
    expect(getEmbeddedState().integrations[0].id).toBe(id);
    jest.advanceTimersByTime(delay);
  }
  expect(makeTunnel).toHaveBeenCalledTimes(7);
  expect(JSON.parse((await AsyncStorage.getItem(preferenceKey))!).enabled).toBe(true);
});

it('recovers a native TCP listener failure without disabling or interrupting the public tunnel',async()=>{
  Object.defineProperty(Platform,'OS',{configurable:true,value:'ios'});
  await enableEmbedded();
  await jest.advanceTimersByTimeAsync(0);
  expect(mockNativeServers).toHaveLength(1);
  expect(getEmbeddedState().localAddress).toBe('http://127.0.0.1:12345');
  options.onState({phase:'connected',origin:fakeOrigin});
  const id=getEmbeddedState().integrations[0].id;
  mockNativeServers[0].emit('error',Error('TCP connection lost'));
  expect(getEmbeddedState().enabled).toBe(true);
  expect(getEmbeddedState().nativePhase).toBe('error');
  expect(getEmbeddedState().phase).toBe('connected');
  expect(getEmbeddedState().integrations[0]).toMatchObject({id,url:fakeOrigin+'/mcp/'+id});
  await jest.advanceTimersByTimeAsync(15000);
  expect(mockNativeServers).toHaveLength(2);
  expect(makeTunnel).toHaveBeenCalledTimes(1);
  expect(getEmbeddedState().phase).toBe('connected');
  expect(getEmbeddedState().enabled).toBe(true);
});

it('does not recreate revoked profiles on restart',async()=>{
  await enableEmbedded();
  await revokeEmbeddedIntegration(getEmbeddedState().integrations[0].id);
  const saved=await AsyncStorage.getItem(preferenceKey);
  expect(JSON.parse(saved!).profiles).toEqual([]);
  await disableEmbedded();
  await AsyncStorage.setItem(preferenceKey,saved!);
  await restoreEmbedded();
  expect(getEmbeddedState().enabled).toBe(true);
  expect(getEmbeddedState().integrations).toEqual([]);
});
it('keeps opt-in on initial native bind failure and retries successfully',async()=>{
  Object.defineProperty(Platform,'OS',{configurable:true,value:'ios'});
  mockFailNativeStart=true;
  await enableEmbedded();
  await jest.advanceTimersByTimeAsync(0);
  expect(getEmbeddedState()).toMatchObject({enabled:true,phase:'connecting',nativePhase:'error',localAddress:null});
  expect(makeTunnel).toHaveBeenCalledTimes(1);
  options.onState({phase:'connected',origin:fakeOrigin});
  expect(JSON.parse((await AsyncStorage.getItem(preferenceKey))!).enabled).toBe(true);
  mockFailNativeStart=false;
  await jest.advanceTimersByTimeAsync(15000);
  expect(mockNativeServers).toHaveLength(2);
  expect(makeTunnel).toHaveBeenCalledTimes(1);
  options.onState({phase:'connected',origin:fakeOrigin});
  expect(getEmbeddedState()).toMatchObject({enabled:true,phase:'connected'});
});

it('diagnostic uses isolated temporary integration and does not expose library tools',async()=>{
  await enableEmbedded();
  options.onState({phase:'connected',origin:fakeOrigin});
  jest.mocked(Crypto.randomUUID).mockReturnValueOnce('22222222-2222-4222-8222-222222222222');
  const fetchMock=jest.spyOn(global,'fetch').mockImplementation(async(url,init)=>{
    const parsed=new URL(String(url));
    const r=await options.handle({method:init?.method??'GET',path:parsed.pathname+parsed.search,headers:Object.fromEntries(Object.entries(init?.headers??{}).map(([k,v])=>[k.toLowerCase(),String(v)])),body:init?.body?JSON.parse(String(init.body)):undefined},fakeOrigin);
    return {ok:r.status>=200&&r.status<300,status:r.status,json:async()=>r.body} as Response;
  });
  try{
    const result=await diagnoseEmbedded();
    expect(result).toContain('Handshake MCP público: OK');
    expect(result).toContain('Ferramentas e isolamento: OK');
    expect(result).toContain('Comando MCP público: OK');
    expect(result).not.toContain('FALHOU');
    expect(getEmbeddedState().integrations).toHaveLength(1);
    expect((await options.handle({method:'POST',path:'/mcp/22222222-2222-4222-8222-222222222222',headers:{}},fakeOrigin)).status).toBe(404);
  }finally{fetchMock.mockRestore();}
});
