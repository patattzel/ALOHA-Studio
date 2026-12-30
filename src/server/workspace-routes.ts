import type { Express } from "express";
import type { StudioServerOptions } from "./studio-server.js";
import crypto from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { withRepoEntry, writeRepoEntry } from "./security/repo-files.js";

type Dependencies = Pick<StudioServerOptions, "timeMachine">;

export function workspaceRoutes(
  app: Express,
  options: Dependencies
) {
  app.post("/api/workspace/upload-image", (req, res) => {
    try {
      const rawFilename = typeof req.body?.filename === "string" ? req.body.filename : "screenshot.png";
      const mimeType = typeof req.body?.mimeType === "string" ? req.body.mimeType.toLowerCase() : "";
      const dataBase64 = typeof req.body?.dataBase64 === "string" ? req.body.dataBase64 : "";
      const extMap: Record<string, string> = {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/jpg": "jpg",
        "image/webp": "webp",
        "image/gif": "gif"
      };
      const ext = extMap[mimeType];
      if (!ext || !dataBase64) {
        res.status(400).json({ error: "Only PNG, JPEG, WebP, or GIF images are supported." });
        return;
      }
      const stripped = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
      const buf = Buffer.from(stripped, "base64");
      if (buf.length === 0 || buf.length > 8 * 1024 * 1024) {
        res.status(400).json({ error: "Image must be between 1 byte and 8 MB." });
        return;
      }
      const baseSlug =
        rawFilename
          .replace(/\.[^.]+$/, "")
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "image";
      const fileName = `${crypto.randomUUID()}-${baseSlug}.${ext}`;
      const relativePath = `.aloha-context/uploads/${fileName}`;
      const tm = options.timeMachine;
      writeRepoEntry(tm.options.appRepoDir, tm.resolveSafeRepoPath(relativePath), buf);
      res.json({ ok: true, relativePath, bytes: buf.length });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/skills", (_req, res) => {
    try {
      const tm = options.timeMachine;
      const skillsRoot = tm.resolveSafeRepoPath(".agents/skills");
      const skills: Array<{ slug: string; name: string; description: string; path: string }> = [];
      if (existsSync(skillsRoot)) {
        for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9_-]{0,48}$/.test(entry.name)) continue;
          const skillMd = tm.resolveSafeRepoPath(`.agents/skills/${entry.name}/SKILL.md`);
          if (!existsSync(skillMd)) continue;
          const content = tm.readRepoFile(`.agents/skills/${entry.name}/SKILL.md`);
          const nameMatch = content.match(/^name:\s*(.+)$/m);
          const descMatch = content.match(/^description:\s*(.+)$/m);
          skills.push({
            slug: entry.name,
            name: (nameMatch?.[1] || entry.name).trim().replace(/^['"]|['"]$/g, ""),
            description: (descMatch?.[1] || "").trim().replace(/^['"]|['"]$/g, ""),
            path: `.agents/skills/${entry.name}/SKILL.md`
          });
        }
      }
      const agentsMdPath = tm.resolveSafeRepoPath("AGENTS.md");
      const hasAgentsMd = existsSync(agentsMdPath);
      res.json({ ok: true, skills, hasAgentsMd });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/skills/content", (req, res) => {
    try {
      const slug = typeof req.query.slug === "string" ? req.query.slug.trim() : "";
      const tm = options.timeMachine;
      if (slug === "__agents__") {
        const p = tm.resolveSafeRepoPath("AGENTS.md");
        res.json({ slug, path: "AGENTS.md", content: existsSync(p) ? tm.readRepoFile("AGENTS.md") : "" });
        return;
      }
      if (!/^[a-z0-9][a-z0-9_-]{0,48}$/.test(slug)) {
        res.status(400).json({ error: "Invalid skill slug" });
        return;
      }
      const p = tm.resolveSafeRepoPath(`.agents/skills/${slug}/SKILL.md`);
      if (!existsSync(p)) {
        res.status(404).json({ error: "Skill not found" });
        return;
      }
      res.json({ slug, path: `.agents/skills/${slug}/SKILL.md`, content: tm.readRepoFile(`.agents/skills/${slug}/SKILL.md`) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put("/api/skills", (req, res) => {
    try {
      const slug = typeof req.body?.slug === "string" ? req.body.slug.trim().toLowerCase() : "";
      const content = typeof req.body?.content === "string" ? req.body.content : "";
      const tm = options.timeMachine;
      if (slug === "__agents__") {
        writeRepoEntry(tm.options.appRepoDir, tm.resolveSafeRepoPath("AGENTS.md"), content);
        res.json({ ok: true, slug, path: "AGENTS.md" });
        return;
      }
      if (!/^[a-z0-9][a-z0-9_-]{0,48}$/.test(slug)) {
        res.status(400).json({ error: "Skill slug must be lowercase letters, numbers, dashes, or underscores." });
        return;
      }
      writeRepoEntry(tm.options.appRepoDir, tm.resolveSafeRepoPath(`.agents/skills/${slug}/SKILL.md`), content);
      res.json({ ok: true, slug, path: `.agents/skills/${slug}/SKILL.md` });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/skills", (req, res) => {
    try {
      const slug = typeof req.body?.slug === "string" ? req.body.slug.trim().toLowerCase() : "";
      if (!/^[a-z0-9][a-z0-9_-]{0,48}$/.test(slug)) {
        res.status(400).json({ error: "Invalid skill slug" });
        return;
      }
      const tm = options.timeMachine;
      const dir = tm.resolveSafeRepoPath(`.agents/skills/${slug}`);
      if (existsSync(dir)) withRepoEntry(tm.options.appRepoDir, dir, false,
        path => rmSync(path, { recursive: true, force: true }));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
