// Host-only synthetic contract. No Recovery or product registration.
#include <CommonCrypto/CommonDigest.h>

#include <array>
#include <cassert>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>

namespace {
using Digest = std::array<unsigned char, CC_SHA256_DIGEST_LENGTH>;
using Snapshot = std::shared_ptr<const std::string>;

Digest sha256(const std::string& bytes) {
    Digest digest{};
    CC_SHA256(bytes.data(), static_cast<CC_LONG>(bytes.size()), digest.data());
    return digest;
}

struct Manifest {
    size_t offset;
    size_t length;
    Digest digest;
    std::string properties;

    bool operator==(const Manifest& other) const {
        return offset == other.offset && length == other.length &&
               digest == other.digest && properties == other.properties;
    }
};

struct Context {
    std::string medium;
    uint64_t generation;
    unsigned source;
    unsigned target;
    Digest differential_source;

    bool operator==(const Context& other) const {
        return medium == other.medium && generation == other.generation &&
               source == other.source && target == other.target &&
               differential_source == other.differential_source;
    }
};

struct Effects {
    unsigned writes = 0;
    unsigned activations = 0;
    unsigned receipts = 0;
};

// Only the trusted verifier can construct the in-process proof. The fixture
// models descriptor identity with snapshot object identity.
class Proof {
  public:
    template <typename Verify>
    static std::optional<Proof> verify(Snapshot snapshot, const Context& context, Verify verifier) {
        if (!snapshot || context.source == context.target) return std::nullopt;
        auto manifest = verifier(*snapshot);
        if (!manifest || !matches(*snapshot, *manifest)) return std::nullopt;
        return Proof{snapshot, *manifest, context};
    }

    bool apply(bool authorized, const Snapshot& input, const Manifest& requested,
               const Context& current, Effects& effects) const {
        if (!authorized || input != snapshot_ || !(requested == manifest_) ||
            !(current == context_) || !matches(*input, manifest_)) {
            return false;
        }
        ++effects.writes;
        ++effects.activations;
        ++effects.receipts;
        return true;
    }

  private:
    Proof(Snapshot snapshot, const Manifest& manifest, const Context& context)
        : snapshot_(snapshot), manifest_(manifest), context_(context) {}

    static bool matches(const std::string& bytes, const Manifest& manifest) {
        return manifest.length != 0 && manifest.offset <= bytes.size() &&
               manifest.length <= bytes.size() - manifest.offset &&
               sha256(bytes.substr(manifest.offset, manifest.length)) == manifest.digest;
    }

    Snapshot snapshot_;
    Manifest manifest_;
    Context context_;
};
}  // namespace

int main() {
    const std::string signed_fixture = "ZIP:payload:footer";
    std::string mutable_input = signed_fixture;
    auto snapshot = std::make_shared<const std::string>(mutable_input);
    const Manifest manifest{4, 7, sha256("payload"), "FILE_SIZE=7"};
    const Context context{"disk-A", 9, 0, 1, sha256("base-A")};
    // Model the existing verifier's success branch with an exact fixture match.
    auto verifier = [&](const std::string& bytes) -> std::optional<Manifest> {
        if (bytes == signed_fixture) return manifest;
        return std::nullopt;
    };
    auto proof = Proof::verify(snapshot, context, verifier);
    assert(proof);
    auto reject = [&](bool authorized, const Snapshot& input, const Manifest& requested,
                      const Context& current) {
        Effects effects;
        assert(!proof->apply(authorized, input, requested, current, effects));
        assert(effects.writes == 0 && effects.activations == 0 && effects.receipts == 0);
    };

    mutable_input.replace(4, 7, "changed");
    auto substituted_path = std::make_shared<const std::string>(mutable_input);
    assert(!Proof::verify(substituted_path, context, verifier));
    reject(true, substituted_path, manifest, context);
    reject(true, {}, manifest, context);
    reject(true, std::make_shared<const std::string>(signed_fixture), manifest, context);
    reject(false, snapshot, manifest, context);

    auto wrong_manifest = manifest;
    ++wrong_manifest.offset;
    reject(true, snapshot, wrong_manifest, context);
    wrong_manifest = manifest;
    ++wrong_manifest.length;
    reject(true, snapshot, wrong_manifest, context);
    wrong_manifest = manifest;
    wrong_manifest.digest = sha256("changed");
    reject(true, snapshot, wrong_manifest, context);
    wrong_manifest = manifest;
    wrong_manifest.properties = "FILE_SIZE=8";
    reject(true, snapshot, wrong_manifest, context);

    auto resumed = context;
    resumed.medium = "disk-B";
    reject(true, snapshot, manifest, resumed);
    resumed = context;
    ++resumed.generation;
    reject(true, snapshot, manifest, resumed);
    resumed = context;
    resumed.target = 0;
    reject(true, snapshot, manifest, resumed);
    resumed = context;
    resumed.differential_source = sha256("different base");
    reject(true, snapshot, manifest, resumed);

    Effects effects;
    assert(proof->apply(true, snapshot, manifest, context, effects));
    assert(effects.writes == 1 && effects.activations == 1 && effects.receipts == 1);
}
