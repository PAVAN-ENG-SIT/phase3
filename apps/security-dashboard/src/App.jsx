import { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  LayoutDashboard,
  Rocket,
  Shield,
  ShieldAlert,
} from "lucide-react";
import "./App.css";
import SecurityOverview from "./components/SecurityOverview";
import DeploymentsView from "./components/DeploymentsView";

function getHashView() {
  const h = window.location.hash.replace(/^#/, "");
  if (["overview", "deployments", "alerts", "analytics", "evaluation"].includes(h)) {
    return h;
  }
  return "overview";
}

function App() {
  const [activeHash, setActiveHash] = useState(getHashView);
  const [alertCount, setAlertCount] = useState(0);
  const [apiError, setApiError] = useState("");

  useEffect(() => {
    const onHashChange = () => setActiveHash(getHashView());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (["alerts", "analytics", "evaluation"].includes(activeHash)) {
      const el = document.getElementById(activeHash);
      el?.scrollIntoView({ behavior: "smooth" });
    }
  }, [activeHash]);

  const isDeployments = activeHash === "deployments";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon"><Shield size={23} /></div>
          <div>
            <strong>NIDAMS</strong>
            <span>SECURITY CENTER</span>
          </div>
        </div>

        <div className="nav-caption">WORKSPACE</div>
        <a
          className={`nav-item ${activeHash === "overview" ? "active" : ""}`}
          href="#overview"
          onClick={() => setActiveHash("overview")}
        >
          <LayoutDashboard size={18} /> Overview
        </a>
        <a
          className={`nav-item ${activeHash === "deployments" ? "active" : ""}`}
          href="#deployments"
          onClick={() => setActiveHash("deployments")}
        >
          <Rocket size={18} /> Deployments
        </a>
        <a
          className={`nav-item ${activeHash === "alerts" ? "active" : ""}`}
          href="#alerts"
          onClick={() => setActiveHash("alerts")}
        >
          <ShieldAlert size={18} /> Security alerts
          <span className="nav-count">{alertCount}</span>
        </a>
        <a
          className={`nav-item ${activeHash === "analytics" ? "active" : ""}`}
          href="#analytics"
          onClick={() => setActiveHash("analytics")}
        >
          <Activity size={18} /> Threat analytics
        </a>
        <a
          className={`nav-item ${activeHash === "evaluation" ? "active" : ""}`}
          href="#evaluation"
          onClick={() => setActiveHash("evaluation")}
        >
          <CheckCircle2 size={18} /> Evaluation
        </a>

        <div className="sidebar-bottom">
          <div className="system-indicator">
            <span className="live-dot" />
            <div>
              <strong>Monitoring system</strong>
              <span>{apiError ? "Connection issue" : "API connection active"}</span>
            </div>
          </div>
          <p>NIDAMS · Development environment</p>
        </div>
      </aside>

      {isDeployments ? (
        <DeploymentsView />
      ) : (
        <SecurityOverview
          onAlertCountChange={setAlertCount}
          onApiErrorChange={setApiError}
        />
      )}
    </div>
  );
}

export default App;
