#!/usr/bin/env python3
"""Positive and negative controls for check-standard13-react.py."""
import json
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
GATE = ROOT / "scripts/check-standard13-react.py"


def write_app(apps_root: pathlib.Path, name: str, directory_name: str | None = None) -> pathlib.Path:
    app = apps_root / (directory_name or f"app-{name}")
    (app / "src").mkdir(parents=True)
    (app / "src" / "App.tsx").write_text("export function App() { return null; }\n")
    (app / "src" / "App.stories.tsx").write_text(
        'const meta = { title: "App" }; export default meta; export const Default = {};\n'
    )
    (app / ".storybook").mkdir()
    (app / ".storybook" / "main.ts").write_text('export default { stories: ["../src/**/*.stories.tsx"] };\n')
    (app / "package.json").write_text(json.dumps({
        "dependencies": {
            "@osdk/react": "2.101.0",
            "@osdk/react-components": "0.75.0",
            "react": "^19.0.0",
        }
    }))
    (app / "android").mkdir()
    (app / "android" / "build.gradle.kts").write_text(
        'sourceSets.getByName("main").java.srcDir("../../packages/awai-system-bars/android")\n'
    )
    return app


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(GATE), *args], text=True, capture_output=True)


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="standard13-gate-") as tmp:
        root = pathlib.Path(tmp)
        write_app(root, "shashin")
        positive = run("--apps-root", str(root), "--only", "shashin")
        if positive.returncode != 0:
            print(positive.stdout)
            print(positive.stderr)
            return 1

        write_app(root, "bunsho", directory_name="app-itonami-bunsho")
        bunsho = run("--apps-root", str(root), "--only", "bunsho")
        if bunsho.returncode != 0:
            print(bunsho.stdout)
            print(bunsho.stderr)
            return 1

        negative_root = root / "negative"
        bad = write_app(negative_root, "shashin")
        package = json.loads((bad / "package.json").read_text())
        package["dependencies"]["@osdk/react"] = "2.96.0"
        (bad / "package.json").write_text(json.dumps(package))
        for path in list((bad / "src").glob("*.tsx")):
            path.unlink()
        for path in list((bad / ".storybook").glob("*")):
            path.unlink()
        (bad / "android" / "build.gradle.kts").unlink()
        negative = run("--apps-root", str(negative_root), "--only", "shashin")
        if negative.returncode == 0:
            print("negative control unexpectedly passed")
            return 1
        expected = [
            "@osdk/react must be 2.101.0",
            "no .tsx screen found",
            "no registered .stories.tsx file found",
            "not wired to packages/awai-system-bars",
        ]
        missing = [item for item in expected if item not in negative.stdout]
        if missing:
            print(negative.stdout)
            print(f"missing negative-control failures: {missing}")
            return 1
        print(positive.stdout.strip())
        print(bunsho.stdout.strip())
        print(negative.stdout.strip())
    return 0


if __name__ == "__main__":
    sys.exit(main())
