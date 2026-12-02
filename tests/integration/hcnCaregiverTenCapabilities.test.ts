// Real PostgREST/GoTrue + PostgreSQL; test runner requires a DISPOSABLE local stack.
// Fails closed when target is absent through tests/integration/_runtime.
import { randomUUID, randomBytes } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { authSignUp, authDeleteUser, login, rpc, http, sql } from './_runtime';

const org=randomUUID(),secondOrg=randomUUID(),stamp=randomUUID();
const pw=randomBytes(24).toString('hex');
const ids:Record<string,string>={},tokens:Record<string,string>={};
const q=(s:string)=>"'"+s.replaceAll("'","''")+"'";
let visit='',safetyVisit='',scheduledVisit='',task='',assignedTask='',absence='';
const groups=['patient_updates','care_plan','medications','healthcare_contacts','handoffs'];
const attestation='I reviewed the available records and understand that this acknowledgment does not authorize clinical decisions.';
async function review(visitId:string,token:string) {
  const [status,snapshot]=await rpc('hcn_get_checkin_review',{p_visit_id:visitId},token);
  const version=status===200&&(snapshot as {reviewToken?:string}|null)?.reviewToken
    || '00000000000000000000000000000000';
  return rpc('hcn_acknowledge_checkin_review',{
    p_visit_id:visitId,p_sections:groups,p_handoff_ids:[],p_attestation:attestation,
    p_review_token:version,
  },token);
}
const invalid=(status:number)=>expect([400,401,403,404,409]).toContain(status);
const count=(table:string,where:string)=>sql('SELECT count(*) FROM public.'+table+' WHERE '+where+';');

