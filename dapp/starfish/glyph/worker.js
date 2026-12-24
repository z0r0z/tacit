// worker.js: the glyph pictures' player, off the page's own thread. glyphs.js starts it and hands it the canvases.
import { handle, listen } from "/starfish/glyph/player.js?cb=4010b597";
// Everything the player reaches, named here as well: a worker finds its modules one layer of imports at a time, a round trip for each
// layer, and the starfish at the top of the page waited for four of them. Named here they are all asked for at once.
import "/starfish/glyph/engine.js?cb=ab298180";
import "/starfish/glyph/feed.js?cb=12870cdd";
import "/starfish/glyph/story.js?cb=917c9f2a";
import "/starfish/glyph/starfish.js?cb=29820fb3";
import "/starfish/glyph/coins.js?cb=d51ff185";
import "/starfish/glyph/curve.js?cb=32e0bcd3";
import "/starfish/glyph/locks.js?cb=4336f587";
import "/starfish/glyph/water.js?cb=b14855b7";
import "/starfish/glyph/chapters.js?cb=b73306a4";

listen((msg) => postMessage(msg));
onmessage = (e) => handle(e.data);
postMessage("ready");
