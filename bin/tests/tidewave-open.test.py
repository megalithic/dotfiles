"""Offline checks for bin/tidewave-open: python3 -B bin/tests/tidewave-open.test.py.

A fake CDP endpoint stands in for Helium, so nothing here touches a real browser.
"""

from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
import urllib.parse

SCRIPT = Path(__file__).resolve().parents[1] / "tidewave-open"
loader = importlib.machinery.SourceFileLoader("tidewave_open", str(SCRIPT))
spec = importlib.util.spec_from_loader("tidewave_open", loader)
tw = importlib.util.module_from_spec(spec)
loader.exec_module(tw)


def page(id, url, type="page"):
    return {"id": id, "type": type, "url": url}


class Cdp:
    """Helium's /json endpoints: list, activate, new; records every request."""

    def __init__(self, tabs):
        self.tabs = list(tabs)
        self.requests = []
        cdp = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def reply(self, body):
                data = (body if isinstance(body, str) else json.dumps(body)).encode()
                self.send_response(200)
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                cdp.requests.append(("GET", self.path))
                if self.path == "/json/list":
                    return self.reply(cdp.tabs)
                if self.path.startswith("/json/activate/"):
                    return self.reply("Target activated")
                self.send_response(404)
                self.end_headers()

            def do_PUT(self):
                cdp.requests.append(("PUT", self.path))
                url = urllib.parse.unquote(self.path.split("?", 1)[1])
                tab = page(f"new{len(cdp.tabs)}", url)
                cdp.tabs.append(tab)
                self.reply(tab)

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    @property
    def port(self):
        return self.server.server_address[1]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Target(unittest.TestCase):
    def test_port_defaults_to_connect(self):
        self.assertEqual(tw.target("25840"), (25840, "http://localhost:25840/tidewave/connect"))

    def test_port_with_path(self):
        self.assertEqual(tw.target("25840", "tidewave"), (25840, "http://localhost:25840/tidewave"))

    def test_url_on_127_opens_on_localhost(self):
        # allowed_origins rejects 127.0.0.1 on /ws, so a new tab always uses localhost.
        self.assertEqual(
            tw.target("http://127.0.0.1:2584/tidewave/connect?x=1"),
            (2584, "http://localhost:2584/tidewave/connect?x=1"),
        )

    def test_subdomain_kept(self):
        self.assertEqual(
            tw.target("http://admin.localhost:4000/tidewave"), (4000, "http://admin.localhost:4000/tidewave")
        )

    def test_refuses_non_tidewave_and_remote(self):
        for url in (
            "http://localhost:4749/?conversation=1",
            "http://localhost:4000/tidewavex",
            "https://localhost:4000/tidewave",
            "http://example.com:4000/tidewave",
            "http://localhost.example.com:4000/tidewave",
            "http://localhost/tidewave",
            "file:///tidewave",
            # Chromium would read these differently from urlsplit: a remote host, or a path outside /tidewave.
            "http://example.invalid\\.localhost:4000/tidewave",
            "http://localhost:4000/tidewave/../../outside",
            "http://localhost:4000/tidewave/%2e%2e/x",
            "http://user@localhost:4000/tidewave",
            "http://localhost:4000/tidewave connect",
            "http://localhost:99999/tidewave",
        ):
            self.assertIsNone(tw.target(url), url)


class Pick(unittest.TestCase):
    tabs = [
        page("a", "http://localhost:25840/tidewave/connect"),
        page("b", "http://localhost:20610/tidewave/connect"),
        page("c", "http://localhost:2584/tidewave/connect"),
        page("d", "http://localhost:25840/patients"),
        page("w", "http://localhost:25840/tidewave/connect", type="worker"),
    ]

    def pick(self, tabs, url):
        port, url = tw.target(url)
        tab = tw.pick(tabs, port, url)
        return tab and tab["id"]

    def test_existing_tab(self):
        self.assertEqual(self.pick(self.tabs, "http://localhost:25840/tidewave/connect"), "a")

    def test_no_tab(self):
        self.assertIsNone(self.pick(self.tabs, "http://localhost:31877/tidewave/connect"))

    def test_two_ports(self):
        self.assertEqual(self.pick(self.tabs, "http://localhost:20610/tidewave/connect"), "b")

    def test_similar_port_number(self):
        self.assertEqual(self.pick(self.tabs, "http://localhost:2584/tidewave/connect"), "c")
        self.assertIsNone(self.pick(self.tabs[1:], "http://localhost:25840/tidewave/connect"))
        self.assertIsNone(self.pick([page("x", "http://localhost:258400/tidewave/connect")], "http://localhost:25840/tidewave/connect"))

    def test_trailing_slash_and_subdomain(self):
        tabs = [page("e", "http://localhost:4100/tidewave/connect/")]
        self.assertEqual(self.pick(tabs, "http://127.0.0.1:4100/tidewave/connect"), "e")
        tabs = [page("s", "http://admin.localhost:4100/tidewave/connect")]
        self.assertEqual(self.pick(tabs, "http://localhost:4100/tidewave/connect"), "s")

    def test_never_reuses_a_127_tab(self):
        # allowed_origins rejects 127.0.0.1 on /ws: such a Connect tab is no client.
        tabs = [page("e", "http://127.0.0.1:4100/tidewave/connect"), page("v", "http://[::1]:4100/tidewave/connect")]
        self.assertIsNone(self.pick(tabs, "http://localhost:4100/tidewave/connect"))

    def test_app_pages_and_other_tidewave_pages_are_not_reused_for_connect(self):
        tabs = [page("d", "http://localhost:25840/patients"), page("i", "http://localhost:25840/tidewave")]
        self.assertIsNone(self.pick(tabs, "http://localhost:25840/tidewave/connect"))

    def test_path_prefers_exact_then_connect(self):
        tabs = [page("i", "http://localhost:4100/tidewave"), page("k", "http://localhost:4100/tidewave/connect")]
        self.assertEqual(self.pick(tabs, "http://localhost:4100/tidewave"), "i")
        self.assertEqual(self.pick(tabs, "http://localhost:4100/tidewave/mcp"), "k")
        self.assertEqual(self.pick(tabs[:1], "http://localhost:4100/tidewave/mcp"), "i")

    def test_ignores_garbage(self):
        tabs = [{"id": "z"}, page("y", "not a url"), page("q", "http://localhost:99999/tidewave/connect")]
        self.assertIsNone(self.pick(tabs, "http://localhost:4100/tidewave/connect"))


