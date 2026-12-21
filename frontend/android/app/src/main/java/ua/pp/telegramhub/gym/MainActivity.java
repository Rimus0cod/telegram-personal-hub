package ua.pp.telegramhub.gym;

import android.Manifest;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.WebViewListener;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
    private static final int REQ_CAMERA_PERMISSION = 9101;
    private static final int REQ_LOCATION_PERMISSION = 9102;
    private static final int REQ_AUDIO_PERMISSION = 9103;

    private float latestTopDp = 0f;
    private float latestBottomDp = 0f;
    private float latestLeftDp = 0f;
    private float latestRightDp = 0f;
    private float latestImeBottomDp = 0f;

    private PermissionRequest pendingCameraRequest = null;
    private PermissionRequest pendingAudioRequest = null;
    private GeolocationPermissions.Callback pendingGeoCallback = null;
    private String pendingGeoOrigin = null;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(TimerDiagnosticsPlugin.class);
        registerPlugin(SystemUiPlugin.class);
        registerPlugin(SecureAuthStoragePlugin.class);
        registerPlugin(NativeUtilsPlugin.class);
        registerPlugin(HomeWidgetsPlugin.class);
        registerPlugin(HealthStepsPlugin.class);
        registerPlugin(AppUpdatesPlugin.class);
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            getWindow().setNavigationBarContrastEnforced(false);
        }

        if (getBridge() != null) {
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    injectInsetsIntoWebView();
                }
            });
        }

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            WebSettings settings = webView.getSettings();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                settings.setAlgorithmicDarkeningAllowed(false);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                settings.setForceDark(WebSettings.FORCE_DARK_OFF);
            }

            webView.setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    if (request == null) return;
                    String[] resources = request.getResources();
                    boolean wantsCamera = false;
                    boolean wantsAudio = false;
                    if (resources != null) {
                        for (String r : resources) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                                wantsCamera = true;
                            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                                wantsAudio = true;
                            }
                        }
                    }
                    if (!wantsCamera && !wantsAudio) {
                        super.onPermissionRequest(request);
                        return;
                    }
                    if (wantsCamera) {
                        if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA)
                            == PackageManager.PERMISSION_GRANTED) {
                            runOnUiThread(() -> request.grant(resources));
                        } else {
                            pendingCameraRequest = request;
                            ActivityCompat.requestPermissions(
                                MainActivity.this,
                                new String[] { Manifest.permission.CAMERA },
                                REQ_CAMERA_PERMISSION
                            );
                        }
                        return;
                    }
                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED) {
                        runOnUiThread(() -> request.grant(resources));
                    } else {
                        pendingAudioRequest = request;
                        ActivityCompat.requestPermissions(
                            MainActivity.this,
                            new String[] { Manifest.permission.RECORD_AUDIO },
                            REQ_AUDIO_PERMISSION
                        );
                    }
                }

                @Override
                public void onGeolocationPermissionsShowPrompt(
                    String origin,
                    GeolocationPermissions.Callback callback
                ) {
                    boolean fineGranted = ContextCompat.checkSelfPermission(
                        MainActivity.this,
                        Manifest.permission.ACCESS_FINE_LOCATION
                    ) == PackageManager.PERMISSION_GRANTED;
                    boolean coarseGranted = ContextCompat.checkSelfPermission(
                        MainActivity.this,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                    ) == PackageManager.PERMISSION_GRANTED;
                    if (fineGranted || coarseGranted) {
                        callback.invoke(origin, true, false);
                    } else {
                        pendingGeoOrigin = origin;
                        pendingGeoCallback = callback;
                        ActivityCompat.requestPermissions(
                            MainActivity.this,
                            new String[] {
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION,
                            },
                            REQ_LOCATION_PERMISSION
                        );
                    }
                }
            });

            View rootView = getWindow().getDecorView();
            ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, windowInsets) -> {
                Insets sys = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                float density = getResources().getDisplayMetrics().density;
                if (density <= 0f) {
                    density = 1f;
                }
                latestTopDp = sys.top / density;
                latestBottomDp = sys.bottom / density;
                latestLeftDp = sys.left / density;
                latestRightDp = sys.right / density;
                latestImeBottomDp = Math.max(0f, (ime.bottom - sys.bottom) / density);
                injectInsetsIntoWebView();
                return windowInsets;
            });
            ViewCompat.requestApplyInsets(rootView);
        }
    }

    @Override
    public void onRequestPermissionsResult(
        int requestCode,
        String[] permissions,
        int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        boolean granted = grantResults != null && grantResults.length > 0
            && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (requestCode == REQ_CAMERA_PERMISSION && pendingCameraRequest != null) {
            final PermissionRequest req = pendingCameraRequest;
            pendingCameraRequest = null;
            runOnUiThread(() -> {
                if (granted) {
                    req.grant(req.getResources());
                } else {
                    req.deny();
                }
            });
        } else if (requestCode == REQ_AUDIO_PERMISSION && pendingAudioRequest != null) {
            final PermissionRequest req = pendingAudioRequest;
            pendingAudioRequest = null;
            runOnUiThread(() -> {
                if (granted) {
                    req.grant(req.getResources());
                } else {
                    req.deny();
                }
            });
        } else if (requestCode == REQ_LOCATION_PERMISSION && pendingGeoCallback != null) {
            GeolocationPermissions.Callback cb = pendingGeoCallback;
            String origin = pendingGeoOrigin;
            pendingGeoCallback = null;
            pendingGeoOrigin = null;
            cb.invoke(origin, granted, false);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (getWindow() != null) {
            ViewCompat.requestApplyInsets(getWindow().getDecorView());
        }
        injectInsetsIntoWebView();
    }

    private void injectInsetsIntoWebView() {
        if (getBridge() == null || getBridge().getWebView() == null) {
            return;
        }
        final WebView webView = getBridge().getWebView();
        final String js = String.format(
            Locale.US,
            "(function(){var r=document.documentElement.style;" +
            "r.setProperty('--android-inset-top','%.2fpx');" +
            "r.setProperty('--android-inset-bottom','%.2fpx');" +
            "r.setProperty('--android-inset-left','%.2fpx');" +
            "r.setProperty('--android-inset-right','%.2fpx');" +
            "r.setProperty('--android-ime-bottom','%.2fpx');" +
            "window.dispatchEvent(new Event('android-insets-change'));})();",
            latestTopDp,
            latestBottomDp,
            latestLeftDp,
            latestRightDp,
            latestImeBottomDp
        );
        webView.post(() -> webView.evaluateJavascript(js, null));
    }
}
