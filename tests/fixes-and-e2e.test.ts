import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyzeFile,
  analyzePrDiff,
  analyzeStagedDiff,
  applySafeFixes,
  suggestFixes,
} from "../src/analyzer.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diff-guard-e2e-"));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("suggestFixes & applySafeFixes", () => {
  it("generates suggestions and safely removes leftover debug logs", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "sample.ts");
    fs.writeFileSync(
      filePath,
      [
        "export function greet(name: string) {",
        "  console.log('temp debug', name);",
        "  debugger;",
        "  return `Hello, ${name}`;",
        "}",
      ].join("\n"),
      "utf8",
    );

    const report = analyzeFile("sample.ts", undefined, { cwd: dir, rules: ["debug-logs"] });
    const suggestions = suggestFixes(report);
    expect(suggestions).toHaveLength(2);
    expect(suggestions.every((s) => s.safe && s.patch?.type === "delete-line")).toBe(true);

    const result = applySafeFixes(report, dir);
    expect(result.applied).toHaveLength(2);
    expect(result.modifiedFiles).toEqual(["sample.ts"]);

    const updated = fs.readFileSync(filePath, "utf8");
    expect(updated).not.toContain("console.log");
    expect(updated).not.toContain("debugger");
    expect(updated).toContain("return `Hello, ${name}`;");
  });
});

describe("end-to-end git repo & CLI tests", () => {
  it("inspects staged diff, PR diff, and runs CLI check/rules", async () => {
    const dir = makeTempDir();
    git(dir, ["init", "-b", "main"]);
    git(dir, ["config", "user.name", "Test Bot"]);
    git(dir, ["config", "user.email", "test@example.com"]);

    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "e2e-repo", dependencies: { zod: "^3.24.0" } }, null, 2) + "\n",
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/index.ts"), "export const ok = true;\n");

    git(dir, ["add", "."]);
    git(dir, ["commit", "-m", "initial"]);

    // Stage changes containing multiple AI-coding pitfalls
    fs.writeFileSync(
      path.join(dir, "src/feature.ts"),
      [
        'import { nonexistent } from "ai-hallucinated-pkg";',
        "export function run() {",
        "  console.log('leftover');",
        "  try {",
        "    return nonexistent();",
        "  } catch {}",
        "}",
      ].join("\n") + "\n",
    );
    git(dir, ["add", "src/feature.ts"]);

    const stagedReport = await analyzeStagedDiff({ cwd: dir });
    expect(stagedReport.summary.filesChecked).toBe(1);
    const ruleIds = stagedReport.findings.map((f) => f.ruleId);
    expect(ruleIds).toContain("broken-imports");
    expect(ruleIds).toContain("debug-logs");
    expect(ruleIds).toContain("empty-catch");

    // CLI check against staged diff (should exit with code 1 and output JSON)
    const cliPath = path.resolve(process.cwd(), "dist/cli.js");
    let cliExit = 0;
    let cliStdout = "";
    try {
      cliStdout = execFileSync(
        process.execPath,
        [cliPath, "check", "--staged", "--cwd", dir, "--json"],
        { encoding: "utf8" },
      );
    } catch (err: unknown) {
      const e = err as { status?: number; stdout?: string };
      cliExit = e.status ?? 1;
      cliStdout = e.stdout ?? "";
    }
    expect(cliExit).toBe(1);
    const cliReport = JSON.parse(cliStdout) as { summary: { total: number } };
    expect(cliReport.summary.total).toBe(3);

    // CLI rules command
    const rulesOut = execFileSync(process.execPath, [cliPath, "rules", "--json"], {
      encoding: "utf8",
    });
    const rulesList = JSON.parse(rulesOut) as Array<{ id: string }>;
    expect(rulesList).toHaveLength(5);

    // Commit on a feature branch and test analyzePrDiff
    git(dir, ["checkout", "-b", "feat/test"]);
    git(dir, ["commit", "-m", "add feature with pitfalls"]);
    const prReport = await analyzePrDiff("main", "HEAD", { cwd: dir });
    expect(prReport.summary.total).toBe(3);
  });
});
