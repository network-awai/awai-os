/*
 * SPDX-License-Identifier: Apache-2.0
 */
package com.android.launcher3.taskbar;

import static android.app.WindowConfiguration.ACTIVITY_TYPE_HOME;
import static android.app.WindowConfiguration.ACTIVITY_TYPE_RECENTS;
import static android.app.WindowConfiguration.WINDOWING_MODE_FREEFORM;
import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
import static android.view.WindowManager.LayoutParams.TYPE_NAVIGATION_BAR_PANEL;
import static com.android.launcher3.util.Executors.getTaskbarUiThread;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_BOUNCER_SHOWING;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_NOTIFICATION_PANEL_VISIBLE;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_QUICK_SETTINGS_EXPANDED;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_SCREEN_PINNING;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_STATUS_BAR_KEYGUARD_SHOWING;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_STATUS_BAR_KEYGUARD_SHOWING_OCCLUDED;

import android.app.ActivityManager.RunningTaskInfo;
import android.app.ActivityOptions;
import android.app.ActivityTaskManager;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.LauncherActivityInfo;
import android.content.pm.LauncherApps;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Process;
import android.provider.Settings;
import android.util.Log;
import android.view.Gravity;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.WindowMetrics;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.android.launcher3.R;
import com.android.systemui.shared.system.TaskStackChangeListener;
import com.android.systemui.shared.system.TaskStackChangeListeners;
import com.android.wm.shell.shared.desktopmode.DesktopModeStatus;

import java.text.Collator;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Primary display rail for the Awai Mainline Generic development build. */
final class ItonamiTaskbar {
    private static final String TAG = "ItonamiTaskbar";
    private static final String ITONAMI_PACKAGE = "network.itonami.app";
    private static final String HOME_PACKAGE = "network.awai.home";
    private static final String STORE_PACKAGE = "network.awai.store";
    private static final int RAIL_WIDTH_DP = 224;
    private static final int BACKGROUND = 0xff0d233b;
    private static final int BUTTON = 0xff174c86;
    private static final int CAPTION = 0xffbecfe3;
    private static final long BLOCKED_STATES = SYSUI_STATE_BOUNCER_SHOWING
            | SYSUI_STATE_STATUS_BAR_KEYGUARD_SHOWING
            | SYSUI_STATE_STATUS_BAR_KEYGUARD_SHOWING_OCCLUDED
            | SYSUI_STATE_SCREEN_PINNING
            | SYSUI_STATE_NOTIFICATION_PANEL_VISIBLE
            | SYSUI_STATE_QUICK_SETTINGS_EXPANDED;

    private final TaskbarActivityContext mTaskbar;
    private final Context mPanelContext;
    private final LauncherApps mApps;
    private final WindowManager mWindows;
    private final TaskStackChangeListener mForegroundListener = new TaskStackChangeListener() {
        @Override
        public void onTaskStackChanged() {
            getTaskbarUiThread().execute(ItonamiTaskbar.this::refreshForeground);
        }
    };
    private ScrollView mRail;
    private boolean mListening;
    private boolean mForegroundAllowsRail;
    private boolean mSetupVisible;
    private boolean mUserUnlocked;
    private boolean mShowAll;
    private long mSysuiFlags;

    ItonamiTaskbar(TaskbarActivityContext taskbar, Context panelContext) {
        mTaskbar = taskbar;
        mPanelContext = panelContext;
        mApps = panelContext.getSystemService(LauncherApps.class);
        mWindows = panelContext.getSystemService(WindowManager.class);
    }

    static boolean isSupported(TaskbarActivityContext taskbar) {
        return "Generic_x86_64".equals(Build.DEVICE) && taskbar.isPrimaryDisplay();
    }

    void init(boolean userUnlocked) {
        mUserUnlocked = userUnlocked;
        mSetupVisible = false;
        if (!mListening) {
            mListening = true;
            TaskStackChangeListeners.getInstance().registerTaskStackListener(mForegroundListener);
        }
        refreshForeground();
    }

