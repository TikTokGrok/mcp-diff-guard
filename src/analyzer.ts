import fs from "node:fs";
import path from "node:path";
import { ALL_RULES, RULES_BY_ID } from "./checks/index.js";
import { isJsTsFile, parseSourceFile } from "./checks/utils.js";
import {
  getPrDiff,
  getRefFileContent,
  getStagedDiff,
  getStagedFileContent,
} from "./diff/git.js";
import { parseUnifiedDiff } from "./diff/parser.js";
import {
  ALL_RULE_IDS,
  SEVERITY_RANK,
  type CheckContext,
  type DiffFile,
  type DiffGuardConfig,
  type Finding,
  type FixPatch,
  type FixSuggestion,
  type GuardOptions,
  type GuardReport,
  type GuardSummary,
  type PackageJsonInfo,
  type RuleId,
  type Severity,
} from "./types.js";

export type FileContentLoader = (filePath: string) => Promise<string | null> | string | null;

export function loadConfig(cwd: string): DiffGuardConfig {
  const configPath = path.join(cwd, "diff-guard.config.json");
  if (!fs.existsSync(configPath)) {
    return {};
  }
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as DiffGuardConfig;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function mergeConfig(base: DiffGuardConfig, override?: DiffGuardConfig): DiffGuardConfig {
  if (!override) return base;
  return {
    rules: { ...base.rules, ...override.rules },
    ignorePaths: override.ignorePaths ?? base.ignorePaths,
    allowedPackages: [...(base.allowedPackages ?? []), ...(override.allowedPackages ?? [])],
    allowedDebugMethods: [
      ...(base.allowedDebugMethods ?? []),
      ...(override.allowedDebugMethods ?? []),
    ],
  };
}

function shouldIgnorePath(filePath: string, ignorePaths?: string[]): boolean {
  if (!ignorePaths || ignorePaths.length === 0) return false;
  const normalized = filePath.replace(/\\/g, "/");
  return ignorePaths.some((pattern) => {
    const clean = pattern.replace(/\\/g, "/").replace(/\*+$/g, "");
    return normalized === clean || normalized.startsWith(clean.endsWith("/") ? clean : `${clean}/`) || normalized.includes(clean);
  });
}

function resolveEnabledRules(
  requestedRules: RuleId[] | undefined,
  config: DiffGuardConfig,
): { ruleIds: RuleId[]; severityOverrides: Partial<Record<RuleId, Severity>> } {
  const candidateIds: RuleId[] = requestedRules && requestedRules.length > 0
    ? requestedRules.filter((id): id is RuleId => id in RULES_BY_ID)
    : [...ALL_RULE_IDS];

  const ruleIds: RuleId[] = [];
  const severityOverrides: Partial<Record<RuleId, Severity>> = {};

  for (const id of candidateIds) {
    const cfgVal = config.rules?.[id];
    if (cfgVal === false) {
      continue;
    }
    if (cfgVal === "error" || cfgVal === "warning" || cfgVal === "info") {
      severityOverrides[id] = cfgVal;
    }
    ruleIds.push(id);
  }

  return { ruleIds, severityOverrides };
}

function buildSummary(findings: Finding[], filesChecked: number): GuardSummary {
  const byRule: Record<RuleId, number> = {
    "broken-imports": 0,
    "empty-catch": 0,
    "hardcoded-secrets": 0,
    "debug-logs": 0,
    "unused-deps": 0,
  };

  let errors = 0;
  let warnings = 0;
  let info = 0;

  for (const f of findings) {
    byRule[f.ruleId] = (byRule[f.ruleId] ?? 0) + 1;
    if (f.severity === "error") errors += 1;
    else if (f.severity === "warning") warnings += 1;
    else info += 1;
  }

  return {
    total: findings.length,
    errors,
    warnings,
    info,
    filesChecked,
    byRule,
  };
}

function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    if (a.line !== b.line) return a.line - b.line;
    if (a.column !== b.column) return a.column - b.column;
    return a.ruleId.localeCompare(b.ruleId);
  });
}

function reconstructContentFromDiff(diffFile: DiffFile): string {
  // Build a sparse line array placing added & context lines at their exact 1-based new line numbers
  let maxLine = 0;
  for (const hunk of diffFile.hunks) {
    for (const line of hunk.lines) {
      if (line.newLineNumber !== null && line.newLineNumber > maxLine) {
        maxLine = line.newLineNumber;
      }
    }
  }
  const out = new Array<string>(maxLine).fill("");
  for (const hunk of diffFile.hunks) {
    for (const line of hunk.lines) {
      if (line.newLineNumber !== null) {
        out[line.newLineNumber - 1] = line.content;
      }
    }
  }
  return out.join("\n");
}

