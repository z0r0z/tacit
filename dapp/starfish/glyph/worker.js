// worker.js: the glyph pictures' player, off the page's own thread. glyphs.js starts it and hands it the canvases.
import { handle, listen } from "/starfish/glyph/player.js?cb=1bba459d";
// Everything the player reaches, named here as well: a worker finds its modules one layer of imports at a time, a round trip for each
// layer, and the starfish at the top of the page waited for four of them. Named here they are all asked for at once.
import "/starfish/glyph/engine.js?cb=a031f1ae";
import "/starfish/glyph/feed.js?cb=00c2ee42";
import "/starfish/glyph/story.js?cb=1935edcf";
import "/starfish/glyph/starfish.js?cb=bdfbe27c";
import "/starfish/glyph/coins.js?cb=d51ff185";
import "/starfish/glyph/curve.js?cb=4882e27a";
import "/starfish/glyph/locks.js?cb=c4db6c41";
import "/starfish/glyph/water.js?cb=19335cef";
import "/starfish/glyph/chapters.js?cb=b73306a4";

listen((msg) => postMessage(msg));
onmessage = (e) => handle(e.data);
postMessage("ready");
