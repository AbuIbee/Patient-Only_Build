import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import CoordinationTasksPanel from '@/components/healthcare/CoordinationTasksPanel';
import { DirectorProviderConversations } from '@/pages/enterprise/HcnProviderInbox';
import { listOrgProviderAccounts, decideProviderAccount, openProviderThread, postProviderMessage } from '@/services/hcnProviderMessagingService';
import { getVisibleClinicalProviderResponses, summarizeClinicalActivity } from '@/services/hcnClinicalRequestResponsePresentation';
import { Stethoscope, RefreshCw, Send, Download, Upload, UserPlus, ShieldCheck, Users } from 'lucide-react';
import {
  type HealthcareProvider, type ProviderPatientAssociation, type ClinicalRequest, type ClinicalDocument, type RequestEvent,
  type CoordinationPlan, type CoordinationPlanParticipant, type CoordinationPlanUpdate,
  getProviders, getProviderPatientAssociations, upsertProvider, setProviderActive, associateProviderWithPatient, getClinicalRequests, createClinicalRequest,
  sendClinicalRequest, resendClinicalRequestInvitation, cancelClinicalRequest, revokeClinicalRequestAccess,
  getDocumentsForRequest, getOrganizationReviewDocuments, getRequestEvents, reviewClinicalDocument, clinicalApproveDocument,
  publishProviderDocumentToPatient,
  attachInternalDocumentToRequest, shareClinicalDocumentWithProvider,
  uploadInternalDocument, getSignedDownloadUrl, sendClinicalRequestNotification,
  getCoordinationPlans, createCoordinationPlan, addCoordinationPlanParticipant, getCoordinationPlanParticipants,
  postCoordinationPlanUpdate, getCoordinationPlanUpdates, closeCoordinationPlan,
  type ClinicalCoordinationReport, getClinicalCoordinationReport,
  type CoordinationTaskMetrics, getCoordinationTaskMetrics,
  type EligiblePlanStaff, getEligiblePlanStaff,
  type ClinicalProviderPerformance, getClinicalProviderPerformance,
  REQUEST_TYPES, DOCUMENT_CATEGORIES, DOCUMENT_CLASSIFICATIONS, PROVIDER_SPECIALTIES,
} from '@/services/hcnClinicalCoordinationService';

/*
 * HCN-CLINICAL-MASTER-002 / CONTINUATION Phase 2 -- the Director-facing
 * (and, read-scoped, Caregiver/clinical-role-facing) Clinical
 * Coordination screen. Mirrors CareEscalationPanel's existing
 * role-prop/plain-tailwind/ent-* token pattern so it feels native to
 * this Enterprise shell rather than a foreign component library,
 * exactly as R1 requires ("no redesign of unrelated screens" -- this
 * is an ADDITIVE new section, styled to match what already exists).
 *
 * Every write action here calls an RPC that already independently
 * enforces its own authorization server-side (see the SEC-00x
 * migrations) -- this component only hides controls a given role
 * could not use anyway, as a courtesy, never as the actual security
 * boundary.
 */

type Role = 'director' | 'caregiver' | 'clinical';

const REQUEST_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', send_pending: 'Sending…', sent: 'Sent — awaiting response', response_received: 'Response received',
  pending_review: 'Pending administrative review', pending_clinical_approval: 'Pending clinical approval',
  accepted: 'Accepted', revision_required: 'Revision required', rejected: 'Rejected', closed: 'Closed',
  cancelled: 'Cancelled', expired: 'Expired',
};

