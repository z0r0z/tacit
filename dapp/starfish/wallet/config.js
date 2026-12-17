// The move of TAC from the Tacit chain (V1) into Starfish beta is drawn for everyone only when this is true. Until then a browser with
// localStorage['tacit-starfish-move'] = '1' sees it, for trying it first.
export const MOVE_TO_BETA_OPEN = true;
export const TORNADO_OPEN = false;
export const tornadoOpen = () => { if (TORNADO_OPEN) return true; try { return new URL(globalThis.location.href).searchParams.get('move') === 'tornado'; } catch { return false; } };
export const moveOpen = () => { if (MOVE_TO_BETA_OPEN) return true; try { return globalThis.localStorage?.getItem('tacit-starfish-move') === '1'; } catch { return false; } };
