import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CaregiverVisit } from '@/services/enterpriseCaregiverWorkToolsService';
import { submitVisitProblem, type CaregiverVisitProblem } from '@/services/hcnCaregiverOperationalUpdates';

export default function CaregiverVisitProblemAction({ visit, onReported }: {
  visit:CaregiverVisit;onReported?:()=>void;
}) {
  const [open,setOpen]=useState(false);
  const [kind,setKind]=useState<CaregiverVisitProblem['kind']>('running_late');
  const [reason,setReason]=useState('');
  const [saving,setSaving]=useState(false);
  const [status,setStatus]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  if(visit.status!=='scheduled' && visit.status!=='in_progress')return null;
  const submit=async()=>{
    if(saving||reason.trim().length<10)return;
    setSaving(true);setError(null);setStatus(null);
    try {
      const result=await submitVisitProblem(visit.id,kind,reason);
      if(result.error) {
        setError('Not sent to the Director: '+result.error+'. Your text remains in this tab.');
        return;
      }
      setStatus('Report recorded for Director coverage review. This does not automatically cancel your visit.');
      setReason('');setOpen(false);
      onReported?.();
    }finally{setSaving(false);}
  };
  return <section aria-label="Report visit delay or absence" className="space-y-2">
    <button type="button" className="min-h-10 rounded-lg border border-ent-rust px-3 py-2 text-sm font-semibold text-ent-rust"
      onClick={()=>setOpen(v=>!v)}>
      <AlertTriangle size={16} className="mr-1 inline" aria-hidden="true" />
      Running late / cannot attend / cannot complete
    </button>
    {status&&<p role="status" className="text-xs font-semibold text-ent-forest">{status}</p>}
    {error&&<p role="alert" className="text-xs text-ent-rust">{error}</p>}
    {open&&<div className="space-y-2 rounded-lg border border-ent-line bg-white p-3">
      <p className="text-sm text-ent-muted">
        Reporting creates an auditable Director coverage alert. The visit is still scheduled
        until the Director changes it. For immediate danger, use your office emergency protocol.
      </p>
      <label className="block text-sm font-semibold">Report type
        <select value={kind} onChange={e=>setKind(e.target.value as CaregiverVisitProblem['kind'])}
          className="mt-1 block min-h-10 w-full rounded border border-ent-line bg-white px-2">
          <option value="running_late">Running late</option>
          {visit.status==='scheduled'&&<option value="cannot_attend">Cannot attend</option>}
          <option value="cannot_complete">Cannot complete visit</option>
        </select>
      </label>
      <label className="block text-sm font-semibold">What happened, and what help is required?
        <textarea value={reason} maxLength={2000} rows={3} onChange={e=>setReason(e.target.value)}
          className="mt-1 block w-full rounded border border-ent-line bg-white p-2" />
      </label>
      <button type="button" disabled={saving||reason.trim().length<10} onClick={()=>{void submit();}}
        className="min-h-11 rounded-lg bg-ent-rust px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {saving?'Sending…':'Send visit issue to Director'}
      </button>
    </div>}
  </section>;
}
