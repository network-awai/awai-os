// cuttlefish-rc149-qa.mts: modular Cuttlefish QA step builders for Store/Yotei (AWAI-4685) and RC 149 (AWAI-4683).
// Moved out of build-ops.mts so build-ops.mts stays well below the #1510 800-line/pinned-file ratchet.

/**
 * cuttlefish-store-yotei-qa (as gad, cvd groups; AWAI-4685): disposable rootable AOSP 17 Cuttlefish check for
 * (1) rebuilt network.awai.yotei (AwaiShellPlugin JSONObject.NULL fix, zero startup error banner) and
 * (2) Store v18 (RC 147, expires 2026-12-27) vs Store v19 (testkey-resigned disposable copy of unsigned v19)
 * across guest clock advances past each bundled catalog's expiresAt (AWAI-4412 recovery button verification).
 * Always restores guest clock / auto_time and removes its /dev/shm runtime.
 */
export function makeCuttlefishStoreYoteiQaStep(cfHead: string, cfTail: string): string {
  return cfHead + String.raw`    yotei = host_path(a["yoteiApk"], "yoteiApk")
    store_v18 = host_path(a["storeRc147Apk"], "storeRc147Apk")
    store_v19_unsigned = host_path(a["storeV19UnsignedApk"], "storeV19UnsignedApk")
    keys = host_path(a["testKeyDir"], "testKeyDir")
    signer = host_path(a["apksigner"], "apksigner")
    if sha256_file(yotei) != a["yoteiSha256"]:
        raise ValueError("yoteiApk digest mismatch")
    if sha256_file(store_v18) != a["storeRc147Sha256"]:
        raise ValueError("storeRc147Apk digest mismatch")
    if sha256_file(store_v19_unsigned) != a["storeV19UnsignedSha256"]:
        raise ValueError("storeV19UnsignedApk digest mismatch")
    burauza = None
    if a.get("burauzaApk"):
        burauza = host_path(a["burauzaApk"], "burauzaApk")
        if sha256_file(burauza) != a["burauzaSha256"]:
            raise ValueError("burauzaApk digest mismatch")
    sh("svc power stayon true")
    sh("settings put system screen_off_timeout 1800000")
    uid = sh("id -u").strip()
    if uid != "0":
        adb("root", timeout=60); time.sleep(0 if allow_any else 4); boot_wait(60)
        uid = sh("id -u").strip()
    checks["rootUid"] = uid
    if not allow_any and uid != "0":
        raise RuntimeError("expected root uid 0 for Store clock-expiry QA, got %s" % uid)
    def install(path):
        rc, out_i = adb("install", "-r", "-t", "-g", path, timeout=300)
        return {"rc": rc, "out": out_i.strip()[:400]}
    def set_clock(mmddhhmmyyyy, min_epoch):
        sh("settings put global auto_time 0")
        sh("cmd time_detector set_auto_detection_enabled false")
        sh("date -u " + mmddhhmmyyyy)
        ep_s = sh("date +%s").strip()
        ep = int(ep_s) if ep_s.isdigit() else 0
        if ep < min_epoch:
            sh("toybox date -u " + mmddhhmmyyyy)
            ep_s = sh("date +%s").strip()
            ep = int(ep_s) if ep_s.isdigit() else 0
        if ep < min_epoch:
            sh("cmd time_detector suggest_manual_time --unix_epoch_time_millis %d" % (min_epoch * 1000))
            ep_s = sh("date +%s").strip()
            ep = int(ep_s) if ep_s.isdigit() else 0
        return (ep >= min_epoch, ep)
    orig_epoch_s = sh("date +%s").strip()
    orig_epoch = int(orig_epoch_s) if orig_epoch_s.isdigit() else 1798120000
    checks["origEpoch"] = orig_epoch
    def restore_clock():
        sh("toybox date -u @%d" % orig_epoch)
        sh("cmd time_detector set_auto_detection_enabled true")
        sh("settings put global auto_time 1")
    try:
        # --- Pass A: Yotei fixed APK (JSONObject.NULL) ---
        adb("logcat", "-c")
        pa = {}
        pa["install"] = install(yotei)
        sh("am force-stop network.awai.yotei")
        pa["start"] = sh("am start -W -n network.awai.yotei/.MainActivity").strip()[:600]
        time.sleep(0 if allow_any else 8)
        pa["top"] = capture("10-yotei-fixed", 1)["top"]
        ns_y = nodes("10-yotei-fixed")
        pa["labels"] = labels(ns_y)
        pa["crashLog"] = sh("logcat -d -b crash").strip()[:2000]
        pa["appLog"] = sh("logcat -d | grep -iE 'AwaiShellPlugin|legacyAgenda|yotei|chromium|CONSOLE' | tail -40").strip()[:2000]
        checks["yotei"] = pa
        # --- Pass C: Burauza PR #19 (PendingBrowse.kt) cold ACTION_VIEW https://auth.awai.network/ ---
        if burauza is not None:
            pc = {}
            pc["install"] = install(burauza)
            pc["roleBefore"] = sh("cmd role get-role-holders android.app.role.BROWSER").strip()[:200]
            pc["roleSet"] = sh("cmd role add-role-holder android.app.role.BROWSER network.awai.burauza 0").strip()[:200]
            pc["authViewResolve"] = sh("cmd package resolve-activity --brief -a android.intent.action.VIEW -d https://auth.awai.network/").strip()[:300]
            adb("logcat", "-c")
            sh("am force-stop network.awai.burauza")
            pc["authViewStart"] = sh("am start -W -a android.intent.action.VIEW -d https://auth.awai.network/").strip()[:600]
            time.sleep(0 if allow_any else 8)
            pc["top"] = capture("15-burauza-auth", 1)["top"]
            ns_b = nodes("15-burauza-auth")
            pc["labels"] = labels(ns_b)
            pc["crashLog"] = sh("logcat -d -b crash").strip()[:2000]
            pc["appLog"] = sh("logcat -d | grep -iE 'burauza|PendingBrowse|chromium|WebView|auth\\.awai' | tail -40").strip()[:2000]
            checks["burauza"] = pc
        # --- Pass B: Store v18 (RC 147) vs Store v19 (testkey-resigned unsigned v19) ---
        pb = {}
        sh("pm uninstall network.awai.store")
        pb["installV18"] = install(store_v18)
        sh("am force-stop network.awai.store")
        pb["startV18Now"] = sh("am start -W -n network.awai.store/.StoreActivity").strip()[:400]
        time.sleep(0 if allow_any else 5)
        capture("20-store-v18-now", 1)
        pb["v18NowLabels"] = labels(nodes("20-store-v18-now"))
        v18_ok, v18_ep = set_clock("122800002026.00", 1798416000)
        pb["v18ClockOk"], pb["v18Epoch"] = v18_ok, v18_ep
        sh("am force-stop network.awai.store")
        sh("am start -W -n network.awai.store/.StoreActivity")
        time.sleep(0 if allow_any else 5)
        capture("21-store-v18-expired", 1)
        pb["v18ExpiredLabels"] = labels(nodes("21-store-v18-expired"))
        restore_clock()
        sh("pm uninstall network.awai.store")
        signed_v19 = os.path.join(run, "AwaiStandardItonamiStore-v19-testkey.apk")
        sres = subprocess.run([signer, "sign", "--key", os.path.join(keys, "testkey.pk8"), "--cert", os.path.join(keys, "testkey.x509.pem"), "--out", signed_v19, store_v19_unsigned], capture_output=True, text=True, timeout=120)
        if sres.returncode != 0:
            raise RuntimeError("apksigner testkey failed on v19: " + (sres.stderr or sres.stdout)[-500:])
        pb["installV19"] = install(signed_v19)
        sh("am force-stop network.awai.store")
        pb["startV19Now"] = sh("am start -W -n network.awai.store/.StoreActivity").strip()[:400]
        time.sleep(0 if allow_any else 5)
        capture("22-store-v19-now", 1)
        pb["v19NowLabels"] = labels(nodes("22-store-v19-now"))
        v19_ok, v19_ep = set_clock("020100002027.00", 1801440000)
        pb["v19ClockOk"], pb["v19Epoch"] = v19_ok, v19_ep
        sh("am force-stop network.awai.store")
        sh("am start -W -n network.awai.store/.StoreActivity")
        time.sleep(0 if allow_any else 5)
        capture("23-store-v19-expired", 1)
        ns_19e = nodes("23-store-v19-expired")
        pb["v19ExpiredLabels"] = labels(ns_19e)
        rec_btn = find(ns_19e, "オンラインカタログ", "署名付きカタログ", "カタログを確認", "Check signed catalog", "Check catalog", "Check online", "再確認", contains=True)
        pb["v19RecoveryButton"] = list(rec_btn) if rec_btn else None
        if rec_btn:
            sh("input tap %d %d" % rec_btn)
            time.sleep(0 if allow_any else 3)
            capture("24-store-v19-recovery-dialog", 1)
            pb["v19RecoveryDialogLabels"] = labels(nodes("24-store-v19-recovery-dialog"))
        checks["store"] = pb
    finally:
        restore_clock()
        checks["clockRestored"] = sh("date +%s").strip()
    crash = sh("logcat -d -b crash")
    open(os.path.join(ev, "logcat-crash.txt"), "w").write(crash)
    checks["crashLines"] = sum(1 for l in crash.splitlines() if "FATAL EXCEPTION" in l)
    v18_exp_txt = " ".join(checks["store"]["v18ExpiredLabels"])
    v19_exp_txt = " ".join(checks["store"]["v19ExpiredLabels"])
    yotei_txt = " ".join(checks["yotei"]["labels"])
    checks["verdicts"] = {
        "rootUidIsZero": checks["rootUid"] == "0",
        "yoteiInstalled": checks["yotei"]["install"]["rc"] == 0,
        "yoteiZeroCrash": "FATAL EXCEPTION" not in checks["yotei"]["crashLog"] and "network.awai.yotei" in checks["yotei"]["top"],
        "yoteiNoErrorBanner": "処理を完了できませんでした" not in yotei_txt,
        "storeV18ClockAdvanced": bool(checks["store"]["v18ClockOk"]),
        "storeV18ExpiredShown": any(k in v18_exp_txt for k in ("追加を停止しました", "Installation paused", "期限", "expired")),
        "storeV19ClockAdvanced": bool(checks["store"]["v19ClockOk"]),
        "storeV19ExpiredShown": any(k in v19_exp_txt for k in ("追加を停止しました", "Installation paused", "期限", "expired")),
        "storeV19RecoveryButtonShown": bool(checks["store"]["v19RecoveryButton"]),
        "zeroFatalCrashes": checks["crashLines"] == 0,
    }
    if "burauza" in checks:
        b = checks["burauza"]
        b_txt = " ".join(b["labels"])
        checks["verdicts"]["burauzaAuthResolved"] = "network.awai.burauza" in b["authViewResolve"]
        checks["verdicts"]["burauzaStayedResumed"] = "network.awai.burauza" in b["top"]
        checks["verdicts"]["burauzaZeroCrash"] = "FATAL EXCEPTION" not in b["crashLog"]
        checks["verdicts"]["burauzaNotEmptyHistory"] = (
            "0件の履歴があります" not in b_txt
            and any(k in b_txt for k in ("auth.awai.network", "ERR_", "Webpage", "ウェブページ", "サインイン", "Sign in", "Awai"))
        )
    out = {"ok": True, "checks": checks, "steps": steps}
` + cfTail;
}

