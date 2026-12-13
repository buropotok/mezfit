package com.mezfit.app;

import android.Manifest;
import android.content.ContentValues;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import androidx.annotation.RequiresApi;
import androidx.core.content.FileProvider;
import androidx.media3.common.util.UnstableApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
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
@CapacitorPlugin(name = "MezfitMedia", permissions = {
    @Permission(alias = "legacyGallery", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE })
})
public final class MezfitMediaPlugin extends Plugin {
    private static final int CHUNK_BYTES = 192 * 1024;
    private static final int MAX_PHOTO_BYTES = 20 * 1024 * 1024;
    private static final String GALLERY_ALBUM = "Mezfit";
    private static final long TEMP_LIFETIME_MS = 24 * 60 * 60 * 1000L;
    private static final Pattern STORAGE_PATH = Pattern.compile(
        "/mezfit-comm-poc-20261106/mvp-media/(?:[a-f0-9]{64}/(?:full/)?)?[a-f0-9]{64}"
    );
    private final ConcurrentHashMap<String, StagedFile> staged = new ConcurrentHashMap<>();
    private final ExecutorService io = Executors.newFixedThreadPool(2);
    private AndroidVideoPreparation preparation;

    private static final class StagedFile {
        final File file;
        final int size;
        final String mime;
        HttpURLConnection connection;
        boolean released;

        StagedFile(File file, int size, String mime) {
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

    @PluginMethod public void prepareVideo(PluginCall call) {
        String id = call.getString("id", "");
        int startMs = call.getInt("startMs", 0);
        Integer endMs = call.getInt("endMs");
        getActivity().runOnUiThread(() -> {
            StagedFile media = staged.get(id);
            if (!complete(media) || !isVideoMime(media.mime)) {
                call.reject("Video file unavailable", "VIDEO_INPUT");
                return;
            }
            Uri source = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", media.file);
            preparation.start(source, startMs, endMs == null ? null : endMs.longValue(), (output, error) -> {
                if (output == null) call.reject("Cannot prepare video", error == null ? "VIDEO_CANCELLED" : error);
                else call.resolve(new JSObject().put("uri", output.toString()));
            });
        });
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
        createStagedFile(call, false, AndroidVideoPreparation.MAX_BYTES);
    }

    @PluginMethod public void createVideoSource(PluginCall call) {
        createStagedFile(call, false, AndroidVideoPreparation.MAX_SOURCE_BYTES);
    }

    @PluginMethod public void createPhotoFile(PluginCall call) {
        createStagedFile(call, true, MAX_PHOTO_BYTES);
    }

    private void createStagedFile(PluginCall call, boolean photo, long limit) {
        int size = call.getInt("size", 0);
        String mime = call.getString("mime", "");
        boolean supported = photo ? isPhotoMime(mime) : isVideoMime(mime);
        if (size <= 0 || size > limit || !supported) {
            call.reject("Invalid media file", "VIDEO_FILE_INVALID");
            return;
        }
        try {
            File directory = new File(getContext().getCacheDir(), "discussion-transfer");
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Cache unavailable");
            File[] old = directory.listFiles(file -> file.lastModified() < System.currentTimeMillis() - TEMP_LIFETIME_MS);
            if (old != null) for (File file : old) file.delete();
            String id = UUID.randomUUID().toString();
            File file = File.createTempFile("attachment-", ".part", directory);
            staged.put(id, new StagedFile(file, size, mime));
            call.resolve(new JSObject().put("id", id));
        } catch (IOException ex) {
            call.reject("Cannot stage media file", "VIDEO_FILE_WRITE");
        }
    }

    private static boolean isVideoMime(String mime) {
        return "video/mp4".equals(mime) || "video/webm".equals(mime) || "video/quicktime".equals(mime);
    }

    private static boolean isPhotoMime(String mime) {
        return switch (mime) {
            case "image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif", "image/avif" -> true;
            default -> false;
        };
    }

    @PluginMethod public void appendVideoFile(PluginCall call) {
        StagedFile media = staged.get(call.getString("id", ""));
        String data = call.getString("data", "");
        int offset = call.getInt("offset", -1);
        if (media == null || offset < 0 || data.isEmpty() || data.length() > CHUNK_BYTES * 4 / 3) {
            call.reject("Invalid media chunk", "VIDEO_FILE_INVALID");
            return;
        }
        try {
            byte[] chunk = Base64.decode(data, Base64.NO_WRAP);
            synchronized (media) {
                if (media.released || offset != media.file.length() || chunk.length == 0 || chunk.length > CHUNK_BYTES
                    || (long) offset + chunk.length > media.size) throw new IOException("Invalid media offset");
                try (FileOutputStream stream = new FileOutputStream(media.file, true)) {
                    stream.write(chunk);
                }
            }
            call.resolve();
        } catch (IllegalArgumentException | IOException ex) {
            call.reject("Cannot stage media chunk", "VIDEO_FILE_WRITE");
        }
    }

    @PluginMethod public void releaseVideoFile(PluginCall call) {
        StagedFile media = staged.remove(call.getString("id", ""));
        if (media != null) media.release();
        call.resolve();
    }

    @PluginMethod public void saveVideo(PluginCall call) {
        StagedFile media = staged.get(call.getString("id", ""));
        if (!complete(media) || media.size > AndroidVideoPreparation.MAX_BYTES) {
            call.reject("Media file unavailable", "VIDEO_FILE_INVALID");
            return;
        }
        String name = call.getString("name", GALLERY_ALBUM).replaceAll("[\\\\/\\p{Cntrl}]", "_").trim();
        if (name.isEmpty() || name.startsWith(".")) name = GALLERY_ALBUM + name;
        String displayName = name.substring(0, Math.min(120, name.length()));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            io.execute(() -> saveToGallery(media, displayName, call));
        } else if (getPermissionState("legacyGallery") == PermissionState.GRANTED) {
            io.execute(() -> saveToLegacyGallery(media, displayName, call));
        } else {
            requestPermissionForAlias("legacyGallery", call, "galleryPermissionResult");
        }
    }

