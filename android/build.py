#!/usr/bin/env python3
"""Build reversible Android Otehon hosts from installed SDK tools; no Gradle/plugin download.
Shared UI/domain and a development-signed, bundled catalog are also staged for NixOS.
Never installs on a device. Outputs stay in the task's .agent-output directory by default.
"""
import argparse, base64, hashlib, json, math, os, pathlib, shutil, subprocess, time, zipfile, re, urllib.parse
import sys; sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import store_keychain

ROOT = pathlib.Path(__file__).resolve().parent.parent
# AWAI-3882: the publisher is defined once in store/catalog-source/series-apps.json and
# referenced here; never copy the literal per app entry.
PUBLISHER = json.loads((ROOT / 'store/catalog-source/series-apps.json').read_text())['publisher']
def run(args, **kw):
    return subprocess.run([str(x) for x in args], check=True, text=True, **kw)
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
DEBUG_KEYSTORE=pathlib.Path.home()/'.android/debug.keystore'
CLOSED_QA_PACKAGE = 'network.awai.store.qa'
CLOSED_QA_HOST = 'awai-store-qa.invalid'
# Public certificate fingerprint from the approved Store v16 release receipt.
PRODUCTION_STORE_ROOT = 'a67d9d2cdadf353524d8b16c8f36d666a8d4004772d835994d1031ee2e347d6f'
# AWAI-3775: development root and role keys, outside any repository (see store/keys/README.md). Since key list
# sequence 3 (2026-12-17) they live in the 21mbp host keychain and never leave it (android/store_keychain.py);
# the retired p12 files in this directory are refused as catalog keys.
DEV_KEY_DIR=pathlib.Path.home()/'.android/awai-store-dev'
DEFAULT_OUTPUT=ROOT/'.agent-output/android'
ITONAMI_PACKAGE='network.itonami.app'
# AWAI-4156: the limits have one source; the Java and browser constants are checked against it by store-limits.test.mts.
STORE_LIMITS = json.loads((ROOT/'android/store-limits.json').read_text(encoding='utf-8'))
MAX_ONLINE_PIN_APPS = STORE_LIMITS['maxPinnedApps']
MAX_ONLINE_PIN_BYTES = STORE_LIMITS['maxPinsBytes']
MAX_ONLINE_CATALOG_BYTES = STORE_LIMITS['maxCatalogBytes']
MAX_ONLINE_APK_BYTES = STORE_LIMITS['maxApkBytes']
# A build without download pins says so, instead of writing null (older Store APKs carry null).
OFFLINE_PINS = '{"state":"offline"}'
OFFLINE_PINS_BYTES = (OFFLINE_PINS.encode('utf-8'), b'null')
INT64_MIN = -(1 << 63)
INT64_MAX = (1 << 63) - 1
ONLINE_PIN_PREFIX = 'https://raw.githubusercontent.com/network-awai/awai-os/'
_CATALOG_APP_RE = re.compile(r'network\.itonami\.[a-z][a-z0-9]{1,62}')
_ONLINE_PIN_REV_RE = re.compile(r'[0-9a-f]{40}')
_ONLINE_PIN_SHA_RE = re.compile(r'[0-9a-f]{64}')
_ONLINE_PIN_REL_PATH_RE = re.compile(r'[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*')
_ONLINE_PIN_ROOT_KEYS = frozenset(('revision', 'catalog', 'apks'))
_ONLINE_PIN_ENTRY_KEYS = frozenset(('url', 'sha256', 'maxBytes'))

def _catalog_online_app_ids(catalog_java=None):
    src = (catalog_java or (ROOT / 'android/shared/src/network/awai/platform/Catalog.java')).read_text(encoding='utf-8')
    m = re.search(r'public static String onlineFileFor\(String id\).*?^\s*\}', src, re.S | re.M)
    if not m:
        raise ValueError('online-pins: unable to read Catalog.onlineFileFor')
    body = m.group(0)
    ids = set(re.findall(r'"((?:network|app)\.[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)*)"', body))
    if 'REGISTRY_ASSOC' in body:
        ids.add('network.itonami.registry.assoc')
    return ids

