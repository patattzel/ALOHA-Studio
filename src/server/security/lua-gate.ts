import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { LuaGateIssue, LuaGateResult } from "../../shared/types.js";

const validSyntax = new Set<string>();

const LUAJIT_BYTECODE_MAGIC = Buffer.from([0x1b, 0x4c, 0x4a]); // \x1bLJ
const SKIPPED_ROOTS = new Set([".git", "data", "uploads"]);
const DEFAULT_LUAJIT_BIN = "luajit";

export interface LuaGateOptions {
  safeMode: boolean;
  luajitBin?: string;
}

interface EtluaChunk {
  kind: "text" | "code" | "escape" | "raw";
  content: string;
  startLine: number;
  endLine: number;
}

interface LuaToken {
  type: "ident" | "string" | "number" | "punct";
  value: string;
  line: number;
}

function countNewlines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      count++;
    }
  }
  return count;
}

function makeLongBracketString(text: string): string {
  let eqCount = 0;
  while (text.includes(`]${"=".repeat(eqCount)}]`)) {
    eqCount++;
  }
  const eq = "=".repeat(eqCount);
  // Lua strips a single leading newline immediately after an opening long bracket.
  const prefix = text.startsWith("\n") || text.startsWith("\r\n") ? "\n" : "";
  return `[${eq}[${prefix}${text}]${eq}]`;
}

function scanLuaLongBracketEnd(source: string, openPos: number): number | null {
  if (source[openPos] !== "[") {
    return null;
  }
  let idx = openPos + 1;
  let eqCount = 0;
  while (idx < source.length && source[idx] === "=") {
    eqCount++;
    idx++;
  }
  if (source[idx] !== "[") {
    return null;
  }
  const closer = `]${"=".repeat(eqCount)}]`;
  const closeIdx = source.indexOf(closer, idx + 1);
  if (closeIdx === -1) {
    return source.length;
  }
  return closeIdx + closer.length;
}

function scanEtluaTagClose(
  source: string,
  bodyStart: number
): { closeStart: number; closeEnd: number; trimTrailingNewline: boolean } | null {
  let i = bodyStart;
  while (i < source.length) {
    const ch = source[i];

    // Check closing tags before single-char scanning
    if (source.startsWith("-%>", i)) {
      return { closeStart: i, closeEnd: i + 3, trimTrailingNewline: true };
    }
    if (source.startsWith("%>", i)) {
      return { closeStart: i, closeEnd: i + 2, trimTrailingNewline: false };
    }

    // Quoted Lua strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Lua long bracket strings [[...]] or [=[...]=]
    if (ch === "[") {
      const end = scanLuaLongBracketEnd(source, i);
      if (end !== null) {
        i = end;
        continue;
      }
    }

    // Lua comments (--[[...]] or -- ...)
    if (ch === "-" && source[i + 1] === "-") {
      if (source[i + 2] === "[") {
        const end = scanLuaLongBracketEnd(source, i + 2);
        if (end !== null) {
          i = end;
          continue;
        }
      }
      // Single-line comment: stops at newline OR closing %> / -%>
      i += 2;
      while (i < source.length) {
        if (source.startsWith("-%>", i) || source.startsWith("%>", i) || source[i] === "\n") {
          break;
        }
        i++;
      }
      continue;
    }

    i++;
  }
  return null;
}

export function parseEtluaTemplate(source: string): {
  chunks: EtluaChunk[];
  unclosedAtLine: number | null;
} {
  const chunks: EtluaChunk[] = [];
  let cursor = 0;
  let line = 1;

  while (cursor < source.length) {
    const tagIdx = source.indexOf("<%", cursor);
    if (tagIdx === -1) {
      const text = source.slice(cursor);
      if (text.length > 0) {
        const nl = countNewlines(text);
        chunks.push({ kind: "text", content: text, startLine: line, endLine: line + nl });
        line += nl;
      }
      break;
    }

    if (tagIdx > cursor) {
      const text = source.slice(cursor, tagIdx);
      const nl = countNewlines(text);
      chunks.push({ kind: "text", content: text, startLine: line, endLine: line + nl });
      line += nl;
    }

    const modifier = source[tagIdx + 2];
    let kind: "code" | "escape" | "raw" = "code";
    let bodyStart = tagIdx + 2;
    if (modifier === "=") {
      kind = "escape";
      bodyStart += 1;
    } else if (modifier === "-") {
      kind = "raw";
      bodyStart += 1;
    }

    const closeInfo = scanEtluaTagClose(source, bodyStart);
    if (!closeInfo) {
      return { chunks, unclosedAtLine: line };
    }

    const body = source.slice(bodyStart, closeInfo.closeStart);
    const bodyNewlines = countNewlines(body);
    chunks.push({
      kind,
      content: body,
      startLine: line,
      endLine: line + bodyNewlines
    });
    line += bodyNewlines;
    cursor = closeInfo.closeEnd;

    if (closeInfo.trimTrailingNewline) {
      if (source.startsWith("\r\n", cursor)) {
        cursor += 2;
        line += 1;
      } else if (source[cursor] === "\n") {
        cursor += 1;
        line += 1;
      }
    }
  }

  return { chunks, unclosedAtLine: null };
}

