// MMA-PROF-ONBOARD-004 P0-2 Phase 6 (migration 164): the monthly
// active-patient billing component -- a second, distinct commercial
// obligation from the annual license, deferred to the first calendar
// day of the next month in a disclosed timezone, and activation's
// extended gate requiring a confirmed recurring-payment authorization
// for it (when one exists) before a license can go active. Requires
// the local Docker Supabase stack. Run with `npm run test:integration`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authDeleteUser, authSignUp, login, rpc, sql } from './_runtime';

const PW = 'MonthlyBill9!';
const stamp = Date.now();
const emails = { owner: `monthly-owner-${stamp}@local.test`, bilal: `monthly-bilal-${stamp}@local.test` };
const ids: Record<string, string> = {};
const tok: Record<string, string> = {};

beforeAll(async () => {
  for (const [name, email] of Object.entries(emails)) ids[name] = await authSignUp(email, PW);
  sql(`
    UPDATE profiles SET must_change_password=false, provisioning_status='complete' WHERE id IN ('${Object.values(ids).join("','")}');
    UPDATE profiles SET role='admin' WHERE id='${ids.owner}';
  `);
  for (const [name, email] of Object.entries(emails)) tok[name] = await login(email, PW);
}, 30000);

afterAll(async () => {
  sql(`
    DELETE FROM enterprise_billing_accounts WHERE created_by='${ids.bilal}';
    DELETE FROM enterprise_contracts WHERE quote_id IN (SELECT id FROM sales_quotes WHERE created_by IN ('${ids.owner}','${ids.bilal}'));
    DELETE FROM professional_applications WHERE applicant_user_id='${ids.bilal}';
    DELETE FROM sales_quotes WHERE created_by IN ('${ids.owner}','${ids.bilal}');
    DELETE FROM sales_prospects WHERE created_by IN ('${ids.owner}','${ids.bilal}');
  `);
  for (const id of Object.values(ids)) await authDeleteUser(id);
});


function seedExecutedAgreementFixtures(quoteId: string): void {
  // Isolate billing-component behavior after its prerequisite agreements.
  // No actual legal acceptance or payment-provider operation is performed.
  sql(`INSERT INTO enterprise_contracts(quote_id,contract_type,template_version,signatory_name,status,executed_by,executed_at,execution_method,execution_evidence_reference,created_by)
    SELECT '${quoteId}',kind,'fixture-v1','Fictional monthly signatory','executed','${ids.bilal}',now(),'test','disposable monthly fixture','${ids.bilal}'
    FROM unnest(ARRAY['saas_license','baa']) AS kind;`);
}

