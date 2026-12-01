import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateDraftPassphrase } from '../../src/services/hcnProtectedCheckoutDraft';

function source(path:string):string {
  return readFileSync(resolve(process.cwd(),path),'utf8');
}
const root='src/pages/enterprise/';
const migration=(name:string)=>source('supabase/migrations/'+name);

describe('HCN caregiver ten operational capabilities — engineering release invariants',()=>{
  it('1: caregiver SOS remains part of existing current visit, Director triages within one attention queue',()=>{
    const caregiver=source(root+'EnterpriseCaregiverDashboard.tsx');
    const director=source(root+'DirectorCommandCenter.tsx');
    expect(caregiver).toContain('<CaregiverAssistanceAction');
    expect(director).toContain('DirectorAssistanceActions');
    expect(director).toContain("category: 'assistance'");
  });
  it('2: check-in precedes explicit review (never unconditionally acknowledged before check-in)',()=>{
    const visit=source(root+'CaregiverPatientVisit.tsx');
    expect(visit).toContain("await startCaregiverVisit(visit.id)");
    expect(visit).not.toContain("await acknowledgePrevisit(visit.id");
    expect(visit).toContain("visit.status === 'in_progress' && <CaregiverCheckinReview");
    expect(visit).toContain("className={actionClass}"); // preserves existing check-in/action buttons
    const sql=migration('20261130191000_hcn_caregiver_checkin_review.sql');
    expect(sql).toContain("v_visit.status<>'in_progress'");
    expect(sql).toContain('hcn_acknowledge_checkin_review');
    expect(sql).toContain('hcn_get_checkin_review');
    expect(sql).toContain("Current licensed caregiver assignment required");
    const reviewer=source(root+'CaregiverCheckinReview.tsx');
    for(const label of ['Critical patient safety snapshot','Patient instructions and care plan','Medications','Unreviewed incoming handoffs','Required update acknowledgments']){
      expect(reviewer).toContain(label);
    }
    expect(reviewer).toContain('review.pendingHandoffs.map');
  });
  it('2/5: medication, allergy, patient-safety and current-care-plan changes invalidate checkout receipt',()=>{
    const sql=migration('20261130201000_hcn_postcheckin_safety_freshness.sql');
    expect(sql).toContain('hcn_is_checkin_safety_current');
    expect(sql).toContain('public.patient_allergies');
    expect(sql).toContain('public.patient_care_plans');
    expect(sql).toContain('safety_response_instructions');
    expect(sql).toContain("ALTER FUNCTION public.hcn_get_checkin_review(uuid) RENAME TO");
    expect(sql).toContain('hcn_is_previsit_current');
    expect(sql).toContain('hcn_checkin_review_versions ENABLE ROW LEVEL SECURITY');
  });
  it('3: offline drafts require a strong passphrase; persist AES-GCM encrypted contents, never plaintext',()=>{
    expect(validateDraftPassphrase('short')).toMatch(/12 characters/);
    expect(validateDraftPassphrase('different-strong-passphrase')).toBeNull();
    const offline=source('src/services/hcnProtectedCheckoutDraft.ts');
    expect(offline).toContain("name:'AES-GCM'");
    expect(offline).toContain("name:'PBKDF2'");
    expect(offline).toContain('iterations:ITERATIONS');
    expect(offline).toContain('ciphertext:encodeBase64(ciphertext)');
    expect(offline).not.toContain('localStorage.setItem');
    const screen=source(root+'CaregiverOfflineCheckoutDraft.tsx');
    expect(screen).toContain('Saved encrypted on this device only. Not sent to Haneen.');
    expect(screen).toContain('Restore encrypted draft');
    expect(screen).toContain('Delete local draft');
  });
  it('4/7: actual visit problems, old/new schedule history and receipt are server-audited',()=>{
    const sql=migration('20261130193000_hcn_caregiver_visit_problems_and_schedule_changes.sql');
    expect(sql).toContain('hcn_caregiver_report_visit_problem');
    expect(sql).toContain('hcn_director_action_visit_problem');
    expect(sql).toContain('hcn_capture_visit_schedule_change_trg');
    expect(sql).toContain('OLD.scheduled_start IS DISTINCT FROM NEW.scheduled_start');
    expect(sql).toContain('hcn_caregiver_acknowledge_schedule_change');
    expect(sql).toContain('hcn_caregiver_schedule_changes ENABLE ROW LEVEL SECURITY');
    const caregiver=source(root+'CaregiverResponseTracker.tsx');
    expect(caregiver).toContain('Schedule changes awaiting acknowledgment');
    expect(caregiver).toContain('Caregiver response status verified');
  });
  it('6: Director assigns exact required task; caregiver reports unable with reason and immutable evidence',()=>{
    const sql=migration('20261130200000_hcn_visit_task_evidence_and_checkout_exceptions.sql');
    expect(sql).toContain('hcn_director_assign_visit_task');
    expect(sql).toContain('hcn_caregiver_record_visit_task');
    expect(sql).toContain('hcn_visit_task_receipt_events');
    expect(sql).toContain('Document each required visit task before checkout');
    expect(source(root+'DirectorScheduleCalendar.tsx')).toContain('<DirectorVisitTaskAssignment');
    expect(source(root+'CaregiverPatientVisit.tsx')).toContain('<CaregiverVisitTasks');
  });
  it('8: escalation response tracker uses real escalation states, not placeholder statistics',()=>{
    const tracker=source(root+'CaregiverResponseTracker.tsx');
    expect(tracker).toContain('Response status of your care escalations');
    expect(tracker).toContain('e.directorNote');
    expect(tracker).toContain('e.clinicalNote');
    expect(tracker).toContain('e.resolutionNote');
    expect(source(root+'EnterpriseCaregiverDashboard.tsx')).toContain('<CaregiverResponseTracker');
  });
  it('9: directions use verified patient addresses and do not invent ETA',()=>{
    const screen=source(root+'CaregiverTravelReadiness.tsx');
    expect(screen).toContain('Open directions');
    expect(screen).toContain('Travel time is not estimated in Haneen.');
    expect(screen).toContain("encodeURIComponent(address)");
    expect(source(root+'EnterpriseCaregiverDashboard.tsx')).toContain('<CaregiverTravelReadiness');
  });
  it('10: ordinary checkout requires review plus assigned tasks; emergency never claims performed care',()=>{
    const visit=source(root+'CaregiverPatientVisit.tsx');
    expect(visit).toContain('reviewCurrent && tasksComplete');
    expect(visit).toContain('<CaregiverCheckoutExceptions');
    const sql=migration('20261130200000_hcn_visit_task_evidence_and_checkout_exceptions.sql');
    expect(sql).toContain('hcn_caregiver_emergency_checkout');
    expect(sql).toContain('documentation and required task completion not verified');
    expect(sql).toContain('hcn_director_review_checkout_exception');
    expect(sql).toContain('hcn_checkout_exceptions ENABLE ROW LEVEL SECURITY');
  });
  it('all updates retain existing Caregiver and Director homepage structure',()=>{
    const caregiver=source(root+'EnterpriseCaregiverDashboard.tsx');
    // Only compare rendered panel headings. Free-form comments mention these
    // labels before the actual JSX and must not influence the layout test.
    const headers=[
      '<h2 className="font-bold text-ent-ink">What do you need to do next?</h2>',
      '<h2 className="hcn-caregiver-panel-title">Current or next visit</h2>',
      '<h2 className="hcn-caregiver-panel-title">Needs your attention</h2>',
      '<h2 className="hcn-caregiver-panel-title">Care communications</h2>',
    ];
    const positions=headers.map(header=>caregiver.indexOf(header));
    expect(positions.every(position=>position>=0)).toBe(true);
    for(let i=1;i<positions.length;i++)expect(positions[i-1]).toBeLessThan(positions[i]);
    const director=source(root+'OrganizationDirectorDashboard.tsx');
    expect(director.indexOf('Needs Your Attention')).toBeLessThan(director.indexOf('Recent Staff Activity'));
  });
});
