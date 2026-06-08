/**
 * MedVision — Image Modality Classifier Service
 * Uses Gemini to determine the type of medical imaging before final analysis.
 */

import { GoogleGenAI } from "@google/genai";
import { wrapGeminiClient } from "./quota.js";

/**
 * Classify the medical image modality and view.
 *
 * @param {Buffer} imageBuffer — Raw image buffer
 * @param {string} mimeType — Image MIME type (e.g. "image/png")
 * @param {string} apiKey — Google AI Studio API key
 * @returns {Promise<{modality: string, view: string, category: string, description: string}>}
 */
export async function classifyModality(imageBuffer, mimeType, apiKey) {
  try {
    const ai = wrapGeminiClient(new GoogleGenAI({ apiKey }));
    const base64Image = imageBuffer.toString("base64");

    const prompt = `Analyze this image and determine the nature of the medical imaging.
    Return a JSON object with the following keys:
    - "modality": A short machine-friendly string representing the modality (e.g. "chest_xray", "mammography", "dermatology", "dental_xray", "brain_mri", "abdominal_ct", etc.).
    - "view": One of: "frontal", "lateral", "axial", "sagittal", "coronal", or "other".
    - "category": One of: "standard_xray" (Radiographies standard), "sectional_imaging" (Scanner, IRM, Échographie), "non_radiological" (Histopathologie, Dermatoscopie, Photo clinique), or "other".
    - "description": A short, clear description of the modality and view in French (e.g. "Mammographie bilatérale", "Radiographie pulmonaire de face").
    - "labels": An array of 8 to 15 precise, clinical English labels relevant to this specific anatomical area and modality, suitable for zero-shot classification by BiomedCLIP. You MUST include a baseline "normal" label. Also, ensure you include both standard anatomical findings (e.g. "pneumonia", "pleural effusion") and high-priority critical conditions (e.g. "COVID-19 pneumonia" for chest X-rays, or "malignant tumor" / "melanoma" for oncology/dermatology) to ensure high diagnostic coverage.

    Be accurate. If the image is not a medical image, set modality: "other", view: "other", category: "other", description: "Image non médicale", and labels: ["normal", "abnormal"].`;

    const retryOnRateLimit = async (fn, maxRetries = 3, baseDelay = 1500) => {
      let attempt = 0;
      while (true) {
        try {
          return await fn();
        } catch (err) {
          attempt++;
          const errStr = (err.message || "").toLowerCase();
          const isRateLimit = errStr.includes("429") || 
                              errStr.includes("quota") || 
                              errStr.includes("limit") || 
                              errStr.includes("exhausted") || 
                              errStr.includes("resource_exhausted") ||
                              err.code === 429 ||
                              err.status === "RESOURCE_EXHAUSTED";
          
          if (isRateLimit && attempt <= maxRetries) {
            const delay = baseDelay * Math.pow(2, attempt - 1);
            console.warn(`[Classifier] Rate limit hit (429/Resource Exhausted). Retrying in ${delay}ms (Attempt ${attempt}/${maxRetries})...`);
            await new Promise(resolve => setTimeout(resolve, delay));
          } else {
            throw err;
          }
        }
      }
    };

    let response;
    let selectedModel = "gemini-2.5-flash";

    try {
      response = await retryOnRateLimit(() => 
        ai.models.generateContent({
          model: selectedModel,
          contents: [
            { text: prompt },
            {
              inlineData: {
                mimeType: mimeType || "image/png",
                data: base64Image,
              },
            },
          ],
          config: {
            responseMimeType: "application/json",
          },
        }),
        3,
        1500
      );
    } catch (primaryErr) {
      const errStr = (primaryErr.message || "").toLowerCase();
      const isUnavailable = errStr.includes("503") || errStr.includes("unavailable") || errStr.includes("demand") || errStr.includes("overloaded") || errStr.includes("exhausted");
      
      if (isUnavailable) {
        selectedModel = "gemini-2.0-flash";
        console.warn(`[Classifier] Primary model ${selectedModel} unavailable due to overload/503. Retrying with fallback: ${selectedModel}...`);
        response = await retryOnRateLimit(() => 
          ai.models.generateContent({
            model: selectedModel,
            contents: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: mimeType || "image/png",
                  data: base64Image,
                },
              },
            ],
            config: {
              responseMimeType: "application/json",
            },
          }),
          3,
          1500
        );
      } else {
        throw primaryErr;
      }
    }

    const text = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const result = JSON.parse(text);

    console.log(`[Classifier] Decided: ${result.modality} (${result.view}) — ${result.description}`);
    console.log(`[Classifier] Generated Labels: ${result.labels?.join(", ")}`);
    
    return {
      modality: result.modality || "other",
      view: result.view || "other",
      category: result.category || "other",
      description: result.description || "Inconnu",
      labels: result.labels && Array.isArray(result.labels) ? result.labels : ["normal", "abnormal"],
    };
  } catch (err) {
    console.error(`[Classifier] FAILED: ${err.message}`);
    return {
      modality: "other",
      view: "other",
      category: "other",
      description: "Erreur lors de la classification de la modalité",
      labels: ["normal", "abnormal"],
      error: err.message,
    };
  }
}

