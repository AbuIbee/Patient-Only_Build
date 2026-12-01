import { supabase } from '@/lib/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
const db = supabase as unknown as SupabaseClient;
import { getCareEscalations, type CareEscalation } from './hcnCareOperationsService';

export type CaregiverVisitProblem = {
  id:string; organization_id:string; patient_id:string; visit_id:string;
  caregiver_id:string;kind:'running_late'|'cannot_attend'|'cannot_complete';
  reason:string;status:'open'|'acknowledged'|'resolved';
  created_at:string;acknowledged_at:string|null;resolved_at:string|null;
  resolution_note:string|null;
};
export type CaregiverScheduleChange = {
  id:string;visit_id:string;patient_id:string;organization_id:string;
  previous_caregiver_id:string|null;next_caregiver_id:string|null;
  previous_start:string|null;previous_end:string|null;
  next_start:string|null;next_end:string|null;
  previous_status:string;next_status:string;changed_at:string;acknowledged:boolean;
};
export type CaregiverOperationalSnapshot = {
  problems:CaregiverVisitProblem[];
  scheduleChanges:CaregiverScheduleChange[];
  escalations:CareEscalation[];
};
export type Result<T> = {data:T|null;error:string|null};

async function verifiedUser():Promise<Result<string>> {
  const {data,error}=await supabase.auth.getUser();
  return data.user?.id&&!error ? {data:data.user.id,error:null}
    : {data:null,error:error?.message||'Cannot verify caregiver identity'};
}

export async function submitVisitProblem(visitId:string,kind:CaregiverVisitProblem['kind'],
  reason:string):Promise<Result<string>> {
  if(reason.trim().length<10)return {data:null,error:'Provide at least 10 characters describing the problem.'};
  const {data,error}=await db.rpc('hcn_caregiver_report_visit_problem',{
    p_visit:visitId,p_kind:kind,p_reason:reason.trim(),
  });
  return {data:error?null:data as string,error:error?.message??null};
}

export async function acknowledgeScheduleChange(changeId:string):Promise<Result<boolean>> {
  const {data,error}=await db.rpc('hcn_caregiver_acknowledge_schedule_change',{p_change:changeId});
  return {data:error?null:data===true,error:error?.message??null};
}

export async function loadCaregiverOperationalSnapshot(
  orgId:string,
):Promise<Result<CaregiverOperationalSnapshot>> {
  const user=await verifiedUser();
  if(!user.data)return {data:null,error:user.error};
  const [problems,changes,escalations]=await Promise.all([
    db.from('hcn_caregiver_visit_problems')
      .select('id,organization_id,patient_id,visit_id,caregiver_id,kind,reason,status,created_at,acknowledged_at,resolved_at,resolution_note')
      .eq('organization_id',orgId).eq('caregiver_id',user.data)
      .order('created_at',{ascending:false}).limit(50),
    db.from('hcn_caregiver_schedule_changes')
      .select('id,visit_id,patient_id,organization_id,previous_caregiver_id,next_caregiver_id,previous_start,previous_end,next_start,next_end,previous_status,next_status,changed_at')
      .eq('organization_id',orgId)
      .or('previous_caregiver_id.eq.'+user.data+',next_caregiver_id.eq.'+user.data)
      .order('changed_at',{ascending:false}).limit(100),
    getCareEscalations(orgId),
  ]);
  const error=problems.error?.message||changes.error?.message||escalations.error;
  if(error||!problems.data||!changes.data||!escalations.data)
    return {data:null,error:error||'Some caregiver operational statuses were not returned.'};
  if(problems.data.length===50||changes.data.length===100)
    return {data:null,error:'More than the verified alert limit; complete queue unavailable. Contact your Director.'};
  const ids=changes.data.map(c=>c.id);
  let acknowledged=new Set<string>();
  if(ids.length){
    const {data:receipts,error:receiptsError}=await db.from('hcn_caregiver_schedule_change_receipts')
      .select('change_id').eq('user_id',user.data).in('change_id',ids);
    if(receiptsError||receipts===null)
      return {data:null,error:receiptsError?.message||'Schedule acknowledgments could not be confirmed'};
    acknowledged=new Set(receipts.map(r=>r.change_id));
  }
  return {data:{
    problems:problems.data as CaregiverVisitProblem[],
    scheduleChanges:changes.data.map(c=>({...c,acknowledged:acknowledged.has(c.id)})) as CaregiverScheduleChange[],
    escalations:escalations.data.filter(e=>e.createdBy===user.data),
  },error:null};
}

export type CaregiverTravelDestination = {
  address:string;patientsName?:string;
};
export async function getVisitTravelDestination(orgId:string,patientId:string)
  :Promise<Result<CaregiverTravelDestination>> {
  const {data,error}=await db.from('hcn_patient_information')
    .select('street_address,apartment_unit,city,state,postal_code')
    .eq('organization_id',orgId).eq('patient_id',patientId)
    .order('updated_at',{ascending:false}).limit(1).maybeSingle();
  if(error)return {data:null,error:error.message};
  if(!data?.street_address||!data.city||!data.state)
    return {data:null,error:'A complete patient address has not been recorded. Confirm it with your Director.'};
  const address=[data.street_address,data.apartment_unit,data.city,data.state,data.postal_code]
    .filter(Boolean).join(', ');
  return {data:{address},error:null};
}
