import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/diff/parser.js";
import { createMcpServer } from "../src/mcp/server.js";

const CLI = path.resolve(__dirname, "../dist/cli.js");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "diff-guard-edge-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function writeDiff(name: string, body: string): string {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, body);
  return p;
}

function cli(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", input: "" });
}

describe("parseUnifiedDiff edge cases", () => {
  it("returns no files for empty / whitespace / non-diff input", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    expect(parseUnifiedDiff("\n\n  \n")).toEqual([]);
    expect(parseUnifiedDiff("garbage that is not a diff")).toEqual([]);
  });

  it("does not throw on binary diffs and records no added lines", () => {
    const files = parseUnifiedDiff(
      "diff --git a/x.png b/x.png\nindex 1..2 100644\nBinary files a/x.png and b/x.png differ\n",
    );
    for (const f of files) {
      const added = f.hunks.flatMap((h) => h.lines).filter((l) => l.type === "add");
      expect(added).toHaveLength(0);
    }
  });

  it("handles CRLF line endings", () => {
    const files = parseUnifiedDiff(
      "diff --git a/a.ts b/a.ts\r\n--- a/a.ts\r\n+++ b/a.ts\r\n@@ -0,0 +1,1 @@\r\n+const x = 1;\r\n",
    );
    expect(files).toHaveLength(1);
  });
});

describe("CLI edge cases (requires npm run build)", { timeout: 30_000 }, () => {
  it("--version and --help exit 0", () => {
    expect(cli(["--version"]).status).toBe(0);
    const h = cli(["--help"]);
    expect(h.status).toBe(0);
    expect(h.stdout).toContain("USAGE");
  });

  it("empty, malformed, and binary diff files pass with exit 0", () => {
    for (const [name, body] of [
      ["empty.diff", ""],
      ["garbage.diff", "not a diff\n"],
      ["bin.diff", "diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n"],
    ] as const) {
      expect(cli(["check", "--diff-file", writeDiff(name, body)]).status).toBe(0);
    }
  });

  it("flags a debug log in a diff file and exits 1", () => {
    const p = writeDiff(
      "dbg.diff",
      "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -0,0 +1,1 @@\n+console.log('debug');\n",
    );
    const r = cli(["check", "--diff-file", p, "--cwd", tmp]);
    expect(r.status).toBe(1);
  });

  it("rejects bad input with non-zero exit and a clear message", () => {
    const empty = writeDiff("e2.diff", "");
    const cases: Array<[string[], RegExp]> = [
      [["check", "--diff-file", path.join(tmp, "missing.diff")], /ENOENT/],
      [["check", "--bogus"], /Unknown option/],
      [["check", "--base"], /requires/],
      [["check", "--diff-file", empty, "--fail-on", "nope"], /Invalid severity/],
      [["check", "--diff-file", empty, "--rules", "nope"], /Unknown rule/],
      [["frobnicate"], /Unknown command/],
    ];
    for (const [args, msg] of cases) {
      const r = cli(args);
      expect(r.status, args.join(" ")).not.toBe(0);
      expect(r.stderr + r.stdout).toMatch(msg);
    }
  });
});

describe("MCP invalid tool inputs", () => {
  it("returns errors instead of crashing", async () => {
    const server = createMcpServer();
    const client = new Client({ name: "edge", version: "1.0.0" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      const isErr = async (name: string, args: Record<string, unknown>) => {
        try {
          const r = await client.callTool({ name, arguments: args });
          return Boolean(r.isError);
        } catch {
          return true;
        }
      };
      expect(await isErr("guard_file", {})).toBe(true);
      expect(await isErr("guard_file", { code: "x", filename: "a.ts", rules: ["nope"] })).toBe(true);
      expect(await isErr("guard_file", { code: "x", filename: "a.ts", minSeverity: "fatal" })).toBe(true);
      expect(await isErr("no_such_tool", {})).toBe(true);
      expect(await isErr("suggest_fixes", { diff: "" })).toBe(false);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
