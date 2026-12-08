# Openfy MCP embarcado — 1.0.5

Esta implementação corrige a dependência de hospedagem da versão 1.0.4. O Openfy é o servidor MCP e o servidor de autorização. Não precisa de gateway próprio, PC intermediário, variável de origem na CI ou Node no iPhone.

Ao habilitar MCP, o aplicativo inicia um listener TCP local (iOS/Android, bind exclusivo em 127.0.0.1, porta dinâmica) e a camada HTTP/JSON-RPC em TypeScript/JavaScript. O cliente WebSocket, também no aplicativo, solicita uma URL temporária ao serviço Tunnelmole. Os envelopes HTTP encaminhados são processados pelo mesmo servidor de domínio, sem passar por um gateway de comandos. No navegador não existe listener TCP; o protocolo recebe os envelopes diretamente. A interface só mostra o URL HTTPS após verificar a resposta de saúde com nonce desta sessão. O provedor pode processar o tráfego, e a URL pode conter IP público. A opção é voluntária; não há túnel enquanto estiver desativada.

Integrações UUID independentes e as 59 ferramentas existentes, com nove grupos de permissões; as políticas de leitura, edição e exclusão são verificadas dentro do aparelho. OAuth com registro dinâmico, PKCE S256, código de uso único e confirmação visual no Openfy; credenciais em memória, access token de uma hora e refresh rotativo. O link não contém segredo. Revogar ou desabilitar bloqueia novas operações. Uma mutação já iniciada pode terminar, e um resultado incerto nunca é reenviado automaticamente.

O túnel exige HTTPS, o cliente verifica o hostname do provedor e o cabeçalho de protocolo encaminhado. Há limites de mensagens, conexões, solicitações pendentes e IDs de entrega. O servidor local rejeita hosts não loopback e framing ambíguo. A aplicação não expõe outras portas nem filesystem. O relay externo termina TLS: não é criptografia ponta a ponta contra o operador do relay.

O link não é permanente. O iOS pode suspender conexões quando o app vai para segundo plano. A troca de app não revoga imediatamente a sessão; após uma desconexão, são realizadas tentativas limitadas com espera progressiva e nova verificação. A URL pode mudar, exigindo nova autorização. Fechar/desabilitar o Openfy revoga a sessão em memória. Um provedor gratuito pode limitar, recusar ou interromper túneis.

## Testar

- `node --test scripts/__tests__/embedded-mcp.test.mjs`: HTTP local real via TCP Node, schemas, OAuth, revogação, concorrência e transporte simulado.
- `node scripts/test-embedded-tunnel-live.mjs`: teste explícito do provedor, somente dados sintéticos e health check; o túnel é fechado ao terminar.
- `node scripts/test-mcp-web.mjs`: browser isolado com biblioteca fictícia; inicia o túnel no Openfy e verifica o fluxo público. Não usa a biblioteca pessoal.
- `npm run typecheck`.

Para iOS/Android o módulo nativo react-native-tcp-socket foi incluído; o runtime appVersion mudou para 1.0.5. É necessário um IPA/APK novo, não apenas OTA de 1.0.4. A compilação e execução em iPhone físico precisam ser verificadas.
