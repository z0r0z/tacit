// worker.js: the glyph pictures' player, off the page's own thread. glyphs.js starts it and hands it the canvases.
import { handle, listen } from "/starfish/glyph/player.js?cb=de1a0251";
// Everything the player reaches, named here as well: a worker finds its modules one layer of imports at a time, a round trip for each
// layer, and the starfish at the top of the page waited for four of them. Named here they are all asked for at once.
import "/starfish/glyph/engine.js?cb=4917db72";
import "/starfish/glyph/feed.js?cb=d1f2fb18";
import "/starfish/glyph/story.js?cb=a781e8d5";
import "/starfish/glyph/starfish.js?cb=fc332d02";
import "/starfish/glyph/coins.js?cb=d51ff185";
import "/starfish/glyph/curve.js?cb=23a109cc";
import "/starfish/glyph/locks.js?cb=da96fa97";
import "/starfish/glyph/water.js?cb=42bd5e32";
import "/starfish/glyph/chapters.js?cb=b73306a4";

listen((msg) => postMessage(msg));
onmessage = (e) => handle(e.data);
postMessage("ready");
