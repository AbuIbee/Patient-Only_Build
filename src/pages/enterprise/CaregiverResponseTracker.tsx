import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ClipboardCheck } from 'lucide-react';
import {
  acknowledgeScheduleChange, loadCaregiverOperationalSnapshot,
  type CaregiverOperationalSnapshot,
} from '@/services/hcnCaregiverOperationalUpdates';

const format=(date:string|null)=>date?new Date(date).toLocaleString():'Time not recorded';

export default function CaregiverResponseTracker({ orgId, onOpenEscalations, onOutstandingCount }: {
  orgId:string;onOpenEscalations:(recordId:string)=>void;onOutstandingCount?:(count:number)=>void;
}) {
  const [snapshot,setSnapshot]=useState<CaregiverOperationalSnapshot|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [busy,setBusy]=useState<string|null>(null);
  const [lastUpdated,setLastUpdated]=useState<string|null>(null);
  const countCallback=useRef(onOutstandingCount);
  countCallback.current=onOutstandingCount;
  const refresh=useCallback(async()=>{
    const result=await loadCaregiverOperationalSnapshot(orgId);
    if(result.error||!result.data){setError(result.error||'Unable to verify statuses');return;}
    setSnapshot(result.data);setError(null);setLastUpdated(new Date().toISOString());
    countCallback.current?.(result.data.scheduleChanges.filter(c=>!c.acknowledged).length+
      result.data.problems.filter(p=>p.status!=='resolved').length+
      result.data.escalations.filter(e=>e.status!=='resolved').length);
  },[orgId]);
  useEffect(()=>{
    let active=true;
    const update=()=>{if(active && document.visibilityState==='visible')void refresh();};
    void refresh();
    const timer=window.setInterval(update,60_000);
    window.addEventListener('focus',update);
    document.addEventListener('visibilitychange',update);
    return()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',update);
      document.removeEventListener('visibilitychange',update);};
  },[refresh]);
  const confirm=async(id:string)=>{
    setBusy(id);setError(null);
    try{
      const result=await acknowledgeScheduleChange(id);
      if(result.error){setError(result.error);return;}
      await refresh();
    }finally{setBusy(null);}
  };
  const changes=snapshot?.scheduleChanges.filter(c=>!c.acknowledged)??[];
  const problems=snapshot?.problems.filter(p=>p.status!=='resolved')??[];
  const escalations=snapshot?.escalations??[];
  return <div className="space-y-3" aria-label="Caregiver operational responses and shift changes">
    {error&&<p role="alert" className="text-sm text-ent-rust">
      Some operational responses could not be verified: {error}. Do not assume there are no pending items.
    </p>}
    {lastUpdated&&<p className="text-[11px] text-ent-muted">
      Caregiver response status verified {format(lastUpdated)}
    </p>}
    {changes.length>0&&<section className="space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-bold text-ent-ink">
        <AlertTriangle size={17} className="text-ent-rust" aria-hidden="true"/>
        Schedule changes awaiting acknowledgment ({changes.length})
      </h3>
      {changes.slice(0,20).map(c=><div key={c.id}
        className="space-y-2 rounded-lg border-l-4 border-ent-rust bg-ent-pale p-3">
        <p className="text-sm font-semibold">Visit {c.visit_id.slice(0,8)} · {c.next_status.replaceAll('_',' ')}</p>
        <p className="text-xs">Previous: {format(c.previous_start)} – {format(c.previous_end)}</p>
        <p className="text-xs">Updated: {format(c.next_start)} – {format(c.next_end)}</p>
        {c.previous_caregiver_id!==c.next_caregiver_id&&
          <p className="text-xs font-semibold">Caregiver assignment changed. Check your current schedule.</p>}
        <p className="text-xs text-ent-muted">Recorded {format(c.changed_at)}</p>
        <button type="button" disabled={busy!==null} onClick={()=>{void confirm(c.id);}}
          className="min-h-10 rounded-lg border border-ent-bronze bg-white px-3 py-2 text-xs font-bold disabled:opacity-50">
          <ClipboardCheck size={14} className="mr-1 inline" aria-hidden="true" />
          {busy===c.id?'Recording…':'Acknowledge schedule change'}
        </button>
      </div>)}
      {changes.length>20&&<p className="text-sm text-ent-rust">
        {changes.length-20} additional changes pending — contact your Director if the list is too long.
      </p>}
    </section>}
    {problems.length>0&&<section className="space-y-2">
      <h3 className="text-sm font-bold text-ent-ink">Your reported visit coverage issues</h3>
      {problems.slice(0,10).map(p=><details key={p.id}
        className="rounded-lg border border-ent-line bg-white p-3 text-sm">
        <summary className="cursor-pointer font-semibold">
          {p.kind.replaceAll('_',' ')} · {p.status} · {format(p.created_at)}
        </summary>
        <p className="mt-2 whitespace-pre-wrap">{p.reason}</p>
        {p.acknowledged_at&&<p>Director acknowledged {format(p.acknowledged_at)}</p>}
        {p.resolution_note&&<p>Director resolution: {p.resolution_note}</p>}
        <p className="text-xs text-ent-muted">Visit {p.visit_id.slice(0,8)}</p>
      </details>)}
    </section>}
    {escalations.length>0&&<section className="space-y-2">
      <h3 className="text-sm font-bold text-ent-ink">Response status of your care escalations</h3>
      {escalations.slice(0,10).map(e=><details key={e.id}
        className="rounded-lg border border-ent-line bg-white p-3 text-sm">
        <summary className="cursor-pointer font-semibold">
          {e.urgency==='urgent'?<AlertTriangle size={15} className="mr-1 inline text-ent-rust"/>:
            e.status==='resolved'?<CheckCircle2 size={15} className="mr-1 inline text-ent-forest"/>:null}
          {e.status.replaceAll('_',' ')} · {format(e.createdAt)}
        </summary>
        <p className="mt-2 whitespace-pre-wrap">Your report: {e.reason}</p>
        {e.directorNote&&<p>Director response: {e.directorNote}</p>}
        {e.clinicalNote&&<p>Clinical review: {e.clinicalNote}</p>}
        {e.resolutionNote&&<p>Recorded resolution: {e.resolutionNote}</p>}
        <p className="text-xs text-ent-muted">Original report: {e.id.slice(0,8)}</p>
        <button type="button" onClick={()=>onOpenEscalations(e.id)}
          className="min-h-10 text-xs font-semibold text-ent-forest hover:underline">
          Open this exact care escalation report
        </button>
      </details>)}

    </section>}
    {snapshot&&!changes.length&&!problems.length&&!escalations.some(e=>e.status!=='resolved')&&
      <p className="text-xs text-ent-muted">No outstanding schedule changes, coverage reports or care escalations.</p>}
  </div>;
}
