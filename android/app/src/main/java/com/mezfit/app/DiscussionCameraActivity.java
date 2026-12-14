package com.mezfit.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Range;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup.LayoutParams;
import android.widget.FrameLayout;
import android.widget.Chronometer;
import android.widget.ImageButton;
import android.widget.ImageView;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.CameraState;
import androidx.camera.core.DynamicRange;
import androidx.camera.core.Preview;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.video.FileOutputOptions;
import androidx.camera.video.Quality;
import androidx.camera.video.QualitySelector;
import androidx.camera.video.Recorder;
import androidx.camera.video.Recording;
import androidx.camera.video.VideoCapture;
import androidx.camera.video.VideoRecordEvent;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.transformer.EncoderUtil;
import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.concurrent.ExecutionException;

@UnstableApi
public final class DiscussionCameraActivity extends AppCompatActivity {
    static final String EXTRA_ERROR = "com.mezfit.app.DISCUSSION_CAPTURE_ERROR";
    static final String ERROR_CAPTURE = "VIDEO_CAPTURE_FAILED";
    private static final String ERROR_PERMISSION = "VIDEO_CAPTURE_PERMISSION";
    private static final String CAMERA = Manifest.permission.CAMERA;
    private static final String MICROPHONE = Manifest.permission.RECORD_AUDIO;
    // Leave room for audio and muxing under the chat's 24 MiB limit at three minutes.
    private static final int VIDEO_BITRATE = 900_000;
    private static final long FILE_LIMIT = 23L * 1024 * 1024;
    private static final long DURATION_LIMIT_MS = 179_500L;
    private static final long CACHE_LIFETIME_MS = 24 * 60 * 60 * 1000L;

