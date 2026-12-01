"""Exercise the actual hk step and scanner in disposable Git repositories."""

from pathlib import Path
import os
import random
import shutil
import string
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
ZERO = "0" * 40


def main():
    with tempfile.TemporaryDirectory(prefix="push-secrets-") as tmp:
        repo = Path(tmp) / "local"
        remote = Path(tmp) / "remote.git"
        repo.mkdir()
        env = dict(os.environ, HK="0", GIT_CONFIG_NOSYSTEM="1")

        def run(*args, input=None, check=True, hook=False):
            child_env = env.copy()
            if hook:
                child_env.pop("HK", None)
            result = subprocess.run(
                args, cwd=repo, env=child_env, input=input,
                text=True, capture_output=True, check=False,
            )
            if check:
                assert result.returncode == 0, result.stderr
            return result

        def git(*args):
            return run("git", *args).stdout.strip()

        def commit(message):
            git("add", ".")
            git("-c", "commit.gpgsign=false", "commit", "-qm", message)
            return git("rev-parse", "HEAD")

        def push_input(local, old, name="main"):
            return f"refs/heads/{name} {local} refs/heads/{name} {old}\n"

        def scan(updates, expected=0):
            result = run("hk", "run", "pre-push", "origin", str(remote),
                         "--step", "betterleaks-history", input=updates,
                         check=False, hook=True)
            # Never print scanner output: even synthetic findings stay redacted.
            assert (result.returncode == 0) == (expected == 0), (
                f"expected status {expected}, got {result.returncode}: {result.stderr}"
            )

        git("init", "-q", "-b", "main")
        git("config", "user.email", "fixture@example.invalid")
        git("config", "user.name", "Fixture")
        git("config", "core.hooksPath", "/dev/null")
        run("git", "init", "-q", "--bare", str(remote))
        git("remote", "add", "origin", str(remote))
        shutil.copy(ROOT / "hk.pkl", repo / "hk.pkl")
        scripts = repo / "mise/scripts"
        scripts.mkdir(parents=True)
        shutil.copy(ROOT / "mise/scripts/check-push-secrets", scripts)
        # A deliberately fake, generated PAT: never sent to any service.
        rng = random.Random(5750)
        token = "ghp_" + "".join(rng.choices(string.ascii_letters + string.digits, k=36))
        secret = repo / "credential.txt"
        secret.write_text(f"github_token = {token}\n")
        commit("historical synthetic finding")
        secret.unlink()
        base = commit("remove historical finding")
        git("push", "-q", "origin", "main")
        (repo / "clean.txt").write_text("clean outgoing change\n")
        clean = commit("clean outgoing commit")
        scan(push_input(clean, base))  # Regression: old history must not block.
        secret.write_text(f"github_token = {token}\n")
        dirty = commit("synthetic outgoing finding")
        secret.unlink()
        removed = commit("remove outgoing finding")
        scan(push_input(removed, clean), expected=1)  # Not just a tip diff.
        scan(push_input(clean, base) + push_input(dirty, base, "other"), expected=1)
        # A new ref excludes only history advertised by the target remote.
        scan(push_input(clean, ZERO, "new"))
        scan(push_input(dirty, ZERO, "new"), expected=1)
        scan(push_input(ZERO, base))
        print("check-push-secrets: historical findings excluded; outgoing findings blocked")


if __name__ == "__main__":
    main()
