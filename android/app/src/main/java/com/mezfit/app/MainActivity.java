package com.mezfit.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.ValueCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.media3.common.util.UnstableApi;
import com.getcapacitor.BridgeActivity;

@UnstableApi
public class MainActivity extends BridgeActivity {
    private ValueCallback<Uri[]> pendingVideoCapture;
    private final ActivityResultLauncher<Intent> videoCapture = registerForActivityResult(
        new ActivityResultContracts.StartActivityForResult(), result -> {
            var callback = pendingVideoCapture;
            pendingVideoCapture = null;
            if (callback == null) return;
            Intent data = result.getData();
            Uri video = data == null ? null : data.getData();
            if (result.getResultCode() == RESULT_OK && video != null) {
                callback.onReceiveValue(new Uri[] { video });
            } else {
                if (data != null) reportVideoCapture(data.getStringExtra(DiscussionCameraActivity.EXTRA_ERROR));
                callback.onReceiveValue(null);
            }
        });

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MezfitAuthPlugin.class);
        registerPlugin(MezfitMediaPlugin.class);
        registerPlugin(MezfitUpdatePlugin.class);
        super.onCreate(savedInstanceState);
        if (getBridge() != null) {
            getBridge().getWebView().setWebChromeClient(new MezfitWebChromeClient(getBridge(), this::openDiscussionCamera));
        }
    }

    private void openDiscussionCamera(ValueCallback<Uri[]> callback) {
        if (pendingVideoCapture != null) {
            callback.onReceiveValue(null);
            return;
        }
        reportVideoCapture(null);
        pendingVideoCapture = callback;
        try {
            videoCapture.launch(new Intent(this, DiscussionCameraActivity.class));
        } catch (ActivityNotFoundException | SecurityException ex) {
            pendingVideoCapture = null;
            reportVideoCapture(DiscussionCameraActivity.ERROR_CAPTURE);
            callback.onReceiveValue(null);
        }
    }

    private void reportVideoCapture(String error) {
        var handle = getBridge().getPlugin("MezfitMedia");
        if (handle != null && handle.getInstance() instanceof MezfitMediaPlugin) {
            ((MezfitMediaPlugin) handle.getInstance()).reportVideoCapture(error);
        }
    }

    @Override public void onDestroy() {
        if (pendingVideoCapture != null) pendingVideoCapture.onReceiveValue(null);
        pendingVideoCapture = null;
        super.onDestroy();
    }
}