class Lock(unittest.TestCase):
    def test_lock_is_private_and_never_follows_a_symlink(self):
        home = tempfile.mkdtemp()
        victim = Path(home) / "victim"
        victim.write_text("keep")
        state = Path(home) / ".local" / "state" / "tidewave-open"
        state.mkdir(parents=True)
        (state / "lock").symlink_to(victim)
        old = os.environ["HOME"]
        os.environ["HOME"] = home
        try:
            with self.assertRaises(OSError):
                tw.lock()
        finally:
            os.environ["HOME"] = old
        self.assertEqual(victim.read_text(), "keep")


class Cli(unittest.TestCase):
    def run_cli(self, cdp_port, *args):
        bindir = tempfile.mkdtemp()
        log = Path(bindir) / "open.log"
        # A stub `open` records what would raise or launch Helium.
        stub = Path(bindir) / "open"
        stub.write_text(f'#!/bin/sh\necho "$@" >> {log}\n')
        stub.chmod(0o755)
        env = {**os.environ, "PIDEWAVE_CDP_PORT": str(cdp_port), "PATH": f"{bindir}:{os.environ['PATH']}"}
        result = subprocess.run([str(SCRIPT), *args], capture_output=True, text=True, env=env, timeout=20)
        return result, log.read_text() if log.exists() else ""

    def setUp(self):
        self.cdp = Cdp([page("a", "http://localhost:25840/tidewave/connect"), page("c", "http://localhost:2584/x")])

    def tearDown(self):
        self.cdp.close()

    def test_focuses_existing_tab_without_opening(self):
        result, opened = self.run_cli(self.cdp.port, "25840")
        self.assertEqual(result.returncode, 0, result.stderr)
        out = json.loads(result.stdout)
        self.assertEqual((out["action"], out["targetId"]), ("focused", "a"))
        self.assertIn(("GET", "/json/activate/a"), self.cdp.requests)
        self.assertFalse(any(method == "PUT" for method, _ in self.cdp.requests))
        self.assertEqual(opened.strip(), "-b net.imput.helium")

    def test_opens_once_then_reuses(self):
        first, _ = self.run_cli(self.cdp.port, "http://127.0.0.1:2584/tidewave/connect")
        second, _ = self.run_cli(self.cdp.port, "2584")
        self.assertEqual(json.loads(first.stdout)["action"], "opened")
        self.assertEqual(json.loads(first.stdout)["url"], "http://localhost:2584/tidewave/connect")
        self.assertEqual(json.loads(second.stdout)["action"], "focused")
        self.assertEqual(sum(method == "PUT" for method, _ in self.cdp.requests), 1)

    def test_query_survives_new_tab(self):
        result, _ = self.run_cli(self.cdp.port, "http://localhost:4100/tidewave?a=1&b=2#f")
        self.assertEqual(json.loads(result.stdout)["action"], "opened")
        self.assertEqual(self.cdp.tabs[-1]["url"], "http://localhost:4100/tidewave?a=1&b=2#f")

    def test_concurrent_clicks_open_one_tab(self):
        threads = [threading.Thread(target=self.run_cli, args=(self.cdp.port, "31877")) for _ in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sum(method == "PUT" for method, _ in self.cdp.requests), 1)

    def test_without_cdp_launches_with_open(self):
        port = self.cdp.port
        self.cdp.close()
        result, opened = self.run_cli(port, "4100")
        self.cdp = Cdp([])
        self.assertEqual(json.loads(result.stdout)["action"], "launched")
        self.assertEqual(opened.strip(), "-a Helium http://localhost:4100/tidewave/connect")

    def test_refuses_other_urls(self):
        result, opened = self.run_cli(self.cdp.port, "http://localhost:4749/")
        self.assertEqual(result.returncode, 2)
        self.assertEqual((self.cdp.requests, opened), ([], ""))


if __name__ == "__main__":
    unittest.main()
