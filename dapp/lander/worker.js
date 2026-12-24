// worker.js: the story's player, off the page's own thread. lander.js starts it and hands it the canvas.
// Everything the player goes on to load is named here as well, so it is all asked for in one go and not a file at a time down the chain:
// the first screen's coins wait on this.
import "/starfish/glyph/engine.js?cb=ab298180";
import "/lander/clock.js?cb=223362fc";
import "/starfish/glyph/coins.js?cb=d51ff185";
import "/starfish/glyph/starfish.js?cb=29820fb3";
import "/lander/coin-solid.js?cb=ac633d01";
import "/lander/scene.js?cb=eb2c8548";
import { handle, report } from "/lander/player.js?cb=ac9d61bb";

onmessage = (e) => { if (e.data === "report") postMessage(report()); else handle(e.data); };
postMessage("ready");
