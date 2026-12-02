import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import type { CaregiverVisit } from '@/services/enterpriseCaregiverWorkToolsService';
import {
  emergencyCheckout, getCheckoutExceptions, requestCheckoutException,
  type CheckoutException,
} from '@/services/hcnVisitTaskAndCheckoutService';

export default function CaregiverCheckoutExceptions({ visit, onExceptionalApproval, onEmergencyCompleted }: {
  visit:CaregiverVisit;
  onExceptionalApproval:(approved:boolean)=>void;
  onEmergencyCompleted:()=>void;
}) {
  const callback=useRef(onExceptionalApproval);callback.current=onExceptionalApproval;
  const [events,setEvents]=useState<CheckoutException[]>([]);
  const [reason,setReason]=useState('');
  const [kind,setKind]=useState<'urgent_safety'|'operational'>('operational');
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [success,setSuccess]=useState<string|null>(null);
  const refresh=useCallback(async()=>{
    const r=await getCheckoutExceptions(visit.organizationId,visit.patientId);
    if(r.error||!r.data) {setError(r.error||'Cannot verify exception status');callback.current(false);return;}
    const forVisit=r.data.filter(e=>e.visit_id===visit.id);
    setEvents(forVisit);
    setError(null);
    callback.current(forVisit.some(e=>e.status==='approved'));
  },[visit.organizationId,visit.patientId,visit.id]);
  useEffect(()=>{void refresh();},[refresh]);
  const act=async()=>{
    if(reason.trim().length<30||busy)return;
    setBusy(true);setError(null);setSuccess(null);
    try {
      if(kind==='urgent_safety'){
        const r=await emergencyCheckout(visit.id,reason.trim());
        if(r.error||!r.data) {
          setError(r.error||'Emergency checkout could not be verified; reopen the visit to confirm its status.');
          return;
        }
        setSuccess('Emergency checkout recorded for Director review. Incomplete care and tasks remain explicitly flagged.');
        onEmergencyCompleted();
        return;
      }
      const r=await requestCheckoutException(visit.id,'operational',reason.trim());
      if(r.error){setError(r.error);return;}
      setSuccess('Operational exception requested. Ordinary checkout remains blocked until Director approval.');
      setReason('');setOpen(false);await refresh();
    }finally{setBusy(false);}
  };
  if(visit.status!=='in_progress')return null;
  return <section aria-label="Exceptional checkout handling"
    className="space-y-2 rounded-lg border border-ent-line bg-white p-3">
    <button type="button" onClick={()=>setOpen(v=>!v)}
      className="flex min-h-10 items-center gap-2 text-sm font-semibold text-ent-rust">
      <ShieldAlert size={18} aria-hidden="true"/> Cannot complete normal checkout? Record an exception
    </button>
    {error&&<p role="alert" className="text-xs text-ent-rust">{error}</p>}
    {success&&<p role="status" className="text-xs font-semibold text-ent-forest">{success}</p>}
    {events.map(e=><p key={e.id} className="text-xs text-ent-muted">
      {e.kind.replaceAll('_',' ')} exception · {e.status}
      {e.review_note?' · Director: '+e.review_note:''}
    </p>)}
    {open&&<div className="space-y-3">
      <p className="text-sm text-ent-text">
        For immediate danger, follow the emergency protocol first. This form is not emergency dispatch.
        Urgent safety checkout creates a provisional exception and flags unfinished care
        for mandatory Director review; it never records unperformed tasks as complete.
      </p>
      <label className="block text-sm font-semibold">Exception type
        <select value={kind} onChange={e=>setKind(e.target.value as typeof kind)}
          className="mt-1 block min-h-10 w-full rounded border border-ent-line bg-white px-2">
          <option value="operational">Request Director approval for a documentation exception</option>
          <option value="urgent_safety">Urgent safety — record emergency departure now</option>
        </select>
      </label>
      <label className="block text-sm font-semibold">Describe what happened and what remains incomplete
        <textarea value={reason} onChange={e=>setReason(e.target.value)} rows={4}
          maxLength={2000} className="mt-1 block w-full rounded border border-ent-line p-2"
          placeholder="At least 30 characters; describe action, unfinished care, and handoff needs."/>
      </label>
      <button type="button" disabled={busy||reason.trim().length<30}
        onClick={()=>{void act();}}
        className="min-h-11 rounded-lg border border-red-700 bg-red-50 px-4 py-2 text-sm font-bold text-red-900 disabled:opacity-50">
        <AlertTriangle size={16} className="mr-1 inline" aria-hidden="true"/>
        {busy?'Recording…':kind==='urgent_safety'
          ?'Record urgent safety checkout and alert Director'
          :'Request Director exception review'}
      </button>
    </div>}
  </section>;
}
