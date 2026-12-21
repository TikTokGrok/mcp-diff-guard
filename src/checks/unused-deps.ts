import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import type { CheckContext, Finding, GuardRule } from "../types.js";
import {
  extractPackageName,
  isJsTsFile,
  isLineInDiff,
  isLineSuppressed,
  parseSourceFile,
} from "./utils.js";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
]);

const IGNORED_CLI_AND_TOOL_PACKAGES = new Set([
  "typescript",
  "eslint",
  "prettier",
  "vitest",
  "jest",
  "mocha",
  "chai",
  "tsx",
  "ts-node",
  "tsup",
  "vite",
  "webpack",
  "webpack-cli",
  "esbuild",
  "rollup",
  "parcel",
  "tailwindcss",
  "postcss",
  "autoprefixer",
  "husky",
  "lint-staged",
  "rimraf",
  "concurrently",
  "nodemon",
  "cross-env",
  "turbo",
  "biome",
  "@biomejs/biome",
  "dotenv",
  "dotenv-cli",
  "source-map-support",
  "reflect-metadata",
]);

function collectProjectSourceFiles(rootDir: string, maxFiles = 500): string[] {
  const results: string[] = [];

  function walk(dir: string): void {
    if (results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= maxFiles) return;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) {
          walk(path.join(dir, entry.name));
        }
      } else if (entry.isFile() && isJsTsFile(entry.name)) {
        results.push(path.join(dir, entry.name));
      }
    }
  }

  walk(rootDir);
  return results;
}

function collectUsedPackagesInProject(projectDir: string): Set<string> {
  const used = new Set<string>();
  const sourceFiles = collectProjectSourceFiles(projectDir);

  for (const filePath of sourceFiles) {
    let content: string;
    try {
      content = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }

    const sf = parseSourceFile(filePath, content);
    const visit = (node: ts.Node): void => {
      let spec: string | null = null;
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        spec = node.moduleSpecifier.text;
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        spec = node.moduleSpecifier.text;
      } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
        const arg = node.arguments[0];
        if (
          arg &&
          ts.isStringLiteralLike(arg) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === "require"))
        ) {
          spec = arg.text;
        }
      }

      if (spec && !spec.startsWith(".") && !spec.startsWith("/") && !spec.startsWith("#")) {
        used.add(extractPackageName(spec));
      }

      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  return used;
}

function findDependencyLineNumber(lines: string[], depName: string): number {
  const escaped = depName.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  const depRe = new RegExp(`"\s*${escaped}\s*"\s*:`);
  let inDependencies = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/"dependencies"\s*:\s*\{/.test(line)) {
      inDependencies = true;
      continue;
    }
    if (inDependencies) {
      if (depRe.test(line)) {
        return i + 1;
      }
      if (/^\s*\}/.test(line)) {
        inDependencies = false;
      }
    }
  }

  // Fallback search anywhere in package.json
  for (let i = 0; i < lines.length; i++) {
    if (depRe.test(lines[i] ?? "")) {
      return i + 1;
    }
  }
  return 1;
}

export const unusedDepsRule: GuardRule = {
  meta: {
    id: "unused-deps",
    name: "Unused Dependencies",
    defaultSeverity: "warning",
    description:
      "Detects dependencies declared in package.json that are never imported in project source files.",
    supportsAutoFix: false,
  },

  check(ctx: CheckContext): Finding[] {
    if (path.basename(ctx.filePath) !== "package.json") {
      return [];
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(ctx.content) as Record<string, unknown>;
    } catch {
      return [];
    }

    const dependencies = parsed.dependencies as Record<string, string> | undefined;
    if (!dependencies || typeof dependencies !== "object") {
      return [];
    }

    const depNames = Object.keys(dependencies);
    if (depNames.length === 0) {
      return [];
    }

    const projectDir = fs.existsSync(path.dirname(ctx.absolutePath))
      ? path.dirname(ctx.absolutePath)
      : ctx.cwd;

    const usedPackages = collectUsedPackagesInProject(projectDir);
    const scriptsText = Object.values((parsed.scripts as Record<string, string>) ?? {}).join(" ");
    const allowedPackages = new Set(ctx.config.allowedPackages ?? []);

    const findings: Finding[] = [];

    for (const dep of depNames) {
      if (dep.startsWith("@types/")) continue;
      if (IGNORED_CLI_AND_TOOL_PACKAGES.has(dep)) continue;
      if (allowedPackages.has(dep)) continue;
      if (usedPackages.has(dep)) continue;

      // Also skip if referenced in package.json scripts (e.g. CLI binary)
      const shortName = dep.startsWith("@") ? (dep.split("/")[1] ?? dep) : dep;
      if (scriptsText.includes(dep) || scriptsText.includes(shortName)) {
        continue;
      }

      const lineNum = findDependencyLineNumber(ctx.lines, dep);
      if (!isLineInDiff(ctx.addedLineNumbers, lineNum)) {
        continue;
      }
      if (isLineSuppressed(ctx.lines, lineNum, "unused-deps")) {
        continue;
      }

      findings.push({
        ruleId: "unused-deps",
        severity: "warning",
        file: ctx.filePath,
        line: lineNum,
        column: 1,
        message: `Dependency "${dep}" is listed in package.json but not imported in project source files.`,
        snippet: (ctx.lines[lineNum - 1] ?? "").trim(),
        suggestion: `Remove "${dep}" with "npm uninstall ${dep}" if it is not required at runtime, or move CLI/build tools to devDependencies.`,
      });
    }

    return findings;
  },
};
