-- Prevent "acknowledged unseen update" TOCTOU:
-- the caregiver must attest to the *exact* server-calculated patient
-- snapshot rendered after check-in, not a newly updated snapshot.
-- A change during review invalidates the attestation; refresh required.

CREATE FUNCTION public.hcn_checkin_review_token(p_visit_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  v public.caregiver_visits;
  v_payload jsonb;
  v_extra jsonb;
BEGIN
  -- The underlying snapshot function checks auth.uid(), active licensed
  -- caregiver assignment, organization and checked-in visit ownership.
  v_payload := public.hcn_get_checkin_review_v1(p_visit_id);
  SELECT * INTO v FROM public.caregiver_visits WHERE id=p_visit_id;
  IF v.id IS NULL OR v.caregiver_id IS DISTINCT FROM auth.uid()
    OR v.status<>'in_progress'
    OR NOT hcn_private.current_staff_patient_v1(
      v.organization_id,v.patient_id,'caregiver'
    ) THEN
    RAISE EXCEPTION 'Current licensed checked-in caregiver authorization required'
      USING ERRCODE='42501';
  END IF;
  -- Include all authorization-relevant record versions, even if notes are
  -- paged on screen and inactive medications are hidden from its list.
  SELECT jsonb_build_object(
    'noteMax',(
      SELECT max(n.updated_at) FROM public.patient_notes n
      WHERE n.patient_id=v.patient_id AND n.note_type NOT IN
        ('therapist_session','clinical_observation','care_partner_personal')
    ),
    'medicationMax',(
      SELECT max(m.updated_at) FROM public.medications m WHERE m.patient_id=v.patient_id
    ),
    'contactMax',(
      SELECT max(p.updated_at) FROM public.patient_care_providers p WHERE p.patient_id=v.patient_id
    ),
    'informationMax',(
      SELECT max(i.updated_at) FROM public.hcn_patient_information i
      WHERE i.patient_id=v.patient_id AND i.organization_id=v.organization_id
    ),
    'handoffMax',(
      SELECT max(h.created_at) FROM public.shift_handoffs h
      WHERE h.organization_id=v.organization_id AND h.patient_id=v.patient_id
    ),
    'safety',public.hcn_checkin_safety_version(v.patient_id)
  ) INTO v_extra;
  RETURN md5((v_payload - 'current')::text || '|' || v_extra::text);
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_checkin_review_token(uuid)
FROM PUBLIC,anon,authenticated;

-- Expose the token only inside the authenticated, authorized review JSON.
CREATE OR REPLACE FUNCTION public.hcn_get_checkin_review(p_visit_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT jsonb_set(
    jsonb_set(public.hcn_get_checkin_review_v1(p_visit_id),
      '{current}',to_jsonb(
        public.hcn_is_previsit_current(p_visit_id)
        AND public.hcn_is_checkin_safety_current(p_visit_id)
      )
    ),
    '{reviewToken}',to_jsonb(public.hcn_checkin_review_token(p_visit_id))
  );
$fn$;
REVOKE ALL ON FUNCTION public.hcn_get_checkin_review(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_get_checkin_review(uuid) TO authenticated;

-- Retire old four-argument RPC. Keep private to the wrapper so direct
-- clients cannot opt out of the version comparison.
ALTER FUNCTION public.hcn_acknowledge_checkin_review(uuid,text[],uuid[],text)
  RENAME TO hcn_acknowledge_checkin_review_v1;
REVOKE ALL ON FUNCTION public.hcn_acknowledge_checkin_review_v1(uuid,text[],uuid[],text)
FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.hcn_acknowledge_checkin_review(
  p_visit_id uuid,p_sections text[],p_handoff_ids uuid[],
  p_attestation text,p_review_token text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  v_expected text;
BEGIN
  IF p_review_token IS NULL OR p_review_token !~ '^[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'A current post-check-in review version is required'
      USING ERRCODE='22023';
  END IF;
  -- The token helper checks active licensed caregiver assignment and
  -- visit ownership. It also includes every pending handoff and safety
  -- record revision visible to this caregiver.
  v_expected := public.hcn_checkin_review_token(p_visit_id);
  IF v_expected IS DISTINCT FROM p_review_token THEN
    RAISE EXCEPTION 'Patient instructions changed while you were reviewing. Refresh and acknowledge the latest updates.'
      USING ERRCODE='22023';
  END IF;
  RETURN public.hcn_acknowledge_checkin_review_v1(
    p_visit_id,p_sections,p_handoff_ids,p_attestation
  );
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_acknowledge_checkin_review(uuid,text[],uuid[],text,text)
FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_acknowledge_checkin_review(uuid,text[],uuid[],text,text)
TO authenticated;
