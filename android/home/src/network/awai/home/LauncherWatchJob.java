package network.awai.home;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.os.HandlerThread;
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

    // Process-local only. Registration and dispatch are serialized with SessionVault mutations.
    // Queued callbacks for an old registration cannot sample after stop, even after a restart.
    private static BroadcastReceiver listener;
    private static HandlerThread worker;

    static boolean events(JSONObject watch) {
        return watch != null && Boolean.TRUE.equals(watch.opt("events"));
    }

    static boolean listening(BroadcastReceiver source) {
        return listener != null && listener == source;
    }

    static boolean reconcile(Context app, JSONObject entries) throws Exception {
        boolean requested = false;
        for (Iterator<String> ids=entries.keys(); ids.hasNext();) {
            if (events(entries.getJSONObject(ids.next()).optJSONObject("watch"))) {
                requested=true;
                break;
            }
        }
        if (!requested && listener!=null) {
            BroadcastReceiver old=listener;
            listener=null;
            worker.quit();
            worker=null;
            app.unregisterReceiver(old);
        } else if (requested && listener==null) {
            IntentFilter filter=new IntentFilter();
            filter.addDataScheme("package");
            filter.addAction(Intent.ACTION_PACKAGE_ADDED);
            filter.addAction(Intent.ACTION_PACKAGE_REMOVED);
            filter.addAction(Intent.ACTION_PACKAGE_REPLACED);
            filter.addAction(Intent.ACTION_PACKAGE_CHANGED);
            BroadcastReceiver receiver=new BroadcastReceiver() {
                @Override public void onReceive(Context context, Intent event) {
                    if (event.getBooleanExtra(Intent.EXTRA_REPLACING,false) &&
                        !Intent.ACTION_PACKAGE_REPLACED.equals(event.getAction())) return;
                    // Ignore broadcast contents. Re-read the same launcher-visible snapshot as the job.
                    new SessionVault(app).checkWatches(this);
                }
            };
            HandlerThread thread=new HandlerThread("Awai-launcher-events");
            thread.start();
            try {
                app.registerReceiver(receiver,filter,null,new Handler(thread.getLooper()),Context.RECEIVER_NOT_EXPORTED);
                listener=receiver;
                worker=thread;
            } catch (RuntimeException unavailable) {
                thread.quit(); // Keep the periodic job. Report the degraded mode to the saved chat.
            }
        }
        return listener!=null;
    }

    static void cancelIfUnused(Context app, JSONObject entries) throws Exception {
        reconcile(app,entries);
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

    static JSONObject start(Context app,boolean events) throws Exception {
        return new JSONObject().put("id",UUID.randomUUID().toString()).put("events",events).put("base",sample(app))
            .put("checkedAt",System.currentTimeMillis());
    }

    // Compare against the last acknowledged snapshot. Several changes coalesce into one current report.
    static void check(JSONObject watch,JSONObject current,long time,String trigger) throws Exception {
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
                .put("trigger",trigger).put("reportId",UUID.randomUUID().toString()).put("added",added)
                .put("removed",removed).put("changed",changed).put("observedAt",time));
        }
    }

    @Override public boolean onStartJob(JobParameters params) {
        if (params.getJobId()!=ID || active!=null) return false;
        active = new Thread(() -> {
            Thread task = Thread.currentThread();
            try { new SessionVault(getApplicationContext()).checkWatches(null); }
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
