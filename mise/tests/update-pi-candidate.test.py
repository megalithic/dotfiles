"""Pi candidates use only an existing linked worktree; no real tool upgrades."""

from pathlib import Path
import json
import os
import re
import subprocess
import sys
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / "mise/scripts/update-pi-candidate"
CONFIG = Path("config/mise/conf.d/ai/mise.toml")
PACKAGES = [f"@earendil-works/pi-{name}" for name in ("agent-core", "ai", "coding-agent", "tui")]


def committed_alignment():
    version = tomllib.loads((ROOT / CONFIG).read_text())["tools"]["npm:@earendil-works/pi-coding-agent"]
    dev = json.loads((ROOT / "package.json").read_text())["devDependencies"]
    # Bun's JSONC lock uses trailing commas, but no comments in this file.
    lock = json.loads(re.sub(r",(\s*[}\]])", r"\1", (ROOT / "bun.lock").read_text()))
    for package in PACKAGES:
        assert dev[package] == version
        assert lock["workspaces"][""]["devDependencies"][package] == version
        assert lock["packages"][package][0] == f"{package}@{version}"
    metadata = lock["packages"][PACKAGES[2]][2]["dependencies"]
    assert metadata["typebox"] == dev["typebox"]
    assert lock["packages"]["typebox"][0] == f'typebox@{dev["typebox"]}'
    print("PASS: committed runtime, development pins and locked runtime TypeBox metadata align")


class Fixture:
    def __init__(self, base):
        self.main = base / "main"
        self.work = base / "candidate"
        self.home = base / "home"
        self.bin = self.home / "bin"
        self.bin.mkdir(parents=True)
        self.env = dict(os.environ, HOME=str(self.home), DOTFILES_DIR=str(self.main),
                        PATH=f'{self.bin}:{os.environ["PATH"]}', CALLS=str(base / "calls"))
        self.env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null")
        self.main.mkdir()
        self.git("init", "-b", "main")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        (self.main / CONFIG).parent.mkdir(parents=True)
        (self.main / CONFIG).write_text('[tools]\n"npm:@earendil-works/pi-coding-agent" = "1.7.0"\n')
        dev = {p: "1.7.0" for p in PACKAGES}
        dev["typebox"] = "1.3.27"
        (self.main / "package.json").write_text(json.dumps({"devDependencies": dev}))
        (self.main / "bun.lock").write_text("original lock\n")
        self.git("add", ".")
        self.git("commit", "-m", "fixture")
        self.git("worktree", "add", "-b", "candidate", str(self.work))
        install = base / "install/node_modules/@earendil-works/pi-coding-agent"
        install.mkdir(parents=True)
        (install / "package.json").write_text(json.dumps({"version": "1.8.0", "dependencies": {"typebox": "1.4.0"}}))
        self.env["INSTALL"] = str(base / "install")
        for tool in ("mise", "bun"):
            stub = self.bin / tool
            stub.write_text(f'#!{sys.executable}\n' + '''import json, os, pathlib, sys
args = sys.argv[1:]
name = pathlib.Path(sys.argv[0]).name
with open(os.environ["CALLS"], "a") as f:
    f.write(json.dumps([name, *args]) + "\\n")
if name == "mise":
    if args[0] == "where":
        assert args == ["where", "npm:@earendil-works/pi-coding-agent@1.8.0"]
        print(os.environ["INSTALL"])
    elif args[0] == "use":
        assert args == ["use", "--path", str(pathlib.Path.cwd() / "config/mise/conf.d/ai/mise.toml"), "--pin", "npm:@earendil-works/pi-coding-agent@1.8.0", "--yes", "--raw"]
        p = pathlib.Path(args[2])
        p.write_text(p.read_text().replace('"1.7.0"', '"1.8.0"'))
    else:
        assert args == ["install", "npm:@earendil-works/pi-coding-agent@1.8.0", "--yes", "--raw"]
else:
    assert args == ["add", "--dev", "--exact", *[f"@earendil-works/pi-{p}@1.8.0" for p in ("agent-core", "ai", "coding-agent", "tui")], "typebox@1.4.0"]
    p = pathlib.Path("package.json")
    p.write_text(p.read_text().replace("1.7.0", "1.8.0").replace("1.3.27", "1.4.0"))
    pathlib.Path("bun.lock").write_text("candidate lock\\n")
    sys.exit(int(os.environ.get("BUN_STATUS", "0")))
''')
            stub.chmod(0o755)

    def git(self, *args, cwd=None):
        return subprocess.run(["git", *args], cwd=cwd or self.main, env=self.env,
                              check=True, capture_output=True, text=True).stdout

    def run(self, cwd, version="1.8.0"):
        return subprocess.run(["bash", str(HELPER), version], cwd=cwd, env=self.env,
                              capture_output=True, text=True)

    def snapshot(self, cwd):
        return {str(p): (cwd / p).read_bytes() for p in (CONFIG, Path("package.json"), Path("bun.lock"))}


def main():
    committed_alignment()
    with tempfile.TemporaryDirectory() as tmp:
        fixture = Fixture(Path(tmp))
        before = fixture.snapshot(fixture.main)
        result = fixture.run(fixture.main)
        assert result.returncode != 0 and "linked worktree" in result.stderr, result
        assert fixture.snapshot(fixture.main) == before
        assert not Path(fixture.env["CALLS"]).exists()
        print("PASS: main rejected before mutation or tool invocation")
        result = fixture.run(fixture.work)
        assert result.returncode == 0, result.stderr
        assert fixture.snapshot(fixture.main) == before
        after = fixture.snapshot(fixture.work)
        assert all(after[p] != before[p] for p in before)
        assert '"1.8.0"' in (fixture.work / CONFIG).read_text()
        dev = json.loads((fixture.work / "package.json").read_text())["devDependencies"]
        assert all(dev[p] == "1.8.0" for p in PACKAGES) and dev["typebox"] == "1.4.0"
        assert (fixture.work / "bun.lock").read_text() == "candidate lock\n"
        assert set(fixture.git("diff", "--name-only", cwd=fixture.work).splitlines()) == set(before)
        print("PASS: linked candidate changes only its runtime config, manifest and lock; main unchanged")


if __name__ == "__main__":
    main()
