/**
 * MedVision — Gemini Interpretation Service
 * Uses Google AI Studio free API to generate medical image interpretations.
 * Supports dual-view (face + profile) radiography interpretation.
 */

import { GoogleGenAI } from "@google/genai";
import { vault } from "./vault.js";
import { wrapGeminiClient } from "./quota.js";

/**
 * Interpret medical image analysis results using Gemini.
 *
 * @param {Buffer} imageBuffer — Raw image buffer (Frontal view)
 * @param {string} mimeType — Image MIME type (e.g. "image/png")
 * @param {object} classificationResults — Results from BiomedCLIP for frontal view
 * @param {string} apiKey — Google AI Studio API key
 * @param {object} [dicomMetadata] — DICOM metadata for frontal view
 * @param {Buffer} [profileImageBuffer] — Optional raw image buffer (Lateral view)
 * @param {string} [profileMimeType] — Optional profile image MIME type
 * @param {object} [profileClassificationResults] — Optional results from BiomedCLIP for lateral view
 * @param {object} [profileDicomMetadata] — Optional DICOM metadata for lateral view
 * @returns {Promise<{interpretation: string, latency_ms: number, status: string}>}
 */
export async function interpretWithGemini(
  imageBuffer,
  mimeType,
  classificationResults,
  apiKey,
  dicomMetadata = null,
  profileImageBuffer = null,
  profileMimeType = null,
  profileClassificationResults = null,
  profileDicomMetadata = null,
  clinicalContext = null,
  slices = null
) {
  const startTime = Date.now();

  try {
    const ai = wrapGeminiClient(new GoogleGenAI({ apiKey }));

    // Format classification results for the prompt
    const formattedResults = formatResults(classificationResults);
    const formattedProfileResults = profileImageBuffer ? formatResults(profileClassificationResults) : null;

    const prompt = buildPrompt(
      formattedResults,
      dicomMetadata,
      formattedProfileResults,
      profileDicomMetadata,
      clinicalContext,
      slices
    );

    const parts = [
      { text: prompt },
    ];

    if (slices && slices.length > 0) {
      for (const slice of slices) {
        if (slice.windows) {
          parts.push({
            inlineData: {
              mimeType: "image/png",
              data: slice.windows.lung.toString("base64"),
            },
          });
          parts.push({
            inlineData: {
              mimeType: "image/png",
              data: slice.windows.mediastinum.toString("base64"),
            },
          });
          parts.push({
            inlineData: {
              mimeType: "image/png",
              data: slice.windows.bone.toString("base64"),
            },
          });
        } else {
          parts.push({
            inlineData: {
              mimeType: mimeType || "image/png",
              data: slice.imageBuffer.toString("base64"),
            },
          });
        }
      }
    } else {
      // Standard / fallback image
      if (imageBuffer) {
        parts.push({
          inlineData: {
            mimeType: mimeType || "image/png",
            data: imageBuffer.toString("base64"),
          },
        });
      }

      // If profile view is provided, add it as a second image part
      if (profileImageBuffer) {
        parts.push({
          inlineData: {
            mimeType: profileMimeType || "image/png",
            data: profileImageBuffer.toString("base64"),
          },
        });
      }
    }

    let response;
    let selectedModel = "gemini-2.5-flash";
    let modelLabel = "Gemini 2.5 Flash";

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
            console.warn(`[Gemini] Rate limit hit (429/Resource Exhausted). Retrying in ${delay}ms (Attempt ${attempt}/${maxRetries})...`);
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
          {
            role: "user",
            parts: parts,
          },
        ],
        config: {
          systemInstruction: vault.getSecret("GEMINI_SYSTEM_INSTRUCTION") || "Vous êtes le Médecin Chef du service de radiologie et chercheur en imagerie médicale. Votre rôle est d'analyser de manière critique les coupes d'imagerie 3D fournies et de synthétiser les découvertes suspectes identifiées par le balayage automatisé BiomedCLIP. Vous agissez en tant que validateur clinique final : vous devez croiser les anomalies visuelles, les scores de classification du dictionnaire clinique étendu, et les paramètres d'injection de contraste avec le dossier patient FHIR (température, biologie CRP/WBC, antécédents). Rédigez un compte-déroulement diagnostique nuancé, précis et structuré, axé sur la gravité et l'orientation étiologique.",
          temperature: 0.1,
        }
      });
    };

    try {
      console.log(`[Gemini] Attempting primary model: ${selectedModel}...`);
      response = await retryOnRateLimit(() => generate(selectedModel), 3, 1500);
    } catch (primaryErr) {
      const errStr = (primaryErr.message || "").toLowerCase();
      const isUnavailable = errStr.includes("503") || errStr.includes("unavailable") || errStr.includes("demand") || errStr.includes("limit") || errStr.includes("overloaded") || errStr.includes("exhausted");
      
      if (isUnavailable) {
        selectedModel = "gemini-2.0-flash";
        modelLabel = "Gemini 2.0 Flash";
        console.warn(`[Gemini] Primary model ${primaryErr.message.substring(0, 40)}... unavailable. Retrying with fallback: ${selectedModel}...`);
        
        try {
          response = await retryOnRateLimit(() => generate(selectedModel), 3, 1500);
        } catch (secondaryErr) {
          // If fallback model also fails, throw it instead of calling unsupported gemini-1.5-flash
          throw secondaryErr;
        }
      } else {
        throw primaryErr;
      }
    }

    const interpretation = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const latency = Date.now() - startTime;

    console.log(`[Gemini] SUCCESS using ${modelLabel} in ${latency}ms — ${interpretation.length} chars generated`);

    return {
      model: modelLabel,
      interpretation,
      latency_ms: latency,
      status: "success",
    };
  } catch (err) {
    const latency = Date.now() - startTime;
    console.error(`[Gemini] FAILED after ${latency}ms: ${err.message}`);

    let friendlyMessage = err.message;
    try {
      const cleanMsg = err.message.trim();
      if (cleanMsg.startsWith("{") || cleanMsg.startsWith("[")) {
        const parsed = JSON.parse(cleanMsg);
        const apiError = parsed.error || parsed;
        if (apiError.code === 429 || apiError.status === "RESOURCE_EXHAUSTED") {
          friendlyMessage = "Limite de quota de l'API Google Gemini dépassée (429). Veuillez patienter quelques secondes avant de relancer l'analyse.";
        } else if (apiError.code === 403) {
          friendlyMessage = "Clé API Google Gemini invalide ou droits d'accès insuffisants.";
        } else if (apiError.code === 404) {
          friendlyMessage = `Modèle ou ressource introuvable (404) : ${apiError.message}`;
        } else {
          friendlyMessage = apiError.message || friendlyMessage;
        }
      } else {
        const errStr = err.message.toLowerCase();
        if (errStr.includes("quota") || errStr.includes("429") || errStr.includes("limit") || errStr.includes("exhausted") || errStr.includes("resource_exhausted")) {
          friendlyMessage = "Limite de quota de l'API Google Gemini dépassée (429). Veuillez patienter quelques secondes avant de relancer l'analyse.";
        } else if (errStr.includes("key") || errStr.includes("api key") || errStr.includes("auth") || errStr.includes("403")) {
          friendlyMessage = "Clé API Google Gemini invalide ou droits d'accès insuffisants.";
        }
      }
    } catch (e) {
      // Use original message if parsing failed
    }

    return {
      model: "Gemini 2.5 Flash",
      interpretation: null,
      latency_ms: latency,
      status: "error",
      error: friendlyMessage,
    };
  }
}

