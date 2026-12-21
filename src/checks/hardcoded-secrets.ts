import ts from "typescript";
import type { CheckContext, Finding, GuardRule } from "../types.js";
import {
  getLineAndColumn,
  getSnippet,
  isLineInDiff,
  isLineSuppressed,
  shannonEntropy,
} from "./utils.js";

interface SecretPattern {
  name: string;
  regex: RegExp;
  extractValue?: (match: RegExpExecArray) => string;
}

const SECRET_PATTERNS: SecretPattern[] = [
  {
    name: "AWS Access Key ID",
    regex: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/g,
  },
  {
    name: "GitHub Personal Access Token",
    regex: /\b(gh[pous]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/g,
  },
  {
    name: "Anthropic API Key",
    regex: /\b(sk-ant-[A-Za-z0-9_-]{20,})\b/g,
  },
  {
    name: "OpenAI API Key",
    regex: /\b(sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{20,})\b/g,
  },
  {
    name: "Stripe Live Key",
    regex: /\b((?:sk|rk)_live_[A-Za-z0-9]{16,})\b/g,
  },
  {
    name: "Slack Token",
    regex: /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
  },
  {
    name: "Google API Key",
    regex: /\b(AIza[0-9A-Za-z_-]{35})\b/g,
  },
  {
    name: "Private Key PEM Header",
    regex: /(-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----)/g,
  },
  {
    name: "Hardcoded JWT",
    regex: /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
  },
  {
    name: "Database URI with Embedded Password",
    regex: /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/'"]+:([^@\s/'"]+)@[^\s/'"]+/gi,
    extractValue: (m) => m[1] ?? m[0],
  },
];

const SECRET_IDENTIFIER_RE =
  /(?:api[_-]?key|secret(?:[_-]?key)?|password|passwd|pwd|auth[_-]?token|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|webhook[_-]?secret|signing[_-]?key|encryption[_-]?key|bearer[_-]?token|db[_-]?pass(?:word)?|^token$)/i;

const PLACEHOLDER_RE =
  /^(?:your[_-]?.*|changeme|change[_-]?me|example|dummy|placeholder|fake|mock|test(?:[_-]?key|[_-]?secret|[_-]?token)?|sample|replace[_-]?me|todo|fixme|none|null|undefined|empty|redacted|masked|xxx+|000+|123456.*|<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\}|%[A-Z0-9_]+%)$/i;

const PLACEHOLDER_SUBSTRINGS = [
  "your-api-key",
  "your_api_key",
  "your-secret",
  "your_secret",
  "replace-me",
  "replace_me",
  "example-key",
  "example_key",
  "dummy-key",
  "dummy_key",
  "changeme",
  "xxxxxxxx",
  "sk-your-",
  "sk-test-",
  "sk-example",
];

function isPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_RE.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_SUBSTRINGS.some((p) => lower.includes(p))) return true;
  // Repeated single character (e.g. "aaaaaaaaaaaaaaaa")
  if (new Set(trimmed).size <= 2) return true;
  return false;
}

function redactSecret(value: string): string {
  if (value.length <= 8) return "****";
  return `${value.slice(0, 6)}...${"*".repeat(4)}`;
}

function redactLineSnippet(lineText: string, secretValue: string): string {
  const trimmed = lineText.trim();
  if (!secretValue) return trimmed;
  return trimmed.split(secretValue).join(redactSecret(secretValue));
}

function getPropertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function getStringLiteralValue(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

export const hardcodedSecretsRule: GuardRule = {
  meta: {
    id: "hardcoded-secrets",
    name: "Hardcoded Secrets & API Keys",
    defaultSeverity: "error",
    description:
      "Detects hardcoded API keys, tokens, private keys, database passwords, and high-entropy secret string literals.",
    supportsAutoFix: false,
  },

  check(ctx: CheckContext): Finding[] {
    const findings: Finding[] = [];
    const reportedLineKeys = new Set<string>();

    // Pass 1: Known secret format regex scan across added/all lines
    for (let i = 0; i < ctx.lines.length; i++) {
      const lineNum = i + 1;
      if (!isLineInDiff(ctx.addedLineNumbers, lineNum)) {
        continue;
      }
      if (isLineSuppressed(ctx.lines, lineNum, "hardcoded-secrets")) {
        continue;
      }

      const lineText = ctx.lines[i] ?? "";
      // Skip lines that obviously reference env vars without literal credentials
      for (const pattern of SECRET_PATTERNS) {
        pattern.regex.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.regex.exec(lineText)) !== null) {
          const rawSecret = pattern.extractValue
            ? pattern.extractValue(match)
            : (match[1] ?? match[0]);

          if (isPlaceholder(rawSecret)) {
            continue;
          }
          // Skip template interpolation like ${process.env.DB_PASS}
          if (rawSecret.includes("${") || rawSecret.includes("process.env")) {
            continue;
          }

          const dedupeKey = `${lineNum}:${pattern.name}`;
          if (reportedLineKeys.has(dedupeKey)) {
            continue;
          }
          reportedLineKeys.add(dedupeKey);
          reportedLineKeys.add(`${lineNum}:any`);

          findings.push({
            ruleId: "hardcoded-secrets",
            severity: "error",
            file: ctx.filePath,
            line: lineNum,
            column: (match.index ?? 0) + 1,
            message: `Possible hardcoded ${pattern.name} detected (${redactSecret(rawSecret)}).`,
            snippet: redactLineSnippet(lineText, rawSecret),
            suggestion:
              "Remove the hardcoded secret, rotate the credential if already exposed, and load it from an environment variable (e.g. process.env.MY_SECRET).",
          });
        }
      }
    }

    // Pass 2: AST-level secret assignment detection with Shannon entropy check
    if (ctx.sourceFile) {
      const sourceFile = ctx.sourceFile;

      const inspectAssignment = (
        identifierName: string | null,
        valueNode: ts.Expression | undefined,
        reportNode: ts.Node,
      ): void => {
        if (!identifierName || !SECRET_IDENTIFIER_RE.test(identifierName)) {
          return;
        }
        const literalValue = getStringLiteralValue(valueNode);
        if (!literalValue || literalValue.length < 12) {
          return;
        }
        // Reject URLs, file paths, or obvious non-secrets with spaces
        if (/\s/.test(literalValue) || /^https?:\/\//i.test(literalValue)) {
          return;
        }
        if (isPlaceholder(literalValue)) {
          return;
        }

        const entropy = shannonEntropy(literalValue);
        const minEntropy = literalValue.length >= 16 ? 3.3 : 3.6;
        if (entropy < minEntropy) {
          return;
        }

        const { line, column } = getLineAndColumn(sourceFile, reportNode.getStart(sourceFile));
        if (!isLineInDiff(ctx.addedLineNumbers, line)) {
          return;
        }
        if (isLineSuppressed(ctx.lines, line, "hardcoded-secrets")) {
          return;
        }
        if (reportedLineKeys.has(`${line}:any`)) {
          return;
        }
        reportedLineKeys.add(`${line}:any`);

        const lineText = getSnippet(ctx.lines, line);
        findings.push({
          ruleId: "hardcoded-secrets",
          severity: "error",
          file: ctx.filePath,
          line,
          column,
          message: `High-entropy secret literal assigned to "${identifierName}" (${redactSecret(literalValue)}).`,
          snippet: redactLineSnippet(lineText, literalValue),
          suggestion: `Move "${identifierName}" to an environment variable (e.g. process.env.${identifierName.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase()}) or a secrets manager.`,
        });
      };

      const visit = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
          inspectAssignment(node.name.text, node.initializer, node);
        } else if (ts.isPropertyAssignment(node)) {
          inspectAssignment(getPropertyNameText(node.name), node.initializer, node);
        } else if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ) {
          let name: string | null = null;
          if (ts.isIdentifier(node.left)) {
            name = node.left.text;
          } else if (ts.isPropertyAccessExpression(node.left)) {
            name = node.left.name.text;
          }
          inspectAssignment(name, node.right, node);
        }

        ts.forEachChild(node, visit);
      };

      visit(sourceFile);
    }

    return findings;
  },
};
