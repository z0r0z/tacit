(() => {
  var __defProp = Object.defineProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

  // node_modules/@noble/hashes/_u64.js
  var U32_MASK64 = /* @__PURE__ */ (() => BigInt(2 ** 32 - 1))();
  var _32n = /* @__PURE__ */ BigInt(32);
  function fromBig(n, le = false) {
    if (le)
      return { h: Number(n & U32_MASK64), l: Number(n >> _32n & U32_MASK64) };
    return { h: Number(n >> _32n & U32_MASK64) | 0, l: Number(n & U32_MASK64) | 0 };
  }
  function split(lst, le = false) {
    const len = lst.length;
    let Ah = new Uint32Array(len);
    let Al = new Uint32Array(len);
    for (let i = 0; i < len; i++) {
      const { h: h2, l } = fromBig(lst[i], le);
      [Ah[i], Al[i]] = [h2, l];
    }
    return [Ah, Al];
  }

  // node_modules/@noble/hashes/utils.js
  function isBytes(a) {
    return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
  }
  var atitle = (title) => title ? `"${title}" ` : "";
  function anumber(n, title = "") {
    if (typeof n !== "number")
      throw new TypeError(atitle(title) + "expected number, got " + typeof n);
    if (!Number.isSafeInteger(n) || n < 0)
      throw new RangeError(atitle(title) + "expected integer >= 0, got " + n);
    return n;
  }
  function abool(value, title = "") {
    if (typeof value !== "boolean")
      throw new TypeError(atitle(title) + "expected boolean, got type=" + typeof value);
    return value;
  }
  function abytes(value, length, title = "") {
    if (isBytes(value) && (length === void 0 || value.length === length))
      return value;
    if (length !== void 0)
      anumber(length, "length");
    const bytes = isBytes(value);
    const ofLen = length !== void 0 ? ` of length ${length}` : "";
    const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
    const message = atitle(title) + "expected Uint8Array" + ofLen + ", got " + got;
    if (!bytes)
      throw new TypeError(message);
    throw new RangeError(message);
  }
  var aobject = (value, label) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new TypeError((label === "object" ? "" : `"${label}" `) + "expected object, got type=" + typeof value);
  };
  var aopts = (value, label) => {
    aobject(value, label);
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
      throw new TypeError(`"${label}" expected plain object`);
    if (Object.hasOwn(value, "__proto__"))
      throw new TypeError(`"${label}.__proto__" is not allowed`);
  };
  function aexists(instance, checkFinished = true) {
    if (instance.destroyed)
      throw new Error("hash was destroyed");
    if (checkFinished && instance.finished)
      throw new Error("digest() was already called");
  }
  function aoutput(out, instance) {
    abytes(out, void 0, "output");
    const min = instance.outputLen;
    if (!(out.length >= min)) {
      throw new RangeError('"output" expected length >= ' + min);
    }
  }
  function u32(arr) {
    return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
  }
  function clean(...arrays) {
    for (let i = 0; i < arrays.length; i++) {
      arrays[i].fill(0);
    }
  }
  var isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
  function byteSwap(word2) {
    return word2 << 24 & 4278190080 | word2 << 8 & 16711680 | word2 >>> 8 & 65280 | word2 >>> 24 & 255;
  }
  function byteSwap32(arr) {
    for (let i = 0; i < arr.length; i++) {
      arr[i] = byteSwap(arr[i]);
    }
    return arr;
  }
  var swap32IfBE = isLE ? (u) => u : byteSwap32;
  var hasHexBuiltin = /* @__PURE__ */ (() => (
    // @ts-ignore
    typeof Uint8Array.from([]).toHex === "function" && typeof Uint8Array.fromHex === "function"
  ))();
  var hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
  function bytesToHex(bytes) {
    abytes(bytes);
    if (hasHexBuiltin)
      return bytes.toHex();
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += hexes[bytes[i]];
    }
    return hex;
  }
  function utf8ToBytes(str) {
    if (typeof str !== "string")
      throw new TypeError("string expected");
    const encoded = new TextEncoder().encode(str);
    try {
      return new Uint8Array(encoded);
    } finally {
      clean(encoded);
    }
  }
  function checkOpts(defaults, opts, title = "opts") {
    aopts(defaults, "defaults");
    if (opts !== void 0)
      aopts(opts, title);
    const merged = Object.assign(/* @__PURE__ */ Object.create(null), defaults, opts);
    return merged;
  }
  function createHasher(hashCons, info = {}) {
    if (typeof hashCons !== "function")
      throw new TypeError('"hashCons" expected function, got type=' + typeof hashCons);
    info = checkOpts({}, info, "info");
    const hashC = (msg, opts) => hashCons(opts).update(msg).digest();
    const tmp = hashCons(void 0);
    hashC.outputLen = tmp.outputLen;
    hashC.blockLen = tmp.blockLen;
    hashC.canXOF = tmp.canXOF;
    hashC.create = (opts) => hashCons(opts);
    Object.assign(hashC, info);
    return Object.freeze(hashC);
  }

  // node_modules/@noble/hashes/sha3.js
  var _0n = BigInt(0);
  var _1n = BigInt(1);
  var _2n = BigInt(2);
  var _7n = BigInt(7);
  var _256n = BigInt(256);
  var _0x71n = BigInt(113);
  var SHA3_PI = [];
  var SHA3_ROTL = [];
  var _SHA3_IOTA = [];
  for (let round = 0, R = _1n, x = 1, y = 0; round < 24; round++) {
    [x, y] = [y, (2 * x + 3 * y) % 5];
    SHA3_PI.push(2 * (5 * y + x));
    SHA3_ROTL.push((round + 1) * (round + 2) / 2 % 64);
    let t = _0n;
    for (let j = 0; j < 7; j++) {
      R = (R << _1n ^ (R >> _7n) * _0x71n) % _256n;
      if (R & _2n)
        t ^= _1n << (_1n << BigInt(j)) - _1n;
    }
    _SHA3_IOTA.push(t);
  }
  var IOTAS = split(_SHA3_IOTA, true);
  var SHA3_IOTA_H = IOTAS[0];
  var SHA3_IOTA_L = IOTAS[1];
  var rotlSH = (h2, l, s) => h2 << s | l >>> 32 - s;
  var rotlSL = (h2, l, s) => l << s | h2 >>> 32 - s;
  var rotlBH = (h2, l, s) => l << s - 32 | h2 >>> 64 - s;
  var rotlBL = (h2, l, s) => h2 << s - 32 | l >>> 64 - s;
  var rotlH = (h2, l, s) => s > 32 ? rotlBH(h2, l, s) : rotlSH(h2, l, s);
  var rotlL = (h2, l, s) => s > 32 ? rotlBL(h2, l, s) : rotlSL(h2, l, s);
  var B = new Uint32Array(5 * 2);
  function keccakP(s, rounds = 24) {
    if (!(s instanceof Uint32Array))
      throw new TypeError('"s" expected Uint32Array(50), got type=' + typeof s);
    if (s.length !== 50)
      throw new RangeError('"s" expected Uint32Array(50), got length=' + s.length);
    anumber(rounds, "rounds");
    if (rounds < 1 || rounds > 24)
      throw new Error('"rounds" expected integer 1..24');
    for (let round = 24 - rounds; round < 24; round++) {
      for (let x = 0; x < 10; x++)
        B[x] = s[x] ^ s[x + 10] ^ s[x + 20] ^ s[x + 30] ^ s[x + 40];
      for (let x = 0; x < 10; x += 2) {
        const idx1 = (x + 8) % 10;
        const idx0 = (x + 2) % 10;
        const B0 = B[idx0];
        const B1 = B[idx0 + 1];
        const Th = rotlH(B0, B1, 1) ^ B[idx1];
        const Tl = rotlL(B0, B1, 1) ^ B[idx1 + 1];
        for (let y = 0; y < 50; y += 10) {
          s[x + y] ^= Th;
          s[x + y + 1] ^= Tl;
        }
      }
      let curH = s[2];
      let curL = s[3];
      for (let t = 0; t < 24; t++) {
        const shift = SHA3_ROTL[t];
        const Th = rotlH(curH, curL, shift);
        const Tl = rotlL(curH, curL, shift);
        const PI = SHA3_PI[t];
        curH = s[PI];
        curL = s[PI + 1];
        s[PI] = Th;
        s[PI + 1] = Tl;
      }
      for (let y = 0; y < 50; y += 10) {
        const b0 = s[y], b1 = s[y + 1], b2 = s[y + 2], b3 = s[y + 3];
        s[y] ^= ~s[y + 2] & s[y + 4];
        s[y + 1] ^= ~s[y + 3] & s[y + 5];
        s[y + 2] ^= ~s[y + 4] & s[y + 6];
        s[y + 3] ^= ~s[y + 5] & s[y + 7];
        s[y + 4] ^= ~s[y + 6] & s[y + 8];
        s[y + 5] ^= ~s[y + 7] & s[y + 9];
        s[y + 6] ^= ~s[y + 8] & b0;
        s[y + 7] ^= ~s[y + 9] & b1;
        s[y + 8] ^= ~b0 & b2;
        s[y + 9] ^= ~b1 & b3;
      }
      s[0] ^= SHA3_IOTA_H[round];
      s[1] ^= SHA3_IOTA_L[round];
    }
    clean(B);
  }
  var Keccak = class _Keccak {
    // NOTE: we accept arguments in bytes instead of bits here.
    constructor(blockLen, suffix, outputLen, enableXOF = false, rounds = 24) {
      __publicField(this, "state");
      __publicField(this, "pos", 0);
      __publicField(this, "posOut", 0);
      __publicField(this, "finished", false);
      __publicField(this, "state32");
      __publicField(this, "destroyed", false);
      __publicField(this, "blockLen");
      __publicField(this, "suffix");
      __publicField(this, "outputLen");
      __publicField(this, "canXOF");
      __publicField(this, "enableXOF", false);
      __publicField(this, "rounds");
      anumber(blockLen, "blockLen");
      anumber(suffix, "suffix");
      anumber(rounds, "rounds");
      abool(enableXOF, "enableXOF");
      this.blockLen = blockLen;
      this.suffix = suffix;
      this.outputLen = outputLen;
      this.enableXOF = enableXOF;
      this.canXOF = enableXOF;
      this.rounds = rounds;
      anumber(outputLen, "outputLen");
      if (!(0 < blockLen && blockLen < 200))
        throw new Error('"blockLen" must be 1..199');
      this.state = new Uint8Array(200);
      this.state32 = u32(this.state);
    }
    clone() {
      return this._cloneInto();
    }
    keccak() {
      swap32IfBE(this.state32);
      keccakP(this.state32, this.rounds);
      swap32IfBE(this.state32);
      this.posOut = 0;
      this.pos = 0;
    }
    update(data) {
      aexists(this);
      abytes(data);
      const { blockLen, state, state32 } = this;
      const len = data.length;
      const canUseU32 = blockLen % 4 === 0 && data.byteOffset % 4 === 0;
      const blockLen32 = blockLen / 4;
      const data32 = canUseU32 && len >= blockLen ? u32(data) : void 0;
      for (let pos = 0; pos < len; ) {
        if (data32 !== void 0 && this.pos === 0 && pos % 4 === 0 && len - pos >= blockLen) {
          for (let i = 0, o = pos / 4; i < blockLen32; i++)
            state32[i] ^= data32[o + i];
          pos += blockLen;
          this.pos = blockLen;
          this.keccak();
          continue;
        }
        const take = Math.min(blockLen - this.pos, len - pos);
        for (let i = 0; i < take; i++)
          state[this.pos++] ^= data[pos++];
        if (this.pos === blockLen)
          this.keccak();
      }
      return this;
    }
    finish() {
      if (this.finished)
        return;
      this.finished = true;
      const { state, suffix, pos, blockLen } = this;
      state[pos] ^= suffix;
      if ((suffix & 128) !== 0 && pos === blockLen - 1)
        this.keccak();
      state[blockLen - 1] ^= 128;
      this.keccak();
    }
    writeInto(out) {
      aexists(this, false);
      abytes(out);
      this.finish();
      const bufferOut = this.state;
      const { blockLen } = this;
      for (let pos = 0, len = out.length; pos < len; ) {
        if (this.posOut >= blockLen)
          this.keccak();
        const take = Math.min(blockLen - this.posOut, len - pos);
        out.set(bufferOut.subarray(this.posOut, this.posOut + take), pos);
        this.posOut += take;
        pos += take;
      }
      return out;
    }
    xofInto(out) {
      if (!this.enableXOF)
        throw new Error("XOF is not enabled");
      return this.writeInto(out);
    }
    xof(bytes) {
      anumber(bytes);
      return this.xofInto(new Uint8Array(bytes));
    }
    digestInto(out) {
      aoutput(out, this);
      if (this.finished)
        throw new Error("digest() was already called");
      this.writeInto(out.length === this.outputLen ? out : out.subarray(0, this.outputLen));
      this.destroy();
    }
    digest() {
      const out = new Uint8Array(this.outputLen);
      this.digestInto(out);
      return out;
    }
    destroy() {
      this.destroyed = true;
      clean(this.state);
    }
    _cloneInto(to) {
      const { blockLen, suffix, outputLen, rounds, enableXOF } = this;
      to || (to = new _Keccak(blockLen, suffix, outputLen, enableXOF, rounds));
      to.blockLen = blockLen;
      to.state32.set(this.state32);
      to.pos = this.pos;
      to.posOut = this.posOut;
      to.finished = this.finished;
      to.rounds = rounds;
      to.suffix = suffix;
      to.outputLen = outputLen;
      to.enableXOF = enableXOF;
      to.canXOF = this.canXOF;
      to.destroyed = this.destroyed;
      return to;
    }
  };
  var genKeccak = (suffix, blockLen, outputLen, info = {}) => createHasher(() => new Keccak(blockLen, suffix, outputLen), info);
  var keccak_256 = /* @__PURE__ */ genKeccak(1, 136, 32);

  // site-src/support.js
  var API = "https://api.tacit.finance";
  var PAGE_URL = "https://tacit.finance/zombi/";
  var SHARE_TEXT = "I signed for Project Zombi: a united recovery path for Bitcoin and Ethereum. #ProjectZombi";
  var PAGE_SIZE = 50;
  var ZOMBI_NFT = "0x000000000000765241e6295cd414deabd647a1a1";
  var TAC = "0xA1313eb9f3A445606D9583bcAc3ebeB56a858279";
  var MAX_SUPPLY = 1e4;
  var MAINNET = "0x1";
  function statement(address) {
    return `Tacit Zombi Chain: statement of support

I support Project Zombi: a united recovery and migration path for Bitcoin and Ethereum, with post-quantum signatures, recovery for owners who prepared or can prove their seed, and, if keys break, locking exposed coins and accounts until their owners can prove them.

Address: ${address}
Domain: tacit.finance/zombi`;
  }
  var sel = (sig) => bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8);
  var word = (hexNoPrefix) => hexNoPrefix.padStart(64, "0");
  function mintCalldata(sigHex) {
    const b = sigHex.replace(/^0x/, "");
    const len = b.length / 2;
    return "0x" + sel("mint(bytes)") + word(32 .toString(16)) + word(len.toString(16)) + b.padEnd(Math.ceil(len / 32) * 64, "0");
  }
  var balanceOfCalldata = (addr) => "0x" + sel("balanceOf(address)") + word(addr.replace(/^0x/, "").toLowerCase());
  var transmuteCalldata = (zombiId, zorgId) => "0x" + sel("transmute(uint256,uint256)") + word(BigInt(zombiId).toString(16)) + word(BigInt(zorgId).toString(16));
  var viewCalldata = (sig) => "0x" + sel(sig);
  var hasMintedCalldata = (addr) => "0x" + sel("hasMinted(address)") + word(addr.replace(/^0x/, "").toLowerCase());
  var requiredTacWhole = (id) => id <= 100 ? 1 : 1 + Math.ceil((id - 100) / 100);
  var ERRORS = ["AlreadyMinted()", "InvalidSignature()", "NeedsTac(uint256)", "MintedOut()", "NotAZombi()", "NotZombiOwner()", "NotZorgOwner()", "ZorgAlreadyTransmuted()", "TokenDoesNotExist()", "TokenAlreadyExists()"];
  var ERR_BY_SEL = Object.fromEntries(ERRORS.map((e) => [sel(e), e.replace(/\(.*/, "")]));
  function revertName(e) {
    const seen = /* @__PURE__ */ new Set();
    const walk = (x, d) => {
      if (!x || d > 4 || seen.has(x)) return null;
      if (typeof x === "string") {
        const m = x.match(/0x([0-9a-f]{8})/i);
        return m && ERR_BY_SEL[m[1].toLowerCase()] ? ERR_BY_SEL[m[1].toLowerCase()] : null;
      }
      if (typeof x !== "object") return null;
      seen.add(x);
      for (const k of ["data", "error", "cause", "message", "originalError"]) {
        const r = walk(x[k], d + 1);
        if (r) return r;
      }
      return null;
    };
    return walk(e, 0);
  }
  var era = (id) => id <= 100 ? "Genesis" : id <= 1e3 ? "Outbreak" : id <= 5e3 ? "Horde" : id < 1e4 ? "Last Stand" : "Final Zombi";
  var tacText = (wei) => {
    const w = BigInt(wei);
    const whole = w / 10n ** 18n;
    const frac = w % 10n ** 18n / 10n ** 16n;
    return frac ? `${whole}.${String(frac).padStart(2, "0")}` : String(whole);
  };
  var cleanHandle = (s) => String(s || "").trim().replace(/^@/, "");
  var validHandle = (s) => /^[A-Za-z0-9_]{1,15}$/.test(s);
  var shareUrl = () => `https://x.com/intent/post?${new URLSearchParams({ text: SHARE_TEXT, url: PAGE_URL })}`;
  var short = (a) => `${a.slice(0, 6)}\u2026${a.slice(-4)}`;
  function ago(iso) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "";
    const s = Math.max(0, Math.round((Date.now() - t) / 1e3));
    if (s < 60) return "just now";
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h2 = Math.round(m / 60);
    if (h2 < 48) return `${h2} h ago`;
    const d = Math.round(h2 / 24);
    if (d < 60) return `${d} days ago`;
    return new Date(t).toISOString().slice(0, 10);
  }
  async function getJson(path, init) {
    const r = await fetch(API + path, { ...init, mode: "cors", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
    let body = null;
    try {
      body = await r.json();
    } catch {
      body = null;
    }
    return { status: r.status, body };
  }
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== void 0 && v !== false) el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== void 0 && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  function sprite(address) {
    const c = document.createElement("canvas");
    c.width = 5;
    c.height = 5;
    c.className = "rc-sprite";
    c.setAttribute("aria-hidden", "true");
    const b = keccak_256(utf8ToBytes(address.toLowerCase()));
    const pal = ["#ffc93c", "#f7931a", "#627eea", "#6fdc8c", "#f4efe6"];
    const g = c.getContext("2d");
    if (!g) return c;
    g.fillStyle = "#1d1c18";
    g.fillRect(0, 0, 5, 5);
    g.fillStyle = pal[b[0] % pal.length];
    for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) if (b[1 + y * 3 + x] & 1) {
      g.fillRect(x, y, 1, 1);
      g.fillRect(4 - x, y, 1, 1);
    }
    return c;
  }
  var root = typeof document !== "undefined" ? document.getElementById("rc") : null;
  if (root) {
    let row = function(s, n) {
      const who = s.handle && validHandle(s.handle) ? h("a", { class: "rc-handle", href: `https://x.com/${s.handle}`, rel: "noopener noreferrer", target: "_blank" }, "@" + s.handle) : null;
      return h(
        "li",
        { class: "rc-row" + (address && s.address.toLowerCase() === address.toLowerCase() ? " me" : "") },
        h("span", { class: "rc-no" }, n > 0 ? `#${String(n).padStart(4, "0")}` : ""),
        sprite(s.address),
        h("span", { class: "rc-who" }, h("code", { class: "rc-addr", title: s.address }, short(s.address)), who),
        h("time", { class: "rc-at", datetime: s.at, title: s.at }, ago(s.at))
      );
    }, addRows = function(arr, prepend) {
      const fresh = arr.filter((s) => s && typeof s.address === "string" && /^0x[0-9a-fA-F]{40}$/.test(s.address) && !seen.has(s.address.toLowerCase()));
      fresh.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
      for (const s of fresh) seen.add(s.address.toLowerCase());
      if (prepend) {
        fresh.reverse().forEach((s) => list.prepend(row(s, count)));
      } else {
        const start = count - list.children.length;
        fresh.forEach((s, i) => list.append(row(s, start - i)));
      }
      empty.hidden = list.children.length > 0;
    }, closed = function() {
      open = false;
      setState("soon");
      soon.hidden = false;
      more.hidden = true;
      nEl.textContent = "\xB7\xB7\xB7";
      unitEl.textContent = "roll call unavailable";
      empty.textContent = "The supporter list is unavailable right now. You can still sign and mint.";
      empty.hidden = false;
    }, gate = function() {
      if (tmBtn) tmBtn.disabled = !address;
      connectBtn.disabled = !provider() || !!address;
      connectBtn.textContent = address ? `Connected ${short(address)}` : "Connect wallet";
      signBtn.disabled = !address;
    }, watchWallet = function(p) {
      if (watching || typeof p.on !== "function") return;
      watching = true;
      p.on("accountsChanged", (a) => {
        const next = Array.isArray(a) && /^0x[0-9a-fA-F]{40}$/.test(a[0] || "") ? a[0].toLowerCase() : null;
        if (next === address) return;
        address = next;
        signature = null;
        form.hidden = false;
        done.hidden = true;
        mintBtn.hidden = true;
        nextEl.hidden = true;
        setMint("");
        showStmt();
        gate();
        stepTo(address ? "sign" : "connect");
        say(address ? `Switched to ${short(address)}. Sign the statement with this account.` : "Wallet disconnected.");
      });
      p.on("chainChanged", () => {
        if (signature) mintGate();
      });
    };
    const $ = (id) => document.getElementById(id);
    const stmtEl = $("rc-stmt");
    const nEl = $("rc-n");
    const unitEl = $("rc-unit");
    const msg = $("rc-msg");
    const connectBtn = $("rc-connect");
    const signBtn = $("rc-sign");
    const handleIn = $("rc-handle");
    const list = $("rc-list");
    const more = $("rc-more");
    const empty = $("rc-empty");
    const done = $("rc-done");
    const doneP = $("rc-done-p");
    const share = $("rc-share");
    const soon = $("rc-soon");
    const form = $("rc-form");
    const mintBtn = $("rc-mint-btn");
    const mintState = $("rc-mint-state");
    const txLink = $("rc-tx");
    const nextEl = $("rc-next");
    const tmBtn = $("tm-btn");
    const tmState = $("tm-state");
    const tmTx = $("tm-tx");
    const tmZombi = $("tm-zombi");
    const tmZorg = $("tm-zorg");
    const stepEls = [...root.querySelectorAll(".rc-steps li")];
    const stepTo = (k) => {
      let on = true;
      for (const li of stepEls) {
        li.classList.toggle("done", on && li.dataset.k !== k);
        li.classList.toggle("on", li.dataset.k === k);
        if (li.dataset.k === k) {
          on = false;
          li.setAttribute("aria-current", "step");
        } else li.removeAttribute("aria-current");
      }
    };
    let signature = null;
    const provider = () => typeof window !== "undefined" && window.ethereum && typeof window.ethereum.request === "function" ? window.ethereum : null;
    let address = null;
    let count = 0;
    let cursor = null;
    let open = false;
    const seen = /* @__PURE__ */ new Set();
    const setState = (s) => {
      root.dataset.state = s;
    };
    const say = (text, kind) => {
      msg.textContent = text;
      msg.className = "rc-msg" + (kind ? ` ${kind}` : "");
    };
    const showStmt = () => {
      stmtEl.textContent = statement(address || "(your address, once connected)");
    };
    const setCount = (n) => {
      count = n;
      nEl.textContent = String(n).padStart(4, "0");
      unitEl.textContent = n === 1 ? "has signed" : "have signed";
    };
    async function loadPage() {
      const q = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (cursor) q.set("cursor", cursor);
      const r = await getJson(`/zombi/supporters?${q}`);
      if (r.status !== 200 || !r.body || !Array.isArray(r.body.supporters)) throw new Error("supporters " + r.status);
      if (typeof r.body.count === "number") setCount(r.body.count);
      addRows(r.body.supporters, false);
      cursor = r.body.cursor || null;
      more.hidden = !cursor;
    }
    async function connect() {
      const p = provider();
      if (!p) return;
      say("Waiting for your wallet\u2026");
      try {
        const accs = await p.request({ method: "eth_requestAccounts" });
        if (!Array.isArray(accs) || !/^0x[0-9a-fA-F]{40}$/.test(accs[0] || "")) throw new Error("no account");
        address = accs[0].toLowerCase();
        showStmt();
        gate();
        stepTo("sign");
        watchWallet(p);
        if (/^0x[0-9a-fA-F]{40}$/.test(ZOMBI_NFT) && await onMainnet(p, false)) mintStatus(p);
        say("Connected. Read the statement, add a handle if you like, then sign.");
        try {
          const r = await getJson(`/zombi/supporters/${address}`);
          if (r.status === 200 && r.body && r.body.address) {
            say("This address is already on the roll call. Sign again to mint.", "ok");
            if (r.body.handle && !handleIn.value) handleIn.value = r.body.handle;
          }
        } catch {
        }
      } catch (e) {
        say(e && e.code === 4001 ? "Connection declined in the wallet." : "The wallet did not connect. Try again.", "bad");
      }
    }
    let watching = false;
    async function sameAccount(p) {
      try {
        const a = await p.request({ method: "eth_accounts" });
        return Array.isArray(a) && String(a[0] || "").toLowerCase() === address;
      } catch {
        return true;
      }
    }
    async function sign() {
      const p = provider();
      if (!p || !address) return;
      const handle = cleanHandle(handleIn.value);
      if (handle && !validHandle(handle)) {
        say("An X handle is 1 to 15 letters, numbers or underscores.", "bad");
        handleIn.setAttribute("aria-invalid", "true");
        handleIn.focus();
        return;
      }
      handleIn.removeAttribute("aria-invalid");
      const message = statement(address);
      stmtEl.textContent = message;
      signBtn.disabled = true;
      say("Sign the statement in your wallet\u2026");
      try {
        signature = await p.request({ method: "personal_sign", params: ["0x" + bytesToHex(utf8ToBytes(message)), address] });
        if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new Error("bad signature");
        const v = parseInt(signature.slice(-2), 16);
        if (v < 27) signature = signature.slice(0, -2) + (v + 27).toString(16);
      } catch (e) {
        say(e && e.code === 4001 ? "Signature declined in the wallet. Nothing was sent." : "The wallet did not sign. Nothing was sent.", "bad");
        gate();
        return;
      }
      say("Adding you to the roll call\u2026");
      const body = { chain: "eth", address, message, signature };
      if (handle) body.handle = handle;
      let r;
      try {
        r = await getJson("/zombi/support", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      } catch {
        r = null;
      }
      if (!r || r.status !== 200 || !r.body || !r.body.ok) {
        say(!r ? "The roll call could not be reached, so you are not on the list yet. You can still mint below." : r.body && typeof r.body.error === "string" ? `Not added to the roll call: ${r.body.error.slice(0, 200)}. You can still mint below.` : `Not added to the roll call (status ${r.status}). You can still mint below.`, "bad");
        form.hidden = true;
        stepTo("mint");
        await mintGate();
        if (!mintBtn.hidden) mintBtn.focus();
        gate();
        return;
      }
      if (r.status === 200 && r.body && r.body.ok) {
        if (typeof r.body.count === "number") setCount(r.body.count);
        const s = r.body.supporter || { chain: "eth", address, handle: handle || null, at: (/* @__PURE__ */ new Date()).toISOString() };
        seen.delete(String(s.address).toLowerCase());
        [...list.querySelectorAll(".rc-addr")].filter((c) => c.title.toLowerCase() === String(s.address).toLowerCase()).forEach((c) => c.closest("li").remove());
        addRows([s], true);
        form.hidden = true;
        done.hidden = false;
        setState("signed");
        stepTo("mint");
        doneP.textContent = `${short(address)}${s.handle ? ` (@${s.handle})` : ""} signed. Supporter ${count} on the Project Zombi roll call.`;
        say("");
        await mintGate();
        (mintBtn.hidden ? share : mintBtn).focus();
        return;
      }
    }
    const setMint = (text, kind) => {
      mintState.textContent = text;
      mintState.className = "rc-mint-state" + (kind ? ` ${kind}` : "");
    };
    async function onMainnet(p, ask) {
      const isMain = (x) => {
        try {
          return BigInt(x) === 1n;
        } catch {
          return false;
        }
      };
      let id;
      try {
        id = await p.request({ method: "eth_chainId" });
      } catch {
        return false;
      }
      if (isMain(id)) return true;
      if (!ask) return false;
      try {
        await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: MAINNET }] });
      } catch {
        return false;
      }
      try {
        return isMain(await p.request({ method: "eth_chainId" }));
      } catch {
        return false;
      }
    }
    async function minted(p) {
      if (!await onMainnet(p, false)) return "network";
      try {
        const r = await p.request({ method: "eth_call", params: [{ to: ZOMBI_NFT, data: hasMintedCalldata(address) }, "latest"] });
        return BigInt(r || "0x0") > 0n;
      } catch {
        return "rpc";
      }
    }
    async function mintGate() {
      const p = provider();
      if (!/^0x[0-9a-fA-F]{40}$/.test(ZOMBI_NFT)) {
        root.dataset.mint = "soon";
        mintBtn.hidden = true;
        setMint("MINT OPENS SOON", "soon");
        return;
      }
      if (!p || !signature) {
        mintBtn.hidden = true;
        setMint("Sign the statement above to mint.");
        return;
      }
      const has = await minted(p);
      if (has === true) {
        root.dataset.mint = "minted";
        mintBtn.hidden = true;
        setMint("MINTED: this wallet has minted its Zombi.", "ok");
        return;
      }
      if (has === "network") {
        root.dataset.mint = "ready";
        mintBtn.hidden = false;
        mintBtn.disabled = false;
        setMint("Your wallet is on another network. Minting switches it to Ethereum mainnet.");
        return;
      }
      if (has === "rpc") {
        root.dataset.mint = "ready";
        mintBtn.hidden = false;
        mintBtn.disabled = false;
        setMint("Your wallet could not read the contract just now. Minting checks again first.");
        return;
      }
      const st = await mintStatus(p);
      if (st && st.out) {
        root.dataset.mint = "out";
        mintBtn.hidden = true;
        setMint("MINTED OUT: all 10,000 Zombis are out. Transmute below if you hold one and a zOrg.", "soon");
        return;
      }
      if (st && st.bal < st.need) {
        root.dataset.mint = "tac";
        mintBtn.hidden = true;
        setMint(`Hold ${tacText(st.need)} TAC in this wallet to mint Zombi #${st.id} (you hold ${tacText(st.bal)}). Add TAC and reconnect.`, "bad");
        return;
      }
      root.dataset.mint = "ready";
      mintBtn.hidden = false;
      mintBtn.disabled = false;
      const soon2 = st && !st.out ? BigInt(requiredTacWhole(Math.min(MAX_SUPPLY, st.id + 5))) * 10n ** 18n : 0n;
      setMint(st && soon2 > st.need && st.bal < soon2 ? `The bar rises to ${tacText(soon2)} TAC within the next few mints. If others mint first, this one fails; hold ${tacText(soon2)} TAC to be safe.` : "");
    }
    async function ethCall(p, data, from) {
      const tx = { to: ZOMBI_NFT, data };
      if (from) tx.from = from;
      return p.request({ method: "eth_call", params: [tx, "latest"] });
    }
    async function mintStatus(p) {
      try {
        const minted2 = Number(BigInt(await ethCall(p, viewCalldata("totalSupply()"))));
        const id = minted2 + 1;
        const need = BigInt(await ethCall(p, viewCalldata("nextRequiredTac()")));
        const bal = BigInt(await p.request({ method: "eth_call", params: [{ to: TAC, data: balanceOfCalldata(address) }, "latest"] }));
        nextEl.hidden = false;
        nextEl.textContent = minted2 >= MAX_SUPPLY ? "All 10,000 Zombis minted." : `Next: Zombi #${id} of 10,000 \xB7 ${era(id)} \xB7 hold ${tacText(need)} TAC`;
        return { id, need, bal, out: minted2 >= MAX_SUPPLY };
      } catch {
        return null;
      }
    }
    async function mint() {
      const p = provider();
      if (!p || !signature || !/^0x[0-9a-fA-F]{40}$/.test(ZOMBI_NFT)) return;
      mintBtn.disabled = true;
      setMint("Switching to Ethereum mainnet\u2026");
      if (!await onMainnet(p, true)) {
        setMint("Switch your wallet to Ethereum mainnet to mint.", "bad");
        mintBtn.disabled = false;
        return;
      }
      if (!await sameAccount(p)) {
        setMint("Your wallet switched accounts. Sign the statement again with this account.", "bad");
        return;
      }
      if (await minted(p) === true) {
        await mintGate();
        return;
      }
      setMint("Checking the mint\u2026");
      try {
        await ethCall(p, mintCalldata(signature), address);
      } catch (e) {
        const n = revertName(e);
        const why = { NeedsTac: "This wallet does not hold enough TAC for the next Zombi.", AlreadyMinted: "This wallet has already minted its Zombi.", MintedOut: "All 10,000 Zombis are minted.", InvalidSignature: "The signature does not match this wallet. Sign the statement again with the connected wallet." }[n];
        if (why) {
          setMint(why, "bad");
          await mintGate();
          if (!mintState.textContent || n === "InvalidSignature") setMint(why, "bad");
          return;
        }
        if (/0x[0-9a-f]{8}/i.test(JSON.stringify(e && (e.data || e.error || e.message) || ""))) {
          setMint("The mint would fail. Nothing was sent.", "bad");
          mintBtn.disabled = false;
          return;
        }
      }
      setMint("Confirm the mint in your wallet. It sends no ETH and never touches your TAC; you pay only gas.");
      try {
        const hash = await p.request({ method: "eth_sendTransaction", params: [{ from: address, to: ZOMBI_NFT, data: mintCalldata(signature) }] });
        if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("no hash");
        root.dataset.mint = "sent";
        mintBtn.hidden = true;
        setMint("Mint sent. Your Zombi lands when the transaction confirms.", "ok");
        txLink.href = `https://etherscan.io/tx/${hash}`;
        txLink.hidden = false;
        txLink.focus();
      } catch (e) {
        setMint(e && e.code === 4001 ? "Mint declined in the wallet." : "The mint did not go through. Try again.", "bad");
        mintBtn.disabled = false;
      }
    }
    mintBtn.addEventListener("click", mint);
    const setTm = (text, kind) => {
      tmState.textContent = text;
      tmState.className = "rc-mint-state" + (kind ? ` ${kind}` : "");
    };
    const idOf = (el, max) => {
      const v = el.value.trim().replace(/^#/, "");
      if (!/^\d{1,5}$/.test(v)) return null;
      const n = Number(v);
      return n <= max ? n : null;
    };
    async function transmute() {
      const p = provider();
      if (!p || !address) {
        setTm("Connect your wallet first.", "bad");
        return;
      }
      const zombiId = idOf(tmZombi, MAX_SUPPLY);
      const zorgId = idOf(tmZorg, 9999);
      if (!zombiId) {
        setTm("Enter the number of your Zombi (1 to 10,000).", "bad");
        tmZombi.focus();
        return;
      }
      if (zorgId === null) {
        setTm("Enter the number of your zOrg (0 to 9,999).", "bad");
        tmZorg.focus();
        return;
      }
      tmBtn.disabled = true;
      setTm("Switching to Ethereum mainnet\u2026");
      if (!await onMainnet(p, true)) {
        setTm("Switch your wallet to Ethereum mainnet to transmute.", "bad");
        tmBtn.disabled = false;
        return;
      }
      if (!await sameAccount(p)) {
        setTm("Your wallet switched accounts. Reconnect with the account that holds both.", "bad");
        tmBtn.disabled = false;
        return;
      }
      const data = transmuteCalldata(zombiId, zorgId);
      setTm("Checking your Zombi and zOrg\u2026");
      try {
        await ethCall(p, data, address);
      } catch (e) {
        let n = revertName(e);
        if (n === "TokenDoesNotExist") {
          try {
            await ethCall(p, "0x" + sel("ownerOf(uint256)") + word(zombiId.toString(16)));
            n = "NoSuchZorg";
          } catch {
          }
        }
        const why = { NotAZombi: "That number is not a Zombi. Use your Zombi number (1 to 10,000).", NotZombiOwner: `This wallet does not hold Zombi #${zombiId}.`, TokenDoesNotExist: `Zombi #${zombiId} does not exist (or was already sacrificed).`, NoSuchZorg: `zOrg #${zorgId} does not exist.`, NotZorgOwner: `This wallet does not hold zOrg #${zorgId}. Both must be in the connected wallet.`, ZorgAlreadyTransmuted: `zOrg #${zorgId} has already been fused. Each zOrg transmutes once.`, TokenAlreadyExists: `zOrg #${zorgId} has already been fused. Each zOrg transmutes once.` }[n];
        setTm(why || "The transmutation would fail. Check both numbers and that both NFTs are in this wallet.", "bad");
        tmBtn.disabled = false;
        return;
      }
      setTm(`Confirm in your wallet: Zombi #${zombiId} is burned, zOrg #${zorgId} stays yours.`);
      try {
        const hash = await p.request({ method: "eth_sendTransaction", params: [{ from: address, to: ZOMBI_NFT, data }] });
        if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("no hash");
        setTm(`Transmutation sent. Zorgified #${zorgId} lands when it confirms.`, "ok");
        tmTx.href = `https://etherscan.io/tx/${hash}`;
        tmTx.hidden = false;
        tmTx.focus();
      } catch (e) {
        setTm(e && e.code === 4001 ? "Transmutation declined in the wallet." : "The transmutation did not go through. Try again.", "bad");
        tmBtn.disabled = false;
      }
    }
    tmBtn.addEventListener("click", transmute);
    share.href = shareUrl();
    mintGate();
    showStmt();
    connectBtn.addEventListener("click", connect);
    signBtn.addEventListener("click", sign);
    more.addEventListener("click", async () => {
      more.disabled = true;
      try {
        await loadPage();
      } catch {
        say("Could not load more supporters. Try again.", "bad");
      }
      more.disabled = false;
    });
    handleIn.addEventListener("input", () => {
      const v = cleanHandle(handleIn.value);
      if (!v || validHandle(v)) handleIn.removeAttribute("aria-invalid");
      else handleIn.setAttribute("aria-invalid", "true");
    });
    (async () => {
      try {
        await loadPage();
      } catch {
        closed();
        return;
      }
      open = true;
      setState("open");
      soon.hidden = true;
      stepTo("connect");
      empty.textContent = "No supporters yet. Be the first on the roll call.";
      if (!provider()) say("No browser wallet found. Open this page in a wallet browser or with a wallet extension to sign.");
      gate();
    })();
    gate();
  }
})();
