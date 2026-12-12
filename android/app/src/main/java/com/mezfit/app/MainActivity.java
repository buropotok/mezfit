package com.mezfit.app;

import android.os.Bundle;
import androidx.media3.common.util.UnstableApi;
import com.getcapacitor.BridgeActivity;

@UnstableApi
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MezfitAuthPlugin.class);
        registerPlugin(MezfitMediaPlugin.class);
        super.onCreate(savedInstanceState);
        if (getBridge() != null) {
            getBridge().getWebView().setWebChromeClient(new MezfitWebChromeClient(getBridge()));
        }
    }
}
