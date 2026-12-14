package com.mezfit.app;

import android.content.Context;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.core.content.FileProvider;
import androidx.media3.common.Effect;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.effect.FrameDropEffect;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.EncoderUtil;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.ProgressHolder;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;
import com.getcapacitor.JSObject;
import com.google.common.collect.ImmutableList;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

@UnstableApi
final class AndroidVideoPreparation {
    static final long MAX_BYTES = 250 * 1024 * 1024L;
    static final long MAX_SOURCE_BYTES = 1024 * 1024 * 1024L;
    private static final long MAX_DURATION_MS = 180_000;
    private static final int TARGET_BITRATE = 2_000_000;
    private static final long CACHE_LIFETIME_MS = 24 * 60 * 60 * 1000L;
    private static final long PREPARATION_TIMEOUT_MS = 180_000;

    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Executor io;
    private final Consumer<JSObject> status;
    private Request current;

    AndroidVideoPreparation(Context context, Executor io, Consumer<JSObject> status) {
        this.context = context;
        this.io = io;
        this.status = status;
    }

    private static final class Request {
        final Uri source;
        final long startMs;
        final Long endMs;
        final BiConsumer<Uri, String> callback;
        File output;
        Transformer transformer;
        Runnable watchdog;
        long sourceBytes = -1;

        Request(Uri source, long startMs, Long endMs, BiConsumer<Uri, String> callback) {
            this.source = source;
            this.startMs = startMs;
            this.endMs = endMs;
            this.callback = callback;
        }
    }

    private record Video(int width, int height, int frameRate, int bitRate, long durationMs, long sizeBytes) {}

    private static final class DurationLimit extends IOException {}

    void start(Uri uri, long startMs, Long endMs, BiConsumer<Uri, String> callback) {
        if (current != null) cancel();
        Request request = new Request(uri, startMs, endMs, callback);
        current = request;
        request.watchdog = () -> abort(request, "VIDEO_EXPORT");
        main.postDelayed(request.watchdog, PREPARATION_TIMEOUT_MS);
        status.accept(new JSObject().put("state", "preparing"));
        io.execute(() -> {
            try {
                Video video = inspect(uri);
                long actualEnd = endMs == null ? video.durationMs() : Math.min(endMs, video.durationMs());
                if (startMs < 0 || actualEnd <= startMs || actualEnd - startMs > MAX_DURATION_MS) throw new DurationLimit();
                main.post(() -> {
                    if (current != request) return;
                    request.sourceBytes = video.sizeBytes();
                    encode(request, video, actualEnd);
                });
            } catch (DurationLimit ex) {
                main.post(() -> finish(request, null, "VIDEO_DURATION", null));
            } catch (IOException | RuntimeException ex) {
                main.post(() -> finish(request, null, "VIDEO_INPUT", null));
            }
        });
    }

    void cancel() {
        if (current != null) abort(current, null);
    }

    private void abort(Request request, String reason) {
        if (current != request) return;
        try {
            if (request.transformer != null) request.transformer.cancel();
        } catch (RuntimeException ex) {
            Log.w("MezfitVideo", "Unable to finish cancellation");
        } finally {
            finish(request, null, reason, null);
        }
    }

