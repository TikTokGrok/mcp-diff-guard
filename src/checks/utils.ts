import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import type { PackageJsonInfo, RuleId } from "../types.js";

const JS_TS_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

export function isJsTsFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return JS_TS_EXTENSIONS.has(ext);
}

export function getScriptKind(filePath: string): ts.ScriptKind {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".ts":
    case ".mts":
    case ".cts":
      return ts.ScriptKind.TS;
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    case ".json":
      return ts.ScriptKind.JSON;
    default:
      return ts.ScriptKind.Unknown;
  }
}

export function parseSourceFile(filePath: string, content: string): ts.SourceFile {
  return ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath),
  );
}

export function getLineAndColumn(
  sourceFile: ts.SourceFile,
  pos: number,
): { line: number; column: number } {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(pos);
  return { line: line + 1, column: character + 1 };
}

export function isLineInDiff(
  addedLineNumbers: Set<number> | null,
  startLine: number,
  endLine = startLine,
): boolean {
  if (addedLineNumbers === null) {
    return true;
  }
  for (let l = startLine; l <= endLine; l++) {
    if (addedLineNumbers.has(l)) {
      return true;
    }
  }
  return false;
}

const IGNORE_COMMENT_RE =
  /(?:\/\/|\/\*|#)\s*diff-guard-ignore(?:-next-line)?(?:\s+([a-z0-9,-]+))?/i;

function lineMatchesIgnore(lineText: string | undefined, ruleId: RuleId): boolean {
  if (!lineText) return false;
  const match = lineText.match(IGNORE_COMMENT_RE);
  if (!match) return false;
  const specified = match[1]?.trim();
  if (!specified) {
    return true;
  }
  const rules = specified.split(",").map((r) => r.trim().toLowerCase());
  return rules.includes(ruleId) || rules.includes("all");
}

function isStandaloneCommentLine(lineText: string | undefined): boolean {
  if (!lineText) return false;
  const trimmed = lineText.trim();
  return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("#");
}

/**
 * Check if a 1-based line is suppressed via an inline `diff-guard-ignore` comment
 * or a standalone `diff-guard-ignore` / `diff-guard-ignore-next-line` comment on the line above.
 */
export function isLineSuppressed(
  lines: string[],
  line: number,
  ruleId: RuleId,
): boolean {
  const current = lines[line - 1];
  if (lineMatchesIgnore(current, ruleId)) {
    return true;
  }
  const previous = line > 1 ? lines[line - 2] : undefined;
  if (previous && isStandaloneCommentLine(previous) && lineMatchesIgnore(previous, ruleId)) {
    return true;
  }
  return false;
}

export function getSnippet(lines: string[], line: number): string {
  return (lines[line - 1] ?? "").trim();
}

export function extractPackageName(specifier: string): string {
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    if (parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`;
    }
    return specifier;
  }
  const slashIdx = specifier.indexOf("/");
  return slashIdx === -1 ? specifier : specifier.slice(0, slashIdx);
}

export function findNearestPackageJson(
  startDir: string,
  stopDir: string,
  cache: Map<string, PackageJsonInfo | null>,
): PackageJsonInfo | null {
  const resolvedStart = path.resolve(startDir);
  const resolvedStop = path.resolve(stopDir);

  if (cache.has(resolvedStart)) {
    return cache.get(resolvedStart) ?? null;
  }

  let current = resolvedStart;
  const visited: string[] = [];

  while (true) {
    if (cache.has(current)) {
      const cached = cache.get(current) ?? null;
      for (const dir of visited) cache.set(dir, cached);
      return cached;
    }

    visited.push(current);
    const candidate = path.join(current, "package.json");
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      try {
        const raw = JSON.parse(fs.readFileSync(candidate, "utf8")) as Record<string, unknown>;
        const deps = new Set(Object.keys((raw.dependencies as Record<string, string>) ?? {}));
        const devDeps = new Set(
          Object.keys((raw.devDependencies as Record<string, string>) ?? {}),
        );
        const peerDeps = new Set(
          Object.keys((raw.peerDependencies as Record<string, string>) ?? {}),
        );
        const optDeps = new Set(
          Object.keys((raw.optionalDependencies as Record<string, string>) ?? {}),
        );
        const allDeps = new Set([...deps, ...devDeps, ...peerDeps, ...optDeps]);

        const info: PackageJsonInfo = {
          path: candidate,
          dir: current,
          name: typeof raw.name === "string" ? raw.name : undefined,
          dependencies: deps,
          devDependencies: devDeps,
          peerDependencies: peerDeps,
          optionalDependencies: optDeps,
          allDependencies: allDeps,
          scripts: (raw.scripts as Record<string, string>) ?? {},
          raw,
        };
        for (const dir of visited) cache.set(dir, info);
        return info;
      } catch {
        // Malformed package.json; continue walking upward
      }
    }

    if (current === resolvedStop) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  for (const dir of visited) cache.set(dir, null);
  return null;
}

export function loadTsconfigPathPrefixes(
  projectDir: string,
  cache: Map<string, string[]>,
): string[] {
  const resolved = path.resolve(projectDir);
  if (cache.has(resolved)) {
    return cache.get(resolved) ?? [];
  }

  const prefixes: string[] = [];
  const tsconfigPath = path.join(resolved, "tsconfig.json");
  if (fs.existsSync(tsconfigPath)) {
    try {
      const readResult = ts.readConfigFile(tsconfigPath, (p) => fs.readFileSync(p, "utf8"));
      const pathsObj = readResult.config?.compilerOptions?.paths as
        | Record<string, unknown>
        | undefined;
      if (pathsObj && typeof pathsObj === "object") {
        for (const key of Object.keys(pathsObj)) {
          const clean = key.endsWith("*") ? key.slice(0, -1) : key;
          if (clean) prefixes.push(clean);
        }
      }
    } catch {
      // Ignore malformed tsconfig
    }
  }

  cache.set(resolved, prefixes);
  return prefixes;
}

export function shannonEntropy(input: string): number {
  if (!input.length) return 0;
  const counts = new Map<string, number>();
  for (const ch of input) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = input.length;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}
