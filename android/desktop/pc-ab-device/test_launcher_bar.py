import re
import unittest
from pathlib import Path

ANDROID = Path(__file__).resolve().parents[2]
HOME = ANDROID / "home/src/network/awai/home"


class LauncherBar(unittest.TestCase):
    """AWAI-5088: the launcher's bar stayed over Home and over every app after an unlock."""

    def test_home_hears_the_unlock(self):
        # System UI sends USER_PRESENT, so a receiver that is not exported never hears it.
        rule = (HOME / "LaunchRuleProvider.java").read_text()
        self.assertIn("new IntentFilter(Intent.ACTION_USER_PRESENT), Context.RECEIVER_EXPORTED)", rule)
        self.assertIn("UnlockedActivity.show(app);", rule)
        self.assertIn('android:name="network.awai.home.UnlockedActivity" android:exported="false"', (ANDROID / "build.py").read_text())

    def test_home_looks_once_after_the_setup(self):
        # The end of the first setup changes no open task either. One look for each start of Home, kept until the setup is over.
        page = (HOME / "UnlockedActivity.java").read_text()
        self.assertRegex(page, r"if \(firstLook && [^;]*DEVICE_PROVISIONED, 0\) == 1\s+&& [^;]*user_setup_complete\", 0\) == 1\) show\(context\);")
        self.assertLess(page.index("firstLook = false;"), page.index("context.startActivity("))
        self.assertIn("if (focused) UnlockedActivity.atFront(this);", (HOME / "HomeActivity.java").read_text())

    def test_settings_open_outside_homes_task(self):
        # A page of Android's settings inside Home's own task had the same effect.
        plain = re.compile(r"startActivity\((intent|new Intent\(Settings\.ACTION_(DREAM_)?SETTINGS\))\)")
        self.assertRegex("startActivity(new Intent(Settings.ACTION_SETTINGS))", plain)
        self.assertNotRegex((HOME / "AppearanceActivity.java").read_text(), plain)
        host = (ANDROID / "shared/src/network/awai/platform/HostActivity.java").read_text()
        self.assertNotRegex(host, r"startActivity\(new Intent\(Settings\.ACTION_(DREAM_)?SETTINGS\)\)")
        self.assertIn("ACTION_SET_NEW_PASSWORD).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)", (HOME / "ClosedApp.java").read_text())
        self.assertIn("Intent i=new Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);", host)


if __name__ == "__main__":
    unittest.main()
