/**
 * MedVision — Analyze Page
 * Main page: image upload, modality classification, model configuration, dual-view analysis results.
 */

import React, { useState, useCallback, useRef, useEffect } from "react";
import daikon from "daikon";
import {
  Button,
  InlineNotification,
  Loading,
  ProgressBar,
  Tag,
  DismissibleTag,
  Accordion,
  AccordionItem,
  StructuredListWrapper,
  StructuredListBody,
  StructuredListRow,
  StructuredListCell,
  FileUploaderDropContainer,
  Form,
  Stack,
  TextInput,
  NumberInput,
  TextArea,
  Checkbox,
  Select,
  SelectItem,
} from "@carbon/react";
import {
  Analytics,
  TrashCan,
  ZoomIn,
  ZoomOut,
  Renew,
  Microscope,
  Warning,
  ImageMedical,
  Report,
  Idea,
  Search,
  ChartBar,
  Tag as TagIcon,
  Maximize,
  Close,
  View,
  ViewOff,
} from "@carbon/icons-react";

import Markdown from "react-markdown";
import { analyzeImage, preAnalyzeImage, getPatientHistory, getGeminiQuota } from "../services/api";

const LABEL_TRANSLATIONS = {
  "normal": "Normal",
  "bacterial pneumonia": "Pneumonie bactérienne",
  "viral pneumonia": "Pneumonie virale",
  "COVID-19 pneumonia": "Pneumonie COVID-19",
  "pleural effusion": "Épanchement pleural",
  "cardiomegaly": "Cardiomégalie",
  "pneumothorax": "Pneumothorax",
  "atelectasis": "Atélectasie",
  "lung nodule": "Nodule pulmonaire",
  "lung mass": "Masse pulmonaire",
  "bone fracture": "Fracture osseuse",
};


function formatDicomDate(dateStr) {
  if (!dateStr) return "";
  try {
    const str = String(dateStr).trim();
    if (str.length !== 8) return str;
    const y = str.substring(0, 4);
    const m = str.substring(4, 6);
    const d = str.substring(6, 8);
    return `${d}/${m}/${y}`;
  } catch (e) {
    console.warn("Failed to format DICOM date:", dateStr, e);
    return String(dateStr);
  }
}

