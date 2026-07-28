import { getClaudeConfig } from "./agent/claude";
import { getOllamaConfig } from "./agent/ollama";

export type HealthState = {
  proxy: { ok: boolean; ready: boolean; detail: string };
  ollama: { ok: boolean; detail: string };
};

export async function checkHealth(): Promise<HealthState> {
  const proxyUrl = getClaudeConfig().baseUrl.replace(/\/$/, "");
  const ollamaUrl = getOllamaConfig().baseUrl.replace(/\/$/, "");

  let proxy: HealthState["proxy"] = { ok: false, ready: false, detail: "unreachable" };
  let ollama: HealthState["ollama"] = { ok: false, detail: "unreachable" };

  try {
    const res = await fetch(`${proxyUrl}/health`, { signal: AbortSignal.timeout(3000) });
    const text = await res.text();
    proxy.ok = res.ok;
    try {
      const j = JSON.parse(text) as { ready?: boolean; status?: string };
      proxy.ready = Boolean(j.ready);
      proxy.detail = j.ready ? "ready" : j.status || text.slice(0, 80);
    } catch {
      proxy.detail = text.slice(0, 80);
    }
  } catch (e) {
    proxy.detail = String(e);
  }

  try {
    const res = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
    ollama.ok = res.ok;
    if (res.ok) {
      const j = (await res.json()) as { models?: { name: string }[] };
      const n = j.models?.length ?? 0;
      ollama.detail = n ? `${n} model(s)` : "no models";
    } else {
      ollama.detail = `HTTP ${res.status}`;
    }
  } catch (e) {
    ollama.detail = String(e);
  }

  return { proxy, ollama };
}