export function compileEtluaToLua(source: string): {
  luaCode: string;
  luaLineToEtluaLine: number[];
  chunks: EtluaChunk[];
  unclosedAtLine: number | null;
  emptyExprLines: number[];
} {
  const { chunks, unclosedAtLine } = parseEtluaTemplate(source);
  const lines: string[] = [];
  const luaLineToEtluaLine: number[] = [];
  const emptyExprLines: number[] = [];

  const pushLuaLines = (code: string, etluaLine: number): void => {
    const split = code.split("\n");
    for (let i = 0; i < split.length; i++) {
      lines.push(split[i]);
      luaLineToEtluaLine.push(etluaLine + i);
    }
  };

  pushLuaLines("local _b = {}", 1);
  pushLuaLines("local function _e(v) return tostring(v) end", 1);

  for (const chunk of chunks) {
    if (chunk.kind === "text") {
      const lit = makeLongBracketString(chunk.content);
      const litParts = lit.split("\n");
      lines.push(`_b[#_b+1] = ${litParts[0]}`);
      luaLineToEtluaLine.push(chunk.startLine);
      for (let i = 1; i < litParts.length; i++) {
        lines.push(litParts[i]);
        luaLineToEtluaLine.push(chunk.startLine + i);
      }
    } else if (chunk.kind === "code") {
      pushLuaLines(chunk.content, chunk.startLine);
    } else if (chunk.kind === "escape") {
      if (chunk.content.trim().length === 0) {
        emptyExprLines.push(chunk.startLine);
      }
      lines.push("_b[#_b+1] = _e(");
      luaLineToEtluaLine.push(chunk.startLine);
      pushLuaLines(chunk.content, chunk.startLine);
      lines.push(")");
      luaLineToEtluaLine.push(chunk.endLine);
    } else {
      if (chunk.content.trim().length === 0) {
        emptyExprLines.push(chunk.startLine);
      }
      lines.push("_b[#_b+1] = tostring(");
      luaLineToEtluaLine.push(chunk.startLine);
      pushLuaLines(chunk.content, chunk.startLine);
      lines.push(")");
      luaLineToEtluaLine.push(chunk.endLine);
    }
  }

  lines.push("return table.concat(_b)");
  luaLineToEtluaLine.push(chunks[chunks.length - 1]?.endLine ?? 1);

  return {
    luaCode: `${lines.join("\n")}\n`,
    luaLineToEtluaLine,
    chunks,
    unclosedAtLine,
    emptyExprLines
  };
}