/**
 * Adapt zero-shot classification labels based on contrast agent metadata.
 *
 * @param {string[]} labels — Standard zero-shot labels
 * @param {object} contrastInfo — Contrast metadata (agent, route, injected)
 * @returns {string[]} — Adapted labels
 */
export function adaptLabelsWithContrast(labels, contrastInfo) {
  if (!contrastInfo || !contrastInfo.injected) {
    return labels;
  }

  return labels.map((label) => {
    const lower = label.toLowerCase();
    
    if (lower === "normal" || lower === "abnormal") {
      return label;
    }
    
    const enhanceableTerms = ["tumor", "lesion", "mass", "nodule", "metastasis", "cancer", "cyst", "abscess", "hemangioma"];
    const needsEnhancementSuffix = enhanceableTerms.some(term => lower.includes(term));
    
    if (needsEnhancementSuffix) {
      let suffix = "with contrast enhancement";
      if (contrastInfo.route) {
        const cleanRoute = contrastInfo.route.toLowerCase();
        if (cleanRoute.includes("portal")) {
          suffix = "with portal phase contrast enhancement";
        } else if (cleanRoute.includes("arterial")) {
          suffix = "with arterial phase contrast enhancement";
        } else if (cleanRoute.includes("venous")) {
          suffix = "with venous phase contrast enhancement";
        } else {
          suffix = `with contrast enhancement (${cleanRoute})`;
        }
      }
      return `${label} ${suffix}`;
    }
    
    return label;
  });
}

/**
 * Detect the medical image modality and view.
 * Prioritizes DICOM metadata if present and specific.
 * Falls back to rapid visual analysis via Gemini Flash with a sample slice.
 *
 * @param {object} dicomMetadata — Parsed DICOM metadata (if available)
 * @param {Buffer} sampleSlice — PNG/image buffer of a slice (for visual identification)
 * @param {string} apiKey — Google Gemini API key
 * @returns {Promise<{modality: string, view: string, category: string, description: string}>}
 */
