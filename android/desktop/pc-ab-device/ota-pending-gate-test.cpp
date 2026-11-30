#include "ota-pending-gate.h"
#include <cassert>
#include <string>

int main()
{
    const std::string good(32, 'a'), changed(32, 'b');
    assert(awai_ota_proof_matches(good, good, 0, 1, 0, 1));
    assert(!awai_ota_proof_matches(std::string{}, good, 0, 1, 0, 1));
    assert(!awai_ota_proof_matches(good, changed, 0, 1, 0, 1));
    assert(!awai_ota_proof_matches(good, good, 0, 1, 1, 0));

    for (const std::string expected : {"v", "vf", "vfp", "vfpa"}) {
        std::string calls;
        auto stage = [&](char name) {
            calls += name;
            return expected.compare(0, calls.size(), calls) == 0
                && (calls.size() < expected.size() || name == 'a');
        };
        const bool ok = awai_finish_verified_activation(
            [&] { return stage('v'); }, [&] { return stage('f'); },
            [&] { return stage('p'); }, [&] { return stage('a'); });
        assert(calls == expected);
        assert(ok == (expected == "vfpa"));
    }
}
