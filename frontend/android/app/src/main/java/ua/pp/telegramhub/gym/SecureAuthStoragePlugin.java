package ua.pp.telegramhub.gym;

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
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "SecureAuthStorage")
public class SecureAuthStoragePlugin extends Plugin {
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "personal_hub_auth_key_v1";
    private static final String PREFS_NAME = "personal_hub_secure_auth_v1";
    private static final String PREF_KEY = "session_blob";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_IV_LENGTH = 12;
    private static final int GCM_TAG_LENGTH_BITS = 128;

    private SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);
        if (keyStore.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator keyGenerator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE
        );
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGenerator.init(spec);
        return keyGenerator.generateKey();
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void setSession(PluginCall call) {
        String payload = call.getString("payload");
        if (payload == null) {
            call.reject("payload is required");
            return;
        }
        try {
            SecretKey key = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(payload.getBytes(StandardCharsets.UTF_8));
            ByteBuffer buffer = ByteBuffer.allocate(1 + iv.length + encrypted.length);
            buffer.put((byte) iv.length);
            buffer.put(iv);
            buffer.put(encrypted);
            String encoded = Base64.encodeToString(buffer.array(), Base64.NO_WRAP);
            getPrefs().edit().putString(PREF_KEY, encoded).apply();
            WidgetData.bind(getContext(), payload);
            call.resolve();
        } catch (Exception e) {
            call.reject("Failed to encrypt auth session", e);
        }
    }

    @PluginMethod
    public void getSession(PluginCall call) {
        JSObject result = new JSObject();
        String encoded = getPrefs().getString(PREF_KEY, null);
        if (encoded == null || encoded.isEmpty()) {
            WidgetData.bind(getContext(), null);
            result.put("payload", JSObject.NULL);
            call.resolve(result);
            return;
        }
        try {
            byte[] combined = Base64.decode(encoded, Base64.NO_WRAP);
            ByteBuffer buffer = ByteBuffer.wrap(combined);
            int ivLength = buffer.get() & 0xFF;
            if (ivLength != GCM_IV_LENGTH || buffer.remaining() <= 16) {
                WidgetData.bind(getContext(), null);
                getPrefs().edit().remove(PREF_KEY).apply();
                result.put("payload", JSObject.NULL);
                call.resolve(result);
                return;
            }
            byte[] iv = new byte[ivLength];
            buffer.get(iv);
            byte[] cipherBytes = new byte[buffer.remaining()];
            buffer.get(cipherBytes);

            SecretKey key = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv));
            byte[] plain = cipher.doFinal(cipherBytes);
            String payload = new String(plain, StandardCharsets.UTF_8);
            WidgetData.bind(getContext(), payload);
            result.put("payload", payload);
            call.resolve(result);
        } catch (Exception e) {
            getPrefs().edit().remove(PREF_KEY).apply();
            WidgetData.bind(getContext(), null);
            result.put("payload", JSObject.NULL);
            call.resolve(result);
        }
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        WidgetData.bind(getContext(), null);
        getPrefs().edit().remove(PREF_KEY).apply();
        call.resolve();
    }
}
