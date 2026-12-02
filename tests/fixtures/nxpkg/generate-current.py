"""Generate encrypted contract fixtures with the installed Mirza2Nexa converter."""

import argparse
import json
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

from mirza2nexa import __version__
from mirza2nexa.nxpkg.manifest import PACKAGE_SCHEMA_VERSION
from mirza2nexa.nxpkg.reader import PackageReader
from mirza2nexa.panel_targets import parse_targets
from mirza2nexa.pipeline import ConvertOptions, convert_archive
from mirza2nexa.synth import SynthSpec, write_zip

CONTRACT = PACKAGE_SCHEMA_VERSION
SEED = 7
USERS = 30
# Public synthetic values. They protect only the test fixture.
ZIP_PASSWORD = "synthetic-mirza-source-fixture"
PASSPHRASE = "synthetic-test-passphrase-ŞÉ"


def generate(output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="nxpkg-current-fixture-") as temp:
        work = Path(temp)
        os.environ["MIRZA2NEXA_HOME"] = str(work / "app-home")
        backup = work / "synthetic.zip"
        source = write_zip(backup, SynthSpec(users=USERS, seed=SEED, anomalies=False), password=ZIP_PASSWORD)
        targets = parse_targets([
            {"code_panel": code, "provider_type": "rickpanel"} for code in ("syn-a", "syn-b")
        ])

        for kind, passphrase in (("keyfile", None), ("passphrase", PASSPHRASE)):
            workspace = work / kind
            workspace.mkdir()
            result = convert_archive(backup, workspace, ConvertOptions(
                password=ZIP_PASSWORD,
                money_unit="toman",
                panel_targets=targets,
                package_passphrase=passphrase,
                kdf_n=2**10,
                created_at="2026-10-10T00:00:00Z",
            ))
            secret = {"passphrase": passphrase} if passphrase else {"key": result.key_text}
            reader = PackageReader(result.package_path, workdir=work / f"read-{kind}", **secret)
            try:
                manifest = reader.verify().manifest
                assert manifest["package_schema_version"] == CONTRACT, manifest["package_schema_version"]
                assert manifest["readiness"] == "ready", manifest["blockers"]
            finally:
                reader.cleanup()
            shutil.copyfile(result.package_path, output / f"synthetic-{kind}.nxpkg")
            if result.key_text is not None:
                (output / "synthetic-keyfile.nxkey").write_text(result.key_text + "\n", encoding="ascii")

        (output / "expected.json").write_text(json.dumps({
            "synthetic": True,
            "contract": CONTRACT,
            "converter": __version__,
            "seed": SEED,
            "passphrase": PASSPHRASE,
            "source": source,
        }, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    generate(parser.parse_args().output)
