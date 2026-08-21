

import { GoogleGenAI } from "@google/genai";
import { wrapGeminiClient } from "./quota.js";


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

    const candidateModels = ["gemini-3.6-flash", "gemini-2.5-flash", "gemini-2.0-flash"];
    let response;
    let lastError = null;

    for (const model of candidateModels) {
      try {
        response = await retryOnRateLimit(() => 
          ai.models.generateContent({
            model: model,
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
          2,
          1000
        );
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        const errStr = (err.message || "").toLowerCase();
        const code = err.code || err.status;
        const isFallback = 
          errStr.includes("404") ||
          errStr.includes("not found") ||
          errStr.includes("no longer available") ||
          errStr.includes("not supported") ||
          errStr.includes("unsupported") ||
          errStr.includes("is not available") ||
          errStr.includes("503") ||
          errStr.includes("unavailable") ||
          errStr.includes("demand") ||
          errStr.includes("overloaded") ||
          errStr.includes("exhausted") ||
          code === 404 ||
          code === 503;

        if (isFallback) {
          console.warn(`[Classifier] Model ${model} failed (${err.message.substring(0, 60)}...). Trying fallback...`);
          continue;
        }
        throw err;
      }
    }

    if (lastError && !response) {
      throw lastError;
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

    const candidateModels = ["gemini-3.6-flash", "gemini-2.5-flash", "gemini-2.0-flash"];
    let response;
    let lastError = null;

    for (const model of candidateModels) {
      try {
        response = await retryOnRateLimit(() => generate(model), 2, 1000);
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        const errStr = (err.message || "").toLowerCase();
        const code = err.code || err.status;
        const isFallback = 
          errStr.includes("404") ||
          errStr.includes("not found") ||
          errStr.includes("no longer available") ||
          errStr.includes("not supported") ||
          errStr.includes("unsupported") ||
          errStr.includes("is not available") ||
          errStr.includes("503") ||
          errStr.includes("unavailable") ||
          errStr.includes("demand") ||
          errStr.includes("overloaded") ||
          errStr.includes("exhausted") ||
          code === 404 ||
          code === 503;

        if (isFallback) {
          console.warn(`[Modality Detection] Model ${model} failed (${err.message.substring(0, 60)}...). Trying fallback...`);
          continue;
        }
        throw err;
      }
    }

    if (lastError && !response) {
      throw lastError;
    }

    let text = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    
    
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

    const candidateModels = ["gemini-3.6-flash", "gemini-2.5-flash", "gemini-2.0-flash"];
    let response;
    let lastError = null;

    for (const model of candidateModels) {
      try {
        response = await retryOnRateLimit(() => generate(model), 2, 1000);
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        const errStr = (err.message || "").toLowerCase();
        const code = err.code || err.status;
        const isFallback = 
          errStr.includes("404") ||
          errStr.includes("not found") ||
          errStr.includes("no longer available") ||
          errStr.includes("not supported") ||
          errStr.includes("unsupported") ||
          errStr.includes("is not available") ||
          errStr.includes("503") ||
          errStr.includes("unavailable") ||
          errStr.includes("demand") ||
          errStr.includes("overloaded") ||
          errStr.includes("exhausted") ||
          code === 404 ||
          code === 503;

        if (isFallback) {
          console.warn(`[Hyper-Dictionary] Model ${model} failed (${err.message.substring(0, 60)}...). Trying fallback...`);
          continue;
        }
        throw err;
      }
    }

    if (lastError && !response) {
      throw lastError;
    }

    let text = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
    
    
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
      labels = [];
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

  const MODALITY_FALLBACK_LABELS = {
    chest_xray: [
      "normal",
      "bacterial pneumonia",
      "viral pneumonia",
      "COVID-19 pneumonia",
      "pulmonary consolidation",
      "ground glass opacities",
      "pleural effusion",
      "cardiomegaly",
      "pneumothorax",
      "atelectasis",
      "interstitial lung disease",
      "lung nodule",
      "lung mass",
      "pulmonary edema",
      "bone fracture"
    ],
    dermatology: [
      "normal skin",
      "benign melanocytic nevus",
      "malignant melanoma",
      "basal cell carcinoma",
      "squamous cell carcinoma",
      "seborrheic keratosis",
      "dermatofibroma",
      "vascular lesion"
    ],
    ophthalmology: [
      "normal retina",
      "diabetic retinopathy",
      "glaucoma",
      "age-related macular degeneration",
      "retinal vein occlusion",
      "cataract"
    ],
    brain_mri: [
      "normal brain",
      "acute ischemic stroke",
      "intracranial hemorrhage",
      "brain tumor",
      "glioma",
      "meningioma",
      "cerebral edema",
      "multiple sclerosis plaque",
      "hydrocephalus"
    ],
    abdominal_ct: [
      "normal abdomen",
      "hepatic lesion",
      "hepatomegaly",
      "renal cyst",
      "renal mass",
      "splenomegaly",
      "cholelithiasis",
      "appendicitis",
      "bowel obstruction",
      "ascites",
      "lymphadenopathy"
    ],
    general: [
      "normal findings",
      "pathological lesion",
      "inflammatory process",
      "tumor or neoplasm",
      "infectious infiltrate",
      "hemorrhage",
      "fracture",
      "edema"
    ]
  };

  return MODALITY_FALLBACK_LABELS[modality] || MODALITY_FALLBACK_LABELS.chest_xray;
}


