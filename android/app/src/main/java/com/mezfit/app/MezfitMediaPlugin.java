package com.mezfit.app;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.webkit.ValueCallback;
import androidx.activity.result.ActivityResult;
import androidx.annotation.RequiresApi;
import androidx.media3.common.util.UnstableApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

@UnstableApi
@CapacitorPlugin(name = "MezfitMedia")
public final class MezfitMediaPlugin extends Plugin {
    private static final int CHUNK_BYTES = 192 * 1024;
    private static final long TEMP_LIFETIME_MS = 24 * 60 * 60 * 1000L;
    private static final Pattern STORAGE_PATH = Pattern.compile(
        "/mezfit-comm-poc-20261106/mvp-media/(?:[a-f0-9]{64}/(?:full/)?)?[a-f0-9]{64}"
    );
    private final ConcurrentHashMap<String, StagedVideo> staged = new ConcurrentHashMap<>();
    private final ExecutorService io = Executors.newFixedThreadPool(2);
    private AndroidVideoPreparation preparation;

    private static final class StagedVideo {
        final File file;
        final int size;
        final String mime;
        HttpURLConnection connection;
        boolean released;

        StagedVideo(File file, int size, String mime) {
            this.file = file;
            this.size = size;
            this.mime = mime;
        }

        synchronized void release() {
            released = true;
            if (connection != null) connection.disconnect();
            file.delete();
        }
    }

    @Override public void load() {
        preparation = new AndroidVideoPreparation(getContext(), io, state -> notifyListeners("videoPreparation", state));
    }

    void prepareVideo(Uri source, ValueCallback<Uri[]> callback) {
        preparation.start(source, callback);
    }

    void reportVideoCapture(String code) {
        var status = new JSObject().put("state", code == null ? "idle" : "error");
        if (code != null) status.put("code", code);
        notifyListeners("videoPreparation", status);
    }

