import AsyncStorage from '@react-native-async-storage/async-storage';
import { createOpenfyCommands } from '../commands';
import { tools } from '../schema';
import { getLibraryTracks, upsertCatalogTracks } from '../../../services/library/catalogLibrary';
import { getLocalPlaylist, addTracksToLocalPlaylist } from '../../../services/library/localPlaylistManager';
import { getMixProject, addTracksToMix } from '../../../services/mix/mixRepository';
import { getAppSettings } from '../../../services/settings/appSettings';
import { useLibraryStore } from '../../../stores/useLibraryStore';
import { searchCatalog } from '../../../api/search/catalog';
import { startLibraryImport } from '../../../services/library/libraryImports';
import { getDownloadedTracks, deleteDownloadedTrack } from '../../../services/download/downloadManager';
import { usePlayerStore } from '../../../stores/usePlayerStore';
import { useDownloadStore } from '../../../stores/useDownloadStore';
import { downloadMixSources, renderMixAudio } from '../../../services/mix/mixAudio';
import { loadMixRhythm, loadMixWaveform } from '../../../services/mix/mixWaveform';

jest.mock('../../../api/search/catalog',()=>({searchCatalog:jest.fn()}));
jest.mock('../../../services/library/libraryImports',()=>({startLibraryImport:jest.fn(),revalidateImport:jest.fn().mockResolvedValue(undefined)}));
jest.mock('../../../services/download/downloadManager',()=>({getDownloadedTracks:jest.fn(),deleteDownloadedTrack:jest.fn()}));
jest.mock('../../../stores/usePlayerStore',()=>({usePlayerStore:{getState:jest.fn()}}));
jest.mock('../../../stores/useDownloadStore',()=>({useDownloadStore:{getState:jest.fn()}}));
jest.mock('../../../services/mix/mixAudio',()=>({downloadMixSources:jest.fn(),renderMixAudio:jest.fn()}));
jest.mock('../../../services/mix/mixWaveform',()=>({loadMixRhythm:jest.fn(),loadMixWaveform:jest.fn()}));

