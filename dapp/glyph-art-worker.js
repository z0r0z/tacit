// glyph-art-worker.js: the small glyph pictures' player, off the page's own thread. glyph-art-start.js starts it and hands it the canvases.
// Everything the player goes on to load is named here as well, so it is all asked for at once and not a file at a time down the chain.
import '/starfish/glyph/engine.js?cb=4917db72';
import '/starfish/glyph/starfish.js?cb=fc332d02';
import '/starfish/glyph/coins.js?cb=d51ff185';
import '/lander/coin-solid.js?cb=0e2f3ed0';
import { handle, listen } from '/glyph-art.js?cb=b269bc6e';

listen((msg) => postMessage(msg));
onmessage = (e) => handle(e.data);
postMessage('ready');
