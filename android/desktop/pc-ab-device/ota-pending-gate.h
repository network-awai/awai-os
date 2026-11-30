#ifndef AWAI_OTA_PENDING_GATE_H
#define AWAI_OTA_PENDING_GATE_H

// Verification must use trusted verifier evidence, not requested hash headers.
// Persist returns true only after the matching pending intent is durable.
template <typename Verify, typename Finish, typename Persist, typename Activate>
bool awai_finish_verified_activation(Verify verify, Finish finish, Persist persist, Activate activate)
{
    return verify() && finish() && persist() && activate();
}

template <typename Digest, typename Slot>
bool awai_ota_proof_matches(const Digest &proof, const Digest &requested,
                            Slot verified_source, Slot verified_target, Slot source, Slot target)
{
    return proof.size() == 32 && proof == requested && source != target
        && verified_source == source && verified_target == target;
}

#endif
