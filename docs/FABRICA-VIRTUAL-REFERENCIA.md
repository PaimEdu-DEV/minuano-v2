# Célula de Paletização Robotizada Teknike — VR (BETA 0.2 · modelo oficial)

Reconstrução 3D imersiva, em escala 1:1 (Three.js r186 + WebXR), de uma célula de paletização Teknike com o
**modelo 3D oficial da paletizadora**: **2 carrosséis × 8 posições = 16 posições**, **2 robôs oficiais** sobre
coluna central, **garra de camada de grande porte**, **mezanino a 3,0 m** com **sorter elevado**, mesas de
formação de camada, paletes, caixas, sensores, segurança, painéis, torres e logos oficiais Teknike.

## Layout oficial (pavilhão 40 × 22 m)

Posições em `src/config/cellLayout.js` (X = comprimento −20…20, Z = largura −11 fundo … +11 frente).

| Setor | Implementação |
|---|---|
| Pavilhão | 40 × 22 m, tesouras a cada 8 m, terças; luminárias penduradas nas terças; corredores frontal e traseiro |
| Alimentação | surge na parede do **fundo** (canto direito) e segue para a frente — linha a 3,3 m; ENTRADA 1 é a primeira encontrada |
| 8 entradas | entram pela direita, acumulam, saem pela esquerda (stopper pneumático) para o coletor |
| Mezanino (2,7 m) | estrutural sob a linha superior, o sorter e as mesas (pontes); **passarelas em volta de toda a parte superior** (alimentação, entradas, coletor, linha), 2 escadas e escada de transposição sobre a linha principal |
| Sorter | elevado, apoiado no mezanino: robô 02 / segue para o robô 01 |
| Organização em mosaico | mesa larga de roletes: separador → mesa giratória → deslocadores laterais pneumáticos → guias → mesa de camada |
| Padrões | 3+2 cruzado, 3×2 colunar, 4+2 cruzado, 4+3 cruzado; **garra de camada a vácuo** (cabeçote de aço, câmara de vácuo, ejetores e ESPUMA de vedação na face inferior) — pega a camada pelo topo, sem pinças laterais |
| Movimento das caixas | as caixas mantêm a orientação em curvas, desvios e transferências (só a mesa giratória da organização as gira); controle de tráfego (`BoxTraffic`) impede sobreposição em qualquer transportador e nas junções |
| Robôs | cada robô em sua área cercada (corredor ≈ 1,3 m até o carrossel); com a porta aberta dá para entrar a pé ou por teleporte (o intertravamento para a célula) |
| Saída | palete sai pelo fundo para a **linha lateral** até a área final (4 posições) |
| Merge | esteira de roletes maior (1,3 × 1,3 m), fixa e em destaque: une o coletor das 8 entradas e a junção da paletização manual e entrega em linha reta, sentido esquerdo, para o sorter |
| Paletização manual | uma caixa a cada ~12 s → merge → linha principal pelo alto → passa reto pela transferência do robô 01 → trecho reto elevado → descida (≈ 21°) → trecho reto longo a 0,85 m → **área de paletização manual com 2 paletes** |
| Operação da paletização manual | VR: grip no fim da esteira agarra a caixa, soltar perto de um palete a coloca (gatilho também pega/coloca); desktop: [E]. Palete com 8 caixas fecha e some; entra um vazio. Sem ninguém operando, um operador automático paletiza |

Terreno do desktop/VR: `Mezzanine.resolveMove` (piso ↔ escada ↔ passarela); teleporte "8 ENTRADAS" e "ESCADA DO MEZANINO".

## Reconstrução da célula real (BETA 0.2)

