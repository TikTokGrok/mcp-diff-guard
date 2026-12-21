import type { DiffFile, DiffHunk, DiffLine } from "../types.js";

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function stripDiffPrefix(rawPath: string): string {
  let cleaned = rawPath.trim();
  // Handle git quoted paths like "a/path with spaces.ts"
  if (cleaned.startsWith('"') && cleaned.endsWith('"')) {
    cleaned = cleaned.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (cleaned === "/dev/null") {
    return "/dev/null";
  }
  if (cleaned.startsWith("a/") || cleaned.startsWith("b/")) {
    return cleaned.slice(2);
  }
  return cleaned;
}

function parseDiffGitHeader(line: string): { oldPath: string; newPath: string } | null {
  // Format: diff --git a/foo b/bar  OR  diff --git "a/foo bar" "b/foo bar"
  const rest = line.slice("diff --git ".length).trim();
  if (!rest) return null;

  if (rest.startsWith('"')) {
    const match = rest.match(/^"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"$/);
    if (match && match[1] && match[2]) {
      return {
        oldPath: stripDiffPrefix(`"${match[1]}"`),
        newPath: stripDiffPrefix(`"${match[2]}"`),
      };
    }
  }

  // Common unquoted case: split on " b/"
  const splitIdx = rest.indexOf(" b/");
  if (splitIdx !== -1) {
    const left = rest.slice(0, splitIdx);
    const right = rest.slice(splitIdx + 1);
    return {
      oldPath: stripDiffPrefix(left),
      newPath: stripDiffPrefix(right),
    };
  }

  const parts = rest.split(/\s+/);
  if (parts.length >= 2 && parts[0] && parts[1]) {
    return {
      oldPath: stripDiffPrefix(parts[0]),
      newPath: stripDiffPrefix(parts[1]),
    };
  }
  return null;
}

function createEmptyFile(oldPath: string, newPath: string): DiffFile {
  return {
    oldPath,
    newPath,
    status: "modified",
    isBinary: false,
    hunks: [],
    addedLines: new Map<number, string>(),
    deletedLines: new Map<number, string>(),
  };
}

/**
 * Parse a unified git diff (or standard unified diff) into structured DiffFile entries
 * with exact 1-based new-file line numbers for all added lines.
 */
export function parseUnifiedDiff(rawDiff: string): DiffFile[] {
  if (!rawDiff || !rawDiff.trim()) {
    return [];
  }

  const normalized = rawDiff.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const files: DiffFile[] = [];

  let currentFile: DiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let seenDiffGitHeader = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    if (line.startsWith("diff --git ")) {
      seenDiffGitHeader = true;
      const parsed = parseDiffGitHeader(line);
      currentFile = createEmptyFile(parsed?.oldPath ?? "", parsed?.newPath ?? "");
      files.push(currentFile);
      currentHunk = null;
      continue;
    }

    // Handle raw unified diffs without a "diff --git" header
    if (!seenDiffGitHeader && line.startsWith("--- ")) {
      const oldPath = stripDiffPrefix(line.slice(4).split("\t")[0] ?? "");
      currentFile = createEmptyFile(oldPath, oldPath);
      if (oldPath === "/dev/null") {
        currentFile.status = "added";
      }
      files.push(currentFile);
      currentHunk = null;
      continue;
    }

    if (!currentFile) {
      continue;
    }

    if (!currentHunk) {
      if (line.startsWith("new file mode ")) {
        currentFile.status = "added";
        continue;
      }
      if (line.startsWith("deleted file mode ")) {
        currentFile.status = "deleted";
        continue;
      }
      if (line.startsWith("rename from ")) {
        currentFile.status = "renamed";
        currentFile.oldPath = line.slice("rename from ".length).trim();
        continue;
      }
      if (line.startsWith("rename to ")) {
        currentFile.status = "renamed";
        currentFile.newPath = line.slice("rename to ".length).trim();
        continue;
      }
      if (line.startsWith("Binary files ") || line === "GIT binary patch") {
        currentFile.isBinary = true;
        continue;
      }
      if (line.startsWith("--- ")) {
        const oldPath = stripDiffPrefix(line.slice(4).split("\t")[0] ?? "");
        if (oldPath === "/dev/null") {
          currentFile.status = "added";
          currentFile.oldPath = "/dev/null";
        } else {
          currentFile.oldPath = oldPath;
        }
        continue;
      }
      if (line.startsWith("+++ ")) {
        const newPath = stripDiffPrefix(line.slice(4).split("\t")[0] ?? "");
        if (newPath === "/dev/null") {
          currentFile.status = "deleted";
          currentFile.newPath = "/dev/null";
        } else {
          currentFile.newPath = newPath;
        }
        continue;
      }
    }

    const hunkMatch = line.match(HUNK_HEADER_RE);
    if (hunkMatch) {
      const oldStart = Number.parseInt(hunkMatch[1] ?? "0", 10);
      const oldLinesCount = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      const newStart = Number.parseInt(hunkMatch[3] ?? "0", 10);
      const newLinesCount = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;

      currentHunk = {
        oldStart,
        oldLines: oldLinesCount,
        newStart,
        newLines: newLinesCount,
        header: line,
        lines: [],
      };
      currentFile.hunks.push(currentHunk);
      oldLine = oldStart;
      newLine = newStart;
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith("\\ No newline at end of file")) {
      continue;
    }

    // If a new non-git unified diff file starts directly after a hunk
    if (!seenDiffGitHeader && line.startsWith("--- ")) {
      const oldPath = stripDiffPrefix(line.slice(4).split("\t")[0] ?? "");
      currentFile = createEmptyFile(oldPath, oldPath);
      if (oldPath === "/dev/null") {
        currentFile.status = "added";
      }
      files.push(currentFile);
      currentHunk = null;
      continue;
    }

    const prefix = line[0];
    if (prefix === "+") {
      const content = line.slice(1);
      const diffLine: DiffLine = {
        type: "add",
        content,
        oldLineNumber: null,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      currentFile.addedLines.set(newLine, content);
      newLine += 1;
    } else if (prefix === "-") {
      const content = line.slice(1);
      const diffLine: DiffLine = {
        type: "delete",
        content,
        oldLineNumber: oldLine,
        newLineNumber: null,
      };
      currentHunk.lines.push(diffLine);
      currentFile.deletedLines.set(oldLine, content);
      oldLine += 1;
    } else if (prefix === " ") {
      const content = line.slice(1);
      const diffLine: DiffLine = {
        type: "context",
        content,
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      oldLine += 1;
      newLine += 1;
    } else if (line === "" && i === lines.length - 1) {
      // Trailing newline at end of diff output
      continue;
    }
  }

  return files;
}
