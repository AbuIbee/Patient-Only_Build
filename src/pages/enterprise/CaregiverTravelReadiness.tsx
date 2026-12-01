import { useEffect, useState } from 'react';
import { MapPin, Navigation } from 'lucide-react';
import { getVisitTravelDestination } from '@/services/hcnCaregiverOperationalUpdates';

export default function CaregiverTravelReadiness({orgId,patientId,scheduledStart}:{
  orgId:string;patientId:string;scheduledStart:string|null;
}) {
  const [address,setAddress]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let active=true;
    setAddress(null);setError(null);setLoading(true);
    void getVisitTravelDestination(orgId,patientId).then(result=>{
      if(!active)return;
      setAddress(result.data?.address??null);
      setError(result.error);
    }).catch(()=>{if(active)setError('Visit address could not be verified');})
      .finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[orgId,patientId]);
  return <div aria-label="Next visit travel readiness"
    className="mt-2 space-y-1 rounded-lg border border-ent-line bg-ent-pale p-3">
    <p className="flex items-center gap-2 text-xs font-bold text-ent-ink">
      <MapPin size={15} aria-hidden="true"/> Address and travel readiness
    </p>
    {scheduledStart&&<p className="text-xs text-ent-muted">
      Scheduled arrival: {new Date(scheduledStart).toLocaleString()} (your device time)
    </p>}
    {loading?<p className="text-xs">Verifying authorized patient address…</p>
      :address?<>
        <p className="text-sm text-ent-ink">{address}</p>
        <a href={'https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(address)}
          target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-ent-forest bg-white px-3 py-2 text-xs font-semibold text-ent-forest">
          <Navigation size={16} aria-hidden="true"/> Open directions
        </a>
        <p className="text-xs text-ent-muted">
          Opening directions shares this stored address with Google Maps. Travel time is not estimated in Haneen.
          Verify arrival feasibility in the mapping application.
        </p>
      </>:<p role="alert" className="text-xs text-ent-rust">
        {error||'No complete verified address is available.'} Contact your Director before traveling.
      </p>}
  </div>;
}
