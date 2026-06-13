/**
 * MedVision — Backend Orchestrator
 * Express server that receives medical images and routes them
 * to BiomedCLIP (HuggingFace Space) + Gemini (Google AI Studio).
 */

import express from "express";
import cors from "cors";
import multer from "multer";
let sharp = null;
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const moduleRequire = typeof require !== "undefined" ? require : createRequire(import.meta.url);

import { classifyWithBiomedCLIP } from "./services/biomedclip.js";
import { interpretWithGemini } from "./services/gemini.js";
import { aggregateResults } from "./services/aggregator.js";
import { cache } from "./services/cache.js";
import { keepaliveBot } from "./services/keepalive.js";
import { isDICOM, convertDICOMToPNG, parseDICOMMetadata, extractDICOMSlices, extractDICOMSlicesFromSeries } from "./services/dicom.js";
import daikon from "daikon";
import { classifyModality, detectImagingModality, generateExhaustiveLabels, adaptLabelsWithContrast } from "./services/classifier.js";
import { saveScanResult, getPatientHistory } from "./services/storage.js";

import { vault } from "./services/vault.js";
import { handleHandshake, encryptData } from "./services/crypto.js";
import { decryptPayloadMiddleware } from "./middlewares/decryption.js";
import { quotaService } from "./services/quota.js";
import { getDecryptedManifesto } from "./services/aboutManifesto.js";
import { HF_TOKEN as FALLBACK_HF_TOKEN, BIOMEDCLIP_SPACE as FALLBACK_BIOMEDCLIP_SPACE } from "./services/hfSecrets.js";

import dotenv from "dotenv";
import readline from "node:readline";

function pauseAndExit(code = 1) {
  const isPackaged = typeof process.pkg !== "undefined";
  if (isPackaged && process.stdout.isTTY) {
    console.log("\nAppuyez sur Entree pour fermer...");
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    rl.question("", () => {
      rl.close();
      process.exit(code);
    });
  } else {
    process.exit(code);
  }
}

async function start() {
  try {
    sharp = moduleRequire("sharp");
  } catch (e) {
    console.warn("[Attention] Le module natif 'sharp' n'a pas pu etre charge. Le redimensionnement automatique des images est desactive.");
  }

  const commandArg = process.argv[2];
  if (commandArg && ["encrypt", "verify", "rotate", "migrate", "fingerprint", "status"].includes(commandArg)) {
    try {
      const { runCli } = await import("./vault-cli.js");
      await runCli(commandArg);
      process.exit(0);
    } catch (err) {
      console.error("[Erreur CLI]", err.message);
      process.exit(1);
    }
  }

  // ── Coffre-Fort Cryptographique ───────────────────────────────────────────────
  // Initialisation du coffre-fort — déchiffre vault.enc avec l'empreinte machine.
  // Si vault.enc n'existe pas, tente de lire .env en mode dégradé (rétrocompatibilité).
  try {
    if (vault.exists()) {
      vault.initialize();
    } else {
      // Fallback: try .env for backward compatibility during migration
      console.warn("[Vault] [Attention] vault.enc introuvable — tentative de lecture .env (mode dégradé)");
      console.warn("[Vault]    -> Exécutez 'node vault-cli.js encrypt' pour sécuriser vos clés");
      
      dotenv.config();
    }
  } catch (err) {
    console.warn(`[Attention] Échec d'initialisation du coffre-fort: ${err.message}`);
    console.warn("   -> Basculement sur .env en mode dégradé...");
    try {
      dotenv.config();
      console.warn("[Vault] [Succes] .env chargé avec succès (mode dégradé)");
    } catch (envErr) {
      console.error("[Erreur] Impossible de charger .env non plus:", envErr.message);
      console.error("   -> Exécutez: node vault-cli.js encrypt");
      pauseAndExit(1);
    }
  }

// ── Config ────────────────────────────────────────────────────────────────────
// Secrets are loaded from the vault (or .env fallback)
// Track whether vault was actually initialized successfully
let vaultReady = false;
try {
  if (vault.exists()) {
    vault.getSecret("PORT"); // Test if vault is usable
    vaultReady = true;
  }
} catch { vaultReady = false; }

const PORT = (vaultReady ? vault.getSecret("PORT") : process.env.PORT) || 3001;
const HF_TOKEN = (vaultReady ? vault.getSecret("HF_TOKEN") : process.env.HF_TOKEN) || FALLBACK_HF_TOKEN;
const FALLBACK_GEMINI_API_KEY = vaultReady ? vault.getSecret("GEMINI_API_KEY") : process.env.GEMINI_API_KEY;
const BIOMEDCLIP_SPACE = (vaultReady ? vault.getSecret("BIOMEDCLIP_SPACE") : process.env.BIOMEDCLIP_SPACE) || FALLBACK_BIOMEDCLIP_SPACE;

  // Validate required secrets
  const missing = [];
  if (!HF_TOKEN) missing.push("HF_TOKEN");
  if (!BIOMEDCLIP_SPACE) missing.push("BIOMEDCLIP_SPACE");
  if (missing.length > 0) {
    console.error(`[Erreur] Secrets manquants: ${missing.join(", ")}`);
    console.error("   -> Vérifiez vault.enc ou .env");
    pauseAndExit(1);
  }

// ── Express Setup ─────────────────────────────────────────────────────────────
const app = express();
app.use(cors({ origin: ["http://localhost:5173", "http://localhost:5174", "http://localhost:3001"] }));
app.use(express.json());

// Multer: accept single image upload or DICOM file, max 20MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = file.originalname.toLowerCase();
    const allowedExtensions = [".dcm", ".dicom", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff"];
    const isAllowedExt = allowedExtensions.some(suffix => ext.endsWith(suffix));
    if (
      file.mimetype.startsWith("image/") ||
      file.mimetype === "application/dicom" ||
      file.mimetype === "application/octet-stream" ||
      isAllowedExt
    ) {
      cb(null, true);
    } else {
      cb(new Error("Seules les images (PNG, JPEG...) et fichiers DICOM (.dcm) sont acceptés"), false);
    }
  },
});

