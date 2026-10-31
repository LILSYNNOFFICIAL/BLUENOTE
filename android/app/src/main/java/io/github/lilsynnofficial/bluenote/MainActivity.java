package io.github.lilsynnofficial.bluenote;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.view.WindowCompat;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_RESULT_CODE = 1001;
    private static final String APP_ASSET_ORIGIN = "appassets.androidplatform.net";
    private static final String APP_START_URL =
            "https://" + APP_ASSET_ORIGIN + "/assets/public/index.html";
    private static final String RELEASE_API_URL =
            "https://api.github.com/repos/LILSYNNOFFICIAL/BLUENOTE/releases/latest";
    private static final String PLAYSTORE_APK_URL =
            "https://github.com/LILSYNNOFFICIAL/BLUENOTE/releases/latest/download/bluenote-playstore.apk";
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private WebView webView;
    private WebViewAssetLoader assetLoader;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int WEBVIEW_PERMISSION_REQUEST_CODE = 1002;
    private PermissionRequest pendingWebViewPermissionRequest;
    private String[] pendingAndroidPermissions;
    private String[] pendingWebViewResources;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        // Keep the WebView inside the safe app area instead of drawing edge-to-edge.
        // Applying insets as WebView padding caused fixed-position web UI to overlap system bars.
        WindowCompat.setDecorFitsSystemWindows(window, true);
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(Color.parseColor("#FFFFFF"));
        window.setNavigationBarColor(Color.parseColor("#FFFFFF"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            View decor = window.getDecorView();
            decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }

        webView = new WebView(this);
        setContentView(webView);

        // Serve bundled app files from a secure HTTPS origin. ES modules are subject to
        // CORS checks and can fail silently on file:// URLs, leaving a white screen.
        // WebViewAssetLoader provides normal same-origin module loading without enabling
        // file-to-file or universal file access.
        assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setTextZoom(100);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(true);
        }

        webView.setBackgroundColor(Color.parseColor("#FFFFFF"));

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public android.webkit.WebResourceResponse shouldInterceptRequest(
                    WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl());
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                // The legacy callback is required for WebView versions before API 24.
                return handleNavigation(Uri.parse(url));
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> handleWebViewPermissionRequest(request));
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingWebViewPermissionRequest == request) {
                    clearPendingWebViewPermissionRequest();
                }
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(
                    String origin, GeolocationPermissions.Callback callback) {
                // BlueNote does not currently require browser geolocation.
                callback.invoke(origin, false, false);
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams
            ) {
                if (filePathCallback == null || fileChooserParams == null) {
                    return false;
                }
                Uri currentUri = webView.getUrl() == null ? null : Uri.parse(webView.getUrl());
                if (!isTrustedAppOrigin(currentUri)) {
                    filePathCallback.onReceiveValue(null);
                    return true;
                }
                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;
                try {
                    Intent intent = fileChooserParams.createIntent();
                    startActivityForResult(intent, FILE_CHOOSER_RESULT_CODE);
                } catch (Exception e) {
                    MainActivity.this.filePathCallback = null;
                    filePathCallback.onReceiveValue(null);
                    return true;
                }
                return true;
            }
        });

        if (savedInstanceState == null) {
            webView.loadUrl(APP_START_URL);
            checkForPlaystoreUpdate();
        } else {
            webView.restoreState(savedInstanceState);
        }
    }

    private boolean handleNavigation(Uri uri) {
        if (isTrustedAppOrigin(uri)) return false;
        // Never navigate the privileged app WebView to arbitrary remote content.
        // External destinations are opened by the user's browser instead.
        openExternalUrl(uri);
        return true;
    }

    private void handleWebViewPermissionRequest(PermissionRequest request) {
        if (request == null || !isTrustedAppOrigin(request.getOrigin())) {
            if (request != null) request.deny();
            return;
        }

        java.util.ArrayList<String> resources = new java.util.ArrayList<>();
        java.util.ArrayList<String> androidPermissions = new java.util.ArrayList<>();
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                resources.add(resource);
                if (!androidPermissions.contains(android.Manifest.permission.RECORD_AUDIO)) {
                    androidPermissions.add(android.Manifest.permission.RECORD_AUDIO);
                }
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                resources.add(resource);
                if (!androidPermissions.contains(android.Manifest.permission.CAMERA)) {
                    androidPermissions.add(android.Manifest.permission.CAMERA);
                }
            }
        }
        if (resources.isEmpty()) {
            request.deny();
            return;
        }

        if (pendingWebViewPermissionRequest != null) {
            pendingWebViewPermissionRequest.deny();
            clearPendingWebViewPermissionRequest();
        }

        java.util.ArrayList<String> missingPermissions = new java.util.ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            for (String permission : androidPermissions) {
                if (checkSelfPermission(permission) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    missingPermissions.add(permission);
                }
            }
        }

        if (missingPermissions.isEmpty()) {
            request.grant(resources.toArray(new String[0]));
            return;
        }

        pendingWebViewPermissionRequest = request;
        pendingAndroidPermissions = missingPermissions.toArray(new String[0]);
        pendingWebViewResources = resources.toArray(new String[0]);
        requestPermissions(pendingAndroidPermissions, WEBVIEW_PERMISSION_REQUEST_CODE);
    }

    private void clearPendingWebViewPermissionRequest() {
        pendingWebViewPermissionRequest = null;
        pendingAndroidPermissions = null;
        pendingWebViewResources = null;
    }

    private boolean isTrustedAppOrigin(Uri uri) {
        return uri != null
                && "https".equalsIgnoreCase(uri.getScheme())
                && APP_ASSET_ORIGIN.equalsIgnoreCase(uri.getHost())
                && (uri.getPort() == -1 || uri.getPort() == 443)
                && uri.getUserInfo() == null;
    }

    private void openExternalUrl(Uri uri) {
        if (uri == null || uri.getScheme() == null) return;
        String scheme = uri.getScheme().toLowerCase(java.util.Locale.ROOT);
        if (!"https".equals(scheme) && !"mailto".equals(scheme) && !"tel".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception ignored) {
        }
    }

    private void checkForPlaystoreUpdate() {
        // F-Droid must remain Firebase-free and independently signed; its updater is F-Droid.
        if (!"playstore".equals(BuildConfig.DISTRIBUTION_CHANNEL)) {
            return;
        }

        updateExecutor.execute(() -> {
            HttpURLConnection connection = null;
            try {
                URL url = new URL(RELEASE_API_URL);
                connection = (HttpURLConnection) url.openConnection();
                connection.setRequestMethod("GET");
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(8000);
                connection.setRequestProperty("Accept", "application/vnd.github+json");
                connection.setRequestProperty("User-Agent", "BlueNote-Android");
                if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) {
                    return;
                }

                StringBuilder body = new StringBuilder();
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(connection.getInputStream()))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        body.append(line);
                    }
                }

                JSONObject release = new JSONObject(body.toString());
                String tag = release.optString("tag_name", "");
                if (!tag.startsWith("v")) {
                    return;
                }

                String latestVersion = tag.substring(1);
                String currentVersion = BuildConfig.VERSION_NAME;
                if (!isNewerVersion(latestVersion, currentVersion)) {
                    return;
                }

                runOnUiThread(() -> showUpdateDialog(latestVersion));
            } catch (Exception ignored) {
                // Update checks are best-effort and must never interfere with app startup.
            } finally {
                if (connection != null) {
                    connection.disconnect();
                }
            }
        });
    }

    private boolean isNewerVersion(String latest, String current) {
        try {
            String[] a = latest.split("\\.");
            String[] b = current.split("\\.");
            int length = Math.max(a.length, b.length);
            for (int i = 0; i < length; i++) {
                int av = i < a.length ? Integer.parseInt(a[i].replaceAll("[^0-9].*$", "")) : 0;
                int bv = i < b.length ? Integer.parseInt(b[i].replaceAll("[^0-9].*$", "")) : 0;
                if (av != bv) {
                    return av > bv;
                }
            }
        } catch (Exception ignored) {
            return !latest.equals(current);
        }
        return false;
    }

    private void showUpdateDialog(String latestVersion) {
        if (isFinishing() || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1 && isDestroyed())) {
            return;
        }

        new AlertDialog.Builder(this)
                .setTitle("BlueNote update available")
                .setMessage("BlueNote " + latestVersion + " is available. Download the signed Firebase-login APK?")
                .setNegativeButton("Later", null)
                .setPositiveButton("Download update", (dialog, which) -> {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(PLAYSTORE_APK_URL));
                        startActivity(intent);
                    } catch (Exception ignored) {
                    }
                })
                .show();
    }

    @Override
    protected void onDestroy() {
        if (pendingWebViewPermissionRequest != null) {
            pendingWebViewPermissionRequest.deny();
            clearPendingWebViewPermissionRequest();
        }
        updateExecutor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != WEBVIEW_PERMISSION_REQUEST_CODE) return;

        PermissionRequest request = pendingWebViewPermissionRequest;
        String[] resources = pendingWebViewResources;
        boolean granted = request != null && resources != null
                && grantResults.length == permissions.length && grantResults.length > 0;
        if (granted) {
            for (int result : grantResults) {
                if (result != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    granted = false;
                    break;
                }
            }
        }
        clearPendingWebViewPermissionRequest();
        if (request == null) return;
        if (granted) request.grant(resources);
        else request.deny();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_RESULT_CODE) {
            if (filePathCallback != null) {
                Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null && webView.canGoBack()) {
            webView.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