const write={write:true,destructive:false}, full={write:true,destructive:true}, read={write:false,destructive:false};
const track=(id:string)=>({spotifyId:id,title:'Song '+id,artistName:'Artist',albumName:'Album',albumId:'album-1',imageURL:'',duration_ms:60000});
let commands:ReturnType<typeof createOpenfyCommands>;
let p:any,d:any,downloaded:any[];
beforeEach(async()=>{
  await AsyncStorage.clear();
  jest.clearAllMocks();
  useLibraryStore.getState().refreshLibrary();
  commands=createOpenfyCommands();
  downloaded=[];
  jest.mocked(getDownloadedTracks).mockImplementation(async()=>downloaded);
  jest.mocked(deleteDownloadedTrack).mockImplementation(async id=>{const present=downloaded.some(t=>t.spotifyId===id);downloaded=downloaded.filter(t=>t.spotifyId!==id);return present;});
  p={currentTrack:null,playerState:{isPlaying:false,isLoaded:false,isBuffering:false,positionMs:0,durationMs:0},queue:[],queueIndex:0,isShuffle:false,repeatMode:'off',activeRequestId:0,
    playWithQueue:jest.fn(async(tracks,index=0)=>{p.queue=tracks;p.queueIndex=index;p.currentTrack=tracks[index];p.playerState={...p.playerState,isPlaying:true,isLoaded:true,positionMs:0,durationMs:p.currentTrack.duration_ms};p.activeRequestId++;}),
    togglePlayPause:jest.fn(async()=>{p.playerState.isPlaying=!p.playerState.isPlaying;}),
    playNext:jest.fn(async()=>{p.queueIndex=Math.min(p.queue.length-1,p.queueIndex+1);p.currentTrack=p.queue[p.queueIndex];}),
    playPrevious:jest.fn(async()=>{p.queueIndex=Math.max(0,p.queueIndex-1);p.currentTrack=p.queue[p.queueIndex];}),
    closePlayer:jest.fn(async()=>{p.currentTrack=null;p.playerState.isPlaying=false;}),
    seekToPosition:jest.fn(async(ms)=>{p.playerState.positionMs=ms;}),
    toggleShuffle:jest.fn(()=>{p.isShuffle=!p.isShuffle;}),
    setRepeatMode:jest.fn(mode=>{p.repeatMode=mode;}),
    addToQueue:jest.fn(tracks=>{p.queue=[...p.queue,...tracks];}),
    removeFromQueue:jest.fn(index=>{p.queue=p.queue.filter((_:any,i:number)=>i!==index);}),
    clearQueue:jest.fn(()=>{p.queue=[];}),
    playQueueIndex:jest.fn(async index=>{p.queueIndex=index;p.currentTrack=p.queue[index];}),
    isFullPlayerVisible:false,setIsFullPlayerVisible:jest.fn(v=>{p.isFullPlayerVisible=v;}),
    lyricsProvider:'auto',lyricsData:null,isLoadingLyrics:false,lyricsProviderAttempts:{},
    selectLyricsProvider:jest.fn(async provider=>{p.lyricsProvider=provider;}),
    refreshLyrics:jest.fn(async()=>{}),
  };
  d={downloads:[],enqueueDownloads:jest.fn(tracks=>{d.downloads.push(...tracks.map((t:any)=>({...t,status:'queued',progress:0})));}),
    cancelDownload:jest.fn(async id=>{d.downloads=d.downloads.filter((t:any)=>t.spotifyId!==id);}),
    retryDownload:jest.fn(async id=>{d.downloads=d.downloads.map((t:any)=>t.spotifyId===id?{...t,status:'queued'}:t);})};
  jest.mocked(usePlayerStore.getState).mockReturnValue(p);
  jest.mocked(useDownloadStore.getState).mockReturnValue(d);
  jest.mocked(searchCatalog).mockResolvedValue({tracks:[{id:'a',title:'Song a',subtitle:'Artist',albumName:'Album',albumId:'album-1',durationMs:60000}],artists:[{id:'artist-1',name:'Artist',imageURL:''}]});
  jest.mocked(startLibraryImport).mockResolvedValue({key:'test',title:'Imported',status:'completed',tracks:[],playlist:null,error:''});
  jest.mocked(renderMixAudio).mockResolvedValue({uri:'file:///fixture/private.m4a',durationMs:1000});
  jest.mocked(loadMixRhythm).mockResolvedValue(null);
  jest.mocked(loadMixWaveform).mockResolvedValue([0,.2,.9,.2,.8,0]);
});

