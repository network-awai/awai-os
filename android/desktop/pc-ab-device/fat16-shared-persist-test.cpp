// Host-only interruption and legacy-writer controls for the shared persist
// ABI over a disposable synthetic FAT16 image. Run via fat16-shared-persist-test.sh.
//
// argv: <template image> <work image> <patch directory>
// The template holds ::grubenv_abootctrl (ENV_A) and two zeroed 2048-byte
// record files. Every case restores the work image from a saved base.
#include "fat16-shared-persist.h"
#include "shared-persist-hal.h"

#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <fstream>
#include <iterator>
#include <string>
#include <unistd.h>
#include <utility>
#include <vector>

namespace {

using Bytes = std::vector<uint8_t>;
int failures = 0;
int media_token = 0;

#define CHECK(cond)                                                              \
    do {                                                                         \
        if (!(cond)) {                                                           \
            std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
            ++failures;                                                          \
        }                                                                        \
    } while (0)

std::string env(const char *active, const char *current, const char *b_success, const char *b_retries)
{
    std::string text = std::string("# GRUB Environment Block\nabootctrl_global_active_slot=") + active
        + "\nabootctrl_global_current_slot=" + current
        + "\nabootctrl_global_no_auto_slot_switch=false\nabootctrl_global_snapshot_merge_status=none\n"
          "abootctrl_slot_a_is_bootable=true\nabootctrl_slot_a_is_successful=true\n"
          "abootctrl_slot_a_retry_count=\nabootctrl_slot_b_is_bootable=true\n"
          "abootctrl_slot_b_is_successful=" + b_success + "\nabootctrl_slot_b_retry_count=" + b_retries
        + "\nvendor_extension=unchanged\n";
    text.resize(AWAI_SHARED_PERSIST_ENV_BYTES, '#');
    return text;
}

const std::string ENV_A = env("a", "a", "false", "XX");
const std::string ENV_B = env("b", "b", "true", "");
const std::string ENV_C = env("b", "b", "false", "2");

std::string work_path;

// 0 = ENV_A, 1 = ENV_B, 2 = every field holds the A or B value (a mix),
// 3 = some field holds neither (corrupt). The '#' padding is ignored.
int classify_env(const std::string &block)
{
    if (block == ENV_A)
        return 0;
    if (block == ENV_B)
        return 1;
    auto fields = [](const std::string &text) {
        std::vector<std::pair<std::string, std::string>> out;
        size_t at = 0;
        while (at < text.size() && text[at] != '#') {
            const size_t end = text.find('\n', at);
            if (end == std::string::npos)
                break;
            const std::string line = text.substr(at, end - at);
            const size_t eq = line.find('=');
            out.emplace_back(eq == std::string::npos ? line : line.substr(0, eq),
                             eq == std::string::npos ? "" : line.substr(eq + 1));
            at = end + 1;
        }
        return out;
    };
    std::string header = "# GRUB Environment Block\n";
    if (block.compare(0, header.size(), header))
        return 3;
    const auto a = fields(ENV_A.substr(header.size())), b = fields(ENV_B.substr(header.size()));
    const auto x = fields(block.substr(header.size()));
    if (x.size() != a.size())
        return 3;
    for (size_t i = 0; i < x.size(); ++i)
        if (x[i].first != a[i].first || (x[i].second != a[i].second && x[i].second != b[i].second))
            return 3;
    return 2;
}

Bytes slurp(const std::string &path)
{
    std::ifstream in(path, std::ios::binary);
    return Bytes(std::istreambuf_iterator<char>(in), {});
}

void restore(const Bytes &bytes)
{
    const int fd = open(work_path.c_str(), O_RDWR | O_CREAT | O_TRUNC, 0600);
    CHECK(fd >= 0 && write(fd, bytes.data(), bytes.size()) == (ssize_t)bytes.size());
    close(fd);
}

void apply(const awai_fat16_write &w, size_t length)
{
    const int fd = open(work_path.c_str(), O_RDWR);
    CHECK(fd >= 0 && pwrite(fd, w.data, length, w.offset) == (ssize_t)length);
    close(fd);
}

awai_shared_operation_id op(uint8_t tag)
{
    awai_shared_operation_id id{};
    std::memset(id.bytes, tag, sizeof(id.bytes));
    return id;
}

awai_shared_snapshot snap(uint64_t generation, const std::string &text)
{
    awai_shared_snapshot s{};
    s.generation = generation;
    std::memcpy(s.env, text.data(), sizeof(s.env));
    return s;
}

struct Session {
    awai_fat16_persist ctx{};
    awai_shared_persist shared{};
    bool ok;
    explicit Session(unsigned fenced = AWAI_LEGACY_ALL, awai_fat16_mode mode = AWAI_FAT16_TRANSACTIONAL,
                     const std::string &legacy = ENV_A)
    {
        ok = awai_fat16_open(&ctx, work_path.c_str(), reinterpret_cast<const uint8_t *>(legacy.data())) == 0;
        ctx.fenced_writers = fenced;
        ctx.mode = mode;
        awai_fat16_bind(&ctx, &shared, &media_token);
    }
    ~Session() { awai_fat16_close(&ctx); }
    // Mutant controls bypass the readiness gate on purpose.
    bool raw_read(awai_shared_snapshot *out) { return shared.read_committed(shared.context, out); }
    awai_shared_commit_result raw_commit(uint8_t id, const awai_shared_snapshot &expected, const std::string &next)
    {
        const auto operation = op(id);
        return shared.commit(shared.context, &operation, &expected, next.data());
    }
};

// ---- guard manifest from the patches on the fixed base tree ----
struct Guard {
    unsigned bit;
    const char *name;
    const char *patch;
    const char *marker;
};

const Guard guards[] = {
    {AWAI_LEGACY_GRUB, "grub", "virt-common-awai-avb-legacy-writer-guard.patch",
     "+echo \"Awai AVB requires the shared Boot Control provider.\"\n+exit\n"},
    {AWAI_LEGACY_INSTALLER, "installer", "virt-common-awai-avb-legacy-writer-guard.patch",
     "+printf \"%s\\n\" \"Awai AVB installer requires the shared persist provider.\" >&2\n+exit 1\n"},
    {AWAI_LEGACY_ANDROID_HAL, "android-hal", "virtio-x86-64-awai-avb-hal-config.patch",
     "soong_config_set,awai_grub_boot,require_shared_persist,true"},
    {AWAI_LEGACY_RECOVERY_HAL, "recovery-hal", "mainline-grub-awai-avb-handoff.patch",
     "#if defined(__ANDROID__) && defined(AWAI_REQUIRE_SHARED_PERSIST)"},
    {AWAI_LEGACY_RECOVERY_EXEC, "recovery-exec", "update-engine-awai-recovery-exec-gate.patch",
     "Awai AVB requires a verified Recovery input handoff"},
    {AWAI_LEGACY_FASTBOOT_MISC, "fastboot-misc", "gbl-awai-fastboot-persist-guard.patch",
     "return Err(Error::InvalidState);"},
};

unsigned guard_manifest(const std::string &dir)
{
    unsigned mask = 0;
    for (const auto &g : guards) {
        const Bytes patch = slurp(dir + "/" + g.patch);
        const bool present = std::string(patch.begin(), patch.end()).find(g.marker) != std::string::npos;
        std::printf("guard %-14s %-50s %s\n", g.name, g.patch, present ? "present" : "MISSING");
        if (present)
            mask |= g.bit;
    }
    return mask;
}

// ---- interruption matrix ----
enum Outcome { OLD, NEW, VIOLATION };

struct Base {
    const char *name;
    Bytes bytes;
    awai_shared_snapshot expected;  // the committed "old" state
    bool migrated;                  // false: legacy file is authoritative (generation 0)
    std::string next;
    uint8_t id;
};

Outcome classify(const Base &base, awai_fat16_mode mode, const Bytes &before)
{
    Session s(AWAI_LEGACY_ALL, mode);
    if (!s.ok)
        return VIOLATION;
    // Nothing outside the two record extents may change (FAT, directory, GRUB block).
    const Bytes after = slurp(work_path);
    for (size_t i = 0; i < after.size(); ++i) {
        const bool record = (off_t)i >= s.ctx.record[0] && (off_t)i < s.ctx.record[0] + 2048;
        const bool record1 = (off_t)i >= s.ctx.record[1] && (off_t)i < s.ctx.record[1] + 2048;
        if (!record && !record1 && after[i] != before[i])
            return VIOLATION;
    }
    awai_shared_snapshot now{};
    const bool readable = s.raw_read(&now);
    if (!base.migrated && !readable)
        return OLD;
    if (!readable)
        return VIOLATION;
    if (now.generation == base.expected.generation && !std::memcmp(now.env, base.expected.env, sizeof(now.env)))
        return OLD;
    if (now.generation == base.expected.generation + 1 && !std::memcmp(now.env, base.next.data(), sizeof(now.env)))
        return NEW;
    return VIOLATION;
}

void recover(const Base &base)
{
    Session s;
    CHECK(s.ok);
    const auto id = op(base.id);
    // The identical request completes exactly once, whatever was interrupted.
    CHECK(awai_hal_commit_confirmed(&s.shared, &media_token, id, base.expected, base.next)
          || !base.migrated);  // generation 0 cutover is checked below without the HAL helper
    if (!base.migrated) {
        const auto r = awai_shared_persist_commit(&s.shared, &media_token, &id, &base.expected, base.next.data());
        CHECK(r == AWAI_SHARED_COMMITTED);
    }
    awai_shared_snapshot now{};
    CHECK(awai_shared_persist_read(&s.shared, &media_token, &now));
    CHECK(now.generation == base.expected.generation + 1);
    CHECK(!std::memcmp(now.env, base.next.data(), sizeof(now.env)));
    // Repeat: acknowledged without another generation.
    CHECK(awai_shared_persist_commit(&s.shared, &media_token, &id, &base.expected, base.next.data())
          == AWAI_SHARED_COMMITTED);
    CHECK(awai_shared_persist_read(&s.shared, &media_token, &now) && now.generation == base.expected.generation + 1);
    // Same ID, different request; stale expectation: rejected, no write.
    const Bytes frozen = slurp(work_path);
    const std::string &different = base.next == ENV_A ? ENV_C : ENV_A;
    CHECK(awai_shared_persist_commit(&s.shared, &media_token, &id, &base.expected, different.data())
          == AWAI_SHARED_REJECTED);
    const auto other = op(0x7e);
    CHECK(awai_shared_persist_commit(&s.shared, &media_token, &other, &base.expected, different.data())
          == AWAI_SHARED_REJECTED);
    CHECK(slurp(work_path) == frozen);
}

const char *point_name(awai_fat16_point p)
{
    switch (p) {
    case AWAI_FAT16_NO_FAULT: return "no-fault";
    case AWAI_FAT16_BEFORE_ANY_WRITE: return "before-any-write";
    case AWAI_FAT16_PAYLOAD_HALF_QUEUED: return "payload-half-written";
    case AWAI_FAT16_PAYLOAD_QUEUED_BEFORE_FLUSH: return "payload-written/before-flush";
    case AWAI_FAT16_PAYLOAD_FLUSHED_BEFORE_COMMIT: return "payload-flushed/before-commit";
    case AWAI_FAT16_COMMIT_QUEUED_BEFORE_FLUSH: return "commit-written/before-flush";
    case AWAI_FAT16_COMMIT_FLUSHED_BEFORE_ACK: return "commit-flushed/before-ack";
    }
    return "?";
}

struct Tally {
    int cases = 0, old = 0, fresh = 0, bad = 0;
};

// Power loss at `point`: any subset of the unflushed writes reaches the medium,
// and any one of them may be torn at a byte or sector boundary.
Tally interrupt(const Base &base, awai_fat16_point point, awai_fat16_mode mode, bool recover_after)
{
    Tally t;
    restore(base.bytes);
    std::vector<awai_fat16_write> pending;
    {
        Session s(AWAI_LEGACY_ALL, mode);
        CHECK(s.ok);
        s.ctx.fault = point;
        const auto r = s.raw_commit(base.id, base.expected, base.next);
        CHECK(point == AWAI_FAT16_NO_FAULT ? r == AWAI_SHARED_COMMITTED : (r == AWAI_SHARED_UNCONFIRMED && s.ctx.crashed));
        pending.assign(s.ctx.queue, s.ctx.queue + s.ctx.queued);
    }  // closed without flushing
    const Bytes crashed = slurp(work_path);
    const size_t n = pending.size();
    for (unsigned subset = 0; subset < (1u << n); ++subset) {
        // torn = -1: every chosen write lands whole; otherwise write `torn` is cut.
        for (int torn = -1; torn < (int)n; ++torn) {
            if (torn >= 0 && !(subset & (1u << torn)))
                continue;
            const size_t len = torn >= 0 ? pending[torn].length : 0;
            const size_t cuts[] = {1, 511, 512, len / 2, len ? len - 1 : 0};
            for (size_t c = 0; c < (torn >= 0 ? 5u : 1u); ++c) {
                restore(crashed);
                for (size_t w = 0; w < n; ++w)
                    if (subset & (1u << w))
                        apply(pending[w], (int)w == torn ? cuts[c] : pending[w].length);
                const Outcome o = classify(base, mode, base.bytes);
                ++t.cases;
                (o == OLD ? t.old : o == NEW ? t.fresh : t.bad)++;
                if (recover_after && o != VIOLATION)
                    recover(base);
            }
        }
    }
    return t;
}

Base prepare(const char *name, const Bytes &template_bytes, int committed)
{
    restore(template_bytes);
    Base base{name, {}, snap(0, ENV_A), false, ENV_A, 0x11};
    {
        Session s;
        CHECK(s.ok);
        const std::string chain[] = {ENV_A, ENV_B};
        for (int g = 0; g < committed; ++g) {
            const auto id = op((uint8_t)(0x11 + g));
            const auto expected = snap((uint64_t)g, g ? chain[g - 1] : ENV_A);
            CHECK(awai_shared_persist_commit(&s.shared, &media_token, &id, &expected, chain[g].data())
                  == AWAI_SHARED_COMMITTED);
        }
    }
    base.bytes = slurp(work_path);
    if (committed) {
        base.migrated = true;
        base.expected = snap((uint64_t)committed, committed == 1 ? ENV_A : ENV_B);
        base.next = committed == 1 ? ENV_B : ENV_C;
        base.id = (uint8_t)(0x11 + committed);
    }
    return base;
}

}  // namespace

