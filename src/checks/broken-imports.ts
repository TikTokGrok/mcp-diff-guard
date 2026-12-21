import fs from "node:fs";
import { builtinModules, isBuiltin } from "node:module";
import path from "node:path";
import ts from "typescript";
import type { CheckContext, Finding, GuardRule } from "../types.js";
import {
  extractPackageName,
  findNearestPackageJson,
  getLineAndColumn,
  getSnippet,
  isLineInDiff,
  isLineSuppressed,
  loadTsconfigPathPrefixes,
} from "./utils.js";

const BUILTIN_SET = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith("node:") ? m.slice(5) : `node:${m}`)),
]);

const RESOLVE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".d.ts",
];

const ESM_EXTENSION_MAP: Record<string, string[]> = {
  ".js": [".ts", ".tsx", ".d.ts", ".js", ".jsx"],
  ".jsx": [".tsx", ".jsx", ".ts", ".js"],
  ".mjs": [".mts", ".d.mts", ".mjs"],
  ".cjs": [".cts", ".d.cts", ".cjs"],
};

function isNodeBuiltin(specifier: string): boolean {
  if (BUILTIN_SET.has(specifier)) return true;
  if (typeof isBuiltin === "function" && isBuiltin(specifier)) return true;
  const pkg = extractPackageName(specifier);
  if (BUILTIN_SET.has(pkg)) return true;
  return false;
}

