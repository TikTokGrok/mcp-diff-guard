import path from "node:path";
import ts from "typescript";
import type { CheckContext, Finding, FixPatch, GuardRule } from "../types.js";
import {
  getLineAndColumn,
  getSnippet,
  isLineInDiff,
  isLineSuppressed,
} from "./utils.js";

const DEFAULT_DISALLOWED_CONSOLE_METHODS = new Set(["log", "debug", "dir", "trace"]);

const PYTHON_DEBUG_RE = /^(\s*)(?:print\s*\(|breakpoint\s*\(|(?:i?pdb)\.set_trace\s*\()/;
const GO_DEBUG_RE = /^(\s*)fmt\.(?:Println|Printf)\s*\(/;

function buildSafeDeletePatch(
  filePath: string,
  lines: string[],
  startLine: number,
  endLine: number,
  statementNode: ts.Node,
  sourceFile: ts.SourceFile,
  label: string,
): FixPatch | undefined {
  // Only mark as safe auto-fix if the statement occupies its line(s) completely
  const startLineText = lines[startLine - 1] ?? "";
  const endLineText = lines[endLine - 1] ?? "";
  const startCol = sourceFile.getLineAndCharacterOfPosition(
    statementNode.getStart(sourceFile),
  ).character;
  const endCol = sourceFile.getLineAndCharacterOfPosition(statementNode.getEnd()).character;

  const beforeText = startLineText.slice(0, startCol).trim();
  const afterText = endLineText.slice(endCol).trim();
  const trailingIsEmptyOrComment =
    afterText === "" || afterText.startsWith("//") || afterText.startsWith("/*");

  if (beforeText !== "" || !trailingIsEmptyOrComment) {
    return undefined;
  }

  return {
    type: "delete-line",
    file: filePath,
    startLine,
    endLine,
    replacement: "",
    description: `Remove leftover ${label} statement`,
    safe: true,
  };
}

export const debugLogsRule: GuardRule = {
  meta: {
    id: "debug-logs",
    name: "Leftover Debug Logs & Breakpoints",
    defaultSeverity: "warning",
    description:
      "Detects leftover console.log/debug/dir/trace and debugger statements (plus Python/Go print debug statements) introduced in diffs.",
    supportsAutoFix: true,
  },

  check(ctx: CheckContext): Finding[] {
    const findings: Finding[] = [];
    const ext = path.extname(ctx.filePath).toLowerCase();

    // AST-based detection for JS/TS
    if (ctx.sourceFile) {
      const sourceFile = ctx.sourceFile;
      const allowed = new Set(ctx.config.allowedDebugMethods ?? []);

      const visit = (node: ts.Node): void => {
        if (ts.isDebuggerStatement(node)) {
          const start = getLineAndColumn(sourceFile, node.getStart(sourceFile));
          const end = getLineAndColumn(sourceFile, node.getEnd());

          if (
            isLineInDiff(ctx.addedLineNumbers, start.line, end.line) &&
            !isLineSuppressed(ctx.lines, start.line, "debug-logs")
          ) {
            const patch = buildSafeDeletePatch(
              ctx.filePath,
              ctx.lines,
              start.line,
              end.line,
              node,
              sourceFile,
              "debugger",
            );
            findings.push({
              ruleId: "debug-logs",
              severity: "warning",
              file: ctx.filePath,
              line: start.line,
              column: start.column,
              endLine: end.line,
              endColumn: end.column,
              message: "Leftover debugger statement found.",
              snippet: getSnippet(ctx.lines, start.line),
              suggestion: "Remove the debugger statement before committing.",
              fix: patch,
            });
          }
          return;
        }

        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === "console"
        ) {
          const method = node.expression.name.text;
          if (DEFAULT_DISALLOWED_CONSOLE_METHODS.has(method) && !allowed.has(method)) {
            const start = getLineAndColumn(sourceFile, node.getStart(sourceFile));
            const end = getLineAndColumn(sourceFile, node.getEnd());

            if (
              isLineInDiff(ctx.addedLineNumbers, start.line, end.line) &&
              !isLineSuppressed(ctx.lines, start.line, "debug-logs")
            ) {
              const parentStmt = ts.isExpressionStatement(node.parent) ? node.parent : null;
              const patch = parentStmt
                ? buildSafeDeletePatch(
                    ctx.filePath,
                    ctx.lines,
                    getLineAndColumn(sourceFile, parentStmt.getStart(sourceFile)).line,
                    getLineAndColumn(sourceFile, parentStmt.getEnd()).line,
                    parentStmt,
                    sourceFile,
                    `console.${method}()`,
                  )
                : undefined;

              findings.push({
                ruleId: "debug-logs",
                severity: "warning",
                file: ctx.filePath,
                line: start.line,
                column: start.column,
                endLine: end.line,
                endColumn: end.column,
                message: `Leftover console.${method}() debug statement found.`,
                snippet: getSnippet(ctx.lines, start.line),
                suggestion:
                  "Remove the debug log or replace it with a structured logger / console.warn / console.error if intentional.",
                fix: patch,
              });
            }
          }
        }

        ts.forEachChild(node, visit);
      };

      visit(sourceFile);
      return findings;
    }

    // Lightweight fallback for Python (.py) and Go (.go)
    if (ext === ".py" || ext === ".go") {
      const pattern = ext === ".py" ? PYTHON_DEBUG_RE : GO_DEBUG_RE;
      const label = ext === ".py" ? "Python debug statement" : "Go fmt debug print";

      for (let i = 0; i < ctx.lines.length; i++) {
        const lineNum = i + 1;
        if (!isLineInDiff(ctx.addedLineNumbers, lineNum)) {
          continue;
        }
        if (isLineSuppressed(ctx.lines, lineNum, "debug-logs")) {
          continue;
        }
        const lineText = ctx.lines[i] ?? "";
        const match = lineText.match(pattern);
        if (match) {
          findings.push({
            ruleId: "debug-logs",
            severity: "warning",
            file: ctx.filePath,
            line: lineNum,
            column: (match[1]?.length ?? 0) + 1,
            message: `Leftover ${label} found.`,
            snippet: lineText.trim(),
            suggestion: "Remove the debug output before committing or use a structured logger.",
            fix: {
              type: "delete-line",
              file: ctx.filePath,
              startLine: lineNum,
              endLine: lineNum,
              replacement: "",
              description: `Remove leftover ${label}`,
              safe: true,
            },
          });
        }
      }
    }

    return findings;
  },
};
