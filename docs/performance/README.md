Medi??es de desempenho ? VibraFoods3D

Coleta em Chrome headless com GPU real NVIDIA GTX 1650, viewport 1424 ? 905, pixel ratio 1, c?mera de spawn em [8.6, 1.65, -7.8], sem movimentar o observador. Cache HTTP desabilitado nas tr?s execu??es. Cada coleta cobre pelo menos 120 segundos de simula??o em passos de 1/72 s. Nenhuma coleta for?a GC. Os JSONs guardam contadores, mem?ria, etapas do carregamento e estados inicial/final.

| Perfil / execu??o | Carga total (ms) | Tri?ngulos/quadro | Calls/quadro | simStep m?dio (ms) | render m?dio (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| standard / before | 10358 | 1,012,687 | 261.4 | 0.713 | 2.992 |
| standard / after-standard | 4827 | 971,648 | 238.4 | 0.503 | 2.474 |
| lite / after-lite | 5444 | 331,098 | 146.2 | 0.560 | 2.170 |

O tempo de render ? a dura??o JavaScript da chamada principal renderer.render, incluindo esperas s?ncronas do driver; n?o ? uma medi??o por timer GPU. Tri?ngulos e calls s?o a m?dia de renderer.info.render ap?s essa chamada, incluindo sua passada de sombras. As passadas auxiliares dos monitores s?o separadas. O valor total de carregamento vem do log [CARREGAMENTO], com os valores de cada etapa preservados integralmente nos JSONs.

| Mem?ria | Antes standard | Depois standard | Depois lite |
| --- | ---: | ---: | ---: |
| JS usada no in?cio (MiB) | 696.8 | 433.0 | 625.7 |
| JS usada no fim (MiB) | 163.9 | 177.2 | 178.7 |
| JS reservada no fim (MiB) | 276.2 | 234.0 | 324.6 |
| Geometrias registradas na GPU | 572 | 432 | 425 |
| Texturas registradas na GPU | 44 | 31 | 27 |

performance.memory.usedJSHeapSize ? uma amostra sujeita ao momento do GC: a amostra final subiu 13.3 MiB, enquanto a amostra inicial e a reserva final ca?ram. renderer.info.memory informa contagens de recursos, n?o bytes da VRAM.

Mudan?as aplicadas: indexa??o num?rica com equival?ncia ? regra anterior de v?rtices, normais e UVs; trabalho do worker sobreposto ? prepara??o; divis?o espacial de tri?ngulos inteiros e agrupamento global de lotes opacos com at? 2048 tri?ngulos por material/sombra; bounds dos ossos recalculados quando suas matrizes mudam; caches de segmentos, dist?ncias de piso, pegadas e extens?es; menos arrays tempor?rios no transporte; WeakSet para caixas j? processadas pelas m?quinas; carregamento paralelo dos GLBs; prepara??o com pausas curtas para a UI; editor, cotas e marcadores preparados sob demanda. Monitores fora do campo de vis?o suspendem as c?meras auxiliares; todas as quatro imagens s?o atualizadas imediatamente quando as telas entram na vis?o.

N?o foram alterados os limites de spawn, rotas, velocidades, mosaicos, tempos de rob?s/carross?is/envolvedora, resolu??o de sombras, texturas nem configura??es de framebuffer/foveation. O perfil lite j? desativava sombras e usava a configura??o existente de foveation 1.0 / 72 Hz no Quest. A coleta lite foi feita no PC; n?o h? medi??o em um Meta Quest f?sico.

Para repetir, inicie o Vite HTTP na porta 5174 e um Chrome separado com --remote-debugging-port=9227 (mantenha o mesmo tamanho de janela). Execute node scripts/benchmark-performance.mjs meu-teste http://localhost:5174/; para lite, use a URL http://localhost:5174/?quality=lite. N?o edite arquivos durante a coleta: o HMR pode reiniciar a p?gina. O script injeta a instrumenta??o pelo protocolo do console e salva os resultados nesta pasta; ela n?o entra no app publicado.

Valida??o: node scripts/test-performance-invariants.mjs passou 10.531 verifica??es. No navegador passaram mais 422 verifica??es de monitores/CCTV, editor, cotas, perfis, pega/solta e E duplo, preenchimento/troca dos dois paletes e pega de caixas andando no in?cio/meio do trecho final. Ap?s 8.654 passos, o estado de transporte (incluindo cada caixa, posi??o, orienta??o, rota e contadores) ? exatamente igual ao original: tr?s camadas por rob?, um palete produzido por c?lula e tr?s paletes envolvidos. Os fingerprints est?o em validation.json. Build aprovado e as coletas de dois minutos n?o registraram erros no console.
