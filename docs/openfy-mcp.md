# Openfy MCP

> Referência da primeira versão (bridge local). A interface atual usa o [gateway automático com OAuth e WebSocket](openfy-mcp-gateway.md). Os comandos de domínio continuam compartilhados.

## Arquitetura e escopo

O servidor MCP roda no computador/servidor e o Openfy mantém a autoridade sobre a biblioteca, downloads, áudio e preferências. Não existe cópia paralela da biblioteca. A tela **Configurações → IA / MCP** inicia uma sessão voluntária e autenticada; a aplicação consulta o bridge por long polling e executa uma ferramenta por vez. Os serviços existentes, o command bus e as stores são reutilizados. A preparação de reprodução de mixes é compartilhada pela tela e pelo MCP.

58 ferramentas de aplicação + `openfy_status`, descobertas por `tools/list`, com schemas JSON, descrições e anotações. O servidor implementa o handshake MCP 2025 (2024-11-05, 2025-03-26, 2025-06-18, 2025-11-25) via STDIO e Streamable HTTP com sessões. Não anuncia suporte à revisão moderna de 2026, SSE independente, OAuth ou recursos/prompts que não implementa.

## Usar com um cliente MCP local

Em um cliente compatível com STDIO, adicione um servidor que execute diretamente Node (22+) com caminho absoluto:

```json
{
  "mcpServers": {
    "openfy": {
      "command": "node",
      "args": ["C:/Users/SEU_USUARIO/Documents/GitHub/openfy/scripts/openfy-mcp.mjs"]
    }
  }
}
```

O processo informa o endereço e o token de pareamento no stderr (nunca mistura logs com JSON-RPC no stdout). A alternativa manual é `npm run mcp`, mas para configuração STDIO use diretamente `node` ou `npm run --silent mcp` para não imprimir o banner do npm. O endereço padrão é `http://127.0.0.1:8766`, acessível apenas na própria máquina. No Openfy web local, abra Configurações, informe esse endereço e token, selecione permissões e conecte. Não compartilhe o token com terceiros.

Para usar um celular real, o endereço deve ser HTTPS acessível pelo dispositivo, com certificado confiável. O localhost do celular não é o computador. Use um proxy HTTPS privado ou forneça certificado e chave ao bridge:

- `OPENFY_MCP_HOST`: endereço de bind; padrão 127.0.0.1.
- `OPENFY_MCP_PORT`: porta, padrão 8766.
- `OPENFY_MCP_TOKEN`: opcional, segredo de 64 caracteres hexadecimais; por padrão gerado aleatoriamente.
- `OPENFY_MCP_TLS_CERT` e `OPENFY_MCP_TLS_KEY`: caminhos do certificado e da chave, obrigatórios para bind direto não loopback.
- `OPENFY_MCP_ALLOWED_HOSTS`: nomes/IPs permitidos separados por vírgulas, obrigatório para bind não loopback; inclua o hostname público de um proxy HTTPS.
- `OPENFY_MCP_WEB_ORIGIN`: origem web adicional explicitamente autorizada.

O celular deve confiar no certificado. O Openfy rejeita HTTP não local e HTTP nativo. Não use túnel público sem TLS/autenticação nem desative as proteções de certificado. O servidor não provisiona DNS, domínio, certificado ou túnel automaticamente.

## Cliente Streamable HTTP

Para clientes compatíveis com HTTP e Bearer estático, configure um segundo segredo independente (`OPENFY_MCP_CLIENT_TOKEN`, 64 hex) e execute:

```sh
node scripts/openfy-mcp.mjs --http
```

O cliente usa `https://seu-host/mcp` (ou `http://127.0.0.1:8766/mcp` em teste local) com `Authorization: Bearer <CLIENT_TOKEN>`. O celular usa a origem sem /mcp e o token de pareamento do dispositivo. Os dois segredos não podem ser iguais e não servem para o outro tipo de acesso. O servidor tem sessões HTTP por cliente, limita a oito sessões e encerra sessões ociosas após uma hora. O endpoint não está implantado na internet por esta implementação. Clientes em nuvem que exigem OAuth precisam de um gateway compatível/configuração adicional; não se presume que um conector ChatGPT esteja conectado.

## Fluxos para a IA

