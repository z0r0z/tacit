// worker.js: the story's player, off the page's own thread. lander.js starts it and hands it the canvas.
import { handle, report } from "/lander/player.js?cb=4365d30b";

onmessage = (e) => { if (e.data === "report") postMessage(report()); else handle(e.data); };
postMessage("ready");
