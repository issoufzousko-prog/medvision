/**
 * MedVision — Gemini Interpretation Service
 * Uses Google AI Studio free API to generate medical image interpretations.
 * Supports dual-view (face + profile) radiography interpretation.
 */

import { GoogleGenAI } from "@google/genai";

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
  profileDicomMetadata = null
) {
  const startTime = Date.now();

  try {
    const ai = new GoogleGenAI({ apiKey });

    // Format classification results for the prompt
    const formattedResults = formatResults(classificationResults);
    const formattedProfileResults = profileImageBuffer ? formatResults(profileClassificationResults) : null;

    const prompt = buildPrompt(formattedResults, dicomMetadata, formattedProfileResults, profileDicomMetadata);

    // Convert frontal image buffer to base64
    const base64Image = imageBuffer.toString("base64");

    const parts = [
      { text: prompt },
      {
        inlineData: {
          mimeType: mimeType || "image/png",
          data: base64Image,
        },
      },
    ];

    // If profile view is provided, add it as a second image part
    if (profileImageBuffer) {
      parts.push({
        inlineData: {
          mimeType: profileMimeType || "image/png",
          data: profileImageBuffer.toString("base64"),
        },
      });
    }

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [
        {
          role: "user",
          parts: parts,
        },
      ],
    });

    const interpretation = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const latency = Date.now() - startTime;

    console.log(`[Gemini] SUCCESS in ${latency}ms — ${interpretation.length} chars generated`);

    return {
      model: "Gemini 2.5 Flash",
      interpretation,
      latency_ms: latency,
      status: "success",
    };
  } catch (err) {
    const latency = Date.now() - startTime;
    console.error(`[Gemini] FAILED after ${latency}ms: ${err.message}`);

    return {
      model: "Gemini 2.5 Flash",
      interpretation: null,
      latency_ms: latency,
      status: "error",
      error: err.message,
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
function buildPrompt(formattedResults, dicomMetadata, formattedProfileResults = null, profileDicomMetadata = null) {
  let prompt = `You are a medical imaging AI research assistant. You are analyzing medical images alongside zero-shot classification results from an AI model (BiomedCLIP).

⚠️ IMPORTANT: This is for RESEARCH PURPOSES ONLY. Do NOT provide clinical diagnoses or treatment recommendations.
`;

  if (formattedProfileResults) {
    prompt += `\nThere are TWO views provided for this patient:
1. **Frontal View (Face)** - First image attached
2. **Lateral View (Profil)** - Second image attached\n`;
  }

  // Frontal View section
  prompt += `\n## Frontal View (Face) DICOM Metadata\n`;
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
  } else {
    prompt += `No DICOM metadata available for Frontal view.\n`;
  }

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

  prompt += `
## Your Task
Analyze the medical image(s) and the classification results above. Provide:

1. **Description de l'image** : Briefly describe the type of medical image (modality, body region, view(s)). Mention if both frontal and lateral views are present. Use the DICOM metadata to verify patient tags, modality or study date if present.
2. **Analyse de la classification** : Interpret the classification probabilities. If two views are present, compare the results of the frontal and lateral classifications. Are they consistent with each other and with what you observe visually?
3. **Évaluation de la confiance** : Rate the overall confidence level (High / Medium / Low) based on:
   - How strongly the top labels dominate
   - Whether the image quality is sufficient on both views
4. **Observations clés** : Note any visual findings in the image(s) (such as infiltrates, pleural effusions, cardiomegaly, or fractures) comparing both views.
5. **Limitations** : Mention any caveats about this analysis.

Format your response in clean markdown. Be concise but thorough. Respond in **French**.`;

  return prompt;
}
