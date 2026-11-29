(() => {
  var __defProp = Object.defineProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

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
  function ahash(h3) {
    if (typeof h3 !== "function" || typeof h3.create !== "function")
      throw new TypeError("expected hash wrapped by utils.createHasher");
    anumber(h3.outputLen);
    anumber(h3.blockLen);
    if (h3.outputLen < 1 || h3.blockLen < 1)
      throw new Error("hash blockLen / outputLen must be >= 1");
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
  function createView(arr) {
    return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
  }
  function rotr(word, shift) {
    return word << 32 - shift | word >>> shift;
  }
  function rotl(word, shift) {
    return word << shift | word >>> 32 - shift >>> 0;
  }
  var isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
  function byteSwap(word) {
    return word << 24 & 4278190080 | word << 8 & 16711680 | word >>> 8 & 65280 | word >>> 24 & 255;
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
    let hex2 = "";
    for (let i = 0; i < bytes.length; i++) {
      hex2 += hexes[bytes[i]];
    }
    return hex2;
  }
  function asciiToBase16(ch) {
    return ch >= 48 && ch <= 57 ? ch - 48 : ch >= 65 && ch <= 70 ? ch - (65 - 10) : ch >= 97 && ch <= 102 ? ch - (97 - 10) : void 0;
  }
  function hexToBytes(hex2) {
    if (typeof hex2 !== "string")
      throw new TypeError("hex string expected, got " + typeof hex2);
    if (hasHexBuiltin) {
      try {
        return Uint8Array.fromHex(hex2);
      } catch (error) {
        if (error instanceof SyntaxError)
          throw new RangeError(error.message);
        throw error;
      }
    }
    const hl = hex2.length;
    const al = hl / 2;
    if (hl % 2)
      throw new RangeError("hex string expected, got unpadded hex of length " + hl);
    const array = new Uint8Array(al);
    for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
      const n1 = asciiToBase16(hex2.charCodeAt(hi));
      const n2 = asciiToBase16(hex2.charCodeAt(hi + 1));
      if (n1 === void 0 || n2 === void 0) {
        const char = hex2[hi] + hex2[hi + 1];
        throw new RangeError('hex string expected, got non-hex character "' + char + '" at index ' + hi);
      }
      array[ai] = n1 * 16 + n2;
    }
    return array;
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
  function concatBytes(...arrays) {
    let sum = 0;
    for (let i = 0; i < arrays.length; i++) {
      const a = arrays[i];
      abytes(a);
      sum += a.length;
    }
    const res = new Uint8Array(sum);
    for (let i = 0, pad = 0; i < arrays.length; i++) {
      const a = arrays[i];
      res.set(a, pad);
      pad += a.length;
    }
    return res;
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
  function randomBytes(bytesLength = 32) {
    anumber(bytesLength, "bytesLength");
    const cr = typeof globalThis === "object" ? globalThis.crypto : null;
    if (typeof cr?.getRandomValues !== "function")
      throw new Error("crypto.getRandomValues must be defined");
    if (bytesLength > 65536)
      throw new RangeError(`"bytesLength" expected <= 65536, got ${bytesLength}`);
    return cr.getRandomValues(new Uint8Array(bytesLength));
  }
  var oidNist = (suffix) => ({
    // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
    // Larger suffix values would need base-128 OID encoding and a different length byte.
    oid: Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2, suffix])
  });

  // src/normalize.js
  var DOMAIN = "tacit-recovery-lab/v1";
  var PAYLOAD_KEYS = [
    "account",
    // account or UTXO id the action is about
    "action",
    // 'recover' or 'pay'
    "amount",
    // decimal string in the smallest unit, or null for 'recover'
    "checkpoint",
    // block height the modeled rule is anchored to
    "destination",
    // pay: recipient; recover: the new authority commitment (64 hex)
    "domain",
    // always DOMAIN
    "network",
    // e.g. 'bitcoin-regtest'
    "nonce",
    // 32 lowercase hex characters, single use per account
    "scenario"
    // e.g. 'assumed-key-compromise'
  ];
  function normalizeJson(value) {
    if (value === null) return "null";
    if (typeof value === "string") return JSON.stringify(value);
    if (typeof value === "number") {
      if (!Number.isSafeInteger(value)) throw new Error("normalizeJson: only safe integers are allowed");
      return String(value);
    }
    if (typeof value === "object" && !Array.isArray(value)) {
      const keys = Object.keys(value).sort();
      return "{" + keys.map((k) => JSON.stringify(k) + ":" + normalizeJson(value[k])).join(",") + "}";
    }
    throw new Error("normalizeJson: unsupported value type");
  }
  function payloadBytes(payload) {
    return utf8ToBytes(normalizeJson(payload));
  }
  function payloadShapeError(p) {
    if (p === null || typeof p !== "object" || Array.isArray(p)) return "payload is not an object";
    const keys = Object.keys(p).sort();
    if (keys.length !== PAYLOAD_KEYS.length || keys.some((k, i) => k !== PAYLOAD_KEYS[i])) {
      return "payload keys differ from the expected set";
    }
    for (const k of ["account", "action", "destination", "domain", "network", "nonce", "scenario"]) {
      if (typeof p[k] !== "string" || p[k].length === 0) return `${k} must be a non-empty string`;
    }
    if (!Number.isSafeInteger(p.checkpoint) || p.checkpoint < 0) return "checkpoint must be a non-negative integer";
    if (p.amount !== null && !(typeof p.amount === "string" && /^[0-9]+$/.test(p.amount))) {
      return "amount must be a decimal string or null";
    }
    if (!/^[0-9a-f]{32}$/.test(p.nonce)) return "nonce must be 32 lowercase hex characters";
    if (p.action !== "recover" && p.action !== "pay") return "action must be recover or pay";
    if (p.action === "recover") {
      if (p.amount !== null) return "recover carries no amount";
      if (!/^[0-9a-f]{64}$/.test(p.destination)) return "recover destination must be a 64-hex authority commitment";
    } else if (p.amount === null || BigInt(p.amount) <= 0n) {
      return "pay needs a positive amount";
    }
    return null;
  }

  // node_modules/@noble/hashes/hmac.js
  var _HMAC = class {
    constructor(hash, key) {
      __publicField(this, "oHash");
      __publicField(this, "iHash");
      __publicField(this, "blockLen");
      __publicField(this, "outputLen");
      __publicField(this, "canXOF", false);
      __publicField(this, "finished", false);
      __publicField(this, "destroyed", false);
      ahash(hash);
      abytes(key, void 0, "key");
      this.iHash = hash.create();
      if (typeof this.iHash.update !== "function")
        throw new Error("expected Hash instance");
      this.blockLen = this.iHash.blockLen;
      this.outputLen = this.iHash.outputLen;
      const blockLen = this.blockLen;
      const pad = new Uint8Array(blockLen);
      pad.set(key.length > blockLen ? hash.create().update(key).digest() : key);
      for (let i = 0; i < pad.length; i++)
        pad[i] ^= 54;
      this.iHash.update(pad);
      this.oHash = hash.create();
      for (let i = 0; i < pad.length; i++)
        pad[i] ^= 54 ^ 92;
      this.oHash.update(pad);
      clean(pad);
    }
    update(buf) {
      aexists(this);
      this.iHash.update(buf);
      return this;
    }
    digestInto(out) {
      aexists(this);
      aoutput(out, this);
      this.finished = true;
      const buf = out.subarray(0, this.outputLen);
      this.iHash.digestInto(buf);
      this.oHash.update(buf);
      this.oHash.digestInto(buf);
      this.destroy();
    }
    digest() {
      const out = new Uint8Array(this.oHash.outputLen);
      this.digestInto(out);
      return out;
    }
    _cloneInto(to) {
      to || (to = Object.create(Object.getPrototypeOf(this), {}));
      const { oHash, iHash, finished, destroyed, blockLen, outputLen, canXOF } = this;
      to = to;
      to.finished = finished;
      to.destroyed = destroyed;
      to.blockLen = blockLen;
      to.outputLen = outputLen;
      to.canXOF = canXOF;
      to.oHash = oHash._cloneInto(to.oHash);
      to.iHash = iHash._cloneInto(to.iHash);
      return to;
    }
    clone() {
      return this._cloneInto();
    }
    destroy() {
      this.destroyed = true;
      this.oHash.destroy();
      this.iHash.destroy();
    }
  };
  var hmac = /* @__PURE__ */ (() => {
    const hmac_ = ((hash, key, message) => new _HMAC(hash, key).update(message).digest());
    hmac_.create = (hash, key) => new _HMAC(hash, key);
    return hmac_;
  })();

  // node_modules/@noble/curves/utils.js
  function aarray(item, title, inner = () => {
  }) {
    if (!Array.isArray(item))
      throw new TypeError(`"${title}" expected array, got type=${typeof item}`);
    for (let i = 0; i < item.length; i++)
      inner(item[i], `${title}[${i}]`);
    return item;
  }
  var abytes2 = (value, length, title) => abytes(value, length, title);
  var anumber2 = anumber;
  function astring(value, title = "") {
    if (typeof value !== "string") {
      const prefix = title && `"${title}" `;
      throw new TypeError(prefix + "expected string, got type=" + typeof value);
    }
    return value;
  }
  function aobject2(value, title = "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new TypeError(title === "object" ? "expected valid options object" : `"${title}" expected object, got type=${typeof value}`);
    return value;
  }
  function afunction(value, title) {
    if (typeof value !== "function")
      throw new TypeError(`"${title}" is invalid: expected function, got ${typeof value}`);
    return value;
  }
  var bytesToHex2 = bytesToHex;
  var concatBytes2 = (...arrays) => concatBytes(...arrays);
  var hexToBytes2 = (hex2) => hexToBytes(hex2);
  var isBytes2 = isBytes;
  var randomBytes2 = (bytesLength) => randomBytes(bytesLength);
  var _0n = /* @__PURE__ */ BigInt(0);
  var _1n = /* @__PURE__ */ BigInt(1);
  var atitle2 = (title) => title ? `"${title}" ` : "";
  function abool2(value, title = "") {
    if (typeof value !== "boolean")
      throw new TypeError(atitle2(title) + "expected boolean, got type=" + typeof value);
    return value;
  }
  function abignumber(n) {
    if (typeof n === "bigint") {
      if (!isPosBig(n))
        throw new RangeError("positive bigint expected, got " + n);
    } else
      anumber2(n);
    return n;
  }
  function asafenumber(value, title = "") {
    if (typeof value !== "number") {
      const prefix = title && `"${title}" `;
      throw new TypeError(prefix + "expected number, got type=" + typeof value);
    }
    if (!Number.isSafeInteger(value)) {
      const prefix = title && `"${title}" `;
      throw new RangeError(prefix + "expected safe integer, got " + value);
    }
  }
  function numberToHexUnpadded(num) {
    const hex2 = abignumber(num).toString(16);
    return hex2.length & 1 ? "0" + hex2 : hex2;
  }
  function hexToNumber(hex2) {
    if (typeof hex2 !== "string")
      throw new TypeError("hex string expected, got " + typeof hex2);
    return hex2 === "" ? _0n : BigInt("0x" + hex2);
  }
  function bytesToNumberBE(bytes) {
    return hexToNumber(bytesToHex(bytes));
  }
  function bytesToNumberLE(bytes) {
    return hexToNumber(bytesToHex(copyBytes(abytes(bytes)).reverse()));
  }
  function numberToBytesBE(n, len) {
    anumber(len);
    if (len === 0)
      throw new Error("zero output length is invalid");
    n = abignumber(n);
    const expectedLen = len * 2;
    const hex2 = n.toString(16);
    if (hex2.length > expectedLen)
      throw new RangeError("number is too large");
    return hexToBytes(hex2.padStart(expectedLen, "0"));
  }
  function numberToBytesLE(n, len) {
    return numberToBytesBE(n, len).reverse();
  }
  function copyBytes(bytes) {
    return Uint8Array.from(abytes2(bytes));
  }
  function isPosBig(n) {
    return typeof n === "bigint" && _0n <= n;
  }
  function inRange(n, min, max) {
    return isPosBig(n) && isPosBig(min) && isPosBig(max) && min <= n && n < max;
  }
  function aInRange(title, n, min, max) {
    if (!inRange(n, min, max))
      throw new RangeError("expected valid " + title + ": " + min + " <= n < " + max + ", got " + n);
  }
  function bitLen(n) {
    if (n < _0n)
      throw new Error("expected non-negative bigint, got " + n);
    return n === _0n ? 0 : n.toString(2).length;
  }
  var bitMask = (n) => {
    asafenumber(n, "n");
    return (_1n << BigInt(n)) - _1n;
  };
  function createHmacDrbg(hashLen, qByteLen, hmacFn) {
    anumber(hashLen, "hashLen");
    anumber(qByteLen, "qByteLen");
    if (typeof hmacFn !== "function")
      throw new TypeError("hmacFn must be a function");
    const u8n = (len) => new Uint8Array(len);
    const NULL = Uint8Array.of();
    const byte0 = Uint8Array.of(0);
    const byte1 = Uint8Array.of(1);
    const _maxDrbgIters = 1e3;
    let v = u8n(hashLen);
    let k = u8n(hashLen);
    let i = 0;
    const reset = () => {
      v.fill(1);
      k.fill(0);
      i = 0;
    };
    const h3 = (...msgs) => hmacFn(k, concatBytes2(v, ...msgs));
    const reseed = (seed = NULL) => {
      k = h3(byte0, seed);
      v = h3();
      if (seed.length === 0)
        return;
      k = h3(byte1, seed);
      v = h3();
    };
    const gen2 = () => {
      if (i++ >= _maxDrbgIters)
        throw new Error("drbg: tried max amount of iterations");
      let len = 0;
      const out = [];
      while (len < qByteLen) {
        v = h3();
        const sl = v.slice();
        out.push(sl);
        len += v.length;
      }
      return concatBytes2(...out);
    };
    const genUntil = (seed, pred) => {
      reset();
      reseed(seed);
      let res = void 0;
      while ((res = pred(gen2())) === void 0)
        reseed();
      reset();
      return res;
    };
    return genUntil;
  }
  function validateObject(object, fields = {}, optFields = {}, title = "object") {
    aobject2(object, title);
    aobject2(fields, "fields");
    aobject2(optFields, "optFields");
    function checkField(fieldName, expectedType, isOpt) {
      const label = title === "object" ? `param "${String(fieldName)}"` : `"${title}.${String(fieldName)}"`;
      const val = object[fieldName];
      if (!Object.hasOwn(object, fieldName) && (isOpt ? val !== void 0 : expectedType !== "function")) {
        throw new TypeError(`${label} is invalid: expected own property`);
      }
      if (isOpt && val === void 0)
        return;
      const current = typeof val;
      if (current !== expectedType || val === null)
        throw new TypeError(`${label} is invalid: expected ${expectedType}, got ${current}`);
    }
    const iter = (f, isOpt) => Object.entries(f).forEach(([k, v]) => checkField(k, v, isOpt));
    iter(fields, false);
    iter(optFields, true);
  }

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
      const { h: h3, l } = fromBig(lst[i], le);
      [Ah[i], Al[i]] = [h3, l];
    }
    return [Ah, Al];
  }
  var fromNumH = (n) => n / 2 ** 32 | 0;
  var fromNumL = (n) => n >>> 0;
  function setU64FromNum(view, byteOffset, n, isLE2) {
    const h3 = fromNumH(n);
    const l = fromNumL(n);
    view.setUint32(byteOffset, isLE2 ? l : h3, isLE2);
    view.setUint32(byteOffset + 4, isLE2 ? h3 : l, isLE2);
  }

  // node_modules/@noble/hashes/_md.js
  function Chi(a, b, c) {
    return a & b ^ ~a & c;
  }
  function Maj(a, b, c) {
    return a & b ^ a & c ^ b & c;
  }
  var HashMD = class {
    constructor(blockLen, outputLen, padOffset, isLE2) {
      __publicField(this, "blockLen");
      __publicField(this, "outputLen");
      __publicField(this, "canXOF", false);
      __publicField(this, "padOffset");
      __publicField(this, "isLE");
      // For partial updates less than block size
      __publicField(this, "buffer");
      __publicField(this, "view");
      __publicField(this, "finished", false);
      __publicField(this, "length", 0);
      __publicField(this, "pos", 0);
      __publicField(this, "destroyed", false);
      this.blockLen = blockLen;
      this.outputLen = outputLen;
      this.padOffset = padOffset;
      this.isLE = isLE2;
      this.buffer = new Uint8Array(blockLen);
      this.view = createView(this.buffer);
    }
    update(data) {
      aexists(this);
      abytes(data);
      const { view, buffer, blockLen } = this;
      const len = data.length;
      let processed = false;
      for (let pos = 0; pos < len; ) {
        const take = Math.min(blockLen - this.pos, len - pos);
        if (take === blockLen) {
          const dataView = createView(data);
          for (; blockLen <= len - pos; pos += blockLen)
            this.process(dataView, pos);
          processed = true;
          continue;
        }
        buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos);
        this.pos += take;
        pos += take;
        if (this.pos === blockLen) {
          this.process(view, 0);
          this.pos = 0;
          processed = true;
        }
      }
      this.length += data.length;
      if (processed)
        this.roundClean();
      return this;
    }
    digestInto(out) {
      aexists(this);
      aoutput(out, this);
      this.finished = true;
      const { buffer, view, blockLen, isLE: isLE2 } = this;
      let { pos } = this;
      buffer[pos++] = 128;
      buffer.fill(0, pos);
      if (this.padOffset > blockLen - pos) {
        this.process(view, 0);
        buffer.fill(0);
      }
      setU64FromNum(view, blockLen - 8, this.length * 8, isLE2);
      this.process(view, 0);
      this.roundClean();
      const oview = out === buffer ? view : createView(out);
      const len = this.outputLen;
      const outLen = len / 4;
      const state = this.get();
      if (len % 4 || outLen > state.length)
        throw new Error("invalid outputLen");
      for (let i = 0; i < outLen; i++)
        oview.setUint32(4 * i, state[i], isLE2);
    }
    digest() {
      const { buffer, outputLen } = this;
      this.digestInto(buffer);
      const res = buffer.slice(0, outputLen);
      this.destroy();
      return res;
    }
    _cloneIntoMeta(to) {
      const { buffer, length, finished, destroyed, pos } = this;
      to.destroyed = destroyed;
      to.finished = finished;
      to.length = length;
      to.pos = pos;
      if (pos)
        to.buffer.set(buffer);
      return to;
    }
    clone() {
      return this._cloneInto();
    }
  };
  var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
    1779033703,
    3144134277,
    1013904242,
    2773480762,
    1359893119,
    2600822924,
    528734635,
    1541459225
  ]);

  // node_modules/@noble/hashes/sha2.js
  var SHA256_K = /* @__PURE__ */ Uint32Array.from([
    1116352408,
    1899447441,
    3049323471,
    3921009573,
    961987163,
    1508970993,
    2453635748,
    2870763221,
    3624381080,
    310598401,
    607225278,
    1426881987,
    1925078388,
    2162078206,
    2614888103,
    3248222580,
    3835390401,
    4022224774,
    264347078,
    604807628,
    770255983,
    1249150122,
    1555081692,
    1996064986,
    2554220882,
    2821834349,
    2952996808,
    3210313671,
    3336571891,
    3584528711,
    113926993,
    338241895,
    666307205,
    773529912,
    1294757372,
    1396182291,
    1695183700,
    1986661051,
    2177026350,
    2456956037,
    2730485921,
    2820302411,
    3259730800,
    3345764771,
    3516065817,
    3600352804,
    4094571909,
    275423344,
    430227734,
    506948616,
    659060556,
    883997877,
    958139571,
    1322822218,
    1537002063,
    1747873779,
    1955562222,
    2024104815,
    2227730452,
    2361852424,
    2428436474,
    2756734187,
    3204031479,
    3329325298
  ]);
  var SHA256_W = /* @__PURE__ */ new Uint32Array(64);
  var SHA2_32B = class extends HashMD {
    constructor(outputLen, IV) {
      super(64, outputLen, 8, false);
      // We cannot use array here since array allows indexing by variable
      // which means optimizer/compiler cannot use registers.
      // Numeric initializers matter: starting the fields as `undefined` changes
      // V8's field representation and makes sha256 3x slower (measured).
      __publicField(this, "A", 0);
      __publicField(this, "B", 0);
      __publicField(this, "C", 0);
      __publicField(this, "D", 0);
      __publicField(this, "E", 0);
      __publicField(this, "F", 0);
      __publicField(this, "G", 0);
      __publicField(this, "H", 0);
      this.A = IV[0] | 0;
      this.B = IV[1] | 0;
      this.C = IV[2] | 0;
      this.D = IV[3] | 0;
      this.E = IV[4] | 0;
      this.F = IV[5] | 0;
      this.G = IV[6] | 0;
      this.H = IV[7] | 0;
    }
    get() {
      const { A, B: B2, C, D: D2, E, F: F2, G, H: H2 } = this;
      return [A, B2, C, D2, E, F2, G, H2];
    }
    // prettier-ignore
    set(A, B2, C, D2, E, F2, G, H2) {
      this.A = A | 0;
      this.B = B2 | 0;
      this.C = C | 0;
      this.D = D2 | 0;
      this.E = E | 0;
      this.F = F2 | 0;
      this.G = G | 0;
      this.H = H2 | 0;
    }
    _cloneInto(to) {
      (to || (to = new this.constructor())).set(...this.get());
      return this._cloneIntoMeta(to);
    }
    process(view, offset) {
      for (let i = 0; i < 16; i++, offset += 4)
        SHA256_W[i] = view.getUint32(offset, false);
      for (let i = 16; i < 64; i++) {
        const W15 = SHA256_W[i - 15];
        const W2 = SHA256_W[i - 2];
        const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
        const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
        SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
      }
      let { A, B: B2, C, D: D2, E, F: F2, G, H: H2 } = this;
      for (let i = 0; i < 64; i++) {
        const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
        const T1 = H2 + sigma1 + Chi(E, F2, G) + SHA256_K[i] + SHA256_W[i] | 0;
        const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
        const T2 = sigma0 + Maj(A, B2, C) | 0;
        H2 = G;
        G = F2;
        F2 = E;
        E = D2 + T1 | 0;
        D2 = C;
        C = B2;
        B2 = A;
        A = T1 + T2 | 0;
      }
      A = A + this.A | 0;
      B2 = B2 + this.B | 0;
      C = C + this.C | 0;
      D2 = D2 + this.D | 0;
      E = E + this.E | 0;
      F2 = F2 + this.F | 0;
      G = G + this.G | 0;
      H2 = H2 + this.H | 0;
      this.set(A, B2, C, D2, E, F2, G, H2);
    }
    roundClean() {
      clean(SHA256_W);
    }
    destroy() {
      this.destroyed = true;
      this.set(0, 0, 0, 0, 0, 0, 0, 0);
      clean(this.buffer);
    }
  };
  var _SHA256 = class extends SHA2_32B {
    constructor() {
      super(32, SHA256_IV);
    }
  };
  var sha256 = /* @__PURE__ */ createHasher(
    () => new _SHA256(),
    /* @__PURE__ */ oidNist(1)
  );

  // node_modules/@noble/hashes/sha3.js
  var _0n2 = BigInt(0);
  var _1n2 = BigInt(1);
  var _2n = BigInt(2);
  var _7n = BigInt(7);
  var _256n = BigInt(256);
  var _0x71n = BigInt(113);
  var SHA3_PI = [];
  var SHA3_ROTL = [];
  var _SHA3_IOTA = [];
  for (let round = 0, R = _1n2, x = 1, y = 0; round < 24; round++) {
    [x, y] = [y, (2 * x + 3 * y) % 5];
    SHA3_PI.push(2 * (5 * y + x));
    SHA3_ROTL.push((round + 1) * (round + 2) / 2 % 64);
    let t = _0n2;
    for (let j = 0; j < 7; j++) {
      R = (R << _1n2 ^ (R >> _7n) * _0x71n) % _256n;
      if (R & _2n)
        t ^= _1n2 << (_1n2 << BigInt(j)) - _1n2;
    }
    _SHA3_IOTA.push(t);
  }
  var IOTAS = split(_SHA3_IOTA, true);
  var SHA3_IOTA_H = IOTAS[0];
  var SHA3_IOTA_L = IOTAS[1];
  var rotlSH = (h3, l, s) => h3 << s | l >>> 32 - s;
  var rotlSL = (h3, l, s) => l << s | h3 >>> 32 - s;
  var rotlBH = (h3, l, s) => l << s - 32 | h3 >>> 64 - s;
  var rotlBL = (h3, l, s) => h3 << s - 32 | l >>> 64 - s;
  var rotlH = (h3, l, s) => s > 32 ? rotlBH(h3, l, s) : rotlSH(h3, l, s);
  var rotlL = (h3, l, s) => s > 32 ? rotlBL(h3, l, s) : rotlSL(h3, l, s);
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
  var genShake = (suffix, blockLen, outputLen, info = {}) => createHasher((opts = {}) => {
    opts = checkOpts({}, opts);
    return new Keccak(blockLen, suffix, opts.dkLen === void 0 ? outputLen : opts.dkLen, true);
  }, info);
  var shake128 = /* @__PURE__ */ genShake(31, 168, 16, /* @__PURE__ */ oidNist(11));
  var shake256 = /* @__PURE__ */ genShake(31, 136, 32, /* @__PURE__ */ oidNist(12));

  // node_modules/@noble/post-quantum/utils.js
  var abytesDoc = abytes;
  var randomBytes3 = randomBytes;
  function aarray2(item, title, inner = () => {
  }) {
    if (!Array.isArray(item))
      throw new TypeError(`"${title}" expected array, got type=${typeof item}`);
    for (let i = 0; i < item.length; i++)
      inner(item[i], `${title}[${i}]`);
    return item;
  }
  function aobject3(value, title = "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new TypeError(title === "object" ? "expected valid options object" : `"${title}" expected object, got type=${typeof value}`);
    return value;
  }
  function equalBytes(a, b) {
    a = abytes(a);
    b = abytes(b);
    if (a.length !== b.length)
      return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++)
      diff |= a[i] ^ b[i];
    return diff === 0;
  }
  function copyBytes2(bytes) {
    return new Uint8Array(abytes(bytes));
  }
  function validateOpts(opts) {
    if (isBytes(opts))
      throw new TypeError('"opts" expected object, got Uint8Array');
    aobject3(opts, "opts");
    const proto = Object.getPrototypeOf(opts);
    if (proto !== null && proto !== Object.prototype)
      throw new TypeError('"opts" expected a plain object');
  }
  var VER_OPT_KEYS = /* @__PURE__ */ Object.freeze([
    "context"
  ]);
  var SIG_OPT_KEYS = /* @__PURE__ */ Object.freeze([
    "context",
    "extraEntropy"
  ]);
  function checkOptKeys(opts, allowed) {
    validateOpts(opts);
    const normalized = Object.assign(/* @__PURE__ */ Object.create(null), opts);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === void 0)
        continue;
      if (!allowed.includes(k))
        throw new TypeError('unexpected option "' + String(k) + '"; expected one of: ' + allowed.join(", "));
    }
    return Object.freeze(normalized);
  }
  function validateVerOpts(opts, allowed = VER_OPT_KEYS) {
    const normalized = checkOptKeys(opts, allowed);
    if (normalized.context !== void 0)
      abytes(normalized.context, void 0, "opts.context");
    return normalized;
  }
  function validateSigOpts(opts, allowed = SIG_OPT_KEYS) {
    const normalized = checkOptKeys(opts, allowed);
    if (normalized.context !== void 0)
      abytes(normalized.context, void 0, "opts.context");
    if (normalized.extraEntropy !== false && normalized.extraEntropy !== void 0)
      abytes(normalized.extraEntropy, void 0, "opts.extraEntropy");
    return normalized;
  }
  function splitCoder(label, ...lengths) {
    const getLength = (c) => typeof c === "number" ? c : c.bytesLen;
    const bytesLen = lengths.reduce((sum, a) => sum + getLength(a), 0);
    return {
      bytesLen,
      encode: (bufs) => {
        const res = new Uint8Array(bytesLen);
        for (let i = 0, pos = 0; i < lengths.length; i++) {
          const c = lengths[i];
          const l = getLength(c);
          const b = typeof c === "number" ? bufs[i] : c.encode(bufs[i]);
          abytes(b, l, label);
          res.set(b, pos);
          if (typeof c !== "number")
            b.fill(0);
          pos += l;
        }
        return res;
      },
      decode: (buf) => {
        abytes(buf, bytesLen, label);
        const res = [];
        for (const c of lengths) {
          const l = getLength(c);
          const b = buf.subarray(0, l);
          res.push(typeof c === "number" ? b : c.decode(b));
          buf = buf.subarray(l);
        }
        return res;
      }
    };
  }
  function vecCoder(c, vecLen) {
    const coder = c;
    const bytesLen = vecLen * coder.bytesLen;
    return {
      bytesLen,
      encode: (u) => {
        const uArr = aarray2(u, "u");
        if (uArr.length !== vecLen)
          throw new RangeError(`vecCoder.encode: wrong length=${uArr.length}. Expected: ${vecLen}`);
        const res = new Uint8Array(bytesLen);
        for (let i = 0, pos = 0; i < uArr.length; i++) {
          const b = coder.encode(uArr[i]);
          res.set(b, pos);
          b.fill(0);
          pos += b.length;
        }
        return res;
      },
      decode: (a) => {
        abytes(a, bytesLen);
        const r = [];
        for (let i = 0; i < a.length; i += coder.bytesLen)
          r.push(coder.decode(a.subarray(i, i + coder.bytesLen)));
        return r;
      }
    };
  }
  function cleanBytes(...list) {
    for (const t of list) {
      if (Array.isArray(t))
        for (const b of t)
          b.fill(0);
      else
        t.fill(0);
    }
  }
  function getMask(bits) {
    anumber(bits, "bits");
    if (bits > 32)
      throw new RangeError('"bits" expected <= 32, got ' + bits);
    return bits === 32 ? 4294967295 : ~(-1 << bits) >>> 0;
  }
  var EMPTY = /* @__PURE__ */ Uint8Array.of();
  function getMessage(msg, ctx = EMPTY) {
    abytes(msg, void 0, "msg");
    abytes(ctx, void 0, "ctx");
    if (ctx.length > 255)
      throw new RangeError("context should be 255 bytes or less");
    return concatBytes(new Uint8Array([0, ctx.length]), ctx, msg);
  }
  var oidNistP = /* @__PURE__ */ Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2]);
  var XOF_OID_OUTPUT_LEN = /* @__PURE__ */ (() => ({
    "060960864801650304020b": 32,
    // id-shake128, SHAKE128(M, 256)
    "060960864801650304020c": 64
    // id-shake256, SHAKE256(M, 512)
  }))();
  function checkHash(hash, requiredStrength = 0) {
    if (typeof hash !== "function" || typeof hash.create !== "function")
      throw new TypeError('"hash" expected hash function, got type=' + typeof hash);
    ahash(hash);
    anumber(requiredStrength, "requiredStrength");
    const oid = hash.oid;
    abytes(oid, void 0, "hash.oid");
    if (!equalBytes(oid.subarray(0, 10), oidNistP))
      throw new Error('"hash.oid" is invalid: expected NIST hash');
    const xofLen = XOF_OID_OUTPUT_LEN[bytesToHex(oid)];
    if (xofLen !== void 0 && hash.outputLen !== xofLen) {
      throw new Error("Pre-hash XOF output length must be " + xofLen + " bytes for this OID, got: " + hash.outputLen);
    }
    const collisionResistance = hash.outputLen * 8 / 2;
    if (requiredStrength > collisionResistance) {
      throw new Error("Pre-hash security strength too low: " + collisionResistance + ", required: " + requiredStrength);
    }
  }
  function getMessagePrehash(hash, msg, ctx = EMPTY) {
    checkHash(hash);
    abytes(msg, void 0, "msg");
    abytes(ctx, void 0, "ctx");
    if (ctx.length > 255)
      throw new RangeError("context should be 255 bytes or less");
    const hashed = hash(msg);
    return concatBytes(new Uint8Array([1, ctx.length]), ctx, hash.oid, hashed);
  }

  // node_modules/@noble/post-quantum/slh-dsa.js
  var INTERNAL_SIG_OPT_KEYS = /* @__PURE__ */ Object.freeze(["extraEntropy"]);
  var INTERNAL_VER_OPT_KEYS = /* @__PURE__ */ Object.freeze([]);
  var PARAMS = /* @__PURE__ */ (() => Object.freeze({
    "128f": Object.freeze({ W: 16, N: 16, H: 66, D: 22, K: 33, A: 6, securityLevel: 128 }),
    "128s": Object.freeze({ W: 16, N: 16, H: 63, D: 7, K: 14, A: 12, securityLevel: 128 }),
    "192f": Object.freeze({ W: 16, N: 24, H: 66, D: 22, K: 33, A: 8, securityLevel: 192 }),
    "192s": Object.freeze({ W: 16, N: 24, H: 63, D: 7, K: 17, A: 14, securityLevel: 192 }),
    "256f": Object.freeze({ W: 16, N: 32, H: 68, D: 17, K: 35, A: 9, securityLevel: 256 }),
    "256s": Object.freeze({ W: 16, N: 32, H: 64, D: 8, K: 22, A: 14, securityLevel: 256 })
  }))();
  var AddressType = {
    WOTS: 0,
    WOTSPK: 1,
    HASHTREE: 2,
    FORSTREE: 3,
    FORSPK: 4,
    WOTSPRF: 5,
    FORSPRF: 6
  };
  var base2b = (outLen, b) => {
    const mask = getMask(b);
    return (bytes) => {
      const baseB = new Uint32Array(outLen);
      for (let out = 0, pos = 0, bits = 0, total = 0; out < outLen; out++) {
        while (bits < b) {
          total = total << 8 | bytes[pos++];
          bits += 8;
        }
        bits -= b;
        baseB[out] = total >>> bits & mask;
      }
      return baseB;
    };
  };
  var _1n3 = /* @__PURE__ */ BigInt(1);
  var _8n = /* @__PURE__ */ BigInt(8);
  var _0xffn = /* @__PURE__ */ BigInt(255);
  function getMaskBig(bits) {
    return (_1n3 << BigInt(bits)) - _1n3;
  }
  function gen(opts, hashOpts_) {
    const hashOpts = hashOpts_;
    const { N: N2, W, H: H2, D: D2, K, A, securityLevel } = opts;
    const getContext = hashOpts.getContext(opts);
    if (W !== 16)
      throw new Error("Unsupported Winternitz parameter");
    const WOTS_LOGW = 4;
    const WOTS_LEN1 = Math.floor(8 * N2 / WOTS_LOGW);
    const WOTS_LEN2 = N2 <= 8 ? 2 : N2 <= 136 ? 3 : 4;
    const TREE_HEIGHT = Math.floor(H2 / D2);
    const WOTS_LEN = WOTS_LEN1 + WOTS_LEN2;
    let ADDR_BYTES = 22;
    let OFFSET_LAYER = 0;
    let OFFSET_TREE = 1;
    let OFFSET_TYPE = 9;
    let OFFSET_KP_ADDR2 = 12;
    let OFFSET_KP_ADDR1 = 13;
    let OFFSET_CHAIN_ADDR = 17;
    let OFFSET_TREE_INDEX = 18;
    let OFFSET_HASH_ADDR = 21;
    if (!hashOpts.isCompressed) {
      ADDR_BYTES = 32;
      OFFSET_LAYER += 3;
      OFFSET_TREE += 7;
      OFFSET_TYPE += 10;
      OFFSET_KP_ADDR2 += 10;
      OFFSET_KP_ADDR1 += 10;
      OFFSET_CHAIN_ADDR += 10;
      OFFSET_TREE_INDEX += 10;
      OFFSET_HASH_ADDR += 10;
    }
    const setAddr = (opts2, addr = new Uint8Array(ADDR_BYTES)) => {
      const type = Object.hasOwn(opts2, "type") ? opts2.type : void 0;
      const height = Object.hasOwn(opts2, "height") ? opts2.height : void 0;
      const tree = Object.hasOwn(opts2, "tree") ? opts2.tree : void 0;
      const layer = Object.hasOwn(opts2, "layer") ? opts2.layer : void 0;
      const index = Object.hasOwn(opts2, "index") ? opts2.index : void 0;
      const chain = Object.hasOwn(opts2, "chain") ? opts2.chain : void 0;
      const hash = Object.hasOwn(opts2, "hash") ? opts2.hash : void 0;
      const keypair = Object.hasOwn(opts2, "keypair") ? opts2.keypair : void 0;
      const subtreeAddr = Object.hasOwn(opts2, "subtreeAddr") ? opts2.subtreeAddr : void 0;
      const keypairAddr = Object.hasOwn(opts2, "keypairAddr") ? opts2.keypairAddr : void 0;
      if (height !== void 0)
        addr[OFFSET_CHAIN_ADDR] = height;
      if (layer !== void 0)
        addr[OFFSET_LAYER] = layer;
      if (type !== void 0)
        addr[OFFSET_TYPE] = type;
      if (chain !== void 0)
        addr[OFFSET_CHAIN_ADDR] = chain;
      if (hash !== void 0)
        addr[OFFSET_HASH_ADDR] = hash;
      if (index !== void 0) {
        addr[OFFSET_TREE_INDEX + 0] = index >>> 24;
        addr[OFFSET_TREE_INDEX + 1] = index >>> 16;
        addr[OFFSET_TREE_INDEX + 2] = index >>> 8;
        addr[OFFSET_TREE_INDEX + 3] = index;
      }
      if (subtreeAddr)
        addr.set(subtreeAddr.subarray(0, OFFSET_TREE + 8));
      if (tree !== void 0) {
        let t = tree;
        for (let i = 7; i >= 0; i--, t >>= _8n)
          addr[OFFSET_TREE + i] = Number(t & _0xffn);
      }
      if (keypair !== void 0) {
        addr[OFFSET_KP_ADDR1] = keypair;
        if (TREE_HEIGHT > 8)
          addr[OFFSET_KP_ADDR2] = keypair >>> 8;
      }
      if (keypairAddr) {
        addr.set(keypairAddr.subarray(0, OFFSET_TREE + 8));
        addr[OFFSET_KP_ADDR1] = keypairAddr[OFFSET_KP_ADDR1];
        if (TREE_HEIGHT > 8)
          addr[OFFSET_KP_ADDR2] = keypairAddr[OFFSET_KP_ADDR2];
      }
      return addr;
    };
    const chainCoder = base2b(WOTS_LEN2, WOTS_LOGW);
    const chainLengths = (msg) => {
      const W1 = base2b(WOTS_LEN1, WOTS_LOGW)(msg);
      let csum = 0;
      for (let i = 0; i < W1.length; i++)
        csum += W - 1 - W1[i];
      csum <<= (8 - WOTS_LEN2 * WOTS_LOGW % 8) % 8;
      const W2 = chainCoder(numberToBytesBE(csum, Math.ceil(WOTS_LEN2 * WOTS_LOGW / 8)));
      const lengths = new Uint32Array(WOTS_LEN);
      lengths.set(W1);
      lengths.set(W2, W1.length);
      return lengths;
    };
    const messageToIndices = base2b(K, A);
    const TREE_BITS = TREE_HEIGHT * (D2 - 1);
    const LEAF_BITS = TREE_HEIGHT;
    const hashMsgCoder = splitCoder("hashedMessage", Math.ceil(A * K / 8), Math.ceil(TREE_BITS / 8), Math.ceil(TREE_HEIGHT / 8));
    const hashMessage = (R, pkSeed, msg, context) => {
      const rawContext = context;
      const digest = rawContext.Hmsg(R, pkSeed, msg, hashMsgCoder.bytesLen);
      const [md, tmpIdxTree, tmpIdxLeaf] = hashMsgCoder.decode(digest);
      const tree = bytesToNumberBE(tmpIdxTree) & getMaskBig(TREE_BITS);
      const leafIdx = Number(bytesToNumberBE(tmpIdxLeaf)) & getMask(LEAF_BITS);
      return { tree, leafIdx, md };
    };
    const treehash = (height, fn) => function treehash_i(context, leafIdx, idxOffset, treeAddr, info) {
      const rawContext = context;
      const leafFn = fn;
      const maxIdx = (1 << height) - 1;
      const stack = new Uint8Array(height * N2);
      const authPath = new Uint8Array(height * N2);
      const current = new Uint8Array(2 * N2);
      const cur0 = current.subarray(0, N2);
      const cur1 = current.subarray(N2);
      for (let idx = 0; ; idx++) {
        const addrOffset = idx + idxOffset;
        cur1.set(leafFn(leafIdx, addrOffset, rawContext, info));
        let h3 = 0;
        for (let i = idx, o = idxOffset, l = leafIdx; ; h3++, i >>>= 1, l >>>= 1, o >>>= 1) {
          if (h3 === height)
            return { root: cur1, authPath };
          if ((i ^ l) === 1)
            authPath.subarray(h3 * N2).set(cur1);
          if ((i & 1) === 0 && idx < maxIdx)
            break;
          setAddr({ height: h3 + 1, index: (i >> 1) + (o >> 1) }, treeAddr);
          cur0.set(stack.subarray(h3 * N2).subarray(0, N2));
          cur1.set(rawContext.thashN(2, current, treeAddr));
        }
        stack.subarray(h3 * N2).set(cur1);
      }
      throw new Error("Unreachable code path reached, report this error");
    };
    const wotsTreehash = treehash(TREE_HEIGHT, (leafIdx, addrOffset, context, info) => {
      const rawContext = context;
      const wotsPk = new Uint8Array(WOTS_LEN * N2);
      const wotsKmask = addrOffset === leafIdx ? 0 : ~0 >>> 0;
      setAddr({ keypair: addrOffset }, info.leafAddr);
      setAddr({ keypair: addrOffset }, info.pkAddr);
      for (let i = 0; i < WOTS_LEN; i++) {
        const wotsK = info.wotsSteps[i] | wotsKmask;
        const pk = wotsPk.subarray(i * N2, (i + 1) * N2);
        setAddr({ chain: i, hash: 0, type: AddressType.WOTSPRF }, info.leafAddr);
        pk.set(rawContext.PRFaddr(info.leafAddr));
        setAddr({ type: AddressType.WOTS }, info.leafAddr);
        for (let k = 0; ; k++) {
          if (k === wotsK)
            info.wotsSig.subarray(i * N2).set(pk);
          if (k === W - 1)
            break;
          setAddr({ hash: k }, info.leafAddr);
          pk.set(rawContext.thash1(pk, info.leafAddr));
        }
      }
      return rawContext.thashN(WOTS_LEN, wotsPk, info.pkAddr);
    });
    const forsTreehash = treehash(A, (_, addrOffset, context, forsLeafAddr) => {
      const rawContext = context;
      setAddr({ type: AddressType.FORSPRF, index: addrOffset }, forsLeafAddr);
      const prf = rawContext.PRFaddr(forsLeafAddr);
      setAddr({ type: AddressType.FORSTREE }, forsLeafAddr);
      return rawContext.thash1(prf, forsLeafAddr);
    });
    const merkleSign = (context, wotsAddr, treeAddr, leafIdx, prevRoot = new Uint8Array(N2)) => {
      setAddr({ type: AddressType.HASHTREE }, treeAddr);
      const info = {
        wotsSig: new Uint8Array(wotsCoder.bytesLen),
        wotsSteps: chainLengths(prevRoot),
        leafAddr: setAddr({ subtreeAddr: wotsAddr }),
        pkAddr: setAddr({ type: AddressType.WOTSPK, subtreeAddr: wotsAddr })
      };
      const { root: root2, authPath } = wotsTreehash(context, leafIdx, 0, treeAddr, info);
      return {
        root: root2,
        sigWots: info.wotsSig.subarray(0, WOTS_LEN * N2),
        sigAuth: authPath
      };
    };
    const computeRoot = (leaf, leafIdx, idxOffset, authPath, treeHeight, context, addr) => {
      const rawContext = context;
      const buffer = new Uint8Array(2 * N2);
      const b0 = buffer.subarray(0, N2);
      const b1 = buffer.subarray(N2, 2 * N2);
      if ((leafIdx & 1) !== 0) {
        b1.set(leaf.subarray(0, N2));
        b0.set(authPath.subarray(0, N2));
      } else {
        b0.set(leaf.subarray(0, N2));
        b1.set(authPath.subarray(0, N2));
      }
      leafIdx >>>= 1;
      idxOffset >>>= 1;
      for (let i = 0; i < treeHeight - 1; i++, leafIdx >>= 1, idxOffset >>= 1) {
        setAddr({ height: i + 1, index: leafIdx + idxOffset }, addr);
        const a = authPath.subarray((i + 1) * N2, (i + 2) * N2);
        if ((leafIdx & 1) !== 0) {
          b1.set(rawContext.thashN(2, buffer, addr));
          b0.set(a);
        } else {
          buffer.set(rawContext.thashN(2, buffer, addr));
          b1.set(a);
        }
      }
      setAddr({ height: treeHeight, index: leafIdx + idxOffset }, addr);
      return rawContext.thashN(2, buffer, addr);
    };
    const seedCoder = splitCoder("seed", N2, N2, N2);
    const publicCoder = splitCoder("publicKey", N2, N2);
    const secretCoder = splitCoder("secretKey", N2, N2, publicCoder.bytesLen);
    const forsCoder = vecCoder(splitCoder("fors", N2, N2 * A), K);
    const wotsCoder = vecCoder(splitCoder("wots", WOTS_LEN * N2, TREE_HEIGHT * N2), D2);
    const sigCoder = splitCoder("signature", N2, forsCoder, wotsCoder);
    const internal = Object.freeze({
      info: Object.freeze({ type: "internal-slh-dsa" }),
      lengths: Object.freeze({
        publicKey: publicCoder.bytesLen,
        secretKey: secretCoder.bytesLen,
        signature: sigCoder.bytesLen,
        seed: seedCoder.bytesLen,
        signRand: N2
      }),
      keygen(seed) {
        if (seed !== void 0)
          abytesDoc(seed, seedCoder.bytesLen, "seed");
        seed = seed === void 0 ? randomBytes3(seedCoder.bytesLen) : copyBytes2(seed);
        const [secretSeed, secretPRF, publicSeed] = seedCoder.decode(seed);
        const context = getContext(publicSeed, secretSeed);
        const topTreeAddr = setAddr({ layer: D2 - 1 });
        const wotsAddr = setAddr({ layer: D2 - 1 });
        const { root: root2 } = merkleSign(context, wotsAddr, topTreeAddr, ~0 >>> 0);
        const publicKey = publicCoder.encode([publicSeed, root2]);
        const secretKey = secretCoder.encode([secretSeed, secretPRF, publicKey]);
        context.clean();
        cleanBytes(secretSeed, secretPRF, root2, wotsAddr, topTreeAddr);
        return {
          publicKey,
          secretKey
        };
      },
      getPublicKey: (secretKey) => {
        const [_skSeed, _skPRF, pk] = secretCoder.decode(secretKey);
        return Uint8Array.from(pk);
      },
      sign: (msg, sk, opts2 = {}) => {
        opts2 = validateSigOpts(opts2, INTERNAL_SIG_OPT_KEYS);
        let { extraEntropy: random } = opts2;
        const [skSeed, skPRF, pk] = secretCoder.decode(sk);
        const [pkSeed, _] = publicCoder.decode(pk);
        if (random === false)
          random = copyBytes2(pkSeed);
        else if (random === void 0)
          random = randomBytes3(N2);
        else
          random = copyBytes2(random);
        abytesDoc(random, N2);
        const context = getContext(pkSeed, skSeed);
        const R = context.PRFmsg(skPRF, random, msg);
        let { tree, leafIdx, md } = hashMessage(R, pk, msg, context);
        const wotsAddr = setAddr({
          type: AddressType.WOTS,
          tree,
          keypair: leafIdx
        });
        const roots = [];
        const forsLeaf = setAddr({ keypairAddr: wotsAddr });
        const forsTreeAddr = setAddr({ keypairAddr: wotsAddr });
        const indices = messageToIndices(md);
        const fors = [];
        for (let i = 0; i < indices.length; i++) {
          const idxOffset = i << A;
          setAddr({
            type: AddressType.FORSPRF,
            height: 0,
            index: indices[i] + idxOffset
          }, forsTreeAddr);
          const prf = copyBytes2(context.PRFaddr(forsTreeAddr));
          setAddr({ type: AddressType.FORSTREE }, forsTreeAddr);
          const { root: root3, authPath } = forsTreehash(context, indices[i], idxOffset, forsTreeAddr, forsLeaf);
          roots.push(root3);
          fors.push([prf, authPath]);
        }
        const forsPkAddr = setAddr({
          type: AddressType.FORSPK,
          keypairAddr: wotsAddr
        });
        const root2 = copyBytes2(context.thashN(K, concatBytes(...roots), forsPkAddr));
        const treeAddr = setAddr({ type: AddressType.HASHTREE });
        const wots = [];
        for (let i = 0; i < D2; i++, tree >>= BigInt(TREE_HEIGHT)) {
          setAddr({ tree, layer: i }, treeAddr);
          setAddr({ subtreeAddr: treeAddr, keypair: leafIdx }, wotsAddr);
          const { sigWots, sigAuth, root: r } = merkleSign(context, wotsAddr, treeAddr, leafIdx, root2);
          root2.set(r);
          cleanBytes(r);
          wots.push([sigWots, sigAuth]);
          leafIdx = Number(tree & getMaskBig(TREE_HEIGHT));
        }
        context.clean();
        const SIG = sigCoder.encode([R, fors, wots]);
        cleanBytes(R, random, treeAddr, wotsAddr, forsLeaf, forsTreeAddr, indices, roots);
        return SIG;
      },
      verify: (sig, msg, publicKey, opts2 = {}) => {
        validateVerOpts(opts2, INTERNAL_VER_OPT_KEYS);
        const [pkSeed, pubRoot] = publicCoder.decode(publicKey);
        const pk = publicKey;
        abytesDoc(sig, void 0, "signature");
        if (sig.length !== sigCoder.bytesLen)
          return false;
        const [random, forsVec, wotsVec] = sigCoder.decode(sig);
        const context = getContext(pkSeed);
        let { tree, leafIdx, md } = hashMessage(random, pk, msg, context);
        const wotsAddr = setAddr({
          type: AddressType.WOTS,
          tree,
          keypair: leafIdx
        });
        const roots = [];
        const forsTreeAddr = setAddr({
          type: AddressType.FORSTREE,
          keypairAddr: wotsAddr
        });
        const indices = messageToIndices(md);
        for (let i = 0; i < forsVec.length; i++) {
          const [prf, authPath] = forsVec[i];
          const idxOffset = i << A;
          setAddr({ height: 0, index: indices[i] + idxOffset }, forsTreeAddr);
          const leaf = context.thash1(prf, forsTreeAddr);
          roots.push(copyBytes2(computeRoot(leaf, indices[i], idxOffset, authPath, A, context, forsTreeAddr)));
        }
        const forsPkAddr = setAddr({
          type: AddressType.FORSPK,
          keypairAddr: wotsAddr
        });
        let root2 = copyBytes2(context.thashN(K, concatBytes(...roots), forsPkAddr));
        const treeAddr = setAddr({ type: AddressType.HASHTREE });
        const wotsPkAddr = setAddr({ type: AddressType.WOTSPK });
        const wotsPk = new Uint8Array(WOTS_LEN * N2);
        for (let i = 0; i < wotsVec.length; i++, tree >>= BigInt(TREE_HEIGHT)) {
          const [wots, sigAuth] = wotsVec[i];
          setAddr({ tree, layer: i }, treeAddr);
          setAddr({ subtreeAddr: treeAddr, keypair: leafIdx }, wotsAddr);
          setAddr({ keypairAddr: wotsAddr }, wotsPkAddr);
          const lengths = chainLengths(root2);
          for (let i2 = 0; i2 < WOTS_LEN; i2++) {
            setAddr({ chain: i2 }, wotsAddr);
            const steps = W - 1 - lengths[i2];
            const start = lengths[i2];
            const out = wotsPk.subarray(i2 * N2);
            out.set(wots.subarray(i2 * N2, (i2 + 1) * N2));
            for (let j = start; j < start + steps && j < W; j++) {
              setAddr({ hash: j }, wotsAddr);
              out.set(context.thash1(out, wotsAddr));
            }
          }
          const leaf = context.thashN(WOTS_LEN, wotsPk, wotsPkAddr);
          root2 = copyBytes2(computeRoot(leaf, leafIdx, 0, sigAuth, TREE_HEIGHT, context, treeAddr));
          leafIdx = Number(tree & getMaskBig(TREE_HEIGHT));
        }
        return equalBytes(root2, pubRoot);
      }
    });
    return Object.freeze({
      info: Object.freeze({ type: "slh-dsa" }),
      internal,
      securityLevel,
      lengths: internal.lengths,
      keygen: internal.keygen,
      getPublicKey: internal.getPublicKey,
      sign: (msg, secretKey, opts2 = {}) => {
        opts2 = validateSigOpts(opts2);
        const M = getMessage(msg, opts2.context);
        const res = internal.sign(M, secretKey, { extraEntropy: opts2.extraEntropy });
        cleanBytes(M);
        return res;
      },
      verify: (sig, msg, publicKey, opts2 = {}) => {
        opts2 = validateVerOpts(opts2);
        return internal.verify(sig, getMessage(msg, opts2.context), publicKey);
      },
      prehash: (hash) => {
        checkHash(hash, securityLevel);
        const rawHash = hash;
        return Object.freeze({
          info: Object.freeze({ type: "hashslh-dsa" }),
          lengths: internal.lengths,
          keygen: internal.keygen,
          getPublicKey: internal.getPublicKey,
          sign: (msg, secretKey, opts2 = {}) => {
            opts2 = validateSigOpts(opts2);
            const M = getMessagePrehash(rawHash, msg, opts2.context);
            const res = internal.sign(M, secretKey, { extraEntropy: opts2.extraEntropy });
            cleanBytes(M);
            return res;
          },
          verify: (sig, msg, publicKey, opts2 = {}) => {
            opts2 = validateVerOpts(opts2);
            return internal.verify(sig, getMessagePrehash(rawHash, msg, opts2.context), publicKey);
          }
        });
      }
    });
  }
  var genSha = (h0, h1) => (opts) => (pub_seed, sk_seed) => {
    const { N: N2 } = opts;
    const stats = { prf: 0, thash: 0, hmsg: 0, gen_message_random: 0, mgf1: 0 };
    const counterB = new Uint8Array(4);
    const counterV = createView(counterB);
    const h0ps = h0.create().update(pub_seed).update(new Uint8Array(h0.blockLen - N2));
    const h1ps = h1.create().update(pub_seed).update(new Uint8Array(h1.blockLen - N2));
    const h0tmp = h0ps.clone();
    const h1tmp = h1ps.clone();
    const h0out = new Uint8Array(h0.outputLen);
    const h1out = new Uint8Array(h1.outputLen);
    const prfOut = new Uint8Array(h0.outputLen);
    const h0outN = h0out.subarray(0, N2);
    const h1outN = h1out.subarray(0, N2);
    const prfOutN = prfOut.subarray(0, N2);
    function mgf1(seed, length, hash) {
      stats.mgf1++;
      const out = new Uint8Array(Math.ceil(length / hash.outputLen) * hash.outputLen);
      if (length > 2 ** 32)
        throw new Error("mask too long");
      for (let counter = 0, o = out; o.length; counter++) {
        counterV.setUint32(0, counter, false);
        hash.create().update(seed).update(counterB).digestInto(o);
        o = o.subarray(hash.outputLen);
      }
      cleanBytes(out.subarray(length));
      return out.subarray(0, length);
    }
    const thash = (h3, hTmp, out, outN) => (blocks, input, addr) => {
      stats.thash++;
      const len = blocks * N2;
      h3._cloneInto(hTmp).update(addr).update(input.length === len ? input : input.subarray(0, len)).digestInto(out);
      return outN;
    };
    return {
      PRFaddr: (addr) => {
        if (!sk_seed)
          throw new Error("No sk seed");
        stats.prf++;
        h0ps._cloneInto(h0tmp).update(addr).update(sk_seed).digestInto(prfOut);
        return prfOutN;
      },
      PRFmsg: (skPRF, random, msg) => {
        stats.gen_message_random++;
        return hmac.create(h1, skPRF).update(random).update(msg).digest().subarray(0, N2);
      },
      Hmsg: (R, pk, m, outLen) => {
        stats.hmsg++;
        const seed = concatBytes(R.subarray(0, N2), pk.subarray(0, N2), h1.create().update(R.subarray(0, N2)).update(pk).update(m).digest());
        return mgf1(seed, outLen, h1);
      },
      thash1: thash(h0ps, h0tmp, h0out, h0outN).bind(null, 1),
      thashN: thash(h1ps, h1tmp, h1out, h1outN),
      clean: () => {
        h0ps.destroy();
        h1ps.destroy();
        h0tmp.destroy();
        h1tmp.destroy();
        cleanBytes(h0out, h1out, prfOut);
      }
    };
  };
  var SHA256_SIMPLE = /* @__PURE__ */ (() => ({
    isCompressed: true,
    getContext: genSha(sha256, sha256)
  }))();
  var slh_dsa_sha2_128f = /* @__PURE__ */ (() => gen(PARAMS["128f"], SHA256_SIMPLE))();
  var slh_dsa_sha2_128s = /* @__PURE__ */ (() => gen(PARAMS["128s"], SHA256_SIMPLE))();

  // node_modules/@noble/curves/abstract/modular.js
  var _0n3 = /* @__PURE__ */ BigInt(0);
  var _1n4 = /* @__PURE__ */ BigInt(1);
  var _2n2 = /* @__PURE__ */ BigInt(2);
  var _3n = /* @__PURE__ */ BigInt(3);
  var _4n = /* @__PURE__ */ BigInt(4);
  var _5n = /* @__PURE__ */ BigInt(5);
  var _7n2 = /* @__PURE__ */ BigInt(7);
  var _8n2 = /* @__PURE__ */ BigInt(8);
  var _9n = /* @__PURE__ */ BigInt(9);
  var _15n = /* @__PURE__ */ BigInt(15);
  var _16n = /* @__PURE__ */ BigInt(16);
  var POW_WINDOWED_MIN = /* @__PURE__ */ BigInt("0x10000000000000000");
  function mod(a, b) {
    if (b <= _0n3)
      throw new Error("mod: expected positive modulus, got " + b);
    const result = a % b;
    return result >= _0n3 ? result : b + result;
  }
  function pow(num, power, modulo) {
    if (modulo <= _1n4)
      throw new Error("pow: expected modulus > 1, got " + modulo);
    if (typeof power !== "bigint")
      throw new TypeError("invalid exponent: expected bigint, got " + typeof power);
    if (power < _0n3)
      throw new Error("invalid exponent, negatives unsupported");
    if (power === _0n3)
      return _1n4;
    if (power === _1n4)
      return num;
    let d = num % modulo;
    if (d < _0n3)
      d += modulo;
    if (power < POW_WINDOWED_MIN) {
      let p2 = _1n4;
      while (power > _0n3) {
        if (power & _1n4)
          p2 = p2 * d % modulo;
        d = d * d % modulo;
        power >>= _1n4;
      }
      return p2;
    }
    const digits = [];
    while (power > _0n3) {
      digits.push(Number(power & _15n));
      power >>= _4n;
    }
    const table = new Array(16);
    table[0] = _1n4;
    table[1] = d;
    for (let i = 2; i < 16; i++)
      table[i] = table[i - 1] * d % modulo;
    let p = table[digits[digits.length - 1]];
    for (let w = digits.length - 2; w >= 0; w--) {
      p = p * p % modulo;
      p = p * p % modulo;
      p = p * p % modulo;
      p = p * p % modulo;
      const digit = digits[w];
      if (digit !== 0)
        p = p * table[digit] % modulo;
    }
    return p;
  }
  function pow2(x, power, modulo) {
    if (modulo <= _1n4)
      throw new Error("pow2: expected modulus > 1, got " + modulo);
    if (power < _0n3)
      throw new Error("pow2: expected non-negative exponent, got " + power);
    let res = x;
    while (power-- > _0n3) {
      res *= res;
      res %= modulo;
    }
    return res;
  }
  function invert(number, modulo) {
    if (number === _0n3)
      throw new Error("invert: expected non-zero number");
    if (modulo <= _1n4)
      throw new Error("invert: expected modulus > 1, got " + modulo);
    let a = mod(number, modulo);
    let b = modulo;
    let x = _0n3, u = _1n4;
    while (a !== _0n3) {
      const q = b / a;
      const r = b - a * q;
      const m = x - u * q;
      b = a, a = r, x = u, u = m;
    }
    const gcd = b;
    if (gcd !== _1n4)
      throw new Error("invert: does not exist");
    return mod(x, modulo);
  }
  function invertCt(a, prime) {
    if (prime <= _1n4)
      throw new Error("invertCt: expected prime modulus > 1, got " + prime);
    const an = mod(a, prime);
    if (an === _0n3)
      throw new Error("invertCt: expected non-zero number");
    const inverse = pow(an, prime - _2n2, prime);
    if (mod(an * inverse, prime) !== _1n4)
      throw new Error("invertCt: does not exist");
    return inverse;
  }
  function assertIsSquare(Fp, root2, n) {
    const F2 = Fp;
    if (!F2.eql(F2.sqr(root2), n))
      throw new Error("Cannot find square root");
  }
  function aoddModulus(order, fnName) {
    if ((order & _1n4) === _0n3)
      throw new Error(fnName + ": expected odd modulus, got " + order);
  }
  function sqrt3mod4(Fp, n) {
    const F2 = Fp;
    const p1div4 = (F2.ORDER + _1n4) / _4n;
    const root2 = F2.pow(n, p1div4);
    assertIsSquare(F2, root2, n);
    return root2;
  }
  function sqrt5mod8(Fp, n) {
    const F2 = Fp;
    const p5div8 = (F2.ORDER - _5n) / _8n2;
    const n2 = F2.mul(n, _2n2);
    const v = F2.pow(n2, p5div8);
    const nv = F2.mul(n, v);
    const i = F2.mul(F2.mul(nv, _2n2), v);
    const root2 = F2.mul(nv, F2.sub(i, F2.ONE));
    assertIsSquare(F2, root2, n);
    return root2;
  }
  function sqrt9mod16(P) {
    const Fp_ = Field(P);
    const tn = tonelliShanks(P);
    const c1 = tn(Fp_, Fp_.neg(Fp_.ONE));
    const c2 = tn(Fp_, c1);
    const c3 = tn(Fp_, Fp_.neg(c1));
    const c4 = (P + _7n2) / _16n;
    return ((Fp, n) => {
      const F2 = Fp;
      let tv1 = F2.pow(n, c4);
      let tv2 = F2.mul(tv1, c1);
      const tv3 = F2.mul(tv1, c2);
      const tv4 = F2.mul(tv1, c3);
      const e1 = F2.eql(F2.sqr(tv2), n);
      const e2 = F2.eql(F2.sqr(tv3), n);
      tv1 = F2.cmov(tv1, tv2, e1);
      tv2 = F2.cmov(tv4, tv3, e2);
      const e3 = F2.eql(F2.sqr(tv2), n);
      const root2 = F2.cmov(tv1, tv2, e3);
      assertIsSquare(F2, root2, n);
      return root2;
    });
  }
  function tonelliShanks(P) {
    if (P < _3n)
      throw new Error("sqrt is not defined for small field");
    aoddModulus(P, "tonelliShanks");
    let Q2 = P - _1n4;
    let S = 0;
    while (Q2 % _2n2 === _0n3) {
      Q2 /= _2n2;
      S++;
    }
    let Z = _2n2;
    const _Fp = Field(P);
    while (FpLegendre(_Fp, Z) === 1) {
      if (Z++ > 1e3)
        throw new Error("Cannot find square root: probably non-prime P");
    }
    if (S === 1)
      return sqrt3mod4;
    let cc = _Fp.pow(Z, Q2);
    const Q1div2 = (Q2 + _1n4) / _2n2;
    return function tonelliSlow(Fp, n) {
      const F2 = Fp;
      if (F2.is0(n))
        return n;
      if (FpLegendre(F2, n) !== 1)
        throw new Error("Cannot find square root");
      let M = S;
      let c = F2.mul(F2.ONE, cc);
      let t = F2.pow(n, Q2);
      let R = F2.pow(n, Q1div2);
      while (!F2.eql(t, F2.ONE)) {
        if (F2.is0(t))
          throw new Error("Cannot find square root: probably non-prime P");
        let i = 1;
        let t_tmp = F2.sqr(t);
        while (!F2.eql(t_tmp, F2.ONE)) {
          i++;
          t_tmp = F2.sqr(t_tmp);
          if (i === M)
            throw new Error("Cannot find square root");
        }
        const exponent = _1n4 << BigInt(M - i - 1);
        const b = F2.pow(c, exponent);
        M = i;
        c = F2.sqr(b);
        t = F2.mul(t, c);
        R = F2.mul(R, b);
      }
      return R;
    };
  }
  function FpSqrt(P) {
    aoddModulus(P, "Fp.sqrt");
    if (P % _4n === _3n)
      return sqrt3mod4;
    if (P % _8n2 === _5n)
      return sqrt5mod8;
    if (P % _16n === _9n)
      return sqrt9mod16(P);
    return tonelliShanks(P);
  }
  var FIELD_FIELDS = [
    "create",
    "isValid",
    "is0",
    "neg",
    "inv",
    "sqrt",
    "sqr",
    "eql",
    "add",
    "sub",
    "mul",
    "pow",
    "div",
    "addN",
    "subN",
    "mulN",
    "sqrN"
  ];
  function validateField(field) {
    aobject2(field, "field");
    if (typeof field.ORDER !== "bigint")
      throw new TypeError('param "ORDER" is invalid: expected bigint, got ' + typeof field.ORDER);
    asafenumber(field.BYTES, "BYTES");
    asafenumber(field.BITS, "BITS");
    for (const name of FIELD_FIELDS)
      afunction(field[name], "field." + name);
    if (field.BYTES < 1 || field.BITS < 1)
      throw new Error("invalid field: expected BYTES/BITS > 0");
    if (field.ORDER <= _1n4)
      throw new Error("invalid field: expected ORDER > 1, got " + field.ORDER);
    return field;
  }
  function FpInvertBatch(Fp, nums, passZero = false) {
    validateField(Fp);
    aarray(nums, "nums");
    abool2(passZero, "passZero");
    const F2 = Fp;
    const inverted = new Array(nums.length).fill(passZero ? F2.ZERO : void 0);
    const multipliedAcc = nums.reduce((acc, num, i) => {
      if (F2.is0(num))
        return acc;
      inverted[i] = acc;
      return F2.mul(acc, num);
    }, F2.ONE);
    const invertedAcc = F2.inv(multipliedAcc);
    nums.reduceRight((acc, num, i) => {
      if (F2.is0(num))
        return acc;
      inverted[i] = F2.mul(acc, inverted[i]);
      return F2.mul(acc, num);
    }, invertedAcc);
    return inverted;
  }
  function FpLegendre(Fp, n) {
    validateField(Fp);
    const F2 = Fp;
    aoddModulus(F2.ORDER, "FpLegendre");
    const p1mod2 = (F2.ORDER - _1n4) / _2n2;
    const powered = F2.pow(n, p1mod2);
    const yes = F2.eql(powered, F2.ONE);
    const zero = F2.eql(powered, F2.ZERO);
    const no = F2.eql(powered, F2.neg(F2.ONE));
    if (!yes && !zero && !no)
      throw new Error("invalid Legendre symbol result");
    return yes ? 1 : zero ? 0 : -1;
  }
  function nLength(n, nBitLength) {
    if (nBitLength !== void 0)
      anumber2(nBitLength);
    if (n <= _0n3)
      throw new Error("invalid n length: expected positive n, got " + n);
    if (nBitLength !== void 0 && nBitLength < 1)
      throw new Error("invalid n length: expected positive bit length, got " + nBitLength);
    const bits = bitLen(n);
    if (nBitLength !== void 0 && nBitLength < bits)
      throw new Error(`invalid n length: expected nBitLength (${nBitLength}) >= bitLen(n) (${bits})`);
    const _nBitLength = nBitLength !== void 0 ? nBitLength : bits;
    const nByteLength = Math.ceil(_nBitLength / 8);
    return { nBitLength: _nBitLength, nByteLength };
  }
  var FIELD_SQRT = /* @__PURE__ */ new WeakMap();
  var _Field = class {
    constructor(ORDER, opts = {}) {
      __publicField(this, "ORDER");
      __publicField(this, "BITS");
      __publicField(this, "BYTES");
      __publicField(this, "isLE");
      __publicField(this, "ZERO", _0n3);
      __publicField(this, "ONE", _1n4);
      __publicField(this, "_lengths");
      __publicField(this, "_mod");
      if (ORDER <= _1n4)
        throw new Error("invalid field: expected ORDER > 1, got " + ORDER);
      let _nbitLength = void 0;
      this.isLE = false;
      if (opts != null && typeof opts === "object") {
        if (typeof opts.BITS === "number")
          _nbitLength = opts.BITS;
        if (typeof opts.sqrt === "function")
          Object.defineProperty(this, "sqrt", { value: opts.sqrt, enumerable: true });
        if (typeof opts.isLE === "boolean")
          this.isLE = opts.isLE;
        if (opts.allowedLengths)
          this._lengths = Object.freeze(opts.allowedLengths.slice());
        if (typeof opts.modFromBytes === "boolean")
          this._mod = opts.modFromBytes;
      }
      const { nBitLength, nByteLength } = nLength(ORDER, _nbitLength);
      if (nByteLength > 2048)
        throw new Error("invalid field: expected ORDER of <= 2048 bytes");
      this.ORDER = ORDER;
      this.BITS = nBitLength;
      this.BYTES = nByteLength;
      Object.freeze(this);
    }
    create(num) {
      return mod(num, this.ORDER);
    }
    isValid(num) {
      if (typeof num !== "bigint")
        throw new TypeError("invalid field element: expected bigint, got " + typeof num);
      return _0n3 <= num && num < this.ORDER;
    }
    is0(num) {
      return num === _0n3;
    }
    // is valid and invertible
    isValidNot0(num) {
      return !this.is0(num) && this.isValid(num);
    }
    isOdd(num) {
      return (num & _1n4) === _1n4;
    }
    neg(num) {
      return mod(-num, this.ORDER);
    }
    eql(lhs, rhs) {
      return lhs === rhs;
    }
    sqr(num) {
      return mod(num * num, this.ORDER);
    }
    add(lhs, rhs) {
      return mod(lhs + rhs, this.ORDER);
    }
    sub(lhs, rhs) {
      return mod(lhs - rhs, this.ORDER);
    }
    mul(lhs, rhs) {
      return mod(lhs * rhs, this.ORDER);
    }
    pow(num, power) {
      return pow(num, power, this.ORDER);
    }
    div(lhs, rhs) {
      return mod(lhs * invert(rhs, this.ORDER), this.ORDER);
    }
    // Same as above, but doesn't normalize
    sqrN(num) {
      return num * num;
    }
    addN(lhs, rhs) {
      return lhs + rhs;
    }
    subN(lhs, rhs) {
      return lhs - rhs;
    }
    mulN(lhs, rhs) {
      return lhs * rhs;
    }
    inv(num) {
      return invert(num, this.ORDER);
    }
    sqrt(num) {
      let sqrt = FIELD_SQRT.get(this);
      if (!sqrt)
        FIELD_SQRT.set(this, sqrt = FpSqrt(this.ORDER));
      return sqrt(this, num);
    }
    toBytes(num) {
      return this.isLE ? numberToBytesLE(num, this.BYTES) : numberToBytesBE(num, this.BYTES);
    }
    fromBytes(bytes, skipValidation = false) {
      abytes2(bytes);
      const { _lengths: allowedLengths, BYTES, isLE: isLE2, ORDER, _mod: modFromBytes } = this;
      if (allowedLengths) {
        if (bytes.length < 1 || !allowedLengths.includes(bytes.length) || bytes.length > BYTES) {
          throw new Error("Field.fromBytes: expected " + allowedLengths + " bytes, got " + bytes.length);
        }
        const padded = new Uint8Array(BYTES);
        padded.set(bytes, isLE2 ? 0 : padded.length - bytes.length);
        bytes = padded;
      }
      if (bytes.length !== BYTES)
        throw new Error("Field.fromBytes: expected " + BYTES + " bytes, got " + bytes.length);
      let scalar = isLE2 ? bytesToNumberLE(bytes) : bytesToNumberBE(bytes);
      if (modFromBytes)
        scalar = mod(scalar, ORDER);
      if (!skipValidation) {
        if (!this.isValid(scalar))
          throw new Error("invalid field element: outside of range 0..ORDER");
      }
      return scalar;
    }
    // TODO: we don't need it here, move out to separate fn
    invertBatch(lst) {
      return FpInvertBatch(this, lst, true);
    }
    // We can't move this out because Fp6, Fp12 implement it
    // and it's unclear what to return in there.
    cmov(a, b, condition) {
      abool2(condition, "condition");
      return condition ? b : a;
    }
  };
  function Field(ORDER, opts = {}) {
    Object.freeze(_Field.prototype);
    return new _Field(ORDER, opts);
  }
  function getFieldBytesLength(fieldOrder) {
    if (typeof fieldOrder !== "bigint")
      throw new Error("field order must be bigint");
    if (fieldOrder <= _1n4)
      throw new Error("field order must be greater than 1");
    const bitLength = bitLen(fieldOrder - _1n4);
    return Math.ceil(bitLength / 8);
  }
  function getMinHashLength(fieldOrder) {
    const length = getFieldBytesLength(fieldOrder);
    return length + Math.ceil(length / 2);
  }
  function mapHashToField(key, fieldOrder, isLE2 = false) {
    abytes2(key);
    const len = key.length;
    const fieldLen = getFieldBytesLength(fieldOrder);
    const minLen = Math.max(getMinHashLength(fieldOrder), 16);
    if (len < minLen || len > 1024)
      throw new Error("expected " + minLen + "-1024 bytes of input, got " + len);
    const num = isLE2 ? bytesToNumberLE(key) : bytesToNumberBE(key);
    const reduced = mod(num, fieldOrder - _1n4) + _1n4;
    return isLE2 ? numberToBytesLE(reduced, fieldLen) : numberToBytesBE(reduced, fieldLen);
  }

  // node_modules/@noble/curves/abstract/curve.js
  var _0n4 = /* @__PURE__ */ BigInt(0);
  var _1n5 = /* @__PURE__ */ BigInt(1);
  var _4n2 = /* @__PURE__ */ BigInt(4);
  var BLIND_BYTES = 16;
  var BLIND_BITS = 128;
  var FW_WINDOW = 5;
  var TABLE_BYTES_MAX = /* @__PURE__ */ (() => 2 ** 31)();
  function validatePointCons(Point) {
    const pc = Point;
    if (typeof pc !== "function")
      throw new TypeError('"Point" expected constructor, got type=' + typeof Point);
    afunction(pc.fromAffine, "Point.fromAffine");
    afunction(pc.fromBytes, "Point.fromBytes");
    afunction(pc.fromHex, "Point.fromHex");
    aobject2(pc.BASE, "Point.BASE");
    aobject2(pc.ZERO, "Point.ZERO");
    validateField(pc.Fp);
    validateField(pc.Fn);
  }
  function normalizeZ(c, points) {
    validatePointCons(c);
    validateMSMPoints(points, c);
    const invertedZs = FpInvertBatch(c.Fp, points.map((p) => p.Z));
    return points.map((p, i) => c.fromAffine(p.toAffine(invertedZs[i])));
  }
  function validateW(W, bits, min = 1) {
    if (!Number.isSafeInteger(W) || W < min || W > bits)
      throw new Error("invalid window size, expected [" + min + ".." + bits + "], got W=" + W);
  }
  function validateTableBytes(numPoints, fpBytes) {
    const bytes = numPoints * (4 * fpBytes + 128);
    if (bytes > TABLE_BYTES_MAX)
      throw new Error("invalid window size: table would need ~" + Math.ceil(bytes / 2 ** 20) + " MiB, max " + TABLE_BYTES_MAX / 2 ** 20 + " MiB");
  }
  function probeRandomBytes(randomBytes4, length) {
    if (randomBytes4 === void 0)
      return void 0;
    afunction(randomBytes4, "randomBytes");
    try {
      const probe = randomBytes4(length);
      if (!isBytes2(probe) || probe.length !== length)
        return void 0;
    } catch {
      return void 0;
    }
    return randomBytes4;
  }
  function validateMSMPoints(points, c) {
    aarray(points, "points");
    points.forEach((p, i) => {
      if (!(p instanceof c))
        throw new Error("invalid point at index " + i);
    });
  }
  function validateMSMScalars(scalars, field, maxScalar) {
    if (!Array.isArray(scalars))
      throw new Error("array of scalars expected");
    scalars.forEach((s, i) => {
      const ok = maxScalar === void 0 ? field.isValid(s) : isPosBig(s) && s < maxScalar;
      if (!ok)
        throw new Error("invalid scalar at index " + i);
    });
  }
  var pointWindowSizes = /* @__PURE__ */ new WeakMap();
  function getWindowSize(P) {
    return pointWindowSizes.get(P) || 1;
  }
  function oddMultiples(p, size) {
    const dbl = p.double();
    const t = [p];
    for (let j = 1; j < size; j++)
      t.push(t[j - 1].add(dbl));
    return t;
  }
  function wnafDigits(n, W) {
    const size = 2 ** W;
    const half = size / 2;
    const mask = BigInt(size - 1);
    const d = [];
    while (n > _0n4) {
      let w = 0;
      if (n & _1n5) {
        w = Number(n & mask);
        if (w >= half)
          w -= size;
        n -= BigInt(w);
      }
      d.push(w);
      n >>= _1n5;
    }
    return d;
  }
  function signedWindowDigits(n, W, windows) {
    const size = 2 ** W;
    const half = size / 2;
    const mask = BigInt(size - 1);
    const shiftBy = BigInt(W);
    const d = [];
    for (let w = 0; w < windows; w++) {
      let v = Number(n & mask);
      n >>= shiftBy;
      if (v > half) {
        v -= size;
        n += _1n5;
      }
      d.push(v);
    }
    if (n !== _0n4)
      throw new Error("invalid wnaf");
    return d;
  }
  function wnafWalk(zero, tables, digits) {
    let max = 0;
    for (const d of digits)
      max = Math.max(max, d.length);
    let acc = zero;
    for (let bit = max - 1; bit >= 0; bit--) {
      if (bit !== max - 1)
        acc = acc.double();
      for (let i = 0; i < digits.length; i++) {
        const w = digits[i][bit];
        if (w) {
          const item = tables[i][Math.abs(w) - 1 >> 1];
          acc = acc.add(w < 0 ? item.negate() : item);
        }
      }
    }
    return acc;
  }
  var ScalarMultiplier = class {
    // Parametrized with a given Point class (not individual point)
    constructor(Point, randomBytes4) {
      __publicField(this, "Point");
      __publicField(this, "BASE");
      __publicField(this, "ZERO");
      __publicField(this, "randomBytes");
      __publicField(this, "wnafPrecomputes", /* @__PURE__ */ new WeakMap());
      __publicField(this, "baseCanBeBlinded");
      __publicField(this, "bits");
      validatePointCons(Point);
      this.randomBytes = probeRandomBytes(randomBytes4, BLIND_BYTES);
      this.Point = Point;
      this.BASE = Point.BASE;
      this.ZERO = Point.ZERO;
      this.bits = Point.Fn.BITS;
    }
    /**
     * Creates a signed fixed-window wNAF precomputation table: for every window w, the
     * multiples `[1..2^(W−1)]⋅2^(w⋅W)⋅P`, flattened. All doublings are baked into the table,
     * so cached multiplication is additions-only. `windows = ceil(bits/W) + 1`: the extra
     * window absorbs the final carry of signed-digit recoding.
     * For a 256-bit curve and W=6, the table is 44⋅32 = 1408 points.
     * @param point - Point instance
     * @param W - window size
     * @param bits - scalar bitlength the table must cover
     */
    buildWnafTable(point, W, bits) {
      const windows = Math.ceil(bits / W) + 1;
      const half = 2 ** (W - 1);
      const comp = [];
      let base = point;
      for (let w = 0; w < windows; w++) {
        let acc = base;
        for (let i = 0; i < half; i++) {
          comp.push(acc);
          acc = acc.add(base);
        }
        base = comp[comp.length - 1].double();
      }
      return { W, bits, windows, comp };
    }
    /**
     * Implements ec multiplication using precomputed signed fixed-window wNAF tables.
     * Constant-time: fixed window count with one table addition per window — zero digits feed
     * the fake accumulator — and no doublings; the lookup scans the whole window slice.
     * Scalar bounds are validated by the public entry points ({@link ScalarMultiplier.mulCT},
     * {@link ScalarMultiplier.mulCTBlinded}, {@link ScalarMultiplier.mulUnsafe});
     * signedWindowDigits throws if `n` exceeds the table.
     * @returns real and fake (for const-time) points
     */
    wnafCachedCT(precomputes, n) {
      const { W, windows, comp } = precomputes;
      const half = 2 ** (W - 1);
      const digits = signedWindowDigits(n, W, windows);
      let p = this.ZERO;
      let f = this.BASE;
      for (let w = 0; w < windows; w++) {
        const digit = digits[w];
        const start = w * half;
        const idx = Math.abs(digit) - 1;
        let sel = comp[start];
        for (let i = 1; i < half; i++)
          sel = i === idx ? comp[start + i] : sel;
        const neg = sel.negate();
        if (digit === 0)
          f = f.add(comp[start]);
        else
          p = p.add(digit < 0 ? neg : sel);
      }
      return { p, f };
    }
    // Cache key is point identity plus (W, bits); at most two entries exist per point (public-width
    // `Fn.BITS` and blinded `Fn.BITS + BLIND_BITS`). Callers must not reuse the same point with
    // incompatible `transform(...)` layouts and expect a separate cache entry.
    getWnafPrecomputes(W, point, bits, transform) {
      let entries = this.wnafPrecomputes.get(point);
      let comp = entries?.find((entry) => entry.W === W && entry.bits === bits);
      if (!comp) {
        comp = this.buildWnafTable(point, W, bits);
        if (typeof transform === "function")
          comp = { ...comp, comp: transform(comp.comp) };
        if (!entries) {
          entries = [];
          this.wnafPrecomputes.set(point, entries);
        }
        entries.push(comp);
      }
      return comp;
    }
    assertPoint(point) {
      if (!(point instanceof this.Point))
        throw new TypeError('"point" expected Point instance, got type=' + typeof point);
    }
    // Shared prologue of the constant-time entry points. Rejects scalar 0: in key/signature-style
    // callers a zero scalar means broken upstream plumbing, and concrete Points already reject it.
    // Uses inRange instead of Fn.isValidNot0: validateField() only certifies the arithmetic subset.
    validateMulInput(point, scalar) {
      this.assertPoint(point);
      if (!inRange(scalar, _1n5, this.Point.Fn.ORDER))
        throw new Error("invalid scalar");
    }
    // Constant-time dispatch shared by mulCT / mulCTBlinded. Un-precomputed points (W===1, e.g.
    // ECDH peer keys) skip building a throwaway cached table in favor of a small fixed-window
    // multiply. `n` must be < 2^bits.
    runCT(point, n, bits, transform) {
      const W = getWindowSize(point);
      if (W === 1)
        return this.fixedWindowCT(point, n, bits);
      return this.wnafCachedCT(this.getWnafPrecomputes(W, point, bits, transform), n);
    }
    mulCT(point, scalar, transform) {
      this.validateMulInput(point, scalar);
      return this.runCT(point, scalar, this.bits, transform);
    }
    mulCTBlinded(point, scalar, transform) {
      this.validateMulInput(point, scalar);
      if (this.randomBytes === void 0)
        throw new Error("randomBytes is required for scalar blinding");
      const bits = this.Point.Fn.BITS + BLIND_BITS;
      const blind = this.randomBytes(BLIND_BYTES);
      if (!isBytes2(blind) || blind.length !== BLIND_BYTES)
        throw new Error("randomBytes returned invalid byte array");
      blind[0] = blind[0] & 63 | 128;
      const n = scalar + bytesToNumberBE(blind) * this.Point.Fn.ORDER;
      return this.runCT(point, n, bits, transform);
    }
    /**
     * Constant-time multiplication `n*point` for an un-precomputed point, via a small fixed window.
     * A cached wNAF table only pays off when reused; a flat 2^FW_WINDOW table (`size-1` adds) is
     * far cheaper to build for a single use. The point-operation sequence is independent of `n`:
     * build the table, then per window exactly FW_WINDOW doublings, a data-oblivious scan over
     * every table entry, and one addition (adds the identity when the window digit is 0 — never
     * skipped).
     *
     * `n` must be `< 2^bits`. Assumes complete addition (adding the identity costs the same as any
     * add), which holds for the Weierstrass/Edwards point types used here. The table is left in
     * projective form (no normalizeZ): normalizing this small a table costs more than the
     * mixed-add savings it would buy for a single multiply.
     * @returns real point `p`; `f` duplicates it only to match {@link wnafCachedCT}'s return shape
     * (this path needs no fake accumulator — its op-count is already scalar-independent).
     */
    fixedWindowCT(point, n, bits) {
      const W = FW_WINDOW;
      const size = 1 << W;
      const mask = bitMask(W);
      const table = new Array(size);
      table[0] = this.ZERO;
      for (let i = 1; i < size; i++)
        table[i] = table[i - 1].add(point);
      const windows = Math.ceil(bits / W);
      let acc = this.ZERO;
      for (let window2 = windows - 1; window2 >= 0; window2--) {
        if (window2 !== windows - 1)
          for (let d = 0; d < W; d++)
            acc = acc.double();
        const digit = Number(n >> BigInt(window2 * W) & mask);
        let sel = table[0];
        for (let i = 1; i < size; i++)
          sel = i === digit ? table[i] : sel;
        acc = acc.add(sel);
      }
      return { p: acc, f: acc };
    }
    shouldBlind(point, cofactor) {
      if (this.randomBytes === void 0)
        return false;
      if (cofactor === _1n5)
        return true;
      if (point !== this.BASE)
        return false;
      if (this.baseCanBeBlinded === void 0)
        this.baseCanBeBlinded = this.mulUnsafe(this.BASE, this.Point.Fn.ORDER).is0();
      return this.baseCanBeBlinded;
    }
    mulSecret(point, scalar, cofactor, transform) {
      return this.shouldBlind(point, cofactor) ? this.mulCTBlinded(point, scalar, transform) : this.mulCT(point, scalar, transform);
    }
    mulUnsafe(point, scalar, transform) {
      this.assertPoint(point);
      if (!isPosBig(scalar))
        throw new Error("invalid scalar");
      const W = getWindowSize(point);
      if (W === 1 || scalar >= this.Point.Fn.ORDER)
        return mulAddUnsafe(this.Point, [point], [scalar], true);
      const precomputes = this.getWnafPrecomputes(W, point, this.bits, transform);
      return this.wnafCachedCT(precomputes, scalar).p;
    }
    // Remembers the window size used for precomputed wNAF multiplication of the given point
    // and drops any previously built tables. Usually only the base point is precomputed.
    // W=1 resets the point to the un-precomputed (table-less) paths.
    // W is additionally capped so tables stay under ~2 GiB ({@link TABLE_BYTES_MAX}).
    setWindowSize(point, W) {
      this.assertPoint(point);
      validateW(W, this.bits);
      const windows = Math.ceil((this.bits + BLIND_BITS) / W) + 1;
      validateTableBytes(windows * 2 ** (W - 1), this.Point.Fp.BYTES);
      pointWindowSizes.set(point, W);
      this.wnafPrecomputes.delete(point);
    }
    // True when a window size is set: tables themselves are built lazily on first multiply.
    hasWindowSize(point) {
      return getWindowSize(point) !== 1;
    }
  };
  function mulAddUnsafe(c, points, scalars, allowOversized = false) {
    validatePointCons(c);
    validateMSMPoints(points, c);
    abool2(allowOversized, "allowOversized");
    validateMSMScalars(scalars, c.Fn, allowOversized ? c.Fn.ORDER ** _4n2 : void 0);
    if (points.length !== scalars.length)
      throw new Error("arrays of points and scalars must have equal length");
    const tables = points.map((p) => oddMultiples(p, 4));
    const digits = scalars.map((n) => wnafDigits(n, 4));
    return wnafWalk(c.ZERO, tables, digits);
  }
  function createField(order, field, isLE2) {
    if (field) {
      if (field.ORDER !== order)
        throw new Error("Field.ORDER must match order: Fp == p, Fn == n");
      validateField(field);
      return field;
    } else {
      return Field(order, { isLE: isLE2 });
    }
  }
  function createCurveFields(type, CURVE, curveOpts = {}, FpFnLE) {
    if (type !== "weierstrass" && type !== "edwards")
      throw new Error('expected curve type "weierstrass" or "edwards"');
    if (FpFnLE === void 0)
      FpFnLE = type === "edwards";
    if (!CURVE || typeof CURVE !== "object")
      throw new Error(`expected valid ${type} CURVE object`);
    validateObject(curveOpts);
    for (const p of ["p", "n", "h"]) {
      const val = CURVE[p];
      if (!(isPosBig(val) && val !== _0n4))
        throw new Error(`CURVE.${p} must be positive bigint`);
    }
    const Fp = createField(CURVE.p, curveOpts.Fp, FpFnLE);
    const Fn = createField(CURVE.n, curveOpts.Fn, FpFnLE);
    const _b = type === "weierstrass" ? "b" : "d";
    const params = ["Gx", "Gy", "a", _b];
    for (const p of params) {
      if (!Fp.isValid(CURVE[p]))
        throw new Error(`CURVE.${p} must be valid field element of CURVE.Fp`);
    }
    CURVE = Object.freeze(Object.assign({}, CURVE));
    return { CURVE, Fp, Fn };
  }
  function createKeygen(randomSecretKey, getPublicKey) {
    return function keygen(seed) {
      const secretKey = randomSecretKey(seed);
      return { secretKey, publicKey: getPublicKey(secretKey) };
    };
  }

  // node_modules/@noble/curves/abstract/fft.js
  function checkU32(n, title = "n") {
    if (typeof n !== "number")
      throw new TypeError(`wrong u32 integer "${title}": expected number, got type=${typeof n}`);
    if (!Number.isSafeInteger(n) || n < 0 || n > 4294967295)
      throw new RangeError(`wrong u32 integer "${title}": expected 0..4294967295, got ${n}`);
    return n;
  }
  function isPowerOfTwo(x) {
    checkU32(x, "x");
    return (x & x - 1) === 0 && x !== 0;
  }
  function reverseBits(n, bits) {
    checkU32(n);
    if (typeof bits !== "number")
      throw new TypeError('"bits" expected number, got type=' + typeof bits);
    if (!Number.isSafeInteger(bits) || bits < 0 || bits > 32)
      throw new Error(`expected integer 0 <= bits <= 32, got ${bits}`);
    let reversed = 0;
    for (let i = 0; i < bits; i++, n >>>= 1)
      reversed = reversed << 1 | n & 1;
    return reversed >>> 0;
  }
  function log2(n) {
    checkU32(n);
    return 31 - Math.clz32(n);
  }
  function bitReversalInplace(values) {
    if (!values || typeof values !== "object" || typeof values.length !== "number")
      throw new TypeError('"values" expected array-like, got type=' + typeof values);
    const n = values.length;
    if (!isPowerOfTwo(n))
      throw new Error("expected positive power-of-two length, got " + n);
    const bits = log2(n);
    for (let i = 0; i < n; i++) {
      const j = reverseBits(i, bits);
      if (i < j) {
        const tmp = values[i];
        values[i] = values[j];
        values[j] = tmp;
      }
    }
    return values;
  }
  var FFTCore = (F2, coreOpts) => {
    validateObject(coreOpts, { N: "number", roots: "object", dit: "boolean" }, { invertButterflies: "boolean", skipStages: "number", brp: "boolean" }, "coreOpts");
    const { N: N2, roots, dit, invertButterflies = false, skipStages = 0, brp = true } = coreOpts;
    checkU32(N2, "coreOpts.N");
    const bits = log2(N2);
    if (!isPowerOfTwo(N2))
      throw new Error("FFT: Polynomial size should be power of two");
    checkU32(skipStages, "coreOpts.skipStages");
    const maxSkipStages = bits === 0 ? 0 : bits - 1;
    if (skipStages > maxSkipStages)
      throw new Error(`FFT: wrong skipStages: expected 0 <= skipStages <= ${maxSkipStages}`);
    if (roots.length !== N2)
      throw new Error(`FFT: wrong roots length: expected ${N2}, got ${roots.length}`);
    const isDit = dit !== invertButterflies;
    return (values) => {
      if (values.length !== N2)
        throw new Error("FFT: wrong Polynomial length");
      if (dit && brp)
        bitReversalInplace(values);
      for (let i = 0, g = 1; i < bits - skipStages; i++) {
        const s = dit ? i + 1 + skipStages : bits - i;
        const m = 1 << s;
        const m2 = m >> 1;
        const stride = N2 >> s;
        for (let k = 0; k < N2; k += m) {
          for (let j = 0, grp = g++; j < m2; j++) {
            const rootPos = invertButterflies ? dit ? N2 - grp : grp : j * stride;
            const i0 = k + j;
            const i1 = k + j + m2;
            const omega = roots[rootPos];
            const b = values[i1];
            const a = values[i0];
            if (isDit) {
              const t = F2.mul(b, omega);
              values[i0] = F2.add(a, t);
              values[i1] = F2.sub(a, t);
            } else if (invertButterflies) {
              values[i0] = F2.add(b, a);
              values[i1] = F2.mul(F2.sub(b, a), omega);
            } else {
              values[i0] = F2.add(a, b);
              values[i1] = F2.mul(F2.sub(a, b), omega);
            }
          }
        }
      }
      if (!dit && brp)
        bitReversalInplace(values);
      return values;
    };
  };

  // node_modules/@noble/curves/abstract/der.js
  var _0n5 = /* @__PURE__ */ BigInt(0);
  var DERErr = class extends Error {
    constructor(m = "") {
      super(m);
    }
  };
  var _DER = {
    // asn.1 DER encoding utils
    Err: DERErr,
    // Basic building block is TLV (Tag-Length-Value)
    _tlv: {
      encode: (tag, data) => {
        const { Err: E } = _DER;
        asafenumber(tag, "tag");
        if (tag < 0 || tag > 255)
          throw new E("tlv.encode: wrong tag");
        astring(data, "data");
        if (data.length & 1)
          throw new E("tlv.encode: unpadded data");
        const dataLen = data.length / 2;
        const len = numberToHexUnpadded(dataLen);
        if (len.length / 2 & 128)
          throw new E("tlv.encode: long form length too big");
        const lenLen = dataLen > 127 ? numberToHexUnpadded(len.length / 2 | 128) : "";
        const t = numberToHexUnpadded(tag);
        return t + lenLen + len + data;
      },
      // v - value, l - left bytes (unparsed)
      decode(tag, data) {
        const { Err: E } = _DER;
        data = abytes2(data, void 0, "DER data");
        let pos = 0;
        if (tag < 0 || tag > 255)
          throw new E("tlv.decode: wrong tag");
        if (data.length < 2 || data[pos++] !== tag)
          throw new E("tlv.decode: wrong tlv");
        const first = data[pos++];
        const isLong = !!(first & 128);
        let length = 0;
        if (!isLong)
          length = first;
        else {
          const lenLen = first & 127;
          if (!lenLen)
            throw new E("tlv.decode(long): indefinite length not supported");
          if (lenLen > 4)
            throw new E("tlv.decode(long): byte length is too big");
          const lengthBytes = data.subarray(pos, pos + lenLen);
          if (lengthBytes.length !== lenLen)
            throw new E("tlv.decode: length bytes not complete");
          if (lengthBytes[0] === 0)
            throw new E("tlv.decode(long): zero leftmost byte");
          for (const b of lengthBytes)
            length = length << 8 | b;
          pos += lenLen;
          if (length < 128)
            throw new E("tlv.decode(long): not minimal encoding");
        }
        const v = data.subarray(pos, pos + length);
        if (v.length !== length)
          throw new E("tlv.decode: wrong value length");
        return { v, l: data.subarray(pos + length) };
      }
    },
    // https://crypto.stackexchange.com/a/57734 Leftmost bit of first byte is 'negative' flag,
    // since we always use positive integers here. It must always be empty:
    // - add zero byte if exists
    // - if next byte doesn't have a flag, leading zero is not allowed (minimal encoding)
    _int: {
      encode(num) {
        const { Err: E } = _DER;
        abignumber(num);
        if (num < _0n5)
          throw new E("integer: negative integers are not allowed");
        let hex2 = numberToHexUnpadded(num);
        if (Number.parseInt(hex2[0], 16) & 8)
          hex2 = "00" + hex2;
        if (hex2.length & 1)
          throw new E("unexpected DER parsing assertion: unpadded hex");
        return hex2;
      },
      decode(data) {
        const { Err: E } = _DER;
        if (data.length < 1)
          throw new E("invalid signature integer: empty");
        if (data[0] & 128)
          throw new E("invalid signature integer: negative");
        if (data.length > 1 && data[0] === 0 && !(data[1] & 128))
          throw new E("invalid signature integer: unnecessary leading zero");
        return bytesToNumberBE(data);
      }
    },
    toSig(bytes, maxScalarBytes) {
      const { Err: E, _int: int, _tlv: tlv } = _DER;
      if (maxScalarBytes !== void 0) {
        asafenumber(maxScalarBytes, "maxScalarBytes");
        if (maxScalarBytes < 1)
          throw new E("invalid signature: maxScalarBytes must be positive");
      }
      const data = abytes2(bytes, void 0, "signature");
      const { v: seqBytes, l: seqLeftBytes } = tlv.decode(48, data);
      if (seqLeftBytes.length)
        throw new E("invalid signature: left bytes after parsing");
      const { v: rBytes, l: rLeftBytes } = tlv.decode(2, seqBytes);
      const { v: sBytes, l: sLeftBytes } = tlv.decode(2, rLeftBytes);
      if (sLeftBytes.length)
        throw new E("invalid signature: left bytes after parsing");
      if (maxScalarBytes !== void 0 && (rBytes.length > maxScalarBytes || sBytes.length > maxScalarBytes))
        throw new E("invalid signature: integer too large");
      return { r: int.decode(rBytes), s: int.decode(sBytes) };
    },
    hexFromSig(sig) {
      const { _tlv: tlv, _int: int } = _DER;
      validateObject(sig, { r: "bigint", s: "bigint" }, {}, "sig");
      const rs = tlv.encode(2, int.encode(sig.r));
      const ss = tlv.encode(2, int.encode(sig.s));
      const seq = rs + ss;
      return tlv.encode(48, seq);
    }
  };
  var DER = /* @__PURE__ */ (() => {
    Object.freeze(_DER._tlv);
    Object.freeze(_DER._int);
    return Object.freeze(_DER);
  })();

  // node_modules/@noble/curves/abstract/weierstrass.js
  var divNearest = (num, den) => (num + (num >= 0 ? den : -den) / _2n3) / den;
  function _splitEndoScalar(k, basis, n) {
    aInRange("scalar", k, _0n6, n);
    const [[a1, b1], [a2, b2]] = basis;
    const c1 = divNearest(b2 * k, n);
    const c2 = divNearest(-b1 * k, n);
    let k1 = k - c1 * a1 - c2 * a2;
    let k2 = -c1 * b1 - c2 * b2;
    const k1neg = k1 < _0n6;
    const k2neg = k2 < _0n6;
    if (k1neg)
      k1 = -k1;
    if (k2neg)
      k2 = -k2;
    const MAX_NUM = bitMask(Math.ceil(bitLen(n) / 2)) + _1n6;
    if (k1 < _0n6 || k1 >= MAX_NUM || k2 < _0n6 || k2 >= MAX_NUM) {
      throw new Error("splitScalar (endomorphism): failed for k");
    }
    return { k1neg, k1, k2neg, k2 };
  }
  function validateSigFormat(format) {
    if (!["compact", "recovered", "der"].includes(format))
      throw new Error('Signature format must be "compact", "recovered", or "der"');
    return format;
  }
  function validateSigOpts2(opts, def) {
    validateObject(opts);
    const optsn = {};
    for (let optName of Object.keys(def)) {
      optsn[optName] = opts[optName] === void 0 ? def[optName] : opts[optName];
    }
    abool2(optsn.lowS, "lowS");
    abool2(optsn.prehash, "prehash");
    if (optsn.format !== void 0)
      validateSigFormat(optsn.format);
    return optsn;
  }
  var _0n6 = /* @__PURE__ */ BigInt(0);
  var _1n6 = /* @__PURE__ */ BigInt(1);
  var _2n3 = /* @__PURE__ */ BigInt(2);
  var _3n2 = /* @__PURE__ */ BigInt(3);
  var _4n3 = /* @__PURE__ */ BigInt(4);
  function weierstrass(params, extraOpts = {}) {
    const validated = createCurveFields("weierstrass", params, extraOpts);
    const Fp = validated.Fp;
    const Fn = validated.Fn;
    let CURVE = validated.CURVE;
    const { h: cofactor, n: CURVE_ORDER } = CURVE;
    validateObject(extraOpts, {}, {
      allowInfinityPoint: "boolean",
      clearCofactor: "function",
      isTorsionFree: "function",
      fromBytes: "function",
      toBytes: "function",
      endo: "object",
      randomBytes: "function"
    });
    const { endo: endoOpts, allowInfinityPoint, clearCofactor, isTorsionFree, fromBytes, toBytes } = extraOpts;
    const randomBytes4 = extraOpts.randomBytes === void 0 ? randomBytes2 : extraOpts.randomBytes;
    if (endoOpts) {
      if (!Fp.is0(CURVE.a) || typeof endoOpts.beta !== "bigint" || !Array.isArray(endoOpts.basises)) {
        throw new Error('invalid endo: expected "beta": bigint and "basises": array');
      }
    }
    const endo = endoOpts ? {
      beta: endoOpts.beta,
      basises: endoOpts.basises.map((basis) => [...basis])
    } : void 0;
    const lengths = getWLengths(Fp, Fn);
    function assertCompressionIsSupported() {
      if (!Fp.isOdd)
        throw new Error("compression is not supported: Field does not have .isOdd()");
    }
    function pointToBytes(_c, point, isCompressed) {
      if (point.is0()) {
        if (!allowInfinityPoint)
          throw new Error("bad point: ZERO");
        return Uint8Array.of(0);
      }
      const { x, y } = point.toAffine();
      const bx = Fp.toBytes(x);
      abool2(isCompressed, "isCompressed");
      if (isCompressed) {
        assertCompressionIsSupported();
        const hasEvenY = !Fp.isOdd(y);
        return concatBytes2(pprefix(hasEvenY), bx);
      } else {
        return concatBytes2(Uint8Array.of(4), bx, Fp.toBytes(y));
      }
    }
    function pointFromBytes(bytes) {
      abytes2(bytes, void 0, "Point");
      const { publicKey: comp, publicKeyUncompressed: uncomp } = lengths;
      const length = bytes.length;
      const head = bytes[0];
      const tail = bytes.subarray(1);
      if (allowInfinityPoint && length === 1 && head === 0)
        return { x: Fp.ZERO, y: Fp.ZERO };
      if (length === comp && (head === 2 || head === 3)) {
        const x = Fp.fromBytes(tail);
        if (!Fp.isValid(x))
          throw new Error("bad point: is not on curve, wrong x");
        const y2 = weierstrassEquation(x);
        let y;
        try {
          y = Fp.sqrt(y2);
        } catch (sqrtError) {
          const err = sqrtError instanceof Error ? ": " + sqrtError.message : "";
          throw new Error("bad point: is not on curve, sqrt error" + err);
        }
        assertCompressionIsSupported();
        const evenY = Fp.isOdd(y);
        const evenH = (head & 1) === 1;
        if (evenH !== evenY)
          y = Fp.neg(y);
        return { x, y };
      } else if (length === uncomp && head === 4) {
        const L = Fp.BYTES;
        const x = Fp.fromBytes(tail.subarray(0, L));
        const y = Fp.fromBytes(tail.subarray(L, L * 2));
        if (!isValidXY(x, y))
          throw new Error("bad point: is not on curve");
        return { x, y };
      } else {
        throw new Error(`bad point: got length ${length}, expected compressed=${comp} or uncompressed=${uncomp}`);
      }
    }
    const encodePoint = toBytes === void 0 ? pointToBytes : toBytes;
    const decodePoint = fromBytes === void 0 ? pointFromBytes : fromBytes;
    const b3 = Fp.mul(CURVE.b, _3n2);
    const mulA = Fp.is0(CURVE.a) ? (_) => Fp.ZERO : (x) => Fp.mul(CURVE.a, x);
    function weierstrassEquation(x) {
      const x2 = Fp.sqr(x);
      const x3 = Fp.mul(x2, x);
      return Fp.add(Fp.add(x3, Fp.mul(x, CURVE.a)), CURVE.b);
    }
    function isValidXY(x, y) {
      const left = Fp.sqr(y);
      const right = weierstrassEquation(x);
      return Fp.eql(left, right);
    }
    if (!isValidXY(CURVE.Gx, CURVE.Gy))
      throw new Error("bad curve params: generator point");
    const _4a3 = Fp.mul(Fp.pow(CURVE.a, _3n2), _4n3);
    const _27b2 = Fp.mul(Fp.sqr(CURVE.b), BigInt(27));
    if (Fp.is0(Fp.add(_4a3, _27b2)))
      throw new Error("bad curve params: a or b");
    function acoord(title, n, banZero = false) {
      if (!Fp.isValid(n) || banZero && Fp.is0(n))
        throw new Error(`bad point coordinate ${title}`);
      return typeof n === "object" && n !== null ? Fp.create(n) : n;
    }
    function aprjpoint(other) {
      if (!(other instanceof Point))
        throw new Error("Weierstrass Point expected");
    }
    function splitEndoScalarN(k) {
      if (!endo || !endo.basises)
        throw new Error("no endo");
      return _splitEndoScalar(k, endo.basises, Fn.ORDER);
    }
    function pushWnafPair(points, scalars, p, k) {
      if (!Fn.isValid(k))
        throw new RangeError("invalid scalar: out of range");
      if (endo) {
        const { k1neg, k1, k2neg, k2 } = splitEndoScalarN(k);
        const psi = new Point(Fp.mul(p.X, endo.beta), p.Y, p.Z);
        points.push(k1neg ? p.negate() : p, k2neg ? psi.negate() : psi);
        scalars.push(k1, k2);
      } else {
        points.push(p);
        scalars.push(k);
      }
    }
    const validityCache = /* @__PURE__ */ new WeakSet();
    const _Point = class _Point {
      /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
      constructor(X, Y, Z) {
        __publicField(this, "X");
        __publicField(this, "Y");
        __publicField(this, "Z");
        this.X = acoord("x", X);
        this.Y = acoord("y", Y, true);
        this.Z = acoord("z", Z);
        Object.freeze(this);
      }
      static CURVE() {
        return CURVE;
      }
      /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
      static fromAffine(p) {
        const { x, y } = p || {};
        if (!p || !Fp.isValid(x) || !Fp.isValid(y))
          throw new Error("invalid affine point");
        if (p instanceof _Point)
          throw new Error("projective point not allowed");
        if (Fp.is0(x) && Fp.is0(y))
          return _Point.ZERO;
        return new _Point(x, y, Fp.ONE);
      }
      static fromBytes(bytes) {
        const P = _Point.fromAffine(decodePoint(abytes2(bytes, void 0, "point")));
        P.assertValidity();
        return P;
      }
      static fromHex(hex2) {
        return _Point.fromBytes(hexToBytes2(hex2));
      }
      get x() {
        return this.toAffine().x;
      }
      get y() {
        return this.toAffine().y;
      }
      /**
       * @param isLazy - true will defer table computation until the first multiplication
       */
      precompute(windowSize = 6, isLazy = true) {
        wnaf.setWindowSize(this, windowSize);
        if (!isLazy)
          this.multiply(_3n2);
        return this;
      }
      // TODO: return `this`
      /** A point on curve is valid if it conforms to equation. */
      assertValidity() {
        const p = this;
        if (p.is0()) {
          if (allowInfinityPoint && Fp.is0(p.X) && Fp.eql(p.Y, Fp.ONE) && Fp.is0(p.Z))
            return;
          throw new Error("bad point: ZERO");
        }
        if (validityCache.has(p))
          return;
        const { x, y } = p.toAffine();
        if (!Fp.isValid(x) || !Fp.isValid(y))
          throw new Error("bad point: x or y not field elements");
        if (!isValidXY(x, y))
          throw new Error("bad point: equation left != right");
        if (!p.isTorsionFree())
          throw new Error("bad point: not in prime-order subgroup");
        validityCache.add(p);
      }
      hasEvenY() {
        const { y } = this.toAffine();
        if (!Fp.isOdd)
          throw new Error("Field doesn't support isOdd");
        return !Fp.isOdd(y);
      }
      /** Compare one point to another. */
      equals(other) {
        aprjpoint(other);
        const { X: X1, Y: Y1, Z: Z1 } = this;
        const { X: X2, Y: Y2, Z: Z2 } = other;
        const U1 = Fp.eql(Fp.mul(X1, Z2), Fp.mul(X2, Z1));
        const U2 = Fp.eql(Fp.mul(Y1, Z2), Fp.mul(Y2, Z1));
        return U1 && U2;
      }
      /** Flips point to one corresponding to (x, -y) in Affine coordinates. */
      negate() {
        return new _Point(this.X, Fp.neg(this.Y), this.Z);
      }
      // Renes-Costello-Batina exception-free doubling formula.
      // There is 30% faster Jacobian formula, but it is not complete.
      // https://eprint.iacr.org/2015/1060, algorithm 3
      // Cost: 8M + 3S + 3*a + 2*b3 + 15add.
      double() {
        const { X: X1, Y: Y1, Z: Z1 } = this;
        let X3 = Fp.ZERO, Y3 = Fp.ZERO, Z3 = Fp.ZERO;
        let t0 = Fp.mul(X1, X1);
        let t1 = Fp.mul(Y1, Y1);
        let t2 = Fp.mul(Z1, Z1);
        let t3 = Fp.mul(X1, Y1);
        t3 = Fp.add(t3, t3);
        Z3 = Fp.mul(X1, Z1);
        Z3 = Fp.add(Z3, Z3);
        X3 = mulA(Z3);
        Y3 = Fp.mul(b3, t2);
        Y3 = Fp.add(X3, Y3);
        X3 = Fp.sub(t1, Y3);
        Y3 = Fp.add(t1, Y3);
        Y3 = Fp.mul(X3, Y3);
        X3 = Fp.mul(t3, X3);
        Z3 = Fp.mul(b3, Z3);
        t2 = mulA(t2);
        t3 = Fp.sub(t0, t2);
        t3 = mulA(t3);
        t3 = Fp.add(t3, Z3);
        Z3 = Fp.add(t0, t0);
        t0 = Fp.add(Z3, t0);
        t0 = Fp.add(t0, t2);
        t0 = Fp.mul(t0, t3);
        Y3 = Fp.add(Y3, t0);
        t2 = Fp.mul(Y1, Z1);
        t2 = Fp.add(t2, t2);
        t0 = Fp.mul(t2, t3);
        X3 = Fp.sub(X3, t0);
        Z3 = Fp.mul(t2, t1);
        Z3 = Fp.add(Z3, Z3);
        Z3 = Fp.add(Z3, Z3);
        return new _Point(X3, Y3, Z3);
      }
      // Renes-Costello-Batina exception-free addition formula.
      // There is 30% faster Jacobian formula, but it is not complete.
      // https://eprint.iacr.org/2015/1060, algorithm 1
      // Cost: 12M + 0S + 3*a + 3*b3 + 23add.
      add(other) {
        aprjpoint(other);
        const { X: X1, Y: Y1, Z: Z1 } = this;
        const { X: X2, Y: Y2, Z: Z2 } = other;
        let X3 = Fp.ZERO, Y3 = Fp.ZERO, Z3 = Fp.ZERO;
        let t0 = Fp.mul(X1, X2);
        let t1 = Fp.mul(Y1, Y2);
        let t2 = Fp.mul(Z1, Z2);
        let t3 = Fp.add(X1, Y1);
        let t4 = Fp.add(X2, Y2);
        t3 = Fp.mul(t3, t4);
        t4 = Fp.add(t0, t1);
        t3 = Fp.sub(t3, t4);
        t4 = Fp.add(X1, Z1);
        let t5 = Fp.add(X2, Z2);
        t4 = Fp.mul(t4, t5);
        t5 = Fp.add(t0, t2);
        t4 = Fp.sub(t4, t5);
        t5 = Fp.add(Y1, Z1);
        X3 = Fp.add(Y2, Z2);
        t5 = Fp.mul(t5, X3);
        X3 = Fp.add(t1, t2);
        t5 = Fp.sub(t5, X3);
        Z3 = mulA(t4);
        X3 = Fp.mul(b3, t2);
        Z3 = Fp.add(X3, Z3);
        X3 = Fp.sub(t1, Z3);
        Z3 = Fp.add(t1, Z3);
        Y3 = Fp.mul(X3, Z3);
        t1 = Fp.add(t0, t0);
        t1 = Fp.add(t1, t0);
        t2 = mulA(t2);
        t4 = Fp.mul(b3, t4);
        t1 = Fp.add(t1, t2);
        t2 = Fp.sub(t0, t2);
        t2 = mulA(t2);
        t4 = Fp.add(t4, t2);
        t0 = Fp.mul(t1, t4);
        Y3 = Fp.add(Y3, t0);
        t0 = Fp.mul(t5, t4);
        X3 = Fp.mul(t3, X3);
        X3 = Fp.sub(X3, t0);
        t0 = Fp.mul(t3, t1);
        Z3 = Fp.mul(t5, Z3);
        Z3 = Fp.add(Z3, t0);
        return new _Point(X3, Y3, Z3);
      }
      subtract(other) {
        aprjpoint(other);
        return this.add(other.negate());
      }
      is0() {
        return this.equals(_Point.ZERO);
      }
      /**
       * Constant time multiplication.
       * Uses precomputed tables (signed fixed-window wNAF) when available.
       * Uses scalar blinding and avoids endomorphism splitting in the secret-scalar path.
       * @param scalar - by which the point would be multiplied
       * @returns New point
       */
      multiply(scalar) {
        if (!Fn.isValidNot0(scalar))
          throw new RangeError("invalid scalar: out of range");
        const { p, f } = wnaf.mulSecret(this, scalar, cofactor, normalize);
        return normalize([p, f])[0];
      }
      /**
       * Non-constant-time multiplication. Uses width-4 wNAF with GLV endomorphism splitting
       * when available (two half-width scalars sharing one halved doubling chain).
       * It's faster, but should only be used when you don't care about
       * an exposed secret key e.g. sig verification, which works over *public* keys.
       */
      multiplyUnsafe(scalar) {
        const p = this;
        const sc = scalar;
        if (!Fn.isValid(sc))
          throw new RangeError("invalid scalar: out of range");
        if (sc === _0n6 || p.is0())
          return _Point.ZERO;
        if (sc === _1n6)
          return p;
        if (wnaf.hasWindowSize(this))
          return wnaf.mulUnsafe(p, sc, normalize);
        const points = [];
        const scalars = [];
        pushWnafPair(points, scalars, p, sc);
        return mulAddUnsafe(_Point, points, scalars);
      }
      /**
       * Non-constant-time double-scalar multiplication `a⋅this + b⋅other` (Strauss–Shamir).
       * Both walks share one doubling chain via {@link mulAddUnsafe}, and GLV endomorphism
       * (when available) halves the chain again by splitting each scalar into two half-width
       * parts. Used by ECDSA verification and public-key recovery for `R = u1⋅G + u2⋅P`.
       * Only for public scalars.
       */
      mulAddUnsafe(a, other, b) {
        aprjpoint(other);
        const points = [];
        const scalars = [];
        pushWnafPair(points, scalars, this, a);
        pushWnafPair(points, scalars, other, b);
        return mulAddUnsafe(_Point, points, scalars);
      }
      /**
       * Converts Projective point to affine (x, y) coordinates.
       * (X, Y, Z) ∋ (x=X/Z, y=Y/Z).
       * @param invertedZ - Z^-1 (inverted zero) - optional, precomputation is useful for invertBatch
       */
      toAffine(invertedZ) {
        const p = this;
        let iz = invertedZ;
        if (iz != null && !Fp.isValid(iz))
          throw new RangeError('"invertedZ" expected valid field element');
        const { X, Y, Z } = p;
        if (Fp.eql(Z, Fp.ONE))
          return { x: X, y: Y };
        const is0 = p.is0();
        if (iz == null)
          iz = is0 ? Fp.ONE : Fp.inv(Z);
        const x = Fp.mul(X, iz);
        const y = Fp.mul(Y, iz);
        const zz = Fp.mul(Z, iz);
        if (is0)
          return { x: Fp.ZERO, y: Fp.ZERO };
        if (!Fp.eql(zz, Fp.ONE))
          throw new Error("invZ was invalid");
        return { x, y };
      }
      /**
       * Checks whether Point is free of torsion elements (is in prime subgroup).
       * Always torsion-free for cofactor=1 curves.
       */
      isTorsionFree() {
        if (cofactor === _1n6)
          return true;
        if (isTorsionFree)
          return isTorsionFree(_Point, this);
        return wnaf.mulUnsafe(this, CURVE_ORDER).is0();
      }
      clearCofactor() {
        if (cofactor === _1n6)
          return this;
        if (clearCofactor)
          return clearCofactor(_Point, this);
        return this.multiplyUnsafe(cofactor);
      }
      isSmallOrder() {
        if (cofactor === _1n6)
          return this.is0();
        return this.clearCofactor().is0();
      }
      toBytes(isCompressed = true) {
        abool2(isCompressed, "isCompressed");
        this.assertValidity();
        return encodePoint(_Point, this, isCompressed);
      }
      toHex(isCompressed = true) {
        return bytesToHex2(this.toBytes(isCompressed));
      }
      toString() {
        return `<Point ${this.is0() ? "ZERO" : this.toHex()}>`;
      }
    };
    __publicField(_Point, "BASE", new _Point(CURVE.Gx, CURVE.Gy, Fp.ONE));
    __publicField(_Point, "ZERO", new _Point(Fp.ZERO, Fp.ONE, Fp.ZERO));
    __publicField(_Point, "Fp", Fp);
    __publicField(_Point, "Fn", Fn);
    let Point = _Point;
    const normalize = (points) => normalizeZ(Point, points);
    const wnaf = new ScalarMultiplier(Point, randomBytes4);
    if (wnaf.bits >= 6)
      Point.BASE.precompute(6);
    Object.freeze(Point.prototype);
    Object.freeze(Point);
    return Point;
  }
  function pprefix(hasEvenY) {
    return Uint8Array.of(hasEvenY ? 2 : 3);
  }
  function getWLengths(Fp, Fn) {
    return {
      secretKey: Fn.BYTES,
      publicKey: 1 + Fp.BYTES,
      publicKeyUncompressed: 1 + 2 * Fp.BYTES,
      publicKeyHasPrefix: true,
      // Raw compact `(r || s)` signature width; DER and recovered signatures use
      // different lengths outside this helper.
      signature: 2 * Fn.BYTES
    };
  }
  function ecdh(Point, ecdhOpts = {}) {
    validatePointCons(Point);
    const { Fn } = Point;
    const randomBytes_ = ecdhOpts.randomBytes === void 0 ? randomBytes2 : ecdhOpts.randomBytes;
    const lengths = Object.assign(getWLengths(Point.Fp, Fn), {
      seed: Math.max(getMinHashLength(Fn.ORDER), 16)
    });
    function isValidSecretKey(secretKey) {
      try {
        const num = Fn.fromBytes(secretKey);
        return Fn.isValidNot0(num);
      } catch (error) {
        return false;
      }
    }
    function isValidPublicKey(publicKey, isCompressed) {
      const { publicKey: comp, publicKeyUncompressed } = lengths;
      try {
        const l = publicKey.length;
        if (isCompressed === true && l !== comp)
          return false;
        if (isCompressed === false && l !== publicKeyUncompressed)
          return false;
        return !Point.fromBytes(publicKey).is0();
      } catch (error) {
        return false;
      }
    }
    function randomSecretKey(seed) {
      seed = seed === void 0 ? randomBytes_(lengths.seed) : seed;
      return mapHashToField(abytes2(seed, lengths.seed, "seed"), Fn.ORDER);
    }
    function getPublicKey(secretKey, isCompressed = true) {
      return Point.BASE.multiply(Fn.fromBytes(secretKey)).toBytes(isCompressed);
    }
    function isProbPub(item) {
      const { secretKey, publicKey, publicKeyUncompressed } = lengths;
      const allowedLengths = Fn._lengths;
      if (!isBytes2(item))
        return void 0;
      const l = abytes2(item, void 0, "key").length;
      const isPub = l === publicKey || l === publicKeyUncompressed;
      const isSec = l === secretKey || !!allowedLengths?.includes(l);
      if (isPub && isSec)
        return void 0;
      return isPub;
    }
    function getSharedSecret(secretKeyA, publicKeyB, isCompressed = true) {
      if (isProbPub(secretKeyA) === true)
        throw new Error("first arg must be private key");
      if (isProbPub(publicKeyB) === false)
        throw new Error("second arg must be public key");
      const s = Fn.fromBytes(secretKeyA);
      const b = Point.fromBytes(publicKeyB);
      if (b.is0())
        throw new Error("invalid public key: point at infinity");
      return b.multiply(s).toBytes(isCompressed);
    }
    const utils = {
      isValidSecretKey,
      isValidPublicKey,
      randomSecretKey
    };
    const keygen = createKeygen(randomSecretKey, getPublicKey);
    Object.freeze(utils);
    Object.freeze(lengths);
    return Object.freeze({ getPublicKey, getSharedSecret, keygen, Point, utils, lengths });
  }
  function ecdsa(Point, hash, ecdsaOpts = {}) {
    validatePointCons(Point);
    const hash_ = hash;
    ahash(hash_);
    validateObject(ecdsaOpts, {}, {
      hmac: "function",
      lowS: "boolean",
      randomBytes: "function",
      bits2int: "function",
      bits2int_modN: "function"
    });
    const opts = Object.assign({}, ecdsaOpts);
    const randomBytes4 = opts.randomBytes === void 0 ? randomBytes2 : opts.randomBytes;
    const hmac2 = opts.hmac === void 0 ? (key, msg) => hmac(hash_, key, msg) : opts.hmac;
    const { Fp, Fn } = Point;
    const { ORDER: CURVE_ORDER, BITS: fnBits } = Fn;
    const blindLength = getMinHashLength(CURVE_ORDER);
    const csprng = probeRandomBytes(randomBytes4, blindLength);
    const { keygen, getPublicKey, getSharedSecret, utils, lengths } = ecdh(Point, opts);
    const defaultSigOpts = {
      prehash: true,
      lowS: typeof opts.lowS === "boolean" ? opts.lowS : true,
      format: "compact",
      extraEntropy: false
    };
    const hasLargeRecoveryLifts = CURVE_ORDER * _2n3 + _1n6 < Fp.ORDER;
    function isBiggerThanHalfOrder(number) {
      const HALF = CURVE_ORDER >> _1n6;
      return number > HALF;
    }
    function validateRS(title, num) {
      if (!Fn.isValidNot0(num))
        throw new Error(`invalid signature ${title}: out of range 1..Point.Fn.ORDER`);
      return num;
    }
    function assertFieldSignIsSupported() {
      if (!Fp.isOdd)
        throw new Error("Field doesn't support isOdd");
    }
    function getRecoveryBit(x, y, r) {
      assertFieldSignIsSupported();
      return (x === r ? 0 : 2) | Number(Fp.isOdd(y));
    }
    function assertRecoverableCurve() {
      if (hasLargeRecoveryLifts)
        throw new Error('"recovered" sig type is not supported for cofactor >2 curves');
    }
    function validateSigLength(bytes, format) {
      validateSigFormat(format);
      const size = lengths.signature;
      const sizer = format === "compact" ? size : format === "recovered" ? size + 1 : void 0;
      return abytes2(bytes, sizer);
    }
    class Signature {
      constructor(r, s, recovery) {
        __publicField(this, "r");
        __publicField(this, "s");
        __publicField(this, "recovery");
        this.r = validateRS("r", r);
        this.s = validateRS("s", s);
        if (recovery != null) {
          assertRecoverableCurve();
          if (![0, 1, 2, 3].includes(recovery))
            throw new Error("invalid recovery id");
          this.recovery = recovery;
        }
        Object.freeze(this);
      }
      static fromBytes(bytes, format = defaultSigOpts.format) {
        validateSigLength(bytes, format);
        let recid;
        if (format === "der") {
          if (bytes.length > 2 * Fn.BYTES + 16)
            throw new DER.Err("invalid signature: DER signature too long");
          const { r: r2, s: s2 } = DER.toSig(abytes2(bytes), Fn.BYTES + 1);
          return new Signature(r2, s2);
        }
        if (format === "recovered") {
          recid = bytes[0];
          format = "compact";
          bytes = bytes.subarray(1);
        }
        const L = lengths.signature / 2;
        const r = bytes.subarray(0, L);
        const s = bytes.subarray(L, L * 2);
        return new Signature(Fn.fromBytes(r), Fn.fromBytes(s), recid);
      }
      static fromHex(hex2, format) {
        return this.fromBytes(hexToBytes2(hex2), format);
      }
      assertRecovery() {
        const { recovery } = this;
        if (recovery == null)
          throw new Error("invalid recovery id: must be present");
        return recovery;
      }
      addRecoveryBit(recovery) {
        return new Signature(this.r, this.s, recovery);
      }
      // Unlike the top-level helper below, this method expects a digest that has
      // already been hashed to the curve's message representative.
      recoverPublicKey(messageHash) {
        const { r, s } = this;
        const recovery = this.assertRecovery();
        const radj = recovery === 2 || recovery === 3 ? r + CURVE_ORDER : r;
        if (!Fp.isValid(radj))
          throw new Error("invalid recovery id: sig.r+curve.n != R.x");
        const x = Fp.toBytes(radj);
        const R = Point.fromBytes(concatBytes2(pprefix((recovery & 1) === 0), x));
        const ir = Fn.inv(radj);
        const h3 = bits2int_modN(abytes2(messageHash, void 0, "msgHash"));
        const u1 = Fn.create(-h3 * ir);
        const u2 = Fn.create(s * ir);
        const Q2 = Point.BASE.mulAddUnsafe(u1, R, u2);
        if (Q2.is0())
          throw new Error("invalid recovery: point at infinify");
        Q2.assertValidity();
        return Q2;
      }
      // Signatures should be low-s, to prevent malleability.
      hasHighS() {
        return isBiggerThanHalfOrder(this.s);
      }
      toBytes(format = defaultSigOpts.format) {
        validateSigFormat(format);
        if (format === "der")
          return hexToBytes2(DER.hexFromSig(this));
        const { r, s } = this;
        const rb = Fn.toBytes(r);
        const sb = Fn.toBytes(s);
        if (format === "recovered") {
          assertRecoverableCurve();
          return concatBytes2(Uint8Array.of(this.assertRecovery()), rb, sb);
        }
        return concatBytes2(rb, sb);
      }
      toHex(format) {
        return bytesToHex2(this.toBytes(format));
      }
    }
    Object.freeze(Signature.prototype);
    Object.freeze(Signature);
    const bits2int = opts.bits2int === void 0 ? function bits2int_def(bytes) {
      if (bytes.length > 8192)
        throw new Error("input is too large");
      const num = bytesToNumberBE(bytes);
      const delta = bytes.length * 8 - fnBits;
      return delta > 0 ? num >> BigInt(delta) : num;
    } : opts.bits2int;
    const bits2int_modN = opts.bits2int_modN === void 0 ? function bits2int_modN_def(bytes) {
      return Fn.create(bits2int(bytes));
    } : opts.bits2int_modN;
    const ORDER_MASK = bitMask(fnBits);
    function int2octets(num) {
      aInRange("num < 2^" + fnBits, num, _0n6, ORDER_MASK);
      return Fn.toBytes(num);
    }
    function validateMsgAndHash(message, prehash) {
      abytes2(message, void 0, "message");
      return prehash ? abytes2(hash_(message), void 0, "prehashed message") : message;
    }
    function prepSig(message, secretKey, opts2) {
      const { lowS, prehash, extraEntropy } = validateSigOpts2(opts2, defaultSigOpts);
      message = validateMsgAndHash(message, prehash);
      const h1int = bits2int_modN(message);
      const d = Fn.fromBytes(secretKey);
      if (!Fn.isValidNot0(d))
        throw new Error("invalid private key");
      const seedArgs = [int2octets(d), int2octets(h1int)];
      if (extraEntropy != null && extraEntropy !== false) {
        const e = extraEntropy === true ? randomBytes4(lengths.secretKey) : extraEntropy;
        seedArgs.push(abytes2(e, void 0, "extraEntropy"));
      }
      const seed = concatBytes2(...seedArgs);
      const m = h1int;
      function k2sig(kBytes) {
        const k = bits2int(kBytes);
        if (!Fn.isValidNot0(k))
          return;
        const q = Point.BASE.multiply(k).toAffine();
        const r = Fn.create(q.x);
        if (r === _0n6)
          return;
        let s;
        if (csprng !== void 0) {
          const b = bytesToNumberBE(mapHashToField(csprng(blindLength), CURVE_ORDER));
          const ibk = Fn.inv(Fn.mul(b, k));
          const bm = Fn.mul(b, m);
          const bd = Fn.mul(b, d);
          s = Fn.create(ibk * Fn.create(bm + bd * r));
        } else {
          const ik = invertCt(k, CURVE_ORDER);
          s = Fn.create(ik * Fn.create(m + r * d));
        }
        if (s === _0n6)
          return;
        let recovery = getRecoveryBit(q.x, q.y, r);
        let normS = s;
        if (lowS && isBiggerThanHalfOrder(s)) {
          normS = Fn.neg(s);
          recovery ^= 1;
        }
        return new Signature(r, normS, hasLargeRecoveryLifts ? void 0 : recovery);
      }
      return { seed, k2sig };
    }
    function sign(message, secretKey, opts2 = {}) {
      const { seed, k2sig } = prepSig(message, secretKey, opts2);
      const drbg = createHmacDrbg(hash_.outputLen, Fn.BYTES, hmac2);
      const sig = drbg(seed, k2sig);
      return sig.toBytes(opts2.format);
    }
    function verify(signature, message, publicKey, opts2 = {}) {
      const { lowS, prehash, format } = validateSigOpts2(opts2, defaultSigOpts);
      publicKey = abytes2(publicKey, void 0, "publicKey");
      message = validateMsgAndHash(message, prehash);
      if (!isBytes2(signature)) {
        const end = signature instanceof Signature ? ", use sig.toBytes()" : "";
        throw new Error("verify expects Uint8Array signature" + end);
      }
      validateSigLength(signature, format);
      try {
        const sig = Signature.fromBytes(signature, format);
        const P = Point.fromBytes(publicKey);
        if (P.is0())
          return false;
        if (lowS && sig.hasHighS())
          return false;
        const { r, s } = sig;
        const h3 = bits2int_modN(message);
        const is = Fn.inv(s);
        const u1 = Fn.create(h3 * is);
        const u2 = Fn.create(r * is);
        const R = Point.BASE.mulAddUnsafe(u1, P, u2);
        if (R.is0())
          return false;
        const q = R.toAffine();
        const v = Fn.create(q.x);
        if (v !== r)
          return false;
        if (format === "recovered" && sig.recovery !== getRecoveryBit(q.x, q.y, r))
          return false;
        return true;
      } catch (e) {
        return false;
      }
    }
    function recoverPublicKey(signature, message, opts2 = {}) {
      const { prehash } = validateSigOpts2(opts2, defaultSigOpts);
      message = validateMsgAndHash(message, prehash);
      return Signature.fromBytes(signature, "recovered").recoverPublicKey(message).toBytes();
    }
    return Object.freeze({
      keygen,
      getPublicKey,
      getSharedSecret,
      utils,
      lengths,
      Point,
      sign,
      verify,
      recoverPublicKey,
      Signature,
      hash: hash_
    });
  }

  // node_modules/@noble/curves/secp256k1.js
  var secp256k1_CURVE = {
    p: BigInt("0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f"),
    n: BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"),
    h: BigInt(1),
    a: BigInt(0),
    b: BigInt(7),
    Gx: BigInt("0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"),
    Gy: BigInt("0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8")
  };
  var secp256k1_ENDO = {
    beta: BigInt("0x7ae96a2b657c07106e64479eac3434e99cf0497512f58995c1396c28719501ee"),
    basises: [
      [BigInt("0x3086d221a7d46bcde86c90e49284eb15"), -BigInt("0xe4437ed6010e88286f547fa90abfe4c3")],
      [BigInt("0x114ca50f7a8e2f3f657c1108d9d44cfd8"), BigInt("0x3086d221a7d46bcde86c90e49284eb15")]
    ]
  };
  var _2n4 = /* @__PURE__ */ BigInt(2);
  function sqrtMod(y) {
    const P = secp256k1_CURVE.p;
    const _3n3 = BigInt(3), _6n = BigInt(6), _11n = BigInt(11), _22n = BigInt(22);
    const _23n = BigInt(23), _44n = BigInt(44), _88n = BigInt(88);
    const b2 = y * y * y % P;
    const b3 = b2 * b2 * y % P;
    const b6 = pow2(b3, _3n3, P) * b3 % P;
    const b9 = pow2(b6, _3n3, P) * b3 % P;
    const b11 = pow2(b9, _2n4, P) * b2 % P;
    const b22 = pow2(b11, _11n, P) * b11 % P;
    const b44 = pow2(b22, _22n, P) * b22 % P;
    const b88 = pow2(b44, _44n, P) * b44 % P;
    const b176 = pow2(b88, _88n, P) * b88 % P;
    const b220 = pow2(b176, _44n, P) * b44 % P;
    const b223 = pow2(b220, _3n3, P) * b3 % P;
    const t1 = pow2(b223, _23n, P) * b22 % P;
    const t2 = pow2(t1, _6n, P) * b2 % P;
    const root2 = pow2(t2, _2n4, P);
    if (!Fpk1.eql(Fpk1.sqr(root2), y))
      throw new Error("Cannot find square root");
    return root2;
  }
  var Fpk1 = /* @__PURE__ */ Field(secp256k1_CURVE.p, { sqrt: sqrtMod });
  var Pointk1 = /* @__PURE__ */ weierstrass(secp256k1_CURVE, {
    Fp: Fpk1,
    endo: secp256k1_ENDO
  });
  var secp256k1 = /* @__PURE__ */ ecdsa(Pointk1, sha256);

  // src/crypto.js
  var SCHEME_PQ = "slh-dsa-sha2-128s";
  var SCHEME_CLASSICAL = "secp256k1-ecdsa-sha256";
  var PQ_LENGTHS = {
    publicKey: slh_dsa_sha2_128s.lengths.publicKey,
    secretKey: slh_dsa_sha2_128s.lengths.secretKey,
    signature: slh_dsa_sha2_128s.lengths.signature
  };
  var sha256Hex = (bytes) => bytesToHex(sha256(bytes));
  var commitOf = (publicKey) => sha256Hex(publicKey);
  function pqVerify(signature, message, publicKey) {
    try {
      return slh_dsa_sha2_128s.verify(signature, message, publicKey) === true;
    } catch {
      return false;
    }
  }
  function classicalVerify(signature, message, publicKey) {
    try {
      return secp256k1.verify(signature, message, publicKey) === true;
    } catch {
      return false;
    }
  }

  // src/model.js
  function effectiveCommitments(account, checkpoint) {
    return account.commitments.filter((c) => c.registeredAt <= checkpoint).map((c) => c.commit);
  }
  var clone = (x) => JSON.parse(JSON.stringify(x));
  function summarize(state) {
    const accounts = {};
    for (const [id2, a] of Object.entries(state.accounts)) {
      accounts[id2] = { balance: a.balance, authority: a.authority, nonces: a.usedNonces.length };
    }
    return { accounts, recipients: state.recipients };
  }
  function reject(state, reason, signatureValid = null) {
    return { accept: false, reason, signatureValid, state };
  }
  function safeHex(h3) {
    try {
      return typeof h3 === "string" ? hexToBytes(h3) : null;
    } catch {
      return null;
    }
  }
  function evaluate(state, submission) {
    const { payload, auth } = submission;
    const shape = payloadShapeError(payload);
    if (shape) return reject(state, "malformed-payload");
    if (payload.domain !== DOMAIN) return reject(state, "malformed-payload");
    const msg = payloadBytes(payload);
    const pk = safeHex(auth && auth.publicKey);
    const sig = safeHex(auth && auth.signature);
    if (!pk || !sig) return reject(state, "malformed-payload");
    let signatureValid = null;
    if (auth.scheme === SCHEME_PQ) {
      signatureValid = pk.length === PQ_LENGTHS.publicKey ? pqVerify(sig, msg, pk) : false;
    } else if (auth.scheme === SCHEME_CLASSICAL) {
      signatureValid = classicalVerify(sig, msg, pk);
    } else {
      return reject(state, "unsupported-scheme");
    }
    if (payload.network !== state.network) return reject(state, "wrong-network", signatureValid);
    if (payload.scenario !== state.scenario) return reject(state, "wrong-scenario", signatureValid);
    if (payload.checkpoint !== state.checkpoint) return reject(state, "wrong-checkpoint", signatureValid);
    const account = state.accounts[payload.account];
    if (!account) return reject(state, "unknown-account", signatureValid);
    if (account.usedNonces.includes(payload.nonce)) return reject(state, "nonce-reused", signatureValid);
    const next = clone(state);
    const acct = next.accounts[payload.account];
    if (payload.action === "recover") {
      if (auth.scheme === SCHEME_CLASSICAL) return reject(state, "classical-key-cannot-recover", signatureValid);
      if (pk.length !== PQ_LENGTHS.publicKey) return reject(state, "bad-public-key", signatureValid);
      if (!effectiveCommitments(account, state.checkpoint).includes(commitOf(pk))) {
        return reject(state, "no-effective-commitment", signatureValid);
      }
      if (!signatureValid) return reject(state, "bad-signature", signatureValid);
      acct.authority = { type: "pq", commit: payload.destination };
      acct.usedNonces.push(payload.nonce);
      return { accept: true, reason: null, signatureValid, state: next };
    }
    const amount = BigInt(payload.amount);
    if (account.authority.type === "pq") {
      if (auth.scheme === SCHEME_CLASSICAL) return reject(state, "classical-signature-insufficient", signatureValid);
      if (pk.length !== PQ_LENGTHS.publicKey || commitOf(pk) !== account.authority.commit) {
        return reject(state, "not-current-authority", signatureValid);
      }
      if (!signatureValid) return reject(state, "bad-signature", signatureValid);
    } else {
      if (auth.scheme === SCHEME_PQ) return reject(state, "not-current-authority", signatureValid);
      if (effectiveCommitments(account, state.checkpoint).length > 0) {
        return reject(state, "classical-signature-insufficient", signatureValid);
      }
      if (auth.publicKey !== account.classicalKey) return reject(state, "wrong-classical-key", signatureValid);
      if (!signatureValid) return reject(state, "bad-signature", signatureValid);
    }
    if (amount > BigInt(account.balance)) return reject(state, "insufficient-balance", signatureValid);
    acct.balance = (BigInt(account.balance) - amount).toString();
    next.recipients[payload.destination] = (BigInt(next.recipients[payload.destination] || "0") + amount).toString();
    acct.usedNonces.push(payload.nonce);
    return { accept: true, reason: null, signatureValid, state: next };
  }

  // node_modules/@noble/hashes/legacy.js
  var Rho160 = /* @__PURE__ */ Uint8Array.from([
    7,
    4,
    13,
    1,
    10,
    6,
    15,
    3,
    12,
    0,
    9,
    5,
    2,
    14,
    11,
    8
  ]);
  var Id160 = /* @__PURE__ */ (() => Uint8Array.from(new Array(16).fill(0).map((_, i) => i)))();
  var Pi160 = /* @__PURE__ */ (() => Id160.map((i) => (9 * i + 5) % 16))();
  var idxLR = /* @__PURE__ */ (() => {
    const L = [Id160];
    const R = [Pi160];
    const res = [L, R];
    for (let i = 0; i < 4; i++)
      for (let j of res)
        j.push(j[i].map((k) => Rho160[k]));
    return res;
  })();
  var idxL = /* @__PURE__ */ (() => idxLR[0])();
  var idxR = /* @__PURE__ */ (() => idxLR[1])();
  var shifts160 = /* @__PURE__ */ [
    [11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8],
    [12, 13, 11, 15, 6, 9, 9, 7, 12, 15, 11, 13, 7, 8, 7, 7],
    [13, 15, 14, 11, 7, 7, 6, 8, 13, 14, 13, 12, 5, 5, 6, 9],
    [14, 11, 12, 14, 8, 6, 5, 5, 15, 12, 15, 14, 9, 9, 8, 6],
    [15, 12, 13, 13, 9, 5, 8, 6, 14, 11, 12, 11, 8, 6, 5, 5]
  ].map((i) => Uint8Array.from(i));
  var shiftsL160 = /* @__PURE__ */ idxL.map((idx, i) => idx.map((j) => shifts160[i][j]));
  var shiftsR160 = /* @__PURE__ */ idxR.map((idx, i) => idx.map((j) => shifts160[i][j]));
  var Kl160 = /* @__PURE__ */ Uint32Array.from([
    0,
    1518500249,
    1859775393,
    2400959708,
    2840853838
  ]);
  var Kr160 = /* @__PURE__ */ Uint32Array.from([
    1352829926,
    1548603684,
    1836072691,
    2053994217,
    0
  ]);
  function ripemd_f(group, x, y, z) {
    if (group === 0)
      return x ^ y ^ z;
    if (group === 1)
      return x & y | ~x & z;
    if (group === 2)
      return (x | ~y) ^ z;
    if (group === 3)
      return x & z | y & ~z;
    return x ^ (y | ~z);
  }
  var BUF_160 = /* @__PURE__ */ new Uint32Array(16);
  var _RIPEMD160 = class extends HashMD {
    constructor() {
      super(64, 20, 8, true);
      __publicField(this, "h0", 1732584193 | 0);
      __publicField(this, "h1", 4023233417 | 0);
      __publicField(this, "h2", 2562383102 | 0);
      __publicField(this, "h3", 271733878 | 0);
      __publicField(this, "h4", 3285377520 | 0);
    }
    get() {
      const { h0, h1, h2: h22, h3, h4 } = this;
      return [h0, h1, h22, h3, h4];
    }
    set(h0, h1, h22, h3, h4) {
      this.h0 = h0 | 0;
      this.h1 = h1 | 0;
      this.h2 = h22 | 0;
      this.h3 = h3 | 0;
      this.h4 = h4 | 0;
    }
    _cloneInto(to) {
      (to || (to = new this.constructor())).set(...this.get());
      return this._cloneIntoMeta(to);
    }
    process(view, offset) {
      for (let i = 0; i < 16; i++, offset += 4)
        BUF_160[i] = view.getUint32(offset, true);
      let al = this.h0 | 0, ar = al, bl = this.h1 | 0, br = bl, cl = this.h2 | 0, cr = cl, dl = this.h3 | 0, dr = dl, el = this.h4 | 0, er = el;
      for (let group = 0; group < 5; group++) {
        const rGroup = 4 - group;
        const hbl = Kl160[group], hbr = Kr160[group];
        const rl = idxL[group], rr = idxR[group];
        const sl = shiftsL160[group], sr = shiftsR160[group];
        for (let i = 0; i < 16; i++) {
          const tl = rotl(al + ripemd_f(group, bl, cl, dl) + BUF_160[rl[i]] + hbl, sl[i]) + el | 0;
          al = el, el = dl, dl = rotl(cl, 10) | 0, cl = bl, bl = tl;
        }
        for (let i = 0; i < 16; i++) {
          const tr = rotl(ar + ripemd_f(rGroup, br, cr, dr) + BUF_160[rr[i]] + hbr, sr[i]) + er | 0;
          ar = er, er = dr, dr = rotl(cr, 10) | 0, cr = br, br = tr;
        }
      }
      this.set(this.h1 + cl + dr | 0, this.h2 + dl + er | 0, this.h3 + el + ar | 0, this.h4 + al + br | 0, this.h0 + bl + cr | 0);
    }
    roundClean() {
      clean(BUF_160);
    }
    destroy() {
      this.destroyed = true;
      clean(this.buffer);
      this.set(0, 0, 0, 0, 0);
    }
  };
  var ripemd160 = /* @__PURE__ */ createHasher(() => new _RIPEMD160());

  // src/chaincheck.js
  var dsha256 = (b) => sha256(sha256(b));
  var rev = (b) => Uint8Array.from(b).reverse();
  var hash160 = (b) => ripemd160(sha256(b));
  var Reader = class {
    constructor(bytes) {
      this.b = bytes;
      this.p = 0;
    }
    take(n) {
      if (this.p + n > this.b.length) throw new Error("transaction is truncated");
      const out = this.b.subarray(this.p, this.p + n);
      this.p += n;
      return out;
    }
    u8() {
      return this.take(1)[0];
    }
    u32() {
      const v = this.take(4);
      return (v[0] | v[1] << 8 | v[2] << 16 | v[3] << 24) >>> 0;
    }
    u64() {
      const v = this.take(8);
      let n = 0n;
      for (let i = 7; i >= 0; i--) n = n << 8n | BigInt(v[i]);
      return n;
    }
    varint() {
      const f = this.u8();
      if (f < 253) return f;
      if (f === 253) {
        const v = this.take(2);
        return v[0] | v[1] << 8;
      }
      if (f === 254) return this.u32();
      throw new Error("varint too large");
    }
  };
  var le32 = (n) => Uint8Array.of(n & 255, n >>> 8 & 255, n >>> 16 & 255, n >>> 24 & 255);
  var le64 = (n) => {
    const o = new Uint8Array(8);
    let v = BigInt(n);
    for (let i = 0; i < 8; i++) {
      o[i] = Number(v & 255n);
      v >>= 8n;
    }
    return o;
  };
  function varintBytes(n) {
    if (n < 253) return Uint8Array.of(n);
    if (n <= 65535) return Uint8Array.of(253, n & 255, n >> 8);
    throw new Error("varint too large");
  }
  function parseBtcTx(bytes) {
    const r = new Reader(bytes);
    const version = r.u32();
    let hasWitness = false;
    if (bytes[r.p] === 0 && bytes[r.p + 1] === 1) {
      hasWitness = true;
      r.p += 2;
    }
    const bodyStart = r.p;
    const nIn = r.varint();
    const inputs = [];
    for (let i = 0; i < nIn; i++) {
      const prevTxidLE = r.take(32);
      const vout = r.u32();
      const scriptSig = r.take(r.varint());
      const sequence = r.u32();
      inputs.push({ prevTxidLE, vout, scriptSig, sequence });
    }
    const nOut = r.varint();
    const outputs = [];
    for (let i = 0; i < nOut; i++) {
      const value = r.u64();
      const script = r.take(r.varint());
      outputs.push({ value, script });
    }
    const bodyEnd = r.p;
    const witnesses = [];
    const witnessRanges = [];
    if (hasWitness) {
      for (let i = 0; i < nIn; i++) {
        const items = [];
        const ranges = [];
        const n = r.varint();
        for (let j = 0; j < n; j++) {
          const len = r.varint();
          const start = r.p;
          items.push(r.take(len));
          ranges.push({ start, end: r.p });
        }
        witnesses.push(items);
        witnessRanges.push(ranges);
      }
    }
    const lockStart = r.p;
    const locktime = r.u32();
    if (r.p !== bytes.length) throw new Error("trailing bytes after transaction");
    return { version, hasWitness, inputs, outputs, witnesses, witnessRanges, locktime, bodyStart, bodyEnd, lockStart };
  }
  function btcTxid(bytes) {
    const t = parseBtcTx(bytes);
    const stripped = concatBytes(bytes.subarray(0, 4), bytes.subarray(t.bodyStart, t.bodyEnd), bytes.subarray(t.lockStart, t.lockStart + 4));
    return bytesToHex(rev(dsha256(stripped)));
  }
  function bip143SighashP2wpkh(tx, inputIndex, amountSats, pubkeyHash20) {
    const hashPrevouts = dsha256(concatBytes(...tx.inputs.map((i) => concatBytes(i.prevTxidLE, le32(i.vout)))));
    const hashSequence = dsha256(concatBytes(...tx.inputs.map((i) => le32(i.sequence))));
    const hashOutputs = dsha256(concatBytes(...tx.outputs.map((o) => concatBytes(le64(o.value), varintBytes(o.script.length), o.script))));
    const inp = tx.inputs[inputIndex];
    const scriptCode = concatBytes(Uint8Array.of(25, 118, 169, 20), pubkeyHash20, Uint8Array.of(136, 172));
    const preimage = concatBytes(
      le32(tx.version),
      hashPrevouts,
      hashSequence,
      inp.prevTxidLE,
      le32(inp.vout),
      scriptCode,
      le64(amountSats),
      le32(inp.sequence),
      hashOutputs,
      le32(tx.locktime),
      le32(1)
    );
    return dsha256(preimage);
  }
  function verifyBtcP2wpkhInput(rawBytes, inputIndex, prevout) {
    const tx = parseBtcTx(rawBytes);
    const w = tx.witnesses[inputIndex];
    if (!w || w.length !== 2) return { ok: false, why: "input does not carry a P2WPKH witness" };
    const spk = hexToBytes(prevout.scriptPubKeyHex);
    if (!(spk.length === 22 && spk[0] === 0 && spk[1] === 20)) return { ok: false, why: "spent output is not P2WPKH" };
    const [sigWithType, pubkey] = w;
    const program = hash160(pubkey);
    if (bytesToHex(program) !== bytesToHex(spk.subarray(2))) return { ok: false, why: "public key does not match the output script" };
    if (sigWithType[sigWithType.length - 1] !== 1) return { ok: false, why: "sighash type is not SIGHASH_ALL" };
    const der = sigWithType.subarray(0, sigWithType.length - 1);
    const sighash = bip143SighashP2wpkh(tx, inputIndex, BigInt(prevout.amountSats), program);
    let ok = false;
    try {
      ok = secp256k1.verify(der, sighash, pubkey, { format: "der", prehash: false });
    } catch {
      ok = false;
    }
    return { ok, publicKey: bytesToHex(pubkey), sighash: bytesToHex(sighash) };
  }
  function btcBlockHashFromHeader(headerBytes) {
    if (headerBytes.length !== 80) throw new Error("block header must be 80 bytes");
    return bytesToHex(rev(dsha256(headerBytes)));
  }
  function btcMerkleRoot(txidsHex) {
    let level = txidsHex.map((h3) => rev(hexToBytes(h3)));
    if (level.length === 0) throw new Error("no transactions");
    while (level.length > 1) {
      if (level.length % 2 === 1) level.push(level[level.length - 1]);
      const next = [];
      for (let i = 0; i < level.length; i += 2) next.push(dsha256(concatBytes(level[i], level[i + 1])));
      level = next;
    }
    return bytesToHex(rev(level[0]));
  }
  function btcHeaderMerkleRoot(headerBytes) {
    return bytesToHex(rev(headerBytes.subarray(36, 68)));
  }
  function rlpDecode(bytes) {
    function item(p) {
      const b = bytes[p];
      if (b < 128) return [bytes.subarray(p, p + 1), p + 1];
      if (b <= 183) {
        const n2 = b - 128;
        return [bytes.subarray(p + 1, p + 1 + n2), p + 1 + n2];
      }
      if (b <= 191) {
        const ll2 = b - 183;
        let n2 = 0;
        for (let i = 0; i < ll2; i++) n2 = n2 * 256 + bytes[p + 1 + i];
        return [bytes.subarray(p + 1 + ll2, p + 1 + ll2 + n2), p + 1 + ll2 + n2];
      }
      let ll = 0;
      let n;
      if (b <= 247) n = b - 192;
      else {
        ll = b - 247;
        n = 0;
        for (let i = 0; i < ll; i++) n = n * 256 + bytes[p + 1 + i];
      }
      const start = p + 1 + ll;
      const out = [];
      let q = start;
      while (q < start + n) {
        const [v2, nq] = item(q);
        out.push(v2);
        q = nq;
      }
      if (q !== start + n) throw new Error("rlp: bad list length");
      return [out, start + n];
    }
    const [v, end] = item(0);
    if (end !== bytes.length) throw new Error("rlp: trailing bytes");
    return v;
  }
  function rlpEncodeBytes(b) {
    if (b.length === 1 && b[0] < 128) return b;
    return concatBytes(lenPrefix(b.length, 128), b);
  }
  function lenPrefix(n, base) {
    if (n <= 55) return Uint8Array.of(base + n);
    const lb = [];
    let x = n;
    while (x > 0) {
      lb.unshift(x & 255);
      x = Math.floor(x / 256);
    }
    return Uint8Array.of(base + 55 + lb.length, ...lb);
  }
  function rlpEncodeList(items) {
    const payload = concatBytes(...items);
    return concatBytes(lenPrefix(payload.length, 192), payload);
  }
  var bigFromBytes = (b) => b.length ? BigInt("0x" + bytesToHex(b)) : 0n;
  function ethTxHash(rawBytes) {
    return "0x" + bytesToHex(keccak_256(rawBytes));
  }
  function addressFromPublicKey(uncompressed65) {
    return "0x" + bytesToHex(keccak_256(uncompressed65.subarray(1)).subarray(12));
  }
  function decodeEth1559(rawBytes) {
    if (rawBytes[0] !== 2) throw new Error("not an EIP-1559 transaction");
    const f = rlpDecode(rawBytes.subarray(1));
    if (f.length !== 12) throw new Error("unexpected EIP-1559 field count");
    const [chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value, data, , yParity, r, s] = f;
    const signingPayload = concatBytes(Uint8Array.of(2), rlpEncodeList(f.slice(0, 9).map((x) => Array.isArray(x) ? rlpEncodeList(x.map(rlpEncodeBytes)) : rlpEncodeBytes(x))));
    const digest = keccak_256(signingPayload);
    const pad = (b) => {
      const o = new Uint8Array(32);
      o.set(b, 32 - b.length);
      return o;
    };
    const rec = yParity.length ? yParity[0] : 0;
    const sig = concatBytes(Uint8Array.of(rec), pad(r), pad(s));
    let signer = null;
    try {
      const pub = secp256k1.recoverPublicKey(sig, digest, { prehash: false });
      signer = addressFromPublicKey(secp256k1.Point.fromBytes(pub).toBytes(false));
    } catch {
      signer = null;
    }
    return {
      chainId: bigFromBytes(chainId),
      nonce: bigFromBytes(nonce),
      maxPriorityFeePerGas: bigFromBytes(maxPriorityFeePerGas),
      maxFeePerGas: bigFromBytes(maxFeePerGas),
      gasLimit: bigFromBytes(gasLimit),
      to: "0x" + bytesToHex(to),
      value: bigFromBytes(value),
      dataLength: data.length,
      signer
    };
  }

  // src/verify-core.js
  var eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  var clone2 = (x) => JSON.parse(JSON.stringify(x));
  var strip0x = (h3) => h3.replace(/^0x/, "");
  function diffKeys(a, b) {
    return Object.keys({ ...a, ...b }).filter((k) => !eq(a[k], b[k]));
  }
  function bytesDiffCount(a, b) {
    if (a.length !== b.length) return Infinity;
    let n = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
    return n;
  }
  async function verifyModelNetwork(netKey, scenario, evidence, deps2) {
    const rows = [];
    const add = (row) => rows.push({ group: `partB:${netKey}`, ...row });
    const net = netKey;
    const a = scenario.algorithm;
    const sizesOk = a.publicKey === PQ_LENGTHS.publicKey && a.signature === PQ_LENGTHS.signature && a.secretKey === PQ_LENGTHS.secretKey;
    const pks = Object.values(scenario.publicKeys).filter((k) => k.commit);
    const pkLenOk = pks.every((k) => hexToBytes(k.publicKey).length === PQ_LENGTHS.publicKey);
    add({ id: "algorithm", title: `${a.name}: public key ${a.publicKey} bytes, signature ${a.signature} bytes`, ok: sizesOk && pkLenOk, kind: "info", detail: sizesOk && pkLenOk ? "sizes match the library and every recorded public key" : "size mismatch" });
    for (const [name, k] of Object.entries(scenario.publicKeys)) {
      if (!k.commit) continue;
      const h3 = await deps2.sha256Hex(hexToBytes(k.publicKey));
      add({ id: `commit-${name}`, title: `pqCommit of ${name} equals SHA-256 of its public key`, ok: h3 === k.commit && commitOf(hexToBytes(k.publicKey)) === k.commit, kind: "info", detail: h3.slice(0, 16) + "..." });
    }
    const A = net === "bitcoin" ? evidence.partA.bitcoin : evidence.partA.ethereum;
    const prepared = scenario.accounts.prepared;
    if (A) {
      const wantId = net === "bitcoin" ? `${A.funding.txid}:${A.funding.vout}` : A.keys.owner.address.toLowerCase();
      const wantBalance = net === "bitcoin" ? A.before.owner.sats : A.before.ownerWei;
      const wantAmount = net === "bitcoin" ? A.compromise.transfer.amountSats : A.compromise.transfer.valueWei;
      const wantAttacker = net === "bitcoin" ? A.compromise.transfer.toAddress : A.compromise.transfer.toAddress.toLowerCase();
      const linkOk = prepared.id === wantId && prepared.balance === wantBalance && scenario.checkpoint === A.checkpoint.height && scenario.attacker.amount === wantAmount && scenario.attacker.address === wantAttacker && scenario.publicKeys.ownerClassical.publicKey === A.keys.owner.publicKey;
      add({ id: "link-part-a", title: "The modeled account, checkpoint, balance and attacker transfer are the recorded ones", ok: linkOk, kind: "info", detail: `account ${prepared.id.slice(0, 18)}..., checkpoint ${scenario.checkpoint}` });
    }
    const initAcct = scenario.initialState.accounts[prepared.id];
    const eff = effectiveCommitments(initAcct, scenario.initialState.checkpoint);
    for (const c of scenario.registryChecks) {
      const entry = initAcct.commitments.find((x) => x.commit === c.commit);
      const effective = !!entry && eff.includes(c.commit);
      const ok = entry && entry.registeredAt === c.registeredAt && effective === c.expectEffective && effective === c.effective;
      add({
        id: `registry-${c.who}`,
        rule: c.rule,
        kind: c.kind,
        title: c.title,
        ok: !!ok,
        outcome: effective ? "counts" : "ignored",
        expectedRejection: !c.expectEffective,
        detail: `registered at height ${c.registeredAt}, checkpoint ${c.checkpoint}: ${effective ? "effective" : "not effective"}`
      });
    }
    let state = clone2(scenario.initialState);
    const byId = Object.fromEntries(scenario.ops.map((o) => [o.id, o]));
    for (const op of scenario.ops) {
      const problems = [];
      const normalized = normalizeJson(op.payload);
      if (normalized !== op.normalized) problems.push("normalized form differs from the recorded string");
      const bytes = payloadBytes(op.payload);
      const hash = await deps2.sha256Hex(bytes);
      if (hash !== op.payloadSha256) problems.push("payload SHA-256 differs from the recorded hash");
      const res = evaluate(state, { payload: op.payload, auth: op.auth });
      if (res.accept !== op.expect.accept || res.reason !== op.expect.reason) problems.push(`replay gave ${res.accept ? "accepted" : "rejected: " + res.reason}, expected ${op.expect.accept ? "accepted" : "rejected: " + op.expect.reason}`);
      if (res.accept !== op.result.accept || res.reason !== op.result.reason || res.signatureValid !== op.result.signatureValid) problems.push("replay differs from the recorded result");
      if (!eq(summarize(res.state), op.stateAfter)) problems.push("state after the case differs from the recorded state");
      if (op.derivedFrom) {
        const src = byId[op.derivedFrom.op];
        if (!src) problems.push("derived case points at a missing source case");
        else {
          const m = op.derivedFrom.mutation;
          const pd = diffKeys(src.payload, op.payload);
          const sameAuth = eq(src.auth, op.auth);
          const sSig = hexToBytes(src.auth.signature);
          const oSig = hexToBytes(op.auth.signature);
          let ok = false;
          if (m === "destination") ok = eq(pd, ["destination"]) && sameAuth;
          else if (m === "amount") ok = eq(pd, ["amount"]) && sameAuth;
          else if (m === "nonce") ok = eq(pd, ["nonce"]) && sameAuth && bytesDiffCount(hexToBytes(src.payload.nonce), hexToBytes(op.payload.nonce)) === 1;
          else if (m === "truncate-signature") ok = pd.length === 0 && oSig.length === sSig.length - 1 && bytesToHex(oSig) === bytesToHex(sSig.subarray(0, oSig.length)) && src.auth.publicKey === op.auth.publicKey;
          else if (m === "flip-signature-byte") ok = pd.length === 0 && bytesDiffCount(sSig, oSig) === 1 && src.auth.publicKey === op.auth.publicKey;
          if (!ok) problems.push(`not a one-change copy of ${src.id} (${m})`);
          if (!pqVerify(sSig, payloadBytes(src.payload), hexToBytes(src.auth.publicKey))) problems.push("source signature does not verify");
        }
      }
      state = res.state;
      add({
        id: op.id,
        rule: op.rule,
        kind: op.kind,
        title: op.title,
        explain: op.explain,
        ok: problems.length === 0,
        outcome: res.accept ? "accepted" : "rejected",
        reason: res.reason,
        expectedRejection: !op.expect.accept,
        signatureValid: res.signatureValid,
        signer: op.signer,
        detail: problems.length ? problems.join("; ") : res.accept ? "accepted as expected" : `rejected as expected: ${res.reason}`
      });
    }
    const fin = summarize(state);
    const finalOk = fin.accounts[prepared.id].balance === "0" && fin.recipients[scenario.recoveryAddress] === prepared.balance && fin.accounts[prepared.id].authority.type === "pq";
    add({ id: "final-state", title: "Final modeled state: the prepared account's balance sits at the owner's recovery address under the new authority", ok: finalOk, kind: "info", detail: `recovery address holds ${fin.recipients[scenario.recoveryAddress] || "0"}` });
    return rows;
  }
  function verifyChainRecords(evidence) {
    const rows = [];
    const add = (group, id2, title, ok, detail = "") => rows.push({ group, id: id2, title, ok: !!ok, kind: "info", detail });
    {
      const g = "partA:bitcoin";
      const A = evidence.partA.bitcoin;
      const fundRaw = hexToBytes(A.funding.hex);
      const raw = hexToBytes(A.compromise.signedHex);
      add(g, "btc-fund-txid", "Funding transaction: txid recomputed from the raw bytes matches the record", btcTxid(fundRaw) === A.funding.txid, A.funding.txid.slice(0, 16) + "...");
      add(g, "btc-txid", "Compromise transaction: txid recomputed from the raw bytes matches the record and the node's result", btcTxid(raw) === A.compromise.txid && A.compromise.testmempoolaccept[0].txid === A.compromise.txid, A.compromise.txid.slice(0, 16) + "...");
      const fundTx = parseBtcTx(fundRaw);
      const spent = fundTx.outputs[A.funding.vout];
      const prevout = { amountSats: spent.value.toString(), scriptPubKeyHex: bytesToHex(spent.script) };
      const tx = parseBtcTx(raw);
      const spendsFunding = tx.inputs.length === 1 && bytesToHex(Uint8Array.from(tx.inputs[0].prevTxidLE).reverse()) === A.funding.txid && tx.inputs[0].vout === A.funding.vout;
      add(g, "btc-spends", "The transaction spends exactly the funded output", spendsFunding && prevout.amountSats === A.funding.amountSats, `${A.funding.amountSats} sats`);
      const v = verifyBtcP2wpkhInput(raw, 0, prevout);
      add(g, "btc-sig", "ECDSA signature verifies against the owner's public key (BIP143 signature hash recomputed here)", v.ok && v.publicKey === A.keys.owner.publicKey, "the chain checks this signature and nothing else about who is sending");
      const out = tx.outputs.reduce((s, o) => s + o.value, 0n);
      add(g, "btc-amounts", "Outputs plus fee equal the funded amount", out.toString() === A.compromise.transfer.amountSats && BigInt(prevout.amountSats) - out === BigInt(A.compromise.transfer.feeSats), `${out} + ${A.compromise.transfer.feeSats} fee`);
      const ctl = hexToBytes(A.control.hex);
      const vc = verifyBtcP2wpkhInput(ctl, 0, prevout);
      add(g, "btc-control", "Control: with one signature byte changed the signature does not verify, and the node refused it", !vc.ok && bytesDiffCount(ctl, raw) === 1 && A.control.testmempoolaccept[0].allowed === false, A.control.testmempoolaccept[0]["reject-reason"] || "");
      const hdr = hexToBytes(A.compromise.confirmed.headerHex);
      add(g, "btc-blockhash", "Block hash recomputed from the 80-byte header matches the record", btcBlockHashFromHeader(hdr) === A.compromise.confirmed.blockHash, A.compromise.confirmed.blockHash.slice(0, 16) + "...");
      const root2 = btcMerkleRoot(A.compromise.confirmed.blockTxids);
      add(g, "btc-merkle", "The block's Merkle root recomputed from its txids matches the header, and includes the transaction", root2 === btcHeaderMerkleRoot(hdr) && A.compromise.confirmed.blockTxids.includes(A.compromise.txid), root2.slice(0, 16) + "...");
      const fhdr = hexToBytes(A.funding.headerHex);
      add(g, "btc-fund-block", "Funding block: hash and Merkle root recomputed, and it includes the funding transaction", btcBlockHashFromHeader(fhdr) === A.funding.blockHash && btcMerkleRoot(A.funding.blockTxids) === btcHeaderMerkleRoot(fhdr) && A.funding.blockTxids.includes(A.funding.txid), `height ${A.funding.height}`);
      add(g, "btc-heights", "The transfer confirmed one block after the checkpoint", A.compromise.confirmed.height === A.checkpoint.height + 1 && A.checkpoint.blockHash === A.funding.blockHash, `checkpoint ${A.checkpoint.height}, transfer in block ${A.compromise.confirmed.height}`);
      add(g, "btc-balances", "Balances: owner 100000000 -> 0, attacker 0 -> the transferred amount", A.before.owner.sats === "100000000" && A.before.attacker.sats === "0" && A.after.owner.sats === "0" && A.after.attacker.sats === A.compromise.transfer.amountSats, `owner ${A.before.owner.sats} -> ${A.after.owner.sats} sats, attacker ${A.before.attacker.sats} -> ${A.after.attacker.sats} sats`);
      add(g, "btc-node", "The node's own result: testmempoolaccept allowed the transfer", A.compromise.testmempoolaccept[0].allowed === true, `vsize ${A.compromise.testmempoolaccept[0].vsize}`);
    }
    {
      const g = "partA:ethereum";
      const A = evidence.partA.ethereum;
      const fraw = hexToBytes(strip0x(A.funding.rawTx));
      const craw = hexToBytes(strip0x(A.compromise.rawTx));
      add(g, "eth-fund-hash", "Funding transaction: hash recomputed (keccak-256 of the raw bytes) matches the record", ethTxHash(fraw) === A.funding.hash, A.funding.hash.slice(0, 18) + "...");
      const fd = decodeEth1559(fraw);
      add(g, "eth-fund-signer", "Funding signer recovered from the signature is the funding key, paying the owner", fd.signer === A.keys.funder.address && fd.to === A.keys.owner.address && fd.value.toString() === A.funding.valueWei, `${A.funding.valueWei} wei`);
      add(g, "eth-hash", "Compromise transaction: hash recomputed matches the record, the node's response and the receipt", ethTxHash(craw) === A.compromise.hash && A.compromise.receipt.transactionHash === A.compromise.hash, A.compromise.hash.slice(0, 18) + "...");
      const cd = decodeEth1559(craw);
      add(g, "eth-signer", "Signer recovered from the signature is the owner's address (the chain only checks the signature)", cd.signer === A.keys.owner.address && cd.to === A.keys.attacker.address && cd.value.toString() === A.compromise.transfer.valueWei && cd.chainId === 31337n, `from ${A.keys.owner.address.slice(0, 10)}... to ${A.keys.attacker.address.slice(0, 10)}...`);
      add(g, "eth-receipt", "Receipt: status success, block hash and number match the recorded block", A.compromise.receipt.status === "0x1" && A.compromise.receipt.blockHash === A.compromise.block.hash && A.compromise.receipt.blockNumber === A.compromise.block.number && A.compromise.block.transactions.includes(A.compromise.hash), `block ${parseInt(A.compromise.block.number, 16)}`);
      const tc = decodeEth1559(hexToBytes(strip0x(A.control.rawTx)));
      add(g, "eth-control", "Control: with one signature byte changed the signer is a different address and the node refused it", tc.signer !== A.keys.owner.address && !!A.control.nodeResponse.error && bytesDiffCount(hexToBytes(strip0x(A.control.rawTx)), craw) === 1, A.control.nodeResponse.error ? A.control.nodeResponse.error.message : "");
      const gasCost = BigInt(A.compromise.receipt.gasUsed) * BigInt(A.compromise.receipt.effectiveGasPrice);
      const ownerAfter = BigInt(A.before.ownerWei) - BigInt(A.compromise.transfer.valueWei) - gasCost;
      add(g, "eth-balances", "Balances: owner after = before - value - gas; attacker received the value", A.after.ownerWei === ownerAfter.toString() && A.after.attackerWei === A.compromise.transfer.valueWei && A.before.attackerWei === "0", `owner ${A.before.ownerWei} -> ${A.after.ownerWei} wei, attacker 0 -> ${A.after.attackerWei} wei`);
      add(g, "eth-heights", "The transfer was mined one block after the checkpoint", parseInt(A.compromise.receipt.blockNumber, 16) === A.checkpoint.height + 1 && A.checkpoint.blockHash === A.funding.block.hash, `checkpoint ${A.checkpoint.height}, transfer in block ${parseInt(A.compromise.receipt.blockNumber, 16)}`);
      add(g, "eth-blockhash-note", "The Ethereum block hash is shown as returned by the node; it is not recomputed here", true, "a header re-encoding depends on the hardfork");
    }
    return rows;
  }
  async function runMutationChecks(evidence, deps2, only = null) {
    const rows = [];
    for (const netKey of Object.keys(evidence.partB.networks)) {
      if (only && netKey !== only) continue;
      const sc = evidence.partB.networks[netKey];
      for (const target of sc.ops.filter((o) => o.expect.accept && o.signer !== "unprepared-classical" && o.auth.scheme.startsWith("slh"))) {
        const bytes = hexToBytes(target.auth.signature);
        const pk = hexToBytes(target.auth.publicKey);
        const cases = [
          ["payload", (e) => {
            const o = e.partB.networks[netKey].ops.find((x) => x.id === target.id);
            o.payload.destination = o.payload.destination.slice(0, -1) + (o.payload.destination.endsWith("0") ? "1" : "0");
          }],
          ["signature", (e) => {
            const o = e.partB.networks[netKey].ops.find((x) => x.id === target.id);
            const b = hexToBytes(o.auth.signature);
            b[Math.floor(b.length / 2)] ^= 1;
            o.auth.signature = bytesToHex(b);
          }],
          ["nonce", (e) => {
            const o = e.partB.networks[netKey].ops.find((x) => x.id === target.id);
            o.payload.nonce = o.payload.nonce.slice(0, -1) + (o.payload.nonce.endsWith("0") ? "1" : "0");
          }]
        ];
        for (const [kind, mutate] of cases) {
          const copy = clone2(evidence);
          mutate(copy);
          const mo = copy.partB.networks[netKey].ops.find((x) => x.id === target.id);
          const primitiveFails = !pqVerify(hexToBytes(mo.auth.signature), payloadBytes(mo.payload), pk);
          const rowsAfter = await verifyModelNetwork(netKey, copy.partB.networks[netKey], copy, deps2);
          const bundleFails = rowsAfter.some((r) => !r.ok);
          rows.push({
            group: "mutation",
            id: `${netKey}-${target.id}-${kind}`,
            kind: "info",
            title: `${netKey}: one byte of the ${kind} changed in ${target.id} (${target.title.slice(0, 48)}...)`,
            ok: primitiveFails && bundleFails,
            outcome: "rejected",
            expectedRejection: true,
            detail: `signature check fails: ${primitiveFails}; bundle verification fails: ${bundleFails}`
          });
        }
        void bytes;
      }
    }
    return rows;
  }

  // src/browser.js
  var LABEL_RECORDED = "Recorded \xB7 local test chain";
  var LABEL_MODELED = "Zombi rule \xB7 proposed";
  var TEXT = globalThis.__RECOVERY_LAB_EVIDENCE__;
  var EV = JSON.parse(TEXT);
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v !== null && v !== void 0 && v !== false) el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== void 0 && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  var badge = (kind) => h("span", { class: `badge ${kind}` }, kind === "recorded" ? LABEL_RECORDED : LABEL_MODELED);
  var short = (s, n = 10) => s.length > 2 * n + 3 ? `${s.slice(0, n)}...${s.slice(-n)}` : s;
  function fmt(units, decimals) {
    if (units === null || units === void 0) return "\u2014";
    const s = units.toString().padStart(decimals + 1, "0");
    const whole = s.slice(0, -decimals);
    let frac = s.slice(-decimals).replace(/0+$/, "");
    return frac ? `${whole}.${frac}` : whole;
  }
  var deps = {
    sha256Hex: async (bytes) => {
      if (globalThis.crypto && crypto.subtle) return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
      return bytesToHex(sha256(bytes));
    }
  };
  var NETS = {
    bitcoin: {
      name: "Bitcoin",
      unit: "BTC",
      decimals: 8,
      bal: (A) => ({ fund: A.before.owner.sats, ownerAfter: A.after.owner.sats, attackerBefore: A.before.attacker.sats, attackerAfter: A.after.attacker.sats }),
      meta: (A, B2) => `Recorded with Bitcoin Core ${A.client.subversion.replace(/\/|Satoshi:/g, "")} on ${A.client.chain} \xB7 Zombi rule signed with ${B2.algorithm.name}`
    },
    ethereum: {
      name: "Ethereum",
      unit: "ETH",
      decimals: 18,
      bal: (A) => ({ fund: A.before.ownerWei, ownerAfter: A.after.ownerWei, attackerBefore: A.before.attackerWei, attackerAfter: A.after.attackerWei }),
      meta: (A, B2) => `Recorded with ${A.client.web3_clientVersion} (chain id ${A.client.chainId}) \xB7 Zombi rule signed with ${B2.algorithm.name}`
    }
  };
  var STEPS = [
    { key: "funded", label: "Funded", kind: "recorded" },
    { key: "compromise", label: "Key stolen", kind: "recorded" },
    { key: "defense", label: "Zombi rule", kind: "modeled" },
    { key: "recovery", label: "Recovery", kind: "modeled" }
  ];
  function kv(pairs) {
    const dl = h("dl", { class: "kv" });
    for (const [k, v] of pairs) dl.append(h("dt", null, k), h("dd", null, v));
    return dl;
  }
  var pre = (t) => h("pre", { class: "hex" }, t);
  var tech = (summary, ...kids) => h("details", { class: "tech" }, h("summary", null, summary), ...kids);
  function opDetail(op) {
    const sigBytes = op.auth.signature.length / 2;
    return tech(
      `Technical details of ${op.id}`,
      kv([
        ["Signer", `${op.signer} (${op.auth.scheme})`],
        ["Payload (sorted keys)", pre(op.normalized)],
        ["Payload SHA-256", op.payloadSha256],
        ["Public key", short(op.auth.publicKey, 16) + ` (${op.auth.publicKey.length / 2} bytes)`],
        ["Signature", short(op.auth.signature, 16) + ` (${sigBytes} bytes)`],
        ["Model result", op.result.accept ? "accepted" : `rejected: ${op.result.reason}`],
        ["Signature valid", op.result.signatureValid === null ? "not checked" : String(op.result.signatureValid)]
      ])
    );
  }
  function buildEvents(net, A, B2) {
    const op = (rule, kind) => B2.ops.find((o) => o.rule === rule && o.kind === kind);
    const byTitle = (t) => B2.ops.find((o) => o.title.startsWith(t));
    const late = B2.ops[0];
    const classicalRecover = B2.ops[1];
    const tie = B2.ops[2];
    const recover = op(3, "positive");
    const pay = op(4, "positive");
    const classicalAfter = byTitle("After recovery the classical");
    const oldKey = byTitle("After recovery the replaced");
    const u = (n) => fmt(n, NETS[net].decimals) + " " + NETS[net].unit;
    const ev = [];
    if (net === "bitcoin") {
      ev.push({
        step: 0,
        kind: "recorded",
        title: "Owner funded",
        text: `The owner's address received ${u(A.funding.amountSats)} in an ordinary wallet payment, confirmed in block ${A.funding.height}.`,
        detail: [kv([["txid", A.funding.txid], ["Output", `#${A.funding.vout}, ${A.funding.amountSats} sats`], ["Block hash", A.funding.blockHash], ["Height", A.funding.height]]), tech("Raw transaction", pre(A.funding.hex))]
      });
      ev.push({ step: 0, kind: "recorded", title: "Checkpoint", text: `The chain tip after funding is height ${A.checkpoint.height}. The Zombi rule uses it as its checkpoint.`, detail: [kv([["Checkpoint height", A.checkpoint.height], ["Block hash", A.checkpoint.blockHash]])] });
      const t = A.compromise.testmempoolaccept[0];
      ev.push({
        step: 1,
        kind: "recorded",
        title: "Key stolen",
        text: `An attacker holding the owner's test key signs an ordinary transfer to the attacker's address. Bitcoin Core accepts it (testmempoolaccept: allowed) and it confirms in block ${A.compromise.confirmed.height}. The chain checked the signature and nothing else.`,
        detail: [kv([["txid", A.compromise.txid], ["Node result", `testmempoolaccept allowed: ${t.allowed}, vsize ${t.vsize}`], ["Block hash", A.compromise.confirmed.blockHash], ["Height", A.compromise.confirmed.height], ["Moved", `${A.compromise.transfer.amountSats} sats (fee ${A.compromise.transfer.feeSats})`]]), tech("Signed raw transaction", pre(A.compromise.signedHex))]
      });
      ev.push({
        step: 1,
        kind: "recorded",
        title: "Control: one changed byte is refused",
        text: "The same transaction with one byte inside the signature changed is refused by the node. Only a valid signature gets through.",
        detail: [kv([["Node result", A.control.testmempoolaccept[0]["reject-reason"]]])]
      });
    } else {
      const r = A.compromise.receipt;
      ev.push({
        step: 0,
        kind: "recorded",
        title: "Owner funded",
        text: `The owner's address received ${u(A.funding.valueWei)} in an ordinary signed transaction, mined in block ${A.checkpoint.height}.`,
        detail: [kv([["Transaction hash", A.funding.hash], ["Block hash", A.funding.block.hash], ["Status", A.funding.receipt.status === "0x1" ? "success" : "failed"]]), tech("Raw transaction", pre(A.funding.rawTx))]
      });
      ev.push({ step: 0, kind: "recorded", title: "Checkpoint", text: `The chain head after funding is block ${A.checkpoint.height}. The Zombi rule uses it as its checkpoint.`, detail: [kv([["Checkpoint height", A.checkpoint.height], ["Block hash", A.checkpoint.blockHash]])] });
      ev.push({
        step: 1,
        kind: "recorded",
        title: "Key stolen",
        text: `An attacker holding the owner's test key signs an ordinary transfer of nearly the whole balance. The node mines it (receipt status success) in block ${parseInt(r.blockNumber, 16)}. The chain checked the signature and nothing else.`,
        detail: [kv([["Transaction hash", A.compromise.hash], ["Receipt", `status ${r.status === "0x1" ? "success" : "failed"}, gas used ${parseInt(r.gasUsed, 16)}`], ["Block hash", r.blockHash], ["Moved", `${A.compromise.transfer.valueWei} wei`]]), tech("Signed raw transaction", pre(A.compromise.rawTx))]
      });
      ev.push({
        step: 1,
        kind: "recorded",
        title: "Control: one changed byte is refused",
        text: "The same transaction with one byte of the signature changed recovers to a different sender with no funds, and the node refuses it.",
        detail: [kv([["Node response", A.control.nodeResponse.error ? A.control.nodeResponse.error.message : "accepted"]])]
      });
    }
    const eff = B2.registryChecks;
    ev.push({
      step: 2,
      kind: "modeled",
      title: "Zombi rule: a commitment counts only if registered by the checkpoint",
      text: `The owner's commitment (hash of an SLH-DSA public key) was registered at height ${eff[0].registeredAt}, at the checkpoint, so it counts. A commitment registered by the attacker at height ${eff[1].registeredAt}, after the compromise, is ignored: the attacker's validly signed recover is rejected.`,
      detail: [kv([["Owner commitment", short(eff[0].commit, 14)], ["Attacker commitment", short(eff[1].commit, 14)], ["Checkpoint", B2.checkpoint]]), opDetail(late)]
    });
    ev.push({
      step: 2,
      kind: "modeled",
      title: "The classical key alone cannot recover, and the recorded transfer is not honored",
      text: "A valid classical signature cannot authorize recover. The same transfer the attacker made on the test chain, judged by the Zombi rule, is rejected. The test chain itself accepted it; the Zombi rule refuses it.",
      detail: [opDetail(classicalRecover), opDetail(tie)]
    });
    ev.push({
      step: 3,
      kind: "modeled",
      title: "Recovery: the owner's SLH-DSA signature installs a new authority",
      text: "The owner signs a recover with the key whose hash was registered. The Zombi rule accepts it and installs a new post-quantum spending authority.",
      detail: [opDetail(recover)]
    });
    ev.push({
      step: 3,
      kind: "modeled",
      title: "After recovery only the new authority can pay",
      text: "A payment signed by the new authority is accepted. The classical key and the replaced key are rejected, as are a modified recipient, a modified amount, a truncated or invalid signature, a reused nonce, and a wrong network, scenario or checkpoint.",
      detail: [opDetail(pay), opDetail(classicalAfter), opDetail(oldKey)]
    });
    return ev;
  }
  function stepData(net, A, B2, step) {
    const N2 = NETS[net];
    const b = N2.bal(A);
    const prep = B2.accounts.prepared.id;
    const last = B2.ops[B2.ops.length - 1];
    const payOp = B2.ops.find((o) => o.rule === 4 && o.kind === "positive");
    const fin = payOp.stateAfter;
    const finalOwner = fin.accounts[prep].balance;
    const finalRecovery = fin.recipients[B2.recoveryAddress];
    void last;
    const rows = [
      ["Owner's account", null, null],
      ["Attacker's address", null, null],
      ["Owner's recovery address (new authority)", null, null]
    ];
    const set = (i, a, c) => {
      rows[i][1] = a;
      rows[i][2] = c;
    };
    const desc = {};
    if (step === 0) {
      set(0, null, b.fund);
      set(1, null, b.attackerBefore);
      set(2, null, "0");
      desc.title = "Funded";
      desc.text = `The owner holds ${fmt(b.fund, N2.decimals)} ${N2.unit} on a local test chain. Nothing has gone wrong yet. The chain tip is the checkpoint.`;
      desc.ledger = "Recorded chain balances";
      desc.kinds = ["recorded"];
    } else if (step === 1) {
      set(0, b.fund, b.ownerAfter);
      set(1, b.attackerBefore, b.attackerAfter);
      set(2, "0", "0");
      desc.title = "Key stolen";
      desc.text = "We assume an attacker has obtained the owner's signing key. The attacker signs an ordinary transfer and the test chain accepts it, because a valid signature is all it checks. This step is recorded on the test chain.";
      desc.ledger = "Recorded chain balances";
      desc.kinds = ["recorded"];
    } else if (step === 2) {
      set(0, b.fund, b.fund);
      set(1, "0", "0");
      set(2, "0", "0");
      desc.title = "Zombi rule";
      desc.text = "The Zombi ledger starts from the owner's balance at the checkpoint. The owner had registered a post-quantum commitment by then; the attacker's later commitment is ignored, and a classical signature alone cannot recover or move this balance.";
      desc.ledger = "Zombi ledger (starts from the recorded checkpoint balance)";
      desc.kinds = ["modeled"];
    } else {
      set(0, b.fund, finalOwner);
      set(1, "0", "0");
      set(2, "0", finalRecovery);
      desc.title = "Recovery";
      desc.text = "The owner signs a recover with the SLH-DSA key committed before the checkpoint, installing a new authority. A payment signed by that new authority moves the balance to the owner's recovery address. Tampered or mismatched variants are rejected.";
      desc.ledger = "Zombi ledger";
      desc.kinds = ["modeled"];
    }
    return { rows, desc };
  }
  function renderPanel(net, root2) {
    const A = EV.partA[net];
    const B2 = EV.partB.networks[net];
    const N2 = NETS[net];
    const frag = document.getElementById("tpl-panel").content.cloneNode(true);
    root2.append(frag);
    const $2 = (s) => root2.querySelector(s);
    $2(".netmeta").textContent = N2.meta(A, B2);
    const events = buildEvents(net, A, B2);
    let step = 0;
    let timer = null;
    const stepper = $2(".stepper");
    const stepBtns = STEPS.map((s, i) => {
      const b = h("button", { type: "button", "data-step": i }, s.label, h("small", null, s.kind === "recorded" ? "RECORDED" : "ZOMBI RULE"));
      b.addEventListener("click", () => {
        stop();
        go(i);
      });
      stepper.append(h("li", null, b));
      return b;
    });
    const timeline = $2(".timeline");
    const evEls = events.map((e) => {
      const li = h(
        "li",
        null,
        h("div", null, h("span", { class: "evt-title" }, e.title), badge(e.kind)),
        h("p", null, e.text),
        ...e.detail
      );
      timeline.append(li);
      return li;
    });
    function go(i) {
      step = i;
      const { rows, desc } = stepData(net, A, B2, i);
      stepBtns.forEach((b, k) => {
        if (k === i) b.setAttribute("aria-current", "step");
        else b.removeAttribute("aria-current");
      });
      $2(".stepcard h4").textContent = `${i + 1}. ${desc.title}`;
      const badges = $2(".stepcard .badges");
      badges.replaceChildren(...desc.kinds.map(badge));
      $2(".stepdesc").textContent = desc.text;
      $2(".balances caption").textContent = `${desc.ledger}, in ${N2.unit}`;
      const tb = $2(".balances tbody");
      tb.replaceChildren();
      for (const [name, a, c] of rows) {
        const changed = a !== null && a !== c;
        tb.append(h("tr", null, h("th", { scope: "row" }, name), h("td", { class: "num" }, fmt(a, N2.decimals)), h("td", { class: "num" + (changed || a === null && c && c !== "0" ? " changed" : "") }, fmt(c, N2.decimals))));
      }
      events.forEach((e, k) => {
        evEls[k].className = e.step > i ? "future" : e.step === i ? "current" : "";
      });
      $2("[data-act=back]").disabled = i === 0;
      $2("[data-act=next]").disabled = i === STEPS.length - 1;
    }
    function stop() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      $2("[data-act=play]").textContent = "Play";
    }
    function tick2() {
      if (step >= STEPS.length - 1) {
        stop();
        return;
      }
      go(step + 1);
      timer = setTimeout(tick2, 3200);
    }
    $2("[data-act=back]").addEventListener("click", () => {
      stop();
      if (step > 0) go(step - 1);
    });
    $2("[data-act=next]").addEventListener("click", () => {
      stop();
      if (step < STEPS.length - 1) go(step + 1);
    });
    $2("[data-act=reset]").addEventListener("click", () => {
      stop();
      go(0);
    });
    $2("[data-act=play]").addEventListener("click", () => {
      if (timer) {
        stop();
        return;
      }
      if (step >= STEPS.length - 1) go(0);
      $2("[data-act=play]").textContent = "Pause";
      timer = setTimeout(tick2, 1800);
    });
    go(0);
    $2(".rulenote").textContent = "Outcomes below are the recorded results. After you run the verification they are re-checked in your browser and marked.";
    const rl = $2(".ruleslist");
    const caseEls = {};
    const caseLine = (id2, accepted, limit, title, sub) => {
      const chip = h("span", { class: `chip ${limit ? "lim" : accepted ? "pass" : "rej"}` }, accepted ? "ACCEPTED" : "REJECTED");
      const verified = h("span", { class: "verified" });
      const line = h("li", { class: "case" }, chip, h("div", null, title, h("br"), h("small", null, sub, " ", verified)));
      caseEls[id2] = verified;
      return line;
    };
    for (const r of B2.rules) {
      const items = [];
      for (const c of B2.registryChecks.filter((x) => x.rule === r.n)) {
        items.push(caseLine("registry-" + c.who, c.effective, false, `${c.kind === "positive" ? "Passing" : "Failing"}: ${c.title}`, `registered at height ${c.registeredAt}, checkpoint ${c.checkpoint}`));
      }
      for (const o of B2.ops.filter((x) => x.rule === r.n)) {
        items.push(caseLine(o.id, o.result.accept, false, `${o.kind === "positive" ? "Passing" : "Failing"}: ${o.title}`, o.result.accept ? "accepted as expected" : `rejected as expected: ${o.reasonText}`));
      }
      if (r.n === 2) {
        const p = B2.ops.find((x) => x.rule === 3 && x.kind === "positive");
        items.push(caseLine(p.id, true, false, "Passing counterpart (rule 3): the SLH-DSA signature does authorize recover", "accepted as expected"));
      }
      rl.append(h("div", { class: "rule" }, h("h3", null, `Rule ${r.n}. ${r.text}`), h("ul", { class: "cases" }, items)));
    }
    const extra = (ruleKey, heading) => {
      const ops = B2.ops.filter((x) => x.rule === ruleKey);
      rl.append(h("div", { class: "rule" }, h("h3", null, heading), h(
        "ul",
        { class: "cases" },
        ops.map((o) => caseLine(o.id, o.result.accept, ruleKey === "L", o.title, o.result.accept ? "accepted: no commitment, so this rule does not cover it (the seed-proof path would cover it)" : `rejected: ${o.reasonText}`))
      )));
    };
    extra("A", "Link to the recorded compromise");
    extra("L", "Not covered: an account with no prior commitment");
    const evl = $2(".evlist");
    evl.append(
      kv([["Evidence schema", EV.schema], ["Generated", EV.generatedAt], ["Recorded on", `${EV.environment.os}, ${EV.environment.arch}`]]),
      tech("Node and tool versions", pre(JSON.stringify({ [net]: net === "bitcoin" ? A.client : A.client, bitcoinCoreRelease: net === "bitcoin" ? { version: EV.tools.bitcoinCore.version, sha256: EV.tools.bitcoinCore.sha256, buildersAttestingSameHash: EV.tools.bitcoinCore.builders_attesting_count } : void 0, anvil: net === "ethereum" ? EV.tools.anvil.version : void 0, packages: EV.tools.packages }, null, 2))),
      tech("Measured resource use of this step", pre(JSON.stringify(EV.resources.steps[net], null, 2))),
      tech("Node result for the compromise", pre(JSON.stringify(net === "bitcoin" ? A.compromise.testmempoolaccept : A.compromise.receipt, null, 2)))
    );
    const out = $2(".vresults");
    const summary = $2(".vsummary");
    const render = (rows, intro) => {
      out.replaceChildren();
      for (const r of rows) {
        out.append(h(
          "li",
          { class: r.ok ? "" : "fail" },
          h("span", { class: `mark ${r.ok ? "p" : "f"}` }, r.ok ? "PASS" : "FAIL"),
          h("div", null, r.title, r.expectedRejection ? h("em", null, " (expected rejection)") : null),
          h("small", null, r.detail || "")
        ));
      }
      const failed = rows.filter((r) => !r.ok).length;
      summary.textContent = `${intro} ${rows.length - failed} of ${rows.length} checks passed${failed ? `, ${failed} failed` : ""}.`;
      return failed;
    };
    const busy = (on) => root2.querySelectorAll(".vctl button").forEach((b) => {
      b.disabled = on;
    });
    async function runVerify() {
      busy(true);
      summary.textContent = "Verifying\u2026";
      await new Promise((r) => setTimeout(r, 30));
      const t0 = performance.now();
      const tamperKind = $2("[data-role=tamper]").value;
      const ev = JSON.parse(TEXT);
      const sc = ev.partB.networks[net];
      let note = "";
      if (tamperKind) {
        const o = sc.ops.find((x) => x.rule === 3 && x.kind === "positive");
        if (tamperKind === "signature") {
          const b = hexToBytes(o.auth.signature);
          b[Math.floor(b.length / 2)] ^= 1;
          o.auth.signature = bytesToHex(b);
        } else if (tamperKind === "payload") o.payload.destination = o.payload.destination.slice(0, -1) + (o.payload.destination.endsWith("0") ? "1" : "0");
        else o.payload.nonce = o.payload.nonce.slice(0, -1) + (o.payload.nonce.endsWith("0") ? "1" : "0");
        note = `Tamper applied: one byte of the ${tamperKind} of ${o.id} was changed first. `;
      }
      const rows = await verifyModelNetwork(net, sc, ev, deps);
      const sigs = sc.ops.filter((o) => o.result.signatureValid !== null).length;
      const ms = Math.round(performance.now() - t0);
      const failed = render(rows, `${note}${sigs} signatures checked in ${ms} ms:`);
      if (tamperKind) summary.textContent += failed ? " Verification fails, as it should." : " Unexpected: the tampered copy passed.";
      else if (!failed) {
        rows.forEach((r) => {
          if (caseEls[r.id]) caseEls[r.id].textContent = "\u2713 verified here";
        });
      }
      busy(false);
    }
    async function runChain() {
      busy(true);
      summary.textContent = "Checking\u2026";
      await new Promise((r) => setTimeout(r, 30));
      const rows = verifyChainRecords(EV).filter((r) => r.group === `partA:${net}`);
      render(rows, "Recorded transactions recomputed in your browser (txid or hash, signatures, blocks):");
      busy(false);
    }
    async function runMutate() {
      busy(true);
      summary.textContent = "Running\u2026";
      await new Promise((r) => setTimeout(r, 30));
      const rows = await runMutationChecks(EV, deps, net);
      render(rows, "Tamper checks (every change must break verification):");
      busy(false);
    }
    $2("[data-act=verify]").addEventListener("click", runVerify);
    $2("[data-act=chain]").addEventListener("click", runChain);
    $2("[data-act=mutate]").addEventListener("click", runMutate);
  }
  var tabs = [...document.querySelectorAll(".tabs [role=tab]")];
  for (const net of Object.keys(NETS)) renderPanel(net, document.getElementById(`panel-${net}`));
  function select(tab) {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
    }
    tab.focus();
  }
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => select(t));
    t.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") select(tabs[(i + 1) % tabs.length]);
      else if (e.key === "ArrowLeft") select(tabs[(i + tabs.length - 1) % tabs.length]);
    });
  });
  (async () => {
    const want = document.body.getAttribute("data-evidence-sha256");
    const got = await deps.sha256Hex(new TextEncoder().encode(TEXT));
    const el = document.getElementById("evidence-check");
    el.textContent = got === want ? `The evidence copy embedded in this page is byte-identical to evidence.json (SHA-256 ${got}), computed in your browser.` : `Warning: the embedded evidence does not match its recorded hash (${got}).`;
  })();
  (function breakCards() {
    const host = document.getElementById("break-cards");
    if (!host) return;
    const btc = EV.partA.bitcoin;
    const eth = EV.partA.ethereum;
    const r = eth.compromise.receipt;
    const card = (net, title, rows, verdict, ctrl) => h(
      "article",
      { class: `brk brk-${net}` },
      h("header", null, h("span", { class: `coin coin-${net}`, "aria-hidden": "true" }), h("h3", null, title), badge("recorded")),
      h("ol", { class: "brk-steps" }, rows.map(([k, v]) => h("li", null, h("span", { class: "k" }, k), h("span", { class: "v" }, v)))),
      h("p", { class: "brk-verdict" }, verdict),
      h("p", { class: "brk-ctrl" }, ctrl)
    );
    host.append(
      card("btc", "Bitcoin Core regtest", [
        ["Funded", `${fmt(btc.funding.amountSats, 8)} BTC to the owner, block ${btc.funding.height}`],
        ["Key stolen", "The attacker gets the owner\u2019s test key"],
        ["Thief signs", `${fmt(btc.compromise.transfer.amountSats, 8)} BTC to the attacker`],
        ["Node says", `testmempoolaccept: allowed \u2192 confirmed in block ${btc.compromise.confirmed.height}`],
        ["txid", short(btc.compromise.txid, 8)]
      ], "Bitcoin Core accepted the thief\u2019s signature.", `Control: flip one signature byte and Bitcoin Core refuses it (${btc.control.testmempoolaccept[0]["reject-reason"]}).`),
      card("eth", "Ethereum dev chain (anvil)", [
        ["Funded", `${fmt(eth.funding.valueWei, 18)} ETH to the owner, block ${eth.checkpoint.height}`],
        ["Key stolen", "The attacker gets the owner\u2019s test key"],
        ["Thief signs", `${fmt(eth.compromise.transfer.valueWei, 18)} ETH to the attacker`],
        ["Node says", `receipt status ${r.status === "0x1" ? "success" : "failed"}, block ${parseInt(r.blockNumber, 16)}`],
        ["tx", short(eth.compromise.hash, 8)]
      ], "The node accepted the thief\u2019s signature.", `Control: flip one signature byte and the node refuses it (\u201C${eth.control.nodeResponse.error ? eth.control.nodeResponse.error.message : "accepted"}\u201D).`)
    );
  })();

  // node_modules/@noble/post-quantum/_crystals.js
  var genCrystals = (opts) => {
    const { newPoly: newPoly2, N: N2, Q: Q2, F: F2, ROOT_OF_UNITY: ROOT_OF_UNITY2, brvBits, isKyber } = opts;
    const mod2 = (a, modulo = Q2) => {
      const result = a % modulo | 0;
      return (result >= 0 ? result | 0 : modulo + result | 0) | 0;
    };
    const smod = (a, modulo = Q2) => {
      const r = mod2(a, modulo) | 0;
      return (r > modulo >> 1 ? r - modulo | 0 : r) | 0;
    };
    function getZettas() {
      const out = newPoly2(N2);
      for (let i = 0; i < N2; i++) {
        const b = reverseBits(i, brvBits);
        const p = BigInt(ROOT_OF_UNITY2) ** BigInt(b) % BigInt(Q2);
        out[i] = Number(p) | 0;
      }
      return out;
    }
    const nttZetas = getZettas();
    const inv = (_a) => {
      throw new Error("not implemented");
    };
    const field = isKyber ? {
      add: (a, b) => {
        const r = a + b | 0;
        return r >= Q2 ? r - Q2 | 0 : r;
      },
      sub: (a, b) => {
        const r = a - b | 0;
        return r < 0 ? r + Q2 | 0 : r;
      },
      mul: (a, b) => mod2((a | 0) * (b | 0)) | 0,
      inv
    } : {
      add: (a, b) => mod2((a | 0) + (b | 0)) | 0,
      sub: (a, b) => mod2((a | 0) - (b | 0)) | 0,
      mul: (a, b) => mod2((a | 0) * (b | 0)) | 0,
      inv
    };
    const nttOpts = {
      N: N2,
      roots: nttZetas,
      invertButterflies: true,
      skipStages: isKyber ? 1 : 0,
      brp: false
    };
    const dif = FFTCore(field, { dit: false, ...nttOpts });
    const dit = FFTCore(field, { dit: true, ...nttOpts });
    const NTT = {
      encode: (r) => {
        return dif(r);
      },
      decode: (r) => {
        dit(r);
        for (let i = 0; i < r.length; i++)
          r[i] = mod2(F2 * r[i]);
        return r;
      }
    };
    const bitsCoder = (d, c) => {
      for (let i = 0, bufLen = 0; i < N2; i++) {
        bufLen += d;
        if (bufLen > 32)
          getMask(bufLen);
        bufLen %= 8;
      }
      const mask = getMask(d);
      const bytesLen = d * (N2 / 8);
      return {
        bytesLen,
        encode: (poly_) => {
          const poly = poly_;
          const r = new Uint8Array(bytesLen);
          for (let i = 0, buf = 0, bufLen = 0, pos = 0; i < poly.length; i++) {
            buf |= (c.encode(poly[i]) & mask) << bufLen;
            bufLen += d;
            for (; bufLen >= 8; bufLen -= 8, buf >>= 8)
              r[pos++] = buf & 255;
          }
          return r;
        },
        decode: (bytes) => {
          const r = newPoly2(N2);
          for (let i = 0, buf = 0, bufLen = 0, pos = 0; i < bytes.length; i++) {
            buf |= bytes[i] << bufLen;
            bufLen += 8;
            for (; bufLen >= d; bufLen -= d, buf >>= d)
              r[pos++] = c.decode(buf & mask);
          }
          return r;
        }
      };
    };
    return {
      mod: mod2,
      smod,
      nttZetas,
      NTT: {
        encode: (r) => NTT.encode(r),
        decode: (r) => NTT.decode(r)
      },
      bitsCoder
    };
  };
  var createXofShake = (shake) => (seed, blockLen) => {
    if (!blockLen)
      blockLen = shake.blockLen;
    const _seed = new Uint8Array(seed.length + 2);
    _seed.set(seed);
    const seedLen = seed.length;
    const buf = new Uint8Array(blockLen);
    let h3 = shake.create({});
    let calls = 0;
    let xofs = 0;
    return {
      stats: () => ({ calls, xofs }),
      get: (x, y) => {
        _seed[seedLen + 0] = x;
        _seed[seedLen + 1] = y;
        h3.destroy();
        h3 = shake.create({}).update(_seed);
        calls++;
        return () => {
          xofs++;
          return h3.xofInto(buf);
        };
      },
      clean: () => {
        h3.destroy();
        cleanBytes(buf, _seed);
      }
    };
  };
  var XOF128 = /* @__PURE__ */ createXofShake(shake128);
  var XOF256 = /* @__PURE__ */ createXofShake(shake256);

  // node_modules/@noble/post-quantum/ml-dsa.js
  var INTERNAL_SIG_OPT_KEYS2 = /* @__PURE__ */ Object.freeze([
    "extraEntropy",
    "externalMu"
  ]);
  var INTERNAL_VER_OPT_KEYS2 = /* @__PURE__ */ Object.freeze(["externalMu"]);
  function validateInternalOpts(opts, allowed) {
    const normalized = checkOptKeys(opts, allowed);
    if (normalized.externalMu !== void 0)
      abool2(normalized.externalMu, "opts.externalMu");
    return normalized;
  }
  var N = 256;
  var Q = 8380417;
  var ROOT_OF_UNITY = 1753;
  var F = 8347681;
  var D = 13;
  var GAMMA2_1 = Math.floor((Q - 1) / 88) | 0;
  var GAMMA2_2 = Math.floor((Q - 1) / 32) | 0;
  var PARAMS2 = /* @__PURE__ */ (() => Object.freeze({
    2: Object.freeze({
      K: 4,
      L: 4,
      D,
      GAMMA1: 2 ** 17,
      GAMMA2: GAMMA2_1,
      TAU: 39,
      ETA: 2,
      OMEGA: 80
    }),
    3: Object.freeze({
      K: 6,
      L: 5,
      D,
      GAMMA1: 2 ** 19,
      GAMMA2: GAMMA2_2,
      TAU: 49,
      ETA: 4,
      OMEGA: 55
    }),
    5: Object.freeze({
      K: 8,
      L: 7,
      D,
      GAMMA1: 2 ** 19,
      GAMMA2: GAMMA2_2,
      TAU: 60,
      ETA: 2,
      OMEGA: 75
    })
  }))();
  var newPoly = (n) => new Int32Array(n);
  var crystals = /* @__PURE__ */ genCrystals({
    N,
    Q,
    F,
    ROOT_OF_UNITY,
    newPoly,
    isKyber: false,
    brvBits: 8
  });
  var id = (n) => n;
  var polyCoder = (d, compress = id, verify = id) => crystals.bitsCoder(d, {
    encode: (i) => compress(verify(i)),
    decode: (i) => verify(compress(i))
  });
  var polyAdd = (a_, b_) => {
    const a = a_;
    const b = b_;
    for (let i = 0; i < a.length; i++)
      a[i] = crystals.mod(a[i] + b[i]);
    return a;
  };
  var polySub = (a_, b_) => {
    const a = a_;
    const b = b_;
    for (let i = 0; i < a.length; i++)
      a[i] = crystals.mod(a[i] - b[i]);
    return a;
  };
  var polyShiftl = (p_) => {
    const p = p_;
    for (let i = 0; i < N; i++)
      p[i] <<= D;
    return p;
  };
  var polyChknorm = (p_, B2) => {
    const p = p_;
    for (let i = 0; i < N; i++)
      if (Math.abs(crystals.smod(p[i])) >= B2)
        return true;
    return false;
  };
  var MultiplyNTTs = (a_, b_) => {
    const a = a_;
    const b = b_;
    const c = newPoly(N);
    for (let i = 0; i < a.length; i++)
      c[i] = crystals.mod(a[i] * b[i]);
    return c;
  };
  function RejNTTPoly(xof_) {
    const xof = xof_;
    const r = newPoly(N);
    for (let j = 0; j < N; ) {
      const b = xof();
      if (b.length % 3)
        throw new Error("RejNTTPoly: unaligned block");
      for (let i = 0; j < N && i <= b.length - 3; i += 3) {
        const t = (b[i + 0] | b[i + 1] << 8 | b[i + 2] << 16) & 8388607;
        if (t < Q)
          r[j++] = t;
      }
    }
    return r;
  }
  function getDilithium(opts_) {
    const opts = opts_;
    const { K, L, GAMMA1, GAMMA2, TAU, ETA, OMEGA } = opts;
    const { CRH_BYTES, TR_BYTES, C_TILDE_BYTES, XOF128: XOF1282, XOF256: XOF2562, securityLevel } = opts;
    if (![2, 4].includes(ETA))
      throw new Error("Wrong ETA");
    if (![1 << 17, 1 << 19].includes(GAMMA1))
      throw new Error("Wrong GAMMA1");
    if (![GAMMA2_1, GAMMA2_2].includes(GAMMA2))
      throw new Error("Wrong GAMMA2");
    const BETA = TAU * ETA;
    const decompose = (r) => {
      const rPlus = crystals.mod(r);
      const r0 = crystals.smod(rPlus, 2 * GAMMA2) | 0;
      if (rPlus - r0 === Q - 1)
        return { r1: 0 | 0, r0: r0 - 1 | 0 };
      const r1 = Math.floor((rPlus - r0) / (2 * GAMMA2)) | 0;
      return { r1, r0 };
    };
    const HighBits = (r) => decompose(r).r1;
    const LowBits = (r) => decompose(r).r0;
    const MakeHint = (z, r) => {
      const res0 = z <= GAMMA2 || z > Q - GAMMA2 || z === Q - GAMMA2 && r === 0 ? 0 : 1;
      return res0;
    };
    const HINT_M = Math.floor((Q - 1) / (2 * GAMMA2));
    const UseHint = (h3, r) => {
      const { r1, r0 } = decompose(r);
      if (h3 === 1)
        return r0 > 0 ? crystals.mod(r1 + 1, HINT_M) | 0 : crystals.mod(r1 - 1, HINT_M) | 0;
      return r1 | 0;
    };
    const Power2Round = (r) => {
      const rPlus = crystals.mod(r);
      const r0 = crystals.smod(rPlus, 2 ** D) | 0;
      return { r1: Math.floor((rPlus - r0) / 2 ** D) | 0, r0 };
    };
    const hintCoder = {
      bytesLen: OMEGA + K,
      encode: (h_) => {
        const h3 = h_;
        if (h3 === false)
          throw new Error("hint.encode: hint is false");
        const res = new Uint8Array(OMEGA + K);
        for (let i = 0, k = 0; i < K; i++) {
          for (let j = 0; j < N; j++)
            if (h3[i][j] !== 0)
              res[k++] = j;
          res[OMEGA + i] = k;
        }
        return res;
      },
      decode: (buf) => {
        const h3 = [];
        let k = 0;
        for (let i = 0; i < K; i++) {
          const hi = newPoly(N);
          if (buf[OMEGA + i] < k || buf[OMEGA + i] > OMEGA)
            return false;
          for (let j = k; j < buf[OMEGA + i]; j++) {
            if (j > k && buf[j] <= buf[j - 1])
              return false;
            hi[buf[j]] = 1;
          }
          k = buf[OMEGA + i];
          h3.push(hi);
        }
        for (let j = k; j < OMEGA; j++)
          if (buf[j] !== 0)
            return false;
        return h3;
      }
    };
    const ETACoder = polyCoder(ETA === 2 ? 3 : 4, (i) => ETA - i, (i) => {
      if (!(-ETA <= i && i <= ETA))
        throw new Error(`malformed key s1/s3 ${i} outside of ETA range [${-ETA}, ${ETA}]`);
      return i;
    });
    const T0Coder = polyCoder(13, (i) => (1 << D - 1) - i);
    const T1Coder = polyCoder(10);
    const ZCoder = polyCoder(GAMMA1 === 1 << 17 ? 18 : 20, (i) => crystals.smod(GAMMA1 - i));
    const W1Coder = polyCoder(GAMMA2 === GAMMA2_1 ? 6 : 4);
    const W1Vec = vecCoder(W1Coder, K);
    const publicCoder = splitCoder("publicKey", 32, vecCoder(T1Coder, K));
    const secretCoder = splitCoder("secretKey", 32, 32, TR_BYTES, vecCoder(ETACoder, L), vecCoder(ETACoder, K), vecCoder(T0Coder, K));
    const sigCoder = splitCoder("signature", C_TILDE_BYTES, vecCoder(ZCoder, L), hintCoder);
    const CoefFromHalfByte = ETA === 2 ? (n) => n < 15 ? 2 - n % 5 : false : (n) => n < 9 ? 4 - n : false;
    function RejBoundedPoly(xof_) {
      const xof = xof_;
      const r = newPoly(N);
      for (let j = 0; j < N; ) {
        const b = xof();
        for (let i = 0; j < N && i < b.length; i += 1) {
          const d1 = CoefFromHalfByte(b[i] & 15);
          const d2 = CoefFromHalfByte(b[i] >> 4 & 15);
          if (d1 !== false)
            r[j++] = d1;
          if (j < N && d2 !== false)
            r[j++] = d2;
        }
      }
      return r;
    }
    const SampleInBall = (seed) => {
      const pre2 = newPoly(N);
      const s = shake256.create({}).update(seed);
      const buf = new Uint8Array(shake256.blockLen);
      s.xofInto(buf);
      const masks = buf.slice(0, 8);
      for (let i = N - TAU, pos = 8, maskPos = 0, maskBit = 0; i < N; i++) {
        let b = i + 1;
        for (; b > i; ) {
          b = buf[pos++];
          if (pos < shake256.blockLen)
            continue;
          s.xofInto(buf);
          pos = 0;
        }
        pre2[i] = pre2[b];
        pre2[b] = 1 - ((masks[maskPos] >> maskBit++ & 1) << 1);
        if (maskBit >= 8) {
          maskPos++;
          maskBit = 0;
        }
      }
      return pre2;
    };
    const polyPowerRound = (p_) => {
      const p = p_;
      const res0 = newPoly(N);
      const res1 = newPoly(N);
      for (let i = 0; i < p.length; i++) {
        const { r0, r1 } = Power2Round(p[i]);
        res0[i] = r0;
        res1[i] = r1;
      }
      return { r0: res0, r1: res1 };
    };
    const polyUseHint = (u_, h_) => {
      const u = u_;
      const h3 = h_;
      for (let i = 0; i < N; i++)
        u[i] = UseHint(h3[i], u[i]);
      return u;
    };
    const polyMakeHint = (a_, b_) => {
      const a = a_;
      const b = b_;
      const v = newPoly(N);
      let cnt = 0;
      for (let i = 0; i < N; i++) {
        const h3 = MakeHint(a[i], b[i]);
        v[i] = h3;
        cnt += h3;
      }
      return { v, cnt };
    };
    const signRandBytes = 32;
    const seedCoder = splitCoder("seed", 32, 64, 32);
    const internal = Object.freeze({
      info: Object.freeze({ type: "internal-ml-dsa" }),
      lengths: Object.freeze({
        secretKey: secretCoder.bytesLen,
        publicKey: publicCoder.bytesLen,
        seed: 32,
        signature: sigCoder.bytesLen,
        signRand: signRandBytes
      }),
      keygen: (seed) => {
        const seedDst = new Uint8Array(32 + 2);
        const randSeed = seed === void 0;
        if (randSeed)
          seed = randomBytes3(32);
        abytesDoc(seed, 32, "seed");
        seedDst.set(seed);
        if (randSeed)
          cleanBytes(seed);
        seedDst[32] = K;
        seedDst[33] = L;
        const [rho, rhoPrime, K_] = seedCoder.decode(shake256(seedDst, { dkLen: seedCoder.bytesLen }));
        const xofPrime = XOF2562(rhoPrime);
        const s1 = [];
        for (let i = 0; i < L; i++)
          s1.push(RejBoundedPoly(xofPrime.get(i & 255, i >> 8 & 255)));
        const s2 = [];
        for (let i = L; i < L + K; i++)
          s2.push(RejBoundedPoly(xofPrime.get(i & 255, i >> 8 & 255)));
        const s1Hat = s1.map((i) => crystals.NTT.encode(i.slice()));
        const t0 = [];
        const t1 = [];
        const xof = XOF1282(rho);
        const t = newPoly(N);
        for (let i = 0; i < K; i++) {
          cleanBytes(t);
          for (let j = 0; j < L; j++) {
            const aij = RejNTTPoly(xof.get(j, i));
            polyAdd(t, MultiplyNTTs(aij, s1Hat[j]));
          }
          crystals.NTT.decode(t);
          const { r0, r1 } = polyPowerRound(polyAdd(t, s2[i]));
          t0.push(r0);
          t1.push(r1);
        }
        const publicKey = publicCoder.encode([rho, t1]);
        const tr = shake256(publicKey, { dkLen: TR_BYTES });
        const secretKey = secretCoder.encode([rho, K_, tr, s1, s2, t0]);
        xof.clean();
        xofPrime.clean();
        cleanBytes(rho, rhoPrime, K_, s1, s2, s1Hat, t, t0, t1, tr, seedDst);
        return {
          publicKey,
          secretKey
        };
      },
      getPublicKey: (secretKey) => {
        const [rho, _K, _tr, s1, s2, _t0] = secretCoder.decode(secretKey);
        const xof = XOF1282(rho);
        const s1Hat = s1.map((p) => crystals.NTT.encode(p.slice()));
        const t1 = [];
        const tmp = newPoly(N);
        for (let i = 0; i < K; i++) {
          tmp.fill(0);
          for (let j = 0; j < L; j++) {
            const aij = RejNTTPoly(xof.get(j, i));
            polyAdd(tmp, MultiplyNTTs(aij, s1Hat[j]));
          }
          crystals.NTT.decode(tmp);
          polyAdd(tmp, s2[i]);
          const { r1 } = polyPowerRound(tmp);
          t1.push(r1);
        }
        xof.clean();
        cleanBytes(tmp, s1Hat, _t0, s1, s2);
        return publicCoder.encode([rho, t1]);
      },
      // NOTE: random is optional.
      sign: (msg, secretKey, opts2 = {}) => {
        opts2 = validateSigOpts(opts2, INTERNAL_SIG_OPT_KEYS2);
        opts2 = validateInternalOpts(opts2, INTERNAL_SIG_OPT_KEYS2);
        const { extraEntropy: random, externalMu = false } = opts2;
        if (externalMu)
          abytesDoc(msg, CRH_BYTES, "mu");
        const ownRnd = random === false || random === void 0;
        const rnd = random === false ? new Uint8Array(32) : random === void 0 ? randomBytes3(signRandBytes) : random;
        abytesDoc(rnd, 32, "extraEntropy");
        const decoded = (() => {
          try {
            return secretCoder.decode(secretKey);
          } catch (error) {
            if (ownRnd)
              cleanBytes(rnd);
            throw error;
          }
        })();
        const [rho, _K, tr, s1, s2, t0] = decoded;
        const A = [];
        const xof = XOF1282(rho);
        for (let i = 0; i < K; i++) {
          const pv = [];
          for (let j = 0; j < L; j++)
            pv.push(RejNTTPoly(xof.get(j, i)));
          A.push(pv);
        }
        xof.clean();
        for (let i = 0; i < L; i++)
          crystals.NTT.encode(s1[i]);
        for (let i = 0; i < K; i++) {
          crystals.NTT.encode(s2[i]);
          crystals.NTT.encode(t0[i]);
        }
        const mu = externalMu ? msg : (
          // 6: µ ← H(tr||M, 512)
          //    ▷ Compute message representative µ
          shake256.create({ dkLen: CRH_BYTES }).update(tr).update(msg).digest()
        );
        const rhoprime = shake256.create({ dkLen: CRH_BYTES }).update(_K).update(rnd).update(mu).digest();
        if (ownRnd)
          cleanBytes(rnd);
        abytesDoc(rhoprime, CRH_BYTES);
        const x256 = XOF2562(rhoprime, ZCoder.bytesLen);
        main_loop: for (let kappa = 0; ; ) {
          const y = [];
          for (let i = 0; i < L; i++, kappa++)
            y.push(ZCoder.decode(x256.get(kappa & 255, kappa >> 8)()));
          const z = y.map((i) => crystals.NTT.encode(i.slice()));
          const w = [];
          for (let i = 0; i < K; i++) {
            const wi = newPoly(N);
            for (let j = 0; j < L; j++)
              polyAdd(wi, MultiplyNTTs(A[i][j], z[j]));
            crystals.NTT.decode(wi);
            w.push(wi);
          }
          const w1 = w.map((j) => j.map(HighBits));
          const cTilde = shake256.create({ dkLen: C_TILDE_BYTES }).update(mu).update(W1Vec.encode(w1)).digest();
          const cHat = crystals.NTT.encode(SampleInBall(cTilde));
          const cs1 = s1.map((i) => MultiplyNTTs(i, cHat));
          for (let i = 0; i < L; i++) {
            polyAdd(crystals.NTT.decode(cs1[i]), y[i]);
            if (polyChknorm(cs1[i], GAMMA1 - BETA)) {
              cleanBytes(cTilde, cs1, cHat, w1, w, z, y);
              continue main_loop;
            }
          }
          let cnt = 0;
          const h3 = [];
          for (let i = 0; i < K; i++) {
            const cs2 = crystals.NTT.decode(MultiplyNTTs(s2[i], cHat));
            const r0 = polySub(w[i], cs2).map(LowBits);
            if (polyChknorm(r0, GAMMA2 - BETA)) {
              cleanBytes(cTilde, cs1, cHat, w1, w, z, y, h3, cs2, r0);
              continue main_loop;
            }
            const ct0 = crystals.NTT.decode(MultiplyNTTs(t0[i], cHat));
            if (polyChknorm(ct0, GAMMA2)) {
              cleanBytes(cTilde, cs1, cHat, w1, w, z, y, h3, cs2, r0, ct0);
              continue main_loop;
            }
            polyAdd(r0, ct0);
            const hint = polyMakeHint(r0, w1[i]);
            h3.push(hint.v);
            cnt += hint.cnt;
          }
          if (cnt > OMEGA) {
            cleanBytes(cTilde, cs1, cHat, w1, w, z, y, h3);
            continue;
          }
          x256.clean();
          const res = sigCoder.encode([cTilde, cs1, h3]);
          cleanBytes(cTilde, cs1, h3, cHat, w1, w, z, y, rhoprime, s1, s2, t0, ...A);
          if (!externalMu)
            cleanBytes(mu);
          return res;
        }
        throw new Error("Unreachable code path reached, report this error");
      },
      verify: (sig, msg, publicKey, opts2 = {}) => {
        opts2 = validateInternalOpts(opts2, INTERNAL_VER_OPT_KEYS2);
        const { externalMu = false } = opts2;
        if (externalMu)
          abytesDoc(msg, CRH_BYTES, "mu");
        const [rho, t1] = publicCoder.decode(publicKey);
        const tr = shake256(publicKey, { dkLen: TR_BYTES });
        if (sig.length !== sigCoder.bytesLen)
          return false;
        const [cTilde, z, h3] = sigCoder.decode(sig);
        if (h3 === false)
          return false;
        for (let i = 0; i < L; i++)
          if (polyChknorm(z[i], GAMMA1 - BETA))
            return false;
        const mu = externalMu ? msg : (
          // 7: µ ← H(tr||M, 512)
          shake256.create({ dkLen: CRH_BYTES }).update(tr).update(msg).digest()
        );
        const c = crystals.NTT.encode(SampleInBall(cTilde));
        const zNtt = z.map((i) => i.slice());
        for (let i = 0; i < L; i++)
          crystals.NTT.encode(zNtt[i]);
        const wTick1 = [];
        const xof = XOF1282(rho);
        for (let i = 0; i < K; i++) {
          const ct12d = MultiplyNTTs(crystals.NTT.encode(polyShiftl(t1[i])), c);
          const Az = newPoly(N);
          for (let j = 0; j < L; j++) {
            const aij = RejNTTPoly(xof.get(j, i));
            polyAdd(Az, MultiplyNTTs(aij, zNtt[j]));
          }
          const wApprox = crystals.NTT.decode(polySub(Az, ct12d));
          wTick1.push(polyUseHint(wApprox, h3[i]));
        }
        xof.clean();
        const c2 = shake256.create({ dkLen: C_TILDE_BYTES }).update(mu).update(W1Vec.encode(wTick1)).digest();
        for (const t of h3) {
          const sum = t.reduce((acc, i) => acc + i, 0);
          if (!(sum <= OMEGA))
            return false;
        }
        for (const t of z)
          if (polyChknorm(t, GAMMA1 - BETA))
            return false;
        return equalBytes(cTilde, c2);
      }
    });
    return Object.freeze({
      info: Object.freeze({ type: "ml-dsa" }),
      internal,
      securityLevel,
      keygen: internal.keygen,
      lengths: internal.lengths,
      getPublicKey: internal.getPublicKey,
      sign: (msg, secretKey, opts2 = {}) => {
        opts2 = validateSigOpts(opts2);
        const M = getMessage(msg, opts2.context);
        const res = internal.sign(M, secretKey, {
          extraEntropy: opts2.extraEntropy,
          externalMu: false
        });
        cleanBytes(M);
        return res;
      },
      verify: (sig, msg, publicKey, opts2 = {}) => {
        opts2 = validateVerOpts(opts2);
        abytesDoc(sig, void 0, "signature");
        return internal.verify(sig, getMessage(msg, opts2.context), publicKey, { externalMu: false });
      },
      prehash: (hash) => {
        checkHash(hash, securityLevel);
        const rawHash = hash;
        return Object.freeze({
          info: Object.freeze({ type: "hashml-dsa" }),
          securityLevel,
          lengths: internal.lengths,
          keygen: internal.keygen,
          getPublicKey: internal.getPublicKey,
          sign: (msg, secretKey, opts2 = {}) => {
            opts2 = validateSigOpts(opts2);
            const M = getMessagePrehash(rawHash, msg, opts2.context);
            const res = internal.sign(M, secretKey, {
              extraEntropy: opts2.extraEntropy,
              externalMu: false
            });
            cleanBytes(M);
            return res;
          },
          verify: (sig, msg, publicKey, opts2 = {}) => {
            opts2 = validateVerOpts(opts2);
            abytesDoc(sig, void 0, "signature");
            return internal.verify(sig, getMessagePrehash(rawHash, msg, opts2.context), publicKey, {
              externalMu: false
            });
          }
        });
      }
    });
  }
  var ml_dsa44 = /* @__PURE__ */ (() => getDilithium({
    ...PARAMS2[2],
    CRH_BYTES: 64,
    TR_BYTES: 64,
    C_TILDE_BYTES: 32,
    XOF128,
    XOF256,
    securityLevel: 128
  }))();

  // src/zombi-chain.js
  var DOMAIN2 = "project-zombi/sim/v1";
  var OP = {
    GENESIS: "OP_ZGENESIS",
    REGISTER: "OP_ZREGISTER",
    MIGRATE: "OP_ZMIGRATE",
    CHECKPOINT: "OP_ZCHECKPOINT",
    TRIGGER: "OP_ZTRIGGER",
    RECOVER: "OP_ZRECOVER",
    CLAIM: "OP_ZCLAIM",
    SUNSET: "OP_ZSUNSET",
    SPEND: "OP_ZSPEND"
  };
  var SCHEMES = { ecdsa: "secp256k1-ECDSA", slh: "SLH-DSA-SHA2-128f", mldsa: "ML-DSA-44" };
  var H = (s) => sha256(utf8ToBytes(s));
  var hex = bytesToHex;
  var short2 = (h3, n = 8) => h3.length > 2 * n + 1 ? `${h3.slice(0, n)}\u2026${h3.slice(-n)}` : h3;
  var fromHex = (h3) => Uint8Array.from(h3.match(/../g).map((b) => parseInt(b, 16)));
  var HEX64 = /^[0-9a-f]{64}$/;
  function deriveKeys(label) {
    const ecSk = H(`zombi-demo:${label}/secp256k1`);
    const slhSeed = concatBytes(H(`zombi-demo:${label}/slh-dsa/a`), H(`zombi-demo:${label}/slh-dsa/b`).slice(0, 16));
    const mlSeed = H(`zombi-demo:${label}/ml-dsa`);
    const slh = slh_dsa_sha2_128f.keygen(slhSeed);
    const ml = ml_dsa44.keygen(mlSeed);
    return {
      ecdsa: { sk: ecSk, pub: secp256k1.getPublicKey(ecSk, true) },
      slh: { sk: slh.secretKey, pub: slh.publicKey },
      mldsa: { sk: ml.secretKey, pub: ml.publicKey }
    };
  }
  var signers = {
    ecdsa: (msg, sk) => secp256k1.sign(msg, sk),
    slh: (msg, sk) => slh_dsa_sha2_128f.sign(msg, sk, { extraEntropy: false }),
    mldsa: (msg, sk) => ml_dsa44.sign(msg, sk, { extraEntropy: false })
  };
  var verifiers = {
    ecdsa: (sig, msg, pub) => secp256k1.verify(sig, msg, pub),
    slh: (sig, msg, pub) => slh_dsa_sha2_128f.verify(sig, msg, pub),
    mldsa: (sig, msg, pub) => ml_dsa44.verify(sig, msg, pub)
  };
  function verifySig(scheme, sig, msg, pub) {
    try {
      return verifiers[scheme](sig, msg, pub) === true;
    } catch {
      return false;
    }
  }
  var commitOf2 = (pub) => hex(sha256(pub));
  var payloadBytes2 = (p) => utf8ToBytes(normalizeJson(p));
  var commitmentFor = (account, classicalPubHex, pqPub, salt) => hex(sha256(utf8ToBytes(normalizeJson({ domain: DOMAIN2, kind: "commit", account, keyHash: commitOf2(fromHex(classicalPubHex)), pq: commitOf2(pqPub), salt }))));
  var seedTag = (seedHex, path) => hex(H(`zombi-seed:${seedHex}|${path}`));
  var seedBind = (seedHex, account, newAuth, nonce) => hex(H(`zombi-seed-bind:${seedHex}|${account}|${newAuth}|${nonce}`));
  function createChain() {
    const keys = {
      aliceBtc: deriveKeys("alice/btc"),
      aliceEth: deriveKeys("alice/eth"),
      bob: deriveKeys("bob/btc"),
      carol: deriveKeys("carol/btc"),
      mallory: deriveKeys("mallory")
    };
    const nums = { btc: deriveKeys("nums-standin/btc").ecdsa, eth: deriveKeys("nums-standin/eth").ecdsa };
    const NUMS_PUB = { btc: hex(nums.btc.pub), eth: hex(nums.eth.pub) };
    const bobSeed = hex(H("zombi-demo:bob/bip39-seed"));
    const bobPath = "m/84'/0'/0'/0/0";
    const stolen = { aliceBtc: keys.aliceBtc.ecdsa, aliceEth: keys.aliceEth.ecdsa, bob: keys.bob.ecdsa, carol: keys.carol.ecdsa };
    const nonceCount = {};
    const nonce = (who) => {
      nonceCount[who] = (nonceCount[who] || 0) + 1;
      return hex(H(`zombi-demo:${who}/nonce/${nonceCount[who]}`)).slice(0, 32);
    };
    const aliceSalt = hex(H("zombi-demo:alice/btc/salt")).slice(0, 32);
    const ecAuth = (k) => ({ scheme: "ecdsa", pub: hex(k.ecdsa.pub) });
    const st = {
      height: 0,
      btc: 840,
      eth: 21e3,
      checkpoint: null,
      triggered: false,
      sunset: false,
      usedNonces: /* @__PURE__ */ new Set(),
      registry: {},
      // account -> [{ commit, height, by, signed }] in order
      accounts: {
        "btc:alice": { chain: "btc", owner: "alice", label: "Alice \xB7 Bitcoin (hidden key)", balance: "1.00000000 BTC", exposed: false, keyHash: commitOf2(keys.aliceBtc.ecdsa.pub), auth: ecAuth(keys.aliceBtc), status: "active" },
        "eth:alice": { chain: "eth", owner: "alice", label: "Alice \xB7 Ethereum (key exposed)", balance: "5.0 ETH", exposed: true, auth: ecAuth(keys.aliceEth), status: "active" },
        "btc:bob": { chain: "btc", owner: "bob", label: "Bob \xB7 Bitcoin (never registered, has his seed)", balance: "0.50000000 BTC", exposed: false, keyHash: commitOf2(keys.bob.ecdsa.pub), seedTag: seedTag(bobSeed, bobPath), auth: ecAuth(keys.bob), status: "active" },
        "btc:carol": { chain: "btc", owner: "carol", label: "Carol \xB7 Bitcoin (raw key, no seed)", balance: "0.25000000 BTC", exposed: true, auth: ecAuth(keys.carol), status: "active" }
      }
    };
    const blocks = [];
    const events = [];
    const stateHash = () => {
      const acc = {};
      for (const [id2, a] of Object.entries(st.accounts)) acc[id2] = { auth: `${a.auth.scheme}:${commitOf2(fromHex(a.auth.pub))}`, balance: a.balance, status: a.status };
      const reg = {};
      for (const [id2, r] of Object.entries(st.registry)) reg[id2] = Object.fromEntries(r.map((e, i) => [String(i).padStart(4, "0"), { commit: e.commit, height: e.height }]));
      return hex(sha256(utf8ToBytes(normalizeJson({ accounts: acc, registry: reg, triggered: st.triggered ? "yes" : "no", sunset: st.sunset ? "yes" : "no" }))));
    };
    const counted = (account) => st.checkpoint ? (st.registry[account] || []).filter((e) => e.height <= st.checkpoint.height) : [];
    const prepared = (account) => counted(account).length > 0;
    function record(ev) {
      ev.index = events.length + 1;
      if (ev.accepted) {
        st.height += 1;
        st.btc += 1;
        st.eth += 50;
        ev.block = { height: st.height, btc: st.btc, eth: st.eth, root: stateHash() };
        blocks.push(ev);
      }
      events.push(ev);
      return ev;
    }
    function build(op, actor, payload, signWith) {
      const p = { domain: DOMAIN2, op, ...payload };
      const msg = payloadBytes2(p);
      const sigs = signWith.map(([scheme, k]) => ({ scheme, pub: k.pub, sig: signers[scheme](msg, k.sk) }));
      return { op, actor, payload: p, sigs };
    }
    function submit(tx) {
      var _a, _b;
      const t0 = (globalThis.performance || Date).now();
      const msg = payloadBytes2(tx.payload);
      const checks = [];
      const chk = (label, ok) => {
        checks.push({ label, ok: !!ok });
        return !!ok;
      };
      const sv = tx.sigs.map((s) => ({ s, ok: verifySig(s.scheme, s.sig, msg, s.pub) }));
      const p = tx.payload;
      const acct = st.accounts[p.account];
      let accepted = false;
      let reason = "";
      const done = (ok, why) => {
        accepted = ok;
        reason = why;
      };
      const sigBy = (scheme) => sv.find((x) => x.s.scheme === scheme);
      chk("domain is project-zombi/sim/v1", p.domain === DOMAIN2);
      if (tx.sigs.length && !chk("signed operation carries a nonce", typeof p.nonce === "string" && p.nonce.length > 0)) done(false, "A signed operation must carry a nonce.");
      if (!reason && p.nonce !== void 0) {
        if (!chk("nonce is fresh", !st.usedNonces.has(`${p.account}:${p.nonce}`))) done(false, "Nonce already used: a replay is refused.");
      }
      if (!reason) switch (tx.op) {
        case OP.REGISTER: {
          if (!chk("account exists", acct)) {
            done(false, "Unknown account.");
            break;
          }
          if (!chk("no trigger yet", !st.triggered)) {
            done(false, "Registration closes at the trigger.");
            break;
          }
          if (!chk("commitment is a 32-byte hash", HEX64.test(p.commit || ""))) {
            done(false, "A commitment is a 32-byte hash.");
            break;
          }
          let signed = false;
          if (acct.exposed) {
            const e = sigBy("ecdsa");
            if (!chk("exposed key: registration signed by the account key", e && e.ok && hex(e.s.pub) === acct.auth.pub)) {
              done(false, "An exposed key signs its registration. This one is not signed by the account key.");
              break;
            }
            signed = true;
          } else if (!chk("hidden key: unsigned hash commitment, reveals no key", tx.sigs.length === 0)) {
            done(false, "A hidden key registers by hash only. A signature would reveal the key.");
            break;
          }
          chk(st.checkpoint ? "confirmed after the checkpoint: this commitment will not count" : "confirmed before the checkpoint: this commitment counts", true);
          ((_a = st.registry)[_b = p.account] || (_a[_b] = [])).push({ commit: p.commit, height: st.height + 1, by: tx.actor, signed });
          done(true, st.checkpoint ? "Recorded, but after the checkpoint: recovery will ignore it." : signed ? "Signed commitment recorded. It lands before the checkpoint, so it counts." : "Hash commitment recorded, posted by a relayer. No key was revealed. It lands before the checkpoint, so it counts.");
          break;
        }
        case OP.MIGRATE: {
          const e = sigBy("ecdsa");
          const m = sigBy("mldsa");
          if (!chk("account exists", acct)) {
            done(false, "Unknown account.");
            break;
          }
          if (!chk("account still on its classical key", acct.auth.scheme === "ecdsa")) {
            done(false, "Already migrated.");
            break;
          }
          if (!chk("before the checkpoint (a classical signature cannot re-key after it)", !st.checkpoint)) {
            done(false, "From the checkpoint on, a classical signature cannot change an account\u2019s lock.");
            break;
          }
          if (!chk("classical signature valid for the account key", e && e.ok && hex(e.s.pub) === acct.auth.pub)) {
            done(false, "Not signed by the account key.");
            break;
          }
          if (!chk("ML-DSA-44 proof of possession valid", m && m.ok)) {
            done(false, "The new post-quantum key did not sign.");
            break;
          }
          if (!chk("new authority matches the ML-DSA key", p.newAuth === commitOf2(m.s.pub))) {
            done(false, "The new authority does not match the key that signed.");
            break;
          }
          acct.auth = { scheme: "mldsa", pub: hex(m.s.pub) };
          done(true, "Same address, new lock (modeled on EIP-8298 regular code or EIP-8164): the account answers only to ML-DSA-44, and the classical key can no longer send or sign permits.");
          break;
        }
        case OP.CHECKPOINT: {
          if (!chk("no checkpoint yet", !st.checkpoint)) {
            done(false, "The checkpoint is already set.");
            break;
          }
          chk(`anchors Bitcoin height ${p.btcHeight} and Ethereum height ${p.ethHeight}`, true);
          if (!chk("state hash recomputed and matching", p.stateHash === stateHash())) {
            done(false, "State hash does not match: checkpoint refused.");
            break;
          }
          st.checkpoint = { height: st.height + 1, hash: p.stateHash, btc: p.btcHeight, eth: p.ethHeight };
          done(true, "Registry cutoff set on both chains. Commitments confirmed by this block count; later ones do not. Nothing is rolled back.");
          break;
        }
        case OP.TRIGGER: {
          if (!chk("checkpoint set", st.checkpoint)) {
            done(false, "Set the checkpoint first.");
            break;
          }
          if (!chk("not triggered yet", !st.triggered)) {
            done(false, "Already triggered.");
            break;
          }
          const ev = p.evidence || {};
          const okBtc = ev.btc && verifySig("ecdsa", fromHex(ev.btc.sig), H(ev.btc.msg), fromHex(NUMS_PUB.btc));
          const okEth = ev.eth && verifySig("ecdsa", fromHex(ev.eth.sig), H(ev.eth.msg), fromHex(NUMS_PUB.eth));
          if (!chk("Bitcoin tripwire: a valid signature under the NUMS key", okBtc)) {
            done(false, "No valid Bitcoin tripwire evidence: trigger refused.");
            break;
          }
          if (!chk("Ethereum tripwire: a valid transaction from the NUMS address", okEth)) {
            done(false, "No valid Ethereum tripwire evidence: trigger refused.");
            break;
          }
          st.triggered = true;
          done(true, "Tripwire hit on both chains: someone can solve discrete logs on secp256k1. The pre-agreed freeze comes forward: a classical signature alone now moves nothing. Prepared owners recover; unregistered owners claim with a seed proof.");
          break;
        }
        case OP.RECOVER: {
          if (!chk("account exists", acct)) {
            done(false, "Unknown account.");
            break;
          }
          if (!chk("trigger has fired", st.triggered)) {
            done(false, "Recovery opens at the trigger.");
            break;
          }
          if (!chk("account not already on a post-quantum lock", acct.auth.scheme === "ecdsa")) {
            done(false, "This account is already on a post-quantum lock.");
            break;
          }
          const s = sigBy("slh");
          if (!chk("signed with SLH-DSA (not a classical key)", s)) {
            done(false, "A classical key cannot recover. Only the registered post-quantum key can.");
            break;
          }
          if (!chk("SLH-DSA signature valid over the exact payload", s.ok)) {
            done(false, "Signature does not match the payload: tampered.");
            break;
          }
          const o = p.opening || {};
          const opensKey = typeof o.classicalPub === "string" && /^[0-9a-f]{66}$/.test(o.classicalPub) && (acct.exposed ? o.classicalPub === acct.auth.pub : commitOf2(fromHex(o.classicalPub)) === acct.keyHash);
          if (!chk("opening reveals this account\u2019s own classical key", opensKey)) {
            done(false, "The opening does not match this account\u2019s key: a recovery made for one account or chain does not carry to another.");
            break;
          }
          const c = commitmentFor(p.account, o.classicalPub, s.s.pub, String(o.salt || ""));
          const all = st.registry[p.account] || [];
          const inCut = counted(p.account);
          const hit = inCut.find((e) => e.commit === c);
          if (!chk("a commitment confirmed by the checkpoint opens to this key", hit)) {
            done(false, all.some((e) => e.commit === c) ? "This commitment was confirmed after the checkpoint. A late commitment does not count." : "No commitment confirmed by the checkpoint opens to this key.");
            break;
          }
          const firstSigned = inCut.find((e) => e.signed);
          if (acct.exposed && !chk("earliest signed commitment for this account (first wins)", firstSigned === hit)) {
            done(false, "An earlier commitment for this account wins. This one does not.");
            break;
          }
          if (!chk("new authority is the registered key", p.newAuth === commitOf2(s.s.pub))) {
            done(false, "The new authority must be the registered key.");
            break;
          }
          acct.auth = { scheme: "slh", pub: hex(s.s.pub) };
          acct.status = "active";
          done(true, "Owner opened the commitment and signed with the registered post-quantum key. The account now answers only to SLH-DSA.");
          break;
        }
        case OP.CLAIM: {
          if (!chk("account exists", acct)) {
            done(false, "Unknown account.");
            break;
          }
          if (!chk("trigger has fired", st.triggered)) {
            done(false, "Seed-proof claims open at the trigger.");
            break;
          }
          if (!chk("account still on its classical key or in protective recovery", acct.auth.scheme === "ecdsa")) {
            done(false, "This account is already on a post-quantum lock.");
            break;
          }
          if (!chk("a seed derivation is on record for this address", acct.seedTag)) {
            done(false, "No seed derives this address: raw keys cannot use the seed path. The coins wait in protective recovery.");
            break;
          }
          const s = sigBy("slh");
          if (!chk("new post-quantum key signed the claim (proof of possession)", s && s.ok)) {
            done(false, "The new post-quantum key did not sign this exact claim.");
            break;
          }
          if (!chk("new authority matches the key that signed", p.newAuth === commitOf2(s.s.pub))) {
            done(false, "The new authority does not match the key that signed.");
            break;
          }
          const pr = p.proof || {};
          if (!chk("seed proof: the seed derives this address (stand-in for a STARK)", pr.kind === "seed-proof-standin" && typeof pr.seed === "string" && seedTag(pr.seed, String(pr.path)) === acct.seedTag)) {
            done(false, "The seed proof does not derive this address: forged.");
            break;
          }
          if (!chk("seed proof bound to this destination and nonce", pr.bind === seedBind(pr.seed, p.account, p.newAuth, p.nonce))) {
            done(false, "The seed proof is bound to a different destination: a copied proof is useless.");
            break;
          }
          acct.auth = { scheme: "slh", pub: hex(s.s.pub) };
          acct.status = "active";
          done(true, "Seed proof accepted: the account now answers only to the owner\u2019s new SLH-DSA key. No registration was needed.");
          break;
        }
        case OP.SPEND: {
          if (!chk("account exists", acct)) {
            done(false, "Unknown account.");
            break;
          }
          if (!chk("account is not in protective recovery", acct.status !== "protective")) {
            done(false, "Locked in protective recovery: it waits for its owner\u2019s proof, and a classical key cannot move it.");
            break;
          }
          const s = sigBy(acct.auth.scheme);
          if (!chk(`signed with the account's current lock (${SCHEMES[acct.auth.scheme]})`, s && hex(s.s.pub) === acct.auth.pub)) {
            done(false, acct.auth.scheme === "ecdsa" ? "Not signed by the account key." : `This account now answers only to ${SCHEMES[acct.auth.scheme]}. The classical key is inert.`);
            break;
          }
          if (!chk("signature valid over the exact payload", s.ok)) {
            done(false, "Signature does not match the payload: tampered.");
            break;
          }
          if (acct.auth.scheme === "ecdsa") {
            if (!chk("prepared account: classical spends closed from the checkpoint", !prepared(p.account))) {
              done(false, "This account registered a post-quantum key before the checkpoint. From the checkpoint on, a classical signature cannot move it.");
              break;
            }
            if (!chk("no trigger yet (a classical signature alone moves nothing after it)", !st.triggered)) {
              done(false, "After the trigger a classical signature alone moves nothing. An unregistered owner claims with a seed proof.");
              break;
            }
          }
          acct.balance = p.remaining;
          done(true, acct.auth.scheme === "ecdsa" && tx.actor.startsWith("Mallory") ? `Paid ${p.amount} to ${p.to}. Before the trigger the chain cannot tell a thief from the owner: unregistered coins taken now are lost unless a chain chooses to roll back. This is why registering early matters.` : `Paid ${p.amount} to ${p.to}.`);
          break;
        }
        case OP.SUNSET: {
          if (!chk("trigger has fired (it brings the scheduled flag day forward)", st.triggered)) {
            done(false, "Sunset follows the trigger in this simulation.");
            break;
          }
          if (!chk("not sunset yet", !st.sunset)) {
            done(false, "Already sunset.");
            break;
          }
          st.sunset = true;
          const moved = [];
          for (const [id2, a] of Object.entries(st.accounts)) if (a.auth.scheme === "ecdsa") {
            a.status = "protective";
            moved.push(id2);
          }
          chk(`accounts still on classical keys locked in protective recovery (${moved.length}), none burned`, true);
          done(true, "Bare classical signatures no longer move coins. Coins no one has proven yet are locked in protective recovery until their owners prove them.");
          break;
        }
        default:
          done(false, "Unknown opcode.");
      }
      if (accepted && p.nonce !== void 0) st.usedNonces.add(`${p.account}:${p.nonce}`);
      const ms = Math.round((globalThis.performance || Date).now() - t0);
      return record({ op: tx.op, actor: tx.actor, payload: p, sigs: tx.sigs.map((x, i) => ({ scheme: x.scheme, pub: hex(x.pub), sig: hex(x.sig), ok: sv[i].ok })), checks, accepted, reason, ms });
    }
    const A = keys.aliceBtc;
    const AE = keys.aliceEth;
    const B2 = keys.bob;
    const M = keys.mallory;
    const once = (f) => {
      let v = null;
      return () => v || (v = f());
    };
    const aliceRecoverTx = once(() => build(OP.RECOVER, "Alice", { account: "btc:alice", newAuth: commitOf2(A.slh.pub), nonce: nonce("alice"), opening: { classicalPub: hex(A.ecdsa.pub), salt: aliceSalt } }, [["slh", A.slh]]));
    const bobClaimTx = once(() => {
      const n = nonce("bob");
      const newAuth = commitOf2(B2.slh.pub);
      return build(OP.CLAIM, "Bob", { account: "btc:bob", newAuth, nonce: n, proof: { kind: "seed-proof-standin", path: bobPath, seed: bobSeed, bind: seedBind(bobSeed, "btc:bob", newAuth, n) } }, [["slh", B2.slh]]);
    });
    const evidence = () => {
      const mb = "zombi-demo: spend of the Bitcoin NUMS output";
      const me = "zombi-demo: transaction from the Ethereum NUMS address";
      return { btc: { msg: mb, sig: hex(signers.ecdsa(H(mb), nums.btc.sk)) }, eth: { msg: me, sig: hex(signers.ecdsa(H(me), nums.eth.sk)) } };
    };
    const steps = [
      { op: OP.REGISTER, title: "Register", run: () => submit({ op: OP.REGISTER, actor: "Relayer (for Alice)", payload: { domain: DOMAIN2, op: OP.REGISTER, account: "btc:alice", commit: commitmentFor("btc:alice", hex(A.ecdsa.pub), A.slh.pub, aliceSalt), nonce: nonce("relayer") }, sigs: [] }) },
      { op: OP.MIGRATE, title: "Migrate", run: () => submit(build(OP.MIGRATE, "Alice", { account: "eth:alice", newAuth: commitOf2(AE.mldsa.pub), nonce: nonce("alice") }, [["ecdsa", AE.ecdsa], ["mldsa", AE.mldsa]])) },
      { op: OP.CHECKPOINT, title: "Checkpoint", run: () => submit({ op: OP.CHECKPOINT, actor: "Zombi nodes", payload: { domain: DOMAIN2, op: OP.CHECKPOINT, btcHeight: st.btc, ethHeight: st.eth, stateHash: stateHash() }, sigs: [] }) },
      { op: OP.TRIGGER, title: "Trigger", run: () => submit({ op: OP.TRIGGER, actor: "Tripwire", payload: { domain: DOMAIN2, op: OP.TRIGGER, evidence: evidence() }, sigs: [] }) },
      { op: OP.RECOVER, title: "Recover", run: () => submit(aliceRecoverTx()) },
      { op: OP.CLAIM, title: "Recover", run: () => submit(bobClaimTx()) },
      { op: OP.SUNSET, title: "Sunset", run: () => submit({ op: OP.SUNSET, actor: "Zombi rule", payload: { domain: DOMAIN2, op: OP.SUNSET, height: st.height + 1 }, sigs: [] }) }
    ];
    const attacks = {
      stealBtc: { after: 3, label: "Spend Alice\u2019s BTC with her stolen key", run: () => submit(build(OP.SPEND, "Mallory", { account: "btc:alice", to: "mallory", amount: "1.00000000 BTC", remaining: "0 BTC", nonce: nonce("mallory") }, [["ecdsa", stolen.aliceBtc]])) },
      rekeyBtc: { after: 3, label: "Re-key Alice\u2019s BTC to your own ML-DSA key", run: () => submit(build(OP.MIGRATE, "Mallory", { account: "btc:alice", newAuth: commitOf2(M.mldsa.pub), nonce: nonce("mallory") }, [["ecdsa", stolen.aliceBtc], ["mldsa", M.mldsa]])) },
      stealEth: { after: 3, label: "Spend Alice\u2019s ETH with her stolen key", run: () => submit(build(OP.SPEND, "Mallory", { account: "eth:alice", to: "mallory", amount: "5.0 ETH", remaining: "0 ETH", nonce: nonce("mallory") }, [["ecdsa", stolen.aliceEth]])) },
      lateRegister: { after: 3, label: "Post your own late commitment for Alice\u2019s BTC", run: () => submit({ op: OP.REGISTER, actor: "Mallory", payload: { domain: DOMAIN2, op: OP.REGISTER, account: "btc:alice", commit: commitmentFor("btc:alice", hex(A.ecdsa.pub), M.slh.pub, "mallory"), nonce: nonce("mallory") }, sigs: [] }) },
      stealBob: { after: 3, label: "Spend Bob\u2019s BTC with his stolen key", run: () => submit(build(OP.SPEND, "Mallory", { account: "btc:bob", to: "mallory", amount: "0.50000000 BTC", remaining: "0 BTC", nonce: nonce("mallory") }, [["ecdsa", stolen.bob]])) },
      recoverClassical: { after: 4, label: "Recover Alice\u2019s BTC with the stolen key", run: () => submit(build(OP.RECOVER, "Mallory", { account: "btc:alice", newAuth: commitOf2(M.slh.pub), nonce: nonce("mallory") }, [["ecdsa", stolen.aliceBtc]])) },
      recoverLate: { after: 4, label: "Recover Alice\u2019s BTC with your late commitment", run: () => submit(build(OP.RECOVER, "Mallory", { account: "btc:alice", newAuth: commitOf2(M.slh.pub), nonce: nonce("mallory"), opening: { classicalPub: hex(A.ecdsa.pub), salt: "mallory" } }, [["slh", M.slh]])) },
      tamper: { after: 4, label: "Tamper with Alice\u2019s recovery", run: () => {
        const good = aliceRecoverTx();
        return submit({ op: OP.RECOVER, actor: "Mallory", payload: { ...good.payload, newAuth: commitOf2(M.slh.pub), nonce: nonce("mallory") }, sigs: good.sigs });
      } },
      forgeSeed: { after: 4, label: "Claim Bob\u2019s BTC with a forged seed proof", run: () => {
        const n = nonce("mallory");
        const newAuth = commitOf2(M.slh.pub);
        const fake = hex(H("mallory guess"));
        return submit(build(OP.CLAIM, "Mallory", { account: "btc:bob", newAuth, nonce: n, proof: { kind: "seed-proof-standin", path: bobPath, seed: fake, bind: seedBind(fake, "btc:bob", newAuth, n) } }, [["slh", M.slh]]));
      } },
      copySeed: { after: 4, label: "Copy Bob\u2019s seed proof from the mempool to your key", run: () => {
        const bp = bobClaimTx().payload;
        return submit(build(OP.CLAIM, "Mallory", { account: "btc:bob", newAuth: commitOf2(M.slh.pub), nonce: bp.nonce, proof: bp.proof }, [["slh", M.slh]]));
      } },
      replay: { after: 5, label: "Replay Alice\u2019s recovery", run: () => submit({ ...aliceRecoverTx(), actor: "Mallory (replaying Alice\u2019s signed recovery)" }) },
      crossChain: { after: 5, label: "Replay Alice\u2019s BTC recovery on her ETH account", run: () => {
        const good = aliceRecoverTx();
        return submit({ op: OP.RECOVER, actor: "Mallory", payload: { ...good.payload, account: "eth:alice" }, sigs: good.sigs });
      } }
    };
    record({ op: OP.GENESIS, actor: "Tacit (Zombi) chain", payload: { domain: DOMAIN2, op: OP.GENESIS }, sigs: [], checks: [{ label: "demo accounts loaded from public seeds", ok: true }], accepted: true, reason: "Alice holds BTC and ETH under two keys from one seed. Bob never registered but keeps his seed. Carol holds a raw key with no seed. From the checkpoint on, Mallory holds every classical key: the worst case.", ms: 0 });
    return { st, blocks, events, steps, attacks, keys, short: short2, stateHash, submit, build, commitmentFor, NUMS_PUB, evidence };
  }

  // site-src/moves.mjs
  var gh = (repo, path) => `https://github.com/${repo}/blob/master/${path}`;
  var eip = (n) => gh("ethereum/EIPs", `EIPS/eip-${n}.md`);
  var erc = (n) => gh("ethereum/ERCs", `ERCS/erc-${n}.md`);
  var SRC = {
    fips205: ["FIPS 205 (SLH-DSA)", "https://csrc.nist.gov/pubs/fips/205/final"],
    erc8499: ["ERC-8499", erc(8499)],
    dropkick: ["DropKick", "https://groups.google.com/g/bitcoindev/c/6SqWPfBf-p0"],
    eip8130: ["EIP-8130", eip(8130)],
    erc4337: ["ERC-4337", erc(4337)],
    eip7702: ["EIP-7702", eip(7702)],
    bip360: ["BIP-360", gh("bitcoin/bips", "bip-0360.mediawiki")],
    eip8141: ["EIP-8141", "https://eips.ethereum.org/EIPS/eip-8141"],
    eip8355: ["EIP-8355 (ML-DSA)", eip(8355)],
    eip8298: ["EIP-8298", eip(8298)],
    eip8151: ["EIP-8151", eip(8151)],
    eip8164: ["EIP-8164", eip(8164)],
    bip362: ["BIP-362 PR", "https://github.com/bitcoin/bips/pull/2294"],
    gettxoutsetinfo: ["gettxoutsetinfo", "https://bitcoincore.org/en/doc/32.0.0/rpc/blockchain/gettxoutsetinfo/"],
    dumptxoutset: ["dumptxoutset", "https://bitcoincore.org/en/doc/32.0.0/rpc/blockchain/dumptxoutset/"],
    ethFinality: ["Ethereum finality", "https://ethereum.org/developers/docs/consensus-mechanisms/pos/"],
    ethRpc: ['JSON-RPC "finalized"', "https://ethereum.org/developers/docs/apis/json-rpc/"],
    tripwire: ["Tripwire (Wuille)", "https://groups.google.com/g/bitcoindev/c/aWYtPLVPZ3U"],
    qsave: ["QSAVE", "https://groups.google.com/g/bitcoindev/c/5G38b3JL9fA"],
    stark86: ["BIP-86 STARK seed proof", "https://groups.google.com/g/bitcoindev/c/Q06piCEJhkI"],
    eip8425: ["EIP-8425", eip(8425)],
    buterin: ["Buterin, emergency fork", "https://ethresear.ch/t/how-to-hard-fork-to-save-most-users-funds-in-a-quantum-emergency/18901"],
    hourglass: ["Hourglass V2", "https://github.com/cryptoquick/bips/blob/hourglass-v2/bip-hourglass-v2.mediawiki"],
    bip361: ["BIP-361", gh("bitcoin/bips", "bip-0361.mediawiki")],
    estimate: ["eprint 2026/625", "https://eprint.iacr.org/2026/625"],
    eip8288: ["EIP-8288", "https://eips.ethereum.org/EIPS/eip-8288"]
  };
  var MOVES = [
    { name: "Register", ops: ["OP_ZREGISTER"], links: ["erc8499", "dropkick", "eip8130", "erc4337", "fips205"] },
    { name: "Migrate", ops: ["OP_ZMIGRATE"], links: ["bip360", "eip8141", "eip8355", "eip8164", "eip8298", "eip8151", "bip362"] },
    { name: "Checkpoint", ops: ["OP_ZCHECKPOINT"], links: ["gettxoutsetinfo", "dumptxoutset", "ethFinality", "ethRpc"] },
    { name: "Trigger", ops: ["OP_ZTRIGGER"], links: ["tripwire"] },
    { name: "Recover", ops: ["OP_ZRECOVER", "OP_ZCLAIM"], links: ["qsave", "stark86", "eip8425", "buterin", "hourglass"] },
    { name: "Sunset", ops: ["OP_ZSUNSET"], links: ["bip361", "eip8425", "qsave"] }
  ];
  var STEP_LINKS = [
    ["erc8499", "dropkick", "fips205"],
    ["eip8298", "eip8164", "eip8355"],
    ["gettxoutsetinfo", "ethFinality"],
    ["tripwire"],
    ["qsave", "dropkick"],
    ["stark86", "eip8425"],
    ["bip361", "qsave", "eip8425"]
  ];

  // site-src/sim-ui.js
  var $ = (id2) => document.getElementById(id2);
  function h2(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== void 0 && v !== false) el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== void 0 && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  var shortHex = (s, n = 10) => s.length > 2 * n + 1 ? `${s.slice(0, n)}\u2026${s.slice(-n)}` : s;
  var opName = (op) => op.replace("OP_Z", "");
  var reduce = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var tick = (ms) => new Promise((r) => setTimeout(r, ms));
  var root = $("zc");
  if (root) {
    let buildControls = function() {
      stepsEl.replaceChildren();
      atkEl.replaceChildren();
      chain.steps.forEach((s, i) => {
        const move = MOVES.find((m) => m.ops.includes(s.op));
        if (!move || move.name !== s.title) throw new Error(`step ${i + 1}: ${s.op} is not a plan move`);
        const b = h2("button", { type: "button", class: "zc-step", "data-step": String(i) }, h2("span", { class: "zc-n" }, STEP_NO[i]), h2("span", { class: "zc-op" }, s.op, h2("span", { class: "zc-name" }, s.op === OP.CLAIM ? `${move.name} \xB7 seed proof` : s.op === OP.RECOVER ? `${move.name} \xB7 registered key` : move.name)), h2("small", null, STEP_TEXT[i]));
        b.addEventListener("click", () => act(() => {
          const e = s.run();
          nextStep = i + 1;
          if (s.op === OP.RECOVER && e.accepted) recovered = true;
          return e;
        }, `Running ${s.op}\u2026`));
        const links = h2("p", { class: "zc-src" }, h2("span", { class: "builds-k" }, "Builds on"), " ", STEP_LINKS[i].flatMap((k, j) => [j ? " \xB7 " : null, h2("a", { href: SRC[k][1], rel: "noopener noreferrer" }, SRC[k][0])]));
        stepBtns[i] = b;
        stepsEl.append(h2("li", null, b, links));
      });
      for (const [k, a] of Object.entries(chain.attacks)) {
        const b = h2("button", { type: "button", class: "zc-atk", "data-attack": k }, a.label);
        b.addEventListener("click", () => act(() => a.run(), "Mallory is signing\u2026"));
        atkBtns[k] = b;
        atkEl.append(b);
      }
    }, gate = function() {
      stepBtns.forEach((b, i) => {
        b.disabled = locked() || i !== nextStep;
        b.classList.toggle("done", i < nextStep);
      });
      const ck = nextStep >= 3;
      const tr = nextStep >= 4;
      for (const [k, b] of Object.entries(atkBtns)) b.disabled = locked() || nextStep < chain.attacks[k].after || k === "lateRegister" && tr;
      hint.textContent = !ck ? "From the checkpoint on, Mallory holds every classical key. Her moves open at step 3." : !tr ? "Before the trigger the chain cannot tell Mallory from Bob: a theft of his unregistered coins lands. More moves open at the trigger (step 4)." : nextStep < 5 ? "Replays open once Alice recovers (step 5a)." : "Every move is open. Try them all.";
      $("zc-demo").disabled = locked() || nextStep >= chain.steps.length;
      $("zc-reset").disabled = locked();
    }, laneBlock = function(lane, cls, label, sub, ev) {
      const inner = [h2("span", { class: "zb-l" }, label), sub ? h2("span", { class: "zb-s" }, sub) : null];
      const el = ev ? h2("button", { type: "button", class: `zb ${cls}`, "aria-label": `${label} ${sub || ""}`.trim() }, inner) : h2("span", { class: `zb ${cls}`, "aria-hidden": "true" }, inner);
      if (ev) el.addEventListener("click", () => show(ev));
      lane.append(h2("li", null, el));
      lane.parentElement.scrollLeft = lane.parentElement.scrollWidth;
    }, addBlock = function(ev) {
      const legacy = chain.st.triggered && ev.op !== OP.TRIGGER ? " legacy" : "";
      laneBlock(lanes.btc, "zb-btc" + legacy, String(ev.block.btc), null);
      laneBlock(lanes.eth, "zb-eth" + legacy, String(ev.block.eth), null);
      laneBlock(lanes.z, "zb-gold", opName(ev.op), `#${ev.block.height}`, ev);
    }, addBounce = function(ev) {
      const el = h2("li", null, h2("button", { type: "button", class: "zb zb-bounce", "aria-label": `${ev.op} rejected` }, h2("span", { class: "zb-l" }, "\u2715"), h2("span", { class: "zb-s" }, opName(ev.op))));
      el.firstChild.addEventListener("click", () => show(ev));
      lanes.z.append(el);
      lanes.btc.append(h2("li", { class: "gap", "aria-hidden": "true" }));
      lanes.eth.append(h2("li", { class: "gap", "aria-hidden": "true" }));
      lanes.z.parentElement.scrollLeft = lanes.z.parentElement.scrollWidth;
    }, show = function(ev) {
      selected = ev;
      const sigRows = ev.sigs.map((s) => h2("li", null, h2("span", { class: `mk ${s.ok ? "p" : "f"}` }, s.ok ? "VALID" : "INVALID"), ` ${SCHEMES[s.scheme]} \xB7 key ${shortHex(s.pub, 6)} (${s.pub.length / 2} B) \xB7 sig ${shortHex(s.sig, 6)} (${s.sig.length / 2} B)`));
      inspect.replaceChildren(...[
        h2("div", { class: "zi-head" }, h2("span", { class: "zi-op" }, ev.op), h2("span", { class: `zi-res ${ev.accepted ? "ok" : "no"}` }, ev.accepted ? "ACCEPTED" : "REJECTED")),
        h2("p", { class: "zi-where" }, ev.accepted ? `Block #${ev.block.height} \xB7 anchors BTC ${ev.block.btc} \xB7 ETH ${ev.block.eth}` : "Bounced: not in any block", ` \xB7 by ${ev.actor}`, ev.ms ? ` \xB7 checked in ${ev.ms} ms` : ""),
        h2("p", { class: "zi-reason" }, ev.reason),
        h2("ul", { class: "zi-checks" }, ev.checks.map((c) => h2("li", { class: c.ok ? "" : "f" }, h2("span", { class: `mk ${c.ok ? "p" : "f"}` }, c.ok ? "PASS" : "FAIL"), " ", c.label))),
        sigRows.length ? h2("ul", { class: "zi-sigs" }, sigRows) : null,
        h2("details", { class: "tech" }, h2("summary", null, "Payload and state hash"), h2("pre", { class: "hex" }, JSON.stringify(ev.payload, null, 1)), ev.accepted ? h2("p", { class: "muted" }, `State hash after this block: ${ev.block.root}`) : null)
      ].filter(Boolean));
    }, logLine = function(ev) {
      const li = h2("li", { class: ev.accepted ? "ok" : "no" }, h2("button", { type: "button" }, h2("span", { class: "zl-op" }, ev.op), " ", h2("span", { class: `zl-res ${ev.accepted ? "ok" : "no"}` }, ev.accepted ? `block #${ev.block.height}` : "rejected"), h2("small", null, ev.actor)));
      li.firstChild.addEventListener("click", () => show(ev));
      logEl.prepend(li);
    }, accounts = function() {
      accEl.replaceChildren(...Object.values(chain.st.accounts).map((a) => h2(
        "li",
        { class: `za za-${a.chain}` },
        h2("span", { class: "za-n" }, a.label),
        h2("span", { class: "za-b" }, a.balance),
        h2("span", { class: `za-lock lock-${a.auth.scheme}` }, a.status === "protective" ? "protective recovery" : `lock: ${SCHEMES[a.auth.scheme]}`)
      )));
    }, render = function(evs) {
      for (const ev of evs) {
        if (ev.accepted) addBlock(ev);
        else addBounce(ev);
        logLine(ev);
      }
      show(evs[evs.length - 1]);
      accounts();
      gate();
    }, reset = function() {
      chain = createChain();
      nextStep = 0;
      recovered = false;
      busy = false;
      for (const l of Object.values(lanes)) l.replaceChildren();
      logEl.replaceChildren();
      buildControls();
      const g = chain.blocks[0];
      for (let i = 3; i >= 1; i--) {
        laneBlock(lanes.btc, "zb-btc", String(chain.st.btc - i), null);
        laneBlock(lanes.eth, "zb-eth", String(chain.st.eth - i * 50), null);
        lanes.z.append(h2("li", { class: "gap", "aria-hidden": "true" }));
      }
      laneBlock(lanes.btc, "zb-btc", String(chain.st.btc), null);
      laneBlock(lanes.eth, "zb-eth", String(chain.st.eth), null);
      laneBlock(lanes.z, "zb-gold", "GENESIS", `#${g.block.height}`, g);
      logLine(g);
      show(g);
      accounts();
      gate();
      status.textContent = "Ready. Start with step 1, or run the demo.";
      root.dataset.events = String(chain.events.length);
      root.dataset.ready = "yes";
      delete root.dataset.demo;
    };
    let chain = null;
    let busy = false;
    let nextStep = 0;
    let recovered = false;
    let selected = null;
    const lanes = { btc: $("zc-btc"), eth: $("zc-eth"), z: $("zc-z") };
    const stepsEl = $("zc-steps");
    const atkEl = $("zc-attacks");
    const hint = $("zc-hint");
    const status = $("zc-status");
    const inspect = $("zc-inspect");
    const logEl = $("zc-log");
    const accEl = $("zc-accounts");
    const STEP_TEXT = [
      "A relayer posts a hash commitment for Alice\u2019s hidden Bitcoin key. No signature, so the key stays hidden.",
      "Alice moves her exposed Ethereum account to an ML-DSA-44 lock. Same address; the old key retires.",
      "Zombi nodes fix the registry cutoff on both chains. Nothing is rolled back.",
      "The tripwires fire: valid signatures under both NUMS keys prove someone can solve discrete logs on secp256k1.",
      "Alice opens her commitment and signs with the SLH-DSA key she registered before the checkpoint.",
      "Bob never registered. He claims with a seed proof bound to his own new key.",
      "Bare classical signatures stop. Carol never registered and her raw key has no seed, so her coins sit in protective recovery, never burned."
    ];
    const STEP_NO = ["1", "2", "3", "4", "5a", "5b", "6"];
    const stepBtns = [];
    const atkBtns = {};
    const locked = () => busy || root.dataset.demo === "running";
    async function act(fn, msg) {
      if (busy) return;
      busy = true;
      gate();
      status.textContent = msg;
      await tick(30);
      let r;
      try {
        r = fn();
      } finally {
        busy = false;
      }
      const evs = Array.isArray(r) ? r : [r];
      render(evs);
      const last = evs[evs.length - 1];
      status.textContent = `${last.op}: ${last.accepted ? "accepted" : "rejected"}. ${last.reason}`;
      root.dataset.events = String(chain.events.length);
      return evs;
    }
    async function demo() {
      const script = [["s", 0], ["s", 1], ["s", 2], ["a", "stealBtc"], ["a", "rekeyBtc"], ["a", "stealEth"], ["a", "lateRegister"], ["s", 3], ["a", "recoverClassical"], ["a", "recoverLate"], ["a", "tamper"], ["a", "forgeSeed"], ["a", "copySeed"], ["a", "stealBob"], ["s", 4], ["a", "replay"], ["a", "crossChain"], ["s", 5], ["s", 6]];
      root.dataset.demo = "running";
      for (const [k, v] of script) {
        if (k === "s") {
          if (nextStep !== v) continue;
          await act(() => {
            const e = chain.steps[v].run();
            nextStep = v + 1;
            if (chain.steps[v].op === OP.RECOVER && e.accepted) recovered = true;
            return e;
          }, `Running ${chain.steps[v].op}\u2026`);
        } else await act(() => chain.attacks[v].run(), "Mallory is signing\u2026");
        await tick(reduce() ? 0 : 750);
      }
      root.dataset.demo = "done";
      gate();
      status.textContent = "Demo done: every owner move accepted; every theft, re-key, forgery and replay bounced. Mallory\u2019s late commitment was recorded and ignored. Click any block to inspect it.";
    }
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      reset();
    };
    $("zc-demo").addEventListener("click", () => {
      if (!started) start();
      if (!busy) demo();
    });
    $("zc-reset").addEventListener("click", () => reset());
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => {
        if (es.some((e) => e.isIntersecting)) {
          io.disconnect();
          start();
        }
      }, { rootMargin: "600px 0px" });
      io.observe(root);
    }
    setTimeout(start, 1500);
    void selected;
  }

  // site-src/page-ui.js
  var calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function reveal(id2) {
    const el = id2 && document.getElementById(id2);
    if (!el) return null;
    let opened = false;
    const open = (d) => {
      if (!d.open) {
        d.open = true;
        opened = true;
      }
    };
    for (let d = el.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) open(d);
    if (el.tagName === "DETAILS") open(el);
    return opened ? el : null;
  }
  var fromHash = () => {
    try {
      reveal(decodeURIComponent(location.hash.slice(1)));
    } catch {
    }
  };
  window.addEventListener("hashchange", fromHash);
  fromHash();
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a) return;
    const el = reveal(a.getAttribute("href").slice(1));
    if (!el) return;
    e.preventDefault();
    try {
      history.pushState(null, "", a.getAttribute("href"));
    } catch {
    }
    setTimeout(() => el.scrollIntoView({ behavior: calm() ? "auto" : "smooth", block: "start" }), calm() ? 0 : 280);
  });
  var jump = document.getElementById("jump");
  if (jump) {
    jump.addEventListener("click", (e) => {
      if (e.target.closest("a")) jump.open = false;
    });
    document.addEventListener("click", (e) => {
      if (jump.open && !jump.contains(e.target)) jump.open = false;
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && jump.open) {
        jump.open = false;
        jump.querySelector("summary").focus();
      }
    });
  }
  var props = document.querySelector(".props");
  if (props) {
    const pfs = [...props.querySelectorAll(".pf")];
    const items = [...props.querySelectorAll(".pp")];
    const more = document.getElementById("pmore");
    const empty = props.querySelector(".pf-empty");
    const setShort = (short3) => {
      props.classList.toggle("is-short", short3);
      if (more) {
        more.setAttribute("aria-expanded", String(!short3));
        more.textContent = short3 ? more.dataset.all : "Show the headline proposals";
      }
    };
    pfs.forEach((b) => b.addEventListener("click", () => {
      const f = b.dataset.f;
      props.dataset.f = f;
      pfs.forEach((x) => {
        const on = x === b;
        x.classList.toggle("on", on);
        x.setAttribute("aria-pressed", String(on));
      });
      items.forEach((li) => {
        li.hidden = f !== "0" && !(li.dataset.m || "").split(" ").includes(f);
      });
      if (empty) empty.hidden = items.some((li) => !li.hidden);
      props.querySelectorAll(".pcol").forEach((c) => {
        c.hidden = f !== "0" && ![...c.querySelectorAll(".pp")].some((li) => !li.hidden);
      });
      if (more) more.hidden = f !== "0";
    }));
    if (more) more.addEventListener("click", () => {
      const short3 = !props.classList.contains("is-short");
      setShort(short3);
      if (short3) props.scrollIntoView({ block: "nearest" });
    });
  }
  var people = document.getElementById("rc-people");
  if (people && window.matchMedia("(min-width: 900px)").matches) people.open = true;
})();
