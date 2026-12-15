package com.mezfit.app;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "MezfitUpdate")
public final class MezfitUpdatePlugin extends Plugin {
    private static final String RELEASE_API = "https://api.github.com/repos/buropotok/mezfit/releases";
    private static final String APK_NAME = "mezfit-update.apk";
    private static final int MAX_RELEASE_BYTES = 64 * 1024;
    private static final long MAX_APK_BYTES = 128L * 1024 * 1024;
    private final AtomicBoolean installing = new AtomicBoolean();

    @PluginMethod
    public void check(PluginCall call) {
        try {
            long installedVersion = PackageInfoCompat.getLongVersionCode(installedPackage());
            ReleaseAsset asset = findUpdate(installedVersion);
            JSObject result = new JSObject();
            if (asset != null) result.put("versionCode", asset.version);
            call.resolve(result);
        } catch (IOException | JSONException | PackageManager.NameNotFoundException error) {
            call.reject("Android update check failed");
        }
    }

    @PluginMethod
    public void install(PluginCall call) {
        if (!installing.compareAndSet(false, true)) {
            call.reject("Android update already in progress");
            return;
        }

        File apk = null;
        boolean installerScheduled = false;
        try {
            PackageInfo installed = installedPackage();
            ReleaseAsset asset = findUpdate(PackageInfoCompat.getLongVersionCode(installed));
            if (asset == null) {
                resolve(call, "current");
                return;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
                Intent settings = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + installed.packageName)
                );
                launch(call, settings, "permission-required");
                installerScheduled = true;
                return;
            }

            apk = new File(getContext().getCacheDir(), APK_NAME);
            download(asset, apk);
            verifyPackage(apk, installed, asset.version);
            Uri uri = FileProvider.getUriForFile(getContext(), installed.packageName + ".fileprovider", apk);
            Intent installer = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            launch(call, installer, "installer-opened");
            installerScheduled = true;
        } catch (IOException | JSONException | GeneralSecurityException | PackageManager.NameNotFoundException | RuntimeException error) {
            if (apk != null) apk.delete();
            call.reject("Android update could not be installed");
        } finally {
            if (!installerScheduled) installing.set(false);
        }
    }

    private void launch(PluginCall call, Intent intent, String status) {
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(intent);
                resolve(call, status);
            } catch (RuntimeException error) {
                call.reject("Android installer is unavailable");
            } finally {
                installing.set(false);
            }
        });
    }

    private static void resolve(PluginCall call, String status) {
        JSObject result = new JSObject();
        result.put("status", status);
        call.resolve(result);
    }

    private static ReleaseAsset findUpdate(long installedVersion) throws IOException, JSONException {
        HttpsURLConnection connection = connect(RELEASE_API + "/tags/android-test", "application/vnd.github+json");
        try {
            int status = connection.getResponseCode();
            if (status == 404) return null;
            if (status != 200) throw new IOException("Android release unavailable");
            try (InputStream input = connection.getInputStream();
                 ByteArrayOutputStream data = new ByteArrayOutputStream()) {
                transfer(input, data, MAX_RELEASE_BYTES, null);
                return readAsset(new JSONObject(new String(data.toByteArray(), StandardCharsets.UTF_8)), installedVersion);
            }
        } finally {
            connection.disconnect();
        }
    }

    private static ReleaseAsset readAsset(JSONObject release, long installedVersion) throws JSONException, IOException {
        JSONArray assets = release.getJSONArray("assets");
        ReleaseAsset latest = null;
        for (int index = 0; index < assets.length(); index++) {
            JSONObject item = assets.getJSONObject(index);
            if (!item.optString("name").matches("mezfit-update-[ab]\\.apk")
                || !"uploaded".equals(item.optString("state"))) continue;
            String label = item.optString("label");
            String digest = item.optString("digest");
            long id = item.getLong("id");
            long size = item.getLong("size");
            if (!label.matches("[1-9][0-9]{0,9}") || !digest.matches("sha256:[a-f0-9]{64}")
                || id <= 0 || size <= 0 || size > MAX_APK_BYTES) {
                throw new IOException("Invalid Android release metadata");
            }
            long version = Long.parseLong(label);
            if (version > installedVersion && (latest == null || version > latest.version)) {
                latest = new ReleaseAsset(id, version, size, digest.substring(7));
            }
        }
        return latest;
    }

    private static void download(ReleaseAsset asset, File apk) throws IOException, GeneralSecurityException {
        HttpsURLConnection connection = connect(RELEASE_API + "/assets/" + asset.id, "application/octet-stream");
        try {
            if (connection.getResponseCode() != 200) throw new IOException("APK unavailable");
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(apk)) {
                if (transfer(input, output, asset.size, digest) != asset.size) throw new IOException("Incomplete APK");
            }
            byte[] expected = new byte[32];
            for (int index = 0; index < expected.length; index++) {
                expected[index] = (byte) Integer.parseInt(asset.sha256.substring(index * 2, index * 2 + 2), 16);
            }
            if (!MessageDigest.isEqual(expected, digest.digest())) throw new IOException("APK digest mismatch");
        } finally {
            connection.disconnect();
        }
    }

    private static HttpsURLConnection connect(String url, String accept) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(url).openConnection();
        connection.setUseCaches(false);
        connection.setConnectTimeout(10000);
        connection.setReadTimeout(15000);
        connection.setRequestProperty("Accept", accept);
        return connection;
    }

    private static long transfer(InputStream input, OutputStream output, long limit, MessageDigest digest)
        throws IOException {
        byte[] buffer = new byte[16384];
        long length = 0;
        int read;
        while ((read = input.read(buffer)) != -1) {
            length += read;
            if (length > limit) throw new IOException("Download exceeds permitted size");
            output.write(buffer, 0, read);
            if (digest != null) digest.update(buffer, 0, read);
        }
        return length;
    }

    private PackageInfo installedPackage() throws PackageManager.NameNotFoundException {
        return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), signingFlag());
    }

    private void verifyPackage(File apk, PackageInfo installed, long version) throws IOException {
        PackageInfo candidate = getContext().getPackageManager().getPackageArchiveInfo(apk.getPath(), signingFlag());
        Signature[] installedSigners = signatures(installed);
        if (candidate == null || !installed.packageName.equals(candidate.packageName)
            || PackageInfoCompat.getLongVersionCode(candidate) != version
            || installedSigners == null || installedSigners.length == 0
            || !Arrays.equals(installedSigners, signatures(candidate))) {
            throw new IOException("APK package, version or signer differs");
        }
    }

    @SuppressWarnings("deprecation")
    private static int signingFlag() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
    }

    @SuppressWarnings("deprecation")
    private static Signature[] signatures(PackageInfo info) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
        }
        return info.signatures;
    }

    private static final class ReleaseAsset {
        final long id;
        final long version;
        final long size;
        final String sha256;

        ReleaseAsset(long id, long version, long size, String sha256) {
            this.id = id;
            this.version = version;
            this.size = size;
            this.sha256 = sha256;
        }
    }
}