function tokenizeLua(source: string, initialLine = 1): LuaToken[] {
  const tokens: LuaToken[] = [];
  let i = 0;
  let line = initialLine;

  const advance = (end: number): void => {
    for (let k = i; k < end; k++) {
      if (source.charCodeAt(k) === 10) line++;
    }
    i = end;
  };

  while (i < source.length) {
    const ch = source[i];

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\v") {
      if (ch === "\n") line++;
      i++;
      continue;
    }

    // Comments
    if (ch === "-" && source[i + 1] === "-") {
      if (source[i + 2] === "[") {
        const end = scanLuaLongBracketEnd(source, i + 2);
        if (end !== null) {
          advance(end);
          continue;
        }
      }
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        i++;
      }
      continue;
    }

    // Long strings [[...]] or [=[...]=]
    if (ch === "[") {
      const end = scanLuaLongBracketEnd(source, i);
      if (end !== null) {
        const startLine = line;
        const raw = source.slice(i, end);
        const eqMatch = raw.match(/^\[(=*)\[/);
        const eqLen = eqMatch ? eqMatch[1].length : 0;
        let inner = raw.slice(2 + eqLen, raw.length - (2 + eqLen));
        if (inner.startsWith("\r\n")) inner = inner.slice(2);
        else if (inner.startsWith("\n")) inner = inner.slice(1);
        tokens.push({ type: "string", value: inner, line: startLine });
        advance(end);
        continue;
      }
    }

    // Quoted strings
    if (ch === '"' || ch === "'") {
      const startLine = line;
      const quote = ch;
      let val = "";
      i++;
      while (i < source.length) {
        const c = source[i];
        if (c === "\\") {
          const next = source[i + 1];
          if (next === "z") {
            i += 2;
            while (i < source.length && /\s/.test(source[i])) {
              if (source[i] === "\n") line++;
              i++;
            }
            continue;
          }
          const hex = next === "x" && source.slice(i + 2, i + 4);
          const decimal = source.slice(i + 1, i + 4).match(/^\d{1,3}/)?.[0];
          if (hex && /^[\da-f]{2}$/i.test(hex)) {
            val += String.fromCharCode(parseInt(hex, 16));
            i += 4;
            continue;
          }
          if (decimal) {
            val += String.fromCharCode(parseInt(decimal, 10));
            i += 1 + decimal.length;
            continue;
          }
          if (next === "\n") line++;
          val += next ?? "";
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        if (c === "\n") line++;
        val += c;
        i++;
      }
      tokens.push({ type: "string", value: val, line: startLine });
      continue;
    }

    // Identifiers and keywords
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
      const start = i;
      i++;
      while (i < source.length) {
        const c = source[i];
        if (
          (c >= "a" && c <= "z") ||
          (c >= "A" && c <= "Z") ||
          (c >= "0" && c <= "9") ||
          c === "_"
        ) {
          i++;
        } else {
          break;
        }
      }
      tokens.push({ type: "ident", value: source.slice(start, i), line });
      continue;
    }

    // Numbers
    if ((ch >= "0" && ch <= "9") || (ch === "." && source[i + 1] >= "0" && source[i + 1] <= "9")) {
      const start = i;
      i++;
      while (i < source.length && /[0-9a-fA-FxXpPeE._+-]/.test(source[i])) {
        if ((source[i] === "+" || source[i] === "-") && !/[eEpP]/.test(source[i - 1])) {
          break;
        }
        i++;
      }
      tokens.push({ type: "number", value: source.slice(start, i), line });
      continue;
    }

    // Multi-char operators / punctuation
    const three = source.slice(i, i + 3);
    if (three === "...") {
      tokens.push({ type: "punct", value: three, line });
      i += 3;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (
      two === ".." ||
      two === "==" ||
      two === "~=" ||
      two === "<=" ||
      two === ">=" ||
      two === "::"
    ) {
      tokens.push({ type: "punct", value: two, line });
      i += 2;
      continue;
    }

    tokens.push({ type: "punct", value: ch, line });
    i++;
  }

  return tokens;
}

function matchMemberAccess(
  tokens: LuaToken[],
  idx: number,
  objName: string,
  members: Set<string>
): string | null {
  const base = tokens[idx];
  if (!base || base.type !== "ident" || base.value !== objName) {
    return null;
  }
  const op = tokens[idx + 1];
  const member = tokens[idx + 2];
  if (!op || !member) return null;

  if (
    op.type === "punct" &&
    (op.value === "." || op.value === ":") &&
    member.type === "ident" &&
    members.has(member.value)
  ) {
    return member.value;
  }

  if (
    op.type === "punct" &&
    op.value === "[" &&
    member.type === "string" &&
    members.has(member.value) &&
    tokens[idx + 3]?.type === "punct" &&
    tokens[idx + 3].value === "]"
  ) {
    return member.value;
  }

  return null;
}

const DANGEROUS_DEBUG_METHODS = new Set([
  "getregistry",
  "getinfo",
  "getupvalue",
  "setupvalue",
  "upvaluejoin",
  "sethook",
  "setmetatable"
]);

const DANGEROUS_LOAD_FUNCS = new Set([
  "load",
  "loadstring",
  "loadfile",
  "dofile"
]);

const DANGEROUS_PACKAGE_MEMBERS = new Set([
  "loadlib",
  "loaders",
  "searchers",
  "preload",
  "path",
  "cpath"
]);

// Only a closed expression made entirely of string literals, grouping and ..
// can be folded safely. In particular, a call on a literal is still dynamic.
function literalSql(tokens: LuaToken[], start: number, end: number): boolean {
  let depth = 0;
  let expectString = true;
  for (let i = start; i < end; i++) {
    const t = tokens[i];
    if (expectString && t.type === "string") expectString = false;
    else if (t.type !== "punct") return false;
    else if (expectString && t.value === "(") depth++;
    else if (!expectString && t.value === ")" && depth > 0) depth--;
    else if (!expectString && t.value === "..") expectString = true;
    else return false;
  }
  return !expectString && depth === 0;
}

function dynamicSqlLine(
  tokens: LuaToken[], start: number, end: number, concatVars: Map<string, number>
): number | undefined {
  for (let i = start; i < end; i++) {
    const t = tokens[i];
    if (t.type === "punct" && t.value === "..") {
      return literalSql(tokens, start, end) ? undefined : t.line;
    }
  }
  // Preserve the source of a concatenated query across aliases and grouping.
  while (end - start >= 3 && tokens[start].type === "punct" && tokens[start].value === "(" &&
         tokens[end - 1].type === "punct" && tokens[end - 1].value === ")") {
    start++;
    end--;
  }
  return end - start === 1 && tokens[start].type === "ident" ? concatVars.get(tokens[start].value) : undefined;
}

function checkLuaTokensSafeMode(
  tokens: LuaToken[],
  relPath: string,
  mapLine?: (luaLine: number) => number,
  concatVars = new Map<string, number>()
): LuaGateIssue[] {
  const issues: LuaGateIssue[] = [];
  const resolveLine = (l: number) => (mapLine ? mapLine(l) : l);

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;

    // Track variables built via string concatenation (e.g. local sql = "SELECT " .. id)
    if (
      tok.type === "ident" &&
      tokens[i + 1]?.type === "punct" &&
      tokens[i + 1].value === "=" &&
      prev?.value !== "." &&
      prev?.value !== ":"
    ) {
      const exprStart = i + 2;
      let j = exprStart;
      let depth = 0;
      while (j < tokens.length) {
        const t = tokens[j];
        if (t.type === "punct" && (t.value === "(" || t.value === "{" || t.value === "[")) {
          depth++;
        } else if (
          t.type === "punct" &&
          (t.value === ")" || t.value === "}" || t.value === "]")
        ) {
          if (depth === 0) break;
          depth--;
        } else if (
          depth === 0 &&
          j > exprStart &&
          (t.value === ";" ||
            (t.type === "ident" &&
              (t.value === "local" ||
                t.value === "return" ||
                t.value === "if" ||
                t.value === "for" ||
                t.value === "while" ||
                t.value === "end" ||
                t.value === "function" ||
                tokens[j + 1]?.value === "=" ||
                tokens[j + 1]?.value === "(" ||
                tokens[j + 1]?.value === "." ||
                tokens[j + 1]?.value === ":")))
        ) {
          if (
            t.value !== ";" &&
            (tokens[j - 1]?.value === ".." || tokens[j - 1]?.value === "+" || tokens[j - 1]?.value === ",")
          ) {
            j++;
            continue;
          }
          break;
        }
        j++;
      }
      const concatLine = dynamicSqlLine(tokens, exprStart, j, concatVars);
      if (concatLine !== undefined) {
        concatVars.set(tok.value, concatLine);
      } else if (prev?.type === "ident" && prev.value === "local") {
        // A reassignment may only run on one branch. Keep the earlier risk
        // until a fresh local binding, even if this assignment is constant.
        concatVars.delete(tok.value);
      }
    }

    // 1. ffi identifier, bracket indexing (e.g. package.loaded["ffi"]), or require("ffi"/"ngx.pipe"/"resty.shell")
    if (tok.type === "ident" && tok.value === "ffi") {
      issues.push({
        severity: "block",
        code: "FORBIDDEN_FFI",
        file: relPath,
        line: resolveLine(tok.line),
        message: "Use of LuaJIT FFI is blocked in Safe Mode"
      });
    }

    if (
      tok.type === "punct" &&
      tok.value === "[" &&
      tokens[i + 1]?.type === "string" &&
      tokens[i + 2]?.type === "punct" &&
      tokens[i + 2].value === "]"
    ) {
      const bracketKey = tokens[i + 1].value.replace(/[\\/]+/g, ".");
      if (bracketKey === "ffi" || bracketKey.startsWith("ffi.")) {
        issues.push({
          severity: "block",
          code: "FORBIDDEN_FFI",
          file: relPath,
          line: resolveLine(tok.line),
          message: "Use of LuaJIT FFI via table indexing is blocked in Safe Mode"
        });
      } else if (bracketKey === "ngx.pipe" || bracketKey.startsWith("ngx.pipe.")) {
        issues.push({
          severity: "block",
          code: "FORBIDDEN_NGX_PIPE",
          file: relPath,
          line: resolveLine(tok.line),
          message: "Use of ngx.pipe is blocked in Safe Mode"
        });
      } else if (bracketKey === "resty.shell" || bracketKey.startsWith("resty.shell.")) {
        issues.push({
          severity: "block",
          code: "FORBIDDEN_RESTY_SHELL",
          file: relPath,
          line: resolveLine(tok.line),
          message: "Use of resty.shell is blocked in Safe Mode"
        });
      }
    }

    if (tok.type === "ident" && tok.value === "require") {
      const next1 = tokens[i + 1];
      const next2 = tokens[i + 2];
      const rawName =
        next1?.type === "string"
          ? next1.value
          : next1?.type === "punct" && (next1.value === "(" || next1.value === ",") && next2?.type === "string"
            ? next2.value
            : null;
      const modName = rawName?.replace(/[\\/]+/g, ".") ?? null;
      if (modName === "ffi" || (modName !== null && modName.startsWith("ffi."))) {
        issues.push({
          severity: "block",
          code: "FORBIDDEN_FFI",
          file: relPath,
          line: resolveLine(tok.line),
          message: `require("${modName}") is blocked in Safe Mode`
        });
      } else if (modName === "ngx.pipe" || (modName !== null && modName.startsWith("ngx.pipe."))) {
        issues.push({
          severity: "block",
          code: "FORBIDDEN_NGX_PIPE",
          file: relPath,
          line: resolveLine(tok.line),
          message: `require("${modName}") is blocked in Safe Mode`
        });
      } else if (modName === "resty.shell" || (modName !== null && modName.startsWith("resty.shell."))) {
        issues.push({
          severity: "block",
          code: "FORBIDDEN_RESTY_SHELL",
          file: relPath,
          line: resolveLine(tok.line),
          message: `require("${modName}") is blocked in Safe Mode`
        });
      }
    }

    // 1b. Dynamic code loading: load / loadstring / loadfile / dofile
    if (tok.type === "ident" && DANGEROUS_LOAD_FUNCS.has(tok.value)) {
      const isPropertyKey =
        prev?.type === "punct" && (prev.value === "." || prev.value === ":");
      const isTableFieldKey =
        prev?.type === "punct" &&
        (prev.value === "{" || prev.value === "," || prev.value === ";") &&
        tokens[i + 1]?.type === "punct" &&
        tokens[i + 1].value === "=";
      if (!isPropertyKey && !isTableFieldKey) {
        issues.push({
          severity: "block",
          code: "FORBIDDEN_DYNAMIC_LOAD",
          file: relPath,
          line: resolveLine(tok.line),
          message: `${tok.value}() is blocked in Safe Mode`
        });
      }
    }

    const globalLoadMember =
      matchMemberAccess(tokens, i, "_G", DANGEROUS_LOAD_FUNCS) ??
      matchMemberAccess(tokens, i, "_ENV", DANGEROUS_LOAD_FUNCS);
    if (globalLoadMember) {
      issues.push({
        severity: "block",
        code: "FORBIDDEN_DYNAMIC_LOAD",
        file: relPath,
        line: resolveLine(tok.line),
        message: `${tok.value}.${globalLoadMember} is blocked in Safe Mode`
      });
    }

    // 2. os.execute
    if (matchMemberAccess(tokens, i, "os", new Set(["execute"]))) {
      issues.push({
        severity: "block",
        code: "FORBIDDEN_OS_EXECUTE",
        file: relPath,
        line: resolveLine(tok.line),
        message: "os.execute is blocked in Safe Mode"
      });
    }

    // 3. io.popen
    if (matchMemberAccess(tokens, i, "io", new Set(["popen"]))) {
      issues.push({
        severity: "block",
        code: "FORBIDDEN_IO_POPEN",
        file: relPath,
        line: resolveLine(tok.line),
        message: "io.popen is blocked in Safe Mode"
      });
    }

    const fileAccess = matchMemberAccess(tokens, i, "io", new Set(["open","input","output","lines","tmpfile"]));
    if (fileAccess) {
      issues.push({ severity:"block", code:"FORBIDDEN_FILE_IO", file:relPath, line:resolveLine(tok.line),
        message:"Use aloha.storage instead of direct file access in Safe Mode" });
    }
    if (matchMemberAccess(tokens, i, "os", new Set(["getenv"]))) {
      const offset = tokens[i + 1].value === "[" ? 4 : 3;
      const literal = tokens[i + offset + (tokens[i + offset]?.value === "(" ? 1 : 0)];
      const allowedConfig = relPath === "config.lua" &&
        (literal?.value === "CLOUDRON_POSTGRESQL_URL" || literal?.value === "ALOHA_SESSION_SECRET");
      if (!allowedConfig && (literal?.type !== "string" || !/^(?:ALOHA_(?:SITE_NAME|LIVE_ORIGIN|SAFE_MODE|DB_PATH|UPLOADS_DIR|LOG_QUERIES)|PORT|LAPIS_ENVIRONMENT)$/.test(literal.value))) {
        issues.push({ severity:"block", code:"FORBIDDEN_ENVIRONMENT", file:relPath, line:resolveLine(tok.line),
          message:"This os.getenv call is blocked in Safe Mode. Remove the environment lookup and use the documented SDK for configuration." });
      }
    }
    // 4. package.loadlib / loaders / searchers / path / cpath
    const pkgMember = matchMemberAccess(tokens, i, "package", DANGEROUS_PACKAGE_MEMBERS);
    if (pkgMember) {
      issues.push({
        severity: "block",
        code: pkgMember === "loadlib" ? "FORBIDDEN_PACKAGE_LOADLIB" : "FORBIDDEN_PACKAGE_API",
        file: relPath,
        line: resolveLine(tok.line),
        message: `package.${pkgMember} is blocked in Safe Mode`
      });
    }

    // 4b. ngx.pipe & resty.shell
    if (matchMemberAccess(tokens, i, "ngx", new Set(["pipe"]))) {
      issues.push({
        severity: "block",
        code: "FORBIDDEN_NGX_PIPE",
        file: relPath,
        line: resolveLine(tok.line),
        message: "ngx.pipe is blocked in Safe Mode"
      });
    }
    if (matchMemberAccess(tokens, i, "resty", new Set(["shell"]))) {
      issues.push({
        severity: "block",
        code: "FORBIDDEN_RESTY_SHELL",
        file: relPath,
        line: resolveLine(tok.line),
        message: "resty.shell is blocked in Safe Mode"
      });
    }

    // 5. debug.getregistry / upvaluejoin / sethook / setmetatable
    const debugMethod = matchMemberAccess(tokens, i, "debug", DANGEROUS_DEBUG_METHODS);
    if (debugMethod) {
      issues.push({
        severity: "block",
        code: "FORBIDDEN_DEBUG_API",
        file: relPath,
        line: resolveLine(tok.line),
        message: `debug.${debugMethod} is blocked in Safe Mode`
      });
    }

    // 6. Raw SQL string concatenation in db.query(...) / db.select(...)
    const dbMethod = matchMemberAccess(tokens, i, "db", new Set(["query", "select", "select_one", "scalar", "paginate"]));
    if (dbMethod) {
      const openIdx = tokens[i + 1]?.value === "[" ? i + 4 : i + 3;
      const openTok = tokens[openIdx];
      if (openTok?.type === "punct" && openTok.value === "(") {
        let pDepth = 1;
        let bDepth = 0;
        let kDepth = 0;
        let j = openIdx + 1;
        for (; j < tokens.length; j++) {
          const t = tokens[j];
          if (t.type === "punct") {
            if (t.value === "(") pDepth++;
            else if (t.value === ")") {
              pDepth--;
              if (pDepth === 0) break;
            } else if (t.value === "{") bDepth++;
            else if (t.value === "}") bDepth = Math.max(0, bDepth - 1);
            else if (t.value === "[") kDepth++;
            else if (t.value === "]") kDepth = Math.max(0, kDepth - 1);
            else if (t.value === "," && pDepth === 1 && bDepth === 0 && kDepth === 0) {
              break; // Only inspect the SQL query template argument (1st arg)
            }
          }
        }

        const concatLine = dynamicSqlLine(tokens, openIdx + 1, j, concatVars);
        if (concatLine !== undefined) {
          const example = dbMethod === "query" ? "SELECT * FROM users WHERE id = ?" : "* FROM users WHERE id = ?";
          issues.push({
            severity: "block",
            code: "RAW_SQL_CONCAT",
            file: relPath,
            line: resolveLine(tok.line),
            message: `Dynamic SQL concatenation at line ${resolveLine(concatLine)} is blocked in Safe Mode. Pass values separately, e.g. db.${dbMethod}("${example}", id).`
          });
        }
      }
    }
  }

  return issues;
}

