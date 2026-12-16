#!/usr/bin/env python3
"""Static regression checks for Awai OS core Android launcher icons (AWAI-4258).

Verifies that:
  - itonami Store (network.awai.store) declares dedicated adaptive + mipmap shopping-bag
    launcher icons and never falls back to @android:drawable/ic_menu_today or yotei_crest.
  - Murakumo (network.awai.murakumo) declares dedicated adaptive + mipmap launcher icons
    distinct from the stock Tauri placeholder and stock Android robot foreground.
  - Awai Home (network.awai.home) and Itonami (network.itonami.app) keep valid, distinct
    launcher icons and clean en-US/ja-JP launcher labels.

Plain Python; nothing is built or installed:
  python3 -I android/tests/launcher-icons.py
"""
import hashlib
import importlib.util
import json
import pathlib
import struct
import sys
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[2]
ANDROID_NS = '{http://schemas.android.com/apk/res/android}'
MIPMAP_SIZES = {
    'mipmap-mdpi': 48,
    'mipmap-hdpi': 72,
    'mipmap-xhdpi': 96,
    'mipmap-xxhdpi': 144,
    'mipmap-xxxhdpi': 192,
}
# Known stock Tauri default interlocking-rings ic_launcher.png digests (must never regress).
STOCK_TAURI_ICON_SHA256 = {
    'dae1ff05b101efea50e4b622fe6a3af8ba8f761162fa7c4fd864adc7cb39eeac',  # xxxhdpi
    '75322a261ba38a23a25647af0d1298f204f3b3fafd317b8122a1b9a1f38284ff',  # mdpi
}

spec = importlib.util.spec_from_file_location('build', ROOT / 'android/build.py')
assert spec is not None and spec.loader is not None
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)

results = []


def check(name: str, ok: bool, detail: str = '') -> None:
    results.append({'check': name, 'ok': bool(ok)} | ({'detail': detail} if detail and not ok else {}))


def png_dimensions(path: pathlib.Path):
    if not path.is_file():
        return None
    data = path.read_bytes()
    if len(data) < 24 or data[:8] != b'\x89PNG\r\n\x1a\n' or data[12:16] != b'IHDR':
        return None
    return struct.unpack('>II', data[16:24])