    void destroy() {
        mListening = false;
        TaskStackChangeListeners.getInstance().unregisterTaskStackListener(mForegroundListener);
        remove();
    }

    private void refreshForeground() {
        if (!mListening) {
            return;
        }
        List<RunningTaskInfo> tasks = ActivityTaskManager.getInstance()
                .getTasks(1, false, false, mTaskbar.getDisplayId());
        mForegroundAllowsRail = !tasks.isEmpty() && permitsRail(tasks.getFirst());
        update(mSysuiFlags);
    }

    private boolean permitsRail(RunningTaskInfo task) {
        int activityType = task.getActivityType();
        if (activityType == ACTIVITY_TYPE_HOME || activityType == ACTIVITY_TYPE_RECENTS) {
            return true;
        }
        if (task.getWindowingMode() != WINDOWING_MODE_FREEFORM) {
            return false;
        }
        WindowMetrics display = mWindows.getMaximumWindowMetrics();
        int leftInset = display.getWindowInsets().getInsetsIgnoringVisibility(
                WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()).left;
        int railRight = display.getBounds().left + leftInset + dp(RAIL_WIDTH_DP);
        return task.configuration.windowConfiguration.getBounds().left >= railRight;
    }

    void setSetupVisible(boolean visible) {
        mSetupVisible = visible;
        update(mSysuiFlags);
    }

    void update(long flags) {
        mSysuiFlags = flags;
        if (!canShow()) {
            remove();
        } else if (mRail == null) {
            show();
        }
    }

    void remove() {
        if (mRail != null) {
            mWindows.removeViewImmediate(mRail);
            mRail = null;
            mShowAll = false;
            mTaskbar.setItonamiRailVisible(false);
        }
    }

    private boolean canShow() {
        KeyguardManager keyguard = mPanelContext.getSystemService(KeyguardManager.class);
        Configuration config = mPanelContext.getResources().getConfiguration();
        return mForegroundAllowsRail && mUserUnlocked && mTaskbar.isUserSetupComplete() && !mSetupVisible
                && mTaskbar.isTaskbarEnabled() && !mTaskbar.isInKidsMode()
                && mTaskbar.getTaskbarFeatureEvaluator().isPinned()
                && (mSysuiFlags & BLOCKED_STATES) == 0 && !keyguard.isKeyguardLocked()
                && config.screenWidthDp >= 840
                && DesktopModeStatus.canEnterDesktopMode(mPanelContext);
    }

    private void show() {
        ScrollView rail = new ScrollView(mPanelContext);
        rail.setBackgroundColor(BACKGROUND);
        rail.setFillViewport(true);
        WindowManager.LayoutParams params = mTaskbar.createDefaultWindowLayoutParams(
                TYPE_NAVIGATION_BAR_PANEL, "Awai Launcher taskbar");
        params.width = dp(RAIL_WIDTH_DP);
        params.height = MATCH_PARENT;
        params.gravity = Gravity.LEFT | Gravity.TOP;
        params.flags = FLAG_NOT_FOCUSABLE;
        params.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
        params.setFitInsetsTypes(WindowInsets.Type.statusBars()
                | WindowInsets.Type.navigationBars() | WindowInsets.Type.displayCutout());
        params.accessibilityTitle = mPanelContext.getText(R.string.itonami_launcher_name);
        try {
            mWindows.addView(rail, params);
        } catch (WindowManager.BadTokenException | WindowManager.InvalidDisplayException e) {
            Log.w(TAG, "Could not attach Itonami taskbar", e);
            return;
        }
        mRail = rail;
        render();
        mTaskbar.setItonamiRailVisible(true);
    }

