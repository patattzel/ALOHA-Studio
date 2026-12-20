import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export interface DirectLlmEditPlan {
  summary: string;
  why?: string;
  files: Array<{
    path: string;
    content: string;
  }>;
}

export interface DirectLlmRunResult {
  summary: string;
  why?: string;
  editedFiles: string[];
  costUsd: number;
  rawLog: string;
}

function listContextFiles(appRepoDir: string): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === ".git" || entry === "data" || entry === "uploads" || entry === "vendor") continue;
      const full = join(dir, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full);
      } else if (
        st.isFile() &&
        st.size < 40_000 &&
        (entry === "project-notes.json" || entry === "ui-checks.json" || entry === "kernbox.sql" || /\.(lua|etlua|css|md)$/i.test(entry))
      ) {
        const rel = relative(appRepoDir, full).replace(/\\/g, "/");
        out.push({ path: rel, content: readFileSync(full, "utf8") });
      }
    }
  };
  walk(appRepoDir);
  const layout = out.find(f => f.path === "views/layout.etlua")?.content;
  const optional = ["static/css/base.css", "static/css/components.css"];
  return out
    .filter(f => !layout || !optional.includes(f.path) || layout.includes(f.path))
    .sort((a, b) => Number(b.path.startsWith("tests/") || b.path === "ui-checks.json") - Number(a.path.startsWith("tests/") || a.path === "ui-checks.json"))
    .slice(0, 14);
}

function extractJsonPlan(text: string): DirectLlmEditPlan {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i) || text.match(/\{[\s\S]*"files"\s*:\s*\[[\s\S]*\]\s*\}/);
  const rawJson = fenced ? (fenced[1] ?? fenced[0]) : text;
  const parsed = JSON.parse(rawJson) as Partial<DirectLlmEditPlan>;
  if (!Array.isArray(parsed.files)) {
    throw new Error("Model response did not include a valid files array");
  }
  return {
    why: typeof parsed.why === "string" ? parsed.why.trim() : undefined,
    summary: typeof parsed.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : "Updated ALOHA app files",
    files: parsed.files
      .filter((f): f is { path: string; content: string } => Boolean(f && typeof f.path === "string" && typeof f.content === "string"))
  };
}

