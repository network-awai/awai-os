#!/usr/bin/env python3
"""Unit tests for packages/awai-inference-broker/scripts/compare_unified_benchmark.py."""
from __future__ import annotations

import json
import pathlib
import sys
import tempfile
import unittest

SCRIPTS_DIR = pathlib.Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import compare_unified_benchmark as cub  # noqa: E402


def _make_runs(eval_count: int, eval_ms: float, prompt_ms: float, overhead_ms: float = 2.0, n: int = 5):
    runs = [
        {
            "label": "Warmup",
            "eval_count": eval_count,
            "prompt_eval_ms": prompt_ms + 30.0,
            "eval_ms": eval_ms + 25.0,
            "total_ms": prompt_ms + eval_ms + 55.0,
            "wall_ms": prompt_ms + eval_ms + 55.0 + overhead_ms,
        }
    ]
    for i in range(1, n + 1):
        tot = prompt_ms + eval_ms
        runs.append({
            "label": f"Run {i}",
            "eval_count": eval_count,
            "prompt_eval_ms": prompt_ms,
            "eval_ms": eval_ms,
            "total_ms": tot,
            "wall_ms": tot + overhead_ms,
        })
    return runs


class CompareUnifiedBenchmarkTest(unittest.TestCase):
    def test_compute_run_metrics_all_three_formulas(self):
        m = cub.compute_run_metrics({
            "eval_count": 59,
            "prompt_eval_ms": 200.0,
            "eval_ms": 1750.0,
            "total_ms": 1950.0,
            "wall_ms": 1953.0,
        })
        self.assertAlmostEqual(m["f1_n_over_eval"], 59.0 / 1.75, places=6)
        self.assertAlmostEqual(m["f2_n_minus_1_over_eval"], 58.0 / 1.75, places=6)
        self.assertAlmostEqual(m["f3_n_over_total"], 59.0 / 1.95, places=6)
        self.assertAlmostEqual(m["f3_n_over_wall"], 59.0 / 1.953, places=6)
        self.assertAlmostEqual(m["overhead_ms"], 3.0, places=6)

    def test_compute_run_metrics_rejects_invalid_values(self):
        with self.assertRaises(ValueError):
            cub.compute_run_metrics({"eval_count": 0, "eval_ms": 100.0})
        with self.assertRaises(ValueError):
            cub.compute_run_metrics({"eval_count": 10, "eval_ms": 0.0})
        with self.assertRaises(ValueError):
            cub.compute_run_metrics({"eval_count": 10, "eval_ms": 100.0, "total_ms": -1.0})

    def test_summarize_runs_excludes_warmup_and_checks_min_runs(self):
        runs = _make_runs(128, 3500.0, 200.0, overhead_ms=1.5, n=5)
        summary = cub.summarize_runs(runs, exclude_warmup=True, min_warm_runs=5)
        self.assertEqual(summary["warm_runs"], 5)
        self.assertEqual(summary["eval_counts"], [128])
        self.assertAlmostEqual(summary["f1_n_over_eval"]["mean"], 128.0 / 3.5, places=6)
        self.assertAlmostEqual(summary["f2_n_minus_1_over_eval"]["mean"], 127.0 / 3.5, places=6)
        self.assertAlmostEqual(summary["overhead_ms"]["mean"], 1.5, places=6)

        with self.assertRaises(ValueError):
            cub.summarize_runs(runs[:4], exclude_warmup=True, min_warm_runs=5)

    def test_validate_config_symmetry_catches_mismatch(self):
        base = {"model": "gemma3-4b-it-q4_k_m.gguf", "flash_attn": "on", "temperature": 0.0, "ctx": 2048}
        self.assertEqual(cub.validate_config_symmetry(base, dict(base)), [])
        bad = dict(base)
        bad["ctx"] = 4096
        errs = cub.validate_config_symmetry(base, bad)
        self.assertEqual(len(errs), 1)
        self.assertIn("ctx", errs[0])

    def test_compare_window_and_threshold_boundary(self):
        native_win = {
            "prompt": "Explain Vulkan compute.",
            "runs": _make_runs(128, 3447.5, 205.5, overhead_ms=0.5, n=5),
        }
        vm_pass = {
            "label": "VM Pass",
            "prompt": "Explain Vulkan compute.",
            "runs": _make_runs(128, 3750.0, 220.0, overhead_ms=2.5, n=5),  # ~91.9% F1 & F2, ~92.0% F3
        }
        vm_fail = {
            "label": "VM Fail",
            "prompt": "Explain Vulkan compute.",
            "runs": _make_runs(128, 3900.0, 250.0, overhead_ms=2.5, n=5),  # ~88.4%
        }
        res = cub.compare_window(
            "fixed128",
            native_win,
            {"pass": vm_pass, "fail": vm_fail},
            threshold_pct=90.0,
            strict_eval_count=True,
        )
        self.assertTrue(res["conditions"]["pass"]["all_three_formulas_meet_threshold"])
        self.assertFalse(res["conditions"]["fail"]["all_decode_formulas_meet_threshold"])

        # Strict eval count mismatch raises ValueError
        vm_wrong_n = {
            "label": "Wrong N",
            "prompt": "Explain Vulkan compute.",
            "runs": _make_runs(59, 1750.0, 200.0, n=5),
        }
        with self.assertRaises(ValueError):
            cub.compare_window("fixed128", native_win, {"bad": vm_wrong_n}, strict_eval_count=True)

    def test_compare_llama_bench_and_cli_end_to_end(self):
        bundle = {
            "native_config": {"model": "gemma3-4b-it-q4_k_m.gguf", "flash_attn": "on", "temperature": 0.0, "ctx": 2048},
            "vm_config": {"model": "gemma3-4b-it-q4_k_m.gguf", "flash_attn": "on", "temperature": 0.0, "ctx": 2048},
            "llama_bench": {
                "native": [
                    {"n_prompt": 64, "n_gen": 0, "flash_attn": True, "avg_ts": 443.95, "stddev_ts": 0.62},
                    {"n_prompt": 0, "n_gen": 128, "flash_attn": True, "avg_ts": 37.31, "stddev_ts": 0.05},
                ],
                "vm": [
                    {"n_prompt": 64, "n_gen": 0, "flash_attn": True, "avg_ts": 340.0, "stddev_ts": 1.2},
                    {"n_prompt": 0, "n_gen": 128, "flash_attn": True, "avg_ts": 34.80, "stddev_ts": 0.15},
                ],
            },
            "windows": {
                "fixed128": {
                    "strict_eval_count": True,
                    "native": {
                        "prompt": "p",
                        "runs": _make_runs(128, 3447.5, 205.5, overhead_ms=0.4, n=5),
                    },
                    "conditions": {
                        "cond_c": {
                            "label": "Murakumo UI E2E",
                            "prompt": "p",
                            "runs": _make_runs(128, 3720.0, 225.0, overhead_ms=2.8, n=5),
                        }
                    },
                }
            },
        }
        with tempfile.TemporaryDirectory() as tmp:
            p = pathlib.Path(tmp)
            inp = p / "bundle.json"
            out_json = p / "out.json"
            out_md = p / "out.md"
            inp.write_text(json.dumps(bundle), encoding="utf-8")
            rc = cub.main([
                "--input", str(inp),
                "--out-json", str(out_json),
                "--out-md", str(out_md),
                "--fail-below-threshold",
            ])
            self.assertEqual(rc, 0)
            parsed = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertEqual(parsed["schema"], "awai.invm.unified_benchmark.v1")
            self.assertEqual(len(parsed["llama_bench"]), 2)
            self.assertTrue(parsed["llama_bench"][1]["meets_threshold"])
            md = out_md.read_text(encoding="utf-8")
            self.assertIn("Murakumo UI E2E", md)
            self.assertIn("F2 `(n-1)/eval`", md)


if __name__ == "__main__":
    unittest.main()
