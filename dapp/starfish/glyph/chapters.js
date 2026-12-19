// chapters.js: the story's timing that the page needs without the story itself. glyphs.js reads which
// stretch of the story belongs to which part of the page (and the still for each, under reduced motion)
// from here, so the page's own thread never loads the stage or the clips: those run in the player's worker.
// story.js takes the same numbers from here, so the two can never disagree.

export const H = 3.8;                               // how long the announcement holds everything after it back
export const DUST = [10.0, 12.0];                   // 2. dust, block, locks
export const LEAVE = [19.3, 20.7];
export const DIVE = [29.6, 31.4];                   // 4. the exit
export const OUT = [37.6, 39.4];                    // 5. the end
export const LAND = { fall: [40.5, 41.1], shown: [40.3, 43.6] };   // 5 (on). a block lands on it
export const CRUMBLE = [44.1, 46.2], GROW = [46.8, 49.2];          // 6. an arm crumbles and grows back
export const SINK = [49.8, 51.8], PAYS = 51.8, PAYS_T = 9;         // 7. the pool rises over it, and the blocks pay into it
export const END = PAYS + PAYS_T;                   // on the later clock; the story is END + H long

/** For where nothing may move: one frame for each part, that says it best. */
export const STILLS = [11.6, 21.0, 30.2, 39.6, LAND.fall[1] + H + 0.6, GROW[1] + H - 0.3, END + H - 0.2];
/** The stretch of the story (its own clock, seconds) each part of the page plays, in order. */
// each part's stretch begins as its scene begins: the dust; the water; the dive; the pool falling away; the arm crumbling; the water rising
export const CHAPTERS = [[0, DUST[0] + H], [DUST[0] + H, LEAVE[1] + H], [LEAVE[1] + H, DIVE[0] + H], [DIVE[0] + H, OUT[0] + H], [OUT[0] + H, CRUMBLE[0] + H - 0.2], [CRUMBLE[0] + H - 0.2, SINK[0] + H + 0.2], [SINK[0] + H + 0.2, END + H]];
