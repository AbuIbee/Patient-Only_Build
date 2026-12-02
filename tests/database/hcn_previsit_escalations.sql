BEGIN;
CREATE TEMP TABLE hcn_ops_results(test text,passed boolean);
DO $test$
DECLARE
  v_director uuid:=gen_random_uuid();
  v_carer uuid:=gen_random_uuid();
  v_clinician uuid:=gen_random_uuid();
  v_stranger uuid:=gen_random_uuid();
  v_patient uuid:=gen_random_uuid();
  v_org uuid:=gen_random_uuid();
  v_visit uuid:=gen_random_uuid();
  v_second uuid;
  v_case uuid;
  v_deny boolean;
  v_attestation text := 'I reviewed the available records and understand that this acknowledgment does not authorize clinical decisions.';
  v_sections text[] := ARRAY['patient_updates','care_plan','medications','healthcare_contacts','handoffs'];
BEGIN
  INSERT INTO auth.users(id,email,raw_user_meta_data)
  VALUES (v_director,'hcn-director-'||v_director||'@example.invalid','{}'),
    (v_carer,'hcn-carer-'||v_carer||'@example.invalid','{}'),
    (v_clinician,'hcn-clinician-'||v_clinician||'@example.invalid','{}'),
    (v_stranger,'hcn-stranger-'||v_stranger||'@example.invalid','{}'),
    (v_patient,'hcn-patient-'||v_patient||'@example.invalid','{}');
  INSERT INTO public.organizations(id,name,package_type,created_by,owner_user_id)
  VALUES(v_org,'HCN Fictional Operations Tests','integrated_care',v_director,v_director);
  INSERT INTO public.organization_licenses(organization_id,status,license_number)
  VALUES(v_org,'active','HCN-OPS-FICTIONAL-ONLY');
  INSERT INTO public.organization_memberships(organization_id,user_id,org_role,status)
  VALUES(v_org,v_director,'director','active'),
    (v_org,v_carer,'caregiver','active'),
    (v_org,v_clinician,'medical_professional','active');
  INSERT INTO public.patients(id,first_name,last_name)
  VALUES(v_patient,'Fictional','CareRecipient');
  INSERT INTO public.covered_patient_memberships(organization_id,patient_id,status)
  VALUES(v_org,v_patient,'active');
  INSERT INTO public.staff_patient_assignments(organization_id,patient_id,user_id,org_role,is_active)
  VALUES(v_org,v_patient,v_carer,'caregiver',true),
    (v_org,v_patient,v_clinician,'medical_professional',true);
  INSERT INTO public.caregiver_visits(id,organization_id,patient_id,caregiver_id,scheduled_start,scheduled_end,status)
  VALUES(v_visit,v_org,v_patient,v_carer,now()+interval '5 minutes',now()+interval '65 minutes','scheduled');

  PERFORM set_config('request.jwt.claim.sub',v_stranger::text,true);
  v_deny:=false;
  BEGIN
    PERFORM public.hcn_acknowledge_previsit(v_visit,v_sections,v_attestation);
  EXCEPTION WHEN insufficient_privilege THEN v_deny:=true; END;
  INSERT INTO hcn_ops_results VALUES('unassigned user cannot acknowledge visit',v_deny);

  PERFORM set_config('request.jwt.claim.sub',v_carer::text,true);
  v_deny:=false;
  BEGIN
    PERFORM public.hcn_acknowledge_checkin_review(
      v_visit,v_sections,ARRAY[]::uuid[],v_attestation,repeat('0',32));
  EXCEPTION WHEN invalid_parameter_value OR insufficient_privilege THEN v_deny:=true; END;
  INSERT INTO hcn_ops_results VALUES('cannot acknowledge before check-in but may check in first',
    v_deny AND (public.start_caregiver_visit(v_visit)).status='in_progress');
  -- Single-transaction SQL fixture: normalize only the fictional check-in
  -- instant to transaction time so receipt timestamps/capturedAt and the
  -- checkout trigger's real safety freshness comparison can be exercised.
  -- Real PostgREST check-in/ack runs in separate transactions and is covered
  -- by the authenticated integration and Playwright suites.
  UPDATE public.caregiver_visits SET actual_start=now() WHERE id=v_visit;
  v_deny:=false;
  BEGIN
    PERFORM public.hcn_acknowledge_checkin_review(
      v_visit,ARRAY['patient_updates'],ARRAY[]::uuid[],v_attestation,
      public.hcn_get_checkin_review(v_visit)->>'reviewToken');
  EXCEPTION WHEN invalid_parameter_value THEN v_deny:=true; END;
  INSERT INTO hcn_ops_results VALUES('incomplete five-section review rejected',v_deny);
  INSERT INTO hcn_ops_results VALUES('complete post-checkin review saved',
    public.hcn_acknowledge_checkin_review(
      v_visit,v_sections,ARRAY[]::uuid[],v_attestation,
      public.hcn_get_checkin_review(v_visit)->>'reviewToken') IS NOT NULL);
  INSERT INTO hcn_ops_results VALUES('review receipt current',
    public.hcn_is_previsit_current(v_visit));

  INSERT INTO public.shift_handoffs(organization_id,patient_id,author_id,summary)
  VALUES(v_org,v_patient,v_carer,'Fictional follow-up handoff just posted');
  INSERT INTO hcn_ops_results VALUES('new handoff invalidates previous acknowledgment',
    NOT public.hcn_is_previsit_current(v_visit));
  PERFORM public.hcn_acknowledge_checkin_review(
    v_visit,v_sections,ARRAY[]::uuid[],v_attestation,
    public.hcn_get_checkin_review(v_visit)->>'reviewToken');
  INSERT INTO hcn_ops_results VALUES('reacknowledge after handoff',
    public.hcn_is_previsit_current(v_visit));

  -- Existing active visit and existing review must become inaccessible
  -- immediately when the caregiver assignment is revoked.
  UPDATE public.staff_patient_assignments SET is_active=false
    WHERE organization_id=v_org AND patient_id=v_patient AND user_id=v_carer;
  INSERT INTO hcn_ops_results VALUES('revocation invalidates existing receipt',
    NOT public.hcn_is_previsit_current(v_visit));
  v_deny:=false;
  BEGIN PERFORM public.hcn_get_checkin_review(v_visit);
  EXCEPTION WHEN insufficient_privilege THEN v_deny:=true; END;
  INSERT INTO hcn_ops_results VALUES('revoked caregiver cannot read checked-in patient review',v_deny);

  UPDATE public.staff_patient_assignments SET is_active=true
    WHERE organization_id=v_org AND patient_id=v_patient AND user_id=v_carer;
  -- This fixture executes inside ONE PostgreSQL transaction. The real
  -- checkout RPC validates actual_end <= now(), while check-in uses
  -- clock_timestamp(); those cannot both fit inside the same transaction.
  -- Set only this fictional visit's terminal state directly as test setup.
  -- The production BEFORE UPDATE checkout safety-review trigger still fires.
  UPDATE public.caregiver_visits SET status='completed',
    actual_end=pg_catalog.clock_timestamp(),
    visit_notes='Fictional visit completed with current post-checkin review'
  WHERE id=v_visit;

  INSERT INTO public.caregiver_visits(
    organization_id,patient_id,caregiver_id,scheduled_start,scheduled_end,status)
  VALUES(v_org,v_patient,v_carer,now()+interval '31 minutes',
    now()+interval '91 minutes','scheduled') RETURNING id INTO v_second;
  v_deny:=false;
  BEGIN PERFORM public.start_caregiver_visit(v_second);
  EXCEPTION WHEN invalid_parameter_value THEN v_deny:=true; END;
  INSERT INTO hcn_ops_results VALUES('visit cannot start 31 minutes before schedule',
    v_deny AND EXISTS(SELECT 1 FROM public.caregiver_visits
      WHERE id=v_second AND status='scheduled' AND actual_start IS NULL));

  UPDATE public.caregiver_visits SET scheduled_start=now()+interval '30 minutes' WHERE id=v_second;
  INSERT INTO hcn_ops_results VALUES('visit can start exactly 30 minutes before schedule without premature review',
    (public.start_caregiver_visit(v_second)).status='in_progress');

  v_case:=public.hcn_submit_care_escalation(
    v_org,v_patient,'Fictional patient reports new dizziness and declined meal.', 'priority');
  INSERT INTO hcn_ops_results VALUES('caregiver escalation queued',
    (SELECT status FROM public.hcn_care_escalations WHERE id=v_case)='director_pending');
  INSERT INTO hcn_ops_results VALUES('Director notified about new escalation',EXISTS(
    SELECT 1 FROM public.enterprise_notifications WHERE recipient_user_id=v_director
      AND related_entity_id=v_case
      AND notification_type='hcn_care_escalation_director_attention'));
  INSERT INTO hcn_ops_results VALUES('unrelated user never notified about case',NOT EXISTS(
    SELECT 1 FROM public.enterprise_notifications WHERE recipient_user_id=v_stranger
      AND related_entity_id=v_case));

  PERFORM set_config('request.jwt.claim.sub',v_stranger::text,true);
  v_deny:=false;
  BEGIN PERFORM public.hcn_director_triage_escalation(
    v_case,'request_clinical_review','Fictional director followup required');
  EXCEPTION WHEN insufficient_privilege THEN v_deny:=true; END;
  INSERT INTO hcn_ops_results VALUES('outsider cannot triage',v_deny);

  PERFORM set_config('request.jwt.claim.sub',v_carer::text,true);
  v_deny:=false;
  BEGIN PERFORM public.hcn_clinician_review_escalation(
    v_case,'Fictional clinician reviewed patient observation');
  EXCEPTION WHEN invalid_parameter_value THEN v_deny:=true; END;
  INSERT INTO hcn_ops_results VALUES('clinical response cannot precede Director triage',v_deny);

  PERFORM set_config('request.jwt.claim.sub',v_director::text,true);
  INSERT INTO hcn_ops_results VALUES('Director requests clinical review',
    public.hcn_director_triage_escalation(
      v_case,'request_clinical_review','Fictional clinical review requested'));
  INSERT INTO hcn_ops_results VALUES('assigned clinician notified of review request',EXISTS(
    SELECT 1 FROM public.enterprise_notifications WHERE recipient_user_id=v_clinician
      AND related_entity_id=v_case
      AND notification_type='hcn_care_escalation_clinical_review'));

  PERFORM set_config('request.jwt.claim.sub',v_carer::text,true);
  v_deny:=false;
  BEGIN PERFORM public.hcn_clinician_review_escalation(
    v_case,'Fictional caregiver trying to make medical review');
  EXCEPTION WHEN insufficient_privilege THEN v_deny:=true; END;
  INSERT INTO hcn_ops_results VALUES('caregiver cannot masquerade as clinician',v_deny);

  PERFORM set_config('request.jwt.claim.sub',v_clinician::text,true);
  INSERT INTO hcn_ops_results VALUES('assigned clinician records review',
    public.hcn_clinician_review_escalation(v_case,'Fictional clinician contacted and assessed information'));
  INSERT INTO hcn_ops_results VALUES('Director notified after clinical review',EXISTS(
    SELECT 1 FROM public.enterprise_notifications WHERE recipient_user_id=v_director
      AND related_entity_id=v_case
      AND notification_type='hcn_care_escalation_director_close'));

  PERFORM set_config('request.jwt.claim.sub',v_director::text,true);
  INSERT INTO hcn_ops_results VALUES('Director closes after clinician review',
    public.hcn_director_close_escalation(v_case,'Fictional clinical followup completed and documented'));
  INSERT INTO hcn_ops_results VALUES('final escalation status resolved',
    (SELECT status FROM public.hcn_care_escalations WHERE id=v_case)='resolved');
END;
$test$;
SELECT test,passed FROM hcn_ops_results ORDER BY test;
ROLLBACK;
