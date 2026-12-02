import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { authSignUp, sql } from './integration/_runtime';
import { requireE2eEnv } from './_e2eTargetValidation';

const frontend = requireE2eEnv('MMA_E2E_FRONTEND_BASE');
const password = 'SyntheticChartBrowser9!';

test('assigned caregiver opens the clinical chart and reads live tab data', async ({ page }) => {
  const suffix = randomUUID();
  const caregiverEmail = `chart-caregiver-${suffix}@local.test`;
  const caregiver = await authSignUp(caregiverEmail, password);
  const director = await authSignUp(`chart-director-${suffix}@local.test`, password);
  const organization = randomUUID();
  const patient = randomUUID();
  sql(`
    UPDATE profiles SET must_change_password=false, provisioning_status='complete'
      WHERE id IN ('${caregiver}','${director}');
    INSERT INTO organizations(id,name,package_type,created_by,owner_user_id)
      VALUES ('${organization}','Synthetic Chart ${suffix}','integrated_care','${director}','${director}');
    INSERT INTO organization_licenses(organization_id,status,license_number,covered_patient_capacity)
      VALUES ('${organization}','active','TEST-${suffix}',2);
    INSERT INTO organization_memberships(organization_id,user_id,org_role,status)
      VALUES ('${organization}','${caregiver}','caregiver','active'),('${organization}','${director}','director','active');
    INSERT INTO patients(id,first_name,last_name) VALUES ('${patient}','Synthetic','Chart');
    INSERT INTO covered_patient_memberships(organization_id,patient_id,status,created_by)
      VALUES ('${organization}','${patient}','active','${director}');
    INSERT INTO staff_patient_assignments(organization_id,user_id,patient_id,org_role,assigned_by)
      VALUES ('${organization}','${caregiver}','${patient}','caregiver','${director}');
    INSERT INTO patient_care_plans(patient_id,goals,author_id)
      VALUES ('${patient}','Synthetic chart goal','${director}');
    INSERT INTO patient_care_preferences(patient_id,category,description,author_id)
      VALUES ('${patient}','food','Synthetic chart preference','${director}');
    INSERT INTO patient_diagnoses(patient_id,condition_name,author_id)
      VALUES ('${patient}','Synthetic chart diagnosis','${director}');
    INSERT INTO patient_vitals(patient_id,blood_pressure,author_id)
      VALUES ('${patient}','118/76','${director}');
    INSERT INTO patient_allergies(patient_id,allergen,author_id)
      VALUES ('${patient}','Synthetic chart allergy','${director}');
  `);

  await page.goto(frontend + '/Professional/Caregiver');
  await page.getByPlaceholder('you@example.com').fill(caregiverEmail);
  await page.getByPlaceholder('Your password').fill(password);
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await page.getByRole('button', { name: 'Patient Health Records', exact: true }).first().click();
  await page.getByRole('button', { name: /Synthetic Chart/ }).first().click();

  await page.getByRole('button', { name: 'Patient Profile', exact: true }).click();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.getByText('Synthetic chart goal', { exact: true })).toBeVisible();
  await expect(page.getByText('Synthetic chart preference', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Health & Care', exact: true }).click();
  await page.getByRole('button', { name: 'Medical', exact: true }).click();
  await expect(page.getByText('Synthetic chart diagnosis', { exact: true })).toBeVisible();
  await expect(page.getByText(/BP 118\/76/)).toBeVisible();
  await page.getByRole('button', { name: 'Safety', exact: true }).click();
  await expect(page.getByText('Synthetic chart allergy', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Records & Communication', exact: true }).click();
  await page.getByRole('button', { name: 'Timeline', exact: true }).click();
  await expect(page.getByText(/Diagnosis recorded.*Synthetic chart diagnosis/)).toBeVisible();
});
