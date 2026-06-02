/**
 * MedVision — Backend Orchestrator
 * Express server that receives medical images and routes them
 * to BiomedCLIP (HuggingFace Space) + Gemini (Google AI Studio).
 */

import "dotenv/config";
import express from "express";
import cors from "cors";
import multer from "multer";
import sharp from "sharp";

import { classifyWithBiomedCLIP } from "./services/biomedclip.js";
import { interpretWithGemini } from "./services/gemini.js";
import { aggregateResults } from "./services/aggregator.js";
import { cache } from "./services/cache.js";
import { keepaliveBot } from "./services/keepalive.js";
import { isDICOM, convertDICOMToPNG } from "./services/dicom.js";
import { classifyModality } from "./services/classifier.js";

// ── Config ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
const HF_TOKEN = process.env.HF_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const BIOMEDCLIP_SPACE = process.env.BIOMEDCLIP_SPACE;

// Validate required env vars
const missing = [];
if (!HF_TOKEN) missing.push("HF_TOKEN");
if (!GEMINI_API_KEY) missing.push("GEMINI_API_KEY");
if (!BIOMEDCLIP_SPACE) missing.push("BIOMEDCLIP_SPACE");
if (missing.length > 0) {
  console.error(`❌ Missing environment variables: ${missing.join(", ")}`);
  console.error("   → Copy .env.example to .env and fill in your keys.");
  process.exit(1);
}

// ── Express Setup ─────────────────────────────────────────────────────────────
const app = express();
app.use(cors());
app.use(express.json());

// Multer: accept single image upload or DICOM file, max 20MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = file.originalname.toLowerCase();
    if (
      file.mimetype.startsWith("image/") ||
      file.mimetype === "application/dicom" ||
      ext.endsWith(".dcm") ||
      ext.endsWith(".dicom")
    ) {
      cb(null, true);
    } else {
      cb(new Error("Seules les images (PNG, JPEG...) et fichiers DICOM (.dcm) sont acceptés"), false);
    }
  },
});

