# Vibra Foods — Sete Lagoas / DWG v2

Abra com `npm run dev` em **https://localhost:5173**. Para desktop HTTP: `npm run dev:http`, **http://localhost:5174**. As dependências já estão instaladas.

## Layout aplicado

O JSON v2 em `docs/vibra-layout.json` é preservado. `src/config/vibraLayout.js` configura o galpão em L, células, mesas, sala SE, mezaninos, escadas e teleportes. `src/config/vibraRoutes.js` concentra as adaptações de percurso necessárias para rampas viáveis.

- Galpão de 8 m com tesouras/terças reaproveitadas de `Building`, dois vãos de cobertura e três docas a 45°, com portas seccionais abertas e niveladoras. Não são montadas salas vizinhas. Pilares conflitantes com equipamentos são retirados da montagem.
- Piso epóxi claro e uniforme, faixas amarelas nas células. A planta aparece somente como debug pela tecla **P**, desligada na abertura.
- `MZ-ROBOS` e `MZ-DIST`: piso gradeado a 2,70 m, perfis HEB, guarda-corpos interrompidos nas passagens de transportadores, duas escadas e pontes das mesas. Os trechos externos usam pórticos; pernas evitam equipamentos e não se duplicam nas junções.
- Esteiras HIGH a 3,30 m e FLOOR a 0,90 m. ALIM-A/B iniciam a 4,60 m e alimentam ALIM independentemente. `HeightProfile` interpola apenas nas retas; curvas circulares ficam em nível. Rampas têm correias com taliscas. Caixas acompanham a normal da rampa, preservam a orientação horizontal nas curvas e usam o `BoxTraffic` original.
- M1/M2/M3 mantêm as dimensões do JSON, estrutura de perfis, janelas, carenagem neutra com faixa azul, IHM e torre. O transporte interno fica visível a 0,90 m.
- Dois carrosséis oficiais com oito posições, centros originais, envelope radial de 2,65 m, robôs em escala original nas colunas centrais e mesas de camada a 3,30 m nas pontes oeste. A mesa C02 avança 0,24 m em X; com cortina, as mesas e pontes avançam para X=0,25/0,65 m para respeitar o alcance da ferramenta. Saídas de paletes retas a leste, até X=7,35 m; magazines também a leste.
- PM-01/PM-02 na L1 baixa: dois paletes por posto, operador entre a esteira e os paletes. A classe original `RejectStation` fornece pegar/colocar por **E**, gatilho/grip VR e operador automático; IDs independentes permitem coexistência dos postos.
- ControlRoom na área SE do JSON, com supervisório e câmeras; uma IHM externa junto à porta de cada célula, torre e quadros compactos junto às cercas. Dez teleportes, incluindo os mezaninos.

## Ajustes necessários ao DWG

As âncoras originais de F3, M2-OUT, M3-OUT e AUX não fornecem reta suficiente para vencer 2,40 m com limite de 30° e curvas em nível. O código lança erro se um perfil exceder esse limite.

- **F3** deriva diretamente da chegada da L1 em (6,12; −10,40). A rampa segue a leste até X=6,75 e desce antes de cruzar sob a L1; o retorno baixo passa por X=5,20 até a entrada da M3. Compartilha o módulo superior de transferência com AUX.
- **M2-OUT/M3-OUT** passam sob ALIM no nível baixo e sobem nas retas oeste, respectivamente X=−5,42 e −4,73. O trecho transversal de M3-OUT fica em Z=−0,25 para garantir a folga vertical em ALIM e afastar a curva de M2-OUT, cujo raio é ajustado para 0,35 m.
- **AUX** atinge 0,90 m no extremo sul, em vez da âncora intermediária curta.
- **GF-01** recebe SPINE e as saídas M2/M3 a 3,30 m. A expedição usa uma rampa adicional, via X=−3,00 / Z=−18,65, até a doca de 1,20 m, passando sob os retornos; parte das caixas segue por RECIRC.

Esses desvios são explícitos e não reescrevem o JSON. O fluxo é uma demonstração de roteamento e acumulação; não representa cadência industrial medida.

## O que foi retirado

A expansão de células/andares/saídas continua bloqueada, inclusive por URL. As esteiras antigas, sorter, oito entradas e merge originais não são montados. O pavilhão retangular original foi substituído pelo galpão em L. O decalque permanente do piso e os pilares isolados da revisão anterior foram removidos. Mezaninos e paletização manual retornaram conforme o briefing v2.

## Validação e imagens

`node scripts/check-vibra-layout.mjs` verifica pontas, raios internos positivos, largura de acúmulo, curvas em nível e inclinações até 30° nas rotas resolvidas. `npm run build` compila a aplicação.

`scripts/vibra-smoke.mjs` simula 20 minutos e verifica tráfego sem sobreposição nas amostras, altura das caixas, duas fontes ativas, F2/F3, nove DIST, expedição/recirculação, indexação, paletes completos das células e dos postos manuais, alcance IK, porta intertravada, teleportes e bloqueio de expansão. `GARRAS=1` usa as duas garras de cortina. Requer Playwright disponível; `PLAYWRIGHT_MODULE` aceita o endereço do módulo instalado. Hardware WebXR não foi ensaiado nesta revisão.

A auditoria automática em desenvolvimento fica no console: **`teknike.auditLayout()`**. Mede AABBs em X/Y/Z antes da fusão estática, subdivide vigas inclinadas e trechos de esteira e identifica interfaces de processo/apoio. Cruzamentos em alturas distintas exigem **0,60 m livres**, além do envelope de produto. As interfaces intencionais são listadas separadamente. Não verifica volume varrido dos robôs ou dimensionamento estrutural.

Relatório: `docs/vibra-layout-audit.json`. Capturas geradas por `scripts/vibra-review.mjs`:

Resultado da revisão v2: **177 entidades, nenhum conflito restante detectado**, sete cruzamentos em altura com folgas entre 0,601 e 1,800 m, dez teleportes válidos e transferências sem salto de altura. As simulações de 20 minutos com vácuo e cortina produziram paletes em ambas as células e em PM-01/PM-02, com entradas ALIM-A/B e desvios F2/F3 ativos. A abertura mobile também passou; o build de produção compilou.

- `docs/vibra-topo-revisado.png`
- `docs/vibra-celulas-perspectiva.png`
- `docs/vibra-distribuicao-perspectiva.png`

Os modelos e controles oficiais, cinemática, ciclo de paletização, troca de garras, segurança e modos desktop/mobile/VR continuam no clone. O manual original está em `docs/FABRICA-VIRTUAL-REFERENCIA.md`.
