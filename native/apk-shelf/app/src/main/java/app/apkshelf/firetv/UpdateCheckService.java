package app.apkshelf.firetv;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.app.job.JobParameters;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.content.pm.PackageManager;
import java.util.List;

/** Optional, OS-scheduled metadata checks. Never downloads or installs an APK in the background. */
public final class UpdateCheckService extends JobService {
    static final String CHANNEL="apk_shelf_updates";
    static final int JOB=1049, NOTIFICATION=1050;
    private GitHubClient.Cancellation cancellation;
    private JobParameters running;
    static void schedule(Context c,boolean enabled) {
        JobScheduler scheduler=(JobScheduler)c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if(scheduler==null) return;
        if(!enabled) { scheduler.cancel(JOB); return; }
        for(JobInfo existing:scheduler.getAllPendingJobs()) if(existing.getId()==JOB) return;
        JobInfo job=new JobInfo.Builder(JOB,new ComponentName(c,UpdateCheckService.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(6L*60*60*1000).setPersisted(true).build();
        try { scheduler.schedule(job); }
        catch(RuntimeException e) { android.util.Log.w("APK Shelf","Background scheduling unavailable",e); }
    }
    @Override public boolean onStartJob(JobParameters params) {
        final GitHubClient.Cancellation signal=new GitHubClient.Cancellation();
        cancellation=signal;
        running=params;
        new Thread(()->{
            try {
                SharedPreferences prefs=getSharedPreferences("settings",MODE_PRIVATE);
                if(prefs.getBoolean("background_updates",true)) {
                    RepoConfig source=RepoConfig.fromInput(prefs.getString("repository",MainActivity.DEFAULT_REPO),
                            prefs.getString("ref",MainActivity.DEFAULT_REF),prefs.getString("folder",MainActivity.DEFAULT_FOLDER));
                    ShelfCatalog.Result result=ShelfCatalog.load(new GitHubClient(),source,new TokenStore(this).read(),signal);
                    List<ShelfCatalog.Item> available=ShelfCatalog.updates(this,result.items);
                    signal.check();
                    if(!available.isEmpty() && prefs.getBoolean("background_updates",true)) notifyUpdates(prefs,available);
                }
            } catch(Exception ignored) { /* Foreground refresh reports network and credential errors. */ }
            finally { new android.os.Handler(getMainLooper()).post(()->{
                if(running==params) {running=null;cancellation=null;jobFinished(params,false);}
            }); }
        },"apk-update-check").start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters params) {
        if(cancellation!=null) cancellation.cancel();
        running=null;
        return false;
    }
    private void notifyUpdates(SharedPreferences prefs,List<ShelfCatalog.Item> available) {
        String key=ShelfCatalog.updateKey(available);
        if(key.equals(prefs.getString("notified_updates",""))) return;
        if(Build.VERSION.SDK_INT>=33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS")!=PackageManager.PERMISSION_GRANTED) return;
        NotificationManager manager=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);
        if(manager==null || (Build.VERSION.SDK_INT>=24 && !manager.areNotificationsEnabled())) return;
        if(Build.VERSION.SDK_INT>=26) manager.createNotificationChannel(new NotificationChannel(CHANNEL,"App updates",NotificationManager.IMPORTANCE_DEFAULT));
        Intent open=new Intent(this,MainActivity.class).putExtra("show_updates",true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending=PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_UPDATE_CURRENT
                |(Build.VERSION.SDK_INT>=23?PendingIntent.FLAG_IMMUTABLE:0));
        Notification.Builder builder=Build.VERSION.SDK_INT>=26?new Notification.Builder(this,CHANNEL):new Notification.Builder(this);
        manager.notify(NOTIFICATION,builder.setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("APK Shelf updates").setContentText(available.size()+" app update(s) available. Open Shelf to review.")
                .setContentIntent(pending).setAutoCancel(true).build());
        prefs.edit().putString("notified_updates",key).apply();
    }
}
