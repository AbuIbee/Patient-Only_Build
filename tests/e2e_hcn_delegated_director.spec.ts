import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { authSignUp, sql } from './integration/_runtime';
import { requireE2eEnv } from './_e2eTargetValidation';

const frontend = requireE2eEnv('MMA_E2E_FRONTEND_BASE');
const password = 'SyntheticCoDirectorBrowser9!';

async function signIn(page: Page, email: string) {
  await page.goto(frontend + '/Professional');
  await page.getByPlaceholder('you@example.com').fill(email);
  await page.getByPlaceholder('Your password').fill(password);
  await page.getByRole('button', { name: /^sign in$/i }).click();
}

test('a separate co-Director accepts an invite and opens the licensed Director workspace without Owner rights', async ({ browser }) => {
  const id = randomUUID();
  const ownerEmail = `codirector-owner-${id}@local.test`;
  const delegateEmail = `codirector-delegate-${id}@local.test`;
  const owner = await authSignUp(ownerEmail, password);
  const delegate = await authSignUp(delegateEmail, password);
  sql(`
    UPDATE profiles SET must_change_password=false, provisioning_status='complete' WHERE id IN ('${owner}','${delegate}');
    INSERT INTO organizations(id,name,package_type,created_by,owner_user_id)
      VALUES ('${id}','Synthetic Delegation ${id}','integrated_care','${owner}','${owner}');
    INSERT INTO organization_licenses(organization_id,status,license_number,licensed_seats)
      VALUES ('${id}','active','TEST-${id}',5);
    INSERT INTO organization_memberships(organization_id,user_id,org_role,status)
      VALUES ('${id}','${owner}','director','active');
  `);
  const ownerContext = await browser.newContext();
  const delegateContext = await browser.newContext();
  try {
    const ownerPage = await ownerContext.newPage();
    await signIn(ownerPage, ownerEmail);
    await ownerPage.getByRole('button', { name: /^Admin \/ Director/ }).click();
    await ownerPage.getByRole('navigation', { name: 'ADMIN OFFICE navigation' })
      .getByRole('button', { name: 'Staff Management', exact: true }).click();
    await ownerPage.getByLabel('Employee email address').fill(delegateEmail);
    await ownerPage.locator('select').filter({ has: ownerPage.locator('option[value="co_director"]') }).selectOption('co_director');
    await ownerPage.getByRole('button', { name: 'Invite', exact: true }).click();
    const role = `SELECT org_role,status FROM organization_memberships WHERE organization_id='${id}' AND user_id='${delegate}'`;
    await expect.poll(() => sql(role)).toBe('co_director|invited');

    const delegatePage = await delegateContext.newPage();
    await signIn(delegatePage, delegateEmail);
    await delegatePage.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(delegatePage.getByRole('heading', { name: 'Director Dashboard', exact: true })).toBeVisible();
    await expect.poll(() => sql(role)).toBe('co_director|active');
    await delegatePage.reload();
    await expect(delegatePage.getByRole('heading', { name: 'Director Dashboard', exact: true })).toBeVisible();
    await delegatePage.goto(frontend + '/Professional/OrganizationOwner');
    await expect(delegatePage.getByRole('heading', { name: 'Director Dashboard', exact: true })).toBeVisible();
    await expect(delegatePage.getByRole('heading', { name: /Haneen Care Network.*Organization Owner/ })).toHaveCount(0);
    expect(sql(`SELECT owner_user_id FROM organizations WHERE id='${id}'`)).toBe(owner);
  } finally {
    await ownerContext.close();
    await delegateContext.close();
  }
});
