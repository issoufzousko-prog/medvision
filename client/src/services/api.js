/**
 * MedVision — API Client (Frontend)
 * Communicates with the backend orchestrator via Vite proxy.
 */

// Use relative URL — Vite proxies /api to backend on port 3001
const API_BASE = "";

/**
 * Pre-analyze a medical image to determine its modality and view.
 *
 * @param {File} imageFile — Image file from input/drag-drop
 * @returns {Promise<{modality: string, view: string, category: string, description: string}>}
 */
export async function preAnalyzeImage(imageFile) {
  const formData = new FormData();
  formData.append("image", imageFile);

  const response = await fetch(`${API_BASE}/api/pre-analyze`, {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "Erreur réseau" }));
    throw new Error(error.error || `Erreur HTTP ${response.status}`);
  }

  return response.json();
}

/**
 * Analyze a medical image (or dual frontal + profile views).
 *
 * @param {File} imageFile — Frontal image file from input/drag-drop
 * @param {string[]} labels — Classification labels
 * @param {string|null} preset — Optional preset name
 * @param {function} onProgress — Progress callback
 * @param {File|null} [profileFile] — Optional profile/lateral view image file
 * @returns {Promise<object>} — Analysis results
 */
export async function analyzeImage(imageFile, labels = [], preset = null, onProgress = () => {}, profileFile = null) {
  const formData = new FormData();
  formData.append("image", imageFile);
  
  if (profileFile) {
    formData.append("image_profile", profileFile);
  }

  if (labels.length > 0) {
    formData.append("labels", JSON.stringify(labels));
  }
  if (preset) {
    formData.append("preset", preset);
  }

  onProgress({ stage: "uploading", message: "Envoi des images pour analyse…" });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180_000); // 3 min timeout for dual-analysis

  try {
    const response = await fetch(`${API_BASE}/api/analyze`, {
      method: "POST",
      body: formData,
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: "Erreur réseau" }));
      throw new Error(error.error || `Erreur HTTP ${response.status}`);
    }

    onProgress({ stage: "complete", message: "Analyse terminée" });
    return response.json();
  } catch (err) {
    clearTimeout(timeout);
    if (err.name === "AbortError") {
      throw new Error("L'analyse a pris trop de temps (timeout 3 min). Les modèles sont peut-être en cours de démarrage.");
    }
    throw err;
  }
}

/**
 * Check health status of all services.
 * @returns {Promise<object>}
 */
export async function checkHealth() {
  try {
    const response = await fetch(`${API_BASE}/api/health`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Backend indisponible");
    return response.json();
  } catch {
    return { status: "offline" };
  }
}

/**
 * Get available label presets.
 * @returns {Promise<object>}
 */
export async function getPresets() {
  const response = await fetch(`${API_BASE}/api/presets`);
  if (!response.ok) throw new Error("Impossible de charger les presets");
  return response.json();
}
