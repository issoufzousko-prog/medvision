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
} from "@carbon/react";
import { Activity, Information, Microscope } from "@carbon/icons-react";

import AnalyzePage from "./pages/AnalyzePage";
import { checkHealth, getAboutManifesto } from "./services/api";
import Markdown from "react-markdown";

function App() {
  const [health, setHealth] = useState(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [aboutText, setAboutText] = useState("");
  const [loadingAbout, setLoadingAbout] = useState(false);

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
              aria-label="À propos"
              tooltipAlignment="end"
              onClick={handleOpenAbout}
            >
              <Information size={20} />
            </HeaderGlobalAction>
          </HeaderGlobalBar>
        </Header>

        <Content className="mv-main">
          <AnalyzePage health={health} />
        </Content>
      </div>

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
