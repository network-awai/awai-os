# The PC's analysis within the memory limits (AWAI-4902)

Run on gad on 2026-12-31: Soong's analysis alone, on the source of PC build 1796452002, with an empty output directory of its own. The
layers, inputs and output of that build were only read. Raw values: [`analysis-1796452002.json`](analysis-1796452002.json).

| | Without a limit | This run |
| --- | ---: | ---: |
| Peak of the processes | 40 to 45 GiB, reported on 2026-12-30 | 30.5 GiB |
| Limit of the unit | – | 40 GiB, 4 GiB of swap |
| Swap used, processes ended by the kernel | – | 0, 0 |
| Time for the analysis | – | 249 s |

- **No source file changed.** The source equalled `source-record-7735hs.json` before and after the run: 0 differences. Soong starts its analysis
  with an empty environment, so it never saw the limit for its heap. `source-build-overlay` now binds an edited copy of `soong.go` over
  the original, in the private view of the build only.
- **The other services are as protected as before.** The limits of AWAI-4889 are unchanged: 40 GiB for the unit, a start with 60 GiB free, a stop
  below 16 GiB. In this run gad never had less than 42.5 GiB of memory and 25.2 GiB of swap free (a reading every 20 s).
- **The build stays the same.** All 11 build files that Soong wrote equal those of 1796452002. So do 2 of the 5 others; the other 3 differ for known reasons:

| File | Difference |
| --- | --- |
| `soong/bootstrap.ninja` | `GOMEMLIMIT=30GiB` in the environment of the analysis: the change itself |
| `build-lineage_Generic_x86_64_awai_ab.ninja` | the day of the build, 20261231 instead of 20261230, in the names of a ZIP and an ISO file that are not built |
| `combined-lineage_Generic_x86_64_awai_ab.ninja` | 2 heavy jobs at once instead of 11, as the limits ask |

The run had `waitMinutes=120` and started at once. When the host is short of memory, the build now waits for it by itself
([PR #1552](https://github.com/network-awai/awai-os/pull/1552)). Short builds wait for less, because they keep the analysis (AWAI-4901).

Not shown: a whole PC image built within the limits. The arm64 image was (AWAI-4901), with the same limits.
