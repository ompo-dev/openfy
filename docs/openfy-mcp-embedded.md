# Openfy MCP embarcado — 1.0.5

Esta implementação corrige a dependência de hospedagem da versão 1.0.4. O Openfy é o servidor MCP e o servidor de autorização. Não precisa de gateway próprio, PC intermediário, variável de origem na CI ou Node no iPhone.

Ao habilitar MCP, o aplicativo inicia um listener TCP local (iOS/Android, bind exclusivo em 127.0.0.1, porta dinâmica) e a camada HTTP/JSON-RPC em TypeScript/JavaScript. O cliente WebSocket, também no aplicativo, solicita uma URL temporária ao serviço Tunnelmole. Os envelopes HTTP encaminhados são processados pelo mesmo servidor de domínio, sem passar por um gateway de comandos. No navegador não existe listener TCP; o protocolo recebe os envelopes diretamente. A interface só mostra o URL HTTPS após verificar a resposta de saúde com nonce desta sessão. O provedor pode processar o tráfego, e a URL pode conter IP público. A opção é voluntária; não há túnel enquanto estiver desativada.

Integrações UUID independentes e as 59 ferramentas existentes, com nove grupos de permissões; as políticas de leitura, edição e exclusão são verificadas dentro do aparelho. OAuth com registro dinâmico, PKCE S256, código de uso único e confirmação visual no Openfy; credenciais em memória, access token de uma hora e refresh rotativo. O link não contém segredo. Revogar ou desabilitar bloqueia novas operações. Uma mutação já iniciada pode terminar, e um resultado incerto nunca é reenviado automaticamente.

O túnel exige HTTPS, o cliente verifica o hostname do provedor e o cabeçalho de protocolo encaminhado. Há limites de mensagens, conexões, solicitações pendentes e IDs de entrega. O servidor local rejeita hosts não loopback e framing ambíguo. A aplicação não expõe outras portas nem filesystem. O relay externo termina TLS: não é criptografia ponta a ponta contra o operador do relay.

O link não é permanente. O iOS pode suspender conexões quando o app vai para segundo plano. A troca de app não revoga imediatamente a sessão; após uma desconexão, são realizadas tentativas com espera progressiva (até cinco minutos entre tentativas) e nova verificação. A URL pode mudar, exigindo nova autorização. Fechar/desabilitar o Openfy revoga a sessão em memória. Um provedor gratuito pode limitar, recusar ou interromper túneis.

### Persistência da opção habilitada

A preferência habilitado/desabilitado e os perfis (UUID, nome, permissões e data de criação) são persistidos no AsyncStorage. Ao iniciar após a verificação OTA, o Openfy restaura apenas a opção explicitamente habilitada pelo usuário. O servidor TCP e o túnel são recursos transitórios, recuperados sem mudar a preferência nem apagar os perfis. Falhas durante o bind, erros do listener ou indisponibilidade do provedor não equivalem a desligamento manual. As tentativas automáticas são pausadas em segundo plano e retomadas ao retornar ao aplicativo. Se o hostname continuar igual dentro da mesma sessão, preservam-se as autorizações ainda válidas; um hostname diferente invalida as autorizações antigas. Os tokens, segredos e URLs temporárias não são persistidos. Reiniciar o processo exige nova autorização e pode gerar um novo endereço.

Desabilitar manualmente encerra os recursos, invalida as autorizações e persiste a opção desligada; os perfis são preservados. Perfis revogados não são recriados automaticamente. As versões anteriores não persistiam o opt-in: após atualizar, pode ser necessário habilitar o MCP uma última vez.

### Revisão iOS 3 — diagnóstico e teste no runtime Apple

O listener TCP loopback e a rota pública são recursos independentes. O túnel entrega HTTP diretamente ao servidor embarcado no processo do aplicativo; uma falha de bind ou encerramento do listener nativo não deve destruir uma conexão pública saudável. O listener tenta se recuperar em paralelo. A interface distingue preferência, estado da conexão e listener, e não permite alterar a preferência enquanto a restauração inicial está em andamento.

