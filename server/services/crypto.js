/**
 * MedVision — Server-Side Cryptographic Service
 * Implements ECDH (P-256) Key Exchange and AES-256-GCM Encryption/Decryption.
 */

import crypto from "node:crypto";

const sessions = new Map();

// Periodic cleanup of sessions older than 24 hours to prevent memory leaks
setInterval(() => {
  const now = Date.now();
  const EXPIRY = 24 * 60 * 60 * 1000; // 24 hours
  for (const [sid, sess] of sessions.entries()) {
    if (now - sess.createdAt > EXPIRY) {
      sessions.delete(sid);
    }
  }
}, 60 * 60 * 1000); // Check every hour

export function getSession(sessionId) {
  return sessions.get(sessionId);
}

/**
 * Handles the ECDH P-256 handshake request from the client.
 * Generates the server keypair, computes the shared secret, and returns the public key and sessionId.
 */
export function handleHandshake(clientPublicKeyHex) {
  try {
    // 1. Create server ECDH instance on prime256v1 (P-256)
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.generateKeys();
    const serverPublicKey = ecdh.getPublicKey();

    // 2. Parse client public key
    const clientPublicKeyBytes = Buffer.from(clientPublicKeyHex, "hex");

    // 3. Compute shared secret (32 bytes)
    const sharedSecret = ecdh.computeSecret(clientPublicKeyBytes);

    // Derive AES-256 key via HKDF-SHA256
    const salt = Buffer.alloc(0);
    const info = Buffer.from("MEDVISION:SESSION:KEY");
    const aesKey = crypto.hkdfSync("sha256", sharedSecret, salt, info, 32);

    // 4. Generate unique session ID
    const sessionId = crypto.randomBytes(16).toString("hex");

    // 5. Store session mapping
    sessions.set(sessionId, {
      aesKey, // Derived AES-256 symmetric key via HKDF
      createdAt: Date.now(),
    });

    console.log(`[Crypto] Secure session established for client: ${sessionId}`);

    return {
      sessionId,
      serverPublicKey: serverPublicKey.toString("hex"),
    };
  } catch (err) {
    console.error("[Crypto] Server-side handshake failed:", err);
    throw err;
  }
}

export function decryptData(sessionId, ivBase64, ciphertextBase64) {
  const sess = sessions.get(sessionId);
  if (!sess) {
    throw new Error("SESSION_EXPIRED");
  }

  const iv = fromUrlSafeBase64(ivBase64);
  const combined = fromUrlSafeBase64(ciphertextBase64);

  if (combined.length < 16) {
    throw new Error("Ciphertext too short to contain authentication tag");
  }

  // Web Crypto GCM outputs [ciphertext][16-byte auth tag]
  const ciphertext = combined.subarray(0, combined.length - 16);
  const tag = combined.subarray(combined.length - 16);

  const decipher = crypto.createDecipheriv("aes-256-gcm", sess.aesKey, iv);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted;
}

export function encryptData(sessionId, dataBuffer) {
  const sess = sessions.get(sessionId);
  if (!sess) {
    throw new Error("SESSION_EXPIRED");
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", sess.aesKey, iv);

  const ciphertext = Buffer.concat([cipher.update(dataBuffer), cipher.final()]);
  const tag = cipher.getAuthTag();

  // Combine ciphertext and tag for browser Web Crypto GCM decryption compatibility
  const combined = Buffer.concat([ciphertext, tag]);

  return {
    iv: toUrlSafeBase64(iv),
    ciphertext: toUrlSafeBase64(combined),
  };
}

export function decryptFileBuffer(sessionId, encryptedBuffer) {
  const sess = sessions.get(sessionId);
  if (!sess) {
    throw new Error("SESSION_EXPIRED");
  }

  // Pre-encrypted files contain: [12 bytes IV][Ciphertext][16 bytes Auth Tag]
  if (encryptedBuffer.length < 28) {
    throw new Error("Encrypted file buffer is too short");
  }

  const iv = encryptedBuffer.subarray(0, 12);
  const main = encryptedBuffer.subarray(12);

  const ciphertext = main.subarray(0, main.length - 16);
  const tag = main.subarray(main.length - 16);

  const decipher = crypto.createDecipheriv("aes-256-gcm", sess.aesKey, iv);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted;
}

// Helpers for URL-safe base64 conversion (matches client behavior)
function toUrlSafeBase64(buffer) {
  return buffer.toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromUrlSafeBase64(base64String) {
  let main = base64String.replace(/-/g, "+").replace(/_/g, "/");
  while (main.length % 4) {
    main += "=";
  }
  return Buffer.from(main, "base64");
}
