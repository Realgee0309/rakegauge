package app.rakegauge;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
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
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;

public class CaptureActivity extends Activity {
    private TextureView preview;
    private TextView status;
    private HandlerThread thread;
    private Handler handler;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private ImageReader reader;
    private CaptureRequest.Builder previewRequest;
    private boolean locked = false;
    private String cameraId;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFF2C3033);
        status = new TextView(this);
        status.setTextColor(0xFFECEAE4);
        status.setPadding(24, 24, 24, 16);
        status.setText("Locking exposure, focus, and white balance.");
        preview = new TextureView(this);
        Button capture = new Button(this);
        capture.setText("Capture frame");
        capture.setOnClickListener(v -> takePicture());
        Button cancel = new Button(this);
        cancel.setText("Cancel");
        cancel.setOnClickListener(v -> finish());
        root.addView(status);
        root.addView(preview, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        root.addView(capture);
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
                    runOnUiThread(() -> status.setText("Exposure, focus, and white balance are locked. Keep the phone still."));
                } catch (Exception e) {
                    runOnUiThread(() -> status.setText("Locks were not accepted. Capture is still available."));
                }
            }, 900);
        } catch (Exception e) {
            runOnUiThread(() -> status.setText("Preview started without locks."));
        }
    }

    private void takePicture() {
        if (camera == null || session == null || reader == null) return;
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
        if (session != null) session.close();
        if (camera != null) camera.close();
        if (reader != null) reader.close();
        if (thread != null) thread.quitSafely();
        super.onDestroy();
    }
}