function isFile(p: string): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDirectory(p: string): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function resolveRelativeImport(baseDir: string, specifier: string): boolean {
  // Strip query/hash fragments (e.g. ./logo.svg?url)
  const cleanSpec = specifier.split(/[?#]/)[0] ?? specifier;
  const target = path.resolve(baseDir, cleanSpec);

  // 1. Exact file match
  if (isFile(target)) {
    return true;
  }

  // 2. TypeScript ESM mapping (.js -> .ts/.tsx, .mjs -> .mts, .cjs -> .cts)
  const ext = path.extname(target).toLowerCase();
  const mappedExts = ESM_EXTENSION_MAP[ext];
  if (mappedExts) {
    const withoutExt = target.slice(0, -ext.length);
    for (const candidateExt of mappedExts) {
      if (isFile(withoutExt + candidateExt)) {
        return true;
      }
    }
  }

  // 3. Extensionless file match
  for (const candidateExt of RESOLVE_EXTENSIONS) {
    if (isFile(target + candidateExt)) {
      return true;
    }
  }

  // 4. Directory index match
  if (isDirectory(target)) {
    for (const candidateExt of RESOLVE_EXTENSIONS) {
      if (isFile(path.join(target, "index" + candidateExt))) {
        return true;
      }
    }
  }

  return false;
}

interface ExtractedImport {
  specifier: string;
  node: ts.Node;
  kind: "import" | "export" | "dynamic-import" | "require";
}

function collectImports(sourceFile: ts.SourceFile): ExtractedImport[] {
  const imports: ExtractedImport[] = [];

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        node: node.moduleSpecifier,
        kind: "import",
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        node: node.moduleSpecifier,
        kind: "export",
      });
    } else if (ts.isImportEqualsDeclaration(node)) {
      const ref = node.moduleReference;
      if (ts.isExternalModuleReference(ref) && ref.expression && ts.isStringLiteral(ref.expression)) {
        imports.push({
          specifier: ref.expression.text,
          node: ref.expression,
          kind: "require",
        });
      }
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0];
      if (firstArg && ts.isStringLiteralLike(firstArg)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          imports.push({
            specifier: firstArg.text,
            node: firstArg,
            kind: "dynamic-import",
          });
        } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
          imports.push({
            specifier: firstArg.text,
            node: firstArg,
            kind: "require",
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return imports;
}

export const brokenImportsRule: GuardRule = {
  meta: {
    id: "broken-imports",
    name: "Broken or Hallucinated Imports",
    defaultSeverity: "error",
    description:
      "Detects relative imports pointing to non-existent files and bare package imports missing from package.json and Node built-ins.",
    supportsAutoFix: false,
  },

  check(ctx: CheckContext): Finding[] {
    if (!ctx.sourceFile) {
      return [];
    }

    const findings: Finding[] = [];
    const extracted = collectImports(ctx.sourceFile);
    if (extracted.length === 0) {
      return findings;
    }

    const fileDir = path.dirname(ctx.absolutePath);
    const fileDirExists = isDirectory(fileDir);
    const pkgStartDir = fileDirExists ? fileDir : ctx.cwd;
    const pkgInfo = findNearestPackageJson(pkgStartDir, ctx.cwd, ctx.packageJsonCache);
    const tsconfigPrefixes = loadTsconfigPathPrefixes(
      pkgInfo?.dir ?? ctx.cwd,
      ctx.tsconfigPathsCache,
    );
    const allowedPackages = new Set(ctx.config.allowedPackages ?? []);

    for (const item of extracted) {
      const spec = item.specifier.trim();
      if (!spec) continue;

      const { line, column } = getLineAndColumn(ctx.sourceFile, item.node.getStart(ctx.sourceFile));
      if (!isLineInDiff(ctx.addedLineNumbers, line)) {
        continue;
      }
      if (isLineSuppressed(ctx.lines, line, "broken-imports")) {
        continue;
      }

      // Skip URLs and Node subpath imports (#internal)
      if (
        spec.startsWith("http://") ||
        spec.startsWith("https://") ||
        spec.startsWith("data:") ||
        spec.startsWith("file:") ||
        spec.startsWith("#")
      ) {
        continue;
      }

      // Relative import
      if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") {
        if (!fileDirExists) {
          // Virtual code snippet without an on-disk directory to resolve against
          continue;
        }
        if (!resolveRelativeImport(fileDir, spec)) {
          findings.push({
            ruleId: "broken-imports",
            severity: "error",
            file: ctx.filePath,
            line,
            column,
            message: `Relative import "${spec}" could not be resolved to an existing file.`,
            snippet: getSnippet(ctx.lines, line),
            suggestion: `Verify the file path "${spec}" relative to ${path.dirname(ctx.filePath)} or create the missing module.`,
          });
        }
        continue;
      }

      // Absolute filesystem path import (rare, ignore virtual schemes like "virtual:...")
      if (spec.startsWith("/") || /^[a-z0-9-]+:/i.test(spec)) {
        if (spec.startsWith("node:") && !isNodeBuiltin(spec)) {
          findings.push({
            ruleId: "broken-imports",
            severity: "error",
            file: ctx.filePath,
            line,
            column,
            message: `Unknown Node.js built-in module "${spec}".`,
            snippet: getSnippet(ctx.lines, line),
            suggestion: `Check the Node.js built-in module name for "${spec}".`,
          });
        }
        continue;
      }

      // Check Node built-ins
      if (isNodeBuiltin(spec)) {
        continue;
      }

      // Check tsconfig compilerOptions.paths aliases (e.g. "@/components/..." or "~/...")
      if (tsconfigPrefixes.some((prefix) => spec.startsWith(prefix))) {
        continue;
      }

      // Check bare package specifier against nearest package.json
      const pkgName = extractPackageName(spec);
      if (allowedPackages.has(pkgName) || allowedPackages.has(spec)) {
        continue;
      }

      if (pkgInfo) {
        if (pkgInfo.name && pkgInfo.name === pkgName) {
          continue;
        }
        if (pkgInfo.allDependencies.has(pkgName)) {
          continue;
        }
        findings.push({
          ruleId: "broken-imports",
          severity: "error",
          file: ctx.filePath,
          line,
          column,
          message: `Package "${pkgName}" (from "${spec}") is not listed in package.json dependencies.`,
          snippet: getSnippet(ctx.lines, line),
          suggestion: `If "${pkgName}" is a real package, install it with "npm install ${pkgName}"; otherwise remove or replace this hallucinated import.`,
        });
      }
    }

    return findings;
  },
};
