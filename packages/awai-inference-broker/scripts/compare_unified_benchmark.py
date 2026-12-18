#!/usr/bin/env python3
"""Unified formula and measurement-window benchmark aggregator & comparator
(AWAI-4309 Slice 14).

Eliminates formula and measurement-window asymmetry between Native Apple M4
Metal (`llama-server` / `llama-bench`) and live Android 37 ARM64 Awai VM
(`llama-bench` Vulkan/MoltenVK, Broker UID direct `0600` UDS -> real
`ollama v0.40.21`, and Murakumo normal UI `Generate` -> consent -> Binder ->
Broker `0600` UDS -> real `ollama v0.40.21`).

Unified Formulas (applied identically to every Native and VM run):
  - Formula 1 (`f1_n_over_eval`):         eval_count / (eval_ms / 1000)
                                          [Ollama API eval_count / eval_duration]
  - Formula 2 (`f2_n_minus_1_over_eval`): (eval_count - 1) / (eval_ms / 1000)
                                          [llama-server first-token-excluded decode rate]
  - Formula 3 (`f3_n_over_total`):        eval_count / (total_ms / 1000)
                                          [End-to-end throughput incl. prompt eval]
  - Formula 3 Wall (`f3_n_over_wall`):    eval_count / (wall_ms / 1000)
                                          [End-to-end incl. HTTP/UDS/Binder/Broker overhead]

Zero external dependencies (Python 3 stdlib only).
"""
from __future__ import annotations

import argparse
import json
import math
import pathlib
import statistics
import sys
from typing import Any


def compute_run_metrics(run: dict[str, Any]) -> dict[str, float]:
    """Computes unified Formula 1, Formula 2, Formula 3, and overhead metrics for a single run."""
    eval_count = int(run["eval_count"])
    eval_ms = float(run["eval_ms"])
    prompt_ms = float(run.get("prompt_eval_ms", 0.0))
    total_ms = float(run.get("total_ms", prompt_ms + eval_ms))
    wall_ms = float(run.get("wall_ms", total_ms))

    if eval_count <= 0:
        raise ValueError(f"eval_count must be positive, got {eval_count}")
    if eval_ms <= 0.0:
        raise ValueError(f"eval_ms must be positive, got {eval_ms}")
    if total_ms <= 0.0:
        raise ValueError(f"total_ms must be positive, got {total_ms}")
    if wall_ms <= 0.0:
        raise ValueError(f"wall_ms must be positive, got {wall_ms}")

    eval_s = eval_ms / 1000.0
    total_s = total_ms / 1000.0
    wall_s = wall_ms / 1000.0

    f1 = eval_count / eval_s
    f2 = (eval_count - 1) / eval_s if eval_count > 1 else 0.0
    f3 = eval_count / total_s
    f3_wall = eval_count / wall_s
    overhead_ms = wall_ms - total_ms

    return {
        "eval_count": float(eval_count),
        "prompt_eval_ms": prompt_ms,
        "eval_ms": eval_ms,
        "total_ms": total_ms,
        "wall_ms": wall_ms,
        "overhead_ms": overhead_ms,
        "f1_n_over_eval": f1,
        "f2_n_minus_1_over_eval": f2,
        "f3_n_over_total": f3,
        "f3_n_over_wall": f3_wall,
    }


def _stat_summary(values: list[float]) -> dict[str, float]:
    if not values:
        raise ValueError("Cannot summarize empty sample list")
    return {
        "count": float(len(values)),
        "mean": statistics.mean(values),
        "median": statistics.median(values),
        "min": min(values),
        "max": max(values),
        "stddev": statistics.stdev(values) if len(values) > 1 else 0.0,
    }