    private void render() {
        LinearLayout list = new LinearLayout(mPanelContext);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(dp(20), dp(24), dp(20), dp(20));
        mRail.removeAllViews();
        mRail.addView(list);
        heading(list, R.string.itonami_launcher_name, 19, Color.WHITE);
        heading(list, R.string.itonami_launcher_agents, 13, CAPTION);
        if (!addPinnedApp(list, ITONAMI_PACKAGE, R.string.itonami_launcher_manimani)
                && !addPinnedApp(list, HOME_PACKAGE, R.string.itonami_launcher_manimani)) {
            heading(list, R.string.itonami_launcher_manimani_unavailable, 13, CAPTION);
        }
        heading(list, R.string.itonami_launcher_apps, 13, CAPTION);
        button(list, mPanelContext.getText(mShowAll ? R.string.itonami_launcher_hide_apps
                : R.string.all_apps_label), () -> {
                    mShowAll = !mShowAll;
                    render();
                });
        addPinnedApp(list, STORE_PACKAGE, R.string.itonami_launcher_store);
        button(list, mPanelContext.getText(R.string.itonami_launcher_settings),
                () -> launch(new Intent(Settings.ACTION_SETTINGS)
                        .setPackage("com.android.settings")));
        if (mShowAll) {
            List<LauncherActivityInfo> apps = new ArrayList<>(
                    mApps.getActivityList(null, Process.myUserHandle()));
            Collator collator = Collator.getInstance(Locale.getDefault());
            apps.sort((a, b) -> collator.compare(a.getLabel().toString(), b.getLabel().toString()));
            for (LauncherActivityInfo app : apps) {
                button(list, app.getLabel(), () -> launch(launcherIntent(app)));
            }
        }
    }

    private boolean addPinnedApp(LinearLayout list, String packageName, int label) {
        List<LauncherActivityInfo> entries =
                mApps.getActivityList(packageName, Process.myUserHandle());
        if (entries.isEmpty()) {
            return false;
        }
        Intent intent = launcherIntent(entries.getFirst());
        button(list, mPanelContext.getText(label), () -> launch(new Intent(intent)));
        return true;
    }

    private Intent launcherIntent(LauncherActivityInfo activity) {
        return new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .setComponent(activity.getComponentName());
    }

    private void launch(Intent intent) {
        if (!canShow()) {
            return;
        }
        WindowMetrics metrics = mWindows.getMaximumWindowMetrics();
        Rect bounds = new Rect(metrics.getBounds());
        Insets insets = metrics.getWindowInsets().getInsetsIgnoringVisibility(
                WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
        int margin = dp(12);
        bounds.inset(insets.left + dp(RAIL_WIDTH_DP) + margin, insets.top + margin,
                insets.right + margin, insets.bottom + margin);
        ActivityOptions options = ActivityOptions.makeBasic();
        options.setLaunchDisplayId(mTaskbar.getDisplayId());
        options.setLaunchWindowingMode(WINDOWING_MODE_FREEFORM);
        options.setLaunchBounds(bounds);
        try {
            mPanelContext.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    options.toBundle());
        } catch (ActivityNotFoundException | SecurityException e) {
            Toast.makeText(mPanelContext, R.string.activity_not_found, Toast.LENGTH_SHORT).show();
        }
    }

    private void heading(LinearLayout list, int label, int size, int color) {
        TextView title = new TextView(mPanelContext);
        title.setText(label);
        title.setTextSize(size);
        title.setTextColor(color);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setAccessibilityHeading(true);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        params.bottomMargin = dp(10);
        params.topMargin = dp(12);
        list.addView(title, params);
    }

    private void button(LinearLayout list, CharSequence label, Runnable click) {
        Button button = new Button(mPanelContext);
        button.setAllCaps(false);
        button.setText(label);
        button.setTextColor(Color.WHITE);
        button.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        button.setPadding(dp(14), dp(8), dp(14), dp(8));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(BUTTON);
        shape.setCornerRadius(dp(8));
        button.setBackground(new android.graphics.drawable.RippleDrawable(
                android.content.res.ColorStateList.valueOf(0x55ffffff), shape, null));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        params.bottomMargin = dp(8);
        button.setMinHeight(dp(44));
        button.setOnClickListener(view -> click.run());
        list.addView(button, params);
    }

    private int dp(int value) {
        return Math.round(value * mPanelContext.getResources().getDisplayMetrics().density);
    }
}
