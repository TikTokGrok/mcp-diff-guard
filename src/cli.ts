#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  analyzeDiff,
  analyzePrDiff,
  analyzeStagedDiff,
  applySafeFixes,
} from "./analyzer.js";
import { listRuleMetadata } from "./checks/index.js";
import { SERVER_VERSION, startStdioServer } from "./mcp/server.js";
import {
  ALL_RULE_IDS,
  SEVERITY_RANK,
  type GuardReport,
  type RuleId,
  type Severity,
} from "./types.js";

const COLORS = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  gray: "\x1b[90m",
};

function useColor(): boolean {
  return Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
}

function c(color: keyof typeof COLORS, text: string): string {
  return useColor() ? `${COLORS[color]}${text}${COLORS.reset}` : text;
}

function printHelp(): void {
  const help = `
mcp-diff-guard v${SERVER_VERSION}
Inspect staged git diffs, PRs, and files for AI-coding pitfalls.

USAGE:
  mcp-diff-guard                        Start MCP server over stdio (default)
  mcp-diff-guard serve [--stdio]        Start MCP server over stdio
  mcp-diff-guard check [options]        Inspect a git diff or diff file in CLI mode
  mcp-diff-guard rules [--json]         List all available guard rules

CHECK OPTIONS:
  --staged                  Inspect staged git diff (default when no --base/--diff-file)
  --base <ref>              Inspect PR diff from <base> to <head>
  --head <ref>              Head ref for PR diff (default: HEAD)
  --diff-file <path>        Inspect a unified diff file instead of running git
  --cwd <dir>               Target repository directory (default: current directory)
  --rules <r1,r2,...>       Comma-separated list of rule IDs to run
  --fail-on <severity>      Exit 1 if findings >= severity (error|warning|info; default: warning)
  --fix                     Apply safe auto-fixes (e.g. removing leftover debug logs)
  --json                    Output machine-readable JSON report

GENERAL OPTIONS:
  -h, --help                Show this help message
  -v, --version             Show version
`.trim();
  console.log(help);
}

function formatSeverityBadge(severity: Severity): string {
  if (severity === "error") return c("red", "ERROR  ");
  if (severity === "warning") return c("yellow", "WARNING");
  return c("cyan", "INFO   ");
}

function printReport(report: GuardReport): void {
  if (report.findings.length === 0) {
    console.log(
      c(
        "green",
        `✓ No pitfalls found (${report.summary.filesChecked} file(s) checked, ${report.rulesExecuted.length} rules).`,
      ),
    );
    return;
  }

  for (const f of report.findings) {
    const loc = c("bold", `${f.file}:${f.line}:${f.column}`);
    const rule = c("dim", `[${f.ruleId}]`);
    console.log(`${formatSeverityBadge(f.severity)} ${loc} ${rule}`);
    console.log(`  ${f.message}`);
    if (f.snippet) {
      console.log(c("gray", `  > ${f.snippet}`));
    }
    if (f.suggestion) {
      console.log(c("cyan", `  hint: ${f.suggestion}`));
    }
    if (f.fix?.safe) {
      console.log(c("green", `  auto-fixable: ${f.fix.description} (run with --fix)`));
    }
    console.log("");
  }

  const s = report.summary;
  console.log(
    c(
      "bold",
      `Summary: ${s.total} finding(s) (${s.errors} error, ${s.warnings} warning, ${s.info} info) across ${s.filesChecked} file(s).`,
    ),
  );
}

function parseRulesArg(raw: string): RuleId[] {
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const validSet = new Set<string>(ALL_RULE_IDS);
  const invalid = parts.filter((p) => !validSet.has(p));
  if (invalid.length > 0) {
    throw new Error(
      `Unknown rule(s): ${invalid.join(", ")}. Available rules: ${ALL_RULE_IDS.join(", ")}`,
    );
  }
  return parts as RuleId[];
}

function parseSeverityArg(raw: string): Severity {
  if (raw === "error" || raw === "warning" || raw === "info") {
    return raw;
  }
  throw new Error(`Invalid severity "${raw}". Expected one of: error, warning, info.`);
}

