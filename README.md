<div align="center">

# mcp-diff-guard

**Catch hallucinated imports, leaked secrets, and leftover debug code in AI-written diffs — before they hit git.**

[![CI](https://img.shields.io/github/actions/workflow/status/TikTokGrok/mcp-diff-guard/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/TikTokGrok/mcp-diff-guard/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/mcp-diff-guard?style=flat-square&logo=npm)](https://www.npmjs.com/package/mcp-diff-guard)
[![MCP server](https://img.shields.io/badge/MCP-server-6E56CF?style=flat-square)](https://modelcontextprotocol.io)
[![License](https://img.shields.io/github/license/TikTokGrok/mcp-diff-guard?style=flat-square)](LICENSE)

[Quickstart](#-30-second-quickstart) · [MCP tools](#-mcp-tools) · [Rules](#-rules) · [Config](#%EF%B8%8F-configuration) · [API](#-programmatic-api) · [Contributing](#-contributing)

</div>

---

AI agents write code fast — and confidently import packages that don't exist, swallow errors in `catch {}`, and paste API keys inline. **mcp-diff-guard** is an MCP server and CLI that reviews only what changed (staged diff, PR diff, or a single file) using the TypeScript compiler AST, so your agent can check its own work before you ever see it.

```text
$ git add . && npx mcp-diff-guard check

ERROR   src/api.ts:1:27 [broken-imports]
  Relative import "./utils/http" could not be resolved to an existing file.
  > import { fetchJson } from "./utils/http";

ERROR   src/api.ts:2:28 [broken-imports]
  Package "super-retry-ai" (from "super-retry-ai") is not listed in package.json dependencies.
  > import { magicRetry } from "super-retry-ai";

ERROR   src/api.ts:4:21 [hardcoded-secrets]
  Possible hardcoded OpenAI API Key detected (sk-pro...****).
  > const OPENAI_KEY = "sk-pro...****";

WARNING src/api.ts:7:3 [debug-logs]
  Leftover console.log() debug statement found.
  > console.log("loading user", id);
  auto-fixable: Remove leftover console.log() statement (run with --fix)

WARNING src/api.ts:10:5 [empty-catch]
  Empty catch block silently swallows errors.
  > } catch (err) {}

WARNING package.json:1:1 [unused-deps]
  Dependency "left-pad" is listed in package.json but not imported in project source files.

Summary: 6 finding(s) (3 error, 3 warning, 0 info) across 2 file(s).
```

<sub>Real output from a staged demo file (hint lines trimmed for brevity). Secrets are always redacted in output. Exit code `1`.</sub>

## ✨ Why mcp-diff-guard?

- **Built for AI failure modes.** Five focused rules target the mistakes LLMs actually make — hallucinated packages, broken relative paths, silent catches, inline secrets, stray `console.log`s — not style nits.
- **Diff-scoped, so it's fast and quiet.** It only reports on lines you added, so legacy code doesn't drown out the new problem.
- **Agent-native.** Exposed as MCP tools, so Cursor or Claude Code can run `guard_staged_diff` and `suggest_fixes` on their own output and self-correct — the same engine also runs as a CLI in CI.

## 🚀 30-second Quickstart

Requires **Node.js ≥ 18** and git. Running `mcp-diff-guard` with no arguments starts the MCP server over stdio.

**Cursor** — `.cursor/mcp.json`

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

**Claude Code**

```bash
claude mcp add diff-guard -- npx -y mcp-diff-guard
```

(or put the same `mcpServers` block in your project's `.mcp.json`).

**CLI**

```bash
npx mcp-diff-guard check                    # staged diff (default); exits 1 on warnings+
npx mcp-diff-guard check --base main        # PR diff: main...HEAD
npx mcp-diff-guard check --fix              # apply safe auto-fixes (debug logs)
npx mcp-diff-guard check --json             # machine-readable report for CI
npx mcp-diff-guard rules                    # list rules (add --json for JSON)
```

<details>
<summary>All <code>check</code> options</summary>

| Flag | Description |
|---|---|
| `--staged` | Inspect the staged diff (default when no `--base` / `--diff-file`) |
| `--base <ref>` | Inspect PR diff from `<ref>` to `--head` |
| `--head <ref>` | Head ref for PR diff (default `HEAD`) |
| `--diff-file <path>` | Inspect a unified diff file instead of running git |
| `--cwd <dir>` | Target repository directory (default: current directory) |
| `--rules <r1,r2>` | Comma-separated rule IDs to run |
| `--fail-on <severity>` | Exit 1 if findings ≥ severity: `error` \| `warning` \| `info` (default `warning`) |
| `--fix` | Apply safe auto-fixes |
| `--json` | Output a JSON report |

Also: `serve [--stdio]`, `-h/--help`, `-v/--version`.

</details>

## 🧭 How it works

```mermaid
flowchart LR
    agent([AI agent via MCP]) --> server[MCP server]
    cli([CLI / CI]) --> engine
    server --> engine[Analyzer]
    subgraph core[mcp-diff-guard]
        engine --> src{Source}
        src -->|staged / PR| git["git diff"]
        src -->|raw diff / file| parse
        git --> parse[Unified diff parser]
        parse --> ast[TypeScript AST and static rules]
        ast --> report[/Findings report/]
        report --> fixes[Fix suggestions]
    end
    fixes -->|"--fix"| disk[(Working tree)]
    report --> out[/Text or JSON/]
```

## 🛠 MCP tools

| Tool | What it does | Key inputs |
|---|---|---|
| `guard_staged_diff` | Inspect the staged git diff | `cwd?`, `rules?`, `minSeverity?` |
| `guard_pr_diff` | Inspect a PR diff between refs, or a raw unified diff | `cwd?`, `base?`, `head?`, `diff?`, `rules?`, `minSeverity?` |
| `guard_file` | Inspect a whole file on disk or an inline code string | `filePath?`, `code?`, `filename?`, `cwd?`, `rules?`, `minSeverity?` |
| `suggest_fixes` | Return structured fix suggestions (with patches where safe) | `cwd?`, `base?`, `head?`, `diff?`, `rules?`, `minSeverity?` |
| `list_rules` | List all rules with severity and auto-fix support | — |

## 📏 Rules

| Rule | Default | Auto-fix | Catches |
|---|---|:---:|---|
| `broken-imports` | error | — | Packages missing from `package.json` (hallucinated or uninstalled) and relative imports to files that don't exist. Understands ESM `.js`→`.ts`, `/index.*`, scoped packages, `tsconfig` path aliases, Node built-ins |
| `empty-catch` | warning | — | `catch {}` blocks that swallow errors without handling, logging, or rethrowing |
| `hardcoded-secrets` | error | — | AWS, GitHub, OpenAI, Anthropic, Stripe, Slack, Google keys, PEM private keys, JWTs, DB URIs with passwords, high-entropy secret literals (redacted in output) |
| `debug-logs` | warning | ✅ | `console.log/debug/dir/trace`, `debugger`, plus Python `print`/`breakpoint` and Go `fmt.Println` |
| `unused-deps` | warning | — | Newly added `package.json` dependencies never imported in project source |

## ⚖️ Compared to

| | mcp-diff-guard | ESLint / linters | Manual review |
|---|:---:|:---:|:---:|
| Flags hallucinated / uninstalled packages | ✅ | ⚠️ plugin + config (`import/no-unresolved`) | ⚠️ easy to miss |
| Hardcoded secret detection | ✅ built in | ⚠️ plugin | ⚠️ |
| Scoped to changed lines only | ✅ | ❌ whole files | ✅ |
| Callable by AI agents over MCP | ✅ | ❌ | ❌ |
| Style, formatting, broad code-quality rules | ❌ not the goal | ✅ | ✅ |
| Zero config | ✅ | ❌ | — |

mcp-diff-guard complements your linter rather than replacing it — run both.

## ⚙️ Configuration

Optional `diff-guard.config.json` in the project root:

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

| Field | Type | Meaning |
|---|---|---|
| `rules` | `{ [ruleId]: boolean \| "error" \| "warning" \| "info" }` | Disable a rule (`false`) or override its severity |
| `ignorePaths` | `string[]` | Path prefixes/substrings to skip (e.g. `scripts/`) |
| `allowedPackages` | `string[]` | Packages `broken-imports` and `unused-deps` should accept |
| `allowedDebugMethods` | `string[]` | `console` methods `debug-logs` should allow |

### Inline suppressions

```ts
console.log("banner"); // diff-guard-ignore debug-logs

// diff-guard-ignore-next-line empty-catch
try { JSON.parse(raw); } catch {}

// diff-guard-ignore            ← no rule list (or "all") suppresses every rule
```

Comments may use `//`, `/*`, or `#`; list multiple rules comma-separated. For `empty-catch`, a comment such as `// intentional: file may already be gone` inside the block also counts as handled.

## 📦 Programmatic API

```ts
import {
  analyzeStagedDiff,
  analyzePrDiff,
  analyzeFile,
  suggestFixes,
  applySafeFixes,
} from "mcp-diff-guard";

const report = await analyzeStagedDiff({ cwd: process.cwd(), minSeverity: "warning" });
console.log(report.summary); // { total, errors, warnings, info, filesChecked, byRule }

const pr = await analyzePrDiff("main", "HEAD", { rules: ["broken-imports"] });
const file = analyzeFile("src/api.ts");

const suggestions = suggestFixes(report);                 // FixSuggestion[]
const { applied, modifiedFiles } = applySafeFixes(report); // writes safe patches to disk
```

`GuardOptions`: `cwd`, `rules`, `minSeverity`, `config` (a `DiffGuardConfig` merged over the file), `onlyChangedLines`. Also exported: `analyzeDiff`, `parseUnifiedDiff`, `loadConfig`, `createMcpServer`, `startStdioServer`, `ALL_RULES`, `listRuleMetadata`, and all types.

## 🤝 Contributing

PRs welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) — setup is `npm install && npm test && npm run typecheck`. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## 🔒 Security

Found a vulnerability? Please report it privately via [GitHub Security Advisories](https://github.com/TikTokGrok/mcp-diff-guard/security/advisories/new) — see [SECURITY.md](SECURITY.md).

## 📄 License

[MIT](LICENSE) © 2026 [TikTokGrok](https://github.com/TikTokGrok)
