import { AppState } from 'react-native';
import { connectMcp, disconnectMcp, getMcpState, normalizeMcpEndpoint } from '../device';
import { createOpenfyCommands } from '../commands';
import { waitFor } from '@testing-library/react-native';

jest.mock('../commands',()=>({createOpenfyCommands:jest.fn()}));
const token='a'.repeat(64);
const config={endpoint:'https://mcp.test',token,write:true,destructive:false};
const originalFetch=global.fetch;
let polls:((command:unknown)=>void)[],bodies:any[],execute:jest.Mock,background:(state:any)=>void;
const response=(data:unknown)=>({ok:true,status:200,url:'https://mcp.test/device/result',json:async()=>data}) as Response;
beforeEach(()=>{
  disconnectMcp();polls=[];bodies=[];execute=jest.fn().mockResolvedValue({saved:true});
  jest.mocked(createOpenfyCommands).mockReturnValue(execute);
  jest.spyOn(AppState,'addEventListener').mockImplementation((_type,listener)=>{background=listener;return {remove:jest.fn()};});
  global.fetch=jest.fn(async (url,opts)=>{
    const body=JSON.parse(String(opts?.body));bodies.push({url,body,headers:opts?.headers});
    if(String(url).endsWith('/poll'))return new Promise<Response>((resolve,reject)=>{
      opts?.signal?.addEventListener('abort',()=>reject(Error('aborted')),{once:true});
      polls.push(command=>resolve(response({command})));
    });
    return response({ok:true});
  }) as typeof fetch;
});
afterEach(()=>{disconnectMcp();global.fetch=originalFetch;jest.restoreAllMocks();});

it('requires trusted HTTPS endpoints, separate tokens and no URL credentials',async()=>{
  expect(normalizeMcpEndpoint('https://mcp.test/')).toBe('https://mcp.test');
  for(const url of ['http://192.168.0.1','https://user:pass@mcp.test','https://mcp.test/path','https://mcp.test/?token=x','https://mcp.test/#fragment'])expect(()=>normalizeMcpEndpoint(url)).toThrow();
  await expect(connectMcp({...config,token:'bad'})).rejects.toThrow('Token');
  expect(global.fetch).not.toHaveBeenCalled();
});

it('executes exactly once, applies local permissions and disconnects on repeated delivery or background',async()=>{
  await connectMcp(config);
  expect(getMcpState().phase).toBe('connected');
  expect(bodies[0].headers.Authorization).toBe('Bearer '+token);
  await waitFor(()=>expect(polls).toHaveLength(1));
  const command={id:'command-1',name:'playlist_create',args:{title:'Test'}};
  polls.shift()!(command);
  await waitFor(()=>expect(getMcpState().commands).toBe(1));
  expect(execute).toHaveBeenCalledWith('playlist_create',{title:'Test'},{write:true,destructive:false});
  expect(bodies.find(b=>b.url.endsWith('/result')).body).toMatchObject({id:'command-1',ok:true,result:{saved:true}});
  await waitFor(()=>expect(polls).toHaveLength(1));
  polls.shift()!(command);
  await waitFor(()=>expect(getMcpState().phase).toBe('error'));
  expect(execute).toHaveBeenCalledTimes(1);
  await connectMcp({...config,write:false,destructive:true});
  background('background');
  expect(getMcpState().phase).toBe('disconnected');
});

it('does not reconnect or replay while a previously delivered mutation is still executing',async()=>{
  let finish!: (result:unknown)=>void;
  execute.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  await connectMcp(config);
  polls.shift()!({id:'once',name:'mix_create',args:{title:'Once'}});
  await waitFor(()=>expect(getMcpState().phase).toBe('executing'));
  disconnectMcp();
  await expect(connectMcp(config)).rejects.toThrow('anterior');
  finish({id:'mix'});
  await waitFor(()=>expect(execute).toHaveBeenCalledTimes(1));
  await new Promise(resolve=>setTimeout(resolve,10));
  expect(bodies.some(b=>b.url.endsWith('/result'))).toBe(false);
  await connectMcp(config);
  expect(getMcpState().phase).toBe('connected');
});