int main(int argc, char **argv)
{
    if (argc != 4) {
        std::fprintf(stderr, "usage: %s <template.img> <work.img> <patch-dir>\n", argv[0]);
        return 2;
    }
    work_path = argv[2];
    const Bytes template_bytes = slurp(argv[1]);

    std::printf("== guard manifest (fixed base patches)\n");
    const unsigned manifest = guard_manifest(argv[3]);
    CHECK(manifest == AWAI_LEGACY_ALL);

    // Readiness is fail-closed without full fencing or a transactional backend.
    restore(template_bytes);
    {
        Session s(manifest);
        CHECK(s.ok && awai_shared_persist_ready(&s.shared, &media_token));
        int other_media = 0;
        CHECK(!awai_shared_persist_ready(&s.shared, &other_media));
    }

    std::printf("\n== 1. interruption matrix (transactional backend)\n");
    std::printf("%-12s %-32s %7s %5s %5s %9s\n", "base", "point", "cases", "old", "new", "violation");
    const Base bases[] = {prepare("cutover-g0", template_bytes, 0), prepare("slot-g1", template_bytes, 1),
                          prepare("steady-g2", template_bytes, 2)};
    const awai_fat16_point points[] = {
        AWAI_FAT16_NO_FAULT, AWAI_FAT16_BEFORE_ANY_WRITE, AWAI_FAT16_PAYLOAD_HALF_QUEUED,
        AWAI_FAT16_PAYLOAD_QUEUED_BEFORE_FLUSH, AWAI_FAT16_PAYLOAD_FLUSHED_BEFORE_COMMIT,
        AWAI_FAT16_COMMIT_QUEUED_BEFORE_FLUSH, AWAI_FAT16_COMMIT_FLUSHED_BEFORE_ACK,
    };
    int total = 0;
    for (const auto &base : bases) {
        for (const auto p : points) {
            const Tally t = interrupt(base, p, AWAI_FAT16_TRANSACTIONAL, true);
            total += t.cases;
            std::printf("%-12s %-32s %7d %5d %5d %9d\n", base.name, point_name(p), t.cases, t.old, t.fresh, t.bad);
            CHECK(t.bad == 0);
            // Before the commit sector is queued only the old state may read back.
            if (p >= AWAI_FAT16_BEFORE_ANY_WRITE && p <= AWAI_FAT16_PAYLOAD_FLUSHED_BEFORE_COMMIT)
                CHECK(t.fresh == 0);
            if (p == AWAI_FAT16_NO_FAULT || p == AWAI_FAT16_COMMIT_FLUSHED_BEFORE_ACK)
                CHECK(t.old == 0);
            if (p == AWAI_FAT16_COMMIT_QUEUED_BEFORE_FLUSH)
                CHECK(t.old > 0 && t.fresh > 0);
        }
    }
    std::printf("total power-loss variants: %d (each followed by an identical-request recovery)\n", total);

    std::printf("\n== 2. flush-only path (payload flushed, never committed)\n");
    {
        const Base &base = bases[2];
        restore(base.bytes);
        {
            Session s(AWAI_LEGACY_ALL, AWAI_FAT16_FLUSH_ONLY);
            const auto id = op(base.id);
            // Through the ABI the gate rejects before any write.
            CHECK(!awai_shared_persist_ready(&s.shared, &media_token));
            CHECK(awai_shared_persist_commit(&s.shared, &media_token, &id, &base.expected, base.next.data())
                  == AWAI_SHARED_REJECTED);
            CHECK(!awai_hal_commit_confirmed(&s.shared, &media_token, id, base.expected, base.next));
            CHECK(slurp(work_path) == base.bytes);
            std::printf("ABI gate: ready=false, commit=REJECTED, HAL confirmed=false, image unchanged\n");
            // Bypassing the gate, the backend flushes the payload but cannot commit.
            CHECK(s.raw_commit(base.id, base.expected, base.next) == AWAI_SHARED_UNCONFIRMED);
        }
        const Bytes flushed = slurp(work_path);
        CHECK(flushed != base.bytes);  // the payload really reached the image
        const Outcome o = classify(base, AWAI_FAT16_TRANSACTIONAL, base.bytes);
        CHECK(o == OLD);
        std::printf("bypassed backend: UNCONFIRMED, payload bytes on image changed=%s, readback=%s\n",
                    flushed != base.bytes ? "yes" : "no", o == OLD ? "OLD (generation 2)" : "NOT OLD");
        recover(base);
        std::printf("transactional retry with the same ID: committed once (generation 3)\n");
    }

    std::printf("\n== 3. legacy writers\n");
    {
        // 3a. Fenced: every legacy writer refuses without I/O; the ABI stays usable.
        restore(bases[2].bytes);
        Session s(manifest);
        CHECK(awai_shared_persist_ready(&s.shared, &media_token));
        for (const auto &g : guards) {
            const Bytes before = slurp(work_path);
            const int r = awai_fat16_legacy_write(&s.ctx, g.bit, reinterpret_cast<const uint8_t *>(ENV_C.data()),
                                                  ENV_C.size());
            CHECK(r == 1 && slurp(work_path) == before);
            std::printf("fenced  %-14s refused=%s image unchanged=%s\n", g.name, r == 1 ? "yes" : "NO",
                        slurp(work_path) == before ? "yes" : "NO");
        }
    }
    for (const auto &g : guards) {
        // 3b. Missing any one guard: the shared ABI refuses to read or commit.
        restore(bases[2].bytes);
        Session s(manifest & ~g.bit);
        awai_shared_snapshot now{};
        const auto id = op(bases[2].id);
        CHECK(!awai_shared_persist_read(&s.shared, &media_token, &now));
        CHECK(awai_shared_persist_commit(&s.shared, &media_token, &id, &bases[2].expected, ENV_C.data())
              == AWAI_SHARED_REJECTED);
        CHECK(slurp(work_path) == bases[2].bytes);
        std::printf("without %-14s guard: ABI read=refused commit=REJECTED image unchanged\n", g.name);
    }
    {
        // 3c. Negative control: an unguarded in-place writer, cut at every byte.
        restore(bases[0].bytes);
        Session s(0);
        CHECK(s.ok);
        int counts[4] = {0, 0, 0, 0};  // old, new, mixed, corrupt
        int first_mixed = -1, first_corrupt = -1;
        for (size_t cut = 0; cut <= ENV_B.size(); ++cut) {
            CHECK(pwrite(s.ctx.fd, ENV_A.data(), ENV_A.size(), s.ctx.legacy_env) == (ssize_t)ENV_A.size());
            CHECK(awai_fat16_legacy_write(&s.ctx, AWAI_LEGACY_GRUB, reinterpret_cast<const uint8_t *>(ENV_B.data()),
                                          cut) == 0);
            char block[AWAI_SHARED_PERSIST_ENV_BYTES];
            CHECK(pread(s.ctx.fd, block, sizeof(block), s.ctx.legacy_env) == (ssize_t)sizeof(block));
            const int kind = classify_env(std::string(block, sizeof(block)));
            ++counts[kind];
            if (kind == 2 && first_mixed < 0)
                first_mixed = (int)cut;
            if (kind == 3 && first_corrupt < 0)
                first_corrupt = (int)cut;
        }
        std::printf("unguarded in-place write, cut at each of %zu points: old=%d new=%d "
                    "MIXED(valid A/B field mix)=%d CORRUPT(invalid field)=%d (first mixed at %d, first corrupt at %d)\n",
                    ENV_B.size() + 1, counts[0], counts[1], counts[2], counts[3], first_mixed, first_corrupt);
        CHECK(counts[2] + counts[3] > 0);
    }
    {
        // 3d. Negative control: after cutover an unguarded writer splits authority.
        restore(bases[2].bytes);
        {
            Session s(0);
            CHECK(awai_fat16_legacy_write(&s.ctx, AWAI_LEGACY_GRUB, reinterpret_cast<const uint8_t *>(ENV_C.data()),
                                          ENV_C.size()) == 0);
            CHECK(!awai_shared_persist_ready(&s.shared, &media_token));
        }
        Session s(AWAI_LEGACY_ALL, AWAI_FAT16_TRANSACTIONAL, ENV_C);
        awai_shared_snapshot now{};
        CHECK(s.ok && awai_shared_persist_read(&s.shared, &media_token, &now));
        const bool split = !std::memcmp(now.env, ENV_B.data(), sizeof(now.env));
        CHECK(split);
        std::printf("unguarded write after cutover: GRUB block=ENV_C, committed record=%s -> %s\n",
                    split ? "ENV_B" : "?", split ? "SPLIT AUTHORITY (mixed)" : "?");
    }

    std::printf("\n== 4. mutant controls (oracle must detect mixing)\n");
    const struct {
        awai_fat16_mode mode;
        const char *name;
    } mutants[] = {{AWAI_FAT16_MUTANT_SAME_SLOT, "same-slot in-place"},
                   {AWAI_FAT16_MUTANT_UNBOUND_COMMIT, "unbound commit, no ordering flush"}};
    for (const auto &m : mutants) {
        Tally sum;
        for (const auto p : points) {
            const Tally t = interrupt(bases[2], p, m.mode, false);
            sum.cases += t.cases;
            sum.bad += t.bad;
        }
        CHECK(sum.bad > 0);
        std::printf("%-36s cases=%d violations=%d -> %s\n", m.name, sum.cases, sum.bad, sum.bad ? "KILLED" : "SURVIVED");
    }

    std::printf("\n%s (%d failed checks)\n", failures ? "FAILED" : "PASS", failures);
    return failures ? 1 : 0;
}
