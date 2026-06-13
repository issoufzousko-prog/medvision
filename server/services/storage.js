/**
 * MedVision — Patient Scan History Storage Service
 * Stores and retrieves historical scans per patient in local JSON files encrypted with AES-256-GCM.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { generateMachineFingerprint } from "./vault.js";

const DATA_DIR = path.join(process.cwd(), "data", "patients");

let patientKey = null;

/**
 * Derive the patient storage key from the machine fingerprint.
 * @returns {Buffer} 32-byte key
 */
function getPatientKey() {
  if (patientKey) return patientKey;
  const fingerprint = generateMachineFingerprint();
  const salt = Buffer.from("MEDVISION:PATIENT:DB");
  const info = Buffer.from("PATIENT_STORAGE_KEY");
  patientKey = crypto.hkdfSync("sha256", fingerprint, salt, info, 32);
  return patientKey;
}

/**
 * Encrypt patient data with AES-256-GCM
 * Format: [12 bytes IV][ciphertext][16 bytes GCM tag]
 * @param {Buffer} dataBuffer
 * @returns {Buffer}
 */
function encryptPatientData(dataBuffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getPatientKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(dataBuffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, ciphertext, tag]);
}

/**
 * Decrypt patient data with AES-256-GCM
 * @param {Buffer} encryptedBuffer
 * @returns {Buffer}
 */
function decryptPatientData(encryptedBuffer) {
  if (encryptedBuffer.length < 12 + 16) {
    throw new Error("Taille des données chiffrées invalide");
  }
  const iv = encryptedBuffer.subarray(0, 12);
  const tag = encryptedBuffer.subarray(encryptedBuffer.length - 16);
  const ciphertext = encryptedBuffer.subarray(12, encryptedBuffer.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", getPatientKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Ensure the database directory exists.
 */
async function ensureDir() {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
  } catch (err) {
    if (err.code !== "EEXIST") {
      console.error("[Storage] Failed to create database directory:", err.message);
    }
  }
}

/**
 * Normalize patientId to prevent directory traversal and make it a safe filename.
 * E.g., "Dupont Jean / 123" -> "dupont_jean___123"
 */
function normalizePatientId(patientId) {
  if (!patientId || typeof patientId !== "string") return "unknown";
  return patientId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_")
    .substring(0, 100);
}

/**
 * Get safe file path for a patient and protect against path traversal.
 * @param {string} patientId
 * @param {string} ext
 * @returns {string} Absolute path to the file
 */
function getSafeFilePath(patientId, ext = ".enc") {
  const safeId = normalizePatientId(patientId);
  const filePath = path.join(DATA_DIR, `${safeId}${ext}`);
  
  // Anti-path-traversal check
  const relative = path.relative(DATA_DIR, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Tentative de traversée de répertoire détectée");
  }
  return filePath;
}

/**
 * Retrieve the scan history for a patient, sorted chronologically.
 *
 * @param {string} patientId — Patient Identifier
 * @returns {Promise<Array<object>>} — List of historical scans
 */
export async function getPatientHistory(patientId) {
  if (!patientId) return [];
  
  await ensureDir();
  const encPath = getSafeFilePath(patientId, ".enc");
  const jsonPath = getSafeFilePath(patientId, ".json");

  // Migration from .json to .enc if needed
  try {
    // 1. Check if .enc exists
    try {
      const encryptedData = await fs.readFile(encPath);
      const decryptedData = decryptPatientData(encryptedData);
      const history = JSON.parse(decryptedData.toString("utf8"));
      return history.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    } catch (encErr) {
      if (encErr.code !== "ENOENT") {
        throw encErr;
      }
    }

    // 2. If .enc does not exist, check if legacy .json exists
    let legacyData;
    try {
      legacyData = await fs.readFile(jsonPath, "utf8");
    } catch (jsonErr) {
      if (jsonErr.code === "ENOENT") {
        return [];
      }
      throw jsonErr;
    }

    // 3. Migrate: Parse, encrypt, save as .enc, delete .json
    console.log(`[Storage] Migrating patient history to encrypted format for: ${normalizePatientId(patientId)}`);
    const history = JSON.parse(legacyData);
    const encryptedPayload = encryptPatientData(Buffer.from(JSON.stringify(history), "utf8"));
    await fs.writeFile(encPath, encryptedPayload);
    
    // Set restrictive permissions on the encrypted file if possible
    try {
      await fs.chmod(encPath, 0o600);
    } catch (chmodErr) {
      // ignore on Windows
    }

    // Delete legacy file
    await fs.unlink(jsonPath);
    return history.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

  } catch (err) {
    console.error(`[Storage] Failed to read or migrate history for patient:`, err.message);
    return [];
  }
}

/**
 * Save a new scan result to a patient's history.
 *
 * @param {string} patientId — Patient Identifier
 * @param {object} result — Fully compiled analysis output
 * @returns {Promise<boolean>} — True if successfully saved
 */
export async function saveScanResult(patientId, result) {
  if (!patientId || !result || !result.id) return false;

  await ensureDir();
  const encPath = getSafeFilePath(patientId, ".enc");

  try {
    const history = await getPatientHistory(patientId);

    // Avoid duplicate records for the same scan ID
    if (history.some((item) => item.id === result.id)) {
      return true; 
    }

    // Extract compact clinical and AI data
    const entry = {
      id: result.id,
      timestamp: result.timestamp || new Date().toISOString(),
      modality: result.image?.dicom?.modality || "Radiographie",
      top_prediction: result.summary?.top_prediction || "Inconnu",
      confidence: result.summary?.confidence || 0,
      interpretation: result.interpretation?.interpretation || "",
      scores: result.classification?.biomedclip?.aggregated?.max || result.classification?.biomedclip?.results || {}
    };

    history.push(entry);

    // Sort chronologically ascending before saving
    history.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    // Encrypt and save
    const encryptedPayload = encryptPatientData(Buffer.from(JSON.stringify(history), "utf8"));
    await fs.writeFile(encPath, encryptedPayload);

    try {
      await fs.chmod(encPath, 0o600);
    } catch (chmodErr) {
      // ignore on Windows
    }

    console.log(`[Storage] SAVED encrypted history entry for patient="${normalizePatientId(patientId)}" (scan id: ${result.id})`);
    return true;
  } catch (err) {
    console.error(`[Storage] Failed to save entry for patient=${normalizePatientId(patientId)}:`, err.message);
    return false;
  }
}
