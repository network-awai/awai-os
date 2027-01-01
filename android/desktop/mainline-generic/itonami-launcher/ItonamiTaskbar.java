/*
 * SPDX-License-Identifier: Apache-2.0
 */
package com.android.launcher3.taskbar;

import static android.app.WindowConfiguration.ACTIVITY_TYPE_ASSISTANT;
import static android.app.WindowConfiguration.ACTIVITY_TYPE_HOME;
import static android.app.WindowConfiguration.ACTIVITY_TYPE_RECENTS;
import static android.app.WindowConfiguration.WINDOWING_MODE_FREEFORM;
import static android.app.WindowConfiguration.WINDOWING_MODE_FULLSCREEN;
import static android.app.WindowConfiguration.WINDOWING_MODE_PINNED;
import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
import static android.view.WindowManager.LayoutParams.TYPE_NAVIGATION_BAR_PANEL;

import static com.android.launcher3.taskbar.TaskbarStashController.FLAG_IN_APP;
import static com.android.launcher3.taskbar.TaskbarStashController.FLAG_IN_STASHED_LAUNCHER_STATE;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_BOUNCER_SHOWING;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_NOTIFICATION_PANEL_VISIBLE;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_QUICK_SETTINGS_EXPANDED;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_SCREEN_PINNING;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_STATUS_BAR_KEYGUARD_SHOWING;
import static com.android.systemui.shared.system.QuickStepContract.SYSUI_STATE_STATUS_BAR_KEYGUARD_SHOWING_OCCLUDED;

import android.app.ActivityOptions;
import android.app.ActivityManager.RunningTaskInfo;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.LauncherActivityInfo;
import android.content.pm.LauncherApps;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.WindowMetrics;
import android.widget.Button;
import android.widget.GridLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.android.launcher3.R;
import com.android.launcher3.util.AwaiLaunchRule;
import com.android.systemui.shared.system.ActivityManagerWrapper;
import com.android.systemui.shared.system.TaskStackChangeListener;
import com.android.systemui.shared.system.TaskStackChangeListeners;
import com.android.wm.shell.shared.desktopmode.DesktopModeStatus;

import java.util.List;

/** Primary display rail for the Awai Mainline Generic development build. */
final class ItonamiTaskbar {
    private static final String TAG = "ItonamiTaskbar";
    private static final String ITONAMI_PACKAGE = "network.itonami.app";
    private static final String HOME_PACKAGE = "network.awai.home";
    private static final String STORE_PACKAGE = "network.awai.store";
    private static final int RAIL_WIDTH_DP = 224;
    private static final String SETTINGS_PACKAGE = "com.android.settings";
    private static final int APP_TARGET_DP = 48;
    private static final int APP_ICON_DP = 28;
    private static final int GAP_DP = 8;
    // An unlock changes no task, and a task is visible only a moment later (AWAI-5088).
    private static final int LOOKS = 12;
    private static final int LOOK_AGAIN_MS = 250;

    // Awai Android semantic tokens from the desktop design's Asa and Yoru modes.
    private record RailColors(int surface, int selection, int ink, int caption, int accent,
            int onAccent) { }
    private static final RailColors ASA = new RailColors(
            0xfff5f6f8, 0xffe1eaff, 0xff182332, 0xff485c74, 0xff1e50a2, Color.WHITE);
    private static final RailColors YORU = new RailColors(
            0xff272422, 0xff26354e, Color.WHITE, 0xffb8b8b7, 0xffb5cfff, 0xff182332);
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
    private ScrollView mRail;
    private boolean mSetupVisible;
    private boolean mUserUnlocked;
    private boolean mListening;
    private boolean mFullscreenTask = true;
    private final Handler mHandler = new Handler(Looper.getMainLooper());
    private final Runnable mLookAgain = this::look;
    private int mLooksLeft;
    private RailColors mColors;
    private final TaskStackChangeListener mTaskListener = new TaskStackChangeListener() {
        @Override
        public void onTaskStackChanged() {
            refreshForegroundTask();
        }

        @Override
        public void onTaskMovedToFront(RunningTaskInfo taskInfo) {
            refreshForegroundTask();
        }
    };
    private long mSysuiFlags;

    ItonamiTaskbar(TaskbarActivityContext taskbar, Context panelContext) {
        mTaskbar = taskbar;
        mPanelContext = panelContext;
        mApps = panelContext.getSystemService(LauncherApps.class);
        mWindows = panelContext.getSystemService(WindowManager.class);
    }

    static boolean isSupported(TaskbarActivityContext taskbar) {
        // The 7735HS Generic x86_64 product, and two development products that
        // are never shipped (AWAI-4244): the ARM64 AVD built by android/avd/build.sh
        // and the x86_64 Cuttlefish product used for the launcher QA on gad.
        boolean target = "Generic_x86_64".equals(Build.DEVICE)
                || "lineage_sdk_awai_arm64".equals(Build.PRODUCT)
                || "lineage_cf_phone_x86_64".equals(Build.PRODUCT);
        return target && taskbar.isPrimaryDisplay();
    }

