package com.creationation.bubutravel;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * La WebView Android ignore les telechargements. L'app web appelle
 * window.BubuNative.saveBase64(nom, type, base64) : le fichier est range dans
 * Telechargements/BuBuTravel puis ouvert. Les liens de telechargement classiques
 * passent par le gestionnaire de telechargements d'Android.
 */
public class FileSaver {

    private static final String FOLDER = "BuBuTravel";
    private final Activity activity;

    FileSaver(Activity activity) {
        this.activity = activity;
    }

    static void attach(Activity activity, WebView web) {
        FileSaver saver = new FileSaver(activity);
        web.addJavascriptInterface(saver, "BubuNative");
        web.setDownloadListener((url, userAgent, contentDisposition, mimeType, length) -> {
            if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) return;
            try {
                String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                req.setMimeType(mimeType);
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies != null) req.addRequestHeader("cookie", cookies);
                req.addRequestHeader("User-Agent", userAgent);
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, FOLDER + "/" + name);
                DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
                dm.enqueue(req);
                saver.toast("⬇ " + name);
            } catch (Exception e) {
                saver.toast("Téléchargement impossible");
            }
        });
    }

    @JavascriptInterface
    public String saveBase64(String name, String mime, String b64) {
        try {
            byte[] data = Base64.decode(b64, Base64.DEFAULT);
            String safe = clean(name);
            String type = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;
            Uri uri;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver cr = activity.getContentResolver();
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
                v.put(MediaStore.MediaColumns.MIME_TYPE, type);
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
                uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) return "insert failed";
                try (OutputStream out = cr.openOutputStream(uri)) {
                    if (out == null) return "open failed";
                    out.write(data);
                }
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), FOLDER);
                if (!dir.exists() && !dir.mkdirs()) return "mkdir failed";
                File file = unique(dir, safe);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(data);
                }
                uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", file);
            }
            toast("✓ Téléchargements/" + FOLDER + "/" + safe);
            open(uri, type);
            return "ok";
        } catch (Exception e) {
            return String.valueOf(e.getMessage());
        }
    }

    private void open(Uri uri, String type) {
        activity.runOnUiThread(() -> {
            try {
                Intent view = new Intent(Intent.ACTION_VIEW);
                view.setDataAndType(uri, type);
                view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(Intent.createChooser(view, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (ActivityNotFoundException ignored) {
                // Aucune app pour l'ouvrir : le fichier reste dans Telechargements
            }
        });
    }

    private void toast(String text) {
        activity.runOnUiThread(() -> Toast.makeText(activity, text, Toast.LENGTH_LONG).show());
    }

    private static String clean(String name) {
        String n = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|#]+", " ").trim();
        if (n.isEmpty()) n = "bubutravel";
        return n.length() > 100 ? n.substring(0, 100) : n;
    }

    private static File unique(File dir, String name) {
        File f = new File(dir, name);
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 2; f.exists(); i++) f = new File(dir, base + " (" + i + ")" + ext);
        return f;
    }
}
