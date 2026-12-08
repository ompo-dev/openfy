import { searchCatalog } from '../../api/search/catalog';
import { getLibraryTracks, upsertCatalogTracks, removeCatalogTracks, toDownloadTrackInput, type CatalogTrackInput } from '../../services/library/catalogLibrary';
import { getLocalPlaylists, getLocalPlaylist, createLocalPlaylist, updateLocalPlaylist, addTracksToLocalPlaylist, removeTracksFromLocalPlaylist, deleteLocalPlaylist } from '../../services/library/localPlaylistManager';
import { startLibraryImport, revalidateImport } from '../../services/library/libraryImports';
import { parseSpotifyLink } from '../../services/spotify/linkParser';
import { deleteDownloadedTrack } from '../../services/download/downloadManager';
import { getFollowedArtists, setArtistFollowed, type FollowArtistInput } from '../../services/library/followedArtists';
import { getMixProjects, getMixProject, createMixProject, addTracksToMix, saveMixProject, deleteMixProject } from '../../services/mix/mixRepository';
import { mixTimeline, mixDuration, moveMixGroup, placeMixClip, splitMixGroup, trimMixGroup, trimMixClipAtPosition, slipMixGroup, applyMixGroupEffects, insertMixGroupCopy, replaceMixClipSource, createMixId, type MixClip } from '../../services/mix/mixTimeline';
import { downloadMixSources } from '../../services/mix/mixAudio';
import { prepareMixPlayback } from '../../services/mix/mixPlayback';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { validateTool, tools } from './schema';
import { executeCommand } from '../application/commandBus';
import { groupLocalAlbums, groupLibraryArtists } from '../../services/library/localCollections';
import { getAppSettings, updateAppSettings } from '../../services/settings/appSettings';
import { exportPlaylistJson, importPlaylistJson } from '../../services/library/playlistJsonTransfer';
import { exportMixJson, importMixJson } from '../../services/mix/mixJsonTransfer';
import { loadMixRhythm, loadMixWaveform } from '../../services/mix/mixWaveform';
import { detectMixBeats, trackMixRhythm } from '../../services/mix/mixBeats';

type Args = Record<string, any>;
type Permissions = { write: boolean; destructive: boolean };
type Project = Awaited<ReturnType<typeof createMixProject>>;
const trackSummary = (t: CatalogTrackInput & { isDownloaded?: boolean }) => ({
  id: t.spotifyId, title: t.title, artist: t.artistName, album: t.albumName, durationMs: t.duration_ms, downloaded: !!t.isDownloaded,
});
const page = <T,>(items: T[], a: Args) => {
  const offset = a.offset ?? 0, limit = a.limit ?? 30;
  return { total: items.length, offset, items: items.slice(offset, offset + limit), nextOffset: offset + limit < items.length ? offset + limit : null };
};
const required = <T,>(value: T | null | undefined, message: string): T => {
  if (value === null || value === undefined) throw Error(message);
  return value;
};
const refresh = () => useLibraryStore.getState().refreshLibrary();
const player = () => usePlayerStore.getState();
const downloads = () => useDownloadStore.getState();
const mixInfo = (m: Awaited<ReturnType<typeof createMixProject>>) => ({ id: m.id, title: m.title, description: m.description, revision: m.revision, durationMs: mixDuration(m.clips), tracks: m.tracks.map(trackSummary), clips: mixTimeline(m.clips).map(({beatsMs,...clip})=>({...clip,beatCount:beatsMs?.length??0})) });
const settingsKeys=Object.keys((tools.find(t=>t.name==='settings_update')?.inputSchema.properties??{}) as object);
const safeSettings=async()=>{const settings=await getAppSettings();return Object.fromEntries(settingsKeys.map(k=>[k,settings[k as keyof typeof settings]]));};
const playlistInfo=(p:NonNullable<Awaited<ReturnType<typeof getLocalPlaylist>>>)=>({id:p.id,title:p.title,description:p.description,trackIds:p.trackIds,createdAt:p.createdAt,updatedAt:p.updatedAt});
const remember = <T,>(cache: Map<string,T>, id: string, value: T) => {
  cache.delete(id); cache.set(id, value);
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
};