    private final ActivityResultLauncher<String[]> permissions = registerForActivityResult(
        new ActivityResultContracts.RequestMultiplePermissions(), ignored -> {
            if (canRecord()) bindCamera();
            else fail(ERROR_PERMISSION);
        });
    private PreviewView preview;
    private ImageButton recordButton;
    private Chronometer recordingTime;
    private VideoCapture<Recorder> capture;
    private Recording recording;
    private boolean closing;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        buildScreen();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() { cancel(); }
        });
        if (canRecord()) bindCamera();
        else permissions.launch(new String[] { CAMERA, MICROPHONE });
    }

    private boolean canRecord() {
        return ContextCompat.checkSelfPermission(this, CAMERA) == PackageManager.PERMISSION_GRANTED
            && ContextCompat.checkSelfPermission(this, MICROPHONE) == PackageManager.PERMISSION_GRANTED;
    }

    private void buildScreen() {
        FrameLayout screen = new FrameLayout(this);
        screen.setBackgroundColor(Color.BLACK);
        preview = new PreviewView(this);
        preview.setScaleType(PreviewView.ScaleType.FIT_CENTER);
        screen.addView(preview, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

        FrameLayout controls = new FrameLayout(this);
        recordButton = new ImageButton(this);
        setRecordingIndicator(false);
        recordButton.setEnabled(false);
        recordButton.setOnClickListener(v -> {
            if (recording == null) startRecording();
            else {
                recordButton.setEnabled(false);
                recordingTime.stop();
                recording.stop();
            }
        });
        FrameLayout.LayoutParams recordLayout = new FrameLayout.LayoutParams(dp(64), dp(64), Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        recordLayout.bottomMargin = dp(24);
        controls.addView(recordButton, recordLayout);

        ImageButton close = new ImageButton(this);
        close.setImageResource(android.R.drawable.ic_menu_close_clear_cancel);
        close.setColorFilter(Color.WHITE);
        close.setBackground(circle(0xB3000000, false));
        close.setContentDescription(getString(R.string.discussion_camera_cancel));
        close.setOnClickListener(v -> cancel());
        FrameLayout.LayoutParams closeLayout = new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP | Gravity.START);
        closeLayout.setMargins(dp(16), dp(12), dp(16), 0);
        controls.addView(close, closeLayout);

        recordingTime = new Chronometer(this);
        recordingTime.setTextAppearance(android.R.style.TextAppearance_Material_Small);
        recordingTime.setTextColor(Color.WHITE);
        recordingTime.setGravity(Gravity.CENTER);
        recordingTime.setBackground(circle(0xB3000000, false));
        recordingTime.setVisibility(View.GONE);
        FrameLayout.LayoutParams timerLayout = new FrameLayout.LayoutParams(dp(80), dp(40), Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        timerLayout.topMargin = dp(16);
        controls.addView(recordingTime, timerLayout);
        screen.addView(controls, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        ViewCompat.setOnApplyWindowInsetsListener(controls, (view, insets) -> {
            var safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return insets;
        });
        setContentView(screen);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable circle(int color, boolean outline) {
        var drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.OVAL);
        drawable.setColor(color);
        if (outline) drawable.setStroke(dp(3), Color.WHITE);
        return drawable;
    }

    private void setRecordingIndicator(boolean active) {
        var indicator = new GradientDrawable();
        indicator.setShape(active ? GradientDrawable.RECTANGLE : GradientDrawable.OVAL);
        indicator.setCornerRadius(dp(4));
        indicator.setColor(0xFFFF4545);
        recordButton.setPadding(dp(18), dp(18), dp(18), dp(18));
        recordButton.setScaleType(ImageView.ScaleType.FIT_XY);
        recordButton.setImageDrawable(indicator);
        recordButton.setBackground(circle(Color.BLACK, true));
        recordButton.setContentDescription(getString(active ? R.string.discussion_camera_stop : R.string.discussion_camera_record));
    }

    private void bindCamera() {
        String mime = MediaFormat.MIMETYPE_VIDEO_AVC;
        if (EncoderUtil.getSupportedEncoders(mime).stream().noneMatch(encoder -> EncoderUtil.isHardwareAccelerated(encoder, mime))) {
            fail("VIDEO_HARDWARE_UNAVAILABLE");
            return;
        }
        var provider = ProcessCameraProvider.getInstance(this);
        provider.addListener(() -> {
            if (closing || isDestroyed()) return;
            try {
                var cameraPreview = new Preview.Builder().build();
                cameraPreview.setSurfaceProvider(preview.getSurfaceProvider());
                var recorder = new Recorder.Builder()
                    .setQualitySelector(QualitySelector.fromOrderedList(Arrays.asList(Quality.HD, Quality.SD)))
                    .setTargetVideoEncodingBitRate(VIDEO_BITRATE)
                    .build();
                capture = new VideoCapture.Builder<>(recorder)
                    .setDynamicRange(DynamicRange.SDR)
                    .setTargetFrameRate(new Range<>(30, 30))
                    .build();
                var camera = provider.get().bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, cameraPreview, capture);
                camera.getCameraInfo().getCameraState().observe(this, state -> {
                    var error = state.getError();
                    if (!closing && error != null && error.getType() == CameraState.ErrorType.CRITICAL) fail(ERROR_CAPTURE);
                });
                preview.getPreviewStreamState().observe(this, state -> {
                    if (recording == null && !closing) recordButton.setEnabled(state == PreviewView.StreamState.STREAMING);
                });
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                fail(ERROR_CAPTURE);
            } catch (ExecutionException | RuntimeException ex) {
                fail(ERROR_CAPTURE);
            }
        }, ContextCompat.getMainExecutor(this));
    }

    private void startRecording() {
        if (closing || capture == null || preview.getDisplay() == null) return;
        if (!canRecord()) {
            fail(ERROR_PERMISSION);
            return;
        }
        File file = null;
        try {
            File directory = new File(getCacheDir(), "discussion-capture");
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Camera cache unavailable");
            File[] old = directory.listFiles(item -> item.lastModified() < System.currentTimeMillis() - CACHE_LIFETIME_MS);
            if (old != null) for (File item : old) item.delete();
            file = File.createTempFile("Mezfit-", ".mp4", directory);
            capture.setTargetRotation(preview.getDisplay().getRotation());
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LOCKED);
            var options = new FileOutputOptions.Builder(file)
                .setDurationLimitMillis(DURATION_LIMIT_MS).setFileSizeLimit(FILE_LIMIT).build();
            File output = file;
            recordButton.setEnabled(false);
            recording = capture.getOutput().prepareRecording(this, options).withAudioEnabled()
                .start(ContextCompat.getMainExecutor(this), event -> onRecordingEvent(output, event));
        } catch (IOException | RuntimeException ex) {
            if (file != null) file.delete();
            fail(ERROR_CAPTURE);
        }
    }

    private void onRecordingEvent(File output, VideoRecordEvent event) {
        if (event instanceof VideoRecordEvent.Start && !closing) {
            recordingTime.setBase(SystemClock.elapsedRealtime());
            recordingTime.setVisibility(View.VISIBLE);
            recordingTime.start();
            setRecordingIndicator(true);
            recordButton.setEnabled(true);
        }
        if (!(event instanceof VideoRecordEvent.Finalize)) return;
        recordingTime.stop();
        recording = null;
        if (closing) {
            output.delete();
            return;
        }
        int error = ((VideoRecordEvent.Finalize) event).getError();
        boolean finalized = error == VideoRecordEvent.Finalize.ERROR_NONE
            || error == VideoRecordEvent.Finalize.ERROR_DURATION_LIMIT_REACHED
            || error == VideoRecordEvent.Finalize.ERROR_FILE_SIZE_LIMIT_REACHED;
        if (!finalized || !isCompatibleVideo(output)) {
            output.delete();
            fail(ERROR_CAPTURE);
            return;
        }
        Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", output);
        setResult(RESULT_OK, new Intent().setData(uri));
        closing = true;
        finish();
    }

    private static boolean isCompatibleVideo(File file) {
        if (file.length() <= 0 || file.length() > 24L * 1024 * 1024) return false;
        var tracks = new MediaExtractor();
        try {
            tracks.setDataSource(file.getAbsolutePath());
            boolean video = false;
            boolean audio = false;
            for (int i = 0; i < tracks.getTrackCount(); i++) {
                MediaFormat track = tracks.getTrackFormat(i);
                String type = track.getString(MediaFormat.KEY_MIME);
                if (MediaFormat.MIMETYPE_VIDEO_AVC.equals(type)) {
                    int width = track.getInteger(MediaFormat.KEY_WIDTH);
                    int height = track.getInteger(MediaFormat.KEY_HEIGHT);
                    video = Math.min(width, height) > 0 && Math.max(width, height) <= 1280 && Math.min(width, height) <= 720;
                }
                if (MediaFormat.MIMETYPE_AUDIO_AAC.equals(type)) audio = true;
            }
            return video && audio;
        } catch (IOException | RuntimeException ex) {
            return false;
        } finally {
            tracks.release();
        }
    }

    private void fail(String error) {
        setResult(RESULT_CANCELED, new Intent().putExtra(EXTRA_ERROR, error));
        cancel();
    }

    private void cancel() {
        closing = true;
        recordingTime.stop();
        if (recording != null) {
            recording.close();
            recording = null;
        }
        finish();
    }

    @Override protected void onStop() {
        if (recording != null) cancel();
        super.onStop();
    }
}
