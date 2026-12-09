// Real browser + GoTrue + PostgREST on explicitly configured disposable stack only.
// Verifies the entire caregiver assistance lifecycle and preserved homepage layout.
import { test, expect } from '@playwright/test';
import { authSignUp, authDeleteUser, sql } from './integration/_runtime';

const BASE=process.env.MMA_E2E_FRONTEND_BASE;
const READY=Boolean(BASE && process.env.MMA_TEST_API_BASE && process.env.MMA_TEST_DB_CONTAINER);
const PASSWORD='HcnSafetyE2e9!';

async function seed(){
  const stamp=Date.now();
  const directorEmail='safety-director-'+stamp+'@local.test';
  const caregiverEmail='safety-caregiver-'+stamp+'@local.test';
  const directorId=await authSignUp(directorEmail,PASSWORD);
  const caregiverId=await authSignUp(caregiverEmail,PASSWORD);
  sql("UPDATE profiles SET must_change_password=false,provisioning_status='complete' "+
    "WHERE id IN ('"+directorId+"','"+caregiverId+"');");
  const orgId=sql("INSERT INTO organizations(name,package_type,created_by) VALUES("+
    "'Safety UI "+stamp+"','integrated_care','"+directorId+"') RETURNING id;");
  const patientId=sql("INSERT INTO patients(first_name,last_name,preferred_name,address,location) VALUES("+
    "'Fictional','Safety','Fictional Safety Patient','100 Test Lane','Fictional') RETURNING id;");
  sql("INSERT INTO organization_licenses(organization_id,licensed_seats,covered_patient_capacity,annual_license_fee,status,license_number) "+
    "VALUES('"+orgId+"',10,10,399,'active','SAFETY-"+stamp+"');"+
    "INSERT INTO organization_memberships(organization_id,user_id,org_role,status) VALUES "+
    "('"+orgId+"','"+directorId+"','director','active'),"+
    "('"+orgId+"','"+caregiverId+"','caregiver','active');"+
    "INSERT INTO covered_patient_memberships(organization_id,patient_id,status,created_by) "+
    "VALUES('"+orgId+"','"+patientId+"','active','"+directorId+"');"+
    "INSERT INTO staff_patient_assignments(organization_id,user_id,patient_id,org_role,is_active,assigned_by) "+
    "VALUES('"+orgId+"','"+caregiverId+"','"+patientId+"','caregiver',true,'"+directorId+"');");
  return {directorEmail,caregiverEmail,directorId,caregiverId,orgId,patientId};
}
async function cleanup(c:Awaited<ReturnType<typeof seed>>){
  const q=(value:string)=>"'"+value+"'";
  sql("DELETE FROM hcn_caregiver_assistance_events WHERE alert_id IN "+
      "(SELECT id FROM hcn_caregiver_assistance_alerts WHERE organization_id="+q(c.orgId)+");"+
      "DELETE FROM hcn_caregiver_assistance_alerts WHERE organization_id="+q(c.orgId)+";"+
      "DELETE FROM staff_patient_assignments WHERE organization_id="+q(c.orgId)+";"+
      "DELETE FROM covered_patient_memberships WHERE organization_id="+q(c.orgId)+";"+
      "DELETE FROM organization_memberships WHERE organization_id="+q(c.orgId)+";"+
      "DELETE FROM organization_licenses WHERE organization_id="+q(c.orgId)+";"+
      "DELETE FROM organizations WHERE id="+q(c.orgId)+";"+
      "DELETE FROM patients WHERE id="+q(c.patientId)+";");
  await authDeleteUser(c.caregiverId);
  await authDeleteUser(c.directorId);
}
test('caregiver assistance reaches top of original Director attention queue, with audited contact and resolution',async({browser})=>{
  test.skip(!READY,'Requires disposable Supabase and frontend server, never hosted data');
  const ctx=await seed();
  const caregiver=await browser.newPage();
  const director=await browser.newPage();
  try {
    await caregiver.goto(BASE+'/Professional',{waitUntil:'domcontentloaded'});
    await caregiver.getByPlaceholder('you@example.com').fill(ctx.caregiverEmail);
    await caregiver.getByPlaceholder('Your password').fill(PASSWORD);
    await caregiver.getByRole('button',{name:/sign in/i}).click();
    await expect(caregiver.getByRole('heading',{name:'What do you need to do next?'}))
      .toBeVisible({timeout:30000});
    await expect(caregiver.getByText('Need help from your Director?')).toBeVisible();
    await caregiver.getByRole('button',{name:'Request assistance'}).click();
    const request=caregiver.getByRole('dialog',{name:'Request Director assistance'});
    await expect(request).toBeVisible();
    await request.getByRole('textbox',{name:'What help is needed?'}).fill(
      'Fictional caregiver requests assistance with an assigned patient, no actual emergency.');
    await request.getByRole('button',{name:'Send assistance request to Director'}).click();
    await expect(request).toBeHidden({timeout:15000});
    await expect(caregiver.getByText(/Director acknowledgment pending/)).toBeVisible({timeout:15000});

    await director.goto(BASE+'/Professional/Admin',{waitUntil:'domcontentloaded'});
    await director.getByPlaceholder('you@example.com').fill(ctx.directorEmail);
    await director.getByPlaceholder('Your password').fill(PASSWORD);
    await director.getByRole('button',{name:/sign in/i}).click();
    await expect(director.getByRole('heading',{name:'Director Quick Actions'})).toBeVisible({timeout:30000});
    await expect(director.getByRole('heading',{name:'Needs Your Attention'})).toBeVisible();
    await expect(director.getByRole('heading',{name:'Recent Staff Activity'})).toBeVisible();
    await expect(director.getByRole('heading',{name:'Live Caregiver Status'})).toBeVisible();
    await expect(director.getByRole('heading',{name:'Next 48 Hours Coverage'})).toBeVisible();
    await expect(director.getByRole('heading',{name:'Director Operational Command Center'})).toHaveCount(0);

    let assistance=director.getByRole('button',{name:/Caregiver needs assistance · open/});
    await expect(assistance).toBeVisible({timeout:30000});
    await assistance.click();
    let details=director.getByRole('dialog',{name:'Caregiver assistance — action required'});
    await details.getByRole('button',{name:'Acknowledge request'}).click();
    await expect(details).toBeHidden({timeout:15000});
    assistance=director.getByRole('button',{name:/Caregiver needs assistance · acknowledged/});
    await expect(assistance).toBeVisible({timeout:15000});
    await assistance.click();
    details=director.getByRole('dialog',{name:'Caregiver assistance — action required'});
    await details.getByRole('combobox',{name:'Contact method'}).selectOption('phone');
    await details.getByRole('textbox',{name:/Record the contact/}).fill(
      'Fictional phone contact with assigned caregiver confirmed.');
    await details.getByRole('button',{name:'Record contact with caregiver'}).click();
    await expect(details).toBeHidden({timeout:15000});
    assistance=director.getByRole('button',{name:/Caregiver needs assistance · in contact/});
    await expect(assistance).toBeVisible({timeout:15000});
    await assistance.click();
    details=director.getByRole('dialog',{name:'Caregiver assistance — action required'});
    await details.getByRole('textbox',{name:/Resolution notes/}).fill(
      'Fictional staff contact completed and requested assistance resolved.');
    await details.getByRole('button',{name:'Resolve request with audit note'}).click();
    await expect(details).toBeHidden({timeout:15000});
    await expect(director.getByRole('button',{name:/Caregiver needs assistance/})).toHaveCount(0);
    expect(sql("SELECT count(*) FROM hcn_caregiver_assistance_events e JOIN "+
      "hcn_caregiver_assistance_alerts a ON a.id=e.alert_id WHERE a.organization_id='"+
      ctx.orgId+"';")).toBe('4');
  } finally {
    await caregiver.close();
    await director.close();
    await cleanup(ctx);
  }
});

