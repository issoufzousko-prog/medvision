import {
  hasSession,
  getSessionId,
  performHandshake,
  encryptJSON,
  decryptJSON,
  encryptFile,
  toUrlSafeBase64,
  getRoutes,
} from "./crypto.js";


const API_BASE = "";


function resolveRoute(logicalUrl) {
  if (logicalUrl === "/api/handshake" || logicalUrl === "/api/health") {
    return logicalUrl;
  }
  
  const routes = getRoutes();
  if (!routes) {
    return logicalUrl;
  }
  
  if (logicalUrl.includes("/api/pre-analyze")) {
    return `${API_BASE}${routes.preAnalyze}`;
  }
  if (logicalUrl.includes("/api/analyze")) {
    return `${API_BASE}${routes.analyze}`;
  }
  if (logicalUrl.includes("/api/presets")) {
    return `${API_BASE}${routes.presets}`;
  }
  if (logicalUrl.startsWith("/api/patients/") && logicalUrl.endsWith("/history")) {
    const patientIdParam = logicalUrl.substring("/api/patients/".length, logicalUrl.length - "/history".length);
    return `${API_BASE}${routes.patientHistory.replace("{patientId}", patientIdParam)}`;
  }
  if (logicalUrl.includes("/api/gemini-quota")) {
    return `${API_BASE}${routes.geminiQuota}`;
  }
  if (logicalUrl.includes("/api/about")) {
    return `${API_BASE}${routes.about}`;
  }
  
  return logicalUrl;
}


async function requestSecure(logicalUrl, options = {}) {
  
  if (logicalUrl !== "/api/handshake" && logicalUrl !== "/api/health") {
    if (!hasSession()) {
      await performHandshake();
    }
  }

  
  const url = resolveRoute(logicalUrl);

  const sessionId = getSessionId();
  const headers = { ...options.headers };
  if (sessionId) {
    headers["x-session-id"] = sessionId;
  }

  let body = options.body;

  
  if (body instanceof FormData) {
    const userKey = localStorage.getItem("medvision_gemini_key");
    if (userKey) {
      body.append("gemini_api_key", userKey);
    }
  }

  
  if (body) {
    if (body instanceof FormData) {
      const encryptedForm = new FormData();
      for (const [key, value] of body.entries()) {
        if (value instanceof File || value instanceof Blob) {
          const encryptedBlob = await encryptFile(value);
          encryptedForm.append(key, encryptedBlob, value.name || "file");
        } else if (typeof value === "string") {
          const encryptedField = await encryptJSON(value);
          encryptedForm.append(key, JSON.stringify({
            encrypted: true,
            iv: encryptedField.iv,
            ciphertext: encryptedField.ciphertext,
          }));
        } else {
          encryptedForm.append(key, value);
        }
      }
      body = encryptedForm;
    } else if (typeof body === "object") {
      const encryptedObj = await encryptJSON(body);
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({
        encrypted: true,
        iv: encryptedObj.iv,
        ciphertext: encryptedObj.ciphertext,
      });
    }
  }

  const fetchOptions = {
    ...options,
    headers,
    body,
  };

  let response = await fetch(url, fetchOptions);

  
  if (response.status === 401 && logicalUrl !== "/api/handshake") {
    try {
      const errBody = await response.clone().json();
      if (errBody && errBody.code === "SESSION_EXPIRED") {
        console.warn("[Crypto] Secure session expired. Re-negotiating keys...");
        await performHandshake();
        return requestSecure(logicalUrl, options); 
      }
    } catch (e) {
      
    }
  }

  if (!response.ok) {
    let errorMessage = `Erreur HTTP ${response.status}`;
    try {
      const errBody = await response.clone().json();
      if (errBody && errBody.encrypted) {
        const decrypted = await decryptJSON(errBody.iv, errBody.ciphertext);
        errorMessage = decrypted.details || decrypted.error || errorMessage;
      } else if (errBody && (errBody.error || errBody.details)) {
        errorMessage = errBody.details || errBody.error || errorMessage;
      }
    } catch (e) {
      try {
        const text = await response.text();
        if (text) errorMessage = text;
      } catch {}
    }
    throw new Error(errorMessage);
  }

  const respBody = await response.json();
  if (respBody && respBody.encrypted) {
    const decrypted = await decryptJSON(respBody.iv, respBody.ciphertext);
    return decrypted;
  }

  return respBody;
}


export async function preAnalyzeImage(imageFile) {
  const formData = new FormData();
  formData.append("image", imageFile);

  return requestSecure(`/api/pre-analyze`, {
    method: "POST",
    body: formData,
  });
}


export async function analyzeImage(
  imageFile,
  labels = [],
  preset = null,
  onProgress = () => {},
  profileFile = null,
  clinicalContext = null,
  dicomFile = null,
  dicomProfileFile = null,
  selectedSliceIndices = null
) {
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
  if (clinicalContext) {
    formData.append("clinical_context", JSON.stringify(clinicalContext));
  }
  if (dicomFile) {
    if (Array.isArray(dicomFile)) {
      dicomFile.forEach(f => formData.append("dicom_file", f));
    } else {
      formData.append("dicom_file", dicomFile);
    }
  }
  if (dicomProfileFile) {
    formData.append("dicom_file_profile", dicomProfileFile);
  }
  if (selectedSliceIndices && selectedSliceIndices.length > 0) {
    formData.append("selected_slice_indices", JSON.stringify(selectedSliceIndices));
  }

  onProgress({ stage: "uploading", message: "Envoi des images pour analyse..." });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180_000); 

  try {
    const result = await requestSecure(`/api/analyze`, {
      method: "POST",
      body: formData,
      signal: controller.signal,
    });

    clearTimeout(timeout);
    onProgress({ stage: "complete", message: "Analyse terminee" });
    return result;
  } catch (err) {
    clearTimeout(timeout);
    if (err.name === "AbortError") {
      throw new Error("L'analyse a pris trop de temps (timeout 3 min). Les modeles sont peut-etre en cours de demarrage.");
    }
    throw err;
  }
}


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


export async function getPresets() {
  return requestSecure(`/api/presets`);
}


export async function getPatientHistory(patientId) {
  
  const encryptedParam = await encryptJSON(patientId);
  const jsonStr = JSON.stringify(encryptedParam);

  const encoder = new TextEncoder();
  const bytes = encoder.encode(jsonStr);
  const urlSafeBase64 = toUrlSafeBase64(bytes.buffer);

  return requestSecure(`/api/patients/${urlSafeBase64}/history`);
}


export async function getGeminiQuota() {
  return requestSecure(`/api/gemini-quota`);
}


export async function getAboutManifesto() {
  return requestSecure(`/api/about`);
}