function runChecksOnContext(
  ctx: CheckContext,
  ruleIds: RuleId[],
  severityOverrides: Partial<Record<RuleId, Severity>>,
  minSeverity: Severity,
): Finding[] {
  const minRank = SEVERITY_RANK[minSeverity];
  const findings: Finding[] = [];

  for (const id of ruleIds) {
    const rule = RULES_BY_ID[id];
    if (!rule) continue;

    const rawFindings = rule.check(ctx);
    for (const f of rawFindings) {
      const effectiveSeverity = severityOverrides[id] ?? f.severity;
      if (SEVERITY_RANK[effectiveSeverity] >= minRank) {
        findings.push({
          ...f,
          severity: effectiveSeverity,
        });
      }
    }
  }

  return findings;
}

/**
 * Analyze a single file (either from disk or using the provided code content).
 */
export function analyzeFile(
  filePath: string,
  content?: string,
  options: GuardOptions = {},
): GuardReport {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const absolutePath = path.isAbsolute(filePath)
    ? filePath
    : path.resolve(cwd, filePath);
  const relativePath = path.isAbsolute(filePath)
    ? path.relative(cwd, filePath) || path.basename(filePath)
    : filePath;

  const fileContent = content !== undefined ? content : fs.readFileSync(absolutePath, "utf8");
  const config = mergeConfig(loadConfig(cwd), options.config);
  const { ruleIds, severityOverrides } = resolveEnabledRules(options.rules, config);
  const minSeverity = options.minSeverity ?? "info";

  const lines = fileContent.replace(/\r\n/g, "\n").split("\n");
  const sourceFile = isJsTsFile(relativePath) ? parseSourceFile(relativePath, fileContent) : null;

  const ctx: CheckContext = {
    filePath: relativePath,
    absolutePath,
    cwd,
    content: fileContent,
    lines,
    sourceFile,
    addedLineNumbers: null,
    config,
    packageJsonCache: new Map<string, PackageJsonInfo | null>(),
    tsconfigPathsCache: new Map<string, string[]>(),
  };

  const findings = sortFindings(runChecksOnContext(ctx, ruleIds, severityOverrides, minSeverity));

  return {
    findings,
    summary: buildSummary(findings, 1),
    checkedFiles: [relativePath],
    rulesExecuted: ruleIds,
  };
}

/**
 * Analyze a unified git diff string against the project at options.cwd.
 */
export async function analyzeDiff(
  rawDiff: string,
  options: GuardOptions = {},
  fileContentLoader?: FileContentLoader,
): Promise<GuardReport> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const config = mergeConfig(loadConfig(cwd), options.config);
  const { ruleIds, severityOverrides } = resolveEnabledRules(options.rules, config);
  const minSeverity = options.minSeverity ?? "info";
  const onlyChangedLines = options.onlyChangedLines ?? true;

  const diffFiles = parseUnifiedDiff(rawDiff);
  const packageJsonCache = new Map<string, PackageJsonInfo | null>();
  const tsconfigPathsCache = new Map<string, string[]>();

  const checkedFiles: string[] = [];
  const allFindings: Finding[] = [];

  for (const diffFile of diffFiles) {
    if (diffFile.status === "deleted" || diffFile.isBinary || !diffFile.newPath || diffFile.newPath === "/dev/null") {
      continue;
    }
    if (shouldIgnorePath(diffFile.newPath, config.ignorePaths)) {
      continue;
    }

    const absolutePath = path.resolve(cwd, diffFile.newPath);
    let content: string | null = null;

    if (fileContentLoader) {
      content = await fileContentLoader(diffFile.newPath);
    }
    if (content === null && fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile()) {
      try {
        content = fs.readFileSync(absolutePath, "utf8");
      } catch {
        content = null;
      }
    }
    if (content === null) {
      content = reconstructContentFromDiff(diffFile);
    }

    checkedFiles.push(diffFile.newPath);
    const lines = content.replace(/\r\n/g, "\n").split("\n");
    const sourceFile = isJsTsFile(diffFile.newPath)
      ? parseSourceFile(diffFile.newPath, content)
      : null;

    const addedLineNumbers = onlyChangedLines ? new Set(diffFile.addedLines.keys()) : null;

    const ctx: CheckContext = {
      filePath: diffFile.newPath,
      absolutePath,
      cwd,
      content,
      lines,
      sourceFile,
      addedLineNumbers,
      diffFile,
      config,
      packageJsonCache,
      tsconfigPathsCache,
    };

    const fileFindings = runChecksOnContext(ctx, ruleIds, severityOverrides, minSeverity);
    allFindings.push(...fileFindings);
  }

  const sorted = sortFindings(allFindings);
  return {
    findings: sorted,
    summary: buildSummary(sorted, checkedFiles.length),
    checkedFiles,
    rulesExecuted: ruleIds,
  };
}

