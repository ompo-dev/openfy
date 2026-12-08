import { getLibraryTracks, type LibraryTrack } from '../library/catalogLibrary';
import { getExistingLocalAudioPath } from '../download/localAudioPaths';
import { downloadMixSources, renderMixAudio } from './mixAudio';
import { hasMixEffects } from './mixEffects';
import { mergeMixTrack } from './mixTrackMetadata';
import type { MixProject } from './mixTimeline';
import type { PlayerTrack } from '../../stores/usePlayerStore';

/** Shared preparation for the Mix detail screen and the MCP player. */
export async function prepareMixPlayback(project: MixProject, library?: LibraryTrack[]): Promise<{tracks:PlayerTrack[];sourceId:string}> {
  if(!project.clips.length)throw Error('Adicione músicas ao mix.');
  const byId=new Map((library??await getLibraryTracks()).map(t=>[t.spotifyId,t]));
  const metadata=new Map(project.tracks.map(t=>[t.spotifyId,t]));
  const sourceId=`playlist:${project.id}:revision:${project.revision}`;
  const plain=project.clips.every(c=>!hasMixEffects(c)&&!(c.lane??0)&&!(c.gapBeforeMs??0)&&c.volume===1&&
    c.sourceStartMs===0&&c.sourceEndMs===metadata.get(c.trackId)?.duration_ms&&byId.get(c.trackId)?.localAudioPath);
  if(plain){
    const queue=project.clips.map(c=>({...mergeMixTrack(metadata.get(c.trackId)!,byId.get(c.trackId)),localOnly:true}));
    const paths=await Promise.all(queue.map(t=>getExistingLocalAudioPath(t.localAudioPath,0)));
    if(paths.every(Boolean))return {tracks:queue.map((t,i)=>({...t,localAudioPath:paths[i]!})),sourceId};
  }
  if(!project.clips.every(c=>byId.get(c.trackId)?.localAudioPath))await downloadMixSources(project);
  const output=await renderMixAudio(project);
  const cover=metadata.get(project.clips[0].trackId);
  return {sourceId,tracks:[{spotifyId:`${project.id}_render_${project.revision}`,title:project.title,
    artistName:[...new Set(project.tracks.map(t=>t.artistName))].join(' · '),albumName:'Mix',
    imageURL:(cover&&(byId.get(cover.spotifyId)?.localImagePath||byId.get(cover.spotifyId)?.imageURL||cover.imageURL))||'',
    explicit:project.tracks.some(t=>(byId.get(t.spotifyId)?.explicit??t.explicit)===true),
    localAudioPath:output.uri,localOnly:true,duration_ms:output.durationMs}]};
}
