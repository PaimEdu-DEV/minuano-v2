# Revisão de circulação

## Restauração das alimentações das embaladoras

Esta rodada substitui a remoção de F2/F3/AUX descrita abaixo. A MESA voltou a ser de roletes, com desvio em rodízio conforme a ocupação de F2, F3 e AUX; parte das caixas continua ao sorter. M2/M3 recebem exclusivamente pelos alimentadores, sem fontes independentes. AUX acumula até seu batente final; quando cheia, deixa de pedir caixas. Pórticos evitam máquinas, escadas e os corredores reservados.

As três descidas são contínuas pelo comprimento completo do percurso, incluindo curvas helicoidais, sem rampas duplicadas ou taliscas. F3 usa correia rugosa texturizada. Com os extremos fornecidos, as inclinações de centro são F2 **17,0°**, F3 **29,6°** e AUX **22,1°**; os valores aproximados de 15°/19° não cabem exatamente nesses comprimentos. F3 fica abaixo do limite de 35°.

Teste curto em `scripts/vibra-feeds.mjs`: uma caixa por alimentador, três seguindo ao sorter, recebimento em M2/M3 e parada física da caixa AUX antes do batente. Resultado em `docs/vibra-feeds.json`. Foram preservadas as alterações do usuário nas docas removidas, no extremo de GF-DISPATCH (X=−6,30), nas aberturas GIRO-GARRA e em DesktopUI.

## Revisão de curvas e colisores

As correias, perfis laterais e tubos das curvas usam malhas contínuas indexadas, com pelo menos 24 divisões por arco e junções tangentes nas retas. Pés ficam nos trechos retos. O teste geométrico confirmou uma superfície fechada, com cada aresta compartilhada por duas faces.

F2, F3 e AUX foram removidas da configuração aplicada, inclusive suas descidas. A MESA agora é uma correia reta entre a L1 e o sorter. M2/M3 geram caixas na entrada, sem ligação com a MESA.

**K** alterna todos os colisores ativos em vermelho, incluindo níveis elevados. Transportadores, máquinas, galpão e mezanino geram suas projeções de colisão a partir dos triângulos da própria geometria, recortados à altura do corpo; curvas usam polígonos, sem preencher o canto vazio de um AABB. As caixas amostradas das esteiras foram retiradas. Há índice espacial para as consultas de caminhada.

As chegadas das escadas têm patamar nivelado e abertura de guarda-corpo na largura da escada; a zebra fica centralizada no pé. Os apoios evitam uma margem maior junto às escadas. O piso **checkerPlate alterado pelo usuário foi preservado**.

Teste curto de 60 s: fontes M2/M3 ativas, nove pulmões recebendo/liberando, debug K funcional e 24 destinos acessíveis. Nenhuma imagem gerada. O relatório atual é `docs/vibra-reachability.json`.

Esta revisão substitui os trechos anteriores sobre taliscas, cercas individuais, dimensões do galpão e posição das escadas.

- Galpão ampliado 4 m a leste; norte/sul também ampliados para circulação e patamares. Parede oeste e docas mantidas.
- Cercamento externo contínuo das duas células, com duas portas intertravadas; magazines e saídas de paletes ficam dentro do perímetro.
- Removidos bonecos, colisores que preenchiam escadas e colisores das portas seccionais abertas. Paredes diagonais têm colisores curtos junto à geometria.
- Passarelas ampliadas, pontes contínuas e guarda-corpos nas bordas. Três escadas ligam o piso às passarelas, com aberturas nos patamares. Colunas sob vigas, em malha de 6 m, excluindo escadas, equipamentos e áreas de operação manual.
- Transportadores de correia escura lisa, inclusive rampas; roletes apenas em DIST/MESA. Nove saídas pop-up usam as rodas do sorter original. Cada pulmão retém caixas e libera para SPINE.
- Reserva de passagem dá prioridade à caixa da frente, evitando bloqueio pela caixa de trás. Garras de cortina são o padrão; troca continua disponível.

`node scripts/vibra-walk.mjs` exige o servidor HTTP na porta 5174 e Playwright. Não salva imagens: percorre a grade de 0,25 m desde o spawn usando o mesmo resolvedor e raio de 0,28 m da caminhada. Verifica teleportes, pés/patamares das escadas, mezaninos, portas das células, sala e postos manuais. Faz somente 60 s de simulação para confirmar entrada pelo sorter e saída nos nove pulmões.

Resultado em `docs/vibra-reachability.json`: 24 destinos acessíveis; nenhum inacessível. Os relatórios AABB e as capturas de revisões anteriores não foram atualizados nesta revisão.

No console: `teknike.app.checkReachability()`. A verificação não depende de teletransporte nem atravessa portas de segurança fechadas; testa aproximação externa das portas. A sala conserva sua porta automática.
