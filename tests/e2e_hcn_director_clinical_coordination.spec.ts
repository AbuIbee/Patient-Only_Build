// HCN-CLINICAL-MASTER-002-CONTINUATION Phase 2/5 -- Director-side
// Clinical Coordination UI acceptance through a REAL authenticated
// browser session (not an API-only check): real sign-in via the
// actual /Professional login form, real click into the new "Clinical
// Coordination" nav item, real provider creation and clinical request
// creation through the actual rendered form controls.
import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { authSignUp, authDeleteUser, sql, BASE, SERVICE } from './integration/_runtime';

const frontendBase = process.env.MMA_E2E_FRONTEND_BASE;
const ready = Boolean(frontendBase && process.env.MMA_TEST_API_BASE && process.env.MMA_TEST_DB_CONTAINER);
const PW = 'E2eDirClinical9!';

async function seedDirectorWithPatient(label: string) {
  const stamp = Date.now();
  const email = `e2e-dirclin-${stamp}-${label}@local.test`;
  const directorId = await authSignUp(email, PW);
  sql(`UPDATE profiles SET must_change_password=false, provisioning_status='complete' WHERE id='${directorId}';`);
  const orgId = sql(`INSERT INTO organizations(name,package_type,created_by) VALUES('E2E DirClin Org ${stamp}-${label}','integrated_care','${directorId}') RETURNING id;`);
  const patientId = sql(`INSERT INTO patients(first_name,last_name,preferred_name,address,location) VALUES('E2E','DirClin','E2E DirClin Patient ${label}','1 Ave','Facility') RETURNING id;`);
  sql(`
    INSERT INTO organization_licenses(organization_id,licensed_seats,covered_patient_capacity,annual_license_fee,status) VALUES('${orgId}',10,10,399,'active');
    INSERT INTO organization_memberships(organization_id,user_id,org_role,status) VALUES('${orgId}','${directorId}','director','active');
    INSERT INTO covered_patient_memberships(organization_id,patient_id,status,created_by) VALUES('${orgId}','${patientId}','active','${directorId}');
  `);
  return { directorId, orgId, patientId, email };
}

async function cleanup(orgId: string, patientId: string, directorId: string) {
  // Direct `DELETE FROM storage.objects` is blocked by Supabase Storage's
  // own protective trigger even for the postgres superuser (confirmed
  // live elsewhere in this codebase -- see supabase/migrations/101_r28_...
  // and tests/integration/credentialDocumentPurge.test.ts). Fetch the
  // storage_path values from their owning metadata rows BEFORE that row
  // is deleted below, then remove the underlying objects through the
  // Storage API itself, the same established pattern used there.
  const pathList = sql(
    `SELECT string_agg(storage_path, '|') FROM hcn_clinical_documents WHERE organization_id = '${orgId}';`,
  );
  sql(`
    DELETE FROM hcn_patient_provider_associations WHERE organization_id = '${orgId}';
    DELETE FROM hcn_clinical_request_documents WHERE request_id IN (SELECT id FROM hcn_clinical_requests WHERE organization_id = '${orgId}');
    DELETE FROM hcn_document_grants WHERE document_id IN (SELECT id FROM hcn_clinical_documents WHERE organization_id = '${orgId}');
    DELETE FROM hcn_clinical_request_events WHERE request_id IN (SELECT id FROM hcn_clinical_requests WHERE organization_id = '${orgId}');
    DELETE FROM hcn_clinical_requests WHERE organization_id = '${orgId}';
    DELETE FROM hcn_clinical_documents WHERE organization_id = '${orgId}';
    DELETE FROM hcn_healthcare_providers WHERE organization_id = '${orgId}';
    DELETE FROM covered_patient_memberships WHERE organization_id = '${orgId}';
    DELETE FROM organization_memberships WHERE organization_id = '${orgId}';
    DELETE FROM organization_licenses WHERE organization_id = '${orgId}';
    DELETE FROM organizations WHERE id = '${orgId}';
    DELETE FROM patients WHERE id = '${patientId}';
  `);
  if (pathList) {
    await createClient(BASE, SERVICE).storage.from('hcn-clinical-documents').remove(pathList.split('|'));
  }
  await authDeleteUser(directorId);
}

