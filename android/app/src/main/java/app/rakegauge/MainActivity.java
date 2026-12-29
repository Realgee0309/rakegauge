package app.rakegauge;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.file.Files;

public class MainActivity extends Activity implements SensorEventListener {
    private static final int REQ_CAPTURE = 41;
    private static final int REQ_CAMERA = 42;
    private WebView web;
    private SensorManager sensors;
    private final float[] recent = new float[12];
    private int recentCount = 0;
    private volatile float motionRms = 0f;
    private volatile boolean locked = false;
    private String ghostPath = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient());
        web.addJavascriptInterface(new Bridge(), "RakeGaugeNative");
        web.loadUrl("file:///android_asset/www/index.html");

        sensors = (SensorManager) getSystemService(SENSOR_SERVICE);
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        Sensor accel = sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (accel != null) sensors.registerListener(this, accel, SensorManager.SENSOR_DELAY_GAME);
    }

    @Override
    protected void onPause() {
        sensors.unregisterListener(this);
        super.onPause();
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        float mag = (float) Math.sqrt(event.values[0] * event.values[0] + event.values[1] * event.values[1] + event.values[2] * event.values[2]);
        recent[recentCount % recent.length] = mag;
        recentCount++;
        int n = Math.min(recentCount, recent.length);
        float mean = 0f;
        for (int i = 0; i < n; i++) mean += recent[i];
        mean /= n;
        float var = 0f;
        for (int i = 0; i < n; i++) {
            float d = recent[i] - mean;
            var += d * d;
        }
        motionRms = (float) Math.sqrt(var / n);
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_CAPTURE) return;
        String encoded = "";
        if (resultCode == RESULT_OK && data != null) {
            String path = data.getStringExtra("path");
            locked = data.getBooleanExtra("locked", false);
            if (path != null) {
                try {
                    byte[] bytes = Files.readAllBytes(new File(path).toPath());
                    encoded = Base64.encodeToString(bytes, Base64.NO_WRAP);
                } catch (Exception ignored) {
                    encoded = "";
                }
            }
        }
        final String payload = encoded;
        web.post(() -> web.evaluateJavascript(
            "window.__rakegaugeFrame && window.__rakegaugeFrame('" + payload + "')",
            null
        ));
    }

    public class Bridge {
        @JavascriptInterface
        public void requestCapture() {
            runOnUiThread(() -> {
                Intent intent = new Intent(MainActivity.this, CaptureActivity.class);
                if (ghostPath != null) intent.putExtra("ghost", ghostPath);
                startActivityForResult(intent, REQ_CAPTURE);
            });
        }

        @JavascriptInterface
        public void setGhost(String base64) {
            try {
                File out = new File(getCacheDir(), "rakegauge-ghost.jpg");
                try (FileOutputStream stream = new FileOutputStream(out)) {
                    stream.write(Base64.decode(base64, Base64.DEFAULT));
                }
                ghostPath = out.getAbsolutePath();
            } catch (Exception ignored) {
                ghostPath = null;
            }
        }

        @JavascriptInterface
        public void clearGhost() {
            ghostPath = null;
        }

        @JavascriptInterface
        public float motion() {
            return motionRms;
        }

        @JavascriptInterface
        public boolean cameraLocked() {
            return locked;
        }

        @JavascriptInterface
        public void share(String filename, String base64, String mime) {
            try {
                File dir = new File(getCacheDir(), "reports");
                if (!dir.exists() && !dir.mkdirs()) return;
                File out = new File(dir, filename.replaceAll("[^A-Za-z0-9._-]", "_"));
                try (FileOutputStream stream = new FileOutputStream(out)) {
                    stream.write(Base64.decode(base64, Base64.DEFAULT));
                }
                Uri uri = FileProvider.getUriForFile(MainActivity.this, "app.rakegauge.files", out);
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(mime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(send, "Share report"));
            } catch (Exception ignored) {
            }
        }
    }
}
