#!/usr/bin/env python3
"""Phase 0 React/OSDK migration gate for the 13 standard apps.

Fails when a tracked standard app does not use the owner-selected OSDK React
version set, has no .tsx screen, has no registered Storybook story, or is not
wired to packages/awai-system-bars.

The tracked app repositories live beside awai-os under network-awai/. Use
--apps-root to point at a fixture or checkout containing app-<name> directories.
"""
import argparse
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
STANDARD_APPS = [
    "shashin",
    "renrakusaki",
    "burauza",
    "memo",
    "ongaku",
    "yotei",
    "chosei",
    "bunsho",
    "otegami",
    "hozon",
    "yoro",
    "fairu",
    "kensaku",
]
OSDK_REACT = "2.101.0"
OSDK_REACT_COMPONENTS = "0.75.0"
REACT_MAJOR = "19"
APP_DIRECTORY_NAMES = {"bunsho": "app-itonami-bunsho"}


def read_package(path: pathlib.Path) -> dict:
    try:
        value = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def version_satisfies_major(version: object, major: str) -> bool:
    if not isinstance(version, str):
        return False
    match = re.match(r"^\s*(?:\^|~)?(\d+)(?:\.\d+){0,2}(?:[-+].*)?$", version)
    return bool(match and match.group(1) == major)


def app_package(app_dir: pathlib.Path) -> pathlib.Path | None:
    candidates = [app_dir / "package.json", app_dir / "osdk" / "package.json"]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def check_app_path(name: str, app: pathlib.Path) -> list[str]:
    failures: list[str] = []
    if not app.is_dir():
        return [f"{name}: app-{name} directory is missing"]

    package_path = app_package(app)
    if package_path is None:
        failures.append(f"{name}: package.json is missing")
        deps: dict = {}
    else:
        package = read_package(package_path)
        deps = {}
        deps.update(package.get("dependencies") or {})
        deps.update(package.get("devDependencies") or {})
        if deps.get("@osdk/react") != OSDK_REACT:
            failures.append(
                f"{name}: @osdk/react must be {OSDK_REACT}, found {deps.get('@osdk/react', 'missing')}"
            )
        if deps.get("@osdk/react-components") != OSDK_REACT_COMPONENTS:
            failures.append(
                f"{name}: @osdk/react-components must be {OSDK_REACT_COMPONENTS}, "
                f"found {deps.get('@osdk/react-components', 'missing')}"
            )
        if not version_satisfies_major(deps.get("react"), REACT_MAJOR):
            failures.append(f"{name}: react must be React {REACT_MAJOR}, found {deps.get('react', 'missing')}")

    tsx_screens = [
        path
        for path in app.rglob("*.tsx")
        if "node_modules" not in path.parts and ".git" not in path.parts and path.name != "index.d.ts"
    ]
    if not tsx_screens:
        failures.append(f"{name}: no .tsx screen found")

    stories = [
        path
        for path in app.rglob("*.stories.tsx")
        if "node_modules" not in path.parts and ".git" not in path.parts
    ]
    if not stories:
        failures.append(f"{name}: no registered .stories.tsx file found")
    else:
        # A CSF story is registered when it exports a default meta object and
        # the repository's single Storybook glob includes the app source tree.
        registered = any(re.search(r"\bexport\s+default\b", path.read_text(errors="replace")) for path in stories)
        if not registered:
            failures.append(f"{name}: stories exist but none export default Storybook meta")

    system_bars_wired = False
    for path in app.rglob("*"):
        if not path.is_file() or "node_modules" in path.parts or ".git" in path.parts:
            continue
        if path.suffix not in (".kts", ".gradle", ".kt", ".java", ".xml", ".json", ".toml"):
            continue
        text = path.read_text(errors="replace")
        if "packages/awai-system-bars" in text or "awai-system-bars/android" in text:
            system_bars_wired = True
            break
    if not system_bars_wired:
        failures.append(f"{name}: not wired to packages/awai-system-bars")

    return failures


def check_app(name: str, apps_root: pathlib.Path) -> list[str]:
    return check_app_path(name, apps_root / APP_DIRECTORY_NAMES.get(name, f"app-{name}"))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--apps-root",
        type=pathlib.Path,
        default=ROOT.parent,
        help="Directory containing app-<name> repositories (default: the sibling of awai-os)",
    )
    parser.add_argument(
        "--only",
        choices=STANDARD_APPS,
        action="append",
        help="Check only the named app (repeatable)",
    )
    parser.add_argument("--list", action="store_true", help="List the 13 tracked standard apps and exit")
    parser.add_argument(
        "--template",
        type=pathlib.Path,
        help="Check this directory as the positive-control template instead of the tracked app list",
    )
    args = parser.parse_args()
    if args.list:
        print("\n".join(STANDARD_APPS))
        return 0

    if args.template:
        app = args.template.resolve()
        if not app.is_dir():
            print(f"standard13 React gate FAILED:\n  template directory is missing: {app}")
            return 1
        failures = check_app_path("template", app)
        if failures:
            print("standard13 React gate FAILED:")
            for failure in failures:
                print(f"  {failure}")
            return 1
        print(f"standard13 React gate OK (template; @osdk/react {OSDK_REACT}, @osdk/react-components {OSDK_REACT_COMPONENTS}, React {REACT_MAJOR})")
        return 0

    apps = args.only or STANDARD_APPS
    failures: list[str] = []
    for name in apps:
        failures.extend(check_app(name, args.apps_root.resolve()))
    if failures:
        print("standard13 React gate FAILED:")
        for failure in failures:
            print(f"  {failure}")
        return 1
    print(f"standard13 React gate OK ({len(apps)} standard apps; @osdk/react {OSDK_REACT}, @osdk/react-components {OSDK_REACT_COMPONENTS}, React {REACT_MAJOR})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
