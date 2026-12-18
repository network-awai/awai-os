"""AWAI-4094: prebuilt Awai Home/Store input, its fail-closed signing guard, and the
HOME priority inputs (Home stays 0; Launcher3 is lowered to -1).

Host-only. Parses the device-tree patches, checks every new-file hunk header against the
lines it actually adds, runs the extracted verify-apks.sh with a stub apksigner, includes
the extracted product.mk under GNU make, and reads the Home manifest that android/build.py
generates. It does not build, fetch, sign a real APK, or boot anything.
"""
from pathlib import Path
import importlib.util
import re
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
PATCH = HERE / "patches" / "virtio-common-awai-apps.patch"
LAUNCHER3 = HERE / "patches" / "launcher3-home-priority-fallback.patch"
APPS = "awai-apps"  # project-relative: apply.py runs git inside device/virt/virtio-common
BUILD_PY = HERE.parents[1] / "build.py"  # android/build.py
HOME_PKG = "network.awai.home"


def text():
    return PATCH.read_text()


def new_file_payload(patch_text, path):
    """The added lines of a new file in the patch, or None when it is absent."""
    lines, inside = [], False
    for line in patch_text.splitlines():
        if line.startswith("diff --git "):
            inside = False
        elif line.startswith("+++ b/"):
            inside = line == f"+++ b/{path}"
        elif inside and line.startswith("+"):
            lines.append(line[1:])
    return lines or None


def patch_added(path):
    """Every added line of an existing file (the `b/` side), or []."""
    lines, inside = [], False
    for line in text().splitlines():
        if line.startswith("diff --git "):
            inside = False
        elif line.startswith("+++ b/"):
            inside = line == f"+++ b/{path}"
        elif inside and line.startswith("+") and not line.startswith("+++"):
            lines.append(line[1:])
    return lines


def home_manifest():
    """The HOME APK manifest from android/build.py (same generator the build uses)."""
    spec = importlib.util.spec_from_file_location("awai_android_build", BUILD_PY)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.manifest(HOME_PKG, f"{HOME_PKG}.HomeActivity", 1, "home")


class PatchShape(unittest.TestCase):
    def test_creates_only_the_apps_files(self):
        touched = [l[6:] for l in text().splitlines() if l.startswith("+++ b/")]
        self.assertEqual(sorted(touched), sorted([
            f"{APPS}/Android.mk", f"{APPS}/product.mk", f"{APPS}/verify-apks.sh",
            "device-common.mk"]))

    def test_paths_are_project_relative(self):
        # apply.py runs `git -C device/virt/virtio-common apply`; a `device/virt/...`
        # prefix made the patch miss every file and the include never land.
        touched = [l[6:] for l in text().splitlines() if l.startswith("+++ b/")]
        self.assertFalse([p for p in touched if p.startswith("device/")], touched)

    def test_new_file_hunk_lengths_are_exact(self):
        # A wrong `@@ -0,0 +1,N @@` makes git apply drop the tail (PACKAGES line,
        # mode bit) without an error, so check every new-file hunk here.
        lines = text().splitlines()
        checked = 0
        i = 0
        while i < len(lines):
            m = re.match(r"^@@ -0,0 \+1,(\d+) @@$", lines[i])
            if not m:
                i += 1
                continue
            want, got, j = int(m.group(1)), 0, i + 1
            while j < len(lines) and lines[j].startswith("+"):
                got += 1
                j += 1
            self.assertEqual(got, want, f"hunk at line {i + 1}: declared {want}, added {got}")
            checked += 1
            i = j
        self.assertEqual(checked, 3)

    def test_script_is_created_executable(self):
        blocks = ("diff --git " + b for b in text().split("diff --git ")[1:])
        block = next(b for b in blocks if f"+++ b/{APPS}/verify-apks.sh" in b)
        self.assertIn("new file mode 100755\n", block.split("--- ")[0])

    def test_yotei_is_not_preinstalled(self):
        added = "\n".join(
            l for l in text().splitlines() if l.startswith("+") and not l.startswith("+++"))
        self.assertNotIn("AwaiYotei", added)
        self.assertNotIn("Yotei.apk", added)
        self.assertNotIn("LOCAL_MODULE := AwaiYotei", added)

    def test_home_and_store_are_not_privileged(self):
        # A privileged module would keep a >0 priority (and could outrank the setup
        # wizard); AWAI-4094 deliberately keeps both as normal product apps.
        added = "\n".join(
            l for l in text().splitlines() if l.startswith("+") and not l.startswith("+++"))
        self.assertNotIn("LOCAL_PRIVILEGED_MODULE", added)
        self.assertNotIn("priv-app", added)

    def test_device_common_includes_the_product_fragment(self):
        self.assertIn("include $(COMMON_PATH)/awai-apps/product.mk",
                      patch_added("device-common.mk"))


class MakeInput(unittest.TestCase):
    def test_product_adds_both_modules_under_the_guard(self):
        payload = "\n".join(new_file_payload(text(), f"{APPS}/product.mk"))
        self.assertIn("PRODUCT_PACKAGES +=", payload)
        self.assertRegex(payload, r"PRODUCT_PACKAGES \+= \\\n        AwaiHome \\\n        AwaiStore")
        self.assertIn("AWAI_HOME_EXPECTED_SIGNER_SHA256", payload)
        self.assertIn("AWAI_STORE_EXPECTED_SIGNER_SHA256", payload)
        self.assertIn("$(error", payload)
        self.assertIn("AWAI_ALLOW_UNVERIFIED_APKS", payload)

    def test_without_apps_escape_is_documented_and_release_gated(self):
        payload = "\n".join(new_file_payload(text(), f"{APPS}/product.mk"))
        self.assertIn("AWAI_WITHOUT_APPS", payload)
        self.assertIn("AWAI_WITHOUT_APPS: Home/Store are NOT preinstalled", payload)
        self.assertIn("$(filter user,$(TARGET_BUILD_VARIANT))", payload)
        self.assertIn("$(filter RELEASE,$(LINEAGE_BUILDTYPE))", payload)

    def test_prebuilt_modules_keep_their_signature(self):
        payload = "\n".join(new_file_payload(text(), f"{APPS}/Android.mk"))
        self.assertEqual(payload.count("include $(BUILD_PREBUILT)"), 2)
        self.assertEqual(payload.count("LOCAL_CERTIFICATE := PRESIGNED"), 2)
        self.assertEqual(payload.count("LOCAL_DEX_PREOPT := false"), 2)
        self.assertIn("LOCAL_MODULE := AwaiHome", payload)
        self.assertIn("LOCAL_MODULE := AwaiStore", payload)


