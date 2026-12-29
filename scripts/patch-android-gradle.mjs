import fs from 'node:fs';
import path from 'node:path';
import { installFeiReadAndroidIcons } from './generate-android-icons.mjs';

const versionCode = process.env.VERSION_CODE;
const versionName = process.env.VERSION_NAME;

if (!versionCode || !versionName) {
  throw new Error('Missing VERSION_CODE or VERSION_NAME environment variables.');
}

const gradlePath = path.resolve(process.env.GRADLE_FILE || 'android/app/build.gradle');
let content = fs.readFileSync(gradlePath, 'utf8');

if (!/versionCode\s+\d+/.test(content) || !/versionName\s+"[^"]*"/.test(content)) {
  throw new Error(`Could not find versionCode/versionName in ${gradlePath}`);
}

content = content.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
content = content.replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);

if (!content.includes('signingConfig signingConfigs.release')) {
  const buildTypesReleasePattern = /(buildTypes\s*\{[\s\S]*?\brelease\s*\{)/;
  if (!buildTypesReleasePattern.test(content)) {
    throw new Error(`Could not find buildTypes { release { ... } } in ${gradlePath}`);
  }
  content = content.replace(
    buildTypesReleasePattern,
    '$1\n            signingConfig signingConfigs.release'
  );
}

const signingBlock = [
  'signingConfigs {',
  '        release {',
  '            storeFile file(System.getenv("FEI_STORE_FILE") ?: project.findProperty("FEI_STORE_FILE"))',
  '            storePassword System.getenv("FEI_STORE_PASSWORD") ?: project.findProperty("FEI_STORE_PASSWORD")',
  '            keyAlias System.getenv("FEI_KEY_ALIAS") ?: project.findProperty("FEI_KEY_ALIAS")',
  '            keyPassword System.getenv("FEI_KEY_PASSWORD") ?: project.findProperty("FEI_KEY_PASSWORD")',
  '        }',
  '    }',
  '    buildTypes {',
].join('\n');

if (!/signingConfigs\s*\{/.test(content)) {
  if (!/buildTypes\s*\{/.test(content)) {
    throw new Error(`Could not find buildTypes block in ${gradlePath}`);
  }
  content = content.replace(/buildTypes\s*\{/, signingBlock);
}

// Add OkHttp dependency for full WebDAV method support (MKCOL / PROPFIND / PUT / GET) on Android
if (!content.includes('com.squareup.okhttp3:okhttp')) {
  content = content.replace(
    /dependencies\s*\{/,
    'dependencies {\n    implementation "com.squareup.okhttp3:okhttp:4.12.0"'
  );
}

// Add AndroidX DocumentFile for SAF real local folder read/write on Android 10-15
if (!content.includes('androidx.documentfile:documentfile')) {
  content = content.replace(
    /dependencies\s*\{/,
    'dependencies {\n    implementation "androidx.documentfile:documentfile:1.0.1"'
  );
}

fs.writeFileSync(gradlePath, content, 'utf8');
console.log(`Patched ${gradlePath}: versionName=${versionName}, versionCode=${versionCode}`);

// Prepend Google's Maven Central mirror before mavenCentral() to avoid repo.maven.apache.org 429 rate-limits in CI
const MAVEN_MIRROR_GROOVY = 'maven { url "https://maven-central.storage-download.googleapis.com/maven2/" }';
function injectMavenMirror(targetFile) {
  if (!fs.existsSync(targetFile)) return;
  let txt = fs.readFileSync(targetFile, 'utf8');
  if (txt.includes('maven-central.storage-download.googleapis.com/maven2')) return;
  if (/mavenCentral\(\)/.test(txt)) {
    txt = txt.replace(/^([ \t]*)mavenCentral\(\)/gm, `$1${MAVEN_MIRROR_GROOVY}\n$1mavenCentral()`);
    fs.writeFileSync(targetFile, txt, 'utf8');
    console.log(`Added Google Maven Central mirror in ${targetFile}`);
  }
}

const appDir = path.dirname(gradlePath);
const androidRootDir = path.dirname(appDir);
injectMavenMirror(path.join(androidRootDir, 'build.gradle'));
injectMavenMirror(path.join(androidRootDir, 'settings.gradle'));
injectMavenMirror(gradlePath);
injectMavenMirror(path.resolve('node_modules/@capacitor/android/capacitor/build.gradle'));

// Ensure required network & local folder storage permissions in AndroidManifest.xml
const manifestPath = path.join(appDir, 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  const perms = [
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
    '<uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />',
    '<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />',
    '<uses-permission android:name="android.permission.WAKE_LOCK" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />',
    '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    '<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />',
    '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
    '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />',
    '<uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />',
    '<uses-permission android:name="android.permission.RECORD_AUDIO" />',
    '<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />',
  ];
  for (const tag of perms) {
    const nameMatch = tag.match(/android:name="([^"]+)"/);
    if (nameMatch && !manifest.includes(nameMatch[1])) {
      manifest = manifest.replace(/<application\b/, `${tag}\n    <application`);
    }
  }
  if (!manifest.includes('android:requestLegacyExternalStorage')) {
    manifest = manifest.replace(
      /<application\b/,
      '<application\n        android:requestLegacyExternalStorage="true"'
    );
  }
  if (!manifest.includes('android:usesCleartextTraffic')) {
    manifest = manifest.replace(
      /<application\b/,
      '<application\n        android:usesCleartextTraffic="true"'
    );
  }
  if (!manifest.includes('android:largeHeap')) {
    manifest = manifest.replace(
      /<application\b/,
      '<application\n        android:largeHeap="true"'
    );
  }
  if (/android:allowBackup="true"/.test(manifest)) {
    manifest = manifest.replace(/android:allowBackup="true"/, 'android:allowBackup="false"');
  } else if (!manifest.includes('android:allowBackup=')) {
    manifest = manifest.replace(
      /<application\b/,
      '<application\n        android:allowBackup="false"'
    );
  }
  if (!manifest.includes('LanWebDavKeepAliveService')) {
    const serviceTag =
      '        <service\n' +
      '            android:name=".LanWebDavKeepAliveService"\n' +
      '            android:exported="false"\n' +
      '            android:foregroundServiceType="dataSync"\n' +
      '            android:stopWithTask="true" />\n    </application>';
    manifest = manifest.replace(/<\/application>/, serviceTag);
  }
  if (!manifest.includes('android.intent.action.SEND')) {
    const importIntentFilters = [
      '            <intent-filter>',
      '                <action android:name="android.intent.action.VIEW" />',
      '                <category android:name="android.intent.category.DEFAULT" />',
      '                <category android:name="android.intent.category.BROWSABLE" />',
      '                <data android:scheme="content" />',
      '                <data android:scheme="file" />',
      '                <data android:mimeType="text/plain" />',
      '                <data android:mimeType="text/markdown" />',
      '                <data android:mimeType="text/x-markdown" />',
      '                <data android:mimeType="text/html" />',
      '                <data android:mimeType="application/xhtml+xml" />',
      '                <data android:mimeType="application/epub+zip" />',
      '                <data android:mimeType="application/x-mobipocket-ebook" />',
      '                <data android:mimeType="application/vnd.amazon.ebook" />',
      '                <data android:mimeType="application/vnd.amazon.mobi8-ebook" />',
      '                <data android:mimeType="application/x-fictionbook+xml" />',
      '                <data android:mimeType="application/x-fictionbook" />',
      '                <data android:mimeType="application/octet-stream" />',
      '            </intent-filter>',
      '            <intent-filter>',
      '                <action android:name="android.intent.action.SEND" />',
      '                <category android:name="android.intent.category.DEFAULT" />',
      '                <data android:mimeType="text/plain" />',
      '                <data android:mimeType="text/markdown" />',
      '                <data android:mimeType="text/x-markdown" />',
      '                <data android:mimeType="text/html" />',
      '                <data android:mimeType="application/xhtml+xml" />',
      '                <data android:mimeType="application/epub+zip" />',
      '                <data android:mimeType="application/x-mobipocket-ebook" />',
      '                <data android:mimeType="application/vnd.amazon.ebook" />',
      '                <data android:mimeType="application/vnd.amazon.mobi8-ebook" />',
      '                <data android:mimeType="application/x-fictionbook+xml" />',
      '                <data android:mimeType="application/x-fictionbook" />',
      '                <data android:mimeType="application/octet-stream" />',
      '            </intent-filter>',
      '            <intent-filter>',
      '                <action android:name="android.intent.action.SEND_MULTIPLE" />',
      '                <category android:name="android.intent.category.DEFAULT" />',
      '                <data android:mimeType="text/plain" />',
      '                <data android:mimeType="text/markdown" />',
      '                <data android:mimeType="application/epub+zip" />',
      '                <data android:mimeType="application/octet-stream" />',
      '            </intent-filter>',
      '        </activity>',
    ].join('\n');
    manifest = manifest.replace(/<\/activity>/, importIntentFilters);
  }
  fs.writeFileSync(manifestPath, manifest, 'utf8');
}

installFeiReadAndroidIcons(appDir);

// Inject native OkHttp WebDavPlugin, pure-Java LanServerPlugin & camera-cutout-safe MainActivity
const javaPkgDir = path.join(appDir, 'src', 'main', 'java', 'com', 'feiread', 'app');

if (fs.existsSync(javaPkgDir)) {
  const webDavPluginJava = `package com.feiread.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

@CapacitorPlugin(name = "WebDavNative")
public class WebDavPlugin extends Plugin {

    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build();

    private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool();

    @PluginMethod
    public void request(PluginCall call) {
        String url = call.getString("url");
        String method = call.getString("method", "GET");
        JSObject headers = call.getObject("headers", new JSObject());
        String body = call.getString("body");
        String contentType = call.getString("contentType", "text/plain; charset=utf-8");

        if (url == null || url.isEmpty()) {
            call.reject("Missing url");
            return;
        }

        final String upperMethod = method.toUpperCase();

        EXECUTOR.execute(() -> {
            try {
                Request.Builder builder = new Request.Builder().url(url);

                boolean isPropfindEmpty = "PROPFIND".equals(upperMethod) && (body == null || body.isEmpty());
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.getString(key);
                    if (value != null) {
                        if (isPropfindEmpty && "content-type".equalsIgnoreCase(key)) {
                            continue;
                        }
                        builder.header(key, value);
                    }
                }

                RequestBody requestBody = null;
                if ("PUT".equals(upperMethod) || "POST".equals(upperMethod)) {
                    byte[] bytes = (body != null ? body : "").getBytes(StandardCharsets.UTF_8);
                    requestBody = RequestBody.create(bytes, MediaType.parse(contentType));
                } else if ("PROPFIND".equals(upperMethod)) {
                    if (!isPropfindEmpty) {
                        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                        requestBody = RequestBody.create(bytes, MediaType.parse(contentType));
                    } else {
                        requestBody = RequestBody.create(new byte[0], null);
                    }
                }

                builder.method(upperMethod, requestBody);

                try (Response response = CLIENT.newCall(builder.build()).execute()) {
                    int status = response.code();
                    String responseBody;
                    if (status == 304 || "HEAD".equals(upperMethod) || response.body() == null) {
                        responseBody = "";
                    } else {
                        byte[] rawBytes = response.body().bytes();
                        responseBody = decodeSmartText(rawBytes);
                    }
                    String etag = response.header("ETag");
                    String lastModified = response.header("Last-Modified");

                    JSObject result = new JSObject();
                    result.put("status", status);
                    result.put("statusText", response.message() != null ? response.message() : "");
                    result.put("finalUrl", response.request().url().toString());
                    result.put("body", responseBody);
                    if (etag != null) result.put("etag", etag);
                    if (lastModified != null) result.put("lastModified", lastModified);
                    call.resolve(result);
                }
            } catch (IOException e) {
                JSObject result = new JSObject();
                result.put("status", 0);
                result.put("error", e.getMessage() != null ? e.getMessage() : "网络请求失败");
                call.resolve(result);
            } catch (Exception e) {
                JSObject result = new JSObject();
                result.put("status", 0);
                result.put("error", e.getMessage() != null ? e.getMessage() : "WebDAV 请求异常");
                call.resolve(result);
            }
        });
    }

    private static String decodeSmartText(byte[] rawBytes) {
        if (rawBytes == null || rawBytes.length == 0) {
            return "";
        }
        if (rawBytes.length >= 3
                && (rawBytes[0] & 0xFF) == 0xEF
                && (rawBytes[1] & 0xFF) == 0xBB
                && (rawBytes[2] & 0xFF) == 0xBF) {
            return new String(rawBytes, 3, rawBytes.length - 3, StandardCharsets.UTF_8);
        }
        if (rawBytes.length >= 2
                && (rawBytes[0] & 0xFF) == 0xFF
                && (rawBytes[1] & 0xFF) == 0xFE) {
            return new String(rawBytes, 2, rawBytes.length - 2, StandardCharsets.UTF_16LE);
        }
        if (rawBytes.length >= 2
                && (rawBytes[0] & 0xFF) == 0xFE
                && (rawBytes[1] & 0xFF) == 0xFF) {
            return new String(rawBytes, 2, rawBytes.length - 2, StandardCharsets.UTF_16BE);
        }
        try {
            CharsetDecoder utf8Decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
            String text = utf8Decoder.decode(ByteBuffer.wrap(rawBytes)).toString();
            if (!text.isEmpty() && text.charAt(0) == '\\uFEFF') {
                return text.substring(1);
            }
            return text;
        } catch (CharacterCodingException ignored) {
            try {
                return new String(rawBytes, Charset.forName("GB18030"));
            } catch (Exception ignored2) {
                try {
                    return new String(rawBytes, Charset.forName("GBK"));
                } catch (Exception ignored3) {
                    return new String(rawBytes, StandardCharsets.UTF_8);
                }
            }
        }
    }
}
`;

  const lanServerPluginJava = `package com.feiread.app;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.Enumeration;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Mac;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

@CapacitorPlugin(name = "LanServerNative")
public class LanServerPlugin extends Plugin {
    private static final int LAN_PBKDF2_ITERS = 50_000;
    private static final String LAN_PBKDF2_SALT = "fei-lan-auth-v2-salt";

    private static class LanSession {
        final long expiresAt;
        final byte[] encKey;
        final byte[] macKey;

        LanSession(long expiresAt, byte[] encKey, byte[] macKey) {
            this.expiresAt = expiresAt;
            this.encKey = encKey;
            this.macKey = macKey;
        }
    }

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final SecureRandom secureRandom = new SecureRandom();
    private final Map<String, Long> pendingNonces = new ConcurrentHashMap<>();
    private final Map<String, LanSession> validSessions = new ConcurrentHashMap<>();
    private final Map<String, long[]> failedAuthByIp = new ConcurrentHashMap<>();
    private volatile ServerSocket serverSocket;
    private volatile boolean running = false;
    private volatile int activePort = 8899;
    private volatile String activeIp = "";
    private volatile String pageHtml = "";
    private volatile String stateJson = "{\\"folders\\":[],\\"docs\\":[]}";
    private volatile byte[] authKeyBytes = null;

    @PluginMethod
    public void start(PluginCall call) {
        int preferredPort = call.getInt("port", 8899);
        String html = call.getString("html", "");
        String state = call.getString("stateJson", "{\\"folders\\":[],\\"docs\\":[]}");
        String password = call.getString("password", "");
        String trimmedPwd = password != null ? password.trim() : "";

        this.pageHtml = html != null ? html : "";
        this.stateJson = state != null ? state : "{\\"folders\\":[],\\"docs\\":[]}";
        try {
            this.authKeyBytes = trimmedPwd.isEmpty()
                ? null
                : pbkdf2Sha256(trimmedPwd, LAN_PBKDF2_SALT, LAN_PBKDF2_ITERS);
        } catch (Exception e) {
            call.reject("初始化认证密钥失败");
            return;
        }
        this.pendingNonces.clear();
        this.validSessions.clear();
        this.failedAuthByIp.clear();

        if (running && serverSocket != null && !serverSocket.isClosed()) {
            JSObject res = new JSObject();
            res.put("running", true);
            res.put("ip", activeIp);
            res.put("port", activePort);
            res.put("url", "http://" + activeIp + ":" + activePort);
            call.resolve(res);
            return;
        }

        String ip = resolveLanIpv4();
        if (ip == null || ip.isEmpty()) {
            call.reject("未检测到局域网 Wi-Fi，请确认手机已连接 Wi-Fi");
            return;
        }

        ServerSocket socket = null;
        int boundPort = preferredPort;
        for (int p = preferredPort; p <= preferredPort + 10; p++) {
            try {
                socket = new ServerSocket(p);
                boundPort = p;
                break;
            } catch (IOException ignored) {
            }
        }

        if (socket == null) {
            call.reject("无法启动本地端口，请重试");
            return;
        }

        this.serverSocket = socket;
        this.activePort = boundPort;
        this.activeIp = ip;
        this.running = true;

        final ServerSocket listening = socket;
        executor.execute(() -> {
            while (running && !listening.isClosed()) {
                try {
                    Socket client = listening.accept();
                    executor.execute(() -> handleClient(client));
                } catch (IOException e) {
                    if (!running) break;
                }
            }
        });

        JSObject res = new JSObject();
        res.put("running", true);
        res.put("ip", activeIp);
        res.put("port", activePort);
        res.put("url", "http://" + activeIp + ":" + activePort);
        call.resolve(res);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopInternal();
        JSObject res = new JSObject();
        res.put("running", false);
        call.resolve(res);
    }

    @PluginMethod
    public void updateState(PluginCall call) {
        String state = call.getString("stateJson");
        if (state != null) {
            this.stateJson = state;
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject res = new JSObject();
        res.put("running", running);
        res.put("ip", activeIp);
        res.put("port", activePort);
        res.put("url", running && !activeIp.isEmpty() ? ("http://" + activeIp + ":" + activePort) : "");
        call.resolve(res);
    }

    @Override
    protected void handleOnDestroy() {
        stopInternal();
        super.handleOnDestroy();
    }

    private void stopInternal() {
        running = false;
        authKeyBytes = null;
        pendingNonces.clear();
        validSessions.clear();
        failedAuthByIp.clear();
        ServerSocket s = serverSocket;
        serverSocket = null;
        if (s != null) {
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
    }

    private boolean isIpLockedOut(String ip) {
        long[] info = failedAuthByIp.get(ip);
        if (info == null) return false;
        long now = System.currentTimeMillis();
        if (now - info[1] > 60_000L) {
            failedAuthByIp.remove(ip);
            return false;
        }
        return info[0] >= 5L;
    }

    private void recordFailedAuth(String ip) {
        long now = System.currentTimeMillis();
        long[] info = failedAuthByIp.get(ip);
        if (info == null || now - info[1] > 60_000L) {
            failedAuthByIp.put(ip, new long[] { 1L, now });
        } else {
            info[0] += 1L;
            info[1] = now;
        }
    }

    private LanSession getAuthorizedSession(String token) {
        if (token == null || token.isEmpty()) return null;
        LanSession session = validSessions.get(token);
        if (session == null) return null;
        if (System.currentTimeMillis() > session.expiresAt) {
            validSessions.remove(token);
            return null;
        }
        return session;
    }

    private String randomHex(int byteLen) {
        byte[] buf = new byte[byteLen];
        secureRandom.nextBytes(buf);
        return toHex(buf);
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static byte[] fromHex(String hex) {
        if (hex == null || (hex.length() & 1) != 0) return null;
        int len = hex.length() / 2;
        byte[] out = new byte[len];
        for (int i = 0; i < len; i++) {
            int hi = Character.digit(hex.charAt(i * 2), 16);
            int lo = Character.digit(hex.charAt(i * 2 + 1), 16);
            if (hi < 0 || lo < 0) return null;
            out[i] = (byte) ((hi << 4) | lo);
        }
        return out;
    }

    private static byte[] pbkdf2Sha256(String password, String saltStr, int iterations) throws Exception {
        PBEKeySpec spec = new PBEKeySpec(
            password.toCharArray(),
            saltStr.getBytes(StandardCharsets.UTF_8),
            iterations,
            256
        );
        try {
            SecretKeyFactory skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
            return skf.generateSecret(spec).getEncoded();
        } finally {
            spec.clearPassword();
        }
    }

    private static byte[] hmacSha256Raw(byte[] key, String message) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
    }

    private static String hmacSha256Hex(byte[] key, String message) throws Exception {
        return toHex(hmacSha256Raw(key, message));
    }

    private static int readLe32(byte[] buf, int off) {
        return (buf[off] & 0xff)
            | ((buf[off + 1] & 0xff) << 8)
            | ((buf[off + 2] & 0xff) << 16)
            | ((buf[off + 3] & 0xff) << 24);
    }

    private static void writeLe32(byte[] buf, int off, int val) {
        buf[off] = (byte) (val & 0xff);
        buf[off + 1] = (byte) ((val >>> 8) & 0xff);
        buf[off + 2] = (byte) ((val >>> 16) & 0xff);
        buf[off + 3] = (byte) ((val >>> 24) & 0xff);
    }

    private static void quarterRound(int[] x, int a, int b, int c, int d) {
        x[a] += x[b]; x[d] = Integer.rotateLeft(x[d] ^ x[a], 16);
        x[c] += x[d]; x[b] = Integer.rotateLeft(x[b] ^ x[c], 12);
        x[a] += x[b]; x[d] = Integer.rotateLeft(x[d] ^ x[a], 8);
        x[c] += x[d]; x[b] = Integer.rotateLeft(x[b] ^ x[c], 7);
    }

    private static byte[] chacha20Xor(byte[] key, byte[] nonce, int counter, byte[] input) {
        byte[] out = new byte[input.length];
        int[] base = new int[16];
        base[0] = 0x61707865;
        base[1] = 0x3320646e;
        base[2] = 0x79622d32;
        base[3] = 0x6b206574;
        for (int i = 0; i < 8; i++) {
            base[4 + i] = readLe32(key, i * 4);
        }
        base[13] = readLe32(nonce, 0);
        base[14] = readLe32(nonce, 4);
        base[15] = readLe32(nonce, 8);

        int[] x = new int[16];
        byte[] block = new byte[64];
        int ctr = counter;
        for (int pos = 0; pos < input.length; pos += 64) {
            base[12] = ctr++;
            System.arraycopy(base, 0, x, 0, 16);
            for (int r = 0; r < 10; r++) {
                quarterRound(x, 0, 4, 8, 12);
                quarterRound(x, 1, 5, 9, 13);
                quarterRound(x, 2, 6, 10, 14);
                quarterRound(x, 3, 7, 11, 15);
                quarterRound(x, 0, 5, 10, 15);
                quarterRound(x, 1, 6, 11, 12);
                quarterRound(x, 2, 7, 8, 13);
                quarterRound(x, 3, 4, 9, 14);
            }
            for (int i = 0; i < 16; i++) {
                writeLe32(block, i * 4, x[i] + base[i]);
            }
            int take = Math.min(64, input.length - pos);
            for (int i = 0; i < take; i++) {
                out[pos + i] = (byte) (input[pos + i] ^ block[i]);
            }
        }
        return out;
    }

    private String encryptLanEnvelope(LanSession session, String label, String plainJson) throws Exception {
        byte[] nonce = new byte[12];
        secureRandom.nextBytes(nonce);
        String nHex = toHex(nonce);
        byte[] ct = chacha20Xor(session.encKey, nonce, 1, plainJson.getBytes(StandardCharsets.UTF_8));
        String cB64 = Base64.encodeToString(ct, Base64.NO_WRAP);
        String mac = hmacSha256Hex(session.macKey, label + ":v2:" + nHex + ":" + cB64);
        JSONObject env = new JSONObject();
        env.put("enc", true);
        env.put("n", nHex);
        env.put("c", cB64);
        env.put("m", mac);
        return env.toString();
    }

    private static String decryptLanEnvelope(LanSession session, String label, String bodyJson) throws Exception {
        JSONObject env = new JSONObject(bodyJson);
        if (!env.optBoolean("enc", false)) return null;
        String nHex = env.optString("n", "");
        String cB64 = env.optString("c", "");
        String mHex = env.optString("m", "");
        if (nHex.length() != 24 || cB64.isEmpty() || mHex.length() != 64) return null;
        String expectedMac = hmacSha256Hex(session.macKey, label + ":v2:" + nHex + ":" + cB64);
        if (!constantTimeEquals(expectedMac, mHex.toLowerCase(Locale.ROOT))) return null;
        byte[] nonce = fromHex(nHex);
        if (nonce == null || nonce.length != 12) return null;
        byte[] ct = Base64.decode(cB64, Base64.DEFAULT);
        byte[] plain = chacha20Xor(session.encKey, nonce, 1, ct);
        return new String(plain, StandardCharsets.UTF_8);
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null || a.length() != b.length()) return false;
        int diff = 0;
        for (int i = 0; i < a.length(); i++) {
            diff |= a.charAt(i) ^ b.charAt(i);
        }
        return diff == 0;
    }

    private void handleClient(Socket client) {
        try (Socket sock = client) {
            sock.setSoTimeout(30000);
            String remoteIp = sock.getInetAddress() != null ? sock.getInetAddress().getHostAddress() : "unknown";
            InputStream in = new BufferedInputStream(sock.getInputStream());
            OutputStream out = sock.getOutputStream();

            String headerBlock = readHeaderBlock(in);
            if (headerBlock == null || headerBlock.isEmpty()) return;

            String[] lines = headerBlock.split("\\r\\n");
            if (lines.length == 0) return;

            String[] reqParts = lines[0].split(" ");
            if (reqParts.length < 2) return;

            String method = reqParts[0].toUpperCase(Locale.ROOT);
            String fullPath = reqParts[1];
            int qIdx = fullPath.indexOf('?');
            String path = qIdx >= 0 ? fullPath.substring(0, qIdx) : fullPath;

            int contentLength = 0;
            String lanToken = "";
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    String k = lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT);
                    String v = lines[i].substring(colon + 1).trim();
                    if ("content-length".equals(k)) {
                        try {
                            contentLength = Integer.parseInt(v);
                        } catch (NumberFormatException ignored) {
                        }
                    } else if ("x-lan-token".equals(k)) {
                        lanToken = v;
                    }
                }
            }

            String requestBody = "";
            if (contentLength > 0 && contentLength <= 64 * 1024 * 1024) {
                byte[] buf = readExactBytes(in, contentLength);
                requestBody = new String(buf, StandardCharsets.UTF_8);
            }

            if ("GET".equals(method) && ("/".equals(path) || "/index.html".equals(path) || "/pc".equals(path))) {
                writeResponse(out, 200, "OK", "text/html; charset=utf-8", pageHtml);
                return;
            }

            byte[] currentAuthKey = this.authKeyBytes;

            if ("GET".equals(method) && "/api/auth/challenge".equals(path)) {
                boolean reqAuth = currentAuthKey != null;
                JSONObject resp = new JSONObject();
                resp.put("required", reqAuth);
                resp.put("v", 2);
                if (reqAuth) {
                    if (isIpLockedOut(remoteIp)) {
                        writeResponse(out, 429, "Too Many Requests", "application/json; charset=utf-8", "{\\"error\\":\\"密码错误次数过多，请 1 分钟后再试\\"}");
                        return;
                    }
                    String nonce = randomHex(16);
                    long now = System.currentTimeMillis();
                    pendingNonces.entrySet().removeIf(e -> now > e.getValue());
                    pendingNonces.put(nonce, now + 120_000L);
                    resp.put("nonce", nonce);
                }
                writeResponse(out, 200, "OK", "application/json; charset=utf-8", resp.toString());
                return;
            }

            if ("POST".equals(method) && "/api/auth/login".equals(path)) {
                if (currentAuthKey == null) {
                    writeResponse(out, 200, "OK", "application/json; charset=utf-8", "{\\"ok\\":true,\\"token\\":\\"open\\"}");
                    return;
                }
                if (isIpLockedOut(remoteIp)) {
                    writeResponse(out, 429, "Too Many Requests", "application/json; charset=utf-8", "{\\"error\\":\\"密码错误次数过多，请 1 分钟后再试\\"}");
                    return;
                }
                JSONObject bodyObj = new JSONObject(requestBody.isEmpty() ? "{}" : requestBody);
                String nonce = bodyObj.optString("nonce", "");
                String clientNonce = bodyObj.optString("clientNonce", "");
                String proof = bodyObj.optString("proof", "");
                Long nonceExp = pendingNonces.remove(nonce);
                if (nonceExp == null || System.currentTimeMillis() > nonceExp || clientNonce.length() < 16) {
                    writeResponse(out, 401, "Unauthorized", "application/json; charset=utf-8", "{\\"error\\":\\"验证已过期，请重试\\"}");
                    return;
                }
                String expected = hmacSha256Hex(currentAuthKey, "pc:v2:" + nonce + ":" + clientNonce);
                if (!constantTimeEquals(expected, proof.toLowerCase(Locale.ROOT))) {
                    recordFailedAuth(remoteIp);
                    writeResponse(out, 401, "Unauthorized", "application/json; charset=utf-8", "{\\"error\\":\\"加密密码错误\\"}");
                    return;
                }
                failedAuthByIp.remove(remoteIp);
                String token = randomHex(24);
                String serverProof = hmacSha256Hex(currentAuthKey, "srv:v2:" + nonce + ":" + clientNonce + ":" + token);
                byte[] encKey = hmacSha256Raw(currentAuthKey, "enc:v2:" + nonce + ":" + clientNonce + ":" + token);
                byte[] macKey = hmacSha256Raw(currentAuthKey, "mac:v2:" + nonce + ":" + clientNonce + ":" + token);
                long now = System.currentTimeMillis();
                validSessions.entrySet().removeIf(e -> now > e.getValue().expiresAt);
                validSessions.put(token, new LanSession(now + 12L * 3600L * 1000L, encKey, macKey));
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("token", token);
                resp.put("serverProof", serverProof);
                writeResponse(out, 200, "OK", "application/json; charset=utf-8", resp.toString());
                return;
            }

            if ("GET".equals(method) && "/api/state".equals(path)) {
                if (currentAuthKey != null) {
                    LanSession session = getAuthorizedSession(lanToken);
                    if (session == null) {
                        writeResponse(out, 401, "Unauthorized", "application/json; charset=utf-8", "{\\"error\\":\\"需要验证加密密码\\"}");
                        return;
                    }
                    String encBody = encryptLanEnvelope(session, "state", stateJson);
                    writeResponse(out, 200, "OK", "application/json; charset=utf-8", encBody);
                    return;
                }
                writeResponse(out, 200, "OK", "application/json; charset=utf-8", stateJson);
                return;
            }

            if ("POST".equals(method) && "/api/action".equals(path)) {
                String actionBody = requestBody;
                if (currentAuthKey != null) {
                    LanSession session = getAuthorizedSession(lanToken);
                    if (session == null) {
                        writeResponse(out, 401, "Unauthorized", "application/json; charset=utf-8", "{\\"error\\":\\"需要验证加密密码\\"}");
                        return;
                    }
                    actionBody = decryptLanEnvelope(session, "action", requestBody);
                    if (actionBody == null) {
                        writeResponse(out, 401, "Unauthorized", "application/json; charset=utf-8", "{\\"error\\":\\"加密请求校验失败\\"}");
                        return;
                    }
                }
                JSObject payload = new JSObject();
                payload.put("actionJson", actionBody);
                notifyListeners("lanAction", payload);
                writeResponse(out, 200, "OK", "application/json; charset=utf-8", "{\\"ok\\":true}");
                return;
            }

            writeResponse(out, 404, "Not Found", "text/plain; charset=utf-8", "Not Found");
        } catch (Exception ignored) {
        }
    }

    private static String readHeaderBlock(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        int state = 0;
        int b;
        while ((b = in.read()) != -1) {
            baos.write(b);
            if (baos.size() > 65536) return null;
            if (state == 0 && b == '\\r') state = 1;
            else if (state == 1 && b == '\\n') state = 2;
            else if (state == 2 && b == '\\r') state = 3;
            else if (state == 3 && b == '\\n') break;
            else state = (b == '\\r') ? 1 : 0;
        }
        return baos.toString(StandardCharsets.UTF_8.name());
    }

    private static byte[] readExactBytes(InputStream in, int length) throws IOException {
        byte[] data = new byte[length];
        int offset = 0;
        while (offset < length) {
            int n = in.read(data, offset, length - offset);
            if (n < 0) break;
            offset += n;
        }
        return data;
    }

    private static void writeResponse(OutputStream out, int code, String reason, String contentType, String body)
        throws IOException {
        byte[] bodyBytes = body.getBytes(StandardCharsets.UTF_8);
        String headers =
            "HTTP/1.1 " + code + " " + reason + "\\r\\n" +
            "Content-Type: " + contentType + "\\r\\n" +
            "Content-Length: " + bodyBytes.length + "\\r\\n" +
            "X-Content-Type-Options: nosniff\\r\\n" +
            "Referrer-Policy: no-referrer\\r\\n" +
            "Cache-Control: no-store\\r\\n" +
            "Connection: close\\r\\n\\r\\n";
        out.write(headers.getBytes(StandardCharsets.UTF_8));
        if (bodyBytes.length > 0) {
            out.write(bodyBytes);
        }
        out.flush();
    }

    private static String resolveLanIpv4() {
        String fallback = null;
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            if (ifaces == null) return null;
            for (NetworkInterface nif : Collections.list(ifaces)) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName().toLowerCase(Locale.ROOT);
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr.isLoopbackAddress() || !(addr instanceof Inet4Address)) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null) continue;
                    if (name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("ap")) {
                        return ip;
                    }
                    if (fallback == null) {
                        fallback = ip;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return fallback;
    }
}
`;

  const readerNativePluginJava = `package com.feiread.app;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.view.WindowManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(
    name = "ReaderNative",
    permissions = {
        @Permission(
            alias = "microphone",
            strings = { Manifest.permission.RECORD_AUDIO }
        )
    }
)
public class ReaderNativePlugin extends Plugin {
    private static volatile ReaderNativePlugin activeInstance;
    public static volatile boolean volumeKeyInterceptEnabled = false;
    public static volatile boolean silentVolumeKeyEnabled = false;
    public static volatile boolean touchStateTrackingEnabled = false;
    public static volatile boolean inputPasteTrackingEnabled = false;
    public static volatile boolean backButtonInterceptEnabled = false;
    public static volatile boolean isScreenTouched = false;
    private static final Object PENDING_IMPORTS_LOCK = new Object();
    private static final List<JSObject> PENDING_IMPORT_FILES = new ArrayList<>();
    private static final int MAX_PENDING_IMPORTS = 12;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    @Override
    protected void handleOnDestroy() {
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                try {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } catch (Exception ignored) {
                }
            });
        }
        if (activeInstance == this) {
            activeInstance = null;
        }
        volumeKeyInterceptEnabled = false;
        silentVolumeKeyEnabled = false;
        touchStateTrackingEnabled = false;
        inputPasteTrackingEnabled = false;
        backButtonInterceptEnabled = false;
        isScreenTouched = false;
        super.handleOnDestroy();
    }

    @PluginMethod
    public void setVolumeKeyIntercept(PluginCall call) {
        volumeKeyInterceptEnabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        silentVolumeKeyEnabled =
            !volumeKeyInterceptEnabled && Boolean.TRUE.equals(call.getBoolean("silentVolume", false));
        call.resolve();
    }

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                if (enabled) {
                    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            } catch (Exception ignored) {
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setBackButtonIntercept(PluginCall call) {
        backButtonInterceptEnabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        call.resolve();
    }

    @PluginMethod
    public void moveToBackground(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                activity.moveTaskToBack(true);
            } catch (Exception ignored) {
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void consumePendingImportFiles(PluginCall call) {
        JSArray arr = new JSArray();
        synchronized (PENDING_IMPORTS_LOCK) {
            for (JSObject item : PENDING_IMPORT_FILES) {
                arr.put(item);
            }
            PENDING_IMPORT_FILES.clear();
        }
        JSObject res = new JSObject();
        res.put("files", arr);
        call.resolve(res);
    }

    public static void enqueueExternalImportFile(
        String fileName,
        String mimeType,
        String base64Data,
        String sharedText
    ) {
        JSObject item = new JSObject();
        item.put("name", fileName != null ? fileName : "");
        item.put("mimeType", mimeType != null ? mimeType : "");
        if (base64Data != null) {
            item.put("base64", base64Data);
        }
        if (sharedText != null) {
            item.put("text", sharedText);
        }
        int pendingCount;
        synchronized (PENDING_IMPORTS_LOCK) {
            if (PENDING_IMPORT_FILES.size() >= MAX_PENDING_IMPORTS) {
                PENDING_IMPORT_FILES.remove(0);
            }
            PENDING_IMPORT_FILES.add(item);
            pendingCount = PENDING_IMPORT_FILES.size();
        }
        ReaderNativePlugin instance = activeInstance;
        if (instance != null) {
            JSObject payload = new JSObject();
            payload.put("count", pendingCount);
            instance.notifyListeners("externalFileImport", payload);
        }
    }

    @PluginMethod
    public void setTouchStateTracking(PluginCall call) {
        touchStateTrackingEnabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        JSObject res = new JSObject();
        res.put("pressed", isScreenTouched);
        call.resolve(res);
    }

    @PluginMethod
    public void setInputPasteTracking(PluginCall call) {
        inputPasteTrackingEnabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        call.resolve();
    }

    @PluginMethod
    public void readClipboardText(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            JSObject res = new JSObject();
            res.put("text", "");
            call.resolve(res);
            return;
        }
        activity.runOnUiThread(() -> {
            String text = "";
            try {
                ClipboardManager clipboard =
                    (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
                if (clipboard != null && clipboard.hasPrimaryClip()) {
                    ClipData clip = clipboard.getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0) {
                        CharSequence cs = clip.getItemAt(0).coerceToText(activity);
                        if (cs != null) {
                            text = cs.toString();
                        }
                    }
                }
            } catch (Exception ignored) {
                text = "";
            }
            JSObject res = new JSObject();
            res.put("text", text);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void requestMicrophonePermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            JSObject res = new JSObject();
            res.put("granted", true);
            call.resolve(res);
            return;
        }
        requestPermissionForAlias("microphone", call, "onMicrophonePermResult");
    }

    @PermissionCallback
    private void onMicrophonePermResult(PluginCall call) {
        JSObject res = new JSObject();
        res.put("granted", getPermissionState("microphone") == PermissionState.GRANTED);
        call.resolve(res);
    }

    public static void dispatchVolumeKey(String direction) {
        ReaderNativePlugin instance = activeInstance;
        if (instance == null) return;
        JSObject payload = new JSObject();
        payload.put("direction", direction);
        instance.notifyListeners("volumeKey", payload);
    }

    public static void dispatchTouchState(boolean pressed, float cssX, float cssY, boolean hasCoords) {
        if (isScreenTouched == pressed) return;
        isScreenTouched = pressed;
        if (!touchStateTrackingEnabled) return;
        ReaderNativePlugin instance = activeInstance;
        if (instance == null) return;
        JSObject payload = new JSObject();
        payload.put("pressed", pressed);
        if (hasCoords) {
            payload.put("x", cssX);
            payload.put("y", cssY);
        }
        instance.notifyListeners("touchState", payload);
    }

    public static void dispatchTouchState(boolean pressed) {
        dispatchTouchState(pressed, 0f, 0f, false);
    }

    public static void dispatchTouchMove(float cssX, float cssY) {
        if (!touchStateTrackingEnabled || !isScreenTouched) return;
        ReaderNativePlugin instance = activeInstance;
        if (instance == null) return;
        JSObject payload = new JSObject();
        payload.put("x", cssX);
        payload.put("y", cssY);
        instance.notifyListeners("touchMove", payload);
    }

    public static void dispatchInputActionMode() {
        if (!inputPasteTrackingEnabled) return;
        ReaderNativePlugin instance = activeInstance;
        if (instance == null) return;
        JSObject payload = new JSObject();
        payload.put("source", "actionMode");
        instance.notifyListeners("inputLongPress", payload);
    }

    public static void dispatchNativeLongPress(float cssX, float cssY) {
        if (!inputPasteTrackingEnabled) return;
        ReaderNativePlugin instance = activeInstance;
        if (instance == null) return;
        JSObject payload = new JSObject();
        payload.put("source", "touch");
        payload.put("x", cssX);
        payload.put("y", cssY);
        instance.notifyListeners("inputLongPress", payload);
    }

    public static boolean dispatchSystemBack() {
        if (!backButtonInterceptEnabled) return false;
        ReaderNativePlugin instance = activeInstance;
        if (instance == null) return false;
        instance.notifyListeners("systemBack", new JSObject());
        return true;
    }
}
`;

  const localStoragePluginJava = `package com.feiread.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.Settings;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.documentfile.provider.DocumentFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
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
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.locks.ReentrantReadWriteLock;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "LocalStorageNative",
    permissions = {
        @Permission(
            alias = "storage",
            strings = {
                Manifest.permission.READ_EXTERNAL_STORAGE,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            }
        )
    }
)
public class LocalStoragePlugin extends Plugin {
    static final String PREFS_NAME = "feiread_local_fs_prefs";
    static final String KEY_MODE = "mode";
    static final String KEY_TREE_URI = "tree_uri";
    static final String KEY_FOLDER_PATH = "folder_path";
    static final String INDEX_FILE_NAME = ".feiread-index.json";
    public static final ReentrantReadWriteLock WORKSPACE_IO_LOCK = new ReentrantReadWriteLock();
    private static final long MAX_SCAN_FILE_BYTES = 15L * 1024L * 1024L;
    private static final long MAX_BINARY_FILE_BYTES = 25L * 1024L * 1024L;

    private static volatile LocalStoragePlugin activeInstance;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final ExecutorService mediaExecutor = Executors.newFixedThreadPool(2);

    public static class BinaryFileMeta {
        public final String relPath;
        public final long size;
        public final long lastModified;

        public BinaryFileMeta(String relPath, long size, long lastModified) {
            this.relPath = relPath;
            this.size = size;
            this.lastModified = lastModified;
        }
    }

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        notifyListeners("workspaceResume", new JSObject());
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private void saveConfig(String mode, String folderPath, String treeUri) {
        SharedPreferences.Editor editor = getPrefs().edit();
        editor.putString(KEY_MODE, mode != null ? mode : "");
        editor.putString(KEY_FOLDER_PATH, folderPath != null ? folderPath : "");
        editor.putString(KEY_TREE_URI, treeUri != null ? treeUri : "");
        editor.apply();
    }

    private static String normalizeRelPath(String raw) {
        if (raw == null) return "";
        String cleaned = raw.replace('\\\\', '/').trim();
        String[] parts = cleaned.split("/");
        StringBuilder sb = new StringBuilder();
        for (String p : parts) {
            String seg = p.trim();
            if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg)) continue;
            if (sb.length() > 0) sb.append('/');
            sb.append(seg);
        }
        return sb.toString();
    }

    private static String extractDisplayPathFromTreeUri(Uri treeUri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            if (docId != null && !docId.isEmpty()) {
                int colon = docId.indexOf(':');
                if (colon >= 0) {
                    String volume = docId.substring(0, colon);
                    String rel = docId.substring(colon + 1);
                    if ("primary".equalsIgnoreCase(volume)) {
                        return rel.isEmpty() ? "/" : ("/" + rel);
                    }
                    return rel.isEmpty() ? ("/" + volume) : ("/" + volume + "/" + rel);
                }
                return "/" + docId;
            }
        } catch (Exception ignored) {
        }
        return "/FeiRead";
    }

    private static boolean tryEnsureWritableDir(File dir) {
        try {
            if (!dir.exists() && !dir.mkdirs()) {
                return false;
            }
            if (!dir.isDirectory()) return false;
            File probe = new File(dir, ".feiread_write_probe");
            try (FileOutputStream fos = new FileOutputStream(probe, false)) {
                fos.write(1);
                fos.flush();
            }
            probe.delete();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private File resolvePathRoot(String relPath) {
        String clean = normalizeRelPath(relPath);
        if (clean.isEmpty()) {
            clean = "Documents/FeiRead";
        }
        return new File(Environment.getExternalStorageDirectory(), clean);
    }

    private DocumentFile resolveSafRoot(String treeUriStr) {
        if (treeUriStr == null || treeUriStr.isEmpty()) return null;
        try {
            Uri uri = Uri.parse(treeUriStr);
            DocumentFile root = DocumentFile.fromTreeUri(getContext(), uri);
            if (root != null && root.exists() && root.isDirectory() && root.canWrite()) {
                return root;
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        SharedPreferences prefs = getPrefs();
        String mode = prefs.getString(KEY_MODE, "");
        String folderPath = prefs.getString(KEY_FOLDER_PATH, "");
        String treeUri = prefs.getString(KEY_TREE_URI, "");

        boolean writable = false;
        if ("saf".equals(mode)) {
            writable = resolveSafRoot(treeUri) != null;
        } else if ("path".equals(mode) && !folderPath.isEmpty()) {
            File dir = resolvePathRoot(folderPath);
            writable = dir.exists() && dir.isDirectory() && dir.canWrite();
        }

        JSObject res = new JSObject();
        res.put("configured", !mode.isEmpty());
        res.put("writable", writable);
        res.put("mode", mode);
        res.put("displayPath", folderPath);
        res.put("treeUri", treeUri);
        call.resolve(res);
    }

    @PluginMethod
    public void pickDirectory(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
            Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Uri initialUri = DocumentsContract.buildDocumentUri(
                    "com.android.externalstorage.documents",
                    "primary:Documents"
                );
                intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, initialUri);
            } catch (Exception ignored) {
            }
        }
        startActivityForResult(call, intent, "onPickDirectoryResult");
    }

    @ActivityCallback
    private void onPickDirectoryResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }

        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }

        try {
            int takeFlags =
                Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            getContext().getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
        } catch (Exception ignored) {
        }

        DocumentFile root = DocumentFile.fromTreeUri(getContext(), treeUri);
        if (root == null || !root.exists() || !root.canWrite()) {
            JSObject res = new JSObject();
            res.put("cancelled", false);
            res.put("ok", false);
            res.put("error", "所选目录不可写，请改选 Documents 或内部存储中的其他文件夹");
            call.resolve(res);
            return;
        }

        String displayPath = extractDisplayPathFromTreeUri(treeUri);
        saveConfig("saf", displayPath, treeUri.toString());

        JSObject res = new JSObject();
        res.put("cancelled", false);
        res.put("ok", true);
        res.put("mode", "saf");
        res.put("treeUri", treeUri.toString());
        res.put("displayPath", displayPath);
        call.resolve(res);
    }

    @PluginMethod
    public void configureDirectory(PluginCall call) {
        String mode = call.getString("mode", "path");
        String folderPath = call.getString("folderPath", "/Documents/FeiRead");
        String treeUri = call.getString("treeUri", "");
        boolean requestPermission = Boolean.TRUE.equals(call.getBoolean("requestPermission", true));

        if ("saf".equals(mode) && treeUri != null && !treeUri.isEmpty()) {
            DocumentFile root = resolveSafRoot(treeUri);
            if (root != null) {
                String displayPath =
                    (folderPath != null && !folderPath.isEmpty())
                        ? folderPath
                        : extractDisplayPathFromTreeUri(Uri.parse(treeUri));
                saveConfig("saf", displayPath, treeUri);
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("mode", "saf");
                res.put("treeUri", treeUri);
                res.put("displayPath", displayPath);
                call.resolve(res);
                return;
            }
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("needsPermission", true);
            res.put("error", "原文件夹访问授权已失效，请点击「浏览选择文件夹」重新授权");
            call.resolve(res);
            return;
        }

        String cleanRel = normalizeRelPath(folderPath);
        if (cleanRel.isEmpty()) {
            cleanRel = "Documents/FeiRead";
        }
        File targetDir = resolvePathRoot(cleanRel);
        if (tryEnsureWritableDir(targetDir)) {
            String normalizedDisplay = "/" + cleanRel;
            saveConfig("path", normalizedDisplay, "");
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("mode", "path");
            res.put("displayPath", normalizedDisplay);
            res.put("absolutePath", targetDir.getAbsolutePath());
            call.resolve(res);
            return;
        }

        if (!requestPermission) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("needsPermission", true);
            res.put("error", "需要手机存储权限才能创建并写入该目录");
            call.resolve(res);
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (!Environment.isExternalStorageManager()) {
                try {
                    Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                    intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                    startActivityForResult(call, intent, "onManageAllFilesResult");
                    return;
                } catch (Exception e) {
                    try {
                        Intent fallback = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                        startActivityForResult(call, fallback, "onManageAllFilesResult");
                        return;
                    } catch (Exception ignored) {
                    }
                }
            }
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("needsPermission", true);
            res.put("error", "无法直接创建该目录，请点击上方「浏览选择文件夹」通过系统文件管理器授权");
            call.resolve(res);
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            requestPermissionForAlias("storage", call, "onLegacyStoragePermResult");
            return;
        }

        JSObject res = new JSObject();
        res.put("ok", false);
        res.put("error", "无法创建目录：" + targetDir.getAbsolutePath());
        call.resolve(res);
    }

    @ActivityCallback
    private void onManageAllFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        finishPathConfigureAfterPermission(call);
    }

    @PermissionCallback
    private void onLegacyStoragePermResult(PluginCall call) {
        if (call == null) return;
        finishPathConfigureAfterPermission(call);
    }

    private void finishPathConfigureAfterPermission(PluginCall call) {
        String folderPath = call.getString("folderPath", "/Documents/FeiRead");
        String cleanRel = normalizeRelPath(folderPath);
        if (cleanRel.isEmpty()) {
            cleanRel = "Documents/FeiRead";
        }
        File targetDir = resolvePathRoot(cleanRel);
        if (tryEnsureWritableDir(targetDir)) {
            String normalizedDisplay = "/" + cleanRel;
            saveConfig("path", normalizedDisplay, "");
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("mode", "path");
            res.put("displayPath", normalizedDisplay);
            res.put("absolutePath", targetDir.getAbsolutePath());
            call.resolve(res);
            return;
        }
        JSObject res = new JSObject();
        res.put("ok", false);
        res.put("needsPermission", true);
        res.put(
            "error",
            "未获得手机存储写入权限，请在系统设置中开启“允许管理所有文件”，或点击上方「浏览选择文件夹」直接授权"
        );
        call.resolve(res);
    }

    @PluginMethod
    public void applyBatch(PluginCall call) {
        JSArray ops = call.getArray("ops");
        if (ops == null) {
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("applied", 0);
            call.resolve(res);
            return;
        }

        SharedPreferences prefs = getPrefs();
        final String mode = prefs.getString(KEY_MODE, "");
        final String folderPath = prefs.getString(KEY_FOLDER_PATH, "");
        final String treeUri = prefs.getString(KEY_TREE_URI, "");

        executor.execute(() -> {
            WORKSPACE_IO_LOCK.writeLock().lock();
            try {
                int applied = 0;
                if ("saf".equals(mode)) {
                    DocumentFile root = resolveSafRoot(treeUri);
                    if (root == null) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "本地文件夹访问授权已失效");
                        call.resolve(err);
                        return;
                    }
                    Map<String, DocumentFile> dirCache = new HashMap<>();
                    dirCache.put("", root);

                    for (int i = 0; i < ops.length(); i++) {
                        JSONObject item = ops.optJSONObject(i);
                        if (item == null) continue;
                        String op = item.optString("op", "");
                        String rel = normalizeRelPath(item.optString("path", ""));
                        if (rel.isEmpty()) continue;

                        if ("mkdir".equals(op)) {
                            ensureSafDir(root, rel, dirCache);
                            applied++;
                        } else if ("write".equals(op)) {
                            String content = item.optString("content", "");
                            writeSafFile(root, rel, content, dirCache);
                            applied++;
                        } else if ("delete".equals(op)) {
                            deleteSafFile(root, rel, dirCache);
                            applied++;
                        } else if ("rmdirIfEmpty".equals(op)) {
                            rmdirSafIfEmpty(root, rel, dirCache);
                            applied++;
                        }
                    }
                } else if ("path".equals(mode) && !folderPath.isEmpty()) {
                    File rootDir = resolvePathRoot(folderPath);
                    if (!rootDir.exists() && !rootDir.mkdirs()) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "无法创建本地文档目录");
                        call.resolve(err);
                        return;
                    }
                    String rootCanonical = rootDir.getCanonicalPath();

                    for (int i = 0; i < ops.length(); i++) {
                        JSONObject item = ops.optJSONObject(i);
                        if (item == null) continue;
                        String op = item.optString("op", "");
                        String rel = normalizeRelPath(item.optString("path", ""));
                        if (rel.isEmpty()) continue;

                        File target = new File(rootDir, rel);
                        String targetCanonical = target.getCanonicalPath();
                        if (
                            !targetCanonical.equals(rootCanonical) &&
                            !targetCanonical.startsWith(rootCanonical + File.separator)
                        ) {
                            continue;
                        }

                        if ("mkdir".equals(op)) {
                            target.mkdirs();
                            applied++;
                        } else if ("write".equals(op)) {
                            String content = item.optString("content", "");
                            File parent = target.getParentFile();
                            if (parent != null && !parent.exists()) {
                                parent.mkdirs();
                            }
                            try (FileOutputStream fos = new FileOutputStream(target, false)) {
                                fos.write(content.getBytes(StandardCharsets.UTF_8));
                                fos.flush();
                            }
                            applied++;
                        } else if ("delete".equals(op)) {
                            if (target.exists() && target.isFile()) {
                                target.delete();
                            }
                            applied++;
                        } else if ("rmdirIfEmpty".equals(op)) {
                            if (target.exists() && target.isDirectory()) {
                                String[] children = target.list();
                                if (children == null || children.length == 0) {
                                    target.delete();
                                }
                            }
                            applied++;
                        }
                    }
                } else {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "尚未绑定本地文档目录");
                    call.resolve(err);
                    return;
                }

                String fingerprint = computeFingerprintInternal(mode, folderPath, treeUri);
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("applied", applied);
                res.put("fingerprint", fingerprint);
                call.resolve(res);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "写入本地文件失败");
                call.resolve(err);
            } finally {
                WORKSPACE_IO_LOCK.writeLock().unlock();
            }
        });
    }

    @PluginMethod
    public void getWorkspaceFingerprint(PluginCall call) {
        SharedPreferences prefs = getPrefs();
        final String mode = prefs.getString(KEY_MODE, "");
        final String folderPath = prefs.getString(KEY_FOLDER_PATH, "");
        final String treeUri = prefs.getString(KEY_TREE_URI, "");

        executor.execute(() -> {
            WORKSPACE_IO_LOCK.readLock().lock();
            try {
                if (mode.isEmpty()) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    call.resolve(err);
                    return;
                }
                String fp = computeFingerprintInternal(mode, folderPath, treeUri);
                if (fp == null) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    call.resolve(err);
                    return;
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("fingerprint", fp);
                call.resolve(res);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                call.resolve(err);
            } finally {
                WORKSPACE_IO_LOCK.readLock().unlock();
            }
        });
    }

    private String computeFingerprintInternal(String mode, String folderPath, String treeUri) {
        List<String> lines = new ArrayList<>();
        if ("saf".equals(mode)) {
            DocumentFile root = resolveSafRoot(treeUri);
            if (root == null) return null;
            DocumentFile[] entries = root.listFiles();
            if (entries != null) {
                for (DocumentFile entry : entries) {
                    String name = entry.getName();
                    if (name == null || name.isEmpty() || name.startsWith(".")) continue;
                    if (entry.isDirectory()) {
                        if (isReservedMediaDir(name)) continue;
                        lines.add("D:" + name);
                        DocumentFile[] subFiles = entry.listFiles();
                        if (subFiles != null) {
                            for (DocumentFile sub : subFiles) {
                                if (!sub.isFile()) continue;
                                String subName = sub.getName();
                                if (detectDocFormat(subName) == null) continue;
                                lines.add("F:" + name + "/" + subName + ":" + sub.length() + ":" + sub.lastModified());
                            }
                        }
                    } else if (entry.isFile()) {
                        if (detectDocFormat(name) == null) continue;
                        lines.add("F:" + name + ":" + entry.length() + ":" + entry.lastModified());
                    }
                }
            }
        } else if ("path".equals(mode) && !folderPath.isEmpty()) {
            File rootDir = resolvePathRoot(folderPath);
            if (!rootDir.exists() || !rootDir.isDirectory()) return "";
            File[] entries = rootDir.listFiles();
            if (entries != null) {
                for (File entry : entries) {
                    String name = entry.getName();
                    if (name == null || name.isEmpty() || name.startsWith(".")) continue;
                    if (entry.isDirectory()) {
                        if (isReservedMediaDir(name)) continue;
                        lines.add("D:" + name);
                        File[] subFiles = entry.listFiles();
                        if (subFiles != null) {
                            for (File sub : subFiles) {
                                if (!sub.isFile()) continue;
                                String subName = sub.getName();
                                if (detectDocFormat(subName) == null) continue;
                                lines.add("F:" + name + "/" + subName + ":" + sub.length() + ":" + sub.lastModified());
                            }
                        }
                    } else if (entry.isFile()) {
                        if (detectDocFormat(name) == null) continue;
                        lines.add("F:" + name + ":" + entry.length() + ":" + entry.lastModified());
                    }
                }
            }
        } else {
            return null;
        }
        Collections.sort(lines);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < lines.size(); i++) {
            if (i > 0) sb.append('\\n');
            sb.append(lines.get(i));
        }
        return sb.toString();
    }

    @PluginMethod
    public void scanWorkspace(PluginCall call) {
        SharedPreferences prefs = getPrefs();
        final String mode = prefs.getString(KEY_MODE, "");
        final String folderPath = prefs.getString(KEY_FOLDER_PATH, "");
        final String treeUri = prefs.getString(KEY_TREE_URI, "");

        executor.execute(() -> {
            WORKSPACE_IO_LOCK.readLock().lock();
            try {
                JSArray foldersArr = new JSArray();
                JSArray filesArr = new JSArray();
                String indexJson = "";

                if ("saf".equals(mode)) {
                    DocumentFile root = resolveSafRoot(treeUri);
                    if (root == null) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "本地文件夹访问授权已失效");
                        call.resolve(err);
                        return;
                    }

                    DocumentFile[] entries = root.listFiles();
                    if (entries != null) {
                        for (DocumentFile entry : entries) {
                            String name = entry.getName();
                            if (name == null || name.isEmpty()) continue;

                            if (INDEX_FILE_NAME.equals(name) && entry.isFile()) {
                                indexJson = readSafText(entry);
                                continue;
                            }
                            if (name.startsWith(".")) continue;

                            if (entry.isDirectory()) {
                                if (isReservedMediaDir(name)) continue;
                                JSObject fObj = new JSObject();
                                fObj.put("name", name);
                                foldersArr.put(fObj);

                                DocumentFile[] subFiles = entry.listFiles();
                                if (subFiles != null) {
                                    for (DocumentFile sub : subFiles) {
                                        if (!sub.isFile()) continue;
                                        String subName = sub.getName();
                                        String fmt = detectDocFormat(subName);
                                        if (fmt == null) continue;
                                        if (sub.length() > MAX_SCAN_FILE_BYTES) continue;
                                        String text = readSafText(sub);
                                        JSObject docObj = new JSObject();
                                        docObj.put("relPath", name + "/" + subName);
                                        docObj.put("folderName", name);
                                        docObj.put("fileName", subName);
                                        docObj.put("format", fmt);
                                        docObj.put("content", text);
                                        docObj.put("lastModified", sub.lastModified());
                                        docObj.put("byteSize", sub.length());
                                        filesArr.put(docObj);
                                    }
                                }
                            } else if (entry.isFile()) {
                                String fmt = detectDocFormat(name);
                                if (fmt == null) continue;
                                if (entry.length() > MAX_SCAN_FILE_BYTES) continue;
                                String text = readSafText(entry);
                                JSObject docObj = new JSObject();
                                docObj.put("relPath", name);
                                docObj.put("folderName", JSONObject.NULL);
                                docObj.put("fileName", name);
                                docObj.put("format", fmt);
                                docObj.put("content", text);
                                docObj.put("lastModified", entry.lastModified());
                                docObj.put("byteSize", entry.length());
                                filesArr.put(docObj);
                            }
                        }
                    }
                } else if ("path".equals(mode) && !folderPath.isEmpty()) {
                    File rootDir = resolvePathRoot(folderPath);
                    if (!rootDir.exists() || !rootDir.isDirectory()) {
                        JSObject res = new JSObject();
                        res.put("ok", true);
                        res.put("indexJson", "");
                        res.put("folders", foldersArr);
                        res.put("files", filesArr);
                        call.resolve(res);
                        return;
                    }

                    File[] entries = rootDir.listFiles();
                    if (entries != null) {
                        for (File entry : entries) {
                            String name = entry.getName();
                            if (name == null || name.isEmpty()) continue;

                            if (INDEX_FILE_NAME.equals(name) && entry.isFile()) {
                                indexJson = readRegularFileText(entry);
                                continue;
                            }
                            if (name.startsWith(".")) continue;

                            if (entry.isDirectory()) {
                                if (isReservedMediaDir(name)) continue;
                                JSObject fObj = new JSObject();
                                fObj.put("name", name);
                                foldersArr.put(fObj);

                                File[] subFiles = entry.listFiles();
                                if (subFiles != null) {
                                    for (File sub : subFiles) {
                                        if (!sub.isFile()) continue;
                                        String subName = sub.getName();
                                        String fmt = detectDocFormat(subName);
                                        if (fmt == null) continue;
                                        if (sub.length() > MAX_SCAN_FILE_BYTES) continue;
                                        String text = readRegularFileText(sub);
                                        JSObject docObj = new JSObject();
                                        docObj.put("relPath", name + "/" + subName);
                                        docObj.put("folderName", name);
                                        docObj.put("fileName", subName);
                                        docObj.put("format", fmt);
                                        docObj.put("content", text);
                                        docObj.put("lastModified", sub.lastModified());
                                        docObj.put("byteSize", sub.length());
                                        filesArr.put(docObj);
                                    }
                                }
                            } else if (entry.isFile()) {
                                String fmt = detectDocFormat(name);
                                if (fmt == null) continue;
                                if (entry.length() > MAX_SCAN_FILE_BYTES) continue;
                                String text = readRegularFileText(entry);
                                JSObject docObj = new JSObject();
                                docObj.put("relPath", name);
                                docObj.put("folderName", JSONObject.NULL);
                                docObj.put("fileName", name);
                                docObj.put("format", fmt);
                                docObj.put("content", text);
                                docObj.put("lastModified", entry.lastModified());
                                docObj.put("byteSize", entry.length());
                                filesArr.put(docObj);
                            }
                        }
                    }
                } else {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "尚未绑定本地文档目录");
                    call.resolve(err);
                    return;
                }

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("indexJson", indexJson);
                res.put("folders", foldersArr);
                res.put("files", filesArr);
                call.resolve(res);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "扫描本地文件夹失败");
                call.resolve(err);
            } finally {
                WORKSPACE_IO_LOCK.readLock().unlock();
            }
        });
    }

    @PluginMethod
    public void writeBinaryFile(PluginCall call) {
        String rawPath = call.getString("path", "");
        String base64 = call.getString("base64", "");
        final String rel = normalizeRelPath(rawPath);
        if (rel.isEmpty() || base64 == null) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "无效的写入路径或文件数据");
            call.resolve(err);
            return;
        }

        SharedPreferences prefs = getPrefs();
        final String mode = prefs.getString(KEY_MODE, "");
        final String folderPath = prefs.getString(KEY_FOLDER_PATH, "");
        final String treeUri = prefs.getString(KEY_TREE_URI, "");

        mediaExecutor.execute(() -> {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                if ("saf".equals(mode)) {
                    DocumentFile root = resolveSafRoot(treeUri);
                    if (root == null) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "本地文件夹访问授权已失效");
                        call.resolve(err);
                        return;
                    }
                    Map<String, DocumentFile> cache = new HashMap<>();
                    cache.put("", root);
                    writeSafBinaryFile(root, rel, bytes, cache);
                } else if ("path".equals(mode) && !folderPath.isEmpty()) {
                    File rootDir = resolvePathRoot(folderPath);
                    if (!rootDir.exists() && !rootDir.mkdirs()) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "无法创建本地文档目录");
                        call.resolve(err);
                        return;
                    }
                    String rootCanonical = rootDir.getCanonicalPath();
                    File target = new File(rootDir, rel);
                    String targetCanonical = target.getCanonicalPath();
                    if (
                        !targetCanonical.equals(rootCanonical) &&
                        !targetCanonical.startsWith(rootCanonical + File.separator)
                    ) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "非法文件路径");
                        call.resolve(err);
                        return;
                    }
                    File parent = target.getParentFile();
                    if (parent != null && !parent.exists()) {
                        parent.mkdirs();
                    }
                    try (FileOutputStream fos = new FileOutputStream(target, false)) {
                        fos.write(bytes);
                        fos.flush();
                    }
                } else {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "尚未绑定本地文档目录");
                    call.resolve(err);
                    return;
                }

                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "写入本地图片失败");
                call.resolve(err);
            }
        });
    }

    @PluginMethod
    public void readBinaryFile(PluginCall call) {
        String rawPath = call.getString("path", "");
        final String rel = normalizeRelPath(rawPath);
        if (rel.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("notFound", true);
            call.resolve(err);
            return;
        }

        SharedPreferences prefs = getPrefs();
        final String mode = prefs.getString(KEY_MODE, "");
        final String folderPath = prefs.getString(KEY_FOLDER_PATH, "");
        final String treeUri = prefs.getString(KEY_TREE_URI, "");

        mediaExecutor.execute(() -> {
            try {
                byte[] bytes = null;
                String resolvedName = rel;

                if ("saf".equals(mode)) {
                    DocumentFile root = resolveSafRoot(treeUri);
                    if (root == null) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("notFound", true);
                        call.resolve(err);
                        return;
                    }
                    DocumentFile target = findSafFileFlexible(root, rel);
                    if (target == null || !target.isFile()) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("notFound", true);
                        call.resolve(err);
                        return;
                    }
                    if (target.length() > MAX_BINARY_FILE_BYTES) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "图片文件过大");
                        call.resolve(err);
                        return;
                    }
                    if (target.getName() != null) {
                        resolvedName = target.getName();
                    }
                    try (InputStream is = getContext().getContentResolver().openInputStream(target.getUri())) {
                        if (is != null) {
                            bytes = readStreamBytes(is);
                        }
                    }
                } else if ("path".equals(mode) && !folderPath.isEmpty()) {
                    File rootDir = resolvePathRoot(folderPath);
                    if (!rootDir.exists() || !rootDir.isDirectory()) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("notFound", true);
                        call.resolve(err);
                        return;
                    }
                    String rootCanonical = rootDir.getCanonicalPath();
                    File target = findRegularFileFlexible(rootDir, rel);
                    if (target == null || !target.exists() || !target.isFile()) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("notFound", true);
                        call.resolve(err);
                        return;
                    }
                    String targetCanonical = target.getCanonicalPath();
                    if (
                        !targetCanonical.equals(rootCanonical) &&
                        !targetCanonical.startsWith(rootCanonical + File.separator)
                    ) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("notFound", true);
                        call.resolve(err);
                        return;
                    }
                    if (target.length() > MAX_BINARY_FILE_BYTES) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "图片文件过大");
                        call.resolve(err);
                        return;
                    }
                    resolvedName = target.getName();
                    try (InputStream is = new FileInputStream(target)) {
                        bytes = readStreamBytes(is);
                    }
                } else {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("notFound", true);
                    call.resolve(err);
                    return;
                }

                if (bytes == null || bytes.length == 0) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("notFound", true);
                    call.resolve(err);
                    return;
                }

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                res.put("mimeType", guessMimeType(resolvedName));
                call.resolve(res);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "读取本地图片失败");
                call.resolve(err);
            }
        });
    }

    @PluginMethod
    public void listBinaryFiles(PluginCall call) {
        final String prefix = normalizeRelPath(call.getString("prefix", "images"));
        mediaExecutor.execute(() -> {
            try {
                List<BinaryFileMeta> list = listBinaryFilesInternal(prefix.isEmpty() ? "images" : prefix);
                JSArray arr = new JSArray();
                for (BinaryFileMeta item : list) {
                    JSObject obj = new JSObject();
                    obj.put("relPath", item.relPath);
                    obj.put("size", item.size);
                    obj.put("lastModified", item.lastModified);
                    arr.put(obj);
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("files", arr);
                call.resolve(res);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "列出本地图片失败");
                call.resolve(err);
            }
        });
    }

    public static List<BinaryFileMeta> listBinaryFilesSync(String prefix) {
        LocalStoragePlugin inst = activeInstance;
        if (inst == null) return Collections.emptyList();
        return inst.listBinaryFilesInternal(prefix);
    }

    public static byte[] readBinaryBytesSync(String rawPath) {
        LocalStoragePlugin inst = activeInstance;
        if (inst == null) return null;
        return inst.readBinaryBytesInternal(rawPath);
    }

    public static boolean writeBinaryBytesSync(String rawPath, byte[] bytes) {
        LocalStoragePlugin inst = activeInstance;
        if (inst == null || bytes == null) return false;
        return inst.writeBinaryBytesInternal(rawPath, bytes);
    }

    private List<BinaryFileMeta> listBinaryFilesInternal(String rawPrefix) {
        List<BinaryFileMeta> out = new ArrayList<>();
        String prefix = normalizeRelPath(rawPrefix);
        if (prefix.isEmpty()) prefix = "images";

        SharedPreferences prefs = getPrefs();
        String mode = prefs.getString(KEY_MODE, "");
        String folderPath = prefs.getString(KEY_FOLDER_PATH, "");
        String treeUri = prefs.getString(KEY_TREE_URI, "");

        try {
            if ("saf".equals(mode)) {
                DocumentFile root = resolveSafRoot(treeUri);
                if (root == null) return out;
                DocumentFile start = findSafDir(root, prefix, new HashMap<>());
                if (start == null || !start.isDirectory()) return out;
                walkSafBinaryDir(start, prefix, out, 0);
            } else if ("path".equals(mode) && !folderPath.isEmpty()) {
                File rootDir = resolvePathRoot(folderPath);
                if (!rootDir.exists() || !rootDir.isDirectory()) return out;
                File start = new File(rootDir, prefix);
                if (!start.exists() || !start.isDirectory()) return out;
                String rootCanonical = rootDir.getCanonicalPath();
                walkPathBinaryDir(start, prefix, rootCanonical, out, 0);
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private void walkSafBinaryDir(DocumentFile dir, String currentRel, List<BinaryFileMeta> out, int depth) {
        if (depth > 8 || dir == null) return;
        DocumentFile[] children = dir.listFiles();
        if (children == null) return;
        for (DocumentFile child : children) {
            String name = child.getName();
            if (name == null || name.isEmpty() || name.startsWith(".")) continue;
            String nextRel = currentRel.isEmpty() ? name : (currentRel + "/" + name);
            if (child.isDirectory()) {
                walkSafBinaryDir(child, nextRel, out, depth + 1);
            } else if (child.isFile()) {
                long len = child.length();
                if (len > 0 && len <= MAX_BINARY_FILE_BYTES) {
                    out.add(new BinaryFileMeta(nextRel, len, child.lastModified()));
                }
            }
        }
    }

    private void walkPathBinaryDir(File dir, String currentRel, String rootCanonical, List<BinaryFileMeta> out, int depth) {
        if (depth > 8 || dir == null) return;
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            String name = child.getName();
            if (name == null || name.isEmpty() || name.startsWith(".")) continue;
            try {
                String cPath = child.getCanonicalPath();
                if (!cPath.startsWith(rootCanonical + File.separator)) continue;
            } catch (IOException e) {
                continue;
            }
            String nextRel = currentRel.isEmpty() ? name : (currentRel + "/" + name);
            if (child.isDirectory()) {
                walkPathBinaryDir(child, nextRel, rootCanonical, out, depth + 1);
            } else if (child.isFile()) {
                long len = child.length();
                if (len > 0 && len <= MAX_BINARY_FILE_BYTES) {
                    out.add(new BinaryFileMeta(nextRel, len, child.lastModified()));
                }
            }
        }
    }

    private byte[] readBinaryBytesInternal(String rawPath) {
        String rel = normalizeRelPath(rawPath);
        if (rel.isEmpty()) return null;

        SharedPreferences prefs = getPrefs();
        String mode = prefs.getString(KEY_MODE, "");
        String folderPath = prefs.getString(KEY_FOLDER_PATH, "");
        String treeUri = prefs.getString(KEY_TREE_URI, "");

        try {
            if ("saf".equals(mode)) {
                DocumentFile root = resolveSafRoot(treeUri);
                if (root == null) return null;
                DocumentFile target = findSafFileFlexible(root, rel);
                if (target == null || !target.isFile() || target.length() > MAX_BINARY_FILE_BYTES) return null;
                try (InputStream is = getContext().getContentResolver().openInputStream(target.getUri())) {
                    return is != null ? readStreamBytes(is) : null;
                }
            } else if ("path".equals(mode) && !folderPath.isEmpty()) {
                File rootDir = resolvePathRoot(folderPath);
                if (!rootDir.exists() || !rootDir.isDirectory()) return null;
                String rootCanonical = rootDir.getCanonicalPath();
                File target = findRegularFileFlexible(rootDir, rel);
                if (target == null || !target.exists() || !target.isFile()) return null;
                String targetCanonical = target.getCanonicalPath();
                if (!targetCanonical.equals(rootCanonical) && !targetCanonical.startsWith(rootCanonical + File.separator)) {
                    return null;
                }
                if (target.length() > MAX_BINARY_FILE_BYTES) return null;
                try (InputStream is = new FileInputStream(target)) {
                    return readStreamBytes(is);
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private boolean writeBinaryBytesInternal(String rawPath, byte[] bytes) {
        String rel = normalizeRelPath(rawPath);
        if (rel.isEmpty() || bytes == null || bytes.length == 0 || bytes.length > MAX_BINARY_FILE_BYTES) {
            return false;
        }

        SharedPreferences prefs = getPrefs();
        String mode = prefs.getString(KEY_MODE, "");
        String folderPath = prefs.getString(KEY_FOLDER_PATH, "");
        String treeUri = prefs.getString(KEY_TREE_URI, "");

        try {
            if ("saf".equals(mode)) {
                DocumentFile root = resolveSafRoot(treeUri);
                if (root == null) return false;
                Map<String, DocumentFile> cache = new HashMap<>();
                cache.put("", root);
                writeSafBinaryFile(root, rel, bytes, cache);
                return true;
            } else if ("path".equals(mode) && !folderPath.isEmpty()) {
                File rootDir = resolvePathRoot(folderPath);
                if (!rootDir.exists() && !rootDir.mkdirs()) return false;
                String rootCanonical = rootDir.getCanonicalPath();
                File target = new File(rootDir, rel);
                String targetCanonical = target.getCanonicalPath();
                if (!targetCanonical.equals(rootCanonical) && !targetCanonical.startsWith(rootCanonical + File.separator)) {
                    return false;
                }
                File parent = target.getParentFile();
                if (parent != null && !parent.exists()) {
                    parent.mkdirs();
                }
                try (FileOutputStream fos = new FileOutputStream(target, false)) {
                    fos.write(bytes);
                    fos.flush();
                }
                return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    static boolean isReservedMediaDir(String name) {
        if (name == null) return false;
        return "images".equalsIgnoreCase(name)
            || "assets".equalsIgnoreCase(name)
            || "audio".equalsIgnoreCase(name)
            || "backups".equalsIgnoreCase(name);
    }

    static boolean isIgnoredTempFileName(String fileName) {
        if (fileName == null) return true;
        String trimmed = fileName.trim();
        if (trimmed.isEmpty()) return true;
        String lower = trimmed.toLowerCase(Locale.ROOT);
        if (trimmed.startsWith(".") || trimmed.startsWith("~$") || trimmed.startsWith("~")) {
            return true;
        }
        if (
            "desktop.ini".equals(lower) ||
            "thumbs.db".equals(lower) ||
            ".ds_store".equals(lower) ||
            "4913".equals(lower)
        ) {
            return true;
        }
        return (
            lower.endsWith(".tmp") ||
            lower.endsWith(".temp") ||
            lower.endsWith(".swp") ||
            lower.endsWith(".swo") ||
            lower.endsWith(".swx") ||
            lower.endsWith(".bak") ||
            lower.endsWith(".orig") ||
            lower.endsWith(".part") ||
            lower.endsWith(".crdownload") ||
            lower.endsWith(".wbk") ||
            lower.endsWith("~")
        );
    }

    private static String detectDocFormat(String fileName) {
        if (isIgnoredTempFileName(fileName)) return null;
        String lower = fileName.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "md";
        if (lower.endsWith(".txt")) return "txt";
        return null;
    }

    private static String guessMimeType(String fileName) {
        String lower = fileName.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".md")) return "text/markdown";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".bmp")) return "image/bmp";
        if (lower.endsWith(".avif")) return "image/avif";
        return "application/octet-stream";
    }

    private static File findRegularFileFlexible(File rootDir, String relPath) {
        File direct = new File(rootDir, relPath);
        if (direct.exists() && direct.isFile()) return direct;

        String[] parts = relPath.split("/");
        File current = rootDir;
        for (int i = 0; i < parts.length; i++) {
            String seg = parts[i];
            if (seg.isEmpty()) continue;
            File exact = new File(current, seg);
            if (exact.exists()) {
                current = exact;
                continue;
            }
            File[] children = current.listFiles();
            if (children == null) return null;
            File matched = null;
            for (File c : children) {
                if (seg.equalsIgnoreCase(c.getName())) {
                    matched = c;
                    break;
                }
            }
            if (matched == null) return null;
            current = matched;
        }
        return current.isFile() ? current : null;
    }

    private DocumentFile findSafFileFlexible(DocumentFile root, String relPath) {
        String[] parts = relPath.split("/");
        DocumentFile current = root;
        for (int i = 0; i < parts.length; i++) {
            String seg = parts[i];
            if (seg.isEmpty()) continue;
            DocumentFile next = current.findFile(seg);
            if (next == null) {
                DocumentFile[] children = current.listFiles();
                if (children != null) {
                    for (DocumentFile c : children) {
                        if (seg.equalsIgnoreCase(c.getName())) {
                            next = c;
                            break;
                        }
                    }
                }
            }
            if (next == null) return null;
            current = next;
        }
        return current.isFile() ? current : null;
    }

    private void writeSafBinaryFile(
        DocumentFile root,
        String relPath,
        byte[] bytes,
        Map<String, DocumentFile> cache
    ) throws IOException {
        int slash = relPath.lastIndexOf('/');
        String dirPart = slash >= 0 ? relPath.substring(0, slash) : "";
        String fileName = slash >= 0 ? relPath.substring(slash + 1) : relPath;
        DocumentFile parent = ensureSafDir(root, dirPart, cache);
        if (parent == null) {
            throw new IOException("无法创建子目录：" + dirPart);
        }

        DocumentFile target = parent.findFile(fileName);
        if (target == null) {
            // Use application/octet-stream so Android SAF preserves the exact image extension without doubling it
            target = parent.createFile("application/octet-stream", fileName);
            if (target == null) {
                target = parent.createFile(guessMimeType(fileName), fileName);
            }
        }
        if (target == null) {
            throw new IOException("无法创建图片文件：" + fileName);
        }

        OutputStream os = null;
        try {
            try {
                os = getContext().getContentResolver().openOutputStream(target.getUri(), "wt");
            } catch (IllegalArgumentException e) {
                try {
                    os = getContext().getContentResolver().openOutputStream(target.getUri(), "rwt");
                } catch (IllegalArgumentException e2) {
                    os = getContext().getContentResolver().openOutputStream(target.getUri(), "w");
                }
            }
            if (os == null) {
                throw new IOException("无法打开图片输出流：" + fileName);
            }
            os.write(bytes);
            os.flush();
        } finally {
            if (os != null) {
                try {
                    os.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    private static byte[] readStreamBytes(InputStream is) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = is.read(buf)) != -1) {
            baos.write(buf, 0, n);
        }
        return baos.toByteArray();
    }

    private DocumentFile ensureSafDir(
        DocumentFile root,
        String relDirPath,
        Map<String, DocumentFile> cache
    ) {
        if (relDirPath == null || relDirPath.isEmpty()) return root;
        DocumentFile cached = cache.get(relDirPath);
        if (cached != null && cached.exists()) return cached;

        String[] parts = relDirPath.split("/");
        DocumentFile current = root;
        StringBuilder pathBuilder = new StringBuilder();
        for (String seg : parts) {
            if (seg.isEmpty()) continue;
            if (pathBuilder.length() > 0) pathBuilder.append('/');
            pathBuilder.append(seg);
            String key = pathBuilder.toString();

            DocumentFile next = cache.get(key);
            if (next == null || !next.exists()) {
                next = current.findFile(seg);
                if (next == null || !next.isDirectory()) {
                    next = current.createDirectory(seg);
                }
                if (next == null) return null;
                cache.put(key, next);
            }
            current = next;
        }
        return current;
    }

    private DocumentFile findSafDir(
        DocumentFile root,
        String relDirPath,
        Map<String, DocumentFile> cache
    ) {
        if (relDirPath == null || relDirPath.isEmpty()) return root;
        DocumentFile cached = cache.get(relDirPath);
        if (cached != null && cached.exists()) return cached;

        String[] parts = relDirPath.split("/");
        DocumentFile current = root;
        StringBuilder pathBuilder = new StringBuilder();
        for (String seg : parts) {
            if (seg.isEmpty()) continue;
            if (pathBuilder.length() > 0) pathBuilder.append('/');
            pathBuilder.append(seg);
            String key = pathBuilder.toString();

            DocumentFile next = cache.get(key);
            if (next == null || !next.exists()) {
                next = current.findFile(seg);
                if (next == null || !next.isDirectory()) return null;
                cache.put(key, next);
            }
            current = next;
        }
        return current;
    }

    private void writeSafFile(
        DocumentFile root,
        String relPath,
        String content,
        Map<String, DocumentFile> cache
    ) throws IOException {
        int slash = relPath.lastIndexOf('/');
        String dirPart = slash >= 0 ? relPath.substring(0, slash) : "";
        String fileName = slash >= 0 ? relPath.substring(slash + 1) : relPath;
        DocumentFile parent = ensureSafDir(root, dirPart, cache);
        if (parent == null) {
            throw new IOException("无法创建子目录：" + dirPart);
        }

        DocumentFile target = parent.findFile(fileName);
        if (target == null) {
            target = parent.createFile(guessMimeType(fileName), fileName);
            if (target == null) {
                target = parent.createFile("application/octet-stream", fileName);
            }
        }
        if (target == null) {
            throw new IOException("无法创建文件：" + fileName);
        }

        byte[] bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
        OutputStream os = null;
        try {
            try {
                os = getContext().getContentResolver().openOutputStream(target.getUri(), "wt");
            } catch (IllegalArgumentException e) {
                try {
                    os = getContext().getContentResolver().openOutputStream(target.getUri(), "rwt");
                } catch (IllegalArgumentException e2) {
                    os = getContext().getContentResolver().openOutputStream(target.getUri(), "w");
                }
            }
            if (os == null) {
                throw new IOException("无法打开文件输出流：" + fileName);
            }
            os.write(bytes);
            os.flush();
        } finally {
            if (os != null) {
                try {
                    os.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    private void deleteSafFile(
        DocumentFile root,
        String relPath,
        Map<String, DocumentFile> cache
    ) {
        int slash = relPath.lastIndexOf('/');
        String dirPart = slash >= 0 ? relPath.substring(0, slash) : "";
        String fileName = slash >= 0 ? relPath.substring(slash + 1) : relPath;
        DocumentFile parent = findSafDir(root, dirPart, cache);
        if (parent == null) return;
        DocumentFile target = parent.findFile(fileName);
        if (target != null && target.isFile()) {
            target.delete();
        }
    }

    private void rmdirSafIfEmpty(
        DocumentFile root,
        String relDirPath,
        Map<String, DocumentFile> cache
    ) {
        DocumentFile dir = findSafDir(root, relDirPath, cache);
        if (dir == null || dir == root || !dir.isDirectory()) return;
        DocumentFile[] children = dir.listFiles();
        if (children == null || children.length == 0) {
            dir.delete();
            cache.remove(relDirPath);
        }
    }

    private String readSafText(DocumentFile file) {
        try (InputStream is = getContext().getContentResolver().openInputStream(file.getUri())) {
            if (is == null) return "";
            return readStreamUtf8(is);
        } catch (Exception e) {
            return "";
        }
    }

    private static String readRegularFileText(File file) {
        try (InputStream is = new FileInputStream(file)) {
            return readStreamUtf8(is);
        } catch (Exception e) {
            return "";
        }
    }

    private static String readStreamUtf8(InputStream is) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) != -1) {
            baos.write(buf, 0, n);
        }
        byte[] rawBytes = baos.toByteArray();
        if (rawBytes.length == 0) {
            return "";
        }
        if (rawBytes.length >= 3
                && (rawBytes[0] & 0xFF) == 0xEF
                && (rawBytes[1] & 0xFF) == 0xBB
                && (rawBytes[2] & 0xFF) == 0xBF) {
            return new String(rawBytes, 3, rawBytes.length - 3, StandardCharsets.UTF_8);
        }
        if (rawBytes.length >= 2
                && (rawBytes[0] & 0xFF) == 0xFF
                && (rawBytes[1] & 0xFF) == 0xFE) {
            return new String(rawBytes, 2, rawBytes.length - 2, StandardCharsets.UTF_16LE);
        }
        if (rawBytes.length >= 2
                && (rawBytes[0] & 0xFF) == 0xFE
                && (rawBytes[1] & 0xFF) == 0xFF) {
            return new String(rawBytes, 2, rawBytes.length - 2, StandardCharsets.UTF_16BE);
        }
        try {
            CharsetDecoder utf8Decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
            String text = utf8Decoder.decode(ByteBuffer.wrap(rawBytes)).toString();
            if (!text.isEmpty() && text.charAt(0) == '\\uFEFF') {
                return text.substring(1);
            }
            return text;
        } catch (CharacterCodingException ignored) {
            try {
                return new String(rawBytes, Charset.forName("GB18030"));
            } catch (Exception ignored2) {
                try {
                    return new String(rawBytes, Charset.forName("GBK"));
                } catch (Exception ignored3) {
                    return new String(rawBytes, StandardCharsets.UTF_8);
                }
            }
        }
    }
}
`;

  const mainActivityJava = `package com.feiread.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Rect;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.ActionMode;
import android.view.KeyEvent;
import android.view.Menu;
import android.view.MenuInflater;
import android.view.MotionEvent;
import android.view.View;
import android.webkit.PermissionRequest;
import android.webkit.WebView;
import android.widget.PopupMenu;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends BridgeActivity {
    private static final int MAX_EXTERNAL_IMPORT_BYTES = 60 * 1024 * 1024;
    private final ExecutorService importExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean nativePressActive = false;
    private float nativePressRawX = 0f;
    private float nativePressRawY = 0f;
    private long lastTouchMoveDispatchMs = 0L;
    private float lastTouchMoveCssX = -1f;
    private float lastTouchMoveCssY = -1f;

    private float[] rawToWebViewCss(float rawX, float rawY) {
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) density = 1f;
        float cssX = rawX / density;
        float cssY = rawY / density;
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            int[] loc = new int[2];
            webView.getLocationOnScreen(loc);
            cssX = (rawX - loc[0]) / density;
            cssY = (rawY - loc[1]) / density;
        }
        return new float[]{cssX, cssY};
    }

    private final Runnable nativeLongPressRunnable = new Runnable() {
        @Override
        public void run() {
            if (!nativePressActive) return;
            nativePressActive = false;
            if (!ReaderNativePlugin.inputPasteTrackingEnabled) return;
            float[] css = rawToWebViewCss(nativePressRawX, nativePressRawY);
            ReaderNativePlugin.dispatchNativeLongPress(css[0], css[1]);
        }
    };

    private void cancelNativeLongPress() {
        nativePressActive = false;
        mainHandler.removeCallbacks(nativeLongPressRunnable);
    }
    private final class SilentActionMode extends ActionMode {
        private final ActionMode.Callback callback;
        private final Menu emptyMenu;
        private boolean finished = false;

        SilentActionMode(ActionMode.Callback callback) {
            this.callback = callback;
            View anchor = getWindow() != null ? getWindow().getDecorView() : new View(MainActivity.this);
            this.emptyMenu = new PopupMenu(MainActivity.this, anchor).getMenu();
        }

        @Override
        public void setTitle(CharSequence title) {}

        @Override
        public void setTitle(int resId) {}

        @Override
        public void setSubtitle(CharSequence subtitle) {}

        @Override
        public void setSubtitle(int resId) {}

        @Override
        public void setCustomView(View view) {}

        @Override
        public void invalidate() {
            emptyMenu.clear();
        }

        @Override
        public void finish() {
            if (finished) return;
            finished = true;
            if (callback != null) {
                try {
                    callback.onDestroyActionMode(this);
                } catch (Exception ignored) {
                }
            }
        }

        @Override
        public Menu getMenu() {
            return emptyMenu;
        }

        @Override
        public CharSequence getTitle() {
            return "";
        }

        @Override
        public CharSequence getSubtitle() {
            return "";
        }

        @Override
        public View getCustomView() {
            return null;
        }

        @Override
        public MenuInflater getMenuInflater() {
            return MainActivity.this.getMenuInflater();
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WebDavPlugin.class);
        registerPlugin(LanServerPlugin.class);
        registerPlugin(LanWebDavPlugin.class);
        registerPlugin(WifiSyncPlugin.class);
        registerPlugin(ReaderNativePlugin.class);
        registerPlugin(LocalStoragePlugin.class);
        registerPlugin(SecureSecretPlugin.class);
        registerPlugin(AudioPlayerPlugin.class);
        super.onCreate(savedInstanceState);
        installSystemBackHandler();
        installAudioPermissionWebChromeClient();
        applySystemBarAndCutoutInsets();
        handleIncomingImportIntent(getIntent());
    }

    private void installSystemBackHandler() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (ReaderNativePlugin.dispatchSystemBack()) {
                    return;
                }
                moveTaskToBack(true);
            }
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingImportIntent(intent);
    }

    private String queryDisplayName(Uri uri) {
        if (uri == null) return "";
        try (Cursor cursor = getContentResolver().query(
            uri,
            new String[]{ OpenableColumns.DISPLAY_NAME },
            null,
            null,
            null
        )) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null && !name.trim().isEmpty()) {
                        return name.trim();
                    }
                }
            }
        } catch (Exception ignored) {
        }
        String last = uri.getLastPathSegment();
        if (last != null) {
            int slash = last.lastIndexOf('/');
            if (slash >= 0 && slash + 1 < last.length()) {
                last = last.substring(slash + 1);
            }
            int colon = last.lastIndexOf(':');
            if (colon >= 0 && colon + 1 < last.length()) {
                last = last.substring(colon + 1);
            }
            return last.trim();
        }
        return "";
    }

    private void handleIncomingImportIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (action == null) return;

        List<Uri> uris = new ArrayList<>();
        String sharedPlainText = null;
        String sharedSubject = intent.getStringExtra(Intent.EXTRA_SUBJECT);

        if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            if (data != null) uris.add(data);
        } else if (Intent.ACTION_SEND.equals(action)) {
            Uri stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (stream != null) {
                uris.add(stream);
            } else {
                String txt = intent.getStringExtra(Intent.EXTRA_TEXT);
                if (txt != null && !txt.trim().isEmpty()) {
                    sharedPlainText = txt;
                }
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (streams != null) {
                for (Uri u : streams) {
                    if (u != null) uris.add(u);
                }
            }
        } else {
            return;
        }

        // Prevent re-importing on activity recreation/rotation
        intent.setAction(null);

        if (uris.isEmpty() && sharedPlainText != null) {
            String name = (sharedSubject != null && !sharedSubject.trim().isEmpty())
                ? sharedSubject.trim() + ".txt"
                : "分享文本.txt";
            ReaderNativePlugin.enqueueExternalImportFile(name, "text/plain", null, sharedPlainText);
            return;
        }

        if (uris.isEmpty()) return;

        final ContentResolver resolver = getContentResolver();
        final String fallbackMime = intent.getType() != null ? intent.getType() : "";

        importExecutor.execute(() -> {
            for (Uri uri : uris) {
                try {
                    String displayName = queryDisplayName(uri);
                    String mime = resolver.getType(uri);
                    if (mime == null || mime.isEmpty()) mime = fallbackMime;
                    try (InputStream is = resolver.openInputStream(uri)) {
                        if (is == null) continue;
                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        byte[] buf = new byte[16384];
                        int total = 0;
                        int read;
                        boolean exceeded = false;
                        while ((read = is.read(buf)) != -1) {
                            total += read;
                            if (total > MAX_EXTERNAL_IMPORT_BYTES) {
                                exceeded = true;
                                break;
                            }
                            baos.write(buf, 0, read);
                        }
                        if (exceeded || total == 0) continue;
                        String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                        ReaderNativePlugin.enqueueExternalImportFile(displayName, mime, b64, null);
                    }
                } catch (Exception ignored) {
                }
            }
        });
    }

    private void installAudioPermissionWebChromeClient() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                if (request == null) return;
                String[] resources = request.getResources();
                boolean asksAudio = false;
                boolean asksVideo = false;
                if (resources != null) {
                    for (String res : resources) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                            asksAudio = true;
                        } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                            asksVideo = true;
                        }
                    }
                }
                if (
                    asksAudio &&
                    !asksVideo &&
                    ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED
                ) {
                    runOnUiThread(() -> {
                        try {
                            request.grant(resources);
                        } catch (Exception ignored) {
                        }
                    });
                    return;
                }
                super.onPermissionRequest(request);
            }
        });
    }

    @Override
    public ActionMode onWindowStartingActionMode(ActionMode.Callback callback) {
        return createSilentActionMode(callback);
    }

    @Override
    public ActionMode onWindowStartingActionMode(ActionMode.Callback callback, int type) {
        return createSilentActionMode(callback);
    }

    private ActionMode createSilentActionMode(ActionMode.Callback callback) {
        if (callback == null) return null;
        SilentActionMode mode = new SilentActionMode(callback);
        try {
            callback.onCreateActionMode(mode, mode.getMenu());
        } catch (Exception ignored) {
        }
        mode.getMenu().clear();
        ReaderNativePlugin.dispatchInputActionMode();
        return mode;
    }

    @Override
    public void onActionModeStarted(ActionMode mode) {
        super.onActionModeStarted(mode);
        if (mode != null && !(mode instanceof SilentActionMode)) {
            try {
                mode.getMenu().clear();
            } catch (Exception ignored) {
            }
            ReaderNativePlugin.dispatchInputActionMode();
        }
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (ev != null) {
            int action = ev.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                float[] css = rawToWebViewCss(ev.getRawX(), ev.getRawY());
                lastTouchMoveDispatchMs = System.currentTimeMillis();
                lastTouchMoveCssX = css[0];
                lastTouchMoveCssY = css[1];
                ReaderNativePlugin.dispatchTouchState(true, css[0], css[1], true);
                cancelNativeLongPress();
                if (ReaderNativePlugin.inputPasteTrackingEnabled) {
                    nativePressActive = true;
                    nativePressRawX = ev.getRawX();
                    nativePressRawY = ev.getRawY();
                    mainHandler.postDelayed(nativeLongPressRunnable, 380L);
                }
            } else if (action == MotionEvent.ACTION_POINTER_DOWN) {
                cancelNativeLongPress();
            } else if (action == MotionEvent.ACTION_MOVE) {
                if (nativePressActive) {
                    float density = getResources().getDisplayMetrics().density;
                    float slopPx = Math.max(24f * (density > 0f ? density : 1f), 24f);
                    float dx = ev.getRawX() - nativePressRawX;
                    float dy = ev.getRawY() - nativePressRawY;
                    if (dx * dx + dy * dy > slopPx * slopPx) {
                        cancelNativeLongPress();
                    }
                }
                if (ReaderNativePlugin.touchStateTrackingEnabled && ev.getPointerCount() == 1) {
                    long nowMs = System.currentTimeMillis();
                    if (nowMs - lastTouchMoveDispatchMs >= 24L) {
                        float[] css = rawToWebViewCss(ev.getRawX(), ev.getRawY());
                        float dCssX = css[0] - lastTouchMoveCssX;
                        float dCssY = css[1] - lastTouchMoveCssY;
                        if (dCssX * dCssX + dCssY * dCssY >= 9f) {
                            lastTouchMoveDispatchMs = nowMs;
                            lastTouchMoveCssX = css[0];
                            lastTouchMoveCssY = css[1];
                            ReaderNativePlugin.dispatchTouchMove(css[0], css[1]);
                        }
                    }
                }
            } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                cancelNativeLongPress();
                float[] css = rawToWebViewCss(ev.getRawX(), ev.getRawY());
                ReaderNativePlugin.dispatchTouchState(false, css[0], css[1], true);
            }
        }
        return super.dispatchTouchEvent(ev);
    }

    @Override
    public void onPause() {
        cancelNativeLongPress();
        ReaderNativePlugin.dispatchTouchState(false);
        super.onPause();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event != null) {
            int code = event.getKeyCode();
            if (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN) {
                if (ReaderNativePlugin.volumeKeyInterceptEnabled) {
                    if (event.getAction() == KeyEvent.ACTION_DOWN) {
                        ReaderNativePlugin.dispatchVolumeKey(
                            code == KeyEvent.KEYCODE_VOLUME_UP ? "up" : "down"
                        );
                    }
                    return true;
                }
                if (ReaderNativePlugin.silentVolumeKeyEnabled) {
                    if (event.getAction() == KeyEvent.ACTION_DOWN) {
                        try {
                            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                            if (am != null) {
                                am.adjustStreamVolume(
                                    AudioManager.STREAM_MUSIC,
                                    code == KeyEvent.KEYCODE_VOLUME_UP
                                        ? AudioManager.ADJUST_RAISE
                                        : AudioManager.ADJUST_LOWER,
                                    0
                                );
                            }
                        } catch (Exception ignored) {
                        }
                    }
                    return true;
                }
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applySystemBarAppearance(newConfig);
    }

    private void updateBottomToolbarGestureExclusion(View content) {
        if (content == null) return;
        int w = content.getWidth();
        int h = content.getHeight();
        if (w <= 0 || h <= 0) return;
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) density = 1f;
        int toolbarHeightPx = Math.round(84f * density);
        int cornerWidthPx = Math.round(96f * density);
        int bottom = Math.max(0, h - content.getPaddingBottom());
        int top = Math.max(0, bottom - toolbarHeightPx);
        int leftStart = Math.max(0, content.getPaddingLeft());
        int leftEnd = Math.min(w, leftStart + cornerWidthPx);
        int rightEnd = Math.max(0, w - content.getPaddingRight());
        int rightStart = Math.max(0, rightEnd - cornerWidthPx);
        if (bottom > top && leftEnd > leftStart && rightEnd > rightStart) {
            ViewCompat.setSystemGestureExclusionRects(
                content,
                Arrays.asList(
                    new Rect(leftStart, top, leftEnd, bottom),
                    new Rect(rightStart, top, rightEnd, bottom)
                )
            );
        }
        View webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            int wvW = webView.getWidth();
            int wvH = webView.getHeight();
            if (wvW > 0 && wvH > 0) {
                int wvTop = Math.max(0, wvH - toolbarHeightPx);
                int wvLeftEnd = Math.min(wvW, cornerWidthPx);
                int wvRightStart = Math.max(0, wvW - cornerWidthPx);
                if (wvH > wvTop && wvLeftEnd > 0 && wvW > wvRightStart) {
                    ViewCompat.setSystemGestureExclusionRects(
                        webView,
                        Arrays.asList(
                            new Rect(0, wvTop, wvLeftEnd, wvH),
                            new Rect(wvRightStart, wvTop, wvW, wvH)
                        )
                    );
                }
            }
        }
    }

    private void applySystemBarAndCutoutInsets() {
        View content = findViewById(android.R.id.content);
        if (content == null) return;
        applySystemBarAppearance(getResources().getConfiguration());
        content.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) ->
            updateBottomToolbarGestureExclusion(v)
        );
        ViewCompat.setOnApplyWindowInsetsListener(content, (v, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            v.post(() -> updateBottomToolbarGestureExclusion(v));
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(content);
    }

    private void applySystemBarAppearance(Configuration config) {
        boolean isNight = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int bgColor = isNight ? 0xFF1A1A1A : 0xFFFFFFFF;
        View content = findViewById(android.R.id.content);
        if (content != null) {
            content.setBackgroundColor(bgColor);
        }
        getWindow().getDecorView().setBackgroundColor(bgColor);
        WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(
            getWindow(),
            getWindow().getDecorView()
        );
        controller.setAppearanceLightStatusBars(!isNight);
        controller.setAppearanceLightNavigationBars(!isNight);
    }
}
`;

  const wifiSyncPluginJava = `package com.feiread.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.PowerManager;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "WifiSyncNative")
public class WifiSyncPlugin extends Plugin {
    private static final int DEFAULT_SYNC_PORT = 48765;
    private static final int DISCOVERY_UDP_PORT = 48766;
    private static final int MAX_RPC_BODY_BYTES = 80 * 1024 * 1024;
    private static final int MAX_GUNZIP_BYTES = 120 * 1024 * 1024;
    private static final int GZIP_MIN_BYTES = 1024;
    private static final int INLINE_DOC_MAX_BYTES = 256 * 1024;
    private static final int GCM_IV_LEN = 12;
    private static final int GCM_TAG_BITS = 128;
    private static final int WIFI_PROTOCOL_VERSION = 2;
    private static final int WIFI_PBKDF2_ITERS = 100_000;
    private static final String WIFI_PBKDF2_SALT = "fei-wifi-auth-v2-salt";

    private static class ServerChallenge {
        final long expiresAt;
        final KeyPair serverKeyPair;
        final String serverPubKeyB64;

        ServerChallenge(long expiresAt, KeyPair serverKeyPair, String serverPubKeyB64) {
            this.expiresAt = expiresAt;
            this.serverKeyPair = serverKeyPair;
            this.serverPubKeyB64 = serverPubKeyB64;
        }
    }

    private static class ServerSession {
        final byte[] sessionKey;
        final long expiresAt;

        ServerSession(byte[] sessionKey, long expiresAt) {
            this.sessionKey = sessionKey;
            this.expiresAt = expiresAt;
        }
    }

    private static class PooledConn {
        final Socket socket;
        final InputStream in;
        final OutputStream out;

        PooledConn(Socket socket) throws IOException {
            this.socket = socket;
            this.in = new BufferedInputStream(socket.getInputStream(), 65536);
            this.out = new BufferedOutputStream(socket.getOutputStream(), 65536);
        }

        void closeQuietly() {
            try { socket.close(); } catch (Exception ignored) {}
        }
    }

    private static class ClientSession {
        final String host;
        final int port;
        final String token;
        final byte[] sessionKey;
        final String peerName;
        final boolean supportsGzip;
        final boolean supportsDocBinaryV2;
        final ArrayDeque<PooledConn> connPool = new ArrayDeque<>();

        ClientSession(
            String host,
            int port,
            String token,
            byte[] sessionKey,
            String peerName,
            boolean supportsGzip,
            boolean supportsDocBinaryV2
        ) {
            this.host = host;
            this.port = port;
            this.token = token;
            this.sessionKey = sessionKey;
            this.peerName = peerName;
            this.supportsGzip = supportsGzip;
            this.supportsDocBinaryV2 = supportsDocBinaryV2;
        }

        PooledConn borrowConn() {
            synchronized (connPool) {
                while (!connPool.isEmpty()) {
                    PooledConn c = connPool.pollFirst();
                    if (c != null && !c.socket.isClosed() && c.socket.isConnected()) {
                        return c;
                    }
                    if (c != null) c.closeQuietly();
                }
            }
            return null;
        }

        void returnConn(PooledConn c) {
            if (c == null) return;
            synchronized (connPool) {
                if (connPool.size() < 4 && !c.socket.isClosed() && c.socket.isConnected()) {
                    connPool.offerFirst(c);
                    return;
                }
            }
            c.closeQuietly();
        }

        void closeAll() {
            synchronized (connPool) {
                while (!connPool.isEmpty()) {
                    PooledConn c = connPool.pollFirst();
                    if (c != null) c.closeQuietly();
                }
            }
        }
    }

    private static class PendingJsRequest {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile boolean ok = false;
        volatile String payloadJson = "{}";
    }

    private static class DiscoveredPeer {
        final String id;
        final String name;
        final String ip;
        final int port;
        final String stateHash;
        volatile long lastSeenAt;

        DiscoveredPeer(String id, String name, String ip, int port, String stateHash, long lastSeenAt) {
            this.id = id;
            this.name = name;
            this.ip = ip;
            this.port = port;
            this.stateHash = stateHash != null ? stateHash : "";
            this.lastSeenAt = lastSeenAt;
        }
    }

    private final ExecutorService serverPool = Executors.newCachedThreadPool();
    private final ExecutorService clientPool = Executors.newFixedThreadPool(4);
    private final SecureRandom secureRandom = new SecureRandom();
    private final String instanceId = UUID.randomUUID().toString().replace("-", "").substring(0, 12);

    private final Map<String, ServerChallenge> serverChallenges = new ConcurrentHashMap<>();
    private final Map<String, ServerSession> serverSessions = new ConcurrentHashMap<>();
    private final Map<String, long[]> failedAuthByIp = new ConcurrentHashMap<>();
    private final Map<String, PendingJsRequest> pendingJsRequests = new ConcurrentHashMap<>();
    private final Map<String, ClientSession> clientSessions = new ConcurrentHashMap<>();
    private final Map<String, DiscoveredPeer> discoveredPeers = new ConcurrentHashMap<>();

    private static final String NSD_SERVICE_TYPE = "_feiread._tcp.";
    private static final String PREFS_NAME = "FeiReadWifiSyncPrefs";
    private static final String PREF_RECENT_PEER_IPS = "recent_peer_ips";

    private volatile ServerSocket serverSocket;
    private volatile DatagramSocket discoverySocket;
    private volatile WifiManager.MulticastLock multicastLock;
    private volatile PowerManager.WakeLock syncWakeLock;
    private volatile WifiManager.WifiLock syncWifiLock;
    private volatile NsdManager nsdManager;
    private volatile NsdManager.RegistrationListener nsdRegListener;
    private volatile NsdManager.DiscoveryListener nsdDiscListener;
    private volatile String registeredNsdName = "";
    private volatile boolean running = false;
    private volatile int activePort = DEFAULT_SYNC_PORT;
    private volatile String activeIp = "";
    private volatile String activePassword = "";
    private volatile byte[] activeAuthKeyBytes = null;
    private volatile String cachedClientPassword = "";
    private volatile byte[] cachedClientAuthKeyBytes = null;
    private volatile String activeDeviceName = "";
    private volatile String activeStateHash = "";

    @PluginMethod
    public void startServer(PluginCall call) {
        String password = call.getString("password", "");
        String trimmedPassword = password != null ? password.trim() : "";
        if (trimmedPassword.isEmpty()) {
            call.reject("请先在设置中配置加密密码后，再使用 Wi-Fi 同步");
            return;
        }
        int preferredPort = call.getInt("port", DEFAULT_SYNC_PORT);
        String customName = call.getString("deviceName", "");
        String resolvedName = (customName != null && !customName.trim().isEmpty())
            ? customName.trim()
            : buildDefaultDeviceName();
        String stateHash = call.getString("stateHash", "");

        if (!trimmedPassword.equals(this.activePassword) || this.activeAuthKeyBytes == null) {
            try {
                this.activeAuthKeyBytes = deriveWifiAuthKey(trimmedPassword);
            } catch (Exception e) {
                call.reject("初始化 Wi-Fi 同步密钥失败");
                return;
            }
        }
        this.activePassword = trimmedPassword;
        this.activeDeviceName = resolvedName;
        this.activeStateHash = stateHash != null ? stateHash : "";

        if (running && serverSocket != null && !serverSocket.isClosed()) {
            triggerImmediateBeacon();
            JSObject res = new JSObject();
            res.put("running", true);
            res.put("ip", activeIp);
            res.put("port", activePort);
            res.put("deviceName", activeDeviceName);
            res.put("instanceId", instanceId);
            call.resolve(res);
            return;
        }

        String ip = resolveLanIpv4();
        if (ip == null || ip.isEmpty()) {
            call.reject("未检测到局域网 Wi-Fi，请确认设备已连接 Wi-Fi");
            return;
        }

        ServerSocket sock = null;
        int boundPort = preferredPort;
        for (int p = preferredPort; p <= preferredPort + 10; p++) {
            try {
                sock = new ServerSocket(p);
                boundPort = p;
                break;
            } catch (IOException ignored) {
            }
        }
        if (sock == null) {
            call.reject("无法启动 Wi-Fi 同步端口，请重试");
            return;
        }

        this.serverSocket = sock;
        this.activePort = boundPort;
        this.activeIp = ip;
        this.running = true;
        this.serverChallenges.clear();
        this.serverSessions.clear();
        this.failedAuthByIp.clear();
        this.discoveredPeers.clear();

        final ServerSocket listening = sock;
        serverPool.execute(() -> {
            while (running && !listening.isClosed()) {
                try {
                    Socket client = listening.accept();
                    serverPool.execute(() -> handleServerConnection(client));
                } catch (IOException e) {
                    if (!running) break;
                }
            }
        });

        startUdpDiscovery();
        startNsdDiscovery();

        JSObject res = new JSObject();
        res.put("running", true);
        res.put("ip", activeIp);
        res.put("port", activePort);
        res.put("deviceName", activeDeviceName);
        res.put("instanceId", instanceId);
        call.resolve(res);
    }

    @PluginMethod
    public void stopServer(PluginCall call) {
        stopInternal();
        JSObject res = new JSObject();
        res.put("running", false);
        call.resolve(res);
    }

    @PluginMethod
    public void updateStateHash(PluginCall call) {
        String nextHash = call.getString("stateHash", "");
        String normalized = nextHash != null ? nextHash : "";
        boolean changed = !normalized.equals(this.activeStateHash);
        this.activeStateHash = normalized;
        if (changed && running) {
            triggerImmediateBeacon();
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void resolveServerRequest(PluginCall call) {
        String reqId = call.getString("reqId", "");
        boolean ok = Boolean.TRUE.equals(call.getBoolean("ok", true));
        String payloadJson = call.getString("payloadJson", "{}");
        PendingJsRequest pending = pendingJsRequests.remove(reqId);
        if (pending != null) {
            pending.ok = ok;
            pending.payloadJson = payloadJson != null ? payloadJson : "{}";
            pending.latch.countDown();
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void peerConnect(PluginCall call) {
        final String host = call.getString("host", "").trim();
        final int port = call.getInt("port", DEFAULT_SYNC_PORT);
        final String password = call.getString("password", "");
        if (host.isEmpty() || password == null || password.isEmpty()) {
            call.reject("缺少对方设备地址或加密密码");
            return;
        }

        clientPool.execute(() -> {
            try {
                // Step 1: GET /wifi-sync/challenge (direct raw TCP socket bypasses Android cleartext & HTTP proxy blocks)
                HttpResult chRes = httpRequest("GET", host, port, "/wifi-sync/challenge", null, null, 8000);
                if (chRes.status == 429) {
                    call.reject("密码错误次数过多，对方设备已暂时锁定，请 1 分钟后再试");
                    return;
                }
                if (chRes.status != 200) {
                    call.reject("无法连接对方设备（HTTP " + chRes.status + "），请确认对方处于目录界面");
                    return;
                }
                JSONObject chObj = new JSONObject(new String(chRes.body, StandardCharsets.UTF_8));
                String serverNonce = chObj.optString("serverNonce", "");
                String serverPubKeyB64 = chObj.optString("serverPubKey", "");
                int peerProtocolVersion = chObj.optInt("protocolVersion", 1);
                String peerName = chObj.optString("deviceName", host);
                boolean peerSupportsGzip = chObj.optBoolean("gzip", false);
                boolean peerSupportsDocBinaryV2 = chObj.optBoolean("docBinaryV2", false);
                if (peerProtocolVersion < WIFI_PROTOCOL_VERSION || serverPubKeyB64.isEmpty()) {
                    call.reject("对方设备的飞读版本较旧，请将两端都更新到最新版本后再同步");
                    return;
                }
                if (serverNonce.isEmpty()) {
                    call.reject("对方设备握手协议异常");
                    return;
                }

                // Step 2: Ephemeral ECDH P-256 + cached PBKDF2-HMAC-SHA256 mutual auth (Forward Secrecy)
                String clientNonce = randomHex(16);
                KeyPair clientKeyPair = generateEcdhKeyPair();
                String clientPubKeyB64 = Base64.encodeToString(clientKeyPair.getPublic().getEncoded(), Base64.NO_WRAP);
                byte[] authKey = getOrDeriveClientAuthKey(password.trim());
                String clientProof = hmacSha256Hex(
                    authKey,
                    "client:v2:" + serverNonce + ":" + clientNonce + ":" + serverPubKeyB64 + ":" + clientPubKeyB64
                );

                JSONObject authReq = new JSONObject();
                authReq.put("serverNonce", serverNonce);
                authReq.put("clientNonce", clientNonce);
                authReq.put("clientPubKey", clientPubKeyB64);
                authReq.put("clientProof", clientProof);
                authReq.put("protocolVersion", WIFI_PROTOCOL_VERSION);

                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Type", "application/json; charset=utf-8");
                HttpResult authRes = httpRequest(
                    "POST",
                    host,
                    port,
                    "/wifi-sync/auth",
                    headers,
                    authReq.toString().getBytes(StandardCharsets.UTF_8),
                    8000
                );
                if (authRes.status == 429) {
                    call.reject("密码错误次数过多，对方设备已锁定 1 分钟");
                    return;
                }
                if (authRes.status == 426) {
                    call.reject("对方设备的飞读版本不一致，请将两端都更新到最新版本后再同步");
                    return;
                }
                if (authRes.status == 401) {
                    call.reject("加密密码不一致，请确认两台设备设置了相同的加密密码");
                    return;
                }
                if (authRes.status != 200) {
                    call.reject("身份验证失败（HTTP " + authRes.status + "）");
                    return;
                }

                JSONObject authObj = new JSONObject(new String(authRes.body, StandardCharsets.UTF_8));
                String token = authObj.optString("token", "");
                String serverProof = authObj.optString("serverProof", "");
                String expectedServerProof = hmacSha256Hex(
                    authKey,
                    "server:v2:" + serverNonce + ":" + clientNonce + ":" + serverPubKeyB64 + ":" + clientPubKeyB64
                );
                if (token.isEmpty() || !constantTimeEquals(expectedServerProof, serverProof.toLowerCase(Locale.ROOT))) {
                    call.reject("对方设备双向身份校验失败，已中止连接");
                    return;
                }

                byte[] ecdhSecret = computeEcdhSharedSecret(clientKeyPair, serverPubKeyB64);
                String authKeyFingerprint = toHex(sha256Bytes(authKey));
                byte[] sessionKey = hmacSha256Raw(
                    ecdhSecret,
                    "session:v2:" + authKeyFingerprint + ":" + serverNonce + ":" + clientNonce
                );
                String sessionId = randomHex(12);
                clientSessions.put(
                    sessionId,
                    new ClientSession(host, port, token, sessionKey, peerName, peerSupportsGzip, peerSupportsDocBinaryV2)
                );
                updateSyncPowerLocks();
                rememberPeerIp(host);

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("sessionId", sessionId);
                out.put("deviceName", peerName);
                out.put("supportsDocBinaryV2", peerSupportsDocBinaryV2);
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "连接对方设备失败");
            }
        });
    }

    @PluginMethod
    public void peerRpc(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        final String action = call.getString("action", "");
        final String payloadJson = call.getString("payloadJson", "{}");
        final ClientSession session = clientSessions.get(sessionId);
        if (session == null) {
            call.reject("同步会话已失效");
            return;
        }

        clientPool.execute(() -> {
            try {
                JSONObject env = new JSONObject();
                env.put("action", action);
                env.put("payload", payloadJson != null ? payloadJson : "{}");
                byte[] rawBytes = env.toString().getBytes(StandardCharsets.UTF_8);
                boolean reqGzipped = false;
                byte[] toEncrypt = rawBytes;
                if (session.supportsGzip && rawBytes.length >= GZIP_MIN_BYTES) {
                    byte[] gz = gzipBytes(rawBytes);
                    if (gz.length < rawBytes.length) {
                        toEncrypt = gz;
                        reqGzipped = true;
                    }
                }
                byte[] encrypted = encryptAesGcm(session.sessionKey, toEncrypt);

                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Type", "application/octet-stream");
                headers.put("X-Wifi-Token", session.token);
                if (reqGzipped) {
                    headers.put("X-Wifi-Encoding", "gzip");
                }
                if (session.supportsGzip) {
                    headers.put("X-Wifi-Accept-Encoding", "gzip");
                }

                HttpResult res = httpRequestPooled(
                    session,
                    "POST",
                    "/wifi-sync/rpc",
                    headers,
                    encrypted,
                    120_000
                );
                if (res.status != 200) {
                    call.reject("同步通信失败（HTTP " + res.status + "）");
                    return;
                }
                byte[] plain = decryptAesGcm(session.sessionKey, res.body);
                if ("gzip".equalsIgnoreCase(res.encoding)) {
                    plain = gunzipBytes(plain);
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("payloadJson", new String(plain, StandardCharsets.UTF_8));
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "同步数据通信失败");
            }
        });
    }

    @PluginMethod
    public void stageDocChunk(PluginCall call) {
        final String transferId = sanitizeCacheKey(call.getString("transferId", ""));
        final String chunk = call.getString("chunk", "");
        final boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
        if (transferId.isEmpty()) {
            call.reject("missing transferId");
            return;
        }
        clientPool.execute(() -> {
            try {
                File f = new File(ensureWifiDocCacheDir(), "stage_" + transferId + ".txt");
                try (FileOutputStream fos = new FileOutputStream(f, append)) {
                    if (chunk != null && !chunk.isEmpty()) {
                        fos.write(chunk.getBytes(StandardCharsets.UTF_8));
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("filePath", f.getAbsolutePath());
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "stageDocChunk failed");
            }
        });
    }

    @PluginMethod
    public void readTempDocChunk(PluginCall call) {
        final String filePath = call.getString("filePath", "");
        final int offset = Math.max(0, call.getInt("offset", 0));
        final int maxBytes = Math.max(4096, Math.min(2 * 1024 * 1024, call.getInt("maxBytes", 1024 * 1024)));
        clientPool.execute(() -> {
            try {
                File f = resolveSafeTempDocFile(filePath);
                if (f == null || !f.exists()) {
                    JSObject out = new JSObject();
                    out.put("ok", false);
                    out.put("eof", true);
                    out.put("chunk", "");
                    call.resolve(out);
                    return;
                }
                long totalLen = f.length();
                if (offset >= totalLen) {
                    JSObject out = new JSObject();
                    out.put("ok", true);
                    out.put("eof", true);
                    out.put("chunk", "");
                    out.put("nextOffset", totalLen);
                    call.resolve(out);
                    return;
                }
                byte[] buf = new byte[(int) Math.min(maxBytes, totalLen - offset)];
                int readTotal = 0;
                try (FileInputStream fis = new FileInputStream(f)) {
                    long skipped = fis.skip(offset);
                    while (skipped < offset) {
                        long s = fis.skip(offset - skipped);
                        if (s <= 0) break;
                        skipped += s;
                    }
                    while (readTotal < buf.length) {
                        int n = fis.read(buf, readTotal, buf.length - readTotal);
                        if (n < 0) break;
                        readTotal += n;
                    }
                }
                // Avoid splitting multi-byte UTF-8 character across chunk boundary when not at EOF
                int validLen = readTotal;
                if (offset + readTotal < totalLen && validLen > 0) {
                    int trimBack = 0;
                    while (validLen - trimBack > 0 && trimBack < 4) {
                        int b = buf[validLen - 1 - trimBack] & 0xFF;
                        if ((b & 0x80) == 0) {
                            break;
                        }
                        if ((b & 0xC0) == 0xC0) {
                            int expected = (b >= 0xF0) ? 4 : (b >= 0xE0) ? 3 : 2;
                            if (trimBack + 1 < expected) {
                                validLen = validLen - 1 - trimBack;
                            }
                            break;
                        }
                        trimBack++;
                    }
                }
                String chunkStr = new String(buf, 0, validLen, StandardCharsets.UTF_8);
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("chunk", chunkStr);
                out.put("nextOffset", offset + validLen);
                out.put("eof", (offset + validLen) >= totalLen);
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "readTempDocChunk failed");
            }
        });
    }

    @PluginMethod
    public void deleteTempDoc(PluginCall call) {
        final String filePath = call.getString("filePath", "");
        clientPool.execute(() -> {
            File f = resolveSafeTempDocFile(filePath);
            if (f != null && f.exists()) {
                try { f.delete(); } catch (Exception ignored) {}
            }
            JSObject out = new JSObject();
            out.put("ok", true);
            call.resolve(out);
        });
    }

    @PluginMethod
    public void peerPullDoc(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        final String docId = call.getString("docId", "");
        final ClientSession session = clientSessions.get(sessionId);
        if (session == null || docId == null || docId.isEmpty()) {
            call.reject("同步会话已失效");
            return;
        }
        clientPool.execute(() -> {
            try {
                byte[] encReq = encryptAesGcm(session.sessionKey, docId.getBytes(StandardCharsets.UTF_8));
                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Type", "application/octet-stream");
                headers.put("X-Wifi-Token", session.token);
                if (session.supportsGzip) {
                    headers.put("X-Wifi-Accept-Encoding", "gzip");
                }
                HttpResult res = httpRequestPooled(
                    session,
                    "POST",
                    "/wifi-sync/doc/get",
                    headers,
                    encReq,
                    120_000
                );
                if (res.status == 404) {
                    JSObject out = new JSObject();
                    out.put("ok", true);
                    out.put("found", false);
                    call.resolve(out);
                    return;
                }
                if (res.status != 200) {
                    call.reject("拉取正文失败（HTTP " + res.status + "）");
                    return;
                }
                String metaJson = "{}";
                if (res.docMetaB64 != null && !res.docMetaB64.isEmpty()) {
                    byte[] encMeta = Base64.decode(res.docMetaB64, Base64.DEFAULT);
                    metaJson = new String(decryptAesGcm(session.sessionKey, encMeta), StandardCharsets.UTF_8);
                }
                byte[] plainBody = decryptAesGcm(session.sessionKey, res.body);
                if ("gzip".equalsIgnoreCase(res.encoding)) {
                    plainBody = gunzipBytes(plainBody);
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("found", true);
                out.put("metaJson", metaJson);
                if (plainBody.length <= INLINE_DOC_MAX_BYTES) {
                    out.put("inlineContent", new String(plainBody, StandardCharsets.UTF_8));
                } else {
                    File tmp = new File(ensureWifiDocCacheDir(), "pull_" + randomHex(10) + ".txt");
                    writeFileBytes(tmp, plainBody);
                    out.put("filePath", tmp.getAbsolutePath());
                }
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "拉取正文失败");
            }
        });
    }

    @PluginMethod
    public void peerPushDoc(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        final String metaJson = call.getString("metaJson", "{}");
        final String localRelPath = call.getString("localRelPath", "");
        final String stagedTransferId = call.getString("stagedTransferId", "");
        final String inlineContent = call.getString("inlineContent", null);
        final ClientSession session = clientSessions.get(sessionId);
        if (session == null) {
            call.reject("同步会话已失效");
            return;
        }
        clientPool.execute(() -> {
            File stagedFile = null;
            try {
                byte[] rawBody = null;
                if (localRelPath != null && !localRelPath.isEmpty()) {
                    rawBody = LocalStoragePlugin.readBinaryBytesSync(localRelPath);
                }
                if (rawBody == null && stagedTransferId != null && !stagedTransferId.isEmpty()) {
                    String safeKey = sanitizeCacheKey(stagedTransferId);
                    stagedFile = new File(ensureWifiDocCacheDir(), "stage_" + safeKey + ".txt");
                    if (stagedFile.exists()) {
                        rawBody = readFileBytes(stagedFile);
                    }
                }
                if (rawBody == null) {
                    rawBody = (inlineContent != null ? inlineContent : "").getBytes(StandardCharsets.UTF_8);
                }
                boolean gzipped = false;
                byte[] toEncrypt = rawBody;
                if (session.supportsGzip && rawBody.length >= GZIP_MIN_BYTES) {
                    byte[] gz = gzipBytes(rawBody);
                    if (gz.length < rawBody.length) {
                        toEncrypt = gz;
                        gzipped = true;
                    }
                }
                byte[] encMeta = encryptAesGcm(session.sessionKey, (metaJson != null ? metaJson : "{}").getBytes(StandardCharsets.UTF_8));
                byte[] encBody = encryptAesGcm(session.sessionKey, toEncrypt);

                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Type", "application/octet-stream");
                headers.put("X-Wifi-Token", session.token);
                headers.put("X-Doc-Meta", Base64.encodeToString(encMeta, Base64.NO_WRAP));
                if (gzipped) {
                    headers.put("X-Wifi-Encoding", "gzip");
                }
                HttpResult res = httpRequestPooled(
                    session,
                    "POST",
                    "/wifi-sync/doc/put",
                    headers,
                    encBody,
                    120_000
                );
                if (res.status != 200) {
                    call.reject("发送正文失败（HTTP " + res.status + "）");
                    return;
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", rawBody.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "发送正文失败");
            } finally {
                if (stagedFile != null && stagedFile.exists()) {
                    try { stagedFile.delete(); } catch (Exception ignored) {}
                }
            }
        });
    }

    @PluginMethod
    public void peerPullImage(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        final String relPath = call.getString("relPath", "");
        final ClientSession session = clientSessions.get(sessionId);
        if (session == null || relPath == null || relPath.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            call.resolve(err);
            return;
        }

        clientPool.execute(() -> {
            try {
                byte[] encPath = encryptAesGcm(session.sessionKey, relPath.getBytes(StandardCharsets.UTF_8));
                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Type", "application/octet-stream");
                headers.put("X-Wifi-Token", session.token);

                HttpResult res = httpRequestPooled(
                    session,
                    "POST",
                    "/wifi-sync/image/get",
                    headers,
                    encPath,
                    60_000
                );
                if (res.status != 200 || res.body == null || res.body.length == 0) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    call.resolve(err);
                    return;
                }
                byte[] plainBytes = decryptAesGcm(session.sessionKey, res.body);
                boolean saved = LocalStoragePlugin.writeBinaryBytesSync(relPath, plainBytes);
                JSObject out = new JSObject();
                out.put("ok", saved);
                out.put("bytes", plainBytes.length);
                call.resolve(out);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "拉取图片失败");
                call.resolve(err);
            }
        });
    }

    @PluginMethod
    public void peerPushImage(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        final String relPath = call.getString("relPath", "");
        final ClientSession session = clientSessions.get(sessionId);
        if (session == null || relPath == null || relPath.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            call.resolve(err);
            return;
        }

        clientPool.execute(() -> {
            try {
                byte[] rawBytes = LocalStoragePlugin.readBinaryBytesSync(relPath);
                if (rawBytes == null || rawBytes.length == 0) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    call.resolve(err);
                    return;
                }
                byte[] encPath = encryptAesGcm(session.sessionKey, relPath.getBytes(StandardCharsets.UTF_8));
                byte[] encBody = encryptAesGcm(session.sessionKey, rawBytes);

                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Type", "application/octet-stream");
                headers.put("X-Wifi-Token", session.token);
                headers.put("X-Image-Path", Base64.encodeToString(encPath, Base64.NO_WRAP));

                HttpResult res = httpRequestPooled(
                    session,
                    "POST",
                    "/wifi-sync/image/put",
                    headers,
                    encBody,
                    60_000
                );
                JSObject out = new JSObject();
                out.put("ok", res.status == 200);
                out.put("bytes", rawBytes.length);
                call.resolve(out);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "发送图片失败");
                call.resolve(err);
            }
        });
    }

    @PluginMethod
    public void peerDisconnect(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        final ClientSession removed = sessionId != null ? clientSessions.remove(sessionId) : null;
        updateSyncPowerLocks();
        if (removed != null) {
            clientPool.execute(() -> {
                try {
                    Map<String, String> headers = new HashMap<>();
                    headers.put("X-Wifi-Token", removed.token);
                    httpRequest(
                        "POST",
                        removed.host,
                        removed.port,
                        "/wifi-sync/bye",
                        headers,
                        new byte[0],
                        2000
                    );
                } catch (Exception ignored) {
                } finally {
                    removed.closeAll();
                }
            });
        }
        JSObject out = new JSObject();
        out.put("ok", true);
        call.resolve(out);
    }

    @Override
    protected void handleOnDestroy() {
        stopInternal();
        clientSessions.clear();
        super.handleOnDestroy();
    }

    private void stopInternal() {
        running = false;
        activePassword = "";
        activeAuthKeyBytes = null;
        serverChallenges.clear();
        serverSessions.clear();
        failedAuthByIp.clear();
        discoveredPeers.clear();
        for (PendingJsRequest p : pendingJsRequests.values()) {
            p.ok = false;
            p.latch.countDown();
        }
        pendingJsRequests.clear();

        ServerSocket s = serverSocket;
        serverSocket = null;
        if (s != null) {
            try { s.close(); } catch (IOException ignored) {}
        }

        DatagramSocket ds = discoverySocket;
        discoverySocket = null;
        if (ds != null) {
            try { ds.close(); } catch (Exception ignored) {}
        }

        stopNsdDiscovery();

        WifiManager.MulticastLock lock = multicastLock;
        multicastLock = null;
        if (lock != null && lock.isHeld()) {
            try { lock.release(); } catch (Exception ignored) {}
        }

        for (ClientSession cs : clientSessions.values()) {
            cs.closeAll();
        }
        clientSessions.clear();
        releaseSyncPowerLocks();
        cleanupWifiDocCacheDir();
    }

    private void upsertDiscoveredPeer(String peerId, String peerName, String peerIp, int peerPort, String peerHash) {
        if (peerId == null || peerId.isEmpty() || peerId.equals(instanceId)) return;
        if (peerIp == null || peerIp.isEmpty() || peerIp.equals(activeIp)) return;
        String safeName = (peerName != null && !peerName.isEmpty()) ? peerName : peerIp;
        String safeHash = peerHash != null ? peerHash : "";
        long nowMs = System.currentTimeMillis();
        DiscoveredPeer prev = discoveredPeers.get(peerId);
        // If NSD resolves with empty hash while UDP already gave us a real hash, keep the existing hash
        String resolvedHash = (!safeHash.isEmpty() || prev == null) ? safeHash : prev.stateHash;
        boolean peerChanged = prev == null
            || !safeName.equals(prev.name)
            || !peerIp.equals(prev.ip)
            || peerPort != prev.port
            || !resolvedHash.equals(prev.stateHash);
        if (peerChanged) {
            discoveredPeers.put(peerId, new DiscoveredPeer(peerId, safeName, peerIp, peerPort, resolvedHash, nowMs));
            rememberPeerIp(peerIp);
            emitPeersToJs();
        } else {
            prev.lastSeenAt = nowMs;
        }
    }

    private void startNsdDiscovery() {
        try {
            NsdManager mgr = (NsdManager) getContext().getApplicationContext().getSystemService(Context.NSD_SERVICE);
            if (mgr == null) return;
            this.nsdManager = mgr;

            NsdServiceInfo svc = new NsdServiceInfo();
            svc.setServiceName("FeiRead-" + instanceId);
            svc.setServiceType(NSD_SERVICE_TYPE);
            svc.setPort(activePort);
            svc.setAttribute("id", instanceId);
            svc.setAttribute("name", activeDeviceName);
            if (activeStateHash != null && !activeStateHash.isEmpty()) {
                svc.setAttribute("hash", activeStateHash);
            }

            NsdManager.RegistrationListener regListener = new NsdManager.RegistrationListener() {
                @Override
                public void onServiceRegistered(NsdServiceInfo info) {
                    registeredNsdName = info.getServiceName() != null ? info.getServiceName() : "";
                }
                @Override
                public void onRegistrationFailed(NsdServiceInfo info, int errorCode) {}
                @Override
                public void onServiceUnregistered(NsdServiceInfo info) {}
                @Override
                public void onUnregistrationFailed(NsdServiceInfo info, int errorCode) {}
            };
            this.nsdRegListener = regListener;
            mgr.registerService(svc, NsdManager.PROTOCOL_DNS_SD, regListener);

            NsdManager.DiscoveryListener discListener = new NsdManager.DiscoveryListener() {
                @Override
                public void onDiscoveryStarted(String regType) {}
                @Override
                public void onServiceFound(NsdServiceInfo serviceInfo) {
                    if (!running) return;
                    String svcName = serviceInfo.getServiceName();
                    if (svcName == null || !svcName.startsWith("FeiRead-")) return;
                    if (svcName.equals(registeredNsdName) || svcName.equals("FeiRead-" + instanceId)) return;
                    try {
                        mgr.resolveService(serviceInfo, new NsdManager.ResolveListener() {
                            @Override
                            public void onResolveFailed(NsdServiceInfo info, int errorCode) {}
                            @Override
                            public void onServiceResolved(NsdServiceInfo resolved) {
                                if (!running) return;
                                InetAddress hostAddr = resolved.getHost();
                                if (hostAddr == null) return;
                                String peerIp = hostAddr.getHostAddress();
                                int peerPort = resolved.getPort();
                                Map<String, byte[]> attrs = resolved.getAttributes();
                                String peerId = readNsdAttr(attrs, "id");
                                if (peerId.isEmpty() && resolved.getServiceName() != null && resolved.getServiceName().startsWith("FeiRead-")) {
                                    peerId = resolved.getServiceName().substring("FeiRead-".length());
                                }
                                String peerName = readNsdAttr(attrs, "name");
                                String peerHash = readNsdAttr(attrs, "hash");
                                upsertDiscoveredPeer(peerId, peerName, peerIp, peerPort, peerHash);
                                // Immediately unicast our UDP beacon to this resolved IP so both sides exchange fresh stateHash
                                sendUnicastBeaconToIp(peerIp);
                            }
                        });
                    } catch (Exception ignored) {
                    }
                }
                @Override
                public void onServiceLost(NsdServiceInfo serviceInfo) {}
                @Override
                public void onDiscoveryStopped(String serviceType) {}
                @Override
                public void onStartDiscoveryFailed(String serviceType, int errorCode) {}
                @Override
                public void onStopDiscoveryFailed(String serviceType, int errorCode) {}
            };
            this.nsdDiscListener = discListener;
            mgr.discoverServices(NSD_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discListener);
        } catch (Exception ignored) {
        }
    }

    private void stopNsdDiscovery() {
        NsdManager mgr = nsdManager;
        nsdManager = null;
        NsdManager.RegistrationListener reg = nsdRegListener;
        nsdRegListener = null;
        NsdManager.DiscoveryListener disc = nsdDiscListener;
        nsdDiscListener = null;
        registeredNsdName = "";
        if (mgr != null) {
            if (disc != null) {
                try { mgr.stopServiceDiscovery(disc); } catch (Exception ignored) {}
            }
            if (reg != null) {
                try { mgr.unregisterService(reg); } catch (Exception ignored) {}
            }
        }
    }

    private static String readNsdAttr(Map<String, byte[]> attrs, String key) {
        if (attrs == null) return "";
        byte[] val = attrs.get(key);
        if (val == null || val.length == 0) return "";
        return new String(val, StandardCharsets.UTF_8).trim();
    }

    private void rememberPeerIp(String ip) {
        if (ip == null || ip.isEmpty() || ip.equals(activeIp)) return;
        try {
            SharedPreferences prefs = getContext().getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String existing = prefs.getString(PREF_RECENT_PEER_IPS, "");
            java.util.LinkedHashSet<String> set = new java.util.LinkedHashSet<>();
            set.add(ip);
            if (existing != null && !existing.isEmpty()) {
                for (String part : existing.split(",")) {
                    String trimmed = part.trim();
                    if (!trimmed.isEmpty() && !trimmed.equals(activeIp) && set.size() < 6) {
                        set.add(trimmed);
                    }
                }
            }
            StringBuilder sb = new StringBuilder();
            for (String s : set) {
                if (sb.length() > 0) sb.append(",");
                sb.append(s);
            }
            prefs.edit().putString(PREF_RECENT_PEER_IPS, sb.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    private Set<String> loadRememberedPeerIps() {
        Set<String> ips = new HashSet<>();
        try {
            SharedPreferences prefs = getContext().getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String existing = prefs.getString(PREF_RECENT_PEER_IPS, "");
            if (existing != null && !existing.isEmpty()) {
                for (String part : existing.split(",")) {
                    String trimmed = part.trim();
                    if (!trimmed.isEmpty() && !trimmed.equals(activeIp)) {
                        ips.add(trimmed);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return ips;
    }

    private void sendUnicastBeaconToIp(String targetIp) {
        final DatagramSocket ds = discoverySocket;
        if (!running || ds == null || ds.isClosed() || targetIp == null || targetIp.isEmpty() || targetIp.equals(activeIp)) return;
        serverPool.execute(() -> {
            try {
                byte[] payload = buildBeaconBytes();
                sendBroadcastPacket(ds, payload, InetAddress.getByName(targetIp));
            } catch (Exception ignored) {
            }
        });
    }

    private void startUdpDiscovery() {
        try {
            WifiManager wm = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                WifiManager.MulticastLock lock = wm.createMulticastLock("FeiReadWifiSync");
                lock.setReferenceCounted(false);
                lock.acquire();
                this.multicastLock = lock;
            }
        } catch (Exception ignored) {
        }

        try {
            DatagramSocket ds = new DatagramSocket(null);
            ds.setReuseAddress(true);
            ds.setBroadcast(true);
            ds.bind(new InetSocketAddress(DISCOVERY_UDP_PORT));
            ds.setSoTimeout(1500);
            this.discoverySocket = ds;

            // Listener thread
            serverPool.execute(() -> {
                byte[] buf = new byte[1024];
                while (running && !ds.isClosed()) {
                    try {
                        DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                        ds.receive(pkt);
                        String text = new String(pkt.getData(), 0, pkt.getLength(), StandardCharsets.UTF_8);
                        JSONObject obj = new JSONObject(text);
                        if (!"feiread".equals(obj.optString("app"))) continue;
                        String peerId = obj.optString("id", "");
                        if (peerId.isEmpty() || peerId.equals(instanceId)) continue;
                        String peerIp = pkt.getAddress() != null ? pkt.getAddress().getHostAddress() : "";
                        int peerPort = obj.optInt("port", DEFAULT_SYNC_PORT);
                        String peerName = obj.optString("name", peerIp);
                        String peerHash = obj.optString("hash", "");
                        boolean isNewPeer = !discoveredPeers.containsKey(peerId);
                        upsertDiscoveredPeer(peerId, peerName, peerIp, peerPort, peerHash);
                        if (isNewPeer && peerIp != null && !peerIp.isEmpty()) {
                            sendUnicastBeaconToIp(peerIp);
                        }
                    } catch (IOException ignored) {
                        pruneAndEmitPeers();
                    } catch (Exception ignored) {
                    }
                }
            });

            // Broadcaster thread
            serverPool.execute(() -> {
                while (running && !ds.isClosed()) {
                    try {
                        sendCurrentBeacon(ds);
                        pruneAndEmitPeers();
                    } catch (Exception ignored) {
                    }
                    try {
                        Thread.sleep(2500);
                    } catch (InterruptedException e) {
                        break;
                    }
                }
            });
        } catch (Exception ignored) {
        }
    }

    private void triggerImmediateBeacon() {
        final DatagramSocket ds = discoverySocket;
        if (!running || ds == null || ds.isClosed()) return;
        serverPool.execute(() -> {
            try {
                sendCurrentBeacon(ds);
            } catch (Exception ignored) {
            }
        });
    }

    private byte[] buildBeaconBytes() throws Exception {
        JSONObject beacon = new JSONObject();
        beacon.put("app", "feiread");
        beacon.put("v", 1);
        beacon.put("id", instanceId);
        beacon.put("name", activeDeviceName);
        beacon.put("port", activePort);
        beacon.put("hash", activeStateHash != null ? activeStateHash : "");
        return beacon.toString().getBytes(StandardCharsets.UTF_8);
    }

    private void sendCurrentBeacon(DatagramSocket ds) throws Exception {
        if (!running || ds == null || ds.isClosed()) return;
        byte[] payload = buildBeaconBytes();

        Set<String> sentTargets = new HashSet<>();
        sendBroadcastPacket(ds, payload, InetAddress.getByName("255.255.255.255"));
        sentTargets.add("255.255.255.255");

        for (InetAddress bcast : resolveSubnetBroadcasts()) {
            String hostAddr = bcast.getHostAddress();
            if (hostAddr != null && sentTargets.add(hostAddr)) {
                sendBroadcastPacket(ds, payload, bcast);
            }
        }

        // Fallback /24 subnet broadcast derived from activeIp in case InterfaceAddress.getBroadcast() returned null
        if (activeIp != null && !activeIp.isEmpty()) {
            int lastDot = activeIp.lastIndexOf('.');
            if (lastDot > 0) {
                String fallbackBcast = activeIp.substring(0, lastDot) + ".255";
                if (sentTargets.add(fallbackBcast)) {
                    try {
                        sendBroadcastPacket(ds, payload, InetAddress.getByName(fallbackBcast));
                    } catch (Exception ignored) {
                    }
                }
            }
        }

        // Direct unicast to currently discovered peers & recently paired LAN IPs (immune to router broadcast filtering)
        for (DiscoveredPeer p : discoveredPeers.values()) {
            if (p.ip != null && !p.ip.isEmpty() && !p.ip.equals(activeIp) && sentTargets.add(p.ip)) {
                try {
                    sendBroadcastPacket(ds, payload, InetAddress.getByName(p.ip));
                } catch (Exception ignored) {
                }
            }
        }
        for (String cachedIp : loadRememberedPeerIps()) {
            if (!cachedIp.equals(activeIp) && sentTargets.add(cachedIp)) {
                try {
                    sendBroadcastPacket(ds, payload, InetAddress.getByName(cachedIp));
                } catch (Exception ignored) {
                }
            }
        }
    }

    private void sendBroadcastPacket(DatagramSocket ds, byte[] data, InetAddress target) {
        try {
            DatagramPacket pkt = new DatagramPacket(data, data.length, target, DISCOVERY_UDP_PORT);
            ds.send(pkt);
        } catch (Exception ignored) {
        }
    }

    private void pruneAndEmitPeers() {
        long now = System.currentTimeMillis();
        boolean removed = discoveredPeers.entrySet().removeIf(e -> now - e.getValue().lastSeenAt > 9000L);
        if (removed) {
            emitPeersToJs();
        }
    }

    private void emitPeersToJs() {
        JSArray arr = new JSArray();
        for (DiscoveredPeer p : discoveredPeers.values()) {
            JSObject obj = new JSObject();
            obj.put("id", p.id);
            obj.put("name", p.name);
            obj.put("ip", p.ip);
            obj.put("port", p.port);
            obj.put("stateHash", p.stateHash);
            arr.put(obj);
        }
        JSObject payload = new JSObject();
        payload.put("peers", arr);
        notifyListeners("wifiPeers", payload);
    }

    private void handleServerConnection(Socket client) {
        try (Socket sock = client) {
            sock.setTcpNoDelay(true);
            String remoteIp = sock.getInetAddress() != null ? sock.getInetAddress().getHostAddress() : "unknown";
            InputStream in = new BufferedInputStream(sock.getInputStream(), 65536);
            OutputStream out = new BufferedOutputStream(sock.getOutputStream(), 65536);

            boolean firstRequest = true;
            while (running && !sock.isClosed()) {
                sock.setSoTimeout(firstRequest ? 120_000 : 20_000);
                String headerBlock;
                try {
                    headerBlock = readHeaderBlock(in);
                } catch (IOException e) {
                    break;
                }
                firstRequest = false;
                if (headerBlock == null || headerBlock.isEmpty()) break;
                sock.setSoTimeout(120_000);

                String[] lines = headerBlock.split("\\r\\n");
                if (lines.length == 0) break;
                String[] reqParts = lines[0].split(" ");
                if (reqParts.length < 2) break;

                String method = reqParts[0].toUpperCase(Locale.ROOT);
                String path = reqParts[1];
                int qIdx = path.indexOf('?');
                if (qIdx >= 0) path = path.substring(0, qIdx);

                int contentLength = 0;
                String token = "";
                String encImagePathB64 = "";
                String encDocMetaB64 = "";
                String reqEncoding = "";
                String acceptEncoding = "";
                String connHeader = "";
                for (int i = 1; i < lines.length; i++) {
                    int colon = lines[i].indexOf(':');
                    if (colon > 0) {
                        String k = lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT);
                        String v = lines[i].substring(colon + 1).trim();
                        if ("content-length".equals(k)) {
                            try { contentLength = Integer.parseInt(v); } catch (NumberFormatException ignored) {}
                        } else if ("x-wifi-token".equals(k)) {
                            token = v;
                        } else if ("x-image-path".equals(k)) {
                            encImagePathB64 = v;
                        } else if ("x-doc-meta".equals(k)) {
                            encDocMetaB64 = v;
                        } else if ("x-wifi-encoding".equals(k)) {
                            reqEncoding = v;
                        } else if ("x-wifi-accept-encoding".equals(k)) {
                            acceptEncoding = v;
                        } else if ("connection".equals(k)) {
                            connHeader = v;
                        }
                    }
                }

                boolean keepAlive = "keep-alive".equalsIgnoreCase(connHeader);
                if (contentLength < 0 || contentLength > MAX_RPC_BODY_BYTES) {
                    writeBytesResponse(out, 413, "Payload Too Large", "text/plain", "too_large".getBytes(StandardCharsets.UTF_8), false, null);
                    break;
                }
                byte[] reqBytes = contentLength > 0 ? readExactBytes(in, contentLength) : new byte[0];

                if ("GET".equals(method) && "/wifi-sync/challenge".equals(path)) {
                    if (isIpLockedOut(remoteIp)) {
                        writeBytesResponse(out, 429, "Too Many Requests", "application/json", "{\\"error\\":\\"locked\\"}".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }
                    String serverNonce = randomHex(16);
                    KeyPair serverKeyPair = generateEcdhKeyPair();
                    String serverPubKeyB64 = Base64.encodeToString(serverKeyPair.getPublic().getEncoded(), Base64.NO_WRAP);
                    long now = System.currentTimeMillis();
                    serverChallenges.entrySet().removeIf(e -> now > e.getValue().expiresAt);
                    serverChallenges.put(serverNonce, new ServerChallenge(now + 90_000L, serverKeyPair, serverPubKeyB64));

                    JSONObject resp = new JSONObject();
                    resp.put("serverNonce", serverNonce);
                    resp.put("serverPubKey", serverPubKeyB64);
                    resp.put("deviceName", activeDeviceName);
                    resp.put("instanceId", instanceId);
                    resp.put("protocolVersion", WIFI_PROTOCOL_VERSION);
                    resp.put("gzip", true);
                    resp.put("docBinaryV2", true);
                    writeBytesResponse(out, 200, "OK", "application/json; charset=utf-8", resp.toString().getBytes(StandardCharsets.UTF_8), keepAlive, null);
                    if (!keepAlive) return;
                    continue;
                }

                if ("POST".equals(method) && "/wifi-sync/auth".equals(path)) {
                    if (isIpLockedOut(remoteIp)) {
                        writeBytesResponse(out, 429, "Too Many Requests", "application/json", "{\\"error\\":\\"locked\\"}".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }
                    JSONObject reqObj = new JSONObject(new String(reqBytes, StandardCharsets.UTF_8));
                    int clientProto = reqObj.optInt("protocolVersion", 1);
                    String serverNonce = reqObj.optString("serverNonce", "");
                    String clientNonce = reqObj.optString("clientNonce", "");
                    String clientPubKeyB64 = reqObj.optString("clientPubKey", "");
                    String clientProof = reqObj.optString("clientProof", "");

                    if (clientProto < WIFI_PROTOCOL_VERSION || clientPubKeyB64.isEmpty()) {
                        writeBytesResponse(out, 426, "Upgrade Required", "application/json", "{\\"error\\":\\"upgrade_required\\"}".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }

                    ServerChallenge challenge = serverChallenges.remove(serverNonce);
                    if (challenge == null || System.currentTimeMillis() > challenge.expiresAt || clientNonce.length() < 16) {
                        writeBytesResponse(out, 401, "Unauthorized", "application/json", "{\\"error\\":\\"expired\\"}".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }

                    byte[] authKey = this.activeAuthKeyBytes;
                    if (authKey == null) {
                        authKey = deriveWifiAuthKey(activePassword.trim());
                    }
                    String expectedClient = hmacSha256Hex(
                        authKey,
                        "client:v2:" + serverNonce + ":" + clientNonce + ":" + challenge.serverPubKeyB64 + ":" + clientPubKeyB64
                    );
                    if (!constantTimeEquals(expectedClient, clientProof.toLowerCase(Locale.ROOT))) {
                        recordFailedAuth(remoteIp);
                        writeBytesResponse(out, 401, "Unauthorized", "application/json", "{\\"error\\":\\"invalid_password\\"}".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }

                    failedAuthByIp.remove(remoteIp);
                    byte[] ecdhSecret = computeEcdhSharedSecret(challenge.serverKeyPair, clientPubKeyB64);
                    String authKeyFingerprint = toHex(sha256Bytes(authKey));
                    byte[] sessionKey = hmacSha256Raw(
                        ecdhSecret,
                        "session:v2:" + authKeyFingerprint + ":" + serverNonce + ":" + clientNonce
                    );
                    String serverProof = hmacSha256Hex(
                        authKey,
                        "server:v2:" + serverNonce + ":" + clientNonce + ":" + challenge.serverPubKeyB64 + ":" + clientPubKeyB64
                    );
                    String newToken = randomHex(24);
                    long now = System.currentTimeMillis();
                    serverSessions.entrySet().removeIf(e -> now > e.getValue().expiresAt);
                    serverSessions.put(newToken, new ServerSession(sessionKey, now + 30L * 60L * 1000L));
                    updateSyncPowerLocks();

                    JSONObject resp = new JSONObject();
                    resp.put("ok", true);
                    resp.put("token", newToken);
                    resp.put("serverProof", serverProof);
                    resp.put("deviceName", activeDeviceName);
                    writeBytesResponse(out, 200, "OK", "application/json; charset=utf-8", resp.toString().getBytes(StandardCharsets.UTF_8), keepAlive, null);

                    JSObject startEvt = new JSObject();
                    startEvt.put("status", "start");
                    notifyListeners("wifiIncomingSync", startEvt);
                    if (!keepAlive) return;
                    continue;
                }

                ServerSession session = serverSessions.get(token);
                if (session == null || System.currentTimeMillis() > session.expiresAt) {
                    writeBytesResponse(out, 401, "Unauthorized", "application/json", "{\\"error\\":\\"unauthorized\\"}".getBytes(StandardCharsets.UTF_8), false, null);
                    return;
                }

                if ("POST".equals(method) && "/wifi-sync/bye".equals(path)) {
                    serverSessions.remove(token);
                    updateSyncPowerLocks();
                    writeBytesResponse(out, 200, "OK", "application/json; charset=utf-8", "{\\"ok\\":true}".getBytes(StandardCharsets.UTF_8), false, null);
                    JSObject endEvt = new JSObject();
                    endEvt.put("status", "end");
                    notifyListeners("wifiIncomingSync", endEvt);
                    return;
                }

                if ("POST".equals(method) && "/wifi-sync/rpc".equals(path)) {
                    byte[] plainReq = decryptAesGcm(session.sessionKey, reqBytes);
                    if ("gzip".equalsIgnoreCase(reqEncoding)) {
                        plainReq = gunzipBytes(plainReq);
                    }
                    JSONObject env = new JSONObject(new String(plainReq, StandardCharsets.UTF_8));
                    String action = env.optString("action", "");
                    String payloadStr = env.optString("payload", "{}");

                    String responseJson;
                    if ("listImages".equals(action)) {
                        List<LocalStoragePlugin.BinaryFileMeta> list = LocalStoragePlugin.listBinaryFilesSync("images");
                        JSONArray arr = new JSONArray();
                        for (LocalStoragePlugin.BinaryFileMeta m : list) {
                            JSONObject item = new JSONObject();
                            item.put("relPath", m.relPath);
                            item.put("size", m.size);
                            item.put("lastModified", m.lastModified);
                            arr.put(item);
                        }
                        JSONObject r = new JSONObject();
                        r.put("ok", true);
                        r.put("files", arr);
                        responseJson = r.toString();
                    } else {
                        String reqId = randomHex(10);
                        PendingJsRequest pending = new PendingJsRequest();
                        pendingJsRequests.put(reqId, pending);

                        JSObject evt = new JSObject();
                        evt.put("reqId", reqId);
                        evt.put("action", action);
                        evt.put("payloadJson", payloadStr);
                        notifyListeners("wifiServerRequest", evt);

                        boolean done = pending.latch.await(90, TimeUnit.SECONDS);
                        pendingJsRequests.remove(reqId);
                        if (!done || !pending.ok) {
                            writeBytesResponse(out, 500, "Server Error", "text/plain", "js_timeout".getBytes(StandardCharsets.UTF_8), false, null);
                            return;
                        }
                        responseJson = pending.payloadJson;
                    }

                    byte[] rawResp = responseJson.getBytes(StandardCharsets.UTF_8);
                    Map<String, String> extra = null;
                    byte[] toEncrypt = rawResp;
                    if ("gzip".equalsIgnoreCase(acceptEncoding) && rawResp.length >= GZIP_MIN_BYTES) {
                        byte[] gz = gzipBytes(rawResp);
                        if (gz.length < rawResp.length) {
                            toEncrypt = gz;
                            extra = new HashMap<>();
                            extra.put("X-Wifi-Encoding", "gzip");
                        }
                    }
                    byte[] encResp = encryptAesGcm(session.sessionKey, toEncrypt);
                    writeBytesResponse(out, 200, "OK", "application/octet-stream", encResp, keepAlive, extra);
                    if (!keepAlive) return;
                    continue;
                }

                if ("POST".equals(method) && "/wifi-sync/doc/get".equals(path)) {
                    byte[] plainId = decryptAesGcm(session.sessionKey, reqBytes);
                    String docId = new String(plainId, StandardCharsets.UTF_8);
                    String reqId = randomHex(10);
                    PendingJsRequest pending = new PendingJsRequest();
                    pendingJsRequests.put(reqId, pending);

                    JSONObject reqPayload = new JSONObject();
                    reqPayload.put("docId", docId);
                    JSObject evt = new JSObject();
                    evt.put("reqId", reqId);
                    evt.put("action", "prepareDoc");
                    evt.put("payloadJson", reqPayload.toString());
                    notifyListeners("wifiServerRequest", evt);

                    boolean done = pending.latch.await(90, TimeUnit.SECONDS);
                    pendingJsRequests.remove(reqId);
                    if (!done || !pending.ok) {
                        writeBytesResponse(out, 500, "Server Error", "text/plain", "js_timeout".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }
                    JSONObject prep = new JSONObject(pending.payloadJson != null ? pending.payloadJson : "{}");
                    if (!prep.optBoolean("found", false)) {
                        writeBytesResponse(out, 404, "Not Found", "text/plain", "not_found".getBytes(StandardCharsets.UTF_8), keepAlive, null);
                        if (!keepAlive) return;
                        continue;
                    }
                    String metaJson = prep.optString("metaJson", "{}");
                    String localRelPath = prep.optString("localRelPath", "");
                    String stagedTransferId = prep.optString("stagedTransferId", "");
                    File stagedFile = null;
                    byte[] rawDocBytes = null;
                    try {
                        if (!localRelPath.isEmpty()) {
                            rawDocBytes = LocalStoragePlugin.readBinaryBytesSync(localRelPath);
                        }
                        if (rawDocBytes == null && !stagedTransferId.isEmpty()) {
                            String safeKey = sanitizeCacheKey(stagedTransferId);
                            stagedFile = new File(ensureWifiDocCacheDir(), "stage_" + safeKey + ".txt");
                            if (stagedFile.exists()) {
                                rawDocBytes = readFileBytes(stagedFile);
                            }
                        }
                        if (rawDocBytes == null) {
                            String inline = prep.optString("inlineContent", "");
                            rawDocBytes = inline.getBytes(StandardCharsets.UTF_8);
                        }
                    } finally {
                        if (stagedFile != null && stagedFile.exists()) {
                            try { stagedFile.delete(); } catch (Exception ignored) {}
                        }
                    }

                    byte[] toEncrypt = rawDocBytes;
                    Map<String, String> extra = new HashMap<>();
                    if ("gzip".equalsIgnoreCase(acceptEncoding) && rawDocBytes.length >= GZIP_MIN_BYTES) {
                        byte[] gz = gzipBytes(rawDocBytes);
                        if (gz.length < rawDocBytes.length) {
                            toEncrypt = gz;
                            extra.put("X-Wifi-Encoding", "gzip");
                        }
                    }
                    byte[] encMeta = encryptAesGcm(session.sessionKey, metaJson.getBytes(StandardCharsets.UTF_8));
                    extra.put("X-Doc-Meta", Base64.encodeToString(encMeta, Base64.NO_WRAP));
                    byte[] encBody = encryptAesGcm(session.sessionKey, toEncrypt);
                    writeBytesResponse(out, 200, "OK", "application/octet-stream", encBody, keepAlive, extra);
                    if (!keepAlive) return;
                    continue;
                }

                if ("POST".equals(method) && "/wifi-sync/doc/put".equals(path)) {
                    if (encDocMetaB64.isEmpty()) {
                        writeBytesResponse(out, 400, "Bad Request", "text/plain", "missing_meta".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }
                    byte[] encMetaBytes = Base64.decode(encDocMetaB64, Base64.DEFAULT);
                    String metaJson = new String(decryptAesGcm(session.sessionKey, encMetaBytes), StandardCharsets.UTF_8);
                    byte[] plainBody = decryptAesGcm(session.sessionKey, reqBytes);
                    if ("gzip".equalsIgnoreCase(reqEncoding)) {
                        plainBody = gunzipBytes(plainBody);
                    }

                    JSONObject jsPayload = new JSONObject();
                    jsPayload.put("metaJson", metaJson);
                    File tmpFile = null;
                    if (plainBody.length <= INLINE_DOC_MAX_BYTES) {
                        jsPayload.put("inlineContent", new String(plainBody, StandardCharsets.UTF_8));
                    } else {
                        tmpFile = new File(ensureWifiDocCacheDir(), "push_" + randomHex(10) + ".txt");
                        writeFileBytes(tmpFile, plainBody);
                        jsPayload.put("filePath", tmpFile.getAbsolutePath());
                    }

                    String reqId = randomHex(10);
                    PendingJsRequest pending = new PendingJsRequest();
                    pendingJsRequests.put(reqId, pending);

                    JSObject evt = new JSObject();
                    evt.put("reqId", reqId);
                    evt.put("action", "receiveDocFile");
                    evt.put("payloadJson", jsPayload.toString());
                    notifyListeners("wifiServerRequest", evt);

                    boolean done = pending.latch.await(90, TimeUnit.SECONDS);
                    pendingJsRequests.remove(reqId);
                    if (tmpFile != null && tmpFile.exists()) {
                        try { tmpFile.delete(); } catch (Exception ignored) {}
                    }
                    if (!done || !pending.ok) {
                        writeBytesResponse(out, 500, "Server Error", "text/plain", "js_timeout".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }
                    byte[] encOk = encryptAesGcm(session.sessionKey, "{\\"ok\\":true}".getBytes(StandardCharsets.UTF_8));
                    writeBytesResponse(out, 200, "OK", "application/octet-stream", encOk, keepAlive, null);
                    if (!keepAlive) return;
                    continue;
                }

                if ("POST".equals(method) && "/wifi-sync/image/get".equals(path)) {
                    byte[] plainPath = decryptAesGcm(session.sessionKey, reqBytes);
                    String relPath = new String(plainPath, StandardCharsets.UTF_8);
                    byte[] imgBytes = LocalStoragePlugin.readBinaryBytesSync(relPath);
                    if (imgBytes == null || imgBytes.length == 0) {
                        writeBytesResponse(out, 404, "Not Found", "text/plain", "not_found".getBytes(StandardCharsets.UTF_8), keepAlive, null);
                        if (!keepAlive) return;
                        continue;
                    }
                    byte[] encImg = encryptAesGcm(session.sessionKey, imgBytes);
                    writeBytesResponse(out, 200, "OK", "application/octet-stream", encImg, keepAlive, null);
                    if (!keepAlive) return;
                    continue;
                }

                if ("POST".equals(method) && "/wifi-sync/image/put".equals(path)) {
                    if (encImagePathB64.isEmpty()) {
                        writeBytesResponse(out, 400, "Bad Request", "text/plain", "missing_path".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }
                    byte[] encPathBytes = Base64.decode(encImagePathB64, Base64.DEFAULT);
                    String relPath = new String(decryptAesGcm(session.sessionKey, encPathBytes), StandardCharsets.UTF_8);
                    byte[] imgBytes = decryptAesGcm(session.sessionKey, reqBytes);
                    boolean saved = LocalStoragePlugin.writeBinaryBytesSync(relPath, imgBytes);
                    if (!saved) {
                        writeBytesResponse(out, 500, "Server Error", "text/plain", "write_failed".getBytes(StandardCharsets.UTF_8), false, null);
                        return;
                    }
                    JSObject evt = new JSObject();
                    evt.put("relPath", relPath);
                    notifyListeners("wifiImageReceived", evt);
                    byte[] encOk = encryptAesGcm(session.sessionKey, "{\\"ok\\":true}".getBytes(StandardCharsets.UTF_8));
                    writeBytesResponse(out, 200, "OK", "application/octet-stream", encOk, keepAlive, null);
                    if (!keepAlive) return;
                    continue;
                }

                writeBytesResponse(out, 404, "Not Found", "text/plain", "not_found".getBytes(StandardCharsets.UTF_8), keepAlive, null);
                if (!keepAlive) return;
            }
        } catch (Exception ignored) {
        }
    }

    private synchronized void updateSyncPowerLocks() {
        long now = System.currentTimeMillis();
        serverSessions.entrySet().removeIf(e -> now > e.getValue().expiresAt);
        boolean active = !clientSessions.isEmpty() || !serverSessions.isEmpty();
        if (active) {
            try {
                if (syncWakeLock == null) {
                    PowerManager pm = (PowerManager) getContext().getApplicationContext().getSystemService(Context.POWER_SERVICE);
                    if (pm != null) {
                        PowerManager.WakeLock wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FeiRead:WifiSyncWakeLock");
                        wl.setReferenceCounted(false);
                        syncWakeLock = wl;
                    }
                }
                if (syncWakeLock != null && !syncWakeLock.isHeld()) {
                    syncWakeLock.acquire(5L * 60L * 1000L);
                }
            } catch (Exception ignored) {}
            try {
                if (syncWifiLock == null) {
                    WifiManager wm = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                    if (wm != null) {
                        int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                            ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                            : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                        WifiManager.WifiLock lock = wm.createWifiLock(mode, "FeiRead:WifiSyncTransferLock");
                        lock.setReferenceCounted(false);
                        syncWifiLock = lock;
                    }
                }
                if (syncWifiLock != null && !syncWifiLock.isHeld()) {
                    syncWifiLock.acquire();
                }
            } catch (Exception ignored) {}
        } else {
            releaseSyncPowerLocks();
        }
    }

    private synchronized void releaseSyncPowerLocks() {
        PowerManager.WakeLock wl = syncWakeLock;
        if (wl != null && wl.isHeld()) {
            try { wl.release(); } catch (Exception ignored) {}
        }
        WifiManager.WifiLock wfl = syncWifiLock;
        if (wfl != null && wfl.isHeld()) {
            try { wfl.release(); } catch (Exception ignored) {}
        }
    }

    private byte[] getOrDeriveClientAuthKey(String trimmedPassword) throws Exception {
        if (trimmedPassword.equals(this.activePassword) && this.activeAuthKeyBytes != null) {
            return this.activeAuthKeyBytes;
        }
        if (trimmedPassword.equals(this.cachedClientPassword) && this.cachedClientAuthKeyBytes != null) {
            return this.cachedClientAuthKeyBytes;
        }
        byte[] derived = deriveWifiAuthKey(trimmedPassword);
        this.cachedClientPassword = trimmedPassword;
        this.cachedClientAuthKeyBytes = derived;
        return derived;
    }

    private File ensureWifiDocCacheDir() {
        File dir = new File(getContext().getCacheDir(), "feiread_wifi_docs");
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    private void cleanupWifiDocCacheDir() {
        try {
            File dir = new File(getContext().getCacheDir(), "feiread_wifi_docs");
            if (dir.exists() && dir.isDirectory()) {
                File[] files = dir.listFiles();
                if (files != null) {
                    for (File f : files) {
                        try { f.delete(); } catch (Exception ignored) {}
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    private File resolveSafeTempDocFile(String filePath) {
        if (filePath == null || filePath.trim().isEmpty()) return null;
        try {
            File cacheDir = ensureWifiDocCacheDir().getCanonicalFile();
            File target = new File(filePath).getCanonicalFile();
            if (!target.getPath().startsWith(cacheDir.getPath() + File.separator)) {
                return null;
            }
            return target;
        } catch (Exception e) {
            return null;
        }
    }

    private static String sanitizeCacheKey(String raw) {
        if (raw == null) return "";
        return raw.replaceAll("[^a-zA-Z0-9_-]", "");
    }

    private static void writeFileBytes(File f, byte[] data) throws IOException {
        try (FileOutputStream fos = new FileOutputStream(f)) {
            fos.write(data);
        }
    }

    private static byte[] readFileBytes(File f) throws IOException {
        int len = (int) Math.min(MAX_RPC_BODY_BYTES, f.length());
        byte[] out = new byte[len];
        try (FileInputStream fis = new FileInputStream(f)) {
            int offset = 0;
            while (offset < len) {
                int n = fis.read(out, offset, len - offset);
                if (n < 0) break;
                offset += n;
            }
            if (offset < len) {
                byte[] trimmed = new byte[offset];
                System.arraycopy(out, 0, trimmed, 0, offset);
                return trimmed;
            }
        }
        return out;
    }

    private static byte[] gzipBytes(byte[] raw) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream(Math.max(256, raw.length / 3));
        try (GZIPOutputStream gzos = new GZIPOutputStream(baos)) {
            gzos.write(raw);
        }
        return baos.toByteArray();
    }

    private static byte[] gunzipBytes(byte[] gz) throws IOException {
        try (GZIPInputStream gzis = new GZIPInputStream(new ByteArrayInputStream(gz))) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream(Math.max(512, gz.length * 3));
            byte[] buf = new byte[16384];
            int total = 0;
            int n;
            while ((n = gzis.read(buf)) != -1) {
                total += n;
                if (total > MAX_GUNZIP_BYTES) {
                    throw new IOException("GZIP payload too large");
                }
                baos.write(buf, 0, n);
            }
            return baos.toByteArray();
        }
    }

    private boolean isIpLockedOut(String ip) {
        long[] info = failedAuthByIp.get(ip);
        if (info == null) return false;
        long now = System.currentTimeMillis();
        if (now - info[1] > 60_000L) {
            failedAuthByIp.remove(ip);
            return false;
        }
        return info[0] >= 5L;
    }

    private void recordFailedAuth(String ip) {
        long now = System.currentTimeMillis();
        long[] info = failedAuthByIp.get(ip);
        if (info == null || now - info[1] > 60_000L) {
            failedAuthByIp.put(ip, new long[] { 1L, now });
        } else {
            info[0] += 1L;
            info[1] = now;
        }
    }

    private byte[] encryptAesGcm(byte[] key, byte[] plaintext) throws Exception {
        byte[] iv = new byte[GCM_IV_LEN];
        secureRandom.nextBytes(iv);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] ct = cipher.doFinal(plaintext);
        byte[] out = new byte[iv.length + ct.length];
        System.arraycopy(iv, 0, out, 0, iv.length);
        System.arraycopy(ct, 0, out, iv.length, ct.length);
        return out;
    }

    private static byte[] decryptAesGcm(byte[] key, byte[] combined) throws Exception {
        if (combined == null || combined.length <= GCM_IV_LEN) {
            throw new IllegalArgumentException("加密数据包损坏");
        }
        byte[] iv = new byte[GCM_IV_LEN];
        System.arraycopy(combined, 0, iv, 0, GCM_IV_LEN);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(GCM_TAG_BITS, iv));
        return cipher.doFinal(combined, GCM_IV_LEN, combined.length - GCM_IV_LEN);
    }

    private String randomHex(int byteLen) {
        byte[] b = new byte[byteLen];
        secureRandom.nextBytes(b);
        return toHex(b);
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static byte[] sha256Bytes(byte[] input) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        return md.digest(input);
    }

    private static byte[] deriveWifiAuthKey(String password) throws Exception {
        PBEKeySpec spec = new PBEKeySpec(
            password.toCharArray(),
            WIFI_PBKDF2_SALT.getBytes(StandardCharsets.UTF_8),
            WIFI_PBKDF2_ITERS,
            256
        );
        try {
            SecretKeyFactory skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
            return skf.generateSecret(spec).getEncoded();
        } finally {
            spec.clearPassword();
        }
    }

    private static KeyPair generateEcdhKeyPair() throws Exception {
        KeyPairGenerator kpg = KeyPairGenerator.getInstance("EC");
        kpg.initialize(new ECGenParameterSpec("secp256r1"));
        return kpg.generateKeyPair();
    }

    private static byte[] computeEcdhSharedSecret(KeyPair ownKeyPair, String peerPubKeyB64) throws Exception {
        byte[] peerEncoded = Base64.decode(peerPubKeyB64, Base64.DEFAULT);
        KeyFactory kf = KeyFactory.getInstance("EC");
        PublicKey peerPublicKey = kf.generatePublic(new X509EncodedKeySpec(peerEncoded));
        KeyAgreement ka = KeyAgreement.getInstance("ECDH");
        ka.init(ownKeyPair.getPrivate());
        ka.doPhase(peerPublicKey, true);
        return ka.generateSecret();
    }

    private static byte[] hmacSha256Raw(byte[] key, String message) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
    }

    private static String hmacSha256Hex(byte[] key, String message) throws Exception {
        return toHex(hmacSha256Raw(key, message));
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null || a.length() != b.length()) return false;
        int diff = 0;
        for (int i = 0; i < a.length(); i++) {
            diff |= a.charAt(i) ^ b.charAt(i);
        }
        return diff == 0;
    }

    private static String buildDefaultDeviceName() {
        String model = Build.MODEL != null ? Build.MODEL.trim() : "";
        String brand = Build.BRAND != null ? Build.BRAND.trim() : "";
        if (model.isEmpty()) return "Android 设备";
        if (!brand.isEmpty() && !model.toLowerCase(Locale.ROOT).startsWith(brand.toLowerCase(Locale.ROOT))) {
            return brand + " " + model;
        }
        return model;
    }

    private static class HttpResult {
        final int status;
        final byte[] body;
        final String encoding;
        final String docMetaB64;
        final boolean keepAlive;

        HttpResult(int status, byte[] body, String encoding, String docMetaB64, boolean keepAlive) {
            this.status = status;
            this.body = body;
            this.encoding = encoding != null ? encoding : "";
            this.docMetaB64 = docMetaB64 != null ? docMetaB64 : "";
            this.keepAlive = keepAlive;
        }
    }

    private static HttpResult httpRequestPooled(
        ClientSession session,
        String method,
        String path,
        Map<String, String> headers,
        byte[] body,
        int timeoutMs
    ) throws IOException {
        PooledConn reused = session.borrowConn();
        if (reused != null) {
            try {
                HttpResult res = executeHttpOnConn(reused, session.host, session.port, method, path, headers, body, timeoutMs, true);
                if (res.keepAlive) {
                    session.returnConn(reused);
                } else {
                    reused.closeQuietly();
                }
                return res;
            } catch (IOException staleErr) {
                reused.closeQuietly();
                // Transparently retry once on a fresh TCP connection
            }
        }
        Socket sock = new Socket();
        sock.connect(new InetSocketAddress(session.host, session.port), Math.min(timeoutMs, 10_000));
        sock.setTcpNoDelay(true);
        PooledConn fresh = new PooledConn(sock);
        try {
            HttpResult res = executeHttpOnConn(fresh, session.host, session.port, method, path, headers, body, timeoutMs, true);
            if (res.keepAlive) {
                session.returnConn(fresh);
            } else {
                fresh.closeQuietly();
            }
            return res;
        } catch (IOException err) {
            fresh.closeQuietly();
            throw err;
        }
    }

    private static HttpResult httpRequest(
        String method,
        String host,
        int port,
        String path,
        Map<String, String> headers,
        byte[] body,
        int timeoutMs
    ) throws IOException {
        Socket sock = new Socket();
        sock.connect(new InetSocketAddress(host, port), timeoutMs);
        sock.setTcpNoDelay(true);
        PooledConn conn = new PooledConn(sock);
        try {
            return executeHttpOnConn(conn, host, port, method, path, headers, body, timeoutMs, false);
        } finally {
            conn.closeQuietly();
        }
    }

    private static HttpResult executeHttpOnConn(
        PooledConn conn,
        String host,
        int port,
        String method,
        String path,
        Map<String, String> headers,
        byte[] body,
        int timeoutMs,
        boolean requestKeepAlive
    ) throws IOException {
        conn.socket.setSoTimeout(timeoutMs);
        StringBuilder sb = new StringBuilder();
        sb.append(method).append(" ").append(path).append(" HTTP/1.1\\r\\n");
        sb.append("Host: ").append(host).append(":").append(port).append("\\r\\n");
        sb.append("Connection: ").append(requestKeepAlive ? "keep-alive" : "close").append("\\r\\n");
        if (headers != null) {
            for (Map.Entry<String, String> e : headers.entrySet()) {
                sb.append(e.getKey()).append(": ").append(e.getValue()).append("\\r\\n");
            }
        }
        int bodyLen = body != null ? body.length : 0;
        if (body != null) {
            sb.append("Content-Length: ").append(bodyLen).append("\\r\\n");
        }
        sb.append("\\r\\n");
        conn.out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        if (body != null && bodyLen > 0) {
            conn.out.write(body);
        }
        conn.out.flush();

        String headerBlock = readHeaderBlock(conn.in);
        if (headerBlock == null || headerBlock.isEmpty()) {
            throw new EOFException("Empty HTTP response");
        }
        String[] lines = headerBlock.split("\\r\\n");
        if (lines.length == 0) {
            throw new IOException("Malformed HTTP status line");
        }
        String[] statusParts = lines[0].split(" ");
        int status = statusParts.length >= 2 ? Integer.parseInt(statusParts[1]) : 500;

        int contentLength = -1;
        String respEncoding = "";
        String respDocMeta = "";
        String respConn = "";
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon > 0) {
                String k = lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT);
                String v = lines[i].substring(colon + 1).trim();
                if ("content-length".equals(k)) {
                    try { contentLength = Integer.parseInt(v); } catch (NumberFormatException ignored) {}
                } else if ("x-wifi-encoding".equals(k)) {
                    respEncoding = v;
                } else if ("x-doc-meta".equals(k)) {
                    respDocMeta = v;
                } else if ("connection".equals(k)) {
                    respConn = v;
                }
            }
        }

        byte[] respBytes;
        if (contentLength >= 0) {
            respBytes = contentLength > 0 ? readExactBytes(conn.in, contentLength) : new byte[0];
        } else {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = conn.in.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            respBytes = baos.toByteArray();
        }
        boolean canKeepAlive = requestKeepAlive && contentLength >= 0 && "keep-alive".equalsIgnoreCase(respConn);
        return new HttpResult(status, respBytes, respEncoding, respDocMeta, canKeepAlive);
    }

    private static String readHeaderBlock(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        int state = 0;
        int b;
        while ((b = in.read()) != -1) {
            baos.write(b);
            if (baos.size() > 65536) return null;
            if (state == 0 && b == '\\r') state = 1;
            else if (state == 1 && b == '\\n') state = 2;
            else if (state == 2 && b == '\\r') state = 3;
            else if (state == 3 && b == '\\n') break;
            else state = (b == '\\r') ? 1 : 0;
        }
        return baos.toString(StandardCharsets.UTF_8.name());
    }

    private static byte[] readExactBytes(InputStream in, int length) throws IOException {
        byte[] data = new byte[length];
        int offset = 0;
        while (offset < length) {
            int n = in.read(data, offset, length - offset);
            if (n < 0) {
                throw new EOFException("Connection closed prematurely (" + offset + "/" + length + ")");
            }
            offset += n;
        }
        return data;
    }

    private static void writeBytesResponse(
        OutputStream out,
        int code,
        String reason,
        String contentType,
        byte[] body,
        boolean keepAlive,
        Map<String, String> extraHeaders
    ) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(" ").append(reason).append("\\r\\n");
        sb.append("Content-Type: ").append(contentType).append("\\r\\n");
        sb.append("Content-Length: ").append(body.length).append("\\r\\n");
        sb.append("Cache-Control: no-store\\r\\n");
        sb.append("Connection: ").append(keepAlive ? "keep-alive" : "close").append("\\r\\n");
        if (extraHeaders != null) {
            for (Map.Entry<String, String> e : extraHeaders.entrySet()) {
                sb.append(e.getKey()).append(": ").append(e.getValue()).append("\\r\\n");
            }
        }
        sb.append("\\r\\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        if (body.length > 0) {
            out.write(body);
        }
        out.flush();
    }

    private static String resolveLanIpv4() {
        String fallback = null;
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            if (ifaces == null) return null;
            for (NetworkInterface nif : Collections.list(ifaces)) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName().toLowerCase(Locale.ROOT);
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr.isLoopbackAddress() || !(addr instanceof Inet4Address)) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null) continue;
                    if (name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("ap")) {
                        return ip;
                    }
                    if (fallback == null) {
                        fallback = ip;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return fallback;
    }

    private static List<InetAddress> resolveSubnetBroadcasts() {
        java.util.List<InetAddress> result = new java.util.ArrayList<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            if (ifaces == null) return result;
            for (NetworkInterface nif : Collections.list(ifaces)) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                    InetAddress bcast = ia.getBroadcast();
                    if (bcast != null && !bcast.isLoopbackAddress()) {
                        result.add(bcast);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return result;
    }
}
`;

  const lanWebDavKeepAliveServiceJava = `package com.feiread.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

public class LanWebDavKeepAliveService extends Service {
    private static final String CHANNEL_ID = "feiread_lan_webdav_channel";
    private static final int NOTIFICATION_ID = 8898;
    public static final String EXTRA_URL = "webdav_url";

    private WifiManager.WifiLock wifiLock;
    private PowerManager.WakeLock wakeLock;

    @Override
    public void onCreate() {
        super.onCreate();
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                int lockMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                wifiLock = wm.createWifiLock(lockMode, "FeiRead:LanWebDavWifiLock");
                wifiLock.setReferenceCounted(false);
                wifiLock.acquire();
            }
        } catch (Exception ignored) {
        }
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FeiRead:LanWebDavWakeLock");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire();
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String url = intent != null ? intent.getStringExtra(EXTRA_URL) : null;
        try {
            ensureNotificationChannel();
            Notification notification = buildNotification(url);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception ignored) {
        }
        return START_NOT_STICKY;
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "局域网网络磁盘",
                    NotificationManager.IMPORTANCE_LOW
                );
                ch.setDescription("保持局域网 WebDAV 网络磁盘服务稳定在线");
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification(String url) {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getActivity(this, 0, launch, piFlags);

        String contentText = (url != null && !url.isEmpty())
            ? ("运行中：" + url)
            : "局域网网络磁盘运行中";

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        builder
            .setContentTitle("飞读局域网网络磁盘")
            .setContentText(contentText)
            .setSmallIcon(getApplicationInfo().icon)
            .setContentIntent(pi)
            .setOngoing(true);

        return builder.build();
    }

    @Override
    public void onDestroy() {
        try {
            if (wifiLock != null && wifiLock.isHeld()) {
                wifiLock.release();
            }
        } catch (Exception ignored) {
        }
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
`;

  const lanWebDavPluginJava = `package com.feiread.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.documentfile.provider.DocumentFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "LanWebDavNative")
public class LanWebDavPlugin extends Plugin {
    private static final int DEFAULT_PORT = 8898;
    private static final int MAX_PORT_TRIES = 10;
    private static final long MAX_PUT_BYTES = 25L * 1024L * 1024L;
    private static final int INITIAL_SOCKET_TIMEOUT_MS = 15000;
    private static final int IDLE_SOCKET_TIMEOUT_MS = 6000;
    private static final int ACTIVE_SOCKET_TIMEOUT_MS = 30000;
    private static final int MAX_KEEP_ALIVE_REQS = 20;
    private static final long LOCK_TIMEOUT_MS = 10L * 60L * 1000L;
    private static final long WRITE_DEBOUNCE_MS = 1200L;
    private static final long UNLOCK_FLUSH_DELAY_MS = 350L;
    private static final long WIFI_CHECK_GRACE_MS = 2500L;
    private static final long IDLE_AUTO_STOP_MS = 3L * 60L * 60L * 1000L;
    private static final long IDLE_CHECK_INTERVAL_SEC = 60L;
    private static final String MDNS_GROUP_IP = "224.0.0.251";
    private static final int MDNS_PORT = 5353;
    private static final String MDNS_HOST_NAME = "feiread.local";
    private static final int MDNS_TTL_SECONDS = 15;
    private static final int MDNS_LEGACY_TTL_SECONDS = 10;

    private static final Pattern PROP_TAG_PATTERN = Pattern.compile(
        "<(?:[a-zA-Z0-9_-]+:)?([A-Za-z0-9_-]+)(?:\\\\s[^>]*)?/?>"
    );
    private static final Pattern WIN32_MODIFIED_PATTERN = Pattern.compile(
        "<[^>]*Win32LastModifiedTime[^>]*>([^<]+)</[^>]*Win32LastModifiedTime>",
        Pattern.CASE_INSENSITIVE
    );

    private volatile boolean running = false;
    private volatile ServerSocket serverSocket;
    private volatile int activePort = DEFAULT_PORT;
    private volatile String activeIp = "";
    private volatile String activeBasePath = "feiread";
    private volatile String activeUrl = "";
    private volatile String activeIpUrl = "";
    private volatile boolean mdnsActive = false;
    private volatile MulticastSocket mdnsSocket;
    private volatile WifiManager.MulticastLock mdnsMulticastLock;
    private ExecutorService mdnsExecutor;

    private final Set<String> hiddenRelPaths = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private final Map<String, LockEntry> activeLocks = new ConcurrentHashMap<>();
    private final AtomicInteger inFlightWrites = new AtomicInteger(0);
    private final AtomicLong lastWriteAt = new AtomicLong(0L);
    private final AtomicLong lastAccessElapsedMs = new AtomicLong(0L);

    private final Object changeBufferLock = new Object();
    private final List<RenamePair> pendingRenames = new ArrayList<>();
    private final Set<String> pendingTouchedPaths = new LinkedHashSet<>();
    private boolean hasPendingMutation = false;

    private ExecutorService acceptExecutor;
    private ExecutorService workerExecutor;
    private ScheduledExecutorService debounceScheduler;
    private ScheduledFuture<?> pendingNotifyFuture;
    private ScheduledFuture<?> wifiCheckFuture;
    private ScheduledFuture<?> idleAutoStopFuture;
    private ConnectivityManager.NetworkCallback wifiNetworkCallback;

    private static class LockEntry {
        final String token;
        final String relPath;
        final String owner;
        volatile long expiresAt;

        LockEntry(String token, String relPath, String owner, long expiresAt) {
            this.token = token;
            this.relPath = relPath;
            this.owner = owner;
            this.expiresAt = expiresAt;
        }
    }

    private static class RenamePair {
        final String from;
        final String to;

        RenamePair(String from, String to) {
            this.from = from;
            this.to = to;
        }
    }

    private static class StorageContext {
        final String mode;
        final File pathRoot;
        final String pathRootCanonical;
        final DocumentFile safRoot;

        StorageContext(String mode, File pathRoot, String pathRootCanonical, DocumentFile safRoot) {
            this.mode = mode;
            this.pathRoot = pathRoot;
            this.pathRootCanonical = pathRootCanonical;
            this.safRoot = safRoot;
        }

        boolean isPath() {
            return "path".equals(mode) && pathRoot != null && pathRootCanonical != null;
        }

        boolean isSaf() {
            return "saf".equals(mode) && safRoot != null;
        }
    }

    private static class NodeMeta {
        final String relPath;
        final String name;
        final boolean isDir;
        final long size;
        final long lastModified;

        NodeMeta(String relPath, String name, boolean isDir, long size, long lastModified) {
            this.relPath = relPath;
            this.name = name;
            this.isDir = isDir;
            this.size = size;
            this.lastModified = lastModified;
        }
    }

    @PluginMethod
    public synchronized void start(PluginCall call) {
        int requestedPort = call.getInt("port", DEFAULT_PORT);
        String rawBasePath = call.getString("basePath", "");
        String cleanBase = sanitizeBasePath(rawBasePath);
        if (cleanBase.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("running", false);
            err.put("error", "自定义路径不能为空");
            call.resolve(err);
            return;
        }

        applyHiddenPathsArray(call.getArray("hiddenPaths"));

        StorageContext ctx = resolveStorageContext();
        if (ctx == null) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("running", false);
            err.put("error", "请先在设置中绑定并授权手机本地文档目录");
            call.resolve(err);
            return;
        }

        String ip = resolveLanIpv4();
        if (ip == null || ip.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("running", false);
            err.put("error", "未检测到局域网 Wi-Fi 地址，请确认手机已连接 Wi-Fi");
            call.resolve(err);
            return;
        }

        if (running && serverSocket != null && !serverSocket.isClosed() && cleanBase.equals(activeBasePath)) {
            activeIp = ip;
            activeIpUrl = "http://" + activeIp + ":" + activePort + "/" + activeBasePath + "/";
            if (!mdnsActive) {
                mdnsActive = startMdnsResponder(activeIp);
            }
            activeUrl = mdnsActive
                ? ("http://" + MDNS_HOST_NAME + ":" + activePort + "/" + activeBasePath + "/")
                : activeIpUrl;
            lastAccessElapsedMs.set(SystemClock.elapsedRealtime());
            JSObject ok = new JSObject();
            ok.put("ok", true);
            ok.put("running", true);
            ok.put("url", activeUrl);
            ok.put("ipUrl", activeIpUrl);
            ok.put("mdnsHost", MDNS_HOST_NAME);
            ok.put("mdnsActive", mdnsActive);
            ok.put("ip", activeIp);
            ok.put("port", activePort);
            ok.put("basePath", activeBasePath);
            ok.put("ignoringBatteryOptimizations", isIgnoringBatteryOptimizations());
            call.resolve(ok);
            return;
        }

        stopInternal();

        // Single-device exclusivity on the same Wi-Fi: abort if another device is already serving feiread.local
        String existingPeerIp = detectExistingLanWebDavPeer(ip, requestedPort);
        if (existingPeerIp != null && !existingPeerIp.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("running", false);
            err.put("conflictIp", existingPeerIp);
            err.put("error", "当前 Wi-Fi 下已有其他设备开启网络磁盘（" + existingPeerIp + "），请先关闭该设备后再开启");
            call.resolve(err);
            return;
        }

        ServerSocket bound = null;
        int chosenPort = requestedPort;
        for (int i = 0; i < MAX_PORT_TRIES; i++) {
            int candidate = requestedPort + i;
            try {
                ServerSocket ss = new ServerSocket(candidate);
                ss.setReuseAddress(true);
                bound = ss;
                chosenPort = candidate;
                break;
            } catch (IOException ignored) {
            }
        }

        if (bound == null) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("running", false);
            err.put("error", "局域网 WebDAV 端口均被占用，请稍后重试");
            call.resolve(err);
            return;
        }

        this.serverSocket = bound;
        this.activePort = chosenPort;
        this.activeIp = ip;
        this.activeBasePath = cleanBase;
        this.activeIpUrl = "http://" + activeIp + ":" + activePort + "/" + activeBasePath + "/";
        this.running = true;
        this.lastAccessElapsedMs.set(SystemClock.elapsedRealtime());

        this.acceptExecutor = Executors.newSingleThreadExecutor();
        this.workerExecutor = Executors.newCachedThreadPool();
        this.debounceScheduler = Executors.newSingleThreadScheduledExecutor();

        this.mdnsActive = startMdnsResponder(this.activeIp);
        this.activeUrl = this.mdnsActive
            ? ("http://" + MDNS_HOST_NAME + ":" + activePort + "/" + activeBasePath + "/")
            : this.activeIpUrl;

        final ServerSocket ssRef = bound;
        this.acceptExecutor.execute(() -> acceptLoop(ssRef));
        startKeepAliveService(this.activeUrl);
        registerWifiChangeMonitor();
        startIdleAutoStopWatchdog();

        if (this.mdnsActive) {
            final String ipCopy = this.activeIp;
            ScheduledExecutorService sched = this.debounceScheduler;
            if (sched != null && !sched.isShutdown()) {
                sched.schedule(() -> announceMdnsOnce(ipCopy, MDNS_TTL_SECONDS), 1000L, TimeUnit.MILLISECONDS);
            }
        }

        JSObject ok = new JSObject();
        ok.put("ok", true);
        ok.put("running", true);
        ok.put("url", activeUrl);
        ok.put("ipUrl", activeIpUrl);
        ok.put("mdnsHost", MDNS_HOST_NAME);
        ok.put("mdnsActive", mdnsActive);
        ok.put("ip", activeIp);
        ok.put("port", activePort);
        ok.put("basePath", activeBasePath);
        ok.put("ignoringBatteryOptimizations", isIgnoringBatteryOptimizations());
        call.resolve(ok);
    }

    @PluginMethod
    public synchronized void stop(PluginCall call) {
        stopInternal();
        JSObject ok = new JSObject();
        ok.put("ok", true);
        call.resolve(ok);
    }

    @PluginMethod
    public void updateHiddenPaths(PluginCall call) {
        applyHiddenPathsArray(call.getArray("hiddenPaths"));
        JSObject ok = new JSObject();
        ok.put("ok", true);
        call.resolve(ok);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        pruneExpiredLocks();
        JSObject res = new JSObject();
        res.put("running", running);
        res.put("url", running ? activeUrl : "");
        res.put("ipUrl", running ? activeIpUrl : "");
        res.put("mdnsHost", MDNS_HOST_NAME);
        res.put("mdnsActive", running && mdnsActive);
        res.put("ip", running ? activeIp : "");
        res.put("port", running ? activePort : 0);
        res.put("basePath", running ? activeBasePath : "");
        res.put("writeBusy", inFlightWrites.get() > 0 || (System.currentTimeMillis() - lastWriteAt.get() < 1600L));
        res.put("lastWriteAt", lastWriteAt.get());
        res.put("activeLocks", activeLocks.size());
        res.put("ignoringBatteryOptimizations", isIgnoringBatteryOptimizations());
        call.resolve(res);
    }

    @PluginMethod
    public void getKeepAliveStatus(PluginCall call) {
        JSObject res = new JSObject();
        res.put("ignoringBatteryOptimizations", isIgnoringBatteryOptimizations());
        call.resolve(res);
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        if (isIgnoringBatteryOptimizations()) {
            JSObject res = new JSObject();
            res.put("ignoring", true);
            res.put("opened", false);
            call.resolve(res);
            return;
        }
        Context ctx = getContext();
        if (ctx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            JSObject res = new JSObject();
            res.put("ignoring", true);
            res.put("opened", false);
            call.resolve(res);
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + ctx.getPackageName()));
            startActivityForResult(call, intent, "onBatteryOptResult");
            return;
        } catch (Exception ignored) {
        }
        try {
            Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            startActivityForResult(call, fallback, "onBatteryOptResult");
        } catch (Exception e) {
            JSObject res = new JSObject();
            res.put("ignoring", isIgnoringBatteryOptimizations());
            res.put("opened", false);
            call.resolve(res);
        }
    }

    @ActivityCallback
    private void onBatteryOptResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject res = new JSObject();
        res.put("ignoring", isIgnoringBatteryOptimizations());
        res.put("opened", true);
        call.resolve(res);
    }

    private boolean isIgnoringBatteryOptimizations() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        Context ctx = getContext();
        if (ctx == null) return false;
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopInternal();
        super.handleOnDestroy();
    }

    private void applyHiddenPathsArray(JSArray arr) {
        hiddenRelPaths.clear();
        if (arr == null) return;
        for (int i = 0; i < arr.length(); i++) {
            String raw = arr.optString(i, "");
            String norm = normalizeRelPathStrict(raw);
            if (norm != null && !norm.isEmpty()) {
                hiddenRelPaths.add(norm.toLowerCase(Locale.ROOT));
            }
        }
    }

    private void stopWithReason(String reason) {
        boolean wasRunning;
        synchronized (this) {
            wasRunning = running;
            stopInternal();
        }
        if (wasRunning) {
            Thread.interrupted();
            JSObject payload = new JSObject();
            payload.put("reason", reason != null ? reason : "manual");
            payload.put("stoppedAt", System.currentTimeMillis());
            notifyListeners("webdavStopped", payload);
        }
    }

    private synchronized void stopInternal() {
        running = false;
        stopMdnsResponder();
        activeUrl = "";
        activeIpUrl = "";
        mdnsActive = false;
        activeLocks.clear();
        unregisterWifiChangeMonitor();
        synchronized (changeBufferLock) {
            if (pendingNotifyFuture != null) {
                pendingNotifyFuture.cancel(false);
                pendingNotifyFuture = null;
            }
            if (wifiCheckFuture != null) {
                wifiCheckFuture.cancel(false);
                wifiCheckFuture = null;
            }
            if (idleAutoStopFuture != null) {
                idleAutoStopFuture.cancel(false);
                idleAutoStopFuture = null;
            }
            pendingRenames.clear();
            pendingTouchedPaths.clear();
            hasPendingMutation = false;
        }
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
            }
            serverSocket = null;
        }
        if (acceptExecutor != null) {
            acceptExecutor.shutdownNow();
            acceptExecutor = null;
        }
        if (workerExecutor != null) {
            workerExecutor.shutdownNow();
            workerExecutor = null;
        }
        if (debounceScheduler != null) {
            debounceScheduler.shutdownNow();
            debounceScheduler = null;
        }
        stopKeepAliveService();
    }

    private boolean startMdnsResponder(String ipv4Str) {
        stopMdnsResponder();
        if (ipv4Str == null || ipv4Str.isEmpty()) return false;
        try {
            InetAddress ipAddr = InetAddress.getByName(ipv4Str);
            byte[] ipv4Bytes = ipAddr.getAddress();
            if (ipv4Bytes == null || ipv4Bytes.length != 4) return false;

            Context ctx = getContext();
            if (ctx != null) {
                try {
                    WifiManager wm = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                    if (wm != null) {
                        WifiManager.MulticastLock lock = wm.createMulticastLock("FeiRead:LanWebDavMdnsLock");
                        lock.setReferenceCounted(false);
                        lock.acquire();
                        mdnsMulticastLock = lock;
                    }
                } catch (Exception ignored) {
                }
            }

            InetAddress group = InetAddress.getByName(MDNS_GROUP_IP);
            MulticastSocket socket = new MulticastSocket(null);
            socket.setReuseAddress(true);
            socket.bind(new InetSocketAddress(MDNS_PORT));
            socket.setTimeToLive(255);
            socket.setSoTimeout(2000);

            NetworkInterface wifiIface = null;
            try {
                wifiIface = NetworkInterface.getByInetAddress(ipAddr);
            } catch (Exception ignored) {
            }
            if (wifiIface != null) {
                try {
                    socket.setNetworkInterface(wifiIface);
                    socket.joinGroup(new InetSocketAddress(group, MDNS_PORT), wifiIface);
                } catch (Exception e) {
                    socket.joinGroup(group);
                }
            } else {
                socket.joinGroup(group);
            }

            this.mdnsSocket = socket;
            this.mdnsExecutor = Executors.newSingleThreadExecutor();
            final MulticastSocket msRef = socket;
            final InetAddress groupRef = group;
            final byte[] ipBytesRef = ipv4Bytes;
            this.mdnsExecutor.execute(() -> mdnsListenLoop(msRef, groupRef, ipBytesRef));

            sendMdnsPacket(msRef, groupRef, MDNS_PORT, buildMdnsAResponse(0, false, ipBytesRef, MDNS_TTL_SECONDS, true));
            return true;
        } catch (Exception e) {
            stopMdnsResponder();
            return false;
        }
    }

    private void announceMdnsOnce(String ipv4Str, int ttlSeconds) {
        if (!running && ttlSeconds > 0) return;
        MulticastSocket ms = this.mdnsSocket;
        if (ms == null || ms.isClosed() || ipv4Str == null || ipv4Str.isEmpty()) return;
        try {
            byte[] ipv4Bytes = InetAddress.getByName(ipv4Str).getAddress();
            if (ipv4Bytes == null || ipv4Bytes.length != 4) return;
            InetAddress group = InetAddress.getByName(MDNS_GROUP_IP);
            sendMdnsPacket(ms, group, MDNS_PORT, buildMdnsAResponse(0, false, ipv4Bytes, ttlSeconds, true));
        } catch (Exception ignored) {
        }
    }

    private void stopMdnsResponder() {
        MulticastSocket ms = this.mdnsSocket;
        this.mdnsSocket = null;
        this.mdnsActive = false;

        // Send RFC 6762 goodbye packet (TTL=0) so Windows immediately flushes old IP on device switch
        if (ms != null && !ms.isClosed() && activeIp != null && !activeIp.isEmpty()) {
            try {
                byte[] ipv4Bytes = InetAddress.getByName(activeIp).getAddress();
                if (ipv4Bytes != null && ipv4Bytes.length == 4) {
                    InetAddress group = InetAddress.getByName(MDNS_GROUP_IP);
                    sendMdnsPacket(ms, group, MDNS_PORT, buildMdnsAResponse(0, false, ipv4Bytes, 0, true));
                }
            } catch (Exception ignored) {
            }
        }
        if (ms != null) {
            try {
                ms.close();
            } catch (Exception ignored) {
            }
        }
        if (mdnsExecutor != null) {
            mdnsExecutor.shutdownNow();
            mdnsExecutor = null;
        }
        WifiManager.MulticastLock lock = this.mdnsMulticastLock;
        this.mdnsMulticastLock = null;
        if (lock != null) {
            try {
                if (lock.isHeld()) {
                    lock.release();
                }
            } catch (Exception ignored) {
            }
        }
    }

    private void mdnsListenLoop(MulticastSocket socket, InetAddress group, byte[] ipv4Bytes) {
        byte[] buf = new byte[1500];
        while (running && !socket.isClosed()) {
            try {
                DatagramPacket packet = new DatagramPacket(buf, buf.length);
                socket.receive(packet);
                if (!running) break;
                int len = packet.getLength();
                if (len < 12) continue;

                int txId = ((buf[0] & 0xFF) << 8) | (buf[1] & 0xFF);
                int flags = ((buf[2] & 0xFF) << 8) | (buf[3] & 0xFF);
                if ((flags & 0x8000) != 0) continue; // Only handle queries (QR=0)

                int qdCount = ((buf[4] & 0xFF) << 8) | (buf[5] & 0xFF);
                if (qdCount <= 0 || qdCount > 32) continue;

                int pos = 12;
                int[] nextPos = new int[1];
                for (int q = 0; q < qdCount && pos < len; q++) {
                    String qname = readDnsName(buf, len, pos, nextPos);
                    if (qname == null) break;
                    pos = nextPos[0];
                    if (pos + 4 > len) break;
                    int qType = ((buf[pos] & 0xFF) << 8) | (buf[pos + 1] & 0xFF);
                    int qClass = ((buf[pos + 2] & 0xFF) << 8) | (buf[pos + 3] & 0xFF);
                    pos += 4;

                    int rawClass = qClass & 0x7FFF;
                    boolean unicastRequested = (qClass & 0x8000) != 0;
                    boolean matchesHost = MDNS_HOST_NAME.equalsIgnoreCase(qname);
                    boolean matchesType = (qType == 1 || qType == 255);
                    boolean matchesClass = (rawClass == 1 || rawClass == 255);

                    if (matchesHost && matchesType && matchesClass) {
                        if (packet.getPort() != MDNS_PORT) {
                            byte[] legacyResp = buildMdnsAResponse(txId, true, ipv4Bytes, MDNS_LEGACY_TTL_SECONDS, false);
                            sendMdnsPacket(socket, packet.getAddress(), packet.getPort(), legacyResp);
                        } else {
                            byte[] resp = buildMdnsAResponse(0, false, ipv4Bytes, MDNS_TTL_SECONDS, true);
                            if (unicastRequested) {
                                sendMdnsPacket(socket, packet.getAddress(), MDNS_PORT, resp);
                            }
                            sendMdnsPacket(socket, group, MDNS_PORT, resp);
                        }
                        break;
                    }
                }
            } catch (SocketTimeoutException ignored) {
            } catch (IOException e) {
                if (!running || socket.isClosed()) break;
            } catch (Exception ignored) {
            }
        }
    }

    private String detectExistingLanWebDavPeer(String selfIp, int basePort) {
        if (selfIp == null || selfIp.isEmpty()) return null;
        WifiManager.MulticastLock probeLock = null;
        MulticastSocket probeSocket = null;
        try {
            Context ctx = getContext();
            if (ctx != null) {
                try {
                    WifiManager wm = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                    if (wm != null) {
                        probeLock = wm.createMulticastLock("FeiRead:LanWebDavProbeLock");
                        probeLock.setReferenceCounted(false);
                        probeLock.acquire();
                    }
                } catch (Exception ignored) {
                }
            }

            InetAddress selfAddr = InetAddress.getByName(selfIp);
            InetAddress group = InetAddress.getByName(MDNS_GROUP_IP);

            probeSocket = new MulticastSocket();
            probeSocket.setTimeToLive(255);
            try {
                NetworkInterface wifiIface = NetworkInterface.getByInetAddress(selfAddr);
                if (wifiIface != null) {
                    probeSocket.setNetworkInterface(wifiIface);
                }
            } catch (Exception ignored) {
            }

            int txId = (int) (SystemClock.elapsedRealtime() & 0xFFFF);
            if (txId == 0) txId = 0x4657;
            byte[] queryPayload = buildMdnsAQuery(txId);
            byte[] recvBuf = new byte[1500];

            for (int attempt = 0; attempt < 2; attempt++) {
                sendMdnsPacket(probeSocket, group, MDNS_PORT, queryPayload);
                long deadline = SystemClock.elapsedRealtime() + 350L;
                while (true) {
                    long remaining = deadline - SystemClock.elapsedRealtime();
                    if (remaining <= 0L) break;
                    probeSocket.setSoTimeout((int) Math.max(20L, remaining));
                    try {
                        DatagramPacket resp = new DatagramPacket(recvBuf, recvBuf.length);
                        probeSocket.receive(resp);
                        String peerIp = extractMdnsAResponseIp(recvBuf, resp.getLength());
                        if (peerIp == null || peerIp.isEmpty() || peerIp.equals(selfIp) || peerIp.startsWith("127.")) {
                            continue;
                        }
                        if (probeTcpAlive(peerIp, basePort, 350) || probeTcpAlive(peerIp, basePort + 1, 300)) {
                            return peerIp;
                        }
                    } catch (SocketTimeoutException ignored) {
                        break;
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (probeSocket != null) {
                try {
                    probeSocket.close();
                } catch (Exception ignored) {
                }
            }
            if (probeLock != null) {
                try {
                    if (probeLock.isHeld()) {
                        probeLock.release();
                    }
                } catch (Exception ignored) {
                }
            }
        }
        return null;
    }

    private static boolean probeTcpAlive(String ip, int port, int timeoutMs) {
        if (ip == null || ip.isEmpty() || port <= 0) return false;
        Socket s = null;
        try {
            s = new Socket();
            s.connect(new InetSocketAddress(ip, port), timeoutMs);
            return true;
        } catch (Exception ignored) {
            return false;
        } finally {
            closeQuietly(s);
        }
    }

    private static byte[] buildMdnsAQuery(int txId) {
        ByteArrayOutputStream baos = new ByteArrayOutputStream(48);
        baos.write((txId >>> 8) & 0xFF);
        baos.write(txId & 0xFF);
        baos.write(0x00); // QR=0 Query
        baos.write(0x00);
        baos.write(0x00);
        baos.write(0x01); // QDCOUNT=1
        baos.write(0x00);
        baos.write(0x00); // ANCOUNT=0
        baos.write(0x00);
        baos.write(0x00); // NSCOUNT=0
        baos.write(0x00);
        baos.write(0x00); // ARCOUNT=0
        writeDnsName(baos, MDNS_HOST_NAME);
        baos.write(0x00);
        baos.write(0x01); // QTYPE=A
        baos.write(0x00);
        baos.write(0x01); // QCLASS=IN
        return baos.toByteArray();
    }

    private static String extractMdnsAResponseIp(byte[] data, int len) {
        if (data == null || len < 12) return null;
        int flags = ((data[2] & 0xFF) << 8) | (data[3] & 0xFF);
        if ((flags & 0x8000) == 0) return null; // Not a response
        int qdCount = ((data[4] & 0xFF) << 8) | (data[5] & 0xFF);
        int anCount = ((data[6] & 0xFF) << 8) | (data[7] & 0xFF);
        if (anCount <= 0 || anCount > 32) return null;

        int pos = 12;
        int[] nextPos = new int[1];
        for (int q = 0; q < qdCount && pos < len; q++) {
            String qn = readDnsName(data, len, pos, nextPos);
            if (qn == null) return null;
            pos = nextPos[0] + 4;
            if (pos > len) return null;
        }

        for (int a = 0; a < anCount && pos < len; a++) {
            String name = readDnsName(data, len, pos, nextPos);
            if (name == null) return null;
            pos = nextPos[0];
            if (pos + 10 > len) return null;
            int rType = ((data[pos] & 0xFF) << 8) | (data[pos + 1] & 0xFF);
            long ttl = ((long) (data[pos + 4] & 0xFF) << 24)
                | ((long) (data[pos + 5] & 0xFF) << 16)
                | ((long) (data[pos + 6] & 0xFF) << 8)
                | ((long) (data[pos + 7] & 0xFF));
            int rdLen = ((data[pos + 8] & 0xFF) << 8) | (data[pos + 9] & 0xFF);
            pos += 10;
            if (pos + rdLen > len) return null;

            if (MDNS_HOST_NAME.equalsIgnoreCase(name) && rType == 1 && rdLen == 4 && ttl > 0L) {
                return (data[pos] & 0xFF) + "."
                    + (data[pos + 1] & 0xFF) + "."
                    + (data[pos + 2] & 0xFF) + "."
                    + (data[pos + 3] & 0xFF);
            }
            pos += rdLen;
        }
        return null;
    }

    private static void sendMdnsPacket(MulticastSocket socket, InetAddress addr, int port, byte[] payload) {
        if (socket == null || socket.isClosed() || addr == null || payload == null) return;
        try {
            DatagramPacket respPacket = new DatagramPacket(payload, payload.length, addr, port);
            socket.send(respPacket);
        } catch (Exception ignored) {
        }
    }

    private static byte[] buildMdnsAResponse(
        int txId,
        boolean includeQuestion,
        byte[] ipv4Bytes,
        int ttlSeconds,
        boolean cacheFlush
    ) {
        ByteArrayOutputStream baos = new ByteArrayOutputStream(64);
        baos.write((txId >>> 8) & 0xFF);
        baos.write(txId & 0xFF);
        baos.write(0x84); // QR=1, AA=1
        baos.write(0x00);
        baos.write(0x00);
        baos.write(includeQuestion ? 0x01 : 0x00); // QDCOUNT
        baos.write(0x00);
        baos.write(0x01); // ANCOUNT=1
        baos.write(0x00);
        baos.write(0x00); // NSCOUNT=0
        baos.write(0x00);
        baos.write(0x00); // ARCOUNT=0

        if (includeQuestion) {
            writeDnsName(baos, MDNS_HOST_NAME);
            baos.write(0x00);
            baos.write(0x01); // QTYPE=A
            baos.write(0x00);
            baos.write(0x01); // QCLASS=IN
        }

        writeDnsName(baos, MDNS_HOST_NAME);
        baos.write(0x00);
        baos.write(0x01); // TYPE=A
        baos.write(cacheFlush ? 0x80 : 0x00);
        baos.write(0x01); // CLASS=IN (+ optional Cache-Flush bit)
        baos.write((ttlSeconds >>> 24) & 0xFF);
        baos.write((ttlSeconds >>> 16) & 0xFF);
        baos.write((ttlSeconds >>> 8) & 0xFF);
        baos.write(ttlSeconds & 0xFF);
        baos.write(0x00);
        baos.write(0x04); // RDLENGTH=4
        baos.write(ipv4Bytes, 0, 4);
        return baos.toByteArray();
    }

    private static void writeDnsName(ByteArrayOutputStream baos, String hostName) {
        String[] labels = hostName.split("\\\\.");
        for (String label : labels) {
            byte[] bytes = label.getBytes(StandardCharsets.US_ASCII);
            baos.write(bytes.length & 0x3F);
            baos.write(bytes, 0, bytes.length);
        }
        baos.write(0x00);
    }

    private static String readDnsName(byte[] data, int len, int offset, int[] nextOffsetOut) {
        StringBuilder sb = new StringBuilder();
        int pos = offset;
        int endPos = -1;
        int jumps = 0;
        while (pos < len) {
            int b = data[pos] & 0xFF;
            if (b == 0) {
                if (endPos < 0) endPos = pos + 1;
                break;
            }
            if ((b & 0xC0) == 0xC0) {
                if (pos + 1 >= len) return null;
                if (endPos < 0) endPos = pos + 2;
                int ptr = ((b & 0x3F) << 8) | (data[pos + 1] & 0xFF);
                if (ptr >= len || ++jumps > 10) return null;
                pos = ptr;
                continue;
            }
            if ((b & 0xC0) != 0) return null;
            pos++;
            if (pos + b > len) return null;
            if (sb.length() > 0) sb.append('.');
            sb.append(new String(data, pos, b, StandardCharsets.US_ASCII));
            pos += b;
        }
        if (endPos < 0) return null;
        nextOffsetOut[0] = endPos;
        return sb.toString();
    }

    private void registerWifiChangeMonitor() {
        unregisterWifiChangeMonitor();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            NetworkRequest req = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .build();
            ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onLost(Network network) {
                    scheduleWifiIntegrityCheck();
                }

                @Override
                public void onLinkPropertiesChanged(Network network, LinkProperties linkProperties) {
                    scheduleWifiIntegrityCheck();
                }
            };
            cm.registerNetworkCallback(req, cb);
            this.wifiNetworkCallback = cb;
        } catch (Exception ignored) {
        }
    }

    private void unregisterWifiChangeMonitor() {
        if (wifiNetworkCallback == null) return;
        try {
            Context ctx = getContext();
            if (ctx != null) {
                ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    cm.unregisterNetworkCallback(wifiNetworkCallback);
                }
            }
        } catch (Exception ignored) {
        }
        wifiNetworkCallback = null;
    }

    private void scheduleWifiIntegrityCheck() {
        if (!running) return;
        synchronized (changeBufferLock) {
            if (wifiCheckFuture != null) {
                wifiCheckFuture.cancel(false);
                wifiCheckFuture = null;
            }
            ScheduledExecutorService sched = debounceScheduler;
            if (sched == null || sched.isShutdown()) return;
            wifiCheckFuture = sched.schedule(this::verifyWifiStillActive, WIFI_CHECK_GRACE_MS, TimeUnit.MILLISECONDS);
        }
    }

    private void verifyWifiStillActive() {
        if (!running) return;
        String currentIp = resolveLanIpv4();
        boolean wifiConnected = isWifiTransportActive();
        if (!wifiConnected || currentIp == null || currentIp.isEmpty() || !currentIp.equals(activeIp)) {
            stopWithReason("wifi_changed");
        }
    }

    private void startIdleAutoStopWatchdog() {
        synchronized (changeBufferLock) {
            if (idleAutoStopFuture != null) {
                idleAutoStopFuture.cancel(false);
                idleAutoStopFuture = null;
            }
            ScheduledExecutorService sched = debounceScheduler;
            if (sched == null || sched.isShutdown()) return;
            idleAutoStopFuture = sched.scheduleWithFixedDelay(
                this::checkIdleAutoStop,
                IDLE_CHECK_INTERVAL_SEC,
                IDLE_CHECK_INTERVAL_SEC,
                TimeUnit.SECONDS
            );
        }
    }

    private void checkIdleAutoStop() {
        if (!running) return;
        if (inFlightWrites.get() > 0) {
            lastAccessElapsedMs.set(SystemClock.elapsedRealtime());
            return;
        }
        long last = lastAccessElapsedMs.get();
        if (last > 0L && (SystemClock.elapsedRealtime() - last) >= IDLE_AUTO_STOP_MS) {
            stopWithReason("idle_timeout");
        }
    }

    private boolean isWifiTransportActive() {
        try {
            Context ctx = getContext();
            if (ctx == null) return false;
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network activeNet = cm.getActiveNetwork();
                if (activeNet != null) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(activeNet);
                    if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        return true;
                    }
                }
                for (Network net : cm.getAllNetworks()) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                    if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        return true;
                    }
                }
                return false;
            }
            return true;
        } catch (Exception e) {
            return true;
        }
    }

    private void startKeepAliveService(String url) {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            Intent intent = new Intent(ctx, LanWebDavKeepAliveService.class);
            intent.putExtra(LanWebDavKeepAliveService.EXTRA_URL, url);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent);
            } else {
                ctx.startService(intent);
            }
        } catch (Exception ignored) {
        }
    }

    private void stopKeepAliveService() {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            Intent intent = new Intent(ctx, LanWebDavKeepAliveService.class);
            ctx.stopService(intent);
        } catch (Exception ignored) {
        }
    }

    private void acceptLoop(ServerSocket ss) {
        while (running && !ss.isClosed()) {
            try {
                final Socket client = ss.accept();
                if (!running) {
                    closeQuietly(client);
                    break;
                }
                ExecutorService pool = workerExecutor;
                if (pool != null && !pool.isShutdown()) {
                    pool.execute(() -> handleClientConnection(client));
                } else {
                    closeQuietly(client);
                }
            } catch (IOException e) {
                if (!running) break;
            }
        }
    }

    private void handleClientConnection(Socket socket) {
        try {
            socket.setTcpNoDelay(true);
            socket.setKeepAlive(true);

            InetAddress remoteAddr = socket.getInetAddress();
            if (!isAllowedLanAddress(remoteAddr)) {
                OutputStream out = socket.getOutputStream();
                writeSimpleResponse(out, 403, "Forbidden", "LAN only", false, null);
                return;
            }

            BufferedInputStream in = new BufferedInputStream(socket.getInputStream(), 16384);
            OutputStream out = socket.getOutputStream();

            int reqCount = 0;
            while (running && reqCount < MAX_KEEP_ALIVE_REQS) {
                // Short idle timeout on reused connections avoids half-open TCP stalls when phone sleeps
                socket.setSoTimeout(reqCount == 0 ? INITIAL_SOCKET_TIMEOUT_MS : IDLE_SOCKET_TIMEOUT_MS);
                String headerBlock = readHeaderBlock(in);
                if (headerBlock == null || headerBlock.trim().isEmpty()) {
                    break;
                }
                reqCount++;
                lastAccessElapsedMs.set(SystemClock.elapsedRealtime());
                socket.setSoTimeout(ACTIVE_SOCKET_TIMEOUT_MS);

                String[] lines = headerBlock.split("\\r\\n");
                if (lines.length == 0) break;
                String[] reqParts = lines[0].split(" ");
                if (reqParts.length < 2) {
                    writeSimpleResponse(out, 400, "Bad Request", "Malformed request", false, null);
                    break;
                }

                String method = reqParts[0].trim().toUpperCase(Locale.ROOT);
                String rawTarget = reqParts[1].trim();
                String httpVersion = reqParts.length >= 3 ? reqParts[2].trim().toUpperCase(Locale.ROOT) : "HTTP/1.1";

                Map<String, String> headers = new HashMap<>();
                for (int i = 1; i < lines.length; i++) {
                    int colon = lines[i].indexOf(':');
                    if (colon > 0) {
                        String k = lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT);
                        String v = lines[i].substring(colon + 1).trim();
                        headers.put(k, v);
                    }
                }

                String connHeader = headers.get("connection");
                boolean clientWantsKeepAlive = "HTTP/1.1".equals(httpVersion)
                    ? (connHeader == null || !connHeader.toLowerCase(Locale.ROOT).contains("close"))
                    : (connHeader != null && connHeader.toLowerCase(Locale.ROOT).contains("keep-alive"));
                boolean keepAlive = clientWantsKeepAlive && (reqCount < MAX_KEEP_ALIVE_REQS);

                String expect = headers.get("expect");
                if (expect != null && expect.toLowerCase(Locale.ROOT).contains("100-continue")) {
                    out.write("HTTP/1.1 100 Continue\\r\\n\\r\\n".getBytes(StandardCharsets.US_ASCII));
                    out.flush();
                }

                boolean canKeepAlive = dispatchRequest(method, rawTarget, headers, in, out, keepAlive);
                lastAccessElapsedMs.set(SystemClock.elapsedRealtime());
                if (!canKeepAlive || !keepAlive) {
                    break;
                }
            }
        } catch (SocketTimeoutException ignored) {
        } catch (Exception ignored) {
        } finally {
            closeQuietly(socket);
        }
    }

    private boolean dispatchRequest(
        String method,
        String rawTarget,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive
    ) throws IOException {
        // Strip scheme/host if absolute-URI was sent
        String pathOnly = rawTarget;
        if (pathOnly.startsWith("http://") || pathOnly.startsWith("https://")) {
            int slashIdx = pathOnly.indexOf('/', pathOnly.indexOf("://") + 3);
            pathOnly = slashIdx >= 0 ? pathOnly.substring(slashIdx) : "/";
        }
        int qIdx = pathOnly.indexOf('?');
        if (qIdx >= 0) {
            pathOnly = pathOnly.substring(0, qIdx);
        }

        // Allow Windows Mini-Redirector root OPTIONS probe without exposing path or listing
        if ("OPTIONS".equals(method) && ("/".equals(pathOnly) || "*".equals(pathOnly))) {
            drainSmallRequestBody(headers, in);
            Map<String, String> extra = new HashMap<>();
            extra.put("DAV", "1, 2");
            extra.put("MS-Author-Via", "DAV");
            extra.put("Allow", "OPTIONS");
            writeBytesResponse(out, 200, "OK", "text/plain; charset=utf-8", new byte[0], keepAlive, extra);
            return true;
        }

        String relPath = extractRelPathFromUrlPath(pathOnly);
        if (relPath == null) {
            boolean drained = drainRequestBodySafely(headers, in);
            writeSimpleResponse(out, 404, "Not Found", "Not Found", keepAlive && drained, null);
            return drained;
        }

        if ("OPTIONS".equals(method)) {
            drainSmallRequestBody(headers, in);
            Map<String, String> extra = new HashMap<>();
            extra.put("DAV", "1, 2");
            extra.put("MS-Author-Via", "DAV");
            extra.put(
                "Allow",
                "OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, COPY, MOVE, LOCK, UNLOCK"
            );
            writeBytesResponse(out, 200, "OK", "text/plain; charset=utf-8", new byte[0], keepAlive, extra);
            return true;
        }

        if (isForbiddenInternalPath(relPath)) {
            boolean drained = drainRequestBodySafely(headers, in);
            writeSimpleResponse(out, 403, "Forbidden", "Forbidden", keepAlive && drained, null);
            return drained;
        }

        if (isExplorerJunkPath(relPath)) {
            boolean drained = drainRequestBodySafely(headers, in);
            int code = ("PUT".equals(method) || "MKCOL".equals(method)) ? 403 : 404;
            String reason = code == 403 ? "Forbidden" : "Not Found";
            writeSimpleResponse(out, code, reason, reason, keepAlive && drained, null);
            return drained;
        }

        StorageContext ctx = resolveStorageContext();
        if (ctx == null) {
            boolean drained = drainRequestBodySafely(headers, in);
            writeSimpleResponse(out, 503, "Service Unavailable", "Local storage not ready", keepAlive && drained, null);
            return drained;
        }

        switch (method) {
            case "PROPFIND":
                return handlePropfind(ctx, relPath, headers, in, out, keepAlive);
            case "GET":
                return handleGetOrHead(ctx, relPath, headers, in, out, keepAlive, false);
            case "HEAD":
                return handleGetOrHead(ctx, relPath, headers, in, out, keepAlive, true);
            case "PUT":
                return handlePut(ctx, relPath, headers, in, out, keepAlive);
            case "MKCOL":
                return handleMkcol(ctx, relPath, headers, in, out, keepAlive);
            case "DELETE":
                return handleDelete(ctx, relPath, headers, in, out, keepAlive);
            case "MOVE":
                return handleMoveOrCopy(ctx, relPath, headers, in, out, keepAlive, true);
            case "COPY":
                return handleMoveOrCopy(ctx, relPath, headers, in, out, keepAlive, false);
            case "LOCK":
                return handleLock(ctx, relPath, headers, in, out, keepAlive);
            case "UNLOCK":
                return handleUnlock(relPath, headers, in, out, keepAlive);
            case "PROPPATCH":
                return handleProppatch(ctx, relPath, headers, in, out, keepAlive);
            default: {
                boolean drained = drainRequestBodySafely(headers, in);
                writeSimpleResponse(out, 405, "Method Not Allowed", "Method Not Allowed", keepAlive && drained, null);
                return drained;
            }
        }
    }

    private boolean handlePropfind(
        StorageContext ctx,
        String relPath,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive
    ) throws IOException {
        drainSmallRequestBody(headers, in);
        String depthHeader = headers.get("depth");
        int depth = 1;
        if ("0".equals(depthHeader)) {
            depth = 0;
        } else if ("1".equals(depthHeader)) {
            depth = 1;
        } else if ("infinity".equalsIgnoreCase(depthHeader)) {
            depth = 1;
        }

        List<NodeMeta> items = new ArrayList<>();
        LocalStoragePlugin.WORKSPACE_IO_LOCK.readLock().lock();
        try {
            NodeMeta target = statNode(ctx, relPath);
            if (target == null) {
                writeSimpleResponse(out, 404, "Not Found", "Not Found", keepAlive, null);
                return true;
            }
            items.add(target);
            if (target.isDir && depth >= 1) {
                List<NodeMeta> children = listVisibleChildren(ctx, relPath);
                items.addAll(children);
            }
        } finally {
            LocalStoragePlugin.WORKSPACE_IO_LOCK.readLock().unlock();
        }

        pruneExpiredLocks();
        StringBuilder xml = new StringBuilder(1024);
        xml.append("<?xml version=\\"1.0\\" encoding=\\"utf-8\\"?>\\n");
        xml.append("<D:multistatus xmlns:D=\\"DAV:\\">\\n");
        for (NodeMeta node : items) {
            appendPropfindResponse(xml, node);
        }
        xml.append("</D:multistatus>");
        byte[] body = xml.toString().getBytes(StandardCharsets.UTF_8);
        writeBytesResponse(out, 207, "Multi-Status", "application/xml; charset=utf-8", body, keepAlive, null);
        return true;
    }

    private void appendPropfindResponse(StringBuilder xml, NodeMeta node) {
        String href = buildDavHref(node.relPath, node.isDir);
        String displayName = node.relPath.isEmpty() ? activeBasePath : node.name;
        String lastModHttp = formatHttpDate(node.lastModified);
        String creationIso = formatIsoDate(node.lastModified);
        String etag = computeEtag(node);

        xml.append("  <D:response>\\n");
        xml.append("    <D:href>").append(xmlEscape(href)).append("</D:href>\\n");
        xml.append("    <D:propstat>\\n");
        xml.append("      <D:prop>\\n");
        xml.append("        <D:displayname>").append(xmlEscape(displayName)).append("</D:displayname>\\n");
        xml.append("        <D:creationdate>").append(creationIso).append("</D:creationdate>\\n");
        xml.append("        <D:getlastmodified>").append(lastModHttp).append("</D:getlastmodified>\\n");
        xml.append("        <D:getetag>").append(xmlEscape(etag)).append("</D:getetag>\\n");
        if (node.isDir) {
            xml.append("        <D:resourcetype><D:collection/></D:resourcetype>\\n");
        } else {
            xml.append("        <D:resourcetype/>\\n");
            xml.append("        <D:getcontentlength>").append(Math.max(0L, node.size)).append("</D:getcontentlength>\\n");
            xml.append("        <D:getcontenttype>").append(xmlEscape(guessContentType(node.name))).append("</D:getcontenttype>\\n");
        }
        xml.append("        <D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>\\n");

        LockEntry lock = findLockForPath(node.relPath);
        if (lock != null) {
            xml.append("        <D:lockdiscovery>").append(buildActiveLockXml(lock)).append("</D:lockdiscovery>\\n");
        } else {
            xml.append("        <D:lockdiscovery/>\\n");
        }

        xml.append("      </D:prop>\\n");
        xml.append("      <D:status>HTTP/1.1 200 OK</D:status>\\n");
        xml.append("    </D:propstat>\\n");
        xml.append("  </D:response>\\n");
    }

    private boolean handleGetOrHead(
        StorageContext ctx,
        String relPath,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive,
        boolean headOnly
    ) throws IOException {
        drainSmallRequestBody(headers, in);
        byte[] fileBytes = null;
        NodeMeta meta = null;

        LocalStoragePlugin.WORKSPACE_IO_LOCK.readLock().lock();
        try {
            meta = statNode(ctx, relPath);
            if (meta == null) {
                writeSimpleResponse(out, 404, "Not Found", "Not Found", keepAlive, null);
                return true;
            }
            if (meta.isDir) {
                byte[] html = ("<html><body><h3>FeiRead LAN WebDAV</h3></body></html>").getBytes(StandardCharsets.UTF_8);
                Map<String, String> extra = new HashMap<>();
                extra.put("Last-Modified", formatHttpDate(meta.lastModified));
                extra.put("ETag", computeEtag(meta));
                writeBytesResponse(
                    out,
                    200,
                    "OK",
                    "text/html; charset=utf-8",
                    headOnly ? new byte[0] : html,
                    keepAlive,
                    extra,
                    html.length
                );
                return true;
            }
            if (!headOnly) {
                fileBytes = readNodeBytes(ctx, relPath);
                if (fileBytes == null) {
                    writeSimpleResponse(out, 404, "Not Found", "Not Found", keepAlive, null);
                    return true;
                }
            }
        } finally {
            LocalStoragePlugin.WORKSPACE_IO_LOCK.readLock().unlock();
        }

        long totalLen = headOnly ? Math.max(0L, meta.size) : fileBytes.length;
        String contentType = guessContentType(meta.name);
        Map<String, String> extra = new HashMap<>();
        extra.put("Accept-Ranges", "bytes");
        extra.put("Last-Modified", formatHttpDate(meta.lastModified));
        extra.put("ETag", computeEtag(meta));

        String rangeHeader = headers.get("range");
        if (!headOnly && rangeHeader != null && rangeHeader.toLowerCase(Locale.ROOT).startsWith("bytes=") && totalLen > 0) {
            long[] range = parseByteRange(rangeHeader.substring(6).trim(), totalLen);
            if (range == null) {
                extra.put("Content-Range", "bytes */" + totalLen);
                writeBytesResponse(out, 416, "Range Not Satisfiable", "text/plain", new byte[0], keepAlive, extra);
                return true;
            }
            int start = (int) range[0];
            int end = (int) range[1];
            int sliceLen = end - start + 1;
            byte[] slice = new byte[sliceLen];
            System.arraycopy(fileBytes, start, slice, 0, sliceLen);
            extra.put("Content-Range", "bytes " + start + "-" + end + "/" + totalLen);
            writeBytesResponse(out, 206, "Partial Content", contentType, slice, keepAlive, extra);
            return true;
        }

        writeBytesResponse(
            out,
            200,
            "OK",
            contentType,
            headOnly ? new byte[0] : fileBytes,
            keepAlive,
            extra,
            totalLen
        );
        return true;
    }

    private boolean handlePut(
        StorageContext ctx,
        String relPath,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive
    ) throws IOException {
        if (relPath.isEmpty() || getPathDepth(relPath) > 2) {
            boolean drained = drainRequestBodySafely(headers, in);
            writeSimpleResponse(out, 403, "Forbidden", "Only root and single-level folders are supported", keepAlive && drained, null);
            return drained;
        }

        // Stream request body to a temp cache file BEFORE acquiring WORKSPACE_IO_LOCK
        File tempFile = File.createTempFile("fei_dav_put_", ".tmp", getContext().getCacheDir());
        boolean streamOk = false;
        try {
            long written = readRequestBodyToFile(headers, in, tempFile, MAX_PUT_BYTES);
            if (written < 0) {
                writeSimpleResponse(out, 413, "Payload Too Large", "File exceeds 25MB limit", false, null);
                return false;
            }
            streamOk = true;

            onWriteStart();
            boolean existedBefore;
            NodeMeta updatedMeta;
            LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().lock();
            try {
                NodeMeta existing = statNode(ctx, relPath);
                if (existing != null && existing.isDir) {
                    writeSimpleResponse(out, 405, "Method Not Allowed", "Cannot overwrite directory", keepAlive, null);
                    return true;
                }
                existedBefore = existing != null;
                boolean ok = writeNodeFromTempFile(ctx, relPath, tempFile);
                if (!ok) {
                    writeSimpleResponse(out, 409, "Conflict", "Parent directory missing or write failed", keepAlive, null);
                    return true;
                }
                updatedMeta = statNode(ctx, relPath);
            } finally {
                LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().unlock();
                onWriteFinish(relPath, null);
            }

            Map<String, String> extra = new HashMap<>();
            if (updatedMeta != null) {
                extra.put("ETag", computeEtag(updatedMeta));
                extra.put("Last-Modified", formatHttpDate(updatedMeta.lastModified));
            }
            if (existedBefore) {
                writeBytesResponse(out, 204, "No Content", "text/plain", new byte[0], keepAlive, extra);
            } else {
                writeBytesResponse(out, 201, "Created", "text/plain", new byte[0], keepAlive, extra);
            }
            return true;
        } catch (IOException e) {
            if (!streamOk) return false;
            writeSimpleResponse(out, 500, "Internal Server Error", "Write failed", false, null);
            return false;
        } finally {
            tempFile.delete();
        }
    }

    private boolean handleMkcol(
        StorageContext ctx,
        String relPath,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive
    ) throws IOException {
        boolean drained = drainRequestBodySafely(headers, in);
        if (relPath.isEmpty() || getPathDepth(relPath) != 1 || LocalStoragePlugin.isReservedMediaDir(relPath)) {
            writeSimpleResponse(out, 403, "Forbidden", "Only single-level folders are supported", keepAlive && drained, null);
            return drained;
        }

        onWriteStart();
        int statusCode = 500;
        LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().lock();
        try {
            NodeMeta existing = statNode(ctx, relPath);
            if (existing != null) {
                statusCode = 405;
            } else {
                boolean created = createTopLevelDirectory(ctx, relPath);
                statusCode = created ? 201 : 409;
            }
        } finally {
            LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().unlock();
            onWriteFinish(statusCode == 201 ? relPath : null, null);
        }

        if (statusCode == 201) {
            writeBytesResponse(out, 201, "Created", "text/plain", new byte[0], keepAlive && drained, null);
        } else if (statusCode == 405) {
            writeSimpleResponse(out, 405, "Method Not Allowed", "Already exists", keepAlive && drained, null);
        } else {
            writeSimpleResponse(out, 409, "Conflict", "Could not create folder", keepAlive && drained, null);
        }
        return drained;
    }

    private boolean handleDelete(
        StorageContext ctx,
        String relPath,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive
    ) throws IOException {
        drainSmallRequestBody(headers, in);
        if (relPath.isEmpty()) {
            writeSimpleResponse(out, 403, "Forbidden", "Cannot delete root", keepAlive, null);
            return true;
        }

        onWriteStart();
        int statusCode = 500;
        LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().lock();
        try {
            NodeMeta existing = statNode(ctx, relPath);
            if (existing == null) {
                statusCode = 404;
            } else {
                boolean deleted = deleteNodeRecursive(ctx, relPath);
                statusCode = deleted ? 204 : 500;
            }
        } finally {
            LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().unlock();
            onWriteFinish(statusCode == 204 ? relPath : null, null);
        }

        if (statusCode == 204) {
            removeLocksForPathPrefix(relPath);
            writeBytesResponse(out, 204, "No Content", "text/plain", new byte[0], keepAlive, null);
        } else if (statusCode == 404) {
            writeSimpleResponse(out, 404, "Not Found", "Not Found", keepAlive, null);
        } else {
            writeSimpleResponse(out, 500, "Internal Server Error", "Delete failed", keepAlive, null);
        }
        return true;
    }

    private boolean handleMoveOrCopy(
        StorageContext ctx,
        String relPath,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive,
        boolean isMove
    ) throws IOException {
        drainSmallRequestBody(headers, in);
        String destHeader = headers.get("destination");
        if (destHeader == null || destHeader.trim().isEmpty()) {
            writeSimpleResponse(out, 400, "Bad Request", "Missing Destination", keepAlive, null);
            return true;
        }
        String destPathPart = destHeader.trim();
        if (destPathPart.startsWith("http://") || destPathPart.startsWith("https://")) {
            int slashIdx = destPathPart.indexOf('/', destPathPart.indexOf("://") + 3);
            destPathPart = slashIdx >= 0 ? destPathPart.substring(slashIdx) : "/";
        }
        int qIdx = destPathPart.indexOf('?');
        if (qIdx >= 0) {
            destPathPart = destPathPart.substring(0, qIdx);
        }

        String destRel = extractRelPathFromUrlPath(destPathPart);
        if (destRel == null || destRel.isEmpty()) {
            writeSimpleResponse(out, 403, "Forbidden", "Invalid destination", keepAlive, null);
            return true;
        }
        if (isForbiddenInternalPath(destRel) || isExplorerJunkPath(destRel)) {
            writeSimpleResponse(out, 403, "Forbidden", "Destination forbidden", keepAlive, null);
            return true;
        }
        if (relPath.equals(destRel)) {
            writeSimpleResponse(out, 403, "Forbidden", "Source and destination identical", keepAlive, null);
            return true;
        }

        String overwriteHeader = headers.get("overwrite");
        boolean overwrite = overwriteHeader == null || !"F".equalsIgnoreCase(overwriteHeader.trim());

        onWriteStart();
        int statusCode = 500;
        RenamePair renameRecord = null;
        LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().lock();
        try {
            NodeMeta srcMeta = statNode(ctx, relPath);
            if (srcMeta == null) {
                statusCode = 404;
            } else if (srcMeta.isDir && getPathDepth(destRel) != 1) {
                statusCode = 403;
            } else if (!srcMeta.isDir && getPathDepth(destRel) > 2) {
                statusCode = 403;
            } else {
                NodeMeta dstMeta = statNode(ctx, destRel);
                if (dstMeta != null && !overwrite) {
                    statusCode = 412;
                } else {
                    boolean existedDst = dstMeta != null;
                    boolean ok = isMove
                        ? moveNode(ctx, relPath, destRel, srcMeta.isDir, existedDst)
                        : copyNode(ctx, relPath, destRel, srcMeta.isDir, existedDst);
                    if (!ok) {
                        statusCode = 409;
                    } else {
                        statusCode = existedDst ? 204 : 201;
                        if (isMove && !isTempFilePath(relPath) && !isTempFilePath(destRel)) {
                            renameRecord = new RenamePair(relPath, destRel);
                        }
                    }
                }
            }
        } finally {
            LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().unlock();
            onWriteFinish((statusCode == 201 || statusCode == 204) ? destRel : null, renameRecord);
        }

        if (statusCode == 201) {
            writeBytesResponse(out, 201, "Created", "text/plain", new byte[0], keepAlive, null);
        } else if (statusCode == 204) {
            writeBytesResponse(out, 204, "No Content", "text/plain", new byte[0], keepAlive, null);
        } else if (statusCode == 404) {
            writeSimpleResponse(out, 404, "Not Found", "Not Found", keepAlive, null);
        } else if (statusCode == 412) {
            writeSimpleResponse(out, 412, "Precondition Failed", "Destination exists", keepAlive, null);
        } else if (statusCode == 403) {
            writeSimpleResponse(out, 403, "Forbidden", "Only single-level folders are supported", keepAlive, null);
        } else {
            writeSimpleResponse(out, 409, "Conflict", "Move/Copy failed", keepAlive, null);
        }
        return true;
    }

    private boolean handleLock(
        StorageContext ctx,
        String relPath,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive
    ) throws IOException {
        String bodyStr = readSmallBodyUtf8(headers, in);
        pruneExpiredLocks();

        String ifHeader = headers.get("if");
        LockEntry entry = null;

        // Lock refresh via If header
        if ((bodyStr == null || bodyStr.trim().isEmpty()) && ifHeader != null) {
            for (LockEntry existing : activeLocks.values()) {
                if (ifHeader.contains(existing.token)) {
                    existing.expiresAt = System.currentTimeMillis() + LOCK_TIMEOUT_MS;
                    entry = existing;
                    break;
                }
            }
        }

        if (entry == null) {
            // RFC 4918: LOCK on unmapped resource creates an empty file
            if (!relPath.isEmpty() && getPathDepth(relPath) <= 2) {
                LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().lock();
                try {
                    if (statNode(ctx, relPath) == null) {
                        File emptyTmp = File.createTempFile("fei_dav_lock_", ".tmp", getContext().getCacheDir());
                        try {
                            writeNodeFromTempFile(ctx, relPath, emptyTmp);
                        } finally {
                            emptyTmp.delete();
                        }
                    }
                } finally {
                    LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().unlock();
                }
            }

            String token = "opaquelocktoken:" + UUID.randomUUID().toString();
            String owner = extractLockOwner(bodyStr);
            entry = new LockEntry(token, relPath, owner, System.currentTimeMillis() + LOCK_TIMEOUT_MS);
            activeLocks.put(token, entry);
        }

        String xml =
            "<?xml version=\\"1.0\\" encoding=\\"utf-8\\"?>\\n" +
            "<D:prop xmlns:D=\\"DAV:\\">\\n" +
            "  <D:lockdiscovery>" + buildActiveLockXml(entry) + "</D:lockdiscovery>\\n" +
            "</D:prop>";
        Map<String, String> extra = new HashMap<>();
        extra.put("Lock-Token", "<" + entry.token + ">");
        writeBytesResponse(
            out,
            200,
            "OK",
            "application/xml; charset=utf-8",
            xml.getBytes(StandardCharsets.UTF_8),
            keepAlive,
            extra
        );
        return true;
    }

    private boolean handleUnlock(
        String relPath,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive
    ) throws IOException {
        drainSmallRequestBody(headers, in);
        String lockToken = headers.get("lock-token");
        if (lockToken != null) {
            String cleaned = lockToken.trim();
            if (cleaned.startsWith("<") && cleaned.endsWith(">")) {
                cleaned = cleaned.substring(1, cleaned.length() - 1).trim();
            }
            activeLocks.remove(cleaned);
        }
        scheduleQuickChangeFlushIfDirty();
        writeBytesResponse(out, 204, "No Content", "text/plain", new byte[0], keepAlive, null);
        return true;
    }

    private boolean handleProppatch(
        StorageContext ctx,
        String relPath,
        Map<String, String> headers,
        InputStream in,
        OutputStream out,
        boolean keepAlive
    ) throws IOException {
        String bodyStr = readSmallBodyUtf8(headers, in);

        // Best-effort preserve Windows Win32LastModifiedTime in path mode
        if (ctx.isPath() && bodyStr != null && !bodyStr.isEmpty()) {
            Matcher m = WIN32_MODIFIED_PATTERN.matcher(bodyStr);
            if (m.find()) {
                long ts = parseHttpDateSafe(m.group(1).trim());
                if (ts > 0) {
                    LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().lock();
                    try {
                        File f = resolveSafePathFile(ctx, relPath);
                        if (f != null && f.exists()) {
                            f.setLastModified(ts);
                        }
                    } finally {
                        LocalStoragePlugin.WORKSPACE_IO_LOCK.writeLock().unlock();
                    }
                }
            }
        }

        // Echo accepted property names in 207 Multi-Status so Windows Explorer succeeds cleanly
        Set<String> propNames = new LinkedHashSet<>();
        if (bodyStr != null) {
            Matcher tm = PROP_TAG_PATTERN.matcher(bodyStr);
            while (tm.find()) {
                String tag = tm.group(1);
                if (tag == null) continue;
                String lower = tag.toLowerCase(Locale.ROOT);
                if (
                    "propertyupdate".equals(lower) ||
                    "set".equals(lower) ||
                    "remove".equals(lower) ||
                    "prop".equals(lower) ||
                    "xml".equals(lower)
                ) {
                    continue;
                }
                propNames.add(tag);
            }
        }
        if (propNames.isEmpty()) {
            propNames.add("Win32LastModifiedTime");
        }

        String href = buildDavHref(relPath, false);
        StringBuilder xml = new StringBuilder(512);
        xml.append("<?xml version=\\"1.0\\" encoding=\\"utf-8\\"?>\\n");
        xml.append("<D:multistatus xmlns:D=\\"DAV:\\" xmlns:Z=\\"urn:schemas-microsoft-com:\\">\\n");
        xml.append("  <D:response>\\n");
        xml.append("    <D:href>").append(xmlEscape(href)).append("</D:href>\\n");
        xml.append("    <D:propstat>\\n");
        xml.append("      <D:prop>\\n");
        for (String name : propNames) {
            if (name.startsWith("Win32")) {
                xml.append("        <Z:").append(name).append("/>\\n");
            } else {
                xml.append("        <D:").append(name).append("/>\\n");
            }
        }
        xml.append("      </D:prop>\\n");
        xml.append("      <D:status>HTTP/1.1 200 OK</D:status>\\n");
        xml.append("    </D:propstat>\\n");
        xml.append("  </D:response>\\n");
        xml.append("</D:multistatus>");

        writeBytesResponse(
            out,
            207,
            "Multi-Status",
            "application/xml; charset=utf-8",
            xml.toString().getBytes(StandardCharsets.UTF_8),
            keepAlive,
            null
        );
        return true;
    }

    // ==================== Write Activity & Change Debounce ====================

    private void onWriteStart() {
        inFlightWrites.incrementAndGet();
        lastWriteAt.set(System.currentTimeMillis());
        emitActivityEvent(true);
    }

    private void onWriteFinish(String touchedPath, RenamePair rename) {
        int remaining = Math.max(0, inFlightWrites.decrementAndGet());
        lastWriteAt.set(System.currentTimeMillis());

        boolean realMutation = false;
        if (rename != null) {
            realMutation = true;
        } else if (touchedPath != null && !touchedPath.isEmpty() && !isTempFilePath(touchedPath)) {
            realMutation = true;
        }

        if (realMutation) {
            synchronized (changeBufferLock) {
                hasPendingMutation = true;
                if (rename != null) {
                    pendingRenames.add(rename);
                }
                if (touchedPath != null && !touchedPath.isEmpty()) {
                    pendingTouchedPaths.add(touchedPath);
                }
                scheduleDebouncedEmitLocked(WRITE_DEBOUNCE_MS);
            }
        }
        if (remaining == 0) {
            emitActivityEvent(false);
        }
    }

    private void scheduleQuickChangeFlushIfDirty() {
        synchronized (changeBufferLock) {
            if (hasPendingMutation) {
                scheduleDebouncedEmitLocked(UNLOCK_FLUSH_DELAY_MS);
            }
        }
    }

    private void scheduleDebouncedEmitLocked(long delayMs) {
        if (pendingNotifyFuture != null) {
            pendingNotifyFuture.cancel(false);
            pendingNotifyFuture = null;
        }
        ScheduledExecutorService sched = debounceScheduler;
        if (sched == null || sched.isShutdown()) return;
        pendingNotifyFuture = sched.schedule(this::flushPendingChangesEvent, delayMs, TimeUnit.MILLISECONDS);
    }

    private void flushPendingChangesEvent() {
        if (!running) return;
        if (inFlightWrites.get() > 0) {
            synchronized (changeBufferLock) {
                scheduleDebouncedEmitLocked(WRITE_DEBOUNCE_MS);
            }
            return;
        }
        List<RenamePair> renamesCopy;
        List<String> touchedCopy;
        synchronized (changeBufferLock) {
            if (!hasPendingMutation) return;
            renamesCopy = new ArrayList<>(pendingRenames);
            touchedCopy = new ArrayList<>(pendingTouchedPaths);
            pendingRenames.clear();
            pendingTouchedPaths.clear();
            hasPendingMutation = false;
            pendingNotifyFuture = null;
        }

        JSObject payload = new JSObject();
        payload.put("changedAt", System.currentTimeMillis());
        JSArray renamesArr = new JSArray();
        for (RenamePair r : renamesCopy) {
            JSObject obj = new JSObject();
            obj.put("from", r.from);
            obj.put("to", r.to);
            renamesArr.put(obj);
        }
        payload.put("renames", renamesArr);
        JSArray touchedArr = new JSArray();
        for (String p : touchedCopy) {
            touchedArr.put(p);
        }
        payload.put("touchedPaths", touchedArr);
        notifyListeners("webdavChanged", payload);
    }

    private void emitActivityEvent(boolean busy) {
        JSObject payload = new JSObject();
        payload.put("writeBusy", busy);
        payload.put("activeLocks", activeLocks.size());
        payload.put("lastWriteAt", lastWriteAt.get());
        notifyListeners("webdavActivity", payload);
    }

    // ==================== Storage Abstraction (Path + SAF) ====================

    private StorageContext resolveStorageContext() {
        Context ctx = getContext();
        if (ctx == null) return null;
        SharedPreferences prefs = ctx.getSharedPreferences(LocalStoragePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        String mode = prefs.getString(LocalStoragePlugin.KEY_MODE, "");
        String folderPath = prefs.getString(LocalStoragePlugin.KEY_FOLDER_PATH, "");
        String treeUriStr = prefs.getString(LocalStoragePlugin.KEY_TREE_URI, "");

        if ("saf".equals(mode) && treeUriStr != null && !treeUriStr.isEmpty()) {
            try {
                Uri uri = Uri.parse(treeUriStr);
                DocumentFile root = DocumentFile.fromTreeUri(ctx, uri);
                if (root != null && root.exists() && root.canWrite()) {
                    return new StorageContext("saf", null, null, root);
                }
            } catch (Exception ignored) {
            }
            return null;
        }
        if ("path".equals(mode) && folderPath != null && !folderPath.isEmpty()) {
            try {
                File root = resolvePathRoot(folderPath);
                if (!root.exists()) {
                    root.mkdirs();
                }
                if (root.exists() && root.isDirectory()) {
                    return new StorageContext("path", root, root.getCanonicalPath(), null);
                }
            } catch (Exception ignored) {
            }
            return null;
        }
        return null;
    }

    private File resolvePathRoot(String relPath) {
        String clean = normalizeRelPathStrict(relPath);
        if (clean == null || clean.isEmpty()) {
            clean = "Documents/FeiRead";
        }
        File extRoot = Environment.getExternalStorageDirectory();
        return new File(extRoot, clean);
    }

    private File resolveSafePathFile(StorageContext ctx, String relPath) {
        if (!ctx.isPath()) return null;
        try {
            File target = relPath.isEmpty() ? ctx.pathRoot : new File(ctx.pathRoot, relPath);
            String canonical = target.getCanonicalPath();
            if (
                canonical.equals(ctx.pathRootCanonical) ||
                canonical.startsWith(ctx.pathRootCanonical + File.separator)
            ) {
                return target;
            }
        } catch (IOException ignored) {
        }
        return null;
    }

    private DocumentFile findSafNode(DocumentFile root, String relPath) {
        if (relPath == null || relPath.isEmpty()) return root;
        String[] parts = relPath.split("/");
        DocumentFile current = root;
        for (String seg : parts) {
            if (seg.isEmpty()) continue;
            DocumentFile next = current.findFile(seg);
            if (next == null) return null;
            current = next;
        }
        return current;
    }

    private NodeMeta statNode(StorageContext ctx, String relPath) {
        if (ctx.isPath()) {
            File f = resolveSafePathFile(ctx, relPath);
            if (f == null || !f.exists()) return null;
            long lm = f.lastModified();
            if (lm <= 0) lm = System.currentTimeMillis();
            return new NodeMeta(relPath, relPath.isEmpty() ? activeBasePath : f.getName(), f.isDirectory(), f.isFile() ? f.length() : 0L, lm);
        }
        if (ctx.isSaf()) {
            DocumentFile df = findSafNode(ctx.safRoot, relPath);
            if (df == null || !df.exists()) return null;
            long lm = df.lastModified();
            if (lm <= 0) lm = System.currentTimeMillis();
            String name = relPath.isEmpty() ? activeBasePath : (df.getName() != null ? df.getName() : extractFileName(relPath));
            return new NodeMeta(relPath, name, df.isDirectory(), df.isFile() ? df.length() : 0L, lm);
        }
        return null;
    }

    private List<NodeMeta> listVisibleChildren(StorageContext ctx, String dirRelPath) {
        List<NodeMeta> result = new ArrayList<>();
        if (ctx.isPath()) {
            File dir = resolveSafePathFile(ctx, dirRelPath);
            if (dir == null || !dir.isDirectory()) return result;
            File[] children = dir.listFiles();
            if (children == null) return result;
            for (File child : children) {
                String name = child.getName();
                if (name == null || name.isEmpty()) continue;
                String childRel = dirRelPath.isEmpty() ? name : (dirRelPath + "/" + name);
                if (shouldHideInListing(childRel, name, child.isDirectory())) continue;
                // Do not expose nested folders beyond depth 1
                if (child.isDirectory() && !dirRelPath.isEmpty()) continue;
                long lm = child.lastModified();
                if (lm <= 0) lm = System.currentTimeMillis();
                result.add(new NodeMeta(childRel, name, child.isDirectory(), child.isFile() ? child.length() : 0L, lm));
            }
        } else if (ctx.isSaf()) {
            DocumentFile dir = findSafNode(ctx.safRoot, dirRelPath);
            if (dir == null || !dir.isDirectory()) return result;
            DocumentFile[] children = dir.listFiles();
            if (children == null) return result;
            for (DocumentFile child : children) {
                String name = child.getName();
                if (name == null || name.isEmpty()) continue;
                String childRel = dirRelPath.isEmpty() ? name : (dirRelPath + "/" + name);
                if (shouldHideInListing(childRel, name, child.isDirectory())) continue;
                if (child.isDirectory() && !dirRelPath.isEmpty()) continue;
                long lm = child.lastModified();
                if (lm <= 0) lm = System.currentTimeMillis();
                result.add(new NodeMeta(childRel, name, child.isDirectory(), child.isFile() ? child.length() : 0L, lm));
            }
        }
        return result;
    }

    private byte[] readNodeBytes(StorageContext ctx, String relPath) {
        if (ctx.isPath()) {
            File f = resolveSafePathFile(ctx, relPath);
            if (f == null || !f.isFile()) return null;
            try (InputStream is = new FileInputStream(f)) {
                return readAllBytes(is);
            } catch (IOException e) {
                return null;
            }
        }
        if (ctx.isSaf()) {
            DocumentFile df = findSafNode(ctx.safRoot, relPath);
            if (df == null || !df.isFile()) return null;
            try (InputStream is = getContext().getContentResolver().openInputStream(df.getUri())) {
                if (is == null) return null;
                return readAllBytes(is);
            } catch (Exception e) {
                return null;
            }
        }
        return null;
    }

    private boolean writeNodeFromTempFile(StorageContext ctx, String relPath, File tempFile) {
        if (ctx.isPath()) {
            File target = resolveSafePathFile(ctx, relPath);
            if (target == null) return false;
            File parent = target.getParentFile();
            if (parent == null || !parent.exists() || !parent.isDirectory()) {
                return false;
            }
            try (
                InputStream is = new FileInputStream(tempFile);
                OutputStream os = new FileOutputStream(target, false)
            ) {
                copyStream(is, os);
                os.flush();
                return true;
            } catch (IOException e) {
                return false;
            }
        }
        if (ctx.isSaf()) {
            int slash = relPath.lastIndexOf('/');
            String dirPart = slash >= 0 ? relPath.substring(0, slash) : "";
            String fileName = slash >= 0 ? relPath.substring(slash + 1) : relPath;
            DocumentFile parent = findSafNode(ctx.safRoot, dirPart);
            if (parent == null || !parent.isDirectory()) return false;

            DocumentFile target = parent.findFile(fileName);
            if (target == null) {
                // application/octet-stream preserves exact .md / .txt filename without SAF appending .txt
                target = parent.createFile("application/octet-stream", fileName);
                if (target == null) {
                    target = parent.createFile("text/plain", fileName);
                }
            }
            if (target == null) return false;

            OutputStream os = null;
            try (InputStream is = new FileInputStream(tempFile)) {
                try {
                    os = getContext().getContentResolver().openOutputStream(target.getUri(), "wt");
                } catch (IllegalArgumentException e) {
                    try {
                        os = getContext().getContentResolver().openOutputStream(target.getUri(), "rwt");
                    } catch (IllegalArgumentException e2) {
                        os = getContext().getContentResolver().openOutputStream(target.getUri(), "w");
                    }
                }
                if (os == null) return false;
                copyStream(is, os);
                os.flush();
                return true;
            } catch (Exception e) {
                return false;
            } finally {
                closeQuietly(os);
            }
        }
        return false;
    }

    private boolean createTopLevelDirectory(StorageContext ctx, String dirName) {
        if (ctx.isPath()) {
            File dir = resolveSafePathFile(ctx, dirName);
            if (dir == null) return false;
            return dir.mkdir();
        }
        if (ctx.isSaf()) {
            DocumentFile created = ctx.safRoot.createDirectory(dirName);
            return created != null && created.isDirectory();
        }
        return false;
    }

    private boolean deleteNodeRecursive(StorageContext ctx, String relPath) {
        if (ctx.isPath()) {
            File target = resolveSafePathFile(ctx, relPath);
            if (target == null || !target.exists()) return false;
            return deleteFileRecursive(target);
        }
        if (ctx.isSaf()) {
            DocumentFile target = findSafNode(ctx.safRoot, relPath);
            if (target == null || !target.exists()) return false;
            return target.delete();
        }
        return false;
    }

    private boolean deleteFileRecursive(File f) {
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) {
                    if (!deleteFileRecursive(c)) return false;
                }
            }
        }
        return f.delete();
    }

    private boolean moveNode(StorageContext ctx, String srcRel, String dstRel, boolean isDir, boolean existedDst) {
        if (ctx.isPath()) {
            File src = resolveSafePathFile(ctx, srcRel);
            File dst = resolveSafePathFile(ctx, dstRel);
            if (src == null || dst == null || !src.exists()) return false;
            File dstParent = dst.getParentFile();
            if (dstParent == null || !dstParent.exists() || !dstParent.isDirectory()) return false;
            if (existedDst && dst.exists()) {
                deleteFileRecursive(dst);
            }
            if (src.renameTo(dst)) return true;
            if (copyFileRecursive(src, dst)) {
                deleteFileRecursive(src);
                return true;
            }
            return false;
        }
        if (ctx.isSaf()) {
            DocumentFile src = findSafNode(ctx.safRoot, srcRel);
            if (src == null || !src.exists()) return false;

            String srcParentRel = extractParentRel(srcRel);
            String dstParentRel = extractParentRel(dstRel);
            String dstName = extractFileName(dstRel);

            if (existedDst) {
                DocumentFile oldDst = findSafNode(ctx.safRoot, dstRel);
                if (oldDst != null) {
                    oldDst.delete();
                }
            }

            // Same-directory rename (works for both files and top-level folders!)
            if (srcParentRel.equals(dstParentRel)) {
                return src.renameTo(dstName);
            }

            // Cross-folder file move: copy bytes then delete source
            if (!isDir) {
                if (!copySafFile(ctx, src, dstRel)) return false;
                src.delete();
                return true;
            }
            return false;
        }
        return false;
    }

    private boolean copyNode(StorageContext ctx, String srcRel, String dstRel, boolean isDir, boolean existedDst) {
        if (ctx.isPath()) {
            File src = resolveSafePathFile(ctx, srcRel);
            File dst = resolveSafePathFile(ctx, dstRel);
            if (src == null || dst == null || !src.exists()) return false;
            File dstParent = dst.getParentFile();
            if (dstParent == null || !dstParent.exists() || !dstParent.isDirectory()) return false;
            if (existedDst && dst.exists()) {
                deleteFileRecursive(dst);
            }
            return copyFileRecursive(src, dst);
        }
        if (ctx.isSaf()) {
            DocumentFile src = findSafNode(ctx.safRoot, srcRel);
            if (src == null || !src.exists()) return false;
            if (existedDst) {
                DocumentFile oldDst = findSafNode(ctx.safRoot, dstRel);
                if (oldDst != null) oldDst.delete();
            }
            if (!isDir) {
                return copySafFile(ctx, src, dstRel);
            }
            DocumentFile newDir = ctx.safRoot.createDirectory(dstRel);
            if (newDir == null) return false;
            DocumentFile[] children = src.listFiles();
            if (children != null) {
                for (DocumentFile c : children) {
                    if (c.isFile() && c.getName() != null) {
                        copySafFile(ctx, c, dstRel + "/" + c.getName());
                    }
                }
            }
            return true;
        }
        return false;
    }

    private boolean copyFileRecursive(File src, File dst) {
        if (src.isDirectory()) {
            if (!dst.exists() && !dst.mkdirs()) return false;
            File[] children = src.listFiles();
            if (children != null) {
                for (File c : children) {
                    if (!copyFileRecursive(c, new File(dst, c.getName()))) return false;
                }
            }
            return true;
        }
        try (
            InputStream is = new FileInputStream(src);
            OutputStream os = new FileOutputStream(dst, false)
        ) {
            copyStream(is, os);
            os.flush();
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    private boolean copySafFile(StorageContext ctx, DocumentFile src, String dstRel) {
        File tmp = null;
        try {
            tmp = File.createTempFile("fei_dav_cp_", ".tmp", getContext().getCacheDir());
            try (
                InputStream is = getContext().getContentResolver().openInputStream(src.getUri());
                OutputStream os = new FileOutputStream(tmp, false)
            ) {
                if (is == null) return false;
                copyStream(is, os);
                os.flush();
            }
            return writeNodeFromTempFile(ctx, dstRel, tmp);
        } catch (Exception e) {
            return false;
        } finally {
            if (tmp != null) tmp.delete();
        }
    }

    // ==================== Path, Filter & Security Helpers ====================

    private String extractRelPathFromUrlPath(String urlPath) {
        if (urlPath == null || !urlPath.startsWith("/")) return null;
        String basePrefix = "/" + activeBasePath;
        String remainder;
        if (urlPath.equals(basePrefix) || urlPath.equals(basePrefix + "/")) {
            remainder = "";
        } else if (urlPath.startsWith(basePrefix + "/")) {
            remainder = urlPath.substring(basePrefix.length() + 1);
        } else {
            return null;
        }
        if (remainder.isEmpty()) return "";
        String[] rawSegments = remainder.split("/");
        StringBuilder sb = new StringBuilder();
        for (String rawSeg : rawSegments) {
            if (rawSeg.isEmpty()) continue;
            String decoded = percentDecodeUtf8(rawSeg);
            if (decoded == null) return null;
            if (
                decoded.isEmpty() ||
                ".".equals(decoded) ||
                "..".equals(decoded) ||
                decoded.indexOf('/') >= 0 ||
                decoded.indexOf('\\\\') >= 0 ||
                decoded.indexOf('\\0') >= 0
            ) {
                return null;
            }
            if (sb.length() > 0) sb.append('/');
            sb.append(decoded);
        }
        return sb.toString();
    }

    private boolean isForbiddenInternalPath(String relPath) {
        if (relPath == null || relPath.isEmpty()) return false;
        String lower = relPath.toLowerCase(Locale.ROOT);
        if (hiddenRelPaths.contains(lower)) return true;
        String firstSeg = relPath.contains("/") ? relPath.substring(0, relPath.indexOf('/')) : relPath;
        if (LocalStoragePlugin.INDEX_FILE_NAME.equalsIgnoreCase(firstSeg)) return true;
        if (LocalStoragePlugin.isReservedMediaDir(firstSeg)) return true;
        return false;
    }

    private boolean isExplorerJunkPath(String relPath) {
        if (relPath == null || relPath.isEmpty()) return false;
        String fileName = extractFileName(relPath).toLowerCase(Locale.ROOT);
        return (
            "desktop.ini".equals(fileName) ||
            "thumbs.db".equals(fileName) ||
            ".ds_store".equals(fileName) ||
            fileName.startsWith("._")
        );
    }

    private boolean isTempFilePath(String relPath) {
        if (relPath == null || relPath.isEmpty()) return false;
        return LocalStoragePlugin.isIgnoredTempFileName(extractFileName(relPath));
    }

    private boolean shouldHideInListing(String childRel, String name, boolean isDir) {
        if (name.startsWith(".")) return true;
        if (isForbiddenInternalPath(childRel)) return true;
        if (isExplorerJunkPath(childRel)) return true;
        if (!isDir && LocalStoragePlugin.isIgnoredTempFileName(name)) return true;
        return false;
    }

    private static int getPathDepth(String relPath) {
        if (relPath == null || relPath.isEmpty()) return 0;
        int depth = 1;
        for (int i = 0; i < relPath.length(); i++) {
            if (relPath.charAt(i) == '/') depth++;
        }
        return depth;
    }

    private static String extractParentRel(String relPath) {
        int slash = relPath.lastIndexOf('/');
        return slash >= 0 ? relPath.substring(0, slash) : "";
    }

    private static String extractFileName(String relPath) {
        int slash = relPath.lastIndexOf('/');
        return slash >= 0 ? relPath.substring(slash + 1) : relPath;
    }

    private static String normalizeRelPathStrict(String raw) {
        if (raw == null) return "";
        String cleaned = raw.replace('\\\\', '/').trim();
        String[] parts = cleaned.split("/");
        StringBuilder sb = new StringBuilder();
        for (String p : parts) {
            String seg = p.trim();
            if (seg.isEmpty() || ".".equals(seg)) continue;
            if ("..".equals(seg)) return null;
            if (sb.length() > 0) sb.append('/');
            sb.append(seg);
        }
        return sb.toString();
    }

    private static String sanitizeBasePath(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replaceAll("^/+|/+$", "");
        cleaned = cleaned.replaceAll("[^a-zA-Z0-9_-]+", "-");
        cleaned = cleaned.replaceAll("-+", "-").replaceAll("^-+|-+$", "");
        if (cleaned.length() > 32) {
            cleaned = cleaned.substring(0, 32);
        }
        return cleaned;
    }

    private static boolean isAllowedLanAddress(InetAddress addr) {
        if (addr == null) return false;
        if (addr.isLoopbackAddress() || addr.isSiteLocalAddress() || addr.isLinkLocalAddress()) {
            return true;
        }
        byte[] raw = addr.getAddress();
        if (raw != null && raw.length == 16) {
            int first = raw[0] & 0xFF;
            if ((first & 0xFE) == 0xFC) return true; // IPv6 ULA fc00::/7
        }
        return false;
    }

    // ==================== Lock & XML Formatting Helpers ====================

    private void pruneExpiredLocks() {
        long now = System.currentTimeMillis();
        for (Map.Entry<String, LockEntry> e : activeLocks.entrySet()) {
            if (e.getValue().expiresAt < now) {
                activeLocks.remove(e.getKey());
            }
        }
    }

    private LockEntry findLockForPath(String relPath) {
        for (LockEntry e : activeLocks.values()) {
            if (relPath.equals(e.relPath)) return e;
        }
        return null;
    }

    private void removeLocksForPathPrefix(String relPath) {
        for (Map.Entry<String, LockEntry> e : activeLocks.entrySet()) {
            String p = e.getValue().relPath;
            if (p.equals(relPath) || p.startsWith(relPath + "/")) {
                activeLocks.remove(e.getKey());
            }
        }
    }

    private String buildActiveLockXml(LockEntry entry) {
        return
            "<D:activelock>" +
            "<D:locktype><D:write/></D:locktype>" +
            "<D:lockscope><D:exclusive/></D:lockscope>" +
            "<D:depth>0</D:depth>" +
            "<D:owner>" + xmlEscape(entry.owner) + "</D:owner>" +
            "<D:timeout>Second-600</D:timeout>" +
            "<D:locktoken><D:href>" + xmlEscape(entry.token) + "</D:href></D:locktoken>" +
            "</D:activelock>";
    }

    private static String extractLockOwner(String body) {
        if (body == null || body.isEmpty()) return "FeiReadClient";
        int s = body.indexOf("<D:owner>");
        int e = body.indexOf("</D:owner>");
        if (s >= 0 && e > s) {
            String inner = body.substring(s + 9, e).replaceAll("<[^>]+>", "").trim();
            if (!inner.isEmpty()) return inner;
        }
        return "FeiReadClient";
    }

    private String buildDavHref(String relPath, boolean isDir) {
        StringBuilder sb = new StringBuilder();
        sb.append('/').append(percentEncodeSegment(activeBasePath));
        if (relPath != null && !relPath.isEmpty()) {
            String[] parts = relPath.split("/");
            for (String seg : parts) {
                if (seg.isEmpty()) continue;
                sb.append('/').append(percentEncodeSegment(seg));
            }
        }
        if (isDir) {
            sb.append('/');
        }
        return sb.toString();
    }

    private static String percentEncodeSegment(String seg) {
        byte[] bytes = seg.getBytes(StandardCharsets.UTF_8);
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        final char[] hex = "0123456789ABCDEF".toCharArray();
        for (byte b : bytes) {
            int c = b & 0xFF;
            if (
                (c >= 'a' && c <= 'z') ||
                (c >= 'A' && c <= 'Z') ||
                (c >= '0' && c <= '9') ||
                c == '-' || c == '_' || c == '.' || c == '~'
            ) {
                sb.append((char) c);
            } else {
                sb.append('%');
                sb.append(hex[(c >> 4) & 0x0F]);
                sb.append(hex[c & 0x0F]);
            }
        }
        return sb.toString();
    }

    private static String percentDecodeUtf8(String encoded) {
        ByteArrayOutputStream baos = new ByteArrayOutputStream(encoded.length());
        for (int i = 0; i < encoded.length(); i++) {
            char c = encoded.charAt(i);
            if (c == '%') {
                if (i + 2 >= encoded.length()) return null;
                int hi = Character.digit(encoded.charAt(i + 1), 16);
                int lo = Character.digit(encoded.charAt(i + 2), 16);
                if (hi < 0 || lo < 0) return null;
                baos.write((hi << 4) | lo);
                i += 2;
            } else {
                byte[] utf8 = String.valueOf(c).getBytes(StandardCharsets.UTF_8);
                baos.write(utf8, 0, utf8.length);
            }
        }
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String xmlEscape(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '&': sb.append("&amp;"); break;
                case '<': sb.append("&lt;"); break;
                case '>': sb.append("&gt;"); break;
                case '"': sb.append("&quot;"); break;
                case '\\'': sb.append("&apos;"); break;
                default: sb.append(c);
            }
        }
        return sb.toString();
    }

    private static String computeEtag(NodeMeta node) {
        return "\\"" + Long.toHexString(node.size) + "-" + Long.toHexString(node.lastModified) + "\\"";
    }

    private static String formatHttpDate(long millis) {
        SimpleDateFormat sdf = new SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("GMT"));
        return sdf.format(new Date(millis));
    }

    private static long parseHttpDateSafe(String s) {
        if (s == null || s.isEmpty()) return -1L;
        String[] patterns = new String[] {
            "EEE, dd MMM yyyy HH:mm:ss zzz",
            "EEE, dd MMM yyyy HH:mm:ss 'GMT'",
            "yyyy-MM-dd'T'HH:mm:ss'Z'"
        };
        for (String p : patterns) {
            try {
                SimpleDateFormat sdf = new SimpleDateFormat(p, Locale.US);
                sdf.setTimeZone(TimeZone.getTimeZone("GMT"));
                Date d = sdf.parse(s);
                if (d != null) return d.getTime();
            } catch (Exception ignored) {
            }
        }
        return -1L;
    }

    private static String formatIsoDate(long millis) {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
        return sdf.format(new Date(millis));
    }

    private static String guessContentType(String fileName) {
        String lower = fileName != null ? fileName.toLowerCase(Locale.ROOT) : "";
        if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown; charset=utf-8";
        if (lower.endsWith(".txt")) return "text/plain; charset=utf-8";
        if (lower.endsWith(".json")) return "application/json; charset=utf-8";
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8";
        if (lower.endsWith(".xml")) return "application/xml; charset=utf-8";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".webp")) return "image/webp";
        return "application/octet-stream";
    }

    private static long[] parseByteRange(String spec, long totalLen) {
        if (spec.contains(",")) return null;
        int dash = spec.indexOf('-');
        if (dash < 0) return null;
        String startStr = spec.substring(0, dash).trim();
        String endStr = spec.substring(dash + 1).trim();
        try {
            long start;
            long end;
            if (startStr.isEmpty()) {
                long suffixLen = Long.parseLong(endStr);
                if (suffixLen <= 0) return null;
                start = Math.max(0L, totalLen - suffixLen);
                end = totalLen - 1;
            } else {
                start = Long.parseLong(startStr);
                end = endStr.isEmpty() ? (totalLen - 1) : Math.min(Long.parseLong(endStr), totalLen - 1);
            }
            if (start < 0 || start > end || start >= totalLen) return null;
            return new long[] { start, end };
        } catch (NumberFormatException e) {
            return null;
        }
    }

    // ==================== HTTP I/O Helpers ====================

    private static String readHeaderBlock(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        int state = 0;
        int b;
        while ((b = in.read()) != -1) {
            baos.write(b);
            if (baos.size() > 65536) return null;
            if (state == 0 && b == '\\r') state = 1;
            else if (state == 1 && b == '\\n') state = 2;
            else if (state == 2 && b == '\\r') state = 3;
            else if (state == 3 && b == '\\n') break;
            else state = (b == '\\r') ? 1 : 0;
        }
        if (baos.size() == 0) return null;
        return baos.toString(StandardCharsets.UTF_8.name());
    }

    private static String readLineAscii(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        int prev = -1;
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\\n') {
                break;
            }
            if (prev == '\\r') {
                baos.write('\\r');
            }
            if (b != '\\r') {
                baos.write(b);
            }
            prev = b;
            if (baos.size() > 8192) throw new IOException("Chunk line too long");
        }
        return baos.toString(StandardCharsets.US_ASCII.name());
    }

    private static long readRequestBodyToFile(
        Map<String, String> headers,
        InputStream in,
        File target,
        long maxBytes
    ) throws IOException {
        String te = headers.get("transfer-encoding");
        boolean isChunked = te != null && te.toLowerCase(Locale.ROOT).contains("chunked");
        long total = 0L;

        try (OutputStream fos = new FileOutputStream(target, false)) {
            if (isChunked) {
                byte[] buf = new byte[16384];
                while (true) {
                    String sizeLine = readLineAscii(in).trim();
                    int semi = sizeLine.indexOf(';');
                    if (semi >= 0) sizeLine = sizeLine.substring(0, semi).trim();
                    if (sizeLine.isEmpty()) continue;
                    int chunkSize;
                    try {
                        chunkSize = Integer.parseInt(sizeLine, 16);
                    } catch (NumberFormatException e) {
                        throw new IOException("Invalid chunk size");
                    }
                    if (chunkSize == 0) {
                        // Consume trailing headers until empty line
                        while (true) {
                            String trailer = readLineAscii(in);
                            if (trailer == null || trailer.isEmpty()) break;
                        }
                        break;
                    }
                    int remaining = chunkSize;
                    while (remaining > 0) {
                        int n = in.read(buf, 0, Math.min(buf.length, remaining));
                        if (n < 0) throw new IOException("Unexpected EOF in chunk");
                        total += n;
                        if (total > maxBytes) return -1L;
                        fos.write(buf, 0, n);
                        remaining -= n;
                    }
                    // Consume CRLF after chunk
                    readLineAscii(in);
                }
            } else {
                long contentLength = parseContentLength(headers);
                if (contentLength > maxBytes) return -1L;
                if (contentLength > 0) {
                    byte[] buf = new byte[16384];
                    long remaining = contentLength;
                    while (remaining > 0) {
                        int n = in.read(buf, 0, (int) Math.min(buf.length, remaining));
                        if (n < 0) throw new IOException("Unexpected EOF");
                        fos.write(buf, 0, n);
                        remaining -= n;
                        total += n;
                    }
                }
            }
            fos.flush();
        }
        return total;
    }

    private static String readSmallBodyUtf8(Map<String, String> headers, InputStream in) throws IOException {
        String te = headers.get("transfer-encoding");
        boolean isChunked = te != null && te.toLowerCase(Locale.ROOT).contains("chunked");
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        if (isChunked) {
            byte[] buf = new byte[4096];
            long total = 0L;
            while (true) {
                String sizeLine = readLineAscii(in).trim();
                int semi = sizeLine.indexOf(';');
                if (semi >= 0) sizeLine = sizeLine.substring(0, semi).trim();
                if (sizeLine.isEmpty()) continue;
                int chunkSize = Integer.parseInt(sizeLine, 16);
                if (chunkSize == 0) {
                    while (true) {
                        String t = readLineAscii(in);
                        if (t == null || t.isEmpty()) break;
                    }
                    break;
                }
                int rem = chunkSize;
                while (rem > 0) {
                    int n = in.read(buf, 0, Math.min(buf.length, rem));
                    if (n < 0) break;
                    if (total < 131072L) {
                        baos.write(buf, 0, n);
                    }
                    total += n;
                    rem -= n;
                }
                readLineAscii(in);
            }
            return baos.toString(StandardCharsets.UTF_8.name());
        }
        long len = parseContentLength(headers);
        if (len <= 0) return "";
        long cap = Math.min(len, 131072L);
        byte[] buf = new byte[4096];
        long rem = len;
        while (rem > 0) {
            int n = in.read(buf, 0, (int) Math.min(buf.length, rem));
            if (n < 0) break;
            if (baos.size() < cap) {
                baos.write(buf, 0, (int) Math.min(n, cap - baos.size()));
            }
            rem -= n;
        }
        return baos.toString(StandardCharsets.UTF_8.name());
    }

    private static void drainSmallRequestBody(Map<String, String> headers, InputStream in) throws IOException {
        readSmallBodyUtf8(headers, in);
    }

    private static boolean drainRequestBodySafely(Map<String, String> headers, InputStream in) {
        try {
            String te = headers.get("transfer-encoding");
            if (te != null && te.toLowerCase(Locale.ROOT).contains("chunked")) {
                return false;
            }
            long len = parseContentLength(headers);
            if (len <= 0) return true;
            if (len > 65536L) return false;
            byte[] buf = new byte[4096];
            long rem = len;
            while (rem > 0) {
                int n = in.read(buf, 0, (int) Math.min(buf.length, rem));
                if (n < 0) return false;
                rem -= n;
            }
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    private static long parseContentLength(Map<String, String> headers) {
        String cl = headers.get("content-length");
        if (cl == null) return 0L;
        try {
            return Long.parseLong(cl.trim());
        } catch (NumberFormatException e) {
            return 0L;
        }
    }

    private static void writeSimpleResponse(
        OutputStream out,
        int code,
        String reason,
        String msg,
        boolean keepAlive,
        Map<String, String> extraHeaders
    ) throws IOException {
        byte[] body = msg != null ? msg.getBytes(StandardCharsets.UTF_8) : new byte[0];
        writeBytesResponse(out, code, reason, "text/plain; charset=utf-8", body, keepAlive, extraHeaders);
    }

    private static void writeBytesResponse(
        OutputStream out,
        int code,
        String reason,
        String contentType,
        byte[] body,
        boolean keepAlive,
        Map<String, String> extraHeaders
    ) throws IOException {
        writeBytesResponse(out, code, reason, contentType, body, keepAlive, extraHeaders, body.length);
    }

    private static void writeBytesResponse(
        OutputStream out,
        int code,
        String reason,
        String contentType,
        byte[] body,
        boolean keepAlive,
        Map<String, String> extraHeaders,
        long contentLengthOverride
    ) throws IOException {
        StringBuilder sb = new StringBuilder(256);
        sb.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\\r\\n");
        sb.append("Date: ").append(formatHttpDate(System.currentTimeMillis())).append("\\r\\n");
        sb.append("Server: FeiRead-WebDAV/1.0\\r\\n");
        if (code != 204 && contentType != null) {
            sb.append("Content-Type: ").append(contentType).append("\\r\\n");
        }
        if (code != 204) {
            sb.append("Content-Length: ").append(Math.max(0L, contentLengthOverride)).append("\\r\\n");
        }
        if (extraHeaders != null) {
            for (Map.Entry<String, String> e : extraHeaders.entrySet()) {
                sb.append(e.getKey()).append(": ").append(e.getValue()).append("\\r\\n");
            }
        }
        if (keepAlive) {
            sb.append("Connection: keep-alive\\r\\n");
            sb.append("Keep-Alive: timeout=5, max=").append(MAX_KEEP_ALIVE_REQS).append("\\r\\n\\r\\n");
        } else {
            sb.append("Connection: close\\r\\n\\r\\n");
        }
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        if (body != null && body.length > 0 && code != 204) {
            out.write(body);
        }
        out.flush();
    }

    private static void copyStream(InputStream is, OutputStream os) throws IOException {
        byte[] buf = new byte[16384];
        int n;
        while ((n = is.read(buf)) != -1) {
            os.write(buf, 0, n);
        }
    }

    private static byte[] readAllBytes(InputStream is) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = is.read(buf)) != -1) {
            baos.write(buf, 0, n);
        }
        return baos.toByteArray();
    }

    private static void closeQuietly(Socket s) {
        if (s != null) {
            try { s.close(); } catch (IOException ignored) {}
        }
    }

    private static void closeQuietly(OutputStream os) {
        if (os != null) {
            try { os.close(); } catch (IOException ignored) {}
        }
    }

    private static String resolveLanIpv4() {
        String fallback = null;
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            if (ifaces == null) return null;
            for (NetworkInterface nif : Collections.list(ifaces)) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName().toLowerCase(Locale.ROOT);
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr.isLoopbackAddress() || !(addr instanceof Inet4Address)) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null) continue;
                    if (name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("ap")) {
                        return ip;
                    }
                    if (fallback == null) {
                        fallback = ip;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return fallback;
    }
}
`;

  const secureSecretPluginJava = `package com.feiread.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "SecureSecretNative")
public class SecureSecretPlugin extends Plugin {
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "feiread_master_secret_key_v1";
    private static final String PREFS_NAME = "feiread_secure_secrets_v1";
    private static final int GCM_TAG_BITS = 128;

    private synchronized SecretKey getOrCreateMasterKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        kg.init(spec);
        return kg.generateKey();
    }

    private synchronized SecretKey recreateMasterKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            ks.deleteEntry(KEY_ALIAS);
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        kg.init(spec);
        return kg.generateKey();
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void setSecret(PluginCall call) {
        String key = call.getString("key", "");
        String value = call.getString("value", "");
        if (key == null || key.trim().isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("error", "invalid_key");
            call.resolve(res);
            return;
        }
        String trimmedKey = key.trim();
        byte[] plainBytes = (value != null ? value : "").getBytes(StandardCharsets.UTF_8);
        try {
            SecretKey masterKey = getOrCreateMasterKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, masterKey);
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal(plainBytes);
            String encoded =
                Base64.encodeToString(iv, Base64.NO_WRAP) +
                ":" +
                Base64.encodeToString(ct, Base64.NO_WRAP);
            getPrefs().edit().putString(trimmedKey, encoded).apply();
            JSObject res = new JSObject();
            res.put("ok", true);
            call.resolve(res);
        } catch (Exception firstErr) {
            // Self-heal invalidated Keystore entry (e.g. after OS security update or lock-screen reset)
            try {
                SecretKey freshKey = recreateMasterKey();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, freshKey);
                byte[] iv = cipher.getIV();
                byte[] ct = cipher.doFinal(plainBytes);
                String encoded =
                    Base64.encodeToString(iv, Base64.NO_WRAP) +
                    ":" +
                    Base64.encodeToString(ct, Base64.NO_WRAP);
                getPrefs().edit().putString(trimmedKey, encoded).apply();
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("error", e.getMessage() != null ? e.getMessage() : "encrypt_failed");
                call.resolve(res);
            }
        }
    }

    @PluginMethod
    public void getSecret(PluginCall call) {
        String key = call.getString("key", "");
        if (key == null || key.trim().isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("found", false);
            call.resolve(res);
            return;
        }
        String trimmedKey = key.trim();
        try {
            String stored = getPrefs().getString(trimmedKey, null);
            if (stored == null || !stored.contains(":")) {
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("found", false);
                call.resolve(res);
                return;
            }
            String[] parts = stored.split(":", 2);
            byte[] iv = Base64.decode(parts[0], Base64.DEFAULT);
            byte[] ct = Base64.decode(parts[1], Base64.DEFAULT);
            SecretKey masterKey = getOrCreateMasterKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, masterKey, new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plain = cipher.doFinal(ct);
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("found", true);
            res.put("value", new String(plain, StandardCharsets.UTF_8));
            call.resolve(res);
        } catch (Exception e) {
            // Remove unreadable stale ciphertext (e.g. restored without matching hardware Keystore key)
            try {
                getPrefs().edit().remove(trimmedKey).apply();
            } catch (Exception ignored) {
                // ignore
            }
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("found", false);
            res.put("corrupted", true);
            res.put("error", e.getMessage() != null ? e.getMessage() : "decrypt_failed");
            call.resolve(res);
        }
    }

    @PluginMethod
    public void deleteSecret(PluginCall call) {
        String key = call.getString("key", "");
        if (key != null && !key.trim().isEmpty()) {
            getPrefs().edit().remove(key.trim()).apply();
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void hasSecret(PluginCall call) {
        String key = call.getString("key", "");
        boolean exists = key != null && !key.trim().isEmpty() && getPrefs().contains(key.trim());
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("exists", exists);
        call.resolve(res);
    }
}
`;

  const audioPlayerPluginJava = `package com.feiread.app;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.media.MediaPlayer;
import android.media.PlaybackParams;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import androidx.activity.result.ActivityResult;
import androidx.documentfile.provider.DocumentFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserFactory;

@CapacitorPlugin(name = "AudioPlayerNative")
public class AudioPlayerPlugin extends Plugin {
    private final Object playerLock = new Object();
    private MediaPlayer mediaPlayer = null;
    private String currentUri = null;
    private float currentRate = 1.0f;
    private double durationSec = 0.0;
    private boolean prepared = false;
    private boolean shouldBePlaying = false;

    private AudioManager audioManager = null;
    private AudioFocusRequest focusRequest = null;
    private boolean hasAudioFocus = false;
    private boolean noisyReceiverRegistered = false;
    private volatile boolean activityInForeground = true;

    private ScheduledExecutorService tickerExecutor = null;
    private ScheduledFuture<?> tickerTask = null;
    private final ExecutorService networkExecutor = Executors.newCachedThreadPool();

    private final AudioManager.OnAudioFocusChangeListener focusChangeListener = focusChange -> {
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS ||
            focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            pauseInternal(true);
        }
    };

    private final BroadcastReceiver becomingNoisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String action = intent.getAction();
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(action) ||
                Intent.ACTION_SCREEN_OFF.equals(action)) {
                pauseInternal(true);
            }
        }
    };

    private boolean isScreenInteractiveAndForeground() {
        if (!activityInForeground) return false;
        try {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
                    if (!pm.isInteractive()) return false;
                } else {
                    @SuppressWarnings("deprecation")
                    boolean screenOn = pm.isScreenOn();
                    if (!screenOn) return false;
                }
            }
        } catch (Exception ignored) {
        }
        return true;
    }

    @Override
    public void load() {
        super.load();
        activityInForeground = true;
        audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        activityInForeground = true;
    }

    @Override
    protected void handleOnPause() {
        activityInForeground = false;
        pauseInternal(true);
        super.handleOnPause();
    }

    @Override
    protected void handleOnStop() {
        activityInForeground = false;
        pauseInternal(true);
        super.handleOnStop();
    }

    @Override
    protected void handleOnDestroy() {
        activityInForeground = false;
        releasePlayerInternal();
        if (tickerExecutor != null) {
            tickerExecutor.shutdownNow();
            tickerExecutor = null;
        }
        networkExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    private void registerNoisyReceiver() {
        if (noisyReceiverRegistered) return;
        try {
            IntentFilter filter = new IntentFilter();
            filter.addAction(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            filter.addAction(Intent.ACTION_SCREEN_OFF);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                getContext().registerReceiver(becomingNoisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                getContext().registerReceiver(becomingNoisyReceiver, filter);
            }
            noisyReceiverRegistered = true;
        } catch (Exception ignored) {
        }
    }

    private void unregisterNoisyReceiver() {
        if (!noisyReceiverRegistered) return;
        try {
            getContext().unregisterReceiver(becomingNoisyReceiver);
        } catch (Exception ignored) {
        }
        noisyReceiverRegistered = false;
    }

    private boolean requestAudioFocusInternal() {
        if (audioManager == null) {
            audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        }
        if (audioManager == null) return true;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attrs)
                    .setOnAudioFocusChangeListener(focusChangeListener)
                    .build();
                int res = audioManager.requestAudioFocus(focusRequest);
                hasAudioFocus = (res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED);
            } else {
                @SuppressWarnings("deprecation")
                int res = audioManager.requestAudioFocus(
                    focusChangeListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN
                );
                hasAudioFocus = (res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED);
            }
            return hasAudioFocus;
        } catch (Exception ignored) {
            return true;
        }
    }

    private void abandonAudioFocusInternal() {
        if (!hasAudioFocus || audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
                audioManager.abandonAudioFocusRequest(focusRequest);
            } else {
                @SuppressWarnings("deprecation")
                int ignored = audioManager.abandonAudioFocus(focusChangeListener);
            }
        } catch (Exception ignored) {
        }
        hasAudioFocus = false;
    }

    private void startTickerLocked() {
        stopTickerLocked();
        if (tickerExecutor == null || tickerExecutor.isShutdown()) {
            tickerExecutor = Executors.newSingleThreadScheduledExecutor();
        }
        tickerTask = tickerExecutor.scheduleAtFixedRate(() -> {
            JSObject ev = null;
            synchronized (playerLock) {
                if (mediaPlayer != null && prepared && shouldBePlaying) {
                    try {
                        boolean playing = mediaPlayer.isPlaying();
                        double posSec = Math.max(0.0, mediaPlayer.getCurrentPosition() / 1000.0);
                        int durMs = mediaPlayer.getDuration();
                        if (durMs > 0) {
                            durationSec = durMs / 1000.0;
                        }
                        ev = new JSObject();
                        ev.put("isPlaying", playing || shouldBePlaying);
                        ev.put("currentTimeSec", posSec);
                        ev.put("durationSec", durationSec);
                        ev.put("rate", currentRate);
                    } catch (Exception ignored) {
                    }
                }
            }
            if (ev != null) {
                notifyListeners("audioProgress", ev);
            }
        }, 320, 320, TimeUnit.MILLISECONDS);
    }

    private void stopTickerLocked() {
        if (tickerTask != null) {
            tickerTask.cancel(false);
            tickerTask = null;
        }
    }

    private void applyRateLocked(MediaPlayer mp, float rate) {
        if (mp == null || !prepared) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                boolean wasPlaying = mp.isPlaying();
                PlaybackParams params = mp.getPlaybackParams();
                if (params == null) {
                    params = new PlaybackParams();
                }
                params.setSpeed(rate);
                mp.setPlaybackParams(params);
                if (!wasPlaying && mp.isPlaying()) {
                    mp.pause();
                }
            } catch (Exception ignored) {
            }
        }
    }

    private void pauseInternal(boolean emitEvent) {
        JSObject ev = null;
        boolean wasActive = false;
        synchronized (playerLock) {
            boolean mpPlaying = false;
            if (mediaPlayer != null && prepared) {
                try {
                    mpPlaying = mediaPlayer.isPlaying();
                } catch (Exception ignored) {
                }
            }
            wasActive = shouldBePlaying || mpPlaying;
            shouldBePlaying = false;
            stopTickerLocked();
            if (mediaPlayer != null && prepared) {
                try {
                    if (mpPlaying) {
                        mediaPlayer.pause();
                    }
                    if (wasActive) {
                        double posSec = Math.max(0.0, mediaPlayer.getCurrentPosition() / 1000.0);
                        ev = new JSObject();
                        ev.put("isPlaying", false);
                        ev.put("currentTimeSec", posSec);
                        ev.put("durationSec", durationSec);
                        ev.put("rate", currentRate);
                    }
                } catch (Exception ignored) {
                }
            }
        }
        unregisterNoisyReceiver();
        abandonAudioFocusInternal();
        if (emitEvent && wasActive && ev != null) {
            notifyListeners("audioProgress", ev);
        }
    }

    private void releasePlayerInternal() {
        synchronized (playerLock) {
            shouldBePlaying = false;
            stopTickerLocked();
            if (mediaPlayer != null) {
                try {
                    if (mediaPlayer.isPlaying()) {
                        mediaPlayer.stop();
                    }
                } catch (Exception ignored) {
                }
                try {
                    mediaPlayer.release();
                } catch (Exception ignored) {
                }
                mediaPlayer = null;
            }
            prepared = false;
            currentUri = null;
            durationSec = 0.0;
        }
        unregisterNoisyReceiver();
        abandonAudioFocusInternal();
    }

    private double probeDurationSec(Uri uri) {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(getContext(), uri);
            String durStr = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (durStr != null && !durStr.isEmpty()) {
                long ms = Long.parseLong(durStr);
                if (ms > 0) return ms / 1000.0;
            }
        } catch (Exception ignored) {
        } finally {
            try {
                retriever.release();
            } catch (Exception ignored) {
            }
        }
        return 0.0;
    }

    private String queryDisplayName(Uri uri) {
        if (uri == null) return "";
        try (Cursor cursor = getContext().getContentResolver().query(
            uri,
            new String[]{ OpenableColumns.DISPLAY_NAME },
            null,
            null,
            null
        )) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null) return name;
                }
            }
        } catch (Exception ignored) {
        }
        String last = uri.getLastPathSegment();
        return last != null ? last : "audio";
    }

    private long queryFileSize(Uri uri) {
        if (uri == null) return 0L;
        if ("file".equalsIgnoreCase(uri.getScheme())) {
            String path = uri.getPath();
            if (path != null && !path.isEmpty()) {
                File f = new File(path);
                if (f.exists() && f.isFile()) {
                    return f.length();
                }
            }
            return 0L;
        }
        try (Cursor cursor = getContext().getContentResolver().query(
            uri,
            new String[]{ OpenableColumns.SIZE },
            null,
            null,
            null
        )) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !cursor.isNull(idx)) {
                    return cursor.getLong(idx);
                }
            }
        } catch (Exception ignored) {
        }
        return 0L;
    }

    @PluginMethod
    public void pickAudioFile(PluginCall call) {
        boolean allowAll = Boolean.TRUE.equals(call.getBoolean("allowAllTypes", false));
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        if (allowAll) {
            intent.setType("*/*");
        } else {
            intent.setType("audio/*");
            intent.putExtra(
                Intent.EXTRA_MIME_TYPES,
                new String[]{
                    "audio/*",
                    "application/ogg",
                    "audio/mp4",
                    "audio/x-m4b",
                    "audio/mpeg",
                    "audio/aac",
                    "audio/flac",
                    "audio/wav",
                    "audio/opus"
                }
            );
        }
        startActivityForResult(call, intent, "onPickAudioResult");
    }

    @ActivityCallback
    private void onPickAudioResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }

        try {
            getContext().getContentResolver().takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            );
        } catch (Exception ignored) {
        }

        String fileName = queryDisplayName(uri);
        long fileSize = queryFileSize(uri);
        String mimeType = getContext().getContentResolver().getType(uri);
        if (mimeType == null || mimeType.isEmpty()) {
            mimeType = "audio/*";
        }
        double durSec = probeDurationSec(uri);

        JSObject res = new JSObject();
        res.put("cancelled", false);
        res.put("ok", true);
        res.put("uri", uri.toString());
        res.put("fileName", fileName);
        res.put("mimeType", mimeType);
        res.put("fileSize", fileSize);
        res.put("durationSec", durSec);
        call.resolve(res);
    }

    @PluginMethod
    public void checkAudioUri(PluginCall call) {
        String uriStr = call.getString("uri", "");
        JSObject res = new JSObject();
        if (uriStr == null || uriStr.trim().isEmpty()) {
            res.put("ok", true);
            res.put("readable", false);
            call.resolve(res);
            return;
        }
        try {
            Uri uri = Uri.parse(uriStr);
            if ("file".equalsIgnoreCase(uri.getScheme())) {
                String path = uri.getPath();
                File f = path != null ? new File(path) : null;
                boolean exists = f != null && f.exists();
                boolean readable = exists && f.isFile() && f.canRead() && f.length() > 0L;
                res.put("ok", true);
                res.put("readable", readable);
                res.put("missing", !exists);
                if (readable) {
                    res.put("fileName", f.getName());
                    res.put("durationSec", probeDurationSec(uri));
                }
                call.resolve(res);
                return;
            }
            ContentResolver cr = getContext().getContentResolver();
            try (InputStream is = cr.openInputStream(uri)) {
                boolean readable = (is != null);
                res.put("ok", true);
                res.put("readable", readable);
                res.put("missing", false);
                if (readable) {
                    res.put("fileName", queryDisplayName(uri));
                    res.put("durationSec", probeDurationSec(uri));
                }
                call.resolve(res);
            }
        } catch (Exception e) {
            String msg = e.getMessage() != null ? e.getMessage() : "unreadable";
            String lower = msg.toLowerCase(Locale.ROOT);
            boolean isMissing = (e instanceof java.io.FileNotFoundException)
                || lower.contains("enoent")
                || lower.contains("no such file")
                || lower.contains("does not exist");
            res.put("ok", true);
            res.put("readable", false);
            res.put("missing", isMissing);
            res.put("error", msg);
            call.resolve(res);
        }
    }

    @PluginMethod
    public void load(PluginCall call) {
        String uriStr = call.getString("uri", "");
        Double startSecObj = call.getDouble("startSec", 0.0);
        Double rateObj = call.getDouble("rate", 1.0);
        double startSec = startSecObj != null ? Math.max(0.0, startSecObj) : 0.0;
        float rate = rateObj != null ? Math.min(2.0f, Math.max(0.5f, rateObj.floatValue())) : 1.0f;

        if (uriStr == null || uriStr.trim().isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("error", "无效的音频文件路径");
            call.resolve(res);
            return;
        }

        releasePlayerInternal();

        try {
            Uri uri = Uri.parse(uriStr);
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            );
            mp.setWakeMode(getContext(), PowerManager.PARTIAL_WAKE_LOCK);
            mp.setDataSource(getContext(), uri);
            mp.prepare();

            int durMs = Math.max(0, mp.getDuration());
            double durSec = durMs / 1000.0;
            int seekMs = durMs > 0
                ? Math.min((int) Math.round(startSec * 1000.0), Math.max(0, durMs - 300))
                : 0;
            if (seekMs > 0) {
                mp.seekTo(seekMs);
            }

            mp.setOnCompletionListener(finishedMp -> {
                JSObject ev = new JSObject();
                synchronized (playerLock) {
                    shouldBePlaying = false;
                    stopTickerLocked();
                    ev.put("isPlaying", false);
                    ev.put("currentTimeSec", durationSec);
                    ev.put("durationSec", durationSec);
                    ev.put("rate", currentRate);
                    ev.put("ended", true);
                }
                unregisterNoisyReceiver();
                abandonAudioFocusInternal();
                notifyListeners("audioProgress", ev);
            });

            mp.setOnErrorListener((errMp, what, extra) -> {
                JSObject ev = new JSObject();
                synchronized (playerLock) {
                    shouldBePlaying = false;
                    stopTickerLocked();
                    ev.put("isPlaying", false);
                    ev.put("currentTimeSec", 0.0);
                    ev.put("durationSec", durationSec);
                    ev.put("rate", currentRate);
                    ev.put("error", "音频解码或读取失败 (" + what + ")");
                }
                unregisterNoisyReceiver();
                abandonAudioFocusInternal();
                notifyListeners("audioProgress", ev);
                return true;
            });

            synchronized (playerLock) {
                mediaPlayer = mp;
                currentUri = uriStr;
                durationSec = durSec;
                currentRate = rate;
                prepared = true;
                if (Math.abs(rate - 1.0f) > 0.01f) {
                    applyRateLocked(mp, rate);
                }
            }

            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("durationSec", durSec);
            res.put("currentTimeSec", seekMs / 1000.0);
            call.resolve(res);
        } catch (Exception e) {
            releasePlayerInternal();
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("error", "无法打开原音频文件，请确认文件未被移动或重新绑定");
            call.resolve(res);
        }
    }

    @PluginMethod
    public void play(PluginCall call) {
        Double seekSecObj = call.getDouble("seekSec");
        Double rateObj = call.getDouble("rate");

        synchronized (playerLock) {
            if (mediaPlayer == null || !prepared) {
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("loaded", false);
                res.put("isPlaying", false);
                res.put("currentTimeSec", 0.0);
                res.put("durationSec", 0.0);
                res.put("rate", currentRate);
                res.put("error", "音频尚未加载");
                call.resolve(res);
                return;
            }
            if (!isScreenInteractiveAndForeground()) {
                double posSec = 0.0;
                try {
                    posSec = Math.max(0.0, mediaPlayer.getCurrentPosition() / 1000.0);
                } catch (Exception ignored) {
                }
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("loaded", true);
                res.put("isPlaying", false);
                res.put("currentTimeSec", posSec);
                res.put("durationSec", durationSec);
                res.put("rate", currentRate);
                res.put("error", "屏幕已关闭或应用不在前台");
                call.resolve(res);
                return;
            }
            try {
                if (seekSecObj != null && !Double.isNaN(seekSecObj)) {
                    int durMs = Math.max(0, mediaPlayer.getDuration());
                    int targetMs = Math.max(0, (int) Math.round(seekSecObj * 1000.0));
                    if (durMs > 0) {
                        targetMs = Math.min(targetMs, Math.max(0, durMs - 300));
                    }
                    mediaPlayer.seekTo(targetMs);
                }
                if (rateObj != null && !Double.isNaN(rateObj)) {
                    currentRate = Math.min(2.0f, Math.max(0.5f, rateObj.floatValue()));
                }
                requestAudioFocusInternal();
                registerNoisyReceiver();
                shouldBePlaying = true;
                mediaPlayer.start();
                if (Math.abs(currentRate - 1.0f) > 0.01f) {
                    applyRateLocked(mediaPlayer, currentRate);
                }
                startTickerLocked();

                double posSec = Math.max(0.0, mediaPlayer.getCurrentPosition() / 1000.0);
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("loaded", true);
                res.put("isPlaying", true);
                res.put("currentTimeSec", posSec);
                res.put("durationSec", durationSec);
                res.put("rate", currentRate);
                res.put("uri", currentUri);
                call.resolve(res);
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("loaded", true);
                res.put("isPlaying", false);
                res.put("currentTimeSec", 0.0);
                res.put("durationSec", durationSec);
                res.put("rate", currentRate);
                res.put("error", e.getMessage() != null ? e.getMessage() : "播放失败");
                call.resolve(res);
            }
        }
    }

    @PluginMethod
    public void pause(PluginCall call) {
        pauseInternal(false);
        JSObject res = buildStateSnapshot();
        call.resolve(res);
    }

    @PluginMethod
    public void seek(PluginCall call) {
        Double timeSecObj = call.getDouble("timeSec", 0.0);
        double targetSec = timeSecObj != null ? Math.max(0.0, timeSecObj) : 0.0;
        synchronized (playerLock) {
            if (mediaPlayer != null && prepared) {
                try {
                    int durMs = Math.max(0, mediaPlayer.getDuration());
                    int targetMs = (int) Math.round(targetSec * 1000.0);
                    if (durMs > 0) {
                        targetMs = Math.min(targetMs, Math.max(0, durMs - 200));
                    }
                    mediaPlayer.seekTo(targetMs);
                } catch (Exception ignored) {
                }
            }
        }
        JSObject res = buildStateSnapshot();
        call.resolve(res);
    }

    @PluginMethod
    public void setRate(PluginCall call) {
        Double rateObj = call.getDouble("rate", 1.0);
        float nextRate = rateObj != null ? Math.min(2.0f, Math.max(0.5f, rateObj.floatValue())) : 1.0f;
        synchronized (playerLock) {
            currentRate = nextRate;
            if (mediaPlayer != null && prepared) {
                applyRateLocked(mediaPlayer, nextRate);
            }
        }
        JSObject res = buildStateSnapshot();
        call.resolve(res);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        releasePlayerInternal();
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void getState(PluginCall call) {
        call.resolve(buildStateSnapshot());
    }

    @PluginMethod
    public void showSystemVolumeUi(PluginCall call) {
        try {
            if (audioManager == null) {
                audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            }
            if (audioManager != null) {
                audioManager.adjustStreamVolume(
                    AudioManager.STREAM_MUSIC,
                    AudioManager.ADJUST_SAME,
                    AudioManager.FLAG_SHOW_UI
                );
                int cur = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC);
                int max = Math.max(1, audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("volume", (double) cur / (double) max);
                call.resolve(res);
                return;
            }
        } catch (Exception ignored) {
        }
        JSObject res = new JSObject();
        res.put("ok", false);
        call.resolve(res);
    }

    /**
     * Scan a short local audio window around targetSec (+/- windowSec) using MediaExtractor + MediaCodec
     * to find the nearest natural speech pause / silence boundary so "对齐" lands cleanly at a sentence onset.
     * Enforces a strict wall-clock budget (~420ms) and degrades safely without interrupting playback.
     */
    @PluginMethod
    public void findNearestSilence(PluginCall call) {
        String uriStr = call.getString("uri", "");
        Double targetObj = call.getDouble("targetSec", 0.0);
        Double windowObj = call.getDouble("windowSec", 2.5);
        double targetSec = targetObj != null && Double.isFinite(targetObj) ? Math.max(0.0, targetObj) : 0.0;
        double windowSec = windowObj != null && Double.isFinite(windowObj)
            ? Math.min(4.0, Math.max(0.5, windowObj))
            : 2.5;

        if (uriStr == null || uriStr.trim().isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("snapped", false);
            res.put("snappedSec", targetSec);
            call.resolve(res);
            return;
        }

        final String finalUriStr = uriStr.trim();
        networkExecutor.execute(() -> {
            JSObject res = findNearestSilenceInternal(finalUriStr, targetSec, windowSec);
            call.resolve(res);
        });
    }

    private JSObject findNearestSilenceInternal(String uriStr, double targetSec, double windowSec) {
        JSObject fallback = new JSObject();
        fallback.put("ok", true);
        fallback.put("snapped", false);
        fallback.put("snappedSec", targetSec);

        MediaExtractor extractor = null;
        MediaCodec codec = null;
        try {
            Uri uri = Uri.parse(uriStr);
            extractor = new MediaExtractor();
            extractor.setDataSource(getContext(), uri, null);

            int audioTrackIdx = -1;
            MediaFormat format = null;
            String mime = null;
            int trackCount = extractor.getTrackCount();
            for (int i = 0; i < trackCount; i++) {
                MediaFormat f = extractor.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("audio/")) {
                    audioTrackIdx = i;
                    format = f;
                    mime = m;
                    break;
                }
            }
            if (audioTrackIdx < 0 || format == null || mime == null) {
                return fallback;
            }

            extractor.selectTrack(audioTrackIdx);
            int sampleRate = format.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                ? format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                : 44100;
            int channelCount = format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                ? format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                : 1;
            if (sampleRate <= 0) sampleRate = 44100;
            if (channelCount <= 0) channelCount = 1;

            double windowStartSec = Math.max(0.0, targetSec - windowSec);
            double windowEndSec = targetSec + windowSec;
            long windowStartUs = (long) (windowStartSec * 1_000_000.0);
            long windowEndUs = (long) (windowEndSec * 1_000_000.0);
            final long binUs = 20_000L; // 20ms RMS bins
            int numBins = Math.max(1, (int) Math.ceil((windowEndUs - windowStartUs) / (double) binUs));
            if (numBins > 600) numBins = 600;

            double[] binSumSq = new double[numBins];
            int[] binCount = new int[numBins];

            extractor.seekTo(windowStartUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);

            codec = MediaCodec.createDecoderByType(mime);
            codec.configure(format, null, null, 0);
            codec.start();

            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean sawInputEos = false;
            boolean sawOutputEos = false;
            final long deadlineMs = System.currentTimeMillis() + 420L;

            while (!sawOutputEos && System.currentTimeMillis() < deadlineMs) {
                if (!sawInputEos) {
                    int inIdx = codec.dequeueInputBuffer(15_000L);
                    if (inIdx >= 0) {
                        ByteBuffer inBuf = codec.getInputBuffer(inIdx);
                        if (inBuf != null) {
                            int sampleSize = extractor.readSampleData(inBuf, 0);
                            if (sampleSize < 0) {
                                codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                                sawInputEos = true;
                            } else {
                                long sampleTimeUs = extractor.getSampleTime();
                                int flags = sampleTimeUs > windowEndUs + 250_000L
                                    ? MediaCodec.BUFFER_FLAG_END_OF_STREAM
                                    : 0;
                                codec.queueInputBuffer(inIdx, 0, sampleSize, sampleTimeUs, flags);
                                if (flags == MediaCodec.BUFFER_FLAG_END_OF_STREAM) {
                                    sawInputEos = true;
                                } else {
                                    extractor.advance();
                                }
                            }
                        }
                    }
                }

                int outIdx = codec.dequeueOutputBuffer(info, 15_000L);
                if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat outFmt = codec.getOutputFormat();
                    if (outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        int sr = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                        if (sr > 0) sampleRate = sr;
                    }
                    if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        int ch = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                        if (ch > 0) channelCount = ch;
                    }
                } else if (outIdx >= 0) {
                    if (info.size > 0) {
                        ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                        if (outBuf != null) {
                            outBuf.position(info.offset);
                            outBuf.limit(info.offset + info.size);
                            ByteBuffer slice = outBuf.slice().order(ByteOrder.LITTLE_ENDIAN);
                            int totalShorts = slice.remaining() / 2;
                            int frameStride = Math.max(1, channelCount);
                            int totalFrames = totalShorts / frameStride;
                            long basePtsUs = info.presentationTimeUs;
                            long endPtsUs = basePtsUs + (totalFrames * 1_000_000L) / sampleRate;

                            if (endPtsUs >= windowStartUs && basePtsUs <= windowEndUs) {
                                for (int f = 0; f < totalFrames; f++) {
                                    long sUs = basePtsUs + (f * 1_000_000L) / sampleRate;
                                    int b = (int) ((sUs - windowStartUs) / binUs);
                                    if (b < 0 || b >= numBins) {
                                        slice.position(slice.position() + frameStride * 2);
                                        continue;
                                    }
                                    double mono = 0.0;
                                    for (int c = 0; c < frameStride; c++) {
                                        mono += slice.getShort();
                                    }
                                    mono /= frameStride;
                                    binSumSq[b] += mono * mono;
                                    binCount[b] += 1;
                                }
                            }
                        }
                    }
                    boolean isEos = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                    boolean passedWindow = info.presentationTimeUs > windowEndUs + 80_000L;
                    codec.releaseOutputBuffer(outIdx, false);
                    if (isEos || passedWindow) {
                        sawOutputEos = true;
                    }
                }
            }

            double[] rms = new double[numBins];
            double[] validList = new double[numBins];
            int validCount = 0;
            for (int b = 0; b < numBins; b++) {
                if (binCount[b] > 0) {
                    double v = Math.sqrt(binSumSq[b] / binCount[b]);
                    rms[b] = v;
                    validList[validCount++] = v;
                } else {
                    rms[b] = -1.0;
                }
            }

            if (validCount < 40) {
                return fallback;
            }

            Arrays.sort(validList, 0, validCount);
            double noiseFloor = validList[(int) (validCount * 0.15)];
            double speechLevel = validList[(int) (validCount * 0.75)];
            if (speechLevel < 140.0 || speechLevel < noiseFloor * 1.75) {
                return fallback;
            }

            double silenceThresh = noiseFloor + (speechLevel - noiseFloor) * 0.16;
            final int minPauseBins = 8; // >= 160ms real pause between clauses/sentences

            boolean bestFound = false;
            double bestScore = Double.POSITIVE_INFINITY;
            double bestLandingSec = targetSec;
            double bestPauseDurSec = 0.0;

            int b = 0;
            while (b < numBins) {
                if (rms[b] >= 0.0 && rms[b] <= silenceThresh) {
                    int runStart = b;
                    while (b < numBins && rms[b] >= 0.0 && rms[b] <= silenceThresh) {
                        b++;
                    }
                    int runEnd = b - 1;
                    int runLen = runEnd - runStart + 1;
                    if (runLen >= minPauseBins) {
                        double pauseDurSec = runLen * 0.02;
                        double runStartSec = windowStartSec + runStart * 0.02;
                        double runEndSec = windowStartSec + (runEnd + 1) * 0.02;
                        // Land ~100ms before speech resumes so the opening syllable is never clipped
                        double landingSec = runEnd < numBins - 3
                            ? Math.max(runStartSec, runEndSec - 0.10)
                            : runStartSec;
                        double delta = landingSec - targetSec;
                        if (Math.abs(delta) <= windowSec) {
                            double weightedDist = delta < 0.0 ? Math.abs(delta) * 0.85 : delta * 1.15;
                            double pauseBonus = Math.min(0.65, (pauseDurSec - 0.16) * 0.9);
                            double score = weightedDist - pauseBonus;
                            if (score < bestScore) {
                                bestScore = score;
                                bestLandingSec = landingSec;
                                bestPauseDurSec = pauseDurSec;
                                bestFound = true;
                            }
                        }
                    }
                } else {
                    b++;
                }
            }

            if (bestFound) {
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("snapped", true);
                res.put("snappedSec", Math.max(0.0, bestLandingSec));
                res.put("pauseDurSec", bestPauseDurSec);
                return res;
            }
            return fallback;
        } catch (Exception ignored) {
            return fallback;
        } finally {
            if (codec != null) {
                try {
                    codec.stop();
                } catch (Exception ignored) {
                }
                try {
                    codec.release();
                } catch (Exception ignored) {
                }
            }
            if (extractor != null) {
                try {
                    extractor.release();
                } catch (Exception ignored) {
                }
            }
        }
    }

    /**
     * Scan a sliding local audio window around centerSec (+/- windowSec) using MediaExtractor + MediaCodec
     * and return all natural speech-onset boundaries following real pauses (>= 220ms).
     * Used by "上句 / 下句" so sentence stepping follows actual spoken pauses rather than text-length guesses.
     */
    @PluginMethod
    public void scanSpeechBoundaries(PluginCall call) {
        String uriStr = call.getString("uri", "");
        Double centerObj = call.getDouble("centerSec", 0.0);
        Double windowObj = call.getDouble("windowSec", 24.0);
        double centerSec = centerObj != null && Double.isFinite(centerObj) ? Math.max(0.0, centerObj) : 0.0;
        double windowSec = windowObj != null && Double.isFinite(windowObj)
            ? Math.min(30.0, Math.max(4.0, windowObj))
            : 24.0;

        if (uriStr == null || uriStr.trim().isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("windowStartSec", Math.max(0.0, centerSec - windowSec));
            res.put("windowEndSec", centerSec + windowSec);
            res.put("boundaries", new JSArray());
            call.resolve(res);
            return;
        }

        final String finalUriStr = uriStr.trim();
        networkExecutor.execute(() -> {
            JSObject res = scanSpeechBoundariesInternal(finalUriStr, centerSec, windowSec);
            call.resolve(res);
        });
    }

    private JSObject scanSpeechBoundariesInternal(String uriStr, double centerSec, double windowSec) {
        double windowStartSec = Math.max(0.0, centerSec - windowSec);
        double windowEndSec = centerSec + windowSec;
        JSObject fallback = new JSObject();
        fallback.put("ok", true);
        fallback.put("windowStartSec", windowStartSec);
        fallback.put("windowEndSec", windowEndSec);
        fallback.put("boundaries", new JSArray());

        MediaExtractor extractor = null;
        MediaCodec codec = null;
        try {
            Uri uri = Uri.parse(uriStr);
            extractor = new MediaExtractor();
            extractor.setDataSource(getContext(), uri, null);

            int audioTrackIdx = -1;
            MediaFormat format = null;
            String mime = null;
            int trackCount = extractor.getTrackCount();
            for (int i = 0; i < trackCount; i++) {
                MediaFormat f = extractor.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("audio/")) {
                    audioTrackIdx = i;
                    format = f;
                    mime = m;
                    break;
                }
            }
            if (audioTrackIdx < 0 || format == null || mime == null) {
                return fallback;
            }

            if (format.containsKey(MediaFormat.KEY_DURATION)) {
                long durUs = format.getLong(MediaFormat.KEY_DURATION);
                if (durUs > 0) {
                    double trackDurSec = durUs / 1_000_000.0;
                    if (windowEndSec > trackDurSec) {
                        windowEndSec = trackDurSec;
                    }
                    if (windowStartSec >= windowEndSec) {
                        return fallback;
                    }
                }
            }

            extractor.selectTrack(audioTrackIdx);
            int sampleRate = format.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                ? format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                : 44100;
            int channelCount = format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                ? format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                : 1;
            if (sampleRate <= 0) sampleRate = 44100;
            if (channelCount <= 0) channelCount = 1;

            long windowStartUs = (long) (windowStartSec * 1_000_000.0);
            long windowEndUs = (long) (windowEndSec * 1_000_000.0);
            final long binUs = 20_000L; // 20ms RMS bins
            int numBins = Math.max(1, (int) Math.ceil((windowEndUs - windowStartUs) / (double) binUs));
            if (numBins > 3100) numBins = 3100;

            double[] binSumSq = new double[numBins];
            int[] binCount = new int[numBins];

            extractor.seekTo(windowStartUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);

            codec = MediaCodec.createDecoderByType(mime);
            codec.configure(format, null, null, 0);
            codec.start();

            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean sawInputEos = false;
            boolean sawOutputEos = false;
            final long deadlineMs = System.currentTimeMillis() + 900L;
            long maxDecodedUs = windowStartUs;

            while (!sawOutputEos && System.currentTimeMillis() < deadlineMs) {
                if (!sawInputEos) {
                    int inIdx = codec.dequeueInputBuffer(15_000L);
                    if (inIdx >= 0) {
                        ByteBuffer inBuf = codec.getInputBuffer(inIdx);
                        if (inBuf != null) {
                            int sampleSize = extractor.readSampleData(inBuf, 0);
                            if (sampleSize < 0) {
                                codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                                sawInputEos = true;
                            } else {
                                long sampleTimeUs = extractor.getSampleTime();
                                int flags = sampleTimeUs > windowEndUs + 250_000L
                                    ? MediaCodec.BUFFER_FLAG_END_OF_STREAM
                                    : 0;
                                codec.queueInputBuffer(inIdx, 0, sampleSize, sampleTimeUs, flags);
                                if (flags == MediaCodec.BUFFER_FLAG_END_OF_STREAM) {
                                    sawInputEos = true;
                                } else {
                                    extractor.advance();
                                }
                            }
                        }
                    }
                }

                int outIdx = codec.dequeueOutputBuffer(info, 15_000L);
                if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat outFmt = codec.getOutputFormat();
                    if (outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        int sr = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                        if (sr > 0) sampleRate = sr;
                    }
                    if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        int ch = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                        if (ch > 0) channelCount = ch;
                    }
                } else if (outIdx >= 0) {
                    if (info.size > 0) {
                        ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                        if (outBuf != null) {
                            outBuf.position(info.offset);
                            outBuf.limit(info.offset + info.size);
                            ByteBuffer slice = outBuf.slice().order(ByteOrder.LITTLE_ENDIAN);
                            int totalShorts = slice.remaining() / 2;
                            int frameStride = Math.max(1, channelCount);
                            int totalFrames = totalShorts / frameStride;
                            long basePtsUs = info.presentationTimeUs;
                            long endPtsUs = basePtsUs + (totalFrames * 1_000_000L) / sampleRate;
                            if (endPtsUs > maxDecodedUs) {
                                maxDecodedUs = endPtsUs;
                            }

                            if (endPtsUs >= windowStartUs && basePtsUs <= windowEndUs) {
                                // Stride by 2 frames on high sample rates to stay fast while keeping accurate RMS
                                int stepFrames = sampleRate >= 32000 ? 2 : 1;
                                for (int f = 0; f < totalFrames; f += stepFrames) {
                                    long sUs = basePtsUs + (f * 1_000_000L) / sampleRate;
                                    int b = (int) ((sUs - windowStartUs) / binUs);
                                    int shortPos = f * frameStride;
                                    if (b < 0 || b >= numBins || shortPos + frameStride > totalShorts) {
                                        continue;
                                    }
                                    double mono = 0.0;
                                    for (int c = 0; c < frameStride; c++) {
                                        mono += slice.getShort((shortPos + c) * 2);
                                    }
                                    mono /= frameStride;
                                    binSumSq[b] += mono * mono;
                                    binCount[b] += 1;
                                }
                            }
                        }
                    }
                    boolean isEos = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                    boolean passedWindow = info.presentationTimeUs > windowEndUs + 80_000L;
                    codec.releaseOutputBuffer(outIdx, false);
                    if (isEos || passedWindow) {
                        sawOutputEos = true;
                    }
                }
            }

            double[] rms = new double[numBins];
            double[] validList = new double[numBins];
            int validCount = 0;
            for (int b = 0; b < numBins; b++) {
                if (binCount[b] > 0) {
                    double v = Math.sqrt(binSumSq[b] / binCount[b]);
                    rms[b] = v;
                    validList[validCount++] = v;
                } else {
                    rms[b] = -1.0;
                }
            }

            if (validCount < 50) {
                return fallback;
            }

            // 3-bin (60ms) smoothing to suppress single-frame breath pops while keeping onset crisp
            double[] smooth = new double[numBins];
            for (int b = 0; b < numBins; b++) {
                double sum = 0.0;
                int cnt = 0;
                for (int d = -1; d <= 1; d++) {
                    int idx = b + d;
                    if (idx >= 0 && idx < numBins && rms[idx] >= 0.0) {
                        sum += rms[idx];
                        cnt++;
                    }
                }
                smooth[b] = cnt > 0 ? (sum / cnt) : -1.0;
            }

            Arrays.sort(validList, 0, validCount);
            double noiseFloor = validList[(int) (validCount * 0.10)];
            double speechLevel = validList[(int) (validCount * 0.80)];
            if (speechLevel < 120.0 || speechLevel < noiseFloor * 1.55) {
                return fallback;
            }

            double range = speechLevel - noiseFloor;
            double silenceThresh = noiseFloor + range * 0.17;
            double bridgeSpikeThresh = noiseFloor + range * 0.28;
            double activeSpeechThresh = noiseFloor + range * 0.30;
            final int minPauseBins = 11; // >= 220ms genuine pause

            // Mark quiet bins with single-bin spike bridging so brief inhales don't split pauses
            boolean[] isQuiet = new boolean[numBins];
            for (int b = 0; b < numBins; b++) {
                isQuiet[b] = smooth[b] >= 0.0 && smooth[b] <= silenceThresh;
            }
            for (int b = 1; b < numBins - 1; b++) {
                if (!isQuiet[b] && isQuiet[b - 1] && isQuiet[b + 1] && smooth[b] >= 0.0 && smooth[b] <= bridgeSpikeThresh) {
                    isQuiet[b] = true;
                }
            }

            double[] candStart = new double[512];
            double[] candDur = new double[512];
            int candCount = 0;

            int b = 0;
            while (b < numBins) {
                if (isQuiet[b]) {
                    int runStart = b;
                    while (b < numBins && isQuiet[b]) {
                        b++;
                    }
                    int runEnd = b - 1;
                    int runLen = runEnd - runStart + 1;
                    if (runLen >= minPauseBins && runEnd < numBins - 4) {
                        // Verify real speech follows within the next 0.7s (35 bins)
                        boolean hasSpeechAfter = false;
                        int lookLimit = Math.min(numBins, runEnd + 36);
                        for (int k = runEnd + 1; k < lookLimit; k++) {
                            if (smooth[k] >= activeSpeechThresh) {
                                hasSpeechAfter = true;
                                break;
                            }
                        }
                        if (hasSpeechAfter) {
                            double pauseDurSec = runLen * 0.02;
                            double runStartSec = windowStartSec + runStart * 0.02;
                            double runEndSec = windowStartSec + (runEnd + 1) * 0.02;
                            // Land ~80ms before speech resumes so opening consonants are never clipped
                            double landingSec = Math.max(runStartSec, runEndSec - 0.08);
                            if (candCount > 0 && landingSec - candStart[candCount - 1] < 0.75) {
                                // Merge closely spaced boundaries, keeping the stronger pause
                                if (pauseDurSec > candDur[candCount - 1]) {
                                    candStart[candCount - 1] = landingSec;
                                    candDur[candCount - 1] = pauseDurSec;
                                }
                            } else if (candCount < candStart.length) {
                                candStart[candCount] = landingSec;
                                candDur[candCount] = pauseDurSec;
                                candCount++;
                            }
                        }
                    }
                } else {
                    b++;
                }
            }

            JSArray boundariesArr = new JSArray();
            for (int i = 0; i < candCount; i++) {
                JSObject item = new JSObject();
                item.put("startSec", Math.max(0.0, candStart[i]));
                item.put("pauseDurSec", candDur[i]);
                boundariesArr.put(item);
            }

            double actualWindowEndSec = Math.min(windowEndSec, Math.max(windowStartSec, maxDecodedUs / 1_000_000.0));
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("windowStartSec", windowStartSec);
            res.put("windowEndSec", actualWindowEndSec > windowStartSec + 1.0 ? actualWindowEndSec : windowEndSec);
            res.put("boundaries", boundariesArr);
            return res;
        } catch (Exception ignored) {
            return fallback;
        } finally {
            if (codec != null) {
                try {
                    codec.stop();
                } catch (Exception ignored) {
                }
                try {
                    codec.release();
                } catch (Exception ignored) {
                }
            }
            if (extractor != null) {
                try {
                    extractor.release();
                } catch (Exception ignored) {
                }
            }
        }
    }

    /**
     * Universal OpenAI-compatible audio transcription upload directly from Android native layer.
     * Supports both direct whole-file upload and silence-aligned [startSec, endSec] 16kHz mono WAV slicing
     * so multi-hour podcasts/audiobooks never exceed server payload limits or WebView memory.
     */
    @PluginMethod
    public void transcribeAudio(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String endpoint = call.getString("endpoint", "");
        String token = call.getString("token", "");
        String model = call.getString("model", "");
        String language = call.getString("language", "");
        String responseFormat = call.getString("responseFormat", "verbose_json");
        String fileName = call.getString("fileName", "audio.mp3");
        String mimeType = call.getString("mimeType", "audio/mpeg");
        Double startObj = call.getDouble("startSec", -1.0);
        Double endObj = call.getDouble("endSec", -1.0);
        double startSec = startObj != null && Double.isFinite(startObj) ? startObj : -1.0;
        double endSec = endObj != null && Double.isFinite(endObj) ? endObj : -1.0;

        if (uriStr == null || uriStr.trim().isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "缺少音频文件地址");
            call.resolve(err);
            return;
        }
        if (endpoint == null || (!endpoint.trim().startsWith("https://") && !endpoint.trim().startsWith("http://"))) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "转写服务地址必须以 https:// 或 http:// 开头");
            call.resolve(err);
            return;
        }

        final String fUri = uriStr.trim();
        final String fEndpoint = endpoint.trim();
        final String fToken = token != null ? token.trim() : "";
        final String fModel = model != null ? model.trim() : "";
        final String fLang = language != null ? language.trim() : "";
        final String fRespFmt = responseFormat != null && !responseFormat.trim().isEmpty()
            ? responseFormat.trim()
            : "verbose_json";
        final String fFileName = fileName != null && !fileName.trim().isEmpty()
            ? fileName.trim()
            : "audio.mp3";
        final String fMimeType = mimeType != null && !mimeType.trim().isEmpty()
            ? mimeType.trim()
            : "audio/mpeg";

        networkExecutor.execute(() -> {
            JSObject res = transcribeAudioInternal(
                fUri,
                fEndpoint,
                fToken,
                fModel,
                fLang,
                fRespFmt,
                fFileName,
                fMimeType,
                startSec,
                endSec
            );
            call.resolve(res);
        });
    }

    private boolean decodeAudioSegmentToWav(Uri uri, double startSec, double endSec, File outFile) {
        MediaExtractor extractor = null;
        MediaCodec codec = null;
        FileOutputStream fos = null;
        try {
            extractor = new MediaExtractor();
            extractor.setDataSource(getContext(), uri, null);

            int audioTrackIdx = -1;
            MediaFormat format = null;
            String mime = null;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat f = extractor.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("audio/")) {
                    audioTrackIdx = i;
                    format = f;
                    mime = m;
                    break;
                }
            }
            if (audioTrackIdx < 0 || format == null || mime == null) {
                return false;
            }

            extractor.selectTrack(audioTrackIdx);
            int sampleRate = format.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                ? format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                : 44100;
            int channelCount = format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                ? format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                : 1;
            if (sampleRate <= 0) sampleRate = 44100;
            if (channelCount <= 0) channelCount = 1;

            final int targetRate = 16000;
            long startUs = Math.max(0L, (long) (startSec * 1_000_000.0));
            long endUs = Math.max(startUs + 100_000L, (long) (endSec * 1_000_000.0));

            extractor.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);

            codec = MediaCodec.createDecoderByType(mime);
            codec.configure(format, null, null, 0);
            codec.start();

            fos = new FileOutputStream(outFile);
            byte[] header = new byte[44];
            header[0] = 'R'; header[1] = 'I'; header[2] = 'F'; header[3] = 'F';
            header[8] = 'W'; header[9] = 'A'; header[10] = 'V'; header[11] = 'E';
            header[12] = 'f'; header[13] = 'm'; header[14] = 't'; header[15] = ' ';
            header[16] = 16; // PCM fmt chunk size
            header[20] = 1;  // PCM format
            header[22] = 1;  // mono
            header[24] = (byte) (targetRate & 0xff);
            header[25] = (byte) ((targetRate >> 8) & 0xff);
            header[26] = (byte) ((targetRate >> 16) & 0xff);
            header[27] = (byte) ((targetRate >> 24) & 0xff);
            int byteRate = targetRate * 2;
            header[28] = (byte) (byteRate & 0xff);
            header[29] = (byte) ((byteRate >> 8) & 0xff);
            header[30] = (byte) ((byteRate >> 16) & 0xff);
            header[31] = (byte) ((byteRate >> 24) & 0xff);
            header[32] = 2;  // block align
            header[34] = 16; // bits per sample
            header[36] = 'd'; header[37] = 'a'; header[38] = 't'; header[39] = 'a';
            fos.write(header);

            byte[] outChunk = new byte[8192];
            int outChunkPos = 0;
            long totalPcmBytes = 0L;
            double phase = 0.0;

            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean sawInputEos = false;
            boolean sawOutputEos = false;

            while (!sawOutputEos) {
                if (!sawInputEos) {
                    int inIdx = codec.dequeueInputBuffer(20_000L);
                    if (inIdx >= 0) {
                        ByteBuffer inBuf = codec.getInputBuffer(inIdx);
                        if (inBuf != null) {
                            int sampleSize = extractor.readSampleData(inBuf, 0);
                            if (sampleSize < 0) {
                                codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                                sawInputEos = true;
                            } else {
                                long sampleTimeUs = extractor.getSampleTime();
                                int flags = sampleTimeUs > endUs + 250_000L
                                    ? MediaCodec.BUFFER_FLAG_END_OF_STREAM
                                    : 0;
                                codec.queueInputBuffer(inIdx, 0, sampleSize, sampleTimeUs, flags);
                                if (flags == MediaCodec.BUFFER_FLAG_END_OF_STREAM) {
                                    sawInputEos = true;
                                } else {
                                    extractor.advance();
                                }
                            }
                        }
                    }
                }

                int outIdx = codec.dequeueOutputBuffer(info, 20_000L);
                if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat outFmt = codec.getOutputFormat();
                    if (outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        int sr = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                        if (sr > 0) sampleRate = sr;
                    }
                    if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        int ch = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                        if (ch > 0) channelCount = ch;
                    }
                } else if (outIdx >= 0) {
                    if (info.size > 0) {
                        ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                        if (outBuf != null) {
                            outBuf.position(info.offset);
                            outBuf.limit(info.offset + info.size);
                            ByteBuffer slice = outBuf.slice().order(ByteOrder.LITTLE_ENDIAN);
                            int frameStride = Math.max(1, channelCount);
                            int totalFrames = (slice.remaining() / 2) / frameStride;
                            long basePtsUs = info.presentationTimeUs;
                            long endPtsUs = basePtsUs + (totalFrames * 1_000_000L) / sampleRate;

                            if (endPtsUs >= startUs && basePtsUs <= endUs && totalFrames > 0) {
                                double step = (double) sampleRate / (double) targetRate;
                                double[] mono = new double[totalFrames];
                                int validStartFrame = 0;
                                int validEndFrame = totalFrames;
                                for (int f = 0; f < totalFrames; f++) {
                                    double sum = 0.0;
                                    for (int c = 0; c < frameStride; c++) {
                                        sum += slice.getShort();
                                    }
                                    mono[f] = sum / frameStride;
                                }
                                if (basePtsUs < startUs) {
                                    validStartFrame = (int) Math.min(
                                        totalFrames,
                                        ((startUs - basePtsUs) * sampleRate) / 1_000_000L
                                    );
                                }
                                if (endPtsUs > endUs) {
                                    validEndFrame = (int) Math.max(
                                        validStartFrame,
                                        Math.min(totalFrames, ((endUs - basePtsUs) * sampleRate) / 1_000_000L)
                                    );
                                }
                                if (validEndFrame > validStartFrame) {
                                    double pos = validStartFrame + phase;
                                    while (pos < validEndFrame) {
                                        int idx0 = (int) pos;
                                        int idx1 = Math.min(validEndFrame - 1, idx0 + 1);
                                        double frac = pos - idx0;
                                        double sampleVal = mono[idx0] * (1.0 - frac) + mono[idx1] * frac;
                                        int s16 = (int) Math.round(Math.max(-32768.0, Math.min(32767.0, sampleVal)));
                                        outChunk[outChunkPos++] = (byte) (s16 & 0xff);
                                        outChunk[outChunkPos++] = (byte) ((s16 >> 8) & 0xff);
                                        totalPcmBytes += 2L;
                                        if (outChunkPos >= outChunk.length) {
                                            fos.write(outChunk, 0, outChunkPos);
                                            outChunkPos = 0;
                                        }
                                        pos += step;
                                    }
                                    phase = pos - validEndFrame;
                                }
                            }
                        }
                    }
                    boolean isEos = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                    boolean passedWindow = info.presentationTimeUs > endUs + 80_000L;
                    codec.releaseOutputBuffer(outIdx, false);
                    if (isEos || passedWindow) {
                        sawOutputEos = true;
                    }
                }
            }

            if (outChunkPos > 0) {
                fos.write(outChunk, 0, outChunkPos);
            }
            fos.flush();
            fos.close();
            fos = null;

            if (totalPcmBytes <= 0L) {
                return false;
            }

            // Patch RIFF & data chunk sizes in WAV header
            try (RandomAccessFile raf = new RandomAccessFile(outFile, "rw")) {
                int riffSize = (int) Math.min(Integer.MAX_VALUE, 36L + totalPcmBytes);
                int dataSize = (int) Math.min(Integer.MAX_VALUE, totalPcmBytes);
                raf.seek(4);
                raf.write(riffSize & 0xff);
                raf.write((riffSize >> 8) & 0xff);
                raf.write((riffSize >> 16) & 0xff);
                raf.write((riffSize >> 24) & 0xff);
                raf.seek(40);
                raf.write(dataSize & 0xff);
                raf.write((dataSize >> 8) & 0xff);
                raf.write((dataSize >> 16) & 0xff);
                raf.write((dataSize >> 24) & 0xff);
            }
            return true;
        } catch (Exception ignored) {
            return false;
        } finally {
            if (fos != null) {
                try {
                    fos.close();
                } catch (Exception ignored) {
                }
            }
            if (codec != null) {
                try {
                    codec.stop();
                } catch (Exception ignored) {
                }
                try {
                    codec.release();
                } catch (Exception ignored) {
                }
            }
            if (extractor != null) {
                try {
                    extractor.release();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private JSObject transcribeAudioInternal(
        String uriStr,
        String endpoint,
        String token,
        String model,
        String language,
        String responseFormat,
        String fileName,
        String mimeType,
        double startSec,
        double endSec
    ) {
        File tempAudioFile = null;
        HttpURLConnection conn = null;
        try {
            Uri uri = Uri.parse(uriStr);
            boolean useSegmentSlice = startSec >= 0.0 && endSec > startSec;
            String uploadFileName = fileName.replace("\\\"", "_").replace("\\r", "").replace("\\n", "");
            String uploadMime = mimeType;

            tempAudioFile = File.createTempFile("feiread_asr_", useSegmentSlice ? ".wav" : ".bin", getContext().getCacheDir());
            if (useSegmentSlice) {
                boolean decoded = decodeAudioSegmentToWav(uri, startSec, endSec, tempAudioFile);
                if (!decoded || tempAudioFile.length() <= 44L) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "音频切片解码失败，请检查音频格式");
                    return err;
                }
                uploadFileName = "chunk.wav";
                uploadMime = "audio/wav";
            } else {
                try (InputStream in = "file".equalsIgnoreCase(uri.getScheme()) && uri.getPath() != null
                    ? new FileInputStream(new File(uri.getPath()))
                    : getContext().getContentResolver().openInputStream(uri);
                     FileOutputStream out = new FileOutputStream(tempAudioFile)) {
                    if (in == null) {
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "无法读取所选音频文件");
                        return err;
                    }
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                    }
                }
            }

            long audioLen = tempAudioFile.length();
            if (audioLen <= 0L) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "音频文件内容为空");
                return err;
            }

            String boundary = "----FeiReadAsr" + System.currentTimeMillis();
            StringBuilder preamble = new StringBuilder();
            if (!model.isEmpty()) {
                preamble.append("--").append(boundary).append("\\r\\n");
                preamble.append("Content-Disposition: form-data; name=\\"model\\"\\r\\n\\r\\n");
                preamble.append(model).append("\\r\\n");
            }
            if (!responseFormat.isEmpty()) {
                preamble.append("--").append(boundary).append("\\r\\n");
                preamble.append("Content-Disposition: form-data; name=\\"response_format\\"\\r\\n\\r\\n");
                preamble.append(responseFormat).append("\\r\\n");
            }
            if (!language.isEmpty() && !"auto".equalsIgnoreCase(language)) {
                preamble.append("--").append(boundary).append("\\r\\n");
                preamble.append("Content-Disposition: form-data; name=\\"language\\"\\r\\n\\r\\n");
                preamble.append(language).append("\\r\\n");
            }
            preamble.append("--").append(boundary).append("\\r\\n");
            preamble.append("Content-Disposition: form-data; name=\\"file\\"; filename=\\"").append(uploadFileName).append("\\"\\r\\n");
            preamble.append("Content-Type: ").append(uploadMime).append("\\r\\n\\r\\n");

            byte[] preambleBytes = preamble.toString().getBytes(StandardCharsets.UTF_8);
            byte[] epilogueBytes = ("\\r\\n--" + boundary + "--\\r\\n").getBytes(StandardCharsets.UTF_8);
            long totalLen = preambleBytes.length + audioLen + epilogueBytes.length;

            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setDoInput(true);
            conn.setConnectTimeout(20_000);
            conn.setReadTimeout(120_000);
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
            conn.setRequestProperty("User-Agent", "FeiRead-Android/1.0");
            if (!token.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + token);
            }
            conn.setFixedLengthStreamingMode(totalLen);

            try (OutputStream os = conn.getOutputStream();
                 FileInputStream fis = new FileInputStream(tempAudioFile)) {
                os.write(preambleBytes);
                byte[] buf = new byte[16384];
                int n;
                while ((n = fis.read(buf)) > 0) {
                    os.write(buf, 0, n);
                }
                os.write(epilogueBytes);
                os.flush();
            }

            int status = conn.getResponseCode();
            InputStream respIn = status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream();
            String respText = "";
            if (respIn != null) {
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = respIn.read(buf)) > 0) {
                    baos.write(buf, 0, n);
                }
                respIn.close();
                respText = new String(baos.toByteArray(), StandardCharsets.UTF_8);
            }

            if (status < 200 || status >= 300) {
                String errMsg = "转写服务返回 HTTP " + status;
                try {
                    JSONObject errJson = new JSONObject(respText);
                    if (errJson.has("error")) {
                        Object eObj = errJson.get("error");
                        if (eObj instanceof JSONObject) {
                            String m = ((JSONObject) eObj).optString("message", "");
                            if (!m.isEmpty()) errMsg = m;
                        } else if (eObj instanceof String && !((String) eObj).isEmpty()) {
                            errMsg = (String) eObj;
                        }
                    } else if (errJson.has("message")) {
                        String m = errJson.optString("message", "");
                        if (!m.isEmpty()) errMsg = m;
                    } else if (errJson.has("detail")) {
                        String m = errJson.optString("detail", "");
                        if (!m.isEmpty()) errMsg = m;
                    }
                } catch (Exception ignored) {
                }
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("status", status);
                err.put("error", errMsg);
                return err;
            }

            String text = "";
            JSArray segmentsArr = new JSArray();
            JSArray wordsArr = new JSArray();
            try {
                JSONObject json = new JSONObject(respText);
                text = json.optString("text", "");
                JSONArray segs = json.optJSONArray("segments");
                if (segs != null) {
                    for (int i = 0; i < segs.length(); i++) {
                        JSONObject s = segs.optJSONObject(i);
                        if (s == null) continue;
                        String st = s.optString("text", "").trim();
                        if (st.isEmpty()) continue;
                        JSObject item = new JSObject();
                        item.put("start", s.optDouble("start", 0.0));
                        item.put("end", s.optDouble("end", 0.0));
                        item.put("text", st);
                        segmentsArr.put(item);
                    }
                }
                JSONArray wArr = json.optJSONArray("words");
                if (wArr != null) {
                    for (int i = 0; i < wArr.length(); i++) {
                        JSONObject w = wArr.optJSONObject(i);
                        if (w == null) continue;
                        String wt = w.optString("word", "").trim();
                        if (wt.isEmpty()) continue;
                        JSObject wItem = new JSObject();
                        wItem.put("start", w.optDouble("start", 0.0));
                        wItem.put("end", w.optDouble("end", 0.0));
                        wItem.put("word", wt);
                        wordsArr.put(wItem);
                    }
                }
            } catch (Exception ignored) {
                text = respText.trim();
            }

            JSObject okRes = new JSObject();
            okRes.put("ok", true);
            okRes.put("status", status);
            okRes.put("text", text);
            okRes.put("segments", segmentsArr);
            okRes.put("words", wordsArr);
            return okRes;
        } catch (Exception ex) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", ex.getMessage() != null ? ex.getMessage() : "音频转写请求失败");
            return err;
        } finally {
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {
                }
            }
            if (tempAudioFile != null && tempAudioFile.exists()) {
                try {
                    //noinspection ResultOfMethodCallIgnored
                    tempAudioFile.delete();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private JSObject buildStateSnapshot() {
        JSObject res = new JSObject();
        synchronized (playerLock) {
            boolean loaded = mediaPlayer != null && prepared;
            boolean playing = false;
            double posSec = 0.0;
            if (loaded) {
                try {
                    playing = mediaPlayer.isPlaying() || shouldBePlaying;
                    posSec = Math.max(0.0, mediaPlayer.getCurrentPosition() / 1000.0);
                    int durMs = mediaPlayer.getDuration();
                    if (durMs > 0) {
                        durationSec = durMs / 1000.0;
                    }
                } catch (Exception ignored) {
                }
            }
            res.put("ok", true);
            res.put("loaded", loaded);
            res.put("isPlaying", playing);
            res.put("currentTimeSec", posSec);
            res.put("durationSec", durationSec);
            res.put("rate", currentRate);
            if (currentUri != null) {
                res.put("uri", currentUri);
            }
        }
        return res;
    }

    @PluginMethod
    public void pickAudioFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
            Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onPickAudioFolderResult");
    }

    @ActivityCallback
    private void onPickAudioFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }
        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }
        try {
            getContext().getContentResolver().takePersistableUriPermission(
                treeUri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            );
        } catch (Exception rwErr) {
            try {
                getContext().getContentResolver().takePersistableUriPermission(
                    treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                );
            } catch (Exception ignored) {
            }
        }
        String label = "";
        try {
            DocumentFile root = DocumentFile.fromTreeUri(getContext(), treeUri);
            if (root != null && root.getName() != null && !root.getName().trim().isEmpty()) {
                label = root.getName().trim();
            }
        } catch (Exception ignored) {
        }
        if (label.isEmpty()) {
            String lastSeg = treeUri.getLastPathSegment();
            label = lastSeg != null ? lastSeg : treeUri.toString();
        }
        JSObject res = new JSObject();
        res.put("cancelled", false);
        res.put("ok", true);
        res.put("treeUri", treeUri.toString());
        res.put("folderLabel", label);
        call.resolve(res);
    }

    private static boolean isSupportedAudioEntry(String displayName, String mimeType) {
        if (displayName == null) return false;
        String trimmed = displayName.trim();
        if (trimmed.isEmpty() || trimmed.startsWith(".")) return false;
        String lower = trimmed.toLowerCase(Locale.US);
        if (
            lower.endsWith(".mp3") ||
            lower.endsWith(".m4a") ||
            lower.endsWith(".m4b") ||
            lower.endsWith(".ogg") ||
            lower.endsWith(".opus") ||
            lower.endsWith(".aac") ||
            lower.endsWith(".flac") ||
            lower.endsWith(".wav") ||
            lower.endsWith(".wma") ||
            lower.endsWith(".webm") ||
            lower.endsWith(".amr") ||
            lower.endsWith(".3gp")
        ) {
            return true;
        }
        if (mimeType != null) {
            String lm = mimeType.toLowerCase(Locale.US);
            if (lm.startsWith("audio/") || "application/ogg".equals(lm)) {
                return true;
            }
        }
        return false;
    }

    private static String guessAudioMimeFromName(String fileName, String rawMime) {
        if (rawMime != null && !rawMime.trim().isEmpty() && !"application/octet-stream".equalsIgnoreCase(rawMime.trim())) {
            return rawMime.trim();
        }
        String lower = fileName != null ? fileName.toLowerCase(Locale.US) : "";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".m4a") || lower.endsWith(".m4b")) return "audio/mp4";
        if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
        if (lower.endsWith(".aac")) return "audio/aac";
        if (lower.endsWith(".flac")) return "audio/flac";
        if (lower.endsWith(".wav")) return "audio/wav";
        return "audio/*";
    }

    private void querySafDirAudioEntries(
        ContentResolver cr,
        Uri treeUri,
        String parentDocId,
        String relativePrefix,
        JSArray outFiles,
        List<String[]> outSubDirs,
        int maxFiles
    ) {
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] projection = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE
        };
        try (Cursor cursor = cr.query(childrenUri, projection, null, null, null)) {
            if (cursor == null) return;
            int idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
            int nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
            int mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
            int sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);
            while (cursor.moveToNext() && outFiles.length() < maxFiles) {
                String docId = idIdx >= 0 ? cursor.getString(idIdx) : null;
                String name = nameIdx >= 0 ? cursor.getString(nameIdx) : null;
                String mime = mimeIdx >= 0 ? cursor.getString(mimeIdx) : null;
                long size = (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) ? cursor.getLong(sizeIdx) : -1L;
                if (docId == null || name == null || name.trim().isEmpty() || name.startsWith(".")) {
                    continue;
                }
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (outSubDirs != null && outSubDirs.size() < 40) {
                        outSubDirs.add(new String[] { docId, name.trim() });
                    }
                    continue;
                }
                if (size == 0L) continue;
                if (!isSupportedAudioEntry(name, mime)) continue;

                Uri fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                JSObject item = new JSObject();
                item.put("uri", fileUri.toString());
                item.put("fileName", name.trim());
                item.put("relativePath", relativePrefix.isEmpty() ? name.trim() : (relativePrefix + "/" + name.trim()));
                item.put("mimeType", guessAudioMimeFromName(name, mime));
                item.put("fileSize", Math.max(0L, size));
                outFiles.put(item);
            }
        }
    }

    @PluginMethod
    public void scanAudioFolder(PluginCall call) {
        final String treeUriStr = call.getString("treeUri", "").trim();
        if (treeUriStr.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "无效的音频文件夹地址");
            call.resolve(err);
            return;
        }
        networkExecutor.execute(() -> {
            try {
                Uri treeUri = Uri.parse(treeUriStr);
                DocumentFile root = DocumentFile.fromTreeUri(getContext(), treeUri);
                if (root == null || !root.exists() || !root.isDirectory()) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "无法读取该文件夹，可能已被移动或权限失效，请重新选择");
                    call.resolve(err);
                    return;
                }
                String folderLabel = root.getName() != null ? root.getName().trim() : "";
                if (folderLabel.isEmpty()) {
                    String lastSeg = treeUri.getLastPathSegment();
                    folderLabel = lastSeg != null ? lastSeg : "音频文件夹";
                }

                final int MAX_AUDIO_FILES = 500;
                JSArray files = new JSArray();
                boolean scannedSubfolders = false;

                try {
                    ContentResolver cr = getContext().getContentResolver();
                    String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                    List<String[]> subDirs = new ArrayList<>();
                    querySafDirAudioEntries(cr, treeUri, rootDocId, "", files, subDirs, MAX_AUDIO_FILES);
                    if (files.length() == 0 && !subDirs.isEmpty()) {
                        scannedSubfolders = true;
                        for (String[] sub : subDirs) {
                            if (files.length() >= MAX_AUDIO_FILES) break;
                            querySafDirAudioEntries(cr, treeUri, sub[0], sub[1], files, null, MAX_AUDIO_FILES);
                        }
                    }
                } catch (Exception queryErr) {
                    // Fallback to DocumentFile traversal if DocumentsContract query fails
                    DocumentFile[] children = root.listFiles();
                    List<DocumentFile> subDirFiles = new ArrayList<>();
                    if (children != null) {
                        for (DocumentFile f : children) {
                            if (files.length() >= MAX_AUDIO_FILES) break;
                            if (f == null || !f.exists()) continue;
                            String name = f.getName();
                            if (name == null || name.startsWith(".")) continue;
                            if (f.isDirectory()) {
                                if (subDirFiles.size() < 40) subDirFiles.add(f);
                                continue;
                            }
                            if (!f.isFile()) continue;
                            long size = f.length();
                            if (size == 0L) continue;
                            String mime = f.getType();
                            if (!isSupportedAudioEntry(name, mime)) continue;
                            JSObject item = new JSObject();
                            item.put("uri", f.getUri().toString());
                            item.put("fileName", name.trim());
                            item.put("relativePath", name.trim());
                            item.put("mimeType", guessAudioMimeFromName(name, mime));
                            item.put("fileSize", Math.max(0L, size));
                            files.put(item);
                        }
                        if (files.length() == 0 && !subDirFiles.isEmpty()) {
                            scannedSubfolders = true;
                            for (DocumentFile sub : subDirFiles) {
                                if (files.length() >= MAX_AUDIO_FILES) break;
                                String subName = sub.getName() != null ? sub.getName().trim() : "";
                                DocumentFile[] subChildren = sub.listFiles();
                                if (subChildren == null) continue;
                                for (DocumentFile sf : subChildren) {
                                    if (files.length() >= MAX_AUDIO_FILES) break;
                                    if (sf == null || !sf.exists() || !sf.isFile()) continue;
                                    String sName = sf.getName();
                                    if (sName == null || sName.startsWith(".")) continue;
                                    long size = sf.length();
                                    if (size == 0L) continue;
                                    String mime = sf.getType();
                                    if (!isSupportedAudioEntry(sName, mime)) continue;
                                    JSObject item = new JSObject();
                                    item.put("uri", sf.getUri().toString());
                                    item.put("fileName", sName.trim());
                                    item.put("relativePath", subName.isEmpty() ? sName.trim() : (subName + "/" + sName.trim()));
                                    item.put("mimeType", guessAudioMimeFromName(sName, mime));
                                    item.put("fileSize", Math.max(0L, size));
                                    files.put(item);
                                }
                            }
                        }
                    }
                }

                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("folderLabel", folderLabel);
                ok.put("scannedSubfolders", scannedSubfolders);
                ok.put("truncated", files.length() >= MAX_AUDIO_FILES);
                ok.put("files", files);
                call.resolve(ok);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "扫描音频文件夹失败");
                call.resolve(err);
            }
        });
    }

    @PluginMethod
    public void probeAudioDuration(PluginCall call) {
        final String uriStr = call.getString("uri", "").trim();
        if (uriStr.isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("durationSec", 0.0);
            call.resolve(res);
            return;
        }
        networkExecutor.execute(() -> {
            try {
                Uri uri = Uri.parse(uriStr);
                double dur = probeDurationSec(uri);
                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("durationSec", dur);
                call.resolve(ok);
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("durationSec", 0.0);
                call.resolve(res);
            }
        });
    }

    private HttpURLConnection openHttpWithRedirects(String rawUrl, int connectMs, int readMs, String accept) throws IOException {
        return openHttpWithRedirects(rawUrl, connectMs, readMs, accept, false);
    }

    private HttpURLConnection openHttpWithRedirects(String rawUrl, int connectMs, int readMs, String accept, boolean identityEncoding) throws IOException {
        String current = rawUrl;
        for (int hops = 0; hops < 16; hops++) {
            URL u = new URL(current);
            String proto = u.getProtocol();
            if (!"http".equalsIgnoreCase(proto) && !"https".equalsIgnoreCase(proto)) {
                throw new IOException("仅支持 HTTP/HTTPS 链接");
            }
            HttpURLConnection conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(connectMs);
            conn.setReadTimeout(readMs);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", "FeiRead-Podcast/1.0 (Android)");
            if (accept != null && !accept.isEmpty()) {
                conn.setRequestProperty("Accept", accept);
            }
            if (identityEncoding) {
                conn.setRequestProperty("Accept-Encoding", "identity");
            }
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.trim().isEmpty()) {
                    throw new IOException("重定向缺少目标地址");
                }
                current = new URL(u, loc.trim()).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("重定向次数过多");
    }

    private static String extractDirectPodcastFallbackUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return null;
        String lower = rawUrl.toLowerCase(Locale.US);
        int hostMarker = lower.indexOf("simplecastaudio.com/");
        if (hostMarker <= 0) return null;
        int slashBeforeHost = rawUrl.lastIndexOf('/', hostMarker);
        if (slashBeforeHost < 0 || slashBeforeHost + 1 >= hostMarker) return null;
        // Skip if already direct (i.e. preceded by "://")
        if (slashBeforeHost >= 2 && rawUrl.charAt(slashBeforeHost - 1) == '/' && rawUrl.charAt(slashBeforeHost - 2) == ':') {
            return null;
        }
        String candidate = "https://" + rawUrl.substring(slashBeforeHost + 1);
        return candidate.equals(rawUrl) ? null : candidate;
    }

    private HttpURLConnection openAudioDownloadConnection(String audioUrl) throws IOException {
        IOException primaryError = null;
        HttpURLConnection conn = null;
        try {
            conn = openHttpWithRedirects(audioUrl, 20000, 60000, "audio/*, application/octet-stream, */*", true);
            int status = conn.getResponseCode();
            if (status >= 200 && status < 300) {
                String ct = conn.getContentType();
                if (ct != null && ct.toLowerCase(Locale.US).startsWith("text/html")) {
                    conn.disconnect();
                    conn = null;
                    primaryError = new IOException("服务器返回了网页而非音频文件");
                } else {
                    return conn;
                }
            } else {
                conn.disconnect();
                conn = null;
                primaryError = new IOException("音频下载失败（HTTP " + status + "）");
            }
        } catch (IOException e) {
            if (conn != null) {
                conn.disconnect();
                conn = null;
            }
            primaryError = e;
        }

        String fallbackUrl = extractDirectPodcastFallbackUrl(audioUrl);
        if (fallbackUrl != null) {
            HttpURLConnection fbConn = null;
            try {
                fbConn = openHttpWithRedirects(fallbackUrl, 20000, 60000, "audio/*, application/octet-stream, */*", true);
                int fbStatus = fbConn.getResponseCode();
                if (fbStatus >= 200 && fbStatus < 300) {
                    String ct = fbConn.getContentType();
                    if (ct != null && ct.toLowerCase(Locale.US).startsWith("text/html")) {
                        fbConn.disconnect();
                    } else {
                        return fbConn;
                    }
                } else {
                    fbConn.disconnect();
                }
            } catch (IOException ignored) {
                if (fbConn != null) {
                    fbConn.disconnect();
                }
            }
        }

        throw primaryError != null ? primaryError : new IOException("音频下载失败");
    }

    private static String normalizeAudioMimeType(String rawMime, String safeName) {
        String lowerName = safeName != null ? safeName.toLowerCase(Locale.US) : "";
        if (lowerName.endsWith(".mp3")) return "audio/mpeg";
        if (lowerName.endsWith(".m4a")) return "audio/mp4";
        if (lowerName.endsWith(".ogg")) return "audio/ogg";
        if (lowerName.endsWith(".aac")) return "audio/aac";
        if (lowerName.endsWith(".wav")) return "audio/wav";
        if (rawMime != null && !rawMime.trim().isEmpty()) {
            return rawMime.trim();
        }
        return "audio/mpeg";
    }

    private double parseItunesDurationSec(String raw) {
        if (raw == null) return 0.0;
        String s = raw.trim();
        if (s.isEmpty()) return 0.0;
        try {
            if (!s.contains(":")) {
                return Math.max(0.0, Double.parseDouble(s));
            }
            String[] parts = s.split(":");
            double total = 0.0;
            for (String p : parts) {
                total = total * 60.0 + Double.parseDouble(p.trim());
            }
            return Math.max(0.0, total);
        } catch (Exception ignored) {
            return 0.0;
        }
    }

    private String sanitizeAudioFileName(String rawName, String mimeType) {
        String name = rawName != null ? rawName.trim() : "";
        name = name.replaceAll("[\\\\\\\\/:*?\\"<>|\\\\r\\\\n\\\\t]+", " ");
        name = name.replaceAll("\\\\s+", " ").trim();
        if (name.length() > 110) {
            name = name.substring(0, 110).trim();
        }
        if (name.isEmpty()) {
            name = "podcast_episode.mp3";
        }
        String lower = name.toLowerCase();
        if (!lower.endsWith(".mp3") && !lower.endsWith(".m4a") && !lower.endsWith(".ogg") && !lower.endsWith(".aac") && !lower.endsWith(".wav")) {
            String ext = ".mp3";
            if (mimeType != null) {
                String lm = mimeType.toLowerCase();
                if (lm.contains("mp4") || lm.contains("m4a")) ext = ".m4a";
                else if (lm.contains("ogg")) ext = ".ogg";
                else if (lm.contains("aac")) ext = ".aac";
            }
            name = name + ext;
        }
        return name;
    }

    private static long parseRssPubDateEpochMs(String raw) {
        if (raw == null || raw.trim().isEmpty()) return 0L;
        String cleaned = raw.trim();
        String[] patterns = new String[] {
            "EEE, dd MMM yyyy HH:mm:ss Z",
            "EEE, d MMM yyyy HH:mm:ss Z",
            "EEE, dd MMM yyyy HH:mm:ss zzz",
            "EEE, d MMM yyyy HH:mm:ss zzz",
            "dd MMM yyyy HH:mm:ss Z",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd'T'HH:mm:ss'Z'"
        };
        for (String pattern : patterns) {
            try {
                SimpleDateFormat sdf = new SimpleDateFormat(pattern, Locale.US);
                sdf.setLenient(true);
                Date parsed = sdf.parse(cleaned);
                if (parsed != null) {
                    return parsed.getTime();
                }
            } catch (Exception ignored) {
            }
        }
        return 0L;
    }

    private static String normalizeFolderSubPath(String raw) {
        if (raw == null) return "";
        String cleaned = raw.replace('\\\\', '/').trim();
        String[] parts = cleaned.split("/");
        StringBuilder sb = new StringBuilder();
        for (String p : parts) {
            String seg = p.trim();
            if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg)) continue;
            if (sb.length() > 0) sb.append('/');
            sb.append(seg);
        }
        return sb.toString();
    }

    private File resolveFallbackAudioDir() {
        File extBase = getContext().getExternalFilesDir(null);
        File base = extBase != null ? extBase : getContext().getFilesDir();
        File audioDir = new File(new File(base, "FeiRead"), "audio");
        if (!audioDir.exists()) {
            audioDir.mkdirs();
        }
        return audioDir;
    }

    private DocumentFile resolveDefaultSafAudioDir() {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(
                LocalStoragePlugin.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            String mode = prefs.getString(LocalStoragePlugin.KEY_MODE, "");
            String treeUriStr = prefs.getString(LocalStoragePlugin.KEY_TREE_URI, "");
            if (!"saf".equals(mode) || treeUriStr == null || treeUriStr.trim().isEmpty()) {
                return null;
            }
            DocumentFile root = DocumentFile.fromTreeUri(getContext(), Uri.parse(treeUriStr));
            if (root == null || !root.exists() || !root.isDirectory() || !root.canWrite()) {
                return null;
            }
            DocumentFile audioDir = root.findFile("audio");
            if (audioDir != null && audioDir.isDirectory() && audioDir.canWrite()) {
                return audioDir;
            }
            if (audioDir == null) {
                DocumentFile created = root.createDirectory("audio");
                if (created != null && created.isDirectory() && created.canWrite()) {
                    return created;
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private File resolveDefaultFileAudioDir() {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(
                LocalStoragePlugin.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            String mode = prefs.getString(LocalStoragePlugin.KEY_MODE, "");
            String folderPath = prefs.getString(LocalStoragePlugin.KEY_FOLDER_PATH, "");
            if ("path".equals(mode) && folderPath != null && !folderPath.trim().isEmpty()) {
                String clean = normalizeFolderSubPath(folderPath);
                if (clean.isEmpty()) clean = "Documents/FeiRead";
                File root = new File(Environment.getExternalStorageDirectory(), clean);
                if (root.exists() && root.isDirectory() && root.canWrite()) {
                    File audioDir = new File(root, "audio");
                    if ((audioDir.exists() || audioDir.mkdirs()) && audioDir.isDirectory() && audioDir.canWrite()) {
                        return audioDir;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return resolveFallbackAudioDir();
    }

    @PluginMethod
    public void listDefaultAudioFiles(PluginCall call) {
        networkExecutor.execute(() -> {
            JSArray out = new JSArray();
            java.util.HashSet<String> seenNames = new java.util.HashSet<>();
            try {
                DocumentFile safAudioDir = resolveDefaultSafAudioDir();
                if (safAudioDir != null) {
                    DocumentFile[] children = safAudioDir.listFiles();
                    if (children != null) {
                        for (DocumentFile f : children) {
                            if (f == null || !f.isFile()) continue;
                            String name = f.getName();
                            if (name == null || name.isEmpty() || name.endsWith(".part")) continue;
                            long size = f.length();
                            if (size <= 16384L) continue;
                            String lower = name.toLowerCase(Locale.ROOT);
                            if (seenNames.contains(lower)) continue;
                            seenNames.add(lower);
                            JSObject item = new JSObject();
                            item.put("uri", f.getUri().toString());
                            item.put("fileName", name);
                            item.put("fileSize", size);
                            out.put(item);
                        }
                    }
                }
            } catch (Exception ignored) {
            }
            try {
                File fileAudioDir = resolveDefaultFileAudioDir();
                if (fileAudioDir != null && fileAudioDir.exists() && fileAudioDir.isDirectory()) {
                    File[] children = fileAudioDir.listFiles();
                    if (children != null) {
                        for (File f : children) {
                            if (f == null || !f.isFile()) continue;
                            String name = f.getName();
                            if (name == null || name.isEmpty() || name.endsWith(".part")) continue;
                            long size = f.length();
                            if (size <= 16384L) continue;
                            String lower = name.toLowerCase(Locale.ROOT);
                            if (seenNames.contains(lower)) continue;
                            seenNames.add(lower);
                            JSObject item = new JSObject();
                            item.put("uri", Uri.fromFile(f).toString());
                            item.put("fileName", name);
                            item.put("fileSize", size);
                            out.put(item);
                        }
                    }
                }
            } catch (Exception ignored) {
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("files", out);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void fetchPodcastRss(PluginCall call) {
        final String feedUrl = call.getString("url", "").trim();
        final int limit = Math.min(400, Math.max(1, call.getInt("limit", 250)));
        final Double stopBeforeObj = call.getDouble("stopBeforeEpochMs", 0.0);
        final long stopBeforeEpochMs = stopBeforeObj != null && stopBeforeObj > 0.0
            ? stopBeforeObj.longValue()
            : 0L;
        if (!feedUrl.startsWith("http://") && !feedUrl.startsWith("https://")) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("error", "无效的 RSS 地址");
            call.resolve(res);
            return;
        }
        networkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = openHttpWithRedirects(
                    feedUrl,
                    15000,
                    45000,
                    "application/rss+xml, application/xml, text/xml, */*"
                );
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "RSS 请求失败（HTTP " + status + "）");
                    call.resolve(err);
                    return;
                }

                String feedTitle = "";
                JSArray episodes = new JSArray();
                try (InputStream rawIn = new BufferedInputStream(conn.getInputStream(), 32768)) {
                    XmlPullParserFactory factory = XmlPullParserFactory.newInstance();
                    factory.setNamespaceAware(true);
                    XmlPullParser parser = factory.newPullParser();
                    parser.setInput(rawIn, null);

                    boolean inItem = false;
                    boolean hitStopBoundary = false;
                    String curTitle = "";
                    String curGuid = "";
                    String curPubDate = "";
                    String curLink = "";
                    String curAudioUrl = "";
                    String curMime = "audio/mpeg";
                    String curEpisodeNumber = "";
                    String curDescription = "";
                    String curTranscriptUrl = "";
                    String curTranscriptType = "";
                    int curTranscriptPriority = -1;
                    long curLength = 0L;
                    double curDurationSec = 0.0;

                    int eventType = parser.getEventType();
                    while (eventType != XmlPullParser.END_DOCUMENT && episodes.length() < limit && !hitStopBoundary) {
                        if (eventType == XmlPullParser.START_TAG) {
                            String tag = parser.getName();
                            if ("item".equalsIgnoreCase(tag)) {
                                inItem = true;
                                curTitle = "";
                                curGuid = "";
                                curPubDate = "";
                                curLink = "";
                                curAudioUrl = "";
                                curMime = "audio/mpeg";
                                curEpisodeNumber = "";
                                curDescription = "";
                                curTranscriptUrl = "";
                                curTranscriptType = "";
                                curTranscriptPriority = -1;
                                curLength = 0L;
                                curDurationSec = 0.0;
                            } else if (!inItem && "title".equalsIgnoreCase(tag) && feedTitle.isEmpty()) {
                                feedTitle = parser.nextText().trim();
                            } else if (inItem) {
                                if ("title".equalsIgnoreCase(tag) && curTitle.isEmpty()) {
                                    curTitle = parser.nextText().trim();
                                } else if ("guid".equalsIgnoreCase(tag) && curGuid.isEmpty()) {
                                    curGuid = parser.nextText().trim();
                                } else if ("pubDate".equalsIgnoreCase(tag) && curPubDate.isEmpty()) {
                                    curPubDate = parser.nextText().trim();
                                } else if ("link".equalsIgnoreCase(tag) && curLink.isEmpty()) {
                                    curLink = parser.nextText().trim();
                                } else if ("episode".equalsIgnoreCase(tag) && curEpisodeNumber.isEmpty()) {
                                    curEpisodeNumber = parser.nextText().trim();
                                } else if (("description".equalsIgnoreCase(tag) || "encoded".equalsIgnoreCase(tag)) && curDescription.length() < 1200) {
                                    String descChunk = parser.nextText();
                                    if (descChunk != null && !descChunk.trim().isEmpty()) {
                                        String trimmedDesc = descChunk.trim();
                                        if (trimmedDesc.length() > 4000) {
                                            trimmedDesc = trimmedDesc.substring(0, 4000);
                                        }
                                        if (curDescription.isEmpty() || trimmedDesc.length() > curDescription.length()) {
                                            curDescription = trimmedDesc;
                                        }
                                    }
                                } else if ("duration".equalsIgnoreCase(tag) && curDurationSec <= 0.0) {
                                    curDurationSec = parseItunesDurationSec(parser.nextText());
                                } else if ("transcript".equalsIgnoreCase(tag)) {
                                    String tUrl = parser.getAttributeValue(null, "url");
                                    String tType = parser.getAttributeValue(null, "type");
                                    if (tUrl != null && !tUrl.trim().isEmpty()) {
                                        String lt = tType != null ? tType.toLowerCase(Locale.ROOT) : "";
                                        int prio = 1;
                                        if (lt.contains("vtt")) prio = 5;
                                        else if (lt.contains("srt") || lt.contains("subrip")) prio = 4;
                                        else if (lt.contains("json")) prio = 3;
                                        else if (lt.contains("plain")) prio = 2;
                                        else if (lt.contains("html")) prio = 2;
                                        if (prio > curTranscriptPriority) {
                                            curTranscriptPriority = prio;
                                            curTranscriptUrl = tUrl.trim();
                                            curTranscriptType = tType != null ? tType.trim() : "";
                                        }
                                    }
                                } else if ("enclosure".equalsIgnoreCase(tag) && curAudioUrl.isEmpty()) {
                                    String encUrl = parser.getAttributeValue(null, "url");
                                    String encType = parser.getAttributeValue(null, "type");
                                    String encLen = parser.getAttributeValue(null, "length");
                                    if (encUrl != null && !encUrl.trim().isEmpty()) {
                                        curAudioUrl = encUrl.trim();
                                    }
                                    if (encType != null && !encType.trim().isEmpty()) {
                                        curMime = encType.trim();
                                    }
                                    if (encLen != null && !encLen.trim().isEmpty()) {
                                        try {
                                            curLength = Long.parseLong(encLen.trim());
                                        } catch (Exception ignored) {
                                        }
                                    }
                                }
                            }
                        } else if (eventType == XmlPullParser.END_TAG) {
                            String tag = parser.getName();
                            if ("item".equalsIgnoreCase(tag) && inItem) {
                                inItem = false;
                                if (!curAudioUrl.isEmpty()) {
                                    long pubMs = parseRssPubDateEpochMs(curPubDate);
                                    JSObject ep = new JSObject();
                                    ep.put("guid", !curGuid.isEmpty() ? curGuid : curAudioUrl);
                                    ep.put("title", !curTitle.isEmpty() ? curTitle : "Untitled Episode");
                                    ep.put("pubDate", curPubDate);
                                    ep.put("link", curLink);
                                    ep.put("audioUrl", curAudioUrl);
                                    ep.put("mimeType", curMime);
                                    ep.put("fileSize", curLength);
                                    ep.put("durationSec", curDurationSec);
                                    if (!curEpisodeNumber.isEmpty()) {
                                        ep.put("episodeNumber", curEpisodeNumber);
                                    }
                                    if (!curTranscriptUrl.isEmpty()) {
                                        ep.put("transcriptUrl", curTranscriptUrl);
                                        ep.put("transcriptType", curTranscriptType);
                                    }
                                    if (!curDescription.isEmpty()) {
                                        ep.put("description", curDescription);
                                    }
                                    episodes.put(ep);
                                    if (stopBeforeEpochMs > 0L && pubMs > 0L && pubMs < stopBeforeEpochMs) {
                                        hitStopBoundary = true;
                                    }
                                }
                            }
                        }
                        eventType = parser.next();
                    }
                }

                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("feedTitle", !feedTitle.isEmpty() ? feedTitle : "Podcast");
                ok.put("episodes", episodes);
                call.resolve(ok);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "拉取播客更新失败");
                call.resolve(err);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void fetchUrlText(PluginCall call) {
        final String rawUrl = call.getString("url", "").trim();
        if (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "无效的网页地址");
            call.resolve(err);
            return;
        }
        networkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = openHttpWithRedirects(
                    rawUrl,
                    15000,
                    30000,
                    "text/html, application/xhtml+xml, application/xml, text/vtt, text/plain, application/json, */*"
                );
                int status = conn.getResponseCode();
                String finalUrl = conn.getURL() != null ? conn.getURL().toString() : rawUrl;
                String contentType = conn.getContentType() != null ? conn.getContentType() : "";
                if (status < 200 || status >= 300) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("status", status);
                    err.put("finalUrl", finalUrl);
                    err.put("error", "请求失败（HTTP " + status + "）");
                    call.resolve(err);
                    return;
                }
                final int maxBytes = 5 * 1024 * 1024;
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                try (InputStream in = new BufferedInputStream(conn.getInputStream(), 32768)) {
                    byte[] buf = new byte[16384];
                    int n;
                    int total = 0;
                    while ((n = in.read(buf)) > 0) {
                        int take = Math.min(n, maxBytes - total);
                        if (take > 0) {
                            baos.write(buf, 0, take);
                            total += take;
                        }
                        if (total >= maxBytes) break;
                    }
                }
                String text = new String(baos.toByteArray(), StandardCharsets.UTF_8);
                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("status", status);
                ok.put("finalUrl", finalUrl);
                ok.put("contentType", contentType);
                ok.put("text", text);
                call.resolve(ok);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "拉取页面失败");
                call.resolve(err);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void getNetworkType(PluginCall call) {
        JSObject res = new JSObject();
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            boolean online = true;
            boolean isWifi = true;
            if (cm != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Network active = cm.getActiveNetwork();
                    NetworkCapabilities caps = active != null ? cm.getNetworkCapabilities(active) : null;
                    if (caps == null) {
                        online = false;
                        isWifi = false;
                    } else {
                        online = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                        isWifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                            || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                            || caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
                    }
                }
            }
            res.put("ok", true);
            res.put("online", online);
            res.put("isWifi", isWifi);
        } catch (Exception e) {
            res.put("ok", true);
            res.put("online", true);
            res.put("isWifi", true);
        }
        call.resolve(res);
    }

    @PluginMethod
    public void downloadAudioToDefaultDir(PluginCall call) {
        final String audioUrl = call.getString("url", "").trim();
        final String rawFileName = call.getString("fileName", "episode.mp3");
        final String mimeType = call.getString("mimeType", "audio/mpeg");

        if (!audioUrl.startsWith("http://") && !audioUrl.startsWith("https://")) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "无效的音频下载地址");
            call.resolve(err);
            return;
        }

        networkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            DocumentFile createdSafTarget = null;
            File createdFileTarget = null;
            boolean writeSucceeded = false;
            try {
                String safeName = sanitizeAudioFileName(rawFileName, mimeType);
                DocumentFile safAudioDir = resolveDefaultSafAudioDir();

                if (safAudioDir != null) {
                    DocumentFile existing = safAudioDir.findFile(safeName);
                    if (existing != null && existing.isFile() && existing.length() > 16384L) {
                        Uri existingUri = existing.getUri();
                        JSObject ok = new JSObject();
                        ok.put("ok", true);
                        ok.put("alreadyExisted", true);
                        ok.put("uri", existingUri.toString());
                        ok.put("fileName", existing.getName() != null ? existing.getName() : safeName);
                        ok.put("fileSize", existing.length());
                        ok.put("durationSec", probeDurationSec(existingUri));
                        ok.put("mimeType", mimeType);
                        call.resolve(ok);
                        return;
                    }
                    if (existing != null && existing.isFile()) {
                        try {
                            existing.delete();
                        } catch (Exception ignored) {
                        }
                    }

                    conn = openAudioDownloadConnection(audioUrl);

                    String effectiveMime = normalizeAudioMimeType(mimeType, safeName);
                    createdSafTarget = safAudioDir.createFile(effectiveMime, safeName);
                    if (createdSafTarget == null) {
                        createdSafTarget = safAudioDir.createFile("application/octet-stream", safeName);
                    }
                    if (createdSafTarget == null) {
                        throw new IOException("无法在本地音频目录创建文件");
                    }

                    Uri targetUri = createdSafTarget.getUri();
                    long totalBytes = 0L;
                    try (
                        InputStream in = new BufferedInputStream(conn.getInputStream(), 65536);
                        OutputStream out = getContext().getContentResolver().openOutputStream(targetUri, "w")
                    ) {
                        if (out == null) {
                            throw new IOException("无法打开目标音频输出流");
                        }
                        byte[] buf = new byte[65536];
                        int read;
                        while ((read = in.read(buf)) != -1) {
                            out.write(buf, 0, read);
                            totalBytes += read;
                        }
                        out.flush();
                    }

                    if (totalBytes <= 4096L) {
                        throw new IOException("下载的音频文件异常偏小");
                    }

                    writeSucceeded = true;
                    double durSec = probeDurationSec(targetUri);
                    long finalSize = queryFileSize(targetUri);
                    if (finalSize <= 0L) finalSize = totalBytes;

                    JSObject ok = new JSObject();
                    ok.put("ok", true);
                    ok.put("alreadyExisted", false);
                    ok.put("uri", targetUri.toString());
                    ok.put("fileName", createdSafTarget.getName() != null ? createdSafTarget.getName() : safeName);
                    ok.put("fileSize", finalSize);
                    ok.put("durationSec", durSec);
                    ok.put("mimeType", effectiveMime);
                    call.resolve(ok);
                    return;
                }

                // File-path or app-private default directory fallback
                File fileAudioDir = resolveDefaultFileAudioDir();
                File targetFile = new File(fileAudioDir, safeName);
                if (targetFile.exists() && targetFile.isFile() && targetFile.length() > 16384L) {
                    Uri existingUri = Uri.fromFile(targetFile);
                    JSObject ok = new JSObject();
                    ok.put("ok", true);
                    ok.put("alreadyExisted", true);
                    ok.put("uri", existingUri.toString());
                    ok.put("fileName", targetFile.getName());
                    ok.put("fileSize", targetFile.length());
                    ok.put("durationSec", probeDurationSec(existingUri));
                    ok.put("mimeType", mimeType);
                    call.resolve(ok);
                    return;
                }

                conn = openAudioDownloadConnection(audioUrl);

                File tmpFile = new File(fileAudioDir, safeName + ".part");
                createdFileTarget = tmpFile;
                long totalBytes = 0L;
                try (
                    InputStream in = new BufferedInputStream(conn.getInputStream(), 65536);
                    OutputStream out = new FileOutputStream(tmpFile, false)
                ) {
                    byte[] buf = new byte[65536];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        out.write(buf, 0, read);
                        totalBytes += read;
                    }
                    out.flush();
                }

                if (totalBytes <= 4096L) {
                    throw new IOException("下载的音频文件异常偏小");
                }

                if (targetFile.exists()) {
                    targetFile.delete();
                }
                if (!tmpFile.renameTo(targetFile)) {
                    throw new IOException("无法保存音频文件到本地目录");
                }
                createdFileTarget = targetFile;
                writeSucceeded = true;

                Uri targetUri = Uri.fromFile(targetFile);
                double durSec = probeDurationSec(targetUri);

                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("alreadyExisted", false);
                ok.put("uri", targetUri.toString());
                ok.put("fileName", targetFile.getName());
                ok.put("fileSize", targetFile.length() > 0L ? targetFile.length() : totalBytes);
                ok.put("durationSec", durSec);
                ok.put("mimeType", mimeType);
                call.resolve(ok);
            } catch (Exception e) {
                if (!writeSucceeded) {
                    if (createdSafTarget != null) {
                        try {
                            createdSafTarget.delete();
                        } catch (Exception ignored) {
                        }
                    }
                    if (createdFileTarget != null && createdFileTarget.exists()) {
                        try {
                            createdFileTarget.delete();
                        } catch (Exception ignored) {
                        }
                    }
                }
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "音频下载失败");
                call.resolve(err);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void deleteAudioFile(PluginCall call) {
        final String uriStr = call.getString("uri", "").trim();
        if (uriStr.isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("deleted", false);
            call.resolve(res);
            return;
        }

        // Release player first if currently playing this exact audio URI
        synchronized (playerLock) {
            if (currentUri != null && currentUri.equals(uriStr)) {
                releasePlayerInternal();
            }
        }

        networkExecutor.execute(() -> {
            boolean deleted = false;
            try {
                Uri uri = Uri.parse(uriStr);
                if ("file".equalsIgnoreCase(uri.getScheme())) {
                    String path = uri.getPath();
                    if (path != null && !path.isEmpty()) {
                        File f = new File(path);
                        File parent = f.getParentFile();
                        if (f.exists() && f.isFile() && parent != null && "audio".equalsIgnoreCase(parent.getName())) {
                            deleted = f.delete();
                        }
                    }
                } else {
                    DocumentFile docFile = DocumentFile.fromSingleUri(getContext(), uri);
                    if (docFile != null && docFile.exists()) {
                        deleted = docFile.delete();
                    }
                    if (!deleted) {
                        try {
                            deleted = DocumentsContract.deleteDocument(getContext().getContentResolver(), uri);
                        } catch (Exception ignored) {
                        }
                    }
                }
            } catch (Exception ignored) {
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("deleted", deleted);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void downloadAudioToFolder(PluginCall call) {
        final String audioUrl = call.getString("url", "").trim();
        final String treeUriStr = call.getString("treeUri", "").trim();
        final String rawFileName = call.getString("fileName", "episode.mp3");
        final String mimeType = call.getString("mimeType", "audio/mpeg");

        if (!audioUrl.startsWith("http://") && !audioUrl.startsWith("https://")) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "无效的音频下载地址");
            call.resolve(err);
            return;
        }
        if (treeUriStr.isEmpty()) {
            downloadAudioToDefaultDir(call);
            return;
        }

        networkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            DocumentFile createdTarget = null;
            boolean writeSucceeded = false;
            try {
                DocumentFile root = DocumentFile.fromTreeUri(getContext(), Uri.parse(treeUriStr));
                if (root == null || !root.exists() || !root.canWrite()) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "音频目录无写入权限，请重新选择目录");
                    call.resolve(err);
                    return;
                }

                String safeName = sanitizeAudioFileName(rawFileName, mimeType);
                DocumentFile existing = root.findFile(safeName);
                if (existing != null && existing.isFile() && existing.length() > 16384L) {
                    Uri existingUri = existing.getUri();
                    JSObject ok = new JSObject();
                    ok.put("ok", true);
                    ok.put("alreadyExisted", true);
                    ok.put("uri", existingUri.toString());
                    ok.put("fileName", existing.getName() != null ? existing.getName() : safeName);
                    ok.put("fileSize", existing.length());
                    ok.put("durationSec", probeDurationSec(existingUri));
                    ok.put("mimeType", mimeType);
                    call.resolve(ok);
                    return;
                }
                if (existing != null && existing.isFile()) {
                    try {
                        existing.delete();
                    } catch (Exception ignored) {
                    }
                }

                conn = openAudioDownloadConnection(audioUrl);

                String effectiveMime = normalizeAudioMimeType(mimeType, safeName);
                createdTarget = root.createFile(effectiveMime, safeName);
                if (createdTarget == null) {
                    createdTarget = root.createFile("application/octet-stream", safeName);
                }
                if (createdTarget == null) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "无法在音频目录创建文件");
                    call.resolve(err);
                    return;
                }

                Uri targetUri = createdTarget.getUri();
                long totalBytes = 0L;
                try (
                    InputStream in = new BufferedInputStream(conn.getInputStream(), 65536);
                    OutputStream out = getContext().getContentResolver().openOutputStream(targetUri, "w")
                ) {
                    if (out == null) {
                        throw new IOException("无法打开目标音频输出流");
                    }
                    byte[] buf = new byte[65536];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        out.write(buf, 0, read);
                        totalBytes += read;
                    }
                    out.flush();
                }

                if (totalBytes <= 4096L) {
                    throw new IOException("下载的音频文件异常偏小");
                }

                writeSucceeded = true;
                double durSec = probeDurationSec(targetUri);
                long finalSize = queryFileSize(targetUri);
                if (finalSize <= 0L) finalSize = totalBytes;

                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("alreadyExisted", false);
                ok.put("uri", targetUri.toString());
                ok.put("fileName", createdTarget.getName() != null ? createdTarget.getName() : safeName);
                ok.put("fileSize", finalSize);
                ok.put("durationSec", durSec);
                ok.put("mimeType", effectiveMime);
                call.resolve(ok);
            } catch (Exception e) {
                if (!writeSucceeded && createdTarget != null) {
                    try {
                        createdTarget.delete();
                    } catch (Exception ignored) {
                    }
                }
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "音频下载失败");
                call.resolve(err);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }
}
`;

  fs.writeFileSync(path.join(javaPkgDir, 'WebDavPlugin.java'), webDavPluginJava, 'utf8');
  fs.writeFileSync(path.join(javaPkgDir, 'LanServerPlugin.java'), lanServerPluginJava, 'utf8');
  fs.writeFileSync(path.join(javaPkgDir, 'LanWebDavKeepAliveService.java'), lanWebDavKeepAliveServiceJava, 'utf8');
  fs.writeFileSync(path.join(javaPkgDir, 'LanWebDavPlugin.java'), lanWebDavPluginJava, 'utf8');
  fs.writeFileSync(path.join(javaPkgDir, 'WifiSyncPlugin.java'), wifiSyncPluginJava, 'utf8');
  fs.writeFileSync(path.join(javaPkgDir, 'ReaderNativePlugin.java'), readerNativePluginJava, 'utf8');
  fs.writeFileSync(path.join(javaPkgDir, 'LocalStoragePlugin.java'), localStoragePluginJava, 'utf8');
  fs.writeFileSync(path.join(javaPkgDir, 'SecureSecretPlugin.java'), secureSecretPluginJava, 'utf8');
  fs.writeFileSync(path.join(javaPkgDir, 'AudioPlayerPlugin.java'), audioPlayerPluginJava, 'utf8');
  fs.writeFileSync(path.join(javaPkgDir, 'MainActivity.java'), mainActivityJava, 'utf8');
  console.log(`Installed native WebDavPlugin, LanServerPlugin, LanWebDavPlugin, WifiSyncPlugin, ReaderNativePlugin, LocalStoragePlugin, SecureSecretPlugin, AudioPlayerPlugin & MainActivity into ${javaPkgDir}`);
}