// Configure Multer for dual-view uploads (frontal + lateral profile + raw DICOM files)
const uploadFields = upload.fields([
  { name: "image", maxCount: 1 },
  { name: "image_profile", maxCount: 1 },
  { name: "dicom_file", maxCount: 1000 },
  { name: "dicom_file_profile", maxCount: 1 }
]);

// ── Default Medical Labels ────────────────────────────────────────────────────
const DEFAULT_LABELS = [
  "normal",
  "bacterial pneumonia",
  "viral pneumonia",
  "COVID-19 pneumonia",
  "pleural effusion",
  "cardiomegaly",
  "pneumothorax",
  "atelectasis",
  "lung nodule",
  "lung mass",
  "bone fracture",
];

const LABEL_PRESETS = {
  chest_xray: [
    "normal",
    "bacterial pneumonia",
    "viral pneumonia",
    "COVID-19 pneumonia",
    "pleural effusion",
    "cardiomegaly",
    "pneumothorax",
    "atelectasis",
    "lung nodule",
    "lung mass",
    "bone fracture",
  ],
  dermatology: ["benign", "malignant", "melanoma", "basal cell carcinoma", "dermatofibroma", "nevus", "vascular lesion"],
  ophthalmology: ["normal", "diabetic retinopathy", "glaucoma", "age-related macular degeneration", "cataract"],
  general: ["normal", "abnormal"],
};

/**
 * Selects a subset of key slices from a dense set based on pathological suspicion
 * while enforcing Z-axis spacing constraint to cover the lesion's Z-axis span.
 */
function selectKeySlices(denseSlices, labels, limit = 5) {
  denseSlices.sort((a, b) => a.sliceIndex - b.sliceIndex);
  if (denseSlices.length <= limit) return denseSlices;

  const abnormalLabels = labels.filter(l => l.toLowerCase() !== "normal" && l.toLowerCase() !== "abnormal");
  const targetLabels = abnormalLabels.length > 0 ? abnormalLabels : labels;

  denseSlices.forEach(slice => {
    let maxSuspicion = 0;
    if (slice.classificationResults && slice.classificationResults.status === "success" && slice.classificationResults.results) {
      targetLabels.forEach(lbl => {
        const prob = slice.classificationResults.results[lbl] || 0;
        if (prob > maxSuspicion) maxSuspicion = prob;
      });
    }
    slice.suspicionScore = maxSuspicion;
  });

  const selected = [];
  const candidates = [...denseSlices].sort((a, b) => b.suspicionScore - a.suspicionScore);
  const minIndexDistance = Math.max(1, Math.floor(denseSlices.length / (limit * 1.5)));

  for (const cand of candidates) {
    if (selected.length >= limit) break;
    const candIdx = denseSlices.findIndex(s => s.sliceIndex === cand.sliceIndex);
    const tooClose = selected.some(sel => {
      const selIdx = denseSlices.findIndex(s => s.sliceIndex === sel.sliceIndex);
      return Math.abs(candIdx - selIdx) < minIndexDistance;
    });
    if (!tooClose) {
      selected.push(cand);
    }
  }

  if (selected.length < limit) {
    for (const cand of candidates) {
      if (selected.length >= limit) break;
      if (!selected.some(s => s.sliceIndex === cand.sliceIndex)) {
        selected.push(cand);
      }
    }
  }

  selected.sort((a, b) => a.sliceIndex - b.sliceIndex);
  return selected;
}

