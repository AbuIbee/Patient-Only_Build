-- Caregiver task evidence and emergency/authorized checkout exception audit.
-- Ordinary checkout requires current post-check-in review AND required task receipts.
-- Emergency exception is provisional, audited, requires Director aftercare review.

CREATE TABLE public.hcn_visit_required_tasks(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL REFERENCES public.caregiver_visits(id),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  task_id uuid NOT NULL REFERENCES public.tasks(id),
  required boolean NOT NULL DEFAULT true,
  assigned_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(visit_id,task_id)
);
CREATE INDEX hcn_visit_tasks_idx ON public.hcn_visit_required_tasks(visit_id);
CREATE TABLE public.hcn_visit_task_receipts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_task_id uuid NOT NULL REFERENCES public.hcn_visit_required_tasks(id),
  caregiver_id uuid NOT NULL,
  status text NOT NULL CHECK(status IN ('completed','unable','not_applicable')),
  note text,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(visit_task_id,caregiver_id),
  CHECK(status='completed' OR char_length(btrim(coalesce(note,'')))>=10)
);
CREATE TABLE public.hcn_visit_task_receipt_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_task_id uuid NOT NULL REFERENCES public.hcn_visit_required_tasks(id),
  caregiver_id uuid NOT NULL,
  event_status text NOT NULL,
  event_note text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.hcn_visit_required_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hcn_visit_task_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hcn_visit_task_receipt_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hcn_visit_required_tasks FROM PUBLIC,anon,authenticated;
