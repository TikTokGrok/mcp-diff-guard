import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_MAX_BUFFER = 20 * 1024 * 1024; // 20 MB

export class GitError extends Error {
  readonly exitCode?: number;
  readonly stderr: string;

  constructor(message: string, stderr: string, exitCode?: number) {
    super(message);
    this.name = "GitError";
    this.stderr = stderr;
    this.exitCode = exitCode;
  }
}

async function runGit(args: string[], cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      maxBuffer: GIT_MAX_BUFFER,
      encoding: "utf8",
    });
    return stdout;
  } catch (err: unknown) {
    const e = err as { code?: number | string; stderr?: string; message?: string };
    const stderr = typeof e.stderr === "string" ? e.stderr.trim() : "";
    const exitCode = typeof e.code === "number" ? e.code : undefined;
    throw new GitError(
      stderr || e.message || `git ${args.join(" ")} failed`,
      stderr,
      exitCode,
    );
  }
}

export async function getGitRoot(cwd: string): Promise<string | null> {
  try {
    const out = await runGit(["rev-parse", "--show-toplevel"], cwd);
    return out.trim() || null;
  } catch {
    return null;
  }
}

export async function getStagedDiff(cwd: string): Promise<string> {
  return runGit(["diff", "--cached", "--unified=3", "--no-color", "--no-ext-diff"], cwd);
}

export async function getUnstagedDiff(cwd: string): Promise<string> {
  return runGit(["diff", "--unified=3", "--no-color", "--no-ext-diff"], cwd);
}

export async function getPrDiff(
  cwd: string,
  base: string,
  head = "HEAD",
): Promise<string> {
  // Validate refs do not start with "-" to prevent flag injection
  if (base.startsWith("-") || head.startsWith("-")) {
    throw new GitError("Invalid git ref: refs must not start with '-'", "");
  }

  try {
    return await runGit(
      ["diff", "--unified=3", "--no-color", "--no-ext-diff", `${base}...${head}`],
      cwd,
    );
  } catch {
    // Fallback to two-dot range if merge-base is unavailable (e.g., shallow clone or orphan commit)
    return runGit(
      ["diff", "--unified=3", "--no-color", "--no-ext-diff", `${base}..${head}`],
      cwd,
    );
  }
}

export async function getStagedFileContent(
  cwd: string,
  filePath: string,
): Promise<string | null> {
  try {
    return await runGit(["show", `:${filePath}`], cwd);
  } catch {
    return null;
  }
}

export async function getRefFileContent(
  cwd: string,
  ref: string,
  filePath: string,
): Promise<string | null> {
  if (ref.startsWith("-")) {
    return null;
  }
  try {
    return await runGit(["show", `${ref}:${filePath}`], cwd);
  } catch {
    return null;
  }
}