// ── Routes ────────────────────────────────────────────────────────────────────

/**
 * POST /api/handshake
 * Initiates ECDH P-256 key exchange to establish a secure session key.
 * Sends the encrypted routing table for dynamic route discovery.
 */
app.post((vaultReady ? vault.getSecret("ROUTE_HANDSHAKE") : process.env.ROUTE_HANDSHAKE) || "/api/handshake", (req, res) => {
  try {
    const { clientPublicKey } = req.body;
    if (!clientPublicKey) {
      return res.status(400).json({ error: "Missing clientPublicKey payload" });
    }
    const handshakeResult = handleHandshake(clientPublicKey);
    const { sessionId, serverPublicKey } = handshakeResult;

    // Build the dynamic routing table to expose to the client
    const clientRoutes = {
      preAnalyze: (vaultReady ? vault.getSecret("ROUTE_PRE_ANALYZE") : process.env.ROUTE_PRE_ANALYZE) || "/api/pre-analyze",
      analyze: (vaultReady ? vault.getSecret("ROUTE_ANALYZE") : process.env.ROUTE_ANALYZE) || "/api/analyze",
      presets: (vaultReady ? vault.getSecret("ROUTE_PRESETS") : process.env.ROUTE_PRESETS) || "/api/presets",
      patientHistory: (vaultReady ? vault.getSecret("ROUTE_PATIENT_HISTORY") : process.env.ROUTE_PATIENT_HISTORY) || "/api/patients/{patientId}/history",
      geminiQuota: "/api/gemini-quota",
      about: (vaultReady ? vault.getSecret("ROUTE_ABOUT") : process.env.ROUTE_ABOUT) || "/api/about",
    };

    // Encrypt routing table with the session key
    const encryptedRoutes = encryptData(sessionId, Buffer.from(JSON.stringify(clientRoutes), "utf-8"));

    res.json({
      sessionId,
      serverPublicKey,
      routes: encryptedRoutes
    });
  } catch (err) {
    console.error("[Server] Handshake route error:", err.message);
    res.status(500).json({ error: "Secure handshake failed", details: err.message });
  }
});

/**
 * POST /api/pre-analyze
 * Categorizes the medical imaging modality and view using Gemini before full analysis.
 */
app.post((vaultReady ? vault.getSecret("ROUTE_PRE_ANALYZE") : process.env.ROUTE_PRE_ANALYZE) || "/api/pre-analyze", upload.single("image"), decryptPayloadMiddleware, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No image file provided" });
    }

    let imageBuffer = req.file.buffer;
    let mimeType = req.file.mimetype;
    let dicomMetadata = null;

    if (isDICOM(req.file.buffer) || req.file.originalname.toLowerCase().endsWith(".dcm") || req.file.originalname.toLowerCase().endsWith(".dicom")) {
      try {
        const dicom = await convertDICOMToPNG(req.file.buffer);
        imageBuffer = dicom.imageBuffer;
        mimeType = dicom.mimeType;
        dicomMetadata = dicom.metadata;
      } catch (err) {
        return res.status(400).json({ error: "Format DICOM de pre-analyse invalide", details: err.message });
      }
    }

    const activeGeminiKey = req.body.gemini_api_key || FALLBACK_GEMINI_API_KEY;
    if (!activeGeminiKey) {
      return res.status(400).json({ error: "Clé API Gemini manquante. Veuillez configurer votre clé dans l'application." });
    }

    console.log(`[Server] Pre-analyzing modality for ${req.file.originalname}...`);
    const modalityInfo = await detectImagingModality(dicomMetadata, imageBuffer, activeGeminiKey);
    
    const contrastInfo = dicomMetadata ? {
      agent: dicomMetadata.contrastAgent,
      route: dicomMetadata.contrastRoute,
      injected: dicomMetadata.contrastInjected
    } : null;

    console.log("[Server] Generating pre-analysis clinical hyper-dictionary...");
    const labels = await generateExhaustiveLabels(modalityInfo, contrastInfo, null, activeGeminiKey);

    const classification = {
      ...modalityInfo,
      labels,
      dicom: dicomMetadata
    };

    res.json(classification);
  } catch (err) {
    console.error(`[Server] Pre-analysis error: ${err.message}`);
    res.status(500).json({ error: "Internal server error", details: err.message });
  }
});