export async function detectImagingModality(dicomMetadata, sampleSlice, apiKey) {
  let mappedModality = null;
  let view = "other";
  let category = "other";
  let description = "Inconnu";

  if (dicomMetadata) {
    const rawModality = (dicomMetadata.modality || "").toUpperCase().trim();
    const rawBodyPart = (dicomMetadata.bodyPart || "").toUpperCase().trim();

    if (rawModality && rawBodyPart) {
      if (rawModality === "CT") {
        category = "sectional_imaging";
        view = "axial";
        
        const hasAbdomen = rawBodyPart.includes("ABDOMEN") || rawBodyPart.includes("PELVIS") || rawBodyPart.includes("ABD") || rawBodyPart.includes("PELV") || rawBodyPart.includes("CAP") || rawBodyPart.includes("WHOLEBODY");
        const hasChest = rawBodyPart.includes("CHEST") || rawBodyPart.includes("THORAX") || rawBodyPart.includes("THO") || rawBodyPart.includes("CAP");
        const hasBrain = rawBodyPart.includes("BRAIN") || rawBodyPart.includes("HEAD") || rawBodyPart.includes("CRANIUM") || rawBodyPart.includes("ENCEPHAL") || rawBodyPart.includes("SKULL");
        const hasSpine = rawBodyPart.includes("SPINE") || rawBodyPart.includes("RACHIS") || rawBodyPart.includes("VERTEBR") || rawBodyPart.includes("CERVICAL") || rawBodyPart.includes("THORACIC") || rawBodyPart.includes("LUMBAR");

        if (hasAbdomen) {
          mappedModality = "abdominal_ct";
          description = "Scanner abdominopelvien";
        } else if (hasChest) {
          mappedModality = "chest_ct";
          description = "Scanner thoracique";
        } else if (hasBrain) {
          mappedModality = "brain_ct";
          description = "Scanner cerebral";
        } else if (hasSpine) {
          mappedModality = "spine_ct";
          description = "Scanner rachidien";
        }
      } else if (rawModality === "MR") {
        category = "sectional_imaging";
        view = "axial";
        
        const hasAbdomen = rawBodyPart.includes("ABDOMEN") || rawBodyPart.includes("PELVIS") || rawBodyPart.includes("ABD") || rawBodyPart.includes("PELV") || rawBodyPart.includes("CAP") || rawBodyPart.includes("WHOLEBODY");
        const hasBrain = rawBodyPart.includes("BRAIN") || rawBodyPart.includes("HEAD") || rawBodyPart.includes("CRANIUM") || rawBodyPart.includes("ENCEPHAL") || rawBodyPart.includes("SKULL");
        const hasSpine = rawBodyPart.includes("SPINE") || rawBodyPart.includes("RACHIS") || rawBodyPart.includes("VERTEBR") || rawBodyPart.includes("CERVICAL") || rawBodyPart.includes("THORACIC") || rawBodyPart.includes("LUMBAR");

        if (hasBrain) {
          mappedModality = "brain_mri";
          description = "IRM cerebrale";
        } else if (hasSpine) {
          mappedModality = "spine_mri";
          description = "IRM rachidienne";
        } else if (hasAbdomen) {
          mappedModality = "abdominal_mri";
          description = "IRM abdominale";
        }
      } else if (rawModality === "MG") {
        mappedModality = "mammography";
        category = "standard_xray";
        view = "frontal";
        description = "Mammographie";
      } else if (rawModality === "DX" || rawModality === "CR") {
        category = "standard_xray";
        view = "frontal";
        
        const hasChest = rawBodyPart.includes("CHEST") || rawBodyPart.includes("THORAX") || rawBodyPart.includes("THO") || rawBodyPart.includes("CAP");
        const hasSpine = rawBodyPart.includes("SPINE") || rawBodyPart.includes("RACHIS") || rawBodyPart.includes("VERTEBR") || rawBodyPart.includes("CERVICAL") || rawBodyPart.includes("THORACIC") || rawBodyPart.includes("LUMBAR");

        if (hasChest) {
          mappedModality = "chest_xray";
          description = "Radiographie thoracique de face";
        } else if (hasSpine) {
          mappedModality = "spine_xray";
          description = "Radiographie du rachis";
        }
      }
    }
  }

  if (mappedModality) {
    console.log(`[Modality Detection] Decided via DICOM tags: ${mappedModality} (${view}) - ${description}`);
    return { modality: mappedModality, view, category, description };
  }

  // Fallback to visual check via Gemini Flash
  if (!sampleSlice) {
    return { modality: "other", view: "other", category: "other", description: "Modalite inconnue (sans image)" };
  }

  try {
    const ai = wrapGeminiClient(new GoogleGenAI({ apiKey }));
    const base64Image = sampleSlice.toString("base64");

    const prompt = `Analyze this medical image slice and determine the nature of the medical imaging.
    Return a JSON object with the following keys:
    - "modality": A short machine-friendly string representing the modality (e.g. "chest_xray", "mammography", "dermatology", "dental_xray", "brain_mri", "abdominal_ct", "chest_ct", "spine_mri", etc.).
    - "view": One of: "frontal", "lateral", "axial", "sagittal", "coronal", or "other".
    - "category": One of: "standard_xray" (Radiographies standard), "sectional_imaging" (Scanner, IRM, Échographie), "non_radiological" (Histopathologie, Dermatoscopie, Photo clinique), or "other".
    - "description": A short, clear description of the modality and view in French (e.g. "Scanner abdominal", "Radiographie pulmonaire de face").
    
    Make sure to return strict JSON.`;

    const retryOnRateLimit = async (fn, maxRetries = 3, baseDelay = 1500) => {
      let attempt = 0;
      while (true) {
        try {
          return await fn();
        } catch (err) {
          attempt++;
          const errStr = (err.message || "").toLowerCase();
          const isRateLimit = errStr.includes("429") || 
                              errStr.includes("quota") || 
                              errStr.includes("limit") || 
                              errStr.includes("exhausted") || 
                              errStr.includes("resource_exhausted") ||
                              err.code === 429 ||
                              err.status === "RESOURCE_EXHAUSTED";
          
          if (isRateLimit && attempt <= maxRetries) {
            const delay = baseDelay * Math.pow(2, attempt - 1);
            console.warn(`[Modality Detection] Rate limit hit (429). Retrying in ${delay}ms (Attempt ${attempt}/${maxRetries})...`);
            await new Promise(resolve => setTimeout(resolve, delay));
          } else {
            throw err;
          }
        }
      }
    };

    let response;
    let selectedModel = "gemini-2.5-flash";

    const generate = async (model) => {
      return await ai.models.generateContent({
        model: model,
        contents: [
          { text: prompt },
          {
            inlineData: {
              mimeType: "image/png",
              data: base64Image,
            },
          },
        ],
        config: {
          responseMimeType: "application/json",
          temperature: 0.1,
        },
      });
    };

    try {
      response = await retryOnRateLimit(() => generate(selectedModel), 3, 1500);
    } catch (err) {
      const errStr = (err.message || "").toLowerCase();
      const isUnavailable = errStr.includes("503") || errStr.includes("unavailable") || errStr.includes("demand") || errStr.includes("overloaded") || errStr.includes("exhausted");
      if (isUnavailable) {
        selectedModel = "gemini-2.0-flash";
        console.warn(`[Modality Detection] Primary model unavailable. Retrying with fallback: ${selectedModel}...`);
        response = await retryOnRateLimit(() => generate(selectedModel), 3, 1500);
      } else {
        throw err;
      }
    }

    let text = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    
    // Clean potential markdown formatting
    text = text.trim();
    if (text.startsWith("```")) {
      const match = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
      if (match) {
        text = match[1].trim();
      }
    }

    let result = {};
    try {
      result = JSON.parse(text);
    } catch (parseErr) {
      console.error(`[Modality Detection] Failed to parse JSON response: ${parseErr.message}. Response was: "${text}"`);
    }

    console.log(`[Modality Detection] Decided via Gemini: ${result.modality} (${result.view}) - ${result.description}`);

    return {
      modality: result.modality || "other",
      view: result.view || "other",
      category: result.category || "other",
      description: result.description || "Inconnu",
    };
  } catch (err) {
    console.error(`[Modality Detection] Modality check failed: ${err.message}`);
    return {
      modality: "other",
      view: "other",
      category: "other",
      description: "Modalite inconnue (erreur)",
    };
  }
}

