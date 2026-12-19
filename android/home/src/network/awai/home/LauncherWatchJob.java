package network.awai.home;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Handler;
import android.os.Looper;
import java.util.Iterator;
import java.util.TreeSet;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** One local periodic check for all explicitly subscribed saved conversations in this Android user.
 * Never sends prompts, starts an Activity, contacts a provider, or holds an operation grant. */
public final class LauncherWatchJob extends JobService {
    private static final int ID = 45341;
    private static final long PERIOD = 15L * 60 * 1000;
    private volatile Thread active;

    static boolean scheduled(Context app) {
        JobInfo job = app.getSystemService(JobScheduler.class).getPendingJob(ID);
        return job != null && job.getService().equals(new ComponentName(app, LauncherWatchJob.class))
            && job.isPeriodic() && job.isPersisted();
    }

    static boolean schedule(Context app) {
        if (scheduled(app)) return true;
        JobScheduler jobs = app.getSystemService(JobScheduler.class);
        if (jobs.getPendingJob(ID) != null) return false;
        JobInfo info = new JobInfo.Builder(ID,new ComponentName(app,LauncherWatchJob.class))
            .setPeriodic(PERIOD).setPersisted(true).build();
        return jobs.schedule(info) == JobScheduler.RESULT_SUCCESS && scheduled(app);
    }

    static boolean needed(JSONObject entries) throws Exception {
        for (Iterator<String> ids=entries.keys(); ids.hasNext();)
            if (entries.getJSONObject(ids.next()).has("watch")) return true;
        return false;
    }

    static void cancelIfUnused(Context app, JSONObject entries) throws Exception {
        if (!needed(entries) && scheduled(app)) app.getSystemService(JobScheduler.class).cancel(ID);
    }

    // Only launcher-visible package IDs and versions. A package changing mid-scan invalidates the sample.
    static JSONObject sample(Context app) throws Exception {
        PackageManager pm = app.getPackageManager();
        Intent launcher = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        TreeSet<String> packages = new TreeSet<>();
        for (ResolveInfo item : pm.queryIntentActivities(launcher,0)) {
            if (item.activityInfo == null || !item.activityInfo.exported) continue;
            String name = item.activityInfo.packageName;
            if (!app.getPackageName().equals(name) && name.matches("[A-Za-z][A-Za-z0-9_.]{0,254}"))
                packages.add(name);
        }
        if (packages.isEmpty() || packages.size() > 1024) throw new IllegalStateException();
        JSONObject current = new JSONObject();
        for (String name : packages) {
            if (Thread.currentThread().isInterrupted()) throw new InterruptedException();
            current.put(name,Long.toString(pm.getPackageInfo(name,0).getLongVersionCode()));
        }
        return current;
    }

    static JSONObject start(Context app) throws Exception {
        return new JSONObject().put("id",UUID.randomUUID().toString()).put("base",sample(app))
            .put("checkedAt",System.currentTimeMillis());
    }

    // Compare against the last acknowledged snapshot. Several changes coalesce into one current report.
    static void check(JSONObject watch,JSONObject current,long time) throws Exception {
        JSONObject base = watch.getJSONObject("base");
        JSONArray added = new JSONArray(), removed = new JSONArray(), changed = new JSONArray();
        for (Iterator<String> keys=current.keys(); keys.hasNext();) {
            String name = keys.next();
            if (!base.has(name)) added.put(name);
            else if (!base.getString(name).equals(current.getString(name))) changed.put(name);
        }
        for (Iterator<String> keys=base.keys(); keys.hasNext();) {
            String name = keys.next();
            if (!current.has(name)) removed.put(name);
        }
        watch.put("checkedAt",time);
        if (added.length()+removed.length()+changed.length()==0) {
            watch.remove("report");
            watch.remove("next");
        } else if (!current.toString().equals(String.valueOf(watch.optJSONObject("next")))) {
            watch.put("next",current).put("report",new JSONObject()
                .put("reportId",UUID.randomUUID().toString()).put("added",added)
                .put("removed",removed).put("changed",changed).put("observedAt",time));
        }
    }

    @Override public boolean onStartJob(JobParameters params) {
        if (params.getJobId()!=ID || active!=null) return false;
        active = new Thread(() -> {
            Thread task = Thread.currentThread();
            try { new SessionVault(getApplicationContext()).checkWatches(); }
            finally {
                new Handler(Looper.getMainLooper()).post(() -> {
                    if (active == task) {
                        active=null;
                        jobFinished(params,false);
                    }
                });
            }
        },"Awai-launcher-check");
        active.start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        Thread task = active;
        active=null;
        if (task!=null) task.interrupt();
        return false;
    }
}