    private Video inspect(Uri uri) throws IOException {
        if (!"content".equals(uri.getScheme())) throw new IOException("Invalid media URI");
        int width;
        int height;
        int bitRate;
        long duration;
        MediaMetadataRetriever metadata = new MediaMetadataRetriever();
        try {
            metadata.setDataSource(context, uri);
            duration = Long.parseLong(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            if (duration <= 0) throw new IOException("Invalid video duration");
            width = Integer.parseInt(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            height = Integer.parseInt(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            String rotation = metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION);
            if ("90".equals(rotation) || "270".equals(rotation)) {
                int previousWidth = width;
                width = height;
                height = previousWidth;
            }
            String rate = metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE);
            bitRate = rate == null ? 0 : Integer.parseInt(rate);
        } finally {
            metadata.release();
        }
        if (width <= 0 || height <= 0) throw new IOException("Missing video dimensions");

        String videoMime = null;
        int frameRate = 0;
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(context, uri, Collections.emptyMap());
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat track = extractor.getTrackFormat(i);
                String type = track.getString(MediaFormat.KEY_MIME);
                if (type == null) continue;
                if (type.startsWith("video/") && videoMime == null) {
                    videoMime = type;
                    if (track.containsKey(MediaFormat.KEY_FRAME_RATE)) {
                        try { frameRate = track.getInteger(MediaFormat.KEY_FRAME_RATE); }
                        catch (ClassCastException ex) { frameRate = 0; }
                    }
                }
            }
        } finally {
            extractor.release();
        }
        if (videoMime == null) throw new IOException("Missing video track");
        long size = -1;
        try (var source = context.getContentResolver().openAssetFileDescriptor(uri, "r")) {
            if (source != null) size = source.getLength();
        } catch (IOException ignored) { /* Remote providers may not advertise a length. */ }
        return new Video(width, height, frameRate, bitRate, duration, size);
    }

    private void encode(Request request, Video video, long actualEnd) {
        try {
            var encoders = ImmutableList.copyOf(EncoderUtil.getSupportedEncoders(MimeTypes.VIDEO_H264).stream()
                .filter(encoder -> EncoderUtil.isHardwareAccelerated(encoder, MimeTypes.VIDEO_H264)).iterator());
            if (encoders.isEmpty()) {
                finish(request, null, "VIDEO_HARDWARE_UNAVAILABLE", null);
                return;
            }
            File directory = new File(context.getCacheDir(), "discussion-video");
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Video cache unavailable");
            File[] old = directory.listFiles(file -> file.lastModified() < System.currentTimeMillis() - CACHE_LIFETIME_MS);
            if (old != null) for (File file : old) file.delete();
            request.output = new File(directory, "Mezfit-" + UUID.randomUUID() + ".mp4");

            double scale = Math.min(1, Math.min(1280.0 / Math.max(video.width(), video.height()),
                720.0 / Math.min(video.width(), video.height())));
            int width = Math.max(2, (int) (video.width() * scale / 2) * 2);
            int height = Math.max(2, (int) (video.height() * scale / 2) * 2);
            List<Effect> effects = new ArrayList<>();
            effects.add(Presentation.createForWidthAndHeight(width, height, Presentation.LAYOUT_SCALE_TO_FIT));
            if (video.frameRate() == 0 || video.frameRate() > 30) {
                effects.add(FrameDropEffect.createDefaultFrameDropEffect(30));
            }
            int bitRate = video.bitRate() > 0 ? Math.max(1, Math.min(TARGET_BITRATE, (int) (video.bitRate() * 0.8))) : TARGET_BITRATE;
            var factory = new DefaultEncoderFactory.Builder(context)
                .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setBitrate(bitRate).build())
                .setVideoEncoderSelector(type -> MimeTypes.VIDEO_H264.equals(type)
                    ? encoders : ImmutableList.of()).build();
            request.transformer = new Transformer.Builder(context)
                .setEncoderFactory(factory)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .setAudioMimeType(MimeTypes.AUDIO_AAC)
                .addListener(new Transformer.Listener() {
                    @Override public void onCompleted(Composition composition, ExportResult result) {
                        if (current != request) return;
                        if (!MimeTypes.VIDEO_H264.equals(result.videoMimeType) || result.videoEncoderName == null
                            || request.output.length() <= 0 || request.output.length() > MAX_BYTES) {
                            finish(request, null, "VIDEO_EXPORT", null);
                            return;
                        }
                        try {
                            Uri output = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", request.output);
                            finish(request, output, null, result.videoEncoderName);
                        } catch (IllegalArgumentException ex) {
                            finish(request, null, "VIDEO_EXPORT", null);
                        }
                    }
                    @Override public void onError(Composition composition, ExportResult result, ExportException error) {
                        finish(request, null, "VIDEO_EXPORT", null);
                    }
                }).build();
            var input = new MediaItem.Builder().setUri(request.source);
            if (request.startMs > 0 || actualEnd < video.durationMs()) {
                var clip = new MediaItem.ClippingConfiguration.Builder().setStartPositionMs(request.startMs);
                if (actualEnd < video.durationMs()) clip.setEndPositionMs(actualEnd);
                input.setClippingConfiguration(clip.build());
            }
            var media = new EditedMediaItem.Builder(input.build())
                .setEffects(new Effects(Collections.emptyList(), effects)).build();
            var composition = new Composition.Builder(new EditedMediaItemSequence.Builder(media).build())
                .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL).build();
            request.transformer.start(composition, request.output.getAbsolutePath());
            trackProgress(request);
        } catch (IOException | RuntimeException ex) {
            finish(request, null, "VIDEO_EXPORT", null);
        }
    }

    private void trackProgress(Request request) {
        if (current != request) return;
        ProgressHolder progress = new ProgressHolder();
        if (request.transformer.getProgress(progress) == Transformer.PROGRESS_STATE_AVAILABLE) {
            status.accept(new JSObject().put("state", "preparing").put("progress", progress.progress));
        }
        main.postDelayed(() -> trackProgress(request), 350);
    }

    private void finish(Request request, Uri result, String error, String encoder) {
        if (current != request) return;
        current = null;
        main.removeCallbacks(request.watchdog);
        if (result == null && request.output != null) request.output.delete();
        JSObject state = new JSObject().put("state", error == null ? "idle" : "error");
        if (error != null) state.put("code", error);
        if (encoder != null) {
            long size = request.output.length();
            Log.i("MezfitVideo", "Encoder " + encoder + ", input bytes " + request.sourceBytes + ", output bytes " + size);
        }
        status.accept(state);
        request.callback.accept(result, error);
    }
}
