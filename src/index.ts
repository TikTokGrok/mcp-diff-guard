export {
  analyzeDiff,
  analyzeFile,
  analyzePrDiff,
  analyzeStagedDiff,
  applySafeFixes,
  loadConfig,
  suggestFixes,
  type ApplyFixesResult,
  type FileContentLoader,
} from "./analyzer.js";

export {
  ALL_RULES,
  RULES_BY_ID,
  brokenImportsRule,
  debugLogsRule,
  emptyCatchRule,
  hardcodedSecretsRule,
  listRuleMetadata,
  unusedDepsRule,
} from "./checks/index.js";

export { parseUnifiedDiff } from "./diff/parser.js";
export {
  GitError,
  getGitRoot,
  getPrDiff,
  getRefFileContent,
  getStagedDiff,
  getStagedFileContent,
  getUnstagedDiff,
} from "./diff/git.js";

export {
  SERVER_NAME,
  SERVER_VERSION,
  createMcpServer,
  startStdioServer,
} from "./mcp/server.js";

export {
  ALL_RULE_IDS,
  SEVERITY_RANK,
  type CheckContext,
  type DiffFile,
  type DiffGuardConfig,
  type DiffHunk,
  type DiffLine,
  type Finding,
  type FixPatch,
  type FixSuggestion,
  type GuardOptions,
  type GuardReport,
  type GuardRule,
  type GuardSummary,
  type PackageJsonInfo,
  type RuleId,
  type RuleMetadata,
  type Severity,
} from "./types.js";
