/**
 * Perfil de qualidade decidido no carregamento (mesma regra do Vibra):
 * headset standalone (Quest/Pico) ou celular → 'lite' (Lambert, sem sombra, geometria leve); ?quality=lite|standard força.
 */
const QUALITY = new URLSearchParams(globalThis.location?.search ?? '').get('quality');
export const HEADSET = /OculusBrowser|Quest|Pico|Wolvic/i.test(globalThis.navigator?.userAgent ?? '');
export const MOBILE = !HEADSET && !!globalThis.matchMedia?.('(pointer: coarse)').matches;
export const LITE = QUALITY === 'lite' || (QUALITY !== 'standard' && (HEADSET || MOBILE));
