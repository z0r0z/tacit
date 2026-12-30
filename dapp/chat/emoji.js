// The picker's own list (a phone's or desktop's emoji keyboard works too, and any emoji may be posted). "glyph name name…", searched by name.
const GROUPS = {
  'Crypto': '🚀 rocket moon launch|🌕 full_moon moon|🌘 moon_dim|💎 gem diamond hands|🙌 raised_hands|🤲 palms|🐂 ox bull|🐻 bear|🐳 whale|🦐 shrimp|🐸 frog pepe|🐶 dog doge|🦍 ape gorilla|🧟 zombie zombi|👾 invader zorg|⭐ star starfish|🪙 coin|💰 money_bag|💸 money_wings|💵 dollar|🔥 fire burn|📈 chart_up pump|📉 chart_down dump|📊 bar_chart|🔒 lock private|🔓 unlock|🔑 key|🛡️ shield|⛏️ pick mine|⚡ zap lightning|⛽ gas fuel|🧱 brick block|🔗 link chain|🌉 bridge|🤝 handshake deal|🫡 salute gm|🕶️ sunglasses|🥷 ninja|🤫 shush tacit|🌊 wave tide|🐙 octopus|🎯 target|🏦 bank|🧪 test_tube|🛠️ tools build|🏗️ construction|🗳️ ballot vote|🏆 trophy|👑 crown|🎁 gift',
  'Faces': '😀 grinning|😃 smiley|😄 smile|😁 grin|😆 laughing|😅 sweat_smile|🤣 rofl|😂 joy lol|🙂 slight_smile|🙃 upside_down|😉 wink|😊 blush|😇 innocent|🥰 hearts_face|😍 heart_eyes|🤩 star_struck|😘 kiss|😋 yum|😛 tongue|😜 wink_tongue|🤪 zany|🤑 money_face|🤗 hug|🤭 hand_over_mouth|🤔 thinking hmm|🤐 zipper_mouth|🤨 raised_eyebrow|😐 neutral|😑 expressionless|😶 no_mouth|😏 smirk|😒 unamused|🙄 eye_roll|😬 grimace|😮‍💨 exhale|😌 relieved|😔 pensive|😪 sleepy|😴 sleeping|😷 mask|🤒 sick|🤢 nauseated|🤮 vomit|🥵 hot|🥶 cold|🥴 woozy|🤯 mind_blown|🤠 cowboy|🥳 party|😎 cool|🤓 nerd|🧐 monocle|😕 confused|🫤 diagonal_mouth|😟 worried|😮 open_mouth|😲 astonished|😳 flushed|🥺 pleading|🥹 holding_tears|😨 fearful|😰 anxious|😢 cry|😭 sob|😱 scream|😤 huff|😡 rage angry|🤬 swear|😈 devil|💀 skull dead|☠️ crossbones|💩 poop|🤡 clown|👻 ghost|👽 alien|🤖 robot|🫠 melting|🫣 peeking|🫥 dotted',
  'Hands': '👍 thumbsup plus_one|👎 thumbsdown|👌 ok_hand|🤌 pinched|🤏 pinch|✌️ peace|🤞 fingers_crossed|🤟 love_you|🤘 rock|🤙 call_me|👈 point_left|👉 point_right|👆 point_up|👇 point_down|✋ raised_hand|👋 wave hello|👏 clap|🫶 heart_hands|🙏 pray thanks|✍️ writing|💪 muscle strong|🧠 brain|👀 eyes look|👁️ eye|🫵 you|🤷 shrug|🤦 facepalm|🙇 bow|🏃 run|🕺 dance|💃 dancer',
  'Things': '❤️ heart|🧡 orange_heart|💛 yellow_heart|💚 green_heart|💙 blue_heart|💜 purple_heart|🖤 black_heart|🤍 white_heart|💔 broken_heart|💯 hundred|✅ check yes|❌ cross no|⚠️ warning|❓ question|❗ exclamation|✨ sparkles|🎉 tada|🎊 confetti|🍾 champagne|🍻 beers|☕ coffee|🍕 pizza|🌮 taco|🍿 popcorn|🌹 rose|🌱 seedling|🌍 earth|☀️ sun|🌈 rainbow|❄️ snow|💡 idea bulb|🔔 bell|📌 pin|📎 clip|📝 memo|🖼️ picture|💻 laptop|📱 phone|⏳ hourglass|⏰ alarm|🐛 bug|🧵 thread|🪄 wand|🧊 ice|💣 bomb|🎲 dice|🎮 game|🎵 music',
};
export const EMOJI = Object.entries(GROUPS).map(([group, list]) => [group, list.split('|').map((s) => { const [glyph, ...names] = s.split(' '); return { glyph, names }; })]);
export const QUICK = ['👍', '🔥', '😂', '🫡', '🚀', '❤️'];
const ALL = EMOJI.flatMap(([, l]) => l);
export const findEmoji = (word, n = 8) => ALL.filter((e) => e.names.some((x) => x.startsWith(word))).slice(0, n);

// A panel of emoji with a search box, shown near `anchor`; `pick(glyph)` is called once per press. One at a time.
let open = null;
export function closePicker() { open?.(); }
export function openPicker(anchor, pick, { keep = false } = {}) {
  closePicker();
  const panel = document.createElement('div'), search = document.createElement('input'), list = document.createElement('div');
  panel.className = 'emoji'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Emoji');
  search.type = 'search'; search.placeholder = 'Search emoji'; search.setAttribute('aria-label', 'Search emoji');
  list.className = 'emoji-list';
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren(...EMOJI.flatMap(([group, all]) => {
      const hit = q ? all.filter((e) => e.names.some((n) => n.includes(q))) : all;
      if (!hit.length) return [];
      const head = document.createElement('h3'); head.textContent = group;
      return [head, ...hit.map((e) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = e.glyph; b.title = ':' + e.names[0] + ':';
        b.onclick = () => { if (!keep) closePicker(); pick(e.glyph); };
        return b;
      })];
    }));
  };
  search.oninput = draw;
  panel.append(search, list);
  document.body.append(panel);
  draw();
  const at = anchor.getBoundingClientRect(), w = panel.offsetWidth, h = panel.offsetHeight;
  panel.style.left = Math.max(8, Math.min(at.left, innerWidth - w - 8)) + 'px';
  panel.style.top = Math.max(8, at.top - h - 8 > 8 ? at.top - h - 8 : Math.min(at.bottom + 8, innerHeight - h - 8)) + 'px';
  const outside = (e) => { if (!panel.contains(e.target) && !anchor.contains(e.target)) closePicker(); };
  const esc = (e) => { if (e.key === 'Escape') { closePicker(); anchor.focus(); } };
  setTimeout(() => document.addEventListener('pointerdown', outside));
  document.addEventListener('keydown', esc);
  open = () => { open = null; panel.remove(); document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', esc); };
}