Em Configurações → IA / MCP, **Testar MCP neste aparelho** executa requisições reais pelo fetch nativo do próprio dispositivo. Verifica HTTP loopback (quando disponível), saúde HTTPS com desafio, descoberta OAuth, bloqueio sem autorização, initialize, tools/list e tools/call de openfy_status. Usa uma integração diagnóstica efêmera sem acesso à biblioteca, playlists, mixes ou outras ferramentas, descartada ao terminar. Não imprime URL pública nem tokens. **Copiar diagnóstico** inclui versão, build nativo, runtime, identificador OTA, plataforma e resultados. O rótulo “MCP revisão iOS 3” permite distinguir a correção de bundles antigos.

O workflow separado `openfy-ios-mcp-smoke.yml` compila o aplicativo Release com Xcode para iOS Simulator, desativa OTA somente nesse build de teste, instala e executa o fluxo Maestro `.maestro/ios-mcp.yaml`: habilitação, túnel HTTPS real, diagnóstico público, retorno do background, encerramento/reabertura e desativação persistida. Artefatos incluem relatório, screenshot e logs do simulador. A disponibilidade do provedor externo é parte do teste; se falhar, o teste deve falhar. O workflow não publica IPA nem altera a pipeline de release. Resultado no simulador não comprova execução em iPhone físico, especialmente suspensão prolongada, rede móvel e consumo energético.

Referências Apple: https://developer.apple.com/documentation/UIKit/about-the-background-execution-sequence e https://developer.apple.com/documentation/Xcode/configuring-background-execution-modes. Não foi usado áudio silencioso, modo de background indevido ou exceção ATS global para manter um servidor indefinidamente ativo.

### Recuperação de endereço público (09/12/2026)

Um WebSocket aparentemente aberto não garante que o endereço ainda esteja registrado no provedor. O Openfy verifica o endpoint público ao retornar ao primeiro plano, a cada 30 segundos em atividade e antes de copiar o link. A verificação usa um desafio novo e o nonce da sessão para evitar aceitar uma resposta antiga. Se falhar, o link é ocultado, a conexão inválida é encerrada e as tentativas de reconexão são retomadas. Há também um botão de reconexão manual. Requisições HTTP com métodos não suportados recebem 405 sem derrubar o túnel. O estado visual da conexão não é substituído pela mensagem de sucesso de cópia.

Um novo hostname precisa ser atualizado nos clientes que armazenam a URL anterior. Não há garantia de endereço permanente ou execução contínua em segundo plano no iOS.

## Testar

- `node --test scripts/__tests__/embedded-mcp.test.mjs`: HTTP local real via TCP Node, schemas, OAuth, revogação, concorrência e transporte simulado.
- `node scripts/test-embedded-tunnel-live.mjs`: teste explícito do provedor, somente dados sintéticos e health check; o túnel é fechado ao terminar.
- `node scripts/test-embedded-mcp-public.mjs`: com o SDK de referência instalado em `gateway/node_modules`, testa HTTPS público, descoberta OAuth, autorização PKCE, handshake MCP, listagem de ferramentas, comando sintético, revalidação e revogação. Não requer um gateway em execução.
- `node scripts/test-mcp-web.mjs`: browser isolado com biblioteca fictícia; inicia o túnel no Openfy e verifica o fluxo público. Não usa a biblioteca pessoal.
- `npm run typecheck`.
- `npm test -- --runInBand src/mcp`: inclui regressões de persistência, falha inicial e interrupção do listener TCP simulado, reconexão após seis falhas consecutivas, revogação e restauração de perfis.

Para iOS/Android o módulo nativo react-native-tcp-socket foi incluído; o runtime appVersion mudou para 1.0.5. É necessário um IPA/APK novo, não apenas OTA de 1.0.4. A compilação e execução em iPhone físico precisam ser verificadas.