REVOKE ALL ON public.hcn_visit_task_receipts FROM PUBLIC,anon,authenticated;
REVOKE ALL ON public.hcn_visit_task_receipt_events FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.hcn_director_get_patient_tasks(p_org uuid,p_patient uuid)
RETURNS TABLE(task_id uuid,title text,description text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT t.id,t.title,t.description
  FROM public.tasks t
  WHERE t.patient_id=p_patient AND t.is_active
    AND (t.organization_id=p_org OR t.organization_id IS NULL)
    AND hcn_private.current_director_patient_v1(p_org,p_patient)
  ORDER BY t.title,t.id;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_director_get_patient_tasks(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_director_get_patient_tasks(uuid,uuid) TO authenticated;

CREATE FUNCTION public.hcn_director_assign_visit_task(p_visit uuid,p_task uuid,p_required boolean DEFAULT true)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.caregiver_visits;v_id uuid;
BEGIN
  SELECT * INTO v FROM public.caregiver_visits WHERE id=p_visit;
  IF v.id IS NULL OR NOT hcn_private.current_director_patient_v1(v.organization_id,v.patient_id)
    OR v.status NOT IN ('scheduled','in_progress') THEN
    RAISE EXCEPTION 'Current Director permission for a scheduled patient visit required'
      USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.tasks t WHERE t.id=p_task AND t.patient_id=v.patient_id
      AND t.is_active AND (t.organization_id=v.organization_id OR t.organization_id IS NULL)) THEN
    RAISE EXCEPTION 'Task not authorized for this patient' USING ERRCODE='42501';END IF;
  INSERT INTO public.hcn_visit_required_tasks(
    visit_id,organization_id,patient_id,task_id,required,assigned_by
  ) VALUES(v.id,v.organization_id,v.patient_id,p_task,p_required,auth.uid())
  ON CONFLICT(visit_id,task_id) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.hcn_visit_required_tasks
      WHERE visit_id=v.id AND task_id=p_task;
  END IF;
  RETURN v_id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_director_assign_visit_task(uuid,uuid,boolean)
FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_director_assign_visit_task(uuid,uuid,boolean)
TO authenticated;

CREATE FUNCTION public.hcn_caregiver_get_visit_tasks(p_visit uuid)
RETURNS TABLE(id uuid,title text,description text,required boolean,
  receipt_status text,receipt_note text,receipt_recorded_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.caregiver_visits;
BEGIN
  SELECT * INTO v FROM public.caregiver_visits
    WHERE caregiver_id=auth.uid() AND public.caregiver_visits.id=p_visit;
  IF v.id IS NULL OR NOT hcn_private.current_staff_patient_v1(
    v.organization_id,v.patient_id,'caregiver'
  ) THEN RAISE EXCEPTION 'Current authorized caregiver visit required' USING ERRCODE='42501';END IF;
  RETURN QUERY SELECT a.id,t.title,t.description,a.required,r.status,r.note,r.recorded_at
  FROM public.hcn_visit_required_tasks a
  JOIN public.tasks t ON t.id=a.task_id
  LEFT JOIN public.hcn_visit_task_receipts r
    ON r.visit_task_id=a.id AND r.caregiver_id=auth.uid()
  WHERE a.visit_id=v.id AND a.organization_id=v.organization_id
    AND a.patient_id=v.patient_id
  ORDER BY a.required DESC,t.title,a.id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_caregiver_get_visit_tasks(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_caregiver_get_visit_tasks(uuid) TO authenticated;

CREATE FUNCTION public.hcn_caregiver_record_visit_task(
  p_visit_task uuid,p_status text,p_note text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.caregiver_visits;v_task public.hcn_visit_required_tasks;
BEGIN
  SELECT * INTO v_task FROM public.hcn_visit_required_tasks WHERE id=p_visit_task;
  SELECT * INTO v FROM public.caregiver_visits WHERE id=v_task.visit_id FOR UPDATE;
  IF v.id IS NULL OR v.caregiver_id<>auth.uid() OR v.status<>'in_progress'
    OR v.organization_id<>v_task.organization_id OR v.patient_id<>v_task.patient_id
    OR NOT hcn_private.current_staff_patient_v1(v.organization_id,v.patient_id,'caregiver')
  THEN RAISE EXCEPTION 'Current authorized in-progress caregiver task required'
    USING ERRCODE='42501'; END IF;
  IF p_status NOT IN ('completed','unable','not_applicable')
    OR (p_status<>'completed' AND char_length(btrim(coalesce(p_note,'')))<10) THEN
    RAISE EXCEPTION 'Valid task outcome and reason for incomplete/not-applicable tasks required'
      USING ERRCODE='22023';
  END IF;
  INSERT INTO public.hcn_visit_task_receipts(visit_task_id,caregiver_id,status,note)
  VALUES(v_task.id,auth.uid(),p_status,NULLIF(btrim(coalesce(p_note,'')),''))
  ON CONFLICT(visit_task_id,caregiver_id) DO UPDATE SET
    status=excluded.status,note=excluded.note,recorded_at=now();
  INSERT INTO public.hcn_visit_task_receipt_events(visit_task_id,caregiver_id,event_status,event_note)
  VALUES(v_task.id,auth.uid(),p_status,NULLIF(btrim(coalesce(p_note,'')),''));
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_caregiver_record_visit_task(uuid,text,text)
FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_caregiver_record_visit_task(uuid,text,text)
TO authenticated;

CREATE TABLE public.hcn_checkout_exceptions(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL REFERENCES public.caregiver_visits(id),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  caregiver_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('urgent_safety','operational')),
  reason text NOT NULL CHECK(char_length(btrim(reason)) BETWEEN 30 AND 2000),
  status text NOT NULL CHECK(status IN ('provisional','pending','approved','rejected')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid,reviewed_at timestamptz,review_note text,
  UNIQUE(visit_id,kind)
);
CREATE INDEX hcn_checkout_exceptions_org ON public.hcn_checkout_exceptions(organization_id,status,requested_at DESC);
ALTER TABLE public.hcn_checkout_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hcn_checkout_exceptions FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.hcn_checkout_exceptions TO authenticated;
CREATE POLICY hcn_checkout_exception_read ON public.hcn_checkout_exceptions FOR SELECT TO authenticated
USING (
  (caregiver_id=auth.uid() AND hcn_private.current_staff_patient_v1(
    organization_id,patient_id,'caregiver'))
  OR hcn_private.current_director_patient_v1(organization_id,patient_id)
);
CREATE TABLE public.hcn_checkout_exception_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exception_id uuid NOT NULL REFERENCES public.hcn_checkout_exceptions(id),
  actor_id uuid NOT NULL,event_type text NOT NULL,
  note text,occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.hcn_checkout_exception_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hcn_checkout_exception_events FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.hcn_checkout_exception_events TO authenticated;
CREATE POLICY hcn_checkout_events_read ON public.hcn_checkout_exception_events FOR SELECT TO authenticated
USING(EXISTS(SELECT 1 FROM public.hcn_checkout_exceptions e WHERE e.id=exception_id));

CREATE FUNCTION public.hcn_request_checkout_exception(
  p_visit uuid,p_kind text,p_reason text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.caregiver_visits;v_id uuid;
BEGIN
  SELECT * INTO v FROM public.caregiver_visits WHERE id=p_visit AND caregiver_id=auth.uid() FOR UPDATE;
  IF v.id IS NULL OR v.status<>'in_progress' OR v.actual_start IS NULL
     OR NOT hcn_private.current_staff_patient_v1(v.organization_id,v.patient_id,'caregiver')
  THEN RAISE EXCEPTION 'Current licensed in-progress caregiver visit required'
    USING ERRCODE='42501'; END IF;
  -- Only operational exceptions can be requested separately. Issuing a
  -- provisional emergency token without departing would bypass checkout guards.
  -- Urgent safety has one atomic entry point: hcn_caregiver_emergency_checkout.
  IF p_kind IS DISTINCT FROM 'operational'
    OR char_length(btrim(coalesce(p_reason,''))) NOT BETWEEN 30 AND 2000 THEN
    RAISE EXCEPTION 'Only operational exception requests are allowed here; use the audited urgent safety checkout for emergencies'
      USING ERRCODE='22023';
  END IF;
  INSERT INTO public.hcn_checkout_exceptions(
    visit_id,organization_id,patient_id,caregiver_id,kind,reason,status
  ) VALUES(v.id,v.organization_id,v.patient_id,auth.uid(),'operational',btrim(p_reason),'pending')
  ON CONFLICT(visit_id,kind) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.hcn_checkout_exceptions
      WHERE visit_id=v.id AND kind=p_kind;
  ELSE
    INSERT INTO public.hcn_checkout_exception_events(exception_id,actor_id,event_type,note)
    VALUES(v_id,auth.uid(),'requested',NULL);
  END IF;
  RETURN v_id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_request_checkout_exception(uuid,text,text)
FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_request_checkout_exception(uuid,text,text)
TO authenticated;

CREATE FUNCTION public.hcn_director_review_checkout_exception(
  p_exception uuid,p_approve boolean,p_note text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.hcn_checkout_exceptions;v_status text;
BEGIN
  SELECT * INTO v FROM public.hcn_checkout_exceptions WHERE id=p_exception FOR UPDATE;
  IF v.id IS NULL OR NOT hcn_private.current_director_patient_v1(v.organization_id,v.patient_id)
  THEN RAISE EXCEPTION 'Director patient authorization required' USING ERRCODE='42501';END IF;
  IF v.status NOT IN ('pending','provisional') OR
    char_length(btrim(coalesce(p_note,''))) NOT BETWEEN 10 AND 2000 THEN
    RAISE EXCEPTION 'Pending exception and detailed Director review note required'
      USING ERRCODE='22023';
  END IF;
  v_status:=CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
  UPDATE public.hcn_checkout_exceptions
  SET status=v_status,reviewed_by=auth.uid(),reviewed_at=now(),review_note=btrim(p_note)
  WHERE id=v.id;
  INSERT INTO public.hcn_checkout_exception_events(exception_id,actor_id,event_type,note)
  VALUES(v.id,auth.uid(),v_status,btrim(p_note));
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_director_review_checkout_exception(uuid,boolean,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_director_review_checkout_exception(uuid,boolean,text) TO authenticated;

-- Server-enforced ordinary checkout guard: task receipts and current review.
-- A Director-approved exception or provisional emergency exception is audited
-- and bypasses paperwork requirements ONLY; never authorizes clinical changes.
CREATE OR REPLACE FUNCTION public.hcn_enforce_checkin_review_before_checkout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_exception boolean;
BEGIN
  IF OLD.status='in_progress' AND NEW.status='completed'
    AND EXISTS(SELECT 1 FROM public.covered_patient_memberships c
      WHERE c.organization_id=OLD.organization_id AND c.patient_id=OLD.patient_id)
  THEN
    SELECT EXISTS(
      SELECT 1 FROM public.hcn_checkout_exceptions e WHERE e.visit_id=OLD.id
        AND e.caregiver_id=OLD.caregiver_id AND e.organization_id=OLD.organization_id
        AND e.status IN ('provisional','approved')
    ) INTO v_exception;
    IF NOT v_exception THEN
      IF NOT EXISTS(
        SELECT 1 FROM public.hcn_previsit_acknowledgments a
        WHERE a.visit_id=OLD.id AND a.caregiver_id=OLD.caregiver_id
          AND a.acknowledged_at>=OLD.actual_start
      ) OR NOT public.hcn_is_previsit_current(OLD.id) THEN
        RAISE EXCEPTION 'Review current patient changes after check-in before checkout'
          USING ERRCODE='22023';
      END IF;
      IF EXISTS(
        SELECT 1 FROM public.hcn_visit_required_tasks t
        WHERE t.visit_id=OLD.id AND t.required=true
          AND NOT EXISTS(SELECT 1 FROM public.hcn_visit_task_receipts r
            WHERE r.visit_task_id=t.id AND r.caregiver_id=OLD.caregiver_id)
      ) THEN
        RAISE EXCEPTION 'Document each required visit task before checkout'
          USING ERRCODE='22023';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;

-- Emergency checkout is never falsely recorded as completed care tasks.
-- It writes a full audit trail, flags Director review and records departure.
CREATE FUNCTION public.hcn_caregiver_emergency_checkout(
  p_visit uuid,p_reason text
) RETURNS public.caregiver_visits
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.caregiver_visits;v_exception uuid;
BEGIN
  SELECT * INTO v FROM public.caregiver_visits WHERE id=p_visit AND caregiver_id=auth.uid() FOR UPDATE;
  IF v.id IS NULL OR v.status<>'in_progress' OR v.actual_start IS NULL
    OR NOT hcn_private.current_staff_patient_v1(v.organization_id,v.patient_id,'caregiver')
  THEN RAISE EXCEPTION 'Active licensed checked-in caregiver required' USING ERRCODE='42501';END IF;
  IF char_length(btrim(coalesce(p_reason,''))) NOT BETWEEN 30 AND 2000 THEN
    RAISE EXCEPTION 'Describe urgent circumstances in at least 30 characters'
      USING ERRCODE='22023';
  END IF;
  -- Create provisional approval and complete urgent checkout in the SAME
  -- database transaction. A direct call to hcn_request_checkout_exception
  -- must never manufacture the emergency bypass.
  INSERT INTO public.hcn_checkout_exceptions(
    visit_id,organization_id,patient_id,caregiver_id,kind,reason,status
  ) VALUES(v.id,v.organization_id,v.patient_id,auth.uid(),
    'urgent_safety',btrim(p_reason),'provisional')
  ON CONFLICT(visit_id,kind) DO NOTHING RETURNING id INTO v_exception;
  IF v_exception IS NULL THEN
    RAISE EXCEPTION 'An urgent checkout exception already exists for this visit'
      USING ERRCODE='23505';
  END IF;
  INSERT INTO public.hcn_checkout_exception_events(exception_id,actor_id,event_type,note)
  VALUES(v_exception,auth.uid(),'requested',NULL);
  UPDATE public.caregiver_visits
  SET status='completed',actual_end=now(),updated_at=now(),
    visit_notes='URGENT SAFETY EXCEPTION: documentation and required task completion not verified. Director review required. Reason: '||btrim(p_reason)
  WHERE id=v.id RETURNING * INTO v;
  INSERT INTO public.hcn_checkout_exception_events(exception_id,actor_id,event_type,note)
  VALUES(v_exception,auth.uid(),'emergency_checkout',NULL);
  RETURN v;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_caregiver_emergency_checkout(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_caregiver_emergency_checkout(uuid,text) TO authenticated;


CREATE FUNCTION public.hcn_director_get_visit_task_assignments(p_visit uuid)
RETURNS TABLE(task_id uuid, required boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.caregiver_visits;
BEGIN
  SELECT * INTO v FROM public.caregiver_visits WHERE id=p_visit;
  IF v.id IS NULL OR NOT hcn_private.current_director_patient_v1(v.organization_id,v.patient_id)
  THEN RAISE EXCEPTION 'Current Director authorization required' USING ERRCODE='42501';END IF;
  RETURN QUERY SELECT t.task_id,t.required FROM public.hcn_visit_required_tasks t
    WHERE t.visit_id=v.id AND t.organization_id=v.organization_id AND t.patient_id=v.patient_id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hcn_director_get_visit_task_assignments(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hcn_director_get_visit_task_assignments(uuid) TO authenticated;
