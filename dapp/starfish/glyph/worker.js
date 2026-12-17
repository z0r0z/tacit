// worker.js: the glyph pictures' player, off the page's own thread. glyphs.js starts it and hands it the canvases.
import { handle, listen } from "/starfish/glyph/player.js?cb=9e6173f8";

listen((msg) => postMessage(msg));
onmessage = (e) => handle(e.data);
postMessage("ready");
