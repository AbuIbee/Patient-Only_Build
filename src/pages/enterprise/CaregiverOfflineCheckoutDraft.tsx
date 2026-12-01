import { useCallback, useEffect, useState } from 'react';
import { LockKeyhole, WifiOff } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useApp } from '@/store/useApp';
import {
  hasProtectedCheckoutDraft, saveProtectedCheckoutDraft, restoreProtectedCheckoutDraft,
  deleteProtectedCheckoutDraft, type CheckoutDraftContent,
} from '@/services/hcnProtectedCheckoutDraft';

export default function CaregiverOfflineCheckoutDraft({
  orgId,patientId,visitId,assignedCaregiverId,notes,departure,outcomes,onRestored,
}:{
  orgId:string;patientId:string;visitId:string;assignedCaregiverId:string;
  notes:string;departure:string;outcomes:Record<string,string>;
  onRestored:(draft:CheckoutDraftContent)=>void;
}) {
  const {state}=useApp();
  const cachedUserId=state.currentUser?.id??null;
  const [online,setOnline]=useState(()=>navigator.onLine);
  const [password,setPassword]=useState('');
  const [encryptedSavedAt,setEncryptedSavedAt]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  const user=useCallback(async()=>{
    // Local encryption/restoration may operate offline using the user ID
    // already established by the authenticated workspace. It never sends
    // PHI or grants database access. A server action still re-verifies the
    // live user, assignment and license when connection resumes.
    if(!cachedUserId||cachedUserId!==assignedCaregiverId)
      throw new Error('The active caregiver identity does not match this visit. Local draft access denied.');
    if(navigator.onLine){
      const {data,error:authError}=await supabase.auth.getUser();
      if(authError||!data.user||data.user.id!==cachedUserId)
        throw new Error('Could not verify caregiver identity against the server');
    }
    return cachedUserId;
  },[cachedUserId,assignedCaregiverId]);
  useEffect(()=>{
    const on=()=>setOnline(true),off=()=>setOnline(false);
    window.addEventListener('online',on);
    window.addEventListener('offline',off);
    return()=>{window.removeEventListener('online',on);window.removeEventListener('offline',off);};
  },[]);
  useEffect(()=>{
    let active=true;
    void user().then(async id=>{
      const found=await hasProtectedCheckoutDraft(id,visitId);
      if(active){setEncryptedSavedAt(found.data?.savedAt??null);setError(found.error);}
    }).catch(()=>{if(active)setError('Draft status could not be verified')});
    return()=>{active=false;};
  },[user,visitId]);
  const save=async()=>{
    if(busy)return;
    setBusy(true);setError(null);setMessage(null);
    try {
      const userId=await user();
      const result=await saveProtectedCheckoutDraft({
        orgId,patientId,visitId,userId,notes,departure,outcomes,
      },password);
      if(result.error){setError(result.error);return;}
      setEncryptedSavedAt(result.data?.savedAt??null);
      setPassword('');
      setMessage('Saved encrypted on this device only. Not sent to Haneen. Restore it and submit after reconnection.');
    }catch(e){setError(e instanceof Error?e.message:'Could not save encrypted local draft')}
    finally{setBusy(false);}
  };
  const restore=async()=>{
    if(busy)return;
    setBusy(true);setError(null);setMessage(null);
    try {
      const userId=await user();
      const result=await restoreProtectedCheckoutDraft(userId,visitId,orgId,patientId,password);
      if(result.error||!result.data){setError(result.error||'Cannot restore encrypted draft');return;}
      onRestored(result.data);
      setPassword('');
      setMessage('Encrypted draft restored into the current form. Not yet submitted.');
    }catch(e){setError(e instanceof Error?e.message:'Could not restore encrypted draft')}
    finally{setBusy(false);}
  };
  const erase=async()=>{
    setBusy(true);setError(null);
    try {
      const userId=await user();
      const result=await deleteProtectedCheckoutDraft(userId,visitId);
      if(result.error){setError(result.error);return;}
      setEncryptedSavedAt(null);
      setMessage('Encrypted draft deleted from this device. This does not change the server visit.');
    }catch(e){setError(e instanceof Error?e.message:'Could not delete the local draft')}
    finally{setBusy(false);}
  };
  return <section aria-label="Protected offline visit draft"
    className="space-y-3 rounded-xl border border-ent-line bg-ent-pale p-3">
    <h4 className="flex items-center gap-2 text-sm font-bold">
      <LockKeyhole size={17} aria-hidden="true"/> Protected visit note draft
    </h4>
    <p role="status" className="text-xs font-semibold">
      {!online?<><WifiOff size={15} className="mr-1 inline" aria-hidden="true"/>
          Offline — server submission has not been verified</>:
        'Connected — a saved draft is not proof of server submission'}
    </p>
    {encryptedSavedAt
      ? <p className="text-xs text-ent-rust">
        Encrypted local draft saved {new Date(encryptedSavedAt).toLocaleString()}; awaiting server submission.
      </p>
      : <p className="text-xs text-ent-muted">
        Form edits are in this browser tab only until you explicitly save an encrypted draft.
      </p>}
    <p className="text-xs text-ent-muted">
      Optional device-only AES-GCM encrypted storage. Use a unique, strong passphrase of at least 12 characters.
      The passphrase is never stored or sent. If you lose it, the draft cannot be restored.
      Offline encryption uses only the previously authenticated caregiver's local identity;
      server access is verified again on reconnection.
      Avoid shared devices unless your office permits their use. Drafts expire after seven days.
    </p>
    <label className="block text-xs font-semibold">
      Local encryption/recovery passphrase
      <input type="password" autoComplete="new-password" value={password}
        onChange={e=>setPassword(e.target.value)} minLength={12} maxLength={256}
        placeholder="Unique 12+ character passphrase"
        className="mt-1 block min-h-11 w-full rounded border border-ent-line bg-white p-2"/>
    </label>
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={()=>{void save();}} disabled={busy||password.length<12}
        className="min-h-11 rounded-lg border border-ent-bronze px-3 py-2 text-xs font-bold disabled:opacity-50">
        {busy?'Working…':'Save encrypted draft'}
      </button>
      {encryptedSavedAt&&<button type="button" onClick={()=>{void restore();}}
        disabled={busy||password.length<12}
        className="min-h-11 rounded-lg border border-ent-bronze px-3 py-2 text-xs font-bold disabled:opacity-50">
        Restore encrypted draft
      </button>}
      {encryptedSavedAt&&<button type="button" onClick={()=>{void erase();}} disabled={busy}
        className="min-h-11 rounded-lg border border-red-600 px-3 py-2 text-xs font-bold text-ent-rust disabled:opacity-50">
        Delete local draft
      </button>}
    </div>
    {message&&<p role="status" className="text-xs font-semibold text-ent-forest">{message}</p>}
    {error&&<p role="alert" className="text-xs text-ent-rust">{error}</p>}
    <p className="text-xs text-ent-muted">
      Automatic upload is deliberately disabled: the caregiver must verify the visit is still
      authorized and submit the final checklist while connected. Successful server checkout removes
      this device draft.
    </p>
  </section>;
}
