package com.visor3d.pro.mobile;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/** WebView a schermo intero che mostra l'interfaccia web (assets/www) senza usare file:// né la rete. */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final int REQ_PICK = 1;
    private static final int BG = 0xFF0F1419;

    private WebView web;
    private ValueCallback<Uri[]> chooser;
    private boolean pageLoaded;
    private String pendingJs; // chiamata a openFromUrl in attesa che la pagina sia pronta

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        // da Android 15 la finestra va sotto le barre di sistema: il margine lo diamo noi
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });

        web = new WebView(this);
        web.setBackgroundColor(BG);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                if (!HOST.equals(req.getUrl().getHost())) return reply("text/plain", 403, null); // niente rete
                return serve(req.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return !HOST.equals(req.getUrl().getHost());
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                pageLoaded = true;
                if (pendingJs != null) {
                    web.evaluateJavascript(pendingJs, null);
                    pendingJs = null;
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = cb;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("*/*"); // i file 3D non hanno un tipo MIME affidabile
                pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(pick, REQ_PICK);
                } catch (Exception e) {
                    chooser = null;
                    cb.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "Nessun selettore di file disponibile", Toast.LENGTH_LONG).show();
                }
                return true;
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);

        web.loadUrl("https://" + HOST + "/mobile.html");
        if (state == null) handleIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req != REQ_PICK || chooser == null) return;
        chooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        chooser = null;
    }

    /** Indietro: prima chiude il foglio Info della pagina, poi il comportamento normale. */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (!pageLoaded) {
            super.onBackPressed();
            return;
        }
        web.evaluateJavascript("(window.closeSheet&&window.closeSheet())===true", value -> {
            if (!"true".equals(value)) super.onBackPressed();
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    // ---- file aperti da altre app (Apri con, Condividi) ----

    @SuppressWarnings("deprecation")
    private void handleIntent(Intent in) {
        if (in == null) return;
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(in.getAction())) uri = in.getData();
        else if (Intent.ACTION_SEND.equals(in.getAction()))
            uri = Build.VERSION.SDK_INT >= 33 ? in.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) : (Uri) in.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri == null) return;
        final Uri src = uri;
        new Thread(() -> {
            try {
                String name = displayName(src);
                File dir = openDir();
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) f.delete(); // in cache resta solo l'ultimo file aperto
                File out = new File(dir, name);
                try (InputStream is = getContentResolver().openInputStream(src); OutputStream os = new FileOutputStream(out)) {
                    if (is == null) throw new IOException("file non leggibile");
                    byte[] buf = new byte[1 << 16];
                    int n;
                    while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
                }
                String url = "https://" + HOST + "/__open/" + Uri.encode(name);
                String js = "window.openFromUrl&&window.openFromUrl(" + JSONObject.quote(url) + "," + JSONObject.quote(name) + ")";
                runOnUiThread(() -> {
                    if (pageLoaded) web.evaluateJavascript(js, null);
                    else pendingJs = js;
                });
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, "Non riesco a leggere il file: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }).start();
    }

    private File openDir() {
        File d = new File(getCacheDir(), "open");
        d.mkdirs();
        return d;
    }

    private String displayName(Uri uri) {
        String name = null;
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) {
            // si usa l'ultimo pezzo del percorso
        }
        if (name == null || name.isEmpty()) name = uri.getLastPathSegment();
        if (name == null) name = "file";
        name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        return name.isEmpty() ? "file" : name;
    }

    // ---- server locale degli asset ----

    private WebResourceResponse serve(Uri uri) {
        String path = uri.getPath();
        if (path == null || path.equals("/")) path = "/mobile.html";
        try {
            if (path.startsWith("/__open/")) {
                File dir = openDir();
                File f = new File(dir, path.substring(8));
                if (!f.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator) || !f.isFile()) return reply("text/plain", 404, null);
                return reply("application/octet-stream", 200, new FileInputStream(f));
            }
            String rel = path.substring(1);
            if (rel.contains("..")) return reply("text/plain", 404, null);
            return reply(mime(rel), 200, getAssets().open("www/" + rel));
        } catch (IOException e) {
            return reply("text/plain", 404, null);
        }
    }

    private static WebResourceResponse reply(String mime, int code, InputStream body) {
        if (body == null) body = new ByteArrayInputStream(new byte[0]);
        String enc = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("svg") ? "utf-8" : null;
        return new WebResourceResponse(mime, enc, code, code == 200 ? "OK" : "Error", null, body);
    }

    private static String mime(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "text/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".wasm")) return "application/wasm";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }
}
