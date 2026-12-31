// worker.js: the glyph pictures' player, off the page's own thread. glyphs.js starts it and hands it the canvases.
import { handle, listen } from "/starfish/glyph/player.js?cb=cfbc39c2";
// Everything the player reaches, named here as well: a worker finds its modules one layer of imports at a time, a round trip for each
// layer, and the starfish at the top of the page waited for four of them. Named here they are all asked for at once.
import "/starfish/glyph/engine.js?cb=f8e63795";
import "/starfish/glyph/feed.js?cb=7877b7a3";
import "/starfish/glyph/story.js?cb=83b48d00";
import "/starfish/glyph/starfish.js?cb=a3bfa6bd";
import "/starfish/glyph/coins.js?cb=d51ff185";
import "/starfish/glyph/curve.js?cb=db25d580";
import "/starfish/glyph/locks.js?cb=dae64453";
import "/starfish/glyph/water.js?cb=7ed6cd65";
import "/starfish/glyph/chapters.js?cb=b73306a4";

listen((msg) => postMessage(msg));
onmessage = (e) => handle(e.data);
postMessage("ready");
