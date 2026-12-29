package app.rakegauge;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.media.Image;
import android.media.ImageReader;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.view.Surface;
import android.view.TextureView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;

public class CaptureActivity extends Activity {
    private TextureView preview;
    private TextView status;
    private TextView quality;
    private HandlerThread thread;
    private Handler handler;
    private final Handler ui = new Handler();
    private CameraDevice camera;
    private CameraCaptureSession session;
    private ImageReader reader;
    private CaptureRequest.Builder previewRequest;
    private boolean locked = false;
    private boolean allowWeak = false;
    private boolean frameReady = false;
    private String cameraId;
    private Bitmap ghost;
    private final Runnable meter = new Runnable() {
        @Override public void run() {
            scorePreview();
            ui.postDelayed(this, 400);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFF2C3033);
        status = new TextView(this);
        status.setTextColor(0xFFECEAE4);
        status.setPadding(24, 24, 24, 8);
        status.setText("Locking exposure, focus, and white balance.");
        quality = new TextView(this);
        quality.setTextColor(0xFFC5C1B7);
        quality.setPadding(24, 0, 24, 12);
        quality.setText("Reading the preview.");
        FrameLayout stage = new FrameLayout(this);
        preview = new TextureView(this);
        ImageView overlay = new ImageView(this);
        overlay.setAlpha(0.35f);
        overlay.setScaleType(ImageView.ScaleType.FIT_CENTER);
        String ghostPath = getIntent().getStringExtra("ghost");
        if (ghostPath != null) {
            ghost = BitmapFactory.decodeFile(ghostPath);
            if (ghost != null) overlay.setImageBitmap(ghost);
        }
        stage.addView(preview, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        stage.addView(overlay, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        Button capture = new Button(this);
        capture.setText("Capture frame");
        capture.setOnClickListener(v -> takePicture());
        Button allow = new Button(this);
        allow.setText("Allow a weak frame");
        allow.setOnClickListener(v -> {
            allowWeak = true;
            quality.setText("Weak frames are allowed for this shot.");
        });
        Button cancel = new Button(this);
        cancel.setText("Cancel");
        cancel.setOnClickListener(v -> finish());
        root.addView(status);
        root.addView(quality);
        root.addView(stage, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        root.addView(capture);
        root.addView(allow);
        root.addView(cancel);
        setContentView(root);

        thread = new HandlerThread("camera");
        thread.start();
        handler = new Handler(thread.getLooper());
        preview.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override public void onSurfaceTextureAvailable(SurfaceTexture surface, int width, int height) { openCamera(); }
            @Override public void onSurfaceTextureSizeChanged(SurfaceTexture surface, int width, int height) {}
            @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) { return true; }
            @Override public void onSurfaceTextureUpdated(SurfaceTexture surface) {}
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        ui.post(meter);
    }

    @Override
    protected void onPause() {
        ui.removeCallbacks(meter);
        super.onPause();
    }

    private void openCamera() {
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            status.setText("Camera permission is required.");
            return;
        }
        try {
            CameraManager manager = (CameraManager) getSystemService(CAMERA_SERVICE);
            for (String id : manager.getCameraIdList()) {
                CameraCharacteristics chars = manager.getCameraCharacteristics(id);
                Integer facing = chars.get(CameraCharacteristics.LENS_FACING);
                if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) {
                    cameraId = id;
                    break;
                }
            }
            if (cameraId == null) cameraId = manager.getCameraIdList()[0];
            manager.openCamera(cameraId, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice device) {
                    camera = device;
                    startSession();
                }
                @Override public void onDisconnected(CameraDevice device) { device.close(); }
                @Override public void onError(CameraDevice device, int error) {
                    device.close();
                    runOnUiThread(() -> status.setText("The camera could not be opened."));
                }
            }, handler);
        } catch (Exception e) {
            status.setText("The camera could not be opened.");
        }
    }

    private void startSession() {
        try {
            SurfaceTexture texture = preview.getSurfaceTexture();
            if (texture == null || camera == null) return;
            texture.setDefaultBufferSize(1280, 960);
            Surface previewSurface = new Surface(texture);
            reader = ImageReader.newInstance(1280, 960, android.graphics.ImageFormat.JPEG, 2);
            reader.setOnImageAvailableListener(r -> {
                Image image = r.acquireNextImage();
                if (image == null) return;
                ByteBuffer buffer = image.getPlanes()[0].getBuffer();
                byte[] bytes = new byte[buffer.remaining()];
                buffer.get(bytes);
                image.close();
                try {
                    File out = new File(getCacheDir(), "rakegauge-frame.jpg");
                    try (FileOutputStream stream = new FileOutputStream(out)) {
                        stream.write(bytes);
                    }
                    Intent data = new Intent();
                    data.putExtra("path", out.getAbsolutePath());
                    data.putExtra("locked", locked);
                    setResult(RESULT_OK, data);
                    finish();
                } catch (Exception e) {
                    runOnUiThread(() -> status.setText("The frame could not be saved."));
                }
            }, handler);

            previewRequest = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            previewRequest.addTarget(previewSurface);
            camera.createCaptureSession(Arrays.asList(previewSurface, reader.getSurface()), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession captureSession) {
                    session = captureSession;
                    lockControls();
                }
                @Override public void onConfigureFailed(CameraCaptureSession captureSession) {
                    runOnUiThread(() -> status.setText("The camera session failed."));
                }
            }, handler);
        } catch (Exception e) {
            status.setText("The preview could not start.");
        }
    }

    private void lockControls() {
        try {
            previewRequest.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO);
            previewRequest.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            previewRequest.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
            previewRequest.set(CaptureRequest.CONTROL_AWB_MODE, CaptureRequest.CONTROL_AWB_MODE_AUTO);
            session.setRepeatingRequest(previewRequest.build(), null, handler);
            handler.postDelayed(() -> {
                try {
                    previewRequest.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_OFF);
                    previewRequest.set(CaptureRequest.CONTROL_AE_LOCK, true);
                    previewRequest.set(CaptureRequest.CONTROL_AWB_LOCK, true);
                    session.setRepeatingRequest(previewRequest.build(), null, handler);
                    locked = true;
                    runOnUiThread(() -> status.setText("Exposure, focus, and white balance are locked. Keep the phone still. The faint overlay is the first frame."));
                } catch (Exception e) {
                    runOnUiThread(() -> status.setText("Locks were not accepted. Capture is still available."));
                }
            }, 900);
        } catch (Exception e) {
            runOnUiThread(() -> status.setText("Preview started without locks."));
        }
    }

    private void scorePreview() {
        if (preview == null || !preview.isAvailable()) return;
        Bitmap shot = preview.getBitmap(160, 120);
        if (shot == null) return;
        int w = shot.getWidth();
        int h = shot.getHeight();
        float[] gray = new float[w * h];
        int[] pixels = new int[w * h];
        shot.getPixels(pixels, 0, w, 0, 0, w, h);
        shot.recycle();
        int clipped = 0;
        for (int i = 0; i < pixels.length; i++) {
            int c = pixels[i];
            float r = ((c >> 16) & 255) / 255f;
            float g = ((c >> 8) & 255) / 255f;
            float b = (c & 255) / 255f;
            gray[i] = 0.2126f * r + 0.7152f * g + 0.0722f * b;
            if (gray[i] > 0.98f) clipped++;
        }
        float[] sorted = gray.clone();
        Arrays.sort(sorted);
        float brightness = sorted[Math.min(sorted.length - 1, (int) (sorted.length * 0.98f))];
        float sharp = laplacian(gray, w, h);
        float clip = clipped / (float) gray.length;
        Float drift = ghost == null ? null : drift(gray, w, h, ghost);
        StringBuilder notes = new StringBuilder();
        if (brightness < 0.10f) notes.append("Dark. ");
        if (sharp < 0.00002f && brightness > 0.10f) notes.append("Soft. ");
        if (clip > 0.04f) notes.append("Clipped. ");
        if (drift != null && drift > 0.06f) notes.append("Moved. ");
        frameReady = notes.length() == 0;
        String driftText = drift == null ? "first" : String.format("%.3f", drift);
        quality.setText(String.format("Light %.2f   Sharp %.1e   Clip %.1f%%   Drift %s%s",
            brightness, sharp, clip * 100f, driftText, frameReady ? "   ready" : "   " + notes.toString().trim()));
        quality.setTextColor(frameReady ? 0xFFB7D0B4 : 0xFFE0B15A);
    }

    private static float laplacian(float[] gray, int w, int h) {
        double sum = 0;
        double sum2 = 0;
        int n = 0;
        for (int y = 1; y < h - 1; y++) {
            for (int x = 1; x < w - 1; x++) {
                int i = y * w + x;
                float v = gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w] - 4f * gray[i];
                sum += v;
                sum2 += v * v;
                n++;
            }
        }
        if (n == 0) return 0;
        double mean = sum / n;
        return (float) (sum2 / n - mean * mean);
    }

    private static float drift(float[] gray, int w, int h, Bitmap ghost) {
        Bitmap scaled = Bitmap.createScaledBitmap(ghost, w, h, true);
        int[] pixels = new int[w * h];
        scaled.getPixels(pixels, 0, w, 0, 0, w, h);
        if (scaled != ghost) scaled.recycle();
        double sum = 0;
        for (int i = 0; i < gray.length; i++) {
            int c = pixels[i];
            float r = ((c >> 16) & 255) / 255f;
            float g = ((c >> 8) & 255) / 255f;
            float b = (c & 255) / 255f;
            sum += Math.abs(gray[i] - (0.2126f * r + 0.7152f * g + 0.0722f * b));
        }
        return (float) (sum / gray.length);
    }

    private void takePicture() {
        if (camera == null || session == null || reader == null) return;
        if (!frameReady && !allowWeak) {
            status.setText("This preview is not ready. Fix the light, focus, or framing, or allow a weak frame.");
            return;
        }
        allowWeak = false;
        try {
            CaptureRequest.Builder still = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
            still.addTarget(reader.getSurface());
            still.set(CaptureRequest.CONTROL_AE_LOCK, locked);
            still.set(CaptureRequest.CONTROL_AWB_LOCK, locked);
            still.set(CaptureRequest.CONTROL_AF_MODE, locked ? CaptureRequest.CONTROL_AF_MODE_OFF : CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            still.set(CaptureRequest.JPEG_ORIENTATION, 90);
            session.capture(still.build(), null, handler);
        } catch (Exception e) {
            status.setText("Capture failed.");
        }
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacks(meter);
        if (session != null) session.close();
        if (camera != null) camera.close();
        if (reader != null) reader.close();
        if (thread != null) thread.quitSafely();
        if (ghost != null) ghost.recycle();
        super.onDestroy();
    }
}
