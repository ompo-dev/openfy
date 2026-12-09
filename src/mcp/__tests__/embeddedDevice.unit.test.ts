import { AppState, Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import { createTunnel } from '../tunnelTransport';
import { enableEmbedded, disableEmbedded, getEmbeddedState, verifiedIntegrationLink, reconnectEmbedded } from '../embeddedDevice';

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

beforeEach(()=>{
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
