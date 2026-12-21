import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeFile } from "../src/analyzer.js";

const tempDirs: string[] = [];

function makeTempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diff-guard-test-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("broken-imports rule", () => {
  it("flags missing relative imports and hallucinated packages, allows valid ones", () => {
    const dir = makeTempProject({
      "package.json": JSON.stringify({
        name: "demo-app",
        dependencies: {
          zod: "^3.24.0",
          "@acme/sdk": "^1.0.0",
        },
      }),
      "src/utils.ts": "export const helper = () => 42;\n",
      "src/nested/index.ts": "export const ok = true;\n",
      "src/app.ts": [
        'import fs from "node:fs";',
        'import path from "path";',
        'import { z } from "zod";',
        'import { client } from "@acme/sdk/subpath";',
        'import { helper } from "./utils.js";',
        'import { ok } from "./nested";',
        'import { missing } from "./nope.js";',
        'import { ghost } from "totally-hallucinated-ai-pkg";',
        'const ignored = require("ignored-pkg"); // diff-guard-ignore broken-imports',
        'export { a } from "./also-missing";',
      ].join("\n"),
    });

    const report = analyzeFile("src/app.ts", undefined, {
      cwd: dir,
      rules: ["broken-imports"],
    });

    expect(report.findings).toHaveLength(3);
    expect(report.findings.map((f) => f.line)).toEqual([7, 8, 10]);
    expect(report.findings[0]!.message).toContain("./nope.js");
    expect(report.findings[1]!.message).toContain("totally-hallucinated-ai-pkg");
    expect(report.findings[2]!.message).toContain("./also-missing");
  });
});

describe("empty-catch rule", () => {
  it("flags silent empty catch blocks and respects intentional comments", () => {
    const code = [
      "export function demo(fn: () => void) {",
      "  try { fn(); } catch {}",
      "  try { fn(); } catch (err) {",
      "    // TODO: handle error later",
      "  }",
      "  try { fn(); } catch {",
      "    // intentional: fallback to default value",
      "  }",
      "  try { fn(); } catch (e) {",
      "    console.error(e);",
      "  }",
      "  try { fn(); } catch {} // diff-guard-ignore",
      "}",
    ].join("\n");

    const report = analyzeFile("src/demo.ts", code, { rules: ["empty-catch"] });
    expect(report.findings).toHaveLength(2);
    expect(report.findings.map((f) => f.line)).toEqual([2, 3]);
  });
});

describe("hardcoded-secrets rule", () => {
  it("detects known secret formats and high-entropy assignments while ignoring placeholders and env vars", () => {
    // Construct synthetic test tokens via concatenation to avoid tripping external scanners
    const awsKey = "AKIA" + "IOSFODNN7EXAMPLE";
    const ghToken = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const anthropicKey = "sk-ant-" + "api03-Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0";
    const dbUri = "postgres://admin:S3cr3tP4ssW0rd!@db.internal:5432/prod";
    const highEntropy = "9fK2mP7xQ4vR8wL1nB6tY3cH5jD0sZ";

    const code = [
      `const aws = "${awsKey}";`,
      `const gh = "${ghToken}";`,
      `const claude = "${anthropicKey}";`,
      `const db = "${dbUri}";`,
      `const apiKey = "${highEntropy}";`,
      'const safeEnv = process.env.OPENAI_API_KEY;',
      'const placeholder = "your-api-key-here";',
      'const placeholder2 = "changeme";',
      `const suppressed = "${awsKey}"; // diff-guard-ignore hardcoded-secrets`,
    ].join("\n");

    const report = analyzeFile("src/config.ts", code, { rules: ["hardcoded-secrets"] });
    expect(report.findings).toHaveLength(5);
    expect(report.findings.map((f) => f.line)).toEqual([1, 2, 3, 4, 5]);
    // Verify secrets are redacted in message and snippet
    for (const f of report.findings) {
      expect(f.message).not.toContain(awsKey);
      expect(f.message).not.toContain(ghToken);
      expect(f.snippet).not.toContain(highEntropy);
    }
  });
});

describe("debug-logs rule", () => {
  it("flags console.log/debug/dir/trace and debugger while allowing console.error/warn", () => {
    const code = [
      "export function calc(n: number) {",
      "  console.log('debug', n);",
      "  console.debug(n);",
      "  console.warn('keep me');",
      "  console.error('keep me too');",
      "  debugger;",
      "  if (n > 0) console.log('inline');",
      "  console.trace('suppressed'); // diff-guard-ignore debug-logs",
      "  return n * 2;",
      "}",
    ].join("\n");

    const report = analyzeFile("src/calc.ts", code, { rules: ["debug-logs"] });
    expect(report.findings).toHaveLength(4);
    expect(report.findings.map((f) => f.line)).toEqual([2, 3, 6, 7]);
    // Standalone lines get safe auto-fix patches; inline if-statement does not
    expect(report.findings[0]!.fix?.safe).toBe(true);
    expect(report.findings[1]!.fix?.safe).toBe(true);
    expect(report.findings[2]!.fix?.safe).toBe(true);
    expect(report.findings[3]!.fix).toBeUndefined();
  });

  it("supports Python and Go debug statement fallbacks", () => {
    const pyCode = [
      "def run():",
      "    print('debug')",
      "    breakpoint()",
      "    return 1",
    ].join("\n");
    const pyReport = analyzeFile("script.py", pyCode, { rules: ["debug-logs"] });
    expect(pyReport.findings).toHaveLength(2);

    const goCode = [
      "package main",
      'import "fmt"',
      "func main() {",
      '    fmt.Println("debug")',
      "}",
    ].join("\n");
    const goReport = analyzeFile("main.go", goCode, { rules: ["debug-logs"] });
    expect(goReport.findings).toHaveLength(1);
  });
});

describe("unused-deps rule", () => {
  it("flags unused runtime dependencies while ignoring used deps, @types, and CLI tools", () => {
    const dir = makeTempProject({
      "package.json": JSON.stringify(
        {
          name: "dep-check",
          dependencies: {
            zod: "^3.24.0",
            "unused-phantom-lib": "^1.0.0",
            "@types/node": "^22.0.0",
            typescript: "^5.8.0",
          },
        },
        null,
        2,
      ),
      "src/index.ts": 'import { z } from "zod";\nexport const schema = z.string();\n',
    });

    const report = analyzeFile("package.json", undefined, {
      cwd: dir,
      rules: ["unused-deps"],
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]!.message).toContain("unused-phantom-lib");
  });
});