/**
 * POST /api/analyze
 * Main analysis endpoint. Receives up to two images (frontal + profile) + optional labels,
 * calls BiomedCLIP and Gemini, returns combined results.
 */
app.post((vaultReady ? vault.getSecret("ROUTE_ANALYZE") : process.env.ROUTE_ANALYZE) || "/api/analyze", uploadFields, decryptPayloadMiddleware, async (req, res) => {
  try {
    const activeGeminiKey = req.body.gemini_api_key || FALLBACK_GEMINI_API_KEY;
    if (!activeGeminiKey) {
      return res.status(400).json({ error: "Clé API Gemini manquante. Veuillez configurer votre clé dans l'application." });
    }

    const mainFile = req.files?.["image"]?.[0];
    const profileFile = req.files?.["image_profile"]?.[0];
    const dicomFile = req.files?.["dicom_file"]?.[0];
    const dicomFileProfile = req.files?.["dicom_file_profile"]?.[0];

    if (!mainFile) {
      return res.status(400).json({ error: "No primary image file provided" });
    }

    // Parse labels from request or use defaults (Priority: explicit labels from client > preset > default labels)
    let labels = null;
    if (req.body.labels) {
      try {
        labels = JSON.parse(req.body.labels);
      } catch {
        labels = req.body.labels.split(",").map((l) => l.trim()).filter(Boolean);
      }
    }

    if (!labels || labels.length === 0) {
      if (req.body.preset && LABEL_PRESETS[req.body.preset]) {
        labels = LABEL_PRESETS[req.body.preset];
      } else {
        labels = DEFAULT_LABELS;
      }
    }

    let clinicalContext = null;
    if (req.body.clinical_context) {
      try {
        clinicalContext = JSON.parse(req.body.clinical_context);
      } catch (e) {
        console.warn(`[Server] Failed to parse clinical_context: ${e.message}`);
      }
    }

    console.log(`\n${"═".repeat(60)}`);
    console.log(`📸 NEW ANALYSIS — Primary: ${mainFile.originalname} (${(mainFile.size / 1024).toFixed(0)} KB)`);
    if (profileFile) {
      console.log(`📸 Profile: ${profileFile.originalname} (${(profileFile.size / 1024).toFixed(0)} KB)`);
    }
    console.log(`🏷️  Labels: ${labels.join(", ")}`);
    if (clinicalContext) {
      console.log(`📋 Clinical Context:`, JSON.stringify(clinicalContext));
    }
    console.log(`${"═".repeat(60)}`);

    // ── Handle Primary file ──
    let imageBuffer = mainFile.buffer;
    let mimeType = mainFile.mimetype;
    let dicomMetadata = null;
    let isDicomFile = false;

    if (dicomFile) {
      console.log("[Server] Using primary client-rendered PNG with raw DICOM metadata...");
      dicomMetadata = parseDICOMMetadata(dicomFile.buffer);
      isDicomFile = true;
    } else if (isDICOM(mainFile.buffer) || mainFile.originalname.toLowerCase().endsWith(".dcm") || mainFile.originalname.toLowerCase().endsWith(".dicom")) {
      try {
        console.log("[Server] Parsing primary DICOM file...");
        const dicom = await convertDICOMToPNG(mainFile.buffer);
        imageBuffer = dicom.imageBuffer;
        mimeType = dicom.mimeType;
        dicomMetadata = dicom.metadata;
        isDicomFile = true;
      } catch (err) {
        console.error(`[Server] Primary DICOM conversion failed: ${err.message}`);
        return res.status(400).json({ error: "Format DICOM de face invalide ou corrompu", details: err.message });
      }
    }

    if (sharp && (!isDicomFile || dicomFile)) {
      try {
        const metadata = await sharp(imageBuffer).metadata();
        if (metadata.width > 1024 || metadata.height > 1024) {
          imageBuffer = await sharp(imageBuffer)
              .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
              .png()
              .toBuffer();
          mimeType = "image/png";
        }
      } catch (e) {
        console.warn(`[Server] Primary Sharp resize skipped: ${e.message}`);
      }
    }

    // ── Detect Imaging Modality ──
    let modalityInfo = null;
    try {
      modalityInfo = await detectImagingModality(dicomMetadata, imageBuffer, activeGeminiKey);
      console.log(`[Server] Detected modality: ${modalityInfo.modality} (${modalityInfo.description})`);
    } catch (err) {
      console.warn(`[Server] Modality detection failed: ${err.message}`);
      modalityInfo = { modality: "other", view: "other", category: "other", description: "Inconnu" };
    }

    // ── Generate/Select Labels ──
    let isDefaultOrEmpty = !req.body.labels;
    if (req.body.labels) {
      try {
        const parsed = JSON.parse(req.body.labels);
        if (parsed.length === 2 && parsed.includes("normal") && parsed.includes("abnormal")) {
          isDefaultOrEmpty = true;
        }
      } catch (e) {}
    }

    if (isDefaultOrEmpty) {
      try {
        const contrastInfo = dicomMetadata ? {
          agent: dicomMetadata.contrastAgent,
          route: dicomMetadata.contrastRoute,
          injected: dicomMetadata.contrastInjected
        } : (clinicalContext ? {
          agent: clinicalContext.contrastAgentName,
          route: null,
          injected: clinicalContext.contrastStatus === "with_injection"
        } : null);

        console.log("[Server] Generating clinical hyper-dictionary labels...");
        const expanded = await generateExhaustiveLabels(modalityInfo, contrastInfo, clinicalContext, activeGeminiKey);
        if (expanded && expanded.length > 0) {
          labels = expanded;
          console.log(`[Server] Exhaustive dictionary generated with ${labels.length} terms`);
        }
      } catch (err) {
        console.warn(`[Server] Exhaustive label generation failed: ${err.message}`);
      }
    } else {
      if (dicomMetadata) {
        labels = adaptLabelsWithContrast(labels, {
          agent: dicomMetadata.contrastAgent,
          route: dicomMetadata.contrastRoute,
          injected: dicomMetadata.contrastInjected
        });
        console.log(`[Server] Contrast-adapted custom labels: ${labels.join(", ")}`);
      }
    }

    // ── Handle Profile file ──
    let profileImageBuffer = null;
    let profileMimeType = null;
    let profileDicomMetadata = null;
    let isProfileDicomFile = false;

    if (profileFile) {
      profileImageBuffer = profileFile.buffer;
      profileMimeType = profileFile.mimetype;

      if (dicomFileProfile) {
        console.log("[Server] Using profile client-rendered PNG with raw DICOM metadata...");
        profileDicomMetadata = parseDICOMMetadata(dicomFileProfile.buffer);
        isProfileDicomFile = true;
      } else if (isDICOM(profileFile.buffer) || profileFile.originalname.toLowerCase().endsWith(".dcm") || profileFile.originalname.toLowerCase().endsWith(".dicom")) {
        try {
          console.log("[Server] Parsing profile DICOM file...");
          const dicom = await convertDICOMToPNG(profileFile.buffer);
          profileImageBuffer = dicom.imageBuffer;
          profileMimeType = dicom.mimeType;
          profileDicomMetadata = dicom.metadata;
          isProfileDicomFile = true;
        } catch (err) {
          console.error(`[Server] Profile DICOM conversion failed: ${err.message}`);
          return res.status(400).json({ error: "Format DICOM de profil invalide ou corrompu", details: err.message });
        }
      }

      if (sharp && (!isProfileDicomFile || dicomFileProfile)) {
        try {
          const metadata = await sharp(profileImageBuffer).metadata();
          if (metadata.width > 1024 || metadata.height > 1024) {
            profileImageBuffer = await sharp(profileImageBuffer)
                .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
                .png()
                .toBuffer();
            profileMimeType = "image/png";
          }
        } catch (e) {
          console.warn(`[Server] Profile Sharp resize skipped: ${e.message}`);
        }
      }
    }

    // ── Labels are already processed and contrast-adapted early ──

    // ── Check Cache (using converted/optimized buffers) ──
    const cached = cache.get(imageBuffer, labels, profileImageBuffer, clinicalContext);
    if (cached) {
      console.log("[Server] Returning CACHED result");
      return res.json({ ...cached, cached: true });
    }

    // ── Check if Multi-frame DICOM or Series of Files for Slice Sampling ──
    let slices = null;
    const dicomFiles = req.files?.["dicom_file"];
    const targetOrgan = clinicalContext?.targetOrgan || null;

    let manualSliceIndices = null;
    if (req.body.selected_slice_indices) {
      try {
        manualSliceIndices = JSON.parse(req.body.selected_slice_indices);
      } catch (err) {
        if (typeof req.body.selected_slice_indices === "string") {
          manualSliceIndices = req.body.selected_slice_indices.split(",").map(Number).filter(n => !isNaN(n));
        }
      }
    }

    const hasManualSlices = Array.isArray(manualSliceIndices) && manualSliceIndices.length > 0;
    const sliceExtractionInput = hasManualSlices ? manualSliceIndices : 15;

    if (dicomFiles && dicomFiles.length > 0) {
      try {
        if (dicomFiles.length === 1) {
          const singleDicom = dicomFiles[0];
          const arrayBuffer = singleDicom.buffer.buffer.slice(singleDicom.buffer.byteOffset, singleDicom.buffer.byteOffset + singleDicom.buffer.byteLength);
          const dataView = new DataView(arrayBuffer);
          daikon.Parser.verbose = false;
          const parsedImage = daikon.Series.parseImage(dataView);
          
          let numFrames = 1;
          if (parsedImage && typeof parsedImage.getNumberOfFrames === "function") {
            numFrames = parsedImage.getNumberOfFrames() || 1;
          }

          if (numFrames > 1) {
            console.log(`[Server] Multi-frame DICOM detected (${numFrames} frames). Extracting ${hasManualSlices ? "manual" : "15 dense"} slices...`);
            slices = await extractDICOMSlices(singleDicom.buffer, sliceExtractionInput, targetOrgan);
          } else {
            console.log(`[Server] Single-frame DICOM file detected. Extracting clinical windows...`);
            slices = await extractDICOMSlices(singleDicom.buffer, sliceExtractionInput, targetOrgan);
          }
        } else {
          console.log(`[Server] Multi-file DICOM series detected (${dicomFiles.length} files). Extracting ${hasManualSlices ? "manual" : "15 dense"} slices...`);
          slices = await extractDICOMSlicesFromSeries(dicomFiles, sliceExtractionInput, targetOrgan);
        }
      } catch (err) {
        console.warn("[Server] Failed to check for multi-frame DICOM / series / extract slices:", err.message);
      }
    } else if (mainFile && (isDICOM(mainFile.buffer) || mainFile.originalname.toLowerCase().endsWith(".dcm") || mainFile.originalname.toLowerCase().endsWith(".dicom"))) {
      try {
        const arrayBuffer = mainFile.buffer.buffer.slice(mainFile.buffer.byteOffset, mainFile.buffer.byteOffset + mainFile.buffer.byteLength);
        const dataView = new DataView(arrayBuffer);
        daikon.Parser.verbose = false;
        const parsedImage = daikon.Series.parseImage(dataView);
        let numFrames = 1;
        if (parsedImage && typeof parsedImage.getNumberOfFrames === "function") {
          numFrames = parsedImage.getNumberOfFrames() || 1;
        }
        console.log(`[Server] Raw DICOM file parsed directly (${numFrames} frames). Extracting ${hasManualSlices ? "manual" : "15 dense"} slices...`);
        slices = await extractDICOMSlices(mainFile.buffer, sliceExtractionInput, targetOrgan);
      } catch (err) {
        console.warn("[Server] Failed to extract slices from mainFile DICOM:", err.message);
      }
    }

    // ── Run BiomedCLIP + Gemini in Parallel ──
    const startTime = Date.now();

    let biomedclipResult = null;
    let biomedclipProfileResult = null;
    let sliceOutputs = [];

    if (slices && slices.length > 0) {
      console.log(`[Server] Running BiomedCLIP in parallel on ${slices.length} slices...`);
      const slicePromises = slices.map(slice =>
        classifyWithBiomedCLIP(slice.imageBuffer, labels, BIOMEDCLIP_SPACE, HF_TOKEN)
      );

      let biomedclipProfilePromise = Promise.resolve(null);
      if (profileImageBuffer) {
        biomedclipProfilePromise = classifyWithBiomedCLIP(
          profileImageBuffer, labels, BIOMEDCLIP_SPACE, HF_TOKEN
        );
      }

      const results = await Promise.all([
        Promise.all(slicePromises),
        biomedclipProfilePromise
      ]);

      sliceOutputs = results[0];
      biomedclipProfileResult = results[1];

      // Attach results to slices
      slices.forEach((slice, idx) => {
        slice.classificationResults = sliceOutputs[idx];
      });

      // ── Phase 3: Spatial Filtering & Z-axis Peak Detection ──
      if (!hasManualSlices && slices.length > 5) {
        console.log(`[Server] Filtering ${slices.length} scanned slices down to 5 key slices via Z-axis Peak Detection...`);
        slices = selectKeySlices(slices, labels, 5);
        sliceOutputs = slices.map(s => s.classificationResults);
      }

      // Aggregate probabilities (Max & Mean)
      const maxResults = {};
      const meanResults = {};

      labels.forEach(label => {
        let maxVal = 0;
        let sumVal = 0;
        let count = 0;

        sliceOutputs.forEach(out => {
          if (out.status === "success" && out.results && out.results[label] !== undefined) {
            const val = out.results[label];
            if (val > maxVal) maxVal = val;
            sumVal += val;
            count++;
          }
        });

        maxResults[label] = maxVal;
        meanResults[label] = count > 0 ? sumVal / count : 0;
      });

      biomedclipResult = {
        model: "BiomedCLIP",
        status: sliceOutputs.every(o => o.status === "success") ? "success" : (sliceOutputs.some(o => o.status === "success") ? "partial_success" : "error"),
        results: maxResults, // Use max as main to avoid false negatives in UI
        aggregated: {
          max: maxResults,
          mean: meanResults
        },
        slices: slices.map((slice, idx) => ({
          sliceIndex: slice.sliceIndex,
          percent: slice.percent,
          status: sliceOutputs[idx].status,
          results: sliceOutputs[idx].results,
          error: sliceOutputs[idx].error,
          image: `data:image/png;base64,${slice.imageBuffer.toString("base64")}`,
          windows: slice.windows ? {
            lung: `data:image/png;base64,${slice.windows.lung.toString("base64")}`,
            mediastinum: `data:image/png;base64,${slice.windows.mediastinum.toString("base64")}`,
            bone: `data:image/png;base64,${slice.windows.bone.toString("base64")}`
          } : null
        })),
        latency_ms: sliceOutputs.reduce((acc, o) => acc + (o.latency_ms || 0), 0) / sliceOutputs.length
      };
    } else {
      // Standard single image flow
      const biomedclipPromise = classifyWithBiomedCLIP(
        imageBuffer, labels, BIOMEDCLIP_SPACE, HF_TOKEN
      );

      let biomedclipProfilePromise = Promise.resolve(null);
      if (profileImageBuffer) {
        biomedclipProfilePromise = classifyWithBiomedCLIP(
          profileImageBuffer, labels, BIOMEDCLIP_SPACE, HF_TOKEN
        );
      }

      const [res1, res2] = await Promise.all([
        biomedclipPromise,
        biomedclipProfilePromise
      ]);

      biomedclipResult = res1;
      biomedclipProfileResult = res2;
    }

    // Start Gemini interpretation with classifications, DICOM metadata, clinical context, and slices
    const geminiResult = await interpretWithGemini(
      imageBuffer,
      mimeType,
      biomedclipResult,
      activeGeminiKey,
      dicomMetadata,
      profileImageBuffer,
      profileMimeType,
      biomedclipProfileResult,
      profileDicomMetadata,
      clinicalContext,
      slices
    );

    // ── Aggregate Results ──
    const analysis = aggregateResults(biomedclipResult, geminiResult, {
      originalName: mainFile.originalname,
      size: mainFile.size,
      mimeType: mainFile.mimetype,
      dicom: dicomMetadata,
    });

    // Add profile info to performance/metadata if present
    if (profileFile) {
      analysis.profileImage = {
        originalName: profileFile.originalname,
        size: profileFile.size,
        mimeType: profileFile.mimetype,
        dicom: profileDicomMetadata,
      };
      analysis.classification.biomedclip_profile = biomedclipProfileResult;
    }

    const totalTime = Date.now() - startTime;
    console.log(`\n[Succes] ANALYSIS COMPLETE in ${totalTime}ms`);

    // If main was DICOM, return its base64 PNG
    if (isDicomFile) {
      analysis.convertedImage = `data:image/png;base64,${imageBuffer.toString("base64")}`;
    }
    // If profile was DICOM, return its base64 PNG
    if (profileFile && isProfileDicomFile) {
      analysis.convertedProfileImage = `data:image/png;base64,${profileImageBuffer.toString("base64")}`;
    }

    // Cache result
    cache.set(imageBuffer, labels, analysis, profileImageBuffer, clinicalContext);

    // Save to patient scan history
    const patientId = dicomMetadata?.patientId || profileDicomMetadata?.patientId || clinicalContext?.patientId;
    if (patientId) {
      await saveScanResult(patientId, analysis);
      analysis.patientId = patientId;
    }

    res.json(analysis);
  } catch (err) {
    console.error(`[Server] Analysis error: ${err.message}`);
    res.status(500).json({ error: "Internal server error", details: err.message });
  }
});