function hasTrustedHtmlAnnotation(source: string, chunk: EtluaChunk): boolean {
  if (chunk.content.includes("aloha:trusted-html")) {
    return true;
  }
  const lines = source.split(/\r?\n/);
  const sameLine = lines[chunk.startLine - 1] ?? "";
  if (sameLine.includes("aloha:trusted-html")) {
    return true;
  }
  for (let idx = chunk.startLine - 2; idx >= 0; idx--) {
    const prev = lines[idx].trim();
    if (!prev) {
      continue;
    }
    return prev.includes("aloha:trusted-html");
  }
  return false;
}

function checkTemplateWarnings(relPath: string, content: string): LuaGateIssue[] {
  const warnings: LuaGateIssue[] = [];
  const normalized = relPath.split(path.sep).join("/");
  const isTemplate = normalized.endsWith(".etlua") || normalized.endsWith(".html");

  if (isTemplate) {
    const lineAtOffset = (offset: number): number => countNewlines(content.slice(0, offset)) + 1;

    for (const match of content.matchAll(/<script\b[^>]*>/gi)) {
      const tag = match[0];
      if (/\bsrc\s*=\s*["']https?:\/\//i.test(tag)) {
        warnings.push({
          severity: "warn",
          code: "EXTERNAL_CDN",
          file: normalized,
          line: lineAtOffset(match.index ?? 0),
          message: "External CDN <script> detected; prefer vendored assets under /static/vendor/"
        });
      }
    }

    for (const match of content.matchAll(/<link\b[^>]*>/gi)) {
      const tag = match[0];
      if (
        /\brel\s*=\s*["'][^"']*stylesheet[^"']*["']/i.test(tag) &&
        /\bhref\s*=\s*["']https?:\/\//i.test(tag)
      ) {
        warnings.push({
          severity: "warn",
          code: "EXTERNAL_CDN",
          file: normalized,
          line: lineAtOffset(match.index ?? 0),
          message:
            'External CDN <link rel="stylesheet"> detected; prefer local CSS under /static/css/'
        });
      }
    }
  }

  const checkStudioPathRef =
    isTemplate || normalized.endsWith(".lua") || /\.[cm]?js$/i.test(normalized);
  if (checkStudioPathRef) {
    const studioMatch = /\/_studio(?:\/|["'\s?]|$)/.exec(content);
    if (studioMatch && studioMatch.index !== undefined) {
      warnings.push({
        severity: "warn",
        code: "STUDIO_PATH_REF",
        file: normalized,
        line: countNewlines(content.slice(0, studioMatch.index)) + 1,
        message:
          "App code references /_studio path; live app code should not target Studio endpoints."
      });
    }
  }

  const checkHexColors =
    /(^|\/)views\/.*\.etlua$/i.test(normalized) ||
    /(^|\/)static\/css\/(components|base)\.css$/i.test(normalized);

  if (checkHexColors) {
    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const scrubbed = lines[idx]
        .replace(/&#x?[0-9a-fA-F]+;/g, " ")
        .replace(/url\(\s*#[^)]+\)/gi, " ")
        .replace(
          /\b(?:href|action|hx-target|hx-select|hx-indicator|hx-include|xlink:href|for)\s*=\s*["']#[^"']*["']/gi,
          " "
        );
      if (/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/.test(scrubbed)) {
        warnings.push({
          severity: "warn",
          code: "HARDCODED_HEX_COLOR",
          file: normalized,
          line: idx + 1,
          message:
            "Hardcoded #hex color found outside theme.css; use CSS custom properties (var(--aloha-*))"
        });
      }
    }
  }

  return warnings;
}

function parseLuajitLineFromStderr(stderr: string): number | undefined {
  const match = stderr.match(/:(\d+):/);
  if (!match) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

async function runLuajitSyntaxOnStdin(
  luajitBin: string,
  luaSource: string
): Promise<{ ok: boolean; unavailable?: boolean; line?: number; message?: string }> {
  const digest = createHash("sha256").update(luajitBin).update("\0").update(luaSource).digest("hex");
  if (validSyntax.has(digest)) return { ok: true };
  return new Promise((resolve) => {
    let settled = false;
    let stderr = "";

    const proc = spawn(luajitBin, ["-bl", "-", "/dev/null"], {
      stdio: ["pipe", "ignore", "pipe"]
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        proc.kill("SIGKILL");
        resolve({ ok: false, message: "LuaJIT syntax check timed out" });
      }
    }, 5000);

    proc.on("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err.code === "ENOENT") {
        resolve({ ok: false, unavailable: true, message: `LuaJIT binary not found: ${luajitBin}` });
      } else {
        resolve({ ok: false, message: err.message });
      }
    });

    proc.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });

    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        if (validSyntax.size >= 1024) validSyntax.clear();
        validSyntax.add(digest);
        resolve({ ok: true });
      } else {
        const cleanErr = stderr.trim() || `luajit exited with code ${code}`;
        resolve({
          ok: false,
          line: parseLuajitLineFromStderr(cleanErr),
          message: cleanErr
        });
      }
    });

    proc.stdin.on("error", () => proc.kill("SIGKILL"));
    proc.stdin.end(luaSource, "utf8");
  });
}