/**
 * Uses Gemini to generate an exhaustive list of 80-100 diagnostic labels / findings
 * for zero-shot image classification by BiomedCLIP.
 *
 * @param {object} modalityInfo — Modality and anatomical region information
 * @param {object} contrastInfo — Contrast metadata (agent, route, injected)
 * @param {object} clinicalContext — Patient clinical context (reasonForExam, etc.)
 * @param {string} apiKey — Google Gemini API key
 * @returns {Promise<string[]>} — Array of expanded labels
 */
export async function generateExhaustiveLabels(modalityInfo, contrastInfo, clinicalContext, apiKey) {
  const modality = modalityInfo?.modality || "general";
  const desc = modalityInfo?.description || "";
  const reason = clinicalContext?.reasonForExam || "";

  try {
    const ai = wrapGeminiClient(new GoogleGenAI({ apiKey }));
    
    const prompt = `You are a clinical radiologist and expert in zero-shot medical image classification.
    Generate an exhaustive dictionary of 80 to 100 precise, clinically distinct English diagnostic labels/findings for the following imaging modality:
    - Modality: ${modality} (${desc})
    - Contrast Status: ${contrastInfo && contrastInfo.injected ? `Contrast injected (${contrastInfo.agent || "unknown agent"}, ${contrastInfo.route || "unknown phase"})` : "No contrast / Native"}${reason ? `\n    - Clinical Suspicion/Context: "${reason}"` : ""}
    
    RULES:
    1. The output MUST be a strict JSON array of strings. No formatting, markdown code blocks, or explanations.
    2. The array MUST contain between 80 and 100 terms.
    3. The terms must cover a wide spectrum of possible pathologies, anatomical variants, and normal/abnormal findings for this specific modality and anatomical region.
    4. To prevent dilution of the BiomedCLIP softmax distribution, ensure terms are semantically distinct (do not generate multiple near-synonyms like "liver tumor", "liver mass", "hepatic tumor", "hepatic mass"; instead select the 1 or 2 most standard medical terms).
    5. Each term must be in English and concise (1 to 4 words max).
    6. Always include "normal" and "abnormal" as baseline terms.
    7. If contrast is injected, ensure that appropriate pathologically contrast-enhancing terms are present (e.g. "hyperenhancing lesion", "rim-enhancing abscess", "non-enhancing cyst").`;

    const retryOnRateLimit = async (fn, maxRetries = 3, baseDelay = 1500) => {
      let attempt = 0;
      while (true) {
        try {
          return await fn();
        } catch (err) {
          attempt++;
          const errStr = (err.message || "").toLowerCase();
          const isRateLimit = errStr.includes("429") || 
                              errStr.includes("quota") || 
                              errStr.includes("limit") || 
                              errStr.includes("exhausted") || 
                              errStr.includes("resource_exhausted") ||
                              err.code === 429 ||
                              err.status === "RESOURCE_EXHAUSTED";
          
          if (isRateLimit && attempt <= maxRetries) {
            const delay = baseDelay * Math.pow(2, attempt - 1);
            console.warn(`[Hyper-Dictionary] Rate limit hit (429). Retrying in ${delay}ms (Attempt ${attempt}/${maxRetries})...`);
            await new Promise(resolve => setTimeout(resolve, delay));
          } else {
            throw err;
          }
        }
      }
    };

    let response;
    let selectedModel = "gemini-2.5-flash";

    const generate = async (model) => {
      return await ai.models.generateContent({
        model: model,
        contents: [{ text: prompt }],
        config: {
          responseMimeType: "application/json",
          temperature: 0.2,
        },
      });
    };

    try {
      response = await retryOnRateLimit(() => generate(selectedModel), 3, 1500);
    } catch (err) {
      const errStr = (err.message || "").toLowerCase();
      const isUnavailable = errStr.includes("503") || errStr.includes("unavailable") || errStr.includes("demand") || errStr.includes("overloaded") || errStr.includes("exhausted");
      if (isUnavailable) {
        selectedModel = "gemini-2.0-flash";
        console.warn(`[Hyper-Dictionary] Primary model unavailable. Retrying with fallback: ${selectedModel}...`);
        response = await retryOnRateLimit(() => generate(selectedModel), 3, 1500);
      } else {
        throw err;
      }
    }

    let text = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
    
    // Clean potential markdown formatting
    text = text.trim();
    if (text.startsWith("```")) {
      const match = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
      if (match) {
        text = match[1].trim();
      }
    }

    let labels = [];
    try {
      labels = JSON.parse(text);
    } catch (parseErr) {
      console.error(`[Hyper-Dictionary] Failed to parse JSON response: ${parseErr.message}. Response was: "${text}"`);
      labels = ["normal", "abnormal"];
    }
    
    if (Array.isArray(labels) && labels.length > 0) {
      const lowerLabels = labels.map(l => l.toLowerCase());
      if (!lowerLabels.includes("normal")) labels.unshift("normal");
      if (!lowerLabels.includes("abnormal")) labels.push("abnormal");
      
      console.log(`[Hyper-Dictionary] Generated exhaustive dictionary with ${labels.length} terms for ${modality}`);
      return labels;
    }
  } catch (err) {
    console.error(`[Hyper-Dictionary] Generation failed: ${err.message}`);
  }

  return ["normal", "abnormal"];
}


