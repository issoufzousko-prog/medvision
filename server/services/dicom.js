/**
 * MedVision — DICOM Processing Service
 * Detects, parses, and converts DICOM (.dcm) files to standard PNG images
 * using daikon (pure JS parser) and sharp.
 */

import daikon from "daikon";
import { createRequire } from "node:module";
const moduleRequire = typeof require !== "undefined" ? require : createRequire(import.meta.url);

let sharp = null;
try {
  sharp = moduleRequire("sharp");
} catch (e) {
  // Fallback silencieux
}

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
 * Safely extracts contrast agent and route/phase metadata from a DICOM image.
 *
 * @param {object} image — Parsed daikon image object
 * @returns {{agent: string|null, route: string|null, injected: boolean}}
 */
/**
 * Helper to safely extract a single tag value from a daikon image object.
 */
function getSingleTagValue(image, group, element) {
  try {
    const tag = image.getTag(group, element);
    if (tag) {
      if (typeof daikon.Image.getSingleValueSafely === "function") {
        const val = daikon.Image.getSingleValueSafely(tag, 0);
        if (val !== null && val !== undefined) {
          const strVal = String(val).trim();
          return strVal !== "" ? strVal : null;
        }
      }
      if (tag.value !== null && tag.value !== undefined) {
        const strVal = String(tag.value).trim();
        return strVal !== "" ? strVal : null;
      }
    }
  } catch (err) {
    // Ignored for robustness
  }
  return null;
}

/**
 * Safely extracts contrast agent and route/phase metadata from a DICOM image.
 *
 * @param {object} image — Parsed daikon image object
 * @returns {{agent: string|null, route: string|null, injected: boolean}}
 */