/**
 * Format classification results into a readable string for the prompt.
 */
function formatResults(classificationResults) {
  if (!classificationResults) {
    return "Classification results unavailable.";
  }
  if (classificationResults.status === "error") {
    return `Classification results unavailable (model error: ${classificationResults.error}).`;
  }

  const lines = [`Model: ${classificationResults.model}`];
  if (classificationResults.results) {
    const sorted = Object.entries(classificationResults.results)
      .sort((a, b) => b[1] - a[1]);

    for (const [label, prob] of sorted) {
      lines.push(`  • ${label}: ${(prob * 100).toFixed(1)}%`);
    }
  }
  return lines.join("\n");
}

/**
 * Build the Gemini prompt for medical image interpretation.
 */
function buildPrompt(formattedResults, dicomMetadata, formattedProfileResults = null, profileDicomMetadata = null, clinicalContext = null, slices = null) {
  const disclaimer = "You are a medical imaging AI research assistant. You are analyzing medical images alongside zero-shot classification results from an AI model (BiomedCLIP).\n\nIMPORTANT: This is for RESEARCH PURPOSES ONLY. Do NOT provide clinical diagnoses or treatment recommendations.\n";
  let prompt = disclaimer;

  if (slices && slices.length > 0) {
    const ctHeaderTemplate = vault.getSecret("GEMINI_PROMPT_CT_HEADER") || 
      "\nIl s'agit d'une acquisition volumétrique 3D (ex: CT Scan) contenant plusieurs coupes.\nNous avons extrait {slicesLength} coupes clés représentatives réparties sur la hauteur de l'organe.\nPour chaque coupe clé, nous présentons 3 fenêtres cliniques distinctes pour maximiser la visibilité des différentes densités tissulaires :\n1. Fenêtre Poumon (WL: -600 / WW: 1500)\n2. Fenêtre Médiastin (WL: 50 / WW: 350)\n3. Fenêtre Os (WL: 350 / WW: 2000)\n\nLes images jointes à cette requête correspondent dans l'ordre aux coupes et fenêtres suivantes :\n";
    prompt += ctHeaderTemplate.replace("{slicesLength}", slices.length);
    
    let imgCounter = 1;
    slices.forEach((slice, idx) => {
      prompt += `- Image ${imgCounter++} : Coupe ${idx + 1} (${slice.percent}% - Index : ${slice.sliceIndex}) - Fenêtre Poumon\n`;
      prompt += `- Image ${imgCounter++} : Coupe ${idx + 1} (${slice.percent}% - Index : ${slice.sliceIndex}) - Fenêtre Médiastin\n`;
      prompt += `- Image ${imgCounter++} : Coupe ${idx + 1} (${slice.percent}% - Index : ${slice.sliceIndex}) - Fenêtre Os\n`;
    });
  } else if (formattedProfileResults) {
    prompt += vault.getSecret("GEMINI_PROMPT_DUAL_HEADER") || 
      "\nThere are TWO views provided for this patient:\n1. **Frontal View (Face)** - First image attached\n2. **Lateral View (Profil)** - Second image attached\n";
  }

  // Clinical Context section (Axe 1)
  if (clinicalContext && Object.keys(clinicalContext).length > 0) {
    prompt += `\n## Patient Clinical Context (Dossier Patient - FHIR format)\n`;
    if (clinicalContext.reasonForExam) prompt += `- Motif de l'examen : ${clinicalContext.reasonForExam}\n`;
    if (clinicalContext.targetOrgan && clinicalContext.targetOrgan !== "none") {
      prompt += `- Organe cible d'intérêt : ${clinicalContext.targetOrgan}\n`;
    }
    if (clinicalContext.temperature) prompt += `- Température corporelle : ${clinicalContext.temperature} °C\n`;
    if (clinicalContext.crp) prompt += `- Taux de protéine C réactive (CRP) : ${clinicalContext.crp} mg/L\n`;
    if (clinicalContext.wbc) prompt += `- Taux de globules blancs (WBC) : ${clinicalContext.wbc} G/L\n`;
    if (clinicalContext.surgicalHistory) prompt += `- Antécédents chirurgicaux thoraciques : ${clinicalContext.surgicalHistory}\n`;
    if (clinicalContext.smokingStatus !== undefined) {
      prompt += `- Tabagisme : ${clinicalContext.smokingStatus ? "Oui" : "Non"}`;
      if (clinicalContext.smokingStatus && clinicalContext.packYears) {
        prompt += ` (${clinicalContext.packYears} paquets/année)`;
      }
      prompt += `\n`;
    }
    if (clinicalContext.contrastStatus) {
      const statusMap = {
        with_injection: "Avec injection",
        no_injection: "Sans injection (Natif)",
        not_specified: "Non spécifié / Non renseigné"
      };
      prompt += `- Injection de produit de contraste (Saisie clinique) : ${statusMap[clinicalContext.contrastStatus] || clinicalContext.contrastStatus}\n`;
      if (clinicalContext.contrastAgentName) {
        prompt += `- Produit de contraste : ${clinicalContext.contrastAgentName}\n`;
      }
    }
  }

  // DICOM Metadata
  prompt += `\n## DICOM Metadata\n`;
  if (dicomMetadata && Object.keys(dicomMetadata).length > 0) {
    if (dicomMetadata.patientName) prompt += `- Patient Name (anonymized/present): ${dicomMetadata.patientName}\n`;
    if (dicomMetadata.patientId) prompt += `- Patient ID: ${dicomMetadata.patientId}\n`;
    if (dicomMetadata.modality) prompt += `- Modality: ${dicomMetadata.modality}\n`;
    if (dicomMetadata.studyDate) prompt += `- Study Date: ${dicomMetadata.studyDate}\n`;
    if (dicomMetadata.studyTime) prompt += `- Study Time: ${dicomMetadata.studyTime}\n`;
    if (dicomMetadata.bodyPart) prompt += `- Body Part Examined: ${dicomMetadata.bodyPart}\n`;
    if (dicomMetadata.dimensions) prompt += `- Image Dimensions: ${dicomMetadata.dimensions}\n`;
    if (dicomMetadata.bitsAllocated) prompt += `- Bits Allocated: ${dicomMetadata.bitsAllocated}\n`;
    if (dicomMetadata.bitsStored) prompt += `- Bits Stored: ${dicomMetadata.bitsStored}\n`;
    if (dicomMetadata.contrastAgent !== undefined) {
      prompt += `- Contrast Agent (DICOM) : ${dicomMetadata.contrastAgent || "Aucun détecté"}\n`;
    }
    if (dicomMetadata.contrastRoute) {
      prompt += `- Contrast Route/Phase (DICOM) : ${dicomMetadata.contrastRoute}\n`;
    }
    if (dicomMetadata.contrastInjected !== undefined) {
      prompt += `- Contrast Injected (DICOM) : ${dicomMetadata.contrastInjected ? "Oui" : "Non"}\n`;
    }
  } else {
    prompt += `No DICOM metadata available.\n`;
  }

  if (slices && slices.length > 0) {
    prompt += `\n## Résultats de classification BiomedCLIP par coupe et Synthèse\n`;
    prompt += `### Scores Agrégés de Synthèse (Maximum et Moyenne) :\n${formattedResults}\n\n`;
    prompt += `### Détail des scores par coupe :\n`;
    slices.forEach((slice, idx) => {
      prompt += `#### Coupe ${idx + 1} (${slice.percent}% - Index ${slice.sliceIndex}) :\n`;
      prompt += `${formatResults(slice.classificationResults)}\n\n`;
    });
  } else {
    prompt += `\n## Frontal View (Face) Classification Results\n${formattedResults}\n`;

    // Profile View section
    if (formattedProfileResults) {
      prompt += `\n## Lateral View (Profil) DICOM Metadata\n`;
      if (profileDicomMetadata && Object.keys(profileDicomMetadata).length > 0) {
        if (profileDicomMetadata.patientName) prompt += `- Patient Name (anonymized/present): ${profileDicomMetadata.patientName}\n`;
        if (profileDicomMetadata.patientId) prompt += `- Patient ID: ${profileDicomMetadata.patientId}\n`;
        if (profileDicomMetadata.modality) prompt += `- Modality: ${profileDicomMetadata.modality}\n`;
        if (profileDicomMetadata.studyDate) prompt += `- Study Date: ${profileDicomMetadata.studyDate}\n`;
        if (profileDicomMetadata.studyTime) prompt += `- Study Time: ${profileDicomMetadata.studyTime}\n`;
        if (profileDicomMetadata.bodyPart) prompt += `- Body Part Examined: ${profileDicomMetadata.bodyPart}\n`;
        if (profileDicomMetadata.dimensions) prompt += `- Image Dimensions: ${profileDicomMetadata.dimensions}\n`;
        if (profileDicomMetadata.bitsAllocated) prompt += `- Bits Allocated: ${profileDicomMetadata.bitsAllocated}\n`;
        if (profileDicomMetadata.bitsStored) prompt += `- Bits Stored: ${profileDicomMetadata.bitsStored}\n`;
      } else {
        prompt += `No DICOM metadata available for Lateral view.\n`;
      }
      prompt += `\n## Lateral View (Profil) Classification Results\n${formattedProfileResults}\n`;
    }
  }

  prompt += `\n## Votre tâche d'analyse\n`;

  if (slices && slices.length > 0) {
    prompt += vault.getSecret("GEMINI_PROMPT_CT_TASK") || "Analysez les coupes de l'acquisition volumétrique 3D fournies et examinez attentivement les résultats de classification BiomedCLIP agrégés et individuels par coupe. Rédigez un rapport structuré contenant les sections suivantes :\n\n1. **Description technique de l'imagerie** : Décrivez brièvement le type d'imagerie (modalité, région anatomique, nombre de coupes et fenêtres analysées, orientation). Indiquez si les métadonnées DICOM sont cohérentes.\n2. **Synthèse et analyse spatiale 3D & Multi-fenêtres** :\n   - Décrivez la distribution spatiale des anomalies observées (haut, milieu, bas, en vous référant aux coupes et fenêtres).\n   - Comparez les observations sur les trois fenêtres (Poumon, Médiastin, Os) pour chaque région suspecte afin d'évaluer la densité tissulaire (ex: opacités verre dépoli en fenêtre Poumon vs absence de calcification en fenêtre Médiastin vs intégrité osseuse en fenêtre Os).\n   - Indiquez si les lésions suspectes sont localisées sur des coupes spécifiques ou si elles s'étendent sur tout le volume.\n3. **Audit critique de la classification (BiomedCLIP)** :\n   - Évaluez rigoureusement les probabilités attribuées par BiomedCLIP (sur les scores agrégés et le détail par coupe).\n   - Déclarez explicitement si vous êtes en **ACCORD** ou en **DÉSACCORD** (partiel ou total) avec la synthèse BiomedCLIP.\n   - Justifiez cliniquement votre position en croisant l'analyse visuelle multi-fenêtres des différentes coupes avec le **contexte clinique du patient** (motif, fièvre, paramètres biologiques CRP/WBC, antécédents, tabagisme).\n4. **Observations cliniques clés** : Listez les signes visuels cliniquement significatifs identifiés sur les différentes coupes clés et fenêtres spécifiques.\n5. **Indice de confiance du relecteur** : Donnez votre propre indice de confiance (Élevé / Modéré / Faible) sur l'analyse 3D de cet examen en justifiant techniquement (nombre et qualité des coupes clés, cohérence clinico-radiologique).\n6. **Limites de l'analyse IA** : Rappelez les limites intrinsèques liées à l'utilisation de l'IA (en particulier sur un échantillonnage de coupes clés et fenêtres vs le volume complet, variations anatomiques, artefacts).";
  } else {
    prompt += vault.getSecret("GEMINI_PROMPT_STD_TASK") || "Analysez l'image (ou les images) médicale(s) fournie(s) et examinez attentivement les résultats de classification BiomedCLIP ci-dessus. Rédigez un rapport structuré contenant les sections suivantes :\n\n1. **Description technique de l'imagerie** : Décrivez brièvement le type d'imagerie (modalité, région anatomique, vue(s)). Indiquez si les métadonnées DICOM sont cohérentes avec l'image.\n2. **Audit critique de la classification (BiomedCLIP)** :\n   - Évaluez rigoureusement les probabilités attribuées par le modèle de classification BiomedCLIP.\n   - Déclarez explicitement si vous êtes en **ACCORD** ou en **DÉSACCORD** (partiel ou total) avec la prédiction principale de BiomedCLIP.\n   - Justifiez cliniquement votre position en vous basant sur l'observation visuelle directe des structures anatomiques de l'image ainsi que sur le **contexte clinique du patient** fourni ci-dessus (motif, biologie, température, antécédents, tabagisme). Croisez systématiquement les anomalies biologiques (telles qu'une CRP ou des globules blancs élevés) ou cliniques (comme de la fièvre) avec les probabilités visuelles de pathologies (comme une pneumonie infectieuse) pour étayer votre raisonnement et affiner le diagnostic différentiel. S'il y a désaccord, expliquez ce qui a pu tromper le classifieur (artefact, mauvaise orientation, etc.) et proposez la piste alternative la plus plausible.\n3. **Observations cliniques clés** : Listez les signes visuels identifiables sur le cliché (opacités pulmonaires, silhouette cardiaque, intégrité osseuse, etc.) en comparant si possible la vue de face et de profil.\n4. **Indice de confiance du relecteur** : Donnez votre propre indice de confiance (Élevé / Modéré / Faible) sur l'ensemble de l'examen en le justifiant techniquement (qualité du cliché, cohérence clinique, présence ou non de la double-vue).\n5. **Limites de l'analyse IA** : Rappelez les incertitudes ou limitations intrinsèques liées à l'analyse d'images par l'IA.";
  }

  prompt += vault.getSecret("GEMINI_PROMPT_FOOTER") || "\n\nFormattez votre rapport en markdown propre. Votre ton doit être purement médical, formel, descriptif et objectif (style compte-rendu de radiologie). Répondez en **Français**.";

  return prompt;
}
