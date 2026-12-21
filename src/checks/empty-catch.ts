import ts from "typescript";
import type { CheckContext, Finding, GuardRule } from "../types.js";
import {
  getLineAndColumn,
  getSnippet,
  isLineInDiff,
  isLineSuppressed,
} from "./utils.js";

const INTENTIONAL_RE = /\b(?:diff-guard-ignore|intentional(?:ly)?|ignore(?:d)?\s+intentionally)\b/i;

export const emptyCatchRule: GuardRule = {
  meta: {
    id: "empty-catch",
    name: "Silent Empty Catch Blocks",
    defaultSeverity: "warning",
    description:
      "Detects empty catch blocks that silently swallow errors without handling, logging, or rethrowing.",
    supportsAutoFix: false,
  },

  check(ctx: CheckContext): Finding[] {
    if (!ctx.sourceFile) {
      return [];
    }

    const sourceFile = ctx.sourceFile;
    const findings: Finding[] = [];

    function visit(node: ts.Node): void {
      if (ts.isCatchClause(node) && node.block.statements.length === 0) {
        const startPos = node.getStart(sourceFile);
        const endPos = node.block.getEnd();
        const start = getLineAndColumn(sourceFile, startPos);
        const end = getLineAndColumn(sourceFile, endPos);

        if (isLineInDiff(ctx.addedLineNumbers, start.line, end.line)) {
          const blockText = ctx.content.slice(node.block.getStart(sourceFile), endPos);
          const suppressed =
            isLineSuppressed(ctx.lines, start.line, "empty-catch") ||
            INTENTIONAL_RE.test(blockText);

          if (!suppressed) {
            findings.push({
              ruleId: "empty-catch",
              severity: "warning",
              file: ctx.filePath,
              line: start.line,
              column: start.column,
              endLine: end.line,
              endColumn: end.column,
              message: "Empty catch block silently swallows errors.",
              snippet: getSnippet(ctx.lines, start.line),
              suggestion:
                "Handle, log (e.g. console.error), or rethrow the caught error. If swallowing is deliberate, add a '// intentional: <reason>' comment.",
            });
          }
        }
      }

      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
    return findings;
  },
};