| Item | Implementação |
|---|---|
| **Modelo oficial** | `GitHub\three.js\examples\teknike\models\PMI.glb` (418 mil triângulos, nunca alterado). Derivado VR `public/assets/teknike/palletizer/PMI.vr.glb` (68 mil triângulos, 0,9 MB) gerado por `npm run optimize:model` |
| **Camada de integração** | `OfficialPalletizerAsset` (carrega 1×, adapta em memória) → `OfficialCarousel` / `PalletizerController` → `TeknikeCell` → cena. `MODEL_SCALE` = 1 (modelo já em metros); piso do modelo (y = −0,81) corrigido por transformação |
| **12 → 8 posições** | O carrossel oficial tem 12 estações: remapeamento angular em memória (4 setores colapsados, 8 alargados para 45°). No tampo cônico o miolo de cada face (±12°) só gira, sem esticar — os recortes do logo na chapa ficam com a forma original e o logo encaixa sem distorção. O recorte do número antigo (1–12) recebe uma tampa metálica rente à chapa e o número novo 1–8 é aplicado no mesmo lugar (gira junto com o carrossel) |
| **Robô** | KUKA de 6 eixos oficial (`Robo_A1…A6`), IK analítica com distâncias lidas do próprio modelo; ferramenta sempre vertical |
| **Garra de camada** | ≈ 1,20 × 1,10 m (área de um palete), ventosas verdes e quadro branco no estilo da garra oficial, 4 placas de aperto, 2 garfos de apoio, válvulas e mangueiras; pega a **camada inteira (PickGroup de 8 caixas)** |
| **Mezanino 3,0 m** | pilares HEB, vigas, piso em grade vazada (vê-se as caixas de baixo), guarda-corpo + rodapé, escada, pontes em balanço suspensas por tirantes |
| **Sorter elevado** | entrada pela parede direita (y = 3,3 m) → desviador com rodas pop-up (revezamento entre as células com demanda) → ramal C02 / linha C01 passando sobre o corredor central → mesas de camada |
| **Fluxo** | sorter → mesa forma camada 2 × 4 → robô desce a garra → pega 8 caixas → leva ao palete → deposita a camada → palete completo (2 camadas, 16 cx) → carrossel indexa 45° → saída na frente; magazine → entrada de vazios na lateral externa. Células independentes |
| **Logos** | `imagens/teknike-logo-atualizada.png` e `imagens/TEK.png` (placa do mezanino, quadros, parede) e logos oficiais do tampo do carrossel |
| **Layout** | central em `src/config/cellLayout.js` (X largura, Z profundidade, Y altura; piso 0, mezanino 3,0) |
| **Desempenho VR** | perfil lite: ~29–40 draw calls e ~182 mil triângulos por vista; robôs, plataformas e portas em malha com skin rígido |

**Calibração com a planta:** a imagem da planta ainda não foi fornecida — salve-a como `imagens/planta.png`,
abra a vista superior (**T**) e a sobreposição (**P**), e ajuste `cellLayout.js`. Marcadores de 1 m / 2 m / 3 m: **M**.
O inspetor do modelo oficial fica em `/inspect.html` (somente leitura).

## Como executar

```bash
npm install
npm run dev            # HTTPS em 0.0.0.0:5173 → https://localhost:5173 e https://<IP-do-PC>:5173 (PC + óculos)
npm run dev:http       # HTTP só para o PC → http://localhost:5174 (localhost também é contexto seguro)
npm run vr:usb         # óculos via cabo USB (adb reverse) → http://localhost:5175 no óculos
npm run build          # gera dist/ (estático, inclui vr-test.html)
npm run preview        # serve dist/ em HTTPS → https://<IP-do-PC>:4173
```

`?debug` na URL abre o painel de desempenho já no início; `?xrdebug` abre o painel **WebXR STATUS**.

### HTTPS local (obrigatório para WebXR fora do localhost)
WebXR só existe em **contexto seguro**: `https://` ou `localhost`. Pelo IP em `http://` o navegador do óculos
esconde `navigator.xr` e o botão mostra *VR INDISPONÍVEL*. Por isso `npm run dev` sobe em HTTPS.

- `scripts/dev-cert.mjs` cria (uma vez) uma **CA local** `certs/teknike-dev-ca.crt` (10 anos) e um certificado do servidor
  `certs/dev-server.crt` assinado por ela, com SAN para `localhost`, `127.0.0.1`, `::1`, nome do PC e todos os IPv4 da rede.
  Se o IP mudar (ou faltar < 15 dias para vencer), o certificado é refeito sozinho no próximo `npm run dev`.
- `certs/` está no `.gitignore` — a chave da CA nunca deve ser versionada nem compartilhada.
- **Confiar na CA no Windows (opcional, remove o aviso no PC):** `certutil -user -addstore Root certs\teknike-dev-ca.crt`
- **No óculos:** aceite o aviso uma vez (*Avançado → Continuar*) ou instale `certs/teknike-dev-ca.cer` como CA do usuário.
- Cabeçalho enviado: `Permissions-Policy: xr-spatial-tracking=(self)` (só essa permissão).