export function getContrastMetadata(image) {
  const agent = getSingleTagValue(image, 0x0018, 0x0010);
  const route = getSingleTagValue(image, 0x0018, 0x1040);

  let injected = false;
  if (agent && agent.toLowerCase() !== "none" && agent.toLowerCase() !== "no" && agent.toLowerCase() !== "sans") {
    injected = true;
  }
  if (route && route.toLowerCase() !== "none" && route.toLowerCase() !== "no") {
    injected = true;
  }

  return {
    agent,
    route,
    injected,
  };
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
  if (!sharp) {
    throw new Error("La conversion de fichiers DICOM en PNG n'est pas disponible car le module natif 'sharp' n'a pas pu etre charge.");
  }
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

  const contrast = getContrastMetadata(image);
  const bodyPart = getSingleTagValue(image, 0x0018, 0x0015);

  const metadata = {
    patientName: safeGet("getPatientName"),
    patientId: safeGet("getPatientID"),
    patientBirthDate: safeGet("getPatientBirthDate") || safeGet("getPatientBirthdate"),
    modality: safeGet("getModality"),
    bodyPart,
    studyDate: safeGet("getStudyDate"),
    studyTime: safeGet("getStudyTime"),
    institutionName: safeGet("getInstitutionName") || safeGet("getInstitution"),
    sliceThickness: safeGet("getSliceThickness"),
    dimensions: `${cols}x${rows}`,
    bitsAllocated: safeGet("getBitsAllocated"),
    bitsStored: safeGet("getBitsStored"),
    contrastAgent: contrast.agent,
    contrastRoute: contrast.route,
    contrastInjected: contrast.injected,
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

/**
 * Safely parse DICOM metadata without converting raw pixels to PNG.
 *
 * @param {Buffer} buffer — Raw DICOM file buffer
 * @returns {object|null} — Extracted metadata or null
 */
export function parseDICOMMetadata(buffer) {
  try {
    const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const dataView = new DataView(arrayBuffer);

    daikon.Parser.verbose = false;
    const image = daikon.Series.parseImage(dataView);
    if (!image) return null;

    const cols = image.getCols();
    const rows = image.getRows();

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

    const contrast = getContrastMetadata(image);
    const bodyPart = getSingleTagValue(image, 0x0018, 0x0015);

    const metadata = {
      patientName: safeGet("getPatientName"),
      patientId: safeGet("getPatientID"),
      patientBirthDate: safeGet("getPatientBirthDate") || safeGet("getPatientBirthdate"),
      modality: safeGet("getModality"),
      bodyPart,
      studyDate: safeGet("getStudyDate"),
      studyTime: safeGet("getStudyTime"),
      institutionName: safeGet("getInstitutionName") || safeGet("getInstitution"),
      sliceThickness: safeGet("getSliceThickness"),
      dimensions: cols && rows ? `${cols}x${rows}` : null,
      bitsAllocated: safeGet("getBitsAllocated"),
      bitsStored: safeGet("getBitsStored"),
      contrastAgent: contrast.agent,
      contrastRoute: contrast.route,
      contrastInjected: contrast.injected,
    };

    for (const key in metadata) {
      if (metadata[key] === null || metadata[key] === undefined || metadata[key] === "") {
        delete metadata[key];
      }
    }

    return metadata;
  } catch (err) {
    console.warn("[DICOM Parser] Failed to extract metadata:", err.message);
    return null;
  }
}

/**
 * Simulates a U-Net segmentation filter by isolating the Hounsfield Unit (HU) density range
 * of the target organ and dimming all other tissues to eliminate background noise.
 *
 * @param {Float32Array|Int16Array} interpretedData — Raw Hounsfield Units
 * @param {string} targetOrgan — The clinical target organ ("liver", "lung", "bone", "brain")
 * @returns {Float32Array|Int16Array} — Filtered Hounsfield Units
 */
export function applySimulatedUNetSegmentation(interpretedData, targetOrgan) {
  if (!targetOrgan) return interpretedData;

  const organ = targetOrgan.toLowerCase();
  let minHU = -1000;
  let maxHU = 3000;
  let backgroundVal = -1000; // HU of air/empty space

  if (organ === "liver" || organ === "abdomen" || organ === "foie") {
    minHU = 20;
    maxHU = 160;
    backgroundVal = -100;
  } else if (organ === "lung" || organ === "poumon") {
    minHU = -950;
    maxHU = -300;
    backgroundVal = -1000;
  } else if (organ === "bone" || organ === "os") {
    minHU = 150;
    maxHU = 2000;
    backgroundVal = -200;
  } else if (organ === "brain" || organ === "cerveau") {
    minHU = 20;
    maxHU = 80;
    backgroundVal = -100;
  } else {
    return interpretedData;
  }

  const filtered = new Float32Array(interpretedData.length);
  for (let i = 0; i < interpretedData.length; i++) {
    const val = interpretedData[i];
    if (val >= minHU && val <= maxHU) {
      filtered[i] = val;
    } else {
      filtered[i] = backgroundVal;
    }
  }

  return filtered;
}

/**
 * Convert a specific frame of a DICOM image to a PNG buffer.
 *
 * @param {object} image — Parsed daikon image object
 * @param {number} frameIndex — Index of the frame/slice to extract
 * @param {string|null} [targetOrgan=null] — Optional organ target for simulated U-Net
 * @returns {Promise<Buffer>} — PNG buffer
 */
export async function convertDICOMFrameToPNG(image, frameIndex, targetOrgan = null) {
  const cols = image.getCols();
  const rows = image.getRows();
  if (!cols || !rows) {
    throw new Error(`Dimensions DICOM invalides: ${cols}x${rows}`);
  }

  // Extract pixel data for the specific frame (daikon takes: validate, transferSyntax, frameIndex)
  let interpretedData = image.getInterpretedData(false, false, frameIndex);
  if (!interpretedData || interpretedData.length === 0) {
    throw new Error(`Aucune donnée de pixel trouvée pour la coupe ${frameIndex} du fichier DICOM.`);
  }

  if (targetOrgan) {
    interpretedData = applySimulatedUNetSegmentation(interpretedData, targetOrgan);
  }

  const numPixels = cols * rows;
  let min = Infinity;
  let max = -Infinity;

  // Find min/max values in this frame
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
    const normalized = ((val - min) / range) * 255;
    buffer8[i] = Math.round(normalized);
  }

  if (limit < numPixels) {
    buffer8.fill(0, limit);
  }

  if (!sharp) {
    throw new Error("La conversion de coupes DICOM en PNG n'est pas disponible car le module natif 'sharp' n'a pas pu etre charge.");
  }
  const pngBuffer = await sharp(buffer8, {
    raw: {
      width: cols,
      height: rows,
      channels: 1, // 1 channel = Grayscale
    },
  })
    .png()
    .toBuffer();

  return pngBuffer;
}

export const CLINICAL_WINDOWS = {
  lung: { center: -600, width: 1500, label: "Poumon" },
  mediastinum: { center: 50, width: 350, label: "Médiastin" },
  bone: { center: 350, width: 2000, label: "Os" }
};

/**
 * Apply clinical window (WL/WW) to interpreted pixel data.
 *
 * @param {Float32Array|Int16Array} interpretedData — Raw Hounsfield Units
 * @param {number} cols — Width
 * @param {number} rows — Height
 * @param {number} center — Window Center (WL)
 * @param {number} width — Window Width (WW)
 * @returns {Buffer} — Grayscale 8-bit buffer
 */
export function applyClinicalWindow(interpretedData, cols, rows, center, width) {
  const numPixels = cols * rows;
  const buffer8 = Buffer.alloc(numPixels);
  const limit = Math.min(interpretedData.length, numPixels);
  
  const minHU = center - width / 2;
  const maxHU = center + width / 2;
  
  for (let i = 0; i < limit; i++) {
    const val = interpretedData[i];
    if (val <= minHU) {
      buffer8[i] = 0;
    } else if (val >= maxHU) {
      buffer8[i] = 255;
    } else {
      buffer8[i] = Math.round(((val - minHU) / width) * 255);
    }
  }
  
  if (limit < numPixels) {
    buffer8.fill(0, limit);
  }
  
  return buffer8;
}

/**
 * Convert a specific frame of a DICOM image to a PNG buffer using a specific clinical window.
 *
 * @param {object} image — Parsed daikon image object
 * @param {number} frameIndex — Index of the frame
 * @param {number} center — Window Center (WL)
 * @param {number} width — Window Width (WW)
 * @param {string|null} [targetOrgan=null] — Optional organ target for simulated U-Net
 * @returns {Promise<Buffer>} — Windowed PNG buffer
 */
export async function convertDICOMFrameToWindowedPNG(image, frameIndex, center, width, targetOrgan = null) {
  const cols = image.getCols();
  const rows = image.getRows();
  if (!cols || !rows) {
    throw new Error(`Dimensions DICOM invalides: ${cols}x${rows}`);
  }

  let interpretedData = image.getInterpretedData(false, false, frameIndex);
  if (!interpretedData || interpretedData.length === 0) {
    throw new Error(`Aucune donnée de pixel trouvée pour la coupe ${frameIndex} du fichier DICOM.`);
  }

  if (targetOrgan) {
    interpretedData = applySimulatedUNetSegmentation(interpretedData, targetOrgan);
  }

  const buffer8 = applyClinicalWindow(interpretedData, cols, rows, center, width);

  if (!sharp) {
    throw new Error("La conversion fenetree de coupes DICOM en PNG n'est pas disponible car le module natif 'sharp' n'a pas pu etre charge.");
  }
  return sharp(buffer8, {
    raw: {
      width: cols,
      height: rows,
      channels: 1, // 1 channel = Grayscale
    },
  })
    .png()
    .toBuffer();
}

/**
 * Extract key slices from a multi-frame DICOM file buffer with multi-window PNGs.
 *
 * @param {Buffer} buffer — Raw DICOM file buffer
 * @param {number|Array<number>} [sliceIndicesOrCount=10] — Number of key slices or specific slice indices
 * @param {string|null} [targetOrgan=null] — Optional organ target for simulated U-Net
 * @returns {Promise<Array<{sliceIndex: number, percent: number, imageBuffer: Buffer, windows: object}>>}
 */
export async function extractDICOMSlices(buffer, sliceIndicesOrCount = 10, targetOrgan = null) {
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const dataView = new DataView(arrayBuffer);

  daikon.Parser.verbose = false;
  const image = daikon.Series.parseImage(dataView);
  if (!image) {
    throw new Error("Impossible de parser le fichier DICOM.");
  }

  const numFrames = image.getNumberOfFrames();
  if (!numFrames || numFrames <= 1) {
    // If it's a single frame DICOM, extract it as slice 0 (100%)
    const singleSlice = await convertDICOMFrameToPNG(image, 0, targetOrgan);
    const lungBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
    const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
    const boneBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);
    
    return [{
      sliceIndex: 0,
      percent: 100,
      imageBuffer: singleSlice,
      windows: {
        lung: lungBuffer,
        mediastinum: mediastinumBuffer,
        bone: boneBuffer
      }
    }];
  }

  let framesToExtract = [];
  if (Array.isArray(sliceIndicesOrCount)) {
    framesToExtract = sliceIndicesOrCount.map(idx => ({
      frameIdx: Math.max(0, Math.min(idx, numFrames - 1)),
      percent: Math.round((idx / numFrames) * 100)
    }));
  } else {
    const count = sliceIndicesOrCount || 10;
    const step = 100 / count;
    for (let i = 0; i < count; i++) {
      const pct = Math.round(step * (i + 0.5));
      let frameIdx = Math.floor((numFrames * pct) / 100);
      if (frameIdx >= numFrames) frameIdx = numFrames - 1;
      if (frameIdx < 0) frameIdx = 0;
      framesToExtract.push({ frameIdx, percent: pct });
    }
  }

  const slices = [];

  for (const { frameIdx, percent } of framesToExtract) {
    if (slices.some(s => s.sliceIndex === frameIdx)) {
      continue;
    }

    try {
      const pngBuffer = await convertDICOMFrameToPNG(image, frameIdx, targetOrgan);
      const lungBuffer = await convertDICOMFrameToWindowedPNG(image, frameIdx, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
      const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, frameIdx, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
      const boneBuffer = await convertDICOMFrameToWindowedPNG(image, frameIdx, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);

      slices.push({
        sliceIndex: frameIdx,
        percent: percent,
        imageBuffer: pngBuffer,
        windows: {
          lung: lungBuffer,
          mediastinum: mediastinumBuffer,
          bone: boneBuffer
        }
      });
    } catch (err) {
      console.warn(`[DICOM Parser] Failed to extract frame ${frameIdx}:`, err.message);
    }
  }

  // If extraction failed for all frames, fallback to frame 0
  if (slices.length === 0) {
    const pngBuffer = await convertDICOMFrameToPNG(image, 0, targetOrgan);
    const lungBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
    const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
    const boneBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);
    
    slices.push({
      sliceIndex: 0,
      percent: 0,
      imageBuffer: pngBuffer,
      windows: {
        lung: lungBuffer,
        mediastinum: mediastinumBuffer,
        bone: boneBuffer
      }
    });
  }

  return slices;
}