/**
 * GET /api/patients/:patientId/history
 * Returns the sorted scan history of a patient by ID.
 */
const routePatientHistory = ((vaultReady ? vault.getSecret("ROUTE_PATIENT_HISTORY") : process.env.ROUTE_PATIENT_HISTORY) || "/api/patients/{patientId}/history")
  .replace("{patientId}", ":patientId");

app.get(routePatientHistory, decryptPayloadMiddleware, async (req, res) => {
  try {
    const { patientId } = req.params;
    if (!patientId) {
      return res.status(400).json({ error: "Patient ID is required" });
    }
    const history = await getPatientHistory(patientId);
    res.json(history);
  } catch (err) {
    console.error(`[Server] History fetch error: ${err.message}`);
    res.status(500).json({ error: "Internal server error", details: err.message });
  }
});

/**
 * GET /api/health
 * Health check: verifies connectivity to all services.
 */
app.get((vaultReady ? vault.getSecret("ROUTE_HEALTH") : process.env.ROUTE_HEALTH) || "/api/health", (req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    services: {
      biomedclip: {
        space: BIOMEDCLIP_SPACE,
        configured: !!BIOMEDCLIP_SPACE,
      },
      gemini: {
        configured: !!FALLBACK_GEMINI_API_KEY,
      },
    },
    keepalive: keepaliveBot.status(),
    cache: cache.stats(),
  });
});