async function validateFileBuffer(
  relPath: string,
  buf: Buffer,
  options: LuaGateOptions
): Promise<{ blocks: LuaGateIssue[]; warnings: LuaGateIssue[]; luajitMissing?: boolean }> {
  const blocks: LuaGateIssue[] = [];
  const warnings: LuaGateIssue[] = [];
  const normalizedRel = relPath.split(path.sep).join("/");
  const luajitBin = options.luajitBin ?? DEFAULT_LUAJIT_BIN;
  let luajitMissing = false;

  if (buf.includes(LUAJIT_BYTECODE_MAGIC)) {
    blocks.push({
      severity: "block",
      code: "LUAJIT_BYTECODE",
      file: normalizedRel,
      line: 1,
      message: "Precompiled LuaJIT bytecode (\\x1bLJ) is forbidden"
    });
    return { blocks, warnings };
  }

  const content = buf.toString("utf8");

  if (normalizedRel.endsWith(".lua")) {
    const syntax = await runLuajitSyntaxOnStdin(luajitBin, content);
    if (!syntax.ok) {
      if (syntax.unavailable) {
        luajitMissing = true;
      } else {
        blocks.push({
          severity: "block",
          code: "LUA_SYNTAX_ERROR",
          file: normalizedRel,
          line: syntax.line,
          message: syntax.message ?? "Lua syntax check failed"
        });
      }
    }

    if (options.safeMode) {
      const tokens = tokenizeLua(content);
      blocks.push(...checkLuaTokensSafeMode(tokens, normalizedRel));
    }
  } else if (normalizedRel.endsWith(".etlua")) {
    const compiled = compileEtluaToLua(content);

    if (compiled.unclosedAtLine !== null) {
      blocks.push({
        severity: "block",
        code: "ETLUA_SYNTAX_ERROR",
        file: normalizedRel,
        line: compiled.unclosedAtLine,
        message: "Unclosed <% template tag in .etlua view"
      });
    } else if (compiled.emptyExprLines.length > 0) {
      for (const emptyLine of compiled.emptyExprLines) {
        blocks.push({
          severity: "block",
          code: "ETLUA_SYNTAX_ERROR",
          file: normalizedRel,
          line: emptyLine,
          message: "Empty <%= or <%- output tag in .etlua view"
        });
      }
    } else {
      const syntax = await runLuajitSyntaxOnStdin(luajitBin, compiled.luaCode);
      if (!syntax.ok) {
        if (syntax.unavailable) {
          luajitMissing = true;
        } else {
          const mappedLine =
            syntax.line !== undefined
              ? (compiled.luaLineToEtluaLine[syntax.line - 1] ?? syntax.line)
              : undefined;
          blocks.push({
            severity: "block",
            code: "ETLUA_SYNTAX_ERROR",
            file: normalizedRel,
            line: mappedLine,
            message: syntax.message ?? "Compiled .etlua template syntax check failed"
          });
        }
      }
    }

    if (options.safeMode) {
      const concatVars = new Map<string, number>();
      for (const chunk of compiled.chunks) {
        if (chunk.kind === "raw" && !hasTrustedHtmlAnnotation(content, chunk)) {
          blocks.push({
            severity: "block",
            code: "UNESCAPED_ETLUA_OUTPUT",
            file: normalizedRel,
            line: chunk.startLine,
            message:
              "Unescaped <%- output is blocked in Safe Mode unless annotated with -- aloha:trusted-html"
          });
        }
        if (chunk.kind !== "text") {
          const tokens = tokenizeLua(chunk.content, chunk.startLine);
          blocks.push(...checkLuaTokensSafeMode(tokens, normalizedRel, undefined, concatVars));
        }
      }
    }
  }

  for (const issue of checkTemplateWarnings(normalizedRel, content)) {
    if (issue.code === "STUDIO_PATH_REF" && (/\.[cm]?js$/i.test(normalizedRel) ||
        /<script\b[^>]*>[^]*?\/_studio(?:[/?]|["'\s])/i.test(content))) {
      blocks.push({ ...issue, severity: "block" });
    } else warnings.push(issue);
  }

  return { blocks, warnings, luajitMissing };
}

async function collectFilesRecursively(
  rootDir: string,
  currentDir: string,
  results: Array<{ absPath: string; relPath: string }>,
  symlinkBlocks: LuaGateIssue[]
): Promise<void> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const absPath = path.join(currentDir, entry.name);
    const relPath = path.relative(rootDir, absPath).split(path.sep).join("/");
    if (entry.isSymbolicLink()) {
      symlinkBlocks.push({
        severity: "block",
        code: "SYMLINK_FORBIDDEN",
        file: relPath,
        message: "Symbolic links are forbidden in ALOHA app repositories"
      });
      continue;
    }
    if (entry.isDirectory()) {
      if (currentDir === rootDir && SKIPPED_ROOTS.has(entry.name)) {
        continue;
      }
      await collectFilesRecursively(rootDir, absPath, results, symlinkBlocks);
    } else if (entry.isFile()) {
      results.push({ absPath, relPath });
    }
  }
}

export async function validateSingleFileContent(
  relPath: string,
  content: string,
  options: LuaGateOptions
): Promise<LuaGateResult> {
  const start = performance.now();
  const buf = Buffer.from(content, "utf8");
  const { blocks, warnings, luajitMissing } = await validateFileBuffer(relPath, buf, options);
  if (luajitMissing) {
    warnings.push({
      severity: "warn",
      code: "LUAJIT_UNAVAILABLE",
      file: relPath.split(path.sep).join("/"),
      message: `LuaJIT binary (${options.luajitBin ?? DEFAULT_LUAJIT_BIN}) is not installed; skipped bytecode syntax check`
    });
  }
  return {
    passed: blocks.length === 0,
    durationMs: Math.round((performance.now() - start) * 100) / 100,
    blocks,
    warnings
  };
}

export async function validateAppDirectory(
  appDir: string,
  options: LuaGateOptions
): Promise<LuaGateResult> {
  const start = performance.now();
  const blocks: LuaGateIssue[] = [];
  const warnings: LuaGateIssue[] = [];

  const files: Array<{ absPath: string; relPath: string }> = [];
  try {
    await collectFilesRecursively(appDir, appDir, files, blocks);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    blocks.push({
      severity: "block",
      code: "APP_DIR_ERROR",
      file: ".",
      message: `Failed to scan app directory: ${msg}`
    });
    return {
      passed: false,
      durationMs: Math.round((performance.now() - start) * 100) / 100,
      blocks,
      warnings
    };
  }

  let warnedLuajitMissing = false;
  const CONCURRENCY = 8;
  for (let i = 0; i < files.length; i += CONCURRENCY) {
    const batch = files.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map(async ({ absPath, relPath }) => {
        // Lua loaders can only resolve sources. For binary assets check
        // their signature, not arbitrary compressed bytes in the payload.
        if (/\.(?:png|jpe?g|gif|ico|webp|avif|mp[34]|woff2?|otf|ttf|pdf)$/i.test(relPath)) {
          const handle = await fs.open(absPath, "r");
          try {
            const head = Buffer.alloc(LUAJIT_BYTECODE_MAGIC.length);
            await handle.read(head);
            return validateFileBuffer(relPath, head, options);
          } finally {
            await handle.close();
          }
        }
        return validateFileBuffer(relPath, await fs.readFile(absPath), options);
      })
    );
    for (const res of batchResults) {
      blocks.push(...res.blocks);
      warnings.push(...res.warnings);
      if (res.luajitMissing && !warnedLuajitMissing) {
        warnedLuajitMissing = true;
        warnings.push({
          severity: "warn",
          code: "LUAJIT_UNAVAILABLE",
          file: ".",
          message: `LuaJIT binary (${options.luajitBin ?? DEFAULT_LUAJIT_BIN}) is not installed; skipped bytecode syntax checks`
        });
      }
    }
  }

  return {
    passed: blocks.length === 0,
    durationMs: Math.round((performance.now() - start) * 100) / 100,
    blocks,
    warnings
  };
}
