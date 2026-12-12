package com.mezfit.app;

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
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;

@CapacitorPlugin(name = "MezfitAuth")
public class MezfitAuthPlugin extends Plugin {
    private static final String ORIGIN = "https://mezfit.online";
    private static final String DISCUSSION_MEDIA_PATH = "/api/discussion-media/browser";
    private static final String SESSION_HEADER = "X-Mezfit-Android-Session";
    private static final String STORE = "mezfit-android-auth";
    private static final String SESSION = "session";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int TIMEOUT_MS = 10000;
    private static final int MAX_RESPONSE_BYTES = 65536;

    @PluginMethod
    public void request(PluginCall call) {
        try {
            String operation = call.getString("operation", "");
            switch (operation) {
                case "session":
                    call.resolve(exchange("/auth/session", null, false));
                    break;
                case "login":
                    call.resolve(exchange("/auth/password/login", call.getObject("body", new JSObject()), true));
                    break;
                case "dexieTokens":
                    call.resolve(exchange("/api/dexie-cloud/tokens", call.getObject("body", new JSObject()), false));
                    break;
                case "discussionMedia":
                    call.resolve(exchange(DISCUSSION_MEDIA_PATH, call.getObject("body", new JSObject()), false));
                    break;
                case "logout":
                    clearSession();
                    call.resolve(response(200, "{\"authenticated\":false}"));
                    break;
                default:
                    call.reject("Unsupported authentication operation");
            }
        } catch (IOException | GeneralSecurityException | RuntimeException error) {
            call.reject("Android authentication request failed");
        }
    }

    private JSObject exchange(String path, JSObject body, boolean login) throws IOException, GeneralSecurityException {
        String session = login ? null : readSession();
        if (!login && session == null) return response(401, "{\"authenticated\":false}");

        HttpsURLConnection connection = (HttpsURLConnection) new URL(ORIGIN + path).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(DISCUSSION_MEDIA_PATH.equals(path) ? 20000 : TIMEOUT_MS);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("X-Mezfit-Client", "android");
            if (session != null) connection.setRequestProperty(SESSION_HEADER, session);
            if (body != null) writeBody(connection, body.toString());

            int status = connection.getResponseCode();
            if (status >= 300 && status < 400) throw new IOException("Authentication redirect");
            String data = readBody(status >= 400 ? connection.getErrorStream() : connection.getInputStream());
            if (status == 200) {
                String updatedSession = connection.getHeaderField(SESSION_HEADER);
                if (updatedSession != null) saveSession(updatedSession);
                else if (login) throw new IOException("Missing Android session");
            } else if (status == 401 && !login && !DISCUSSION_MEDIA_PATH.equals(path)) {
                clearSession();
            }
            return response(status, data);
        } finally {
            connection.disconnect();
        }
    }

    private static void writeBody(HttpsURLConnection connection, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        connection.setRequestMethod("POST");
        connection.setRequestProperty("Content-Type", "application/json");
        connection.setFixedLengthStreamingMode(bytes.length);
        connection.setDoOutput(true);
        try (OutputStream output = connection.getOutputStream()) {
            output.write(bytes);
        }
    }

    private static String readBody(InputStream stream) throws IOException {
        if (stream == null) return "";
        try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int length;
            while ((length = input.read(buffer)) != -1) {
                if (output.size() + length > MAX_RESPONSE_BYTES) throw new IOException("Response too large");
                output.write(buffer, 0, length);
            }
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static JSObject response(int status, String body) {
        JSObject result = new JSObject();
        result.put("status", status);
        result.put("body", body);
        return result;
    }

    private SharedPreferences sessionStore() {
        return getContext().getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    private SecretKey sessionKey() throws GeneralSecurityException, IOException {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        SecretKey existing = (SecretKey) keys.getKey(STORE, null);
        if (existing != null) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(STORE, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return generator.generateKey();
    }

    private String readSession() throws IOException {
        String stored = sessionStore().getString(SESSION, null);
        if (stored == null) return null;
        try {
            String[] parts = stored.split(":", 2);
            if (parts.length != 2) throw new IllegalArgumentException("Invalid encrypted session");
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, sessionKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
            return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | IllegalArgumentException error) {
            clearSession();
            return null;
        }
    }

    private void saveSession(String session) throws GeneralSecurityException, IOException {
        if (!session.matches("[A-Za-z0-9_-]{1,4956}\\.[A-Za-z0-9_-]{43}")) throw new IOException("Invalid Android session");
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, sessionKey());
        String value = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" +
            Base64.encodeToString(cipher.doFinal(session.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (!sessionStore().edit().putString(SESSION, value).commit()) throw new IOException("Could not save Android session");
    }

    private void clearSession() throws IOException {
        if (!sessionStore().edit().remove(SESSION).commit()) throw new IOException("Could not clear Android session");
    }
}
