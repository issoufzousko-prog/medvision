/**
 * MedVision — Client-Side Cryptographic Service
 * Implements ECDH (P-256) Key Exchange and AES-256-GCM Encryption/Decryption.
 */

let session = {
  id: null,
  aesKey: null,
  routes: null,
};

export function toUrlSafeBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function fromUrlSafeBase64(base64String) {
  let main = base64String.replace(/-/g, "+").replace(/_/g, "/");
  while (main.length % 4) {
    main += "=";
  }
  const binary = atob(main);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function hasSession() {
  return session.id !== null && session.aesKey !== null && session.routes !== null;
}

export function getSessionId() {
  return session.id;
}

export function getRoutes() {
  return session.routes;
}

export function clearSession() {
  session.id = null;
  session.aesKey = null;
  session.routes = null;
}

let handshakePromise = null;

/**
 * Initiates an ECDH key exchange handshake with the server.
 * Establishes a shared symmetric AES-256 key for subsequent requests.
 */
export async function performHandshake() {
  if (handshakePromise) {
    return handshakePromise;
  }

  handshakePromise = (async () => {
    clearSession();

    try {
      // 1. Generate ephemeral ECDH key pair
      const keyPair = await window.crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveKey", "deriveBits"]
      );

      // 2. Export client public key in RAW format (65 bytes)
      const rawClientPublicKey = await window.crypto.subtle.exportKey(
        "raw",
        keyPair.publicKey
      );

      // Convert raw public key to hex string
      const clientPublicKeyHex = Array.from(new Uint8Array(rawClientPublicKey))
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");

      // 3. Post public key to server handshake endpoint
      const response = await fetch("/api/handshake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientPublicKey: clientPublicKeyHex }),
      });

      if (!response.ok) {
        throw new Error(`Handshake endpoint failed with HTTP ${response.status}`);
      }

      const data = await response.json();
      const { sessionId, serverPublicKey: serverPublicKeyHex, routes: encryptedRoutes } = data;

      if (!sessionId || !serverPublicKeyHex || !encryptedRoutes) {
        throw new Error("Invalid handshake response from server");
      }

      // 4. Import server public key from hex
      const serverPublicKeyBytes = new Uint8Array(
        serverPublicKeyHex.match(/.{1,2}/g).map(byte => parseInt(byte, 16))
      );

      const serverPublicKey = await window.crypto.subtle.importKey(
        "raw",
        serverPublicKeyBytes,
        { name: "ECDH", namedCurve: "P-256" },
        true,
        []
      );

      // 5. Derive AES-256-GCM symmetric key via HKDF-SHA256
      const sharedSecretBits = await window.crypto.subtle.deriveBits(
        { name: "ECDH", public: serverPublicKey },
        keyPair.privateKey,
        256
      );

      const hkdfKey = await window.crypto.subtle.importKey(
        "raw",
        sharedSecretBits,
        "HKDF",
        false,
        ["deriveKey"]
      );

      const aesKey = await window.crypto.subtle.deriveKey(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: new Uint8Array(),
          info: new TextEncoder().encode("MEDVISION:SESSION:KEY")
        },
        hkdfKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );

      session.id = sessionId;
      session.aesKey = aesKey;

      // 6. Decrypt the routing table using the derived key
      const decryptedRoutes = await decryptJSON(encryptedRoutes.iv, encryptedRoutes.ciphertext);
      session.routes = decryptedRoutes;

      console.log(`[Crypto] Secure session established and routes synchronized: ${sessionId}`);
      return sessionId;
    } catch (err) {
      console.error("[Crypto] Key exchange handshake failed:", err);
      clearSession();
      throw err;
    } finally {
      handshakePromise = null;
    }
  })();

  return handshakePromise;
}

export async function encryptData(arrayBuffer) {
  if (!session.aesKey) {
    throw new Error("No active secure session");
  }

  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await window.crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    session.aesKey,
    arrayBuffer
  );

  return {
    iv: toUrlSafeBase64(iv.buffer),
    ciphertext: toUrlSafeBase64(encrypted),
  };
}

export async function decryptData(ivBase64, ciphertextBase64) {
  if (!session.aesKey) {
    throw new Error("No active secure session");
  }

  const ivBytes = new Uint8Array(fromUrlSafeBase64(ivBase64));
  const ciphertextBytes = new Uint8Array(fromUrlSafeBase64(ciphertextBase64));

  const decrypted = await window.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: ivBytes },
    session.aesKey,
    ciphertextBytes
  );

  return decrypted;
}

export async function encryptJSON(obj) {
  const jsonStr = JSON.stringify(obj);
  const encoder = new TextEncoder();
  const encoded = encoder.encode(jsonStr);
  return encryptData(encoded.buffer);
}

export async function decryptJSON(ivBase64, ciphertextBase64) {
  const decryptedBuffer = await decryptData(ivBase64, ciphertextBase64);
  const decoder = new TextDecoder();
  const jsonStr = decoder.decode(decryptedBuffer);
  return JSON.parse(jsonStr);
}

export async function encryptFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await window.crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    session.aesKey,
    arrayBuffer
  );

  const encryptedBytes = new Uint8Array(encrypted);
  const combined = new Uint8Array(12 + encryptedBytes.length);
  combined.set(iv, 0);
  combined.set(encryptedBytes, 12);

  return new Blob([combined], { type: "application/octet-stream" });
}