it('runs every advertised tool through real library, playlist, mix and settings repositories with isolated media boundaries',async()=>{
  const exercised=new Set<string>();
  const call=async(name:string,args:unknown={},permissions=full):Promise<any>=>{
    const result=await commands(name,args,permissions);exercised.add(name);return result;
  };
  expect((await call('library_list')).total).toBe(0);
  expect((await call('catalog_search',{query:'song'})).tracks[0].id).toBe('a');
  await call('library_add',{trackIds:['a']});
  await upsertCatalogTracks([track('b'),track('c')]);
  expect((await call('library_list',{limit:1})).nextOffset).toBe(1);
  expect((await getLibraryTracks()).map(t=>t.spotifyId).sort()).toEqual(['a','b','c']);
  expect((await call('library_import',{url:'https://open.spotify.com/track/abcdefghijklmnopqrstuv'})).status).toBe('completed');
  const playlist=await call('playlist_create',{title:'Test',trackIds:['a','b']});
  expect((await call('playlist_list')).items[0].id).toBe(playlist.id);
  expect((await call('playlist_get',{id:playlist.id})).trackIds).toEqual(['a','b']);
  await call('playlist_update',{id:playlist.id,title:'Updated',trackIds:['b','a']});
  await call('playlist_add',{id:playlist.id,trackIds:['c','a']});
  expect((await getLocalPlaylist(playlist.id))?.trackIds).toEqual(['b','a','c']);
  await call('playlist_remove',{id:playlist.id,trackIds:['c'],confirm:true});
  const playlistJson=(await call('playlist_export',{id:playlist.id})).json;
  expect(JSON.parse(playlistJson).playlist.title).toBe('Updated');
  const importedPlaylist=await call('playlist_import_json',{json:playlistJson});
  expect(importedPlaylist.trackCount).toBe(2);
  await call('download_start',{trackIds:['a','b']});
  expect((await call('download_list')).total).toBe(2);
  d.downloads[0].status='error';await call('download_retry',{id:'a'});expect(d.downloads[0].status).toBe('queued');
  await call('download_cancel',{id:'b'});expect(d.downloads).toHaveLength(1);
  await call('download_playlist',{id:playlist.id});
  downloaded=[{...track('b'),localAudioPath:'file:///fixture/b.mp3'}];useLibraryStore.getState().refreshLibrary();
  await call('download_remove',{id:'b',confirm:true});expect(downloaded).toHaveLength(0);
  expect((await call('player_play',{trackIds:['a','b']})).playing).toBe(true);
  expect((await call('player_status')).track.id).toBe('a');
  await call('player_playlist',{id:playlist.id});
  expect((await call('player_view',{visible:true})).visible).toBe(true);
  expect((await call('player_view',{visible:false})).visible).toBe(false);
  expect((await call('player_lyrics_status')).trackId).toBe('b');
  expect((await call('player_lyrics_provider',{provider:'lrclib'})).provider).toBe('lrclib');
  await call('player_lyrics_refresh');expect(p.refreshLyrics).toHaveBeenCalledWith(true);
  expect((await call('queue_list')).items.map((t:any)=>t.id)).toEqual(['b','a']);
  await call('queue_add',{trackIds:['c']});
  await call('queue_play',{index:2,trackId:'c'});
  await call('player_control',{action:'pause'});
  expect(p.playerState.isPlaying).toBe(false);
  await call('player_control',{action:'pause'});expect(p.togglePlayPause).toHaveBeenCalledTimes(1);
  await call('player_control',{action:'play'});await call('player_control',{action:'next'});await call('player_control',{action:'previous'});
  await call('player_seek',{positionMs:1500});expect(p.playerState.positionMs).toBe(1500);
  await call('player_modes',{shuffle:true,repeat:'all'});expect(p.repeatMode).toBe('all');
  await call('queue_remove',{index:2,trackId:'c',confirm:true});await call('queue_clear',{confirm:true});
  await call('player_control',{action:'stop'});
  let mix=await call('mix_create',{title:'Mix'});
  mix=await call('mix_add',{id:mix.id,trackIds:['a','b']});
  expect((await call('mix_list')).total).toBe(1);
  mix=await call('mix_get',{id:mix.id});
  const first=mix.clips[0].id,second=mix.clips[1].id;
  const edit=async(operation:string,args:object,clipIds=[first])=>{
    mix=await call('mix_edit',{id:mix.id,revision:mix.revision,clipIds,operation,...args});
  };
  await edit('trim',{sourceStartMs:1000,sourceEndMs:31000});
  await edit('slip',{sourceStartMs:2000});
  await edit('move',{lane:1,positionMs:0});
  await edit('effects',{volume:.5,fadeInMs:1000,fadeOutMs:500},[first,second]);
  await edit('beats',{beatsMs:[3000,6000]});
  expect((await call('mix_clip_beats',{id:mix.id,clipId:first})).beatsMs).toEqual([3000,6000]);
  await edit('split',{positionMs:10000});
  await edit('duplicate',{positionMs:200000});
  await edit('replace',{trackId:'c'});
  mix=await call('mix_undo',{id:mix.id,revision:mix.revision});
  expect(mix.clips.find((c:any)=>c.id===first).trackId).toBe('a');
  mix=await call('mix_redo',{id:mix.id,revision:mix.revision});
  expect(mix.clips.find((c:any)=>c.id===first).trackId).toBe('c');
  mix=await call('mix_detect_beats',{id:mix.id,revision:mix.revision,clipIds:[first],density:'off'});
  expect((await call('mix_clip_beats',{id:mix.id,clipId:first})).beatsMs).toEqual([]);
  mix=await call('mix_detect_beats',{id:mix.id,revision:mix.revision,clipIds:[first],density:'more'});
  expect(loadMixWaveform).toHaveBeenCalled();
  mix=await call('mix_remove_clips',{id:mix.id,revision:mix.revision,clipIds:[second],confirm:true});
  mix=await call('mix_rename',{id:mix.id,revision:mix.revision,title:'Renamed'});
  expect((await getMixProject(mix.id))?.title).toBe('Renamed');
  await call('mix_download',{id:mix.id});expect(downloadMixSources).toHaveBeenCalled();
  const mixJson=(await call('mix_export',{id:mix.id})).json;
  expect(JSON.parse(mixJson).format).toBe('openfy.mix');
  const importedMix=await call('mix_import_json',{json:mixJson});
  expect(importedMix.mix.clips.length).toBe(mix.clips.length);
  expect((await call('mix_play',{id:mix.id})).track.title).toBe('Renamed');
  expect(JSON.stringify(await call('player_status'))).not.toContain('file:///');
  await call('mix_delete',{id:mix.id,confirm:true});expect(await getMixProject(mix.id)).toBeNull();
  await call('artist_follow',{id:'artist-1',following:true});
  expect((await call('artist_list'))[0].id).toBe('artist-1');
  await call('artist_follow',{id:'artist-1',following:false});
  const albums=await call('collection_list',{kind:'album'});
  const album=albums.items[0];
  expect((await call('collection_get',{kind:'album',id:album.id})).tracks.total).toBeGreaterThan(0);
  await call('collection_play',{kind:'album',id:album.id});
  await call('collection_list',{kind:'artist'});
  expect(await call('settings_get')).not.toHaveProperty('automaticUpdates');
  await call('settings_update',{playbackSpeed:1.25,reduceAnimations:true});
  expect((await getAppSettings()).playbackSpeed).toBe(1.25);
  await call('playlist_delete',{id:playlist.id,confirm:true});expect(await getLocalPlaylist(playlist.id)).toBeNull();
  await call('library_remove',{trackIds:['c'],confirm:true});
  expect((await call('library_list')).total).toBe(2);
  expect([...exercised].sort()).toEqual(tools.map(t=>t.name).sort());
},30000);