/** A per-pairing capability registry. No arbitrary paths, native methods, or executable code. */
export function createOpenfyCommands() {
  const searchTracks = new Map<string, CatalogTrackInput>();
  const searchArtists = new Map<string, FollowArtistInput>();
  const history=new Map<string,{revision:number;undo:Project[];redo:Project[]}>();
  const weight=(p:Project)=>p.clips.reduce((n,c)=>n+24+(c.beatsMs?.length??0),0)+p.tracks.length*100;
  const pruneHistory=()=>{
    let total=0;
    for(const h of history.values())for(const p of [...h.undo,...h.redo])total+=weight(p);
    while(history.size>10||total>250000){
      const key=history.keys().next().value;if(!key)break;
      const h=history.get(key)!;
      const old=h.undo.shift()??h.redo.shift();
      if(old)total-=weight(old);
      if(!h.undo.length&&!h.redo.length)history.delete(key);
    }
  };
  const rememberEdit=(before:Project,after:Project)=>{
    if(after.revision!==before.revision+1){history.delete(before.id);return;}
    const existing=history.get(before.id);
    const h=existing?.revision===before.revision?existing:{revision:before.revision,undo:[],redo:[]};
    h.undo.push(before);if(h.undo.length>20)h.undo.shift();
    h.redo=[];h.revision=after.revision;
    history.delete(before.id);history.set(before.id,h);pruneHistory();
  };
  const info=(m:Project)=>{
    const h=history.get(m.id);
    if(h&&h.revision!==m.revision)history.delete(m.id);
    return {...mixInfo(m),undoAvailable:!!history.get(m.id)?.undo.length,redoAvailable:!!history.get(m.id)?.redo.length};
  };
  const saved = async (ids: string[]) => {
    const tracks = new Map((await getLibraryTracks()).map(t => [t.spotifyId,t]));
    return ids.map(id => required(tracks.get(id), 'Música não encontrada na biblioteca: ' + id));
  };
  const playlist = async (id: string) => required(await getLocalPlaylist(id), 'Playlist não encontrada.');
  const collections = async (kind: string) => {
    const tracks=await getLibraryTracks();
    return kind==='album'?groupLocalAlbums(tracks):groupLibraryArtists(tracks,await getFollowedArtists());
  };
  const mix = async (id: string, revision?: number) => {
    const m = required(await getMixProject(id), 'Mix não encontrado.');
    if (revision !== undefined && revision !== m.revision) throw Error('Revisão desatualizada; consulte mix_get.');
    return m;
  };
  const save=async(before:Project,clips:MixClip[],project=before,title=project.title,description=project.description)=>{
    const result=await saveMixProject(project,clips,title,description);
    rememberEdit(before,result);refresh();return result;
  };
  const restore=async(a:Args,direction:'undo'|'redo')=>{
    const current=await mix(a.id,a.revision),h=history.get(a.id);
    if(!h||h.revision!==current.revision){history.delete(a.id);throw Error('Histórico indisponível ou alterado fora desta sessão.');}
    const target=required(h[direction].at(-1),'Nada para '+direction+'.');
    const result=await saveMixProject({...current,tracks:target.tracks},target.clips,target.title,target.description);
    h[direction].pop();h[direction==='undo'?'redo':'undo'].push(current);h.revision=result.revision;
    pruneHistory();refresh();return info(result);
  };
  const requestDownloads=async(ids:string[])=>{
    const tracks=await saved(ids);
    downloads().enqueueDownloads(tracks.filter(t=>!t.isDownloaded).map(toDownloadTrackInput));
    return {requested:tracks.filter(t=>!t.isDownloaded).map(t=>t.spotifyId),alreadyDownloaded:tracks.filter(t=>t.isDownloaded).map(t=>t.spotifyId),status:'requested; check download_list for actual progress'};
  };
  const status = () => {
    const p = player();
    return { track: p.currentTrack ? trackSummary(p.currentTrack) : null, playing: p.playerState.isPlaying, buffering: p.playerState.isBuffering, loaded: p.playerState.isLoaded, positionMs: p.playerState.positionMs, durationMs: p.playerState.durationMs, queueIndex: p.queueIndex, queueLength: p.queue.length, shuffle: p.isShuffle, repeat: p.repeatMode };
  };
  const indexCheck = (a: Args) => {
    if (player().queue[a.index]?.spotifyId !== a.trackId) throw Error('Fila alterada; consulte queue_list.');
  };
  const handlers: Record<string, (a: Args) => unknown | Promise<unknown>> = {
    library_list: async a => page((await getLibraryTracks()).filter(t => !a.query || (t.title+' '+t.artistName+' '+t.albumName).toLocaleLowerCase().includes(a.query.toLocaleLowerCase())).map(trackSummary),a),
    catalog_search: async a => {
      const result = await searchCatalog(a.query, a.limit ?? 12);
      for (const t of result.tracks) remember(searchTracks,t.id,{ spotifyId:t.id,title:t.title,artistName:t.subtitle,albumName:t.albumName || 'Single',imageURL:t.imageURL || '',duration_ms:t.durationMs || 0,artists:t.artists,albumId:t.albumId,albumAssociations:t.albumAssociations,albumArtists:t.albumArtists,trackNumber:t.trackNumber,discNumber:t.discNumber,isrc:t.isrc,explicit:t.explicit,youtubeVideoId:t.youtubeVideoId,youtubeUrl:t.youtubeUrl,releaseDate:t.releaseDate,releaseType:t.releaseType });
      for (const a of result.artists) remember(searchArtists,a.id,{id:a.id,name:a.name,imageURL:a.imageURL || ''});
      return { tracks:result.tracks.map(t=>trackSummary(searchTracks.get(t.id)!)), artists:result.artists.map(a=>({id:a.id,name:a.name})),partial:!!result.partial };
    },
    library_add: async a => {
      const known = new Map((await getLibraryTracks()).map(t=>[t.spotifyId,t]));
      const inputs = a.trackIds.map((id:string)=>required(known.get(id) || searchTracks.get(id),'Pesquise a música primeiro: '+id));
      await upsertCatalogTracks(inputs); refresh(); return { saved: inputs.map(trackSummary) };
    },
    library_import: async a => {
      const url = new URL(a.url);
      if (url.protocol !== 'https:' || url.port || url.username || url.password || !['open.spotify.com','youtube.com','www.youtube.com','music.youtube.com','youtu.be'].includes(url.hostname)) throw Error('Use um link HTTPS Spotify ou YouTube suportado.');
      const parsed=required(parseSpotifyLink(url.href),'Link não suportado.');
      await revalidateImport(`${parsed.platform}:${parsed.type}:${parsed.id}`);
      const job = await startLibraryImport(url.href);
      if(job.status !== 'completed') throw Error(job.error || 'Importação não concluída.');
      refresh(); return { title:job.title, tracks:job.tracks.slice(0,100).map(trackSummary), trackCount:job.tracks.length, playlist:job.playlist, destination:job.destination,status:job.status };
    },
    library_remove: async a => {
      const tracks = await saved(a.trackIds), removed:string[]=[];
      for(const t of tracks) {
        await downloads().cancelDownload(t.spotifyId);
        if(t.isDownloaded && !await deleteDownloadedTrack(t.spotifyId)) throw Error('Falha ao remover download: '+t.spotifyId+'; já removidos: '+removed.join(','));
        await removeCatalogTracks([t.spotifyId]); removed.push(t.spotifyId); refresh();
      }
      return {removed};
    },
    playlist_list: async a => page((await getLocalPlaylists()).map(p=>({id:p.id,title:p.title,description:p.description,trackCount:p.trackIds.length})),a),
    playlist_get: async a => playlistInfo(await playlist(a.id)),
    playlist_create: async a => {
      const tracks = a.trackIds ? await saved(a.trackIds) : [];
      const result = await createLocalPlaylist(a.title,a.description ?? '',tracks.map(t=>t.spotifyId));
      refresh(); return playlistInfo(result);
    },
    playlist_update: async a => {
      await playlist(a.id);
      const update: {title?:string;description?:string;trackIds?:string[]} = {};
      if(a.title !== undefined) update.title=a.title;
      if(a.description !== undefined) update.description=a.description;
      if(a.trackIds !== undefined) {
        await saved(a.trackIds);
        // Reordering must not silently delete tracks without destructive permission.
        const previous=await playlist(a.id);
        if(previous.trackIds.some(id=>!a.trackIds.includes(id))) throw Error('Use playlist_remove para excluir músicas antes de reordenar.');
        update.trackIds=a.trackIds;
      }
      const result=required(await updateLocalPlaylist(a.id,update,{preserveTracks:true}),'Playlist não encontrada.'); refresh(); return playlistInfo(result);
    },
    playlist_add: async a => { await saved(a.trackIds); const result=required(await addTracksToLocalPlaylist(a.id,a.trackIds),'Playlist não encontrada.'); refresh(); return playlistInfo(result); },
    playlist_remove: async a => { await playlist(a.id); const result=required(await removeTracksFromLocalPlaylist(a.id,a.trackIds),'Playlist não encontrada.'); refresh(); return playlistInfo(result); },
    playlist_delete: async a => { await playlist(a.id); await deleteLocalPlaylist(a.id); refresh(); return {deleted:a.id}; },
    download_list: a => page(downloads().downloads.map(t=>({...trackSummary(t),status:t.status,progress:t.progress})),a),
    download_start: a => requestDownloads(a.trackIds),
    download_cancel: async a => { await downloads().cancelDownload(a.id); return {id:a.id,status:'cancel requested'}; },
    download_retry: async a => { const job=downloads().downloads.find(t=>t.spotifyId===a.id); if(job?.status!=='error') throw Error('Download não está em erro.'); await downloads().retryDownload(a.id); return {id:a.id,status:downloads().downloads.find(t=>t.spotifyId===a.id)?.status}; },
    download_remove: async a => { await downloads().cancelDownload(a.id); const removed=await deleteDownloadedTrack(a.id); if(!removed) throw Error('Download inexistente ou falha na remoção.'); refresh(); return {removed:a.id}; },
    player_status: status,
    player_play: async a => { const tracks=await saved(a.trackIds); if((a.startIndex??0)>=tracks.length) throw Error('Índice inválido.'); await player().playWithQueue(tracks,a.startIndex??0); return status(); },
    player_playlist: async a => { const p=await playlist(a.id); const tracks=await saved(p.trackIds); if(!tracks.length || (a.startIndex??0)>=tracks.length) throw Error('Playlist vazia ou índice inválido.'); await player().playWithQueue(tracks,a.startIndex??0,'playlist:'+p.id,{shuffle:a.shuffle}); return status(); },
    player_control: async a => {
      const p=player();
      if(a.action==='next') await p.playNext();
      else if(a.action==='previous') await p.playPrevious();
      else if(a.action==='stop') await p.closePlayer();
      else { if(!p.currentTrack) throw Error('Nenhuma música ativa.'); if(p.playerState.isPlaying !== (a.action==='play')) await p.togglePlayPause('mcp'); }
      return status();
    },
    player_seek: async a => { const p=player(); if(!p.currentTrack || a.positionMs>p.playerState.durationMs) throw Error('Posição fora da música.'); await p.seekToPosition(a.positionMs); return status(); },
    player_modes: a => { if(a.shuffle!==undefined && a.shuffle!==player().isShuffle) player().toggleShuffle(); if(a.repeat!==undefined) player().setRepeatMode(a.repeat); return status(); },
    queue_list: a => page(player().queue.map((t,index)=>({...trackSummary(t),index})),a),
    queue_add: async a => { player().addToQueue(await saved(a.trackIds)); return status(); },
    queue_remove: a => { indexCheck(a); player().removeFromQueue(a.index); return status(); },
    queue_clear: () => { player().clearQueue(); return status(); },
    queue_play: async a => { indexCheck(a); await player().playQueueIndex(a.index); return status(); },
    mix_list: async a => page((await getMixProjects()).map(m=>({id:m.id,title:m.title,revision:m.revision,clipCount:m.clips.length,durationMs:mixDuration(m.clips)})),a),
    mix_get: async a => info(await mix(a.id)),
    mix_create: async a => { const m=await createMixProject(a.title,a.description ?? ''); refresh(); return info(m); },
    mix_add: async a => { const before=await mix(a.id);const m=await addTracksToMix(a.id,await saved(a.trackIds));rememberEdit(before,m); refresh(); return info(m); },
    mix_edit: async a => {
      const before=await mix(a.id,a.revision);
      let m=before;
      const ids=new Set<string>(a.clipIds), group=mixTimeline(m.clips).filter(c=>ids.has(c.id));
      if(group.length!==ids.size) throw Error('Clipes não encontrados.');
      const anchor=required(group.find(c=>c.id===(a.anchorId ?? group[0].id)), 'Referência fora da seleção.');
      const duration=(id:string)=>m.tracks.find(t=>t.spotifyId===id)?.duration_ms ?? NaN;
      const n=(key:string):number=>required(a[key],'Informe '+key);
      let next:MixClip[]=m.clips;
      switch(a.operation){
        case 'move': next=ids.size===1?placeMixClip(m.clips,anchor.id,n('lane'),n('positionMs')):moveMixGroup(m.clips,ids,anchor.id,n('lane'),n('positionMs')); break;
        case 'split': next=splitMixGroup(m.clips,ids,n('positionMs')); break;
        case 'trim': next=ids.size===1?trimMixClipAtPosition(m.clips,anchor.id,n('sourceStartMs'),n('sourceEndMs')):trimMixGroup(m.clips,ids,anchor.id,[n('sourceStartMs'),n('sourceEndMs')],duration); break;
        case 'slip': next=slipMixGroup(m.clips,ids,anchor.id,n('sourceStartMs'),duration); break;
        case 'effects': { const changes=Object.fromEntries(['volume','fadeInMs','fadeOutMs','duckAmount'].filter(k=>a[k]!==undefined).map(k=>[k,a[k]])); if(!Object.keys(changes).length)throw Error('Informe os efeitos.'); next=applyMixGroupEffects(m.clips,ids,changes); break; }
        case 'beats': { const beats=required<number[]>(a.beatsMs,'Informe beatsMs').slice().sort((x,y)=>x-y); next=m.clips.map(c=>ids.has(c.id)?{...c,beatsMs:beats.filter(b=>b>=c.sourceStartMs && b<c.sourceEndMs)}:c); break; }
        case 'duplicate': next=insertMixGroupCopy(m.clips,group,group.map(()=>createMixId()),n('positionMs')); break;
        case 'replace': { const [track]=await saved([required(a.trackId,'Informe trackId')]); for(const c of group){const replacement=replaceMixClipSource(next,c.id,track);if(replacement===next&&c.trackId!==track.spotifyId)throw Error('Fonte incompatível com a seleção.');next=replacement;} m={...m,tracks:[...new Map([...m.tracks,track].map(t=>[t.spotifyId,t])).values()]}; break; }
      }
      if(next===m.clips) return {...info(m),changed:false};
      const result=await save(before,next,m); return {...info(result),changed:true};
    },
    mix_remove_clips: async a => { const m=await mix(a.id,a.revision); const ids=new Set(a.clipIds); if(m.clips.filter(c=>ids.has(c.id)).length!==ids.size)throw Error('Clipes não encontrados.'); return info(await save(m,m.clips.filter(c=>!ids.has(c.id)))); },
    mix_rename: async a => { const m=await mix(a.id,a.revision); return info(await save(m,m.clips,m,a.title,a.description??m.description)); },
    mix_delete: async a => { await mix(a.id); await deleteMixProject(a.id);history.delete(a.id);refresh(); return {deleted:a.id}; },
    mix_download: async a => { await downloadMixSources(await mix(a.id)); return {id:a.id,status:'source download request finished; check download_list'}; },
    mix_play: async a => {
      const m=await mix(a.id); const request=player().activeRequestId;
      const prepared=await prepareMixPlayback(m);
      await mix(m.id,m.revision);
      if(player().activeRequestId!==request) throw Error('A reprodução mudou durante a preparação.');
      await player().playWithQueue(prepared.tracks,0,prepared.sourceId);
      return status();
    },
    artist_list: () => getFollowedArtists(),
    artist_follow: async a => { const artist=required(searchArtists.get(a.id)||(await getFollowedArtists()).find(t=>t.id===a.id),'Pesquise o artista primeiro.'); await setArtistFollowed(artist,a.following); return {id:a.id,following:a.following}; },
    collection_list: async a => page((await collections(a.kind)).map(c=>({id:c.id,title:c.title,subtitle:c.subtitle,trackCount:c.tracks.length})),a),
    collection_get: async a => { const c=required((await collections(a.kind)).find(c=>c.id===a.id),'Coleção não encontrada.'); return {id:c.id,title:c.title,tracks:page(c.tracks.map(trackSummary),a)}; },
    collection_play: async a => { const c=required((await collections(a.kind)).find(c=>c.id===a.id),'Coleção não encontrada.'); if(!c.tracks.length||(a.startIndex??0)>=c.tracks.length)throw Error('Coleção vazia ou índice inválido.'); await player().playWithQueue(c.tracks,a.startIndex??0,a.kind+':'+c.id,{shuffle:a.shuffle});return status(); },
    settings_get: safeSettings,
    settings_update: async a => { await updateAppSettings(a); return safeSettings(); },
    playlist_export: async a => { const p=await playlist(a.id);return {json:await exportPlaylistJson({...p,imageURLs:p.coverImageURLs,tracks:await saved(p.trackIds)})}; },
    mix_export: async a => ({json:await exportMixJson(await mix(a.id))}),
    mix_clip_beats: async a => { const m=await mix(a.id);const c=required(m.clips.find(c=>c.id===a.clipId),'Clipe não encontrado.');return {id:c.id,beatsMs:c.beatsMs??[]}; },
    mix_detect_beats: async a => {
      const m=await mix(a.id,a.revision),ids=new Set(a.clipIds);
      const selected=m.clips.filter(c=>ids.has(c.id));
      if(selected.length!==ids.size)throw Error('Clipes não encontrados.');
      const library=new Map((await getLibraryTracks()).map(t=>[t.spotifyId,t]));
      const beats=new Map<string,number[]>();
      for(const c of selected){
        if(a.density==='off'){beats.set(c.id,[]);continue;}
        const track=required(m.tracks.find(t=>t.spotifyId===c.trackId),'Fonte não encontrada.');
        const uri=library.get(c.trackId)?.localAudioPath;
        const rhythm=await loadMixRhythm(uri,c.trackId);
        if(rhythm)beats.set(c.id,trackMixRhythm(rhythm,c.sourceStartMs,c.sourceEndMs,a.density));
        else{const peaks=await loadMixWaveform(uri,c.trackId,true);if(!peaks.length)throw Error('Baixe a fonte e use um player nativo compatível.');beats.set(c.id,detectMixBeats(peaks,track.duration_ms,c.sourceStartMs,c.sourceEndMs,a.density));}
      }
      const result=await save(m,m.clips.map(c=>beats.has(c.id)?{...c,beatsMs:beats.get(c.id)}:c));return info(result);
    },
    playlist_import_json: async a => {const result=await importPlaylistJson(a.json);refresh();return {playlist:playlistInfo(result.playlist),trackCount:result.trackCount};},
    mix_import_json: async a => {const result=await importMixJson(a.json);refresh();return {mix:info(result.mix),trackCount:result.trackCount};},
    mix_undo: a => restore(a,'undo'),
    mix_redo: a => restore(a,'redo'),
    download_playlist: async a => requestDownloads((await playlist(a.id)).trackIds),
    player_view: a => {if(a.visible&&!player().currentTrack)throw Error('Nenhuma música ativa.');player().setIsFullPlayerVisible(a.visible);return {visible:player().isFullPlayerVisible};},
    player_lyrics_status: () => {const p=player();return {trackId:p.currentTrack?.spotifyId??null,available:!!p.lyricsData,loading:p.isLoadingLyrics,synced:!!p.lyricsData?.isSynced,provider:p.lyricsProvider,attempts:p.lyricsProviderAttempts};},
    player_lyrics_provider: async a => {if(!player().currentTrack)throw Error('Nenhuma música ativa.');await player().selectLyricsProvider(a.provider);return {provider:player().lyricsProvider,available:!!player().lyricsData};},
    player_lyrics_refresh: async () => {if(!player().currentTrack)throw Error('Nenhuma música ativa.');await player().refreshLyrics(true);return {available:!!player().lyricsData,loading:player().isLoadingLyrics};},
  };
  return async (name:string,args:unknown,permissions:Permissions) => {
    const tool=validateTool(name,args);
    if(tool.scope!=='read'&&!permissions.write)throw Error('Sessão somente leitura.');
    if(tool.scope==='delete'&&!permissions.destructive)throw Error('Exclusões não autorizadas no Openfy.');
    return executeCommand({name:'mcp.'+name,successTtlMs:0,execute:()=>handlers[name](args as Args)});
  };
}