def sha256(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def parse_xml(path: pathlib.Path):
    if not path.is_file():
        return None
    try:
        return ET.parse(path).getroot()
    except ET.ParseError:
        return None


# 1. itonami Store (network.awai.store)
store_manifest = build.manifest('network.awai.store', 'network.awai.store.StoreActivity', 1, 'store')
check(
    'Store manifest sets @mipmap/ic_launcher and @mipmap/ic_launcher_round',
    'android:icon="@mipmap/ic_launcher"' in store_manifest
    and 'android:roundIcon="@mipmap/ic_launcher_round"' in store_manifest,
)
check(
    'Store manifest does not reference calendar ic_menu_today or yotei_crest',
    'ic_menu_today' not in store_manifest and 'yotei_crest' not in store_manifest,
)

store_res = ROOT / 'android/store/res'
for name in ('ic_launcher.xml', 'ic_launcher_round.xml'):
    root = parse_xml(store_res / 'mipmap-anydpi-v26' / name)
    bg = root.find('background') if root is not None else None
    fg = root.find('foreground') if root is not None else None
    check(
        f'Store adaptive icon mipmap-anydpi-v26/{name} is valid',
        root is not None
        and root.tag == 'adaptive-icon'
        and bg is not None and bg.get(ANDROID_NS + 'drawable') == '@drawable/ic_launcher_background'
        and fg is not None and fg.get(ANDROID_NS + 'drawable') == '@drawable/ic_launcher_foreground',
    )

store_bg = parse_xml(store_res / 'drawable/ic_launcher_background.xml')
store_fg = parse_xml(store_res / 'drawable/ic_launcher_foreground.xml')
store_fg_text = (store_res / 'drawable/ic_launcher_foreground.xml').read_text(encoding='utf-8') if (store_res / 'drawable/ic_launcher_foreground.xml').is_file() else ''
check(
    'Store adaptive background/foreground vectors are valid and use shopping-bag mark',
    store_bg is not None and store_bg.tag == 'vector'
    and store_fg is not None and store_fg.tag == 'vector'
    and 'M16 6V4C16 2.89 15.11 2 14 2H10' in store_fg_text
    and 'M9 18V9L16.5 13L9 18Z' in store_fg_text,
)

store_png_bad = []
for bucket, expected_px in MIPMAP_SIZES.items():
    for fname in ('ic_launcher.png', 'ic_launcher_round.png'):
        p = store_res / bucket / fname
        dims = png_dimensions(p)
        if dims != (expected_px, expected_px):
            store_png_bad.append(f'{bucket}/{fname}={dims}')
check('Store legacy mipmap PNGs exist with exact density dimensions', not store_png_bad, ', '.join(store_png_bad))

yotei_sha = sha256(ROOT / 'android/yotei/res/drawable-nodpi/yotei_crest.png')
store_xxx_sha = sha256(store_res / 'mipmap-xxxhdpi/ic_launcher.png')
check('Store launcher icon differs from Yotei calendar crest', store_xxx_sha != yotei_sha)

for loc_dir in ('values', 'values-ja'):
    strings_root = parse_xml(store_res / loc_dir / 'strings.xml')
    label = None
    if strings_root is not None:
        for elem in strings_root.findall('string'):
            if elem.get('name') == 'store_app_name':
                label = elem.text
    check(f'Store {loc_dir}/strings.xml sets store_app_name=itonami Store', label == 'itonami Store', str(label))

# 2. Murakumo (network.awai.murakumo)
murakumo_main = ROOT / 'apps/murakumo/src-tauri/gen/android/app/src/main'
murakumo_manifest = parse_xml(murakumo_main / 'AndroidManifest.xml')
murakumo_app = murakumo_manifest.find('application') if murakumo_manifest is not None else None
check(
    'Murakumo manifest declares @mipmap/ic_launcher and @mipmap/ic_launcher_round',
    murakumo_app is not None
    and murakumo_app.get(ANDROID_NS + 'icon') == '@mipmap/ic_launcher'
    and murakumo_app.get(ANDROID_NS + 'roundIcon') == '@mipmap/ic_launcher_round',
)

murakumo_res = murakumo_main / 'res'
for name in ('ic_launcher.xml', 'ic_launcher_round.xml'):
    root = parse_xml(murakumo_res / 'mipmap-anydpi-v26' / name)
    bg = root.find('background') if root is not None else None
    fg = root.find('foreground') if root is not None else None
    check(
        f'Murakumo adaptive icon mipmap-anydpi-v26/{name} is valid',
        root is not None
        and root.tag == 'adaptive-icon'
        and bg is not None and bg.get(ANDROID_NS + 'drawable') == '@drawable/ic_launcher_background'
        and fg is not None and fg.get(ANDROID_NS + 'drawable') == '@drawable/ic_launcher_foreground',
    )

murakumo_fg_path = murakumo_res / 'drawable-v24/ic_launcher_foreground.xml'
murakumo_fg = parse_xml(murakumo_fg_path)
murakumo_fg_text = murakumo_fg_path.read_text(encoding='utf-8') if murakumo_fg_path.is_file() else ''
check(
    'Murakumo foreground vector is valid and replaces stock Android robot vector',
    murakumo_fg is not None and murakumo_fg.tag == 'vector'
    and 'M65.3,45.828l3.8,-6.6' not in murakumo_fg_text
    and '#FFFFFF' in murakumo_fg_text,
)

murakumo_png_bad = []
murakumo_tauri_hits = []
for bucket, expected_px in MIPMAP_SIZES.items():
    for fname in ('ic_launcher.png', 'ic_launcher_round.png'):
        p = murakumo_res / bucket / fname
        dims = png_dimensions(p)
        if dims != (expected_px, expected_px):
            murakumo_png_bad.append(f'{bucket}/{fname}={dims}')
        elif sha256(p) in STOCK_TAURI_ICON_SHA256:
            murakumo_tauri_hits.append(f'{bucket}/{fname}')
check('Murakumo mipmap PNGs exist with exact density dimensions', not murakumo_png_bad, ', '.join(murakumo_png_bad))
check('Murakumo mipmap PNGs do not reuse stock Tauri placeholder icon', not murakumo_tauri_hits, ', '.join(murakumo_tauri_hits))

murakumo_xxx_sha = sha256(murakumo_res / 'mipmap-xxxhdpi/ic_launcher.png')

# 3. Awai Home (network.awai.home) & Itonami (network.itonami.app)
home_manifest = build.manifest('network.awai.home', 'network.awai.home.HomeActivity', 1, 'home')
home_mark = ROOT / 'otehon/branding/awai-desktop-logo.png'
home_dims = png_dimensions(home_mark)
check(
    'Awai Home manifest uses @drawable/awai_mark and brand artwork PNG is valid',
    'android:icon="@drawable/awai_mark"' in home_manifest
    and 'android:label="Awai Home"' in home_manifest
    and home_dims is not None and home_dims[0] >= 192 and home_dims[1] >= 192,
)

itonami_main = ROOT / 'apps/itonami/src-tauri/gen/android/app/src/main'
itonami_manifest = parse_xml(itonami_main / 'AndroidManifest.xml')
itonami_app = itonami_manifest.find('application') if itonami_manifest is not None else None
itonami_xxx = itonami_main / 'res/mipmap-xxxhdpi/ic_launcher.png'
itonami_xxx_sha = sha256(itonami_xxx) if itonami_xxx.is_file() else ''
check(
    'Itonami manifest declares dedicated launcher icons and valid xxxhdpi PNG',
    itonami_app is not None
    and itonami_app.get(ANDROID_NS + 'icon') == '@mipmap/ic_launcher'
    and itonami_app.get(ANDROID_NS + 'roundIcon') == '@mipmap/ic_launcher_round'
    and png_dimensions(itonami_xxx) == (192, 192),
)

# 4. Pairwise distinctness across Store, Murakumo, Itonami, Home, Yotei
all_hashes = {
    'store': store_xxx_sha,
    'murakumo': murakumo_xxx_sha,
    'itonami': itonami_xxx_sha,
    'home': sha256(home_mark),
    'yotei': yotei_sha,
}
check(
    'Store, Murakumo, Itonami, Home, and Yotei all have pairwise distinct launcher icons',
    len(set(all_hashes.values())) == len(all_hashes),
    str(all_hashes),
)

# 5. Yotei and Torihiki (AWAI-4361 items 9 and 12)
def opaque_checker(path: pathlib.Path) -> bool:
    """True if the PNG still carries the baked-in checkerboard: >=500 opaque pixels of the dark cell tone (239,235,241)."""
    import zlib
    data = path.read_bytes(); i = 8; idat = b''; w = h = 0
    while i < len(data):
        n, = struct.unpack('>I', data[i:i + 4]); t = data[i + 4:i + 8]; d = data[i + 8:i + 8 + n]; i += 12 + n
        if t == b'IHDR': w, h = struct.unpack('>II', d[:8])
        if t == b'IDAT': idat += d
    raw = zlib.decompress(idat); stride = w * 4; prev = bytearray(stride); p = 0; dark = 0
    for _ in range(h):
        ft = raw[p]; p += 1; line = bytearray(raw[p:p + stride]); p += stride
        for x in range(stride):
            a = line[x - 4] if x >= 4 else 0; b = prev[x]; c = prev[x - 4] if x >= 4 else 0
            if ft == 1: line[x] = (line[x] + a) & 255
            elif ft == 2: line[x] = (line[x] + b) & 255
            elif ft == 3: line[x] = (line[x] + (a + b) // 2) & 255
            elif ft == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        for x in range(0, stride, 4):
            if line[x + 3] == 255 and max(abs(v - t) for v, t in zip(line[x:x + 3], (239, 235, 241))) <= 2: dark += 1
        prev = line
    return dark >= 500
for name in ('yotei_crest.png', 'yotei_crest_round.png'):
    check(f'Yotei {name} has one flat tile colour (no baked-in checkerboard)',
          not opaque_checker(ROOT / 'android/yotei/res/drawable-nodpi' / name))
build_py = (ROOT / 'android/build.py').read_text()
torihiki_crest = ROOT / 'android/torihiki/res/drawable/torihiki_crest.xml'
torihiki_root = parse_xml(torihiki_crest)
check('Torihiki uses its own crest, not the framework calendar fallback',
      "'torihiki': '@drawable/torihiki_crest'" in build_py
      and torihiki_root is not None and torihiki_root.tag == 'vector')

failed = [r for r in results if not r['ok']]
print(json.dumps({'checks': len(results), 'failed': len(failed), 'results': results}, indent=1))
sys.exit(1 if failed else 0)
