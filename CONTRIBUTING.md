# Contributing to mcp-diff-guard

Thanks for helping make **mcp-diff-guard** better! Bug reports, docs fixes, and features are all welcome.

## Quick setup

```bash
git clone https://github.com/<your-username>/mcp-diff-guard.git
cd mcp-diff-guard
npm install
npm test
npm run typecheck
```

Requirements: Node.js >= 18 and git

## Workflow

1. **Fork** [TikTokGrok/mcp-diff-guard](https://github.com/TikTokGrok/mcp-diff-guard) and clone your fork.
2. **Branch** from `main`: `git checkout -b feat/short-description` (or `fix/…`, `docs/…`).
3. **Change** code + tests together. Keep PRs focused — one concern per PR.
4. **Verify** locally: `npm test` and `npm run typecheck` must pass.
5. **Open a PR** against `main` and fill in the template. Link the issue (`Closes #123`).

For larger changes, open an issue first so we can agree on the approach before you invest time.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<optional scope>): <short imperative summary>
```

| Type | Use for |
|------|---------|
| `feat` | New user-facing feature |
| `fix` | Bug fix |
| `docs` | Documentation only |
| `refactor` | Code change with no behavior change |
| `perf` | Performance improvement |
| `test` | Adding or fixing tests |
| `chore` / `ci` / `build` | Tooling, CI, dependencies |

Breaking changes: add `!` after the type (`feat!: …`) and a `BREAKING CHANGE:` footer.

## Issues

- **Search first** — your issue may already exist.
- **Bugs:** use the bug report form; include version, OS, minimal repro, and logs.
- **Features:** describe the problem/use case before the solution.
- Questions and ideas go to [Discussions](https://github.com/TikTokGrok/mcp-diff-guard/discussions).

## Security

**Do not open public issues for vulnerabilities.** Report privately via [GitHub Security Advisories](https://github.com/TikTokGrok/mcp-diff-guard/security/advisories/new) or by messaging the maintainer @TikTokGrok on GitHub.

## Code of Conduct

By participating you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Contributions are licensed under the project's [MIT](LICENSE) license.