describe('MMA-PROF-ONBOARD-004 monthly billing component (migration 164)', () => {
  it('computes a safe live first-of-month anchor in the disclosed billing timezone', async () => {
    // Record time before calling the live-clock RPC. The returned anchor must
    // satisfy the Stripe lead-time floor independently of runner timezone.
    const before = Math.floor(Date.now() / 1000);
    const [status, rows] = (await rpc('compute_next_month_billing_anchor', {
      p_timezone: 'America/Chicago',
    }, tok.bilal)) as [number, { anchor_date: string; anchor_unix: number; rolled_over_to_month_after_next: boolean }[]];
    expect(status).toBe(200);
    expect(rows).toHaveLength(1);
    expect(rows[0].anchor_date).toMatch(/^[0-9]{4}-[0-9]{2}-01$/);
    expect(rows[0].anchor_unix).toBeGreaterThanOrEqual(before + 48 * 60 * 60 + 5 * 60);
  });

  it('computes next-month, rollover, and DST anchors using fixed instants, never the CI runner UTC month', async () => {
    // compute_next_month_billing_anchor explicitly supports a reference instant.
    // These scenarios catch the previous failure: after UTC midnight on Dec 1,
    // America/Chicago is still in November, so UTC-based month math is wrong.
    const cases = [
      {
        label: 'sufficient lead time in November',
        instant: '2026-11-20T12:00:00Z',
        date: '2026-12-01',
        utcAnchor: '2026-12-01T06:00:00Z',
        rolled: false,
      },
      {
        label: 'UTC crossed into December while Chicago remains in November',
        instant: '2026-12-01T02:59:00Z',
        date: '2027-01-01',
        utcAnchor: '2027-01-01T06:00:00Z',
        rolled: true,
      },
      {
        label: 'standard-time midnight before spring DST transition',
        instant: '2026-02-20T12:00:00Z',
        date: '2026-03-01',
        utcAnchor: '2026-03-01T06:00:00Z',
        rolled: false,
      },
      {
        label: 'daylight-time midnight after spring DST transition',
        instant: '2026-03-20T12:00:00Z',
        date: '2026-04-01',
        utcAnchor: '2026-04-01T05:00:00Z',
        rolled: false,
      },
    ] as const;
    for (const scenario of cases) {
      const [status, rows] = (await rpc('compute_next_month_billing_anchor', {
        p_timezone: 'America/Chicago',
        p_reference_instant: scenario.instant,
      }, tok.bilal)) as [number, { anchor_date: string; anchor_unix: number; rolled_over_to_month_after_next: boolean }[]];
      expect(status, scenario.label + ': ' + JSON.stringify(rows)).toBe(200);
      expect(rows).toHaveLength(1);
      const anchor = rows[0];
      expect(anchor.anchor_date, scenario.label).toBe(scenario.date);
      expect(anchor.rolled_over_to_month_after_next, scenario.label).toBe(scenario.rolled);
      expect(anchor.anchor_unix, scenario.label).toBe(Date.parse(scenario.utcAnchor) / 1000);
      expect(anchor.anchor_unix, scenario.label).toBeGreaterThanOrEqual(
        Date.parse(scenario.instant) / 1000 + 48 * 60 * 60 + 5 * 60
      );
    }
  });

  it('rejects an invalid timezone rather than silently defaulting to UTC', async () => {
    const [status] = await rpc('compute_next_month_billing_anchor', { p_timezone: 'Not/A/Real/Zone' }, tok.bilal);
    expect(status).toBe(400);
  });

  it('creates a second, independent billing component for the monthly subscription, with its own estimated price from the real formula', async () => {
    const prospectId = sql(`INSERT INTO sales_prospects (contact_name, contact_email, prospective_organization_name, created_by) VALUES ('Monthly Test', '${emails.bilal}', 'Monthly Billing Org ${stamp}', '${ids.bilal}') RETURNING id;`);
    const quoteId = sql(`INSERT INTO sales_quotes (prospect_id, package_type, proposed_licensed_seats, proposed_covered_patient_capacity, annual_license_fee, billing_cadence, status, created_by) VALUES ('${prospectId}', 'integrated_care', 10, NULL, 599, 'annual', 'sent', '${ids.bilal}') RETURNING id;`);
    sql(`
      INSERT INTO professional_applications (applicant_user_id, requested_office, proposed_organization_name, proposed_package_type, legal_name, contact_email, status, platform_owner_approval_required, application_details, selected_tier_code, initial_expected_active_patients)
      VALUES ('${ids.bilal}', 'director', 'Monthly Billing Org ${stamp}', 'integrated_care', 'Bilal Applicant', '${emails.bilal}', 'agreements_pending', true, '{"originatingQuoteId":"${quoteId}"}'::jsonb, 'plus', 35);
    `);

    seedExecutedAgreementFixtures(quoteId);
    const [annualStatus, annualAccount] = (await rpc('create_enterprise_billing_account', { p_quote_id: quoteId, p_billing_contact_email: emails.bilal }, tok.bilal)) as [number, { id: string }];
    expect(annualStatus, JSON.stringify(annualAccount)).toBe(200);
    expect(annualAccount.id).toBeTruthy();

    const [status, monthlyAccount] = (await rpc('create_enterprise_monthly_billing_component', { p_quote_id: quoteId, p_billing_timezone: 'America/Chicago' }, tok.bilal)) as [number, { billing_component: string; unit_amount_cents: number; billing_interval: string }];
    expect(status).toBe(200);
    expect(monthlyAccount.billing_component).toBe('monthly_patients');
    expect(monthlyAccount.unit_amount_cents).toBe(41000); // $410.00 at 35 active patients, the exact formula result.
    expect(monthlyAccount.billing_interval).toBe('month');

    const rowCount = sql(`SELECT count(*) FROM enterprise_billing_accounts WHERE quote_id='${quoteId}';`);
    expect(rowCount).toBe('2');

    const anchorPersisted = sql(`SELECT application_details->>'monthlyBillingAnchorDate' FROM professional_applications WHERE application_details->>'originatingQuoteId'='${quoteId}';`);
    expect(anchorPersisted).toMatch(/^\d{4}-\d{2}-01$/);
  });

  it('activation requires a confirmed recurring-payment authorization for the monthly component when one was set up, not just the annual charge', async () => {
    const prospectId = sql(`INSERT INTO sales_prospects (contact_name, contact_email, prospective_organization_name, created_by) VALUES ('Monthly Gate Test', '${emails.bilal}', 'Monthly Gate Org ${stamp}', '${ids.bilal}') RETURNING id;`);
    const quoteId = sql(`INSERT INTO sales_quotes (prospect_id, package_type, proposed_licensed_seats, proposed_covered_patient_capacity, annual_license_fee, billing_cadence, status, created_by) VALUES ('${prospectId}', 'integrated_care', 10, NULL, 599, 'annual', 'sent', '${ids.bilal}') RETURNING id;`);
    const appId = sql(`
      INSERT INTO professional_applications (applicant_user_id, requested_office, proposed_organization_name, proposed_package_type, legal_name, contact_email, status, platform_owner_approval_required, application_details, selected_tier_code, initial_expected_active_patients)
      VALUES ('${ids.bilal}', 'director', 'Monthly Gate Org ${stamp}', 'integrated_care', 'Bilal Applicant', '${emails.bilal}', 'agreements_pending', true, '{"originatingQuoteId":"${quoteId}"}'::jsonb, 'plus', 35) RETURNING id;
    `);
    seedExecutedAgreementFixtures(quoteId);
    await rpc('create_enterprise_billing_account', { p_quote_id: quoteId, p_billing_contact_email: emails.bilal }, tok.bilal);
    await rpc('create_enterprise_monthly_billing_component', { p_quote_id: quoteId, p_billing_timezone: 'America/Chicago' }, tok.bilal);

    sql(`UPDATE enterprise_billing_accounts SET status='active' WHERE quote_id='${quoteId}' AND billing_component='annual_license';`);
    const orgId = sql(`INSERT INTO organizations (name, package_type, created_by) VALUES ('Monthly Gate Org ${stamp}', 'integrated_care', '${ids.bilal}') RETURNING id;`);
    sql(`UPDATE professional_applications SET status='approved', target_organization_id='${orgId}', platform_owner_approved_at=now() WHERE id='${appId}';`);
    sql(`INSERT INTO organization_licenses (organization_id, status) VALUES ('${orgId}', 'proposed');`);
    sql(`INSERT INTO organization_memberships(organization_id,user_id,org_role,status) VALUES('${orgId}','${ids.bilal}','director','invited');`);

    // The monthly component exists but has NO stripe_subscription_id /
    // active status yet (no recurring authorization confirmed) --
    // activation must still be blocked.
    let rejection = '';
    try { sql(`SELECT activate_enterprise_license_from_quote('${quoteId}');`); } catch (error) { rejection = String(error); }
    expect(rejection).toContain('no confirmed recurring-payment authorization');

    // Now confirm the recurring authorization (as the webhook would) --
    // activation succeeds, and the license carries the disclosed anchor.
    sql(`UPDATE enterprise_billing_accounts SET status='active', stripe_subscription_id='sub_test_monthly_123' WHERE quote_id='${quoteId}' AND billing_component='monthly_patients';`);
    const license = sql(`SELECT activate_enterprise_license_from_quote('${quoteId}');`);
    expect(license).toBeTruthy();
    const anchorOnLicense = sql(`SELECT monthly_billing_anchor_date, monthly_billing_timezone FROM organization_licenses WHERE organization_id='${orgId}';`);
    expect(anchorOnLicense).toMatch(/^\d{4}-\d{2}-01\|America\/Chicago$/);

    sql(`DELETE FROM organization_licenses WHERE organization_id='${orgId}'; DELETE FROM organizations WHERE id='${orgId}';`);
  });
});
