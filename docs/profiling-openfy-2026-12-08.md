# Openfy — segurança residual e profiling, 08/12/2026

Base: commit `c458664`. Ambiente: Windows, Node 24.19.0, Intel Core i7-13650HX (20 CPUs lógicas), Intel UHD Graphics e NVIDIA RTX 4060 Laptop. A sessão de navegador usa Edge headless, viewport 430 × 932, perfil novo, 300 músicas fictícias em armazenamento local, rede externa e rotas /api bloqueadas no navegador. O Metro foi executado em modo de produção (`--no-dev --minify`). Não se utilizou conta pessoal, mídia real ou serviços externos para a carga.

## Segurança

| Verificação npm audit | Críticas | Altas | Moderadas | Baixas | Total |
|---|---:|---:|---:|---:|---:|
| Antes da auditoria anterior | 2 | 17 | 40 | 1 | 60 |
| Base desta rodada | 0 | 7 | 39 | 1 | 47 |
| Após atualizações direcionadas | 0 | 0 | 25 | 0 | 25 |

Foram corrigidos xmldom, terser, zod, image-size usado pelo Metro, CLI Expo dentro do SDK 57, decoder do query-string, uuid, glob moderno, minimatch moderno e @tootallnate/once. O patch de query-string preserva a interoperabilidade CommonJS/ESM com o decoder corrigido. Não houve mudança nas versões das dependências diretas nem nos módulos nativos Expo/RN conferidos. Todos os três patches foram aplicados. Os três novos testes Node validam decodificação normal/malformada, protótipo nulo, PNG, UUID, glob, minimatch e round-trip plist.

Os 25 alertas moderados restantes são encadeamentos de um único pacote com aviso direto: glob legado 7.2.3, utilizado pelas ferramentas Jest 29 e seus presets. A migração para glob moderno não é uma substituição direta da API baseada em callbacks; não se forçou migração do Jest/RN. O audit ainda retorna exit 1. Não equivale a 25 exploits confirmados no aplicativo.

## Motor de efeitos e prévia

Otimizações: interpolação por busca binária em vez de busca linear; deduplicação das promessas de consulta ao arquivo local por fonte; eliminação de escritas idênticas de ganho na interface de áudio, preservando alterações reais e mute; conjunto de IDs para verificar vozes ativas e futuras. O teste simula quatro segundos de áudio com duas vozes que compartilham uma fonte e comprova uma consulta e uma escrita inicial por voz, sem escritas repetidas, além de uma nova escrita quando muda o mute.

Comando: `node scripts/profile-mix-engine.mjs c458664`. Três processos isolados por cenário/versão, aquecimento e 250 mil interpolações em cada rodada. Medianas:

| Pontos | Tempo antes/depois (ms) | CPU antes/depois (ms) | Pico heap antes/depois (bytes) | RSS antes/depois (bytes) |
|---:|---:|---:|---:|---:|
| 65 | 14,8572 / 12,8785 | 16 / 15 | 11.124.944 / 11.122.720 | 68.337.664 / 68.558.848 |
| 4.096 | 500,5386 / 26,1942 | 500 / 16 | 11.396.912 / 11.372.624 | 68.841.472 / 68.644.864 |

Checksum idêntico em cada cenário: 121427.79595496578 e 124902.58369012497. O caso denso teve redução de 94,8% no tempo de execução e 96,8% no tempo de CPU, cerca de 19,1× de aceleração em tempo de parede. Não se extrapola para toda a reprodução nativa. A memória não teve redução expressiva. A precisão do contador de CPU em operações muito curtas é limitada. Testes de interpolação verificam todos os limites e pontos médios de um envelope denso.

## FPS e CPU: biblioteca web real

Comando: iniciar Expo localmente com `CI=1`, `EXPO_PUBLIC_LOCAL_AUDIO_ONLY=true`, `EXPO_PUBLIC_ENABLE_FEED=false` e `npx expo start --web --localhost --port 8091 --no-dev --minify`; em seguida `node scripts/profile-web.mjs http://localhost:8091/library`. O script usa perfil isolado, verifica montagem de dados sintéticos e rejeita exceções ou ausência de rolagem.

