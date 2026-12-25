package tech.jeenex.live;

import android.app.AlertDialog;
import android.app.Dialog;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.WebViewListener;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
    private static final String[] AUTH_POPUP_HOSTS = new String[] {
        "firebaseapp.com",
        "web.app",
        "google.com",
        "googleapis.com",
        "gstatic.com",
        "googleusercontent.com",
        "accounts.youtube.com"
    };

    private Dialog authPopupDialog;
    private WebView authPopupWebView;
    private boolean renderRecoveryDialogShown = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        configureSystemBarInsets();
        configureAuthPopupSupport();
        configureWebViewCrashRecovery();
    }

    @Override
    public void onDestroy() {
        dismissAuthPopup();
        super.onDestroy();
    }

    private void configureSystemBarInsets() {
        final Window window = getWindow();
        if (window != null) {
            final int navyBg = Color.parseColor("#060D21");
            window.getDecorView().setBackgroundColor(navyBg);
            final WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
            if (controller != null) {
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
            }
        }

        if (bridge == null || bridge.getWebView() == null) {
            return;
        }
        applySystemBarMargins(bridge.getWebView());
    }

    private static void applySystemBarMargins(final WebView targetWebView) {
        ViewCompat.setOnApplyWindowInsetsListener(targetWebView, (view, windowInsets) -> {
            final ViewGroup.LayoutParams rawParams = view.getLayoutParams();
            if (!(rawParams instanceof ViewGroup.MarginLayoutParams)) {
                return windowInsets;
            }
            final Insets systemBars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            final Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
            final int targetLeft = systemBars.left;
            final int targetTop = systemBars.top;
            final int targetRight = systemBars.right;
            final int targetBottom = Math.max(systemBars.bottom, ime.bottom);

            final ViewGroup.MarginLayoutParams mlp = (ViewGroup.MarginLayoutParams) rawParams;
            if (
                mlp.leftMargin != targetLeft ||
                mlp.topMargin != targetTop ||
                mlp.rightMargin != targetRight ||
                mlp.bottomMargin != targetBottom
            ) {
                mlp.leftMargin = targetLeft;
                mlp.topMargin = targetTop;
                mlp.rightMargin = targetRight;
                mlp.bottomMargin = targetBottom;
                view.setLayoutParams(mlp);
            }
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(targetWebView);
    }

    private void configureAuthPopupSupport() {
        if (bridge == null || bridge.getWebView() == null) {
            return;
        }

        final WebView mainWebView = bridge.getWebView();
        final WebSettings mainSettings = mainWebView.getSettings();
        mainSettings.setJavaScriptCanOpenWindowsAutomatically(true);
        mainSettings.setSupportMultipleWindows(true);

        final CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(mainWebView, true);

        // Preserve Capacitor's BridgeWebChromeClient (camera/mic/file chooser/dialogs)
        // while giving Firebase signInWithPopup a real child WebView so window.opener
        // postMessage and window.close() return cleanly to the Dashboard.
        mainWebView.setWebChromeClient(new BridgeWebChromeClient(bridge) {
            @Override
            public boolean onCreateWindow(
                WebView view,
                boolean isDialog,
                boolean isUserGesture,
                Message resultMsg
            ) {
                if (resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) {
                    return false;
                }
                return openAuthPopupWindow(resultMsg);
            }

            @Override
            public void onCloseWindow(WebView window) {
                if (window == authPopupWebView) {
                    dismissAuthPopup();
                } else {
                    super.onCloseWindow(window);
                }
            }
        });
    }

    private void configureWebViewCrashRecovery() {
        if (bridge == null) {
            return;
        }
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                final boolean didCrash =
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    detail != null &&
                    detail.didCrash();
                runOnUiThread(() -> handleMainRendererTerminated(webView, didCrash));
                // Returning true prevents Android from immediately force-closing the host app process.
                return true;
            }
        });
    }

    private void handleMainRendererTerminated(WebView deadWebView, boolean didCrash) {
        dismissAuthPopup();
        if (deadWebView != null) {
            try {
                if (deadWebView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) deadWebView.getParent()).removeView(deadWebView);
                }
                deadWebView.destroy();
            } catch (Exception ignored) {
                // Safe teardown on terminated WebView renderer.
            }
        }
        if (isFinishing() || isDestroyed() || renderRecoveryDialogShown) {
            return;
        }
        renderRecoveryDialogShown = true;
        final String message = didCrash
            ? "The video studio engine stopped unexpectedly. Reload JEENEX LIVE to continue."
            : "Android paused the video engine to free memory. Reload JEENEX LIVE to recover.";
        new AlertDialog.Builder(this)
            .setTitle("JEENEX LIVE Recovery")
            .setMessage(message)
            .setCancelable(false)
            .setPositiveButton("Reload Studio", (dialog, which) -> {
                renderRecoveryDialogShown = false;
                recreate();
            })
            .setNegativeButton("Close App", (dialog, which) -> finish())
            .show();
    }

    private boolean openAuthPopupWindow(Message resultMsg) {
        dismissAuthPopup();

        final WebView popupWebView = new WebView(this);
        final WebSettings popupSettings = popupWebView.getSettings();
        popupSettings.setJavaScriptEnabled(true);
        popupSettings.setDomStorageEnabled(true);
        popupSettings.setDatabaseEnabled(true);
        popupSettings.setJavaScriptCanOpenWindowsAutomatically(true);
        popupSettings.setSupportMultipleWindows(false);
        popupSettings.setLoadWithOverviewMode(true);
        popupSettings.setUseWideViewPort(true);
        popupSettings.setAllowFileAccess(false);
        popupSettings.setAllowContentAccess(false);
        popupSettings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        popupSettings.setUserAgentString(
            buildAuthPopupUserAgent(popupSettings.getUserAgentString())
        );

        final CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(popupWebView, true);

        final Dialog dialog = new Dialog(this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setContentView(
            popupWebView,
            new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        );
        final Window dialogWindow = dialog.getWindow();
        if (dialogWindow != null) {
            dialogWindow.setLayout(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            );
            dialogWindow.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        applySystemBarMargins(popupWebView);

        popupWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onCloseWindow(WebView window) {
                dismissAuthPopup();
            }
        });

        popupWebView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handlePopupNavigation(request != null ? request.getUrl() : null);
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handlePopupNavigation(url != null ? Uri.parse(url) : null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url == null) {
                    return;
                }
                flushCookiesSafely();
                final Uri parsed = Uri.parse(url);
                if (isLocalAppHost(parsed.getHost())) {
                    dismissAuthPopup();
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                dismissAuthPopup();
                return true;
            }
        });

        dialog.setOnKeyListener((d, keyCode, event) -> {
            if (keyCode == KeyEvent.KEYCODE_BACK && event.getAction() == KeyEvent.ACTION_UP) {
                if (popupWebView.canGoBack()) {
                    popupWebView.goBack();
                } else {
                    dismissAuthPopup();
                }
                return true;
            }
            return false;
        });

        dialog.setOnDismissListener(d -> destroyAuthPopupReferences(null, popupWebView));

        authPopupDialog = dialog;
        authPopupWebView = popupWebView;
        dialog.show();

        final WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
        transport.setWebView(popupWebView);
        resultMsg.sendToTarget();
        return true;
    }

    private boolean handlePopupNavigation(Uri uri) {
        if (uri == null) {
            return true;
        }
        final String scheme = uri.getScheme();
        if ("about".equalsIgnoreCase(scheme)) {
            return false;
        }
        if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) {
            return true;
        }

        final String host = uri.getHost();
        if (isLocalAppHost(host)) {
            dismissAuthPopup();
            return true;
        }
        if (isAuthPopupHost(host)) {
            return false;
        }

        openExternalUrl(uri);
        dismissAuthPopup();
        return true;
    }

    private void openExternalUrl(Uri uri) {
        try {
            final Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(intent);
        } catch (Exception ignored) {
            // Ignore if no browser is available to handle the external URL.
        }
    }

    private void dismissAuthPopup() {
        flushCookiesSafely();
        final Dialog dialog = authPopupDialog;
        final WebView popup = authPopupWebView;
        authPopupDialog = null;
        authPopupWebView = null;
        destroyAuthPopupReferences(dialog, popup);
    }

    private static void flushCookiesSafely() {
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
            // Safe fallback if WebView cookie store is unavailable.
        }
    }

    private static String buildAuthPopupUserAgent(String baseUserAgent) {
        if (baseUserAgent == null || baseUserAgent.isEmpty()) {
            return "";
        }
        return baseUserAgent
            .replaceAll(";\\s*wv\\b", "")
            .replaceAll("\\s*Version/\\d+(?:\\.\\d+)*", "")
            .replaceAll("\\s{2,}", " ")
            .trim();
    }

    private void destroyAuthPopupReferences(Dialog dialog, WebView popup) {
        if (dialog == null && popup == authPopupWebView) {
            authPopupDialog = null;
            authPopupWebView = null;
        }
        if (dialog != null && dialog.isShowing()) {
            try {
                dialog.dismiss();
            } catch (Exception ignored) {
                // Activity may already be finishing.
            }
        }
        if (popup != null) {
            try {
                popup.stopLoading();
                if (popup.getParent() instanceof ViewGroup) {
                    ((ViewGroup) popup.getParent()).removeView(popup);
                }
                popup.destroy();
            } catch (Exception ignored) {
                // Safe teardown on destroyed WebView.
            }
        }
    }

    private static boolean isLocalAppHost(String host) {
        if (host == null) {
            return false;
        }
        final String normalized = host.toLowerCase(Locale.ROOT);
        return "localhost".equals(normalized) || "127.0.0.1".equals(normalized);
    }

    private static boolean isAuthPopupHost(String host) {
        if (host == null) {
            return false;
        }
        final String normalized = host.toLowerCase(Locale.ROOT);
        for (String allowed : AUTH_POPUP_HOSTS) {
            if (normalized.equals(allowed) || normalized.endsWith("." + allowed)) {
                return true;
            }
        }
        return false;
    }
}
