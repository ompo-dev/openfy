# Auditoria Openfy — 07/12/2026

Base: `991f198`, branch `codex/bitchord-integration`. Ambiente: Windows, Node 24.19.0, testes Jest/Node, servidor OTA exclusivamente em loopback e dados de teste sintéticos. Este documento registra evidências, mudanças e limites, não uma certificação de segurança.

## 1. Linha de base

- Suíte geral iniciada antes das correções: 152 suítes aprovadas, 24 ignoradas; 1.084 testes aprovados, 24 ignorados, zero falhas (214,073 s). A execução ocorreu em paralelo ao audit e ao lint; não é um benchmark isolado. Algumas suítes terminaram depois das primeiras edições.
- Lint inicial: zero erros, 47 avisos.
- Audit npm inicial: 60 alertas agregados por pacote (2 críticos, 17 altos, 40 moderados, 1 baixo). A contagem não equivale a 60 explorações confirmadas no aplicativo.
- Regressão reproduzida: `splitMixClip` permitia gerar 201 clipes quando o limite de persistência é 200. Teste dedicado falhou antes da correção. O cenário de 10.000 movimentos/efeitos válidos com 192 clipes passou em 3.482 ms (p95 1 ms, máximo 11 ms sob o relógio do Jest).

## 2. Achados, ações e prioridade

| Prioridade | Achado | Ação |
|---|---|---|
| P0 | Dependências com avisos críticos de injeção em ferramentas Node (cross-spawn, shell-quote) | Atualização direcionada do lockfile sem force; auditoria final sem críticos. |
| P0 | Entrada HTTP malformada podia disparar exceção durante parsing do alvo | Validação explícita, limite do alvo, limites de headers/timeouts; teste de saúde após rejeição. |
| P1 | Divisão além do limite e divisão parcial em grupo | Limite compartilhado, divisão atômica, bloqueio de UI sem espaço; testes de regressão. |
| P1 | Identidades duplicadas em cópia coletiva, posição/efeito inválido e duração de fonte inválida | Validações antecipadas e preservação do estado original em operação rejeitada. |
| P1 | Importação de coleção de clipes acima do máximo fazia trabalho antes de rejeitar | Limite antes da normalização; testes verificam ausência de mutação da biblioteca. |
| P1 | Ponteiro OTA aceitava porta não padrão e identificador de execução não positivo | Rejeitar antes de persistir ou reconfigurar a atualização nativa. |
| P2 | Gradientes estreitos sobrepostos, métricas não finitas de scroll e headers de sheets menores sem conteúdo passando por trás | Limitar largura a 50% por borda, validar métricas, preservar a árvore do scroll; extensão do viewport em modais menores roláveis; fade inferior nas páginas de modal e busca legada. |
| P2 | Busca quadrática de próximo clipe durante movimentação e criação de entradas desnecessárias para duração | Percorrer posições ordenadas uma vez; calcular duração em um mapa de cursores sem materializar a timeline. |

Não alteramos versões dos módulos nativos Expo/RN: a primeira tentativa de audit fix alterava vários módulos nativos, foi descartada em favor de `npm update` direcionado. Axios passou de 1.19.0 para 1.22.0; fast-xml-parser de 5.11.2 para 5.12.1. As demais atualizações foram transitivas. A diferença do lockfile foi conferida.

## 3. Carga OTA (antes/depois)

Cada nível usa 256 requisições, mesclando saúde, manifesto, asset sintético de 4 KiB e respostas de rejeição esperadas (caminho inválido, host não permitido, runtime incompatível, arquivo ausente e método não permitido). O limite máximo observado é 64 clientes concorrentes, não usuários reais.

| Concorrência | Antes req/s | Depois req/s | Antes p95 (ms) | Depois p95 (ms) | Respostas inesperadas antes/depois |
|---:|---:|---:|---:|---:|---:|
| 1 | 73 | 73 | 16,17 | 16,08 | 0/0 |
| 8 | 1.116 | 1.072 | 15,15 | 11,23 | 0/0 |
| 32 | 1.349 | 1.128 | 41,26 | 43,37 | 0/0 |
| 64 | 1.474 | 1.313 | 62,02 | 75,67 | 0/0 |

1.024 requisições por bateria; mais dois alvos inválidos e uma consulta de saúde na rodada final. As variações não demonstram melhora de throughput; houve maior p95 em 32/64 clientes. Testes rodaram com outras cargas locais, inclusive reinstalação de dependências. Não extrapolar para o túnel Cloudflare ou bundles reais.