export default function ClinicalCoordinationPanel({
  orgId, userId, role, patients = [],
}: {
  orgId: string; userId: string; role: Role; patients?: { id: string; name: string }[];
}) {
  const guideKey = `hcn:clinical-guide:${orgId}:${userId}`;
  const [guidePreference, setGuidePreference] = useState<{ key: string; expanded: boolean } | null>(null);
  const [guideStep, setGuideStep] = useState(0);
  const [workspaceTab, setWorkspaceTab] = useState('directory');
  const [reviewDocuments, setReviewDocuments] = useState<ClinicalDocument[] | null>(null);
  const [requestFilter, setRequestFilter] = useState<'all' | 'overdue' | 'review' | 'approval'>('all');
  const [pendingAccountsOnly, setPendingAccountsOnly] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpTriggerRef = useRef<HTMLButtonElement>(null);
  const helpCloseRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!helpOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    helpCloseRef.current?.focus();
    return () => { if (previousFocus?.isConnected) previousFocus.focus(); };
  }, [helpOpen]);
  const [associationOpen, setAssociationOpen] = useState(false);
  const [associationProvider, setAssociationProvider] = useState('');
  const [associationPatient, setAssociationPatient] = useState('');
  const guideExpanded = guidePreference?.key === guideKey ? guidePreference.expanded : true;
  useEffect(() => {
    if (role !== 'director') return;
    let expanded = true;
    try { expanded = localStorage.getItem(guideKey) !== 'collapsed'; } catch { /* Storage unavailable: use default. */ }
    setGuidePreference({ key: guideKey, expanded });
    setGuideStep(0);
    setWorkspaceTab('directory');
    setRequestFilter('all');
    setPendingAccountsOnly(false);
    setHelpOpen(false);
    setAssociationOpen(false);
    setAssociationProvider('');
    setAssociationPatient('');
  }, [guideKey, role]);
  const toggleGuide = () => {
    const expanded = !guideExpanded;
    setGuidePreference({ key: guideKey, expanded });
    try { localStorage.setItem(guideKey, expanded ? 'expanded' : 'collapsed'); } catch { /* In-memory preference still works. */ }
  };
  const [providers, setProviders] = useState<HealthcareProvider[]>([]);
  const [providerAssociations, setProviderAssociations] = useState<ProviderPatientAssociation[]>([]);
  const [providerAccounts, setProviderAccounts] = useState<{provider_id:string;status:string;user_id:string}[]>([]);
  const [associationLoadError, setAssociationLoadError] = useState<string | null>(null);
  const [requests, setRequests] = useState<ClinicalRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const requestLoadSequence = useRef(0);
  const [requestDocs, setRequestDocs] = useState<{ direction: string; document: ClinicalDocument }[]>([]);
  const [events, setEvents] = useState<RequestEvent[]>([]);
  const [requestDetailError, setRequestDetailError] = useState<string | null>(null);

  const [showNewProvider, setShowNewProvider] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [providerSearch, setProviderSearch] = useState('');
  const [providerForm, setProviderForm] = useState({
    displayName: '', specialty: 'medical_specialist', specialtyOtherLabel: '',
    professionalTitle: '', practiceName: '', officePhone: '', faxNumber: '',
    secureContactEmail: '', officeAddress: '', professionalIdentifier: '', credentials: '',
  });

  const [showNewRequest, setShowNewRequest] = useState(false);
  const [requestForm, setRequestForm] = useState({
    patientId: patients[0]?.id ?? '', providerId: '', requestType: 'general_provider_coordination',
    title: '', description: '', deadlineAt: '', requestedItemsText: '',
  });

  const [uploadCategory, setUploadCategory] = useState('other_clinical_attachment');
  const [uploadClassification, setUploadClassification] = useState('general_care_coordination');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');

  const [planPatientId, setPlanPatientId] = useState(patients[0]?.id ?? '');
  const [plans, setPlans] = useState<CoordinationPlan[]>([]);
  const [showNewPlan, setShowNewPlan] = useState(false);
  const [planForm, setPlanForm] = useState({ title: '', description: '' });
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [planParticipants, setPlanParticipants] = useState<CoordinationPlanParticipant[]>([]);
  const [eligiblePlanStaff, setEligiblePlanStaff] = useState<EligiblePlanStaff[]>([]);
  const [planUpdates, setPlanUpdates] = useState<CoordinationPlanUpdate[]>([]);
  const [newParticipantUserId, setNewParticipantUserId] = useState('');
  const [newParticipantRole, setNewParticipantRole] = useState('');
  const [newExternalProviderId, setNewExternalProviderId] = useState('');
  const [planUpdateText, setPlanUpdateText] = useState('');
  const [report, setReport] = useState<ClinicalCoordinationReport | null>(null);
  const [taskMetrics, setTaskMetrics] = useState<CoordinationTaskMetrics | null>(null);
  const [providerMetrics, setProviderMetrics] = useState<ClinicalProviderPerformance[]>([]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [p, r] = await Promise.all([getProviders(orgId), getClinicalRequests(orgId)]);
      if (p.error) setError(p.error); else setProviders(p.data ?? []);
      if (r.error) setError(r.error); else setRequests(r.data ?? []);
      if (role === 'director') {
        const associations = await getProviderPatientAssociations(orgId);
        setAssociationLoadError(associations.error);
        setProviderAssociations(associations.data ?? []);
        try { setProviderAccounts(await listOrgProviderAccounts(orgId)); }
        catch (e) { setError(e instanceof Error ? e.message : 'Provider account status could not load'); }
        const queue = await getOrganizationReviewDocuments(orgId);
        setReviewDocuments(queue.error ? null : queue.data);
        if (queue.error) setError(queue.error);
        const rep = await getClinicalCoordinationReport(orgId);
        if (!rep.error) setReport(rep.data); else { setReport(null); setError(rep.error); }
        const metrics = await getCoordinationTaskMetrics(orgId);
        if (!metrics.error) setTaskMetrics(metrics.data); else { setTaskMetrics(null); setError(metrics.error); }
        const performance = await getClinicalProviderPerformance(orgId);
        if (!performance.error) setProviderMetrics(performance.data ?? []); else { setProviderMetrics([]); setError(performance.error); }
      }
    } finally {
      setLoading(false);
    }
  }, [orgId, role]);
  useEffect(() => { void refresh(); }, [refresh]);

  const openRequest = useCallback(async (id: string) => {
    const sequence = ++requestLoadSequence.current;
    setSelectedRequestId(id);
    setRequestDetailError(null);
    setEvents([]);
    setRequestDocs([]);
    const [docs, evts] = await Promise.all([getDocumentsForRequest(id), getRequestEvents(id)]);
    if (sequence !== requestLoadSequence.current) return;
    setRequestDocs(docs.data ?? []);
    setEvents(evts.data ?? []);
    setRequestDetailError([docs.error, evts.error].filter((message): message is string => !!message).join(' · ') || null);
  }, []);

  const selectedRequest = requests.find((r) => r.id === selectedRequestId) ?? null;
  const visibleProviderResponses = getVisibleClinicalProviderResponses(events);
  const activitySummary = summarizeClinicalActivity(events, requestDocs);

  const refreshPlans = useCallback(async (patientId: string) => {
    if (!patientId) { setPlans([]); return; }
    const r = await getCoordinationPlans(patientId);
    if (r.error) toast.error(r.error); else setPlans(r.data ?? []);
  }, []);
  useEffect(() => { void refreshPlans(planPatientId); }, [planPatientId, refreshPlans]);

  const openPlan = useCallback(async (id: string) => {
    setSelectedPlanId(id);
    const [p, u, staff] = await Promise.all([
      getCoordinationPlanParticipants(id),
      getCoordinationPlanUpdates(id),
      role === 'director' ? getEligiblePlanStaff(id) : Promise.resolve({ data: [], error: null }),
    ]);
    setPlanParticipants(p.data ?? []);
    setPlanUpdates(u.data ?? []);
    setEligiblePlanStaff(staff.data ?? []);
  }, [role]);
  const selectedPlan = plans.find((p) => p.id === selectedPlanId) ?? null;

  const submitNewPlan = async () => {
    if (!planPatientId || !planForm.title.trim()) { toast.error('A patient and a title are required.'); return; }
    setBusy(true);
    try {
      const r = await createCoordinationPlan(orgId, planPatientId, planForm.title.trim(), planForm.description.trim() || null);
      if (r.error) { toast.error(r.error); return; }
      toast.success('Coordination plan created.');
      setShowNewPlan(false);
      setPlanForm({ title: '', description: '' });
      await refreshPlans(planPatientId);
      if (role === 'director') await refresh();
    } finally { setBusy(false); }
  };

  const doAddParticipant = async (type: 'internal_user' | 'external_provider') => {
    if (!selectedPlanId) return;
    if (type === 'internal_user' && (!newParticipantUserId.trim() || !newParticipantRole.trim())) {
      toast.error('A user ID and a role label are required.'); return;
    }
    if (type === 'external_provider' && (!newExternalProviderId || !newParticipantRole.trim())) {
      toast.error('A provider and a role label are required.'); return;
    }
    setBusy(true);
    try {
      const r = await addCoordinationPlanParticipant({
        planId: selectedPlanId, participantType: type,
        participantUserId: type === 'internal_user' ? newParticipantUserId.trim() : null,
        externalProviderId: type === 'external_provider' ? newExternalProviderId : null,
        roleLabel: newParticipantRole.trim(),
      });
      if (r.error) { toast.error(r.error); return; }
      toast.success('Participant added.');
      setNewParticipantUserId(''); setNewParticipantRole(''); setNewExternalProviderId('');
      await openPlan(selectedPlanId);
    } finally { setBusy(false); }
  };

  const doPostPlanUpdate = async () => {
    if (!selectedPlanId || !planUpdateText.trim()) return;
    setBusy(true);
    try {
      const r = await postCoordinationPlanUpdate(selectedPlanId, planUpdateText.trim());
      if (r.error) { toast.error(r.error); return; }
      setPlanUpdateText('');
      await openPlan(selectedPlanId);
    } finally { setBusy(false); }
  };

  const doClosePlan = async () => {
    if (!selectedPlanId) return;
    const summary = window.prompt('Closing summary for this coordination plan?') ?? '';
    if (!summary.trim()) return;
    setBusy(true);
    try {
      const r = await closeCoordinationPlan(selectedPlanId, summary.trim());
      if (r.error) { toast.error(r.error); return; }
      toast.success('Coordination plan closed.');
      await refreshPlans(planPatientId);
      if (role === 'director') await refresh();
    } finally { setBusy(false); }
  };

  const saveProvider = async () => {
    if (!providerForm.displayName.trim()) { toast.error('Enter a provider name.'); return; }
    setBusy(true);
    try {
      const r = await upsertProvider(orgId, {
        providerId: editingProviderId,
        expectedVersion: editingProviderId ? providers.find((p) => p.id === editingProviderId)?.version : undefined,
        displayName: providerForm.displayName.trim(),
        professionalTitle: providerForm.professionalTitle.trim() || null,
        specialty: providerForm.specialty, specialtyOtherLabel: providerForm.specialty === 'other' ?
          providerForm.specialtyOtherLabel.trim() || null : null,
        practiceName: providerForm.practiceName.trim() || null,
        officePhone: providerForm.officePhone.trim() || null,
        faxNumber: providerForm.faxNumber.trim() || null,
        secureContactEmail: providerForm.secureContactEmail.trim() || null,
        officeAddress: providerForm.officeAddress.trim() || null,
        professionalIdentifier: providerForm.professionalIdentifier.trim() || null,
        credentials: providerForm.credentials.trim() || null,
      });
      if (r.error) { toast.error(r.error); return; }
      toast.success('Provider saved.');
      setShowNewProvider(false);
      setEditingProviderId(null);
      setProviderForm({
        displayName: '', specialty: 'medical_specialist', specialtyOtherLabel: '',
        professionalTitle: '', practiceName: '', officePhone: '', faxNumber: '',
        secureContactEmail: '', officeAddress: '', professionalIdentifier: '', credentials: '',
      });
      await refresh();
    } finally { setBusy(false); }
  };

  const editProvider = (provider: HealthcareProvider) => {
    setEditingProviderId(provider.id);
    setShowNewProvider(true);
    setProviderForm({
      displayName: provider.displayName, specialty: provider.specialty,
      specialtyOtherLabel: provider.specialtyOtherLabel ?? '',
      professionalTitle: provider.professionalTitle ?? '', practiceName: provider.practiceName ?? '',
      officePhone: provider.officePhone ?? '', faxNumber: provider.faxNumber ?? '',
      secureContactEmail: provider.secureContactEmail ?? '', officeAddress: provider.officeAddress ?? '',
      professionalIdentifier: provider.professionalIdentifier ?? '', credentials: provider.credentials ?? '',
    });
  };

  const toggleProvider = async (provider: HealthcareProvider) => {
    if (provider.isActive && !window.confirm('Deactivate this provider for future requests? Existing requests remain unchanged.')) return;
    setBusy(true);
    try {
      const result = await setProviderActive(provider.id, !provider.isActive);
      if (result.error) { toast.error(result.error); return; }
      toast.success(provider.isActive ? 'Provider deactivated.' : 'Provider reactivated.');
      await refresh();
    } finally { setBusy(false); }
  };

  const associate = async (providerId: string, patientId: string) => {
    setBusy(true);
    try {
      const r = await associateProviderWithPatient(patientId, providerId);
      if (r.error) { toast.error(r.error); return; }
      toast.success('Provider associated with patient.');
      await refresh();
    } finally { setBusy(false); }
  };

  const decideProvider = async (providerId: string, approve: boolean) => {
    const evidence = window.prompt(approve
      ? 'Describe the provider identity and professional credential verification evidence (at least 12 characters):'
      : 'Reason for rejecting this provider account (at least 12 characters):');
    if (evidence === null) return;
    if (evidence.trim().length < 12) { toast.error('A justification of at least 12 characters is required.'); return; }
    setBusy(true);
    try {
      await decideProviderAccount(providerId, approve, evidence.trim());
      toast.success(approve ? 'Provider account activated after approval.' : 'Provider account rejected.');
      await refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not decide provider account'); }
    finally { setBusy(false); }
  };

  const submitNewRequest = async () => {
    if (!requestForm.patientId || !requestForm.providerId || !requestForm.title.trim()) {
      toast.error('Patient, provider, and title are required.'); return;
    }
    setBusy(true);
    try {
      const r = await createClinicalRequest({
        organizationId: orgId, patientId: requestForm.patientId, providerId: requestForm.providerId,
        requestType: requestForm.requestType, title: requestForm.title.trim(), description: requestForm.description.trim() || null,
        requestedItems: requestForm.requestedItemsText.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
        deadlineAt: requestForm.deadlineAt || null, followUpOwnerId: userId,
      });
      if (r.error) { toast.error(r.error); return; }
      toast.success('Request created as a draft.');
      setShowNewRequest(false);
      setRequestForm({ patientId: patients[0]?.id ?? '', providerId: '', requestType: 'general_provider_coordination', title: '', description: '', deadlineAt: '', requestedItemsText: '' });
      await refresh();
    } finally { setBusy(false); }
  };

  const doSend = async (requestId: string, resend: boolean) => {
    setBusy(true);
    try {
      const r = resend ? await resendClinicalRequestInvitation(requestId) : await sendClinicalRequest(requestId);
      if (r.error || !r.data) { toast.error(r.error ?? 'Could not send this request.'); return; }
      const requestRecord = requests.find(request => request.id === requestId);
      const approvedProvider = requestRecord && providerAccounts.some(
        account => account.provider_id === requestRecord.providerId && account.status === 'active');
      if (approvedProvider && requestRecord) {
        // An approved provider's generic email links to their persistent
        // Haneen Inbox. Create its patient-scoped thread before notifying.
        // Deterministic clientMessageId prevents duplicate initial messages
        // when a request invitation is resent.
        try {
          const threadId = await openProviderThread(orgId, requestRecord.patientId, requestRecord.providerId);
          const items = Array.isArray(requestRecord.requestedItems)
            ? requestRecord.requestedItems.filter((item): item is string => typeof item === 'string').join('\n')
            : '';
          const message = [
            `Clinical request: ${requestRecord.title}`,
            requestRecord.description?.trim() ?? '',
            items ? `Requested items:\n${items}` : '',
            requestRecord.deadlineAt ? `Requested response by: ${new Date(requestRecord.deadlineAt).toLocaleDateString()}` : '',
          ].filter(Boolean).join('\n\n');
          await postProviderMessage(threadId, message, requestId);
        } catch (e) {
          toast.error('Request recorded, but the approved provider inbox could not be updated. No notification was sent: ' +
            (e instanceof Error ? e.message : 'unknown error'));
          await refresh();
          return;
        }
      }
      const note = await sendClinicalRequestNotification(requestId, r.data.rawToken);
      if (note.error) toast.error(`Request ${resend ? 'resent' : 'sent'}, but the notification email failed: ${note.error}`);
      else toast.success(`Request ${resend ? 'resent' : 'sent'} and the provider has been notified.`);
      await refresh();
      if (selectedRequestId === requestId) await openRequest(requestId);
    } finally { setBusy(false); }
  };

  const doCancel = async (requestId: string) => {
    const reason = window.prompt('Reason for cancelling this request?') ?? '';
    if (!reason.trim()) return;
    setBusy(true);
    try {
      const r = await cancelClinicalRequest(requestId, reason.trim());
      if (r.error) { toast.error(r.error); return; }
      toast.success('Request cancelled.');
      await refresh();
      if (selectedRequestId === requestId) await openRequest(requestId);
    } finally { setBusy(false); }
  };

  const doRevoke = async (requestId: string) => {
    setBusy(true);
    try {
      const r = await revokeClinicalRequestAccess(requestId);
      if (r.error) { toast.error(r.error); return; }
      toast.success('External access revoked.');
      await refresh();
      if (selectedRequestId === requestId) await openRequest(requestId);
    } finally { setBusy(false); }
  };

  const doUpload = async () => {
    if (!uploadFile || !selectedRequest) return;
    setBusy(true);
    try {
      const r = await uploadInternalDocument({
        organizationId: orgId, patientId: selectedRequest.patientId, category: uploadCategory,
        classification: uploadClassification, file: uploadFile, uploadedBy: userId,
      });
      if (r.error) { toast.error(r.error); return; }
      if (!r.data) { toast.error('Document metadata missing after upload.'); return; }
      const attached = await attachInternalDocumentToRequest(selectedRequest.id, r.data.id);
      if (attached.error) {
        toast.error('File uploaded but could not be attached to this request: ' + attached.error);
        return;
      }
      toast.success(`${uploadFile.name} uploaded and attached to this request (not shared externally).`);
      setUploadFile(null);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
      await openRequest(selectedRequest.id);
      if (role === 'director') await refresh();
    } finally { setBusy(false); }
  };

  const doShare = async (doc: ClinicalDocument) => {
    if (!selectedRequest || busy) return;
    if (!window.confirm(`Share ${doc.originalFilename} securely with the verified provider assigned to this patient? The provider will be able to access it after signing in.`)) return;
    setBusy(true);
    try {
      const r = await shareClinicalDocumentWithProvider(selectedRequest.id, doc.id);
      if (r.error) { toast.error(r.error); return; }
      toast.success('Reviewed document shared securely with the authorized provider.');
      await openRequest(selectedRequest.id);
      if (role === 'director') await refresh();
    } finally { setBusy(false); }
  };

  const doDownload = async (doc: ClinicalDocument) => {
    const r = await getSignedDownloadUrl(doc.storagePath, doc.originalFilename);
    if (r.error || !r.url) { toast.error(r.error ?? 'Could not generate a download link.'); return; }
    window.open(r.url, '_blank', 'noopener,noreferrer');
  };

  const doAdministrativeReview = async (documentId: string, decision: string) => {
    const notes = reviewNotes.trim() || `Marked ${decision.replace(/_/g, ' ')}.`;
    setBusy(true);
    try {
      const r = await reviewClinicalDocument(documentId, decision, notes);
      if (r.error) { toast.error(r.error); return; }
      toast.success('Review recorded.');
      setReviewNotes('');
      if (selectedRequestId) await openRequest(selectedRequestId);
      if (role === 'director') await refresh();
    } finally { setBusy(false); }
  };

  const doPublishToPatient = async (doc: ClinicalDocument) => {
    if (!window.confirm('Share this reviewed provider document with the patient portal?')) return;
    setBusy(true);
    try {
      const result = await publishProviderDocumentToPatient(doc.id);
      if (result.error) { toast.error(result.error); return; }
      toast.success('Reviewed provider document shared with the patient portal.');
      if (selectedRequestId) await openRequest(selectedRequestId);
      if (role === 'director') await refresh();
    } finally { setBusy(false); }
  };

  const doClinicalApprove = async (documentId: string) => {
    const notes = reviewNotes.trim() || 'Reviewed and approved.';
    setBusy(true);
    try {
      const r = await clinicalApproveDocument(documentId, notes);
      if (r.error) { toast.error(r.error); return; }
      toast.success('Clinically approved.');
      setReviewNotes('');
      if (selectedRequestId) await openRequest(selectedRequestId);
      await refresh();
    } finally { setBusy(false); }
  };

  const guideSteps = [
    { title: 'Add a healthcare provider', detail: 'Register the physician, therapist or specialist once. Enter professional contact information. Directory registration does not grant patient access.', target: 'hcn-clinical-directory' },
    { title: 'Associate the provider with a patient', detail: 'Find the provider in the directory and choose Associate with patient. Confirm an appropriate care relationship. One provider may care for multiple patients.', target: 'hcn-clinical-directory' },
    { title: 'Create and send a clinical request', detail: 'Choose the patient and provider, enter a title, instructions and requested items, and create a draft. Attach documents securely, then send the request when ready.', target: 'hcn-clinical-requests' },
    { title: 'Receive the provider response', detail: 'Open the request to read secure provider responses and documents, or use Provider Conversations. Direct replies to notification emails are not imported into request history.', target: 'hcn-clinical-conversations' },
    { title: 'Review documents and obtain clinical approval', detail: 'Open the relevant request and check submitted documents for administrative completeness. Forward clinical decisions to an authorized clinical professional; the Director role alone does not confer clinical approval authority.', target: 'hcn-clinical-requests' },
    { title: 'Complete coordination and follow-up', detail: 'Use coordination plans to assign responsibilities, track tasks and caregiver acknowledgements. Close the plan when applicable requirements are satisfied.', target: 'hcn-clinical-plans' },
  ];
  const tabs = [
    ['directory', 'Provider Directory'], ['requests', 'Clinical Requests'], ['conversations', 'Conversations'],
    ['reviews', 'Review & Approvals'], ['plans', 'Care Plans & Tasks'], ['performance', 'Performance'], ['history', 'Event History'],
  ];
  const chooseTab = (tab: string) => {
    setWorkspaceTab(tab);
    setRequestFilter('all');
    setPendingAccountsOnly(false);
  };
  const goToSection = (id: string) => {
    const target = id === 'hcn-clinical-directory' ? 'directory' : id === 'hcn-clinical-requests' ? 'requests' : id === 'hcn-clinical-conversations' ? 'conversations' : 'plans';
    chooseTab(target);
  };
  const pendingAccounts = providerAccounts.filter(a => a.status === 'pending').length;
  const attention = [
    { count: pendingAccounts, title: 'Provider account verification', detail: 'Review professional identity before approving account access.', action: () => { chooseTab('directory'); setPendingAccountsOnly(true); } },
    { count: report?.requestsOverdue ?? 0, title: 'Provider responses overdue', detail: 'Review the deadline and determine whether follow-up or escalation is needed.', action: () => { chooseTab('requests'); setRequestFilter('overdue'); } },
    { count: report?.documentsPendingAdministrativeReview ?? 0, title: 'Documents awaiting review', detail: 'Check submitted documents for administrative completeness.', action: () => { chooseTab('reviews'); setRequestFilter('review'); } },
    { count: report?.documentsPendingClinicalApproval ?? 0, title: 'Clinical approvals required', detail: 'Coordinate review by an authorized clinical professional.', action: () => { chooseTab('reviews'); setRequestFilter('approval'); } },
  ];
  const shownRequests = requests.filter(r => requestFilter === 'all' ||
    (requestFilter === 'overdue' && ['sent', 'response_received'].includes(r.status) && !!r.deadlineAt && new Date(r.deadlineAt).getTime() <= Date.now()));
  const showRequestList = role !== 'director' || workspaceTab === 'requests';
  return (
    <section aria-label="Clinical Coordination" className="rounded-2xl border border-ent-line bg-white p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-bold text-ent-ink"><Stethoscope className="h-5 w-5" /> Clinical Coordination</h2>
        <button type="button" aria-label="Refresh" onClick={() => { void refresh(); }} className="rounded-xl border border-ent-line p-2"><RefreshCw className="h-4 w-4" /></button>
      </div>
      <p className="text-xs text-ent-muted">
        Manage healthcare provider contacts and structured requests for medical documentation, clinical clarification,
        and coordinated care — with secure, verified, time-limited external access for providers who do not use Haneen directly.
      </p>
      {role === 'director' && (
        <div className="rounded-xl border border-ent-line bg-ent-pale p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-ent-ink">Getting started with Clinical Coordination</h3>
            <div className="flex flex-wrap gap-2">
              <button type="button" aria-expanded={guideExpanded} aria-controls="hcn-clinical-guide" onClick={toggleGuide} className="rounded-lg border border-ent-line px-3 py-2 text-xs">{guideExpanded ? 'Collapse guide' : 'Expand guide'}</button>
              <button type="button" ref={helpTriggerRef} aria-expanded={helpOpen} aria-controls="hcn-clinical-help" onClick={() => setHelpOpen(v => !v)} className="rounded-lg border border-ent-line px-3 py-2 text-xs">Help &amp; instructions</button>
            </div>
          </div>
          {guideExpanded && <div id="hcn-clinical-guide" className="space-y-3">
            <p className="text-sm text-ent-muted">Follow these six steps to coordinate care successfully. Select any step for instructions.</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2">
              {guideSteps.map((step, index) => <button key={step.title} type="button" aria-pressed={guideStep === index} onClick={() => setGuideStep(index)} className={`rounded-lg border p-2 text-xs text-left ${guideStep === index ? 'border-ent-bronze bg-white font-semibold' : 'border-ent-line'}`}>{index + 1}. {step.title}</button>)}
            </div>
            <div className="rounded-lg bg-white p-3 space-y-2">
              <h4 className="text-sm font-semibold">{guideSteps[guideStep].title}</h4>
              <p className="text-sm text-ent-muted">{guideSteps[guideStep].detail}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="rounded-lg border border-ent-line px-3 py-2 text-xs" onClick={() => {
                  if (guideStep === 0) setShowNewProvider(true);
                  if (guideStep === 1) { setAssociationOpen(true); setAssociationProvider(''); setAssociationPatient(''); }
                  if (guideStep === 2) setShowNewRequest(true);
                  if (guideStep === 4) chooseTab('reviews'); else goToSection(guideSteps[guideStep].target);
                }}>Go to this step</button>
                <button type="button" className="rounded-lg border border-ent-line px-3 py-2 text-xs" onClick={() => setGuideStep((guideStep + 1) % guideSteps.length)}>{guideStep === 5 ? 'Start again' : 'Next step'}</button>
              </div>
            </div>
            <details className="text-sm"><summary className="cursor-pointer font-semibold">View a real-world example</summary><p className="mt-2">A caregiver reports dizziness after a medication change. Follow urgent escalation protocols when applicable. Locate the physician, confirm the patient relationship, send a clarification request, review the response with authorized clinical staff, and track approved follow-up instructions.</p></details>
          </div>}
          {helpOpen && <aside id="hcn-clinical-help" role="dialog" aria-modal="true" aria-label="Clinical Coordination Help"
            onKeyDown={event => {
              if (event.key === 'Escape') { event.preventDefault(); setHelpOpen(false); return; }
              if (event.key !== 'Tab') return;
              const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
                'button:not([disabled]), summary, a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
              )).filter(node => node.getClientRects().length > 0);
              if (!controls.length) return;
              if (event.shiftKey && document.activeElement === controls[0]) {
                event.preventDefault(); controls[controls.length - 1].focus();
              } else if (!event.shiftKey && document.activeElement === controls[controls.length - 1]) {
                event.preventDefault(); controls[0].focus();
              }
            }} className="fixed inset-y-0 right-0 z-50 w-full max-w-md overflow-y-auto border-l border-ent-line bg-white p-5 shadow-xl space-y-3"><button type="button" className="rounded-lg border border-ent-line px-3 py-2 text-xs" ref={helpCloseRef} onClick={() => setHelpOpen(false)}>Close help</button>
            <h4 className="font-semibold text-sm">Clinical Coordination Help</h4>
            {[
              ['Does a provider need a staff license?', 'External providers may use the secure request workflow without a regular Haneen staff license.'],
              ['What does Account not claimed mean?', 'The directory contact has not activated a provider account. Registration and access authorization are separate.'],
              ['Do I verify a provider every time?', 'Account verification is distinct from individual secure request access, which may expire or be revoked.'],
              ['Can a provider work with multiple patients?', 'Yes. Manage each patient’s care relationship in the directory.'],
              ['When should I close a clinical request?', 'After all required documentation, review, approval and follow-up have been satisfied, use the applicable existing request workflow.'],
              ['Can I send documents?', 'Upload documents to the request and use the authorized sharing action. Internal uploads are not automatically shared externally.'],
              ['Who can approve clinical decisions?', 'Administrative review is distinct from approval by an appropriately authorized clinical professional.'],
              ['What if a response is overdue?', 'Review the deadline and request activity and follow your organization’s follow-up or escalation procedure.'],
            ].map(([question, answer]) => <details key={question} className="border-b border-ent-line pb-2 text-sm"><summary className="cursor-pointer font-medium">{question}</summary><p className="mt-1 text-ent-muted">{answer}</p></details>)}
            <p className="text-xs font-semibold text-ent-rust">For urgent medical concerns, follow emergency and clinical escalation protocols. Do not wait for an electronic response.</p>
          </aside>}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-ent-rust">Could not load clinical coordination data: {error}</p>}

      {role === 'director' && <div className="space-y-3">
        <h3 className="font-semibold text-ent-ink">What would you like to do?</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {[
            ['Add a healthcare provider', 'Register a physician, therapist or specialist.', () => { chooseTab('directory'); setShowNewProvider(true); }],
            ['Associate a patient', 'Connect a patient to their healthcare provider.', () => { chooseTab('directory'); setAssociationOpen(true); setAssociationProvider(''); setAssociationPatient(''); }],
            ['Create clinical request', 'Request records, guidance or clarification.', () => { chooseTab('requests'); setShowNewRequest(true); }],
            ['Provider conversations', 'Read responses and communicate securely.', () => chooseTab('conversations')],
          ].map(([title, detail, action]) => <button key={String(title)} type="button" onClick={action as () => void} className="rounded-xl border border-ent-line bg-white p-3 text-left hover:bg-ent-pale"><span className="block font-semibold text-sm">{String(title)}</span><span className="block text-xs text-ent-muted mt-1">{String(detail)}</span></button>)}
        </div>
        <section aria-label="Needs Your Attention" className="rounded-xl border border-ent-line p-3 space-y-2">
          <h3 className="font-semibold text-ent-ink">Needs Your Attention</h3>
          {attention.filter(item => item.count > 0).map(item => <div key={item.title} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-l-4 border-ent-amber bg-ent-pale p-3">
            <div><h4 className="text-sm font-semibold">{item.count} · {item.title}</h4><p className="text-xs text-ent-muted">{item.detail}</p></div>
            <button type="button" onClick={item.action} className="rounded-lg border border-ent-line bg-white px-3 py-2 text-xs font-semibold">Review {item.title.toLowerCase()}</button>
          </div>)}
          {loading ? <p role="status" className="text-xs">Checking outstanding work…</p> : error || !report ? <p className="text-xs text-ent-rust">Some coordination information is unavailable. Do not assume all work is complete.</p> : attention.every(item => item.count === 0) && <p className="text-xs text-ent-muted">No outstanding provider or document items in this summary.</p>}
        </section>
      </div>}
      {role === 'director' && (
        <section aria-label="Clinical Coordination Overview" className="space-y-2">
          <h3 className="font-semibold text-ent-ink">Clinical Coordination Overview</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2">
            {[
              { label: 'Open tasks', value: taskMetrics?.activeTasks, action: () => chooseTab('plans') },
              { label: 'Overdue tasks', value: taskMetrics?.overdueTasks, action: () => chooseTab('plans') },
              { label: 'Documents to review', value: report?.documentsPendingAdministrativeReview, action: () => { chooseTab('reviews'); setRequestFilter('review'); } },
              { label: 'Clinical approvals', value: report?.documentsPendingClinicalApproval, action: () => { chooseTab('reviews'); setRequestFilter('approval'); } },
              { label: 'Overdue requests', value: report?.requestsOverdue, action: () => { chooseTab('requests'); setRequestFilter('overdue'); } },
              { label: 'Active care coordination plans', value: report?.activeCoordinationPlans, action: () => chooseTab('plans') },
            ].map(item => <button key={item.label} type="button" onClick={item.action} className="min-w-0 rounded-xl border border-ent-line bg-white p-3 text-center hover:bg-ent-pale">
              <span className="block text-xl font-bold text-ent-ink">{loading ? '…' : item.value ?? '—'}</span>
              <span className="block text-xs text-ent-muted break-words">{item.label}</span>
            </button>)}
          </div>
        </section>
      )}
      {role === 'director' && (
        <nav aria-label="Clinical Coordination workspace" className="flex flex-wrap gap-1 border-b border-ent-line pb-2">
          {tabs.map(([id, label]) => <button type="button" key={id} aria-pressed={workspaceTab === id} onClick={() => chooseTab(id)} className={`rounded-lg px-3 py-2 text-xs ${workspaceTab === id ? 'bg-ent-pale font-semibold border border-ent-line' : 'text-ent-muted'}`}>{label}</button>)}
        </nav>
      )}
      {role === 'director' && workspaceTab === 'plans' && taskMetrics && (
        <div aria-label="Coordination task metrics" className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {[
            ['Tasks unable to proceed', taskMetrics.blockedTasks],
            ['Completed tasks requiring review', taskMetrics.reviewPending],
            ['Caregivers awaiting confirmation', taskMetrics.unacknowledgedInstructions],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-lg border border-ent-line p-2 text-center">
              <div className="text-lg font-bold text-ent-ink">{value}</div>
              <div className="text-xs text-ent-muted">{label}</div>
            </div>
          ))}
        </div>
      )}

      {role === 'director' && workspaceTab === 'performance' && (
        <section aria-label="Provider response performance" className="rounded-xl border border-ent-line p-3 space-y-2">
          <h3 className="text-sm font-semibold">Provider response performance</h3>
          <p className="text-xs text-ent-muted">Operational metrics only; hours measure first response since sending.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead><tr className="border-b border-ent-line">
                <th className="p-2">Provider</th><th className="p-2">Total</th><th className="p-2">Pending</th>
                <th className="p-2">Overdue</th><th className="p-2">Requests with provider responses</th><th className="p-2">Average first response time</th>
              </tr></thead>
              <tbody>{providerMetrics.map((p) => (
                <tr key={p.providerId} className="border-b border-ent-line/40">
                  <td className="p-2 font-medium">{p.providerName}</td>
                  <td className="p-2">{p.totalRequests}</td><td className="p-2">{p.awaitingResponse}</td>
                  <td className="p-2">{p.overdueRequests}</td><td className="p-2">{p.responsesReceived}</td>
                  <td className="p-2">{p.averageResponseHours === null ? '—' : p.averageResponseHours + ' hours'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      )}

      {/* Provider directory */}
      <div hidden={role === 'director' && workspaceTab !== 'directory'} id="hcn-clinical-directory" className="rounded-xl border border-ent-line p-3 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-sm">Healthcare Provider Directory</h3>
          {role === 'director' && (
            <button type="button" className="rounded-lg border border-ent-line px-3 py-1 text-xs font-semibold" onClick={() => setShowNewProvider((v) => !v)}>
              <UserPlus className="h-3 w-3 inline mr-1" /> {showNewProvider ? 'Close form' : 'Add provider'}
            </button>
          )}
        </div>
        {role === 'director' && <p className="text-xs text-ent-muted">Register each healthcare professional once. Manage patient associations when care relationships change. Review account identity before granting access.</p>}
        {role === 'director' && associationOpen && <div className="rounded-lg border border-ent-line bg-ent-pale p-3 space-y-2" aria-label="Associate a patient">
          <div className="flex items-center justify-between gap-2"><h4 className="font-semibold text-sm">Associate a patient</h4><button type="button" className="text-xs underline" onClick={() => setAssociationOpen(false)}>Close association form</button></div>
          <p className="text-xs text-ent-muted">Confirm the provider has an appropriate care relationship with this patient. Association alone does not grant access.</p>
          <label className="block text-sm">Healthcare provider<select className="block w-full rounded-lg border border-ent-line p-2" value={associationProvider} onChange={e => setAssociationProvider(e.target.value)}><option value="">Select provider…</option>{providers.filter(p => p.isActive).map(p => <option key={p.id} value={p.id}>{p.displayName}</option>)}</select></label>
          <label className="block text-sm">Patient<select className="block w-full rounded-lg border border-ent-line p-2" value={associationPatient} onChange={e => setAssociationPatient(e.target.value)}><option value="">Select patient…</option>{patients.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          {!providers.some(p => p.isActive) && <p className="text-xs text-ent-muted">Add an active healthcare provider first.</p>}
          <button type="button" disabled={busy || !associationProvider || !associationPatient} className="rounded-lg bg-ent-bronze px-3 py-2 text-xs font-semibold text-white disabled:opacity-50" onClick={() => { void associate(associationProvider, associationPatient); }}>Save association</button>
        </div>}
        {pendingAccountsOnly && <button type="button" className="text-xs underline" onClick={() => setPendingAccountsOnly(false)}>Show all providers</button>}
        {showNewProvider && role === 'director' && (
          <div className="rounded-lg bg-ent-pale p-3 space-y-2">
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Provider or practice name"
              value={providerForm.displayName} onChange={(e) => setProviderForm((f) => ({ ...f, displayName: e.target.value }))} />
            <select className="block w-full rounded-lg border border-ent-line p-2 text-sm" value={providerForm.specialty}
              onChange={(e) => setProviderForm((f) => ({ ...f, specialty: e.target.value }))}>
              {PROVIDER_SPECIALTIES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Practice name (optional)"
              value={providerForm.practiceName} onChange={(e) => setProviderForm((f) => ({ ...f, practiceName: e.target.value }))} />
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Office phone (optional)"
              value={providerForm.officePhone} onChange={(e) => setProviderForm((f) => ({ ...f, officePhone: e.target.value }))} />
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Secure contact email (used for external access, optional)"
              value={providerForm.secureContactEmail} onChange={(e) => setProviderForm((f) => ({ ...f, secureContactEmail: e.target.value }))} />
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Professional title"
              value={providerForm.professionalTitle} onChange={(e) => setProviderForm((f) => ({ ...f, professionalTitle: e.target.value }))} />
            {providerForm.specialty === 'other' && (
              <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Specify specialty"
                value={providerForm.specialtyOtherLabel} onChange={(e) => setProviderForm((f) => ({ ...f, specialtyOtherLabel: e.target.value }))} />
            )}
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Fax number"
              value={providerForm.faxNumber} onChange={(e) => setProviderForm((f) => ({ ...f, faxNumber: e.target.value }))} />
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Office address"
              value={providerForm.officeAddress} onChange={(e) => setProviderForm((f) => ({ ...f, officeAddress: e.target.value }))} />
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="NPI or other professional identifier"
              value={providerForm.professionalIdentifier} onChange={(e) => setProviderForm((f) => ({ ...f, professionalIdentifier: e.target.value }))} />
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Credentials"
              value={providerForm.credentials} onChange={(e) => setProviderForm((f) => ({ ...f, credentials: e.target.value }))} />
            <button type="button" disabled={busy} onClick={() => { void saveProvider(); }} className="rounded-lg bg-ent-bronze px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{editingProviderId ? 'Save changes' : 'Save provider'}</button>
          </div>
        )}
        <input aria-label="Search healthcare directory" className="w-full rounded-lg border border-ent-line p-2 text-sm"
          placeholder="Search by provider, specialty or practice"
          value={providerSearch} onChange={(e) => setProviderSearch(e.target.value)} />
        {loading ? <p role="status" className="text-sm">Loading…</p> : providers.length === 0 ? <p className="text-sm text-ent-muted">No providers in the directory yet. Add your first physician, therapist or specialist to begin.</p> : (
          <ul className="space-y-1">
            {providers.filter((p) => (!pendingAccountsOnly || providerAccounts.some(a => a.provider_id === p.id && a.status === 'pending')) && [p.displayName, p.practiceName, p.specialty].some((value) =>
              (value ?? '').toLowerCase().includes(providerSearch.toLowerCase().trim())
            )).map((p) => (
              <li key={p.id} className={role === 'director' ? 'flex flex-wrap items-center justify-between gap-3 text-sm rounded-xl border border-ent-line p-3' : 'flex flex-wrap items-center justify-between gap-2 text-sm border-b border-ent-line/50 pb-2'}>
                <div className="min-w-0">
                  <span>{p.displayName} <span className="text-ent-muted">({PROVIDER_SPECIALTIES.find((s) => s.value === p.specialty)?.label ?? p.specialty})</span></span>
                  {role === 'director' && <p className="text-xs text-ent-muted mt-1">{(() => { const status = providerAccounts.find(a=>a.provider_id===p.id)?.status; return status === 'pending' ? 'Account verification pending' : status ? 'Account: ' + status : 'Provider has not activated account'; })()}</p>}
                  {role === 'director' && (
                    <p className="text-xs text-ent-muted mt-1 whitespace-normal break-words"
                      aria-label={`Associated patients for ${p.displayName}`}>
                      <span className="font-semibold">Associated patients: </span>
                      {associationLoadError ? (
                        <span role="alert">Could not load associations: {associationLoadError}</span>
                      ) : (() => {
                        const linked = patients.filter((patient) =>
                          providerAssociations.some((association) =>
                            association.providerId === p.id && association.patientId === patient.id));
                        return linked.length ? linked.map((patient) => patient.name).join(', ') : 'No associated patients. Associate a patient to begin.';
                      })()}
                    </p>
                  )}
                </div>
                {role === 'director' && (
                  <div className="flex flex-wrap items-center gap-2">
                    {providerAccounts.find(a=>a.provider_id===p.id)?.status==='pending' && (
                      <button type="button" disabled={busy} className="rounded border border-ent-green px-2 py-1 text-xs"
                        onClick={()=>{void decideProvider(p.id,true);}}>Verify &amp; approve account</button>
                    )}
                    {providerAccounts.find(a=>a.provider_id===p.id)?.status==='pending' && (
                      <button type="button" disabled={busy} className="rounded border border-ent-line px-2 py-1 text-xs"
                        onClick={()=>{void decideProvider(p.id,false);}}>Reject</button>
                    )}
                    <button type="button" disabled={busy} className="rounded border border-ent-line px-2 py-1 text-xs"
                      onClick={() => editProvider(p)}>Edit</button>
                    <button type="button" disabled={busy} className="rounded border border-ent-line px-2 py-1 text-xs"
                      onClick={() => { void toggleProvider(p); }}>{p.isActive ? 'Deactivate' : 'Reactivate'}</button>
                    {patients.length > 0 && p.isActive && (
                      <select className="rounded-lg border border-ent-line p-1 text-xs" defaultValue=""
                        onChange={(e) => { if (e.target.value) { void associate(p.id, e.target.value); e.target.value = ''; } }}>
                        <option value="">Associate with patient…</option>
                        {patients.map((pt) => <option key={pt.id} value={pt.id}>{pt.name}</option>)}
                      </select>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {role === 'director' && (
        <div hidden={workspaceTab !== 'conversations'} id="hcn-clinical-conversations"><p className="text-xs text-ent-muted mb-2">Read secure provider messages and continue conversations when additional information is needed.</p><DirectorProviderConversations organizationId={orgId} userId={userId}
          patients={patients} providers={providers} onDirectorReview={refresh} /></div>
      )}

      {role === 'director' && workspaceTab === 'reviews' && (
        <section aria-label="Document review and clinical approvals" className="rounded-xl border border-ent-line p-3 space-y-3">
          <h3 className="font-semibold text-sm">Document Review &amp; Clinical Approvals</h3>
          <p className="text-sm text-ent-muted">Confirm administrative completeness and coordinate clinical review. Only an authorized clinical professional may approve clinical decisions.</p>
          <div className="flex flex-wrap gap-2">
            {([['all', 'All outstanding documents'], ['review', 'Administrative review'], ['approval', 'Clinical approval']] as const).map(([filter, label]) => <button key={filter} type="button" aria-pressed={requestFilter === filter} onClick={() => setRequestFilter(filter)} className="rounded-lg border border-ent-line px-3 py-2 text-xs">{label}</button>)}
          </div>
          <label className="block text-xs">Document review notes<input className="block w-full rounded-lg border border-ent-line p-2 text-sm" value={reviewNotes} onChange={e => setReviewNotes(e.target.value)} placeholder="Administrative review notes" /></label>
          {loading ? <p role="status" className="text-sm">Loading review queue…</p> : reviewDocuments === null ? <p role="alert" className="text-sm text-ent-rust">Review queue unavailable. Refresh to retry.</p> : (() => {
            const visible = reviewDocuments.filter(doc => requestFilter === 'all' || (requestFilter === 'review' && doc.reviewStatus === 'received_unreviewed') || (requestFilter === 'approval' && doc.reviewStatus === 'forwarded_for_clinical_review'));
            return visible.length === 0 ? <p className="text-sm text-ent-muted">No authorized documents match this review queue.</p> : <ul className="space-y-2">{visible.map(doc => <li key={doc.id} className="rounded-lg border border-ent-line p-3 space-y-2">
              <div className="font-semibold text-sm break-words">{doc.originalFilename}</div>
              <p className="text-xs text-ent-muted">{patients.find(patient => patient.id === doc.patientId)?.name ?? 'Authorized patient record'} · {doc.reviewStatus === 'received_unreviewed' ? 'Awaiting administrative review' : 'Awaiting authorized clinical approval'}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => { void doDownload(doc); }} className="rounded border border-ent-line px-2 py-1 text-xs">Download</button>
                {doc.reviewStatus === 'received_unreviewed' && <>
                  <button type="button" disabled={busy} onClick={() => { void doAdministrativeReview(doc.id, 'accepted'); }} className="rounded border border-ent-green px-2 py-1 text-xs">Accept</button>
                  <button type="button" disabled={busy} onClick={() => { void doAdministrativeReview(doc.id, 'revision_required'); }} className="rounded border border-ent-amber px-2 py-1 text-xs">Needs revision</button>
                  <button type="button" disabled={busy} onClick={() => { void doAdministrativeReview(doc.id, 'forwarded_for_clinical_review'); }} className="rounded border border-ent-line px-2 py-1 text-xs">Forward for clinical review</button>
                </>}
              </div>
            </li>)}</ul>;
          })()}
        </section>
      )}

      {role === 'director' && workspaceTab === 'history' && (
        <section aria-label="Clinical event history" className="rounded-xl border border-ent-line p-3 space-y-3">
          <h3 className="font-semibold text-sm">Event History</h3>
          <p className="text-sm text-ent-muted">Review the concise activity summary for a clinical request, including delivery, provider responses and document activity.</p>
          <label className="block text-xs">Clinical request
            <select className="block w-full rounded-lg border border-ent-line p-2 text-sm" value={selectedRequestId ?? ''} onChange={e => {
              if (e.target.value) void openRequest(e.target.value);
              else { ++requestLoadSequence.current; setSelectedRequestId(null); setEvents([]); setRequestDocs([]); setRequestDetailError(null); }
            }}>
              <option value="">Select a clinical request…</option>
              {requests.map(request => <option key={request.id} value={request.id}>{request.title}</option>)}
            </select>
          </label>
          {requestDetailError ? <p role="alert" className="text-sm text-ent-rust">Could not load request history: {requestDetailError}</p> :
            !selectedRequest ? <p className="text-xs text-ent-muted">Select a clinical request to view its history.</p> :
            activitySummary.length === 0 ? <p className="text-xs text-ent-muted">No delivery, response, or document activity yet.</p> :
            <ul aria-label="Request activity summary" className="space-y-2">{activitySummary.map(item => (
              <li key={item.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ent-line p-2 text-xs">
                <span>{item.label}</span><time className="text-ent-muted" dateTime={item.occurredAt}>{new Date(item.occurredAt).toLocaleString()}</time>
              </li>
            ))}</ul>}
        </section>
      )}

      {/* Request list */}
      <section hidden={!showRequestList} id="hcn-clinical-requests" role="region" aria-label="Clinical Requests" className="rounded-xl border border-ent-line p-3 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-sm">Clinical Requests</h3>
          {role === 'director' && (
            <button type="button" className="rounded-lg border border-ent-line px-3 py-1 text-xs font-semibold" onClick={() => setShowNewRequest((v) => !v)}>New request</button>
          )}
        </div>
        {role === 'director' && <p className="text-xs text-ent-muted">{workspaceTab === 'reviews' ? 'Select a request to review documents and coordinate clinical approval.' : workspaceTab === 'history' ? 'Select a request to view its clinical activity summary.' : 'Create a draft, attach supporting documents securely, then send and track the response.'}</p>}
        {requestFilter !== 'all' && <button type="button" className="text-xs underline" onClick={() => setRequestFilter('all')}>Show all requests</button>}
        {showNewRequest && role === 'director' && (
          <div className="rounded-lg bg-ent-pale p-3 space-y-2">
            <select className="block w-full rounded-lg border border-ent-line p-2 text-sm" value={requestForm.patientId} onChange={(e) => setRequestForm((f) => ({ ...f, patientId: e.target.value }))}>
              <option value="">Select patient…</option>
              {patients.map((pt) => <option key={pt.id} value={pt.id}>{pt.name}</option>)}
            </select>
            <select className="block w-full rounded-lg border border-ent-line p-2 text-sm" value={requestForm.providerId} onChange={(e) => setRequestForm((f) => ({ ...f, providerId: e.target.value }))}>
              <option value="">Select provider…</option>
              {providers.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
            </select>
            <select className="block w-full rounded-lg border border-ent-line p-2 text-sm" value={requestForm.requestType} onChange={(e) => setRequestForm((f) => ({ ...f, requestType: e.target.value }))}>
              {REQUEST_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Title" value={requestForm.title} onChange={(e) => setRequestForm((f) => ({ ...f, title: e.target.value }))} />
            <textarea className="block w-full rounded-lg border border-ent-line p-2 text-sm" rows={2} placeholder="Description (optional)" value={requestForm.description} onChange={(e) => setRequestForm((f) => ({ ...f, description: e.target.value }))} />
            <label className="block text-xs">Requested items (one per line)
              <textarea rows={3} className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="e.g. Updated discharge instructions"
                value={requestForm.requestedItemsText} onChange={(e) => setRequestForm((f) => ({ ...f, requestedItemsText: e.target.value }))} />
            </label>
            <input type="date" className="block w-full rounded-lg border border-ent-line p-2 text-sm" value={requestForm.deadlineAt} onChange={(e) => setRequestForm((f) => ({ ...f, deadlineAt: e.target.value }))} />
            <button type="button" disabled={busy} onClick={() => { void submitNewRequest(); }} className="rounded-lg bg-ent-bronze px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">Create as draft</button>
          </div>
        )}
        {loading ? <p role="status" className="text-sm">Loading…</p> : shownRequests.length === 0 ? <p className="text-sm text-ent-muted">No matching clinical requests. Create a request when you need information from a healthcare provider.</p> : (
          <ul className="space-y-2">
            {shownRequests.map((r) => (
              <li key={r.id} className={`rounded-xl border p-2 cursor-pointer ${selectedRequestId === r.id ? 'border-ent-bronze bg-ent-pale' : 'border-ent-line'}`} onClick={() => { void openRequest(r.id); }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{r.title}</span>
                  <span className="text-xs text-ent-muted">{REQUEST_STATUS_LABEL[r.status] ?? r.status}</span>
                </div>
                {role === 'director' && (
                  <div className="flex gap-2 mt-1" onClick={(e) => e.stopPropagation()}>
                    {r.status === 'draft' && <button type="button" disabled={busy} onClick={() => { void doSend(r.id, false); }} className="text-xs rounded border border-ent-line px-2 py-1"><Send className="h-3 w-3 inline mr-1" />Send</button>}
                    {r.status === 'sent' && <button type="button" disabled={busy} onClick={() => { void doSend(r.id, true); }} className="text-xs rounded border border-ent-line px-2 py-1">Resend</button>}
                    {['sent', 'response_received'].includes(r.status) && <button type="button" disabled={busy} onClick={() => { void doRevoke(r.id); }} className="text-xs rounded border border-ent-line px-2 py-1">Revoke access</button>}
                    {!['closed', 'cancelled', 'rejected', 'accepted'].includes(r.status) && <button type="button" disabled={busy} onClick={() => { void doCancel(r.id); }} className="text-xs rounded border border-ent-line px-2 py-1 text-ent-rust">Cancel</button>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Request detail */}
      {selectedRequest && (
        <div hidden={!showRequestList} className="rounded-xl border border-ent-line p-3 space-y-3">
          <h3 className="font-semibold text-sm">{selectedRequest.title} — request, provider replies &amp; documents</h3>
          <section aria-label="Original clinical request" className="rounded-lg border border-ent-line bg-ent-bg p-3 space-y-1">
            <h4 className="text-sm font-semibold text-ent-ink">Original request to provider</h4>
            <p className="text-xs text-ent-muted">The notification email contains a secure access link only. The clinical request itself is shown inside the verified provider portal, not copied into the email.</p>
            {selectedRequest.description?.trim()
              ? <p className="text-sm text-ent-ink whitespace-pre-wrap break-words">{selectedRequest.description}</p>
              : <p className="text-xs text-ent-muted">No message or description was entered in this request.</p>}
            {Array.isArray(selectedRequest.requestedItems) && selectedRequest.requestedItems.length > 0 && (
              <div className="text-sm text-ent-ink">
                <strong>Requested items</strong>
                <ul className="list-disc pl-5">
                  {selectedRequest.requestedItems.map((item, index) => (
                    <li key={index}>{typeof item === 'string' ? item : 'Requested clinical item'}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section aria-label="Provider responses" className="rounded-lg border border-ent-line bg-ent-bg p-3 space-y-2">
            <h4 className="text-sm font-semibold text-ent-ink">Provider responses</h4>
            <p className="text-xs text-ent-muted">Messages submitted through Haneen's verified provider link appear here. Direct replies to the notification email are not imported.</p>
            {requestDetailError ? (
              <p role="alert" className="text-sm text-ent-rust">Could not load all request details: {requestDetailError}</p>
            ) : visibleProviderResponses.length === 0 ? (
              <p className="text-sm text-ent-muted">No written provider response is recorded for this request.</p>
            ) : (
              <ul className="space-y-2">
                {visibleProviderResponses.map((reply) => (
                  <li key={reply.id} className="rounded-lg border border-ent-line bg-white p-3 space-y-1">
                    <p className="text-xs text-ent-muted">{reply.senderLabel || 'Verified external provider'} · {new Date(reply.createdAt).toLocaleString()}</p>
                    <p className="text-sm text-ent-ink whitespace-pre-wrap break-words">{reply.responseText}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="space-y-2">
            {requestDocs.length === 0 ? <p className="text-sm text-ent-muted">No documents are attached to this request.</p> : requestDocs.map(({ direction, document: doc }) => (
              <div key={doc.id} className="flex items-center justify-between gap-2 border border-ent-line rounded-lg p-2">
                <div className="text-sm">
                  <div>{doc.originalFilename} <span className="text-ent-muted text-xs">({direction === 'shared_with_recipient' ? 'shared with provider' :
                    direction === 'uploaded_by_care_team' ? 'uploaded internally — not shared externally' : 'received from provider'})</span></div>
                  <div className="text-xs text-ent-muted">{doc.reviewStatus.replace(/_/g, ' ')} · {DOCUMENT_CATEGORIES.find((c) => c.value === doc.category)?.label ?? doc.category}</div>
                </div>
                <div className="flex gap-1 items-center">
                  <button type="button" onClick={() => { void doDownload(doc); }} className="text-xs rounded border border-ent-line px-2 py-1"><Download className="h-3 w-3 inline mr-1" />Download</button>
                  {role === 'director' && direction === 'uploaded_by_care_team' &&
                    ['accepted','clinical_approved'].includes(doc.reviewStatus) &&
                    doc.classification === 'general_care_coordination' && (
                      <button type="button" disabled={busy} onClick={() => { void doShare(doc); }}
                        className="text-xs rounded border border-ent-green px-2 py-1 font-semibold">
                        Share securely with provider
                      </button>
                    )}
                  {role === 'director' && doc.reviewStatus === 'received_unreviewed' && (
                    <>
                      <button type="button" disabled={busy} onClick={() => { void doAdministrativeReview(doc.id, 'accepted'); }} className="text-xs rounded border border-ent-green px-2 py-1 text-ent-green">Accept</button>
                      <button type="button" disabled={busy} onClick={() => { void doAdministrativeReview(doc.id, 'revision_required'); }} className="text-xs rounded border border-ent-amber px-2 py-1">Needs revision</button>
                      <button type="button" disabled={busy} onClick={() => { void doAdministrativeReview(doc.id, 'forwarded_for_clinical_review'); }} className="text-xs rounded border border-ent-line px-2 py-1">Forward for clinical review</button>
                    </>
                  )}
                  {role === 'director' && doc.uploaderExternalLabel &&
                    ['accepted','clinical_approved'].includes(doc.reviewStatus) &&
                    doc.classification === 'general_care_coordination' && (
                      <button type="button" disabled={busy} onClick={() => { void doPublishToPatient(doc); }}
                        className="text-xs rounded border border-ent-line px-2 py-1">
                        Share with patient
                      </button>
                    )}
                  {role === 'clinical' && doc.reviewStatus === 'forwarded_for_clinical_review' && (
                    <button type="button" disabled={busy} onClick={() => { void doClinicalApprove(doc.id); }} className="text-xs rounded border border-ent-green px-2 py-1 text-ent-green"><ShieldCheck className="h-3 w-3 inline mr-1" />Clinically approve</button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {(role === 'director' || role === 'caregiver' || role === 'clinical') && (
            <div className="space-y-1">
              <input type="text" placeholder="Document review notes only — not included in the provider email" value={reviewNotes} onChange={(e) => setReviewNotes(e.target.value)} className="block w-full rounded-lg border border-ent-line p-2 text-sm" />
            </div>
          )}

          <div className={role === 'director' ? 'flex flex-wrap items-end gap-2' : 'flex items-end gap-2'}>
            <select className="rounded-lg border border-ent-line p-2 text-sm" value={uploadCategory} onChange={(e) => setUploadCategory(e.target.value)}>
              {DOCUMENT_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <select className="rounded-lg border border-ent-line p-2 text-sm" value={uploadClassification} onChange={(e) => setUploadClassification(e.target.value)}>
              {DOCUMENT_CLASSIFICATIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <input ref={uploadInputRef} type="file" aria-label="Choose internal clinical document" onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)} className="text-sm" />
            <button type="button" disabled={busy || !uploadFile} onClick={() => { void doUpload(); }} className="rounded-lg bg-ent-bronze px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"><Upload className="h-3 w-3 inline mr-1" />Upload</button>
          </div>

          <p className="text-xs text-ent-muted">Choose File only selects a local file. Click Upload to store and attach it; internal uploads are not shared with the provider automatically.</p>
          <section aria-label="Clinical activity summary" className="rounded-lg border border-ent-line bg-ent-bg p-3 space-y-2">
            <h4 className="text-sm font-semibold text-ent-ink">Activity summary</h4>
            {activitySummary.length === 0 ? (
              <p className="text-xs text-ent-muted">No delivery, response, or document activity yet.</p>
            ) : (
              <ul className="space-y-1.5 text-xs text-ent-ink">
                {activitySummary.map((item) => (
                  <li key={item.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <span>{item.label}</span>
                    <time className="text-ent-muted" dateTime={item.occurredAt}>
                      {new Date(item.occurredAt).toLocaleString()}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* Coordination Plans (Feature 5 -- Advanced Multi-Provider Coordination) */}
      <div hidden={role === 'director' && workspaceTab !== 'plans'} id="hcn-clinical-plans" className="rounded-xl border border-ent-line p-3 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-sm flex items-center gap-1"><Users className="h-4 w-4" /> Coordination Plans</h3>
          {role === 'director' && (
            <button type="button" className="rounded-lg border border-ent-line px-3 py-1 text-xs font-semibold" onClick={() => setShowNewPlan((v) => !v)}>New plan</button>
          )}
        </div>
        {role === 'director' && <p className="text-xs text-ent-muted">Use a plan when a patient requires ongoing coordination, assigned responsibilities or follow-up among multiple care professionals.</p>}
        <select className="rounded-lg border border-ent-line p-2 text-sm" value={planPatientId} onChange={(e) => { setPlanPatientId(e.target.value); setSelectedPlanId(null); }}>
          <option value="">Select patient…</option>
          {patients.map((pt) => <option key={pt.id} value={pt.id}>{pt.name}</option>)}
        </select>

        {showNewPlan && role === 'director' && (
          <div className="rounded-lg bg-ent-pale p-3 space-y-2">
            <input className="block w-full rounded-lg border border-ent-line p-2 text-sm" placeholder="Plan title (e.g. Post-Surgery Recovery Coordination)"
              value={planForm.title} onChange={(e) => setPlanForm((f) => ({ ...f, title: e.target.value }))} />
            <textarea className="block w-full rounded-lg border border-ent-line p-2 text-sm" rows={2} placeholder="Description (optional)"
              value={planForm.description} onChange={(e) => setPlanForm((f) => ({ ...f, description: e.target.value }))} />
            <button type="button" disabled={busy} onClick={() => { void submitNewPlan(); }} className="rounded-lg bg-ent-bronze px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">Create plan</button>
          </div>
        )}

        {plans.length === 0 ? <p className="text-sm text-ent-muted">No coordination plans for this patient yet.</p> : (
          <ul className="space-y-2">
            {plans.map((p) => (
              <li key={p.id} className={`rounded-xl border p-2 cursor-pointer ${selectedPlanId === p.id ? 'border-ent-bronze bg-ent-pale' : 'border-ent-line'}`} onClick={() => { void openPlan(p.id); }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{p.title}</span>
                  <span className="text-xs text-ent-muted">{p.status}</span>
                </div>
              </li>
            ))}
          </ul>
        )}

        {selectedPlan && (
          <div className="rounded-xl border border-ent-line p-3 space-y-3">
            <h4 className="text-sm font-semibold">{selectedPlan.title} — care team & timeline</h4>

            <div>
              <h5 className="text-xs font-semibold text-ent-muted mb-1">Named participants</h5>
              <ul className="text-sm space-y-0.5">
                {planParticipants.map((pp) => (
                  <li key={pp.id}>{pp.roleLabel} <span className="text-ent-muted text-xs">({pp.participantType === 'external_provider' ? 'external provider' : 'internal'})</span></li>
                ))}
                {planParticipants.length === 0 && <li className="text-ent-muted">No participants named yet.</li>}
              </ul>
            </div>

            {role === 'director' && selectedPlan.status === 'active' && (
              <div className="rounded-lg bg-ent-pale p-2 space-y-2">
                <div className="flex gap-2">
                  <select aria-label="Care-team staff member" className="flex-1 rounded-lg border border-ent-line p-2 text-xs"
                    value={newParticipantUserId} onChange={(e) => setNewParticipantUserId(e.target.value)}>
                    <option value="">Select assigned staff…</option>
                    {eligiblePlanStaff.filter((person) => !planParticipants.some((pp) => pp.participantUserId === person.userId))
                      .map((person) => (
                        <option key={person.userId} value={person.userId}>
                          {person.displayName} ({person.orgRole.replace(/_/g, ' ')})
                        </option>
                      ))}
                  </select>
                  <input className="flex-1 rounded-lg border border-ent-line p-2 text-xs" placeholder="Role on this plan (e.g. Mobility Rehabilitation)"
                    value={newParticipantRole} onChange={(e) => setNewParticipantRole(e.target.value)} />
                  <button type="button" disabled={busy} onClick={() => { void doAddParticipant('internal_user'); }} className="rounded-lg border border-ent-line px-3 py-1 text-xs font-semibold whitespace-nowrap">Add staff</button>
                </div>
                <div className="flex gap-2">
                  <select className="flex-1 rounded-lg border border-ent-line p-2 text-xs" value={newExternalProviderId} onChange={(e) => setNewExternalProviderId(e.target.value)}>
                    <option value="">Select external provider…</option>
                    {providers.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
                  </select>
                  <button type="button" disabled={busy} onClick={() => { void doAddParticipant('external_provider'); }} className="rounded-lg border border-ent-line px-3 py-1 text-xs font-semibold whitespace-nowrap">Add provider</button>
                </div>
              </div>
            )}

            <CoordinationTasksPanel planId={selectedPlan.id} patientId={selectedPlan.patientId}
              userId={userId} role={role} active={selectedPlan.status === 'active'}
              planParticipants={planParticipants} onMutation={role === 'director' ? refresh : undefined} />

            <div>
              <h5 className="text-xs font-semibold text-ent-muted mb-1">Shared timeline</h5>
              <ul className="text-sm space-y-1 max-h-48 overflow-y-auto">
                {planUpdates.map((u) => (
                  <li key={u.id} className="border-b border-ent-line/40 pb-1"><span className="text-xs text-ent-muted">{new Date(u.createdAt).toLocaleString()}</span> — {u.updateText}</li>
                ))}
                {planUpdates.length === 0 && <li className="text-ent-muted">No updates posted yet.</li>}
              </ul>
            </div>

            {selectedPlan.status === 'active' && (
              <div className="flex gap-2">
                <input className="flex-1 rounded-lg border border-ent-line p-2 text-sm" placeholder="Post an update to the shared timeline…"
                  value={planUpdateText} onChange={(e) => setPlanUpdateText(e.target.value)} />
                <button type="button" disabled={busy || !planUpdateText.trim()} onClick={() => { void doPostPlanUpdate(); }} className="rounded-lg bg-ent-bronze px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Post</button>
              </div>
            )}
            {role === 'director' && selectedPlan.status === 'active' && (
              <button type="button" disabled={busy} onClick={() => { void doClosePlan(); }} className="text-xs rounded border border-ent-line px-2 py-1">Close plan</button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