async function runCheckCommand(args: string[]): Promise<number> {
  let cwd = process.cwd();
  let base: string | undefined;
  let head = "HEAD";
  let diffFile: string | undefined;
  let json = false;
  let fix = false;
  let failOn: Severity = "warning";
  let rules: RuleId[] | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    switch (arg) {
      case "--staged":
        break;
      case "--base":
        base = args[++i];
        if (!base) throw new Error("--base requires a git ref argument");
        break;
      case "--head":
        head = args[++i] ?? "HEAD";
        break;
      case "--diff-file":
        diffFile = args[++i];
        if (!diffFile) throw new Error("--diff-file requires a file path");
        break;
      case "--cwd":
        cwd = path.resolve(args[++i] ?? ".");
        break;
      case "--rules": {
        const val = args[++i];
        if (!val) throw new Error("--rules requires a comma-separated list of rule IDs");
        rules = parseRulesArg(val);
        break;
      }
      case "--fail-on": {
        const val = args[++i];
        if (!val) throw new Error("--fail-on requires one of: error, warning, info");
        failOn = parseSeverityArg(val);
        break;
      }
      case "--json":
        json = true;
        break;
      case "--fix":
        fix = true;
        break;
      case "-h":
      case "--help":
        printHelp();
        return 0;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  let report: GuardReport;
  if (diffFile) {
    const resolvedDiffFile = path.isAbsolute(diffFile) ? diffFile : path.resolve(process.cwd(), diffFile);
    const rawDiff = fs.readFileSync(resolvedDiffFile, "utf8");
    report = await analyzeDiff(rawDiff, { cwd, rules });
  } else if (base) {
    report = await analyzePrDiff(base, head, { cwd, rules });
  } else {
    report = await analyzeStagedDiff({ cwd, rules });
  }

  let fixResult: ReturnType<typeof applySafeFixes> | undefined;
  if (fix && report.findings.length > 0) {
    fixResult = applySafeFixes(report, cwd);
  }

  if (json) {
    console.log(
      JSON.stringify(fixResult ? { ...report, fixResult } : report, null, 2),
    );
  } else {
    printReport(report);
    if (fixResult && fixResult.applied.length > 0) {
      console.log(
        c(
          "green",
          `Applied ${fixResult.applied.length} safe fix(es) across ${fixResult.modifiedFiles.length} file(s).`,
        ),
      );
    }
  }

  const threshold = SEVERITY_RANK[failOn];
  const hasFailingFinding = report.findings.some((f) => SEVERITY_RANK[f.severity] >= threshold);
  return hasFailingFinding ? 1 : 0;
}

function runRulesCommand(args: string[]): number {
  const rules = listRuleMetadata();
  if (args.includes("--json")) {
    console.log(JSON.stringify(rules, null, 2));
    return 0;
  }

  console.log(c("bold", "mcp-diff-guard rules:\n"));
  for (const r of rules) {
    const sev = formatSeverityBadge(r.defaultSeverity);
    const fixTag = r.supportsAutoFix ? c("green", " [auto-fix]") : "";
    console.log(`  ${sev}  ${c("bold", r.id.padEnd(20))} ${r.name}${fixTag}`);
    console.log(`           ${c("dim", r.description)}\n`);
  }
  return 0;
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const first = argv[0];

  if (!first || first === "serve" || first === "--stdio") {
    await startStdioServer();
    return;
  }

  if (first === "-h" || first === "--help" || first === "help") {
    printHelp();
    return;
  }

  if (first === "-v" || first === "--version") {
    console.log(SERVER_VERSION);
    return;
  }

  if (first === "rules") {
    process.exitCode = runRulesCommand(argv.slice(1));
    return;
  }

  if (first === "check") {
    process.exitCode = await runCheckCommand(argv.slice(1));
    return;
  }

  console.error(`Unknown command: ${first}. Run "mcp-diff-guard --help" for usage.`);
  process.exitCode = 2;
}

// Run when executed directly as CLI
main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exitCode = 1;
});
