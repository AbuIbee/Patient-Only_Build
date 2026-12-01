// HCN Master #28: real Director + independently approved Provider accounts.
// Uses isolated disposable Supabase and synthetic patient, never real email.
import { test, expect } from '@playwright/test';
import { authSignUp, authDeleteUser, login, rpc, sql, BASE, SERVICE } from './integration/_runtime';
import { createClient } from '@supabase/supabase-js';
const FRONTEND = process.env.MMA_E2E_FRONTEND_BASE;
const READY=Boolean(FRONTEND && process.env.MMA_TEST_DB_CONTAINER && process.env.MMA_TEST_API_BASE);
const PW='HcnMaster28Browser!';
const q=(s:string)=> "'" + s.replace(/'/g,"''") + "'";

// Mandatory security acceptance must pass on its first attempt; no CI retries.
test.describe.configure({ retries: 0 });

test('two Provider identities claim independently, exchange private messages, and retain separate access',async({browser})=>{
  test.skip(!READY,'Requires isolated frontend and disposable Supabase');
  // Two authenticated browsers + provider approval + multiple exchanges and
  // document operations cannot reliably finish inside the default 30s.
  test.setTimeout(180_000);
  const stamp=Date.now();
  const dirEmail='m28-e2e-dir-'+stamp+'@local.test';
  const providerEmail='m28-e2e-provider-'+stamp+'@local.test';
  const secondProviderEmail='m28-e2e-provider-two-'+stamp+'@local.test';
  const secondProviderName='Dr. Second Synthetic Provider';
  const ids:string[]=[];let org='',patient='',provider='';
  const directorContext=await browser.newContext();
  const providerContext=await browser.newContext();
  const secondProviderContext=await browser.newContext();
  const directorPage=await directorContext.newPage();
  const providerPage=await providerContext.newPage();
  try {
    const director=await authSignUp(dirEmail,PW);
    const providerUser=await authSignUp(providerEmail,PW);
    ids.push(director,providerUser);
    const secondProviderUser=await authSignUp(secondProviderEmail,PW);
    ids.push(secondProviderUser);
    sql("UPDATE profiles SET must_change_password=false,provisioning_status='complete' WHERE id IN ("+
      ids.map(q).join(',')+");");
    org=sql("INSERT INTO organizations(name,package_type,created_by) VALUES("+
      q('Master 28 Browser '+stamp)+",'integrated_care',"+q(director)+") RETURNING id;");
    patient=sql("INSERT INTO patients(first_name,last_name,preferred_name,address,location) VALUES("+
      "'Synthetic','Browser','Browser Test Patient','1 Fake Road','Home') RETURNING id;");
    sql("INSERT INTO organization_licenses(organization_id,licensed_seats,covered_patient_capacity,annual_license_fee,status) VALUES("+
      q(org)+",10,10,399,'active');"+
      "INSERT INTO organization_memberships(organization_id,user_id,org_role,status) VALUES("+
      q(org)+","+q(director)+",'director','active');"+
      "INSERT INTO covered_patient_memberships(organization_id,patient_id,status,created_by) VALUES("+
      q(org)+","+q(patient)+",'active',"+q(director)+");");
    const directorToken=await login(dirEmail,PW);
    const [createdStatus,created]=await rpc('hcn_upsert_healthcare_provider',{
      p_organization_id:org,p_provider_id:null,p_display_name:'Dr. Synthetic Provider',
      p_professional_title:'Test MD',p_specialty:'primary_care_physician',
      p_specialty_other_label:null,p_practice_name:'Synthetic Clinic',
      p_office_phone:null,p_fax_number:null,p_secure_contact_email:providerEmail,
      p_office_address:null,p_professional_identifier:'TEST-BROWSER-001',
      p_credentials:'Fictional identity only',p_expected_version:null,
    },directorToken);
    expect(createdStatus,JSON.stringify(created)).toBe(200);
    provider=(created as {id:string}).id;

    // Actual provider logs in with their one-time-confirmed Supabase account.
    await providerPage.goto(FRONTEND+'/Professional/Provider');
    await providerPage.getByPlaceholder('you@example.com').fill(providerEmail);
    await providerPage.getByPlaceholder('Your password').fill(PW);
    await providerPage.getByRole('button',{name:/sign in/i}).click();
    await expect(providerPage.getByRole('heading',{name:/Provider Inbox/i})).toBeVisible({timeout:25000});
    await providerPage.getByRole('button',{name:'Claim my account'}).click();
    await expect(providerPage.getByText(/Awaiting organization approval/)).toBeVisible();

    await directorPage.goto(FRONTEND+'/Professional/Admin');
    await directorPage.getByPlaceholder('you@example.com').fill(dirEmail);
    await directorPage.getByPlaceholder('Your password').fill(PW);
    await directorPage.getByRole('button',{name:/sign in/i}).click();
    await directorPage.getByRole('button',{name:'Clinical Coordination'}).click();
    await expect(directorPage.getByRole('heading',{name:'Healthcare Provider Directory'})).toBeVisible();
    directorPage.once('dialog',dialog=>dialog.accept('Synthetic independent professional credential verification completed for testing'));
    await directorPage.getByRole('button',{name:'Verify & approve account'}).click();
    await expect(directorPage.getByText('Account: active')).toBeVisible({timeout:15000});
    // Existing patient association RPC (owner authorized).
    const [assocCode] = await rpc('hcn_associate_provider_with_patient',{
      p_patient_id:patient,p_provider_id:provider,p_relationship_note:'Browser fixture'
    },directorToken);
    expect(assocCode).toBe(200);
    await directorPage.getByRole('button',{name:'Refresh',exact:true}).first().click();
    // Clinical Coordination now starts on Provider Directory; activate Conversations before selecting its controls.
    const workspace = directorPage.getByRole('navigation',{name:'Clinical Coordination workspace'});
    await workspace.getByRole('button',{name:'Conversations',exact:true}).click();
    await expect(workspace.getByRole('button',{name:'Conversations',exact:true})).toHaveAttribute('aria-pressed','true');

    const panel=directorPage.getByRole('region',{name:'Provider conversations',exact:true});
    await expect(panel).toBeVisible();
    await panel.getByRole('combobox',{name:'Conversation patient'}).selectOption(patient);
    await panel.getByRole('combobox',{name:'Conversation provider'}).selectOption(provider);
    await panel.getByRole('button',{name:'Open conversation'}).click();
    const directorThread=panel.getByRole('region',{name:'Secure clinical conversation'});
    await expect(directorThread).toBeVisible();
    await directorThread.getByRole('textbox',{name:'Reply securely'}).fill('Synthetic question from Director');
    await directorThread.getByRole('button',{name:'Send message'}).click();
    await expect(directorThread.getByText('Synthetic question from Director')).toBeVisible();

    const remember = providerPage.waitForResponse(response =>
      response.url().endsWith('/api/hcn-provider-session') && response.request().postDataJSON()?.action === 'enroll');
    await providerPage.getByRole('button',{name:'Refresh inbox'}).click();
    expect((await remember).status()).toBe(200);
    expect((await providerContext.cookies()).some(cookie =>
      cookie.name === '__Host-hcn-provider-session' && cookie.httpOnly && cookie.secure)).toBe(true);
    await providerPage.getByRole('button',{name:/Browser Test Patient · Dr. Synthetic Provider/}).click();
    const providerThread=providerPage.getByRole('region',{name:'Secure clinical conversation'});
    await expect(providerThread.getByText('Synthetic question from Director')).toBeVisible({timeout:15000});
    await providerThread.getByRole('textbox',{name:'Reply securely'}).fill('Synthetic answer from the verified provider');
    await providerThread.getByRole('button',{name:'Send message'}).click();
    await expect(directorThread.getByText('Synthetic answer from the verified provider')).toBeVisible({timeout:20000});

    // Real provider-to-Director document upload, storage receipt, and review.
    await providerThread.getByLabel('Upload a document securely (25 MiB maximum)').setInputFiles({
      name:'synthetic-provider-review.pdf',mimeType:'application/pdf',
      buffer:Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF'),
    });
    await providerThread.getByRole('button',{name:'Upload to care team'}).click();
    // Separate storage preparation/finalization from the UI rendering check.
    // A pending row indicates Storage/receipt failure; no row indicates that
    // preparation was rejected before upload. The provider UI also displays
    // the actual error persistently instead of hiding it in a transient toast.
    await expect.poll(() => sql("SELECT coalesce(string_agg(td.upload_state,','),'none') "+
      "FROM hcn_provider_thread_documents td JOIN hcn_provider_threads t ON t.id=td.thread_id "+
      "WHERE t.organization_id="+q(org)+";"),{
        timeout:20000,
        message:'Provider document must be durably finalized in private storage before being shown to either office',
      }).toBe('ready');
    await expect(providerThread.getByRole('alert', {name:/Secure upload failed/i})).toHaveCount(0);
    await expect(providerThread.getByText('synthetic-provider-review.pdf')).toBeVisible({timeout:20000});
    await expect(directorThread.getByText('synthetic-provider-review.pdf')).toBeVisible({timeout:20000});
    directorPage.once('dialog',dialog=>dialog.accept('Synthetic provider upload reviewed'));
    await directorThread.getByRole('button',{name:'Accept',exact:true}).click();
    expect(sql("SELECT review_status FROM hcn_clinical_documents WHERE organization_id="+q(org)+" LIMIT 1;")).toBe('accepted');
    await directorThread.getByRole('textbox',{name:'Reply securely'}).fill('Synthetic follow-up from Director');
    await directorThread.getByRole('button',{name:'Send message'}).click();
    await expect(providerThread.getByText('Synthetic follow-up from Director')).toBeVisible({timeout:20000});
    expect(sql("SELECT count(*) FROM hcn_provider_messages WHERE thread_id IN "+
      "(SELECT id FROM hcn_provider_threads WHERE organization_id="+q(org)+");")).toBe('3');

    const secondProviderDetails = {
      p_organization_id: org, p_display_name: secondProviderName,
      p_professional_title: 'Test MD', p_specialty: 'primary_care_physician',
      p_specialty_other_label: null, p_practice_name: 'Synthetic Clinic',
      p_office_phone: null, p_fax_number: null, p_office_address: null,
      p_professional_identifier: 'TEST-BROWSER-002', p_credentials: 'Fictional identity only',
    };
    const [secondCreateStatus, secondCreated] = await rpc('hcn_upsert_healthcare_provider', {
      ...secondProviderDetails, p_provider_id: null, p_expected_version: null,
      p_secure_contact_email: providerEmail,
    }, directorToken);
    expect(secondCreateStatus, JSON.stringify(secondCreated)).toBe(200);
    const secondProvider = secondCreated as { id: string; version: number };

    await providerPage.getByRole('button', { name: 'Refresh inbox' }).click();
    const duplicateClaim = providerPage.locator('section').filter({ hasText: secondProviderName });
    await expect(duplicateClaim.getByText(/Separate sign-in required/)).toBeVisible();
    await expect(duplicateClaim.getByRole('button', { name: 'Claim my account' })).toHaveCount(0);

    const [correctedStatus, corrected] = await rpc('hcn_upsert_healthcare_provider', {
      ...secondProviderDetails, p_provider_id: secondProvider.id, p_expected_version: secondProvider.version,
      p_secure_contact_email: secondProviderEmail,
    }, directorToken);
    expect(correctedStatus, JSON.stringify(corrected)).toBe(200);

    const secondProviderPage = await secondProviderContext.newPage();
    await secondProviderPage.goto(FRONTEND+'/Professional/Provider');
    await secondProviderPage.getByPlaceholder('you@example.com').fill(secondProviderEmail);
    await secondProviderPage.getByPlaceholder('Your password').fill(PW);
    await secondProviderPage.getByRole('button', { name: /sign in/i }).click();
    await secondProviderPage.getByRole('button', { name: 'Claim my account' }).click();
    await expect(secondProviderPage.getByText(/Awaiting organization approval/)).toBeVisible();
    await expect(secondProviderPage.getByText('No authorized clinical conversations yet.')).toBeVisible();

    await directorPage.getByRole('button', { name: 'Refresh', exact: true }).first().click();
    // Approvals belong to Provider Directory, which is hidden while Conversations is active.
    await workspace.getByRole('button',{name:'Provider Directory',exact:true}).click();
    await expect(workspace.getByRole('button',{name:'Provider Directory',exact:true})).toHaveAttribute('aria-pressed','true');
    const secondDirectoryEntry = directorPage.getByRole('listitem').filter({ hasText: secondProviderName });
    directorPage.once('dialog', dialog => dialog.accept('Second fictional provider independently verified'));
    await secondDirectoryEntry.getByRole('button', { name: 'Verify & approve account' }).click();
    await expect(secondDirectoryEntry.getByText('Account: active')).toBeVisible();
    const [secondAssociationStatus] = await rpc('hcn_associate_provider_with_patient', {
      p_patient_id: patient, p_provider_id: secondProvider.id, p_relationship_note: 'Second provider browser fixture',
    }, directorToken);
    expect(secondAssociationStatus).toBe(200);
    await directorPage.getByRole('button', { name: 'Refresh', exact: true }).first().click();
    await expect(secondDirectoryEntry.getByLabel('Associated patients for '+secondProviderName)).toContainText('Browser Test Patient');
    // Return to Conversations for the second provider's independently authorized thread.
    await workspace.getByRole('button',{name:'Conversations',exact:true}).click();
    await expect(panel).toBeVisible();
    await panel.getByRole('combobox', { name: 'Conversation patient' }).selectOption(patient);
    await panel.getByRole('combobox', { name: 'Conversation provider' }).selectOption(secondProvider.id);
    await panel.getByRole('button', { name: 'Open conversation' }).click();
    await expect(panel.getByRole('button', { name: 'Browser Test Patient · '+secondProviderName, exact: true })).toBeVisible();
    await expect(directorThread.getByText('No correspondence in this thread yet.')).toBeVisible();
    await directorThread.getByRole('textbox', { name: 'Reply securely' }).fill('Synthetic question for second provider');
    await directorThread.getByRole('button', { name: 'Send message' }).click();
    await expect(directorThread.getByText('Synthetic question for second provider')).toBeVisible();
    await secondProviderPage.getByRole('button', { name: 'Refresh inbox' }).click();
    await secondProviderPage.getByRole('button', { name: 'Browser Test Patient · '+secondProviderName, exact: true }).click();
    const secondProviderThread = secondProviderPage.getByRole('region', { name: 'Secure clinical conversation' });
    await expect(secondProviderThread.getByText('Synthetic question for second provider')).toBeVisible();
    await secondProviderThread.getByRole('textbox', { name: 'Reply securely' }).fill('Synthetic answer from second provider');
    await secondProviderThread.getByRole('button', { name: 'Send message' }).click();
    await expect(directorThread.getByText('Synthetic answer from second provider')).toBeVisible({ timeout: 20000 });
    await expect(secondProviderPage.getByRole('button', { name: 'Browser Test Patient · Dr. Synthetic Provider', exact: true })).toHaveCount(0);
    await providerPage.getByRole('button', { name: 'Refresh inbox' }).click();
    await expect(providerPage.getByRole('button', { name: 'Browser Test Patient · '+secondProviderName, exact: true })).toHaveCount(0);


    // An email opened in a fresh tab has no tab-scoped auth state.
    await providerPage.close();
    const emailPage = await providerContext.newPage();
    await emailPage.goto(FRONTEND+'/Professional/Provider');
    await expect(emailPage.getByRole('heading',{name:/Provider Inbox/i})).toBeVisible({timeout:25000});
    await emailPage.getByRole('button',{name:/Browser Test Patient · Dr. Synthetic Provider/}).click();
    await expect(emailPage.getByText('Synthetic follow-up from Director')).toBeVisible();

    const reopenedBrowser = await browser.newContext({ storageState: await providerContext.storageState() });
    try {
      const reopenedPage = await reopenedBrowser.newPage();
      await reopenedPage.goto(FRONTEND+'/Professional/Provider');
      await expect(reopenedPage.getByRole('heading',{name:/Provider Inbox/i})).toBeVisible({timeout:25000});
      await reopenedPage.getByRole('button',{name:/Browser Test Patient · Dr. Synthetic Provider/}).click();
      await expect(reopenedPage.getByText('Synthetic follow-up from Director')).toBeVisible();
      // Copy the rotated cookie back only to simulate reopening the same browser profile.
      await providerContext.addCookies(await reopenedBrowser.cookies());
    } finally {
      await reopenedBrowser.close();
    }

    const otherDevice = await browser.newContext();
    try {
      const otherPage = await otherDevice.newPage();
      await otherPage.goto(FRONTEND+'/Professional/Provider');
      await expect(otherPage.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
      await otherPage.getByPlaceholder('you@example.com').fill(providerEmail);
      await otherPage.getByPlaceholder('Your password').fill(PW);
      await otherPage.getByRole('button',{name:/sign in/i}).click();
      await expect(otherPage.getByRole('heading',{name:/Provider Inbox/i})).toBeVisible();
      await otherPage.getByRole('button',{name:'Sign out',exact:true}).click();
      await expect(otherPage.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
    } finally {
      await otherDevice.close();
    }

    // Revocation immediately changes backend authority and clears data on refresh.
    sql("UPDATE hcn_provider_accounts SET status='revoked' WHERE provider_id="+q(provider)+";");
    await emailPage.close();
    const revokedPage = await providerContext.newPage();
    await revokedPage.goto(FRONTEND+'/Professional/Provider');
    await expect(revokedPage.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
    await expect(revokedPage.getByRole('region',{name:'Secure clinical conversation'})).toHaveCount(0);
  } finally {
    await directorContext.close();await providerContext.close();
    await secondProviderContext.close();
    if(org) {
      const uploadedPaths=sql("SELECT string_agg(d.storage_path,'|') FROM hcn_clinical_documents d "+
        "JOIN hcn_provider_thread_documents td ON td.document_id=d.id "+
        "JOIN hcn_provider_threads t ON t.id=td.thread_id WHERE t.organization_id="+q(org)+";");
      sql("DELETE FROM hcn_provider_thread_documents WHERE thread_id IN "+
        "(SELECT id FROM hcn_provider_threads WHERE organization_id="+q(org)+");"+
        "DELETE FROM hcn_clinical_documents WHERE organization_id="+q(org)+";");
      if(uploadedPaths) await createClient(BASE,SERVICE).storage.from('hcn-clinical-documents').remove(uploadedPaths.split('|'));
      sql("DELETE FROM hcn_provider_messages WHERE thread_id IN "+
        "(SELECT id FROM hcn_provider_threads WHERE organization_id="+q(org)+");"+
        "DELETE FROM hcn_provider_threads WHERE organization_id="+q(org)+";");
      sql("DELETE FROM hcn_provider_accounts WHERE organization_id="+q(org)+";");
      sql("DELETE FROM hcn_patient_provider_associations WHERE organization_id="+q(org)+";");
      sql("DELETE FROM hcn_healthcare_providers WHERE organization_id="+q(org)+";");
      sql("DELETE FROM covered_patient_memberships WHERE organization_id="+q(org)+";");
      sql("DELETE FROM organization_memberships WHERE organization_id="+q(org)+";");
      sql("DELETE FROM organization_licenses WHERE organization_id="+q(org)+";");
      sql("DELETE FROM organizations WHERE id="+q(org)+";");
    }
    if(patient)sql("DELETE FROM patients WHERE id="+q(patient)+";");
    for(const id of ids)await authDeleteUser(id);
  }
});
