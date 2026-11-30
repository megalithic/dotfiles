"""Exercise recurring up with stubbed machine-changing steps."""

import os
from pathlib import Path
import subprocess
import tempfile
import tomllib


ROOT = Path(__file__).resolve().parents[2]
PHASES = [
    "self-update --yes",
    "plugins update --yes",
    "bootstrap --only dotfiles --yes",
    "bootstrap --only packages,files --update --upgrade --yes",
    "bootstrap --only tools --upgrade --yes",
    "bootstrap --only macos-defaults,macos-launchd-agents --yes",
    "launchd-revive",
    "run update:nvim",
    "run update:fnox",
    "run update:ai",
    "run reload:hammerspoon",
]


def main():
    config = tomllib.loads((ROOT / "config/mise/config.toml").read_text())
    assert config["tasks"]["up"]["run"] == "${DOTFILES_DIR:-$HOME/.dotfiles}/mise/scripts/up"
    assert config["tasks"]["up"]["alias"] == "dot"
    with tempfile.TemporaryDirectory(dir=ROOT) as directory:
        root = Path(directory)
        bin_dir = root / "bin"
        bin_dir.mkdir()
        calls = root / "calls"
        stubs = {
            "mise": '''#!/bin/bash
printf '%s|%s|%s\\n' "$*" "$MISE_ENV" "$MISE_CONFIG_DIR" >> "$CALLS"
[ "$*" != "${FAIL_PHASE:-}" ]
''',
            "op": '#!/bin/bash\n[ "$*" = whoami ] && [ "${OP_FAIL:-0}" = 0 ]\n',
            "git": '#!/bin/bash\n[ "${DIRTY:-0}" = 0 ] || echo " M file"\n',
        }
        for name, content in stubs.items():
            path = bin_dir / name
            path.write_text(content)
            path.chmod(0o755)
        scripts = root / "mise/scripts"
        scripts.mkdir(parents=True)
        revive = scripts / "launchd-revive"
        revive.write_text('''#!/bin/bash
printf 'launchd-revive|%s|%s\\n' "$MISE_ENV" "$MISE_CONFIG_DIR" >> "$CALLS"
[ "${FAIL_PHASE:-}" != launchd-revive ]
''')
        revive.chmod(0o755)
        env = dict(os.environ, PATH=f"{bin_dir}:{os.environ['PATH']}",
                   DOTFILES_DIR=str(root), MISE_ENV="workbookpro", CALLS=str(calls))

        def run(**overrides):
            calls.write_text("")
            result = subprocess.run(
                ["bash", str(ROOT / "mise/scripts/up")], env=dict(env, **overrides),
                capture_output=True, text=True, check=False,
            )
            entries = [line.split("|") for line in calls.read_text().splitlines()]
            assert all(e[1:] == ["workbookpro", str(root / "config/mise")] for e in entries)
            return result, [e[0] for e in entries]

        result, commands = run()
        assert result.returncode == 0, result.stderr
        assert commands == PHASES, commands
        assert "WARNING:" not in result.stderr
        assert "STEP" in result.stdout and "RESULT" in result.stdout
        assert result.stdout.count("pass") == len(PHASES)

        # The regression: even a failed convergence must not block later steps.
        result, commands = run(FAIL_PHASE=PHASES[3], DIRTY="1")
        assert result.returncode == 1
        assert commands == PHASES, commands
        assert "WARNING:" in result.stderr
        assert "packages               FAIL" in result.stdout, result.stdout
        assert "system                 pass" in result.stdout
        assert "reload:hammerspoon     pass" in result.stdout

        result, commands = run(FAIL_PHASE="launchd-revive")
        assert result.returncode == 1
        assert commands == PHASES, commands
        assert f"{'launchd-revive':22} FAIL" in result.stdout
        assert "reload:hammerspoon     pass" in result.stdout

        result, commands = run(OP_FAIL="1", FAIL_PHASE="run update:nvim")
        assert result.returncode == 1
        assert commands == [p for p in PHASES if p != "run update:fnox"]
        assert "update:fnox skipped: op whoami failed" in result.stdout
        assert "update:fnox            skip" in result.stdout
        print("update-machine: all steps run after failure; summary and exit status verified")


if __name__ == "__main__":
    main()
