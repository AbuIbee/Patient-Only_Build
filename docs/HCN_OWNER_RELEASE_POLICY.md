# HCN owner-controlled production release policy

Approved by the Platform Owner on 2026-12-09. GitHub account AbuIbee is repository administrator; Vercel account msolodeen is team OWNER. Owner approval is not a test result.

## Release classification

Classify the complete diff from the exact currently deployed production commit to the exact candidate SHA, not merely the most recent push. Unknown changes, truncated diffs, renames and changes to release controls default to Critical. Mixed releases take the highest risk. No client-side role, licensing or patient data rule may be bypassed.

- Standard: strictly non-executable public marketing assets and isolated presentation changes whose lack of runtime impact is established in review. Required: build, targeted desktop/mobile browser smoke, unaffected navigation and a documented reviewed diff. No blanket path-based exemption for TSX.
- Controlled: executable UI, authenticated onboarding, scheduling, dashboards, reporting and dependencies not proven presentation-only. Required: typecheck, lint, units, integration and all mandatory browser acceptance, zero failures/skips/flakes.
- Critical: authentication, RLS, tenant isolation, PHI, patient permissions, billing, migrations, Edge Functions, dependency lockfiles and release infrastructure. Required: Controlled evidence plus applicable security and migration/rollback readiness. Unknown files fail closed.

## Owner exception

Only a specifically identified noncritical cosmetic or optional visual check may be waived, after an owner records candidate SHA, production baseline, exact failed check, impact, mitigation, expiry and rollback deployment. Never waive a failed build, access control, clinical or patient workflow, data integrity, billing, missing evidence or a mandatory safety test. Exceptions do not convert a failed test to a passing result; retain the original result and the exception record. No exception is presently granted for the guided-launch test.

## Promotion and rollback

1. Verify repository, owner, project, exact candidate and baseline. Capture the previous live production deployment ID.
2. Verify actual successful acceptance from the exact commit; never substitute a different commit or PR merge SHA. Check all required jobs, not only aggregate status.
3. Recheck live baseline immediately before deployment. If it changed unexpectedly, stop and reclassify. Preserve newer unrelated work; do not merge or run migrations merely to ship an isolated frontend candidate.
4. Build with production configuration. Use a staged production deployment without assigning domains when available, then smoke-test and promote. Do not alias a preview build to production. If staging is unavailable, owner-authorized direct production build may be used only after complete exact-SHA gates and documented rollback readiness.
5. Verify both public domains map to the expected production commit and are READY; check public routes and runtime errors. Never create real patient records for smoke tests. Report authenticated verification separately if unavailable.
6. If the new deployment fails verification, restore the captured known-good production deployment in Vercel and verify the domains. Never automatically roll back a database schema or destructively change data.
7. Record exact SHA, run IDs, deployment ID, decision, exception (if any), previous deployment and verification. An authorized automated release is idempotent; if the candidate is already live, verify rather than deploy again.

## Activation boundaries

CI remains fail-closed until the risk-specific check implementation is independently verified. The policy does not weaken the existing mandatory acceptance gate. Production credentials and environment protections must be configured and verified before enabling a repository-native automatic deployment workflow. Never store deployment credentials in source. The current approved guided-launch release is Controlled, and the release-engineering workflow change is Critical. Separate the two.