    void init(boolean userUnlocked) {
        mUserUnlocked = userUnlocked;
        mSetupVisible = false;
        if (!mListening) {
            TaskStackChangeListeners.getInstance().registerTaskStackListener(mTaskListener);
            mListening = true;
        }
        // The taskbar is still being set up here, so the first look comes later.
        mFullscreenTask = true;
        mLooksLeft = LOOKS;
        mHandler.postDelayed(mLookAgain, LOOK_AGAIN_MS);
    }

    void setSetupVisible(boolean visible) {
        mSetupVisible = visible;
        refreshForegroundTask();
    }

    void update(long flags) {
        boolean uncovered = (mSysuiFlags & BLOCKED_STATES) != 0 && (flags & BLOCKED_STATES) == 0;
        mSysuiFlags = flags;
        if (uncovered) {
            refreshForegroundTask();
        } else {
            showOrRemove();
        }
    }

    private void showOrRemove() {
        if (!canShow()) {
            remove();
        } else if (mRail == null) {
            show();
        }
    }

    void destroy() {
        if (mListening) {
            TaskStackChangeListeners.getInstance().unregisterTaskStackListener(mTaskListener);
            mListening = false;
        }
        mHandler.removeCallbacks(mLookAgain);
        remove();
    }

    private void remove() {
        if (mRail != null) {
            mWindows.removeViewImmediate(mRail);
            mRail = null;
            mTaskbar.setItonamiRailVisible(false);
        }
    }

    private boolean canShow() {
        KeyguardManager keyguard = mPanelContext.getSystemService(KeyguardManager.class);
        Configuration config = mPanelContext.getResources().getConfiguration();
        return mUserUnlocked && mTaskbar.isUserSetupComplete() && !mSetupVisible
                && mTaskbar.isTaskbarEnabled() && !mTaskbar.isInKidsMode()
                && mTaskbar.getTaskbarFeatureEvaluator().isPinned()
                && (mSysuiFlags & BLOCKED_STATES) == 0 && !keyguard.isKeyguardLocked()
                && config.screenWidthDp >= 840
                && DesktopModeStatus.canEnterDesktopMode(mPanelContext)
                && (!mFullscreenTask || mTaskbar.isInOverview());
    }

    /** Looks at the tasks now and for a few seconds more. */
    private void refreshForegroundTask() {
        mLooksLeft = LOOKS;
        look();
    }

    private void look() {
        mHandler.removeCallbacks(mLookAgain);
        if (!mListening) {
            return;
        }
        RunningTaskInfo[] tasks = ActivityManagerWrapper.getInstance().getRunningTasks(false);
        mFullscreenTask = hasFullscreenForegroundTask(tasks);
        showOrRemove();
        if (!showsRecents(tasks)) {
            bringBackAppRow();
        }
        if (--mLooksLeft > 0) {
            mHandler.postDelayed(mLookAgain, LOOK_AGAIN_MS);
        }
    }

    /**
     * With another app as Home, FallbackTaskbarUIController hides the row of app icons for "recent
     * apps", and most ways out of it leave the row hidden, in Home and in every app (AWAI-5177).
     */
    private void bringBackAppRow() {
        TaskbarControllers controllers = mTaskbar.getControllers();
        TaskbarStashController stash = controllers.taskbarStashController;
        if (stash.isInApp() || !(controllers.uiController instanceof FallbackTaskbarUIController)) {
            return;
        }
        stash.updateStateForFlag(FLAG_IN_STASHED_LAUNCHER_STATE, false);
        stash.updateStateForFlag(FLAG_IN_APP, true);
        stash.applyState();
    }

    private boolean showsRecents(RunningTaskInfo[] tasks) {
        for (RunningTaskInfo task : tasks) {
            if (task.displayId == mTaskbar.getDisplayId() && task.isVisible
                    && task.getActivityType() == ACTIVITY_TYPE_RECENTS) {
                return true;
            }
        }
        return false;
    }

    /** Also true while no task is visible: then nobody knows yet what the rail would cover. */
    private boolean hasFullscreenForegroundTask(RunningTaskInfo[] tasks) {
        for (RunningTaskInfo task : tasks) {
            if (task.displayId != mTaskbar.getDisplayId() || !task.isVisible
                    || task.getWindowingMode() == WINDOWING_MODE_PINNED
                    || task.getActivityType() == ACTIVITY_TYPE_ASSISTANT) {
                continue;
            }
            if (task.getActivityType() == ACTIVITY_TYPE_HOME) {
                // Home, and every page that Home opens in its own task.
                return task.topActivity == null
                        || !mPanelContext.getPackageName().equals(task.topActivity.getPackageName());
            }
            return task.getActivityType() != ACTIVITY_TYPE_RECENTS
                    && (task.getWindowingMode() == WINDOWING_MODE_FULLSCREEN
                            || overlapsRailFreeform(task));
        }
        return true;
    }

