"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Github } from "lucide-react";
import { Fira_Code } from "next/font/google";
import axios from "axios";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:9000";
const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL || "http://localhost:9002";

const firaCode = Fira_Code({ subsets: ["latin"] });

export default function Home() {
  const [repoURL, setURL] = useState<string>("");
  const [slugInput, setSlugInput] = useState<string>("");
  const [apiToken, setApiToken] = useState<string>("");
  const [logs, setLogs] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [deployPreviewURL, setDeployPreviewURL] = useState<string | undefined>();

  const socketRef = useRef<Socket | null>(null);
  const logContainerRef = useRef<HTMLElement>(null);

  const isValidURL: [boolean, string | null] = useMemo(() => {
    if (!repoURL || repoURL.trim() === "") return [false, null];
    const regex = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^\/]+)\/([^\/]+)(?:\/)?$/;
    return [regex.test(repoURL), "Enter valid Github Repository URL"];
  }, [repoURL]);

  const handleSocketIncommingMessage = useCallback((message: string) => {
    try {
      const parsed = JSON.parse(message);
      if (parsed && typeof parsed.log === "string") {
        setLogs((prev) => [...prev, parsed.log]);
        logContainerRef.current?.scrollIntoView({ behavior: "smooth" });
      }
    } catch {
      // Ignore malformed socket payloads
    }
  }, []);

  useEffect(() => {
    const socket = io(SOCKET_URL, {
      autoConnect: false,
      auth: { token: apiToken },
    });
    socket.on("message", handleSocketIncommingMessage);
    socket.on("error", (msg: string) => setErrorMsg(String(msg)));
    socketRef.current = socket;

    return () => {
      socket.off("message", handleSocketIncommingMessage);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [apiToken, handleSocketIncommingMessage]);

  const handleClickDeploy = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setLogs([]);

    try {
      const payload: { gitURL: string; slug?: string } = { gitURL: repoURL.trim() };
      if (slugInput.trim()) {
        payload.slug = slugInput.trim();
      }

      const { data } = await axios.post(`${API_URL}/project`, payload, {
        headers: apiToken ? { Authorization: `Bearer ${apiToken}` } : undefined,
      });

      if (data && data.data) {
        const { projectSlug, url } = data.data;
        setDeployPreviewURL(url);
        if (socketRef.current) {
          if (!socketRef.current.connected) {
            socketRef.current.connect();
          }
          socketRef.current.emit("subscribe", `logs:${projectSlug}`);
        }
      }
    } catch (err: unknown) {
      const msg = axios.isAxiosError(err)
        ? err.response?.data?.error || err.message
        : "Deployment request failed";
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [apiToken, repoURL, slugInput]);

  return (
    <main className="flex justify-center items-center h-[100vh]">
      <div className="w-[600px]">
        <span className="flex justify-start items-center gap-2">
          <Github className="text-5xl" />
          <Input
            disabled={loading}
            value={repoURL}
            onChange={(e) => setURL(e.target.value)}
            type="url"
            placeholder="Github URL"
          />
        </span>
        <Input
          disabled={loading}
          value={slugInput}
          onChange={(e) => setSlugInput(e.target.value)}
          type="text"
          placeholder="Optional custom slug"
          className="mt-2"
        />
        <Input
          disabled={loading}
          value={apiToken}
          onChange={(e) => setApiToken(e.target.value)}
          type="password"
          placeholder="Platform API Token"
          className="mt-2"
        />
        <Button
          onClick={handleClickDeploy}
          disabled={!isValidURL[0] || loading}
          className="w-full mt-3"
        >
          {loading ? "In Progress" : "Deploy"}
        </Button>
        {errorMsg && (
          <div className="mt-2 bg-red-950 text-red-300 py-2 px-3 rounded-lg text-sm">
            {errorMsg}
          </div>
        )}
        {deployPreviewURL && (
          <div className="mt-2 bg-slate-900 py-4 px-2 rounded-lg">
            <p>
              Preview URL{" "}
              <a
                target="_blank"
                rel="noreferrer"
                className="text-sky-400 bg-sky-950 px-3 py-2 rounded-lg"
                href={deployPreviewURL}
              >
                {deployPreviewURL}
              </a>
            </p>
          </div>
        )}
        {logs.length > 0 && (
          <div
            className={`${firaCode.className} text-sm text-green-500 logs-container mt-5 border-green-500 border-2 rounded-lg p-4 h-[300px] overflow-y-auto`}
          >
            <pre className="flex flex-col gap-1">
              {logs.map((log, i) => (
                <code
                  ref={logs.length - 1 === i ? logContainerRef : undefined}
                  key={i}
                >{`> ${log}`}</code>
              ))}
            </pre>
          </div>
        )}
      </div>
    </main>
  );
}
