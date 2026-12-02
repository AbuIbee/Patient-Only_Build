import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ClipboardCheck } from 'lucide-react';
import {
  getCaregiverVisitTasks, recordCaregiverVisitTask, type TaskReceiptStatus,
  type VisitRequiredTask,
} from '@/services/hcnVisitTaskAndCheckoutService';

const choices=[
  {value:'completed',label:'Completed'},
  {value:'unable',label:'Unable to complete'},
  {value:'not_applicable',label:'Not applicable to this visit'},
] as const;

export default function CaregiverVisitTasks({visitId,onComplete}:{
  visitId:string;onComplete:(complete:boolean)=>void;
}) {
  const cb=useRef(onComplete);cb.current=onComplete;
  const [tasks,setTasks]=useState<VisitRequiredTask[]|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [outcomes,setOutcomes]=useState<Record<string,TaskReceiptStatus>>({});
  const [notes,setNotes]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState<string|null>(null);
  const load=useCallback(async()=>{
    const result=await getCaregiverVisitTasks(visitId);
    if(!result.data) {
      setError(result.error||'Could not confirm tasks');
      cb.current(false);
      return;
    }
    setError(null);setTasks(result.data);
    cb.current(result.data.filter(t=>t.required).every(t=>t.receipt_status!==null));
  },[visitId]);
  useEffect(()=>{
    let active=true;
    void load();
    const refresh=()=>{if(active&&document.visibilityState==='visible')void load();};
    document.addEventListener('visibilitychange',refresh);
    return()=>{active=false;document.removeEventListener('visibilitychange',refresh);};
  },[load]);
  const save=async(task:VisitRequiredTask)=>{
    const status=outcomes[task.id];
    const note=notes[task.id]||'';
    if(!status||busy)return;
    setBusy(task.id);setError(null);
    try {
      const result=await recordCaregiverVisitTask(task.id,status,note);
      if(result.error){setError('Task was NOT saved: '+result.error);return;}
      await load();
    } finally {setBusy(null);}
  };
  const outstanding=tasks?.filter(t=>t.required&&!t.receipt_status)??[];
  return <section aria-label="Visit-specific care tasks"
    className="space-y-3 rounded-xl border border-ent-line bg-white p-4">
    <h3 className="flex items-center gap-2 font-bold text-ent-ink">
      <ClipboardCheck size={18} aria-hidden="true"/> Care tasks for this visit
    </h3>
    {error&&<p role="alert" className="text-sm text-ent-rust">{error}. Do not infer missing tasks are completed.</p>}
    {tasks===null?<p role="status" className="text-sm">Checking assigned tasks…</p>
      :tasks.length===0?<p className="text-sm text-ent-muted">
        No visit-specific tasks have been assigned. This does not replace the patient's care plan or routine instructions.
      </p>:<>
        <p className="text-sm">
          {outstanding.length===0
            ? <span className="font-semibold text-ent-forest">Every required task has a recorded outcome.</span>
            : <span className="font-semibold text-ent-rust">
              {outstanding.length} required task(s) need an outcome before ordinary checkout.
            </span>}
        </p>
        {tasks.map(task=><div key={task.id}
          className="space-y-2 rounded-lg border border-ent-line bg-ent-pale p-3">
          <p className="text-sm font-semibold">{task.title}
            {task.required&&<span className="ml-2 text-xs text-ent-rust">Required</span>}
          </p>
          {task.description&&<p className="text-xs">{task.description}</p>}
          {task.receipt_status
            ? <p className="flex items-center gap-2 text-xs font-semibold text-ent-forest">
              <CheckCircle2 size={15} aria-hidden="true"/>
              Recorded: {task.receipt_status.replaceAll('_',' ')}
              {task.receipt_recorded_at?' · '+new Date(task.receipt_recorded_at).toLocaleString():''}
            </p>
            : <p className="text-xs text-ent-rust">Not yet recorded</p>}
          <label className="block text-xs font-semibold">Outcome
            <select value={outcomes[task.id]??''}
              onChange={e=>setOutcomes(prev=>({...prev,[task.id]:e.target.value as TaskReceiptStatus}))}
              className="mt-1 block min-h-10 w-full rounded border border-ent-line bg-white px-2">
              <option value="">Select outcome</option>
              {choices.map(c=><option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </label>
          <label className="block text-xs font-semibold">Supporting note
            <textarea rows={2} value={notes[task.id]??''} maxLength={2000}
              onChange={e=>setNotes(prev=>({...prev,[task.id]:e.target.value}))}
              placeholder="Required when unable or not applicable; explain the reason."
              className="mt-1 block w-full rounded border border-ent-line bg-white p-2"/>
          </label>
          <button type="button"
            disabled={busy!==null||!outcomes[task.id]||
              (outcomes[task.id]!=='completed'&&(notes[task.id]??'').trim().length<10)}
            onClick={()=>{void save(task);}}
            className="min-h-10 rounded-lg border border-ent-bronze bg-white px-3 py-2 text-xs font-bold disabled:opacity-50">
            {busy===task.id?'Saving…':'Record task outcome'}
          </button>
        </div>)}
      </>}
  </section>;
}
