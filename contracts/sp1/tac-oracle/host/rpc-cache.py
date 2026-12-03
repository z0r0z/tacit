#!/usr/bin/env python3
"""A caching JSON-RPC front for tac-oracle-host on this box (127.0.0.1 only).

A proof's input is 8 hours of block headers and 98 storage proofs, of which only the newest 10 minutes are new each time.
Headers and proofs of a settled block never change, so they are kept here and only the new ones are fetched: headers from
our own node first, proofs from public nodes (our node serves eth_getProof only a few blocks back). The host checks every
header against its hash, and the proof program checks every storage proof against its header.
"""
import json, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

OURS = "https://node.tacit.finance/eth"
HEADERS = [OURS, "https://ethereum-rpc.publicnode.com", "https://rpc.mevblocker.io", "https://1.rpc.thirdweb.com"]
PROOFS = ["https://rpc.mevblocker.io", "https://1.rpc.thirdweb.com", OURS]
OTHER = ["https://ethereum-rpc.publicnode.com", OURS, "https://rpc.mevblocker.io"]
MAX_BATCH = {OURS: 20}
SETTLED = 8        # blocks behind the head before an answer is kept
KEEP = 6000        # blocks of history held

cache, lock = {}, threading.Lock()
head = {"n": 0, "at": 0}


def post(url, body, timeout):
    req = urllib.request.Request(url, json.dumps(body).encode(), {"content-type": "application/json", "user-agent": "tac-oracle-prover"})
    return json.loads(urllib.request.urlopen(req, timeout=timeout).read())


def head_now():
    if time.time() - head["at"] > 12:
        for u in OTHER:
            try:
                n = int(post(u, {"jsonrpc": "2.0", "id": 1, "method": "eth_blockNumber", "params": []}, 6)["result"], 16)
                head.update(n=n, at=time.time())
                break
            except Exception:
                pass
    return head["n"]


def block_of(method, params):
    """The block a cacheable call is about, or None."""
    try:
        if method == "eth_getBlockByNumber" and params[1] is False and params[0].startswith("0x"):
            return int(params[0], 16)
        if method == "eth_getProof" and params[2].startswith("0x"):
            return int(params[2], 16)
    except Exception:
        return None
    return None


def forward(reqs):
    """Answers for `reqs` (a list of requests), by position; each upstream is asked only for what is still missing."""
    out = [None] * len(reqs)
    nodes = PROOFS if reqs[0]["method"] == "eth_getProof" else HEADERS if reqs[0]["method"] == "eth_getBlockByNumber" else OTHER
    for url in nodes:
        todo = [i for i, a in enumerate(out) if a is None or a.get("result") is None]
        if not todo:
            break
        size = MAX_BATCH.get(url, 50)
        for k in range(0, len(todo), size):
            part = todo[k:k + size]
            body = [dict(reqs[i], id=i, jsonrpc="2.0") for i in part]
            try:
                got = post(url, body if len(body) > 1 else body[0], 10)
            except Exception:
                break  # this node is refusing or slow: the rest of what is missing goes to the next one
            for r in got if isinstance(got, list) else [got]:
                i = r.get("id")
                if isinstance(i, int) and 0 <= i < len(out) and (r.get("result") is not None or out[i] is None):
                    out[i] = r
    return out


def answer(reqs):
    res, miss = [None] * len(reqs), []
    for i, q in enumerate(reqs):
        key = json.dumps([q.get("method"), q.get("params")], sort_keys=True)
        with lock:
            hit = cache.get(key)
        if hit is not None:
            res[i] = {"jsonrpc": "2.0", "id": q.get("id"), "result": hit[1]}
        else:
            miss.append((i, q, key))
    if miss:
        got = forward([q for _, q, _ in miss])
        top = head_now()
        for (i, q, key), r in zip(miss, got):
            if r is None:
                r = {"error": {"code": -32000, "message": "no node answered"}}
            res[i] = dict(r, jsonrpc="2.0", id=q.get("id"))
            b = block_of(q.get("method"), q.get("params"))
            if b is not None and r.get("result") is not None and b <= top - SETTLED:
                with lock:
                    cache[key] = (b, r["result"])
        with lock:
            for k in [k for k, (b, _) in cache.items() if b < top - KEEP]:
                del cache[k]
    return res


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))))
            out = answer(body) if isinstance(body, list) else answer([body])[0]
            data, code = json.dumps(out).encode(), 200
        except Exception as e:
            data, code = json.dumps({"error": str(e)[:200]}).encode(), 502
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        data = json.dumps({"cached": len(cache), "head": head["n"]}).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8545), H).serve_forever()