    private boolean overlapsRailFreeform(RunningTaskInfo task) {
        if (task.getWindowingMode() != WINDOWING_MODE_FREEFORM) {
            return false;
        }
        WindowMetrics metrics = mWindows.getMaximumWindowMetrics();
        Rect display = metrics.getBounds();
        Insets insets = metrics.getWindowInsets().getInsetsIgnoringVisibility(
                WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
        Rect bounds = task.configuration.windowConfiguration.getBounds();
        return bounds.left < display.left + insets.left + dp(RAIL_WIDTH_DP);
    }

    private void show() {
        ScrollView rail = new ScrollView(mPanelContext);
        Configuration config = mPanelContext.getResources().getConfiguration();
        mColors = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES ? YORU : ASA;
        rail.setBackgroundColor(mColors.surface());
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
        heading(list, R.string.itonami_launcher_name, 19, mColors.ink());
        button(list, R.string.all_apps_label, true,
                view -> mTaskbar.getControllers().taskbarAllAppsController.toggle());
        button(list, R.string.itonami_launcher_recents, false,
                view -> mTaskbar.getControllers().navButtonController.onButtonClick(
                        TaskbarNavButtonController.BUTTON_RECENTS, view));

        heading(list, R.string.itonami_launcher_apps, 13, mColors.caption());
        GridLayout pinned = new GridLayout(mPanelContext);
        pinned.setColumnCount(3);
        list.addView(pinned);
        if (!addPinnedApp(pinned, ITONAMI_PACKAGE, R.string.itonami_launcher_manimani)
                && !addPinnedApp(pinned, HOME_PACKAGE, R.string.itonami_launcher_manimani)) {
            heading(list, R.string.itonami_launcher_manimani_unavailable, 13, mColors.caption());
        }
        addPinnedApp(pinned, STORE_PACKAGE, R.string.itonami_launcher_store);
        addPinnedApp(pinned, SETTINGS_PACKAGE, R.string.itonami_launcher_settings);
    }

    private boolean addPinnedApp(GridLayout grid, String packageName, int label) {
        List<LauncherActivityInfo> entries =
                mApps.getActivityList(packageName, Process.myUserHandle());
        if (entries.isEmpty()) {
            return false;
        }
        LauncherActivityInfo activity = entries.getFirst();
        CharSequence name = mPanelContext.getText(label);
        ImageButton icon = new ImageButton(mPanelContext);
        icon.setImageDrawable(activity.getBadgedIcon(
                mPanelContext.getResources().getDisplayMetrics().densityDpi));
        icon.setScaleType(ImageView.ScaleType.FIT_CENTER);
        int padding = dp((APP_TARGET_DP - APP_ICON_DP) / 2);
        icon.setPadding(padding, padding, padding, padding);
        icon.setBackground(buttonBackground(mColors.selection()));
        icon.setContentDescription(name);
        icon.setTooltipText(name);
        icon.setOnClickListener(view -> launch(launcherIntent(activity)));
        GridLayout.LayoutParams params = new GridLayout.LayoutParams();
        params.width = dp(APP_TARGET_DP);
        params.height = dp(APP_TARGET_DP);
        params.setMarginEnd(dp(GAP_DP));
        params.bottomMargin = dp(GAP_DP);
        grid.addView(icon, params);
        return true;
    }

    private Intent launcherIntent(LauncherActivityInfo activity) {
        return new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .setComponent(activity.getComponentName());
    }

    private void launch(Intent intent) {
        if (!canShow() || AwaiLaunchRule.refuses(mPanelContext, intent)) {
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

    private void button(LinearLayout list, int label, boolean primary,
            View.OnClickListener click) {
        Button button = new Button(mPanelContext);
        button.setAllCaps(false);
        button.setText(label);
        button.setTextColor(primary ? mColors.onAccent() : mColors.ink());
        button.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        button.setPadding(dp(14), dp(8), dp(14), dp(8));
        button.setBackground(buttonBackground(primary ? mColors.accent() : mColors.selection()));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        params.bottomMargin = dp(GAP_DP);
        button.setMinHeight(dp(APP_TARGET_DP));
        button.setOnClickListener(click);
        list.addView(button, params);
    }

    private RippleDrawable buttonBackground(int color) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(8));
        return new RippleDrawable(ColorStateList.valueOf(0x3d808080), shape, null);
    }

    private int dp(int value) {
        return Math.round(value * mPanelContext.getResources().getDisplayMetrics().density);
    }
}
