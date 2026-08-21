

import { promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { generateMachineFingerprint } from "./vault.js";

const DATA_DIR = path.join(process.cwd(), "data", "patients");

let patientKey = null;


function getPatientKey() {
  if (patientKey) return patientKey;
  const fingerprint = generateMachineFingerprint();
  const salt = Buffer.from("MEDVISION:PATIENT:DB");
  const info = Buffer.from("PATIENT_STORAGE_KEY");
  patientKey = crypto.hkdfSync("sha256", fingerprint, salt, info, 32);
  return patientKey;
}


function encryptPatientData(dataBuffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getPatientKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(dataBuffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, ciphertext, tag]);
}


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


async function ensureDir() {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
  } catch (err) {
    if (err.code !== "EEXIST") {
      console.error("[Storage] Failed to create database directory:", err.message);
    }
  }
}


function normalizePatientId(patientId) {
  if (!patientId || typeof patientId !== "string") return "unknown";
  return patientId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_")
    .substring(0, 100);
}


function getSafeFilePath(patientId, ext = ".enc") {
  const safeId = normalizePatientId(patientId);
  const filePath = path.join(DATA_DIR, `${safeId}${ext}`);
  
  
  const relative = path.relative(DATA_DIR, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Tentative de traversée de répertoire détectée");
  }
  return filePath;
}


export async function getPatientHistory(patientId) {
  if (!patientId) return [];
  
  await ensureDir();
  const encPath = getSafeFilePath(patientId, ".enc");
  const jsonPath = getSafeFilePath(patientId, ".json");

  
  try {
    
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

    
    let legacyData;
    try {
      legacyData = await fs.readFile(jsonPath, "utf8");
    } catch (jsonErr) {
      if (jsonErr.code === "ENOENT") {
        return [];
      }
      throw jsonErr;
    }

    
    console.log(`[Storage] Migrating patient history to encrypted format for: ${normalizePatientId(patientId)}`);
    const history = JSON.parse(legacyData);
    const encryptedPayload = encryptPatientData(Buffer.from(JSON.stringify(history), "utf8"));
    await fs.writeFile(encPath, encryptedPayload);
    
    
    try {
      await fs.chmod(encPath, 0o600);
    } catch (chmodErr) {
      
    }

    
    await fs.unlink(jsonPath);
    return history.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

  } catch (err) {
    console.error(`[Storage] Failed to read or migrate history for patient:`, err.message);
    return [];
  }
}


export async function saveScanResult(patientId, result) {
  if (!patientId || !result || !result.id) return false;

  await ensureDir();
  const encPath = getSafeFilePath(patientId, ".enc");

  try {
    const history = await getPatientHistory(patientId);

    
    if (history.some((item) => item.id === result.id)) {
      return true; 
    }

    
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

    
    history.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    
    const encryptedPayload = encryptPatientData(Buffer.from(JSON.stringify(history), "utf8"));
    await fs.writeFile(encPath, encryptedPayload);

    try {
      await fs.chmod(encPath, 0o600);
    } catch (chmodErr) {
      
    }

    console.log(`[Storage] SAVED encrypted history entry for patient="${normalizePatientId(patientId)}" (scan id: ${result.id})`);
    return true;
  } catch (err) {
    console.error(`[Storage] Failed to save entry for patient=${normalizePatientId(patientId)}:`, err.message);
    return false;
  }
}