describe('HCN Caregiver ten-capability implementation — real authorization and lifecycle',()=>{
  beforeAll(async()=>{
    for(const role of ['director','caregiver','outsider','patient']) {
      const email='hcn-cg-ten-'+role+'-'+stamp+'@example.invalid';
      ids[role]=await authSignUp(email,pw);tokens[role]=await login(email,pw);
    }
    const everybody=Object.values(ids).map(q).join(',');
    sql("UPDATE public.profiles SET must_change_password=false,provisioning_status='complete' WHERE id IN ("+everybody+");"+
      "INSERT INTO public.organizations(id,name,package_type,created_by) VALUES"+
      "("+q(org)+",'Caregiver Ten Synthetic "+stamp+"','integrated_care',"+q(ids.director)+"),"+
      "("+q(secondOrg)+",'Caregiver Ten Foreign "+stamp+"','integrated_care',"+q(ids.outsider)+");"+
      "INSERT INTO public.organization_licenses(organization_id,status,license_number) VALUES"+
      "("+q(org)+",'active',"+q('TEN-'+stamp)+"),"+
      "("+q(secondOrg)+",'active',"+q('FOREIGN-TEN-'+stamp)+");"+
      "INSERT INTO public.organization_memberships(organization_id,user_id,org_role,status) VALUES"+
      "("+q(org)+","+q(ids.director)+",'director','active'),"+
      "("+q(org)+","+q(ids.caregiver)+",'caregiver','active'),"+
      "("+q(secondOrg)+","+q(ids.outsider)+",'director','active');"+
      "INSERT INTO public.patients(id,first_name,last_name) VALUES"+
      "("+q(ids.patient)+",'Fictional','Caregiver');"+
      "INSERT INTO public.covered_patient_memberships(organization_id,patient_id,status) VALUES"+
      "("+q(org)+","+q(ids.patient)+",'active');"+
      "INSERT INTO public.staff_patient_assignments(organization_id,user_id,patient_id,org_role,is_active) VALUES"+
      "("+q(org)+","+q(ids.caregiver)+","+q(ids.patient)+",'caregiver',true);");
    visit=sql("INSERT INTO public.caregiver_visits(organization_id,patient_id,caregiver_id,scheduled_start,scheduled_end)"+
      " VALUES("+q(org)+","+q(ids.patient)+","+q(ids.caregiver)+",now(),now()+interval '1 hour') RETURNING id;");
  });
  afterAll(async()=>{
    try {
      const where="organization_id="+q(org);
      sql("DELETE FROM public.hcn_visit_task_receipt_events WHERE visit_task_id IN"+
        "(SELECT id FROM public.hcn_visit_required_tasks WHERE "+where+");"+
        "DELETE FROM public.hcn_visit_task_receipts WHERE visit_task_id IN"+
        "(SELECT id FROM public.hcn_visit_required_tasks WHERE "+where+");"+
        "DELETE FROM public.hcn_visit_required_tasks WHERE "+where+";"+
        "DELETE FROM public.hcn_checkout_exception_events WHERE exception_id IN"+
        "(SELECT id FROM public.hcn_checkout_exceptions WHERE "+where+");"+
        "DELETE FROM public.hcn_checkout_exceptions WHERE "+where+";"+
        "DELETE FROM public.hcn_caregiver_visit_problem_events WHERE problem_id IN"+
        "(SELECT id FROM public.hcn_caregiver_visit_problems WHERE "+where+");"+
        "DELETE FROM public.hcn_caregiver_visit_problems WHERE "+where+";"+
        "DELETE FROM public.hcn_caregiver_schedule_change_receipts WHERE change_id IN"+
        "(SELECT id FROM public.hcn_caregiver_schedule_changes WHERE "+where+");"+
        "DELETE FROM public.hcn_caregiver_schedule_changes WHERE "+where+";"+
        "DELETE FROM public.hcn_checkin_review_versions WHERE visit_id IN"+
        "(SELECT id FROM public.caregiver_visits WHERE "+where+");"+
        "DELETE FROM public.hcn_director_visit_actions WHERE "+where+";"+
        "DELETE FROM public.hcn_previsit_acknowledgments WHERE "+where+";"+
        "DELETE FROM public.caregiver_visits WHERE "+where+";"+
        "DELETE FROM public.tasks WHERE patient_id="+q(ids.patient)+";"+
        "DELETE FROM public.patient_allergies WHERE patient_id="+q(ids.patient)+";"+
        "DELETE FROM public.staff_patient_assignments WHERE "+where+";"+
        "DELETE FROM public.covered_patient_memberships WHERE "+where+";"+
        "DELETE FROM public.organization_memberships WHERE organization_id IN ("+q(org)+","+q(secondOrg)+");"+
        "DELETE FROM public.organization_licenses WHERE organization_id IN ("+q(org)+","+q(secondOrg)+");"+
        "DELETE FROM public.organizations WHERE id IN ("+q(org)+","+q(secondOrg)+");"+
        "DELETE FROM public.patients WHERE id="+q(ids.patient)+";");
    } finally {
      for(const id of Object.values(ids)) await authDeleteUser(id);
    }
  });
  it('refuses pre-check-in acknowledgment and foreign check-in, but allows assigned caregiver to check in first',async()=>{
    invalid((await review(visit,tokens.caregiver))[0]);
    invalid((await rpc('start_caregiver_visit',{p_visit_id:visit},tokens.outsider))[0]);
    const [status,body]=await rpc('start_caregiver_visit',{p_visit_id:visit},tokens.caregiver);
    expect(status,JSON.stringify(body)).toBe(200);
    expect((body as {status:string}).status).toBe('in_progress');
    const [snapshotStatus,snapshot]=await rpc('hcn_get_checkin_review',{p_visit_id:visit},tokens.caregiver);
    expect(snapshotStatus).toBe(200);
    expect(snapshot).toMatchObject({visitId:visit,patientId:ids.patient,current:false});
    invalid((await rpc('hcn_get_checkin_review',{p_visit_id:visit},tokens.outsider))[0]);
    const departure=sql('SELECT actual_start::text FROM public.caregiver_visits WHERE id='+q(visit));
    const [premature]=await rpc('end_caregiver_visit',{
      p_visit_id:visit,p_visit_notes:'Fictional documentation was not reviewed yet.',
      p_actual_end:departure,p_checklist:{
        medication:'not_applicable',bloodPressure:'not_applicable',meal:'not_applicable',
      },
    },tokens.caregiver);
    invalid(premature);
  });
  it('requires actual post-check-in acknowledgment and invalidates safety if allergy records change',async()=>{
    invalid((await review(visit,tokens.outsider))[0]);
    expect((await review(visit,tokens.caregiver))[0]).toBe(200);
    const [beforeStatus,before]=await rpc('hcn_get_checkin_review',{p_visit_id:visit},tokens.caregiver);
    expect(beforeStatus).toBe(200);expect((before as {current:boolean}).current).toBe(true);
    const previousToken=(before as {reviewToken:string}).reviewToken;
    sql("INSERT INTO public.patient_allergies(patient_id,author_id,allergen,reaction) VALUES("+
      q(ids.patient)+","+q(ids.caregiver)+",'Synthetic shellfish sensitivity','Fictional test concern');");
    const [afterStatus,after]=await rpc('hcn_get_checkin_review',{p_visit_id:visit},tokens.caregiver);
    expect(afterStatus).toBe(200);
    expect((after as {current:boolean}).current).toBe(false);
    const [staleAck]=await rpc('hcn_acknowledge_checkin_review',{
      p_visit_id:visit,p_sections:groups,p_handoff_ids:[],
      p_attestation:attestation,p_review_token:previousToken,
    },tokens.caregiver);
    invalid(staleAck);
    expect(count('hcn_checkin_review_versions','visit_id='+q(visit))).toBe('1');
    const departure=sql('SELECT actual_start::text FROM public.caregiver_visits WHERE id='+q(visit));
    invalid((await rpc('end_caregiver_visit',{
      p_visit_id:visit,p_visit_notes:'Attempt against newly changed safety record',
      p_actual_end:departure,p_checklist:{
        medication:'not_applicable',bloodPressure:'not_applicable',meal:'not_applicable',
      },
    },tokens.caregiver))[0]);
    expect((await review(visit,tokens.caregiver))[0]).toBe(200);
  });
  it('requires real visit-specific task outcome, tracks inability reason and audits updates',async()=>{
    task=sql("INSERT INTO public.tasks(patient_id,title,status,is_active,organization_id) VALUES("+
      q(ids.patient)+",'Fictional hydration review','pending',true,"+q(org)+") RETURNING id;");
    invalid((await rpc('hcn_director_assign_visit_task',{
      p_visit:visit,p_task:task,p_required:true,
    },tokens.outsider))[0]);
    const [assigned,id]=await rpc('hcn_director_assign_visit_task',{
      p_visit:visit,p_task:task,p_required:true,
    },tokens.director);
    expect(assigned).toBe(200);assignedTask=String(id);
    const [readStatus,rows]=await rpc('hcn_caregiver_get_visit_tasks',{p_visit:visit},tokens.caregiver);
    expect(readStatus).toBe(200);
    expect((rows as Array<{id:string}>).map(r=>r.id)).toContain(assignedTask);
    invalid((await rpc('hcn_caregiver_get_visit_tasks',{p_visit:visit},tokens.outsider))[0]);
    invalid((await rpc('hcn_caregiver_record_visit_task',{
      p_visit_task:assignedTask,p_status:'unable',p_note:'short',
    },tokens.caregiver))[0]);
    expect(await rpc('hcn_caregiver_record_visit_task',{
      p_visit_task:assignedTask,p_status:'unable',p_note:'Fictional supply could not be located',
    },tokens.caregiver)).toEqual([200,true]);
    expect(count('hcn_visit_task_receipt_events','visit_task_id='+q(assignedTask))).toBe('1');
    invalid((await rpc('hcn_caregiver_record_visit_task',{
      p_visit_task:assignedTask,p_status:'completed',p_note:null,
    },tokens.outsider))[0]);
  });
  it('permits checkout with current post-checkin review and required task evidence, never duplicate completion',async()=>{
    const departure=sql('SELECT actual_start::text FROM public.caregiver_visits WHERE id='+q(visit));
    const args={p_visit_id:visit,p_visit_notes:'Fictional care completed, task recorded as unable.',
      p_actual_end:departure,p_checklist:{
        medication:'not_applicable',bloodPressure:'not_applicable',meal:'not_applicable',
      }};
    expect((await rpc('end_caregiver_visit',args,tokens.caregiver))[0]).toBe(200);
    expect(sql('SELECT status FROM public.caregiver_visits WHERE id='+q(visit))).toBe('completed');
    invalid((await rpc('end_caregiver_visit',args,tokens.caregiver))[0]);
  });
  it('records reported lateness/cannot-attend without auto-cancel, sends Director review and audits schedule change receipt',async()=>{
    scheduledVisit=sql("INSERT INTO public.caregiver_visits(organization_id,patient_id,caregiver_id,scheduled_start,scheduled_end)"+
      "VALUES("+q(org)+","+q(ids.patient)+","+q(ids.caregiver)+","+
      "now()+interval '2 hours',now()+interval '3 hours') RETURNING id;");
    invalid((await rpc('hcn_caregiver_report_visit_problem',{
      p_visit:scheduledVisit,p_kind:'cannot_attend',p_reason:'Outsider tries to report someone else away',
    },tokens.outsider))[0]);
    const [reported,id]=await rpc('hcn_caregiver_report_visit_problem',{
      p_visit:scheduledVisit,p_kind:'cannot_attend',
      p_reason:'Fictional caregiver cannot attend the assigned visit',
    },tokens.caregiver);
    expect(reported).toBe(200);absence=String(id);
    expect(sql('SELECT status FROM public.caregiver_visits WHERE id='+q(scheduledVisit))).toBe('scheduled');
    expect(await rpc('hcn_director_action_visit_problem',{
      p_problem:absence,p_action:'acknowledge',
    },tokens.director)).toEqual([200,'acknowledge']);
    expect(await rpc('hcn_director_action_visit_problem',{
      p_problem:absence,p_action:'resolve',p_note:'Director arranged backup synthetic coverage',
    },tokens.director)).toEqual([200,'resolve']);
    expect((await rpc('hcn_director_cancel_scheduled_visit',{
      p_visit:scheduledVisit,p_reason:'Synthetic absence requires correction to staffing',
    },tokens.director))[0]).toBe(200);
    const changes=sql('SELECT id FROM public.hcn_caregiver_schedule_changes WHERE visit_id='+q(scheduledVisit)+' LIMIT 1');
    expect(changes).toBeTruthy();
    expect(await rpc('hcn_caregiver_acknowledge_schedule_change',{
      p_change:changes,
    },tokens.caregiver)).toEqual([200,true]);
    invalid((await rpc('hcn_caregiver_acknowledge_schedule_change',{p_change:changes},tokens.outsider))[0]);
  });
  it('urgent departure never fabricates completed tasks and requires authenticated Director aftercare review',async()=>{
    safetyVisit=sql("INSERT INTO public.caregiver_visits(organization_id,patient_id,caregiver_id,scheduled_start,scheduled_end)"+
      "VALUES("+q(org)+","+q(ids.patient)+","+q(ids.caregiver)+",now(),now()+interval '1 hour') RETURNING id;");
    expect((await rpc('start_caregiver_visit',{p_visit_id:safetyVisit},tokens.caregiver))[0]).toBe(200);
    // A regular authenticated caregiver must not forge a provisional
    // emergency bypass token via the ordinary exception-request RPC.
    invalid((await rpc('hcn_request_checkout_exception',{
      p_visit:safetyVisit,p_kind:'urgent_safety',
      p_reason:'Fictional urgent exception attempted without completing departure',
    },tokens.caregiver))[0]);
    expect(count('hcn_checkout_exceptions','visit_id='+q(safetyVisit))).toBe('0');
    invalid((await rpc('hcn_caregiver_emergency_checkout',{
      p_visit:safetyVisit,p_reason:'Outsider should not be allowed to close this active visit',
    },tokens.outsider))[0]);
    const [exitStatus,exitRow]=await rpc('hcn_caregiver_emergency_checkout',{
      p_visit:safetyVisit,p_reason:'Synthetic urgent safety issue requires immediate patient protection',
    },tokens.caregiver);
    expect(exitStatus,JSON.stringify(exitRow)).toBe(200);
    expect((exitRow as {status:string}).status).toBe('completed');
    expect(sql('SELECT visit_notes FROM public.caregiver_visits WHERE id='+q(safetyVisit)))
      .toContain('documentation and required task completion not verified');
    const exception=sql('SELECT id FROM public.hcn_checkout_exceptions WHERE visit_id='+q(safetyVisit));
    expect(sql('SELECT status FROM public.hcn_checkout_exceptions WHERE id='+q(exception))).toBe('provisional');
    invalid((await rpc('hcn_director_review_checkout_exception',{
      p_exception:exception,p_approve:true,p_note:'Forged outside review',
    },tokens.outsider))[0]);
    expect(await rpc('hcn_director_review_checkout_exception',{
      p_exception:exception,p_approve:true,p_note:'Synthetic follow-up confirmed all outstanding care needs',
    },tokens.director)).toEqual([200,true]);
    expect(count('hcn_checkout_exception_events','exception_id='+q(exception))).toBe('3');
  });
  it('rejects revoked caregiver and inactive-license operations even with previously issued tokens',async()=>{
    sql('UPDATE public.staff_patient_assignments SET is_active=false WHERE organization_id='+q(org)+
      ' AND user_id='+q(ids.caregiver));
    invalid((await rpc('hcn_caregiver_report_visit_problem',{
      p_visit:scheduledVisit,p_kind:'running_late',p_reason:'Revoked assignment remains denied',
    },tokens.caregiver))[0]);
    const changeId=sql('SELECT id FROM public.hcn_caregiver_schedule_changes WHERE visit_id='+q(scheduledVisit)+' LIMIT 1');
    invalid((await rpc('hcn_caregiver_acknowledge_schedule_change',{
      p_change:changeId,
    },tokens.caregiver))[0]);
    const [changeReadStatus,visible]=await http('GET',
      '/rest/v1/hcn_caregiver_schedule_changes?id=eq.'+changeId+'&select=id',
      undefined,tokens.caregiver);
    expect(changeReadStatus).toBe(200);
    expect(visible).toEqual([]);
    sql('UPDATE public.staff_patient_assignments SET is_active=true WHERE organization_id='+q(org)+
      ' AND user_id='+q(ids.caregiver)+';'+
      'UPDATE public.organization_licenses SET status='+q('expired')+' WHERE organization_id='+q(org));
    invalid((await rpc('hcn_caregiver_get_visit_tasks',{p_visit:visit},tokens.caregiver))[0]);
    invalid((await rpc('hcn_director_assign_visit_task',{
      p_visit:scheduledVisit,p_task:task,p_required:true,
    },tokens.director))[0]);
  });
});