def _no_duplicate_keys(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise ValueError('pins-duplicate-key')
        out[k] = v
    return out

def _reject_json_constant(token):
    raise ValueError(f'pins-json: unsupported constant {token}')

def _parse_json_int64(token):
    value = int(token)
    if value < INT64_MIN or value > INT64_MAX:
        raise ValueError('pins-json: integer out of int64 range')
    return value

def _parse_json_finite_float(token):
    value = float(token)
    if not math.isfinite(value):
        raise ValueError('pins-json: non-finite float')
    return value

def _check_json_tree(value, depth=0):
    if isinstance(value, str):
        try:
            value.encode('utf-8')
        except UnicodeEncodeError as e:
            raise ValueError('pins-json: lone surrogate') from e
    elif isinstance(value, dict):
        if depth >= 16:
            raise ValueError('pins-json: nesting depth exceeded')
        for k, v in value.items():
            _check_json_tree(k, depth + 1)
            _check_json_tree(v, depth + 1)
    elif isinstance(value, list):
        if depth >= 16:
            raise ValueError('pins-json: nesting depth exceeded')
        for v in value:
            _check_json_tree(v, depth + 1)

def parse_strict_pins_json(raw_text):
    """Parse RFC 8259 JSON matching OnlinePins.java: int64 integers, finite doubles, no duplicate keys,
    no lone UTF-16 surrogates, and max container nesting depth 16."""
    if not isinstance(raw_text, str) or not raw_text.strip(' \t\r\n'):
        raise ValueError('pins-empty')
    try:
        parsed = json.loads(
            raw_text,
            object_pairs_hook=_no_duplicate_keys,
            parse_constant=_reject_json_constant,
            parse_int=_parse_json_int64,
            parse_float=_parse_json_finite_float,
        )
    except ValueError:
        raise
    except Exception as e:
        raise ValueError(f'pins-json: {e}') from e
    _check_json_tree(parsed)
    return parsed

def _check_online_pin_entry(entry, rev, ceiling, label):
    if type(entry) is not dict or set(entry.keys()) != _ONLINE_PIN_ENTRY_KEYS:
        raise ValueError(f'pins-shape ({label})')
    url = entry.get('url')
    prefix = ONLINE_PIN_PREFIX + rev + '/store/distribution/'
    if type(url) is not str or not url.startswith(prefix) or len(url) <= len(prefix):
        raise ValueError(f'pins-url ({label})')
    rel = url[len(prefix):]
    if not _ONLINE_PIN_REL_PATH_RE.fullmatch(rel) or any(seg in ('.', '..') for seg in rel.split('/')):
        raise ValueError(f'pins-url ({label})')
    u = urllib.parse.urlsplit(url)
    if u.scheme != 'https' or u.netloc != 'raw.githubusercontent.com' or u.query or u.fragment:
        raise ValueError(f'pins-url ({label})')
    sha = entry.get('sha256')
    if type(sha) is not str or not _ONLINE_PIN_SHA_RE.fullmatch(sha):
        raise ValueError(f'pins-digest ({label})')
    max_bytes = entry.get('maxBytes')
    # Reject bool (subclass of int) and float (including 1024.0 / 1e3) to match OnlinePins.java Long parsing.
    if type(max_bytes) is not int or max_bytes < 1 or max_bytes > ceiling:
        raise ValueError(f'pins-budget ({label})')

def validate_online_pins_bytes(raw_bytes, catalog_java=None):
    """Validate online-pins.json bytes with the same rules enforced on device by OnlinePins.java / HostActivity.java."""
    if not isinstance(raw_bytes, (bytes, bytearray)) or len(raw_bytes) == 0:
        raise ValueError('pins-empty')
    if len(raw_bytes) > MAX_ONLINE_PIN_BYTES:
        raise ValueError(f'size-limit: input exceeds {MAX_ONLINE_PIN_BYTES} bytes ({len(raw_bytes)})')
    try:
        raw_text = bytes(raw_bytes).decode('utf-8')
    except UnicodeDecodeError as e:
        raise ValueError('pins-json: invalid UTF-8') from e
    pins = parse_strict_pins_json(raw_text)
    if type(pins) is not dict or set(pins.keys()) != _ONLINE_PIN_ROOT_KEYS:
        raise ValueError('pins-shape: expected JSON object with exact keys revision, catalog, apks')
    rev = pins.get('revision')
    if type(rev) is not str or not _ONLINE_PIN_REV_RE.fullmatch(rev):
        raise ValueError('pins-revision')
    _check_online_pin_entry(pins.get('catalog'), rev, MAX_ONLINE_CATALOG_BYTES, 'catalog')
    apks = pins.get('apks')
    if type(apks) is not dict or len(apks) < 1 or len(apks) > MAX_ONLINE_PIN_APPS:
        raise ValueError('pins-apps-count')
    explicit_ids = _catalog_online_app_ids(catalog_java)
    for app_id, entry in apks.items():
        if type(app_id) is not str or (app_id not in explicit_ids and not _CATALOG_APP_RE.fullmatch(app_id)):
            raise ValueError(f'unknown-app ({app_id})')
        _check_online_pin_entry(entry, rev, MAX_ONLINE_APK_BYTES, app_id)
    serialized = json.dumps(pins, separators=(',', ':'))
    serialized_bytes = serialized.encode('utf-8')
    if len(serialized_bytes) > MAX_ONLINE_PIN_BYTES:
        raise ValueError(f'size-limit: serialized online-pins.json exceeds {MAX_ONLINE_PIN_BYTES} bytes ({len(serialized_bytes)})')
    return pins, serialized
def store_query_packages(pins=None):
    """Every package the Store may list, named in <queries> so the Store sees it whether or not it has a launcher
    activity (AWAI-3771): the ids written in Catalog.java, the local apps, the series table, and any online pins.
    Without this, a package with no MAIN/LAUNCHER activity looked not installed, and the Store's own downgrade and
    signer checks were skipped. QUERY_ALL_PACKAGES is not used."""
    ids = set(re.findall(r'"((?:network|app)\.[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)*)"',
                         (ROOT/'android/shared/src/network/awai/platform/Catalog.java').read_text()))
    ids.update('network.itonami.'+a['suffix'] for a in json.loads((ROOT/'android/local-apps.json').read_text())['apps'])
    ids.update(a['id'] for a in json.loads((ROOT/'store/catalog-source/series-apps.json').read_text())['apps'])
    if pins: ids.update(pins['apks'])
    for i in ids:
        if not re.fullmatch(r'[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+', i): raise SystemExit(f'not a package id for <queries>: {i}')
    return sorted(ids)
def host_libraries(online_store=False):
    """The pinned libraries of an app: AndroidX WebKit for every HostActivity app, the HTTP libraries only for the online Store."""
    vendor = ROOT / 'android/store/http-libs'
    pins = json.loads((vendor / 'SHA256.json').read_text(encoding='utf-8'))
    jars = [vendor / filename for filename in pins if online_store or filename.startswith('webkit-')]
    for library in jars:
        if not library.is_file() or digest(library) != pins[library.name]:
            raise SystemExit(f'pinned library missing or changed: {library.name}')
    return jars

def write_closed_qa_network_config(resources, tls_ca):
    (resources/'xml').mkdir(exist_ok=True)
    (resources/'raw').mkdir(exist_ok=True)
    shutil.copyfile(tls_ca, resources/'raw/closed_store_qa_ca.der')
    (resources/'xml/closed_store_qa.xml').write_text(
        '<network-security-config><domain-config cleartextTrafficPermitted="false">'
        f'<domain includeSubdomains="false">{CLOSED_QA_HOST}</domain>'
        '<trust-anchors><certificates src="@raw/closed_store_qa_ca"/></trust-anchors>'
        '</domain-config></network-security-config>', encoding='utf-8')

def write_vm_test_network_config(resources, tls_ca, host):
    """Trust of a disposable-VM Store in its throwaway repository host. A .test name never exists in public DNS."""
    if not re.fullmatch(r'[a-z0-9.-]+\.test', host or ''):
        raise ValueError('a VM test repository needs a host name below .test')
    (resources/'xml').mkdir(exist_ok=True)
    (resources/'raw').mkdir(exist_ok=True)
    shutil.copyfile(tls_ca, resources/'raw/vm_test_ca.pem')
    # Android 17 also asks for public transparency logs, which a throwaway CA cannot be in.
    (resources/'xml/vm_test_network.xml').write_text(
        '<network-security-config><domain-config cleartextTrafficPermitted="false">'
        f'<domain includeSubdomains="false">{host}</domain><certificateTransparency enabled="false"/>'
        '<trust-anchors><certificates src="@raw/vm_test_ca"/></trust-anchors>'
        '</domain-config></network-security-config>', encoding='utf-8')

def store_update_assets(base, expected_sha, expected_signer, version, tools):
    if digest(base) != expected_sha:
        raise ValueError("base Store APK SHA-256 differs")
    certs = run([tools/'apksigner', 'verify', '--print-certs', base], capture_output=True).stdout
    if re.findall(r'certificate SHA-256 digest: ([a-f0-9]{64})', certs) != [expected_signer]:
        raise ValueError("base Store APK signer differs")
    badging = run([tools/'aapt2', 'dump', 'badging', base], capture_output=True).stdout
    package = re.search(r"^package: name='network\.awai\.store' versionCode='(\d+)'", badging)
    if package is None or 'application-debuggable' in badging:
        raise ValueError("expected a non-debuggable production Store APK")
    if version <= int(package[1]):
        raise ValueError("Store update version must exceed the base version")

    names = ('catalog.json', 'catalog.sig', 'catalog-data.js', 'store-root.der', 'keys.txt', 'keys.sig')
    with zipfile.ZipFile(base) as archive:
        files = [member.filename.removeprefix('assets/') for member in archive.infolist()
                 if re.fullmatch(r'assets/packages/[a-z0-9][a-z0-9-]*\.apk', member.filename)]
        if len(set(files)) != len(files):
            raise ValueError("duplicate bundled Store APK")
        assets = {name: archive.read(f'assets/{name}') for name in (*names, *files)}
        online = archive.read('assets/online-pins.json')
        try:
            info = archive.getinfo('assets/fdroid-update.json')
        except KeyError:
            pass
        else:
            if info.file_size > 4096:
                raise ValueError('base Store repository configuration exceeds the byte limit')
            assets['fdroid-update.json'] = archive.read(info)
    return assets, online


BUILD_IDENTITY_SCHEMA = 'awai.android.build-identity.v1'
BUILD_IDENTITY_ASSET = 'build-identity.json'
def source_identity(root=ROOT, outputs=()):
    """codex:AWAI-4497 item 1301: the commit this build was made from, read from git, never from an operator.
    sourceTreeClean is false when tracked or untracked files differ from that commit (ignored files excepted), so the
    commit alone would not describe the APK; a device preflight refuses such an APK. Outside git both are unknown.
    `outputs` are this build's own output directories; when they lie inside the checkout they are not source. Neither
    is .agent-output, the checkout's scratch directory, where the ClojureScript step writes even with another --out."""
    root = pathlib.Path(root).resolve()
    excludes = [':(exclude).agent-output']
    for output in outputs:
        try:
            rel = pathlib.Path(output).resolve().relative_to(root)
        except ValueError:
            continue
        if str(rel) not in ('', '.'):
            excludes.append(f':(exclude){rel.as_posix()}')
    try:
        commit = subprocess.run(['git', '-C', str(root), 'rev-parse', 'HEAD'], check=True, text=True, capture_output=True).stdout.strip()
        status = subprocess.run(['git', '-C', str(root), 'status', '--porcelain', '--', '.', *excludes], check=True, text=True, capture_output=True).stdout
    except (OSError, subprocess.CalledProcessError):
        return {'sourceCommit': None, 'sourceTreeClean': False}
    if not re.fullmatch(r'[0-9a-f]{40}', commit):
        return {'sourceCommit': None, 'sourceTreeClean': False}
    return {'sourceCommit': commit, 'sourceTreeClean': status.strip() == ''}
def build_identity(pkg, version, identity):
    """The assets/build-identity.json record. A device reads it with `pm path` and `unzip -p` (both read-only)."""
    return {'schema': BUILD_IDENTITY_SCHEMA, 'package': pkg, 'versionCode': version,
            'sourceCommit': identity['sourceCommit'], 'sourceTreeClean': identity['sourceTreeClean']}
KNOWN_DEBUG_SIGNER = "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
def validate_publisher_pin(value, label='--burauza-signer-sha256'):
    pin = (value or '').strip().replace(':', '').lower()
    if (not re.fullmatch(r'[0-9a-f]{64}', pin)
            or pin in ('0' * 64, 'f' * 64, KNOWN_DEBUG_SIGNER)):
        raise ValueError(f'{label}: expected a 64-hex non-debug publisher certificate SHA-256')
    return pin
def manifest(pkg, activity, version, kind, online=False, debuggable=True, query_packages=(), fdroid=False, burauza_signer_sha256=None, vm_test=False):
    perms = ''
    extra = ''
    home = ''
    if kind == 'home':
        perms = '<uses-permission android:name="network.awai.permission.READ_AGENDA"/><uses-permission android:name="android.permission.SET_WALLPAPER"/><uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/><uses-permission android:name="android.permission.INTERNET"/>'
        perms += ('<uses-permission android:name="android.permission.HIDE_OVERLAY_WINDOWS"/>'
                  '<permission android:name="network.awai.permission.ACCOUNT_ELIGIBILITY" android:protectionLevel="signature"/>'
                  '<permission android:name="network.awai.permission.HOST_ACCOUNT" android:protectionLevel="signature"/>')
        perms += '<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED"/>'
        # AWAI-4342: find and pair a device on the same network. Android asks the person the first time.
        perms += '<uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK"/>'
        extra = ('<service android:name="network.awai.home.LauncherWatchJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false"/>'
                 '<activity android:name="network.awai.home.AppearanceActivity" android:exported="false" android:label="@string/home_appearance_title"/>'
                 '<activity android:name="network.awai.home.AccountBrokerActivity" android:exported="true" android:excludeFromRecents="true" android:label="@string/home_account_title"/>'
                 '<provider android:name="network.awai.home.HostAccountProvider" android:authorities="network.awai.home.account" android:exported="true" android:permission="network.awai.permission.HOST_ACCOUNT"/>'
                 '<provider android:name="network.awai.home.AccountEligibilityProvider" android:authorities="network.awai.home.eligibility" android:exported="true" android:permission="network.awai.permission.ACCOUNT_ELIGIBILITY"/>'
                 '<provider android:name="network.awai.home.LaunchRuleProvider" android:authorities="network.awai.home.launch" android:exported="true" android:permission="android.permission.MANAGE_ACTIVITY_TASKS"/>')
        # AWAI-4094: the platform has no default-HOME config (roles.xml gives HOME no
        # defaultHolders), so RoleControllerServiceImpl falls back to the unique
        # highest-priority HOME filter (HomeRoleBehavior.getFallbackHolderAsUser), and
        # ComputerEngine.getDefaultHomeActivity uses the same rule. Home is a normal
        # `product/app` APK, not a privileged module, and ComponentResolver.adjustPriority
        # caps every non-privileged filter at >0 back to 0 (pinned frameworks/base
        # 0a607d06, services/core/java/com/android/server/pm/resolution/ComponentResolver.java:
        # 493-515), so a priority here would only tie Launcher3. Home keeps 0;
        # patches/launcher3-home-priority-fallback.patch lowers Launcher3 to -1. Order on a
        # fresh /data: setup wizard 9 > Awai Home 0 > Launcher3 -1 > Settings FallbackHome
        # -1000. See android/desktop/pc-ab-device/home-default-20261125.md.
        home = '<intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.HOME"/><category android:name="android.intent.category.DEFAULT"/></intent-filter>'
    if kind == 'store':
        perms = '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/><uses-permission android:name="android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION"/>' + ('<uses-permission android:name="android.permission.INTERNET"/><uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/><uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED"/><uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>' if online else '')
        extra = '<receiver android:name="network.awai.platform.InstallReceiver" android:exported="false"/>' + ('<service android:name="network.awai.platform.AutoUpdateJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false"/>' if online else '')
        if fdroid and not online:
            perms += '<uses-permission android:name="android.permission.INTERNET"/>'
    if kind == 'yotei':
        perms = '<permission android:name="network.awai.permission.READ_AGENDA" android:protectionLevel="signature"/>'
        extra = '<provider android:name="network.itonami.yotei.AgendaProvider" android:authorities="network.itonami.yotei.agenda" android:exported="true" android:readPermission="network.awai.permission.READ_AGENDA" android:writePermission="network.awai.permission.READ_AGENDA"/>'
    if kind == 'torihiki':
        perms = '<uses-permission android:name="android.permission.INTERNET"/>'
    eligibility_query = ''
    if kind in ('store', 'torihiki'):
        perms += '<uses-permission android:name="network.awai.permission.ACCOUNT_ELIGIBILITY"/>'
        eligibility_query = '<provider android:authorities="network.awai.home.eligibility"/>'
    theme='AwaiHomeTheme' if kind=='home' else 'AwaiTheme'
    appicon = {
        'home': '@drawable/awai_mark',
        'store': '@mipmap/ic_launcher',
        'yotei': '@drawable/yotei_crest',
        'torihiki': '@drawable/torihiki_crest',
    }.get(kind, '@android:drawable/ic_menu_today')
    round_icon = {
        'store': ' android:roundIcon="@mipmap/ic_launcher_round"',
        'yotei': ' android:roundIcon="@drawable/yotei_crest_round"',
    }.get(kind, '')
    title={'home':'Awai Home','store':'@string/store_app_name','yotei':'Yotei','torihiki':'Torihiki'}[kind]
    known={'network.awai.drive','network.awai.hozon','network.awai.yataverse','network.itonami.yotei','network.awai.yotei','network.itonami.torihiki','network.awai.store'}
    if kind == 'store':
        query_packages = (*query_packages, 'network.awai.installer')
        if pkg == 'network.awai.store':
            query_packages = (*query_packages, 'network.awai.home')
            extra += '<provider android:name="network.awai.platform.StorePagesProvider" android:authorities="network.awai.store.mcp" android:exported="true"/>'
            extra += '<provider android:name="network.awai.platform.ScreenProvider" android:authorities="network.awai.store.mcp.screen" android:exported="true"><meta-data android:name="network.awai.screen.sequence" android:value="1"/><meta-data android:name="network.awai.screen.edge" android:value="1"/></provider>'
    if kind == 'home':
        # AWAI-4349 item 1328: setup's Agent access step and its summary row open the consent screen.
        # AWAI-4593 / AWAI-4683: query Burauza so HostActivity.openAccountLink can verify its signer.
        query_packages = (*query_packages, 'network.awai.agentaccess', 'network.itonami.app', 'network.awai.murakumo', 'network.awai.burauza')
        if burauza_signer_sha256 is not None:
            pin = validate_publisher_pin(burauza_signer_sha256)
            extra += f'<meta-data android:name="network.awai.burauza.signer_sha256" android:value="{pin}"/>'
    listed=''.join(f'<package android:name="{p}"/>' for p in query_packages if p not in known)
    application = ' android:name="network.awai.platform.StoreOnlineApplication"' if kind == 'store' and online else ''
    if pkg == CLOSED_QA_PACKAGE:
        if kind != 'store' or not online or not debuggable:
            raise ValueError('the closed QA Store must be debuggable and online')
        application += ' android:networkSecurityConfig="@xml/closed_store_qa"'
        title += '（閉域 QA）'
    if vm_test:
        if kind != 'store' or not debuggable:
            raise ValueError('a VM test Store must be debuggable')
        application += ' android:networkSecurityConfig="@xml/vm_test_network"'
        title = 'VM test Store'
    # AWAI-4358 D20/D21: rotating, resizing or plugging a keyboard in recreated the activity, which reloaded the page
    # and dropped the route, search text, focus, an open form and Store's activity-held state (an install or a catalog
    # confirmation in progress). Every HostActivity app keeps its WebView instead; the page's layout follows the
    # viewport and HostActivity.onConfigurationChanged re-renders. AWAI-4358 D61: a system dark-theme switch (uiMode)
    # recreated the activity too, so Torihiki went back to Trade and Yotei lost an open form with its draft;
    # onConfigurationChanged now re-applies the system bars and the frame background that onCreate reads from uiMode.
    # AWAI-4358 D78: a system language change recreated the activity too, so a keyboard user came back from Settings
    # to All apps with focus on <body> (and Yotei would lose an open form). The page takes its locale from each
    # snapshot, so locale and layoutDirection are handled now; onConfigurationChanged drops the cached app labels.
    # fontScale still recreates the activity because the host reads it in onCreate.
    keep = ' android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboard|keyboardHidden|navigation|uiMode|locale|layoutDirection"'
    return f'''<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="{pkg}" android:versionCode="{version}" android:versionName="0.1.{version-1}">
      <uses-sdk android:minSdkVersion="33" android:targetSdkVersion="37"/>{perms}
      <queries><intent><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent>
      <intent><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.APP_BROWSER"/></intent>
      <intent><action android:name="android.intent.action.DIAL"/></intent><intent><action android:name="android.media.action.STILL_IMAGE_CAMERA"/></intent>
      <package android:name="network.awai.drive"/><package android:name="network.awai.hozon"/><package android:name="network.awai.yataverse"/><package android:name="network.itonami.yotei"/><package android:name="network.awai.yotei"/><package android:name="network.itonami.torihiki"/><package android:name="network.awai.store"/>{listed}<provider android:authorities="network.itonami.yotei.agenda"/><provider android:authorities="network.awai.yotei.agenda"/>{eligibility_query}</queries>
      <application{application} android:theme="@style/{theme}" android:label="{title}" android:icon="{appicon}"{round_icon} android:allowBackup="false" android:usesCleartextTraffic="false" android:debuggable="{str(debuggable).lower()}" android:enableOnBackInvokedCallback="true">
      <activity android:name="{activity}" android:exported="true" android:launchMode="singleTask" android:windowSoftInputMode="adjustResize"{keep}>
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>{home}</activity>{extra}</application></manifest>'''

def admit_yotei(tools, fp, source, staged, handover):
    """Admit an app-yotei APK (codex:awai-app-android-pkg-wamei): exact package, the development identity as the single
    signer, no INTERNET, and the package-handover wiring of its role. Returns (versionCode, versionName)."""
    package = 'network.itonami.yotei' if handover else 'network.awai.yotei'
    shutil.copyfile(source, staged)
    signer = run([tools/'apksigner','verify','--print-certs',staged],capture_output=True).stdout
    if [l.rsplit(' ',1)[-1] for l in signer.splitlines() if 'certificate SHA-256 digest:' in l] != [fp]:
        raise SystemExit(f'{package} APK signer does not match the development identity')
    badging = run([tools/'aapt2','dump','badging',staged],capture_output=True).stdout
    m = re.fullmatch(r"package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'.*", badging.splitlines()[0])
    if not m or m.group(1) != package:
        raise SystemExit(f'Yotei APK package is not {package}')
    if "uses-permission: name='android.permission.INTERNET'" in badging:
        raise SystemExit(f'{package} APK requests INTERNET')
    manifest = run([tools/'aapt2','dump','xmltree','--file','AndroidManifest.xml',staged],capture_output=True).stdout
    need = ['"network.awai.permission.PACKAGE_HANDOVER"', f'"{package}.agenda"']
    if handover: need.append('"network.itonami.yotei.handover"')
    if any(n not in manifest for n in need):
        raise SystemExit(f'{package} APK lacks the package-handover wiring')
    if staged.stat().st_size > 40*1024*1024:
        raise SystemExit(f'{package} APK exceeds 40 MiB')
    return int(m.group(2)), m.group(3)

def validate_itonami_qa_args(ap, args):
    if not (args.store_only and args.itonami_apk and args.store_package=='network.awai.store'):
        ap.error('--qa-itonami-only requires --store-only, --itonami-apk and network.awai.store')
    if not re.fullmatch(r'[a-f0-9]{64}',args.qa_itonami_sha256 or ''):
        ap.error('--qa-itonami-only requires --qa-itonami-sha256 for the signed Itonami input')
    extra_inputs=('release', 'home_only', 'unsigned_home', 'online_pins', 'dapp_distribution',
                  'unsigned_store_update', 'store_base_sha256', 'store_base_signer_sha256', 'fdroid_update_config',
                  'bundle_registry_assoc', 'local_apps_dir', 'torihiki_bot_apk', 'tabi_mikake_apk',
                  'deai_apk', 'hiring_apk', 'kumade_apk', 'payment_drafts_apk', 'securities_drafts_apk',
                  'agent_trace_apk', 'agent_trace_online', 'agent_trace_sha256')
    if any(getattr(args, name) for name in extra_inputs):
        ap.error('--qa-itonami-only accepts only an offline Store with the Itonami APK')
    if not (args.keystore_pass_env and args.catalog_keystore and args.catalog_key_alias and args.catalog_pass_env and args.key_list):
        ap.error('--qa-itonami-only requires explicit QA APK and catalog signing inputs and --key-list')
    if (args.keystore.resolve()==DEBUG_KEYSTORE.resolve()
            or any(path.resolve().is_relative_to(DEV_KEY_DIR.resolve()) for path in (args.keystore,args.catalog_keystore))):
        ap.error('--qa-itonami-only requires dedicated QA signing inputs')
    if args.out.resolve()==DEFAULT_OUTPUT.resolve() or (args.out.exists() and any(args.out.iterdir())):
        ap.error('--qa-itonami-only requires a separate empty --out')


def default_java():
    """The JDK of the Mac (Homebrew), else the one on the path of the Linux build host."""
    mac = pathlib.Path('/opt/homebrew/opt/openjdk/bin')
    javac = None if mac.is_dir() else shutil.which('javac')
    return pathlib.Path(javac).parent if javac else mac


def catalog_end(now, chosen, key_list_end):
    """30 days unless an end was given. The Store refuses every catalog after its key list ended, so no end is later."""
    end = now + 30 * 86400 if chosen is None else chosen
    if not now < end <= key_list_end:
        raise SystemExit(f'the catalog must end in the future and not after the key list ({key_list_end})')
    return end


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--version',type=int,default=1);ap.add_argument('--sdk',type=pathlib.Path,default=pathlib.Path.home()/'Library/Android/sdk');ap.add_argument('--java',type=pathlib.Path,default=default_java());ap.add_argument('--out',type=pathlib.Path,default=ROOT/'.agent-output/android');ap.add_argument('--skip-cljs',action='store_true');ap.add_argument('--online-pins',type=pathlib.Path);ap.add_argument('--catalog-revision',type=int,default=None);ap.add_argument('--itonami-apk',type=pathlib.Path,default=None);ap.add_argument('--torihiki-bot-apk',type=pathlib.Path,default=None);ap.add_argument('--yotei-apk',type=pathlib.Path,default=None,help='network.awai.yotei APK from network-awai/app-yotei');ap.add_argument('--yotei-handover-apk',type=pathlib.Path,default=None,help='final network.itonami.yotei handover APK from network-awai/app-yotei (AWAI_PACKAGE_ROLE=legacy)');ap.add_argument('--in-repo-yotei',action='store_true',help='development only: bundle the in-repo android/yotei build instead of the app-yotei APKs');ap.add_argument('--tabi-mikake-apk',type=pathlib.Path,default=None);ap.add_argument('--deai-apk',type=pathlib.Path,default=None);ap.add_argument('--hiring-apk',type=pathlib.Path,default=None);ap.add_argument('--kumade-apk',type=pathlib.Path,default=None);ap.add_argument('--payment-drafts-apk',type=pathlib.Path,default=None, help='Development-signed Tauri APK from apps/payment-drafts (AWAI-3157/3159)');ap.add_argument('--securities-drafts-apk',type=pathlib.Path,default=None, help='Development-signed Tauri APK from apps/securities-drafts (AWAI-3158/3159)');ap.add_argument('--local-apps-dir',type=pathlib.Path,default=None);ap.add_argument('--home-only',action='store_true')
    ap.add_argument('--fdroid-update-config', type=pathlib.Path,
                    help='Public Awai Store HTTPS repository and Android installer trust pins')
    ap.add_argument('--age-classes', type=pathlib.Path, help='Table of approved age classes for a debuggable Home with a throwaway key list')
    ap.add_argument('--vm-tls-ca', type=pathlib.Path,
                    help='PEM CA of a throwaway app repository below .test, for a debuggable Store with a test key list on a disposable VM')
    ap.add_argument('--agent-trace-apk', type=pathlib.Path, help='Development-signed APK from app-itonami-agent-trace')
    ap.add_argument('--agent-trace-online', action='store_true', help='Admit the feed-enabled agent trace APK with INTERNET')
    ap.add_argument('--agent-trace-sha256', help='Expected SHA-256 from the source app build receipt')
    ap.add_argument('--bundle-registry-assoc', action='store_true', help='Bundle the pinned release-signed Registry Assoc APK')
    ap.add_argument('--approved-yotei', action='append', default=[], metavar='SHA256=APK',
                    help='Pin an already approved offline Yotei APK without changing its signer')
    ap.add_argument('--unsigned-home', action='store_true', help='Build a non-debuggable Home APK for a separate APK signing service')
    ap.add_argument('--burauza-signer-sha256', default=None,
                    help='Optional pinned Burauza publisher certificate SHA-256 for AwaiHome openAccountLink routing')
    ap.add_argument('--setup-engine', choices=['react', 'legacy'], default='react',
                    help='Explicit Home setup implementation: react (agent-home bundle, default) or legacy (setup.js)')
    ap.add_argument('--unsigned-store-update', type=pathlib.Path,
                    help='prepare an unsigned Store update using the trusted assets from this signed base Store APK')
    ap.add_argument('--refresh-catalog-keychain', action='store_true',
                    help='with --unsigned-store-update, re-sign a renewed catalog (revision=max(base+1,version), +30d) using the sequence-3 keychain catalog key')
    ap.add_argument('--catalog-expires-at', type=int, default=None, metavar='UNIX_SECONDS',
                    help='with --refresh-catalog-keychain, the end of the catalog instead of +30d; not after the end of the key list (AWAI-4412)')
    ap.add_argument('--store-base-sha256')
    ap.add_argument('--store-base-signer-sha256')
    ap.add_argument('--dapp-distribution', type=pathlib.Path)
    ap.add_argument('--store-package', choices=['network.awai.store','network.awai.store.p2p.preview',CLOSED_QA_PACKAGE], default='network.awai.store')
    ap.add_argument('--store-only', action='store_true')
    ap.add_argument('--closed-qa-tls-ca', type=pathlib.Path, help='approved DER HTTPS CA certificate for the closed QA Store')
    ap.add_argument('--closed-qa-root-sha256', help='approved SHA-256 of the closed QA Store key-list root SPKI')
    ap.add_argument('--qa-itonami-only', action='store_true', help='offline QA Store bundling only signed Itonami v1000 or v1002')
    ap.add_argument('--qa-itonami-sha256', help='expected SHA-256 of the signed QA Itonami APK')
    # AWAI-3761: the signing identity. The defaults are the local Android debug identity, as before.
    ap.add_argument('--keystore', type=pathlib.Path, default=DEBUG_KEYSTORE, help='JKS or PKCS12 keystore that signs the APKs and the catalog')
    ap.add_argument('--key-alias', default='androiddebugkey')
    ap.add_argument('--keystore-pass-env', help='name of the environment variable that holds the keystore and key password; the value is never put on a command line or in a report')
    ap.add_argument('--release', action='store_true', help='non-debuggable APKs signed by --keystore; refuses the Android debug identity')
    # AWAI-3775: the Store trusts a root and a root-signed key list; the catalog is signed by a listed catalog key,
    # not by the APK key. Without --key-list the Store pins the APK key for both, as before.
    ap.add_argument('--key-list', type=pathlib.Path, help='directory with store-root.der, keys.txt and keys.sig (the key-list.sign script spec of android/desktop/pc-ab-device/osdk/sign-publish.mts)')
    ap.add_argument('--catalog-keychain', help='label of a catalog key in the host keychain listed in --key-list '
                    '(default without --catalog-keystore: the published catalog key, android/store_keychain.py)')
    ap.add_argument('--catalog-keystore', type=pathlib.Path, help='keystore of a catalog key listed in --key-list (test lists)')
    ap.add_argument('--catalog-key-alias')
    ap.add_argument('--catalog-pass-env', help='name of the environment variable that holds the catalog keystore password')
    args=ap.parse_args()
    closed_qa = args.store_package == CLOSED_QA_PACKAGE
    if (args.yotei_apk is None) != (args.yotei_handover_apk is None):
        ap.error('--yotei-apk and --yotei-handover-apk are given together')
    if args.yotei_apk is not None and args.in_repo_yotei:
        ap.error('--in-repo-yotei cannot be combined with the app-yotei APKs')
    if closed_qa:
        if not args.store_only or args.release or args.online_pins:
            ap.error('closed QA requires --store-only with no --release or public --online-pins')
        if any((args.itonami_apk, args.torihiki_bot_apk, args.tabi_mikake_apk, args.deai_apk, args.hiring_apk,
                args.kumade_apk, args.payment_drafts_apk, args.securities_drafts_apk, args.local_apps_dir,
                args.agent_trace_apk, args.bundle_registry_assoc, args.dapp_distribution,
                args.qa_itonami_only, args.unsigned_store_update, args.fdroid_update_config)):
            ap.error('closed QA bundles only its Yotei fixture')
        if not (args.key_list and args.catalog_keystore and args.keystore_pass_env
                and args.keystore.resolve() != DEBUG_KEYSTORE.resolve()):
            ap.error('closed QA requires explicit, dedicated APK, catalog and key-list inputs')
        if not (args.closed_qa_tls_ca and re.fullmatch(r'[a-f0-9]{64}', args.closed_qa_root_sha256 or '')):
            ap.error('closed QA requires --closed-qa-tls-ca and --closed-qa-root-sha256')
        if args.out.exists() and any(args.out.iterdir()):
            ap.error('closed QA requires an empty output directory')
        if not args.closed_qa_tls_ca.is_file() or not 0 < args.closed_qa_tls_ca.stat().st_size <= 16384:
            ap.error('closed QA TLS CA must be a DER certificate of at most 16384 bytes')
        details = run(['openssl', 'x509', '-inform', 'DER', '-in', args.closed_qa_tls_ca, '-noout', '-text'],
                      capture_output=True).stdout
        if not re.search(r'X509v3 Basic Constraints:(?: critical)?\s+CA:TRUE\b', details):
            ap.error('closed QA TLS certificate is not a CA')
        tls_public_key = run(['openssl', 'x509', '-inform', 'DER', '-in', args.closed_qa_tls_ca,
                              '-noout', '-pubkey'], capture_output=True).stdout
        tls_spki = base64.b64decode(''.join(tls_public_key.strip().splitlines()[1:-1]), validate=True)
        if hashlib.sha256(tls_spki).hexdigest() == args.closed_qa_root_sha256:
            ap.error('closed QA HTTPS CA and Store root must use different keys')
    elif args.closed_qa_tls_ca or args.closed_qa_root_sha256:
        ap.error('closed QA trust inputs require the closed QA Store package')
    if args.qa_itonami_only:
        validate_itonami_qa_args(ap,args)
    elif args.qa_itonami_sha256 is not None:
        ap.error('--qa-itonami-sha256 requires --qa-itonami-only')
    if args.dapp_distribution and (args.online_pins or args.store_package != 'network.awai.store.p2p.preview'):
        ap.error('dapp bundle requires the isolated offline preview Store')
    if args.store_only and (args.home_only or args.unsigned_home):
        ap.error('--store-only cannot build Home')
    if args.unsigned_home:
        args.home_only = True
        if args.out.exists() and any(args.out.iterdir()):
            ap.error('--unsigned-home requires an empty output directory')
    if args.unsigned_store_update:
        if (args.release or args.home_only or args.online_pins or args.store_package != 'network.awai.store'
                or args.key_list or args.catalog_keystore or args.catalog_key_alias or args.catalog_pass_env
                or args.catalog_revision is not None):
            ap.error('--unsigned-store-update reuses the production base Store trust and online pins')
        if not all(re.fullmatch(r'[a-f0-9]{64}', pin or '') for pin in
                   (args.store_base_sha256, args.store_base_signer_sha256)):
            ap.error('--unsigned-store-update requires the base APK and signer SHA-256 pins')
        if args.out.exists() and any(args.out.iterdir()):
            ap.error('--unsigned-store-update requires an empty output directory')
    elif args.store_base_sha256 or args.store_base_signer_sha256:
        ap.error('base Store pins require --unsigned-store-update')
    elif args.refresh_catalog_keychain:
        ap.error('--refresh-catalog-keychain requires --unsigned-store-update')
    if args.catalog_expires_at is not None and not args.refresh_catalog_keychain:
        ap.error('--catalog-expires-at requires --refresh-catalog-keychain')
    unsigned_output = args.unsigned_home or args.unsigned_store_update is not None
    if bool(args.agent_trace_apk) != bool(args.agent_trace_sha256):
        ap.error('--agent-trace-apk and --agent-trace-sha256 must be supplied together')
    if args.agent_trace_online and not args.agent_trace_apk:
        ap.error('--agent-trace-online requires an agent trace APK')
    if args.agent_trace_sha256 and not re.fullmatch(r'[a-f0-9]{64}', args.agent_trace_sha256):
        ap.error('--agent-trace-sha256 requires a lowercase SHA-256 digest')
    if args.catalog_revision is not None and args.catalog_revision<1:raise SystemExit('positive catalog revision required')
    if args.version<1:raise SystemExit('positive version required')
    pins_online, pins_serialized = (None, OFFLINE_PINS)
    if args.online_pins:
        try:
            pins_online, pins_serialized = validate_online_pins_bytes(args.online_pins.read_bytes())
        except (OSError, ValueError) as exc:
            raise SystemExit(f'invalid --online-pins ({args.online_pins}): {exc}')
    out=args.out.resolve();out.mkdir(parents=True,exist_ok=True);tools=args.sdk/'build-tools/36.1.0';jar=args.sdk/'platforms/android-37.0/android.jar'
    if args.unsigned_store_update:
        try:
            inherited_store_assets, inherited_online_pins = store_update_assets(
                args.unsigned_store_update, args.store_base_sha256, args.store_base_signer_sha256, args.version, tools)
            if inherited_online_pins.strip() not in OFFLINE_PINS_BYTES:
                pins_online, pins_serialized = validate_online_pins_bytes(inherited_online_pins)
        except (OSError, ValueError, KeyError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
            ap.error(f'cannot prepare Store update: {error}')
    key=args.keystore
    if args.keystore_pass_env is not None and not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', args.keystore_pass_env):
        ap.error('--keystore-pass-env takes the name of an environment variable')
    if args.keystore_pass_env and not os.environ.get(args.keystore_pass_env):
        ap.error(f'environment variable {args.keystore_pass_env} is not set')
    if args.release:
        if args.unsigned_home: ap.error('--release signs the APKs; --unsigned-home leaves Home unsigned')
        if not args.keystore_pass_env or key.resolve()==DEBUG_KEYSTORE.resolve() or args.key_alias=='androiddebugkey':
            ap.error('--release requires --keystore, --key-alias and --keystore-pass-env for a key other than the Android debug identity')
    # apksigner and SignCatalog read the password from the environment themselves.
    ks_pass=['env:'+args.keystore_pass_env] if args.keystore_pass_env else ['pass:android']
    sign_catalog_key=[key,args.key_alias]+([args.keystore_pass_env] if args.keystore_pass_env else [])
    def apk_key_sign(data,key_out,sig_out,**kw):
        return run([args.java/'java','-cp',out,'SignCatalog',key,data,key_out,sig_out,*sign_catalog_key[1:]],**kw)
    # AWAI-3775: the Store trusts a root and a root-signed key list, and the bundled catalog is signed by a listed
    # catalog key, never by the APK key. Defaults: the published development list (store/keys/store-root.der and
    # store/latest/keys-envelope.json) and the development catalog key in the host keychain (key list sequence 3).
    if not unsigned_output:
        if not args.key_list:
            args.key_list=out/'key-list';args.key_list.mkdir(exist_ok=True)
            shutil.copyfile(ROOT/'store/keys/store-root.der',args.key_list/'store-root.der')
            published=json.loads((ROOT/'store/latest/keys-envelope.json').read_text())
            (args.key_list/'keys.txt').write_bytes(published['raw'].encode('ascii'))
            (args.key_list/'keys.sig').write_bytes(base64.b64decode(published['signature']))
        if args.catalog_keychain and args.catalog_keystore:ap.error('give either --catalog-keychain or --catalog-keystore')
        if not args.catalog_keystore:
            if args.catalog_key_alias or args.catalog_pass_env:ap.error('--catalog-key-alias and --catalog-pass-env need --catalog-keystore')
            if closed_qa or args.qa_itonami_only:ap.error('closed QA and --qa-itonami-only sign with an explicit --catalog-keystore')
            # The published catalog key stays in the host keychain; only its public key and signatures come out.
            args.catalog_keychain=store_keychain.label(args.catalog_keychain or store_keychain.DEFAULT_LABELS['catalog'])
        else:
            if args.catalog_keystore.resolve().is_relative_to(DEV_KEY_DIR.resolve()):
                ap.error(f'the p12 files in {DEV_KEY_DIR} are retired (key list sequence 3); the catalog key is in the host keychain')
            if not (args.catalog_key_alias and args.catalog_pass_env):
                ap.error('--catalog-keystore needs --catalog-key-alias and --catalog-pass-env')
            if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', args.catalog_pass_env) or not os.environ.get(args.catalog_pass_env):
                ap.error('--catalog-pass-env takes the name of a set environment variable')
            if args.catalog_keystore.resolve()==key.resolve() and args.catalog_key_alias==args.key_alias:
                ap.error('the catalog key must not be the APK signing key')
        # The key list is verified through the OSDK Function key-list.verify (item 1336), which returns the verifier stdout.
        key_list=json.loads(run(['node',ROOT/'android/desktop/pc-ab-device/osdk/sign-publish.mts','function','script','--spec','key-list.verify','--','--dir',args.key_list],capture_output=True).stdout)
        if closed_qa:
            development_root = digest(ROOT/'store/keys/store-root.der')
            if key_list['root'] != args.closed_qa_root_sha256 or key_list['root'] in (development_root, PRODUCTION_STORE_ROOT):
                ap.error('closed QA requires its pinned root, distinct from development and production')
        def catalog_sign(data,key_out,sig_out,**kw):
            if args.catalog_keychain:return store_keychain.sign(args.catalog_keychain,data,key_out,sig_out)
            return run([args.java/'java','-cp',out,'SignCatalog',args.catalog_keystore,data,key_out,sig_out,args.catalog_key_alias,args.catalog_pass_env],**kw)
    fdroid_config = inherited_store_assets.get('fdroid-update.json') if args.unsigned_store_update else None
    if args.fdroid_update_config or fdroid_config is not None:
        if args.home_only or args.store_package != 'network.awai.store':
            ap.error('--fdroid-update-config requires a network.awai.store build')
        try:
            if args.fdroid_update_config:
                fdroid_config = args.fdroid_update_config.read_bytes()
            if len(fdroid_config) > 4096:
                raise ValueError('file exceeds 4096 bytes')
            value = json.loads(fdroid_config)
            if set(value) != {'repository', 'repositorySha256', 'installerSha256',
                              'earliestTimestampMs', 'latestTimestampMs'}:
                raise ValueError('unexpected fields')
            url = urllib.parse.urlsplit(value['repository'])
            if (url.scheme != 'https' or not url.hostname or url.port is not None
                    or url.username is not None or url.query or url.fragment
                    or not re.fullmatch(r'(/[A-Za-z0-9_-]+)+/', url.path)):
                raise ValueError('expected an HTTPS repository directory')
            if not all(re.fullmatch(r'[0-9a-f]{64}', value[k]) for k in ('repositorySha256', 'installerSha256')):
                raise ValueError('expected SHA-256 certificate pins')
            first, last = value['earliestTimestampMs'], value['latestTimestampMs']
            if type(first) is not int or type(last) is not int or not 0 < first <= last < 2**63:
                raise ValueError('invalid timestamp window')
        except (OSError, ValueError, KeyError, TypeError) as invalid:
            ap.error(f'--fdroid-update-config: {invalid}')
    if args.age_classes and (args.release or unsigned_output or not args.home_only
            or key_list['root'] in (digest(ROOT/'store/keys/store-root.der'), PRODUCTION_STORE_ROOT)):
        ap.error('--age-classes is for a debuggable --home-only build with a throwaway key list')
    if args.vm_tls_ca:
        if args.release or unsigned_output or not args.store_only or fdroid_config is None:
            ap.error('--vm-tls-ca is for a debuggable --store-only build with --fdroid-update-config')
        if key_list['root'] in (digest(ROOT/'store/keys/store-root.der'), PRODUCTION_STORE_ROOT):
            ap.error('--vm-tls-ca requires a throwaway key list, not the development or production root')
        if not (urllib.parse.urlsplit(json.loads(fdroid_config)['repository']).hostname or '').endswith('.test'):
            ap.error('--vm-tls-ca requires a repository host below .test')
        if not args.vm_tls_ca.is_file() or not 0 < args.vm_tls_ca.stat().st_size <= 16384:
            ap.error('--vm-tls-ca must be a PEM certificate of at most 16384 bytes')
    required=[jar,tools/'aapt2',tools/'d8',tools/'zipalign',args.java/'javac']
    if not args.home_only:
        required.extend([tools/'aidl', jar.parent/'framework.aidl'])
    if not unsigned_output:
        required.extend([tools/'apksigner',key])
    for f in required:
        if not f.is_file():raise SystemExit(f'missing build prerequisite: {f}')
    if not args.skip_cljs:run(['clojure','-M:build'],cwd=ROOT/'android/client')
    if not (ROOT/'otehon/shell/node_modules/esbuild').is_dir():raise SystemExit('missing build prerequisite: run `npm ci` in otehon/shell (esbuild for the identity bundle)')
    generated=out/'generated';generated.mkdir(exist_ok=True)
    run(['node',ROOT/'android/build-identity.mts',generated],cwd=ROOT)
    # Agent home v1 (AWAI-4357): React + @osdk/react bundle, Home APK only. Needs `pnpm install` in android/agent-home.
    if not (ROOT/'android/agent-home/node_modules/@osdk/react').is_dir():raise SystemExit('missing build prerequisite: run `pnpm install` in android/agent-home')
    run(['node',ROOT/'android/agent-home/build.mts',generated],cwd=ROOT)
    if not (ROOT/'android/client/generated/domain.js').is_file():raise SystemExit('shared CLJS domain is not built')
    run(['bb','-cp','android/contracts/src','android/contracts/export.clj',out/'shared.json'],cwd=ROOT)
    common=json.loads((out/'shared.json').read_text());assets=out/'web';assets.mkdir(exist_ok=True)
    for name in ['index.html','client.css','client.js','store-ux.js','online.js','key-list.js','setup.js','setup.css','torihiki.js']:shutil.copyfile(ROOT/'android/client'/name,assets/name)
    shutil.copytree(ROOT/'android/client/assets',assets/'assets',dirs_exist_ok=True)
    shutil.copyfile(ROOT/'android/client/generated/domain.js',assets/'domain.js')
    shutil.copyfile(generated/'identity.js',assets/'identity.js')
    shutil.copyfile(generated/'handover.js',assets/'handover.js')
    shutil.copyfile(ROOT/'android/client/account-broker.html',assets/'account-broker.html')
    shutil.copyfile(generated/'account-broker.js',assets/'account-broker.js')
    pins=json.loads((ROOT/'otehon/shell/vendor/PINS.json').read_text());runtime=ROOT/'otehon/shell/vendor/kotoba-client-runtime.js'
    if digest(runtime)!=pins['files']['kotoba-client-runtime.js']:raise SystemExit('canonical runtime pin drift')
    shutil.copyfile(runtime,assets/'runtime.js')
    consent=ROOT/'otehon/shell/vendor/kotoba-client-consent.css'
    if digest(consent)!=pins['files']['kotoba-client-consent.css']:raise SystemExit('canonical consent CSS pin drift')
    shutil.copyfile(consent,assets/'runtime-consent.css')
    (assets/'online-pins.json').write_bytes(
        inherited_online_pins if args.unsigned_store_update else pins_serialized.encode('utf-8')
    )
    (assets/'online-data.js').write_text('window.ItonamiOnlinePins='+pins_serialized+';\n', encoding='utf-8')
    if pins_online:
        connect=run(['node',ROOT/'android/online-csp.mts'],input=json.dumps({'assets':str(assets),'pins':pins_online,'pinsJson':pins_serialized,'descriptor':common['descriptor']}),capture_output=True).stdout.strip()
        html=(assets/'index.html').read_text().replace("connect-src 'none'",connect)
        (assets/'index.html').write_text(html)
    (assets/'catalog-data.js').write_text('window.ItonamiCatalog={apps:[]};\n')
    css='@layer tokens { :root { color-scheme: light dark; '+''.join(f'--{k}:{v};'for k,v in common['palette']['light'].items())+' } @media (prefers-color-scheme:dark) { :root {'+''.join(f'--{k}:{v};'for k,v in common['palette']['dark'].items())+' } } }\n'
    (assets/'tokens.css').write_text(css)
    resources=out/'res'
    for mode,parent in [('light','android:style/Theme.Material.Light.NoActionBar'),('dark','android:style/Theme.Material.NoActionBar')]:
        folder=resources/('values'if mode=='light'else'values-night');folder.mkdir(parents=True,exist_ok=True)
        (folder/'styles.xml').write_text(f'<resources><style name="AwaiTheme" parent="{parent}"><item name="android:fontFamily">sans</item><item name="android:windowActionModeOverlay">true</item><item name="android:colorAccent">{common["palette"][mode]["primary"]}</item></style><color name="awai_background">{common["palette"][mode]["background"]}</color>'+''.join(f'<color name="awai_{name}">{common["palette"][mode][key]}</color>' for name,key in (('surface','surface'),('text','text'),('muted','muted'),('primary','primary'),('on_primary','onPrimary'),('container','container')))+'</resources>')
    drawable=resources/'drawable-nodpi';drawable.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(ROOT/'otehon/branding/awai-desktop-logo.png',drawable/'awai_mark.png')
    for icon in ('yotei_crest.png', 'yotei_crest_round.png'):
        shutil.copyfile(ROOT/'android/yotei/res/drawable-nodpi'/icon, drawable/icon)
    # AWAI-4361 item 9: Torihiki's crest (vector) instead of the framework calendar icon.
    (resources/'drawable').mkdir(parents=True,exist_ok=True)
    shutil.copyfile(ROOT/'android/torihiki/res/drawable/torihiki_crest.xml', resources/'drawable/torihiki_crest.xml')
    for folder in [resources/'values',resources/'values-night']:
        path=folder/'styles.xml'
        path.write_text(path.read_text().replace('</resources>','<style name="AwaiHomeTheme" parent="AwaiTheme"><item name="android:windowSplashScreenBackground">@color/awai_background</item><item name="android:windowSplashScreenAnimatedIcon">@drawable/awai_mark</item><item name="android:windowSplashScreenBehavior">icon_preferred</item></style></resources>'))
    fp=None
    if not unsigned_output:
        run([args.java/'javac','-d',out,ROOT/'android/SignCatalog.java'])
        if args.qa_itonami_only:
            if key_list['root']==digest(ROOT/'store/keys/store-root.der'):
                raise SystemExit('--qa-itonami-only requires a dedicated QA trust root')
            def inspect_certificate(keystore,alias,pass_env):
                result=run([args.java/'java','-cp',out,'SignCatalog','--inspect',keystore,alias,pass_env],
                           capture_output=True).stdout
                cert_sha,spki_sha=result.splitlines()
                return cert_sha,spki_sha
            fp,apk_spki=inspect_certificate(key,args.key_alias,args.keystore_pass_env)
            _,catalog_spki=inspect_certificate(args.catalog_keystore,args.catalog_key_alias,args.catalog_pass_env)
            if catalog_spki not in key_list['catalogKeys'] or catalog_spki==apk_spki:
                raise SystemExit('--qa-itonami-only requires a separate key listed for the catalog role')
        else:
            # Existing build path uses a signed probe to read the certificate fingerprint.
            probe=out/'probe';probe.write_bytes(b'fingerprint')
            fp=apk_key_sign(probe,out/'apk-key.der',out/'probe.sig',capture_output=True).stdout.strip()
        if not re.fullmatch(r'[a-f0-9]{64}',fp):raise SystemExit('signing key could not be read')
    build_source=source_identity(ROOT,(out,))
    def build(kind,pkg,activity):
        online_store = kind == 'store' and (bool(pins_online) or closed_qa)
        stage = out / f'{kind}-v{args.version}'
        stage.mkdir(exist_ok=True)
        classes = stage / ('classes-online' if online_store else 'classes')
        dex = stage / ('dex-online' if online_store else 'dex')
        gen = stage / 'gen'
        for directory in (classes, dex, gen):
            directory.mkdir(exist_ok=True)
        # Explicitly rebuild only this task's generated outputs; unrelated workspace data is untouched.
        xml=stage/'AndroidManifest.xml';xml.write_text(manifest(pkg,activity,args.version,kind,online_store,debuggable=not (unsigned_output or args.release),
                                                                query_packages=store_query_packages(pins_online) if kind=='store' else (),
                                                                fdroid=kind=='store' and fdroid_config is not None,
                                                                burauza_signer_sha256=args.burauza_signer_sha256 if kind=='home' else None,
                                                                vm_test=kind=='store' and args.vm_tls_ca is not None))
        staged_assets=stage/'assets'
        shutil.copytree(assets,staged_assets,dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('packages','catalog.json','catalog.sig','catalog-key.der','store-root.der','keys.txt','keys.sig') if kind!='store' else None)
        if kind == 'store':
            config_path = staged_assets/'fdroid-update.json'
            if fdroid_config is not None:
                config_path.write_bytes(fdroid_config)
            else:
                config_path.unlink(missing_ok=True)
        if kind!='store':
            (staged_assets/'catalog-data.js').write_text('window.ItonamiCatalog={apps:[]};\n')
            (staged_assets/'online-data.js').write_text(f'window.ItonamiOnlinePins={OFFLINE_PINS};\n')
            (staged_assets/'online-pins.json').write_text(OFFLINE_PINS)
            (staged_assets/'index.html').write_text((ROOT/'android/client/index.html').read_text())
        if kind in ('yotei','torihiki'):
            # AWAI-4358 D84: these apps showed the Awai OS startup mark between their own splash and their page. Start empty;
            # HostActivity keeps the splash on top until the page is ready.
            html,count=re.subn(r'<main id="app">.*?</main>','<main id="app"></main>',(staged_assets/'index.html').read_text(),flags=re.S)
            html,preload=re.subn(r'  <link rel="preload" as="image" href="assets/awai-startup-mark-320.webp"[^>]*>\n','',html)
            if count!=1 or preload!=1:raise SystemExit(f'{kind} index.html: startup mark was not removed')
            (staged_assets/'index.html').write_text(html)
        if kind=='torihiki':
            # Exactly the origin declared by torihiki.js; HostActivity.torihikiRead/torihikiTx narrow it to the declared routes.
            html=(staged_assets/'index.html').read_text().replace("connect-src 'none'","connect-src https://torihiki-node.04-feasts-minded.workers.dev")
            (staged_assets/'index.html').write_text(html)
        if kind=='home':
            agent_home_bundle = generated/'agent-home.js'
            if not agent_home_bundle.is_file() or agent_home_bundle.stat().st_size == 0:
                raise SystemExit('Home build failed: missing generated agent-home.js bundle')
            if args.setup_engine == 'react':
                bundle_text = agent_home_bundle.read_text(encoding='utf-8')
                if 'mountSetup' not in bundle_text or 'unmountSetup' not in bundle_text:
                    raise SystemExit('Home build failed: agent-home.js is missing mountSetup/unmountSetup exports')
            shutil.copyfile(agent_home_bundle,staged_assets/'agent-home.js')
            shutil.copyfile(ROOT/'android/agent-home/agent-home.css',staged_assets/'agent-home.css')
            routes=ROOT/'android/agent-home/web-routes.json'
            sources=json.loads(routes.read_text())
            if not sources or not all(re.fullmatch(r'https://[a-z0-9.-]+',s['origin']) and
                    re.fullmatch(r'/[a-zA-Z0-9_-]+/',s['prefix']) for s in sources):
                raise SystemExit('invalid Home document routes')
            shutil.copyfile(routes,staged_assets/'web-routes.json')
            # AWAI-4261: Home checks the signed catalog that states an app's age class, and holds the classes the owner approved.
            # An unsigned Home built without --key-list trusts no catalog: it then approves no app of the Store.
            for name in ('store-root.der','keys.txt','keys.sig'):
                if args.key_list:shutil.copyfile(args.key_list/name,staged_assets/name)
            if not args.key_list:print('NOTE: this Home has no --key-list, so it refuses every app of the Store (AWAI-4261)',file=sys.stderr)
            shutil.copyfile(args.age_classes or ROOT/'android/home/reviewed-age-classes.json',staged_assets/'age-classes.json')
            connect="connect-src https://relay.awai.network "+' '.join(s['origin'] for s in sources)
            html=(staged_assets/'index.html').read_text().replace("connect-src 'none'",connect)
            html=html.replace('<html lang="en">',f'<html lang="en" data-setup-engine="{args.setup_engine}">',1)
            html=html.replace('<script type="module" src="client.js"></script>','<link rel="stylesheet" href="agent-home.css">\n  <script type="module" src="agent-home.js"></script>\n  <script type="module" src="client.js"></script>')
            if args.setup_engine == 'react':
                # AWAI-4358: start fetching and decoding the setup wallpaper and logo before React mounts Setup,
                # so its first frame already has them.
                html=html.replace('<link rel="stylesheet" href="agent-home.css">','<link rel="preload" as="image" href="assets/setup-wallpaper-bg.webp" type="image/webp">\n  <link rel="preload" as="image" href="assets/setup-logo-384.webp" type="image/webp">\n  <link rel="stylesheet" href="agent-home.css">',1)
                if 'rel="preload" as="image" href="assets/setup-logo-384.webp"' not in html:raise SystemExit('Home index.html: setup image preload was not injected')
            if 'agent-home.js' not in html:raise SystemExit('Home index.html: agent home script was not injected')
            if f'data-setup-engine="{args.setup_engine}"' not in html:raise SystemExit('Home index.html: setup engine flag was not injected')
            (staged_assets/'index.html').write_text(html)
            # codex:AWAI-4497 item 1301: record the build commit inside the APK so the device preflight reads it.
            (staged_assets/BUILD_IDENTITY_ASSET).write_text(json.dumps(build_identity(pkg,args.version,build_source),sort_keys=True)+'\n')
        files=sorted(str(p.relative_to(staged_assets)).replace(os.sep,'/')for p in staged_assets.rglob('*')if p.is_file()and p.name not in ['assets.list','catalog.json','catalog.sig','catalog-key.der','store-root.der','keys.txt','keys.sig']and not str(p.relative_to(staged_assets)).startswith('packages/'))
        (staged_assets/'assets.list').write_text('\n'.join(files)+'\n')
        stage_res = stage/'res'
        if stage_res.exists(): shutil.rmtree(stage_res)
        shutil.copytree(resources, stage_res)
        for extra_res in (ROOT/'android/shared/res', ROOT/'android'/kind/'res'):
            if extra_res.is_dir():
                shutil.copytree(extra_res, stage_res, dirs_exist_ok=True)
        if pkg == CLOSED_QA_PACKAGE:
            write_closed_qa_network_config(stage_res, args.closed_qa_tls_ca)
        if kind == 'store' and args.vm_tls_ca:
            write_vm_test_network_config(stage_res, args.vm_tls_ca, urllib.parse.urlsplit(json.loads(fdroid_config)['repository']).hostname)
        run([tools/'aapt2','compile','--dir',stage_res,'-o',stage/'resources.zip'])
        run([tools/'aapt2','link','-o',stage/'resources.apk','--manifest',xml,'-I',jar,'--java',gen,'-R',stage/'resources.zip','-A',staged_assets,'--auto-add-overlay'])
        if kind == 'store':
            fdroid = ROOT/'deploy/fdroid'
            aidl_root = fdroid/'aidl'
            for aidl in sorted(aidl_root.rglob('*.aidl')):
                run([tools/'aidl', f'-p{jar.parent/"framework.aidl"}', f'-I{aidl_root}', f'-o{gen}', aidl])
        sources=list((ROOT/'android/shared/src').rglob('*.java'))+list((ROOT/'android'/kind/'src').rglob('*.java'))+list((ROOT/'packages/awai-system-bars/android').rglob('*.java'))+list(gen.rglob('*.java'))
        if kind == 'store':
            sources.append(fdroid/'installer/src/network/awai/installer/FdroidUpdateProof.java')
        # HostActivity turns WebView's form service off, so every app built on it carries that rule and its library.
        libraries = host_libraries(online_store)
        sources += list((ROOT/'packages/awai-webview-privacy/android').rglob('*.java'))
        if online_store:
            sources += list((ROOT/'android/store/online-src').rglob('*.java'))
        classpath = os.pathsep.join(str(entry) for entry in [jar, *libraries])
        run([args.java/'javac','--release','8','-encoding','UTF-8','-cp',classpath,'-d',classes,*sources])
        run([tools/'d8','--min-api','33','--lib',jar,'--output',dex,*classes.rglob('*.class'),*libraries])
        unsigned=stage/'unsigned.apk';shutil.copyfile(stage/'resources.apk',unsigned)
        with zipfile.ZipFile(unsigned,'a',compression=zipfile.ZIP_DEFLATED)as z:
            for f in dex.glob('*.dex'):z.write(f,f.name)
            vendor = ROOT/'android/store/http-libs'
            for name in ('LICENSE', 'NOTICE'):
                z.write(vendor/name, f'assets/licenses/{"store-http" if online_store else "webkit"}/{name}')
            for library in libraries:
                with zipfile.ZipFile(library) as source:
                    for entry in source.namelist():
                        if entry.endswith('.kotlin_builtins') or entry == 'okhttp3/internal/publicsuffix/publicsuffixes.gz':
                            z.writestr(entry, source.read(entry))
        run([tools/'zipalign','-f','4',unsigned,stage/'aligned.apk'])
        if args.unsigned_home or args.unsigned_store_update:
            apk=out/f'{kind}-v{args.version}-unsigned.apk'
            shutil.copyfile(stage/'aligned.apk',apk)
            return apk
        apk=out/f'{kind}-v{args.version}.apk'
        run([tools/'apksigner','sign','--ks',key,'--ks-key-alias',args.key_alias,'--ks-pass',*ks_pass,'--key-pass',*ks_pass,'--out',apk,stage/'aligned.apk'])
        run([tools/'apksigner','verify','--verbose',apk],stdout=subprocess.DEVNULL)
        if args.release or args.qa_itonami_only:
            certs=run([tools/'apksigner','verify','--print-certs',apk],capture_output=True).stdout
            if re.findall(r'certificate SHA-256 digest: ([a-f0-9]{64})',certs)!=[fp]:raise SystemExit(f'{kind} APK signer is not the given key')
        if args.release:
            # A release build must not be the debug identity and must not be debuggable.
            if 'CN=Android Debug' in certs:raise SystemExit('--release refuses the Android debug identity')
            if 'application-debuggable' in run([tools/'aapt2','dump','badging',apk],capture_output=True).stdout:raise SystemExit(f'{kind} APK is debuggable')
        return apk
    if args.home_only:
        home=build('home','network.awai.home','network.awai.home.HomeActivity')
        report={'schema':'awai.android.home-build.v1','version':args.version,'publicSignerSha256':fp,'runtime':pins,'artifacts':{home.name:{'sha256':digest(home),'bytes':home.stat().st_size}},'identitySourceSha256':digest(ROOT/'android/client/identity-entry.js'),'identityVerifierSha256':digest(ROOT/'otehon/shell/src/identity/link.js'),'deviceSourceSha256':digest(ROOT/'otehon/shell/src/identity/device.js'),'buildIdentity':build_identity('network.awai.home',args.version,build_source)}
        (out/f'home-build-v{args.version}.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report,indent=2));return
    if args.unsigned_store_update:
        for name, content in inherited_store_assets.items():
            destination = assets / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(content)
        report = {
            'schema': 'awai.android.store-update.v1', 'version': args.version,
            'baseSha256': args.store_base_sha256, 'expectedSignerSha256': args.store_base_signer_sha256,
        }
        if args.refresh_catalog_keychain:
            key_list_dir = out / 'key-list'
            key_list_dir.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / 'store/keys/store-root.der', key_list_dir / 'store-root.der')
            published = json.loads((ROOT / 'store/latest/keys-envelope.json').read_text())
            (key_list_dir / 'keys.txt').write_bytes(published['raw'].encode('ascii'))
            (key_list_dir / 'keys.sig').write_bytes(base64.b64decode(published['signature']))
            verified_kl = json.loads(run(
                ['node', ROOT / 'android/desktop/pc-ab-device/osdk/sign-publish.mts',
                 'function', 'script', '--spec', 'key-list.verify', '--', '--dir', key_list_dir],
                capture_output=True).stdout)
            base_catalog = json.loads(inherited_store_assets['catalog.json'].decode('utf-8'))
            if base_catalog.get('schema') != 'itonami.store.bundled.v1' or not base_catalog.get('apps'):
                raise SystemExit('base Store catalog is invalid or empty')
            new_rev = max(int(base_catalog['revision']) + 1, args.version)
            new_exp = catalog_end(int(time.time()), args.catalog_expires_at, verified_kl['expiresAt'])
            refreshed = {
                'schema': 'itonami.store.bundled.v1',
                'revision': new_rev,
                'expiresAt': new_exp,
                'apps': base_catalog['apps'],
            }
            raw_cat = json.dumps(refreshed, ensure_ascii=False, separators=(',', ':'))
            (assets / 'catalog.json').write_text(raw_cat, encoding='utf-8')
            catalog_label = store_keychain.label(store_keychain.DEFAULT_LABELS['catalog'])
            catalog_key_id = store_keychain.sign(
                catalog_label, assets / 'catalog.json', out / 'catalog-role-key.der', assets / 'catalog.sig')
            if catalog_key_id not in verified_kl['catalogKeys']:
                raise SystemExit('the keychain catalog key is not listed for the catalog role')
            for name in ('store-root.der', 'keys.txt', 'keys.sig'):
                shutil.copyfile(key_list_dir / name, assets / name)
            b64 = lambda name: base64.b64encode((assets / name).read_bytes()).decode()
            trust_js = 'window.ItonamiKeyList=' + json.dumps(
                {'root': b64('store-root.der'), 'raw': b64('keys.txt'), 'signature': b64('keys.sig')}) + ';'
            (assets / 'catalog-data.js').write_text(
                'window.ItonamiCatalogRaw=' + json.dumps(raw_cat, ensure_ascii=False)
                + ';window.ItonamiCatalog=JSON.parse(window.ItonamiCatalogRaw);window.ItonamiCatalogSignature='
                + json.dumps(base64.b64encode((assets / 'catalog.sig').read_bytes()).decode())
                + ';' + trust_js + '\n', encoding='utf-8')
            report['catalogRefreshed'] = True
            report['catalogRevision'] = new_rev
            report['catalogExpiresAt'] = new_exp
            report['trust'] = {
                'mode': 'key-list', 'sequence': verified_kl['sequence'],
                'expiresAt': verified_kl['expiresAt'], 'root': verified_kl['root'],
                'catalogKey': catalog_key_id, 'pointerKeys': verified_kl['pointerKeys'],
            }
        store = build('store', args.store_package, 'network.awai.store.StoreActivity')
        report['unsignedApkSha256'] = digest(store)
        (out / f'store-update-v{args.version}.json').write_text(json.dumps(report, indent=2)+'\n')
        print(json.dumps(report, indent=2))
        return
    packages=assets/'packages';packages.mkdir(exist_ok=True)
    revision=args.catalog_revision if args.catalog_revision is not None else args.version
    listed=[]
    if not args.qa_itonami_only:
        # --store-only reuses Yotei from an earlier full build in this output directory if available.
        # codex:awai-app-android-pkg-wamei: the Store bundles Yotei from network-awai/app-yotei as network.awai.yotei,
        # plus the final network.itonami.yotei build that hands an existing install's data over (same signer).
        # The in-repo android/yotei build stays only as the closed-QA fixture and an explicit development fallback.
        app_yotei=args.yotei_apk is not None
        if not (app_yotei or args.in_repo_yotei or closed_qa):
            raise SystemExit('the Store bundles Yotei from network-awai/app-yotei: give --yotei-apk and --yotei-handover-apk (or --in-repo-yotei for a development build)')
        if app_yotei:
            yotei_new=admit_yotei(tools,fp,args.yotei_apk,packages/'awai-yotei.apk',handover=False)
            yotei_old=admit_yotei(tools,fp,args.yotei_handover_apk,packages/'yotei.apk',handover=True)
            yotei=packages/'yotei.apk'
        else:
            previous_yotei=out/f'yotei-v{args.version}.apk'
            yotei=previous_yotei if args.store_only and previous_yotei.is_file() else build('yotei','network.itonami.yotei','network.itonami.yotei.YoteiActivity')
            run([tools/'apksigner','verify',yotei],stdout=subprocess.DEVNULL)
            shutil.copyfile(yotei,packages/'yotei.apk')
        if not closed_qa:torihiki=build('torihiki','network.itonami.torihiki','network.itonami.torihiki.TorihikiActivity')
        if not closed_qa:shutil.copyfile(torihiki,packages/'torihiki.apk')
        if app_yotei:
            web={'platform':'nixos','runtime':'browser','kind':'bundled-web','asset':'bundled:yotei','bytes':(assets/'client.js').stat().st_size,'sha256':digest(assets/'client.js')}
            apk=lambda asset,p:{'platform':'android','runtime':'android','kind':'apk','asset':asset,'bytes':p.stat().st_size,'sha256':digest(p),'signerSha256':fp}
            listed=[{'id':'network.awai.yotei','name':'Yotei','description':'予定をこの端末に保存します。外部への送信や同期、通知配信は行いません。','publisher':PUBLISHER,'versionCode':yotei_new[0],'versionName':yotei_new[1],'artifacts':[apk('packages/awai-yotei.apk',packages/'awai-yotei.apk'),web]},
                    {'id':'network.itonami.yotei','name':'Yotei（引き継ぎ）','description':'旧アプリ ID の最終版です。この端末の予定を新しい Yotei（network.awai.yotei）に引き継ぎ、新しい Yotei を開きます。外部への送信はありません。','publisher':PUBLISHER,'versionCode':yotei_old[0],'versionName':yotei_old[1],'artifacts':[apk('packages/yotei.apk',packages/'yotei.apk')]}]
        else:
         listed=[{'id':'network.itonami.yotei','name':'Yotei','description':'予定をこの端末に保存します。外部への送信や同期、通知配信は行いません。','publisher':PUBLISHER,'versionCode':args.version,'versionName':f'0.1.{args.version-1}','artifacts':[{'platform':'android','runtime':'android','kind':'apk','asset':'packages/yotei.apk','bytes':yotei.stat().st_size,'sha256':digest(yotei),'signerSha256':fp},{'platform':'nixos','runtime':'browser','kind':'bundled-web','asset':'bundled:yotei','bytes':(assets/'client.js').stat().st_size,'sha256':digest(assets/'client.js')}]}]
        if not closed_qa:listed.append({'id':'network.itonami.torihiki','name':'Torihiki','description':'取引所 devnet の価格・板・ノード状態を表示し、端末の鍵で署名して devnet に発注できます。devnet・デモ専用で、実際の資産は扱いません。通信は毎回確認します。','publisher':PUBLISHER,'versionCode':args.version,'versionName':f'0.1.{args.version-1}','artifacts':[{'platform':'android','runtime':'android','kind':'apk','asset':'packages/torihiki.apk','bytes':torihiki.stat().st_size,'sha256':digest(torihiki),'signerSha256':fp}]})
    if args.itonami_apk is not None:
        staged=packages/'itonami.apk';shutil.copyfile(args.itonami_apk,staged)
        if args.qa_itonami_only and digest(staged)!=args.qa_itonami_sha256:
            raise SystemExit('--qa-itonami-only input APK SHA-256 mismatch')
        signer=run([tools/'apksigner','verify','--print-certs',staged],capture_output=True).stdout
        if re.findall(r'certificate SHA-256 digest: ([a-f0-9]{64})', signer) != [fp]:
            raise SystemExit('itonami APK signer does not match the development identity')
        badging = run([tools/'aapt2','dump','badging',staged], capture_output=True).stdout
        info = re.search(r"^package: name='network\.itonami\.app' versionCode='([0-9]+)' versionName='([^']+)'",badging,re.M)
        if not info or int(info[1]) < 1:
            raise SystemExit('itonami APK package/version mismatch')
        if args.qa_itonami_only and (int(info[1]) not in (1000,1002)
                                    or not any(line.startswith('native-code:') and "'x86_64'" in line.split()
                                               for line in badging.splitlines())):
            raise SystemExit('--qa-itonami-only requires Itonami v1000 or v1002 with x86_64')
        listed.append({'id':'network.itonami.app','name':'Itonami','description':'NixOS 版 Itonami UI を一つの Tauri v3 アプリにまとめた開発版。既存 Home・Store・Yotei は保持し別アプリ ID で追加。Nix 専用サービスは未移植で機能表示しない。Android development debug 署名（本番鍵ではない）。','publisher':PUBLISHER,'versionCode':int(info[1]),'versionName':info[2],'artifacts':[{'platform':'android','runtime':'android','kind':'apk','asset':'packages/itonami.apk','bytes':staged.stat().st_size,'sha256':digest(staged),'signerSha256':fp}]})
    if args.torihiki_bot_apk is not None:
        # Tauri v3 APK built from network-awai/app-itonami-torihiki app/. The listed id, version and signer are read from
        # the APK itself and refused unless they are exactly the admitted package and the development identity.
        staged=packages/'torihiki-bot.apk';shutil.copyfile(args.torihiki_bot_apk,staged)
        signer=run([tools/'apksigner','verify','--print-certs',staged],capture_output=True).stdout
        if [l.rsplit(' ',1)[-1] for l in signer.splitlines() if 'certificate SHA-256 digest:' in l]!=[fp]:raise SystemExit('torihiki bot APK signer does not match the development identity')
        badging=run([tools/'aapt2','dump','badging',staged],capture_output=True).stdout.splitlines()[0]
        m=re.fullmatch(r"package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'.*",badging)
        if not m or m.group(1)!='network.itonami.torihiki.bot':raise SystemExit('torihiki bot APK package is not network.itonami.torihiki.bot')
        listed.append({'id':'network.itonami.torihiki.bot','name':'Torihiki Bot','description':'市場運営 bot（ISIC 6611）の profile と稼働状況、取引所 devnet の価格・板を読み取り専用で表示します。発注・鍵・入出金はありません。devnet・デモ専用で、通信は毎回確認します。Android development debug 署名（本番鍵ではない）。','publisher':PUBLISHER,'versionCode':int(m.group(2)),'versionName':m.group(3),'artifacts':[{'platform':'android','runtime':'android','kind':'apk','asset':'packages/torihiki-bot.apk','bytes':staged.stat().st_size,'sha256':digest(staged),'signerSha256':fp}]})
    if args.tabi_mikake_apk is not None:
        # Tauri v3 APK built from network-awai/app-tabi-mikake (AWAI-3301/3302). The listed id, version and signer are read
        # from the APK itself and refused unless they are exactly the admitted package and the development identity.
        staged=packages/'tabi-mikake.apk';shutil.copyfile(args.tabi_mikake_apk,staged)
        signer=run([tools/'apksigner','verify','--print-certs',staged],capture_output=True).stdout
        if [l.rsplit(' ',1)[-1] for l in signer.splitlines() if 'certificate SHA-256 digest:' in l]!=[fp]:raise SystemExit('tabi mikake APK signer does not match the development identity')
        badging=run([tools/'aapt2','dump','badging',staged],capture_output=True).stdout
        m=re.fullmatch(r"package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'.*",badging.splitlines()[0])
        if not m or m.group(1)!='network.itonami.tabimikake':raise SystemExit('tabi mikake APK package is not network.itonami.tabimikake')
        # ADR 0046 D6: the app declares no external operation, so its APK must not ask for network access.
        if "uses-permission: name='android.permission.INTERNET'" in badging:raise SystemExit('tabi mikake APK requests INTERNET')
        listed.append({'id':'network.itonami.tabimikake','name':'Tabi Mikake','description':'航空券と宿の価格を、この端末で比べます。予約・支払いは予約先のサイトで行い、このアプリは予約しません。この版は架空のデータだけを使い、外部へは何も送信しません。Android development debug 署名（本番鍵ではない）。','publisher':PUBLISHER,'versionCode':int(m.group(2)),'versionName':m.group(3),'artifacts':[{'platform':'android','runtime':'android','kind':'apk','asset':'packages/tabi-mikake.apk','bytes':staged.stat().st_size,'sha256':digest(staged),'signerSha256':fp}]})
    if args.deai_apk is not None:
        # Tauri v3 APK built from network-awai/app-deai (AWAI-3373/3374). The listed id, version and signer are read
        # from the APK itself and refused unless they are exactly the admitted package and the development identity.
        staged=packages/'deai.apk';shutil.copyfile(args.deai_apk,staged)
        signer=run([tools/'apksigner','verify','--print-certs',staged],capture_output=True).stdout
        if [l.rsplit(' ',1)[-1] for l in signer.splitlines() if 'certificate SHA-256 digest:' in l]!=[fp]:raise SystemExit('deai APK signer does not match the development identity')
        badging=run([tools/'aapt2','dump','badging',staged],capture_output=True).stdout
        m=re.fullmatch(r"package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'.*",badging.splitlines()[0])
        if not m or m.group(1)!='network.itonami.deai':raise SystemExit('deai APK package is not network.itonami.deai')
        # The app declares no external operation (operations: []), so its APK must not ask for network access.
        if "uses-permission: name='android.permission.INTERNET'" in badging:raise SystemExit('deai APK requests INTERNET')
        listed.append({'id':'network.itonami.deai','name':'Deai','description':'出会いの準備をこの端末だけで進めます。プロフィールの下書きと、自分で入力した候補の並び順と理由を表示します。外部への送信、遠隔推論、利用者どうしの連絡はありません。Android development debug 署名（本番鍵ではない）。','publisher':PUBLISHER,'versionCode':int(m.group(2)),'versionName':m.group(3),'artifacts':[{'platform':'android','runtime':'android','kind':'apk','asset':'packages/deai.apk','bytes':staged.stat().st_size,'sha256':digest(staged),'signerSha256':fp}]})
    if args.hiring_apk is not None:
        # Tauri v3 APK built from network-awai/app-itonami-hiring (AWAI-3175/3176, ADR 0043 S1). The listed id, version and
        # signer are read from the APK itself and refused unless they are exactly the admitted package and the development identity.
        staged=packages/'hiring.apk';shutil.copyfile(args.hiring_apk,staged)
        signer=run([tools/'apksigner','verify','--print-certs',staged],capture_output=True).stdout
        if [l.rsplit(' ',1)[-1] for l in signer.splitlines() if 'certificate SHA-256 digest:' in l]!=[fp]:raise SystemExit('hiring APK signer does not match the development identity')
        badging=run([tools/'aapt2','dump','badging',staged],capture_output=True).stdout
        m=re.fullmatch(r"package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'.*",badging.splitlines()[0])
        if not m or m.group(1)!='network.itonami.hiring':raise SystemExit('hiring APK package is not network.itonami.hiring')
        # The app declares no external operation (AWAI-3175), so its APK must not ask for network access.
        if "uses-permission: name='android.permission.INTERNET'" in badging:raise SystemExit('hiring APK requests INTERNET')
        listed.append({'id':'network.itonami.hiring','name':'Hiring','description':'求職・求人の bot が作った下書き（応募文・求人告知）を、この端末で確かめて承認・差し戻しします。応募・投稿・送信はしません。記録は端末の中だけに残します。Android development debug 署名（本番鍵ではない）。','publisher':PUBLISHER,'versionCode':int(m.group(2)),'versionName':m.group(3),'artifacts':[{'platform':'android','runtime':'android','kind':'apk','asset':'packages/hiring.apk','bytes':staged.stat().st_size,'sha256':digest(staged),'signerSha256':fp}]})
    if args.kumade_apk is not None:
        # Tauri v3 APK built from network-awai/app-itonami-kumade (AWAI-3165/3166/3167, network-awai-apex ADR 0043). The listed
        # id, version and signer are read from the APK itself and refused unless they are exactly the admitted package and the
        # development identity. Kumade needs INTERNET for its declared Common Crawl reads (each with each-operation consent),
        # so INTERNET is allowed; any other permission (besides AndroidX's own non-exported receiver permission) is refused.
        staged=packages/'kumade.apk';shutil.copyfile(args.kumade_apk,staged)
        signer=run([tools/'apksigner','verify','--print-certs',staged],capture_output=True).stdout
        if [l.rsplit(' ',1)[-1] for l in signer.splitlines() if 'certificate SHA-256 digest:' in l]!=[fp]:raise SystemExit('kumade APK signer does not match the development identity')
        badging=run([tools/'aapt2','dump','badging',staged],capture_output=True).stdout
        m=re.fullmatch(r"package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'.*",badging.splitlines()[0])
        if not m or m.group(1)!='network.itonami.kumade':raise SystemExit('kumade APK package is not network.itonami.kumade')
        perms=sorted(set(re.findall(r"uses-permission: name='([^']+)'",badging)))
        if perms!=sorted({'android.permission.INTERNET','network.itonami.kumade.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'}):raise SystemExit(f'kumade APK permissions are not exactly INTERNET: {perms}')
        listed.append({'id':'network.itonami.kumade','name':'Kumade','description':'公開 Web のページを、この端末で読み解きます。貼り付けた HTML の抽出、Common Crawl の過去のアーカイブの検索と取得（通信は毎回確認）、端末内の索引での検索ができます。任意の URL の取得とクロールは、取得用サービスが止まっているため使えません。Android development debug 署名（本番鍵ではない）。','publisher':PUBLISHER,'versionCode':int(m.group(2)),'versionName':m.group(3),'artifacts':[{'platform':'android','runtime':'android','kind':'apk','asset':'packages/kumade.apk','bytes':staged.stat().st_size,'sha256':digest(staged),'signerSha256':fp}]})
    # Payment Drafts / Securities Drafts (AWAI-3157/3158/3159, ADR 0042). Both are Tauri v3 APKs built from
    # apps/payment-drafts and apps/securities-drafts in this repository. They declare no external operation and
    # no INTERNET permission, so they are the same local-only class as android/local-apps.json entries:
    # package network.itonami.<suffix>, asset packages/<suffix>.apk, 40 MiB budget, permissions exactly the
    # AndroidX non-exported receiver permission (or none). The listed id, version and signer are read from the
    # APK itself. Text comes from android/local-apps.json so --payment-drafts-apk/--securities-drafts-apk and
    # --local-apps-dir produce the same catalog row for the same APK.
    _draft_table = {a['suffix']: a for a in json.loads((ROOT/'android/local-apps.json').read_text())['apps']}
    def _stage_draft(apk_path, suffix, package, staged_name):
        meta = _draft_table.get(suffix)
        if meta is None:
            raise SystemExit(f'{package} is not listed in android/local-apps.json')
        if apk_path.stat().st_size > 40 * 1024 * 1024:
            raise SystemExit(f'{package} APK exceeds its 40 MiB Store budget')
        staged = packages / staged_name
        shutil.copyfile(apk_path, staged)
        signer = run([tools/'apksigner', 'verify', '--print-certs', staged], capture_output=True).stdout
        if [l.rsplit(' ', 1)[-1] for l in signer.splitlines() if 'certificate SHA-256 digest:' in l] != [fp]:
            raise SystemExit(f'{package} APK signer does not match the development identity')
        badging = run([tools/'aapt2', 'dump', 'badging', staged], capture_output=True).stdout
        m = re.fullmatch(r"package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'.*", badging.splitlines()[0])
        if not m or m.group(1) != package:
            raise SystemExit(f'{staged_name} package is not {package}')
        perms = sorted(set(re.findall(r"uses-permission: name='([^']+)'", badging)))
        if perms not in ([], [package + '.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION']):
            raise SystemExit(f'{package} APK requests permissions: {perms}')
        if 'uses-permission: name=\'android.permission.INTERNET\'' in badging:
            raise SystemExit(f'{package} APK requests INTERNET')
        listed.append({'id': package, 'name': meta['name'], 'description': meta['description'] + 'Android development debug 署名（本番鍵ではない）。', 'publisher': PUBLISHER, 'versionCode': int(m.group(2)), 'versionName': m.group(3), 'artifacts': [{'platform': 'android', 'runtime': 'android', 'kind': 'apk', 'asset': f'packages/{staged_name}', 'bytes': staged.stat().st_size, 'sha256': digest(staged), 'signerSha256': fp}]})
    if args.payment_drafts_apk is not None:
        _stage_draft(args.payment_drafts_apk, 'paymentdrafts', 'network.itonami.paymentdrafts', 'paymentdrafts.apk')
    if args.securities_drafts_apk is not None:
        _stage_draft(args.securities_drafts_apk, 'securitiesdrafts', 'network.itonami.securitiesdrafts', 'securitiesdrafts.apk')
    if args.agent_trace_apk is not None:
        staged = packages / 'agent-trace.apk'
        if args.agent_trace_apk.stat().st_size > 2 * 1024 * 1024:
            raise SystemExit('agent trace APK exceeds its Store byte budget')
        shutil.copyfile(args.agent_trace_apk, staged)
        actual_digest = digest(staged)
        if actual_digest != args.agent_trace_sha256:
            raise SystemExit('agent trace APK digest does not match the supplied build receipt')
        signer = run([tools/'apksigner', 'verify', '--print-certs', staged], capture_output=True).stdout
        if [line.rsplit(' ', 1)[-1] for line in signer.splitlines()
                if 'certificate SHA-256 digest:' in line] != [fp]:
            raise SystemExit('agent trace APK signer does not match the development identity')
        badging = run([tools/'aapt2', 'dump', 'badging', staged], capture_output=True).stdout
        package = re.fullmatch(r"package: name='network\.itonami\.agenttrace' versionCode='([0-9]+)' versionName='([^']+)'.*",
                               badging.splitlines()[0])
        permissions = run([tools/'aapt2', 'dump', 'permissions', staged], capture_output=True).stdout.splitlines()
        requested = [line.split('name=', 1)[-1].strip("'") for line in permissions if line.startswith('uses-permission')]
        expected = ['android.permission.INTERNET'] if args.agent_trace_online else []
        if not package or requested != expected:
            raise SystemExit('agent trace APK package or permissions do not match the selected Store profile')
        listed.append({
            'id': 'network.itonami.agenttrace', 'name': '営トレース',
            'description': 'OTLP のエージェント実行履歴を端末内で確認し、OpenTelemetry または Langfuse 用に書き出します。',
            'publisher': PUBLISHER,
            'versionCode': int(package.group(1)), 'versionName': package.group(2),
            'artifacts': [{'platform': 'android', 'runtime': 'android', 'kind': 'apk',
                           'asset': 'packages/agent-trace.apk', 'bytes': staged.stat().st_size,
                           'sha256': actual_digest, 'signerSha256': fp}],
        })
    if args.local_apps_dir is not None:
        # Local Itonami apps that keep everything on the device. android/local-apps.json fixes the admitted
        # suffixes and their Store text; the directory holds <suffix>.apk files. Each APK is refused unless its package is
        # exactly network.itonami.<suffix>, its single signer is the development identity, it requests no permission other
        # than AndroidX's own non-exported receiver permission (so no INTERNET), and it fits the 40 MiB budget. Version,
        # size and digest come from the APK itself. An APK in the directory that the table does not list is refused.
        table=json.loads((ROOT/'android/local-apps.json').read_text())
        known={a['suffix']:a for a in table['apps']}
        for apk_path in sorted(args.local_apps_dir.glob('*.apk')):
            suffix=apk_path.stem
            if suffix not in known:raise SystemExit(f'local app APK {apk_path.name} is not listed in android/local-apps.json')
            meta=known[suffix];pkg='network.itonami.'+suffix
            if apk_path.stat().st_size>40*1024*1024:raise SystemExit(f'{pkg} APK exceeds its 40 MiB Store budget')
            staged=packages/f'{suffix}.apk';shutil.copyfile(apk_path,staged)
            signer=run([tools/'apksigner','verify','--print-certs',staged],capture_output=True).stdout
            if [l.rsplit(' ',1)[-1] for l in signer.splitlines() if 'certificate SHA-256 digest:' in l]!=[fp]:raise SystemExit(f'{pkg} APK signer does not match the development identity')
            badging=run([tools/'aapt2','dump','badging',staged],capture_output=True).stdout
            m=re.fullmatch(r"package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'.*",badging.splitlines()[0])
            if not m or m.group(1)!=pkg:raise SystemExit(f'{apk_path.name} package is not {pkg}')
            perms=sorted(set(re.findall(r"uses-permission: name='([^']+)'",badging)))
            if perms not in ([],[pkg+'.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION']):raise SystemExit(f'{pkg} APK requests permissions: {perms}')
            listed.append({'id':pkg,'name':meta['name'],'description':meta['description']+'Android development debug 署名（本番鍵ではない）。','publisher':PUBLISHER,'versionCode':int(m.group(2)),'versionName':m.group(3),'artifacts':[{'platform':'android','runtime':'android','kind':'apk','asset':f'packages/{suffix}.apk','bytes':staged.stat().st_size,'sha256':digest(staged),'signerSha256':fp}]})
    if args.bundle_registry_assoc:
        distribution = ROOT / 'store/distribution/dev-20261119-r105'
        published = json.loads((distribution / 'catalog-rev105-raw.json').read_bytes())
        entry = next(app for app in published['apps'] if app['id'] == 'network.itonami.registry.assoc')
        artifact, = entry['artifacts']
        apk = distribution / 'registry-assoc.apk'
        if apk.stat().st_size != artifact['bytes'] or digest(apk) != artifact['sha256']:
            raise SystemExit('Registry Assoc APK does not match the published catalog')
        signer = run([tools/'apksigner', 'verify', '--print-certs', apk], capture_output=True).stdout
        digests = re.findall(r'certificate SHA-256 digest: ([a-f0-9]{64})', signer)
        if digests != [artifact['signerSha256']] or digests == [fp]:
            raise SystemExit('Registry Assoc APK does not have its dedicated release signer')
        shutil.copyfile(apk, packages / 'registry-assoc.apk')
        listed.append(entry)
    if args.dapp_distribution:
        if pins_online:raise SystemExit('dapp bundle is offline-only; do not widen online Yotei transport')
        distribution=args.dapp_distribution.resolve();release=json.loads((distribution/'distribution.json').read_text())
        profiles=json.loads((ROOT/'apps/dapp-carrier/profiles/apps.json').read_text())
        allowed={p['key']:p for p in profiles['apps']};seen=set()
        if release.get('schema')!='awai.dapp.distribution.v1' or len(release.get('artifacts',[]))!=len(allowed):raise SystemExit('invalid dapp distribution')
        descriptions={'aozora':'言葉と、選んだ Peer との同期。','dougaka':'動画づくりと、選んだ Peer との同期。','ongakuka':'P2P 接続プレビュー。音楽制作の画面はまだ含まれていません。','itonami':'P2P 接続プレビュー。エージェントの画面はまだ含まれていません。','yataverse':'選んだ相手からスナップショットを受信し、保持を確認します。'}
        for a in release['artifacts']:
            name=a.get('key');profile=allowed.get(name)
            if not profile or name in seen or a.get('id')!=profile['id'] or a.get('asset')!=f'packages/{name}.apk':raise SystemExit('unapproved dapp identity')
            seen.add(name);source=distribution/a['asset']
            if source.is_symlink() or not source.is_file() or not 1<=source.stat().st_size<=256*1024*1024 or source.stat().st_size!=a['bytes'] or digest(source)!=a['sha256']:raise SystemExit('dapp APK digest/size mismatch')
            printed=run([tools/'apksigner','verify','--print-certs',source],capture_output=True).stdout
            signer=re.search(r'Signer #1 certificate SHA-256 digest: ([0-9a-f]+)',printed,re.I)
            badging=run([tools/'aapt2','dump','badging',source],capture_output=True).stdout
            info=re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'",badging)
            if not signer or signer[1].lower()!=fp or a['signerSha256']!=fp or not info or info[1]!=profile['id'] or int(info[2])!=a['versionCode'] or info[3]!=a['versionName']:raise SystemExit('dapp APK signer/package/version mismatch')
            target_asset = 'packages/itonami-preview.apk' if name == 'itonami' else a['asset']
            shutil.copyfile(source, assets / target_asset)
            listed.append({'id':profile['id'],'name':profile['name'],'description':descriptions[name],'publisher':PUBLISHER,'versionCode':a['versionCode'],'versionName':a['versionName'],'artifacts':[{k:a[k] for k in ['bytes','sha256','signerSha256']}|{'asset':target_asset,'platform':'android','runtime':'android','kind':'apk'}]})
    if args.qa_itonami_only and ([entry['id'] for entry in listed]!=[ITONAMI_PACKAGE]
                                or {file.name for file in packages.iterdir()}!={'itonami.apk'}):
        raise SystemExit('--qa-itonami-only refuses additional catalog entries or bundled files')
    catalog={'schema':'itonami.store.bundled.v1','revision':revision,'expiresAt':int(time.time())+30*86400,'apps':listed}
    raw=json.dumps(catalog,ensure_ascii=False,separators=(',',':'));(assets/'catalog.json').write_text(raw)
    if key_list:
        catalog_sign(assets/'catalog.json',out/'catalog-role-key.der',assets/'catalog.sig',stdout=subprocess.DEVNULL)
        catalog_key_id=digest(out/'catalog-role-key.der')
        if catalog_key_id not in key_list['catalogKeys']:raise SystemExit('the catalog key is not listed for the catalog role in --key-list')
        for name in ('store-root.der','keys.txt','keys.sig'):shutil.copyfile(args.key_list/name,assets/name)
        (assets/'catalog-key.der').unlink(missing_ok=True)
        trust={'mode':'key-list','sequence':key_list['sequence'],'expiresAt':key_list['expiresAt'],'root':key_list['root'],'catalogKey':catalog_key_id,'pointerKeys':key_list['pointerKeys']}
        b64=lambda name:base64.b64encode((assets/name).read_bytes()).decode()
        trust_js='window.ItonamiKeyList='+json.dumps({'root':b64('store-root.der'),'raw':b64('keys.txt'),'signature':b64('keys.sig')})+';'
    (assets/'catalog-data.js').write_text('window.ItonamiCatalogRaw='+json.dumps(raw,ensure_ascii=False)+';window.ItonamiCatalog=JSON.parse(window.ItonamiCatalogRaw);window.ItonamiCatalogSignature='+json.dumps(base64.b64encode((assets/'catalog.sig').read_bytes()).decode())+';'+trust_js+'\n')
    store=build('store',args.store_package,'network.awai.store.StoreActivity')
    built=[store]
    if not args.store_only:
        built.extend((build('home','network.awai.home','network.awai.home.HomeActivity'), torihiki))
        if not (args.yotei_apk is not None):built.append(yotei)
    signing='release-key' if args.release else 'local-android-debug-only' if key.resolve()==DEBUG_KEYSTORE.resolve() and args.key_alias=='androiddebugkey' else 'custom-key-debuggable'
    report={'schema':'awai.android.build.v1','version':args.version,'sdk':37,'buildTools':'36.1.0','signing':signing,'publicSignerSha256':fp,'trust':trust,'runtime':pins,'artifacts':{p.name:{'sha256':digest(p),'bytes':p.stat().st_size}for p in built},'storePackage':args.store_package,'sharedDomainSha256':digest(ROOT/'android/contracts/src/itonami/store/domain.cljc'),'sharedClientSha256':digest(assets/'client.js')}
    if args.release:report['debuggable']=False
    if closed_qa:
        report['signing'] = 'closed-qa'
        report['closedQa'] = {'origin': 'https://' + CLOSED_QA_HOST, 'httpsCaSha256': digest(args.closed_qa_tls_ca)}
    if args.qa_itonami_only:report['profile']='qa-itonami-only'
    (out/f'build-v{args.version}.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report,indent=2))
def run_guard():
    """Run only inside the sign-publish store.build Action (item 1336): run-guard.mts checks the executing run's
    receipt, this file's SHA-256 and these arguments, and the program exits 64 otherwise."""
    import sys
    guard = ROOT / "android/desktop/pc-ab-device/osdk/run-guard.mts"
    try:
        code = subprocess.run([os.environ.get("AWAI_OSDK_NODE", "node"), str(guard), "check", "--program", "android/build.py", "--file", __file__, "--", *sys.argv[1:]]).returncode
    except OSError:
        code = 64
    if code != 0:
        sys.exit(64)


if __name__=='__main__':
    run_guard()
    main()
