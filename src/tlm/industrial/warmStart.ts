import type * as THREE from 'three'
import type { LayoutTransport } from './transport'
import type { PalletizingSimulation } from './simulation'

/** Tempo simulado antes de mostrar a linha (s): esteiras já cheias e o mosaico formando camada. */
export const WARM_SECONDS = 40

/**
 * Início adiantado da simulação: em vez de começar com tudo vazio (e esperar minutos o carrossel encher), a linha
 * já abre em regime: paletes carregados no carrossel (um cheio saindo para a Robopac) e as esteiras com caixas.
 * Roda WARM_SECONDS de simulação de uma vez, sem desenhar (≈1 s), em passos iguais aos do 1×.
 */
export function warmStart(scene: THREE.Object3D, sim: LayoutTransport, palletSim?: PalletizingSimulation, seconds = WARM_SECONDS) {
  palletSim?.prefill()
  for (let t = 0; t < seconds - 1e-9; t += 0.1) {
    scene.updateMatrixWorld()
    sim.step(0.1)
    palletSim?.step(0.1)
  }
}