/**
 * Extract key slices from a series of single-frame DICOM file buffers with multi-window PNGs.
 *
 * @param {Array<object>} fileObjects — Array of Multer file objects containing buffers
 * @param {number|Array<number>} [sliceIndicesOrCount=10] — Number of key slices or specific slice indices
 * @param {string|null} [targetOrgan=null] — Optional organ target for simulated U-Net
 * @returns {Promise<Array<{sliceIndex: number, percent: number, imageBuffer: Buffer, windows: object}>>}
 */
export async function extractDICOMSlicesFromSeries(fileObjects, sliceIndicesOrCount = 10, targetOrgan = null) {
  daikon.Parser.verbose = false;
  const parsedImages = [];

  for (let idx = 0; idx < fileObjects.length; idx++) {
    const fObj = fileObjects[idx];
    try {
      const arrayBuffer = fObj.buffer.buffer.slice(fObj.buffer.byteOffset, fObj.buffer.byteOffset + fObj.buffer.byteLength);
      const dataView = new DataView(arrayBuffer);
      const image = daikon.Series.parseImage(dataView);
      if (image) {
        let sliceLocation = null;
        try {
          if (typeof image.getSliceLocation === "function") {
            sliceLocation = image.getSliceLocation();
          }
        } catch {}
        try {
          if (sliceLocation === null && typeof image.getImagePosition === "function" && image.getImagePosition()) {
            sliceLocation = image.getImagePosition()[2];
          }
        } catch {}

        parsedImages.push({
          image,
          sliceLocation,
          originalIndex: idx
        });
      }
    } catch (err) {
      console.warn(`[DICOM Parser] Failed to parse series file at index ${idx}:`, err.message);
    }
  }

  if (parsedImages.length === 0) {
    throw new Error("Aucun fichier DICOM valide dans la série.");
  }

  // Sort images spatially along Z-axis (sliceLocation or originalIndex)
  const getSortVal = (s) => {
    if (s.sliceLocation !== null && s.sliceLocation !== undefined) return s.sliceLocation;
    return s.originalIndex;
  };
  parsedImages.sort((a, b) => getSortVal(a) - getSortVal(b));

  const numFiles = parsedImages.length;
  let indicesToExtract = [];
  if (Array.isArray(sliceIndicesOrCount)) {
    indicesToExtract = sliceIndicesOrCount.map(idx => ({
      fileIdx: Math.max(0, Math.min(idx, numFiles - 1)),
      percent: Math.round((idx / numFiles) * 100)
    }));
  } else {
    const count = sliceIndicesOrCount || 10;
    const step = 100 / count;
    for (let i = 0; i < count; i++) {
      const pct = Math.round(step * (i + 0.5));
      let fileIdx = Math.floor((numFiles * pct) / 100);
      if (fileIdx >= numFiles) fileIdx = numFiles - 1;
      if (fileIdx < 0) fileIdx = 0;
      indicesToExtract.push({ fileIdx, percent: pct });
    }
  }

  const slices = [];

  for (const { fileIdx, percent } of indicesToExtract) {
    if (slices.some(s => s.sliceIndex === fileIdx)) {
      continue;
    }

    const { image } = parsedImages[fileIdx];
    try {
      const pngBuffer = await convertDICOMFrameToPNG(image, 0, targetOrgan);
      const lungBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
      const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
      const boneBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);

      slices.push({
        sliceIndex: fileIdx,
        percent: percent,
        imageBuffer: pngBuffer,
        windows: {
          lung: lungBuffer,
          mediastinum: mediastinumBuffer,
          bone: boneBuffer
        }
      });
    } catch (err) {
      console.warn(`[DICOM Parser] Failed to extract series slice at index ${fileIdx}:`, err.message);
    }
  }

  // Fallback if empty
  if (slices.length === 0) {
    const { image } = parsedImages[0];
    const pngBuffer = await convertDICOMFrameToPNG(image, 0, targetOrgan);
    const lungBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
    const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
    const boneBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);
    
    slices.push({
      sliceIndex: 0,
      percent: 0,
      imageBuffer: pngBuffer,
      windows: {
        lung: lungBuffer,
        mediastinum: mediastinumBuffer,
        bone: boneBuffer
      }
    });
  }

  return slices;
}