As tentativas iniciais foram descartadas: primeiro, conexão recusada em 127.0.0.1; segundo, biblioteca vazia e módulo desconhecido; terceiro, timeout de compilação; quarto, biblioteca preenchida, mas exceção de módulo. O tema Gym importava CSS por importação dinâmica. Após mover a importação para um módulo estático exclusivo da web, a biblioteca carregou sem exceções. A primeira execução válida é a linha de base abaixo. A correção seguinte restringiu animações de entrada às primeiras dez células, removendo a alocação e animação repetitiva das células virtualizadas mais distantes durante a rolagem.

| Métrica (10 s) | Antes | Depois |
|---|---:|---:|
| Idle, callbacks rAF/s | 164,71 | 164,66 |
| Rolagem, callbacks rAF/s | 132,84 | 138,47 |
| Rolagem, p95 intervalo entre callbacks | 18,1 ms | 12,2 ms |
| Intervalos >33,4 ms | 21 | 15 |
| Alterações de posição da rolagem | 1.274 | 1.322 |
| Faixa de rolagem inicial | 2.131 px | 2.131 px |
| TaskDuration | 4,103 s | 3,575 s |
| ScriptDuration | 3,217 s | 2,816 s |
| CPU do renderer principal | 5,562 s | 5,107 s |
| CPU do processo GPU | 1,997 s | 2,026 s |
| Heap JS antes da rolagem | 57.420.892 B | 46.134.748 B |
| Heap JS depois da rolagem | 39.756.712 B | 80.296.556 B |
| Working set somado ao final | 725.073.920 B | 729.006.080 B |
| Nós DOM registrados ao final | 1.711 | 3.994 |
| Exceções JS | 0 | 0 |

Resultado observado: callbacks/s +4,2%, p95 -32,6%, intervalos longos -28,6%, tempo de script -12,5%. O working set final foi ligeiramente maior (~0,5%) e o heap final/número de nós variaram. Não se afirma economia de memória nem vazamento com apenas duas sessões e GC não controlado. O cenário é uma rolagem sintética de 10 s, não representa uma sessão prolongada nem FPS de frames efetivamente apresentados por iOS/Android. O rAF do Edge headless mede cadência de callbacks. Não confundir CPU do processo GPU com porcentagem de utilização da GPU. O working set soma processos do navegador e pode contar páginas compartilhadas mais de uma vez.

## GPU, bateria e limites

CDP registrou composição e rasterização aceleradas no Edge, com RTX 4060 e Intel UHD disponíveis. Uma consulta de hardware via nvidia-smi registrou 2% de utilização, 1.354/8.188 MiB de VRAM, 22,66 W e 66 °C da GPU NVIDIA. É uma fotografia do equipamento inteiro, não medição isolada do Openfy ou um comparativo antes/depois.

WMI registrou bateria em 100%, alimentação AC conectada e descarga de 0 mW. Isso não significa que o aplicativo consome zero energia. Não há ADB no PATH nem SDK Android na localização padrão, nenhum iPhone/Android encontrado na consulta de dispositivos, e não há Xcode/Instruments neste Windows. Não foi possível medir FPS nativo, RAM do app nativo, energia/bateria por app, temperatura do dispositivo ou áudio real. Reduzir CPU/bridge pode reduzir energia, mas esse efeito não foi medido. Para medir bateria, é necessário dispositivo físico com a mesma versão, brilho/rede/volume fixos, sessões equivalentes e instrumentos nativos.

## Validação

Uma suíte anterior foi executada em paralelo com a compilação do Metro e apresentou três timeouts de 5 s do FullPlayer; não se aumentaram os timeouts nem se ignoraram esses testes. O FullPlayer passou na execução isolada. O teste novo de virtualização apresentou timeout de cleanup com relógio simulado; a remoção do relógio desnecessário corrigiu o teste, sem alterar o código de produção.

- Execução final isolada: 153 suítes, 1.096 testes aprovados, 24 ignorados preexistentes, zero falhas (97,648 s).
- TypeScript: exit 0. ESLint: zero erros, 47 avisos preexistentes.
- 23 testes Node aprovados, incluindo compatibilidade, Metro e OTA.
- Nova carga local OTA: 1.024 requisições, zero respostas inesperadas; 1.547 req/s e p95 de 64,09 ms a 64 conexões simultâneas.
- Expo export iOS/Android: exit 0, bundles Hermes de 8,3 MB e 10 MB (105,7 s e 138,8 s de bundling, respectivamente). O ambiente local não contém ios.appleTeamId; isso gera aviso de assinatura/configuração, mas não impede a exportação. Não é um build IPA/APK assinado nem execução física.