export async function runDirectLlmAgent(opts: {
  proxyBaseUrl: string;
  runToken: string;
  provider: "anthropic" | "openai" | "gemini" | "openrouter" | "ollama" | "custom";
  model: string;
  appRepoDir: string;
  prompt: string;
  signal?: AbortSignal;
  onCard?: (title: string, detail?: string) => void;
}): Promise<DirectLlmRunResult> {
  const files = listContextFiles(opts.appRepoDir);
  const contextText = files.map((f) => `--- FILE: ${f.path} ---\n${f.content}`).join("\n\n");

  const systemPrompt = [
    "You are an expert ALOHA stack engineer (OpenResty + plain Lua Lapis 1.20 + HTMX + Alpine.js + SQLite).",
    "Follow AGENTS.md strictly. Use HTML-escaped <%= %> in .etlua templates (and <% content_for(\"inner\") %> in layout), and zero external CDNs. Adapt the design to the human’s brief. UI Kit components and theme tokens are optional.",
    "Write a concise history title and user goal in the user’s language. Omit private data, secrets and verbatim prompts.",
    "Return ONLY valid JSON with this exact schema:",
    '{"summary":"Short plain-language explanation of changes","why":"Why this change helps the user","files":[{"path":"relative/file.lua","content":"full file content"}]}'
  ].join("\n");

  const userPrompt = `Current app workspace files:\n${contextText}\n\nTask:\n${opts.prompt}`;
  opts.onCard?.("Preparing workspace context", `Loaded ${files.length} files for ${opts.model}`);

  let responseText = "";
  let costUsd = 0;
  let rawLog = "";

  if (opts.provider === "anthropic") {
    const res = await fetch(`${opts.proxyBaseUrl}/anthropic/v1/messages`, {
      method: "POST", signal: opts.signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": opts.runToken,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: 4096,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }]
      })
    });
    rawLog = await res.text();
    if (!res.ok) throw new Error(`Anthropic proxy returned ${res.status}: ${rawLog.slice(0, 300)}`);
    const json = JSON.parse(rawLog) as {
      content?: Array<{ text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    responseText = json.content?.map((c) => c.text ?? "").join("\n") ?? "";
    const inTok = json.usage?.input_tokens ?? 0;
    const outTok = json.usage?.output_tokens ?? 0;
    costUsd = Math.round(((inTok * 3 + outTok * 15) / 1_000_000) * 10000) / 10000;
  } else if (opts.provider === "gemini") {
    const res = await fetch(
      `${opts.proxyBaseUrl}/gemini/v1beta/models/${encodeURIComponent(opts.model)}:generateContent?key=${encodeURIComponent(opts.runToken)}`,
      {
        method: "POST", signal: opts.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: { responseMimeType: "application/json" }
        })
      }
    );
    rawLog = await res.text();
    if (!res.ok) throw new Error(`Gemini proxy returned ${res.status}: ${rawLog.slice(0, 300)}`);
    const json = JSON.parse(rawLog) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    responseText = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("\n") ?? "";
    const inTok = json.usageMetadata?.promptTokenCount ?? 0;
    const outTok = json.usageMetadata?.candidatesTokenCount ?? 0;
    costUsd = Math.round(((inTok * 0.5 + outTok * 3) / 1_000_000) * 10000) / 10000;
  } else {
    // OpenAI, OpenRouter, Ollama, or Custom OpenAI-compatible (LlmProxy routes by spec.provider)
    const res = await fetch(`${opts.proxyBaseUrl}/openai/v1/chat/completions`, {
      method: "POST", signal: opts.signal,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${opts.runToken}`
      },
      body: JSON.stringify({
        model: opts.model,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ]
      })
    });
    rawLog = await res.text();
    if (!res.ok) throw new Error(`LLM proxy returned ${res.status}: ${rawLog.slice(0, 300)}`);
    const json = JSON.parse(rawLog) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    responseText = json.choices?.[0]?.message?.content ?? "";
    const inTok = json.usage?.prompt_tokens ?? 0;
    const outTok = json.usage?.completion_tokens ?? 0;
    costUsd = opts.provider === "ollama" ? 0 : Math.round(((inTok * 1.5 + outTok * 6) / 1_000_000) * 10000) / 10000;
  }

  const plan = extractJsonPlan(responseText);
  const repoRoot = resolve(opts.appRepoDir);
  const editedFiles: string[] = [];

  for (const file of plan.files) {
    if (file.path.includes("\0")) {
      throw new Error("Null byte rejected in file path");
    }
    const stripped = file.path.replace(/^\/+/, "").replace(/\\/g, "/");
    const absTarget = resolve(repoRoot, stripped);
    const normRel = relative(repoRoot, absTarget).replace(/\\/g, "/");
    if (!normRel || normRel.startsWith("..") || isAbsolute(normRel)) {
      throw new Error(`Unsafe file path rejected: ${file.path}`);
    }
    const segs = normRel.split("/");
    if (
      segs[0] === ".git" ||
      segs[0] === "data" ||
      segs[0] === "uploads" ||
      segs[0] === ".aloha-agents.log" ||
      segs.includes(".git")
    ) {
      continue;
    }
    let cur = repoRoot;
    for (const seg of segs) {
      cur = join(cur, seg);
      if (existsSync(cur) && lstatSync(cur).isSymbolicLink()) {
        throw new Error(`Symbolic link target rejected: ${normRel}`);
      }
    }
    mkdirSync(resolve(absTarget, ".."), { recursive: true, mode: 0o2770 });
    writeFileSync(absTarget, file.content, { encoding: "utf8", mode: 0o660 });
    editedFiles.push(normRel);
    opts.onCard?.(`Updated ${normRel}`);
  }

  return {
    summary: plan.summary,
    why: plan.why,
    editedFiles,
    costUsd,
    rawLog
  };
}