/**
 * GET /api/presets
 * Returns available label presets.
 */
app.get((vaultReady ? vault.getSecret("ROUTE_PRESETS") : process.env.ROUTE_PRESETS) || "/api/presets", decryptPayloadMiddleware, (req, res) => {
  res.json(LABEL_PRESETS);
});

/**
 * GET /api/gemini-quota
 * Returns real-time Gemini API quota status.
 */
app.get("/api/gemini-quota", decryptPayloadMiddleware, (req, res) => {
  res.json(quotaService.getQuotaStatus());
});

/**
 * GET /api/about
 * Returns the encrypted About manifesto from the vault.
 */
app.get((vaultReady ? vault.getSecret("ROUTE_ABOUT") : process.env.ROUTE_ABOUT) || "/api/about", decryptPayloadMiddleware, (req, res) => {
  try {
    const text = getDecryptedManifesto();
    res.json({ text });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

let localFilename;
try {
  localFilename = fileURLToPath(import.meta.url);
} catch {
  try {
    localFilename = __filename;
  } catch {
    localFilename = "";
  }
}

let localDirname;
try {
  if (localFilename) {
    localDirname = path.dirname(localFilename);
  } else {
    localDirname = __dirname;
  }
} catch {
  localDirname = process.cwd();
}

const isPackaged = typeof process.pkg !== "undefined";
const clientDistPath = isPackaged
  ? path.join(localDirname, "..", "..", "client", "dist")
  : path.join(localDirname, "..", "client", "dist");

// Serve client static files
app.use(express.static(clientDistPath));

// Fallback to index.html for SPA routing, ignoring API calls
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) {
    return next();
  }
  res.sendFile(path.join(clientDistPath, "index.html"));
});

