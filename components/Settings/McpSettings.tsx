import * as React from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { connectMcp, disconnectMcp, getMcpState, subscribeMcp } from '../../src/mcp/device';

export function McpSettings(){
  const state=React.useSyncExternalStore(subscribeMcp,getMcpState,getMcpState);
  const [endpoint,setEndpoint]=React.useState('');
  const [token,setToken]=React.useState('');
  const [write,setWrite]=React.useState(true);
  const [destructive,setDestructive]=React.useState(false);
  const [error,setError]=React.useState('');
  const active=['connecting','connected','executing'].includes(state.phase);
  const connect=async()=>{
    setError('');
    try{await connectMcp({endpoint,token,write,destructive});setToken('');}
    catch(e){setError(e instanceof Error?e.message:'Falha ao conectar');}
  };
  return <View style={styles.container}>
    <Text style={styles.description}>Conecte uma IA ao Openfy. Os comandos usam sua biblioteca e seus controles reais. A sessão termina ao desconectar ou enviar o app para segundo plano.</Text>
    <TextInput accessibilityLabel="Endereço MCP" placeholder="https://seu-servidor:8766" placeholderTextColor="#8E8E93" autoCapitalize="none" autoCorrect={false} keyboardType="url" editable={!active} value={endpoint} onChangeText={setEndpoint} style={styles.input}/>
    <TextInput accessibilityLabel="Token MCP" placeholder="Token de pareamento" placeholderTextColor="#8E8E93" secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!active} value={token} onChangeText={setToken} style={styles.input}/>
    <View style={styles.row}><Text style={styles.text}>Permitir alterações</Text><Switch accessibilityLabel="Permitir alterações MCP" disabled={active} value={write} onValueChange={v=>{setWrite(v);if(!v)setDestructive(false);}}/></View>
    <View style={styles.row}><Text style={styles.text}>Permitir exclusões</Text><Switch accessibilityLabel="Permitir exclusões MCP" disabled={active||!write} value={destructive} onValueChange={setDestructive}/></View>
    <Text accessibilityLiveRegion="polite" style={styles.description}>{error||state.message}{active?' · '+state.commands+' comandos':''}</Text>
    <Pressable accessibilityRole="button" onPress={active?disconnectMcp:()=>void connect()} style={styles.button}><Text style={styles.buttonText}>{active?'Desconectar IA':'Conectar IA'}</Text></Pressable>
  </View>;
}
const styles=StyleSheet.create({
  container:{padding:12,gap:12},description:{color:'#A0A0A0',fontSize:13,lineHeight:18},
  input:{backgroundColor:'#282828',color:'#FFF',padding:12,borderRadius:8,fontSize:15},
  row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between'},text:{color:'#FFF',fontSize:15},
  button:{backgroundColor:'#303030',borderRadius:10,padding:12,alignItems:'center'},buttonText:{color:'#FFF',fontWeight:'600'}
});
