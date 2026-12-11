package com.mezfit.app;

import android.net.Uri;
import android.webkit.PermissionRequest;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;

final class MezfitWebChromeClient extends BridgeWebChromeClient {
    MezfitWebChromeClient(Bridge bridge) {
        super(bridge);
    }

    @Override
    public void onPermissionRequest(PermissionRequest request) {
        Uri origin = request.getOrigin();
        String authority = origin.getAuthority();
        boolean localApp = "https".equals(origin.getScheme())
            && ("localhost".equals(authority) || "localhost:443".equals(authority));
        if (!localApp) {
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
