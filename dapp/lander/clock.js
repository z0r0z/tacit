// clock.js: the story's clock. How the way down the page is read as time: by the scene and its player, and by the page for its keys.
const TAU = Math.PI * 2;

export const STEP = 4, PARTS = 6, T = STEP * PARTS;
/** The clock starts this long before the first part: the coin is already turning as the section scrolls in. */
export const LEAD = 1.5;
/** ...and runs on this long after the last one, while the section scrolls away. */
export const TAIL = 1.2;
/** Where the clock is, v (0..1) of the way down: quick where one part turns into the next, slow where its picture has landed and is read. */
export function clockAt(v) {
  const x = Math.min(PARTS - 1e-9, Math.max(0, v * PARTS)), k = Math.floor(x), u = x - k;
  return STEP * (k + u + 0.1 * (Math.sin(TAU * (u - 0.22)) + Math.sin(TAU * 0.22)));
}
/** For where nothing may move: one frame for each part. */
export const STILLS = [3.0, 7.75, 10.3, 15.6, 19.75, 23.8];
