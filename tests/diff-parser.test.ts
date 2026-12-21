import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/diff/parser.js";

describe("parseUnifiedDiff", () => {
  it("returns empty array for empty diff", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    expect(parseUnifiedDiff("   \n  ")).toEqual([]);
  });

  it("parses modified file with multiple hunks and accurate line numbers", () => {
    const diff = [
      "diff --git a/src/index.ts b/src/index.ts",
      "index 1111111..2222222 100644",
      "--- a/src/index.ts",
      "+++ b/src/index.ts",
      "@@ -1,3 +1,4 @@",
      " import fs from 'node:fs';",
      "+import { ghost } from 'hallucinated-lib';",
      " ",
      " export function run() {",
      "@@ -20,2 +21,3 @@ export function run() {",
      "   const x = 1;",
      "+  console.log(x);",
      "   return x;",
      "\\ No newline at end of file",
    ].join("\n");

    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(1);
    const f = files[0]!;
    expect(f.status).toBe("modified");
    expect(f.oldPath).toBe("src/index.ts");
    expect(f.newPath).toBe("src/index.ts");
    expect(f.hunks).toHaveLength(2);
    expect(f.addedLines.get(2)).toBe("import { ghost } from 'hallucinated-lib';");
    expect(f.addedLines.get(22)).toBe("  console.log(x);");
    expect(f.addedLines.size).toBe(2);
  });

  it("handles added, deleted, renamed, binary, and quoted paths", () => {
    const diff = [
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,2 @@",
      "+export const a = 1;",
      "+export const b = 2;",
      "diff --git a/src/old.ts b/src/old.ts",
      "deleted file mode 100644",
      "--- a/src/old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-export const old = true;",
      "diff --git a/src/a.ts b/src/b.ts",
      "similarity index 95%",
      "rename from src/a.ts",
      "rename to src/b.ts",
      "diff --git a/assets/logo.png b/assets/logo.png",
      "Binary files a/assets/logo.png and b/assets/logo.png differ",
      'diff --git "a/src/my file.ts" "b/src/my file.ts"',
      '--- "a/src/my file.ts"',
      '+++ "b/src/my file.ts"',
      "@@ -1 +1,2 @@",
      " const x = 1;",
      "+const y = 2;",
    ].join("\n");

    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(5);
    expect(files[0]!.status).toBe("added");
    expect(files[0]!.addedLines.size).toBe(2);
    expect(files[1]!.status).toBe("deleted");
    expect(files[1]!.deletedLines.get(1)).toBe("export const old = true;");
    expect(files[2]!.status).toBe("renamed");
    expect(files[2]!.oldPath).toBe("src/a.ts");
    expect(files[2]!.newPath).toBe("src/b.ts");
    expect(files[3]!.isBinary).toBe(true);
    expect(files[4]!.newPath).toBe("src/my file.ts");
    expect(files[4]!.addedLines.get(2)).toBe("const y = 2;");
  });

  it("parses raw unified diff without diff --git header", () => {
    const diff = [
      "--- a/app.ts",
      "+++ b/app.ts",
      "@@ -1,1 +1,2 @@",
      " const a = 1;",
      "+console.log(a);",
    ].join("\n");

    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(1);
    expect(files[0]!.newPath).toBe("app.ts");
    expect(files[0]!.addedLines.get(2)).toBe("console.log(a);");
  });
});
