/**
 * MedVision — Analyze Page
 * Main page: image upload, modality classification, model configuration, dual-view analysis results.
 */

import React, { useState, useCallback, useRef } from "react";
import {
  Button,
  InlineNotification,
  Loading,
  ProgressBar,
  Tag,
} from "@carbon/react";
import {
  Upload,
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
} from "@carbon/icons-react";

import Markdown from "react-markdown";
import { analyzeImage, preAnalyzeImage } from "../services/api";

function formatDicomDate(dateStr) {
  if (!dateStr || dateStr.length !== 8) return dateStr;
  const y = dateStr.substring(0, 4);
  const m = dateStr.substring(4, 6);
  const d = dateStr.substring(6, 8);
  return `${d}/${m}/${y}`;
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

  // Dual-view states
  const [profileFile, setProfileFile] = useState(null);
  const [profilePreview, setProfilePreview] = useState(null);
  const [zoomProfile, setZoomProfile] = useState(1);
  const [preAnalyzing, setPreAnalyzing] = useState(false);
  const [preAnalysisResult, setPreAnalysisResult] = useState(null);
  const [showProfileAlert, setShowProfileAlert] = useState(false);

  const fileInputRef = useRef(null);
  const profileInputRef = useRef(null);
  const dropZoneRef = useRef(null);

  /* ── Image Handling ──────────────────────────────────────────────────── */
  const handleImageSelect = useCallback(async (file) => {
    if (!file) return;
    const name = file.name.toLowerCase();
    const isDcm = name.endsWith(".dcm") || name.endsWith(".dicom") || file.type === "application/dicom";
    const isImg = file.type.startsWith("image/");
    if (!isDcm && !isImg) return;

    setImageFile(file);
    setResults(null);
    setError(null);
    setZoom(1);
    
    // Reset profile file
    setProfileFile(null);
    setProfilePreview(null);
    setZoomProfile(1);
    setShowProfileAlert(false);
    setPreAnalysisResult(null);

    if (isDcm) {
      setImagePreview("dicom_placeholder");
    } else {
      const reader = new FileReader();
      reader.onload = (e) => setImagePreview(e.target.result);
      reader.readAsDataURL(file);
    }

    // Trigger intelligent pre-analysis
    setPreAnalyzing(true);
    try {
      const classification = await preAnalyzeImage(file);
      setPreAnalysisResult(classification);
      setGeneratedLabels(classification.labels || []);
      
      // If it is a frontal chest X-ray, recommend uploading profile view
      if (classification.modality === "chest_xray" && classification.view === "frontal") {
        setShowProfileAlert(true);
      }
    } catch (err) {
      console.warn("Modality pre-analysis failed:", err.message);
    } finally {
      setPreAnalyzing(false);
    }
  }, []);

  const handleProfileSelect = useCallback((file) => {
    if (!file) return;
    const name = file.name.toLowerCase();
    const isDcm = name.endsWith(".dcm") || name.endsWith(".dicom") || file.type === "application/dicom";
    const isImg = file.type.startsWith("image/");
    if (!isDcm && !isImg) return;

    setProfileFile(file);
    setResults(null);
    setError(null);
    setZoomProfile(1);
    setShowProfileAlert(false);

    if (isDcm) {
      setProfilePreview("dicom_placeholder");
    } else {
      const reader = new FileReader();
      reader.onload = (e) => setProfilePreview(e.target.result);
      reader.readAsDataURL(file);
    }
  }, []);

  const handleDrop = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropZoneRef.current?.classList.remove("mv-upload-zone--active");
      const file = e.dataTransfer?.files?.[0];
      if (file) handleImageSelect(file);
    },
    [handleImageSelect]
  );

  const handleDragOver = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZoneRef.current?.classList.add("mv-upload-zone--active");
  }, []);

  const handleDragLeave = useCallback((e) => {
    e.preventDefault();
    dropZoneRef.current?.classList.remove("mv-upload-zone--active");
  }, []);

  const clearImage = () => {
    setImageFile(null);
    setImagePreview(null);
    setProfileFile(null);
    setProfilePreview(null);
    setResults(null);
    setError(null);
    setZoom(1);
    setZoomProfile(1);
    setPreAnalysisResult(null);
    setGeneratedLabels([]);
    setShowProfileAlert(false);
  };

  /* ── Analysis ───────────────────────────────────────────────────────── */
  const handleAnalyze = async () => {
    if (!imageFile) return;

    setLoading(true);
    setError(null);
    setResults(null);

    try {
      // Determine labels using Gemini dynamically generated labels (with baseline fallback)
      const labels = generatedLabels && generatedLabels.length > 0
        ? generatedLabels
        : ["normal", "abnormal"];

      const result = await analyzeImage(imageFile, labels, null, (progress) => {
        setLoadingMsg(progress.message);
      }, profileFile);

      setResults(result);
      if (result.convertedImage) {
        setImagePreview(result.convertedImage);
      }
      if (result.convertedProfileImage) {
        setProfilePreview(result.convertedProfileImage);
      }
    } catch (err) {
      setError(err.message || "Erreur lors de l'analyse");
    } finally {
      setLoading(false);
      setLoadingMsg("");
    }
  };

  /* ── Render ──────────────────────────────────────────────────────────── */
  return (
    <div>
      {/* Page Header */}
      <div className="mv-page-header">
        <h1 className="mv-page-header__title">Analyse d'Image Médicale</h1>
        <p className="mv-page-header__subtitle">
          Analysez vos images médicales grâce à l'IA. Classification zero-shot par
          BiomedCLIP et interprétation textuelle par Gemini.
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
          status={health?.services?.gemini?.configured ? "online" : "offline"}
        />
      </div>

      {/* Upload Zone */}
      {!imagePreview ? (
        <div
          ref={dropZoneRef}
          className="mv-upload-zone"
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onClick={() => fileInputRef.current?.click()}
        >
          <div className="mv-upload-zone__title">
            Glissez-déposez une image médicale ou un fichier DICOM
          </div>
          <div className="mv-upload-zone__subtitle">
            ou cliquez pour sélectionner un fichier — DICOM (.dcm), PNG, JPEG (max 20 Mo)
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.dcm,.dicom"
            style={{ display: "none" }}
            onChange={(e) => handleImageSelect(e.target.files?.[0])}
          />
        </div>
      ) : (
        <div className="mv-analysis-grid mv-animate-in">
          {/* Left Column: Image + Controls */}
          <div className="mv-analysis-left">
            {/* Image Viewer */}
            <div className="mv-card">
              <div className="mv-card__header">
                <span className="mv-card__title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <ImageMedical size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                  Image{profilePreview ? "s" : ""} — {imageFile?.name} {profileFile ? `& ${profileFile.name}` : ""}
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
              
              {/* Dual image visualizer container */}
              <div 
                className="mv-image-viewer" 
                style={{ 
                  display: "flex", 
                  gap: "16px", 
                  flexDirection: profilePreview ? "row" : "column",
                  padding: "16px",
                  minHeight: "350px"
                }}
              >
                {/* Frontal view (Face) */}
                <div 
                  style={{ 
                    flex: 1, 
                    display: "flex", 
                    flexDirection: "column", 
                    alignItems: "center", 
                    position: "relative",
                    borderRight: profilePreview ? "1px solid #3d3d3d" : "none",
                    paddingRight: profilePreview ? "16px" : "0"
                  }}
                >
                  {profilePreview && (
                    <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                      VUE DE FACE (FRONTAL)
                    </div>
                  )}
                  <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", width: "100%", height: "100%" }}>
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
                  </div>
                  <div className="mv-image-viewer__controls" style={{ position: "absolute", bottom: "8px", left: "8px" }}>
                    <button onClick={() => setZoom((z) => Math.min(z + 0.25, 3))} disabled={imagePreview === "dicom_placeholder"}>
                      <ZoomIn size={14} />
                    </button>
                    <button onClick={() => setZoom((z) => Math.max(z - 0.25, 0.5))} disabled={imagePreview === "dicom_placeholder"}>
                      <ZoomOut size={14} />
                    </button>
                    <button onClick={() => setZoom(1)} disabled={imagePreview === "dicom_placeholder"}>
                      <Renew size={14} />
                    </button>
                  </div>
                </div>

                {/* Lateral view (Profil) */}
                {profilePreview && (
                  <div 
                    style={{ 
                      flex: 1, 
                      display: "flex", 
                      flexDirection: "column", 
                      alignItems: "center", 
                      position: "relative" 
                    }}
                  >
                    <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                      VUE DE PROFIL (LATERAL)
                    </div>
                    <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", width: "100%", height: "100%" }}>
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
                    </div>
                    <div className="mv-image-viewer__controls" style={{ position: "absolute", bottom: "8px", left: "8px" }}>
                      <button onClick={() => setZoomProfile((z) => Math.min(z + 0.25, 3))} disabled={profilePreview === "dicom_placeholder"}>
                        <ZoomIn size={14} />
                      </button>
                      <button onClick={() => setZoomProfile((z) => Math.max(z - 0.25, 0.5))} disabled={profilePreview === "dicom_placeholder"}>
                        <ZoomOut size={14} />
                      </button>
                      <button onClick={() => setZoomProfile(1)} disabled={profilePreview === "dicom_placeholder"}>
                        <Renew size={14} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Pre-analysis indicators */}
            {preAnalyzing && (
              <div className="mv-card mv-animate-in" style={{ padding: "1rem", marginBottom: "1rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <Loading withOverlay={false} small={true} />
                  <span style={{ fontSize: "0.875rem", color: "var(--cds-text-secondary)" }}>
                    Identification automatique de la modalité...
                  </span>
                </div>
              </div>
            )}

            {preAnalysisResult && !preAnalyzing && (
              <div className="mv-card mv-animate-in" style={{ padding: "0.75rem 1rem", marginBottom: "1rem", display: "flex", justifyContent: "space-between", alignItems: "center", backgroundColor: "var(--cds-field-01)" }}>
                <span style={{ fontSize: "0.825rem", color: "var(--cds-text-secondary)" }}>
                  Imagerie détectée : <strong>{preAnalysisResult.description}</strong>
                </span>
                <Tag size="sm" type="green">Auto-aiguillage</Tag>
              </div>
            )}

            {/* Profile view suggestion alert (Chest X-ray face detected) */}
            {showProfileAlert && (
              <div
                className="mv-profile-alert mv-animate-in"
                style={{
                  marginBottom: "1rem",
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
              accept="image/*,.dcm,.dicom"
              style={{ display: "none" }}
              onChange={(e) => handleProfileSelect(e.target.files?.[0])}
            />

            {/* Dynamic Generated Labels Display */}
            {generatedLabels.length > 0 && (
              <div className="mv-card mv-animate-in" style={{ padding: "1rem", marginBottom: "1rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
                  <span style={{ fontSize: "0.875rem", fontWeight: 600, color: "#f4f4f4", display: "flex", alignItems: "center", gap: "8px" }}>
                    <TagIcon size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                    Labels de classification (Générés par l'IA)
                  </span>
                  <Tag size="sm" type="blue">
                    Automatique
                  </Tag>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                  {generatedLabels.map((label) => (
                    <Tag key={label} size="sm" type="cool-gray" style={{ margin: 0 }}>
                      {label}
                    </Tag>
                  ))}
                </div>
              </div>
            )}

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
                  <Loading withOverlay={false} description="Analyse…" />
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

                {/* DICOM Metadata */}
                {results.image?.dicom && (
                  <div className="mv-card mv-animate-in">
                    <div className="mv-card__header">
                      <span className="mv-card__title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <Report size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                        Métadonnées DICOM
                      </span>
                    </div>
                    <div 
                      style={{ 
                        display: "flex", 
                        gap: "24px", 
                        flexDirection: results.profileImage?.dicom ? "row" : "column" 
                      }}
                    >
                      {/* Face view Metadata */}
                      <div style={{ flex: 1 }}>
                        {results.profileImage?.dicom && (
                          <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                            VUE DE FACE
                          </div>
                        )}
                        <div className="mv-dicom-meta-grid" style={{ gridTemplateColumns: "1fr" }}>
                          {results.image.dicom.patientName && (
                            <div className="mv-meta-item">
                              <span className="mv-meta-label">Patient</span>
                              <span className="mv-meta-value">{results.image.dicom.patientName}</span>
                            </div>
                          )}
                          {results.image.dicom.patientId && (
                            <div className="mv-meta-item">
                              <span className="mv-meta-label">ID Patient</span>
                              <span className="mv-meta-value">{results.image.dicom.patientId}</span>
                            </div>
                          )}
                          {results.image.dicom.modality && (
                            <div className="mv-meta-item">
                              <span className="mv-meta-label">Modalité</span>
                              <span className="mv-meta-value">{results.image.dicom.modality}</span>
                            </div>
                          )}
                          {results.image.dicom.bodyPart && (
                            <div className="mv-meta-item">
                              <span className="mv-meta-label">Région</span>
                              <span className="mv-meta-value">{results.image.dicom.bodyPart}</span>
                            </div>
                          )}
                          {results.image.dicom.studyDate && (
                            <div className="mv-meta-item">
                              <span className="mv-meta-label">Date examen</span>
                              <span className="mv-meta-value">
                                {formatDicomDate(results.image.dicom.studyDate)}
                              </span>
                            </div>
                          )}
                          {results.image.dicom.dimensions && (
                            <div className="mv-meta-item">
                              <span className="mv-meta-label">Dimensions</span>
                              <span className="mv-meta-value">{results.image.dicom.dimensions}</span>
                            </div>
                          )}
                          {results.image.dicom.bitsAllocated && (
                            <div className="mv-meta-item">
                              <span className="mv-meta-label">Profondeur</span>
                              <span className="mv-meta-value">{results.image.dicom.bitsAllocated} bits</span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Profile view Metadata */}
                      {results.profileImage?.dicom && (
                        <div style={{ flex: 1, borderLeft: "1px solid #3d3d3d", paddingLeft: "24px" }}>
                          <div style={{ fontSize: "0.75rem", color: "#a8a8a8", marginBottom: "8px", fontWeight: "bold" }}>
                            VUE DE PROFIL
                          </div>
                          <div className="mv-dicom-meta-grid" style={{ gridTemplateColumns: "1fr" }}>
                            {results.profileImage.dicom.patientName && (
                              <div className="mv-meta-item">
                                <span className="mv-meta-label">Patient</span>
                                <span className="mv-meta-value">{results.profileImage.dicom.patientName}</span>
                              </div>
                            )}
                            {results.profileImage.dicom.patientId && (
                              <div className="mv-meta-item">
                                <span className="mv-meta-label">ID Patient</span>
                                <span className="mv-meta-value">{results.profileImage.dicom.patientId}</span>
                              </div>
                            )}
                            {results.profileImage.dicom.modality && (
                              <div className="mv-meta-item">
                                <span className="mv-meta-label">Modalité</span>
                                <span className="mv-meta-value">{results.profileImage.dicom.modality}</span>
                              </div>
                            )}
                            {results.profileImage.dicom.bodyPart && (
                              <div className="mv-meta-item">
                                <span className="mv-meta-label">Région</span>
                                <span className="mv-meta-value">{results.profileImage.dicom.bodyPart}</span>
                              </div>
                            )}
                            {results.profileImage.dicom.studyDate && (
                              <div className="mv-meta-item">
                                <span className="mv-meta-label">Date examen</span>
                                <span className="mv-meta-value">
                                  {formatDicomDate(results.profileImage.dicom.studyDate)}
                                </span>
                              </div>
                            )}
                            {results.profileImage.dicom.dimensions && (
                              <div className="mv-meta-item">
                                <span className="mv-meta-label">Dimensions</span>
                                <span className="mv-meta-value">{results.profileImage.dicom.dimensions}</span>
                              </div>
                            )}
                            {results.profileImage.dicom.bitsAllocated && (
                              <div className="mv-meta-item">
                                <span className="mv-meta-label">Profondeur</span>
                                <span className="mv-meta-value">{results.profileImage.dicom.bitsAllocated} bits</span>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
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
                      Prédiction face :{" "}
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
                {results.classification?.biomedclip?.status === "success" && (
                  <div className="mv-card mv-animate-in" style={{ animationDelay: "100ms" }}>
                    <div className="mv-card__header">
                      <span className="mv-card__title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <Microscope size={16} style={{ fill: "var(--mv-accent-blue)" }} />
                        BiomedCLIP (Classification)
                      </span>
                      <span style={{ fontSize: "0.75rem", color: "#6f6f6f" }}>
                        Face: {results.classification.biomedclip.latency_ms}ms 
                        {results.classification.biomedclip_profile && ` | Profil: ${results.classification.biomedclip_profile.latency_ms}ms`}
                      </span>
                    </div>
                    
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
                        {results.summary?.all_predictions?.map((pred, i) => (
                          <div key={pred.label} className="mv-prob-bar">
                            <div className="mv-prob-bar__header">
                              <span className="mv-prob-bar__label">{pred.label}</span>
                              <span className="mv-prob-bar__value">
                                {(pred.probability * 100).toFixed(1)}%
                              </span>
                            </div>
                            <div className="mv-prob-bar__track">
                              <div
                                className="mv-prob-bar__fill"
                                style={{
                                  width: `${(pred.probability * 100).toFixed(1)}%`,
                                  animationDelay: `${i * 80}ms`,
                                }}
                              />
                            </div>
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
                            .map(([label, probability], i) => (
                              <div key={label} className="mv-prob-bar">
                                <div className="mv-prob-bar__header">
                                  <span className="mv-prob-bar__label">{label}</span>
                                  <span className="mv-prob-bar__value">
                                    {(probability * 100).toFixed(1)}%
                                  </span>
                                </div>
                                <div className="mv-prob-bar__track">
                                  <div
                                    className="mv-prob-bar__fill"
                                    style={{
                                      width: `${(probability * 100).toFixed(1)}%`,
                                      animationDelay: `${i * 80}ms`,
                                    }}
                                  />
                                </div>
                              </div>
                            ))}
                        </div>
                      )}
                    </div>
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
                  Glissez un fichier ou sélectionnez un preset pour lancer la pré-analyse d'imagerie.
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Service Badge Component ───────────────────────────────────────────── */
function ServiceBadge({ name, status }) {
  return (
    <div className="mv-status">
      <span className={`mv-status__dot mv-status__dot--${status}`} />
      <span>{name}</span>
    </div>
  );
}

export default AnalyzePage;
