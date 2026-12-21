import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  analyzeDiff,
  analyzeFile,
  analyzePrDiff,
  analyzeStagedDiff,
  suggestFixes,
} from "../analyzer.js";
import { listRuleMetadata } from "../checks/index.js";
import type { RuleId, Severity } from "../types.js";

const RuleIdSchema = z.enum([
  "broken-imports",
  "empty-catch",
  "hardcoded-secrets",
  "debug-logs",
  "unused-deps",
]);

const SeveritySchema = z.enum(["error", "warning", "info"]);

export const SERVER_NAME = "mcp-diff-guard";
export const SERVER_VERSION = "0.1.0";

function formatJsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function formatErrorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message }, null, 2),
      },
    ],
  };
}

export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.tool(
    "guard_staged_diff",
    "Inspect the staged git diff in a repository for AI-coding pitfalls (broken/hallucinated imports, silent empty catch blocks, hardcoded secrets, debug logs, unused deps).",
    {
      cwd: z
        .string()
        .optional()
        .describe("Repository directory path (defaults to current working directory)."),
      rules: z
        .array(RuleIdSchema)
        .optional()
        .describe("Optional subset of rule IDs to execute."),
      minSeverity: SeveritySchema.optional().describe(
        "Minimum severity to include: info, warning, or error.",
      ),
    },
    async ({ cwd, rules, minSeverity }) => {
      try {
        const report = await analyzeStagedDiff({
          cwd,
          rules: rules as RuleId[] | undefined,
          minSeverity: minSeverity as Severity | undefined,
        });
        return formatJsonResult(report);
      } catch (err) {
        return formatErrorResult(err);
      }
    },
  );

  server.tool(
    "guard_pr_diff",
    "Inspect a git PR diff between base and head refs, or inspect a raw unified diff string directly.",
    {
      cwd: z
        .string()
        .optional()
        .describe("Repository directory path (defaults to current working directory)."),
      base: z
        .string()
        .optional()
        .describe("Base git ref (e.g. 'main' or 'origin/main'). Required if 'diff' is not provided."),
      head: z
        .string()
        .optional()
        .describe("Head git ref (defaults to 'HEAD')."),
      diff: z
        .string()
        .optional()
        .describe("Raw unified git diff string to inspect directly instead of invoking git."),
      rules: z
        .array(RuleIdSchema)
        .optional()
        .describe("Optional subset of rule IDs to execute."),
      minSeverity: SeveritySchema.optional().describe(
        "Minimum severity to include: info, warning, or error.",
      ),
    },
    async ({ cwd, base, head, diff, rules, minSeverity }) => {
      try {
        if (diff !== undefined) {
          const report = await analyzeDiff(diff, {
            cwd,
            rules: rules as RuleId[] | undefined,
            minSeverity: minSeverity as Severity | undefined,
          });
          return formatJsonResult(report);
        }
        if (!base) {
          return formatErrorResult(
            new Error("Provide either 'diff' (raw unified diff) or 'base' (git base ref)."),
          );
        }
        const report = await analyzePrDiff(base, head ?? "HEAD", {
          cwd,
          rules: rules as RuleId[] | undefined,
          minSeverity: minSeverity as Severity | undefined,
        });
        return formatJsonResult(report);
      } catch (err) {
        return formatErrorResult(err);
      }
    },
  );

  server.tool(
    "guard_file",
    "Inspect a single file on disk or a raw code snippet with filename for AI-coding pitfalls.",
    {
      filePath: z
        .string()
        .optional()
        .describe("Path to the file to inspect (relative to cwd or absolute)."),
      code: z
        .string()
        .optional()
        .describe("Raw source code snippet to inspect instead of reading from disk."),
      filename: z
        .string()
        .optional()
        .describe("Filename for the raw code snippet (e.g. 'src/handler.ts')."),
      cwd: z
        .string()
        .optional()
        .describe("Project directory for resolving package.json and relative imports."),
      rules: z
        .array(RuleIdSchema)
        .optional()
        .describe("Optional subset of rule IDs to execute."),
      minSeverity: SeveritySchema.optional().describe(
        "Minimum severity to include: info, warning, or error.",
      ),
    },
    async ({ filePath, code, filename, cwd, rules, minSeverity }) => {
      try {
        const targetPath = filePath ?? filename;
        if (!targetPath) {
          return formatErrorResult(
            new Error("Provide either 'filePath' (on disk) or 'code' + 'filename'."),
          );
        }
        const report = analyzeFile(targetPath, code, {
          cwd,
          rules: rules as RuleId[] | undefined,
          minSeverity: minSeverity as Severity | undefined,
        });
        return formatJsonResult(report);
      } catch (err) {
        return formatErrorResult(err);
      }
    },
  );

  server.tool(
    "suggest_fixes",
    "Analyze a staged diff, PR diff, or raw diff string and return structured fix suggestions and safe patches.",
    {
      cwd: z
        .string()
        .optional()
        .describe("Repository directory path (defaults to current working directory)."),
      base: z.string().optional().describe("Optional base git ref for PR diff."),
      head: z.string().optional().describe("Optional head git ref (defaults to 'HEAD')."),
      diff: z.string().optional().describe("Optional raw unified diff string."),
      rules: z
        .array(RuleIdSchema)
        .optional()
        .describe("Optional subset of rule IDs to execute."),
      minSeverity: SeveritySchema.optional().describe(
        "Minimum severity to include: info, warning, or error.",
      ),
    },
    async ({ cwd, base, head, diff, rules, minSeverity }) => {
      try {
        const opts = {
          cwd,
          rules: rules as RuleId[] | undefined,
          minSeverity: minSeverity as Severity | undefined,
        };
        const report =
          diff !== undefined
            ? await analyzeDiff(diff, opts)
            : base
              ? await analyzePrDiff(base, head ?? "HEAD", opts)
              : await analyzeStagedDiff(opts);

        const suggestions = suggestFixes(report);
        return formatJsonResult({
          summary: report.summary,
          suggestions,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    },
  );

  server.tool(
    "list_rules",
    "List all available mcp-diff-guard static analysis rules with their IDs, severities, descriptions, and auto-fix support.",
    {},
    async () => {
      return formatJsonResult({
        rules: listRuleMetadata(),
      });
    },
  );

  return server;
}

export async function startStdioServer(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