class HomeDefault(unittest.TestCase):
    def test_home_declares_no_priority_because_it_is_not_privileged(self):
        # The 2026-11-25 draft declared android:priority="999"; ComponentResolver
        # .adjustPriority caps a non-privileged filter's >0 back to 0 (pinned
        # frameworks/base 0a607d06, ComponentResolver.java:497-515), which tied
        # Launcher3 and left a fresh /data without a default home.
        android_mk = "\n".join(new_file_payload(text(), f"{APPS}/Android.mk"))
        privileged = "LOCAL_PRIVILEGED_MODULE" in android_mk
        manifest = home_manifest()
        filters = re.findall(r"<intent-filter([^>]*)>(.*?)</intent-filter>", manifest, re.S)
        home = [attrs for attrs, body in filters if "android.intent.category.HOME" in body]
        self.assertEqual(len(home), 1, "expected exactly one HOME filter")
        m = re.search(r'android:priority="(-?\d+)"', home[0])
        priority = int(m.group(1)) if m else 0
        if not privileged:
            self.assertLessEqual(
                priority, 0,
                "non-privileged Home priority >0 is capped to 0 by "
                "ComponentResolver.adjustPriority and only ties Launcher3")
        self.assertGreater(priority, -1, "Home must outrank Launcher3's -1")

    def test_home_keeps_its_page_across_rotation_resize_and_keyboard(self):
        # AWAI-4358 D20 (tick-22): rotation recreated HomeActivity, reloading the page and
        # dropping All apps, the search text and focus. fontScale/density stay out: HostActivity
        # reads them in onCreate. AWAI-4358 D78: locale is kept (the page takes it from each snapshot).
        spec = importlib.util.spec_from_file_location("awai_android_build", BUILD_PY)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        m = re.search(r'android:configChanges="([^"]*)"', home_manifest())
        self.assertIsNotNone(m)
        kept = set(m.group(1).split("|"))
        self.assertTrue({"orientation", "screenSize", "screenLayout", "smallestScreenSize", "keyboard", "keyboardHidden"} <= kept)
        self.assertFalse({"fontScale", "density"} & kept)
        self.assertTrue({"locale", "layoutDirection"} <= kept)
        # AWAI-4358 D61: uiMode is kept (onConfigurationChanged re-applies the bars and the frame background).
        self.assertIn("uiMode", kept)
        # D21: Store, Yotei and Torihiki are HostActivity apps too and keep their page the same way.
        for kind, pkg, act in (("store", "network.awai.store", "network.awai.store.StoreActivity"),
                               ("yotei", "network.itonami.yotei", "network.itonami.yotei.YoteiActivity"),
                               ("torihiki", "network.itonami.torihiki", "network.itonami.torihiki.TorihikiActivity")):
            other = re.search(r'android:configChanges="([^"]*)"', module.manifest(pkg, act, 1, kind))
            self.assertIsNotNone(other, kind)
            self.assertEqual(set(other.group(1).split("|")), kept, kind)
        host = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        self.assertRegex(host, r"onConfigurationChanged\(Configuration c\)[^\n]*awaiRefresh")

    def test_lost_renderer_rebuilds_the_activity_instead_of_killing_the_app(self):
        # AWAI-4358 D23 (tick-26): with no onRenderProcessGone, a renderer killed for memory took
        # the Home process down and the system fell back to Launcher3.
        root = BUILD_PY.parent
        host = (root / "shared/src/network/awai/platform/HostActivity.java").read_text()
        body = host.split("public boolean onRenderProcessGone(", 1)[1].split("\n            }\n", 1)[0]
        self.assertIn("web=null", body)
        self.assertIn("view.destroy()", body)
        self.assertIn("recreate()", body)
        self.assertIn("return true;", body)
        self.assertIn('"awai_renderer_failed"', body)
        self.assertIn("()->{ if(web==null)return;", host)
        for res in ("values", "values-ja"):
            self.assertIn('name="awai_renderer_failed"', (root / f"shared/res/{res}/shared_strings.xml").read_text(), res)

    def test_snapshot_carries_icon_urls_not_icon_bytes(self):
        # AWAI-4358 D25 (tick-29): 122 base64 PNG icons made every snapshot() 630 KB (0.8-1.8 s a call).
        host = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        body = host.split("private JSONArray launchable()", 1)[1].split("cachedApps=out;return out;", 1)[0]
        self.assertNotIn("Base64", body)
        self.assertIn('item.put("icon",ORIGIN+"/awai/app-icon/"+id+"/"', body)
        self.assertIn("labels.get(a).compareToIgnoreCase(labels.get(b))", body)
        # The icon route is Home-only, GET-only, strict in shape and serves launchable packages only.
        self.assertIn('"home".equals(mode())&&"GET".equals(req.getMethod())', host)
        self.assertIn('path.matches("/awai/app-icon/[A-Za-z0-9_.]{1,255}/[0-9a-f]{1,8}")', host)
        self.assertIn("pm.getLaunchIntentForPackage(id);if(launch==null)return null;", host)

    def test_search_field_taps_focus_the_input(self):
        # AWAI-4358 D26 (tick-30): the input was 32 px tall inside a 56 px field; taps on the icon or edges missed it.
        client = BUILD_PY.parent / "client"
        js = (client / "client.js").read_text()
        css = (client / "client.css").read_text()
        self.assertIn("box.addEventListener('click',e=>{if(e.target!==input)input.focus();});", js)
        self.assertIn("align-self:stretch; margin-block:-.75rem;", css)

    def test_appearance_uses_awai_palette(self):
        # AWAI-4358 D28 (tick-32): Appearance used default grey Material buttons and grey headings in light and dark.
        build = BUILD_PY.read_text()
        self.assertIn("('on_primary','onPrimary'),('container','container')", build)
        page = (BUILD_PY.parent / "home/src/network/awai/home/AppearanceActivity.java").read_text()
        self.assertIn('getIdentifier("awai_"+name,"color",getPackageName())', page)
        self.assertIn('action(page,str("home_appearance_apply_wallpaper"),Kind.PRIMARY,', page)
        self.assertIn('action(page,str("home_appearance_back"),Kind.TEXT,', page)
        self.assertEqual(page.count(",Kind.TONAL,"), 4)

    def test_yotei_follows_ui_language(self):
        # AWAI-4358 D43: Yotei's screen and event form were Japanese-only (English UI showed 予定を追加 etc.).
        import re
        js = (BUILD_PY.parent / "client/client.js").read_text()
        for fn in ("function yotei(", "function eventForm("):
            body = js[js.index(fn):js.index("\n", js.index(fn))]
            self.assertIsNone(re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", body), fn)
            self.assertIn("homeCopy(uiLocale())", body)
        for key in ("yoteiAdd", "yoteiEmpty", "yoteiSave", "yoteiSaveFailed"):
            self.assertEqual(js.count(key + ":"), 2, key)

    def test_event_limit_has_its_own_message(self):
        # AWAI-4358 D52: with 200 saved events (the domain limit, past events included) a valid new event got
        # "Check the event name and date." The limit now has its own message in both languages.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertEqual(js.count("yoteiLimit: '"), 2)
        self.assertIn("notify(result.error==='event-limit'?yt.yoteiLimit:yt.yoteiCheckInput)", js)

    def test_status_message_shows_inside_an_open_dialog(self):
        # AWAI-4358 D53: #status was drawn behind the modal event form and was inert while it was open.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("const at=document.querySelector('dialog[open]')||document.body; if(status.parentNode!==at)at.append(status);", js)

    def test_lists_share_one_date_formatter(self):
        # AWAI-4358 D54: a new Intl.DateTimeFormat per row cost 2-5 s for 200 Yotei events in the emulator's WebView.
        import re
        js = (BUILD_PY.parent / "client/client.js").read_text()
        for loop in re.findall(r"for\(const (?:event|e) of [^)]*\)\{[^\n]*", js):
            body = loop[:loop.find("list.append(li)")] if "list.append(li)" in loop else loop[:loop.find("ul.append(")+400]
            self.assertNotIn("new Intl.DateTimeFormat", body)

    def test_delete_confirmation_removes_itself_on_close(self):
        # AWAI-4358 D55: BACK closed the delete confirmation but left the <dialog> in the page.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        body = js[js.index("function yotei("):]
        body = body[:body.index("\n")]
        self.assertIn("document.body.append(d);d.addEventListener('close',()=>d.remove());settleDialog(nameDialog(d)).showModal();", body)

    def test_confirmation_dialogs_space_their_buttons(self):
        # AWAI-4358 D56: confirmation buttons touched (no gap in the dialog); Yotei's delete did not name the event.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("dialog[open]:not(.kotoba-client-consent) { display:flex; flex-direction:column; gap:1rem; }", css)
        self.assertIn("d.append(el('h2','',yt.yoteiDeleteConfirm),el('p','muted',event.title),", js)

    def test_event_date_field_uses_the_full_width(self):
        # AWAI-4358 D57: the date field kept Chromium's 240 px and cut off the time at a 200% font.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn('.field input[type="datetime-local"] { inline-size:100%; }', css)

    def test_language_change_keeps_the_page(self):
        # AWAI-4358 D78: a system language change recreated the activity and focus fell to <body>.
        build = BUILD_PY.read_text()
        self.assertIn("navigation|uiMode|locale|layoutDirection", build)
        java = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        self.assertIn("if(!c.getLocales().equals(shownLocales)){shownLocales=c.getLocales();cachedApps=null;}", java)

    def test_paused_apps_are_marked_before_they_are_opened(self):
        # AWAI-4358 D77: a suspended app looked like any other until Android's "App isn't available" dialog.
        java = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        self.assertIn('item.put("paused",(r.activityInfo.applicationInfo.flags&android.content.pm.ApplicationInfo.FLAG_SUSPENDED)!=0)', java)
        self.assertIn("new IntentFilter(Intent.ACTION_PACKAGES_SUSPENDED);sf.addAction(Intent.ACTION_PACKAGES_UNSUSPENDED)", java)
        client = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("if(a.paused===true){n.classList.add('paused');", client)
        home = (BUILD_PY.parent / "agent-home/src/AgentHome.tsx").read_text()
        self.assertIn('a.paused === "true" ? <span className="ah-app-paused">{t.paused}</span>', home)

    def test_settle_focus_starts_from_the_control_focused_before_render(self):
        # AWAI-4358 D76: render() re-attaches Home's React host, so document.activeElement is <body> when settleFocus
        # starts; the watcher must start from the control focused before the render.
        client = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("function settleFocus(k,r,a){focusWatch?.();let last=a?.isConnected?a:document.activeElement;", client)
        self.assertIn("if(k)settleFocus(k,before,a);}", client)

    def test_focus_follows_the_same_app_when_its_tile_moves(self):
        # AWAI-4358 D75: a label update re-sorted All apps and focus went to the app that took the old place.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("n.dataset.app=a.id", js)
        self.assertIn("node:appTile(a)", js)
        self.assertIn("app:a.dataset?.app,", js)
        self.assertIn("(k.app&&root.querySelector(", js)

    def test_focus_moves_to_neighbor_when_focused_control_is_removed(self):
        # AWAI-4358 D74: uninstalling the app whose All apps tile had focus dropped focus to <body>.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("function nearKey(k){", js)
        self.assertIn("cls:a.className,pos:", js)
        self.assertIn("[k.n]||nearKey(k);", js)

    def test_home_keeps_loaded_objects_across_a_new_client(self):
        # AWAI-4358 D73: an app change made a new OSDK client and Home flashed its loading layout for a frame.
        tsx = (BUILD_PY.parent / "agent-home/src/AgentHome.tsx").read_text()
        self.assertIn("function useKept<T>(", tsx)
        for q in ("device", "agents", "apps", "events"):
            self.assertIn(f"const {q}Data = useKept({q}.data);", tsx)
        self.assertNotIn("device.data?.[0]", tsx)

    def test_focus_survives_home_react_commit_after_render(self):
        # AWAI-4358 D72: an app change swapped Home's React tree after render(); focus fell to <body>.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("function settleFocus(k,r,a){", js)
        self.assertIn("if(k)settleFocus(k,before,a);}", js)
        self.assertIn("&&last&&!last.isConnected)refocusKey(k);", js)

    def test_modal_dialogs_are_named_by_their_heading(self):
        # AWAI-4358 D71: Yotei's and Torihiki's modal dialogs had no accessible name.
        for f in ("client/client.js", "client/torihiki.js"):
            js = (BUILD_PY.parent / f).read_text()
            self.assertEqual(js.count(".showModal()"), js.count("settleDialog(nameDialog(d)).showModal()"), f)  # D91: a double tap must not confirm
            self.assertIn("setAttribute('aria-labelledby'", js)

    def test_torihiki_touch_targets_are_48dp(self):
        # AWAI-4358 D70: 12 Torihiki controls were under 48dp (40-44px tall, chips 31px wide).
        css = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn(".tk-pick { min-block-size:48px; min-inline-size:48px;", css)
        self.assertIn("min-block-size:48px; min-inline-size:48px; font-size:.8125rem;", css)
        self.assertNotIn("min-block-size:40px", css)
        self.assertNotIn("min-block-size:44px", css)

    def test_yotei_marks_past_events(self):
        # AWAI-4358 D68: past events looked the same as upcoming ones.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        css = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn("const past=event.at<Date.now();li.className=past?'event past':'event';", js)
        self.assertIn("yoteiPast: 'Past',", js)
        self.assertIn("yoteiPast: '終了',", js)
        self.assertIn(".event.past h2 { color:var(--muted); }", css)

    def test_torihiki_back_returns_to_trade_tab_first(self):
        # AWAI-4358 D67: Back on the Chart or Account tab finished the activity.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("if(mode==='torihiki'&&torihikiState.tab&&torihikiState.tab!=='trade'){torihikiState.tab='trade';render();return true;}", js)

    def test_delete_confirmations_open_on_keep(self):
        # AWAI-4358 D66: Yotei's and Torihiki's delete confirmations focused the destructive button first.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        tk = (BUILD_PY.parent / "client/torihiki.js").read_text()
        self.assertIn("button(yt.yoteiKeep,()=>{d.close();d.remove();},'button tonal'));d.lastChild.autofocus=true;", js)
        self.assertIn("d.lastChild.autofocus = true; // AWAI-4358 D66", tk)

    def test_torihiki_redraw_keeps_keyboard_focus(self):
        # AWAI-4358 D65: draw() rebuilt the page and dropped focus to <body> after every control (7 of 7).
        js = (BUILD_PY.parent / "client/torihiki.js").read_text()
        self.assertIn("if (keep && document.activeElement === document.body) restoreFocus(keep);", js)
        self.assertIn("const h = root.querySelector('h1'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }", js)

    def test_torihiki_field_focus_ring_is_on_the_visible_box(self):
        # AWAI-4358 D98: hiding the input's own ring is only right while its box shows one.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn(".tk-field .tk-input:has(input:focus-visible) { outline:3px solid var(--primary); outline-offset:3px; }", css)
        self.assertIn(".tk-field .tk-input input:focus-visible { outline:none; }", css)

    def test_system_bar_icons_can_be_turned_off(self):
        # AWAI-4358 D99: with the value as its own mask, dark mode (value 0) wrote nothing and the icons stayed dark.
        java = (BUILD_PY.parent.parent / "packages/awai-system-bars/android/network/awai/systembars/SystemBars.java").read_text()
        self.assertNotRegex(java, r"BarsAppearance\((\w+),\s*\1\)")

    def test_native_screens_have_no_hardcoded_japanese(self):
        # AWAI-4358 D101: the approval dialog for signing with the account was Japanese in every language.
        root = BUILD_PY.parent
        for name in ("home/src/network/awai/home/AccountBrokerActivity.java", "home/src/network/awai/home/AppearanceActivity.java", "shared/src/network/awai/platform/HostActivity.java"):
            code = "\n".join(line.split("//")[0] for line in (root / name).read_text().splitlines())
            self.assertNotRegex(code, "\"[^\"\\n]*[\u3040-\u30ff\u4e00-\u9fff]", name)
        self.assertIn('android:label="@string/home_account_title"', BUILD_PY.read_text())

    def test_appearance_apply_keeps_focus_and_shows_result(self):
        # AWAI-4358 D103: disabling the focused button moved focus to Back; the result was below the fold.
        java = (BUILD_PY.parent / "home/src/network/awai/home/AppearanceActivity.java").read_text()
        self.assertNotIn("setEnabled(false)", java)
        self.assertIn("status.requestRectangleOnScreen(", java)

    def test_torihiki_focus_is_not_behind_the_bars(self):
        # AWAI-4358 D106: in a short window Tab left a control entirely behind Torihiki's fixed bars.
        client = BUILD_PY.parent / "client"
        self.assertIn("setProperty('--tk-dock', end)", (client / "torihiki.js").read_text())
        self.assertIn("scroll-padding-block-end:var(--tk-dock,0px)", (client / "client.css").read_text())

    def test_focus_ring_is_not_cut_off_at_the_edge(self):
        # AWAI-4358 D107: the focus ring lies 6px outside the control, so scrolling must leave room for it.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn("outline-offset:3px; scroll-margin:8px; }", css)

    def test_dialog_field_stays_above_the_keyboard(self):
        # AWAI-4358 D108: the on-screen keyboard left the event-name field half hidden in a short window.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        body = js.split("function settleDialog(d){", 1)[1].split("\n", 1)[0]
        self.assertIn("new ResizeObserver(", body)
        self.assertIn("e.scrollIntoView({block:'nearest'})", body)

    def test_search_results_show_above_the_keyboard(self):
        # AWAI-4358 D109: in a short window the on-screen keyboard covered what All apps' search found.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        block = css.split("@media (max-height:12rem) {", 1)[1].split("\n  }", 1)[0]
        self.assertIn(".page:has(> .app-grid):not(.home)", block)
        self.assertIn("> .app-bar { display:none; }", block)

    def test_store_navigation_stays_in_the_window(self):
        # AWAI-4358 D110: fixed inside a size container put the Store's navigation at the end of the page.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        nav = css.split("  .store-nav {", 1)[1].split("}", 1)[0]
        self.assertIn("position:sticky", nav)
        self.assertIn("inset-block-end:0", nav)

    def test_page_behind_a_dialog_does_not_scroll(self):
        # AWAI-4358 D111: the mouse wheel over a dialog scrolled the event list behind it.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn("html:has(dialog:modal) { overflow:hidden; }", css)

    def test_scroll_keys_reach_home(self):
        # AWAI-4358 D105: Home scrolls inside .ah-root; with nothing in it focused the scroll keys did nothing.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("['PageDown','PageUp','Home','End'].includes(e.key)", js)
        self.assertIn("s.contains(e.target)&&!e.target.closest('.ah-dock')", js)

    def test_search_focus_ring_is_on_the_box(self):
        # AWAI-4358 D104: the ring was a square drawn around the bare input inside the rounded search box.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn(".search-box:has(input:focus-visible) { outline:", css)
        self.assertIn(".search-box input:focus-visible { outline:none; }", css)

    def test_appearance_screen_keyboard_focus(self):
        # AWAI-4358 D100: a visible focus ring, the insets outside the scroller, and a title in the user's language.
        java = (BUILD_PY.parent / "home/src/network/awai/home/AppearanceActivity.java").read_text()
        self.assertIn("b.setForeground(focusRing());", java)
        self.assertIn("frame.addView(scroll,", java)
        self.assertNotIn("scroll.setOnApplyWindowInsetsListener", java)
        self.assertIn("scroll.setDefaultFocusHighlightEnabled(false);", java)
        self.assertIn('android:name="network.awai.home.AppearanceActivity" android:exported="false" android:label="@string/home_appearance_title"', BUILD_PY.read_text())

    def test_torihiki_press_after_typing_is_not_lost(self):
        # AWAI-4358 D97: committing an entry redraws the ticket; during a press that removed the pressed control.
        js = (BUILD_PY.parent / "client/torihiki.js").read_text()
        self.assertIn("if (pressing) window.addEventListener('mouseup', redraw, { once: true }); else redraw();", js)
        # A submit button that still shows the old entry must not act on the new one.
        self.assertIn("if (shown[0] !== state.qty || shown[1] !== state.level) draw(); else order();", js)

    def test_torihiki_ticket_flags_invalid_entries_before_any_request(self):
        # AWAI-4358 D64: 0, -5, 1.5 went into the order silently; buildTx refused them only after two consented reads.
        js = (BUILD_PY.parent / "client/torihiki.js").read_text()
        self.assertIn("if (i.value !== '' && i.checkValidity()) { delete state.bad[id]; set(i.valueAsNumber); } else { state.bad[id] = i.value; set(undefined); }", js)
        self.assertIn("if (Object.keys(state.bad ?? {}).length || !Number.isSafeInteger(state.qty) || !Number.isSafeInteger(state.level)) go.disabled = true;", js)
        self.assertIn("const redraw = () => setTimeout(() => { if (i.isConnected) draw(); });", js)  # D97: draw() keeps the focus

    def test_any_render_keeps_the_search_focus(self):
        # AWAI-4358 D63: Home's own re-renders (identity, setup) replaced the search box after a relaunch and dropped focus.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("k=a&&a!==document.body&&root.contains(a)?focusKey(a):null;renderView();", js)
        self.assertIn("if(k&&!a.isConnected&&route===before)refocusKey(k);", js)
        # AWAI-4358 D69: every replaced control, not only the search box (Torihiki's quantity on rotation).
        self.assertIn("const t=(k.search&&root.querySelector('input[type=search]'))||(k.app&&root.querySelector(", js)
        self.assertIn("||(k.id&&root.querySelector(", js)
        self.assertEqual(js.count("function render(){"), 1)

    def test_ui_state_survives_font_and_locale_relaunch(self):
        # AWAI-4358 D62: fontScale/locale relaunch the activity; Torihiki's tab and Yotei's open draft go with the route.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        host = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        self.assertIn("public void keepState(String state){keptState=state!=null&&state.length()<=4096?state:null;}", host)
        self.assertIn('if(keptState!=null)out.putString("awai.state",keptState);', host)
        self.assertIn('keptRoute=saved.getString("awai.route");keptQuery=saved.getString("awai.query","");keptState=saved.getString("awai.state");', host)
        self.assertIn("document.addEventListener(type,()=>setTimeout(keepState,0),true)", js)
        self.assertIn("if(restored&&route==='yotei'&&restoredState?.draft){eventForm(restoredState.draft);keepState();}", js)
        # A restored page reports its state at once, so a second relaunch keeps it too.
        self.assertIn("function keepView(){try{host?.keepView?.(route,query);}catch{}keepState();}", js)

    def test_consent_dialogs_follow_the_ui_language(self):
        # AWAI-4358 D60: Torihiki's consent host and the client broker's were created without a locale (shared default ja).
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertNotIn("createClientConsentHost()", js)
        self.assertIn("createTorihiki(domain.descriptor, location.origin, createClientConsentHost({ locale: uiLocale() }))", js)
        self.assertLess(js.index("let native = host ?"), js.index("const broker = createClientOperationBroker("))

    def test_yotei_focus_survives_save_and_delete(self):
        # AWAI-4358 D59: Save and Delete re-render Yotei; focus went to <body> because the opener was replaced.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("add.id='yotei-add'", js)
        self.assertIn("render();refocus(i);", js)
        self.assertIn("render();refocus();notify(yt.yoteiSaved);", js)
        self.assertIn("function refocus(i){", js)

    def test_torihiki_tabs_mark_the_current_page(self):
        # AWAI-4358 D58: Torihiki's tabs were toggle buttons (aria-pressed); they are navigation like the Store's nav.
        tk = (BUILD_PY.parent / "client/torihiki.js").read_text()
        css = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn("if (state.tab === k) b.setAttribute('aria-current', 'page');", tk)
        self.assertNotIn("tk-tab[aria-pressed", css)
        self.assertIn(".tk-tab[aria-current=page] { color:", css)

    def test_event_form_buttons_keep_focus_on_tap(self):
        # AWAI-4358 D46: the first tap on Save was lost when the name had a space (the blur scrolled the dialog first).
        js = (BUILD_PY.parent / "client/client.js").read_text()
        body = js[js.index("function eventForm("):]
        body = body[:body.index("\n")]
        self.assertIn("f.addEventListener('mousedown',e=>{if(e.target.closest('button'))e.preventDefault();});", body)

    def test_client_buttons_are_not_text_selectable(self):
        # AWAI-4358 D47: a long press on a .button (Yotei Save) selected its label and showed Copy/Share.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn("  .button { -webkit-user-select:none; user-select:none; -webkit-touch-callout:none; }", css)

    def test_client_times_follow_24_hour_setting(self):
        # AWAI-4358 D49: Yotei's list and the Store log showed 2:03 AM under Android's 24-hour setting.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("function hourOpts(){return is24h()?{hourCycle:'h23'}:{hour12:true};}", js)
        self.assertNotIn("hour12:false", js)
        self.assertIn("{dateStyle:'medium',timeStyle:'short',...hourOpts()}", js)

    def test_torihiki_time_follows_locale_and_24_hour(self):
        # AWAI-4358 D50: Torihiki's fetch time was always Intl 'ja-JP'.
        tk = (BUILD_PY.parent / "client/torihiki.js").read_text()
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertNotIn("Intl.DateTimeFormat('ja-JP'", tk)
        self.assertIn("renderTorihiki({ root, page, el, button, notify, client, state, keyStore, timeFormat });", tk)
        self.assertIn("timeFormat:(d)=>new Intl.DateTimeFormat(homeCopy(uiLocale()).intlLocale,{timeStyle:'medium',...hourOpts()})", js)

    def test_torihiki_text_follows_ui_language(self):
        # AWAI-4358 D44: Torihiki showed Japanese in an English UI. Every Japanese literal is now the first
        # argument of L(ja, en), which picks by <html lang> (set by client.js).
        import re
        js = (BUILD_PY.parent / "client/torihiki.js").read_text()
        self.assertIn("const L = (ja, en) =>", js)
        code = re.sub(r"//[^\n]*", "", js)
        rest = re.sub(r"L\((?:'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`),", "L(", code)
        self.assertEqual(re.findall(r"[\u3040-\u30ff\u4e00-\u9fff]+", rest), [])
        self.assertNotIn("const REASON_TEXT = {", js)  # built per call, not frozen at import

    def test_yotei_marks_an_event_past_when_its_time_arrives(self):
        # AWAI-4358 D80: the list showed it as upcoming until the next refresh.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("clearTimeout(pastTimer);markPast(list,events,marks);}", js)
        self.assertIn("for(const mark of marks)mark();markPast(list,events,marks);", js)
        self.assertIn("const past=event.at<Date.now();li.className=past?'event past':'event';", js)

    def test_icons_are_reused_when_the_page_is_rebuilt(self):
        # AWAI-4358 D81: every icon blinked when one app was updated. Reuse only a loaded element that is out of the page.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("if(!i||i.isConnected||!i.complete||!i.naturalWidth){", js)
        self.assertIn("if(realIcon){box.append(appIcon(realIcon));}", js)

    def test_background_fade_is_hover_only(self):
        # AWAI-4358 D82: the hover fade also ran on a dark-mode switch and left the cards unreadable meanwhile.
        for f in ("agent-home/agent-home.css", "client/client.css"):
            css = (BUILD_PY.parent / f).read_text()
            for line in css.splitlines():
                if "transition:background-color" in line:
                    self.assertIn(":where(:hover)", line, f)

    def test_itonami_apps_start_without_the_awai_mark(self):
        # AWAI-4358 D84: Yotei and Torihiki flashed the Awai OS startup mark after their own splash.
        build = BUILD_PY.read_text()
        self.assertIn("if kind in ('yotei','torihiki'):", build)
        self.assertIn("""'<main id="app"></main>'""", build)
        host = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        self.assertIn('if("yotei".equals(mode())||"torihiki".equals(mode()))getSplashScreen().setOnExitAnimationListener(', host)
        self.assertIn("v.postDelayed(this::dropSplash,SPLASH_HOLD_MAX_MS)", host)

    def test_torihiki_first_redraw_keeps_the_scroll(self):
        # AWAI-4358 D79: the view key must be read after the tab default, or the first redraw scrolls to the top.
        js = (BUILD_PY.parent / "client/torihiki.js").read_text()
        self.assertLess(js.index("state.tab ??= 'trade'"), js.index("const viewKey ="))

    def test_client_pages_give_mouse_hover_feedback(self):
        # AWAI-4358 D42: All apps tiles, back and filled buttons had no :hover style for a mouse on a PC.
        css = (BUILD_PY.parent / "client/client.css").read_text()
        block = css[css.index("@media (any-pointer:fine)"):]
        for sel in (".app-button:hover .icon-box", ".app-bar .back:hover", ".button:hover"):
            self.assertIn(sel, block)

    def test_setup_snapshots_report_agent_access(self):
        # AWAI-4358 D41: the Ready step showed Agent access "Off" on 609cbf while Wireless debugging was on.
        src = (BUILD_PY.parent / "home/src/network/awai/home/SetupPlatform.java").read_text()
        self.assertIn('Settings.Global.getInt(c.getContentResolver(),"adb_wifi_enabled",0)==1', src)
        self.assertEqual(src.count('o.put("agentAccessEnabled",agentAccessEnabled(c));'), 2)

    def test_setup_opens_agent_access_screen(self):
        # AWAI-4349 item 1328: step 8 said "code below" with no code, and the Ready row was display-only. Both open
        # network.awai.agentaccess, which shows the code. Home must see that package (Android 11+ package visibility).
        host = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        body = host[host.index("public boolean openAgentAccess()"):]
        body = body[:body.index("@JavascriptInterface")]
        self.assertIn('if(!"home".equals(mode()))return false;', body)
        self.assertIn('new ComponentName("network.awai.agentaccess","network.awai.agentaccess.AgentAccessActivity")', body)
        self.assertNotIn("adb_wifi_enabled", body)
        self.assertIn('<package android:name="network.awai.agentaccess"/>', home_manifest())

    def test_agent_access_starts_pairing_after_tls_is_up(self):
        # AWAI-4349 item 1328 (7735HS, 2026-12-18): no pairing code and no _adb-tls-pairing service. The session must
        # start only once adbd's TLS port exists (persist.adb.wifi.guid is set then), and a fresh screen inside a
        # lease must start its own session instead of relying on the instance that pressed Turn on.
        src = (Path(__file__).parent / "agent-access/src/network/awai/agentaccess/AgentAccessActivity.java").read_text()
        turn_on = src[src.index("private void turnOn()"):src.index("private void turnOff()")]
        self.assertNotIn("enablePairingByPairingCode", turn_on)
        self.assertIn("requestPairing();", turn_on)
        start = src[src.index("private void tryStartPairing()"):src.index("private void clearPairing()")]
        self.assertIn("wirelessDebuggingOn() && connectPort() > 0", start)
        self.assertIn("AgentLease.active(this)", start)
        self.assertIn("mAdb.enablePairingByPairingCode();", start)
        on_resume = src[src.index("protected void onResume()"):src.index("protected void onPause()")]
        self.assertIn("startPairingIfIdle();", on_resume)
        idle = src[src.index("private void startPairingIfIdle()"):src.index("protected void onPause()")]
        self.assertIn("AgentLease.active(this)", idle)
        self.assertIn("requestPairing();", idle)
        on_stop = src[src.index("protected void onStop()"):src.index("private void turnOn()")]
        self.assertIn("mAdb.disablePairing()", on_stop)
        self.assertIn("AdbManager.WIRELESS_DEBUG_STATE_CHANGED_ACTION", src)

    def test_bold_text_reaches_the_page(self):
        # AWAI-4358 D40 (tick-50): Android "Bold text" left every Home weight unchanged (h1 500 before and after).
        host = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        client = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn('o.put("fontWeightAdjustment",fwa==Configuration.FONT_WEIGHT_ADJUSTMENT_UNDEFINED?0:fwa)', host)
        self.assertIn("setProperty('--awai-font-weight-adjust'", client)
        for name in ("client/client.css", "agent-home/agent-home.css"):
            css = (BUILD_PY.parent / name).read_text()
            self.assertNotRegex(css, r"font-weight:\s*[0-9]{3}\s*[;}]")
            self.assertIn("var(--awai-font-weight-adjust,0)", css)

    def test_reduced_motion_follows_live_changes(self):
        # AWAI-4358 D39 (tick-48): battery saver / animator scale 0 while Home was in front kept the background moving.
        host = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        self.assertIn("registerReceiver(powerSaveChanged,new IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)", host)
        self.assertIn("Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),false,animatorScaleChanged", host)
        self.assertIn("unregisterReceiver(powerSaveChanged);getContentResolver().unregisterContentObserver(animatorScaleChanged);", host)

    def test_page_view_survives_activity_relaunch(self):
        # AWAI-4358 D38 (tick-45): a system palette change relaunched Home and dropped All apps and its query.
        host = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        client = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn('out.putString("awai.route",keptRoute)', host)
        self.assertIn('saved.getString("awai.route")', host)
        self.assertIn("public String takeRestoredView(){String v=restoredView;restoredView=null;return v;}", host)
        self.assertIn("[route]||discover)();keepView();}", client)
        self.assertIn("q=>{query=q;keepView();fill();}", client)
        self.assertIn("const restored=restoreView();", client)

    def test_app_list_follows_package_changes_while_resumed(self):
        # AWAI-4358 D37 (tick-43): disabling an app while All apps was open kept its tile (124 before and after).
        host = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        self.assertIn("pf.addAction(Intent.ACTION_PACKAGE_REMOVED);pf.addAction(Intent.ACTION_PACKAGE_CHANGED);", host)
        self.assertIn('pf.addDataScheme("package");registerReceiver(packagesChanged,pf,', host)
        self.assertIn("unregisterReceiver(packagesChanged);", host)
        receiver = host.split("packagesChanged = new BroadcastReceiver()", 1)[1].split("};", 1)[0]
        self.assertIn("cachedApps=null;", receiver)

    def test_launcher_buttons_are_not_selectable_text(self):
        # AWAI-4358 D36 (tick-42): a long press on the All apps dock button selected "apps".
        ah = (BUILD_PY.parent / "agent-home/agent-home.css").read_text()
        cc = (BUILD_PY.parent / "client/client.css").read_text()
        self.assertIn(".ah-dock, .ah-root button { -webkit-user-select:none; user-select:none;", ah)
        self.assertIn(".app-button { -webkit-user-select:none; user-select:none;", cc)

    def test_drawer_search_enter_opens_first_match(self):
        # AWAI-4358 D35 (tick-42): Enter in the All apps search did nothing.
        src = (BUILD_PY.parent / "client/client.js").read_text()
        body = src.split("function drawer(){", 1)[1].split("\nfunction ", 1)[0]
        self.assertIn("e.key!=='Enter'||e.keyCode===229||!e.isTrusted||!searchKey(query)", body)
        self.assertIn("launch(t.id)", body)

    def test_drawer_search_filters_without_rebuilding_tiles(self):
        # AWAI-4358 D34 (tick-41): rebuilding ~120 tiles and icons per keystroke stalled the UI thread (input ANR).
        src = (BUILD_PY.parent / "client/client.js").read_text()
        body = src.split("function drawer(){", 1)[1].split("\nfunction ", 1)[0]
        self.assertIn("const tiles=native.apps.map(", body)
        fill = body.split("function fill(){", 1)[1]
        self.assertNotIn("replaceChildren", fill)
        self.assertNotIn("appButton(", fill)

    def test_pc_setup_does_not_depend_on_window_size(self):
        # AWAI-4358 D30 (tick-35): a split-screen window under 600 dp turned a finished PC into a phone and showed Setup.
        src = (BUILD_PY.parent / "home/src/network/awai/home/SetupPlatform.java").read_text()
        body = src.split("static boolean isPc(Context c){", 1)[1].split("static boolean hasEthernet", 1)[0]
        self.assertIn('if(pcSetup.getBoolean("complete",false)||pcSetup.getInt("stage",0)>0) return true;', body)
        self.assertIn("getMaximumWindowMetrics().getBounds()", body)
        self.assertNotIn("dm.widthPixels", body)

    def test_launcher3_home_filter_is_minus_one(self):
        patch = LAUNCHER3.read_text()
        touched = sorted(l[6:] for l in patch.splitlines() if l.startswith("+++ b/"))
        self.assertEqual(touched, ["AndroidManifest.xml", "quickstep/AndroidManifest-launcher.xml"])
        # quickstep/AndroidManifest-launcher.xml is Launcher3QuickStep's additional
        # manifest (packages/apps/Launcher3/Android.bp, `Launcher3QuickStep`), i.e. the
        # module handheld_system_ext.mk builds; AndroidManifest.xml is the Launcher3
        # module's own copy.
        for path in touched:
            block = patch.split(f"+++ b/{path}")[1].split("diff --git ")[0]
            lines = [l[1:] for l in block.splitlines()[1:] if l[:1] in "+ -"]
            idx = next(i for i, l in enumerate(lines) if 'android:priority="-1"' in l)
            self.assertIn("android.intent.category.HOME", "\n".join(lines[idx:idx + 8]), path)
            self.assertNotIn("LOCAL_PRIVILEGED_MODULE", block)
            self.assertNotIn("privapp", block)


class GuardBehaviour(unittest.TestCase):
    HOME = "a" * 64
    STORE = "b" * 64

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        script = root / "verify-apks.sh"
        script.write_text("\n".join(new_file_payload(text(), f"{APPS}/verify-apks.sh")) + "\n")
        script.chmod(0o755)
        self.script = script
        self.dir = root
        self.stub = root / "apksigner"
        self.stub.write_text(
            "#!/bin/sh\n"
            'case "$3" in\n'
            f'  *AwaiHome.apk) d={self.HOME} ;;\n'
            f'  *) d={self.STORE} ;;\n'
            "esac\n"
            'echo "Signer #1 certificate SHA-256 digest: $d"\n')
        self.stub.chmod(0o755)

    def tearDown(self):
        self.tmp.cleanup()

    def run_guard(self, *args):
        return subprocess.run(["/bin/sh", str(self.script), *args],
                              capture_output=True, text=True)

    def test_missing_apk_fails(self):
        r = self.run_guard(str(self.dir), str(self.stub), self.HOME, self.STORE)
        self.assertEqual(r.returncode, 1)
        self.assertIn("AWAI_APPS_FAIL: missing", r.stdout)
        self.assertNotIn("AWAI_APPS_OK", r.stdout)

    def test_unset_expected_signer_fails(self):
        (self.dir / "AwaiHome.apk").write_text("x")
        (self.dir / "AwaiStore.apk").write_text("x")
        r = self.run_guard(str(self.dir), str(self.stub), "", self.STORE)
        self.assertEqual(r.returncode, 1)
        self.assertIn("AWAI_HOME_EXPECTED_SIGNER_SHA256 is unset", r.stdout)

    def test_missing_apksigner_fails(self):
        (self.dir / "AwaiHome.apk").write_text("x")
        (self.dir / "AwaiStore.apk").write_text("x")
        r = self.run_guard(str(self.dir), "", self.HOME, self.STORE)
        self.assertEqual(r.returncode, 1)
        self.assertIn("AWAI_APKSIGNER is unset", r.stdout)

    def test_signer_mismatch_fails(self):
        (self.dir / "AwaiHome.apk").write_text("x")
        (self.dir / "AwaiStore.apk").write_text("x")
        r = self.run_guard(str(self.dir), str(self.stub), self.STORE, self.HOME)
        self.assertEqual(r.returncode, 1)
        self.assertIn("!= expected", r.stdout)

    def test_matching_signers_pass(self):
        (self.dir / "AwaiHome.apk").write_text("x")
        (self.dir / "AwaiStore.apk").write_text("x")
        r = self.run_guard(str(self.dir), str(self.stub), self.HOME, self.STORE)
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertTrue(r.stdout.startswith("AWAI_APPS_OK"))

    def test_unsigned_apk_fails(self):
        (self.dir / "AwaiHome.apk").write_text("x")
        (self.dir / "AwaiStore.apk").write_text("x")
        self.stub.write_text("#!/bin/sh\nexit 1\n")
        r = self.run_guard(str(self.dir), str(self.stub), self.HOME, self.STORE)
        self.assertEqual(r.returncode, 1)
        self.assertIn("apksigner verification failed", r.stdout)

    def test_development_flag_skips_the_comparison(self):
        (self.dir / "AwaiHome.apk").write_text("x")
        (self.dir / "AwaiStore.apk").write_text("x")
        r = self.run_guard(str(self.dir), "", "", "", "--allow-unverified")
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertIn("unverified", r.stdout)


@unittest.skipUnless(shutil.which("make"), "GNU make is not installed")
class MakeBehaviour(unittest.TestCase):
    """product.mk itself, included by make (the guard is a product-config include)."""

    HOME = "a" * 64
    STORE = "b" * 64

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        common = root / "device" / "virt" / "virtio-common"
        apps = common / "awai-apps"
        apps.mkdir(parents=True)
        (apps / "product.mk").write_text(
            "\n".join(new_file_payload(text(), f"{APPS}/product.mk")) + "\n")
        script = apps / "verify-apks.sh"
        script.write_text("\n".join(new_file_payload(text(), f"{APPS}/verify-apks.sh")) + "\n")
        script.chmod(0o755)
        self.stub = root / "apksigner"
        self.stub.write_text(
            "#!/bin/sh\n"
            'case "$3" in\n'
            f'  *AwaiHome.apk) d={self.HOME} ;;\n'
            f'  *) d={self.STORE} ;;\n'
            "esac\n"
            'echo "Signer #1 certificate SHA-256 digest: $d"\n')
        self.stub.chmod(0o755)
        self.apps = apps
        self.harness = root / "harness.mk"
        self.harness.write_text(
            f"COMMON_PATH := {common}\n"
            "include $(COMMON_PATH)/awai-apps/product.mk\n"
            "all:\n"
            "\t@echo PRODUCT_PACKAGES=[$(PRODUCT_PACKAGES)]\n")

    def tearDown(self):
        self.tmp.cleanup()

    def add_apks(self):
        (self.apps / "AwaiHome.apk").write_text("x")
        (self.apps / "AwaiStore.apk").write_text("x")

    def run_make(self, *args):
        r = subprocess.run(
            ["make", "-f", str(self.harness),
             f"AWAI_APKSIGNER={self.stub}", *args],
            capture_output=True, text=True)
        return r, r.stdout + r.stderr

    def test_missing_apk_stops_the_build(self):
        r, out = self.run_make(f"AWAI_HOME_EXPECTED_SIGNER_SHA256={self.HOME}",
                               f"AWAI_STORE_EXPECTED_SIGNER_SHA256={self.STORE}")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("AWAI_APPS_FAIL: missing", out)

    def test_without_apps_installs_nothing_on_a_development_build(self):
        r, out = self.run_make("AWAI_WITHOUT_APPS=1", "TARGET_BUILD_VARIANT=userdebug")
        self.assertEqual(r.returncode, 0, out)
        self.assertIn("AWAI_WITHOUT_APPS: Home/Store are NOT preinstalled", out)
        self.assertIn("PRODUCT_PACKAGES=[]", out)
        self.assertNotIn("AWAI_APPS_FAIL", out)

    def test_without_apps_is_refused_on_a_user_build(self):
        r, out = self.run_make("AWAI_WITHOUT_APPS=1", "TARGET_BUILD_VARIANT=user")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("AWAI_WITHOUT_APPS=1 is refused on release builds", out)
        self.assertNotIn("PRODUCT_PACKAGES=", out)

    def test_without_apps_is_refused_on_a_lineage_release(self):
        r, out = self.run_make("AWAI_WITHOUT_APPS=1", "TARGET_BUILD_VARIANT=userdebug",
                               "LINEAGE_BUILDTYPE=RELEASE")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("AWAI_WITHOUT_APPS=1 is refused on release builds", out)

    def test_without_apps_set_to_zero_keeps_the_guard(self):
        r, out = self.run_make("AWAI_WITHOUT_APPS=0", "TARGET_BUILD_VARIANT=userdebug")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("AWAI_APPS_FAIL: missing", out)

    def test_unverified_apks_are_allowed_on_a_development_build(self):
        self.add_apks()
        r, out = self.run_make("AWAI_ALLOW_UNVERIFIED_APKS=1", "TARGET_BUILD_VARIANT=userdebug",
                               "LINEAGE_BUILDTYPE=UNOFFICIAL")
        self.assertEqual(r.returncode, 0, out)
        self.assertIn("AWAI_ALLOW_UNVERIFIED_APKS=1: unverified APKs", out)
        self.assertIn("PRODUCT_PACKAGES=[AwaiHome AwaiStore]", out)

    def test_unverified_apks_are_refused_on_release_builds(self):
        self.add_apks()
        for variant, build_type in (("user", "UNOFFICIAL"), ("userdebug", "RELEASE")):
            with self.subTest(variant=variant, build_type=build_type):
                r, out = self.run_make("AWAI_ALLOW_UNVERIFIED_APKS=1",
                                       f"TARGET_BUILD_VARIANT={variant}",
                                       f"LINEAGE_BUILDTYPE={build_type}")
                self.assertNotEqual(r.returncode, 0, out)
                self.assertIn("AWAI_ALLOW_UNVERIFIED_APKS=1 is refused on release builds", out)
                self.assertNotIn("PRODUCT_PACKAGES=", out)

    def test_release_without_escape_requires_signer_pin(self):
        self.add_apks()
        r, out = self.run_make("TARGET_BUILD_VARIANT=userdebug", "LINEAGE_BUILDTYPE=RELEASE",
                               "AWAI_HOME_EXPECTED_SIGNER_SHA256=")
        self.assertNotEqual(r.returncode, 0, out)
        self.assertIn("AWAI_HOME_EXPECTED_SIGNER_SHA256 is unset", out)

    def test_release_rejects_failed_verification_even_with_matching_digest(self):
        self.add_apks()
        self.stub.write_text(self.stub.read_text() + "exit 1\n")
        r, out = self.run_make(f"AWAI_HOME_EXPECTED_SIGNER_SHA256={self.HOME}",
                               f"AWAI_STORE_EXPECTED_SIGNER_SHA256={self.STORE}",
                               "TARGET_BUILD_VARIANT=userdebug", "LINEAGE_BUILDTYPE=RELEASE")
        self.assertNotEqual(r.returncode, 0, out)
        self.assertIn("AWAI_APPS_FAIL: apksigner verification failed", out)
        self.assertNotIn("PRODUCT_PACKAGES=", out)

    def test_verified_apks_are_added(self):
        self.add_apks()
        r, out = self.run_make(f"AWAI_HOME_EXPECTED_SIGNER_SHA256={self.HOME}",
                               f"AWAI_STORE_EXPECTED_SIGNER_SHA256={self.STORE}",
                               "TARGET_BUILD_VARIANT=userdebug")
        self.assertEqual(r.returncode, 0, out)
        self.assertIn("PRODUCT_PACKAGES=[AwaiHome AwaiStore]", out)


class ApplyWiring(unittest.TestCase):
    def test_home_press_resets_page_zoom(self):
        # AWAI-4358 D93: at 3x nothing on Home could be read, and the Home button kept the zoom.
        java = (BUILD_PY.parent / "shared/src/network/awai/platform/HostActivity.java").read_text()
        self.assertIn('if("home".equals(mode()))resetZoom();', java)
        self.assertIn("web.zoomBy(0.02f)", java)

    def test_double_click_does_not_press_the_next_page(self):
        # AWAI-4358 D94: a double click on All apps opened the app drawn under the pointer.
        js = (BUILD_PY.parent / "client/client.js").read_text()
        self.assertIn("if(next!==from)pageShownAt=performance.now();", js)
        self.assertIn("e.isTrusted&&e.detail>0&&e.timeStamp-pageShownAt<500", js)

    def test_pc_relink_transition_exists(self):
        # AWAI-4358 D95: setup-state.ts asks the host to relink; without the PC case Home stayed an error line.
        java = (BUILD_PY.parent / "home/src/network/awai/home/SetupPlatform.java").read_text()
        pc = java[java.index("boolean pcTransition("):]
        self.assertLess(pc.index('"relink".equals(action)'), pc.index('if(s.getBoolean("complete")) return false;'))
        # D96: so does linking an account after setup.
        self.assertLess(pc.index('"link-after-setup".equals(action)'), pc.index('if(s.getBoolean("complete")) return false;'))

    def test_apply_py_applies_home_and_taskbar_patches(self):
        apply = (HERE / "apply.py").read_text()
        self.assertIn("virtio-common-awai-apps.patch", apply)
        self.assertIn("launcher3-home-priority-fallback.patch", apply)
        self.assertIn("launcher3-taskbar-single-app-without-recents.patch", apply)
        self.assertIn("packages/apps/Launcher3", apply)


if __name__ == "__main__":
    unittest.main()
