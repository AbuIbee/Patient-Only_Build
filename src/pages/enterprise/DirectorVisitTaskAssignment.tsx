import { useCallback, useEffect, useState } from 'react';
import { ClipboardCheck, RefreshCcw } from 'lucide-react';
import {
  assignDirectorVisitTask, listDirectorPatientTasks,
  listDirectorVisitTaskAssignments, type PatientTaskOption,
} from '@/services/hcnVisitTaskAndCheckoutService';

export default function DirectorVisitTaskAssignment({orgId,patientId,visitId}:{
  orgId:string;patientId:string;visitId:string;
}) {
  const [options,setOptions]=useState<PatientTaskOption[]|null>(null);
  const [assigned,setAssigned]=useState<string[]>([]);
  const [error,setError]=useState<string|null>(null);
  const [busy,setBusy]=useState<string|null>(null);
  const refresh=useCallback(async()=>{
    const [catalog,linked]=await Promise.all([
      listDirectorPatientTasks(orgId,patientId),
      listDirectorVisitTaskAssignments(visitId),
    ]);
    if(catalog.error||linked.error||!catalog.data||!linked.data){
      setError(catalog.error||linked.error||'Could not verify visit task assignments');
      return;
    }
    setError(null);setOptions(catalog.data);
    setAssigned(linked.data.map(t=>t.task_id));
  },[orgId,patientId,visitId]);
  useEffect(()=>{void refresh();},[refresh]);
  const assign=async(taskId:string)=>{
    if(busy)return;
    setBusy(taskId);setError(null);
    try {
      const r=await assignDirectorVisitTask(visitId,taskId,true);
      if(r.error){setError(r.error);return;}
      await refresh();
    }finally{setBusy(null);}
  };
  return <section aria-label="Director visit-specific task assignment"
    className="space-y-2 rounded-lg border border-ent-line bg-white p-3">
    <div className="flex items-center justify-between">
      <h4 className="flex items-center gap-2 text-sm font-bold">
        <ClipboardCheck size={16} aria-hidden="true"/> Assign required care tasks to this visit
      </h4>
      <button type="button" aria-label="Refresh visit task assignments" onClick={()=>{void refresh();}}
        className="min-h-10 rounded border border-ent-line px-3"><RefreshCcw size={15}/></button>
    </div>
    <p className="text-xs text-ent-muted">
      Tasks must exist in the patient care list. Assigning makes documentation of an
      outcome mandatory before ordinary caregiver checkout. Never treat missing evidence as completed care.
    </p>
    {error&&<p role="alert" className="text-xs text-ent-rust">{error}</p>}
    {options===null?<p className="text-xs">Loading authorized patient tasks…</p>:
      !options.length?<p className="text-xs text-ent-muted">No active patient tasks available. Create the care tasks before assigning them to a visit.</p>:
      <ul className="space-y-1">
        {options.map(task=><li key={task.task_id}
          className="flex flex-wrap items-center justify-between gap-2 rounded border border-ent-line p-2 text-sm">
          <span><strong>{task.title}</strong>{task.description&&
            <span className="block text-xs text-ent-muted">{task.description}</span>}</span>
          {assigned.includes(task.task_id)
            ? <span className="text-xs font-semibold text-ent-forest">Required task assigned</span>
            : <button type="button" disabled={busy!==null}
              onClick={()=>{void assign(task.task_id);}}
              className="min-h-10 rounded-lg border border-ent-bronze px-3 py-2 text-xs font-bold disabled:opacity-50">
              {busy===task.task_id?'Assigning…':'Require on this visit'}
            </button>}
        </li>)}
      </ul>}
  </section>;
}