    @PluginMethod public void cancelPreparation(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            preparation.cancel();
            call.resolve();
        });
    }

    @PluginMethod public void createVideoFile(PluginCall call) {
        int size = call.getInt("size", 0);
        String mime = call.getString("mime", "");
        if (size <= 0 || size > AndroidVideoPreparation.MAX_BYTES || !isVideoMime(mime)) {
            call.reject("Invalid video file", "VIDEO_FILE_INVALID");
            return;
        }
        try {
            File directory = new File(getContext().getCacheDir(), "discussion-transfer");
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Cache unavailable");
            File[] old = directory.listFiles(file -> file.lastModified() < System.currentTimeMillis() - TEMP_LIFETIME_MS);
            if (old != null) for (File file : old) file.delete();
            String id = UUID.randomUUID().toString();
            File file = File.createTempFile("video-", ".part", directory);
            staged.put(id, new StagedVideo(file, size, mime));
            call.resolve(new JSObject().put("id", id));
        } catch (IOException ex) {
            call.reject("Cannot stage video", "VIDEO_FILE_WRITE");
        }
    }

    private static boolean isVideoMime(String mime) {
        return "video/mp4".equals(mime) || "video/webm".equals(mime) || "video/quicktime".equals(mime);
    }

    @PluginMethod public void appendVideoFile(PluginCall call) {
        StagedVideo video = staged.get(call.getString("id", ""));
        String data = call.getString("data", "");
        int offset = call.getInt("offset", -1);
        if (video == null || offset < 0 || data.isEmpty() || data.length() > CHUNK_BYTES * 4 / 3) {
            call.reject("Invalid video chunk", "VIDEO_FILE_INVALID");
            return;
        }
        try {
            byte[] chunk = Base64.decode(data, Base64.NO_WRAP);
            synchronized (video) {
                if (video.released || offset != video.file.length() || chunk.length == 0 || chunk.length > CHUNK_BYTES
                    || (long) offset + chunk.length > video.size) throw new IOException("Invalid video offset");
                try (FileOutputStream stream = new FileOutputStream(video.file, true)) {
                    stream.write(chunk);
                }
            }
            call.resolve();
        } catch (IllegalArgumentException | IOException ex) {
            call.reject("Cannot stage video chunk", "VIDEO_FILE_WRITE");
        }
    }

    @PluginMethod public void releaseVideoFile(PluginCall call) {
        StagedVideo video = staged.remove(call.getString("id", ""));
        if (video != null) video.release();
        call.resolve();
    }

    @PluginMethod public void saveVideo(PluginCall call) {
        StagedVideo video = staged.get(call.getString("id", ""));
        if (!complete(video)) {
            call.reject("Video file unavailable", "VIDEO_FILE_INVALID");
            return;
        }
        String name = call.getString("name", "Mezfit").replaceAll("[\\\\/\\p{Cntrl}]", "_");
        String displayName = name.substring(0, Math.min(120, name.length()));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            io.execute(() -> saveToDownloads(video, displayName, call));
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(video.mime).putExtra(Intent.EXTRA_TITLE, displayName);
        getActivity().runOnUiThread(() -> {
            try { startActivityForResult(call, intent, "documentChosen"); }
            catch (RuntimeException ex) { call.reject("File picker unavailable", "VIDEO_SAVE_FAILED"); }
        });
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private void saveToDownloads(StagedVideo video, String name, PluginCall call) {
        var resolver = getContext().getContentResolver();
        var values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, video.mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri destination = null;
        boolean published = false;
        try {
            destination = resolver.insert(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values);
            if (destination == null) throw new IOException("Downloads unavailable");
            writeVideo(video, destination);
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            synchronized (video) {
                if (video.released || resolver.update(destination, values, null, null) != 1) {
                    throw new IOException("Cannot publish video in Downloads");
                }
                published = true;
            }
        } catch (IOException | RuntimeException ex) {
            call.reject("Cannot save video in Downloads", "VIDEO_SAVE_FAILED");
            return;
        } finally {
            if (!published && destination != null) {
                try { resolver.delete(destination, null, null); }
                catch (RuntimeException ex) { Log.w("MezfitVideo", "Cannot remove pending download"); }
            }
        }
        call.resolve(new JSObject().put("saved", true).put("location", "downloads"));
    }

    @ActivityCallback private void documentChosen(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri destination = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || destination == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        StagedVideo video = staged.get(call.getString("id", ""));
        if (!complete(video) || !"content".equals(destination.getScheme())) {
            call.reject("Video file unavailable", "VIDEO_FILE_INVALID");
            return;
        }
        io.execute(() -> {
            try {
                writeVideo(video, destination);
            } catch (IOException | RuntimeException ex) {
                call.reject("Cannot write video", "VIDEO_SAVE_FAILED");
                return;
            }
            call.resolve(new JSObject().put("saved", true));
        });
    }

    private void writeVideo(StagedVideo video, Uri destination) throws IOException {
        try (InputStream input = new FileInputStream(video.file);
             OutputStream output = getContext().getContentResolver().openOutputStream(destination, "w")) {
            if (output == null) throw new IOException("Destination unavailable");
            copy(input, output);
        }
    }

    @PluginMethod public void putVideo(PluginCall call) {
        StagedVideo video = staged.get(call.getString("id", ""));
        if (!complete(video)) {
            call.reject("Video file unavailable", "VIDEO_FILE_INVALID");
            return;
        }
        final URL url;
        try {
            url = new URL(call.getString("url", ""));
            if (!"https".equals(url.getProtocol()) || !"storage.yandexcloud.net".equals(url.getHost())
                || url.getPort() != -1 || url.getUserInfo() != null || url.getRef() != null
                || !STORAGE_PATH.matcher(url.getPath()).matches() || url.getQuery() == null) {
                throw new IOException("Invalid storage URL");
            }
        } catch (IOException ex) {
            call.reject("Invalid storage URL", "VIDEO_UPLOAD_URL");
            return;
        }
        io.execute(() -> put(video, url, call));
    }

    private static boolean complete(StagedVideo video) {
        return video != null && video.file.length() == video.size;
    }

    private static void put(StagedVideo video, URL url, PluginCall call) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) url.openConnection();
            synchronized (video) {
                if (video.released || video.connection != null) throw new IOException("Transfer unavailable");
                video.connection = connection;
            }
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(20_000);
            connection.setReadTimeout(45_000);
            connection.setRequestMethod("PUT");
            connection.setDoOutput(true);
            // The Yandex signature includes this exact length and both headers.
            connection.setFixedLengthStreamingMode(video.size);
            connection.setRequestProperty("Content-Type", video.mime);
            connection.setRequestProperty("If-None-Match", "*");
            try (InputStream input = new FileInputStream(video.file); OutputStream output = connection.getOutputStream()) {
                copy(input, output);
            }
            int status = connection.getResponseCode();
            call.resolve(new JSObject().put("status", status).put("body", readError(connection)));
        } catch (IOException | RuntimeException ex) {
            call.reject("Video upload failed", "VIDEO_UPLOAD_NETWORK");
        } finally {
            if (connection != null) connection.disconnect();
            synchronized (video) {
                if (video.connection == connection) video.connection = null;
            }
        }
    }

    private static String readError(HttpURLConnection connection) {
        try (InputStream input = connection.getErrorStream()) {
            if (input == null) return "";
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[1024];
            while (output.size() <= 8192) {
                int read = input.read(buffer);
                if (read < 0) return new String(output.toByteArray(), StandardCharsets.UTF_8);
                output.write(buffer, 0, read);
            }
        } catch (IOException ignored) { /* HTTP status remains available to the caller. */ }
        return "";
    }

    private static void copy(InputStream input, OutputStream output) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        for (int count; (count = input.read(buffer)) != -1;) output.write(buffer, 0, count);
    }

    @Override protected void handleOnDestroy() {
        getActivity().runOnUiThread(() -> preparation.cancel());
        staged.values().forEach(StagedVideo::release);
        staged.clear();
        io.shutdownNow();
    }
}
