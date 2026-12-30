// The picker's own list (a phone's or desktop's emoji keyboard works too, and any emoji may be posted). "glyph name name…", searched by name.
const GROUPS = {
  'Crypto': ':tac: tac tacit|🚀 rocket moon launch|🌕 full_moon moon|🌘 moon_dim|💎 gem diamond hands|🙌 raised_hands|🤲 palms|🐂 ox bull|🐻 bear|🐳 whale|🦐 shrimp|🐸 frog pepe|🐶 dog doge|🦍 ape gorilla|🧟 zombie zombi|👾 invader zorg|⭐ star starfish|🪙 coin|💰 money_bag|💸 money_wings|💵 dollar|🔥 fire burn|📈 chart_up pump|📉 chart_down dump|📊 bar_chart|🔒 lock private|🔓 unlock|🔑 key|🛡️ shield|⛏️ pick mine|⚡ zap lightning|⛽ gas fuel|🧱 brick block|🔗 link chain|🌉 bridge|🤝 handshake deal|🫡 salute gm|🕶️ sunglasses|🥷 ninja|🤫 shush tacit|🌊 wave tide|🐙 octopus|🎯 target|🏦 bank|🧪 test_tube|🛠️ tools build|🏗️ construction|🗳️ ballot vote|🏆 trophy|👑 crown|🎁 gift|🦄 unicorn|🐋 whale2|🦀 crab|🦑 squid|🐜 ant|🧲 magnet|🪤 trap|🚨 siren alert|🧯 extinguisher|🛰️ satellite|🌋 volcano|🪂 parachute airdrop|🎰 slot_machine degen|🃏 joker|🏴‍☠️ pirate_flag|⚔️ swords|🗡️ dagger|🔮 crystal_ball|🧿 nazar|♾️ infinity|⚖️ scales|🧾 receipt|🏧 atm|💳 card|🪪 id_card',
  'Faces': '😀 grinning|😃 smiley|😄 smile|😁 grin|😆 laughing|😅 sweat_smile|🤣 rofl|😂 joy lol|🙂 slight_smile|🙃 upside_down|😉 wink|😊 blush|😇 innocent|🥰 hearts_face|😍 heart_eyes|🤩 star_struck|😘 kiss|😋 yum|😛 tongue|😜 wink_tongue|🤪 zany|🤑 money_face|🤗 hug|🤭 hand_over_mouth|🤔 thinking hmm|🤐 zipper_mouth|🤨 raised_eyebrow|😐 neutral|😑 expressionless|😶 no_mouth|😏 smirk|😒 unamused|🙄 eye_roll|😬 grimace|😮‍💨 exhale|😌 relieved|😔 pensive|😪 sleepy|😴 sleeping|😷 mask|🤒 sick|🤢 nauseated|🤮 vomit|🥵 hot|🥶 cold|🥴 woozy|🤯 mind_blown|🤠 cowboy|🥳 party|😎 cool|🤓 nerd|🧐 monocle|😕 confused|🫤 diagonal_mouth|😟 worried|😮 open_mouth|😲 astonished|😳 flushed|🥺 pleading|🥹 holding_tears|😨 fearful|😰 anxious|😢 cry|😭 sob|😱 scream|😤 huff|😡 rage angry|🤬 swear|😈 devil|💀 skull dead|☠️ crossbones|💩 poop|🤡 clown|👻 ghost|👽 alien|🤖 robot|🫠 melting|🫣 peeking|🫥 dotted|😁 beaming|🥲 tear_smile|😚 kissing_closed|🤥 lying|😧 anguished|😦 frowning|🙁 slight_frown|☹️ frown|😖 confounded|😣 persevere|😞 disappointed|😓 downcast|😩 weary|😫 tired|🥱 yawn|😠 mad|👿 imp|😺 smiley_cat|😹 joy_cat|😻 heart_eyes_cat|🙀 scream_cat|🙈 see_no_evil|🙉 hear_no_evil|🙊 speak_no_evil|💋 kiss_mark|🫨 shaking|😵 dizzy|😵‍💫 spiral_eyes|🥸 disguise|🤫 quiet|🫡 respect|👺 goblin|👹 ogre|🎃 pumpkin',
  'Hands': '👍 thumbsup plus_one|👎 thumbsdown|👌 ok_hand|🤌 pinched|🤏 pinch|✌️ peace|🤞 fingers_crossed|🤟 love_you|🤘 rock|🤙 call_me|👈 point_left|👉 point_right|👆 point_up|👇 point_down|✋ raised_hand|👋 wave hello|👏 clap|🫶 heart_hands|🙏 pray thanks|✍️ writing|💪 muscle strong|🧠 brain|👀 eyes look|👁️ eye|🫵 you|🤷 shrug|🤦 facepalm|🙇 bow|🏃 run|🕺 dance|💃 dancer|🤜 right_fist|🤛 left_fist|👊 fist_bump|✊ fist|🤚 back_hand|🖐️ hand_splayed|🖖 vulcan|🤳 selfie|💅 nails|👐 open_hands|🫱 rightward|🫲 leftward|🤞 luck|🫰 finger_heart|🙅 no_gesture|🙆 ok_gesture|🙋 raising_hand|🧎 kneel|🏋️ lift|🏄 surf|🧗 climb|🛌 bed|🧘 zen|🤹 juggle',
  'Things': '❤️ heart|🧡 orange_heart|💛 yellow_heart|💚 green_heart|💙 blue_heart|💜 purple_heart|🖤 black_heart|🤍 white_heart|💔 broken_heart|💯 hundred|✅ check yes|❌ cross no|⚠️ warning|❓ question|❗ exclamation|✨ sparkles|🎉 tada|🎊 confetti|🍾 champagne|🍻 beers|☕ coffee|🍕 pizza|🌮 taco|🍿 popcorn|🌹 rose|🌱 seedling|🌍 earth|☀️ sun|🌈 rainbow|❄️ snow|💡 idea bulb|🔔 bell|📌 pin|📎 clip|📝 memo|🖼️ picture|💻 laptop|📱 phone|⏳ hourglass|⏰ alarm|🐛 bug|🧵 thread|🪄 wand|🧊 ice|💣 bomb|🎲 dice|🎮 game|🎵 music|💥 boom|💫 dizzy_star|💨 dash|💦 sweat_drops|🕳️ hole|💬 speech|💭 thought|🗯️ anger_bubble|💤 zzz|🔔 notify|📣 megaphone|📢 loudspeaker|🔍 search|🔧 wrench|🔨 hammer|🪓 axe|⚙️ gear|🧰 toolbox|📦 package|📮 postbox|✉️ envelope|📜 scroll|📅 calendar|🗑️ wastebasket|🚪 door|🛒 cart|🧸 teddy|🪅 pinata|🎈 balloon|🎆 fireworks|🎇 sparkler|🧨 firecracker|🧧 red_envelope|🏮 lantern',
  'Animals': '🐱 cat|🐶 puppy|🐭 mouse|🐹 hamster|🐰 rabbit|🦊 fox|🐼 panda|🐨 koala|🐯 tiger|🦁 lion|🐮 cow|🐷 pig|🐵 monkey|🐔 chicken|🐧 penguin|🐦 bird|🐤 chick|🦆 duck|🦅 eagle|🦉 owl|🦇 bat|🐺 wolf|🐗 boar|🐴 horse|🐝 bee|🦋 butterfly|🐌 snail|🐢 turtle|🐍 snake|🦖 trex dino|🐉 dragon|🐬 dolphin|🦈 shark|🐊 crocodile|🦩 flamingo|🦚 peacock|🦜 parrot|🐘 elephant|🦒 giraffe|🦘 kangaroo|🦔 hedgehog|🐿️ squirrel|🦝 raccoon|🦥 sloth|🦦 otter|🦫 beaver|🐓 rooster|🦃 turkey|🐑 sheep|🐐 goat',
  'Food': '🍎 apple|🍌 banana|🍉 watermelon|🍇 grapes|🍓 strawberry|🍒 cherries|🍑 peach|🥭 mango|🍍 pineapple|🥑 avocado|🍆 eggplant|🌶️ pepper|🌽 corn|🥕 carrot|🍄 mushroom|🥜 peanut|🍞 bread|🥐 croissant|🥨 pretzel|🧀 cheese|🍖 meat|🍗 drumstick|🥓 bacon|🍔 burger|🍟 fries|🌭 hotdog|🥪 sandwich|🌯 burrito|🥗 salad|🍝 spaghetti|🍜 ramen|🍣 sushi|🍤 shrimp_fried|🥟 dumpling|🍚 rice|🍦 icecream|🍩 donut|🍪 cookie|🎂 cake|🍫 chocolate|🍬 candy|🍯 honey|🥛 milk|🍵 tea|🧋 boba|🍺 beer|🍷 wine|🥃 whisky|🍸 cocktail|🍹 tropical|🧉 mate',
  'Symbols': '💕 two_hearts|💖 sparkling_heart|💘 cupid|💝 gift_heart|🩵 light_blue_heart|🩷 pink_heart|❤️‍🔥 heart_on_fire|‼️ bangbang|⁉️ interrobang|🔴 red_circle|🟠 orange_circle|🟡 yellow_circle|🟢 green_circle|🔵 blue_circle|🟣 purple_circle|⚫ black_circle|⚪ white_circle|🔺 up_triangle|🔻 down_triangle|⬆️ up|⬇️ down|➡️ right|⬅️ left|🔄 cycle|🔁 repeat|➕ plus|➖ minus|✖️ multiply|➗ divide|💲 dollar_sign|🆕 new|🆗 ok|🆒 cool_sign|🔝 top|🔜 soon|🚫 prohibited|⛔ no_entry|☢️ radioactive|☯️ yin_yang|🌀 cyclone',
  'Flags': '🇺🇸 us usa|🇨🇳 cn china|🇬🇧 gb uk|🇨🇦 ca canada|🇦🇺 au australia|🇮🇳 in india|🇯🇵 jp japan|🇰🇷 kr korea|🇭🇰 hk hongkong|🇹🇼 tw taiwan|🇸🇬 sg singapore|🇻🇳 vn vietnam|🇵🇭 ph philippines|🇮🇩 id indonesia|🇹🇭 th thailand|🇩🇪 de germany|🇫🇷 fr france|🇪🇸 es spain|🇮🇹 it italy|🇵🇹 pt portugal|🇳🇱 nl netherlands|🇨🇭 ch switzerland|🇸🇪 se sweden|🇵🇱 pl poland|🇺🇦 ua ukraine|🇹🇷 tr turkey|🇦🇪 ae emirates|🇸🇦 sa saudi|🇮🇱 il israel|🇳🇬 ng nigeria|🇿🇦 za south_africa|🇧🇷 br brazil|🇦🇷 ar argentina|🇲🇽 mx mexico|🇸🇻 sv el_salvador|🇪🇺 eu europe|🏁 finish|🚩 red_flag|🏳️‍🌈 rainbow_flag',
};
// A glyph listed twice is shown once, where it first appears, and is found by either name.
const listed = new Map();
export const EMOJI = Object.entries(GROUPS).map(([group, list]) => [group, list.split('|').flatMap((s) => {
  const [glyph, ...names] = s.split(' '), first = listed.get(glyph);
  if (first) { first.names.push(...names); return []; }
  const e = { glyph, names };
  listed.set(glyph, e);
  return [e];
})]);
export const QUICK = ['👍', '🔥', '😂', '🫡', '🚀', '❤️'];
// The one emoji of our own, written ':tac:' and drawn as the mark.
export const TAC_EMOJI = ':tac:';
export const glyphNode = (glyph) => {
  if (glyph !== TAC_EMOJI) return document.createTextNode(glyph);
  const img = document.createElement('img');
  img.className = 'tac-emoji'; img.src = '/tac-logo.png'; img.alt = TAC_EMOJI;
  return img;
};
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
        b.type = 'button'; b.append(glyphNode(e.glyph)); b.title = ':' + e.names[0] + ':';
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