test('first-hour public entry and authenticated guided launch require verified matching care records', async ({browser}) => {
  test.skip(!READY, 'Requires disposable Supabase and frontend server, never hosted data');
  test.setTimeout(120_000);
  const ctx = await seed();
  const director = await browser.newPage();
  const caregiver = await browser.newPage();
  try {
    await director.setViewportSize({width:390,height:844});
    await director.goto(BASE+'/', {waitUntil:'domcontentloaded'});
    await expect(director.getByRole('heading', {name:/Know who is providing care/})).toBeVisible();
    await director.getByRole('link', {name:/Explore your first hour of value/}).click();
    await expect(director.getByRole('heading', {name:'Your first hour of value'})).toBeVisible();
    for (const width of [320, 360, 390, 412, 540, 768]) {
      await director.setViewportSize({width,height:844});
      const layout = await director.evaluate(() => {
        const hero = document.querySelector('main h1')!.getBoundingClientRect();
        const firstHour = document.querySelector('#first-hour-heading')!.getBoundingClientRect();
        const offices = document.querySelector('#offices h2')!.getBoundingClientRect();
        const header = document.querySelector('header nav')!.getBoundingClientRect();
        return {width: window.innerWidth, scroll: document.documentElement.scrollWidth,
          hero: hero.left, firstHour: firstHour.left, offices: offices.left, headerRight: header.right};
      });
      expect(layout.scroll, 'page overflow at '+width).toBeLessThanOrEqual(layout.width);
      expect(Math.abs(layout.hero-layout.firstHour), 'hero / guided launch alignment at '+width).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.hero-layout.offices), 'hero / offices alignment at '+width).toBeLessThanOrEqual(1);
      expect(layout.headerRight, 'header controls at '+width).toBeLessThanOrEqual(layout.width);
    }
    await expect(director.getByTestId('first-hour-guided-launch')).toHaveCount(0);
    await director.setViewportSize({width:1280,height:900});
    await director.goto(BASE+'/Professional/Admin', {waitUntil:'domcontentloaded'});
    await director.getByPlaceholder('you@example.com').fill(ctx.directorEmail);
    await director.getByPlaceholder('Your password').fill(PASSWORD);
    await director.getByRole('button',{name:/sign in/i}).click();
    await director.getByRole('button',{name:'Start guided launch'}).click({timeout:30000});
    const wizard=director.getByTestId('first-hour-guided-launch');
    await expect(wizard.getByText('1. Confirm workspace — verified')).toBeVisible({timeout:30000});
    await expect(wizard.getByRole('button',{name:'Confirm overview reviewed'})).toBeDisabled();
    await wizard.getByLabel('Covered patient').selectOption(ctx.patientId);
    await wizard.getByLabel('Active caregiver').selectOption(ctx.caregiverId);
    await expect(wizard.getByText(/assignment verified/)).toBeVisible();
    await expect(wizard.getByRole('button',{name:'Confirm overview reviewed'})).toBeDisabled();
    await wizard.getByRole('button',{name:'Open employee schedule'}).click();
    const schedule=director.getByRole('region',{name:'Director create schedule'});
    await expect(schedule).toBeVisible({timeout:30000});
    const patientControl = schedule.getByRole('combobox',{name:'Patient',exact:true});
    await expect(patientControl).toBeVisible({timeout:15000});
    await patientControl.selectOption(ctx.patientId,{timeout:15000});
    await expect(patientControl).toHaveValue(ctx.patientId);
    const tomorrow = await director.evaluate(() => {
      const d = new Date(); d.setDate(d.getDate()+1);
      return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
    });
    await schedule.getByLabel('First visit date').fill(tomorrow);
    await schedule.getByLabel('Start time').fill('10:00');
    await schedule.getByLabel('End time').fill('11:00');
    const eligibleCaregiver = schedule.getByRole('checkbox');
    await expect(eligibleCaregiver).toHaveCount(1,{timeout:15000});
    await eligibleCaregiver.check({timeout:15000});
    const saveVisit = schedule.getByRole('button',{name:'Schedule 1 visit',exact:true});
    await expect(saveVisit).toBeEnabled({timeout:15000});
    await saveVisit.click();
    await expect.poll(() => sql("SELECT count(*) FROM caregiver_visits WHERE organization_id='"+ctx.orgId+"' AND patient_id='"+ctx.patientId+"' AND caregiver_id='"+ctx.caregiverId+"' AND status='scheduled';")).toBe('1');
    await wizard.getByRole('button',{name:'Refresh verification'}).click();
    await expect(wizard.getByText(/matching visit verified/)).toBeVisible({timeout:30000});
    await wizard.getByRole('button',{name:'Return to Director overview'}).click();
    await expect(wizard.getByRole('button',{name:'Confirm overview reviewed'})).toBeEnabled({timeout:30000});
    await wizard.getByRole('button',{name:'Confirm overview reviewed'}).click();
    await expect(wizard.getByText(/Guided launch complete:/)).toBeVisible();
    await wizard.getByLabel('Active caregiver').selectOption('');
    await expect(wizard.getByText(/Guided launch complete:/)).toHaveCount(0);
    await expect(wizard.getByRole('button',{name:'Confirm overview reviewed'})).toBeDisabled();
    await caregiver.goto(BASE+'/Professional/Caregiver',{waitUntil:'domcontentloaded'});
    await caregiver.getByPlaceholder('you@example.com').fill(ctx.caregiverEmail);
    await caregiver.getByPlaceholder('Your password').fill(PASSWORD);
    await caregiver.getByRole('button',{name:/sign in/i}).click();
    await expect(caregiver.getByRole('heading',{name:'What do you need to do next?'})).toBeVisible({timeout:30000});
    await expect(caregiver.getByRole('button',{name:'Start guided launch'})).toHaveCount(0);
    await expect(caregiver.getByTestId('first-hour-guided-launch')).toHaveCount(0);
  } finally {
    try {
      await Promise.allSettled([director.close(), caregiver.close()]);
    } finally {
      sql("DELETE FROM caregiver_visits WHERE organization_id='"+ctx.orgId+"';");
      await cleanup(ctx);
    }
  }
});