    @PermissionCallback private void galleryPermissionResult(PluginCall call) {
        if (call == null) return;
        if (getPermissionState("legacyGallery") == PermissionState.GRANTED) saveVideo(call);
        else call.reject("Gallery write permission denied", "GALLERY_PERMISSION_DENIED");
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private void saveToGallery(StagedFile media, String name, PluginCall call) {
        var resolver = getContext().getContentResolver();
        var values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, media.mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DCIM + "/" + GALLERY_ALBUM + "/");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri destination = null;
        boolean published = false;
        try {
            Uri collection = isVideoMime(media.mime) ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            destination = resolver.insert(collection, values);
            if (destination == null) throw new IOException("Gallery unavailable");
            writeStagedFile(media, resolver.openOutputStream(destination, "w"));
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            synchronized (media) {
                if (media.released || resolver.update(destination, values, null, null) != 1) {
                    throw new IOException("Cannot publish media in gallery");
                }
                published = true;
            }
        } catch (IOException | RuntimeException ex) {
            call.reject("Cannot save media in gallery", "VIDEO_SAVE_FAILED");
            return;
        } finally {
            if (!published && destination != null) {
                try { resolver.delete(destination, null, null); }
                catch (RuntimeException ex) { Log.w("MezfitVideo", "Cannot remove pending gallery file"); }
            }
        }
        resolveGallerySave(call);
    }

    @SuppressWarnings("deprecation")
    private void saveToLegacyGallery(StagedFile media, String name, PluginCall call) {
        File pending = null;
        File published = null;
        try {
            File album = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM), GALLERY_ALBUM);
            if (!album.isDirectory() && !album.mkdirs() && !album.isDirectory()) throw new IOException("Gallery unavailable");
            pending = File.createTempFile(".mezfit-", ".part", album);
            writeStagedFile(media, new FileOutputStream(pending));
            File destination = new File(album, UUID.randomUUID() + "-" + name);
            synchronized (media) {
                if (media.released || !pending.renameTo(destination)) throw new IOException("Cannot publish media in gallery");
                published = destination;
            }
            MediaScannerConnection.scanFile(getContext(), new String[] { destination.getAbsolutePath() }, new String[] { media.mime },
                (path, uri) -> {
                    if (uri != null) resolveGallerySave(call);
                    else {
                        destination.delete();
                        call.reject("Cannot index media in gallery", "VIDEO_SAVE_FAILED");
                    }
                });
        } catch (IOException | RuntimeException ex) {
            if (published != null) published.delete();
            call.reject("Cannot save media in gallery", "VIDEO_SAVE_FAILED");
        } finally {
            if (pending != null) pending.delete();
        }
    }

    private static void resolveGallerySave(PluginCall call) {
        call.resolve(new JSObject().put("saved", true).put("location", "gallery"));
    }

    private static void writeStagedFile(StagedFile media, OutputStream destination) throws IOException {
        try (OutputStream output = destination; InputStream input = new FileInputStream(media.file)) {
            if (output == null) throw new IOException("Destination unavailable");
            copy(input, output);
        }
    }

    @PluginMethod public void putVideo(PluginCall call) {
        StagedFile video = staged.get(call.getString("id", ""));
        if (!complete(video) || !isVideoMime(video.mime) || video.size > AndroidVideoPreparation.MAX_BYTES) {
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

    private static boolean complete(StagedFile media) {
        return media != null && media.file.length() == media.size;
    }

    private static void put(StagedFile video, URL url, PluginCall call) {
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
        staged.values().forEach(StagedFile::release);
        staged.clear();
        io.shutdownNow();
    }
}