// ── Error Handler ─────────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error("[Server] Error in middleware pipeline:", err);
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: "File too large (max 20MB)" });
    }
    return res.status(400).json({ error: err.message });
  }
  res.status(500).json({ error: "Internal server error" });
});

// ── Start Server ──────────────────────────────────────────────────────────────
const server = app.listen(PORT, () => {
  console.log(`\n[Server] MedVision Backend running on http://localhost:${PORT}`);
  console.log(`   BiomedCLIP Space: ${BIOMEDCLIP_SPACE}`);
  console.log(`   Gemini API: configured [OK]`);
  console.log(`   Coffre-fort: ${vaultReady ? "vault.enc (CASCADE ECC ×100 secp521r1 + AES-256-GCM)" : ".env (non chiffré)"}`);
  console.log(`   Cache: in-memory (SHA256)\n`);

  // Start keepalive bot
  keepaliveBot.register(BIOMEDCLIP_SPACE, "BiomedCLIP", HF_TOKEN);

  // Tentative d'ouverture automatique du navigateur par défaut
  const url = `http://localhost:${PORT}`;
  try {
    const startCmd = process.platform === "win32" ? "start" : process.platform === "darwin" ? "open" : "xdg-open";
    const { exec } = moduleRequire("child_process");
    exec(`${startCmd} ${url}`);
  } catch (err) {
    console.warn(`[Attention] Impossible d'ouvrir automatiquement le navigateur : ${err.message}`);
  }
});

server.timeout = 180000;
server.headersTimeout = 190000;
server.requestTimeout = 180000;

server.on("error", (err) => {
  console.error(`[Erreur] Le serveur n'a pas pu demarrer: ${err.message}`);
  pauseAndExit(1);
});

  // Graceful shutdown
  process.on("SIGINT", () => {
    console.log("\n[Server] Arrêt en cours...");
    keepaliveBot.shutdown();
    if (vaultReady) vault.destroy(); // Effacer les secrets de la mémoire
    console.log("[Server] Secrets effacés de la RAM.");
    process.exit(0);
  });
}

start().catch(err => {
  console.error("[Erreur critique au demarrage]", err);
  pauseAndExit(1);
});


