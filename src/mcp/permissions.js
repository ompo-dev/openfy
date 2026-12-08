const {tools}=require('./schema');
const sections=[
  ['catalog','Pesquisa','catalog_search'],
  ['library','Biblioteca','library_'],
  ['playlists','Playlists','playlist_'],
  ['mixes','Mixes','mix_'],
  ['downloads','Downloads','download_'],
  ['playback','Reprodução e fila','player_','queue_'],
  ['collections','Artistas e álbuns','artist_','collection_'],
  ['lyrics','Letras','player_lyrics_'],
  ['settings','Preferências','settings_'],
].map(([id,label,...prefixes])=>({id,label,prefixes}));
const byName=new Map(tools.map(t=>[t.name,t]));
function sectionOf(name){
  if(name.startsWith('player_lyrics_'))return 'lyrics';
  return sections.find(s=>s.prefixes.some(p=>name.startsWith(p)))?.id;
}
function normalizePolicy(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!sections.some(s=>s.id===k)))throw Error('Invalid permission policy');
  const result={};
  for(const {id} of sections){
    const mode=value[id]??'off';
    if(!['off','read','write','full'].includes(mode))throw Error('Invalid permission mode');
    result[id]=mode;
  }
  return result;
}
function allowed(name,policy){
  const t=byName.get(name), mode=policy[sectionOf(name)];
  return !!t && mode!=='off' && (t.scope==='read'?['read','write','full'].includes(mode):t.scope==='write'?['write','full'].includes(mode):mode==='full');
}
function defaultPolicy(){return Object.fromEntries(sections.map(s=>[s.id,s.id==='settings'?'off':'read']));}
module.exports={sections,sectionOf,normalizePolicy,allowed,defaultPolicy};