### Entrar em VR
- **Óculos (Meta Quest Browser):** `npm run dev`, abra `https://<IP-do-PC>:5173` no óculos e toque em **ENTRAR EM VR**.
- **PC VR (Quest Link / Air Link / SteamVR):** abra `https://localhost:5173` no Chrome/Edge do PC com o Link ativo.
- Botão: *VERIFICANDO VR…* → **ENTRAR EM VR** → *CONECTANDO…* → **SAIR DO VR**. *VR INDISPONÍVEL* só aparece depois dos
  testes reais (contexto seguro, `navigator.xr`, `isSessionSupported('immersive-vr')`, Permissions-Policy, WebGL XR);
  clicar nele abre o painel **WebXR STATUS** com o motivo e a correção. Falhas de `requestSession`/`setSession` aparecem
  no botão, no painel e no console (`[WebXR] …`).
- `?vr=1` mostra a tela "toque para entrar em VR" assim que o óculos é detectado.

### Página de diagnóstico `/vr-test` (ou `/webxr-test`)
Cena mínima isolada (sem a célula) com a mesma arquitetura: tabela de diagnóstico, **TESTAR VR**, raios dos dois
controles, gatilho recolore os cubos, grip registrado no log, quadros/fps da sessão e log de exceções.
Se funciona em `/vr-test` e falha no projeto, o problema é do projeto; se falha em `/vr-test`, é navegador/óculos/rede.

### VR: controles e arquitetura
- `renderer.xr.enabled = true` + `renderer.setAnimationLoop` (nunca `requestAnimationFrame`); espaço `local-floor`,
  com fallback `local` (altura dos olhos compensada no rig).
- Controles reais: `getController(0/1)` (raio visível, cor = alvo válido) + `getControllerGrip(0/1)` (modelo do controle).
- **Teleporte** (stick esquerdo, arco + retícula) · **snap turn** 30° (stick direito) · locomoção **suave** opcional
  (`?locomotion=smooth` ou `industrialConfig.vr.locomotion`).
- Gatilho = `InteractionSystem.interact`, grip = `grab`/`release` (objetos podem implementar `onGrab`/`onRelease`).
- Eventos no barramento `ctx.bus`: `xr:controller`, `xr:select`, `xr:squeeze` — ponto de entrada para interações futuras.

## Controles

| Desktop | Ação |
|---|---|
| Clique em “ENTRAR NA CÉLULA” | captura o mouse (Pointer Lock) |
| W A S D / setas | movimentação (com colisão) — inclusive subir/descer a escada do mezanino |
| Mouse | olhar |
| Shift | correr |
| E ou clique | interagir com o objeto na mira |
| ESC | menu (teleporte, START/STOP/RESET/EMERGÊNCIA, opções) |
| 1 – 9 | pontos de teleporte (Entrada, Carrossel 01, Robô 01, Região de pick, Centro, Carrossel 02, Robô 02, Área do sorter, Saída) |
| T / P / M | vista superior · planta sobreposta · marcadores de escala |
| F3 | painel de debug (FPS, draw calls, triângulos, objetos, texturas) |
| H | referência de escala humana (manequim 1,72 m + régua) |

Sem Pointer Lock disponível (iframe/permissão), o app entra em “arrastar para olhar”: arraste com o botão esquerdo; clique simples = interagir.

| VR | Ação |
|---|---|
| Thumbstick **esquerdo** para frente → soltar | teleporte (arco verde = válido, vermelho = proibido; “gruda” nos 7 pontos) |
| Thumbstick **direito** ← / → | snap-turn de 30° |
| **Gatilho** (direito) | interagir (botões, emergência, portas, sensores, carrossel) |
| Raio do controle direito | apontar → destaque + painel de informações |
| **Grip esquerdo** | mostra/oculta painel de pulso (estado do sistema, alarmes, FPS com debug) |

Pontos de teleporte (2 níveis): ENTRADA · CARROSSEL 01 · ROBÔ 01 · REGIÃO DE PICK (mezanino) · CENTRO · CARROSSEL 02 · ROBÔ 02 · ÁREA DO SORTER (mezanino) · SAÍDA. O arco de teleporte também pousa nas passarelas do mezanino e nos degraus da escada.
O teleporte é recusado dentro das cercas, máquinas e transportadores.

