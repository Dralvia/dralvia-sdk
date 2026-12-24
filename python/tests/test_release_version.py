"""Both packages are released together from one tag, so their versions must agree."""
import json
import re
from pathlib import Path

import dralvia_sdk

ROOT = Path(__file__).resolve().parents[2]


def test_every_package_file_has_the_same_version():
    pyproject = (ROOT / "python" / "pyproject.toml").read_text(encoding="utf-8")
    lock = json.loads((ROOT / "js" / "package-lock.json").read_text(encoding="utf-8"))
    package = json.loads((ROOT / "js" / "package.json").read_text(encoding="utf-8"))
    versions = {
        "pyproject.toml": re.search(r'^version = "([^"]+)"', pyproject, re.M).group(1),
        "package.json": package["version"],
        "package-lock.json": lock["version"],
        "package-lock.json packages": lock["packages"][""]["version"],
    }
    assert versions == dict.fromkeys(versions, dralvia_sdk.__version__)


def test_the_changelog_describes_this_version():
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    assert f"## [{dralvia_sdk.__version__}] - " in changelog
