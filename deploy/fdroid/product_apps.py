"""Shared product-set rules for the Awai F-Droid v2 repository (AWAI-4261)."""

CORE_FDROID_APP_IDS = frozenset(
    {"itonami-store", "itonami", "murakumo", "gaka", "dougaka"}
)
STORAGE_FDROID_APP_IDS = frozenset({"drive", "hozon"})
FDROID_APP_IDS = CORE_FDROID_APP_IDS | STORAGE_FDROID_APP_IDS


def validate_release_pins(pins, *, allow_subset=False):
    """Fail closed unless pins contain only F-Droid product apps (and all 6 for release)."""
    ids = {pin["id"] for pin in pins}
    unknown = ids - FDROID_APP_IDS
    if unknown:
        raise ValueError(
            f"unsupported F-Droid app id(s): {', '.join(sorted(unknown))}"
        )
    if allow_subset:
        return
    storage = ids & STORAGE_FDROID_APP_IDS
    if ids - STORAGE_FDROID_APP_IDS != CORE_FDROID_APP_IDS or len(storage) != 1:
        raise ValueError("release lock must have all six standard apps")