it('rejects read-only writes, unconfirmed deletes, untrusted links, stale mixes and stale queue indices without mutation',async()=>{
  await upsertCatalogTracks([track('a'),track('b')]);
  await expect(commands('playlist_create',{title:'No'},read)).rejects.toThrow('somente leitura');
  await expect(commands('library_remove',{trackIds:['a'],confirm:true},write)).rejects.toThrow('não autorizadas');
  await expect(commands('library_remove',{trackIds:['a'],confirm:false},full)).rejects.toThrow('confirmation');
  await expect(commands('library_import',{url:'https://127.0.0.1/'},full)).rejects.toThrow('link HTTPS');
  expect(startLibraryImport).not.toHaveBeenCalled();
  const playlist:any=await commands('playlist_create',{title:'Keep',trackIds:['a']},write);
  await expect(commands('playlist_update',{id:playlist.id,trackIds:[]},write)).rejects.toThrow('playlist_remove');
  await addTracksToLocalPlaylist(playlist.id,['b']);
  await expect(commands('playlist_update',{id:playlist.id,trackIds:['a']},write)).rejects.toThrow();
  expect((await getLocalPlaylist(playlist.id))?.trackIds).toEqual(['a','b']);
  const mix:any=await commands('mix_create',{title:'Keep'},write);
  await addTracksToMix(mix.id,[track('a')]);
  const latest=(await getMixProject(mix.id))!;
  await expect(commands('mix_edit',{id:mix.id,revision:mix.revision,clipIds:[latest.clips[0].id],operation:'effects',volume:0},write)).rejects.toThrow('Revisão');
  expect((await getMixProject(mix.id))?.clips[0].volume).toBe(1);
  await expect(commands('mix_undo',{id:mix.id,revision:latest.revision},write)).rejects.toThrow('Histórico');
  await commands('player_play',{trackIds:['a']},write);
  await expect(commands('queue_remove',{index:0,trackId:'b',confirm:true},full)).rejects.toThrow('Fila alterada');
  expect(p.queue).toHaveLength(1);
  await expect(commands('settings_update',{captureLogs:false},write)).rejects.toThrow('unknown');
  await expect(commands('library_add',{trackIds:['fake']},write)).rejects.toThrow('Pesquise');
  expect((await getLibraryTracks()).map(t=>t.spotifyId)).toEqual(['a','b']);
});
