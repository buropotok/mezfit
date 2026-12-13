package com.mezfit.app;

import android.graphics.Bitmap;
import android.net.Uri;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.media3.common.util.UnstableApi;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.Arrays;
import java.util.function.Consumer;

@UnstableApi
final class MezfitWebChromeClient extends BridgeWebChromeClient {
    private final Bridge bridge;
    private final Consumer<ValueCallback<Uri[]>> captureVideo;

    MezfitWebChromeClient(Bridge bridge, Consumer<ValueCallback<Uri[]>> captureVideo) {
        super(bridge);
        this.bridge = bridge;
        this.captureVideo = captureVideo;
    }

    private static boolean isLocalApp(Uri origin) {
        String authority = origin.getAuthority();
        return "https".equals(origin.getScheme())
            && ("localhost".equals(authority) || "localhost:443".equals(authority));
    }

    @Override public Bitmap getDefaultVideoPoster() {
        // A null return would make WebView draw its gray play bitmap.
        return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
    }

    @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
        String page = view.getUrl();
        if (page == null || !isLocalApp(Uri.parse(page)) || !Arrays.asList(params.getAcceptTypes()).contains("video/*")) {
            return super.onShowFileChooser(view, callback, params);
        }
        if (params.isCaptureEnabled()) {
            captureVideo.accept(callback);
            return true;
        }
        return super.onShowFileChooser(view, result -> {
            if (result == null || result.length != 1 || result[0] == null) {
                callback.onReceiveValue(null);
                return;
            }
            var handle = bridge.getPlugin("MezfitMedia");
            if (handle == null || !(handle.getInstance() instanceof MezfitMediaPlugin)) {
                callback.onReceiveValue(null);
                return;
            }
            ((MezfitMediaPlugin) handle.getInstance()).prepareVideo(result[0], callback);
        }, params);
    }

    @Override
    public void onPermissionRequest(PermissionRequest request) {
        if (!isLocalApp(request.getOrigin())) {
            request.deny();
            return;
        }

        // Capacitor forwards these resources after handling Android's runtime permission prompt.
        for (String resource : request.getResources()) {
            if (!PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)
                && !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                request.deny();
                return;
            }
        }
        super.onPermissionRequest(request);
    }
}
