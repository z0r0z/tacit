// worker.js: the glyph pictures' player, off the page's own thread. glyphs.js starts it and hands it the canvases.
import { handle, listen } from "/starfish/glyph/player.js?cb=6191f7f8";
// Everything the player reaches, named here as well: a worker finds its modules one layer of imports at a time, a round trip for each
// layer, and the starfish at the top of the page waited for four of them. Named here they are all asked for at once.
import "/starfish/glyph/engine.js?cb=22321540";
import "/starfish/glyph/feed.js?cb=e3ea7a56";
import "/starfish/glyph/story.js?cb=67f4aba3";
import "/starfish/glyph/starfish.js?cb=4866ea7d";
import "/starfish/glyph/coins.js?cb=d51ff185";
import "/starfish/glyph/curve.js?cb=46dd17dd";
import "/starfish/glyph/locks.js?cb=d0ce3490";
import "/starfish/glyph/water.js?cb=0ab3c8c6";
import "/starfish/glyph/chapters.js?cb=b73306a4";

listen((msg) => postMessage(msg));
onmessage = (e) => handle(e.data);
postMessage("ready");
