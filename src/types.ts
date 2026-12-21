import type ts from "typescript";

export type Severity = "error" | "warning" | "info";

export type RuleId =
  | "broken-imports"
  | "empty-catch"
  | "hardcoded-secrets"
  | "debug-logs"
  | "unused-deps";

export const ALL_RULE_IDS: readonly RuleId[] = [
  "broken-imports",
  "empty-catch",
  "hardcoded-secrets",
  "debug-logs",
  "unused-deps",
] as const;

export const SEVERITY_RANK: Record<Severity, number> = {
  info: 0,
  warning: 1,
  error: 2,
};

export interface RuleMetadata {
  id: RuleId;
  name: string;
  defaultSeverity: Severity;
  description: string;
  supportsAutoFix: boolean;
}

export interface FixPatch {
  type: "delete-line" | "replace-line";
  file: string;
  startLine: number;
  endLine: number;
  replacement: string;
  description: string;
  safe: boolean;
}

export interface Finding {
  ruleId: RuleId;
  severity: Severity;
  file: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  message: string;
  snippet?: string;
  suggestion?: string;
  fix?: FixPatch;
}

export interface FixSuggestion {
  file: string;
  line: number;
  ruleId: RuleId;
  severity: Severity;
  description: string;
  safe: boolean;
  patch?: FixPatch;
  guidance: string;
}

export interface DiffLine {
  type: "context" | "add" | "delete";
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  oldPath: string;
  newPath: string;
  status: "added" | "modified" | "deleted" | "renamed";
  isBinary: boolean;
  hunks: DiffHunk[];
  addedLines: Map<number, string>;
  deletedLines: Map<number, string>;
}

export interface DiffGuardConfig {
  rules?: Partial<Record<RuleId, boolean | Severity>>;
  ignorePaths?: string[];
  allowedPackages?: string[];
  allowedDebugMethods?: string[];
}

export interface GuardOptions {
  cwd?: string;
  rules?: RuleId[];
  minSeverity?: Severity;
  config?: DiffGuardConfig;
  onlyChangedLines?: boolean;
}

export interface GuardSummary {
  total: number;
  errors: number;
  warnings: number;
  info: number;
  filesChecked: number;
  byRule: Record<RuleId, number>;
}

export interface GuardReport {
  findings: Finding[];
  summary: GuardSummary;
  checkedFiles: string[];
  rulesExecuted: RuleId[];
}

export interface PackageJsonInfo {
  path: string;
  dir: string;
  name?: string;
  dependencies: Set<string>;
  devDependencies: Set<string>;
  peerDependencies: Set<string>;
  optionalDependencies: Set<string>;
  allDependencies: Set<string>;
  scripts: Record<string, string>;
  raw: Record<string, unknown>;
}

export interface CheckContext {
  filePath: string;
  absolutePath: string;
  cwd: string;
  content: string;
  lines: string[];
  sourceFile: ts.SourceFile | null;
  /** 1-based line numbers added in the diff, or null when inspecting a full file. */
  addedLineNumbers: Set<number> | null;
  diffFile?: DiffFile;
  config: DiffGuardConfig;
  packageJsonCache: Map<string, PackageJsonInfo | null>;
  tsconfigPathsCache: Map<string, string[]>;
}

export interface GuardRule {
  meta: RuleMetadata;
  check(ctx: CheckContext): Finding[];
}