## 4. Benchmark CPU do Mix (antes/depois)

Comando: `node scripts/benchmark-mix.mjs 991f198`. Três rodadas de 10.000 movimentos com validação de invariantes por cenário/versão, 192 clipes, semente determinística, aquecimento e alternância de ordem. Valores medianos da última execução:

| Cenário | Antes (ms/10k) | Depois (ms/10k) | Redução de tempo | p95 antes/depois (ms) |
|---|---:|---:|---:|---:|
| 1 faixa | 1.616,72 | 1.077,17 | 33,4% | 0,2637 / 0,1665 |
| 8 faixas | 480,32 | 461,55 | 3,9% | 0,0576 / 0,0597 |

O cenário de oito faixas teve p95 ligeiramente maior, apesar de menor tempo total. A medição cobre CPU JavaScript, não renderização, FPS, áudio nativo, consumo de bateria ou memória máxima. Uma execução anterior (antes da otimização da duração) mostrou melhora de 28% no caso de uma faixa e variação desfavorável no caso de oito faixas.

## 5. Segurança residual

Audit independente final (`npm audit --json`): 47 alertas, sendo 0 críticos, 7 altos, 39 moderados, 1 baixo. A saída resumida de `npm update --legacy-peer-deps` indicou 43; o relatório utiliza a mesma modalidade de audit independente antes/depois (60 → 47). Alertas altos restantes: @expo/cli, @xmldom/xmldom, decode-uri-component, expo-router, image-size, query-string, zod. A cadeia do Router aponta migração major para Expo Router 58. Não se executou `audit fix --force`, pois isso poderia introduzir regressões de SDK/OTA.

Triagem de segredos: arquivos rastreados relacionados a .env/chaves retornaram apenas .env.example; busca limitada de padrões de chave privada, token GitHub e chave AWS não encontrou correspondências. Isso não cobre todos os formatos de segredo nem histórico Git.

O servidor está vinculado a loopback no CLI; o túnel temporário é parte do fluxo CI, não foi submetido a ataque. A URL HTTPS e os hashes de assets não substituem assinatura criptográfica de releases/manifesto. Uma revisão do modelo de confiança OTA, configuração de assinatura e binário nativo permanece prioritária.

## 6. Reteste e critérios de entrega

- Scripts Node de OTA, CI e resolução Metro: 20/20 aprovados após a reinstalação dos módulos necessários. A tentativa anterior durante a reinstalação falhou por ausência transitória de YAML e não foi contabilizada.
- O novo teste de carga entra no workflow de CI e não usa rede externa.
- O benchmark é executável localmente; as verificações de 10.000 transições e 5.000 operações mistas com histórico são testes Jest com sementes fixas.
- Instalação final: `npm ci --legacy-peer-deps --prefer-offline --no-audit --no-fund` com `YOUTUBE_DL_SKIP_DOWNLOAD=true` (configuração já utilizada na CI), 1.273 pacotes instalados, patches de gradle-plugin e expo-audio aplicados, exit 0. Uma tentativa anterior falhou por rate limit do GitHub no pós-install de youtube-dl-exec, provocando reinstalação; o binário externo não foi baixado nem testado.
- TypeScript: aprovado, exit 0.
- Lint: zero erros, 47 avisos (mesma contagem inicial), exit 0.
- Suíte geral final: 153 suítes aprovadas, 24 ignoradas; 1.093 testes aprovados, 24 ignorados, zero falhas, 163,491 s. Nenhum teste foi desativado nesta rodada.
- Stress dedicado final: quatro testes aprovados. 10.000 operações em 192 clipes: 2.935 ms, p95 1 ms, máximo 7 ms; 5.000 operações mistas com histórico: 2.710 ms, 199 clipes finais. Nenhuma violação de invariantes detectada.

## 7. Limites e próximos passos

Não foram executados testes reais em iPhone/Android, profiling de GPU/RAM/VRAM/FPS/bateria, testes de áudio nativo em dispositivo, pentest de infraestrutura de terceiros, ataques reais a Spotify/YouTube/GitHub/Cloudflare, nem teste sustentado com tráfego de produção. Testes de estado existentes cobrem player, fila, download, recuperação, busca, importação e OTA; o novo stress explora principalmente o Mix e não é uma prova exaustiva de todas as máquinas de estado. Modais com conteúdo nativo próprio ou editores fixos não receberam sobreposição inferior que pudesse esconder botões. O objetivo é reduzir riscos comprovados, não afirmar blindagem total.
