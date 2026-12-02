import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { io } from "socket.io-client";
import { AlertTriangle, ChevronRight, ExternalLink, LogOut, Rocket } from "lucide-react";

const PLATFORM_API = import.meta.env.VITE_PLATFORM_API_URL || "http://127.0.0.1:9000";
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || "http://127.0.0.1:9002";
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || "";
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || "";

const supabase =
  SUPABASE_URL && SUPABASE_ANON_KEY
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          storage: window.sessionStorage,
          persistSession: true,
          autoRefreshToken: true,
        },
      })
    : null;

function classifyLogLine(line) {
  if (line.includes("Deployment Complete!")) return "SUCCESS";
  if (line.startsWith("Deployment failed")) return "ERROR";
  if (line.toLowerCase().includes("warn")) return "WARNING";
  return "INFO";
}

function statusClass(code) {
  if (code >= 500) return "rt-error";
  if (code >= 400) return "rt-warn";
  return "rt-ok";
}

export default function DeploymentsView() {
  const [session, setSession] = useState(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");

  const [gitUrl, setGitUrl] = useState("");
  const [slugInput, setSlugInput] = useState("");
  const [deploying, setDeploying] = useState(false);
  const [deployError, setDeployError] = useState("");

  const [activeSlug, setActiveSlug] = useState("");
  const [deployStatus, setDeployStatus] = useState(""); // queued | ready | failed
  const [deployUrl, setDeployUrl] = useState("");
  const [failReason, setFailReason] = useState("");
  const [buildLogs, setBuildLogs] = useState([]);

  const [runtimeLogs, setRuntimeLogs] = useState([]);
  const [runtimeUnavailable, setRuntimeUnavailable] = useState("");
  const socketRef = useRef(null);

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_ev, nextSession) => {
      setSession(nextSession);
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!activeSlug || !session?.access_token) return;
    const storageKey = `nidams_last_log_id_${activeSlug}`;
    const socket = io(SOCKET_URL, {
      auth: { token: session.access_token },
      transports: ["websocket", "polling"],
    });
    socketRef.current = socket;

    const sendSubscribe = () => {
      const lastId = window.sessionStorage.getItem(storageKey) || "0-0";
      socket.emit("subscribe", { slug: activeSlug, lastId });
    };

    socket.on("connect", sendSubscribe);
    socket.on("error", (msg) => {
      setDeployError(String(msg));
    });
    socket.on("message", (raw) => {
      let text = typeof raw === "string" ? raw : String(raw);
      let entryId = null;
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.line === "string") text = parsed.line;
        else if (parsed && typeof parsed.log === "string") text = parsed.log;
        if (parsed && parsed.id) entryId = String(parsed.id);
      } catch {
        // plain string log line
      }
      const trimmed = text.trimEnd();
      if (!trimmed) return;

      if (entryId) {
        window.sessionStorage.setItem(storageKey, entryId);
      }

      const level = classifyLogLine(trimmed);
      setBuildLogs((prev) => {
        if (entryId && prev.some((e) => e.id === entryId)) return prev;
        return [...prev, { id: entryId, ts: new Date().toLocaleTimeString(), level, text: trimmed }];
      });

      if (trimmed.includes("Deployment Complete!")) {
        setDeployStatus("ready");
      } else if (trimmed.startsWith("Deployment failed")) {
        setDeployStatus("failed");
        setFailReason(trimmed.replace(/^Deployment failed:\s*/i, "") || trimmed);
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [activeSlug, session?.access_token]);

  useEffect(() => {
    let active = true;
    async function pollRuntime() {
      if (!activeSlug || !session?.access_token) {
        if (active) setRuntimeUnavailable("Runtime logs unavailable");
        return;
      }
      try {
        const resp = await fetch(
          `${PLATFORM_API}/projects/${encodeURIComponent(activeSlug)}/runtime-logs?limit=50`,
          { headers: { Authorization: `Bearer ${session.access_token}` } }
        );
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const rows = await resp.json();
        if (active) {
          setRuntimeLogs(Array.isArray(rows) ? rows : []);
          setRuntimeUnavailable("");
        }
      } catch {
        if (active) {
          setRuntimeLogs([]);
          setRuntimeUnavailable("Runtime logs unavailable");
        }
      }
    }

    pollRuntime();
    const timer = setInterval(pollRuntime, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [activeSlug, session?.access_token]);

  const statusLabel = useMemo(() => {
    if (!deployStatus) return "";
    if (deployStatus === "queued") return buildLogs.length > 0 ? "Building" : "Queued";
    if (deployStatus === "ready") return "Successful";
    return "Failed";
  }, [deployStatus, buildLogs.length]);

  async function handleSignIn(e) {
    e.preventDefault();
    if (!supabase) return;
    setAuthError("");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setAuthError(error.message);
  }

  async function handleDeploy(e) {
    e.preventDefault();
    setDeployError("");
    setFailReason("");
    const trimmedUrl = gitUrl.trim();
    if (!/^https:\/\/github\.com\/[^/]+\/[^/]+/.test(trimmedUrl)) {
      setDeployError("Enter a valid https://github.com/<owner>/<repo> URL.");
      return;
    }
    if (!session?.access_token) {
      setDeployError("Sign in with Supabase before deploying.");
      return;
    }

    setDeploying(true);
    setBuildLogs([]);
    setDeployUrl("");
    try {
      const payload = { gitURL: trimmedUrl };
      if (slugInput.trim()) payload.slug = slugInput.trim();

      const resp = await fetch(`${PLATFORM_API}/project`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(payload),
      });
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(body?.error || `Deployment failed (HTTP ${resp.status})`);
      }
      setActiveSlug(body.data.projectSlug);
      setDeployUrl(body.data.url || "");
      setDeployStatus("queued");
    } catch (err) {
      setDeployError(err?.message || "Deployment request failed");
    } finally {
      setDeploying(false);
    }
  }

  return (
    <main className="main-content deployments-page">
      <header className="topbar">
        <div>
          <div className="breadcrumb">
            Workspace <ChevronRight size={14} /> Deployments
          </div>
          <h1>Deployments</h1>
          <p className="subtitle">Deploy static repositories and inspect live build and runtime logs.</p>
        </div>
        {session && (
          <div className="top-actions">
            <span className="connection-pill">{session.user?.email}</span>
            <button
              type="button"
              className="icon-button"
              title="Sign out"
              onClick={() => supabase?.auth.signOut()}
            >
              <LogOut size={16} />
            </button>
          </div>
        )}
      </header>

      {!supabase && (
        <div className="error-banner">
          <AlertTriangle size={18} />
          Supabase is not configured (set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).
        </div>
      )}

      {supabase && !session && (
        <section className="panel deploy-auth-panel">
          <div className="panel-heading">
            <div>
              <h3>Supabase Sign In</h3>
              <p>Session is stored in sessionStorage only (same as the Dashboard API Key).</p>
            </div>
          </div>
          <form className="deploy-form" onSubmit={handleSignIn}>
            <input
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <input
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <button className="deploy-btn" type="submit">
              Sign in
            </button>
          </form>
          {authError && <p className="deploy-error-text">{authError}</p>}
        </section>
      )}

      {session && (
        <section className="panel deploy-submit-panel">
          <div className="panel-heading">
            <div>
              <h3>Deploy Repository</h3>
              <p>Submit an HTTPS GitHub repository URL. Session stored in sessionStorage only.</p>
            </div>
            {statusLabel && (
              <span className={`panel-tag deploy-status-${deployStatus}`}>
                {statusLabel}
              </span>
            )}
          </div>
          <form className="deploy-form" onSubmit={handleDeploy}>
            <input
              type="url"
              placeholder="https://github.com/owner/repo"
              value={gitUrl}
              onChange={(e) => setGitUrl(e.target.value)}
              required
            />
            <input
              type="text"
              placeholder="Optional slug (e.g. demo-site)"
              value={slugInput}
              onChange={(e) => setSlugInput(e.target.value)}
            />
            <button className="deploy-btn" type="submit" disabled={deploying}>
              <Rocket size={15} /> {deploying ? "Queueing..." : "Deploy"}
            </button>
          </form>
          {deployError && <p className="deploy-error-text">{deployError}</p>}
          {deployStatus === "ready" && deployUrl && (
            <div className="deploy-result-row">
              <span>Live URL: <strong>{deployUrl}</strong></span>
              <a className="deploy-open-btn" href={deployUrl} target="_blank" rel="noreferrer">
                Open <ExternalLink size={14} />
              </a>
            </div>
          )}
          {deployStatus === "failed" && failReason && (
            <p className="deploy-error-text">Failed: {failReason}</p>
          )}
        </section>
      )}

      <section className="deploy-logs-grid">
        <div className="panel deploy-log-panel">
          <div className="panel-heading">
            <div>
              <h3>Build logs</h3>
              <p>Logs are live. Replay after reconnect is supported.</p>
            </div>
            <span className="panel-tag">{buildLogs.length} LINES</span>
          </div>
          <div className="deploy-log-scroll">
            {buildLogs.length === 0 && (
              <p className="deploy-empty">
                {activeSlug ? "Waiting for build logs..." : "No active build selected."}
              </p>
            )}
            {buildLogs.map((entry, idx) => (
              <div key={idx} className={`log-line log-${entry.level.toLowerCase()}`}>
                <span className="log-ts">{entry.ts}</span>
                <span className="log-lvl">{entry.level}</span>
                <span className="log-txt">{entry.text}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="panel deploy-log-panel">
          <div className="panel-heading">
            <div>
              <h3>Runtime logs</h3>
              <p>Polls GET /runtime-logs every 5 seconds (newest first).</p>
            </div>
            <span className="panel-tag">{runtimeLogs.length} EVENTS</span>
          </div>
          <div className="deploy-log-scroll">
            {runtimeUnavailable ? (
              <p className="deploy-empty">{runtimeUnavailable}</p>
            ) : runtimeLogs.length === 0 ? (
              <p className="deploy-empty">No runtime requests recorded yet.</p>
            ) : (
              <table className="runtime-table">
                <thead>
                  <tr>
                    <th>TIME</th>
                    <th>METHOD</th>
                    <th>PATH</th>
                    <th>IP</th>
                    <th>STATUS</th>
                  </tr>
                </thead>
                <tbody>
                  {runtimeLogs.map((row) => (
                    <tr key={row.id}>
                      <td>{row.ts ? new Date(row.ts * 1000).toLocaleTimeString() : "—"}</td>
                      <td>{row.method}</td>
                      <td className="rt-path">{row.path}</td>
                      <td>{row.ip}</td>
                      <td>
                        <span className={`rt-status ${statusClass(row.status)}`}>
                          {row.status}
                          {row.status === 429 ? " (429)" : ""}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