## Interações disponíveis
- **Emergência** (IHMs e quadros elétricos): para robôs, carrosséis e transportadores; torres em vermelho piscante; estado `EMERGENCY_STOP`.
- **RESET** (azul, pisca quando necessário): rearma → 3 s de alerta amarelo (`WARNING`) → `RUNNING`.
- **START / STOP / MAN-AUTO** na IHM de cada célula.
- **Porta intertravada**: abrir = parada de segurança (`FAULT`); RESET é negado enquanto estiver aberta.
- **Sensores**: interagir simula falha do sensor (`FAULT`) — RESET normaliza.
- **Carrossel** em modo MANUAL: interagir gira 1 posição (45°); bloqueado se o robô estiver sobre o palete.
- **Quadro elétrico**: abrir/fechar porta (interior simplificado).
- Qualquer equipamento apontado aparece no **display de status** da área (SD-01 / SD-02 na frente de cada célula, SD-MZ no mezanino): tela instalada em poste com suportes (`cellLayout.statusDisplays`). Sem seleção, cada display mostra ao vivo o robô da célula / o sorter.

## Arquitetura

```
src/
  config/        industrialConfig.js (parâmetros centrais) · layout.js (planta → coordenadas)
  scene/         SceneManager (renderer WebXR, rig, laço) · Prims (primitivas) · ScaleReference
  environment/   Building (galpão, treliças, utilidades, luminárias instanciadas) · Floor · Lighting
  machines/      IndustrialCell (montagem) · OperatorStation · HMI (tela viva) · ElectricalPanel
  carousel/      CarouselPalletizer · CarouselPosition
  robots/        RobotArm (IK analítica, paralelogramo, compensador) · RobotGripper
  conveyors/     ConveyorPath · ConveyorSections (RollerConveyor, BeltConveyor) · Conveyor · PalletConveyor
  pallets/       Pallet (1 malha + carga instanciada) · PalletPattern · PalletMagazine
  products/      Box (SKU-A/B/C, geometria e material compartilhados)
  sensors/       IndustrialSensor (fotoelétrico, indutivo, porta, cortina de luz, palete)
  safety/        SafetyFence · SafetyDoor · EmergencyStop · PushButton · SignalTower
  interaction/   Interactable (registro global) · InteractionSystem (raios) · DesktopControls · Colliders
  vr/            VRSession · VRController · TeleportSystem (teleporte + snap-turn + fade)
  ui/            InfoPanel (displays de status em poste) · DesktopUI (HUD/menu) · DebugPanel · VRWristPanel · styles.css
  materials/     MaterialLibrary (materiais compartilhados) · textures (texturas procedurais em canvas)
  animation/     Tween (tarefas geradoras pausáveis, easing)
  systems/       StateManager · CellController (sequência demo) · TagRegistry · EventBus · Optimizer · AppContext
```

### Estados
- **Global** (`StateManager`): `RUNNING · STOPPED · WARNING · FAULT · MANUAL · EMERGENCY_STOP` — derivado de entradas como num CLP (emergência travada → falhas → manual → aviso de partida → marcha).
- **Carrossel**: `STOPPED · RUNNING · FAULT · MANUAL` · **Robô**: `IDLE · PICKING · MOVING · PLACING · FAULT · MANUAL`
- **Posição**: `EMPTY · OCCUPIED · LOADING · READY · MOVING · FAULT` · **Sensor**: `ACTIVE · INACTIVE · FAULT`

### Fluxo da demonstração (por célula, independente)
Caixa entra pela parede → correia → curva → roletes → acumulação → batente (S03) → robô pega, eleva, gira e deposita
no palete da estação do robô → palete completo → carrossel indexa 45° → palete completo que chega à estação de
**saída** é transferido pela cortina de luz até a área de retirada (empilhadeira simulada) → posição vazia que chega à
**entrada** recebe palete vazio do magazine → ciclo continua. Lotes alternados de SKU por palete (célula 01: SKU-A/SKU-C; célula 02: SKU-B).

### Integração futura (CLP / supervisório)
`TagRegistry` concentra as variáveis com nomes estáveis. No console do navegador:

```js
teknike.tags.list('C01-')            // estado das 8 posições do Carrossel 01, ângulo, ocupação...
teknike.tags.read('C02-P05.state')   // 'EMPTY' | 'OCCUPIED' | ...
teknike.tags.write('SYSTEM.cmd', 'ESTOP')   // START | STOP | RESET | ESTOP | MANUAL | AUTO
teknike.positions()                  // [{ id:'C01-P01', carousel:'C01', index:1, occupied, palletId, state }, ...]
teknike.snapshot()
```
Um driver (OPC UA / MQTT / WebSocket / ADS) só precisa ler/escrever tags — sem conhecer a cena.

