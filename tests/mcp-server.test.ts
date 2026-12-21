import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createMcpServer } from "../src/mcp/server.js";

describe("MCP server tools", () => {
  it("exposes all 5 tools and returns valid structured responses", async () => {
    const server = createMcpServer();
    const client = new Client({ name: "test-client", version: "1.0.0" });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "guard_file",
        "guard_pr_diff",
        "guard_staged_diff",
        "list_rules",
        "suggest_fixes",
      ]);

      // 1. list_rules
      const listRes = await client.callTool({ name: "list_rules", arguments: {} });
      const listText = (listRes.content as Array<{ type: string; text: string }>)[0]!.text;
      const listJson = JSON.parse(listText) as { rules: Array<{ id: string }> };
      expect(listJson.rules).toHaveLength(5);

      // 2. guard_file with raw code snippet
      const fileRes = await client.callTool({
        name: "guard_file",
        arguments: {
          filename: "src/snippet.ts",
          code: "export function x() { console.log('hi'); try {} catch {} }",
        },
      });
      const fileText = (fileRes.content as Array<{ type: string; text: string }>)[0]!.text;
      const fileJson = JSON.parse(fileText) as { findings: Array<{ ruleId: string }> };
      expect(fileJson.findings.map((f) => f.ruleId)).toEqual(["debug-logs", "empty-catch"]);

      // 3. guard_pr_diff with raw diff string
      const sampleDiff = [
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1,1 +1,2 @@",
        " export const x = 1;",
        "+console.log(x);",
      ].join("\n");
      const prRes = await client.callTool({
        name: "guard_pr_diff",
        arguments: { diff: sampleDiff },
      });
      const prText = (prRes.content as Array<{ type: string; text: string }>)[0]!.text;
      const prJson = JSON.parse(prText) as { findings: Array<{ ruleId: string }> };
      expect(prJson.findings).toHaveLength(1);
      expect(prJson.findings[0]!.ruleId).toBe("debug-logs");

      // 4. suggest_fixes with raw diff string
      const fixRes = await client.callTool({
        name: "suggest_fixes",
        arguments: { diff: sampleDiff },
      });
      const fixText = (fixRes.content as Array<{ type: string; text: string }>)[0]!.text;
      const fixJson = JSON.parse(fixText) as { suggestions: Array<{ safe: boolean }> };
      expect(fixJson.suggestions).toHaveLength(1);
      expect(fixJson.suggestions[0]!.safe).toBe(true);

      // 5. guard_staged_diff (returns valid JSON report or error if not a git repo)
      const stagedRes = await client.callTool({
        name: "guard_staged_diff",
        arguments: { cwd: process.cwd() },
      });
      const stagedText = (stagedRes.content as Array<{ type: string; text: string }>)[0]!.text;
      expect(() => JSON.parse(stagedText)).not.toThrow();
    } finally {
      await client.close();
      await server.close();
    }
  });
});
