import { configureVibra } from './vibraLayout.js';
import { cellLayout as L } from './cellLayout.js';
import { industrialConfig } from './industrialConfig.js';

// Fixed plant. Legacy URL/storage values never change the number of cells, floors or exits.
export const PLANT = { min: 2, max: 2 };
export const FLOORS = { min: 1, max: 1 };
export const EXITS = { min: 2, max: 2 };
export const plantCells = 2;
export const plantFloorSetting = 1;
export const plantFloorCount = 1;
export const plantExitSetting = 2;
export const plantExitCount = 2;
export const plantFloors = () => 1;
export const floorsFor = () => 1;
export const exitsFor = () => 2;
export const EXIT_DZ = 0;
export const SCOOP_SHIFT = 1;
export const LAYOUT_TOOLS = new Set(['GC-01']);
export const saveFloorSetting = () => {};
export const saveExitSetting = () => {};
export const exitGroups = () => [{ first: 0, count: 1, back: 0 }, { first: 1, count: 1, back: 0 }];
export const applyPlantCells = () => location.reload();

const encodeTools = (m) => Object.entries(m).map(([c, t]) => `${c}:${t}`).join(',');
function readTools() {
  let v = new URLSearchParams(location.search).get('garras');
  if (v === null) try { v = localStorage.getItem('tk.garras'); } catch { /* sem armazenamento */ }
  const m = {CELL01:'GC-01',CELL02:'GC-01'};
  for (const p of (v ?? '').split(',')) {
    const [c, t] = p.split(':');
    if (/^CELL\d\d$/.test(c ?? '') && t) m[c] = t;
  }
  return m;
}
export const plantTools = readTools();
/** Garras como estavam ao abrir a página (o espelho VR confere com as do óculos). */
export const plantToolsAtLoad = encodeTools(plantTools);
/** Guarda a atribuição (navegador + endereço da página: sobrevive à troca da quantidade de células). */
export function saveTools(map) {
  Object.assign(plantTools, map);
  const v = encodeTools(plantTools);
  try { localStorage.setItem('tk.garras', v); } catch { /* sem armazenamento */ }
  const u = new URL(location.href);
  u.searchParams.set('garras', v);
  history.replaceState(null, '', u.toString());
}


export function applyPlantLayout() {
  if (L.plantApplied) return;
  L.plantApplied = 2;
  configureVibra(L, plantTools);
  industrialConfig.carousels.count = industrialConfig.robots.count = 2;
  industrialConfig.carousels.totalPalletPositions = 16;
}
