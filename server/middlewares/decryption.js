/**
 * MedVision — Decryption Middleware
 * Intercepts incoming requests to decrypt bodies, parameters, and files transparently,
 * and wraps response methods to automatically encrypt outgoing JSON payloads.
 */

import { getSession, decryptData, decryptFileBuffer, encryptData } from "../services/crypto.js";

// Helper to decode URL-safe base64
function fromUrlSafeBase64(base64String) {
  let main = base64String.replace(/-/g, "+").replace(/_/g, "/");
  while (main.length % 4) {
    main += "=";
  }
  return Buffer.from(main, "base64");
}

export function decryptPayloadMiddleware(req, res, next) {
  const sessionId = req.headers["x-session-id"];

  // Skip decryption for handshake and health check endpoints
  if (req.path === "/api/handshake" || req.path === "/api/health") {
    return next();
  }

  if (!sessionId) {
    return res.status(401).json({
      error: "No active secure session header provided",
      code: "SESSION_EXPIRED",
    });
  }

  const sess = getSession(sessionId);
  if (!sess) {
    return res.status(401).json({
      error: "Secure session expired or invalid",
      code: "SESSION_EXPIRED",
    });
  }

  try {
    // 1. Decrypt Route Parameters (e.g. encrypted patientId)
    if (req.params && req.params.patientId) {
      try {
        const jsonStr = Buffer.from(fromUrlSafeBase64(req.params.patientId)).toString("utf-8");
        const { iv, ciphertext } = JSON.parse(jsonStr);
        const decryptedBuf = decryptData(sessionId, iv, ciphertext);
        req.params.patientId = decryptedBuf.toString("utf-8");
      } catch (err) {
        console.error(`[Decryption Middleware] Route param decryption failed: ${err.message}`);
        return res.status(400).json({ error: "Format de parametre patient invalide ou non dechiffrable" });
      }
    }

    // 2. Decrypt JSON Request Body
    if (req.body && req.body.encrypted) {
      const { iv, ciphertext } = req.body;
      const decryptedBuf = decryptData(sessionId, iv, ciphertext);
      req.body = JSON.parse(decryptedBuf.toString("utf-8"));
    }

    // 3. Decrypt Multipart Form Fields (req.body)
    if (req.body && typeof req.body === "object") {
      for (const key of Object.keys(req.body)) {
        const value = req.body[key];
        if (typeof value === "string") {
          try {
            const parsed = JSON.parse(value);
            if (parsed && parsed.encrypted) {
              const decryptedBuf = decryptData(sessionId, parsed.iv, parsed.ciphertext);
              const decryptedStr = decryptedBuf.toString("utf-8");
              try {
                req.body[key] = JSON.parse(decryptedStr);
              } catch (parseErr) {
                req.body[key] = decryptedStr;
              }
            }
          } catch (e) {
            // Not a JSON string or not encrypted, keep raw value
          }
        }
      }
    }

    // Helper to map file extensions to mimetypes
    function getMimeTypeFromExt(filename) {
      const ext = filename.toLowerCase();
      if (ext.endsWith(".png")) return "image/png";
      if (ext.endsWith(".jpg") || ext.endsWith(".jpeg")) return "image/jpeg";
      if (ext.endsWith(".webp")) return "image/webp";
      if (ext.endsWith(".gif")) return "image/gif";
      if (ext.endsWith(".bmp")) return "image/bmp";
      if (ext.endsWith(".tiff") || ext.endsWith(".tif")) return "image/tiff";
      if (ext.endsWith(".dcm") || ext.endsWith(".dicom")) return "application/dicom";
      return "application/octet-stream";
    }

    // 4. Decrypt Uploaded Files in req.files (Multer fields)
    if (req.files) {
      for (const fieldName of Object.keys(req.files)) {
        const files = req.files[fieldName];
        if (Array.isArray(files)) {
          for (const file of files) {
            file.buffer = decryptFileBuffer(sessionId, file.buffer);
            file.size = file.buffer.length;
            if (file.mimetype === "application/octet-stream") {
              file.mimetype = getMimeTypeFromExt(file.originalname);
            }
          }
        }
      }
    }

    // 5. Decrypt Uploaded File in req.file (Multer single)
    if (req.file) {
      req.file.buffer = decryptFileBuffer(sessionId, req.file.buffer);
      req.file.size = req.file.buffer.length;
      if (req.file.mimetype === "application/octet-stream") {
        req.file.mimetype = getMimeTypeFromExt(req.file.originalname);
      }
    }

    // 6. Hook response.json() to automatically encrypt outgoing payloads
    const originalJson = res.json;
    res.json = function (body) {
      // If the body is already encrypted or represents a clear error, don't encrypt
      if (body && (body.encrypted || body.error === "Secure session expired or invalid" || body.code === "SESSION_EXPIRED")) {
        return originalJson.call(this, body);
      }

      try {
        const bodyBuf = Buffer.from(JSON.stringify(body), "utf-8");
        const encrypted = encryptData(sessionId, bodyBuf);

        return originalJson.call(this, {
          encrypted: true,
          iv: encrypted.iv,
          ciphertext: encrypted.ciphertext,
        });
      } catch (err) {
        console.error(`[Decryption Middleware] Response encryption failed: ${err.message}`);
        return originalJson.call(this, { error: "Failed to encrypt server response" });
      }
    };

    next();
  } catch (err) {
    console.error(`[Decryption Middleware] Processing error: ${err.message}`);
    if (err.message === "SESSION_EXPIRED") {
      return res.status(401).json({ error: "Session expired", code: "SESSION_EXPIRED" });
    }
    return res.status(400).json({ error: "Decryption processing failed", details: err.message });
  }
}
