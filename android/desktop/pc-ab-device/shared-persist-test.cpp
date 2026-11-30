#include "shared-persist.h"
#include <cassert>

struct Evidence {
    bool fenced;
    bool durable;
};

static bool fenced(void *context) { return static_cast<Evidence *>(context)->fenced; }
static bool durable(void *context) { return static_cast<Evidence *>(context)->durable; }
static bool read(void *, awai_shared_snapshot *out) { out->generation = 1; return true; }
static awai_shared_commit_result commit(void *, const awai_shared_operation_id *,
                                        const awai_shared_snapshot *, const char *)
{
    return AWAI_SHARED_UNCONFIRMED;
}

int main()
{
    int media = 0, alternate = 0, partition = 0;
    Evidence evidence{true, true};
    awai_shared_persist shared{
        AWAI_SHARED_PERSIST_ABI, &media, &partition, &evidence, fenced, durable, read, commit,
    };
    awai_shared_snapshot snapshot{};
    awai_shared_operation_id id{{1}};
    assert(awai_shared_persist_ready(&shared, &media));
    assert(awai_shared_persist_read(&shared, &media, &snapshot) && snapshot.generation == 1);
    assert(awai_shared_persist_commit(&shared, &media, &id, &snapshot, snapshot.env)
           == AWAI_SHARED_UNCONFIRMED);
    assert(!awai_shared_persist_ready(&shared, &alternate));
    evidence.fenced = false;
    assert(!awai_shared_persist_ready(&shared, &media));
    evidence.fenced = true;
    evidence.durable = false;
    assert(!awai_shared_persist_ready(&shared, &media));
    assert(awai_shared_persist_commit(&shared, &media, &id, &snapshot, snapshot.env)
           == AWAI_SHARED_REJECTED);
    evidence.durable = true;
    shared.commit = nullptr;
    assert(!awai_shared_persist_ready(&shared, &media));
}
