/*
 * Copyright (C) 2026 Awai Network
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.android.launcher3.util;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import android.widget.Toast;

import androidx.annotation.Nullable;

import com.android.launcher3.R;

/**
 * Awai Home decides whether the person at this device may open an app (AWAI-181). The bar and the
 * app list ask it, so that they are not a way around the rule.
 */
public final class AwaiLaunchRule {
    private static final String TAG = "AwaiLaunchRule";
    private static final String AUTHORITY = "network.awai.home.launch";
    private static final String METHOD = "may-open-v1";

    private AwaiLaunchRule() {}

    /** Returns true, after saying why, when the app must stay closed. */
    public static boolean refuses(Context context, @Nullable Intent intent) {
        ComponentName component = intent == null ? null : intent.getComponent();
        return refuses(context, component != null ? component.getPackageName()
                : intent == null ? null : intent.getPackage());
    }

    /** Returns true, after saying why, when the app must stay closed. */
    public static boolean refuses(Context context, @Nullable String packageName) {
        // An intent without a target starts no particular app; the launcher's own screens are not apps.
        if (packageName == null || packageName.equals(context.getPackageName())) return false;
        // A build without Awai Home has no such rule.
        if (context.getPackageManager().resolveContentProvider(AUTHORITY, 0) == null) return false;
        Bundle answer = null;
        try {
            answer = context.getContentResolver().call(AUTHORITY, METHOD, packageName, null);
        } catch (RuntimeException e) {
            Log.w(TAG, "Home did not answer", e);
        }
        if (answer != null && answer.getBoolean("open")) return false;
        String why = answer == null ? null : answer.getString("message");
        Toast.makeText(context, why != null ? why : context.getString(R.string.activity_not_found),
                Toast.LENGTH_LONG).show();
        return true;
    }
}
