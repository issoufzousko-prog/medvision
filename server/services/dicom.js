

import daikon from "daikon";
import { createRequire } from "node:module";
const moduleRequire = typeof require !== "undefined" ? require : createRequire(import.meta.url);

let sharp = null;
try {
  sharp = moduleRequire("sharp");
} catch (e) {
  
}


export function isDICOM(buffer) {
  if (!buffer || buffer.length < 132) return false;
  try {
    const magic = buffer.toString("ascii", 128, 132);
    return magic === "DICM";
  } catch {
    return false;
  }
}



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
    
  }
  return null;
}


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


export async function convertDICOMToPNG(buffer) {
  
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const dataView = new DataView(arrayBuffer);

  
  daikon.Parser.verbose = false;

  
  const image = daikon.Series.parseImage(dataView);
  if (!image) {
    throw new Error("Impossible de parser le fichier DICOM.");
  }

  
  const cols = image.getCols();
  const rows = image.getRows();
  if (!cols || !rows) {
    throw new Error(`Dimensions DICOM invalides: ${cols}x${rows}`);
  }

  
  const interpretedData = image.getInterpretedData();
  if (!interpretedData || interpretedData.length === 0) {
    throw new Error("Aucune donnée de pixel trouvée dans le fichier DICOM.");
  }

  
  const numPixels = cols * rows;
  let min = Infinity;
  let max = -Infinity;

  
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
    throw new Error("La conversion de fichiers DICOM en PNG n'est pas disponible car le module natif 'sharp' n'a pas pu etre charge.");
  }
  const pngBuffer = await sharp(buffer8, {
    raw: {
      width: cols,
      height: rows,
      channels: 1, 
    },
  })
    .png()
    .toBuffer();

  
  const safeGet = (fnName) => {
    try {
      if (image[fnName] && typeof image[fnName] === "function") {
        const val = image[fnName]();
        if (val === null || val === undefined) return null;
        if (typeof val === "string") return val.trim();
        return val;
      }
    } catch {
      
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


export function applySimulatedUNetSegmentation(interpretedData, targetOrgan) {
  if (!targetOrgan) return interpretedData;

  const organ = targetOrgan.toLowerCase();
  let minHU = -1000;
  let maxHU = 3000;
  let backgroundVal = -1000; 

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


export async function convertDICOMFrameToPNG(image, frameIndex, targetOrgan = null) {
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

  const numPixels = cols * rows;
  let min = Infinity;
  let max = -Infinity;

  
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
      channels: 1, 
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
      channels: 1, 
    },
  })
    .png()
    .toBuffer();
}


export async function extractDICOMSlices(buffer, sliceIndicesOrCount = 10, targetOrgan = null) {
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const dataView = new DataView(arrayBuffer);

  daikon.Parser.verbose = false;
  const image = daikon.Series.parseImage(dataView);
  if (!image) {
    throw new Error("Impossible de parser le fichier DICOM.");
  }

  const modality = (image.getModality ? image.getModality() : "") || "";
  const isCT = modality.toUpperCase() === "CT";

  const numFrames = image.getNumberOfFrames();
  if (!numFrames || numFrames <= 1) {
    
    const singleSlice = await convertDICOMFrameToPNG(image, 0, targetOrgan);
    let windows = null;
    if (isCT) {
      const lungBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
      const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
      const boneBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);
      windows = {
        lung: lungBuffer,
        mediastinum: mediastinumBuffer,
        bone: boneBuffer
      };
    }
    
    return [{
      sliceIndex: 0,
      percent: 100,
      imageBuffer: singleSlice,
      windows: windows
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
      let windows = null;
      if (isCT) {
        const lungBuffer = await convertDICOMFrameToWindowedPNG(image, frameIdx, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
        const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, frameIdx, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
        const boneBuffer = await convertDICOMFrameToWindowedPNG(image, frameIdx, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);
        windows = {
          lung: lungBuffer,
          mediastinum: mediastinumBuffer,
          bone: boneBuffer
        };
      }

      slices.push({
        sliceIndex: frameIdx,
        percent: percent,
        imageBuffer: pngBuffer,
        windows: windows
      });
    } catch (err) {
      console.warn(`[DICOM Parser] Failed to extract frame ${frameIdx}:`, err.message);
    }
  }

  
  if (slices.length === 0) {
    const pngBuffer = await convertDICOMFrameToPNG(image, 0, targetOrgan);
    let windows = null;
    if (isCT) {
      const lungBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
      const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
      const boneBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);
      windows = {
        lung: lungBuffer,
        mediastinum: mediastinumBuffer,
        bone: boneBuffer
      };
    }
    
    slices.push({
      sliceIndex: 0,
      percent: 0,
      imageBuffer: pngBuffer,
      windows: windows
    });
  }

  return slices;
}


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

  const firstModality = (parsedImages[0]?.image?.getModality ? parsedImages[0].image.getModality() : "") || "";
  const isSeriesCT = firstModality.toUpperCase() === "CT";

  const slices = [];

  for (const { fileIdx, percent } of indicesToExtract) {
    if (slices.some(s => s.sliceIndex === fileIdx)) {
      continue;
    }

    const { image } = parsedImages[fileIdx];
    try {
      const pngBuffer = await convertDICOMFrameToPNG(image, 0, targetOrgan);
      let windows = null;
      if (isSeriesCT) {
        const lungBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
        const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
        const boneBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);
        windows = {
          lung: lungBuffer,
          mediastinum: mediastinumBuffer,
          bone: boneBuffer
        };
      }

      slices.push({
        sliceIndex: fileIdx,
        percent: percent,
        imageBuffer: pngBuffer,
        windows: windows
      });
    } catch (err) {
      console.warn(`[DICOM Parser] Failed to extract series slice at index ${fileIdx}:`, err.message);
    }
  }

  
  if (slices.length === 0) {
    const { image } = parsedImages[0];
    const pngBuffer = await convertDICOMFrameToPNG(image, 0, targetOrgan);
    let windows = null;
    if (isSeriesCT) {
      const lungBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.lung.center, CLINICAL_WINDOWS.lung.width, targetOrgan);
      const mediastinumBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.mediastinum.center, CLINICAL_WINDOWS.mediastinum.width, targetOrgan);
      const boneBuffer = await convertDICOMFrameToWindowedPNG(image, 0, CLINICAL_WINDOWS.bone.center, CLINICAL_WINDOWS.bone.width, targetOrgan);
      windows = {
        lung: lungBuffer,
        mediastinum: mediastinumBuffer,
        bone: boneBuffer
      };
    }
    
    slices.push({
      sliceIndex: 0,
      percent: 0,
      imageBuffer: pngBuffer,
      windows: windows
    });
  }

  return slices;
}
