# Openfy MCP Gateway — v2

## Experiência do usuário

No Openfy 1.0.4, Configurações → IA / MCP → Habilitar MCP. O aplicativo provisiona uma identidade de dispositivo e a primeira integração, Minha IA. Copie o link público da integração e adicione-o a um cliente MCP que suporte OAuth com registro dinâmico e PKCE. Na página de autorização, confira o código e confirme no Openfy. Não há segredo no link nem necessidade de configurar servidor no telefone.

Cada integração tem um UUID e uma política independente por nove seções: pesquisa, biblioteca, playlists, mixes, downloads, reprodução/fila, artistas/álbuns, letras e preferências. Os níveis são desativado, leitura, edição e total (incluindo exclusões com confirmação no schema). A política inicial é leitura, exceto preferências desativadas. O usuário pode criar até dez integrações, alterar nomes/permissões e revogar links. O gateway e o aparelho validam a política; as 58 ferramentas de domínio existentes não são duplicadas. `openfy_status` permanece como diagnóstico.

## Arquitetura e segurança

Node 24, SDK oficial MCP TypeScript 1.32.2, ws 8.23.1, HTTP JSON/Streamable HTTP e WebSocket. O servidor mantém somente identidades, autorizações e políticas; dados musicais e comandos são processados no dispositivo. O SDK mantém o protocolo MCP; o gateway implementa o fluxo OAuth com registro dinâmico de cliente público, PKCE S256, código de uso único, confirmação explícita no dispositivo, access token com duração de uma hora e refresh token rotativo com duração de sete dias. Não há segredo na URL. Credenciais são aleatórias, com 256 bits; hashes SHA-256 são persistidos, não os valores dos tokens.

O servidor tem limite de dispositivos (500 por instância), dez integrações por dispositivo, limite de clientes autorizados, rate limiting, limite de mensagens de 8 MiB, isolamento por identidade e origem, validação de schemas e heartbeat. Há uma operação ativa por dispositivo. Comando expirado não é reenviado. O cliente deve consultar o estado antes de tentar novamente se o resultado for incerto. Revogação bloqueia novos comandos; uma operação já iniciada pode terminar.

O app usa o módulo opcional ExpoSecureStore (Keychain no iOS / Keystore no Android). O runtime foi atualizado para 1.0.4 para exigir um novo binário nativo com esse módulo. O armazenamento web é apenas em memória; recarregar a página exige habilitar outra integração. Em segundo plano a conexão é encerrada e reaberta ao retornar; no app encerrado não são executados comandos. Não existe promessa de execução contínua em background. As credenciais não ficam em AsyncStorage; somente o marcador não secreto de desativação fica nele.

O estado do gateway é persistido em arquivo local com permissão restrita e substituição atômica. O modelo é de instância única com volume persistente. Não execute réplicas compartilhando o mesmo arquivo. Para escala horizontal, usar armazenamento transacional e roteamento distribuído; essa migração não foi realizada. Aprovações OAuth em andamento e comandos ativos não sobrevivem ao reinício. A identidade, políticas e tokens válidos sobrevivem.

## Implantação permanente

É necessário um host com Docker, domínio apontando para ele, portas 80/443 acessíveis e volume persistente. A configuração independe de Railway e de Quick Tunnels. Caddy termina TLS, encaminha HTTP e WebSocket para o gateway, e renova o certificado. Não publique a porta interna 8766 diretamente.

Na raiz do repositório:

```sh
export OPENFY_GATEWAY_DOMAIN=mcp.seu-dominio.example
docker compose -f gateway/compose.yml up -d --build
```

O domínio acima é ilustrativo, não um endpoint ativo. Verifique `https://<dominio>/health` e configure a variável do repositório GitHub Actions `EXPO_PUBLIC_OPENFY_MCP_GATEWAY=https://<dominio>`. A origem deve ser configurada antes de exportar o aplicativo. Se a variável estiver ausente, a interface mostra que o gateway não foi publicado, sem gerar links falsos.

O gateway só confia no cabeçalho de proxy quando `OPENFY_GATEWAY_TRUST_PROXY=1` e deve ficar isolado atrás de um proxy confiável. Para implantação não Docker, defina `OPENFY_GATEWAY_ORIGIN`, `OPENFY_GATEWAY_STATE_FILE`, `PORT` e opcionalmente origens web autorizadas. Use TLS real, não desabilite a verificação de certificado. Faça backup seguro do volume.

## Testes

```sh
npm ci --prefix gateway --ignore-scripts
npm test --prefix gateway
npm audit --prefix gateway --omit=dev --audit-level=high
npm test -- --runInBand src/mcp
npm run typecheck
```

O teste web usa um gateway local na porta 8766, dados sintéticos e um perfil Chromium isolado. Configure `EXPO_PUBLIC_OPENFY_MCP_GATEWAY=http://127.0.0.1:8766` no processo Metro, inicie `npx expo start --web --localhost --port 8091 --no-dev --minify` e execute `node scripts/test-mcp-web.mjs`. O HTTP loopback é aceito somente no web para desenvolvimento.

### Resultados locais de 08/12/2026

- Cinco testes gateway passaram, incluindo SDK oficial, OAuth PKCE, autorização, isolamento, revogação, reinício persistente, timeout e concorrência.
- Carga: 16 dispositivos concorrentes, 256 comandos, zero perdas/duplicações, 495 ms de tempo total, P95 32,15 ms. CPU 328 ms e RSS 155.226.112 bytes do processo de teste combinado (gateway + clientes), não do gateway isolado nem do iPhone.
- Reteste após limitar conexões WebSocket não autenticadas: 256 comandos, 16 dispositivos, zero perdas/duplicações, 777 ms, P95 73,66 ms, CPU 578 ms e RSS 142.229.504 bytes. As duas medições são rodadas locais, não um benchmark controlado de melhoria.
- Integração real no navegador: habilitação automática, autorização por código, 33 ferramentas visíveis de acordo com a política, playlist de três faixas, mix de três clipes, undo/redo, importação/exportação, alteração de velocidade, exclusão negada e autorizada, revogação; zero exceções JavaScript.
- Regressão geral: 1.101 testes em 155 suítes aprovados, 24 ignorados preexistentes. Três novos testes de ciclo de vida do gateway no aparelho passaram separadamente. TypeScript aprovado. Lockfile validado com npm 10.9.9 em dry-run.
- Auditoria npm das dependências do gateway: zero vulnerabilidades. Docker build e health check HTTP 200 aprovados.
- Expo export iOS (8,4 MB) e Android (10 MB): aprovado. O ambiente Windows não contém ios.appleTeamId; não foi gerado um IPA assinado localmente.

Não houve publicação em domínio público nesta etapa, nem teste com conector ChatGPT/Claude em produção, nem teste físico do Keychain, reprodução ou consumo energético no iPhone. Os testes OAuth utilizam um cliente de referência e o fluxo real da aplicação web local. A implantação e a instalação do novo binário ainda são necessárias.