function AnalyzePage({ health }) {
  // State
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [generatedLabels, setGeneratedLabels] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState("");
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [selectedSliceTab, setSelectedSliceTab] = useState(-1);
  const [activeSliceWindow, setActiveSliceWindow] = useState("mediastinum"); // "mediastinum", "lung", "bone", "default"

  // Dual-view states
  const [profileFile, setProfileFile] = useState(null);
  const [profilePreview, setProfilePreview] = useState(null);
  const [zoomProfile, setZoomProfile] = useState(1);
  const [preAnalyzing, setPreAnalyzing] = useState(false);
  const [preAnalysisResult, setPreAnalysisResult] = useState(null);
  const [showProfileAlert, setShowProfileAlert] = useState(false);
  
  // Full-screen maximize state
  const [maximizedImage, setMaximizedImage] = useState(null);

  // Quota states
  const [quota, setQuota] = useState({
    limitRPM: 15,
    usedRPM: 0,
    remainingRPM: 15,
    limitRPD: 1500,
    usedRPD: 0,
    remainingRPD: 1500,
    isBlocked: false,
    blockedUntil: 0,
    retryAfterSeconds: 0,
  });
  const [blockCountdown, setBlockCountdown] = useState(0);
  const [showBlockOverlay, setShowBlockOverlay] = useState(true);

  // Clinical Context state (Axe 1)
  const [clinicalContext, setClinicalContext] = useState({
    patientId: "",
    smokingStatus: false,
    packYears: "",
    surgicalHistory: "",
    temperature: "",
    crp: "",
    wbc: "",
    reasonForExam: "",
    targetOrgan: "none",
    contrastStatus: "not_specified",
    contrastAgentName: ""
  });

  const [selectedSlices, setSelectedSlices] = useState([]);
  const [faceSliceIndex, setFaceSliceIndex] = useState(0);

  const [patientHistory, setPatientHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const profileInputRef = useRef(null);
  const folderInputRef = useRef(null);

  const [activeFaceSliceFile, setActiveFaceSliceFile] = useState(null);
  const [activeProfileSliceFile, setActiveProfileSliceFile] = useState(null);

  const [loadedFaceSlices, setLoadedFaceSlices] = useState([]);

  const [newLabelInput, setNewLabelInput] = useState("");

  const handleToggleSlice = useCallback((sliceIndex) => {
    setSelectedSlices((prev) => {
      if (prev.includes(sliceIndex)) {
        return prev.filter((i) => i !== sliceIndex);
      } else {
        return [...prev, sliceIndex];
      }
    });
  }, []);

  const handleAddLabel = useCallback(() => {
    const val = newLabelInput.trim().toLowerCase();
    if (val && !generatedLabels.includes(val)) {
      setGeneratedLabels(prev => [...prev, val]);
      setNewLabelInput("");
    }
  }, [newLabelInput, generatedLabels]);

  // Auto-populate default 5 spaced slice indices on load
  useEffect(() => {
    if (loadedFaceSlices && loadedFaceSlices.length > 1) {
      const numSlicesCount = 5;
      const indices = [];
      const numSlices = loadedFaceSlices.length;
      const step = 100 / numSlicesCount;
      for (let i = 0; i < numSlicesCount; i++) {
        const pct = Math.round(step * (i + 0.5));
        let idx = Math.floor((numSlices * pct) / 100);
        idx = Math.max(0, Math.min(idx, numSlices - 1));
        const slice = loadedFaceSlices[idx];
        if (slice) {
          const val = slice.frameIndex !== undefined ? slice.frameIndex : slice.index;
          if (!indices.includes(val)) indices.push(val);
        }
      }
      setSelectedSlices(indices);
    } else {
      setSelectedSlices([]);
    }
  }, [loadedFaceSlices]);

  // Debounced patient history loader
  useEffect(() => {
    const pid = clinicalContext.patientId?.trim();
    if (!pid) {
      setPatientHistory([]);
      return;
    }

    const delayDebounce = setTimeout(async () => {
      setLoadingHistory(true);
      try {
        const history = await getPatientHistory(pid);
        setPatientHistory(history);
      } catch (err) {
        console.warn("Failed to fetch patient history:", err);
      } finally {
        setLoadingHistory(false);
      }
    }, 600); // 600ms debounce

    return () => clearTimeout(delayDebounce);
  }, [clinicalContext.patientId]);

  const fetchQuota = useCallback(async () => {
    try {
      const status = await getGeminiQuota();
      setQuota(status);
      if (status.isBlocked && status.blockedUntil) {
        const remaining = Math.max(0, Math.ceil((status.blockedUntil - Date.now()) / 1000));
        setBlockCountdown(remaining);
      } else {
        setBlockCountdown(0);
      }
    } catch (err) {
      console.warn("Failed to fetch Gemini quota:", err);
    }
  }, []);

  // Poll Gemini quota status every 15 seconds
  useEffect(() => {
    fetchQuota();
    const interval = setInterval(fetchQuota, 15000);
    return () => clearInterval(interval);
  }, [fetchQuota]);

  // Tick block countdown every second if blocked
  useEffect(() => {
    if (!quota.isBlocked || blockCountdown <= 0) return;

    const timer = setInterval(() => {
      setBlockCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          fetchQuota();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [quota.isBlocked, blockCountdown, fetchQuota]);

  // Reset overlay showing status when quota becomes blocked
  useEffect(() => {
    if (quota.isBlocked) {
      setShowBlockOverlay(true);
    }
  }, [quota.isBlocked]);

  const formatCountdown = (totalSeconds) => {
    if (totalSeconds <= 0) return "00h 00m 00s";
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    return [
      String(h).padStart(2, '0') + "h",
      String(m).padStart(2, '0') + "m",
      String(s).padStart(2, '0') + "s"
    ].join(" ");
  };

  // Canvas refs for client-side rendering
  const dwvFaceAppRef = useRef(null);
  const dwvProfileAppRef = useRef(null);

  const getIsDicom = (fileOrArray) => {
    if (!fileOrArray) return false;
    const file = Array.isArray(fileOrArray) ? fileOrArray[0] : fileOrArray;
    if (!file) return false;
    const name = file.name?.toLowerCase() || "";
    return name.endsWith(".dcm") || name.endsWith(".dicom") || file.type === "application/dicom";
  };
  const isDicom = getIsDicom(imageFile);
  const isProfileDicom = getIsDicom(profileFile);

  /* ── Image Handling ──────────────────────────────────────────────────── */
  const handleImageSelect = useCallback(async (files) => {
    if (!files) return;
    if (quota.isBlocked) {
      setShowBlockOverlay(true);
      return;
    }
    const fileList = Array.isArray(files) ? files : [files];
    if (fileList.length === 0) return;

    const firstFile = fileList[0];
    const name = firstFile.name.toLowerCase();
    const isDcm = name.endsWith(".dcm") || name.endsWith(".dicom") || firstFile.type === "application/dicom";
    const isImg = firstFile.type.startsWith("image/");
    if (!isDcm && !isImg) return;

    const fileOrArray = isDcm ? fileList : firstFile;
    setImageFile(fileOrArray);
    setResults(null);
    setSelectedSliceTab(-1);
    setError(null);
    setZoom(1);
    
    // Reset profile file
    setProfileFile(null);
    setProfilePreview(null);
    setZoomProfile(1);
    setShowProfileAlert(false);
    setPreAnalysisResult(null);
    setActiveFaceSliceFile(null);

    if (isDcm) {
      setImagePreview("dicom_placeholder");
    } else {
      const reader = new FileReader();
      reader.onload = (e) => setImagePreview(e.target.result);
      reader.readAsDataURL(firstFile);
    }

    // Trigger intelligent pre-analysis (we send the first file for pre-analysis)
    setPreAnalyzing(true);
    try {
      const classification = await preAnalyzeImage(firstFile);
      setPreAnalysisResult(classification);
      setGeneratedLabels(classification.labels || []);
      
      // If it is a frontal chest X-ray, recommend uploading profile view
      if (classification.modality === "chest_xray" && classification.view === "frontal") {
        setShowProfileAlert(true);
      }

      // Auto-populate Patient ID and Contrast Agent if read from DICOM
      if (classification.dicom) {
        setClinicalContext(c => {
          const update = { ...c };
          if (classification.dicom.patientId) {
            update.patientId = classification.dicom.patientId;
          }
          if (classification.dicom.contrastInjected) {
            update.contrastStatus = "with_injection";
          } else if (classification.dicom.contrastInjected === false) {
            update.contrastStatus = "no_injection";
          }
          if (classification.dicom.contrastAgent) {
            update.contrastAgentName = classification.dicom.contrastAgent;
            update.contrastStatus = "with_injection";
          }
          return update;
        });
      }
    } catch (err) {
      console.warn("Modality pre-analysis failed:", err.message);
    } finally {
      setPreAnalyzing(false);
      fetchQuota();
    }
  }, []);

  const handleProfileSelect = useCallback((files) => {
    if (!files) return;
    const fileList = Array.isArray(files) ? files : [files];
    if (fileList.length === 0) return;

    const firstFile = fileList[0];
    const name = firstFile.name.toLowerCase();
    const isDcm = name.endsWith(".dcm") || name.endsWith(".dicom") || firstFile.type === "application/dicom";
    const isImg = firstFile.type.startsWith("image/");
    if (!isDcm && !isImg) return;

    const fileOrArray = isDcm ? fileList : firstFile;
    setProfileFile(fileOrArray);
    setResults(null);
    setSelectedSliceTab(-1);
    setError(null);
    setZoomProfile(1);
    setShowProfileAlert(false);
    setActiveProfileSliceFile(null);

    if (isDcm) {
      setProfilePreview("dicom_placeholder");
    } else {
      const reader = new FileReader();
      reader.onload = (e) => setProfilePreview(e.target.result);
      reader.readAsDataURL(firstFile);
    }
  }, []);

  const clearImage = () => {
    setImageFile(null);
    setImagePreview(null);
    setProfileFile(null);
    setProfilePreview(null);
    setResults(null);
    setSelectedSliceTab(-1);
    setError(null);
    setZoom(1);
    setZoomProfile(1);
    setPreAnalysisResult(null);
    setGeneratedLabels([]);
    setShowProfileAlert(false);
    setMaximizedImage(null);
    setActiveFaceSliceFile(null);
    setActiveProfileSliceFile(null);
    setLoadedFaceSlices([]);
    setSelectedSlices([]);
    setFaceSliceIndex(0);
    setNewLabelInput("");
    dwvFaceAppRef.current = null;
    dwvProfileAppRef.current = null;
    setPatientHistory([]);
    setClinicalContext({
      patientId: "",
      smokingStatus: false,
      packYears: "",
      surgicalHistory: "",
      temperature: "",
      crp: "",
      wbc: "",
      reasonForExam: "",
      targetOrgan: "none",
      contrastStatus: "not_specified",
      contrastAgentName: ""
    });
  };

  /* ── Analysis ───────────────────────────────────────────────────────── */
  const handleAnalyze = async () => {
    if (!imageFile) return;
    if (quota.isBlocked) {
      setShowBlockOverlay(true);
      return;
    }

    setLoading(true);
    setError(null);
    setResults(null);
    setSelectedSliceTab(-1);

    try {
      // Determine labels using Gemini dynamically generated labels (with baseline fallback)
      const labels = generatedLabels && generatedLabels.length > 0
        ? generatedLabels
        : ["normal", "abnormal"];

      // Setup images to send
      let primaryImageToSend = Array.isArray(imageFile) ? imageFile[0] : imageFile;
      let profileImageToSend = Array.isArray(profileFile) ? profileFile[0] : profileFile;
      let rawDicomToSend = null;
      let rawDicomProfileToSend = null;

      // Capture face canvas if it's a DICOM
      if (isDicom) {
        const canvas = document.querySelector("#dwv-face-canvas");
        if (canvas) {
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
          primaryImageToSend = new File([blob], "face_capture.png", { type: "image/png" });
        }
        rawDicomToSend = Array.isArray(imageFile) ? imageFile : [imageFile];
      }

      // Capture profile canvas if it's a DICOM
      if (isProfileDicom) {
        const canvas = document.querySelector("#dwv-profile-canvas");
        if (canvas) {
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
          profileImageToSend = new File([blob], "profile_capture.png", { type: "image/png" });
        }
        rawDicomProfileToSend = Array.isArray(profileFile) ? profileFile[0] : profileFile;
      }

      const result = await analyzeImage(
        primaryImageToSend,
        labels,
        null,
        (progress) => {
          setLoadingMsg(progress.message);
        },
        profileImageToSend,
        clinicalContext,
        rawDicomToSend,
        rawDicomProfileToSend,
        selectedSlices
      );

      setResults(result);
      if (result.convertedImage) {
        setImagePreview(result.convertedImage);
      }
      if (result.convertedProfileImage) {
        setProfilePreview(result.convertedProfileImage);
      }

      // Refresh history immediately with new analysis
      const finalPatientId = result.patientId || clinicalContext.patientId;
      if (finalPatientId) {
        try {
          const history = await getPatientHistory(finalPatientId);
          setPatientHistory(history);
        } catch (e) {
          console.warn("Failed to refresh history after analysis:", e);
        }
      }
    } catch (err) {
      setError(err.message || "Erreur lors de l'analyse");
    } finally {
      setLoading(false);
      setLoadingMsg("");
      fetchQuota();
    }
  };

  /* ── Render ──────────────────────────────────────────────────────────── */
  return (
    <div>
      {/* Page Header */}
      <div className="mv-page-header">
        <h1 className="mv-page-header__title">Analyse d'Image Médicale</h1>
        <p className="mv-page-header__subtitle">
          Détection de pathologies par classification zero-shot BiomedCLIP et
          analyse comparative par modèle de langage Gemini.
        </p>
      </div>

      {/* Service Status */}
      <div className="mv-services-bar">
        <ServiceBadge
          name="Backend"
          status={health?.status === "ok" ? "online" : "offline"}
        />
        <ServiceBadge
          name="BiomedCLIP"
          status={health?.services?.biomedclip?.configured ? "online" : "offline"}
        />
        <ServiceBadge
          name="Gemini"
          status={quota.isBlocked ? "offline" : (health?.services?.gemini?.configured ? "online" : "offline")}
        />
        <div className="mv-status" title="Requêtes par minute (RPM) et par jour (RPD) disponibles pour Gemini">
          <span 
            className="mv-status__dot" 
            style={{ 
              backgroundColor: quota.isBlocked 
                ? "var(--mv-accent-red)" 
                : quota.remainingRPM < 3 
                  ? "var(--mv-accent-orange)" 
                  : "var(--mv-accent-teal)",
              boxShadow: quota.isBlocked
                ? "0 0 6px var(--mv-accent-red)"
                : quota.remainingRPM < 3
                  ? "0 0 6px var(--mv-accent-orange)"
                  : "0 0 6px var(--mv-accent-teal)"
            }} 
          />
          <span>Quota Gemini : <strong>{quota.remainingRPM}</strong> RPM | <strong>{quota.remainingRPD}</strong> RPD</span>
        </div>
      </div>

      {/* Upload Zone */}
      {!imagePreview ? (
        <div className="mv-upload-zone" style={{ cursor: "default" }}>
          <FileUploaderDropContainer
            labelText="Glissez-déposez une image médicale ou un fichier DICOM ici ou cliquez pour parcourir"
            multiple={true}
            accept={["image/*", ".dcm", ".dicom"]}
            onAddFiles={(e, { addedFiles }) => {
              if (addedFiles && addedFiles.length > 0) {
                const dicomFiles = addedFiles.filter(f => {
                  const name = f.name.toLowerCase();
                  return name.endsWith(".dcm") || name.endsWith(".dicom") || f.type === "application/dicom";
                });
                if (dicomFiles.length > 0) {
                  handleImageSelect(dicomFiles);
                } else {
                  handleImageSelect(addedFiles);
                }
              }
            }}
          />

          <div style={{ display: "flex", justifyContent: "center", marginTop: "1rem" }}>
            <button
              type="button"
              className="bx--btn bx--btn--secondary bx--btn--sm"
              onClick={() => folderInputRef.current?.click()}
              style={{ display: "flex", alignItems: "center", gap: "8px", padding: "6px 12px", fontSize: "0.825rem" }}
            >
              <span>Importer un dossier de coupes DICOM (Série CT/IRM)</span>
            </button>
          </div>

          <input
            type="file"
            ref={folderInputRef}
            webkitdirectory="true"
            directory="true"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              const files = e.target.files ? Array.from(e.target.files) : [];
              if (files.length > 0) {
                const dicomFiles = files.filter(f => {
                  const name = f.name.toLowerCase();
                  return name.endsWith(".dcm") || name.endsWith(".dicom") || f.type === "application/dicom";
                });
                if (dicomFiles.length > 0) {
                  handleImageSelect(dicomFiles);
                }
              }
            }}
          />

          <div className="mv-upload-zone__subtitle" style={{ marginTop: "1rem" }}>
            Formats acceptés : Fichiers DICOM (.dcm), images standards, ou dossier complet de coupes DICOM (Série CT/IRM).
          </div>
        </div>
      ) : (
        <div className="mv-analysis-grid mv-animate-in">
          {/* Left Column: Image + Controls */}
          <div className="mv-analysis-left">
            {/* Image Viewer Card */}
            <div className="mv-card">
              <div className="mv-card__header">
                <span className="mv-card__title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <ImageMedical size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                  Images d'examen {profilePreview ? "(Face & Profil)" : "(Vue unique)"}
                </span>
                <Button
                  kind="ghost"
                  size="sm"
                  renderIcon={TrashCan}
                  iconDescription="Supprimer"
                  hasIconOnly
                  onClick={clearImage}
                />
              </div>
              
              {/* Adaptive Grid Layout */}
              <div className={`mv-image-grid ${profilePreview ? "mv-image-grid--dual" : "mv-image-grid--single"}`}>
                
                {/* Frontal view (Face) */}
                <div className="mv-image-container">
                  <div className="mv-image-title">
                    VUE DE FACE (FRONTAL)
                  </div>
                  {isDicom ? (
                    <>
                      <DicomViewer 
                        file={imageFile} 
                        id="dwv-face" 
                        appRef={dwvFaceAppRef} 
                        metadata={results?.image?.dicom || preAnalysisResult?.dicom}
                        parentLoading={loading}
                        onActiveFileChange={setActiveFaceSliceFile}
                        onSlicesLoaded={setLoadedFaceSlices}
                        selectedSlices={selectedSlices}
                        onToggleSlice={handleToggleSlice}
                        currentSliceIndex={faceSliceIndex}
                        onSliceIndexChange={setFaceSliceIndex}
                      />
                      {loadedFaceSlices.length > 1 && (
                        <div style={{ marginTop: "12px", borderTop: "1px solid rgba(255, 255, 255, 0.05)", paddingTop: "12px" }}>
                          <div style={{ fontSize: "0.825rem", fontWeight: 600, color: "#f4f4f4", marginBottom: "8px" }}>
                            Coupes selectionnees pour l'analyse ({selectedSlices.length}) :
                          </div>
                          {selectedSlices.length > 0 ? (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                              {selectedSlices
                                .slice()
                                .sort((a, b) => a - b)
                                .map((sliceIndex) => {
                                  const sliceObj = loadedFaceSlices.find(s => (s.frameIndex !== undefined ? s.frameIndex : s.index) === sliceIndex);
                                  const idx = loadedFaceSlices.indexOf(sliceObj);
                                  const pct = idx !== -1 ? Math.round((idx / loadedFaceSlices.length) * 100) : 0;
                                  const isCurrent = faceSliceIndex === sliceIndex;
                                  
                                  return (
                                    <DismissibleTag
                                      key={sliceIndex}
                                      size="sm"
                                      type={isCurrent ? "blue" : "cool-gray"}
                                      onClose={(e) => {
                                        e.stopPropagation();
                                        handleToggleSlice(sliceIndex);
                                      }}
                                      onClick={() => setFaceSliceIndex(sliceIndex)}
                                      style={{ cursor: "pointer", margin: 0 }}
                                      text={`Coupe ${pct}% (Index ${sliceIndex})`}
                                    />
                                  );
                                })}
                            </div>
                          ) : (
                            <div style={{ fontSize: "0.75rem", color: "var(--mv-accent-orange)", fontStyle: "italic" }}>
                              Attention : Aucune coupe selectionnee. L'analyse scannera automatiquement le volume pour detecter 5 pics.
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="mv-image-wrapper">
                        {imagePreview === "dicom_placeholder" ? (
                          <div className="mv-dicom-placeholder">
                            <Microscope size={32} className="mv-dicom-placeholder__icon" />
                            <span className="mv-dicom-placeholder__title">DICOM Face</span>
                            <span className="mv-dicom-placeholder__filename">{imageFile?.name}</span>
                            <span className="mv-dicom-placeholder__badge">Prêt</span>
                          </div>
                        ) : (
                          <img
                            src={imagePreview}
                            alt="Vue de face"
                            style={{ transform: `scale(${zoom})`, maxWidth: "100%", maxHeight: "300px", objectFit: "contain", transition: "transform 0.2s" }}
                          />
                        )}
                        {imagePreview !== "dicom_placeholder" && (
                          <Button
                            kind="ghost"
                            hasIconOnly
                            renderIcon={Maximize}
                            iconDescription="Maximiser l'image"
                            className="mv-image-maximize-btn"
                            onClick={() => setMaximizedImage({ src: imagePreview, title: `Vue de Face — ${imageFile?.name || "Image"}` })}
                          />
                        )}
                      </div>
                      <div className="mv-image-viewer__controls" style={{ position: "relative", marginTop: "12px", display: "flex", gap: "8px" }}>
                        <button onClick={() => setZoom((z) => Math.min(z + 0.25, 3))} disabled={imagePreview === "dicom_placeholder"} title="Zoom In">
                          <ZoomIn size={14} />
                        </button>
                        <button onClick={() => setZoom((z) => Math.max(z - 0.25, 0.5))} disabled={imagePreview === "dicom_placeholder"} title="Zoom Out">
                          <ZoomOut size={14} />
                        </button>
                        <button onClick={() => setZoom(1)} disabled={imagePreview === "dicom_placeholder"} title="Reset">
                          <Renew size={14} />
                        </button>
                      </div>
                    </>
                  )}
                </div>

                {/* Lateral view (Profil) */}
                {profilePreview && (
                  <div className="mv-image-container">
                    <div className="mv-image-title">
                      VUE DE PROFIL (LATERAL)
                    </div>
                    {isProfileDicom ? (
                      <DicomViewer 
                        file={profileFile} 
                        id="dwv-profile" 
                        appRef={dwvProfileAppRef} 
                        metadata={results?.profileImage?.dicom}
                        parentLoading={loading}
                        onActiveFileChange={setActiveProfileSliceFile}
                      />
                    ) : (
                      <>
                        <div className="mv-image-wrapper">
                          {profilePreview === "dicom_placeholder" ? (
                            <div className="mv-dicom-placeholder">
                              <Microscope size={32} className="mv-dicom-placeholder__icon" />
                              <span className="mv-dicom-placeholder__title">DICOM Profil</span>
                              <span className="mv-dicom-placeholder__filename">{profileFile?.name}</span>
                              <span className="mv-dicom-placeholder__badge">Prêt</span>
                            </div>
                          ) : (
                            <img
                              src={profilePreview}
                              alt="Vue de profil"
                              style={{ transform: `scale(${zoomProfile})`, maxWidth: "100%", maxHeight: "300px", objectFit: "contain", transition: "transform 0.2s" }}
                            />
                          )}
                          {profilePreview !== "dicom_placeholder" && (
                            <Button
                              kind="ghost"
                              hasIconOnly
                              renderIcon={Maximize}
                              iconDescription="Maximiser l'image"
                              className="mv-image-maximize-btn"
                              onClick={() => setMaximizedImage({ src: profilePreview, title: `Vue de Profil — ${profileFile?.name || "Image"}` })}
                            />
                          )}
                        </div>
                        <div className="mv-image-viewer__controls" style={{ position: "relative", marginTop: "12px", display: "flex", gap: "8px" }}>
                          <button onClick={() => setZoomProfile((z) => Math.min(z + 0.25, 3))} disabled={profilePreview === "dicom_placeholder"} title="Zoom In">
                            <ZoomIn size={14} />
                          </button>
                          <button onClick={() => setZoomProfile((z) => Math.max(z - 0.25, 0.5))} disabled={profilePreview === "dicom_placeholder"} title="Zoom Out">
                            <ZoomOut size={14} />
                          </button>
                          <button onClick={() => setZoomProfile(1)} disabled={profilePreview === "dicom_placeholder"} title="Reset">
                            <Renew size={14} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Pre-analysis indicators */}
            {preAnalyzing && (
              <div className="mv-card mv-animate-in" style={{ padding: "1rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <Loading withOverlay={false} small={true} />
                  <span style={{ fontSize: "0.875rem", color: "var(--cds-text-secondary)" }}>
                    Identification automatique de la modalité...
                  </span>
                </div>
              </div>
            )}

            {preAnalysisResult && !preAnalyzing && (
              <div className="mv-card mv-animate-in" style={{ padding: "0.75rem 1rem", display: "flex", justifyContent: "space-between", alignItems: "center", backgroundColor: "var(--cds-field-01)" }}>
                <span style={{ fontSize: "0.825rem", color: "var(--cds-text-secondary)" }}>
                  Imagerie détectée : <strong>{preAnalysisResult.description}</strong>
                </span>
                <Tag size="sm" type="green">Auto-aiguillage</Tag>
              </div>
            )}

            {/* Profile view suggestion alert */}
            {showProfileAlert && (
              <div
                className="mv-profile-alert mv-animate-in"
                style={{
                  padding: "1rem",
                  borderLeft: "4px solid var(--mv-accent-orange)",
                  background: "var(--cds-field-01)",
                  borderRadius: "0 8px 8px 0",
                }}
              >
                <div style={{ fontWeight: 600, fontSize: "0.9375rem", marginBottom: "4px", color: "#f4f4f4", display: "flex", alignItems: "center", gap: "8px" }}>
                  <Warning size={16} style={{ fill: "var(--mv-accent-orange)" }} />
                  Radiographie de face détectée
                </div>
                <div style={{ fontSize: "0.875rem", color: "#a8a8a8", marginBottom: "12px" }}>
                  Pour une analyse radiologique complète, il est recommandé d'associer une vue de profil pour ce patient.
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <Button
                    size="sm"
                    kind="secondary"
                    onClick={() => profileInputRef.current?.click()}
                  >
                    Associer le profil
                  </Button>
                  <Button
                    size="sm"
                    kind="ghost"
                    onClick={() => setShowProfileAlert(false)}
                  >
                    Ignorer (Face seule)
                  </Button>
                </div>
              </div>
            )}

            {/* Hidden input for profile file */}
            <input
              ref={profileInputRef}
              type="file"
              multiple
              accept="image/*,.dcm,.dicom"
              style={{ display: "none" }}
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length > 0) {
                  const dicomFiles = files.filter(f => {
                    const name = f.name.toLowerCase();
                    return name.endsWith(".dcm") || name.endsWith(".dicom") || f.type === "application/dicom";
                  });
                  if (dicomFiles.length > 0) {
                    handleProfileSelect(dicomFiles);
                  } else {
                    handleProfileSelect(files);
                  }
                }
              }}
            />

            {/* Labels de classification Card */}
            <div className="mv-card mv-animate-in" style={{ padding: "1rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
                <span style={{ fontSize: "0.875rem", fontWeight: 600, color: "#f4f4f4", display: "flex", alignItems: "center", gap: "8px" }}>
                  <TagIcon size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                  Labels de classification
                </span>
                <span style={{ fontSize: "0.725rem", color: "var(--mv-accent-blue)" }}>
                  {generatedLabels.length} {generatedLabels.length > 1 ? "labels" : "label"}
                </span>
              </div>

              {generatedLabels.length > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "12px" }}>
                  {generatedLabels.map((label) => (
                    <DismissibleTag 
                      key={label} 
                      size="sm" 
                      type="cool-gray" 
                      onClose={() => setGeneratedLabels(prev => prev.filter(l => l !== label))}
                      style={{ margin: 0 }}
                      text={label}
                    />
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: "0.825rem", color: "var(--cds-text-secondary)", marginBottom: "12px", fontStyle: "italic" }}>
                  Aucun label. L'analyse utilisera ["normal", "abnormal"] par defaut.
                </div>
              )}

              {/* Add Custom Label Input */}
              <div style={{ display: "flex", gap: "8px" }}>
                <TextInput
                  id="customLabelInput"
                  placeholder="Ajouter un label (ex: tumor, fracture...)"
                  labelText=""
                  hideLabel
                  size="sm"
                  value={newLabelInput}
                  onChange={(e) => setNewLabelInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddLabel();
                    }
                  }}
                />
                <Button 
                  size="sm" 
                  kind="secondary"
                  onClick={handleAddLabel}
                  style={{ whiteSpace: "nowrap" }}
                >
                  Ajouter
                </Button>
              </div>
            </div>

            {/* Patient Clinical Context Form Card */}
            <div className="mv-card mv-animate-in" style={{ padding: "1.25rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "1rem", borderBottom: "1px solid rgba(255, 255, 255, 0.05)", paddingBottom: "8px" }}>
                <Report size={18} style={{ fill: "var(--mv-accent-blue)" }} />
                <span style={{ fontSize: "0.9375rem", fontWeight: 600, color: "#f4f4f4" }}>
                  Contexte Clinique du Patient
                </span>
              </div>
              
              <Form style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                <TextInput
                  id="patientId"
                  labelText="Identifiant Patient (ID)"
                  placeholder="ex: Patient_A, 12345..."
                  value={clinicalContext.patientId}
                  onChange={(e) => setClinicalContext(c => ({ ...c, patientId: e.target.value }))}
                />
                
                <TextArea
                  id="reasonForExam"
                  labelText="Motif de l'examen"
                  placeholder="ex: Toux persistante, fievre a 39°C depuis 3 jours, suspicion de pneumonie..."
                  rows={2}
                  value={clinicalContext.reasonForExam}
                  onChange={(e) => setClinicalContext(c => ({ ...c, reasonForExam: e.target.value }))}
                />

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "12px" }}>
                  <NumberInput
                    id="temperature"
                    label="Temperature (°C)"
                    min={35}
                    max={43}
                    step={0.1}
                    invalidText="Valeur invalide"
                    value={clinicalContext.temperature}
                    onChange={(e, { value }) => setClinicalContext(c => ({ ...c, temperature: value }))}
                  />
                  <NumberInput
                    id="crp"
                    label="CRP (mg/L)"
                    min={0}
                    max={500}
                    step={1}
                    invalidText="Valeur invalide"
                    value={clinicalContext.crp}
                    onChange={(e, { value }) => setClinicalContext(c => ({ ...c, crp: value }))}
                  />
                  <NumberInput
                    id="wbc"
                    label="Globules Blancs (G/L)"
                    min={0}
                    max={100}
                    step={0.1}
                    invalidText="Valeur invalide"
                    value={clinicalContext.wbc}
                    onChange={(e, { value }) => setClinicalContext(c => ({ ...c, wbc: value }))}
                  />
                </div>

                <TextInput
                  id="surgicalHistory"
                  labelText="Antecedents chirurgicaux thoraciques"
                  placeholder="ex: Lobectomie en 2021, aucun..."
                  value={clinicalContext.surgicalHistory}
                  onChange={(e) => setClinicalContext(c => ({ ...c, surgicalHistory: e.target.value }))}
                />

                <Select
                  id="targetOrgan"
                  labelText="Organe cible d'interet (U-Net)"
                  value={clinicalContext.targetOrgan}
                  onChange={(e) => setClinicalContext(c => ({ ...c, targetOrgan: e.target.value }))}
                >
                  <SelectItem value="none" text="Aucun (Volume brut)" />
                  <SelectItem value="liver" text="Foie / Abdomen" />
                  <SelectItem value="lung" text="Poumons" />
                  <SelectItem value="bone" text="Os" />
                  <SelectItem value="brain" text="Cerveau" />
                </Select>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                  <Select
                    id="contrastStatus"
                    labelText="Injection de contraste"
                    value={clinicalContext.contrastStatus}
                    onChange={(e) => setClinicalContext(c => ({ ...c, contrastStatus: e.target.value }))}
                  >
                    <SelectItem value="not_specified" text="Non specifie" />
                    <SelectItem value="no_injection" text="Sans injection (Natif)" />
                    <SelectItem value="with_injection" text="Avec injection" />
                  </Select>

                  {clinicalContext.contrastStatus === "with_injection" && (
                    <TextInput
                      id="contrastAgentName"
                      labelText="Agent de contraste"
                      placeholder="ex: Iomeron, Xenetix..."
                      value={clinicalContext.contrastAgentName}
                      onChange={(e) => setClinicalContext(c => ({ ...c, contrastAgentName: e.target.value }))}
                    />
                  )}
                </div>

                <div style={{ display: "flex", gap: "16px", alignItems: "flex-end" }}>
                  <div style={{ flex: 1, paddingBottom: "6px" }}>
                    <Checkbox
                      id="smokingStatus"
                      labelText="Patient fumeur"
                      checked={clinicalContext.smokingStatus}
                      onChange={(e, { checked }) => setClinicalContext(c => ({ ...c, smokingStatus: checked, packYears: checked ? c.packYears : "" }))}
                    />
                  </div>
                  {clinicalContext.smokingStatus && (
                    <div style={{ flex: 1 }} className="mv-animate-in">
                      <NumberInput
                        id="packYears"
                        label="Paquets / annee"
                        min={0}
                        max={200}
                        step={1}
                        invalidText="Valeur invalide"
                        value={clinicalContext.packYears}
                        onChange={(e, { value }) => setClinicalContext(c => ({ ...c, packYears: value }))}
                      />
                    </div>
                  )}
                </div>
              </Form>
            </div>

            {/* Analyze Button */}
            <Button
              kind="primary"
              size="lg"
              renderIcon={Analytics}
              onClick={handleAnalyze}
              disabled={loading || preAnalyzing}
              style={{ width: "100%", justifyContent: "center" }}
            >
              {loading ? "Analyse en cours…" : "Lancer l'analyse"}
            </Button>
          </div>

          {/* Right Column: Results */}
          <div className="mv-analysis-right">
            {/* Loading State */}
            {loading && (
              <div className="mv-card mv-animate-in">
                <div style={{ textAlign: "center", padding: "2rem 0" }}>
                  <div className="mv-shape-morph-container">
                    <div className="mv-shape-morph-loader" />
                  </div>
                  <p
                    style={{
                      marginTop: "1rem",
                      color: "#a8a8a8",
                      fontSize: "0.875rem",
                    }}
                  >
                    {loadingMsg || "Envoi des images aux modèles IA…"}
                  </p>
                  <p
                    style={{
                      marginTop: "0.5rem",
                      color: "#6f6f6f",
                      fontSize: "0.75rem",
                    }}
                  >
                    BiomedCLIP + Gemini — cela peut prendre 10-30 secondes
                  </p>
                </div>
              </div>
            )}

            {/* Error */}
            {error && (
              <InlineNotification
                kind="error"
                title="Erreur d'analyse"
                subtitle={error}
                lowContrast
                hideCloseButton={false}
                onCloseButtonClick={() => setError(null)}
                className="mv-animate-in"
              />
            )}

            {/* Results */}
            {results && (
              <>
                {/* Cached Notice */}
                {results.cached && (
                  <InlineNotification
                    kind="info"
                    title="Résultat en cache"
                    subtitle="Cette configuration d'analyse a déjà été exécutée récemment."
                    lowContrast
                    hideCloseButton
                    className="mv-animate-in"
                  />
                )}

                {/* DICOM Metadata with Collapsible Accordion */}
                {results.image?.dicom && (
                  <div className="mv-card mv-animate-in">
                    <div className="mv-card__header">
                      <span className="mv-card__title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <Report size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                        Métadonnées DICOM
                      </span>
                    </div>
                    <Accordion>
                      <AccordionItem
                        title={
                          <div className="mv-accordion-header-summary">
                            <div className="mv-accordion-header-summary__item">
                              Patient: <strong>{results.image.dicom.patientName || "Anonymisé"}</strong>
                            </div>
                            {results.image.dicom.studyDate && (
                              <div className="mv-accordion-header-summary__item">
                                Date: <strong>{formatDicomDate(results.image.dicom.studyDate)}</strong>
                              </div>
                            )}
                            <div className="mv-accordion-header-summary__item">
                              Modalité: <strong>{results.image.dicom.modality || "Radiographie"}</strong>
                            </div>
                          </div>
                        }
                      >
                        <div 
                          style={{ 
                            display: "flex", 
                            gap: "24px", 
                            flexDirection: results.profileImage?.dicom ? "row" : "column",
                            marginTop: "1rem"
                          }}
                        >
                          {/* Face view Metadata */}
                          <div style={{ flex: 1 }}>
                            {results.profileImage?.dicom && (
                              <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                                VUE DE FACE
                              </div>
                            )}
                            <StructuredListWrapper isCondensed>
                              <StructuredListBody>
                                {Object.entries(results.image.dicom).map(([key, val]) => (
                                  <StructuredListRow key={key}>
                                    <StructuredListCell noWrap><strong>{key}</strong></StructuredListCell>
                                    <StructuredListCell>{key === "studyDate" ? formatDicomDate(val) : val}</StructuredListCell>
                                  </StructuredListRow>
                                ))}
                              </StructuredListBody>
                            </StructuredListWrapper>
                          </div>

                          {/* Profile view Metadata */}
                          {results.profileImage?.dicom && (
                            <div style={{ flex: 1, borderLeft: "1px solid #3d3d3d", paddingLeft: "24px" }}>
                              <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                                VUE DE PROFIL
                              </div>
                              <StructuredListWrapper isCondensed>
                                <StructuredListBody>
                                  {Object.entries(results.profileImage.dicom).map(([key, val]) => (
                                    <StructuredListRow key={key}>
                                      <StructuredListCell noWrap><strong>{key}</strong></StructuredListCell>
                                      <StructuredListCell>{key === "studyDate" ? formatDicomDate(val) : val}</StructuredListCell>
                                    </StructuredListRow>
                                  ))}
                                </StructuredListBody>
                              </StructuredListWrapper>
                            </div>
                          )}
                        </div>
                      </AccordionItem>
                    </Accordion>
                  </div>
                )}

                {/* Summary */}
                {results.summary && results.summary.top_prediction && (
                  <div className="mv-card mv-animate-in">
                    <div className="mv-card__header">
                      <span className="mv-card__title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <ChartBar size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                        Résumé
                      </span>
                      <span
                        className={`mv-confidence mv-confidence--${results.summary.confidence_level}`}
                      >
                        <span className="mv-confidence__dot" />
                        Confiance {results.summary.confidence_level}
                      </span>
                    </div>
                    <div style={{ fontSize: "1.125rem", fontWeight: 500 }}>
                      Prédiction principale :{" "}
                      <span style={{ color: "var(--mv-accent-blue)" }}>
                        {results.summary.top_prediction}
                      </span>{" "}
                      <span style={{ color: "#a8a8a8", fontSize: "0.875rem" }}>
                        ({(results.summary.confidence * 100).toFixed(1)}%)
                      </span>
                    </div>
                  </div>
                )}

                {/* BiomedCLIP Results */}
                {(results.classification?.biomedclip?.status === "success" || results.classification?.biomedclip?.status === "partial_success") && (
                  <div className="mv-card mv-animate-in" style={{ animationDelay: "100ms" }}>
                    <div className="mv-card__header">
                      <span className="mv-card__title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <Microscope size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                        BiomedCLIP (Classification {results.classification.biomedclip.slices && results.classification.biomedclip.slices.length > 1 ? "Multicoupes" : "Standard"})
                      </span>
                      <span style={{ fontSize: "0.75rem", color: "#6f6f6f" }}>
                        Latence: {Math.round(results.classification.biomedclip.latency_ms)}ms 
                        {results.classification.biomedclip_profile && ` | Profil: ${results.classification.biomedclip_profile.latency_ms}ms`}
                      </span>
                    </div>
                    
                    {results.classification.biomedclip.slices && results.classification.biomedclip.slices.length > 1 ? (
                      <div className="mv-multislice-container">
                        {/* Tabs selector */}
                        <div className="mv-multislice-tabs" style={{ display: "flex", gap: "8px", marginBottom: "1rem", overflowX: "auto", paddingBottom: "4px" }}>
                          <button
                            type="button"
                            className={`mv-multislice-tab-btn`}
                            onClick={() => setSelectedSliceTab(-1)}
                            style={{
                              padding: "6px 12px",
                              border: "none",
                              borderRadius: "4px",
                              backgroundColor: selectedSliceTab === -1 ? "var(--mv-accent-blue)" : "rgba(255, 255, 255, 0.05)",
                              color: "#fff",
                              cursor: "pointer",
                              fontSize: "0.825rem",
                              fontWeight: 500,
                              transition: "background-color 0.2s"
                            }}
                          >
                            Synthèse Agrégée
                          </button>
                          {results.classification.biomedclip.slices.map((slice, idx) => (
                            <button
                              type="button"
                              key={idx}
                              className={`mv-multislice-tab-btn`}
                              onClick={() => setSelectedSliceTab(idx)}
                              style={{
                                padding: "6px 12px",
                                border: "none",
                                borderRadius: "4px",
                                backgroundColor: selectedSliceTab === idx ? "var(--mv-accent-blue)" : "rgba(255, 255, 255, 0.05)",
                                color: "#fff",
                                cursor: "pointer",
                                fontSize: "0.825rem",
                                fontWeight: 500,
                                transition: "background-color 0.2s"
                              }}
                            >
                              Coupe {slice.percent}% (index {slice.sliceIndex})
                            </button>
                          ))}
                        </div>

                        {selectedSliceTab === -1 ? (
                          /* Synthèse view: Show Max and Mean side-by-side */
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "24px" }}>
                            <div>
                              <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                                SCORES MAXIMUMS (Sensibilité élevée)
                              </div>
                              {Object.entries(results.classification.biomedclip.aggregated?.max || results.classification.biomedclip.results || {})
                                .sort((a, b) => b[1] - a[1])
                                .map(([label, probability]) => (
                                  <div key={label} style={{ marginBottom: "1rem" }}>
                                    <ProgressBar
                                      label={label}
                                      value={probability * 100}
                                      max={100}
                                      helperText={`${(probability * 100).toFixed(1)}%`}
                                      size="small"
                                    />
                                  </div>
                                ))}
                            </div>
                            <div style={{ borderLeft: "1px solid #3d3d3d", paddingLeft: "24px" }}>
                              <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                                SCORES MOYENS (Spécificité moyenne)
                              </div>
                              {Object.entries(results.classification.biomedclip.aggregated?.mean || {})
                                .sort((a, b) => b[1] - a[1])
                                .map(([label, probability]) => (
                                  <div key={label} style={{ marginBottom: "1rem" }}>
                                    <ProgressBar
                                      label={label}
                                      value={probability * 100}
                                      max={100}
                                      helperText={`${(probability * 100).toFixed(1)}%`}
                                      size="small"
                                    />
                                  </div>
                                ))}
                            </div>
                          </div>
                        ) : (
                          /* Detailed slice view: Show slice image + its predictions */
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1.2fr", gap: "24px", alignItems: "start" }}>
                            {/* Slice Image Preview */}
                            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                              {results.classification.biomedclip.slices[selectedSliceTab].windows && (
                                <div style={{ display: "flex", gap: "4px", justifyContent: "center", marginBottom: "4px", background: "rgba(255,255,255,0.03)", padding: "4px", borderRadius: "6px" }}>
                                  {[
                                    { id: "mediastinum", label: "Médiastin" },
                                    { id: "lung", label: "Poumon" },
                                    { id: "bone", label: "Os" },
                                    { id: "default", label: "Standard" }
                                  ].map((win) => (
                                    <button
                                      key={win.id}
                                      type="button"
                                      onClick={() => setActiveSliceWindow(win.id)}
                                      style={{
                                        padding: "4px 8px",
                                        border: "none",
                                        borderRadius: "4px",
                                        backgroundColor: activeSliceWindow === win.id ? "var(--mv-accent-blue)" : "transparent",
                                        color: activeSliceWindow === win.id ? "#fff" : "#a8a8a8",
                                        fontSize: "0.725rem",
                                        fontWeight: activeSliceWindow === win.id ? "bold" : "normal",
                                        cursor: "pointer",
                                        transition: "all 150ms ease"
                                      }}
                                    >
                                      {win.label}
                                    </button>
                                  ))}
                                </div>
                              )}
                              <div style={{ position: "relative", borderRadius: "8px", overflow: "hidden", border: "1px solid rgba(255,255,255,0.1)", backgroundColor: "#000" }}>
                                <img
                                  src={
                                    results.classification.biomedclip.slices[selectedSliceTab].windows
                                      ? (activeSliceWindow === "default"
                                          ? results.classification.biomedclip.slices[selectedSliceTab].image
                                          : (results.classification.biomedclip.slices[selectedSliceTab].windows[activeSliceWindow] || results.classification.biomedclip.slices[selectedSliceTab].image))
                                      : results.classification.biomedclip.slices[selectedSliceTab].image
                                  }
                                  alt={`Coupe ${results.classification.biomedclip.slices[selectedSliceTab].percent}%`}
                                  style={{ width: "100%", height: "auto", display: "block", objectFit: "contain", maxHeight: "300px" }}
                                />
                                <Button
                                  kind="ghost"
                                  hasIconOnly
                                  renderIcon={Maximize}
                                  iconDescription="Maximiser"
                                  className="mv-image-maximize-btn"
                                  onClick={() => {
                                    const sliceData = results.classification.biomedclip.slices[selectedSliceTab];
                                    const srcImg = sliceData.windows
                                      ? (activeSliceWindow === "default" ? sliceData.image : (sliceData.windows[activeSliceWindow] || sliceData.image))
                                      : sliceData.image;
                                    const windowLabel = activeSliceWindow === "default" ? "Standard" : activeSliceWindow === "lung" ? "Poumon" : activeSliceWindow === "bone" ? "Os" : "Médiastin";
                                    setMaximizedImage({
                                      src: srcImg,
                                      title: `Coupe ${sliceData.percent}% (Index ${sliceData.sliceIndex}) — Fenêtre ${windowLabel}`
                                    });
                                  }}
                                />
                              </div>
                              <span style={{ fontSize: "0.75rem", color: "#a8a8a8", textAlign: "center" }}>
                                Coupe {results.classification.biomedclip.slices[selectedSliceTab].percent}% (index {results.classification.biomedclip.slices[selectedSliceTab].sliceIndex})
                              </span>
                            </div>

                            {/* Slice Predictions */}
                            <div>
                              <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                                CLASSIFICATION DE LA COUPE {results.classification.biomedclip.slices[selectedSliceTab].percent}%
                              </div>
                              {results.classification.biomedclip.slices[selectedSliceTab].status === "success" ? (
                                Object.entries(results.classification.biomedclip.slices[selectedSliceTab].results || {})
                                  .sort((a, b) => b[1] - a[1])
                                  .map(([label, probability]) => (
                                    <div key={label} style={{ marginBottom: "1rem" }}>
                                      <ProgressBar
                                        label={label}
                                        value={probability * 100}
                                        max={100}
                                        helperText={`${(probability * 100).toFixed(1)}%`}
                                        size="small"
                                      />
                                    </div>
                                  ))
                              ) : (
                                <InlineNotification
                                  kind="warning"
                                  title="Erreur d'analyse pour cette coupe"
                                  subtitle={results.classification.biomedclip.slices[selectedSliceTab].error || "Inconnu"}
                                  lowContrast
                                  hideCloseButton
                                />
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div 
                        style={{ 
                          display: "flex", 
                          gap: "24px", 
                          flexDirection: results.classification.biomedclip_profile ? "row" : "column" 
                        }}
                      >
                        {/* Face predictions */}
                        <div style={{ flex: 1 }}>
                          {results.classification.biomedclip_profile && (
                            <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                              VUE DE FACE
                            </div>
                          )}
                          {results.summary?.all_predictions?.map((pred) => (
                            <div key={pred.label} style={{ marginBottom: "1rem" }}>
                              <ProgressBar
                                label={pred.label}
                                value={pred.probability * 100}
                                max={100}
                                helperText={`${(pred.probability * 100).toFixed(1)}%`}
                                size="small"
                              />
                            </div>
                          ))}
                        </div>

                        {/* Profile predictions */}
                        {results.classification.biomedclip_profile?.status === "success" && (
                          <div style={{ flex: 1, borderLeft: "1px solid #3d3d3d", paddingLeft: "24px" }}>
                            <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                              VUE DE PROFIL
                            </div>
                            {Object.entries(results.classification.biomedclip_profile.results || {})
                              .sort((a, b) => b[1] - a[1])
                              .map(([label, probability]) => (
                                <div key={label} style={{ marginBottom: "1rem" }}>
                                  <ProgressBar
                                    label={label}
                                    value={probability * 100}
                                    max={100}
                                    helperText={`${(probability * 100).toFixed(1)}%`}
                                    size="small"
                                  />
                                </div>
                              ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* BiomedCLIP Errors */}
                {results.classification?.biomedclip?.status === "error" && (
                  <InlineNotification
                    kind="warning"
                    title="BiomedCLIP Face indisponible"
                    subtitle={results.classification.biomedclip.error}
                    lowContrast
                    hideCloseButton
                  />
                )}
                {results.classification?.biomedclip_profile?.status === "error" && (
                  <InlineNotification
                    kind="warning"
                    title="BiomedCLIP Profil indisponible"
                    subtitle={results.classification.biomedclip_profile.error}
                    lowContrast
                    hideCloseButton
                  />
                )}

                {/* Historical Tracking & Timeline */}
                {patientHistory.length > 0 && (
                  <div className="mv-card mv-animate-in" style={{ animationDelay: "150ms" }}>
                    <div className="mv-card__header">
                      <span className="mv-card__title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <Analytics size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                        Historique & Évolution Clinique (J0 vs J+N)
                      </span>
                      {loadingHistory && <Loading withOverlay={false} small={true} />}
                    </div>
                    
                    <div className="mv-timeline">
                      {patientHistory.map((scan, idx) => {
                        const isCurrent = results && scan.id === results.id;
                        const prevScan = idx > 0 ? patientHistory[idx - 1] : null;
                        
                        // Calculate deltas if there is a previous scan
                        const deltas = [];
                        if (prevScan) {
                          const currentScores = scan.scores || {};
                          const prevScores = prevScan.scores || {};
                          
                          Object.keys(currentScores).forEach(label => {
                            const curVal = currentScores[label];
                            const preVal = prevScores[label];
                            if (preVal !== undefined) {
                              const diff = curVal - preVal;
                              // Show changes >= 1%
                              if (Math.abs(diff) >= 0.01) {
                                let type = "neutral";
                                let labelText = "";
                                
                                if (Math.abs(diff) < 0.03) {
                                  type = "neutral";
                                  labelText = "Stable";
                                } else if (label === "normal") {
                                  if (diff > 0) {
                                    type = "improvement";
                                    labelText = "Amélioration";
                                  } else {
                                    type = "worsening";
                                    labelText = "Détérioration";
                                  }
                                } else {
                                  if (diff < 0) {
                                    type = "improvement";
                                    labelText = "Régression";
                                  } else {
                                    type = "worsening";
                                    labelText = "Progression";
                                  }
                                }
                                
                                deltas.push({
                                  label,
                                  diff,
                                  type,
                                  labelText,
                                  curVal,
                                  preVal
                                });
                              }
                            }
                          });
                          
                          // Sort deltas by change magnitude
                          deltas.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
                        }

                        return (
                          <div key={scan.id} className={`mv-timeline-item ${isCurrent ? "mv-timeline-item--current" : ""}`}>
                            <div className="mv-timeline-marker">
                              <div className="mv-timeline-dot" />
                              {idx < patientHistory.length - 1 && <div className="mv-timeline-line" />}
                            </div>
                            
                            <div className="mv-timeline-content">
                              <div className="mv-timeline-header">
                                <span className="mv-timeline-date">
                                  {new Date(scan.timestamp).toLocaleString("fr-FR", {
                                    day: "2-digit",
                                    month: "2-digit",
                                    year: "numeric",
                                    hour: "2-digit",
                                    minute: "2-digit"
                                  })}
                                </span>
                                <span className="mv-timeline-modality">
                                  {scan.modality}
                                </span>
                                {isCurrent && (
                                  <Tag size="sm" type="blue" style={{ margin: 0 }}>Examen Actuel</Tag>
                                )}
                              </div>
                              
                              <div className="mv-timeline-body">
                                <div className="mv-timeline-prediction">
                                  Diagnostic principal : <strong>{LABEL_TRANSLATIONS[scan.top_prediction] || scan.top_prediction}</strong>
                                  <span className="mv-timeline-confidence">
                                    {" "}({(scan.confidence * 100).toFixed(1)}%)
                                  </span>
                                </div>
                                
                                {scan.interpretation && (
                                  <div className="mv-timeline-interpretation">
                                    {scan.interpretation.length > 120 
                                      ? `${scan.interpretation.substring(0, 120)}...` 
                                      : scan.interpretation}
                                  </div>
                                )}

                                {/* Deltas Comparison */}
                                {deltas.length > 0 && (
                                  <div className="mv-timeline-deltas">
                                    <div className="mv-deltas-title">Évolution par rapport à l'examen précédent :</div>
                                    <div className="mv-deltas-grid">
                                      {deltas.slice(0, 4).map(delta => {
                                        const sign = delta.diff > 0 ? "+" : "";
                                        const diffPct = (delta.diff * 100).toFixed(1);
                                        const transLabel = LABEL_TRANSLATIONS[delta.label] || delta.label;
                                        
                                        let tagType = "cool-gray";
                                        let trendIcon = "→";
                                        if (delta.type === "improvement") {
                                          tagType = "green";
                                          trendIcon = delta.label === "normal" ? "↑" : "↓";
                                        } else if (delta.type === "worsening") {
                                          tagType = "red";
                                          trendIcon = delta.label === "normal" ? "↓" : "↑";
                                        }

                                        return (
                                          <div key={delta.label} className={`mv-delta-badge mv-delta-badge--${delta.type}`}>
                                            <span className="mv-delta-label">{transLabel} :</span>
                                            <span className="mv-delta-values">
                                              {(delta.curVal * 100).toFixed(0)}% 
                                              <Tag 
                                                size="sm" 
                                                type={tagType} 
                                                style={{ marginLeft: "6px", display: "inline-flex", alignItems: "center", gap: "2px" }}
                                              >
                                                {trendIcon} {sign}{diffPct}% ({delta.labelText})
                                              </Tag>
                                            </span>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Gemini Interpretation */}
                {results.interpretation?.status === "success" && (
                  <div className="mv-card mv-animate-in" style={{ animationDelay: "200ms" }}>
                    <div className="mv-card__header">
                      <span className="mv-card__title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <Idea size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                        Interprétation Gemini (Analyse Synthétique)
                      </span>
                      <span style={{ fontSize: "0.75rem", color: "#6f6f6f" }}>
                        {results.interpretation.latency_ms}ms
                      </span>
                    </div>
                    <div className="mv-interpretation">
                      <Markdown>{results.interpretation.interpretation}</Markdown>
                    </div>
                  </div>
                )}

                {/* Gemini Error */}
                {results.interpretation?.status === "error" && (
                  <InlineNotification
                    kind="warning"
                    title="Gemini indisponible"
                    subtitle={results.interpretation.error}
                    lowContrast
                    hideCloseButton
                  />
                )}

                {/* Disclaimer */}
                <div className="mv-disclaimer mv-animate-in" style={{ animationDelay: "300ms", display: "flex", alignItems: "flex-start", gap: "8px" }}>
                  <Warning size={16} className="mv-disclaimer__icon" style={{ fill: "var(--mv-accent-orange)", flexShrink: 0, marginTop: "2px" }} />
                  <span>{results.disclaimer}</span>
                </div>

                {/* Performance */}
                <div
                  className="mv-animate-in"
                  style={{
                    animationDelay: "400ms",
                    fontSize: "0.75rem",
                    color: "#6f6f6f",
                    marginTop: "0.5rem",
                    textAlign: "right",
                  }}
                >
                  Temps total : {results.performance?.total_latency_ms}ms —
                  Modèles : {results.performance?.models_succeeded?.join(", ")}
                  {results.performance?.models_failed?.length > 0 && (
                    <span style={{ color: "var(--mv-confidence-low)" }}>
                      {" "}
                      | Échecs : {results.performance.models_failed.join(", ")}
                    </span>
                  )}
                </div>
              </>
            )}

            {/* Empty state (no analysis yet) */}
            {!loading && !results && !error && (
              <div className="mv-card" style={{ textAlign: "center", padding: "3rem 1rem", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
                <Search size={32} style={{ marginBottom: "1rem", opacity: 0.4 }} />
                <div style={{ color: "#a8a8a8", fontSize: "0.9375rem" }}>
                  Sélectionnez ou glissez un fichier d'imagerie clinique pour débuter.
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Full-screen Maximize Image Overlay */}
      {maximizedImage && (
        <div className="mv-maximize-overlay" onClick={() => setMaximizedImage(null)}>
          <div className="mv-maximize-overlay__close">
            <Button
              kind="ghost"
              hasIconOnly
              renderIcon={Close}
              iconDescription="Fermer la vue plein écran"
              onClick={(e) => {
                e.stopPropagation();
                setMaximizedImage(null);
              }}
            />
          </div>
          <div className="mv-maximize-overlay__content" onClick={(e) => e.stopPropagation()}>
            <img src={maximizedImage.src} alt={maximizedImage.title} />
          </div>
          <div className="mv-maximize-overlay__title">{maximizedImage.title}</div>
        </div>
      )}

      {/* Gemini Quota Block Overlay */}
      {quota.isBlocked && showBlockOverlay && (
        <div className="mv-quota-blocker-overlay" onClick={() => setShowBlockOverlay(false)}>
          <div className="mv-quota-blocker-card" onClick={(e) => e.stopPropagation()}>
            <div className="mv-quota-blocker-icon-container">
              <Warning />
            </div>
            <h2 className="mv-quota-blocker-title">Limite de Quota Gemini Atteinte</h2>
            <p className="mv-quota-blocker-text">
              Vous avez temporairement épuisé votre quota gratuit d'utilisation de l'API Google Gemini (limite de 15 requêtes par minute ou 1500 requêtes par jour).
            </p>
            <div className="mv-quota-blocker-timer">
              <div className="mv-quota-blocker-timer-label">Veuillez réessayer dans</div>
              <div className="mv-quota-blocker-timer-value">{formatCountdown(blockCountdown)}</div>
            </div>
            <div className="mv-quota-blocker-footer">
              L'application se déverrouillera automatiquement dès que le quota sera rétabli.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ServiceBadge({ name, status }) {
  return (
    <div className="mv-status">
      <span className={`mv-status__dot mv-status__dot--${status}`} />
      <span>{name}</span>
    </div>
  );
}

/* ── Interactive DICOM Viewer Component (Daikon JS + Canvas) ─────────────── */
function DicomViewer({ 
  file, 
  id, 
  appRef, 
  metadata, 
  parentLoading, 
  onActiveFileChange, 
  onSlicesLoaded,
  selectedSlices = [],
  onToggleSlice,
  currentSliceIndex = 0,
  onSliceIndexChange
}) {
  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  
  const [slices, setSlices] = useState([]);
  const [internalSliceIndex, setInternalSliceIndex] = useState(0);
  const activeIndex = onSliceIndexChange !== undefined ? currentSliceIndex : internalSliceIndex;
  const setActiveIndex = onSliceIndexChange !== undefined ? onSliceIndexChange : setInternalSliceIndex;

  const [windowInfo, setWindowInfo] = useState({ width: 400, center: 40 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  
  const [loadingProgress, setLoadingProgress] = useState({ loaded: 0, total: 0 });
  const [loadError, setLoadError] = useState(null);
  
  const [activeTool, setActiveTool] = useState("WindowLevel");
  const [isPlaying, setIsPlaying] = useState(false);
  const [cineSpeed, setCineSpeed] = useState(80); // ms per slice
  const [showPatientData, setShowPatientData] = useState(true);
  const [demoPhase, setDemoPhase] = useState(null);
  
  const startSliceSetRef = useRef(false);
  const directionRef = useRef(1); // 1 = down, -1 = up
  const dragStartRef = useRef({ x: 0, y: 0 });
  const startWindowInfoRef = useRef({ width: 400, center: 40 });
  const startPanRef = useRef({ x: 0, y: 0 });
  const startSliceIndexRef = useRef(0);
  const isDraggingRef = useRef(false);

  // Expose mock app object for refs tracking in parent
  useEffect(() => {
    appRef.current = {
      reset: () => {},
      fitToContainer: () => {},
    };
  }, [appRef]);

  // Load and parse DICOM files via FileReader + Daikon
  useEffect(() => {
    if (!file) return;
    
    setLoadError(null);
    setSlices([]);
    setActiveIndex(0);
    setLoadingProgress({ loaded: 0, total: 0 });
    setIsPlaying(false);
    setDemoPhase(null);
    startSliceSetRef.current = false;

    const filesToLoad = Array.isArray(file) ? file : [file];
    const totalCount = filesToLoad.length;
    let loadedCount = 0;
    
    setLoadingProgress({ loaded: 0, total: totalCount });

    const readAndParseFile = (f, idx) => {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
          try {
            const ab = e.target.result;
            const dataView = new DataView(ab);
            daikon.Parser.verbose = false;
            let parsedImage = null;
            try {
              parsedImage = daikon.Series.parseImage(dataView);
            } catch (err) {
              console.warn(`Failed to parse file ${f.name} at index ${idx}:`, err);
            }
            loadedCount++;
            setLoadingProgress({ loaded: loadedCount, total: totalCount });
            resolve({ file: f, image: parsedImage, index: idx });
          } catch (err) {
            loadedCount++;
            setLoadingProgress({ loaded: loadedCount, total: totalCount });
            resolve(null);
          }
        };
        reader.onerror = () => {
          loadedCount++;
          setLoadingProgress({ loaded: loadedCount, total: totalCount });
          resolve(null);
        };
        reader.readAsArrayBuffer(f);
      });
    };

    Promise.all(filesToLoad.map((f, i) => readAndParseFile(f, i)))
      .then((results) => {
        const loadedSlices = [];
        for (const res of results) {
          if (!res || !res.image) continue;

          let numFrames = 1;
          try {
            if (typeof res.image.getNumberOfFrames === "function") {
              numFrames = res.image.getNumberOfFrames() || 1;
            }
          } catch {}

          if (numFrames > 1) {
            for (let fIdx = 0; fIdx < numFrames; fIdx++) {
              let sliceLocation = null;
              try {
                if (typeof res.image.getSliceLocation === "function") {
                  sliceLocation = res.image.getSliceLocation();
                }
              } catch {}
              try {
                if (sliceLocation === null && typeof res.image.getImagePosition === "function" && res.image.getImagePosition()) {
                  sliceLocation = res.image.getImagePosition()[2];
                }
              } catch {}

              loadedSlices.push({
                file: res.file,
                image: res.image,
                frameIndex: fIdx,
                sliceLocation,
                index: res.index * 10000 + fIdx,
              });
            }
          } else {
            let sliceLocation = null;
            try {
              if (typeof res.image.getSliceLocation === "function") {
                sliceLocation = res.image.getSliceLocation();
              }
            } catch {}
            try {
              if (sliceLocation === null && typeof res.image.getImagePosition === "function" && res.image.getImagePosition()) {
                sliceLocation = res.image.getImagePosition()[2];
              }
            } catch {}

            loadedSlices.push({
              file: res.file,
              image: res.image,
              frameIndex: 0,
              sliceLocation,
              index: res.index,
            });
          }
        }

        if (loadedSlices.length === 0) {
          throw new Error("Aucune coupe DICOM valide trouvée.");
        }

        // Spatial sorting along physical Z-axis (sliceLocation or imagePosition[2])
        const getSortVal = (s) => {
          if (s.sliceLocation !== null && s.sliceLocation !== undefined) return s.sliceLocation;
          return s.index;
        };
        loadedSlices.sort((a, b) => getSortVal(a) - getSortVal(b));

        setSlices(loadedSlices);
        if (onSlicesLoaded) {
          onSlicesLoaded(loadedSlices);
        }

        // Fetch default Window Width / Window Center from the first slice
        const firstSlice = loadedSlices[0];
        let defaultWidth = 400;
        let defaultCenter = 40;
        try {
          if (firstSlice && typeof firstSlice.image.getInterpretedData === "function") {
            const firstInterp = firstSlice.image.getInterpretedData(false, false, firstSlice.frameIndex);
            if (firstInterp && firstInterp.length > 0) {
              let min = Infinity;
              let max = -Infinity;
              for (let i = 0; i < firstInterp.length; i++) {
                const val = firstInterp[i];
                if (val < min) min = val;
                if (val > max) max = val;
              }
              defaultWidth = max - min || 1;
              defaultCenter = min + defaultWidth / 2;
            }
          }
        } catch (e) {
          console.warn("[Daikon-Viewer] Failed to read default window settings:", e);
        }

        let wc = defaultCenter;
        let ww = defaultWidth;
        try {
          if (firstSlice && typeof firstSlice.image.getWindowCenter === "function") {
            wc = firstSlice.image.getWindowCenter() || defaultCenter;
          }
        } catch {}
        try {
          if (firstSlice && typeof firstSlice.image.getWindowWidth === "function") {
            ww = firstSlice.image.getWindowWidth() || defaultWidth;
          }
        } catch {}

        setWindowInfo({
          width: Math.round(ww),
          center: Math.round(wc),
        });

        // Trigger automatic scroll sequence
        if (loadedSlices.length > 1) {
          setDemoPhase(1);
        }
      })
      .catch((err) => {
        console.error("[Daikon-Viewer] Load error:", err);
        setLoadError("Le format de ce fichier DICOM n'est pas supporté par le visualiseur client. L'analyse reste possible.");
      });
  }, [file]);

  // Update active file reference for AI submit
  useEffect(() => {
    if (slices.length > 0 && onActiveFileChange) {
      onActiveFileChange(slices[activeIndex]?.file || null);
    }
  }, [slices, activeIndex, onActiveFileChange]);

  // Video-matched scrolling animation sequence (Descent -> Fast Ascent -> Slow Descent -> Stop)
  useEffect(() => {
    if (!demoPhase || slices.length <= 1) return;

    const total = slices.length;
    const startSlice = total === 240 || total === 250 ? 93 : Math.round(total * 0.37);
    const descent1 = total === 240 || total === 250 ? 216 : Math.round(total * 0.86);
    const ascent1 = total === 240 || total === 250 ? 13 : Math.round(total * 0.05);
    const stopSlice = total === 240 || total === 250 ? 126 : Math.round(total * 0.50);

    if (activeIndex === 0 && !startSliceSetRef.current) {
      setActiveIndex(startSlice);
      startSliceSetRef.current = true;
      return;
    }

    let speed = 80;
    if (demoPhase === 1) speed = 80;      // Descent: Normal
    else if (demoPhase === 2) speed = 30;      // Fast Ascent
    else if (demoPhase === 3) speed = 150;     // Slow Descent

    const interval = setInterval(() => {
      setActiveIndex((curr) => {
        let next = curr;
        if (demoPhase === 1) {
          next = curr + 1;
          if (next >= descent1) {
            next = descent1;
            clearInterval(interval);
            setDemoPhase(2);
          }
        } else if (demoPhase === 2) {
          next = curr - 1;
          if (next <= ascent1) {
            next = ascent1;
            clearInterval(interval);
            setDemoPhase(3);
          }
        } else if (demoPhase === 3) {
          next = curr + 1;
          if (next >= stopSlice) {
            next = stopSlice;
            clearInterval(interval);
            setDemoPhase(null);
          }
        }
        return Math.max(0, Math.min(next, total - 1));
      });
    }, speed);

    return () => clearInterval(interval);
  }, [demoPhase, slices.length]);

  // Cine Loop continuous playback
  useEffect(() => {
    if (!isPlaying || slices.length <= 1 || demoPhase) return;

    const interval = setInterval(() => {
      setActiveIndex((curr) => {
        let next = curr + directionRef.current;
        if (next >= slices.length) {
          directionRef.current = -1;
          next = slices.length - 2;
        } else if (next < 0) {
          directionRef.current = 1;
          next = 1;
        }
        return Math.max(0, Math.min(next, slices.length - 1));
      });
    }, cineSpeed);

    return () => clearInterval(interval);
  }, [isPlaying, cineSpeed, slices.length, demoPhase]);

  // Key event listeners (Spacebar play/pause)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.code === "Space") {
        if (document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "TEXTAREA") {
          e.preventDefault();
          setIsPlaying((p) => !p);
          setDemoPhase(null);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Pause playback if AI analysis is running
  useEffect(() => {
    if (parentLoading) {
      setIsPlaying(false);
    }
  }, [parentLoading]);

  // HTML5 Canvas draw effect with try/catch bounds
  useEffect(() => {
    try {
      const canvas = canvasRef.current;
      if (!canvas || slices.length === 0) return;

      const slice = slices[activeIndex];
      if (!slice) return;

      const cols = typeof slice.image.getCols === "function" ? slice.image.getCols() : null;
      const rows = typeof slice.image.getRows === "function" ? slice.image.getRows() : null;
      if (!cols || !rows) return;

      if (typeof slice.image.getInterpretedData !== "function") return;
      const interpretedData = slice.image.getInterpretedData(false, false, slice.frameIndex);
      if (!interpretedData || interpretedData.length === 0) return;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const parent = canvas.parentElement;
      if (!parent) return;

      if (canvas.width !== parent.clientWidth || canvas.height !== parent.clientHeight) {
        canvas.width = parent.clientWidth || 500;
        canvas.height = parent.clientHeight || 350;
      }

      const { center, width } = windowInfo;
      const minIntensity = center - width / 2;

      const imageData = ctx.createImageData(cols, rows);
      const data = imageData.data;
      const limit = Math.min(interpretedData.length, cols * rows);

      for (let i = 0; i < limit; i++) {
        const val = interpretedData[i];
        let pixelValue = 0;
        if (val <= minIntensity) {
          pixelValue = 0;
        } else if (val >= minIntensity + width) {
          pixelValue = 255;
        } else {
          pixelValue = ((val - minIntensity) / width) * 255;
        }

        const idx = i * 4;
        data[idx] = pixelValue;
        data[idx + 1] = pixelValue;
        data[idx + 2] = pixelValue;
        data[idx + 3] = 255;
      }

      const offscreen = document.createElement("canvas");
      offscreen.width = cols;
      offscreen.height = rows;
      const offCtx = offscreen.getContext("2d");
      offCtx.putImageData(imageData, 0, 0);

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();

      const scaleX = canvas.width / cols;
      const scaleY = canvas.height / rows;
      const baseScale = Math.min(scaleX, scaleY) * 0.95;

      ctx.translate(canvas.width / 2 + pan.x, canvas.height / 2 + pan.y);
      ctx.scale(baseScale * zoom, baseScale * zoom);
      ctx.translate(-cols / 2, -rows / 2);

      ctx.drawImage(offscreen, 0, 0);
      ctx.restore();
    } catch (err) {
      console.error("[Daikon-Viewer] Render error:", err);
      setLoadError("Le format de ce fichier DICOM n'est pas supporté par le visualiseur client. L'analyse reste possible.");
    }
  }, [slices, activeIndex, windowInfo, zoom, pan]);

  // Interactive mouse / drag events
  const handleInteraction = () => {
    setIsPlaying(false);
    setDemoPhase(null);
  };

  const handleMouseDown = (e) => {
    handleInteraction();
    isDraggingRef.current = true;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    startWindowInfoRef.current = { ...windowInfo };
    startPanRef.current = { ...pan };
    startSliceIndexRef.current = activeIndex;
  };

  const handleMouseMove = (e) => {
    if (!isDraggingRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;

    if (activeTool === "WindowLevel") {
      const newWidth = startWindowInfoRef.current.width + dx * 2;
      const newCenter = startWindowInfoRef.current.center + dy * 2;
      setWindowInfo({
        width: Math.max(1, Math.round(newWidth)),
        center: Math.round(newCenter),
      });
    } else if (activeTool === "ZoomAndPan") {
      setPan({
        x: startPanRef.current.x + dx,
        y: startPanRef.current.y + dy,
      });
    } else if (activeTool === "Scroll") {
      const sliceDelta = Math.round(dy / 5);
      let newIdx = startSliceIndexRef.current + sliceDelta;
      newIdx = Math.max(0, Math.min(newIdx, slices.length - 1));
      setActiveIndex(newIdx);
    }
  };

  const handleMouseUp = () => {
    isDraggingRef.current = false;
  };

  const handleWheel = (e) => {
    handleInteraction();
    e.preventDefault();
    if (activeTool === "ZoomAndPan") {
      const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
      setZoom((z) => Math.max(0.5, Math.min(z * zoomFactor, 10)));
    } else {
      const delta = e.deltaY > 0 ? 1 : -1;
      setActiveIndex((idx) => Math.max(0, Math.min(idx + delta, slices.length - 1)));
    }
  };

  const selectTool = (toolName) => {
    handleInteraction();
    setActiveTool(toolName);
  };

  const applyPreset = (width, center) => {
    handleInteraction();
    setWindowInfo({ width, center });
  };

  const activeSlice = slices[activeIndex];

  const safeGet = useCallback((fnName) => {
    try {
      if (activeSlice?.image && typeof activeSlice.image[fnName] === "function") {
        const val = activeSlice.image[fnName]();
        if (val === null || val === undefined) return null;
        if (typeof val === "string") return val.trim();
        return val;
      }
    } catch {
      // Ignore
    }
    return null;
  }, [activeSlice]);

  const getSlicePosVal = () => {
    if (!activeSlice) return null;
    const img = activeSlice.image;
    try {
      if (typeof img.getImagePosition === "function" && img.getImagePosition()) {
        return img.getImagePosition()[2];
      }
    } catch {}
    try {
      if (typeof img.getSliceLocation === "function") {
        return img.getSliceLocation();
      }
    } catch {}
    return null;
  };
  const slicePosVal = getSlicePosVal();

  if (loadError) {
    return (
      <div className="mv-dicom-placeholder" style={{ minHeight: "350px", padding: "1.5rem" }}>
        <Warning size={32} className="mv-dicom-placeholder__icon" style={{ fill: "var(--mv-accent-orange)", marginBottom: "0.5rem" }} />
        <span className="mv-dicom-placeholder__title" style={{ fontSize: "0.95rem", fontWeight: 600 }}>Visualisation client non disponible</span>
        <span className="mv-dicom-placeholder__filename" style={{ fontSize: "0.75rem", fontFamily: "monospace", color: "var(--mv-accent-orange)", margin: "0.25rem 0 0.75rem" }}>{Array.isArray(file) ? `${file.length} fichiers` : file.name}</span>
        <span style={{ fontSize: "0.75rem", color: "#a8a8a8", maxWidth: "90%", lineHeight: "1.4" }}>
          Ce format DICOM n'est pas supporté en visualisation directe dans le navigateur. 
          <br/><strong>Vous pouvez tout de même lancer l'analyse</strong> : le serveur traitera correctement le volume.
        </span>
      </div>
    );
  }

  if (loadingProgress.total > 0 && loadingProgress.loaded < loadingProgress.total) {
    return (
      <div className="mv-dicom-placeholder" style={{ minHeight: "350px", padding: "1.5rem" }}>
        <Loading withOverlay={false} small={true} />
        <span className="mv-dicom-placeholder__title" style={{ marginTop: "1rem" }}>
          Chargement de l'imagerie médicale...
        </span>
        <span style={{ fontSize: "0.825rem", color: "#a8a8a8" }}>
          Lecture des coupes : {loadingProgress.loaded} / {loadingProgress.total} (
          {Math.round((loadingProgress.loaded / loadingProgress.total) * 100)}%)
        </span>
      </div>
    );
  }

  const currentSliceKeyIndex = activeSlice ? (activeSlice.frameIndex !== undefined ? activeSlice.frameIndex : activeSlice.index) : 0;
  const isSliceSelected = selectedSlices.includes(currentSliceKeyIndex);

  return (
    <div className="mv-dicom-viewer-wrapper" style={{ width: "100%", display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* Interactive Controls Toolbar */}
      <div className="mv-dicom-viewer-toolbar" style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center", alignItems: "center" }}>
        <button
          type="button"
          onClick={() => selectTool("WindowLevel")}
          className={`mv-dicom-btn ${activeTool === "WindowLevel" ? "mv-dicom-btn--active" : ""}`}
          title="Fenêtrage (WL/WW) - Ajuster le contraste"
          style={{
            padding: "4px 12px",
            background: activeTool === "WindowLevel" ? "var(--mv-accent-blue)" : "rgba(255,255,255,0.06)",
            color: "#fff",
            border: "1px solid rgba(255,255,255,0.1)",
            borderRadius: "4px",
            cursor: "pointer",
            fontSize: "0.75rem",
            fontWeight: 500,
            transition: "all 150ms ease"
          }}
        >
          Fenêtrage
        </button>
        <button
          type="button"
          onClick={() => selectTool("ZoomAndPan")}
          className={`mv-dicom-btn ${activeTool === "ZoomAndPan" ? "mv-dicom-btn--active" : ""}`}
          title="Zoom & Déplacement"
          style={{
            padding: "4px 12px",
            background: activeTool === "ZoomAndPan" ? "var(--mv-accent-blue)" : "rgba(255,255,255,0.06)",
            color: "#fff",
            border: "1px solid rgba(255,255,255,0.1)",
            borderRadius: "4px",
            cursor: "pointer",
            fontSize: "0.75rem",
            fontWeight: 500,
            transition: "all 150ms ease"
          }}
        >
          Zoom / Pan
        </button>
        {slices.length > 1 && (
          <button
            type="button"
            onClick={() => selectTool("Scroll")}
            className={`mv-dicom-btn ${activeTool === "Scroll" ? "mv-dicom-btn--active" : ""}`}
            title="Défilement manuel des coupes"
            style={{
              padding: "4px 12px",
              background: activeTool === "Scroll" ? "var(--mv-accent-blue)" : "rgba(255,255,255,0.06)",
              color: "#fff",
              border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: "4px",
              cursor: "pointer",
              fontSize: "0.75rem",
              fontWeight: 500,
              transition: "all 150ms ease"
            }}
          >
            Coupes ({activeIndex + 1}/{slices.length})
          </button>
        )}

        {/* Auto Cine Loop Play/Pause */}
        {slices.length > 1 && (
          <button
            type="button"
            onClick={() => {
              setIsPlaying(p => !p);
              setDemoPhase(null);
            }}
            className="mv-dicom-btn"
            title="Lecture / Pause automatique (Espace)"
            style={{
              padding: "4px 12px",
              background: isPlaying ? "rgba(66, 190, 101, 0.2)" : "rgba(255, 255, 255, 0.06)",
              color: isPlaying ? "var(--mv-accent-green)" : "#fff",
              border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: "4px",
              cursor: "pointer",
              fontSize: "0.75rem",
              fontWeight: 500,
              transition: "all 150ms ease"
            }}
          >
            {isPlaying ? "Pause" : "Lecture"}
          </button>
        )}

        {/* Cine Loop Speed Selectors */}
        {slices.length > 1 && (
          <div style={{ display: "flex", gap: "2px", background: "rgba(255,255,255,0.03)", borderRadius: "4px", padding: "2px", border: "1px solid rgba(255,255,255,0.06)" }}>
            <button
              type="button"
              onClick={() => setCineSpeed(200)}
              style={{
                padding: "2px 8px",
                background: cineSpeed === 200 ? "var(--mv-accent-blue)" : "transparent",
                color: "#fff",
                border: "none",
                borderRadius: "3px",
                cursor: "pointer",
                fontSize: "0.65rem",
                fontWeight: cineSpeed === 200 ? "bold" : "normal"
              }}
              title="Défilement lent (200ms)"
            >
              Lent
            </button>
            <button
              type="button"
              onClick={() => setCineSpeed(80)}
              style={{
                padding: "2px 8px",
                background: cineSpeed === 80 ? "var(--mv-accent-blue)" : "transparent",
                color: "#fff",
                border: "none",
                borderRadius: "3px",
                cursor: "pointer",
                fontSize: "0.65rem",
                fontWeight: cineSpeed === 80 ? "bold" : "normal"
              }}
              title="Défilement normal (80ms)"
            >
              Normal
            </button>
            <button
              type="button"
              onClick={() => setCineSpeed(30)}
              style={{
                padding: "2px 8px",
                background: cineSpeed === 30 ? "var(--mv-accent-blue)" : "transparent",
                color: "#fff",
                border: "none",
                borderRadius: "3px",
                cursor: "pointer",
                fontSize: "0.65rem",
                fontWeight: cineSpeed === 30 ? "bold" : "normal"
              }}
              title="Défilement rapide (30ms)"
            >
              Rapide
            </button>
          </div>
        )}

        {/* GDPR Privacy Anonymization Toggle */}
        <button
          type="button"
          onClick={() => setShowPatientData(s => !s)}
          className="mv-dicom-btn"
          title={showPatientData ? "Masquer les données patient (RGPD)" : "Afficher les données patient"}
          style={{
            padding: "4px 12px",
            background: !showPatientData ? "rgba(255, 131, 43, 0.2)" : "rgba(255, 255, 255, 0.06)",
            color: !showPatientData ? "var(--mv-accent-orange)" : "#fff",
            border: "1px solid rgba(255,255,255,0.1)",
            borderRadius: "4px",
            cursor: "pointer",
            fontSize: "0.75rem",
            fontWeight: 500,
            display: "flex",
            alignItems: "center",
            gap: "6px",
            transition: "all 150ms ease"
          }}
        >
          {showPatientData ? <View size={14} /> : <ViewOff size={14} />}
          <span>{showPatientData ? "Patient" : "Anonymisé"}</span>
        </button>

        {/* Manual Slice Selection Toggle */}
        {slices.length > 1 && (
          <button
            type="button"
            onClick={() => {
              if (onToggleSlice) onToggleSlice(currentSliceKeyIndex);
            }}
            className="mv-dicom-btn"
            title={isSliceSelected ? "Retirer cette coupe de l'analyse" : "Inclure cette coupe dans l'analyse"}
            style={{
              padding: "4px 12px",
              background: isSliceSelected ? "var(--mv-accent-orange)" : "rgba(255, 255, 255, 0.06)",
              color: "#fff",
              border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: "4px",
              cursor: "pointer",
              fontSize: "0.75rem",
              fontWeight: 500,
              display: "flex",
              alignItems: "center",
              gap: "6px",
              transition: "all 150ms ease"
            }}
          >
            <span>{isSliceSelected ? "Retirer" : "Inclure"}</span>
          </button>
        )}
      </div>

      {/* Windows presets */}
      <div className="mv-dicom-viewer-presets" style={{ display: "flex", gap: "6px", justifyContent: "center" }}>
        <button type="button" className="mv-preset-chip" style={{ fontSize: "0.7rem", padding: "2px 8px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", color: "#c6c6c6", borderRadius: "10px", cursor: "pointer" }} onClick={() => applyPreset(1500, -600)}>Poumon</button>
        <button type="button" className="mv-preset-chip" style={{ fontSize: "0.7rem", padding: "2px 8px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", color: "#c6c6c6", borderRadius: "10px", cursor: "pointer" }} onClick={() => applyPreset(350, 50)}>Médiastin</button>
        <button type="button" className="mv-preset-chip" style={{ fontSize: "0.7rem", padding: "2px 8px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", color: "#c6c6c6", borderRadius: "10px", cursor: "pointer" }} onClick={() => applyPreset(2000, 350)}>Os</button>
      </div>

      {/* Canvas Container & Overlays */}
      <div 
        ref={containerRef}
        style={{ position: "relative", width: "100%", height: "350px", overflow: "hidden", borderRadius: "4px", background: "#000", border: "1px solid rgba(255,255,255,0.05)" }}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onWheel={handleWheel}
      >
        <canvas 
          id={`${id}-canvas`} 
          ref={canvasRef} 
          style={{ display: "block", width: "100%", height: "100%" }} 
        />

        {/* 4-Corner Clinical PACS Overlay */}
        <div className="mv-dicom-overlay" style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          pointerEvents: "none",
          padding: "10px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          fontFamily: "'IBM Plex Mono', monospace",
          fontSize: "11px",
          color: "rgba(255, 255, 255, 0.85)",
          textShadow: "1px 1px 2px #000",
          zIndex: 5
        }}>
          {/* Top Row */}
          <div style={{ display: "flex", justifyContent: "space-between", width: "100%" }}>
            {/* Top Left: Patient Info */}
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
              <span>Pat: {showPatientData ? (metadata?.patientName || safeGet("getPatientName") || "Anonymisé") : "[MASQUÉ]"}</span>
              <span>ID: {showPatientData ? (metadata?.patientId || safeGet("getPatientID") || "Inconnu") : "[MASQUÉ]"}</span>
              {(metadata?.patientBirthDate || safeGet("getPatientBirthDate") || safeGet("getPatientBirthdate")) && (
                <span>Né le: {showPatientData ? formatDicomDate(metadata?.patientBirthDate || safeGet("getPatientBirthDate") || safeGet("getPatientBirthdate")) : "[MASQUÉ]"}</span>
              )}
            </div>
            {/* Top Right: Study Info */}
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
              <span>{metadata?.modality || safeGet("getModality") || "CT"}</span>
              {(metadata?.studyDate || safeGet("getStudyDate")) && <span>Date: {formatDicomDate(metadata?.studyDate || safeGet("getStudyDate"))}</span>}
              {(metadata?.institutionName || safeGet("getInstitutionName") || safeGet("getInstitution")) && (
                <span style={{ maxWidth: "150px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {metadata?.institutionName || safeGet("getInstitutionName") || safeGet("getInstitution")}
                </span>
              )}
            </div>
          </div>

          {/* Bottom Row */}
          <div style={{ display: "flex", justifyContent: "space-between", width: "100%" }}>
            {/* Bottom Left: Windowing Info */}
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
              <span>WL: {windowInfo.center} / WW: {windowInfo.width}</span>
            </div>
            {/* Bottom Right: Slice Info */}
            <div style={{ display: "flex", justifyContent: "space-between", width: "100%" }}>
              <span>Im: {activeIndex + 1} / {slices.length || 1}</span>
              {slicePosVal !== null && slicePosVal !== undefined && (
                <span>L: {parseFloat(slicePosVal).toFixed(1)} mm</span>
              )}
              {(metadata?.sliceThickness || safeGet("getSliceThickness")) && (
                <span>Ép.: {parseFloat(metadata?.sliceThickness || safeGet("getSliceThickness")).toFixed(2)} mm</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Slices & Window Level Status details underneath */}
      <div style={{ display: "flex", justifyContent: "space-between", padding: "0 4px", fontSize: "0.725rem", color: "#8d8d8d" }}>
        <span>WL: {windowInfo.center} / WW: {windowInfo.width}</span>
        {slices.length > 1 && (
          <span>Coupe: {activeIndex + 1} / {slices.length}</span>
        )}
      </div>
    </div>
  );
}

export default AnalyzePage;