// Configure Multer for dual-view uploads (frontal + lateral profile)
const uploadFields = upload.fields([
  { name: "image", maxCount: 1 },
  { name: "image_profile", maxCount: 1 }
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

// ── Routes ────────────────────────────────────────────────────────────────────

/**
 * POST /api/pre-analyze
 * Categorizes the medical imaging modality and view using Gemini before full analysis.
 */
app.post("/api/pre-analyze", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No image file provided" });
    }

    let imageBuffer = req.file.buffer;
    let mimeType = req.file.mimetype;

    if (isDICOM(req.file.buffer) || req.file.originalname.toLowerCase().endsWith(".dcm") || req.file.originalname.toLowerCase().endsWith(".dicom")) {
      try {
        const dicom = await convertDICOMToPNG(req.file.buffer);
        imageBuffer = dicom.imageBuffer;
        mimeType = dicom.mimeType;
      } catch (err) {
        return res.status(400).json({ error: "Format DICOM de pré-analyse invalide", details: err.message });
      }
    }

    console.log(`[Server] Pre-analyzing modality for ${req.file.originalname}...`);
    const classification = await classifyModality(imageBuffer, mimeType, GEMINI_API_KEY);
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
app.post("/api/analyze", uploadFields, async (req, res) => {
  try {
    const mainFile = req.files?.["image"]?.[0];
    const profileFile = req.files?.["image_profile"]?.[0];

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

    console.log(`\n${"═".repeat(60)}`);
    console.log(`📸 NEW ANALYSIS — Primary: ${mainFile.originalname} (${(mainFile.size / 1024).toFixed(0)} KB)`);
    if (profileFile) {
      console.log(`📸 Profile: ${profileFile.originalname} (${(profileFile.size / 1024).toFixed(0)} KB)`);
    }
    console.log(`🏷️  Labels: ${labels.join(", ")}`);
    console.log(`${"═".repeat(60)}`);

    // ── Handle Primary file ──
    let imageBuffer = mainFile.buffer;
    let mimeType = mainFile.mimetype;
    let dicomMetadata = null;
    let isDicomFile = false;

    if (isDICOM(mainFile.buffer) || mainFile.originalname.toLowerCase().endsWith(".dcm") || mainFile.originalname.toLowerCase().endsWith(".dicom")) {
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

    if (!isDicomFile) {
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

    // ── Handle Profile file ──
    let profileImageBuffer = null;
    let profileMimeType = null;
    let profileDicomMetadata = null;
    let isProfileDicomFile = false;

    if (profileFile) {
      profileImageBuffer = profileFile.buffer;
      profileMimeType = profileFile.mimetype;

      if (isDICOM(profileFile.buffer) || profileFile.originalname.toLowerCase().endsWith(".dcm") || profileFile.originalname.toLowerCase().endsWith(".dicom")) {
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

      if (!isProfileDicomFile) {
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

    // ── Check Cache (using converted/optimized buffers) ──
    const cached = cache.get(imageBuffer, labels, profileImageBuffer);
    if (cached) {
      console.log("[Server] Returning CACHED result");
      return res.json({ ...cached, cached: true });
    }

    // ── Run BiomedCLIP + Gemini in Parallel ──
    const startTime = Date.now();

    // Start BiomedCLIP classification for primary image
    const biomedclipPromise = classifyWithBiomedCLIP(
      imageBuffer, labels, BIOMEDCLIP_SPACE, HF_TOKEN
    );

    // Start BiomedCLIP classification for profile image (if present)
    let biomedclipProfilePromise = Promise.resolve(null);
    if (profileImageBuffer) {
      biomedclipProfilePromise = classifyWithBiomedCLIP(
        profileImageBuffer, labels, BIOMEDCLIP_SPACE, HF_TOKEN
      );
    }

    // Wait for classifications to complete
    const [biomedclipResult, biomedclipProfileResult] = await Promise.all([
      biomedclipPromise,
      biomedclipProfilePromise
    ]);

    // Start Gemini interpretation with classifications and DICOM metadata from both views
    const geminiResult = await interpretWithGemini(
      imageBuffer,
      mimeType,
      biomedclipResult,
      GEMINI_API_KEY,
      dicomMetadata,
      profileImageBuffer,
      profileMimeType,
      biomedclipProfileResult,
      profileDicomMetadata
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
    console.log(`\n✅ ANALYSIS COMPLETE in ${totalTime}ms`);

    // If main was DICOM, return its base64 PNG
    if (isDicomFile) {
      analysis.convertedImage = `data:image/png;base64,${imageBuffer.toString("base64")}`;
    }
    // If profile was DICOM, return its base64 PNG
    if (profileFile && isProfileDicomFile) {
      analysis.convertedProfileImage = `data:image/png;base64,${profileImageBuffer.toString("base64")}`;
    }

    // Cache result
    cache.set(imageBuffer, labels, analysis, profileImageBuffer);

    res.json(analysis);
  } catch (err) {
    console.error(`[Server] Analysis error: ${err.message}`);
    res.status(500).json({ error: "Internal server error", details: err.message });
  }
});

/**
 * GET /api/health
 * Health check: verifies connectivity to all services.
 */
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    services: {
      biomedclip: {
        space: BIOMEDCLIP_SPACE,
        configured: !!BIOMEDCLIP_SPACE,
      },
      gemini: {
        configured: !!GEMINI_API_KEY,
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
app.get("/api/presets", (req, res) => {
  res.json(LABEL_PRESETS);
});

// ── Error Handler ─────────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: "File too large (max 20MB)" });
    }
    return res.status(400).json({ error: err.message });
  }
  console.error("[Server] Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});

// ── Start Server ──────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🏥 MedVision Backend running on http://localhost:${PORT}`);
  console.log(`   BiomedCLIP Space: ${BIOMEDCLIP_SPACE}`);
  console.log(`   Gemini API: configured ✓`);
  console.log(`   Cache: in-memory (SHA256)\n`);

  // Start keepalive bot
  keepaliveBot.register(BIOMEDCLIP_SPACE, "BiomedCLIP", HF_TOKEN);
});

// Graceful shutdown
process.on("SIGINT", () => {
  console.log("\n🛑 Shutting down...");
  keepaliveBot.shutdown();
  process.exit(0);
});

