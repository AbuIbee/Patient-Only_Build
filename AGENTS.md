# Haneen Care Network — shared engineering instructions

## Authority and scope
The Platform Owner sets product requirements and authorizes production releases. Haneen is an enterprise care-coordination platform alongside a retained patient-facing application. Do not conflate legacy patient subscription roles with enterprise organization roles. Verify the actual production deployment SHA, target branch, package scripts and relevant current source before any work. Preserve unrelated branches and existing customer data. No hardcoded Platform Owner credentials, no patient-facing elevation to global admin, no permission bypasses.

## Collaboration protocol
- ChatGPT: product specification, prioritization, task decomposition, evidence review and owner-facing release decision.
- Claude Code: implementation for assigned issue and branch; document exact changed files, tests and known limitations.
- Codex: independent verification of Claude's diff and regression/security evidence; may implement a different assigned issue or repair confirmed findings on its own branch. Reverse builder/reviewer roles when Codex implements.
- GitHub Agent HQ: issue assignment, agent session tracking and PR coordination when enabled. Do not assume credentials, subscription or agent availability.
- GitHub Actions: deterministic authority for test evidence. Use the existing CI workflow; agents cannot declare failing, skipped, missing or flaky mandatory evidence as passing.
One issue, one accountable implementation agent, one branch or worktree at a time. Independent reviewer must not silently change the implementation branch. Reconcile through pull requests and verified commit SHAs. Avoid duplicate agent sessions on the same task. Before changing code, inspect existing open work and record base SHA. Stop if the target or requested scope is ambiguous, conflicting changes appear, or required access is missing. Do not repeatedly ask for approval already granted.

## Form usability
Every applicable editable text input/textarea must have a permanent visible label, an accessible name, and concise role-specific placeholder where useful. Use muted, legible placeholder styling; keep input value font size unchanged. Do not substitute placeholder for a label, default value or validation. Required markers reflect actual validation. Selects use descriptive unselected prompts where appropriate; date/time and other native controls use visible format guidance when placeholders are unsupported. Use fictional examples only; never include real patient details in hints. Preserve existing validation, persistence, authorization and navigation. Test empty, typed, cleared, error and keyboard states at desktop and mobile widths. For broad form changes inventory field IDs/files and defer ambiguous clinical wording to the owner.

## Verification and security
Current project uses React, TypeScript, Vite, Supabase and GitHub Actions. Read package.json for exact commands. Current baseline includes npm run typecheck, npm run lint, npm run test:unit, npm run test:integration and mandatory Chromium acceptance in .github/workflows/ci.yml. Run integration/browser tests only against explicitly configured disposable synthetic-data environments. Never expose secrets, PHI, or real patient data to agents, logs, or test artifacts. No unapproved migrations, billing edits, access changes or new dependencies. Do not claim HIPAA compliance solely from technical controls.

## Handoff and release
Every PR records issue, owner-approved scope, base and head SHA, affected files/functions, exact tests and results, remaining failures, risk classification, and rollback path. Review independently before merging. Verify actual Vercel live commit and preserve rollback readiness. Production promotion requires authorized scope and passing applicable gates; never bypass critical safeguards. An owner exception for noncritical checks requires a validated, narrowly scoped, auditable policy; do not invent an exception or weaken CI. No automatic production changes from an agent's task alone.
