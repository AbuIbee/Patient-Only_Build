import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCcw } from 'lucide-react';
import { acknowledgeCheckinReview, getCheckinReview, type CheckinReview } from '@/services/hcnCaregiverCheckinService';

const SECTIONS = [
  { id:'patient_updates', label:'Patient instructions, recent notes and changes' },
  { id:'care_plan', label:'Care plan, tasks and permitted care' },
  { id:'medications', label:'Medication list and reported changes' },
  { id:'healthcare_contacts', label:'Safety precautions, emergency plan and contacts' },
  { id:'handoffs', label:'Incoming shift handoffs and pending tasks' },
] as const;

const display = (v:string|null|undefined,fallback='Not recorded') => v?.trim() || fallback;
const box = 'rounded-lg border border-ent-line bg-white p-3 space-y-1';

export default function CaregiverCheckinReview({ visitId, onVerified }: {
  visitId:string; onVerified:(current:boolean)=>void;
}) {
  const callback = useRef(onVerified);
  callback.current = onVerified;
  const [review,setReview]=useState<CheckinReview|null>(null);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [sections,setSections]=useState<string[]>([]);
  const [handoffs,setHandoffs]=useState<string[]>([]);
  const load=useCallback(async()=>{
    setLoading(true);
    const result=await getCheckinReview(visitId);
    if(!result.data) {
      setReview(null);setError(result.error||'Cannot confirm patient updates');
      callback.current(false);
    } else {
      setReview(result.data);setError(null);
      setSections([]);setHandoffs([]);
      callback.current(result.data.current);
    }
    setLoading(false);
  },[visitId]);
  useEffect(()=>{
    let active=true;
    void load();
    const refetch=()=>{ if(active && document.visibilityState==='visible') void load(); };
    document.addEventListener('visibilitychange',refetch);
    return ()=>{active=false;document.removeEventListener('visibilitychange',refetch);};
  },[load]);

  const required=review?.pendingHandoffs.map(h=>h.id)??[];
  const complete=SECTIONS.every(s=>sections.includes(s.id)) &&
    required.every(id=>handoffs.includes(id));
  const acknowledge=async()=>{
    if(!complete||saving||!review)return;
    setSaving(true);setError(null);
    try {
      const result=await acknowledgeCheckinReview(visitId,required,review.reviewToken);
      if(result.error){setError(result.error);callback.current(false);return;}
      await load();
    }finally{setSaving(false);}
  };

  return <section aria-label="Upon check-in patient update review"
    className="space-y-3 rounded-xl border-2 border-ent-bronze bg-ent-pale p-4">
    <div className="flex items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-bold text-ent-ink">
        <AlertTriangle size={18} aria-hidden="true"/> Upon check-in: patient updates and safety
      </h3>
      <button type="button" onClick={()=>{void load();}} disabled={loading||saving}
        aria-label="Refresh patient review" className="min-h-10 rounded border bg-white px-3 disabled:opacity-50">
        <RefreshCcw size={16} aria-hidden="true"/>
      </button>
    </div>
    {loading&&<p role="status" className="text-sm">Checking patient updates…</p>}
    {error&&<p role="alert" className="text-sm font-semibold text-ent-rust">
      Review cannot be confirmed: {error}. Do not assume the records were acknowledged.
    </p>}
    {review&&!loading&&<>
      {review.current
        ? <p role="status" className="flex items-center gap-2 text-sm font-semibold text-ent-forest">
          <CheckCircle2 size={17} aria-hidden="true"/> Current patient updates acknowledged
        </p>
        : <p role="alert" className="text-sm font-semibold text-ent-rust">
          Check-in is confirmed. Read the relevant changes and acknowledge the sections below.
          Ordinary checkout requires a current review.
        </p>}
      <p className="text-xs text-ent-muted">
        {review.lastReviewedAt
          ? 'Previous review: '+new Date(review.lastReviewedAt).toLocaleString()+'; changes since then are highlighted.'
          : 'First recorded review for this patient. Review every applicable section.'}
      </p>
      <div className={box}>
        <h4 className="font-bold text-ent-ink">Critical patient safety snapshot</h4>
        {review.changes.safety&&<strong className="text-xs text-ent-rust">UPDATED SAFETY INFORMATION</strong>}
        <p className="text-sm">Patient: {display(review.patient.name)}</p>
        <p className="text-sm">Safety instructions: {display(review.patient.safetyInstructions)}</p>
        <p className="text-sm">Communication: {display(review.patient.communicationNeeds)}</p>
        <p className="text-sm">Recorded code status: {display(review.patient.codeStatus)} · Source: {display(review.patient.codeStatusSource,'Unverified source — follow authorized office protocol')}</p>
        <p className="text-sm">Emergency contact: {display(review.patient.emergencyName)} · {display(review.patient.emergencyPhone)}</p>
        <p className="text-sm">Preferred hospital: {display(review.patient.preferredHospital)}</p>
        {review.allergies.map((a,i)=><div key={a.allergen+'-'+i}
          className="rounded border-l-4 border-red-700 bg-red-50 p-2 text-sm">
          <strong>Reported allergy: {a.allergen}</strong> · Severity: {display(a.severity)} · Reaction: {display(a.reaction)} · Source: {display(a.source,'Not verified')}
        </div>)}
        {review.allergies.length===0&&<p className="text-xs text-ent-rust">
          No allergy entries returned. This does not establish that the patient has no allergies.
        </p>}
      </div>
      <div className={box}>
        <h4 className="font-semibold text-ent-ink">Patient instructions and care plan
          {(review.changes.instructions||review.changes.notes)&&<span className="ml-2 text-xs text-ent-rust">NEW / UPDATED</span>}
        </h4>
        <p className="text-sm">Medical care needs: {display(review.information?.medicalNeeds)}</p>
        <p className="text-sm">Mental health needs: {display(review.information?.mentalHealthNeeds)}</p>
        <p className="text-sm">Physical care needs: {display(review.information?.physicalNeeds)}</p>
        <p className="text-sm">Care plan: {display(review.carePlan?.goals)}</p>
        <p className="text-sm">Permitted tasks: {display(review.carePlan?.permittedTasks)}</p>
        {review.recentNotes.map((n,i)=><p key={i} className="whitespace-pre-wrap rounded border p-2 text-sm">
          {n.note}<time className="block text-xs text-ent-muted">{new Date(n.at).toLocaleString()}</time>
        </p>)}
      </div>
      <div className={box}>
        <h4 className="font-semibold text-ent-ink">Medications
          {review.changes.medications&&<span className="ml-2 text-xs text-ent-rust">UPDATED</span>}
        </h4>
        <p className="text-xs text-ent-muted">
          Reporting and review only. This list does not authorize treatment changes.
        </p>
        {review.medications.map((m,i)=><p key={i} className="text-sm">
          <strong>{m.name}</strong> · {display(m.dosage)} · {display(m.instructions)}
        </p>)}
        {!review.medications.length&&<p className="text-sm">No active medications returned. Verify with clinical staff.</p>}
      </div>
      <div className={box}>
        <h4 className="font-semibold text-ent-ink">Healthcare contacts</h4>
        {review.healthcareContacts.map((p,i)=><p key={i} className="text-sm">
          {p.name} ({p.role}) · {display(p.phone)} · Verification: {display(p.verification)}
        </p>)}
        {!review.healthcareContacts.length&&<p className="text-sm">No current contacts returned.</p>}
      </div>
      <div className={box}>
        <h4 className="font-semibold text-ent-ink">Unreviewed incoming handoffs ({required.length})</h4>
        {!required.length&&<p className="text-sm">No new handoffs awaiting acknowledgment.</p>}
        {review.pendingHandoffs.map(h=><label key={h.id}
          className="flex items-start gap-2 rounded border p-2 text-sm">
          <input type="checkbox" className="mt-1" checked={handoffs.includes(h.id)}
            onChange={e=>setHandoffs(prev=>e.target.checked?[...prev,h.id]:prev.filter(x=>x!==h.id))}/>
          <span>
            <strong>{new Date(h.createdAt).toLocaleString()}</strong>
            <span className="block whitespace-pre-wrap">{h.summary}</span>
            {h.concerns&&<span className="block text-ent-rust">Concern: {h.concerns}</span>}
            {h.pendingTasks&&<span className="block">Outstanding: {h.pendingTasks}</span>}
            <span className="block text-xs font-semibold">I read this handoff.</span>
          </span>
        </label>)}
      </div>
      {!review.current&&<fieldset className={box}>
        <legend className="font-bold text-ent-ink">Required update acknowledgments</legend>
        {SECTIONS.map(item=><label key={item.id} className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={sections.includes(item.id)}
            onChange={e=>setSections(prev=>e.target.checked?[...prev,item.id]:prev.filter(x=>x!==item.id))}/>
          {item.label}
        </label>)}
        <p className="text-xs text-ent-muted">
          Acknowledgment means you reviewed the displayed patient records after checking in;
          it is not clinical authorization.
        </p>
        <button type="button" disabled={!complete||saving} onClick={()=>{void acknowledge();}}
          className="min-h-11 rounded-lg bg-ent-forest px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {saving?'Recording…':'Acknowledge all applicable updates'}
        </button>
      </fieldset>}
    </>}
  </section>;
}
