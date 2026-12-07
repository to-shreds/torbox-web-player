package app.apkshelf.firetv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ActivityInfo;
import android.text.TextWatcher;
import android.text.Editable;
import android.widget.CheckBox;
import java.util.Comparator;
import java.util.Collections;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Small, remote-first folder browser. All network and hashing work stays off the UI thread. */
public final class MainActivity extends Activity {
    static final String DEFAULT_REPO = "to-shreds/apks";
    static final String DEFAULT_REF = "";
    static final String DEFAULT_FOLDER = "";
    private static final int INSTALL_REQUEST = 40;
    private static final int SETTINGS_REQUEST = 41;
    private static final int BG = Color.rgb(11, 16, 32);
    private static final int SURFACE = Color.rgb(22, 31, 49);
    private static final int TEXT = Color.rgb(243, 246, 252);
    private static final int MUTED = Color.rgb(164, 181, 203);
    private static final int ACCENT = Color.rgb(120, 214, 198);

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final GitHubClient client = new GitHubClient();
    private final List<ShelfCatalog.Item> entries = new ArrayList<>();
    private final List<ShelfCatalog.Item> allItems = new ArrayList<>();
    private final List<ShelfCatalog.Item> updateQueue = new ArrayList<>();
    private int tab = 0, sort = 2;
    private final java.util.Map<ShelfCatalog.Item,ShelfCatalog.Display> displays = new java.util.HashMap<>();
    private String archiveGroup = "";
    private final java.util.Map<String,Integer> archiveCounts = new java.util.HashMap<>();
    private long lastRefresh = 0;
    private String query = "";
    private Button appsTab, updatesTab, archiveTab, incompatibleTab, sortButton, batchButton;
    private EditText searchBox;
    private boolean batchActive;
    private boolean showUpdatePrompt;
    private final Runnable periodicRefresh = new Runnable() {
        @Override public void run() {
            if (foreground && !busy && !installerActive && !batchActive) refresh(false);
            main.postDelayed(this, 30L*60*1000);
        }
    };
    private SharedPreferences preferences;
    private RepoConfig config;
    private TokenStore tokenStore;
    private String token = "";
    private String credentialsError;
    private GitHubClient.Cancellation active;
    private int generation;
    private boolean busy;
    private boolean waitingForPermission;
    private boolean installerActive;
    private boolean destroyed;
    private boolean foreground;
    private File pendingFile;
    private String pendingName;
    private String pendingDescription;
    private TextView sourceLabel;
    private TextView countLabel;
    private TextView statusLabel;
    private TextView emptyLabel;
    private ProgressBar progress;
    private Button refreshButton;
    private Button settingsButton;
    private Button permissionButton;
    private Button cancelButton;
    private Button installButton;
    private ListView list;
    private ApkAdapter adapter;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (ShelfCatalog.television(this)) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        }
        preferences = getSharedPreferences("settings", MODE_PRIVATE);
        migrateOriginalDefault();
        tokenStore = new TokenStore(this);
        try { token = tokenStore.read(); }
        catch (Exception e) { credentialsError = "Saved GitHub token unavailable. Re-enter it in Folder settings."; }
        try {
            config = RepoConfig.fromInput(preferences.getString("repository", DEFAULT_REPO),
                    preferences.getString("ref", DEFAULT_REF), preferences.getString("folder", DEFAULT_FOLDER));
        } catch (IllegalArgumentException e) {
            config = RepoConfig.fromInput(DEFAULT_REPO, DEFAULT_REF, DEFAULT_FOLDER);
        }
        waitingForPermission = preferences.getBoolean("waiting_permission", false);
        restorePending();
        buildScreen();
        if (getIntent().getBooleanExtra("show_updates",false)) tab=1;
        UpdateCheckService.schedule(this, preferences.getBoolean("background_updates",true));
        refresh(true);
    }

    /**
     * Updating an existing installation must change the original default, not
     * just the defaults used by a new installation. Custom sources stay intact.
     */
    private void migrateOriginalDefault() {
        String savedRepo = preferences.getString("repository", null);
        String savedRef = preferences.getString("ref", null);
        String savedFolder = preferences.getString("folder", null);
        if ("to-shreds/torbox-web-player".equals(savedRepo)
                && "native-updates".equals(savedRef)
                && "native/updates/releases".equals(savedFolder)) {
            boolean saved = preferences.edit()
                    .putString("repository", DEFAULT_REPO)
                    .putString("ref", DEFAULT_REF)
                    .putString("folder", DEFAULT_FOLDER).commit();
            if (saved) {
                // A pending installation from the previous folder is no longer current.
                preferences.edit().remove("pending_file").remove("pending_name")
                        .remove("pending_description").putBoolean("waiting_permission", false).commit();
            }
        }
    }

    private void buildScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        root.setPadding(dp(12), dp(10), dp(12), dp(8));
        root.setFitsSystemWindows(true);
        TextView title = text("APK Shelf", 22, TEXT);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        root.addView(title);

        sourceLabel = text("", 13, ACCENT);
        sourceLabel.setMaxLines(2);
        sourceLabel.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        LinearLayout.LayoutParams sourceParams = matchWrap();
        sourceParams.topMargin = dp(2);
        sourceParams.bottomMargin = dp(3);
        root.addView(sourceLabel, sourceParams);
        updateSource();

        LinearLayout toolbar = new LinearLayout(this);
        toolbar.setOrientation(LinearLayout.HORIZONTAL);
        refreshButton = button("Refresh", v -> refresh());
        settingsButton = button("Folder settings", v -> showSettings());
        permissionButton = button("Allow installs", v -> openPermissionHelp(false));
        Button installedAppsButton = button("Installed apps", v -> {
            if (!busy && !installerActive && !batchActive) startActivity(new Intent(this, InstalledAppsActivity.class));
        });
        toolbar.addView(refreshButton, equalToolbar());
        settingsButton.setText("Settings");
        toolbar.addView(settingsButton, equalToolbar());
        permissionButton.setText("Allow installs");
        toolbar.addView(permissionButton, equalToolbar());
        toolbar.addView(installedAppsButton, equalToolbar());
        root.addView(toolbar);

        LinearLayout tabs = new LinearLayout(this);
        appsTab = button("Apps", v -> changeTab(0));
        updatesTab = button("Updates", v -> changeTab(1));
        archiveTab = button("Archive", v -> changeTab(2));
        tabs.addView(appsTab,equalToolbar());
        tabs.addView(updatesTab,equalToolbar());
        tabs.addView(archiveTab,equalToolbar());
        incompatibleTab = button("Incompatible", v -> changeTab(3));
        incompatibleTab.setTextSize(11);
        incompatibleTab.setPadding(dp(2),dp(2),dp(2),dp(2));
        tabs.addView(incompatibleTab,equalToolbar());
        root.addView(tabs);

        LinearLayout search = new LinearLayout(this);
        searchBox = new EditText(this);
        searchBox.setSingleLine(true);
        searchBox.setTextSize(13);
        searchBox.setTextColor(TEXT);
        searchBox.setHintTextColor(MUTED);
        searchBox.setHint("Search apps");
        searchBox.setInputType(InputType.TYPE_CLASS_TEXT);
        searchBox.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s,int start,int count,int after) {}
            public void onTextChanged(CharSequence s,int start,int before,int count) { query=s.toString(); renderEntries(); }
            public void afterTextChanged(Editable e) {}
        });
        search.addView(searchBox,new LinearLayout.LayoutParams(0,dp(40),1));
        sortButton=button("Status first",v->{sort=(sort+1)%3;renderEntries();});
        search.addView(sortButton,toolbarParams());
        batchButton=button("Update all",v->startBatch());
        batchButton.setVisibility(View.GONE);
        search.addView(batchButton,toolbarParams());
        root.addView(search);

        countLabel = text("APKS", 12, MUTED);
        countLabel.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        LinearLayout.LayoutParams countParams = matchWrap();
        countParams.topMargin = dp(4);
        countParams.bottomMargin = dp(3);
        root.addView(countLabel, countParams);

        android.widget.FrameLayout content = new android.widget.FrameLayout(this);
        root.addView(content, new LinearLayout.LayoutParams(-1, 0, 1));
        list = new ListView(this);
        list.setId(View.generateViewId());
        list.setCacheColorHint(Color.TRANSPARENT);
        list.setDivider(new android.graphics.drawable.ColorDrawable(BG));
        list.setDividerHeight(dp(2));
        list.setSelector(focusBackground());
        list.setDrawSelectorOnTop(false);
        list.setItemsCanFocus(false);
        list.setChoiceMode(ListView.CHOICE_MODE_NONE);
        list.setPadding(dp(3), dp(3), dp(3), dp(3));
        list.setClipToPadding(false);
        list.setScrollBarStyle(View.SCROLLBARS_INSIDE_OVERLAY);
        adapter = new ApkAdapter();
        list.setAdapter(adapter);
        list.setOnItemClickListener((parent, view, position, id) -> {
            if (!busy && !installerActive && !batchActive && position < entries.size()) select(entries.get(position));
        });
        content.addView(list, new android.widget.FrameLayout.LayoutParams(-1, -1));
        emptyLabel = text("Loading APKs...", 17, MUTED);
        emptyLabel.setGravity(Gravity.CENTER);
        emptyLabel.setPadding(dp(24), dp(12), dp(24), dp(12));
        content.addView(emptyLabel, new android.widget.FrameLayout.LayoutParams(-1, -1));
        list.setEmptyView(emptyLabel);

        LinearLayout statusArea = new LinearLayout(this);
        statusArea.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams statusParams = matchWrap();
        statusParams.topMargin = dp(10);
        root.addView(statusArea, statusParams);
        statusLabel = text("", 13, MUTED);
        statusLabel.setMaxLines(3);
        statusArea.addView(statusLabel, matchWrap());
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(1000);
        progress.setVisibility(View.GONE);
        statusArea.addView(progress, new LinearLayout.LayoutParams(-1, dp(7)));
        LinearLayout transferActions = new LinearLayout(this);
        cancelButton = button("Cancel", v -> cancelOperation("Cancelled."));
        cancelButton.setVisibility(View.GONE);
        installButton = button("Install downloaded APK", v -> installPending());
        installButton.setVisibility(pendingFile == null ? View.GONE : View.VISIBLE);
        transferActions.addView(cancelButton, toolbarParams());
        transferActions.addView(installButton, toolbarParams());
        statusArea.addView(transferActions);
        TextView hint = text("SELECT  Details       MENU  Refresh       BACK  Cancel / Exit", 11, MUTED);
        LinearLayout.LayoutParams hintParams = matchWrap();
        hintParams.topMargin = dp(2);
        if (ShelfCatalog.television(this)) root.addView(hint, hintParams);
        setContentView(root);
        refreshButton.requestFocus();
    }

    private void updateSource() {
        sourceLabel.setText(config.owner + "/" + config.repo + "  /  "
                + (config.folder.isEmpty() ? "(repository root)" : config.folder)
                + "  [" + (config.ref.isEmpty() ? "default branch" : config.ref) + "]");
    }

    private void refresh() { refresh(true); }
    private void refresh(boolean interactive) {
        if (busy || installerActive || batchActive) return;
        showUpdatePrompt=interactive;
        final int operation = beginOperation("Loading APKs...");
        final GitHubClient.Cancellation cancellation = active;
        final RepoConfig source = config;
        final String auth = token;
        emptyLabel.setText("Loading APKs...");
        worker.execute(() -> {
            try {
                final ShelfCatalog.Result result = ShelfCatalog.load(client, source, auth, cancellation);
                main.post(() -> {
                    if (!current(operation)) return;
                    endOperation();
                    allItems.clear();
                    allItems.addAll(result.items);
                    lastRefresh=System.currentTimeMillis();
                    renderEntries();
                    String message = allItems.isEmpty() ? "No APKs found."
                            : "Checked " + new java.text.SimpleDateFormat("MMM d, h:mm a", Locale.getDefault()).format(new java.util.Date(lastRefresh));
                    if (result.warning != null && !result.warning.isEmpty()) message = result.warning;
                    if (credentialsError != null) message = credentialsError;
                    statusLabel.setText(message);
                    if (!entries.isEmpty() && foreground && interactive) { list.setSelection(0); list.requestFocus(); }
                    if (foreground && waitingForPermission && pendingFile != null
                            && (Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls())) {
                        installPending();
                    } else if (foreground && !installerActive) {
                        offerUpdates();
                    }
                });
            } catch (Exception e) { reportFailure(operation, e, false); }
        });
    }

    private void changeTab(int next) {
        if (busy || installerActive || batchActive) return;
        tab=next;
        archiveGroup="";
        if(searchBox!=null) searchBox.setText("");
        renderEntries();
    }

    private void renderEntries() {
        if(adapter==null || countLabel==null || incompatibleTab==null) return;
        List<ShelfCatalog.Item> updates=ShelfCatalog.updates(this,allItems);
        List<ShelfCatalog.Item> current=ShelfCatalog.compatibleLatest(this,allItems);
        displays.clear();
        for(ShelfCatalog.Item i:allItems) displays.put(i,ShelfCatalog.display(this,i,allItems));
        entries.clear();
        archiveCounts.clear();
        java.util.Map<String,ShelfCatalog.Item> folders=new java.util.HashMap<>();
        List<ShelfCatalog.Item> source=tab==1?updates:tab==0?current:allItems;
        int incompatible=0, installed=0;
        for(ShelfCatalog.Item i:allItems) {
            if(displays.get(i).state==ShelfCatalog.State.INCOMPATIBLE) incompatible++;
        }
        for(ShelfCatalog.Item i:current) {
            ShelfCatalog.State state=displays.get(i).state;
            if(state==ShelfCatalog.State.UPDATE || state==ShelfCatalog.State.CURRENT || state==ShelfCatalog.State.NEWER
                    || state==ShelfCatalog.State.SIGNER || state==ShelfCatalog.State.RELATED) installed++;
        }
        String needle=query.trim().toLowerCase(Locale.ROOT);
        for(ShelfCatalog.Item i:source) {
            boolean bad=displays.get(i).state==ShelfCatalog.State.INCOMPATIBLE;
            if(tab==3 && !bad || tab!=3 && bad || tab==2 && current.contains(i)) continue;
            if(!needle.isEmpty() && !(i.title()+" "+i.apk.name+" "+i.packageId).toLowerCase(Locale.ROOT).contains(needle)) continue;
            if(tab==2) {
                String group=i.group();
                if(!archiveGroup.isEmpty() && !archiveGroup.equals(group)) continue;
                if(archiveGroup.isEmpty()) {
                    Integer count=archiveCounts.get(group);
                    archiveCounts.put(group,count==null?1:count+1);
                    ShelfCatalog.Item previous=folders.get(group);
                    if(previous==null || ShelfCatalog.newer(i,previous)>0) folders.put(group,i);
                    continue;
                }
            }
            entries.add(i);
        }
        if(tab==2 && archiveGroup.isEmpty()) entries.addAll(folders.values());
        Comparator<ShelfCatalog.Item> name=(a,b)->a.title().compareToIgnoreCase(b.title());
        if(sort==1) Collections.sort(entries,(a,b)->{int v=b.date.compareTo(a.date);return v==0?name.compare(a,b):v;});
        else if(sort==2 && (tab==0 || tab==1)) Collections.sort(entries,(a,b)->{
            int v=Integer.compare(displays.get(a).state.rank,displays.get(b).state.rank);
            if(v==0) v=name.compare(a,b);
            return v==0?ShelfCatalog.newer(b,a):v;
        });
        else Collections.sort(entries,(a,b)->{int v=name.compare(a,b);return v==0?ShelfCatalog.newer(b,a):v;});
        appsTab.setText("Apps");
        updatesTab.setText("Updates ("+updates.size()+")");
        updatesTab.setTextColor(updates.isEmpty()?TEXT:Color.rgb(255,207,102));
        archiveTab.setText(tab==2 && !archiveGroup.isEmpty()?"Archive / Back":"Archive");
        incompatibleTab.setText("Incompatible ("+incompatible+")");
        appsTab.setSelected(tab==0);
        updatesTab.setSelected(tab==1);
        archiveTab.setSelected(tab==2);
        incompatibleTab.setSelected(tab==3);
        sortButton.setText(sort==0?"A–Z":sort==1?"Newest":"Status first");
        batchButton.setVisibility(tab==1 && !updates.isEmpty()?View.VISIBLE:View.GONE);
        countLabel.setText(tab==0?installed+" installed  |  "+updates.size()+" updates  |  "+entries.size()+" shown":
                tab==2?(archiveGroup.isEmpty()?entries.size()+" archived apps":entries.size()+" older versions"):
                tab==3?entries.size()+" incompatible APKs":entries.size()+" available updates");
        emptyLabel.setText(tab==1?"No compatible updates available.":tab==2?"No archived versions.":tab==3?"No known incompatible APKs.":"No matching apps.");
        adapter.notifyDataSetChanged();
    }

    private void offerUpdates() {
        List<ShelfCatalog.Item> updates=ShelfCatalog.updates(this,allItems);
        if(updates.isEmpty()) { maybeRequestNotifications(); return; }
        String key=ShelfCatalog.updateKey(updates);
        if(key.equals(preferences.getString("offered_updates",""))) { maybeRequestNotifications(); return; }
        if(isFinishing() || isDestroyed()) return;
        preferences.edit().putString("offered_updates",key).apply();
        new AlertDialog.Builder(this).setTitle(updates.size()==1?"App update available":updates.size()+" app updates available")
                .setMessage(updates.size()==1?updates.get(0).title()+" "+updates.get(0).versionLabel()+" is ready to install.":"Review available updates whenever you're ready.")
                .setPositiveButton("View updates",(d,w)->changeTab(1))
                .setNegativeButton("Later",null)
                .setOnDismissListener(d->maybeRequestNotifications()).show();
    }
    private void maybeRequestNotifications() {
        if(Build.VERSION.SDK_INT>=33 && preferences.getBoolean("background_updates",true)
                && !preferences.getBoolean("asked_notifications",false)
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS")!=PackageManager.PERMISSION_GRANTED
                && foreground && !busy && !batchActive && !installerActive) {
            preferences.edit().putBoolean("asked_notifications",true).apply();
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},77);
        }
    }

    private void select(ShelfCatalog.Item item) {
        if(tab==2 && archiveGroup.isEmpty()) {
            archiveGroup=item.group();
            searchBox.setText("");
            renderEntries();
            list.setSelection(0);
            list.requestFocus();
            return;
        }
        String action=ShelfCatalog.action(this,item);
        String compatible=ShelfCatalog.compatibility(this,item);
        String message=item.versionLabel()+"  |  Published: "+item.dateLabel()+"\n"+ShelfCatalog.installedLabel(this,item)
                +"\n"+item.apk.name+"  |  "+size(item.apk.size)
                +(item.notes.isEmpty()?"":"\n\nWhat's new:\n"+item.notes);
        if(!compatible.isEmpty()) message+="\n\n"+compatible+".";
        if("Different signing key".equals(action)) message+="\n\nThis build cannot replace the installed app. Keep your existing installation.";
        if("Older version".equals(action)) message+="\n\nAndroid normally blocks downgrading an installed app.";
        ShelfCatalog.Display display=ShelfCatalog.display(this,item,allItems);
        if(display.state==ShelfCatalog.State.RELATED) message+="\n\nAnother build of this product is installed. This APK has a different package ID and installs separately; it will not replace your existing build.";
        AlertDialog.Builder dialog=new AlertDialog.Builder(this).setTitle(item.title()+"\n"+display.state.label).setMessage(message).setNegativeButton("Back",null);
        if("Open".equals(action)) {
            Intent launch=getPackageManager().getLeanbackLaunchIntentForPackage(item.packageId);
            if(launch==null) launch=getPackageManager().getLaunchIntentForPackage(item.packageId);
            final Intent target=launch;
            if(target!=null) dialog.setPositiveButton("Open",(d,w)->{try{startActivity(target);}catch(RuntimeException e){showMessage("Cannot open app","Use the system app launcher.");}});
            dialog.setNeutralButton("Reinstall",(d,w)->download(item.apk));
        } else if("Install".equals(action)||"Update".equals(action)) {
            dialog.setPositiveButton(action,(d,w)->download(item.apk));
        } else if("Older version".equals(action)) {
            dialog.setNeutralButton("Try install",(d,w)->download(item.apk));
        }
        dialog.show();
    }

    private void startBatch() {
        if(busy || installerActive || batchActive) return;
        List<ShelfCatalog.Item> updates=ShelfCatalog.updates(this,allItems);
        if(updates.isEmpty()) return;
        new AlertDialog.Builder(this).setTitle("Update "+updates.size()+" apps?")
                .setMessage("Each app will open Android's installer in turn. Confirm each installation. APK Shelf itself is updated last.")
                .setNegativeButton("Cancel",null).setPositiveButton("Start",(d,w)->{
                    updateQueue.clear();updateQueue.addAll(updates);
                    Collections.sort(updateQueue,(a,b)->Boolean.compare(a.packageId.equals(getPackageName()),b.packageId.equals(getPackageName())));
                    batchActive=true;nextUpdate();
                }).show();
    }

    private void nextUpdate() {
        if(!batchActive) return;
        if(updateQueue.isEmpty()) {batchActive=false;renderEntries();statusLabel.setText("Updates completed.");return;}
        ShelfCatalog.Item item=updateQueue.remove(0);
        download(item.apk);
    }

    private void stopBatch() { batchActive=false;updateQueue.clear(); }

    private void download(final GitHubClient.ApkEntry entry) {
        final int operation = beginOperation("Downloading " + entry.name + "...");
        final GitHubClient.Cancellation cancellation = active;
        final RepoConfig source = config;
        final String auth = token;
        clearPending();
        cancelButton.requestFocus();
        worker.execute(() -> {
            try {
                File directory = new File(getFilesDir(), "downloads");
                // Only one completed/partial transfer is retained. No broad storage permission is used.
                File[] old = directory.listFiles();
                if (old != null) for (File f : old) {
                    if (f.getName().matches("[a-f0-9]{40}\\.apk(?:\\.part)?") || f.getName().endsWith(".part")) f.delete();
                }
                final long[] lastUpdate = {0};
                File file = client.download(source, auth, entry, directory, cancellation, (done, total) -> {
                    long now = android.os.SystemClock.elapsedRealtime();
                    if (done < total && now - lastUpdate[0] < 150) return;
                    lastUpdate[0] = now;
                    main.post(() -> {
                        if (!current(operation)) return;
                        progress.setIndeterminate(false);
                        progress.setProgress(total > 0 ? (int) Math.min(1000, done * 1000 / total) : 0);
                        statusLabel.setText("Downloading " + entry.name + "  " + size(done) + " / " + size(total));
                    });
                });
                cancellation.check();
                PackageInfo info = getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(), 0);
                if (info == null || info.applicationInfo == null) {
                    file.delete();
                    throw new IOException("This file is not an Android APK that this device can read.");
                }
                if (Build.VERSION.SDK_INT >= 24 && info.applicationInfo.minSdkVersion > Build.VERSION.SDK_INT) {
                    file.delete();
                    throw new IOException("This APK requires a newer Android / Fire OS version than this device has.");
                }
                info.applicationInfo.sourceDir = file.getAbsolutePath();
                info.applicationInfo.publicSourceDir = file.getAbsolutePath();
                String label = String.valueOf(info.applicationInfo.loadLabel(getPackageManager()));
                final String description = label + (info.versionName == null ? "" : " " + info.versionName)
                        + "  (" + info.packageName + ")";
                cancellation.check();
                main.post(() -> {
                    if (!current(operation)) return;
                    endOperation();
                    pendingFile = file;
                    pendingName = entry.name;
                    pendingDescription = description;
                    preferences.edit().putString("pending_file", file.getName())
                            .putString("pending_name", pendingName).putString("pending_description", description).commit();
                    installButton.setVisibility(View.VISIBLE);
                    statusLabel.setText("Verified: " + description);
                    if (foreground) installPending();
                });
            } catch (Exception e) { reportFailure(operation, e, true); }
        });
    }

    private void reportFailure(final int operation, Exception error, final boolean download) {
        String message = error.getMessage();
        final String safeMessage = message == null || message.trim().isEmpty()
                ? "Could not connect. Check Wi-Fi and try Refresh." : message;
        main.post(() -> {
            if (!current(operation)) return;
            endOperation();
            stopBatch();
            statusLabel.setText(safeMessage);
            if (entries.isEmpty()) emptyLabel.setText("Could not load APKs.\nCheck Folder settings, then Refresh.");
            if (foreground && (download || showUpdatePrompt)) {
                new AlertDialog.Builder(this).setTitle(download ? "Download stopped" : "Could not load APKs")
                        .setMessage(safeMessage).setPositiveButton("OK", null).show();
            }
            refreshButton.requestFocus();
        });
    }

    private int beginOperation(String message) {
        busy = true;
        generation++;
        active = new GitHubClient.Cancellation();
        statusLabel.setText(message);
        progress.setVisibility(View.VISIBLE);
        progress.setIndeterminate(true);
        cancelButton.setVisibility(View.VISIBLE);
        installButton.setVisibility(View.GONE);
        refreshButton.setEnabled(false);
        settingsButton.setEnabled(false);
        permissionButton.setEnabled(false);
        list.setEnabled(false);
        cancelButton.requestFocus();
        return generation;
    }

    private boolean current(int operation) { return !destroyed && operation == generation && busy; }
    private void endOperation() {
        busy = false;
        active = null;
        progress.setVisibility(View.GONE);
        cancelButton.setVisibility(View.GONE);
        refreshButton.setEnabled(true);
        settingsButton.setEnabled(true);
        permissionButton.setEnabled(true);
        list.setEnabled(true);
        installButton.setVisibility(pendingFile != null && pendingFile.isFile() ? View.VISIBLE : View.GONE);
    }
    private void cancelOperation(String message) {
        if (active != null) active.cancel();
        generation++;
        endOperation();
        stopBatch();
        statusLabel.setText(message);
        if (entries.isEmpty()) emptyLabel.setText("Select Refresh to load APKs.");
        refreshButton.requestFocus();
    }

    private void installPending() {
        if (busy || installerActive || pendingFile == null || !pendingFile.isFile()) return;
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            openPermissionHelp(true);
            return;
        }
        waitingForPermission = false;
        preferences.edit().putBoolean("waiting_permission", false).commit();
        Uri uri = ApkProvider.uriFor(pendingFile);
        Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE);
        intent.setDataAndType(uri, ApkProvider.MIME);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.setClipData(ClipData.newRawUri("APK", uri));
        intent.putExtra(Intent.EXTRA_RETURN_RESULT, true);
        try {
            installerActive = true;
            startActivityForResult(intent, INSTALL_REQUEST);
            statusLabel.setText("Installer opened: " + pendingName + ". Confirm installation.");
        } catch (ActivityNotFoundException e) {
            intent.setAction(Intent.ACTION_VIEW);
            try { startActivityForResult(intent, INSTALL_REQUEST); }
            catch (RuntimeException missing) {
                installerActive = false;
                showMessage("Installer unavailable", "This device did not provide an APK installer. The verified download is retained.");
            }
        } catch (RuntimeException e) {
            installerActive = false;
            showMessage("Installation could not start", "Allow APK Shelf to install unknown apps in Fire TV Settings, then select Install downloaded APK.");
        }
    }

    private void openPermissionHelp(boolean resumeInstall) {
        if (Build.VERSION.SDK_INT >= 26 && getPackageManager().canRequestPackageInstalls()) {
            showMessage("Ready to install", "APK Shelf is allowed to open the installer. Choose an APK from the list.");
            return;
        }
        new AlertDialog.Builder(this).setTitle("Allow APK Shelf to install apps")
                .setMessage("In Fire TV Settings, open My Fire TV > Developer Options > Install unknown apps and turn on APK Shelf.\n\nOn older Fire OS versions, enable Apps from Unknown Sources. If Developer Options is hidden, open About, highlight your device name and press Select seven times.\n\nReturn here afterward. You will still confirm each installation.")
                .setPositiveButton("Open settings", (dialog, which) -> {
                    waitingForPermission = resumeInstall;
                    preferences.edit().putBoolean("waiting_permission", resumeInstall).commit();
                    Intent specific = Build.VERSION.SDK_INT >= 26
                            ? new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))
                            : new Intent(Settings.ACTION_SECURITY_SETTINGS);
                    try { startActivityForResult(specific, SETTINGS_REQUEST); }
                    catch (ActivityNotFoundException e) {
                        try { startActivityForResult(new Intent(Settings.ACTION_SETTINGS), SETTINGS_REQUEST); }
                        catch (ActivityNotFoundException missing) {
                            showMessage("Open Fire TV Settings", "Use the Home button to open Settings > My Fire TV > Developer Options. Then return to APK Shelf and select Install downloaded APK.");
                        }
                    }
                }).setNegativeButton("Later", null).show();
    }

    private void showSettings() {
        if (busy || batchActive || installerActive) return;
        ScrollView scroll = new ScrollView(this);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(24), dp(10), dp(24), dp(14));
        scroll.addView(form);
        TextView explanation = text("Lists APKs from the selected folder and published Releases. Subfolders excluded. Public repositories require no token.", 14, MUTED);
        form.addView(explanation);
        CheckBox background = new CheckBox(this);
        background.setText("Check for updates in background");
        background.setTextColor(TEXT);
        background.setChecked(preferences.getBoolean("background_updates",true));
        form.addView(background);
        EditText repository = field(form, "Repository (owner/name)", config.owner + "/" + config.repo, false);
        EditText ref = field(form, "Branch or tag (blank uses the default branch)", config.ref, false);
        EditText folder = field(form, "Folder (blank uses the repository root)", config.folder, false);
        EditText auth = field(form, "GitHub token (optional, private repositories only)", token, true);
        form.addView(text("For a private repository, use a fine-grained token with Contents: read access to that repository. It is encrypted on this device. Clear this field for a public folder.", 12, MUTED));
        TextView error = text("", 13, Color.rgb(255, 176, 162));
        error.setVisibility(View.GONE);
        form.addView(error);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("GitHub folder")
                .setView(scroll).setPositiveButton("Save and load", null)
                .setNeutralButton("Fill defaults", null).setNegativeButton("Cancel", null).create();
        dialog.setOnShowListener(ignored -> {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
                try {
                    RepoConfig next = RepoConfig.fromInput(repository.getText().toString(), ref.getText().toString(), folder.getText().toString());
                    String nextToken = auth.getText().toString().trim();
                    if (nextToken.length() > 512 || nextToken.matches(".*\\s+.*")) {
                        throw new IllegalArgumentException("The token contains spaces or is too long. Paste just the token itself.");
                    }
                    tokenStore.write(nextToken);
                    if (!preferences.edit().putString("repository", next.owner + "/" + next.repo)
                            .putString("ref", next.ref).putString("folder", next.folder)
                            .putBoolean("background_updates",background.isChecked()).commit()) {
                        throw new IOException("Could not save the GitHub folder. Try again.");
                    }
                    config = next;
                    token = nextToken;
                    credentialsError = null;
                    clearPending();
                    allItems.clear();
                    entries.clear();
                    adapter.notifyDataSetChanged();
                    UpdateCheckService.schedule(this,background.isChecked());
                    if (background.isChecked() && Build.VERSION.SDK_INT>=33
                            && checkSelfPermission("android.permission.POST_NOTIFICATIONS")!=PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},77);
                    }
                    updateSource();
                    ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(repository.getWindowToken(), 0);
                    dialog.dismiss();
                    refresh();
                } catch (Exception e) {
                    error.setText(e.getMessage() == null ? "Could not save settings. Please try again." : e.getMessage());
                    error.setVisibility(View.VISIBLE);
                    scroll.smoothScrollTo(0, form.getHeight());
                }
            });
            dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(v -> {
                repository.setText(DEFAULT_REPO);
                ref.setText(DEFAULT_REF);
                folder.setText(DEFAULT_FOLDER);
                auth.setText("");
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).requestFocus();
            });
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).requestFocus();
        });
        dialog.show();
        if (dialog.getWindow() != null) {
            dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
            dialog.getWindow().setLayout(Math.min(dp(720), getResources().getDisplayMetrics().widthPixels - dp(48)), -2);
        }
    }

    private EditText field(LinearLayout parent, String title, String value, boolean password) {
        TextView label = text(title, 13, ACCENT);
        LinearLayout.LayoutParams labelParams = matchWrap();
        labelParams.topMargin = dp(12);
        parent.addView(label, labelParams);
        EditText edit = new EditText(this);
        edit.setTextColor(TEXT);
        edit.setTextSize(16);
        edit.setSingleLine(true);
        edit.setSelectAllOnFocus(true);
        edit.setInputType(InputType.TYPE_CLASS_TEXT | (password
                ? InputType.TYPE_TEXT_VARIATION_PASSWORD : InputType.TYPE_TEXT_VARIATION_URI));
        edit.setText(value);
        if (Build.VERSION.SDK_INT >= 26) edit.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        parent.addView(edit, matchWrap());
        return edit;
    }

    private void restorePending() {
        String name = preferences.getString("pending_file", "");
        if (name.matches("[a-f0-9]{40}\\.apk")) {
            File file = new File(new File(getFilesDir(), "downloads"), name);
            if (file.isFile()) {
                pendingFile = file;
                pendingName = preferences.getString("pending_name", "Downloaded APK");
                pendingDescription = preferences.getString("pending_description", pendingName);
            }
        }
    }
    private void clearPending() {
        pendingFile = null;
        pendingName = null;
        pendingDescription = null;
        waitingForPermission = false;
        preferences.edit().remove("pending_file").remove("pending_name").remove("pending_description")
                .putBoolean("waiting_permission", false).commit();
        if (installButton != null) installButton.setVisibility(View.GONE);
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        main.removeCallbacks(periodicRefresh);
        main.postDelayed(periodicRefresh,30L*60*1000);
        if(!busy && !installerActive && !batchActive && lastRefresh!=0 && System.currentTimeMillis()-lastRefresh>=15L*60*1000) refresh(false);
        else if(!busy) renderEntries();
        if (waitingForPermission && pendingFile != null && !busy && !installerActive
                && (Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls())) {
            installPending();
        }
    }
    @Override protected void onPause() { foreground = false; main.removeCallbacks(periodicRefresh); super.onPause(); }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if(intent.getBooleanExtra("show_updates",false)) {tab=1;renderEntries();refresh(false);}
    }
    @Override protected void onStop() {
        if (busy) cancelOperation("Download stopped when app left screen.");
        super.onStop();
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == INSTALL_REQUEST) {
            installerActive = false;
            if(result==RESULT_OK) {
                if(pendingFile!=null) pendingFile.delete();
                clearPending();
                renderEntries();
                statusLabel.setText("Installation completed.");
                if(batchActive) main.postDelayed(()->nextUpdate(),400);
            } else {
                stopBatch();
                statusLabel.setText("Installer closed. Select Install downloaded APK to retry.");
                installButton.requestFocus();
            }
        }
        if (request == SETTINGS_REQUEST && pendingFile != null) {
            statusLabel.setText("Select Install downloaded APK to continue.");
            installButton.requestFocus();
        }
    }
    @Override public void onBackPressed() {
        if (busy) cancelOperation("Cancelled.");
        else if(tab==2 && !archiveGroup.isEmpty()) changeTab(2);
        else if(tab!=0) changeTab(0);
        else super.onBackPressed();
    }
    @Override public boolean onKeyUp(int code, KeyEvent event) {
        if (code == KeyEvent.KEYCODE_MENU) { refresh(); return true; }
        return super.onKeyUp(code, event);
    }
    @Override protected void onDestroy() {
        destroyed = true;
        generation++;
        if (active != null) active.cancel();
        worker.shutdownNow();
        main.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    private void showMessage(String title, String message) {
        new AlertDialog.Builder(this).setTitle(title).setMessage(message).setPositiveButton("OK", null).show();
    }
    private int dp(float number) { return (int) (number * getResources().getDisplayMetrics().density + 0.5f); }
    private TextView text(String value, int size, int color) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }
    private Button button(String title, View.OnClickListener action) {
        Button button = new Button(this);
        button.setText(title);
        button.setTextColor(TEXT);
        button.setTextSize(14);
        button.setAllCaps(false);
        button.setMinHeight(dp(36));
        button.setMinimumHeight(dp(36));
        button.setPadding(dp(7), dp(3), dp(7), dp(3));
        button.setBackground(focusBackground());
        button.setOnClickListener(action);
        button.setOnFocusChangeListener((view, focused) -> view.setElevation(focused ? dp(4) : 0));
        return button;
    }
    private StateListDrawable focusBackground() {
        StateListDrawable drawable = new StateListDrawable();
        drawable.addState(new int[]{android.R.attr.state_focused}, shape(Color.rgb(36, 68, 81), ACCENT));
        drawable.addState(new int[]{android.R.attr.state_pressed}, shape(Color.rgb(36, 68, 81), ACCENT));
        drawable.addState(new int[]{android.R.attr.state_selected}, shape(Color.rgb(36, 68, 81), ACCENT));
        drawable.addState(new int[]{-android.R.attr.state_enabled}, shape(Color.rgb(16, 23, 37), Color.TRANSPARENT));
        drawable.addState(new int[]{}, shape(SURFACE, Color.TRANSPARENT));
        return drawable;
    }
    private GradientDrawable shape(int color, int border) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(8));
        shape.setStroke(dp(2), border);
        return shape;
    }
    private LinearLayout.LayoutParams toolbarParams() {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-2, dp(38));
        p.rightMargin = dp(4);
        p.topMargin = dp(4);
        return p;
    }
    private LinearLayout.LayoutParams equalToolbar() {
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(0,dp(38),1);
        p.rightMargin=dp(3);p.topMargin=dp(3);return p;
    }
    private LinearLayout.LayoutParams matchWrap() { return new LinearLayout.LayoutParams(-1, -2); }
    private static String size(long bytes) {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) return String.format(Locale.US, "%.1f KB", bytes / 1024.0);
        return String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024));
    }
    private final class ApkAdapter extends BaseAdapter {
        @Override public int getCount() { return entries.size(); }
        @Override public ShelfCatalog.Item getItem(int position) { return entries.get(position); }
        @Override public long getItemId(int position) { return position; }
        @Override public View getView(int position, View convert, ViewGroup parent) {
            LinearLayout row, top;
            TextView filename, detail, state;
            if (convert == null) {
                row = new LinearLayout(MainActivity.this);
                row.setOrientation(LinearLayout.VERTICAL);
                row.setPadding(dp(9),dp(6),dp(9),dp(6));
                row.setMinimumHeight(dp(48));
                top=new LinearLayout(MainActivity.this);
                top.setGravity(Gravity.CENTER_VERTICAL);
                filename=text("",15,TEXT);
                filename.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
                filename.setMaxLines(2);
                filename.setEllipsize(TextUtils.TruncateAt.END);
                state=text("",12,MUTED);
                state.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
                state.setGravity(Gravity.END);
                state.setMaxLines(2);
                state.setMaxWidth(dp(ShelfCatalog.television(MainActivity.this)?230:140));
                LinearLayout.LayoutParams titleParams=new LinearLayout.LayoutParams(0,-2,1);
                titleParams.rightMargin=dp(8);
                top.addView(filename,titleParams);
                top.addView(state,new LinearLayout.LayoutParams(-2,-2));
                row.addView(top,matchWrap());
                detail=text("",12,MUTED);
                detail.setMaxLines(3);
                row.addView(detail,matchWrap());
            } else {
                row=(LinearLayout)convert;
                top=(LinearLayout)row.getChildAt(0);
                filename=(TextView)top.getChildAt(0);
                state=(TextView)top.getChildAt(1);
                detail=(TextView)row.getChildAt(1);
            }
            ShelfCatalog.Item entry=getItem(position);
            ShelfCatalog.Display d=displays.get(entry);
            if(d==null) d=ShelfCatalog.display(MainActivity.this,entry,allItems);
            filename.setText(entry.title());
            if(tab==2 && archiveGroup.isEmpty()) {
                Integer count=archiveCounts.get(entry.group());
                state.setText("ARCHIVE");
                state.setTextColor(MUTED);
                detail.setText((count==null?0:count)+" older version(s)");
            } else {
                state.setText(d.state.label);
                switch(d.state) {
                    case UPDATE: state.setTextColor(Color.rgb(255,207,102)); break;
                    case CURRENT: case NEWER: state.setTextColor(Color.rgb(120,225,170)); break;
                    case SIGNER: case INCOMPATIBLE: state.setTextColor(Color.rgb(255,160,150)); break;
                    case RELATED: state.setTextColor(Color.rgb(255,207,102)); break;
                    default: state.setTextColor(MUTED);
                }
                detail.setText(d.details+(tab==3 && entry.archived?"  |  Archived":""));
            }
            return row;
        }
    }
}
