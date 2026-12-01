/**
 * Opt-in local, encrypted checkout drafts for intermittent connectivity.
 * NEVER persist plaintext PHI, passphrase, or crypto keys. No background send.
 * Server acknowledgement is the ONLY proof a visit note has been submitted.
 * IndexedDB storage is per browser profile; users must not use shared devices
 * without policy approval, and must remove drafts when finished.
 */
const DB_NAME='hcn-visit-drafts-encrypted-v1';
const STORE='encrypted';
const ITERATIONS=310_000;
const TTL_MS=7*24*60*60_000;

export type CheckoutDraftContent={
  orgId:string;patientId:string;visitId:string;userId:string;
  notes:string;departure:string;
  outcomes:Record<string,string>;
};
type EncryptedRow={
  key:string;salt:string;iv:string;ciphertext:string;
  savedAt:string;expiresAt:number;
};
export type DraftResult<T>={data:T|null;error:string|null};
const encoder=new TextEncoder();

export function validateDraftPassphrase(passphrase:string):string|null {
  if(passphrase.length<12)return 'Use a unique passphrase of at least 12 characters to encrypt the local draft.';
  if(passphrase.length>256)return 'Passphrase is too long.';
  return null;
}
function encodeBase64(buffer:Uint8Array):string {
  let result='';
  for(let i=0;i<buffer.length;i+=8192){
    result+=String.fromCharCode(...buffer.subarray(i,i+8192));
  }
  return btoa(result);
}
function decodeBase64(encoded:string):Uint8Array {
  const decoded=atob(encoded);
  const bytes=new Uint8Array(decoded.length);
  for(let i=0;i<decoded.length;i++)bytes[i]=decoded.charCodeAt(i);
  return bytes;
}
function openDb():Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    if(typeof indexedDB==='undefined'){reject(new Error('Encrypted offline drafts are not supported by this device.'));return;}
    const request=indexedDB.open(DB_NAME,1);
    request.onupgradeneeded=()=>{
      const db=request.result;
      if(!db.objectStoreNames.contains(STORE))db.createObjectStore(STORE,{keyPath:'key'});
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error||new Error('Secure storage failed'));
  });
}
async function withStore<T>(
  mode:IDBTransactionMode,fn:(store:IDBObjectStore,resolve:(value:T)=>void,reject:(err:Error)=>void)=>void,
):Promise<T> {
  const db=await openDb();
  try {
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction(STORE,mode);
      let value:T|undefined;let done=false;
      tx.oncomplete=()=>{if(!done){done=true;resolve(value as T);}};
      tx.onerror=()=>{if(!done){done=true;reject(tx.error||new Error('Secure draft storage failed'));}};
      tx.onabort=()=>{if(!done){done=true;reject(tx.error||new Error('Secure draft transaction aborted'));}};
      fn(tx.objectStore(STORE),v=>{value=v;},err=>{if(!done){done=true;reject(err);}});
    });
  }finally{db.close();}
}
const draftKey=(userId:string,visitId:string)=>userId+':'+visitId;

async function derive(passphrase:string,salt:Uint8Array) {
  const input=await crypto.subtle.importKey('raw',encoder.encode(passphrase),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({
    name:'PBKDF2',salt:Uint8Array.from(salt).buffer,hash:'SHA-256',iterations:ITERATIONS,
  },input,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}

export async function saveProtectedCheckoutDraft(
  payload:CheckoutDraftContent,passphrase:string,
):Promise<DraftResult<{savedAt:string}>> {
  const invalid=validateDraftPassphrase(passphrase);
  if(invalid)return {data:null,error:invalid};
  if(!payload.userId||!payload.visitId||!payload.orgId||!payload.patientId)
    return {data:null,error:'Cannot verify draft ownership.'};
  try {
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const salt=crypto.getRandomValues(new Uint8Array(16));
    const cryptoKey=await derive(passphrase,salt);
    const ciphertext=new Uint8Array(await crypto.subtle.encrypt({
      name:'AES-GCM',iv:Uint8Array.from(iv).buffer,
    },cryptoKey,Uint8Array.from(encoder.encode(JSON.stringify(payload))).buffer));
    const savedAt=new Date().toISOString();
    const row:EncryptedRow={
      key:draftKey(payload.userId,payload.visitId),savedAt,
      expiresAt:Date.now()+TTL_MS,
      iv:encodeBase64(iv),salt:encodeBase64(salt),ciphertext:encodeBase64(ciphertext),
    };
    await withStore<void>('readwrite',(store)=>{store.put(row);});
    return {data:{savedAt},error:null};
  }catch{return {data:null,error:'Encrypted local draft could not be saved on this device.'};}
}
export async function hasProtectedCheckoutDraft(
  userId:string,visitId:string,
):Promise<DraftResult<{savedAt:string}>> {
  try{
    const row=await withStore<EncryptedRow|undefined>('readonly',(store,resolve)=>{
      const req=store.get(draftKey(userId,visitId));
      req.onsuccess=()=>resolve(req.result as EncryptedRow|undefined);
    });
    if(!row)return {data:null,error:null};
    if(row.expiresAt<Date.now()){
      await deleteProtectedCheckoutDraft(userId,visitId);
      return {data:null,error:'Encrypted draft has expired after seven days.'};
    }
    return {data:{savedAt:row.savedAt},error:null};
  }catch{return {data:null,error:'Encrypted local storage is unavailable.'};}
}
export async function restoreProtectedCheckoutDraft(
  userId:string,visitId:string,orgId:string,patientId:string,passphrase:string,
):Promise<DraftResult<CheckoutDraftContent>> {
  const invalid=validateDraftPassphrase(passphrase);
  if(invalid)return {data:null,error:invalid};
  try {
    const row=await withStore<EncryptedRow|undefined>('readonly',(store,resolve)=>{
      const req=store.get(draftKey(userId,visitId));
      req.onsuccess=()=>resolve(req.result as EncryptedRow|undefined);
    });
    if(!row||row.expiresAt<Date.now())return {data:null,error:'No valid encrypted draft exists for this visit.'};
    const cryptoKey=await derive(passphrase,decodeBase64(row.salt));
    const plaintext=await crypto.subtle.decrypt({
      name:'AES-GCM',iv:Uint8Array.from(decodeBase64(row.iv)).buffer,
    },cryptoKey,Uint8Array.from(decodeBase64(row.ciphertext)).buffer);
    const decoded=JSON.parse(new TextDecoder().decode(plaintext)) as CheckoutDraftContent;
    if(decoded.userId!==userId||decoded.visitId!==visitId||decoded.orgId!==orgId||decoded.patientId!==patientId)
      return {data:null,error:'Draft identity does not match the current authorized visit.'};
    return {data:decoded,error:null};
  }catch{return {data:null,error:'Cannot decrypt this draft: wrong passphrase, damaged data or unavailable storage.'};}
}
export async function deleteProtectedCheckoutDraft(userId:string,visitId:string)
  :Promise<DraftResult<boolean>> {
  try {
    await withStore<void>('readwrite',store=>{store.delete(draftKey(userId,visitId));});
    return {data:true,error:null};
  }catch{return {data:null,error:'Could not remove the encrypted local draft.'};}
}
