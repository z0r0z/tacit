import importlib.util
import json
import os
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("seed", os.path.join(os.path.dirname(__file__), "seed-sources.py"))
seed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seed)

LOG = """2026/11/29 19:53:37 http: PUT /api/upload 200 545B 5m5.454s 15.232.165.111
2026/11/29 20:32:36 http: PUT /api/upload 200 530B 18m49.336s 181.177.103.2
2026/11/29 21:22:14 http: PUT /api/upload 200 545B 5m20.087s 15.232.165.111
2026/11/29 21:30:00 http: PUT /api/upload 400 40B 1s 15.232.165.111
2026/11/29 21:31:00 http: GET /f/phase2-159 200 1040779531B 1m35s 15.232.165.111
2026/11/29 21:32:00 http: PUT /api/upload 200 545B 5m 2001:db8:1:2::9
2026/11/29 21:33:00 http: PUT /api/upload 200 545B 5m 2001:db8:1:ffff::1
2026/11/29 21:34:00 chain: phase2-160 accepted from someone, contribution abc
"""


class Seed(unittest.TestCase):
    def test_counts_only_accepted_uploads_per_key(self):
        c = seed.count(LOG.splitlines())
        self.assertEqual(c["15.232.165.111"], 2)  # the refused upload and the download are not contributions
        self.assertEqual(c["181.177.103.2"], 1)
        self.assertEqual(c["2001:db8:1::/48"], 2)  # an IPv6 address is keyed by its /48, as the coordinator does
        self.assertEqual(len(c), 3)

    def test_writes_private_file_and_does_not_overwrite(self):
        with tempfile.TemporaryDirectory() as d:
            log = os.path.join(d, "log")
            open(log, "w").write(LOG)
            self.assertEqual(seed.main([log, d]), 0)
            dest = os.path.join(d, "sources.json")
            self.assertEqual(oct(os.stat(dest).st_mode & 0o777), "0o600")
            self.assertEqual(json.load(open(dest))["15.232.165.111"], 2)
            open(log, "w").write("")
            self.assertEqual(seed.main([log, d]), 1)  # refuses to overwrite
            self.assertEqual(json.load(open(dest))["15.232.165.111"], 2)
            self.assertEqual(seed.main([log, d, "--force"]), 0)
            self.assertEqual(json.load(open(dest)), {})


if __name__ == "__main__":
    unittest.main()