### Sensores (IDs)
Célula 01: S01 entrada · S02 acumulação · S03 pega · S04 indexação · S05 porta · S06 cortina entrada · S07 cortina saída ·
S08 palete na retirada · S09 nível magazine · S10–S17 presença de palete P01–P08. Célula 02: S21–S37 (mesma ordem).

## Desempenho (otimizado para VR standalone)

| | Antes | Depois |
|---|---|---|
| Draw calls por vista (por olho) | 350 – 530 | **26 – 41** |
| Triângulos | ~100 k | ~81 k |
| Malhas na cena | ~850 | ~85 (36 fundidas + bancos) |
| Sombra em tempo real no VR | sim (PCF 2048) | **não** (sombra de contato pré-calculada no piso) |
| CPU por quadro (desktop) | — | ~1,1 ms (lógica 0,1 + matrizes 0,1 + bancos 0,02 + render 0,9) |

Técnicas (`src/systems/Batcher.js`, `src/systems/ProductBank.js`, `src/materials/LabelAtlas.js`):
- **Fusão estática global**: todas as peças de cor lisa viram UMA malha com cor e rugosidade/metalicidade por vértice; peças texturizadas, uma malha por material.
- **Skin rígido para peças móveis**: robôs, plataformas dos carrosséis, portas, cogumelos de emergência — 1 draw call por material para TODAS as peças móveis; a animação continua movendo os grupos originais (ossos).
- **Bancos instanciados**: paletes (1), caixas por SKU (3, inclusive soltas e na garra), LEDs/lâmpadas/botões (2–3). Envio à GPU só da faixa usada.
- **Atlas de rótulos**: todas as placas de texto em uma textura → 1 draw call.
- **Perfil `lite` no VR**: materiais Lambert, 2 luzes, sem sombra em tempo real, shaders pré-compilados no carregamento (sem travada ao entrar no VR). Ativado automaticamente ao entrar no VR e desde o início no navegador do Quest/Pico.
- **WebXR**: foveação fixa máxima (1.0), 72 Hz quando o aparelho permite, `?xrscale=0.8` reduz a resolução em aparelhos mais fracos.
- **Sem lixo por quadro**: laços sem closures, buffers reutilizados; telas (IHM, painel de informações, pulso) só redesenham quando o conteúdo muda e a IHM só atualiza com o usuário a menos de 9 m.
- Matrizes de mundo atualizadas uma única vez por quadro.

Parâmetros de URL: `?debug` (painel de desempenho) · `?quality=lite` / `?quality=standard` · `?xrscale=0.8`.
No console: `teknike.bench()` mede draw calls/triângulos em 5 pontos de vista; `teknike.profile('lite')` ou `teknike.profile('standard')` troca o perfil.

## Limitações atuais (BETA)
- **A imagem da planta não foi recebida**: o layout em `src/config/cellLayout.js` segue a descrição textual
  (2 carrosséis centrais, mezanino e sorter ao fundo/direita). Use T + P para calibrar quando a planta existir.
- A garra de camada é um modelo próprio no estilo da oficial (a oficial pega 3 caixas; a da célula real é do tamanho do palete).
- O carrossel oficial de 12 estações é adaptado para 8 por remapeamento angular: as estações ficam ~1,5× mais largas que no CAD.
- Dimensões marcadas como “estimado” em `industrialConfig.js` / `cellLayout.js` não são dados oficiais de engenharia.
- IK analítica simplificada (sem limites reais de junta, sem detecção de colisão); padrão de camada único (2 × 4, sem intertravamento).
- O fluxo de caixas é limitado pela entrada do sorter (~0,85 cx/s): cada robô aguarda camada ~30% do tempo.
- Sem física; a sequência é demonstrativa, não a lógica real do CLP.
- Não testado num óculos real nesta versão (validação em Chrome desktop e emulação); conforto e desempenho no Quest precisam ser medidos.

## Próximos passos recomendados
1. Aplicar a planta oficial em `cellLayout.js` (posições, orientação, transportadores, corredores) e validar medidas.
2. Confirmar com engenharia: altura real do sorter/mezanino, padrão de camada e dimensões da garra de camada.
3. Medir no Quest real com o OVR Metrics Tool (GPU/CPU por quadro) e ajustar `xrscale`/foveação conforme o resultado.
4. Driver de tags (OPC UA/MQTT/ADS TwinCAT) lendo estados reais das 16 posições.
5. Mosaicos de paletização reais por SKU (camadas intertravadas), filme stretch, etiquetas.
6. Modos de treinamento (procedimentos de bloqueio, rearme) e manutenção.
