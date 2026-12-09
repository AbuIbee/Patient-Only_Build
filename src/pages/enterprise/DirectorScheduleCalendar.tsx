import {useCallback,useEffect,useMemo,useState} from 'react';
import {CalendarDays,ChevronLeft,ChevronRight,Loader2,Printer} from 'lucide-react';
import {toast} from 'sonner';
import {getOrgStaffPatientAssignmentsResult,type OrgCoveredPatient,type OrgMembershipRow,type StaffPatientAssignment} from '@/services/organizationService';
import {getOrgVisitsWindow,scheduleAssignedCaregiverVisit,type OrgVisit} from '@/services/organizationDirectorOpsService';
import { cancelRequiredCareSlot, cancelScheduledVisit, createRequiredCareSlot, recordDirectorVisitAction } from '@/services/hcnDirectorSafetyService';
import DirectorVisitTaskAssignment from './DirectorVisitTaskAssignment';

type CalendarMode='month'|'week'|'day';
type RepeatMode='once'|'daily'|'weekly';
const dateKey=(d:Date)=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const localDate=(key:string)=>new Date(key+'T12:00:00');
const addDays=(d:Date,n:number)=>{const x=new Date(d);x.setDate(x.getDate()+n);return x;};
const startOfWeek=(d:Date)=>addDays(d,-d.getDay());
const formatDate=(d:Date)=>d.toLocaleDateString(undefined,{month:'long',year:'numeric'});
const formatShort=(d:Date)=>d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'});
const cls='w-full rounded-xl border border-ent-line bg-white px-3 py-2 text-sm text-ent-ink';
export interface ScheduleFocus {
  patientId:string; startsAt:string; endsAt:string;
  requirementId?:string; visitId?:string; conflictingVisitId?:string;
}
interface Props {
  focus?:ScheduleFocus;
  orgId:string; patients:OrgCoveredPatient[];
  members:Array<OrgMembershipRow & {firstName:string;lastName:string;email:string}>;
  onChanged:()=>void;
}
export default function DirectorScheduleCalendar({orgId,patients,members,onChanged,focus}:Props){
  const [mode,setMode]=useState<CalendarMode>('month');
  const [anchor,setAnchor]=useState(()=>new Date());
  const [visits,setVisits]=useState<OrgVisit[]>([]);
  const [loading,setLoading]=useState(true);
  const [readError,setReadError]=useState<string|null>(null);
  const [assignments,setAssignments]=useState<StaffPatientAssignment[]>([]);
  const [assignmentsReady,setAssignmentsReady]=useState(false);
  const [assignmentError,setAssignmentError]=useState<string|null>(null);
  const [patientId,setPatientId]=useState('');
  const [caregiverIds,setCaregiverIds]=useState<string[]>([]);
  const [startTime,setStartTime]=useState('09:00');
  const [endTime,setEndTime]=useState('10:00');
  const [repeat,setRepeat]=useState<RepeatMode>('once');
  const [occurrences,setOccurrences]=useState(4);
  const [saving,setSaving]=useState(false);
  const [statusFilter,setStatusFilter]=useState('all');
  const [staffFilter,setStaffFilter]=useState('all');
  const [requirementNote,setRequirementNote]=useState('');
  const [followUpNote,setFollowUpNote]=useState('');
  const [actionBusy,setActionBusy]=useState(false);
  const [requirementBusy,setRequirementBusy]=useState(false);
  const focusKey=focus ? [focus.patientId,focus.startsAt,focus.endsAt,focus.requirementId,
    focus.visitId,focus.conflictingVisitId].join('|') : '';
  useEffect(()=>{
    if(!focus)return;
    const start=new Date(focus.startsAt),end=new Date(focus.endsAt);
    if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime()))return;
    setAnchor(start);
    setMode('day');
    setPatientId(focus.patientId);
    setStartTime([start.getHours(),start.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':'));
    setEndTime([end.getHours(),end.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':'));
    setRepeat('once');
    setCaregiverIds([]);
    setFollowUpNote('');
  // Explicit focus ID change, not every re-render of the parent Dashboard.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[focusKey]);
  const startDay=mode==='month'?new Date(anchor.getFullYear(),anchor.getMonth(),1):
    mode==='week'?startOfWeek(anchor):new Date(anchor.getFullYear(),anchor.getMonth(),anchor.getDate());
  const endDay=mode==='month'?new Date(anchor.getFullYear(),anchor.getMonth()+1,1):
    addDays(startDay,mode==='week'?7:1);
  const gridStart=mode==='month'?startOfWeek(startDay):startDay;
  const gridEnd=mode==='month'?addDays(startOfWeek(addDays(endDay,6)),7):endDay;
  const rangeStart=dateKey(gridStart)+'T00:00:00';
  const rangeEnd=dateKey(gridEnd)+'T00:00:00';
  const load=useCallback(async()=>{
    setLoading(true);const result=await getOrgVisitsWindow(orgId,new Date(rangeStart).toISOString(),new Date(rangeEnd).toISOString());
    setVisits(result.data??[]);setReadError(result.error);setLoading(false);
  },[orgId,rangeStart,rangeEnd]);
  useEffect(()=>{void load();},[load]);
  useEffect(()=>{
    let active=true;setAssignmentsReady(false);
    getOrgStaffPatientAssignmentsResult(orgId).then(result=>{
      if(!active)return;
      if(result.error){setAssignmentError(result.error);setAssignments([]);}
      else {setAssignments(result.data??[]);setAssignmentError(null);}
    }).catch(()=>{if(active){setAssignmentError('Cannot confirm caregiver assignments.');setAssignments([]);}})
      .finally(()=>{if(active)setAssignmentsReady(true);});
    return ()=>{active=false;};
  },[orgId]);
  const eligible=useMemo(()=>assignments.filter(a=>
    a.patientId===patientId && a.orgRole==='caregiver' && a.isActive &&
    members.some(m=>m.userId===a.userId && m.orgRole==='caregiver' && m.status==='active')),
    [assignments,members,patientId]);
  const eligibleIds=eligible.map(a=>a.userId);
  const selectedIds=caregiverIds.filter(id=>eligibleIds.includes(id));
  const caregiverName=(id:string)=>{
    const a=members.find(x=>x.userId===id);
    return a?(`${a.firstName} ${a.lastName}`).trim()||a.email:'Assigned caregiver';
  };
  const occurrencesClamped=repeat==='once'?1:Math.min(31,Math.max(1,occurrences));
  const intervals=useMemo(()=>{
    const days=repeat==='once'?0:repeat==='daily'?1:7;
    const batches:Array<{start:Date;end:Date}>=[];
    const [sh,sm]=startTime.split(':').map(Number),[eh,em]=endTime.split(':').map(Number);
    for(let i=0;i<occurrencesClamped;i++){
      const base=addDays(anchor,days*i);
      const first=new Date(base.getFullYear(),base.getMonth(),base.getDate(),sh,sm,0);
      const last=new Date(base.getFullYear(),base.getMonth(),base.getDate(),eh,em,0);
      batches.push({start:first,end:last});
    }
    return batches;
  },[anchor,startTime,endTime,repeat,occurrencesClamped]);
  const validWindow=intervals.length>0&&intervals.every(i=>Number.isFinite(i.start.getTime())&&
    Number.isFinite(i.end.getTime())&&i.end.getTime()>i.start.getTime()&&
    i.end.getTime()-i.start.getTime()<=86400000);
  const previewCount=selectedIds.length*intervals.length;
  const conflicting=validWindow&&intervals.some(i=>selectedIds.some(id=>
    visits.some(v=>v.caregiverId===id&&['scheduled','in_progress'].includes(v.status)&&
      v.scheduledStart&&v.scheduledEnd&&new Date(v.scheduledStart)<i.end&&new Date(v.scheduledEnd)>i.start)));
  const beyondVisibleRange=intervals.some(i=>i.start<gridStart||i.start>=gridEnd);
  const canSave=!saving&&!loading&&!readError&&assignmentsReady&&!assignmentError&&
    !!patientId&&selectedIds.length>0&&validWindow&&!conflicting&&!beyondVisibleRange&&previewCount<=60;
  const save=async()=>{
    if(!canSave)return;
    setSaving(true);let saved=0;let failure:string|null=null;
    try{
      for(const interval of intervals){
        for(const id of selectedIds){
          const result=await scheduleAssignedCaregiverVisit(orgId,patientId,id,interval.start.toISOString(),interval.end.toISOString());
          if(result.error){failure=result.error;break;}
          saved++;
        }
        if(failure)break;
      }
      if(saved){toast.success(`${saved} visit${saved===1?'':'s'} scheduled.`);await load();onChanged();}
      if(failure)toast.error(`Scheduling stopped after ${saved} of ${previewCount} visits: ${failure}. Review the calendar before retrying.`);
      else setCaregiverIds([]);
    }finally{setSaving(false);}
  };
  const createRequirement=async()=>{
    if(!patientId||!validWindow||requirementNote.trim().length<6||requirementBusy||intervals.length>31)return;
    setRequirementBusy(true);let created=0;let error:string|null=null;
    try{
      for(const interval of intervals){
        const result=await createRequiredCareSlot(orgId,patientId,interval.start.toISOString(),interval.end.toISOString(),requirementNote.trim());
        if(result.error){error=result.error;break;}
        created++;
      }
      if(created){toast.success(created+' care requirement(s) recorded for coverage monitoring.');setRequirementNote('');onChanged();}
      if(error)toast.error('Stopped after '+created+' required-care slot(s): '+error+'. Review the schedule before retrying.');
    }finally{setRequirementBusy(false);}
  };
  const focusedVisit=focus?.visitId?visits.find(v=>v.id===focus.visitId):undefined;
  const conflictingVisit=focus?.conflictingVisitId?visits.find(v=>v.id===focus.conflictingVisitId):undefined;
  const actOnVisit=async(action:'cancel'|'contact_attempted'|'reviewed'|'replacement_planned',visitId=focusedVisit?.id)=>{
    if(!visitId||actionBusy||followUpNote.trim().length<10)return;
    setActionBusy(true);
    try{
      const result=action==='cancel'
        ? await cancelScheduledVisit(visitId,followUpNote.trim())
        : await recordDirectorVisitAction(visitId,action,followUpNote.trim());
      if(result.error){toast.error(result.error);return;}
      toast.success(action==='cancel'?'Scheduled visit canceled; notify affected staff and arrange coverage.':'Director follow-up recorded with audit history.');
      setFollowUpNote('');await load();onChanged();
    }finally{setActionBusy(false);}
  };
  const cancelRequirement=async()=>{
    if(!focus?.requirementId||actionBusy||followUpNote.trim().length<10)return;
    setActionBusy(true);
    try{
      const result=await cancelRequiredCareSlot(focus.requirementId,followUpNote.trim());
      if(result.error){toast.error(result.error);return;}
      toast.success('Care requirement canceled with an audit reason.');
      setFollowUpNote('');onChanged();
    }finally{setActionBusy(false);}
  };
  const go=(direction:number)=>{
    const d=new Date(anchor);
    if(mode==='month')d.setMonth(d.getMonth()+direction);
    else d.setDate(d.getDate()+direction*(mode==='week'?7:1));
    setAnchor(d);
  };
  const days=Array.from({length:Math.round((gridEnd.getTime()-gridStart.getTime())/86400000)},
    (_,i)=>addDays(gridStart,i));
  const visible=visits.filter(v=>(statusFilter==='all'||v.status===statusFilter)&&
    (staffFilter==='all'||v.caregiverId===staffFilter));
  const visitsOn=(day:Date)=>visible.filter(v=>v.scheduledStart&&dateKey(new Date(v.scheduledStart))===dateKey(day));
  const allCaregivers=members.filter(m=>m.orgRole==='caregiver'&&m.status==='active');
  return <div className="space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="flex items-center gap-2 text-lg font-bold text-ent-ink"><CalendarDays className="h-5 w-5 text-ent-bronze"/>Scheduling Calendar</h2>
        <p className="text-xs text-ent-muted">Month is the default view. Only Directors can assign visits; caregivers see their own schedules.</p></div>
      <div className="flex flex-wrap gap-2">
        {(['month','week','day'] as CalendarMode[]).map(m=><button type="button" key={m} onClick={()=>setMode(m)}
          aria-pressed={mode===m} className={`rounded-lg border px-3 py-2 text-sm font-semibold capitalize ${mode===m?'border-ent-bronze bg-ent-pale text-ent-ink':'border-ent-line bg-white'}`}>{m}</button>)}
        <button type="button" onClick={()=>window.print()} className="flex items-center gap-1 rounded-lg border border-ent-line px-3 py-2 text-sm print:hidden"><Printer className="h-4 w-4"/>Print</button>
      </div>
    </header>
    {focus && <section aria-label="Focused operational scheduling record"
      className="space-y-3 rounded-xl border-2 border-ent-bronze bg-ent-pale p-4">
      <h3 className="font-bold text-ent-ink">Selected scheduling issue</h3>
      <p className="text-sm text-ent-text">
        {patients.find(p=>p.patientId===focus.patientId)?.preferredName ||
          patients.find(p=>p.patientId===focus.patientId)?.firstName || 'Authorized patient'}
        {' · '}{new Date(focus.startsAt).toLocaleString()}
        {' – '}{new Date(focus.endsAt).toLocaleString()}
      </p>
      {focus.requirementId && <p className="text-sm font-semibold text-ent-rust">
        Required care has no fully covering eligible caregiver visit. Select an assigned caregiver below to schedule it.
      </p>}
      {focus.visitId && !loading && !focusedVisit &&
        <p role="alert" className="text-sm text-ent-rust">
          The selected visit is no longer in this calendar window or is not authorized. Reopen the alert after automatic refresh.
        </p>}
      {focusedVisit && <div className="space-y-2">
        <p className="text-sm font-semibold text-ent-ink">
          Visit {focusedVisit.id.slice(0,8)} · {focusedVisit.caregiverName} · {focusedVisit.patientName} · {focusedVisit.status.replaceAll('_',' ')}
        </p>
        <p className="text-sm text-ent-text">Scheduled {focusedVisit.scheduledStart ? new Date(focusedVisit.scheduledStart).toLocaleString() : 'unknown'}
          {' – '}{focusedVisit.scheduledEnd ? new Date(focusedVisit.scheduledEnd).toLocaleString() : 'unknown'}</p>
      </div>}
      {focusedVisit && <DirectorVisitTaskAssignment orgId={orgId} patientId={focusedVisit.patientId} visitId={focusedVisit.id} />}
      {conflictingVisit && <p className="rounded-lg border border-ent-rust bg-white p-3 text-sm font-semibold text-ent-rust">
        Conflicts with {conflictingVisit.caregiverName} · {conflictingVisit.patientName} ·
        {conflictingVisit.scheduledStart ? new Date(conflictingVisit.scheduledStart).toLocaleString() : 'time unavailable'}
        {' – '}{conflictingVisit.scheduledEnd ? new Date(conflictingVisit.scheduledEnd).toLocaleString() : 'time unavailable'}
      </p>}
      {(focus.requirementId || focusedVisit || conflictingVisit) && <div className="space-y-2">
        <label className="block text-sm font-semibold text-ent-ink">
          Director's auditable action / cancellation reason (minimum 10 characters)
          <textarea rows={2} maxLength={2000} className={cls} value={followUpNote}
            onChange={e=>setFollowUpNote(e.target.value)}
            placeholder="Describe who was contacted, the decision, or why coverage is no longer needed." />
        </label>
        <div className="flex flex-wrap gap-2">
          {focusedVisit && <>
            {(['contact_attempted','reviewed','replacement_planned'] as const).map(action =>
              <button key={action} type="button" disabled={actionBusy||followUpNote.trim().length<10}
                onClick={()=>{void actOnVisit(action);}}
                className="rounded-lg border border-ent-line bg-white px-3 py-2 text-xs font-semibold disabled:opacity-50">
                Record {action.replaceAll('_',' ')}
              </button>)}
            {focusedVisit.status==='scheduled' && !focusedVisit.actualStart &&
              <button type="button" disabled={actionBusy||followUpNote.trim().length<10}
                onClick={()=>{void actOnVisit('cancel');}}
                className="rounded-lg border border-red-600 bg-white px-3 py-2 text-xs font-semibold text-red-800 disabled:opacity-50">
                Cancel selected unstarted visit
              </button>}
          </>}
          {conflictingVisit?.status==='scheduled' && !conflictingVisit.actualStart &&
            <button type="button" disabled={actionBusy||followUpNote.trim().length<10}
              onClick={()=>{void actOnVisit('cancel',conflictingVisit.id);}}
              className="rounded-lg border border-red-600 bg-white px-3 py-2 text-xs font-semibold text-red-800 disabled:opacity-50">
              Cancel conflicting unstarted visit
            </button>}
          {focus.requirementId && <button type="button" disabled={actionBusy||followUpNote.trim().length<10}
            onClick={()=>{void cancelRequirement();}}
            className="rounded-lg border border-red-600 bg-white px-3 py-2 text-xs font-semibold text-red-800 disabled:opacity-50">
            Cancel required-care slot (only if care is no longer needed)
          </button>}
        </div>
        <p className="text-xs text-ent-muted">
          These actions are server-authorized and audited. Canceling a visit does not guarantee a caregiver
          has been notified. Contact the affected staff and schedule replacement coverage as appropriate.
        </p>
      </div>}
    </section>}
    <section aria-label="Director create schedule" className="space-y-3 rounded-xl border border-ent-line bg-ent-bg p-4 print:hidden">
      <h3 className="font-semibold text-ent-ink">Assign visits to one or more caregivers</h3>
      <div className="grid gap-3 md:grid-cols-3">
        <label className="text-sm">Patient<select aria-label="Patient" className={cls} value={patientId} onChange={e=>{setPatientId(e.target.value);setCaregiverIds([]);}}>
          <option value="">Choose covered patient</option>{patients.map(p=><option key={p.patientId} value={p.patientId}>{p.preferredName||p.firstName+' '+p.lastName}</option>)}
        </select></label>
        <label className="text-sm">Start time<input type="time" className={cls} value={startTime} onChange={e=>setStartTime(e.target.value)}/></label>
        <label className="text-sm">End time<input type="time" className={cls} value={endTime} onChange={e=>setEndTime(e.target.value)}/></label>
      </div>
      {patientId&&<fieldset className="rounded-xl border border-ent-line bg-white p-3">
        <legend className="px-1 text-sm font-semibold">Select assigned caregiver(s)</legend>
        {!assignmentsReady?<p className="text-sm">Loading verified assignments…</p>:eligible.length===0?
          <p className="text-sm text-ent-rust">No active caregivers assigned to this patient. Use Assignments &amp; Coverage first.</p>:
          <div className="flex flex-wrap gap-4">{eligible.map(a=><label key={a.userId} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={selectedIds.includes(a.userId)} onChange={e=>setCaregiverIds(prev=>e.target.checked?[...prev,a.userId]:prev.filter(id=>id!==a.userId))}/>
            {caregiverName(a.userId)}
          </label>)}</div>}
      </fieldset>}
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-sm">First visit date<input type="date" className={cls} value={dateKey(anchor)}
          onChange={e=>{if(e.target.value)setAnchor(localDate(e.target.value));}}/></label>
        <label className="text-sm">Repeat<select className={cls} value={repeat} onChange={e=>setRepeat(e.target.value as RepeatMode)}>
          <option value="once">One visit</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></label>
        {repeat!=='once'&&<label className="text-sm">Number of dates (max 31)
          <input type="number" min={1} max={31} value={occurrences} onChange={e=>setOccurrences(Number(e.target.value))} className={cls}/></label>}
      </div>
      <p className="text-xs text-ent-muted">Preview: {previewCount} appointment(s) across {intervals.length} date(s). Each caregiver receives a separate visit. Repeats must remain inside the currently loaded calendar range.</p>
      {(!validWindow||conflicting||beyondVisibleRange||previewCount>60||assignmentError||readError)&&
        <p role="alert" className="text-sm text-ent-rust">{assignmentError||readError||
          (!validWindow?'End time must be after start time (maximum 24 hours).':
            conflicting?'At least one caregiver has an overlapping appointment.':
            beyondVisibleRange?'Switch to the relevant month/week/day or reduce the repeat count so all visits remain visible.':
            'Maximum 60 appointments per batch.')}</p>}
      <button type="button" disabled={!canSave} onClick={()=>{void save();}}
        className="rounded-xl bg-ent-bronze px-4 py-2 font-semibold text-white disabled:opacity-40">{saving?'Scheduling…':`Schedule ${previewCount} visit${previewCount===1?'':'s'}`}</button>
      <details className="rounded-xl border border-ent-line bg-white p-3">
        <summary className="cursor-pointer text-sm font-semibold text-ent-ink">
          Define required patient care before assigning visits
        </summary>
        <p className="mt-2 text-xs text-ent-muted">
          Reuses the selected patient, dates, start/end time and repeat choices above.
          Required slots are tracked independently of scheduled visits; the dashboard detects unmet care automatically.
        </p>
        <label className="mt-3 block text-sm font-semibold text-ent-ink">
          Care requirement / staffing instruction
          <textarea rows={2} className={cls} maxLength={1000}
            value={requirementNote} onChange={e=>setRequirementNote(e.target.value)}
            placeholder="Describe the required care and staffing obligation (minimum 6 characters)." />
        </label>
        <button type="button"
          disabled={requirementBusy||!patientId||!validWindow||requirementNote.trim().length<6||intervals.length>31}
          onClick={()=>{void createRequirement();}}
          className="mt-2 rounded-lg border border-ent-bronze bg-ent-pale px-3 py-2 text-sm font-semibold text-ent-ink disabled:opacity-50">
          {requirementBusy?'Saving requirements…':`Record ${intervals.length} required-care slot(s)`}
        </button>
      </details>
    </section>
    <section aria-label="Calendar timeline" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={()=>go(-1)} aria-label="Previous period" className="rounded-lg border border-ent-line p-2"><ChevronLeft className="h-4 w-4"/></button>
          <button type="button" onClick={()=>setAnchor(new Date())} className="rounded-lg border border-ent-line px-3 py-2 text-xs">Today</button>
          <button type="button" onClick={()=>go(1)} aria-label="Next period" className="rounded-lg border border-ent-line p-2"><ChevronRight className="h-4 w-4"/></button>
          <strong className="text-ent-ink">{mode==='month'?formatDate(anchor):mode==='week'?formatShort(startDay)+' – '+formatShort(addDays(endDay,-1)):formatShort(anchor)}</strong>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <select aria-label="Filter caregiver" className={cls} value={staffFilter} onChange={e=>setStaffFilter(e.target.value)}>
            <option value="all">All caregivers</option>{allCaregivers.map(m=><option value={m.userId} key={m.userId}>{caregiverName(m.userId)}</option>)}
          </select>
          <select aria-label="Filter visit status" className={cls} value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}>
            <option value="all">All statuses</option>{['scheduled','in_progress','completed','missed','canceled'].map(s=><option key={s} value={s}>{s.replace('_',' ')}</option>)}
          </select>
        </div>
      </div>
      {readError&&<p role="alert" className="text-ent-rust">Could not load complete calendar: {readError}</p>}
      {loading?<p className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin"/>Loading calendar…</p>:
        <div className={`grid gap-1 ${mode==='day'?'grid-cols-1':'grid-cols-7'}`}>
          {mode!=='day'&&['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=><div key={d} className="p-2 text-center text-xs font-semibold text-ent-muted">{d}</div>)}
          {days.map(day=><button type="button" key={dateKey(day)} onClick={()=>setAnchor(day)}
            aria-label={`Select ${formatShort(day)}`}
            className={`min-h-24 space-y-1 rounded-xl border p-2 text-left align-top ${dateKey(day)===dateKey(anchor)?'border-ent-bronze bg-ent-pale':'border-ent-line bg-white'} ${day.getMonth()!==anchor.getMonth()&&mode==='month'?'opacity-60':''}`}>
            <span className="text-xs font-bold text-ent-ink">{day.getDate()}</span>
            {visitsOn(day).slice(0,mode==='month'?3:15).map(v=><div key={v.id} className="rounded-md border border-ent-line bg-ent-bg p-1 text-[10px] text-ent-ink">
              {v.scheduledStart&&new Date(v.scheduledStart).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}
              {' '}{v.caregiverName} · {v.patientName}
              <span className="block capitalize text-ent-muted">{v.status.replace('_',' ')}</span>
            </div>)}
            {visitsOn(day).length>(mode==='month'?3:15)&&<span className="text-xs text-ent-muted">+{visitsOn(day).length-(mode==='month'?3:15)} more</span>}
          </button>)}
        </div>}
      <p className="text-xs text-ent-muted">{visible.length} authorized visits shown in this calendar window. Selecting a day changes the focused date for scheduling.</p>
    </section>
  </div>;
}
