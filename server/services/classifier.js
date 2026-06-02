/**
 * MedVision — Image Modality Classifier Service
 * Uses Gemini to determine the type of medical imaging before final analysis.
 */

import { GoogleGenAI } from "@google/genai";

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
    const ai = new GoogleGenAI({ apiKey });
    const base64Image = imageBuffer.toString("base64");

    const prompt = `Analyze this image and determine the nature of the medical imaging.
    Return a JSON object with the following keys:
    - "modality": A short machine-friendly string representing the modality (e.g. "chest_xray", "mammography", "dermatology", "dental_xray", "brain_mri", "abdominal_ct", etc.).
    - "view": One of: "frontal", "lateral", "axial", "sagittal", "coronal", or "other".
    - "category": One of: "standard_xray" (Radiographies standard), "sectional_imaging" (Scanner, IRM, Échographie), "non_radiological" (Histopathologie, Dermatoscopie, Photo clinique), or "other".
    - "description": A short, clear description of the modality and view in French (e.g. "Mammographie bilatérale", "Radiographie pulmonaire de face").
    - "labels": An array of 8 to 15 precise, clinical English labels relevant to this specific anatomical area and modality, suitable for zero-shot classification by BiomedCLIP. You MUST include a baseline "normal" label. Also, ensure you include both standard anatomical findings (e.g. "pneumonia", "pleural effusion") and high-priority critical conditions (e.g. "COVID-19 pneumonia" for chest X-rays, or "malignant tumor" / "melanoma" for oncology/dermatology) to ensure high diagnostic coverage.

    Be accurate. If the image is not a medical image, set modality: "other", view: "other", category: "other", description: "Image non médicale", and labels: ["normal", "abnormal"].`;

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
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
    });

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
