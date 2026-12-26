// worker.js: the story's player, off the page's own thread. lander.js starts it and hands it the canvas.
// Everything the player goes on to load is named here as well, so it is all asked for in one go and not a file at a time down the chain:
// the first screen's coins wait on this.
import "/starfish/glyph/engine.js?cb=4917db72";
import "/lander/clock.js?cb=223362fc";
import "/starfish/glyph/coins.js?cb=d51ff185";
import "/starfish/glyph/starfish.js?cb=fc332d02";
import "/lander/coin-solid.js?cb=0e2f3ed0";
import "/lander/scene.js?cb=ff70881d";
import { handle, report } from "/lander/player.js?cb=3bf9c07e";

onmessage = (e) => { if (e.data === "report") postMessage(report()); else handle(e.data); };
postMessage("ready");