1. `openfy_status` confirma conexão. `catalog_search` encontra faixas e artistas. `library_add` salva IDs conhecidos, sem fabricar metadados ou URLs. `library_import` importa links suportados. `library_list` consulta e pagina a biblioteca.
2. `playlist_create` cria playlist já com faixas em uma escrita. `playlist_add`, `playlist_update`, `playlist_remove`, `playlist_delete` usam o repositório real. A reordenação não pode excluir faixas silenciosamente, inclusive durante outra escrita. `playlist_export` / `playlist_import_json` reutilizam o formato portátil existente.
3. `download_start` e `download_playlist` pedem downloads; `download_list` revela progresso real. Cancelamento, retry e remoção usam as operações existentes. A solicitação de download não equivale a conclusão.
4. `player_play`, `player_playlist`, `collection_play`, `player_control`, `player_seek`, `player_modes`, `player_view` e ferramentas de fila atuam no player real. Índices de fila incluem ID esperado. Ferramentas de letras consultam estado e escolhem/repetem provedores sem exportar letras completas. Preferências de áudio e aparência usam a lista explícita de campos.
5. `mix_create`, `mix_add`, `mix_get` e `mix_edit` trabalham com IDs de clipes e revisão atual. Tempos são milissegundos, lanes começam em zero. Operações: mover, dividir, cortar, deslizar, efeitos, batidas manuais, duplicar, substituir. Detecção automática usa waveform/rhythm nativos; fontes precisam estar baixadas. `mix_undo` / `mix_redo` mantêm histórico apenas da sessão MCP (até 20 snapshots por mix, 10 mixes e orçamento total de dados); edições externas invalidam o histórico. `mix_download` e `mix_play` reutilizam o motor de áudio. Exportação/importação JSON preservam edição não destrutiva.
6. `collection_list` / `collection_get` consultam álbuns e artistas locais. `artist_follow` e `artist_list` atuam nos artistas conhecidos.

## Segurança e estados

- Segredos ficam em memória; nenhum é persistido na biblioteca ou incluído nos resultados. Não há ferramenta de shell, filesystem arbitrário, contas, segredos, permissões do sistema, atualização OTA ou desativação de logs.
- A UI concede leitura, escrita e exclusão separadamente; exclusão começa desativada e exige `confirm: true`. O servidor não pode elevar as permissões locais. O cliente deve pedir autorização do usuário antes de excluir.
- Autenticação em todas as rotas, validação Host/Origin, TLS para acesso direto não loopback, schemas estritos em ambos os lados, paginação, limite de 8 MiB por mensagem, fila de 32 comandos, apenas um dispositivo pareado.
- O bridge serializa entregas e não repete comandos após timeout. O dispositivo rejeita IDs de entrega repetidos, limita 1.024 comandos por pareamento e impede reconexão enquanto uma mutação anterior termina. Uma operação já iniciada pode completar após desconexão; o cliente deve consultar o estado antes de repetir.
- A sessão é encerrada ao desconectar ou enviar o aplicativo para segundo plano. Não existe execução remota persistente em background nem sincronização entre dispositivos nesta versão.
- Os comandos de escrita respeitam as regras de domínio. A revisão de mix é uma trava otimista; o histórico não substitui o histórico de edição local de uma tela aberta.

## Testes reproduzíveis

```sh
npm run typecheck
npm test -- --runInBand src/mcp
node --test scripts/__tests__/openfy-mcp.test.mjs
```

Teste web com biblioteca isolada e 3 músicas sintéticas:

```sh
npx expo start --web --localhost --port 8091 --no-dev --minify
node scripts/test-mcp-web.mjs
```

O script abre um perfil Chromium novo, bloqueia rede externa e verifica o pareamento pela UI, protocolo HTTP, persistência, operações de mix/playlist e permissões. Em outros sistemas, configure `OPENFY_BROWSER` para o executável Chromium. O teste oficial de interoperabilidade usa uma instalação externa do SDK, sem alterar dependências do app:

```sh
npm install --prefix ./temp-mcp-sdk @modelcontextprotocol/sdk@1.32.2 --ignore-scripts
node scripts/test-mcp-reference-client.mjs ./temp-mcp-sdk
```

Use preferencialmente um diretório temporário fora do repositório. O teste de protocolo/concorrência está integrado à CI. Os testes de comandos usam repositórios e armazenamento reais em ambiente Jest; interfaces de rede, downloads e áudio nativo são simuladas. O teste web não substitui validação de reprodução/download em iPhone/Android físicos.

## Validação de 08/12/2026

- TypeScript: aprovado.
- Regressão Jest: 155 suítes aprovadas, 1.101 testes aprovados, 24 ignorados pela configuração, nenhuma falha.
- Todas as 58 ferramentas de aplicação foram exercitadas por testes de comandos; `openfy_status` foi verificado no transporte.
- Protocolo, autorização, concorrência e recuperação de sessão: 7/7 testes Node aprovados; 512 comandos em lotes de até 32 concorrentes, sem perdas ou duplicações, em 14,869 s (P95 900,68 ms no teste local).
- SDK oficial MCP 1.32.2: interoperabilidade STDIO e Streamable HTTP aprovada.
- Edge/Chromium: pareamento real pela interface, 59 ferramentas descobertas, operações de playlist/mix persistidas, importação/exportação, desfazer/refazer, preferências, exclusão negada e posteriormente autorizada, desconexão; zero erros JavaScript.
- Exportação Expo: bundles iOS e Android gerados com sucesso. O ambiente local emite aviso de `ios.appleTeamId` ausente; exportar bundles não equivale a assinar, instalar ou executar os binários em dispositivos físicos.
- Lint geral: zero erros; 47 avisos preexistentes, além de três avisos MCP eliminados na revisão final.

O teste web utiliza perfil isolado e faixas sintéticas; não modifica a biblioteca pessoal. Ainda não foi validada a execução em dispositivos móveis físicos, o download/reprodução com provedores externos reais ou um endpoint HTTPS público. Nenhum conector de IA em nuvem foi instalado automaticamente.
