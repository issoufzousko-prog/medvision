/**
 * MedVision — App Root
 * Main layout using Carbon Design System (g100 dark theme).
 */

import React, { useState, useEffect } from "react";
import {
  Theme,
  Header,
  HeaderName,
  HeaderNavigation,
  HeaderMenuItem,
  HeaderGlobalBar,
  HeaderGlobalAction,
  Content,
  Modal,
  Loading,
  TextInput,
  Button,
} from "@carbon/react";
import { Activity, Information, Microscope, Locked, View, ViewOff } from "@carbon/icons-react";

import AnalyzePage from "./pages/AnalyzePage";
import { checkHealth, getAboutManifesto } from "./services/api";
import Markdown from "react-markdown";

function App() {
  const [health, setHealth] = useState(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [aboutText, setAboutText] = useState("");
  const [loadingAbout, setLoadingAbout] = useState(false);

  // Gemini API Key State
  const [geminiKey, setGeminiKey] = useState(localStorage.getItem("medvision_gemini_key") || "");
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [inputKey, setInputKey] = useState(localStorage.getItem("medvision_gemini_key") || "");
  const [showKey, setShowKey] = useState(false);
  const [keyError, setKeyError] = useState("");

  const handleOpenKeyModal = () => {
    setInputKey(localStorage.getItem("medvision_gemini_key") || "");
    setKeyError("");
    setKeyModalOpen(true);
  };

  const handleSaveKey = (keyToSave) => {
    const cleanKey = keyToSave.trim();
    if (!cleanKey) {
      setKeyError("La clé API ne peut pas être vide.");
      return;
    }
    if (!cleanKey.startsWith("AIzaSy")) {
      setKeyError("Format invalide. Une clé API Gemini valide commence généralement par 'AIzaSy'.");
      return;
    }
    localStorage.setItem("medvision_gemini_key", cleanKey);
    setGeminiKey(cleanKey);
    setKeyModalOpen(false);
  };

  const handleClearKey = () => {
    localStorage.removeItem("medvision_gemini_key");
    setGeminiKey("");
    setInputKey("");
    setKeyModalOpen(false);
  };

  const handleOpenAbout = async () => {
    setAboutOpen(true);
    if (!aboutText) {
      setLoadingAbout(true);
      try {
        const res = await getAboutManifesto();
        setAboutText(res.text);
      } catch (err) {
        console.warn("Failed to fetch About text:", err);
        setAboutText("Impossible de charger les informations à propos de MedVision.");
      } finally {
        setLoadingAbout(false);
      }
    }
  };

  useEffect(() => {
    // Check backend health on mount
    checkHealth()
      .then(setHealth)
      .catch(() => setHealth({ status: "offline" }));

    // Refresh every 60s
    const interval = setInterval(() => {
      checkHealth()
        .then(setHealth)
        .catch(() => setHealth({ status: "offline" }));
    }, 60_000);

    return () => clearInterval(interval);
  }, []);

  return (
    <Theme theme="g100">
      <div className="mv-app">
        <Header aria-label="MedVision" className="mv-header">
          <HeaderName prefix="">
            <span className="mv-header__logo">
              <Microscope size={20} className="mv-logo-icon" />
              MedVision
            </span>
          </HeaderName>

          <HeaderNavigation aria-label="Navigation">
            <HeaderMenuItem href="#" isActive>
              Analyse
            </HeaderMenuItem>
          </HeaderNavigation>

          <HeaderGlobalBar>
            <div
              className="mv-header-status-indicator"
              title={
                health?.status === "ok"
                  ? "Tous les services sont opérationnels"
                  : "Certains services sont hors ligne ou en cours d'initialisation"
              }
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "0 16px",
              }}
            >
              <Activity
                size={20}
                style={{
                  color:
                    health?.status === "ok"
                      ? "var(--mv-confidence-high)"
                      : "var(--mv-confidence-low)",
                }}
              />
            </div>
            <HeaderGlobalAction
              aria-label="Configuration Clé API"
              tooltipAlignment="end"
              onClick={handleOpenKeyModal}
            >
              <Locked size={20} style={{ color: geminiKey ? "#25a244" : "#da1e28" }} />
            </HeaderGlobalAction>
            <HeaderGlobalAction
              aria-label="À propos"
              tooltipAlignment="end"
              onClick={handleOpenAbout}
            >
              <Information size={20} />
            </HeaderGlobalAction>
          </HeaderGlobalBar>
        </Header>

        <Content className="mv-main">
          {health && health.status === "ok" && !health.services?.gemini?.configured && !geminiKey ? (
            <div className="mv-blocking-overlay" style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              minHeight: "70vh",
              padding: "2rem",
              textAlign: "center",
            }}>
              <div className="mv-card" style={{
                maxWidth: "500px",
                padding: "2.5rem",
                borderRadius: "8px",
                backgroundColor: "#161616",
                border: "1px solid #393939",
                boxShadow: "0 12px 40px rgba(0,0,0,0.5)",
                textAlign: "left",
              }}>
                <div style={{ display: "flex", justifyContent: "center", marginBottom: "1.5rem" }}>
                  <Locked size={48} style={{ color: "#da1e28" }} />
                </div>
                <h2 style={{ fontSize: "1.5rem", fontWeight: 600, color: "#f4f4f4", marginBottom: "1rem", textAlign: "center" }}>
                  Clé API Gemini Requise
                </h2>
                <p style={{ color: "#c6c6c6", fontSize: "0.925rem", lineHeight: "1.6", marginBottom: "1.5rem", textAlign: "center" }}>
                  Pour utiliser MedVision en toute sécurité et préserver la confidentialité de vos données médicales, vous devez fournir votre propre clé API Google Gemini. Toutes les analyses s'exécutent localement sur votre ordinateur, vos clés ne sont jamais transmises à des tiers.
                </p>
                
                <div style={{ marginBottom: "1.5rem" }}>
                  <TextInput
                    id="blocking-gemini-key"
                    labelText="Votre clé API Google Gemini"
                    placeholder="AIzaSy..."
                    type={showKey ? "text" : "password"}
                    value={inputKey}
                    onChange={(e) => {
                      setInputKey(e.target.value);
                      setKeyError("");
                    }}
                    invalid={!!keyError}
                    invalidText={keyError}
                  />
                  <div style={{ display: "flex", gap: "10px", marginTop: "8px", fontSize: "0.8rem", color: "#c6c6c6" }}>
                    <button
                      type="button"
                      onClick={() => setShowKey(!showKey)}
                      style={{ background: "none", border: "none", color: "#a8a8a8", cursor: "pointer", display: "flex", alignItems: "center", gap: "4px" }}
                    >
                      {showKey ? <ViewOff size={16} /> : <View size={16} />}
                      <span>{showKey ? "Masquer la clé" : "Afficher la clé"}</span>
                    </button>
                  </div>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  <Button
                    onClick={() => handleSaveKey(inputKey)}
                    kind="primary"
                    style={{ width: "100%" }}
                  >
                    Enregistrer et démarrer
                  </Button>
                  <div style={{ textAlign: "center", marginTop: "4px" }}>
                    <a
                      href="https://aistudio.google.com/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="bx--link"
                      style={{ fontSize: "0.825rem", textDecoration: "none" }}
                    >
                      Obtenir une clé API Gemini gratuite sur Google AI Studio
                    </a>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <AnalyzePage health={health} />
          )}
        </Content>
      </div>

      <Modal
        open={keyModalOpen}
        onRequestClose={() => setKeyModalOpen(false)}
        modalHeading="Configuration de la clé API Google Gemini"
        primaryButtonText="Enregistrer"
        secondaryButtonText="Supprimer la clé"
        onRequestSubmit={() => handleSaveKey(inputKey)}
        onSecondarySubmit={handleClearKey}
        size="md"
      >
        <div style={{ padding: "1rem 0", color: "#c6c6c6" }}>
          <p style={{ marginBottom: "1.5rem", fontSize: "0.9rem", lineHeight: "1.5" }}>
            Votre clé API est stockée de manière sécurisée et locale dans votre navigateur (`localStorage`).
            Elle n'est transmise qu'à votre instance locale de MedVision sous forme de flux chiffré.
          </p>
          <TextInput
            id="modal-gemini-key"
            labelText="Clé API Google Gemini"
            placeholder="AIzaSy..."
            type={showKey ? "text" : "password"}
            value={inputKey}
            onChange={(e) => {
              setInputKey(e.target.value);
              setKeyError("");
            }}
            invalid={!!keyError}
            invalidText={keyError}
          />
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: "10px" }}>
            <button
              type="button"
              onClick={() => setShowKey(!showKey)}
              style={{ background: "none", border: "none", color: "#a8a8a8", cursor: "pointer", display: "flex", alignItems: "center", gap: "4px", fontSize: "0.825rem" }}
            >
              {showKey ? <ViewOff size={16} /> : <View size={16} />}
              <span>{showKey ? "Masquer la clé" : "Afficher la clé"}</span>
            </button>
            <a
              href="https://aistudio.google.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="bx--link"
              style={{ fontSize: "0.825rem" }}
            >
              Obtenir une clé gratuite
            </a>
          </div>
        </div>
      </Modal>

      <Modal
        open={aboutOpen}
        onRequestClose={() => setAboutOpen(false)}
        modalHeading="À propos de MedVision"
        passiveModal
        size="lg"
      >
        <div style={{ padding: "0 1rem", color: "#c6c6c6", lineHeight: "1.6", position: "relative", minHeight: "150px" }}>
          {loadingAbout ? (
            <div style={{ display: "flex", justifyContent: "center", alignItems: "center", minHeight: "150px" }}>
              <Loading withOverlay={false} description="Chargement du manifeste chiffré..." />
            </div>
          ) : (
            <div className="mv-interpretation">
              <Markdown>{aboutText}</Markdown>
            </div>
          )}
        </div>
      </Modal>
    </Theme>
  );
}

export default App;