/**
 * Inspect the staged git diff in options.cwd.
 */
export async function analyzeStagedDiff(options: GuardOptions = {}): Promise<GuardReport> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const rawDiff = await getStagedDiff(cwd);
  return analyzeDiff(rawDiff, { ...options, cwd }, (filePath) =>
    getStagedFileContent(cwd, filePath),
  );
}

/**
 * Inspect a PR/branch git diff between base and head in options.cwd.
 */
export async function analyzePrDiff(
  base: string,
  head = "HEAD",
  options: GuardOptions = {},
): Promise<GuardReport> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const rawDiff = await getPrDiff(cwd, base, head);
  return analyzeDiff(rawDiff, { ...options, cwd }, (filePath) =>
    getRefFileContent(cwd, head, filePath),
  );
}

/**
 * Convert findings in a GuardReport into structured fix suggestions (with patches where safe).
 */
export function suggestFixes(report: GuardReport): FixSuggestion[] {
  return report.findings.map((finding) => ({
    file: finding.file,
    line: finding.line,
    ruleId: finding.ruleId,
    severity: finding.severity,
    description: finding.fix?.description ?? finding.message,
    safe: finding.fix?.safe ?? false,
    patch: finding.fix,
    guidance: finding.suggestion ?? "Review and resolve this finding manually.",
  }));
}

export interface ApplyFixesResult {
  applied: FixPatch[];
  modifiedFiles: string[];
  skipped: number;
}

/**
 * Apply all safe auto-fix patches in a GuardReport to files on disk.
 */
export function applySafeFixes(report: GuardReport, cwd = process.cwd()): ApplyFixesResult {
  const resolvedCwd = path.resolve(cwd);
  const patchesByFile = new Map<string, FixPatch[]>();
  let skipped = 0;

  for (const finding of report.findings) {
    if (finding.fix && finding.fix.safe) {
      const list = patchesByFile.get(finding.fix.file) ?? [];
      list.push(finding.fix);
      patchesByFile.set(finding.fix.file, list);
    } else {
      skipped += 1;
    }
  }

  const applied: FixPatch[] = [];
  const modifiedFiles: string[] = [];

  for (const [relFile, patches] of patchesByFile.entries()) {
    const absPath = path.isAbsolute(relFile) ? relFile : path.resolve(resolvedCwd, relFile);
    if (!fs.existsSync(absPath)) {
      skipped += patches.length;
      continue;
    }

    const original = fs.readFileSync(absPath, "utf8");
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    const lines = original.split(/\r?\n/);

    // Sort descending by startLine so line removals do not invalidate earlier indices
    const sortedPatches = [...patches].sort((a, b) => b.startLine - a.startLine);
    let lastAppliedStart = Number.POSITIVE_INFINITY;

    for (const patch of sortedPatches) {
      // Avoid overlapping edits
      if (patch.endLine >= lastAppliedStart) {
        skipped += 1;
        continue;
      }
      const startIdx = patch.startLine - 1;
      const deleteCount = patch.endLine - patch.startLine + 1;
      if (startIdx < 0 || startIdx >= lines.length || deleteCount <= 0) {
        skipped += 1;
        continue;
      }

      if (patch.type === "delete-line") {
        lines.splice(startIdx, deleteCount);
      } else {
        lines.splice(startIdx, deleteCount, patch.replacement);
      }

      lastAppliedStart = patch.startLine;
      applied.push(patch);
    }

    fs.writeFileSync(absPath, lines.join(eol), "utf8");
    modifiedFiles.push(relFile);
  }

  return { applied, modifiedFiles, skipped };
}

export { ALL_RULES };
