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
} from "@carbon/react";
import { Activity, Information, Microscope } from "@carbon/icons-react";

import AnalyzePage from "./pages/AnalyzePage";
import { checkHealth } from "./services/api";

function App() {
  const [health, setHealth] = useState(null);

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
            <HeaderMenuItem href="#" isCurrentPage>
              Analyse
            </HeaderMenuItem>
          </HeaderNavigation>

          <HeaderGlobalBar>
            <HeaderGlobalAction
              aria-label="Statut des services"
              tooltipAlignment="end"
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
            </HeaderGlobalAction>
            <HeaderGlobalAction
              aria-label="À propos"
              tooltipAlignment="end"
            >
              <Information size={20} />
            </HeaderGlobalAction>
          </HeaderGlobalBar>
        </Header>

        <Content className="mv-main">
          <AnalyzePage health={health} />
        </Content>
      </div>
    </Theme>
  );
}

export default App;
