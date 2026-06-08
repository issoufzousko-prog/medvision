/**
 * MedVision — Patient Scan History Storage Service
 * Stores and retrieves historical scans per patient in local JSON files.
 */

import { promises as fs } from "fs";
import path from "path";

const DATA_DIR = path.join(process.cwd(), "data", "patients");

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
 * Retrieve the scan history for a patient, sorted chronologically.
 *
 * @param {string} patientId — Patient Identifier
 * @returns {Promise<Array<object>>} — List of historical scans
 */
export async function getPatientHistory(patientId) {
  if (!patientId) return [];
  
  await ensureDir();
  const safeId = normalizePatientId(patientId);
  const filePath = path.join(DATA_DIR, `${safeId}.json`);

  try {
    const data = await fs.readFile(filePath, "utf8");
    const history = JSON.parse(data);
    
    // Sort chronologically ascending
    return history.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.error(`[Storage] Failed to read history for ${safeId}:`, err.message);
    }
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
  const safeId = normalizePatientId(patientId);
  const filePath = path.join(DATA_DIR, `${safeId}.json`);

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

    await fs.writeFile(filePath, JSON.stringify(history, null, 2), "utf8");
    console.log(`[Storage] SAVED history entry for patient="${safeId}" (scan id: ${result.id})`);
    return true;
  } catch (err) {
    console.error(`[Storage] Failed to save entry for patient=${safeId}:`, err.message);
    return false;
  }
}
