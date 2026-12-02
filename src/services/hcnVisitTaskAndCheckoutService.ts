import { supabase } from '@/lib/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
const db = supabase as unknown as SupabaseClient;

export type TaskReceiptStatus = 'completed' | 'unable' | 'not_applicable';
export type VisitRequiredTask = {
  id:string;title:string;description:string|null;required:boolean;
  receipt_status:TaskReceiptStatus|null;
  receipt_note:string|null;receipt_recorded_at:string|null;
};
export type PatientTaskOption = { task_id:string;title:string;description:string|null };
export type CheckoutException = {
  id:string;visit_id:string;organization_id:string;patient_id:string;caregiver_id:string;
  kind:'urgent_safety'|'operational';
  status:'provisional'|'pending'|'approved'|'rejected';
  reason:string;requested_at:string;review_note:string|null;
};
export type Result<T> = {data:T|null;error:string|null};

export async function getCaregiverVisitTasks(visitId:string):Promise<Result<VisitRequiredTask[]>>{
  const {data,error}=await db.rpc('hcn_caregiver_get_visit_tasks',{p_visit:visitId});
  if(error||!data) return {data:null,error:error?.message||'Cannot verify the assigned visit tasks'};
  return {data:data as VisitRequiredTask[],error:null};
}
export async function recordCaregiverVisitTask(
  visitTaskId:string,status:TaskReceiptStatus,note:string,
):Promise<Result<boolean>>{
  const {data,error}=await db.rpc('hcn_caregiver_record_visit_task',{
    p_visit_task:visitTaskId,p_status:status,p_note:note||null,
  });
  return {data:error?null:data===true,error:error?.message??null};
}
export async function listDirectorPatientTasks(
  orgId:string,patientId:string,
):Promise<Result<PatientTaskOption[]>>{
  const {data,error}=await db.rpc('hcn_director_get_patient_tasks',{
    p_org:orgId,p_patient:patientId,
  });
  return {data:error?null:data as PatientTaskOption[],error:error?.message??null};
}
export async function assignDirectorVisitTask(visitId:string,taskId:string,required:boolean)
  :Promise<Result<string>>{
  const {data,error}=await db.rpc('hcn_director_assign_visit_task',{
    p_visit:visitId,p_task:taskId,p_required:required,
  });
  return {data:error?null:data as string,error:error?.message??null};
}
export async function requestCheckoutException(
  visitId:string,kind:CheckoutException['kind'],reason:string,
):Promise<Result<string>>{
  const {data,error}=await db.rpc('hcn_request_checkout_exception',{
    p_visit:visitId,p_kind:kind,p_reason:reason,
  });
  return {data:error?null:data as string,error:error?.message??null};
}
export async function emergencyCheckout(visitId:string,reason:string):Promise<Result<boolean>>{
  const {data,error}=await db.rpc('hcn_caregiver_emergency_checkout',{
    p_visit:visitId,p_reason:reason,
  });
  return {data:error?null:!!data&&data.status==='completed',error:error?.message??null};
}
export async function getCheckoutExceptions(orgId:string,patientId?:string)
  :Promise<Result<CheckoutException[]>>{
  let query=db.from('hcn_checkout_exceptions')
    .select('id,visit_id,organization_id,patient_id,caregiver_id,kind,status,reason,requested_at,review_note')
    .eq('organization_id',orgId)
    .order('requested_at',{ascending:false}).limit(100);
  if(patientId)query=query.eq('patient_id',patientId);
  const {data,error}=await query;
  if(error||data===null)return {data:null,error:error?.message||'Could not verify checkout exceptions'};
  return {data:data as CheckoutException[],error:null};
}
export async function directorReviewCheckoutException(
  exceptionId:string,approve:boolean,note:string,
):Promise<Result<boolean>>{
  const {data,error}=await db.rpc('hcn_director_review_checkout_exception',{
    p_exception:exceptionId,p_approve:approve,p_note:note,
  });
  return {data:error?null:data===true,error:error?.message??null};
}


export async function listDirectorVisitTaskAssignments(visitId:string)
  :Promise<Result<Array<{task_id:string;required:boolean}>>> {
  const {data,error}=await db.rpc('hcn_director_get_visit_task_assignments',{p_visit:visitId});
  return {data:error?null:data as Array<{task_id:string;required:boolean}>,
    error:error?.message??null};
}
