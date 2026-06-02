/**
 * MedVision — DICOM Processing Service
 * Detects, parses, and converts DICOM (.dcm) files to standard PNG images
 * using daikon (pure JS parser) and sharp.
 */

import daikon from "daikon";
import sharp from "sharp";

/**
 * Check if the buffer is a DICOM file based on standard file signature.
 * DICOM files have a 128-byte preamble followed by the "DICM" magic string.
 *
 * @param {Buffer} buffer — File buffer to check
 * @returns {boolean}
 */
export function isDICOM(buffer) {
  if (!buffer || buffer.length < 132) return false;
  try {
    const magic = buffer.toString("ascii", 128, 132);
    return magic === "DICM";
  } catch {
    return false;
  }
}

/**
 * Convert DICOM image buffer to PNG buffer and extract metadata.
 *
 * @param {Buffer} buffer — Raw DICOM file buffer
 * @returns {Promise<{imageBuffer: Buffer, mimeType: string, metadata: object}>}
 */
export async function convertDICOMToPNG(buffer) {
  // Convert Node.js Buffer to ArrayBuffer
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const dataView = new DataView(arrayBuffer);

  // Set verbose to false to avoid console flooding
  daikon.Parser.verbose = false;

  // Parse the DICOM image
  const image = daikon.Series.parseImage(dataView);
  if (!image) {
    throw new Error("Impossible de parser le fichier DICOM.");
  }

  // Get image dimensions
  const cols = image.getCols();
  const rows = image.getRows();
  if (!cols || !rows) {
    throw new Error(`Dimensions DICOM invalides: ${cols}x${rows}`);
  }

  // Extract pixel data (handles scaling, slope, intercepts, bit alignment)
  const interpretedData = image.getInterpretedData();
  if (!interpretedData || interpretedData.length === 0) {
    throw new Error("Aucune donnée de pixel trouvée dans le fichier DICOM.");
  }

  // Normalize pixel values to 8-bit (0-255) grayscale range
  const numPixels = cols * rows;
  let min = Infinity;
  let max = -Infinity;

  // Find min/max values in the first frame
  const limit = Math.min(interpretedData.length, numPixels);
  for (let i = 0; i < limit; i++) {
    const val = interpretedData[i];
    if (val < min) min = val;
    if (val > max) max = val;
  }

  const range = max - min || 1;
  const buffer8 = Buffer.alloc(numPixels);
  for (let i = 0; i < limit; i++) {
    const val = interpretedData[i];
    // Map raw/Hounsfield values to 0-255
    const normalized = ((val - min) / range) * 255;
    buffer8[i] = Math.round(normalized);
  }

  // Fill remainder if pixel data is truncated
  if (limit < numPixels) {
    buffer8.fill(0, limit);
  }

  // Use sharp to convert raw 8-bit grayscale channel to PNG
  const pngBuffer = await sharp(buffer8, {
    raw: {
      width: cols,
      height: rows,
      channels: 1, // 1 channel = Grayscale
    },
  })
    .png()
    .toBuffer();

  // Extract metadata safely using daikon prototype getters
  const safeGet = (fnName) => {
    try {
      if (image[fnName] && typeof image[fnName] === "function") {
        const val = image[fnName]();
        if (val === null || val === undefined) return null;
        if (typeof val === "string") return val.trim();
        return val;
      }
    } catch {
      // Ignore failures
    }
    return null;
  };

  const metadata = {
    patientName: safeGet("getPatientName"),
    patientId: safeGet("getPatientID"),
    modality: safeGet("getModality"),
    studyDate: safeGet("getStudyDate"),
    studyTime: safeGet("getStudyTime"),
    dimensions: `${cols}x${rows}`,
    bitsAllocated: safeGet("getBitsAllocated"),
    bitsStored: safeGet("getBitsStored"),
  };

  // Clean empty/null properties from metadata object
  for (const key in metadata) {
    if (metadata[key] === null || metadata[key] === undefined || metadata[key] === "") {
      delete metadata[key];
    }
  }

  return {
    imageBuffer: pngBuffer,
    mimeType: "image/png",
    metadata,
  };
}