test('a real signed-in Director can open Clinical Coordination, add a provider, and create a request', async ({ page }, testInfo) => {
  test.skip(!ready, 'Requires an explicitly configured disposable stack + frontend target');
  const ctx = await seedDirectorWithPatient('nav');
  try {
    await page.goto(`${frontendBase}/Professional/Admin`, { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('you@example.com').fill(ctx.email);
    await page.getByPlaceholder('Your password').fill(PW);
    await page.getByRole('button', { name: /sign in/i }).click();

    const directorNav = page.getByRole('navigation', { name: 'ADMIN OFFICE navigation' });
    await expect(directorNav.getByRole('button', { name: 'Clinical Coordination' })).toBeVisible({ timeout: 20000 });
    await directorNav.getByRole('button', { name: 'Clinical Coordination' }).click();

    await expect(page.getByRole('heading', { name: 'Clinical Coordination', exact: true })).toBeVisible({ timeout: 15000 });

    // Guide acceptance: real Director session; no mocked navigation or persistence.
    const guide = page.locator('#hcn-clinical-guide');
    await expect(guide).toBeVisible();
    await expect(guide.getByRole('button', { name: /^\d\. / })).toHaveCount(6);
    await guide.getByRole('button', { name: /^5\. Review/ }).click();
    await expect(guide).toContainText('Director role alone does not confer clinical approval authority');
    await page.getByRole('button', { name: 'Collapse guide' }).click();
    await expect(guide).toHaveCount(0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const navAfterReload = page.getByRole('navigation', { name: 'ADMIN OFFICE navigation' });
    await expect(navAfterReload.getByRole('button', { name: 'Clinical Coordination' })).toBeVisible({ timeout: 20000 });
    await navAfterReload.getByRole('button', { name: 'Clinical Coordination' }).click();
    await expect(page.getByRole('button', { name: 'Expand guide' })).toBeVisible();
    await page.getByRole('button', { name: 'Expand guide' }).click();
    await expect(guide).toBeVisible();
    const helpTrigger = page.getByRole('button', { name: 'Help & instructions' });
    await helpTrigger.click();
    const helpDialog = page.getByRole('dialog', { name: 'Clinical Coordination Help' });
    await expect(helpDialog).toContainText('Do not wait for an electronic response');
    await expect(helpDialog.getByRole('button', { name: 'Close help' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(helpDialog.locator('summary').last()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(helpDialog.getByRole('button', { name: 'Close help' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(helpDialog).toHaveCount(0);
    await expect(helpTrigger).toBeFocused();
    const workspace = page.getByRole('navigation', { name: 'Clinical Coordination workspace' });
    await expect(workspace.getByRole('button')).toHaveCount(7);
    const overview = page.getByRole('region', { name: 'Clinical Coordination Overview' });
    await expect(overview.getByRole('button')).toHaveCount(6);
    // CC-03: all six operational metrics must have real numeric values.
    for (const label of ['Open tasks', 'Overdue tasks', 'Documents to review', 'Clinical approvals', 'Overdue requests', 'Active care coordination plans']) {
      const counter = overview.getByRole('button').filter({ hasText: label }).locator('span').first();
      await expect(counter, 'Metric ' + label + ' must load').toHaveText(/^[0-9]+$/);
    }
    // CC-04: every workspace destination must activate a visible panel.
    const tabs = [
      ['Provider Directory', '#hcn-clinical-directory'],
      ['Clinical Requests', '#hcn-clinical-requests'],
      ['Conversations', '#hcn-clinical-conversations'],
      ['Review & Approvals', '[aria-label="Document review and clinical approvals"]'],
      ['Care Plans & Tasks', '#hcn-clinical-plans'],
      ['Performance', '[aria-label="Provider response performance"]'],
      ['Event History', '[aria-label="Clinical event history"]'],
    ] as const;
    for (const [label, selector] of tabs) {
      const button = workspace.getByRole('button', { name: label, exact: true });
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator(selector), 'Panel for ' + label).toBeVisible();
    }
    await page.getByRole('button', { name: /^Provider conversations Read responses/ }).click();
    await expect(page.getByRole('region', { name: 'Provider conversations', exact: true })).toBeVisible();
    await expect(workspace.getByRole('button', { name: 'Conversations', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await workspace.getByRole('button', { name: 'Care Plans & Tasks', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Coordination Plans', exact: true })).toBeVisible();
    await workspace.getByRole('button', { name: 'Performance', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Provider response performance' })).toBeVisible();
    await workspace.getByRole('button', { name: 'Provider Directory', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Healthcare Provider Directory' })).toBeVisible();
    await guide.getByRole('button', { name: /^1\. Add/ }).click();
    await guide.getByRole('button', { name: 'Go to this step' }).click();
    await expect(page.getByPlaceholder('Provider or practice name')).toBeVisible();
    await page.getByRole('button', { name: 'Close form' }).click();

    // Add a provider through the real form.
    await page.locator('#hcn-clinical-directory').getByRole('button', { name: /add provider/i }).click();
    await page.getByPlaceholder('Provider or practice name').fill('Dr. E2E Director Flow');
    await page.getByPlaceholder('Secure contact email (used for external access, optional)').fill(`e2e-dirclin-provider-${Date.now()}@example-clinic.test`);
    await page.getByRole('button', { name: /^save provider$/i }).click();
    // Target visible provider-directory row, not an <option> in the separate conversation selector.
    await expect(page.locator('span').filter({ hasText: /^Dr\. E2E Director Flow \(/ })).toBeVisible({ timeout: 15000 });

    // Associate through the dedicated Quick Action and verify the persisted relationship.
    await page.getByRole('button', { name: /^Associate a patient/ }).click();
    const association = page.locator('[aria-label="Associate a patient"]');
    await expect(association).toBeVisible();
    await association.getByLabel('Healthcare provider').selectOption({ label: 'Dr. E2E Director Flow' });
    await association.getByLabel('Patient').selectOption({ index: 1 });
    await association.getByRole('button', { name: 'Save association' }).click();
    await expect(page.getByLabel('Associated patients for Dr. E2E Director Flow')).toContainText('E2E DirClin Patient nav');
    await association.getByRole('button', { name: 'Close association form' }).click();
    await workspace.getByRole('button', { name: 'Clinical Requests', exact: true }).click();

    // Create a clinical request through the real form. The Clinical
    // Requests section's own patient/provider selects appear earlier
    // in the DOM than the (separate) Coordination Plans section's own
    // patient select -- scope to the Clinical Requests region so a new
    // conversation panel cannot steal the wrong dropdown.
    await page.getByRole('button', { name: /^new request$/i }).click();
    const clinicalRequestSection = page.getByRole('region', { name: 'Clinical Requests' });
    await clinicalRequestSection.locator('select').filter({ hasText: 'Select patient…' }).selectOption({ index: 1 });
    await clinicalRequestSection.locator('select').filter({ hasText: 'Select provider…' }).selectOption({ index: 1 });
    await page.getByPlaceholder('Title').fill('E2E Director-Created Request');
    await page.getByRole('button', { name: /create as draft/i }).click();

    await expect(page.getByText('E2E Director-Created Request')).toBeVisible({ timeout: 15000 });
    const requestCount = sql(`SELECT count(*) FROM hcn_clinical_requests WHERE organization_id='${ctx.orgId}';`);
    expect(requestCount).toBe('1');

    // Simulate the backend's durable verified-provider reply (fictional text).
    // The Director must be able to READ it, not just see a response_submitted event.
    const createdRequestId = sql(`SELECT id FROM hcn_clinical_requests WHERE organization_id='${ctx.orgId}' LIMIT 1;`);
    sql(`INSERT INTO hcn_clinical_request_events(request_id,event_type,actor_external_label,details)
      VALUES('${createdRequestId}','response_submitted','E2E Verified Provider',
      '{"response_text":"E2E provider reply: patient care instructions received.\\nPlease review tomorrow."}'::jsonb);`);

    // Workstream C — actual browser upload, request attachment and
    // Director administrative review on a disposable fictional patient.
    await page.getByText('E2E Director-Created Request', { exact: true }).click();
    await expect(page.getByRole('heading', { name: /request, provider replies & documents/i })).toBeVisible();
    const providerResponses = page.getByRole('region', { name: 'Provider responses' });
    await expect(providerResponses.getByText(/E2E provider reply: patient care instructions received/)).toBeVisible();
    await expect(providerResponses.getByText(/Please review tomorrow/)).toBeVisible();
    await expect(providerResponses.getByText('E2E Verified Provider', { exact: false })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Original clinical request' })).toContainText('No message or description was entered');
    const activity = page.getByRole('region', { name: 'Clinical activity summary' });
    await expect(activity).toContainText('Provider response received');
    await expect(activity).not.toContainText('recipient verified');
    await expect(activity.getByText('Event history', { exact: true })).toHaveCount(0);

    const uploadInput=page.locator('section[aria-label="Clinical Coordination"] input[type="file"]');
    await uploadInput.setInputFiles({
      name:'synthetic-discharge.pdf',
      mimeType:'application/pdf',
      buffer:Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF'),
    });
    await page.getByRole('button',{name:/^upload$/i}).click();
    await expect(page.getByText(/synthetic-discharge\.pdf/i).first()).toBeVisible({timeout:20000});
    const linked=sql("SELECT count(*) FROM hcn_clinical_request_documents rd JOIN hcn_clinical_documents d ON d.id=rd.document_id WHERE rd.request_id='" + 
      sql("SELECT id FROM hcn_clinical_requests WHERE organization_id='" + ctx.orgId + "' LIMIT 1;") + "' AND rd.direction='uploaded_by_care_team';");
    expect(linked).toBe('1');
    await expect(activity).toContainText('1 document attached internally');

    await page.getByRole('button',{name:/^accept$/i}).click();
    await expect(page.getByText(/accepted/i).last()).toBeVisible({timeout:15000});
    const accepted=sql("SELECT review_status FROM hcn_clinical_documents WHERE patient_id='" + ctx.patientId + "' ORDER BY created_at DESC LIMIT 1;");
    expect(accepted).toBe('accepted');
    // The queue must include documents even when no request links them.
    const standaloneId = sql("INSERT INTO hcn_clinical_documents (organization_id,patient_id,category,classification,original_filename,mime_type,file_size_bytes,storage_path,review_status,uploaded_by) VALUES ('"+ctx.orgId+"','"+ctx.patientId+"','other_clinical_attachment','general_care_coordination','synthetic-standalone.pdf','application/pdf',1,'"+ctx.orgId+"/synthetic-standalone.pdf','received_unreviewed','"+ctx.directorId+"') RETURNING id;");
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await overview.getByRole('button', { name: /Documents to review/ }).click();
    const queue = page.getByRole('region', { name: 'Document review and clinical approvals' });
    await queue.getByRole('button', { name: 'Administrative review', exact: true }).click();
    const standalone = queue.getByRole('listitem').filter({ hasText: 'synthetic-standalone.pdf' });
    await expect(standalone).toBeVisible({ timeout: 15000 });
    const attention = page.getByRole('region', { name: 'Needs Your Attention' });
    await expect(attention.getByRole('heading', { name: '1 · Documents awaiting review', exact: true })).toBeVisible();
    // CC-03: the overview and attention widgets must match the actual queue state.
    await expect(overview.getByRole('button').filter({ hasText: 'Documents to review' }).locator('span').first()).toHaveText('1');
    await expect(overview.getByRole('button').filter({ hasText: 'Clinical approvals' }).locator('span').first()).toHaveText('0');
    await standalone.getByRole('button', { name: 'Forward for clinical review', exact: true }).click();
    await expect(standalone).toHaveCount(0);
    await queue.getByRole('button', { name: 'Clinical approval', exact: true }).click();
    await expect(standalone).toBeVisible();
    await expect(attention.getByRole('heading', { name: '1 · Clinical approvals required', exact: true })).toBeVisible();
    await expect(attention.getByRole('heading', { name: '1 · Documents awaiting review', exact: true })).toHaveCount(0);
    await expect(overview.getByRole('button').filter({ hasText: 'Documents to review' }).locator('span').first()).toHaveText('0');
    await expect(overview.getByRole('button').filter({ hasText: 'Clinical approvals' }).locator('span').first()).toHaveText('1');
    await expect(standalone.getByRole('button', { name: /clinically approve/i })).toHaveCount(0);
    expect(sql("SELECT review_status FROM hcn_clinical_documents WHERE id='"+standaloneId+"';")).toBe('forwarded_for_clinical_review');
    await workspace.getByRole('button', { name: 'Event History', exact: true }).click();
    const history = page.getByRole('region', { name: 'Clinical event history' });
    await expect(history).toBeVisible();
    await history.getByLabel('Clinical request').selectOption(createdRequestId);
    await expect(history.getByRole('list', { name: 'Request activity summary' })).toContainText('Provider response received');
    await expect(history.getByRole('list', { name: 'Request activity summary' })).not.toContainText('recipient verified');
    await workspace.getByRole('button', { name: 'Review & Approvals', exact: true }).click();
    // Check the actual workspace for horizontal overflow at supported widths.
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(queue).toBeVisible();
      const bounds = await queue.evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect(bounds.scroll, 'Review queue overflow at '+width+'px').toBeLessThanOrEqual(bounds.client + 1);
      const fullPanel = await page.locator('section[aria-label="Clinical Coordination"]').evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect(fullPanel.scroll).toBeLessThanOrEqual(fullPanel.client + 1);
      await testInfo.attach('clinical-review-'+width+'px', { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
      const keyboardTab = workspace.getByRole('button', { name: 'Provider Directory', exact: true });
      await keyboardTab.focus();
      await page.keyboard.press('Enter');
      await expect(keyboardTab).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('heading', { name: 'Healthcare Provider Directory', exact: true })).toBeVisible();
      await testInfo.attach('clinical-directory-'+width+'px', { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' });
      for (const [label, target] of tabs) {
        await workspace.getByRole('button', { name: label, exact: true }).click();
        await expect(page.locator(target)).toBeVisible();
        await testInfo.attach('clinical-tab-' + label.replaceAll(' ', '-') + '-' + width, {
          body: await page.screenshot({ fullPage: true }),
          contentType: 'image/png',
        });
      }
      await workspace.getByRole('button', { name: 'Review & Approvals', exact: true }).click();
    }


  } finally {
    await cleanup(ctx.orgId, ctx.patientId, ctx.directorId);
  }
});
