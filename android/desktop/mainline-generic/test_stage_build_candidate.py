# SPDX-License-Identifier: Apache-2.0
"""Protected v3 staging is opt-in. The default stages only what robotnix/awai-ab.nix provides."""
import importlib.util
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
AB = HERE / "ab"
DEFAULT_PROJECTS = {"device/mainline/generic", "vendor/mainline", "external/zstd"}


def load():
    spec = importlib.util.spec_from_file_location("stage_build_candidate", AB / "stage-build-candidate.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def staged(protected_boot):
    """Return (pinned projects, {staged path: content}, applied patches) without an Android checkout."""
    tool = load()
    projects, patches = set(), []
    with TemporaryDirectory() as directory:
        source = Path(directory).resolve() / "source"
        config = Path(directory).resolve() / "candidate.mk"
        config.write_text("")
        pins = {"device/mainline/generic": tool.GENERIC, "vendor/mainline": tool.VENDOR,
                "external/zstd": tool.ZSTD, "system/sepolicy": tool.SEPOLICY, "system/core": tool.SYSTEM_CORE}

        def git(repo, *args):
            project = str(repo.relative_to(source))
            projects.add(project)
            if args == ("rev-parse", "HEAD"):
                return pins[project].encode()
            return b"ro.surface_flinger.enable_frame_rate_override=false\n"

        def patched_sources(_, originals, patch):
            patches.append(str(patch.relative_to(AB)))
            for path, before in originals.items():
                yield path, before, b"patched"

        tool.git, tool.patched_sources = git, patched_sources
        files = {str(path.relative_to(source)): content for path, _, content
                 in tool.changes(source, config, "stage", False, protected_boot=protected_boot)}
    return projects, files, patches


class StageBuildCandidateTest(unittest.TestCase):
    def test_default_needs_only_the_projects_robotnix_stages(self):
        projects, files, patches = staged(False)
        self.assertEqual(projects, DEFAULT_PROJECTS)
        block = re.search(r"staged = \{(.*?)\};", (HERE / "robotnix/awai-ab.nix").read_text(), re.DOTALL)
        self.assertEqual(set(re.findall(r'"([a-z/]+)" = scriptPin', block[1])), projects)
        self.assertEqual(patches, ["generic-init-first-stage.patch", "zstd-vendor-visibility.patch"])
        self.assertTrue(all(any(path.startswith(f"{project}/") for project in projects) for path in files))

    def test_default_stages_no_protected_file(self):
        _, files, _ = staged(False)
        for path, content in files.items():
            for protected in (AB / "protected-v3").rglob("*"):
                if protected.is_file() and content == protected.read_bytes():
                    self.fail(f"{path} is the protected {protected.name}")
            self.assertNotIn(b"generic_x86_64_v3", content or b"")
            self.assertNotIn(b"awai_boot_state", content or b"")
        prefix = "device/mainline/generic/awai-ab/"
        for path in files:
            if path.startswith(prefix) and files[path] is not None:
                self.assertEqual(files[path], (AB / path.removeprefix(prefix)).read_bytes())

    def test_protected_boot_is_explicit(self):
        projects, files, patches = staged(True)
        self.assertEqual(projects, DEFAULT_PROJECTS | {"system/sepolicy", "system/core"})
        self.assertIn("protected-v3/generic-init-first-stage.patch", patches)
        self.assertIn(b"generic_x86_64_v3", files["vendor/mainline/services/generic_init/first_stage_awai_ab.h"])
        # main's additions apply to both candidates.
        self.assertIn("device/mainline/generic/awai-ab/sepolicy/service_contexts", files)
        for name in ("sepolicy/awai_hardware_detect.te", "sepolicy/property_contexts", "init_dev_config_override.rc"):
            self.assertIn(f"device/mainline/generic/awai-ab/{name}", files)


if __name__ == "__main__":
    unittest.main()
