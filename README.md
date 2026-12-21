# mcp-diff-guard

**Catch AI-coding pitfalls before they land in git.**

`mcp-diff-guard` is a zero-bloat TypeScript/Node **Model Context Protocol (MCP) server** and **CLI** that uses the TypeScript Compiler AST (`typescript`) and static analysis to inspect staged git diffs, PR diffs, and files for the most common LLM-generated code mistakes:

- **`broken-imports`** — Hallucinated/uninstalled npm packages and broken relative imports (supporting TS ESM `.js` → `.ts`/`.tsx` mapping, `/index.*`, scoped packages, `tsconfig.json` path aliases, and Node built-ins).
- **`empty-catch`** — Silent `catch {}` blocks that swallow errors without logging, handling, or rethrowing.
- **`hardcoded-secrets`** — AWS, GitHub, OpenAI, Anthropic, Stripe, Slack, Google, PEM, JWT, database URI credentials, and high-entropy secret string literals (with secret redaction and placeholder/env-var resistance).
- **`debug-logs`** — Leftover `console.log` / `debug` / `dir` / `trace` and `debugger` statements (plus Python `print`/`breakpoint` and Go `fmt.Println` fallbacks) with **safe auto-fix**.
- **`unused-deps`** — Newly added `package.json` runtime dependencies never imported anywhere in project source files.

---

## Quickstart

### As an MCP Server (Cursor, Claude Code, etc.)

Running `mcp-diff-guard` with no arguments starts the MCP stdio server:

```bash
npx mcp-diff-guard
```

#### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "diff-guard": {
      "command": "npx",
      "args": ["-y", "mcp-diff-guard"]
    }
  }
}
```

#### Claude Code

```bash
claude mcp add diff-guard -- npx -y mcp-diff-guard
```

Or add to your project's `.mcp.json`:

```json
{
  "mcpServers": {
    "diff-guard": {
      "command": "npx",
      "args": ["-y", "mcp-diff-guard"]
    }
  }
}
```

### As a CLI

```bash
# Inspect your staged git diff (exits 1 if warnings/errors are found)
npx mcp-diff-guard check --staged

# Inspect a PR diff against main
npx mcp-diff-guard check --base main --head HEAD

# Auto-fix safe issues (e.g. remove leftover debug logs)
npx mcp-diff-guard check --staged --fix

# Machine-readable JSON output for CI pipelines
npx mcp-diff-guard check --base origin/main --json --fail-on error

# List all rules
npx mcp-diff-guard rules
```

---

## MCP Tools

| Tool | Description |
| --- | --- |
| `guard_staged_diff` | Inspect the staged git diff in a repo (`cwd`, optional `rules`, `minSeverity`). |
| `guard_pr_diff` | Inspect a git diff between `base` and `head` refs, or inspect a raw `diff` string. |
| `guard_file` | Inspect a single file on disk (`filePath`) or raw `code` + `filename` snippet. |
| `suggest_fixes` | Return structured fix suggestions and safe patches for a staged, PR, or raw diff. |
| `list_rules` | List all guard rules with IDs, severities, descriptions, and auto-fix support. |

---

## Guard Rules

| Rule ID | Default Severity | Auto-Fix | What It Catches |
| --- | --- | --- | --- |
| `broken-imports` | `error` | No | Missing relative files & uninstalled/hallucinated bare package imports |
| `empty-catch` | `warning` | No | Empty `catch {}` blocks without handling or an `// intentional` comment |
| `hardcoded-secrets` | `error` | No | API keys, tokens, PEM keys, DB passwords, high-entropy secret assignments |
| `debug-logs` | `warning` | Yes | Leftover `console.log/debug/dir/trace`, `debugger`, Python/Go debug prints |
| `unused-deps` | `warning` | No | `package.json` dependencies not imported in project source files |

---

## Suppressing Findings & Configuration

### Inline Suppression

Suppress a specific line (or the next line with a standalone comment):

```ts
console.log("banner"); // diff-guard-ignore debug-logs

// diff-guard-ignore-next-line empty-catch
try { JSON.parse(raw); } catch {}
```

For `empty-catch`, a comment explaining intent inside the block also suppresses the warning:

```ts
try {
  fs.unlinkSync(tmpFile);
} catch {
  // intentional: file may already be deleted
}
```

### Optional `diff-guard.config.json`

Place a `diff-guard.config.json` in your project root to customize severities, disable rules, or ignore paths:

```json
{
  "rules": {
    "debug-logs": "error",
    "unused-deps": false
  },
  "ignorePaths": ["scripts/", "fixtures/"],
  "allowedPackages": ["my-virtual-module"],
  "allowedDebugMethods": ["dir"]
}
```

---

## Programmatic API

```ts
import {
  analyzeStagedDiff,
  analyzePrDiff,
  analyzeFile,
  suggestFixes,
  applySafeFixes,
} from "mcp-diff-guard";

const report = await analyzeStagedDiff({ cwd: process.cwd() });
console.log(report.summary);

const suggestions = suggestFixes(report);
const applied = applySafeFixes(report, process.cwd());
```

---

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## License

MIT © 2026 [TikTokGrok](https://github.com/TikTokGrok)
