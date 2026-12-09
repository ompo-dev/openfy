import * as React from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Application from 'expo-application';
import * as Updates from 'expo-updates';
import { enableEmbedded, disableEmbedded, getEmbeddedState, subscribeEmbedded, saveEmbeddedIntegration, revokeEmbeddedIntegration, decideEmbeddedApproval, verifiedIntegrationLink, reconnectEmbedded, diagnoseEmbedded, type Integration } from '../../src/mcp/embeddedDevice';
import { defaultPolicy, sections, type Mode, type Policy } from '../../src/mcp/permissions';

const modes: {id:Mode;label:string}[]=[{id:'off',label:'Não'},{id:'read',label:'Ler'},{id:'write',label:'Editar'},{id:'full',label:'Total'}];
export function McpSettings(){
  const state=React.useSyncExternalStore(subscribeEmbedded,getEmbeddedState,getEmbeddedState);
  const [draft,setDraft]=React.useState<{id?:string;name:string;policy:Policy}|null>(null);
  const [busy,setBusy]=React.useState(false);
  const [notice,setNotice]=React.useState('');
  const [confirm,setConfirm]=React.useState<string|null>(null);
  const [diagnostic,setDiagnostic]=React.useState('');
  const perform=async(action:()=>Promise<unknown>)=>{
    setBusy(true);setNotice('');
    try{await action();}catch(e){setNotice(e instanceof Error?e.message:'Não foi possível concluir.');}finally{setBusy(false);}
  };
  const edit=(i?:Integration)=>setDraft(i?{id:i.id,name:i.name,policy:{...i.policy}}:{name:'',policy:defaultPolicy()});
  const toggle=(value:boolean)=>{
    if(!value){setDraft(null);setConfirm(null);}
    void perform(value?enableEmbedded:disableEmbedded);
  };
  return <View style={styles.container}>
    <View style={styles.row}>
      <View style={styles.flex}><Text style={styles.title}>Integração MCP</Text><Text style={styles.description}>Servidor no aparelho · túnel público Tunnelmole.</Text></View>
      <Switch testID="mcp-enabled-switch" accessibilityLabel="Habilitar MCP" value={state.enabled} disabled={busy||!state.restored} onValueChange={toggle}/>
    </View>
    <Text testID="mcp-connection-status" accessibilityLiveRegion="polite" style={styles.description}>{state.restored?state.message:'Restaurando configuração MCP…'}</Text>
    <Text testID="mcp-opt-in-status" style={styles.description}>{state.restored?(state.enabled?'MCP habilitado':'MCP desabilitado'):'Carregando preferências'}</Text>
    <Text style={styles.description}>MCP revisão iOS 3 · app {Application.nativeApplicationVersion??'web'} · build {Application.nativeBuildVersion??'web'}</Text>
    {state.enabled&&state.nativePhase==='error'&&<Text style={styles.description}>Listener TCP local indisponível. O servidor MCP ainda pode responder pelo túnel.</Text>}
    {!!notice&&<Text accessibilityLiveRegion="polite" style={styles.description}>{notice}</Text>}
    <Pressable testID="mcp-run-diagnostic" accessibilityRole="button" disabled={busy||!state.restored} style={styles.button} onPress={()=>void perform(async()=>{
      setDiagnostic('');
      const report=await diagnoseEmbedded();
      setDiagnostic(['MCP revisão iOS 3','App: '+Application.nativeApplicationVersion+' / build '+Application.nativeBuildVersion,'Runtime: '+Updates.runtimeVersion,'OTA: '+(Updates.updateId??'embedded'),report].join('\n'));
    })}><Text style={styles.buttonText}>Testar MCP neste aparelho</Text></Pressable>
    {!!diagnostic&&<View style={styles.panel}>
      <View testID="mcp-diagnostic-result">{diagnostic.split('\n').map((line,index)=><Text key={index} selectable style={styles.description}>{line}</Text>)}</View>
      <Pressable accessibilityRole="button" style={styles.button} onPress={()=>void perform(async()=>{await Clipboard.setStringAsync(diagnostic);setNotice('Diagnóstico copiado.');})}><Text style={styles.buttonText}>Copiar diagnóstico</Text></Pressable>
    </View>}
    {!state.enabled&&<Text style={styles.description}>Ao habilitar, o Openfy abre um túnel via serviço externo Tunnelmole, que encaminha as requisições HTTPS ao aplicativo. O serviço pode processar o tráfego e o endereço pode identificar seu IP público. Apenas integrações autorizadas podem acessar seus dados.</Text>}
    {state.enabled&&<>
      <Text style={styles.description}>O link identifica a integração. Para conectar, confirme no Openfy o código mostrado pela IA. Abra o aplicativo para receber comandos.</Text>
      {(state.phase==='error'||state.phase==='offline')&&<Pressable accessibilityRole="button" disabled={busy} style={styles.button} onPress={()=>void perform(reconnectEmbedded)}><Text style={styles.buttonText}>Reconectar túnel</Text></Pressable>}
      {state.approvals.map(a=><View style={styles.panel} key={a.id}>
        <Text style={styles.title}>Autorizar {a.name}?</Text>
        <Text style={styles.description}>{a.client} · Confira se o código corresponde ao exibido na conexão.</Text>
        <Text style={styles.code}>{a.code}</Text>
        <View style={styles.row}><Pressable disabled={busy} accessibilityRole="button" style={styles.button} onPress={()=>void perform(()=>decideEmbeddedApproval(a,false))}><Text style={styles.buttonText}>Negar</Text></Pressable><Pressable disabled={busy} accessibilityRole="button" style={styles.button} onPress={()=>{if(confirm===a.id){setConfirm(null);void perform(()=>decideEmbeddedApproval(a,true));}else setConfirm(a.id);}}><Text style={styles.buttonText}>{confirm===a.id?'Confirmar código':'Autorizar'}</Text></Pressable></View>
      </View>)}
      {state.integrations.map(i=><View style={styles.panel} key={i.id}>
        <View style={styles.row}><View style={styles.flex}><Text style={styles.title}>{i.name}</Text><Text style={styles.description}>{i.authorized?'Autorizada':'Aguardando autorização'} · {state.phase==='offline'?'Offline':'Integração'}</Text></View></View>
        <Text selectable numberOfLines={2} style={styles.url}>{i.url||'Aguardando endereço HTTPS verificado'}</Text>
        <View style={styles.row}><Pressable disabled={busy||!i.url} accessibilityRole="button" style={[styles.button,!i.url&&styles.disabled]} onPress={()=>void perform(async()=>{const link=await verifiedIntegrationLink(i.id);await Clipboard.setStringAsync(link);setNotice('Link verificado e copiado.');})}><Text style={styles.buttonText}>Copiar link</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={busy} style={styles.button} onPress={()=>edit(i)}><Text style={styles.buttonText}>Permissões</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={()=>{if(confirm===i.id){setConfirm(null);void perform(()=>revokeEmbeddedIntegration(i.id));}else setConfirm(i.id);}}><Text style={styles.danger}>{confirm===i.id?'Confirmar revogação':'Revogar'}</Text></Pressable>
          {confirm===i.id&&<Pressable accessibilityRole="button" onPress={()=>setConfirm(null)}><Text style={styles.buttonText}>Cancelar</Text></Pressable>}
        </View>
      </View>)}
      {draft?<View style={styles.panel}>
        <Text style={styles.title}>{draft.id?'Editar integração':'Nova integração'}</Text>
        <TextInput accessibilityLabel="Nome da integração" placeholder="Ex.: Minha IA" placeholderTextColor="#999" value={draft.name} maxLength={64} onChangeText={name=>setDraft(v=>v&&({...v,name}))} style={styles.input}/>
        <Text style={styles.description}>Não: desativado · Ler: consulta · Editar: alterações · Total: inclui exclusões confirmadas.</Text>
        {sections.map(s=><View key={s.id} style={styles.permission}>
          <Text style={styles.text}>{s.label}</Text>
          <View style={styles.modes}>{modes.map(m=><Pressable key={m.id} accessibilityRole="radio" accessibilityLabel={s.label+': '+m.label} accessibilityState={{selected:draft.policy[s.id]===m.id}} style={[styles.mode,draft.policy[s.id]===m.id&&styles.selected]} onPress={()=>setDraft(v=>v&&({...v,policy:{...v.policy,[s.id]:m.id}}))}><Text style={styles.buttonText}>{m.label}</Text></Pressable>)}</View>
        </View>)}
        <View style={styles.row}><Pressable style={styles.button} onPress={()=>setDraft(null)}><Text style={styles.buttonText}>Cancelar</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={busy||!draft.name.trim()} style={[styles.button,(!draft.name.trim()||busy)&&styles.disabled]} onPress={()=>void perform(async()=>{await saveEmbeddedIntegration(draft.name,draft.policy,draft.id);setDraft(null);})}><Text style={styles.buttonText}>Salvar integração</Text></Pressable></View>
      </View>:<Pressable accessibilityRole="button" disabled={busy||state.phase==='connecting'} style={styles.button} onPress={()=>edit()}><Text style={styles.buttonText}>+ Nova integração</Text></Pressable>}
      <Text style={styles.description}>A preferência e os perfis ficam salvos. Quedas de conexão não desabilitam o MCP. Desabilitar manualmente encerra o túnel e revoga as autorizações. O iOS pode suspender a conexão em segundo plano; ao reconectar ou reiniciar, o endereço pode mudar e exigir nova autorização.</Text>
    </>}
  </View>;
}
const styles=StyleSheet.create({
  container:{padding:12,gap:12},description:{color:'#A0A0A0',fontSize:13,lineHeight:18},
  title:{color:'#FFF',fontSize:16,fontWeight:'600'},text:{color:'#FFF',fontSize:14},url:{color:'#DDD',fontSize:13},
  row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'},flex:{flex:1},
  panel:{backgroundColor:'#202020',padding:12,borderRadius:12,gap:10},
  input:{backgroundColor:'#303030',color:'#FFF',padding:12,borderRadius:8,fontSize:15},
  button:{backgroundColor:'#303030',borderRadius:8,paddingHorizontal:10,paddingVertical:10,alignItems:'center'},buttonText:{color:'#FFF',fontWeight:'600',fontSize:13},
  danger:{color:'#FF7777',fontSize:13,fontWeight:'600'},code:{color:'#FFF',fontSize:24,fontWeight:'700',letterSpacing:2},
  permission:{gap:6,paddingVertical:5},modes:{flexDirection:'row',gap:4},mode:{flex:1,backgroundColor:'#303030',paddingVertical:8,borderRadius:6,alignItems:'center'},
  selected:{backgroundColor:'#356346'},disabled:{opacity:.5},
});