def summarize_runs(
    runs: list[dict[str, Any]],
    *,
    exclude_warmup: bool = True,
    min_warm_runs: int = 5,
) -> dict[str, Any]:
    """Summarizes warm runs with all unified formulas."""
    if exclude_warmup:
        warm_raw = [
            r for r in runs
            if not str(r.get("label", "")).strip().lower().startswith("warmup")
        ]
    else:
        warm_raw = list(runs)

    if len(warm_raw) < min_warm_runs:
        raise ValueError(
            f"Expected at least {min_warm_runs} warm runs after warmup exclusion, got {len(warm_raw)}"
        )

    computed = [compute_run_metrics(r) for r in warm_raw]
    eval_counts = sorted({int(m["eval_count"]) for m in computed})

    return {
        "warm_runs": len(computed),
        "eval_counts": eval_counts,
        "prompt_eval_ms": _stat_summary([m["prompt_eval_ms"] for m in computed]),
        "eval_ms": _stat_summary([m["eval_ms"] for m in computed]),
        "total_ms": _stat_summary([m["total_ms"] for m in computed]),
        "wall_ms": _stat_summary([m["wall_ms"] for m in computed]),
        "overhead_ms": _stat_summary([m["overhead_ms"] for m in computed]),
        "f1_n_over_eval": _stat_summary([m["f1_n_over_eval"] for m in computed]),
        "f2_n_minus_1_over_eval": _stat_summary([m["f2_n_minus_1_over_eval"] for m in computed]),
        "f3_n_over_total": _stat_summary([m["f3_n_over_total"] for m in computed]),
        "f3_n_over_wall": _stat_summary([m["f3_n_over_wall"] for m in computed]),
        "per_run": [
            {
                "label": str(raw.get("label", f"Run {idx + 1}")),
                **metrics,
            }
            for idx, (raw, metrics) in enumerate(zip(warm_raw, computed))
        ],
    }


def validate_config_symmetry(native_cfg: dict[str, Any], vm_cfg: dict[str, Any]) -> list[str]:
    """Validates that Native and VM benchmark configs share identical model and inference settings."""
    errors: list[str] = []
    required_keys = ("model", "flash_attn", "temperature", "ctx")
    for key in required_keys:
        if key not in native_cfg or key not in vm_cfg:
            errors.append(f"Missing symmetry key '{key}'")
            continue
        nv = native_cfg[key]
        vv = vm_cfg[key]
        if isinstance(nv, (int, float)) and isinstance(vv, (int, float)):
            if not math.isclose(float(nv), float(vv), rel_tol=1e-9, abs_tol=1e-9):
                errors.append(f"Config mismatch on '{key}': native={nv} vs vm={vv}")
        else:
            if str(nv).strip().lower() != str(vv).strip().lower():
                errors.append(f"Config mismatch on '{key}': native={nv!r} vs vm={vv!r}")
    return errors


def compare_window(
    window_id: str,
    native_window: dict[str, Any],
    vm_conditions: dict[str, dict[str, Any]],
    *,
    threshold_pct: float = 90.0,
    min_warm_runs: int = 5,
    strict_eval_count: bool = False,
) -> dict[str, Any]:
    """Compares one or more VM conditions against the Native Metal baseline on a unified window."""
    native_summary = summarize_runs(native_window["runs"], min_warm_runs=min_warm_runs)
    native_prompt = str(native_window.get("prompt", ""))
    comparisons: dict[str, Any] = {}

    for cond_id, cond_data in vm_conditions.items():
        vm_prompt = str(cond_data.get("prompt", native_prompt))
        if native_prompt and vm_prompt and native_prompt != vm_prompt:
            raise ValueError(
                f"Prompt mismatch on window '{window_id}' condition '{cond_id}'"
            )
        vm_summary = summarize_runs(cond_data["runs"], min_warm_runs=min_warm_runs)
        if strict_eval_count and vm_summary["eval_counts"] != native_summary["eval_counts"]:
            raise ValueError(
                f"Strict eval_count mismatch on window '{window_id}' condition '{cond_id}': "
                f"native={native_summary['eval_counts']} vs vm={vm_summary['eval_counts']}"
            )

        ratios: dict[str, dict[str, Any]] = {}
        for metric_key in (
            "f1_n_over_eval",
            "f2_n_minus_1_over_eval",
            "f3_n_over_total",
            "f3_n_over_wall",
        ):
            base_mean = native_summary[metric_key]["mean"]
            base_med = native_summary[metric_key]["median"]
            vm_mean = vm_summary[metric_key]["mean"]
            vm_med = vm_summary[metric_key]["median"]
            pct_mean = (vm_mean / base_mean * 100.0) if base_mean > 0 else 0.0
            pct_med = (vm_med / base_med * 100.0) if base_med > 0 else 0.0
            ratios[metric_key] = {
                "native_mean": base_mean,
                "vm_mean": vm_mean,
                "pct_of_native_mean": pct_mean,
                "native_median": base_med,
                "vm_median": vm_med,
                "pct_of_native_median": pct_med,
                "meets_threshold": pct_mean >= threshold_pct,
            }

        comparisons[cond_id] = {
            "label": cond_data.get("label", cond_id),
            "summary": vm_summary,
            "ratios": ratios,
            "gpu_peak_pct": cond_data.get("gpu_peak_pct"),
            "all_decode_formulas_meet_threshold": (
                ratios["f1_n_over_eval"]["meets_threshold"]
                and ratios["f2_n_minus_1_over_eval"]["meets_threshold"]
            ),
            "all_three_formulas_meet_threshold": (
                ratios["f1_n_over_eval"]["meets_threshold"]
                and ratios["f2_n_minus_1_over_eval"]["meets_threshold"]
                and ratios["f3_n_over_total"]["meets_threshold"]
            ),
        }

    return {
        "window_id": window_id,
        "prompt": native_prompt,
        "threshold_pct": threshold_pct,
        "native": native_summary,
        "conditions": comparisons,
    }


