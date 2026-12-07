package app.apkshelf.firetv;

import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.res.Configuration;
import android.os.Build;
import org.json.JSONObject;
import org.json.JSONArray;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** Catalog metadata is tied to the exact blob or release digest, never a guessed filename version. */
final class ShelfCatalog {
    static final class Item {
        final GitHubClient.ApkEntry apk;
        final String packageId, label, version, signer, date, notes, target, checksum, family, product;
        final long code;
        final int minSdk;
        final List<String> abis;
        final boolean archivedPath;
        boolean archived;
        Item(GitHubClient.ApkEntry apk, JSONObject meta, String date, boolean archive) {
            this.apk = apk;
            JSONObject m = meta == null ? new JSONObject() : meta;
            String id = m.optString("package", "");
            packageId = id.matches("[A-Za-z0-9_]+(?:\\.[A-Za-z0-9_]+)+") ? id : "";
            label = m.optString("label", apk.name);
            version = m.optString("versionName", "");
            code = m.optLong("versionCode", -1);
            signer = m.optString("signer", "").toLowerCase(Locale.US);
            checksum = m.optString("sha256", apk.release ? apk.releaseSha256 : "");
            this.date = m.optString("published", date);
            notes = m.optString("notes", "");
            target = m.optString("target", "any");
            family = m.optString("family", "");
            product = m.optString("product", "");
            minSdk = m.optInt("minSdk", 1);
            abis = new ArrayList<>();
            JSONArray values = m.optJSONArray("abis");
            if (values != null) for (int i=0; i<values.length(); i++) abis.add(values.optString(i));
            archivedPath = archive;
            archived = archive;
        }
        boolean known() { return !packageId.isEmpty() && code >= 0 && signer.matches("[a-f0-9]{64}(?:,[a-f0-9]{64})*"); }
        String title() { return product.isEmpty() ? label + ("tv".equals(target) ? " (TV)" : "mobile".equals(target) ? " (Android)" : "") : product; }
        String dateLabel() { return date != null && date.matches("\\d{4}-\\d{2}-\\d{2}.*") ? date.substring(0,10) : "Date unavailable"; }
        String versionLabel() { return version.isEmpty() ? "Version unavailable" : "v" + version; }
        String group() { return known() ? (family.isEmpty() ? packageId + ":" + target : "product:" + family) : "unknown:" + apk.path; }
    }
    static final class Result {
        final List<Item> items;
        final String warning;
        Result(List<Item> items, String warning) { this.items=items; this.warning=warning; }
    }
    static Result load(GitHubClient client, RepoConfig config, String token, GitHubClient.Cancellation cancellation) throws Exception {
        GitHubClient.Listing listing=client.listAll(config, token, cancellation);
        JSONObject catalog;
        String warning=listing.warning;
        try { catalog=client.readCatalog(config,token,cancellation); }
        catch(Exception e) {
            cancellation.check();
            catalog=new JSONObject();
            warning=(warning==null ? "" : warning+" ")+"Package index unavailable; unindexed files remain visible.";
        }
        List<Item> all=new ArrayList<>();
        Set<String> included=new HashSet<>();
        Set<String> content=new HashSet<>();
        for(GitHubClient.ApkEntry a:listing.entries) {
            cancellation.check();
            String key=a.release ? "release:"+a.releaseAssetId+":"+a.releaseSha256 : "blob:"+a.path+":"+a.sha;
            JSONObject meta=catalog.optJSONObject(key);
            String date=a.published;
            if(meta==null && !a.release) {
                try { date=client.publicationDate(config,token,a,cancellation); }
                catch(Exception ignored) { cancellation.check(); }
            }
            Item item=new Item(a,meta,date,false);
            // Deduplicate identical bytes in repository and release. Unknown entries never get grouped by guessed names.
            String digest=item.checksum.isEmpty() ? key : item.checksum;
            if(content.add(digest)) all.add(item);
            included.add(key);
        }
        Iterator<String> keys=catalog.keys();
        while(keys.hasNext()) {
            cancellation.check();
            String key=keys.next();
            if(included.contains(key) || !key.startsWith("blob:")) continue;
            JSONObject meta=catalog.optJSONObject(key);
            if(meta==null || !meta.optBoolean("archive")) continue;
            try {
                GitHubClient.ApkEntry a=client.archiveEntry(config,meta);
                if(!key.equals("blob:"+a.path+":"+a.sha)) continue;
                Item item=new Item(a,meta,"",true);
                if(content.add(item.checksum.isEmpty()?key:item.checksum)) all.add(item);
            } catch(Exception ignored) { cancellation.check(); }
        }
        organize(all);
        return new Result(all,warning);
    }
    static void organize(List<Item> items) {
        Map<String,Item> latest=new HashMap<>();
        for(Item i:items) {
            i.archived=i.archivedPath;
            if(i.archivedPath || !i.known()) continue;
            Item before=latest.get(i.group());
            if(before==null || newer(i,before)>0) latest.put(i.group(),i);
        }
        for(Item i:items) if(!i.archivedPath && i.known()) i.archived=latest.get(i.group())!=i;
    }
    static int newer(Item a,Item b) {
        int v=Long.compare(a.code,b.code);
        if(v!=0) return v;
        v=a.date.compareTo(b.date);
        return v!=0?v:a.apk.name.compareTo(b.apk.name);
    }
    static boolean television(Context c) {
        UiModeManager ui=(UiModeManager)c.getSystemService(Context.UI_MODE_SERVICE);
        return (ui!=null && ui.getCurrentModeType()==Configuration.UI_MODE_TYPE_TELEVISION)
                || c.getPackageManager().hasSystemFeature("android.software.leanback")
                || c.getPackageManager().hasSystemFeature("android.hardware.type.television");
    }
    static String compatibility(Context c,Item i) {
        return compatibility(i,television(c),Build.VERSION.SDK_INT,Arrays.asList(Build.SUPPORTED_ABIS));
    }
    static String compatibility(Item i,boolean tv,int sdk,List<String> abis) {
        if(!i.known()) return "";
        if("tv".equals(i.target) && !tv) return "TV version only";
        if("mobile".equals(i.target) && tv) return "Phone/tablet version only";
        if(i.minSdk>sdk) return "Requires Android API "+i.minSdk;
        if(!i.abis.isEmpty() && Collections.disjoint(i.abis,abis)) return "Unsupported processor";
        return "";
    }
    /** Pick newest usable release per product; never promote explicitly archived builds. */
    static List<Item> compatibleLatest(List<Item> items,boolean tv,int sdk,List<String> abis) {
        Map<String,Item> latest=new HashMap<>();
        List<Item> unknown=new ArrayList<>();
        for(Item i:items) {
            if(i.archivedPath || !compatibility(i,tv,sdk,abis).isEmpty()) continue;
            if(!i.known()) {unknown.add(i);continue;}
            Item prior=latest.get(i.group());
            if(prior==null || newer(i,prior)>0) latest.put(i.group(),i);
        }
        unknown.addAll(latest.values());
        return unknown;
    }
    static List<Item> compatibleLatest(Context c,List<Item> items) {
        return compatibleLatest(items,television(c),Build.VERSION.SDK_INT,Arrays.asList(Build.SUPPORTED_ABIS));
    }
    enum State {
        UPDATE("UPDATE AVAILABLE",0),
        CURRENT("INSTALLED • UP TO DATE",1),
        NEWER("INSTALLED • NEWER VERSION",1),
        SIGNER("INSTALLED • SIGNING CONFLICT",2),
        RELATED("OTHER BUILD INSTALLED",2),
        NOT_INSTALLED("NOT INSTALLED",3),
        UNKNOWN("STATUS UNKNOWN",4),
        INCOMPATIBLE("INCOMPATIBLE",5);
        final String label;
        final int rank;
        State(String label,int rank){this.label=label;this.rank=rank;}
    }
    static State state(boolean known,String incompatible,boolean installed,boolean signerMatches,
                       long installedCode,long availableCode,boolean related) {
        if(!incompatible.isEmpty()) return State.INCOMPATIBLE;
        if(!known) return State.UNKNOWN;
        if(!installed) return related?State.RELATED:State.NOT_INSTALLED;
        if(!signerMatches) return State.SIGNER;
        if(installedCode<availableCode) return State.UPDATE;
        if(installedCode==availableCode) return State.CURRENT;
        return State.NEWER;
    }
    static final class Display {
        final State state;
        final String details,reason;
        Display(State state,String details,String reason) {this.state=state;this.details=details;this.reason=reason;}
    }
    static Display display(Context c,Item i,List<Item> all) {
        String reason=compatibility(c,i);
        PackageInfo p=installed(c,i);
        PackageInfo related=null;
        if(p==null && i.known() && !i.family.isEmpty()) {
            for(Item other:all) {
                if(other.known() && !other.packageId.equals(i.packageId) && i.group().equals(other.group())) {
                    PackageInfo candidate=installed(c,other);
                    if(candidate!=null && (related==null || versionCode(candidate)>versionCode(related))) related=candidate;
                }
            }
        }
        State s=state(i.known(),reason,p!=null,p!=null && i.signer.equals(signer(p)),
                p==null?-1:versionCode(p),i.code,related!=null);
        String details;
        if(p!=null) {
            String ver=p.versionName==null?String.valueOf(versionCode(p)):p.versionName;
            details="Installed: "+ver+"  |  Available: "+i.versionLabel();
        } else if(related!=null) {
            String ver=related.versionName==null?String.valueOf(versionCode(related)):related.versionName;
            details="Other build: "+ver+"  |  Available: "+i.versionLabel()+" (separate app)";
        } else {
            details=i.versionLabel();
            if(!i.known()) details+="  |  Metadata not yet indexed";
        }
        if(!reason.isEmpty()) details+="  |  "+reason;
        return new Display(s,details+"  |  "+i.dateLabel(),reason);
    }
    static long versionCode(PackageInfo p) {
        return Build.VERSION.SDK_INT>=28?p.getLongVersionCode():p.versionCode;
    }
    @SuppressWarnings("deprecation")
    static PackageInfo installed(Context c,Item i) {
        if(!i.known()) return null;
        try { return c.getPackageManager().getPackageInfo(i.packageId,PackageManager.GET_SIGNATURES); }
        catch(PackageManager.NameNotFoundException e) { return null; }
    }
    @SuppressWarnings("deprecation")
    static String signer(PackageInfo p) {
        if(p==null || p.signatures==null) return "";
        try {
            List<String> certs=new ArrayList<>();
            MessageDigest hash=MessageDigest.getInstance("SHA-256");
            for(Signature sig:p.signatures) {
                StringBuilder hex=new StringBuilder();
                for(byte b:hash.digest(sig.toByteArray())) hex.append(String.format(Locale.US,"%02x",b&255));
                certs.add(hex.toString());
            }
            Collections.sort(certs);
            return android.text.TextUtils.join(",",certs);
        } catch(Exception e) { return ""; }
    }
    static String action(Context c,Item i) {
        if(!compatibility(c,i).isEmpty()) return "Incompatible";
        if(!i.known()) return "Install";
        PackageInfo p=installed(c,i);
        if(p==null) return "Install";
        if(!i.signer.equals(signer(p))) return "Different signing key";
        if(versionCode(p)<i.code) return "Update";
        if(versionCode(p)==i.code) return "Open";
        return "Older version";
    }
    static String installedLabel(Context c,Item i) {
        PackageInfo p=installed(c,i);
        return !i.known()?"Package metadata unavailable":p==null?"Not installed":
                "Installed: "+(p.versionName==null?String.valueOf(versionCode(p)):p.versionName);
    }
    static List<Item> updates(Context c,List<Item> items) {
        Map<String,Item> best=new HashMap<>();
        // When latest overall has an incompatible signer, still surface the newest installable update.
        for(Item i:items) if(!i.archivedPath && "Update".equals(action(c,i))) {
            Item before=best.get(i.group());
            if(before==null || newer(i,before)>0) best.put(i.group(),i);
        }
        List<Item> results=new ArrayList<>(best.values());
        Collections.sort(results,(a,b)->a.title().compareToIgnoreCase(b.title()));
        return results;
    }
    static String updateKey(List<Item> updates) {
        List<String> keys=new ArrayList<>();
        for(Item i:updates) keys.add(i.packageId+":"+i.apk.sha);
        Collections.sort(keys);
        return android.text.TextUtils.join("|",keys);
    }
}
