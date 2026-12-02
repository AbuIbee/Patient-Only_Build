// Fictional applicants on the disposable CI stack. Auth confirmation is a
// fixture. The application, agreement handoff and signatures use the UI.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { authSignUp, sql } from './integration/_runtime';
import { requireE2eEnv } from './_e2eTargetValidation';

const frontend = requireE2eEnv('MMA_E2E_FRONTEND_BASE');
const password = 'HcnTierBrowser9!';
const tiers = [
  { name: 'Essential', slots: 0, patients: 12, monthly: '$250.00' },
  { name: 'Plus', slots: 1, patients: 22, monthly: '$306.00' },
  { name: 'Complete', slots: 3, patients: 15, monthly: '$250.00' },
];

for (const tier of tiers) {
  test(`${tier.name} applicant reaches Director access after both agreements with deferred billing`, async ({ page }) => {
    test.setTimeout(150000);
    const stamp = Date.now();
    const email = `hcn-tier-${tier.name.toLowerCase()}-${stamp}@local.test`;
    const applicant = 'Synthetic Agency Applicant';
    const userId = await authSignUp(email, password);
    sql(`UPDATE profiles SET must_change_password=false, provisioning_status='complete' WHERE id='${userId}';`);

    await page.goto(frontend + '/Professional');
    await page.getByPlaceholder('you@example.com').fill(email);
    await page.getByPlaceholder('Your password').fill(password);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeHidden();

    await page.goto(frontend + '/Professional/Register');
    await page.getByText('Purchase a License / Become a Director', { exact: true }).click();
    const identityEmail = page.getByLabel('Contact Email *', { exact: true });
    const identityName = page.getByLabel('Legal Name *', { exact: true });
    await expect(identityName.or(page.getByRole('heading', { name: 'Choose your license tier' }))).toBeVisible();
    if (await identityName.isVisible()) {
      if (!await identityEmail.inputValue()) await identityEmail.fill(email);
      await identityName.fill(applicant);
    }
    await page.getByRole('button', { name: new RegExp('^' + tier.name + '\\b') }).click();

    const fields = [
      ['Legal business name', `Synthetic ${tier.name} Agency ${stamp}`],
      ['Legal entity type', 'LLC'],
      ['Business classification', 'Home care agency'],
      ['Formation jurisdiction', 'Texas'],
      ['Business phone', '512-555-0100'],
      ['Registered address', '100 Main St, Austin, TX'],
      ['Your full legal name', applicant],
      ['Mobile number', '512-555-0101'],
      ['Title', 'Founder'],
      ['Your relationship to this business', 'Owner'],
      ['Billing contact name', applicant],
      ['Billing address', '100 Main St, Austin, TX'],
      ['Billing email', email],
      ['Initial expected active patients', String(tier.patients)],
    ];
    for (const [label, value] of fields) {
      await page.getByLabel(label + ' *', { exact: true }).fill(value);
    }
    await page.getByLabel(/I am an authorized representative/).check();
    await page.getByLabel(/I have the authority to enter/).check();
    await expect(page.getByText('Estimated monthly fee at this volume: ' + tier.monthly, { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Continue to pricing' }).click();
    await expect(page.getByText('…', { exact: true })).toHaveCount(0);
    await page.getByPlaceholder('Promotional code (optional)').fill('WELCOME100');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByText('$0.00', { exact: true })).toBeVisible();

    await page.getByLabel(/I confirm the information in this application is accurate/).check();
    await page.getByLabel(/I confirm I am authorized to sign/).check();
    await page.getByLabel(/I acknowledge the privacy practices/).check();
    await page.getByLabel(/Typed signature/).fill(applicant);
    await page.getByRole('button', { name: 'Submit application' }).click();

    const application = `FROM professional_applications WHERE applicant_user_id='${userId}'`;
    const quote = `(SELECT (application_details->>'originatingQuoteId')::uuid ${application})`;
    await expect(page.getByRole('heading', { name: 'Application verified — agreements next' })).toBeVisible();
    expect(sql(`SELECT status, annual_license_fee_snapshot_cents ${application};`)).toBe('approved|0');
    await page.getByRole('link', { name: 'Continue to agreements' }).click();

    await expect(page.getByRole('heading', { name: 'Application approved — agreements pending' })).toBeVisible();
    await page.locator('#baa-signatory-name').fill(applicant);
    await page.getByLabel(/I have read and agree to the complete Business Associate Agreement/).check();
    await page.getByLabel(/I consent to conduct this transaction/).check();
    await page.getByRole('button', { name: 'Sign Business Associate Agreement' }).click();
    await expect(page.getByRole('heading', { name: 'Business Associate Agreement — executed' })).toBeVisible();
    expect(sql(`SELECT status ${application};`)).toBe('approved');

    await page.locator('#saas-signatory-name').fill(applicant);
    await page.getByLabel(/I confirm that I am authorized to bind/).check();
    await page.getByLabel(/I consent to electronic execution and retention/).check();
    await page.getByRole('button', { name: 'I Agree and Electronically Sign' }).click();
    await expect.poll(() => sql(`SELECT status ${application};`)).toBe('active');
    await page.goto(frontend + '/Professional/Admin');
    await expect(page.getByRole('heading', { name: 'Director Dashboard' })).toBeVisible();

    const org = `(SELECT target_organization_id ${application})`;
    expect(sql(`SELECT status, specialist_slot_count FROM organization_licenses WHERE organization_id=${org};`))
      .toBe(`active|${tier.slots}`);
    expect(sql(`SELECT template_version FROM enterprise_contracts WHERE quote_id=${quote} AND contract_type='saas_license' AND status='executed';`))
      .toBe('HCN-SAAS-1.0');
    expect(sql(`SELECT provider_payment_confirmed FROM hcn_deferred_billing_activations WHERE application_id=(SELECT id ${application});`))
      .toBe('f');
    expect(sql(`SELECT count(*) FROM enterprise_billing_accounts WHERE quote_id=${quote};`)).toBe('0');

    if (tier.name === 'Complete') {
      expect(sql(`SELECT covered_patient_capacity IS NULL FROM organization_licenses WHERE organization_id=${org}`)).toBe('t');
      const caregiver = await authSignUp(`census-caregiver-${stamp}@local.test`, password);
      sql(`INSERT INTO organization_memberships (organization_id,user_id,org_role,status)
        VALUES (${org},'${caregiver}','caregiver','active')`);
      const navigateToEnrollment = async () => {
        const navigation = page.getByRole('navigation', { name: 'ADMIN OFFICE navigation' });
        await navigation.getByRole('button', { name: 'Patient Management', exact: true }).click();
      };
      await navigateToEnrollment();
      const enrollment = page.getByRole('region', { name: 'Create enterprise patient account' });
      for (const patientNumber of [1, 16]) {
        if (patientNumber === 16) {
          // Seed the intervening census via the same authoritative RPC,
          // without sending fourteen emails from the disposable Auth server.
          const census = Array.from({ length: 14 }, () => randomUUID());
          sql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
             ${census.map(id => `('${id}','${id}@local.test','{"role":"patient"}')`).join(',')};
             SELECT hcn_director_enroll_patient(${org},id,'${userId}','Synthetic','Census',NULL)
             FROM unnest(ARRAY[${census.map(id => `'${id}'::uuid`).join(',')}]) AS seed(id);`);
        }
        const patientEmail = `census-patient-${stamp}-${patientNumber}@local.test`;
        await enrollment.getByLabel('Patient first name *').fill('Synthetic');
        await enrollment.getByLabel('Patient last name *').fill(`Census ${patientNumber}`);
        await enrollment.getByLabel('Patient email *').fill(patientEmail);
        await enrollment.getByLabel('Assign to a specific caregiver (optional)').selectOption(caregiver);
        const response = page.waitForResponse(r => r.url().endsWith('/hcn-director-create-patient') && r.request().method() === 'POST');
        await enrollment.getByRole('button', { name: 'Create Patient Account' }).click();
        expect((await response).status()).toBe(200);
        await expect(enrollment.getByLabel('Patient email *')).toHaveValue('');
        await page.reload();
        await navigateToEnrollment();
        await expect(page.getByText(`Synthetic Census ${patientNumber}`, { exact: true }).first()).toBeVisible();
        expect(sql(`SELECT count(*) FROM staff_patient_assignments s JOIN profiles p ON p.id=s.patient_id
          WHERE s.organization_id=${org} AND s.user_id='${caregiver}' AND s.is_active AND p.email='${patientEmail}'`)).toBe('1');
      }
      expect(sql(`SELECT count(*), calculate_monthly_patient_fee_cents(count(*)::integer)
        FROM covered_patient_memberships WHERE organization_id=${org} AND status='active'`)).toBe('16|25800');
    }
  });
}