def compare_llama_bench(
    native_rows: list[dict[str, Any]],
    vm_rows: list[dict[str, Any]],
    *,
    threshold_pct: float = 90.0,
) -> list[dict[str, Any]]:
    """Compares Native Metal vs In-VM Vulkan llama-bench rows by unified test key (pp64/pp512/tg51/tg128)."""
    def index_rows(rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        for row in rows:
            n_prompt = int(row.get("n_prompt", 0))
            n_gen = int(row.get("n_gen", 0))
            if n_prompt > 0 and n_gen == 0:
                key = f"pp{n_prompt}"
            elif n_gen > 0 and n_prompt == 0:
                key = f"tg{n_gen}"
            else:
                key = f"pg{n_prompt}_{n_gen}"
            out[key] = row
        return out

    n_map = index_rows(native_rows)
    v_map = index_rows(vm_rows)
    ordered_keys = sorted(
        set(n_map.keys()) & set(v_map.keys()),
        key=lambda k: (0 if k.startswith("pp") else 1, int("".join(c for c in k if c.isdigit()) or "0")),
    )
    compared: list[dict[str, Any]] = []
    for key in ordered_keys:
        nr = n_map[key]
        vr = v_map[key]
        n_ts = float(nr["avg_ts"])
        v_ts = float(vr["avg_ts"])
        pct = (v_ts / n_ts * 100.0) if n_ts > 0 else 0.0
        compared.append({
            "test": key,
            "flash_attn": bool(nr.get("flash_attn", False)) and bool(vr.get("flash_attn", False)),
            "native_avg_ts": n_ts,
            "native_stddev_ts": float(nr.get("stddev_ts", 0.0)),
            "vm_avg_ts": v_ts,
            "vm_stddev_ts": float(vr.get("stddev_ts", 0.0)),
            "pct_of_native": pct,
            "meets_threshold": pct >= threshold_pct,
        })
    return compared


def render_markdown(report: dict[str, Any]) -> str:
    """Renders a unified comparison Markdown summary table."""
    lines: list[str] = []
    lines.append("# Unified Formula & Measurement Window Comparison")
    lines.append("")
    if report.get("llama_bench"):
        lines.append("## `llama-bench` Comparison (Native Metal vs In-VM Vulkan MoltenVK)")
        lines.append("")
        lines.append("| Test | Flash Attn | Native Metal (`tok/s`) | In-VM Vulkan (`tok/s`) | % of Native Metal | `>= 90%` |")
        lines.append("| --- | :---: | ---: | ---: | ---: | :---: |")
        for row in report["llama_bench"]:
            ok = "YES" if row["meets_threshold"] else "NO"
            lines.append(
                f"| `{row['test']}` | `{'on' if row['flash_attn'] else 'off'}` | "
                f"`{row['native_avg_ts']:.2f} ± {row['native_stddev_ts']:.2f}` | "
                f"`{row['vm_avg_ts']:.2f} ± {row['vm_stddev_ts']:.2f}` | "
                f"**`{row['pct_of_native']:.1f}%`** | {ok} |"
            )
        lines.append("")

    for win_id, win in report.get("windows", {}).items():
        nat = win["native"]
        lines.append(f"## Window `{win_id}` (Warm Runs: `{nat['warm_runs']}`, Threshold: `>= {win['threshold_pct']:.1f}%`)")
        lines.append("")
        lines.append(
            "| Condition | Eval Tok | Prompt (`ms`) | Eval (`ms`) | Total (`ms`) | Overhead (`ms`) | "
            "F1 `n/eval` (`tok/s` / `%`) | F2 `(n-1)/eval` (`tok/s` / `%`) | F3 `n/total` (`tok/s` / `%`) |"
        )
        lines.append("| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
        lines.append(
            f"| Native Apple M4 Metal (`llama-server`) | `{nat['eval_counts']}` | "
            f"`{nat['prompt_eval_ms']['mean']:.2f}` | `{nat['eval_ms']['mean']:.2f}` | "
            f"`{nat['total_ms']['mean']:.2f}` | `{nat['overhead_ms']['mean']:.2f}` | "
            f"`{nat['f1_n_over_eval']['mean']:.2f}` (`100.0%`) | "
            f"`{nat['f2_n_minus_1_over_eval']['mean']:.2f}` (`100.0%`) | "
            f"`{nat['f3_n_over_total']['mean']:.2f}` (`100.0%`) |"
        )
        for cond_id, c in win["conditions"].items():
            s = c["summary"]
            r = c["ratios"]
            lines.append(
                f"| {c['label']} | `{s['eval_counts']}` | "
                f"`{s['prompt_eval_ms']['mean']:.2f}` | `{s['eval_ms']['mean']:.2f}` | "
                f"`{s['total_ms']['mean']:.2f}` | `{s['overhead_ms']['mean']:.2f}` | "
                f"**`{s['f1_n_over_eval']['mean']:.2f}` (`{r['f1_n_over_eval']['pct_of_native_mean']:.1f}%`)** | "
                f"**`{s['f2_n_minus_1_over_eval']['mean']:.2f}` (`{r['f2_n_minus_1_over_eval']['pct_of_native_mean']:.1f}%`)** | "
                f"**`{s['f3_n_over_total']['mean']:.2f}` (`{r['f3_n_over_total']['pct_of_native_mean']:.1f}%`)** |"
            )
        lines.append("")
    return "\n".join(lines)


def build_unified_report(
    bundle: dict[str, Any],
    *,
    threshold_pct: float = 90.0,
    min_warm_runs: int = 5,
) -> dict[str, Any]:
    """Builds a full unified comparison report from a structured benchmark bundle JSON."""
    native_cfg = bundle.get("native_config", {})
    vm_cfg = bundle.get("vm_config", {})
    symmetry_errors = validate_config_symmetry(native_cfg, vm_cfg)
    if symmetry_errors:
        raise ValueError("Benchmark config symmetry check failed: " + "; ".join(symmetry_errors))

    bench_cmp = []
    if "llama_bench" in bundle:
        lb = bundle["llama_bench"]
        bench_cmp = compare_llama_bench(
            lb.get("native", []),
            lb.get("vm", []),
            threshold_pct=threshold_pct,
        )

    windows_out: dict[str, Any] = {}
    for win_id, win_data in bundle.get("windows", {}).items():
        windows_out[win_id] = compare_window(
            win_id,
            win_data["native"],
            win_data["conditions"],
            threshold_pct=threshold_pct,
            min_warm_runs=min_warm_runs,
            strict_eval_count=bool(win_data.get("strict_eval_count", False)),
        )

    return {
        "schema": "awai.invm.unified_benchmark.v1",
        "threshold_pct": threshold_pct,
        "native_config": native_cfg,
        "vm_config": vm_cfg,
        "llama_bench": bench_cmp,
        "windows": windows_out,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Unified formula & measurement-window comparator for Native Metal vs Awai VM Vulkan inference"
    )
    parser.add_argument("--input", type=pathlib.Path, required=True, help="Input benchmark bundle JSON")
    parser.add_argument("--out-json", type=pathlib.Path, default=None, help="Output aggregated JSON path")
    parser.add_argument("--out-md", type=pathlib.Path, default=None, help="Output Markdown table path")
    parser.add_argument("--threshold-pct", type=float, default=90.0, help="Parity threshold percentage (default: 90.0)")
    parser.add_argument("--min-warm-runs", type=int, default=5, help="Minimum warm runs per condition (default: 5)")
    parser.add_argument(
        "--fail-below-threshold",
        action="store_true",
        help="Exit non-zero if any decode formula (F1/F2) across any window/condition falls below threshold",
    )
    args = parser.parse_args(argv)

    bundle = json.loads(args.input.read_text(encoding="utf-8"))
    report = build_unified_report(
        bundle,
        threshold_pct=args.threshold_pct,
        min_warm_runs=args.min_warm_runs,
    )
    md = render_markdown(report)

    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if args.out_md:
        args.out_md.parent.mkdir(parents=True, exist_ok=True)
        args.out_md.write_text(md + "\n", encoding="utf-8")
    else:
        print(md)

    if args.fail_below_threshold:
        for win_id, win in report["windows"].items():
            for cond_id, c in win["conditions"].items():
                if not c["all_decode_formulas_meet_threshold"]:
                    print(
                        f"FAIL: window={win_id} condition={cond_id} fell below {args.threshold_pct:.1f}%",
                        file=sys.stderr,
                    )
                    return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