/**
 * cuttlefish-rc149-qa (as gad, cvd groups; AWAI-4683): disposable Cuttlefish verification of RC 149 built from
 * cuttlefish-dev-image (Launcher3QuickStep #1483/#554/#1412, LineageSettingsProvider #1475, and production-signed
 * AwaiStandardItonamiStore v20 424f814d... untouched) plus the 6 extracted RC 149 inventory APKs for Bugs #1-#4.
 * Always restores guest clock/locale and removes its /dev/shm runtime.
 */
export function makeCuttlefishRc149QaStep(cfHead: string, cfTail: string): string {
  return cfHead + String.raw`    wait = lambda secs: time.sleep(0 if allow_any else secs)
    STORE_CERT = "424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5"
    PKG = {
        "murakumo": "network.awai.murakumo",
        "murakumoNet": "network.awai.murakumo.net",
        "itonami": "network.itonami.app",
        "home": "network.awai.home",
        "kagitaba": "network.awai.kagitaba",
        "burauza": "network.awai.burauza",
    }
    MODULE = {
        "murakumo": "AwaiStandardMurakumo",
        "murakumoNet": "AwaiStandardMurakumoNet",
        "itonami": "AwaiStandardItonami",
        "home": "AwaiHome",
        "kagitaba": "AwaiStandardKagitaba",
        "burauza": "AwaiStandardBurauza",
    }
    apks = host_path(a["apks"], "apks")
    signer = host_path(a["apksigner"], "apksigner")
    files = {}
    for role, mod in MODULE.items():
        f = os.path.join(apks, mod + ".apk")
        if sha256_file(f) != a["apkSha256"][role]:
            raise ValueError("%s.apk does not match its pinned SHA-256" % mod)
        files[role] = f
    def pull_sha(pkg, tag):
        pm = sh("pm path " + pkg).strip().splitlines()
        remote = pm[0].replace("package:", "").strip() if pm else ""
        if not remote:
            return {"path": "", "sha256": ""}
        local = os.path.join(run, tag + ".apk")
        adb("pull", remote, local, timeout=180)
        return {"path": remote, "sha256": sha256_file(local) if os.path.isfile(local) else "", "local": local}
    def cert_of(apk_path):
        if not apk_path or not os.path.isfile(apk_path):
            return ""
        v = subprocess.run([signer, "verify", "--print-certs", apk_path], capture_output=True, text=True, timeout=120)
        m = re.search(r"Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})", v.stdout)
        return m.group(1) if m else ""
    def top():
        return sh("dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity:' | head -2").strip()[:300]
    def install(f):
        rc, text = adb("install", "-r", f, timeout=600)
        return {"rc": rc, "out": text.strip()[-200:]}
    def ensure_root():
        if sh("id -u").strip() == "0":
            return ""
        adb("root", timeout=60); wait(4); boot_wait(60)
        if sh("id -u").strip() == "0":
            return ""
        if sh("su 0 id -u 2>&1").strip() == "0":
            return "su 0 "
        return None
    def nodes_until(tag, *needles, tries=8, delay=2, contains=True):
        ns = []
        for i in range(1 if allow_any else tries):
            ns = nodes("%s-%d" % (tag, i))
            if find(ns, *needles, contains=contains):
                return ns
            wait(delay)
        return ns
    def set_clock(mmddhhmmyyyy, min_epoch):
        pfx = root_pfx if root_pfx is not None else ""
        sh("settings put global auto_time 0")
        sh("cmd time_detector set_auto_detection_enabled false")
        sh("%sdate -u %s" % (pfx, mmddhhmmyyyy))
        ep_s = sh("date -u +%s").strip()
        ep = int(ep_s) if ep_s.isdigit() else 0
        if ep < min_epoch:
            sh("%stoybox date -u %s" % (pfx, mmddhhmmyyyy))
            ep_s = sh("date -u +%s").strip()
            ep = int(ep_s) if ep_s.isdigit() else 0
        if ep < min_epoch:
            sh("%sdate -u -s @%d" % (pfx, min_epoch))
            ep_s = sh("date -u +%s").strip()
            ep = int(ep_s) if ep_s.isdigit() else 0
        if ep < min_epoch:
            sh("cmd time_detector suggest_manual_time --unix_epoch_time_millis %d" % (min_epoch * 1000))
            ep_s = sh("date -u +%s").strip()
            ep = int(ep_s) if ep_s.isdigit() else 0
        return (ep >= min_epoch, ep)
    def scroll_collect(prefix, count=3):
        seen = []
        for i in range(1 if allow_any else count):
            seen.extend(labels(nodes("%s-%d" % (prefix, i))))
            if i + 1 < (1 if allow_any else count):
                sh("input swipe 960 760 960 280 300")
                wait(2)
        return sorted(set(seen))
    sh("svc power stayon true")
    sh("settings put system screen_off_timeout 1800000")
    root_pfx = ensure_root()
    checks["rootPrefix"] = root_pfx
    checks["rootUid"] = sh("id -u").strip()[:20]
    adb("logcat", "-c")
    orig_epoch_s = sh("date -u +%s").strip()
    orig_epoch = int(orig_epoch_s) if orig_epoch_s.isdigit() else 1798500000
    def restore_clock():
        pfx = root_pfx if root_pfx is not None else ""
        sh("%stoybox date -u @%d" % (pfx, orig_epoch))
        sh("cmd time_detector set_auto_detection_enabled true")
        sh("settings put global auto_time 1")
    # --- A. LineageSettingsProvider (#1475) on fresh DB boot ---
    lsp_info = pull_sha("org.lineageos.lineagesettings", "lsp-pulled")
    lsp_info.pop("local", None)
    hinted = sh("content query --uri content://lineagesettings/system --where \"name='trust_interface_hinted'\"").strip()[:300]
    notif_dump = sh("dumpsys notification --noredact").strip()[:20000]
    sh("cmd statusbar expand-notifications")
    wait(3)
    capture("01-fresh-boot-shade", 1)
    shade_labels = labels(nodes("01-fresh-boot-shade"))
    sh("cmd statusbar collapse")
    trust_welcome_hit = any(k in (notif_dump + " " + " ".join(shade_labels)).lower() for k in ("say hello to trust", "trust_interface_hint", "org.lineageos.trust"))
    checks["lineageSettings"] = {"apk": lsp_info, "trustHintedRow": hinted, "shadeLabels": shade_labels[:80], "trustWelcomeHit": trust_welcome_hit}
    # --- B. Production-signed Store v20 (424f814d..., NOT re-signed!) ---
    store_info = pull_sha("network.awai.store", "store-pulled")
    store_cert = cert_of(store_info.pop("local", ""))
    store_vc = sh("dumpsys package network.awai.store | grep -E 'versionCode=' | head -1").strip()[:160]
    st = {"apk": store_info, "certSha256": store_cert, "versionCode": store_vc}
    try:
        sh("cmd locale set-device-locale ja-JP"); wait(2)
        sh("am force-stop network.awai.store")
        st["startJa"] = sh("am start -W -n network.awai.store/.StoreActivity").strip()[:300]
        wait(5)
        capture("02-store-v20-ja", 1)
        st["jaLabels"] = scroll_collect("02-store-v20-ja", 3)
        upd_ja = find(nodes("02-store-v20-ja-tab"), "更新", contains=True)
        if upd_ja:
            sh("input tap %d %d" % upd_ja); wait(3)
        capture("03-store-v20-updates-ja", 1)
        st["updatesJaLabels"] = labels(nodes("03-store-v20-updates-ja"))
        sh("cmd locale set-device-locale en-US"); wait(2)
        sh("am force-stop network.awai.store")
        st["startEn"] = sh("am start -W -n network.awai.store/.StoreActivity").strip()[:300]
        wait(5)
        capture("04-store-v20-en", 1)
        st["enLabels"] = scroll_collect("04-store-v20-en", 3)
        upd_en = find(nodes("04-store-v20-en-tab"), "Updates", "更新", contains=True)
        if upd_en:
            sh("input tap %d %d" % upd_en); wait(3)
        capture("05-store-v20-updates-en", 1)
        st["updatesEnLabels"] = labels(nodes("05-store-v20-updates-en"))
        sh("cmd locale set-device-locale ja-JP"); wait(2)
        st["clockAdvanced"], st["expiredEpoch"] = set_clock("020100002027.00", 1801440000)
        sh("am force-stop network.awai.store")
        sh("am start -W -n network.awai.store/.StoreActivity")
        ns_exp = nodes_until("06-store-v20-expired", "追加を停止しました", "Installation paused", "署名付きカタログを確認", "Check signed catalog", tries=10, delay=2)
        capture("06-store-v20-expired", 1)
        st["expiredLabels"] = labels(ns_exp)
        rec_btn = find(ns_exp, "署名付きカタログを確認", "Check signed catalog", "オンラインカタログ", contains=True)
        st["recoveryButton"] = list(rec_btn) if rec_btn else None
        if rec_btn:
            sh("input tap %d %d" % rec_btn); wait(3)
            ns_dlg = nodes_until("07-store-v20-recovery-dialog", "ota.awai.network", "catalog-envelope", "確認", "Check", "キャンセル", "Cancel", tries=5, delay=1)
            capture("07-store-v20-recovery-dialog", 1)
            st["recoveryDialogLabels"] = labels(ns_dlg)
    finally:
        restore_clock()
        sh("cmd locale set-device-locale ja-JP")
        st["clockRestored"] = sh("date +%s").strip()
    checks["storeV20"] = st
    # --- C. RC 147 Bugs #1-#4 on exact RC 149 extracted APKs ---
    checks["install"] = {role: install(files[role]) for role in ("murakumo", "murakumoNet", "itonami", "home", "kagitaba", "burauza")}
    checks["internetRequested"] = {role: "android.permission.INTERNET" in sh("dumpsys package %s | grep -A40 'requested permissions:'" % pkg) for role, pkg in PKG.items()}
    checks["itonamiInferenceGrant"] = [l.strip() for l in sh("dumpsys package network.itonami.app").splitlines() if "LOCAL_INFERENCE" in l][:4]
    checks["murakumoNetInferenceGrant"] = [l.strip() for l in sh("dumpsys package network.awai.murakumo.net").splitlines() if "LOCAL_INFERENCE" in l][:4]
    sh("cmd role add-role-holder --user 0 android.app.role.HOME network.awai.home")
    sh("cmd role add-role-holder --user 0 android.app.role.BROWSER network.awai.burauza")
    sh("settings put secure credential_service network.awai.kagitaba/.KagitabaCredentialProviderService")
    sh("settings put secure credential_service_primary network.awai.kagitaba/.KagitabaCredentialProviderService")
    checks["credPrimary"] = sh("settings get secure credential_service_primary").strip()[:200]
    checks["credService"] = sh("cmd package query-services --brief -a android.service.credentials.CredentialProviderService 2>&1").strip()[:400]
    # Bug #3: AwaiHome v26 Option B 2-step setup
    sh("input keyevent KEYCODE_HOME")
    ns_h0 = nodes_until("08-home-v26-setup", "あとで設定", "Set up later", "次へ", "Next", "Awai をひらく", "Open Awai", tries=12, delay=2)
    capture("08-home-v26-setup", 1)
    h0_labels = labels(ns_h0)
    later = find(ns_h0, "あとで設定", "Set up later", "次へ", "Next", contains=True)
    if later:
        sh("input tap %d %d" % later); wait(3)
    sh("locksettings set-pin 1234"); wait(2)
    sh("input keyevent KEYCODE_HOME")
    ns_h1 = nodes_until("08b-home-pin", "Awai をひらく", "Open Awai", "あとで設定", "Set up later", tries=10, delay=2)
    open_btn = find(ns_h1, "Awai をひらく", "Open Awai", contains=True)
    if not open_btn:
        b2 = find(ns_h1, "あとで設定", "Set up later", "次へ", "Next", contains=True)
        if b2:
            sh("input tap %d %d" % b2)
        ns_h2 = nodes_until("08c-home-step2", "Awai をひらく", "Open Awai", tries=10, delay=2)
        open_btn = find(ns_h2, "Awai をひらく", "Open Awai", contains=True)
    if open_btn:
        sh("input tap %d %d" % open_btn); wait(5)
    ns_hr = nodes_until("09-home-v26-ready", "送信", "メッセージ", "Manimani に頼む", "Send", tries=10, delay=2)
    capture("09-home-v26-ready", 1)
    h_ready_labels = labels(ns_hr)
    checks["bug3"] = {"initialLabels": h0_labels[:60], "noNineStepRepeat": not any("Step 1 of 9" in l or "9 ステップ" in l for l in h0_labels), "readyLabels": h_ready_labels[:60]}
    # Bug #1: Readiness provider + Murakumo engine provider + Home composer turn confirmation
    readiness = sh("content call --uri content://network.itonami.app.manimani.readiness --method manimani-readiness-v1 2>&1").strip()[:400]
    engine = sh("content call --uri content://network.awai.murakumo.engine --method status 2>&1").strip()[:400]
    ns_c = ns_hr
    comp = find(ns_c, "メッセージ", "Manimani に頼む", contains=True)
    if not comp:
        for n in ns_c:
            if n.get("class") == "android.widget.EditText" and n.get("package") == "network.awai.home":
                comp = center(n); break
    confirm_seen = False
    if comp:
        sh("input tap %d %d" % comp); wait(1)
        sh("input text hello"); wait(2)
        send_btn = find(nodes_until("10-bug1-typed", "送信", "Send", "質問する", tries=5, delay=1), "送信", "Send", "質問する")
        if send_btn:
            sh("input tap %d %d" % send_btn)
            ns_cf = nodes_until("10-bug1-confirm", "Manimani に渡しますか", "からの生成", "今回のみ", "生成する", tries=12, delay=2)
            confirm_seen = any(find(ns_cf, k, contains=True) for k in ("Manimani に渡しますか", "からの生成", "今回のみ", "生成する"))
            capture("10-bug1-manimani-confirm", 1)
            dismiss = find(ns_cf, "やめる", "キャンセル")
            if dismiss:
                sh("input tap %d %d" % dismiss); wait(2)
    checks["bug1"] = {"readiness": readiness, "engine": engine, "composerFound": comp is not None, "confirmSeen": confirm_seen}
    # Bug #2: Murakumo + MurakumoNet launch
    sh("am start -W -n network.awai.murakumo/.MainActivity"); wait(5)
    capture("11-bug2-murakumo", 1)
    mk_top = top()
    sh("am start -W -n network.awai.murakumo.net/.MainActivity"); wait(5)
    capture("12-bug2-murakumo-net", 1)
    mkn_top = top()
    checks["bug2"] = {"murakumoTop": mk_top, "murakumoNetTop": mkn_top}
    # Bug #4: Burauza cold ACTION_VIEW https://auth.awai.network/sign-in
    sh("am force-stop network.awai.burauza")
    b_start = sh("am start -W -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d 'https://auth.awai.network/sign-in' network.awai.burauza 2>&1").strip()[:400]
    wait(8)
    capture("13-bug4-burauza-auth", 1)
    b_top = top()
    b_labels = labels(nodes("13-bug4-burauza-auth"))
    checks["bug4"] = {"start": b_start, "top": b_top, "labels": b_labels[:80]}
    # --- D. Launcher3QuickStep (#1483/#554/#1412) with AwaiHome v26 as active HOME role ---
    l3_info = pull_sha("com.android.launcher3", "l3-pulled")
    l3_info.pop("local", None)
    sh("am start -W -n com.android.settings/.Settings"); wait(4)
    capture("14-launcher3-taskbar", 1)
    tb_ns = nodes("14-launcher3-taskbar")
    tb_windows = sh("dumpsys window windows | grep -iE 'Taskbar|Launcher' | head -20").strip()[:1200]
    ALL_APPS = ("アプリのリスト", "Apps list", "All Apps", "すべてのアプリ", "アプリ一覧")
    all_apps_btn = find(tb_ns, *ALL_APPS, contains=True)
    if all_apps_btn:
        sh("input tap %d %d" % all_apps_btn); wait(3)
    capture("15-launcher3-all-apps", 1)
    aa_ns = nodes("15-launcher3-all-apps")
    aa_labels = labels(aa_ns)
    def try_launch_from_taskbar(tag, names, expect_substr, from_app="com.android.settings/.Settings"):
        sh("am start -W -n " + from_app); wait(3)
        ns_tb = nodes(tag + "-tb")
        btn = find(ns_tb, *names, contains=True)
        via = "taskbar"
        if not btn:
            aa = find(ns_tb, *ALL_APPS, contains=True)
            if aa:
                sh("input tap %d %d" % aa); wait(3)
                ns_aa = nodes(tag + "-aa")
                btn = find(ns_aa, *names, contains=True)
                if not btn:
                    sh("input swipe 960 760 960 280 300"); wait(2)
                    btn = find(nodes(tag + "-aa2"), *names, contains=True)
                via = "all-apps"
        if btn:
            sh("input tap %d %d" % btn); wait(4)
        capture(tag, 1)
        got_top = top()
        return {"via": via, "found": btn is not None, "top": got_top, "matched": expect_substr in got_top}
    gallery_res = try_launch_from_taskbar("16-launcher3-launch-gallery", ("Gallery", "ギャラリー"), "glimpse")
    if not gallery_res["matched"] and "gallery" in gallery_res["top"].lower():
        gallery_res["matched"] = True
    files_res = try_launch_from_taskbar("17-launcher3-launch-files", ("Files", "ファイル"), "documentsui")
    settings_res = try_launch_from_taskbar("18-launcher3-launch-settings", ("Settings", "設定"), "com.android.settings", from_app="com.android.documentsui/.files.FilesActivity")
    checks["launcher3"] = {"apk": l3_info, "taskbarWindows": tb_windows, "allAppsLabels": aa_labels[:100], "gallery": gallery_res, "files": files_res, "settings": settings_res}
    # --- E. Negative security & crash audit ---
    adb("unroot", timeout=60); wait(5); boot_wait(120)
    checks["shellUid"] = sh("id -u").strip()[:40]
    checks["shellStartsConfirmation"] = sh("am start -W -n network.awai.murakumo/.InferenceRequestActivity 2>&1").strip()[:400]
    checks["shellCallsProvider"] = sh("content call --uri content://network.awai.murakumo.engine --method status 2>&1").strip()[:400]
    crash = sh("logcat -d -b crash")
    open(os.path.join(ev, "logcat-crash.txt"), "w").write(crash)
    fatal_count = sum(1 for l in crash.splitlines() if "FATAL EXCEPTION" in l)
    checks["fatalExceptions"] = fatal_count
    ja_txt = " ".join(st.get("jaLabels", []))
    en_txt = " ".join(st.get("enLabels", []))
    upd_ja_txt = " ".join(st.get("updatesJaLabels", []))
    upd_en_txt = " ".join(st.get("updatesEnLabels", []))
    exp_txt = " ".join(st.get("expiredLabels", []))
    b_txt = " ".join(b_labels)
    checks["verdicts"] = {
        "lineageSettingsDigestMatches": lsp_info["sha256"] == a["lineageSettingsSha256"],
        "trustHintedIsOne": "value=1" in hinted,
        "noTrustWelcome": not trust_welcome_hit,
        "storeV20DigestMatches": store_info["sha256"] == a["storeSha256"],
        "storeV20SignerIsProd": store_cert == STORE_CERT,
        "storeV20VersionIs20": "versionCode=20 " in (store_vc + " "),
        "storeV20YoteiVisibleJa": any(k in ja_txt for k in ("よてい", "Yotei", "予定")),
        "storeV20TorihikiHiddenJa": not any(k in ja_txt for k in ("とりひき", "Torihiki")),
        "storeV20ExpiryShownJa": "2027-01-24" in ja_txt or "2027/01/24" in ja_txt or "2027年1月24日" in ja_txt,
        "storeV20AutoUpdateHiddenJa": "自動更新を有効にする" not in upd_ja_txt,
        "storeV20YoteiVisibleEn": "Yotei" in en_txt,
        "storeV20TorihikiHiddenEn": "Torihiki" not in en_txt,
        "storeV20AutoUpdateHiddenEn": "Enable automatic updates" not in upd_en_txt,
        "storeV20ClockAdvanced": bool(st.get("clockAdvanced")),
        "storeV20ExpiredBanner": any(k in exp_txt for k in ("追加を停止しました", "Installation paused")),
        "storeV20RecoveryButton": bool(st.get("recoveryButton")),
        "bug1Offline": checks["internetRequested"].get("itonami") is False and checks["internetRequested"].get("murakumo") is False,
        "bug1LocalInferenceGranted": any("granted=true" in l for l in checks["itonamiInferenceGrant"]) and any("granted=true" in l for l in checks["murakumoNetInferenceGrant"]),
        "bug2MurakumoNetResumed": "network.awai.murakumo.net" in mkn_top,
        "bug3NoNineStepRepeat": checks["bug3"]["noNineStepRepeat"],
        "bug4BurauzaResumedNotHistory": "network.awai.burauza" in b_top and "0件の履歴があります" not in b_txt,
        "bug4KagitabaPrimary": "network.awai.kagitaba/.KagitabaCredentialProviderService" in checks["credPrimary"],
        "launcher3DigestMatches": l3_info["sha256"] == a["launcherSha256"],
        "launcher3GalleryLaunched": bool(gallery_res["matched"]),
        "launcher3FilesLaunched": bool(files_res["matched"]),
        "launcher3SettingsLaunched": bool(settings_res["matched"]),
        "shellRefused": checks["shellUid"] == "2000" and all(re.search(r"Permission Denial|SecurityException", checks[k]) is not None for k in ("shellStartsConfirmation", "shellCallsProvider")),
        "zeroFatalCrashes": fatal_count == 0,
    }
    out = {"ok": True, "checks": checks, "steps": steps}
` + cfTail;
}
