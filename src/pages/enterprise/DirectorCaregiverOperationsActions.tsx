import { useState } from 'react';
import { AlertTriangle, ChevronRight, ShieldAlert } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import type { CaregiverVisitProblem } from '@/services/hcnCaregiverOperationalUpdates';
import type { CheckoutException } from '@/services/hcnVisitTaskAndCheckoutService';
import { directorActionCaregiverVisitProblem } from '@/services/hcnDirectorSafetyService';
import { directorReviewCheckoutException } from '@/services/hcnVisitTaskAndCheckoutService';

const label='min-h-10 rounded-lg border border-ent-line bg-white px-3 py-2 text-xs font-semibold disabled:opacity-50';

export function DirectorVisitProblemActions({problem,caregiverName,patientName,onUpdated,onOpenVisit}:{
  problem:CaregiverVisitProblem;
  caregiverName:string;patientName:string;
  onUpdated:()=>void;onOpenVisit:(id:string)=>void;
}) {
  const [open,setOpen]=useState(false);
  const [note,setNote]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const act=async(action:'acknowledge'|'resolve')=>{
    setBusy(true);setError(null);
    try{
      const r=await directorActionCaregiverVisitProblem(problem.id,action,note);
      if(r.error){setError(r.error);return;}
      setOpen(false);setNote('');onUpdated();
    }finally{setBusy(false);}
  };
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger className="flex w-full items-start gap-2 rounded-lg border-l-4 border-red-700 bg-red-50 p-3 text-left hover:bg-red-100">
      <AlertTriangle size={18} className="mt-1 shrink-0 text-red-800" aria-hidden="true"/>
      <span className="min-w-0 flex-1 text-sm">
        <strong>Caregiver {problem.kind.replaceAll('_',' ')} · {problem.status}</strong>
        <span className="block text-xs">{caregiverName} · {patientName} · {new Date(problem.created_at).toLocaleString()}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true"/>
    </DialogTrigger>
    <DialogContent>
      <DialogTitle>Immediate visit coverage decision</DialogTitle>
      <DialogDescription>Visit {problem.visit_id.slice(0,8)} · {patientName} · {caregiverName}</DialogDescription>
      <p className="whitespace-pre-wrap rounded-lg bg-ent-pale p-3 text-sm">{problem.reason}</p>
      <p className="text-xs text-ent-muted">A report does not cancel the visit or automatically assign replacement care.</p>
      <button type="button" className={label} onClick={()=>{setOpen(false);onOpenVisit(problem.visit_id);}}>
        Open exact scheduled visit and arrange coverage
      </button>
      {problem.status==='acknowledged'&&<label className="block text-sm font-semibold">
        Document resolution and follow-up (minimum 10 characters)
        <textarea value={note} maxLength={2000} rows={3}
          onChange={e=>setNote(e.target.value)}
          className="mt-1 block w-full rounded border border-ent-line p-2"/>
      </label>}
      {error&&<p role="alert" className="text-sm text-ent-rust">{error}</p>}
      {problem.status==='open'&&<button type="button" className={label} disabled={busy}
        onClick={()=>{void act('acknowledge');}}>Acknowledge caregiver visit report</button>}
      {problem.status==='acknowledged'&&<button type="button" className={label}
        disabled={busy||note.trim().length<10}
        onClick={()=>{void act('resolve');}}>Record Director coverage resolution</button>}
    </DialogContent>
  </Dialog>;
}

export function DirectorCheckoutExceptionActions({exception,patientName,onUpdated,onOpenVisit}:{
  exception:CheckoutException;patientName:string;onUpdated:()=>void;onOpenVisit:(id:string)=>void;
}) {
  const [open,setOpen]=useState(false);
  const [note,setNote]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const act=async(approve:boolean)=>{
    setBusy(true);setError(null);
    try{
      const r=await directorReviewCheckoutException(exception.id,approve,note.trim());
      if(r.error){setError(r.error);return;}
      setOpen(false);setNote('');onUpdated();
    }finally{setBusy(false);}
  };
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger className="flex w-full items-start gap-2 rounded-lg border-l-4 border-amber-700 bg-amber-50 p-3 text-left hover:bg-amber-100">
      <ShieldAlert size={18} className="mt-1 shrink-0 text-amber-900" aria-hidden="true"/>
      <span className="min-w-0 flex-1 text-sm">
        <strong>{exception.kind==='urgent_safety'?'Urgent safety checkout exception':'Documentation exception'} · {exception.status}</strong>
        <span className="block text-xs">{patientName} · Visit {exception.visit_id.slice(0,8)} · {new Date(exception.requested_at).toLocaleString()}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true"/>
    </DialogTrigger>
    <DialogContent>
      <DialogTitle>Director review of exceptional checkout</DialogTitle>
      <DialogDescription>
        {patientName} · {exception.kind.replaceAll('_',' ')} · {exception.status}
      </DialogDescription>
      <p className="whitespace-pre-wrap rounded-lg bg-ent-pale p-3 text-sm">{exception.reason}</p>
      <p className="text-sm text-ent-rust">
        Do not assume task completion, medication delivery or documentation accuracy.
        Emergency checkout may already have occurred and cannot be undone by rejecting the exception.
      </p>
      <button type="button" className={label} onClick={()=>{setOpen(false);onOpenVisit(exception.visit_id);}}>
        Inspect the exact visit and arrange follow-up
      </button>
      <label className="block text-sm font-semibold">Director review note (minimum 10 characters)
        <textarea value={note} onChange={e=>setNote(e.target.value)}
          maxLength={2000} rows={3} className="mt-1 block w-full rounded border border-ent-line p-2"/>
      </label>
      {error&&<p role="alert" className="text-sm text-ent-rust">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={label} disabled={busy||note.trim().length<10}
          onClick={()=>{void act(true);}}>Approve documented exception</button>
        <button type="button" className={label} disabled={busy||note.trim().length<10}
          onClick={()=>{void act(false);}}>Reject / flag for correction</button>
      </div>
    </DialogContent>
  </Dialog>;
}
