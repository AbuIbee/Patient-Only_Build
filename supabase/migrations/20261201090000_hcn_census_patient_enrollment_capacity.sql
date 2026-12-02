-- Issue #51: NULL denotes uncapped active-census capacity only on a
-- recognized tier. Negotiated invitation applications have no tier code.
-- Existing numeric limits always win, including on tier-based licenses.
CREATE FUNCTION public.hcn_patient_capacity_state(
  p_license public.organization_licenses, p_active_patients bigint
) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_license.status IS DISTINCT FROM 'active'
      OR p_license.license_number IS NULL THEN 'inactive'
    WHEN p_license.covered_patient_capacity IS NULL
      AND p_license.license_tier_code IN ('essential', 'plus', 'complete') THEN 'available'
    WHEN p_license.covered_patient_capacity IS NULL
      OR p_license.covered_patient_capacity < 1 THEN 'unconfigured'
    WHEN p_active_patients >= p_license.covered_patient_capacity THEN 'full'
    ELSE 'available'
  END;
$$;
REVOKE ALL ON FUNCTION public.hcn_patient_capacity_state(public.organization_licenses, bigint)
  FROM PUBLIC, anon, authenticated;

-- Read-only Edge preflight avoids creating and emailing identities when
-- capacity is already exhausted. The enrolled-row count is checked again
-- under the license row lock in hcn_director_enroll_patient below.
CREATE FUNCTION public.hcn_director_patient_capacity_preflight(p_org_id uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce((
    SELECT public.hcn_patient_capacity_state(l, (
      SELECT count(*) FROM public.covered_patient_memberships c
      WHERE c.organization_id = p_org_id AND c.status = 'active'
    ))
    FROM public.organization_licenses l
    JOIN public.organizations o ON o.id = l.organization_id
    WHERE o.id = p_org_id AND o.package_type = 'integrated_care'
  ), 'inactive');
$$;
REVOKE ALL ON FUNCTION public.hcn_director_patient_capacity_preflight(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hcn_patient_capacity_state(public.organization_licenses, bigint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.hcn_director_patient_capacity_preflight(uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.hcn_director_enroll_patient(
 p_org_id uuid,p_patient_id uuid,p_actor_id uuid,
 p_first_name text,p_last_name text,p_date_of_birth date DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp AS $$
DECLARE
  v_license public.organization_licenses;
  v_profile public.profiles;
  v_patient public.patients;
  v_covered public.covered_patient_memberships;
  v_count integer;
BEGIN
  IF p_actor_id IS NULL OR p_actor_id=p_patient_id THEN
    RAISE EXCEPTION 'Invalid patient enrollment actor or identity';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.organizations o
    WHERE o.id=p_org_id AND o.package_type='integrated_care'
      AND (o.owner_user_id=p_actor_id OR EXISTS (
        SELECT 1 FROM public.organization_memberships m
        WHERE m.organization_id=o.id AND m.user_id=p_actor_id
          AND m.org_role IN ('director','co_director') AND m.status='active'))
  ) THEN RAISE EXCEPTION 'Only this organization''s Owner or active Director may create enterprise patients'; END IF;
  SELECT * INTO v_license FROM public.organization_licenses
  WHERE organization_id=p_org_id FOR UPDATE;
  IF NOT FOUND OR v_license.status<>'active' OR v_license.license_number IS NULL
  THEN RAISE EXCEPTION 'Cannot enroll patients without an active numbered organization license'; END IF;

  IF length(btrim(coalesce(p_first_name,''))) NOT BETWEEN 1 AND 80
     OR length(btrim(coalesce(p_last_name,''))) NOT BETWEEN 1 AND 80
  THEN RAISE EXCEPTION 'Patient first and last names are required'; END IF;
  IF p_date_of_birth IS NOT NULL AND p_date_of_birth>current_date
  THEN RAISE EXCEPTION 'Date of birth cannot be in the future'; END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id=p_patient_id;
  IF NOT FOUND OR v_profile.role<>'patient'
     OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id=p_patient_id)
  THEN RAISE EXCEPTION 'A server-created patient Auth identity is required'; END IF;

  -- Only exact organization-local idempotent replay is allowed. Never
  -- silently adopt unrelated personal or another organization's patient.
  SELECT * INTO v_patient FROM public.patients WHERE id=p_patient_id;
  SELECT * INTO v_covered FROM public.covered_patient_memberships
  WHERE organization_id=p_org_id AND patient_id=p_patient_id;
  IF FOUND AND v_covered.status='active' AND v_patient.id=p_patient_id
  THEN RETURN p_patient_id; END IF;
  IF v_patient.id IS NOT NULL OR v_covered.id IS NOT NULL OR EXISTS(
    SELECT 1 FROM public.covered_patient_memberships WHERE patient_id=p_patient_id
  ) THEN RAISE EXCEPTION 'Patient identity already registered; review enrollment instead of creating a duplicate'; END IF;

  SELECT count(*) INTO v_count FROM public.covered_patient_memberships
  WHERE organization_id=p_org_id AND status='active';
  IF public.hcn_patient_capacity_state(v_license, v_count) <> 'available' THEN
    RAISE EXCEPTION 'Patient capacity unavailable (% / %); correct the licensed patient allocation before enrollment',
      v_count, coalesce(v_license.covered_patient_capacity, 0);
  END IF;

  INSERT INTO public.patients(id,first_name,last_name,date_of_birth)
  VALUES(p_patient_id,btrim(p_first_name),btrim(p_last_name),p_date_of_birth);
  INSERT INTO public.covered_patient_memberships
    (organization_id,patient_id,status,created_by)
  VALUES(p_org_id,p_patient_id,'active',p_actor_id);
  RETURN p_patient_id;
END; $$;
REVOKE ALL ON FUNCTION public.hcn_director_enroll_patient(uuid,uuid,uuid,text,text,date)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hcn_director_enroll_patient(uuid,uuid,uuid,text,text,date)
  TO service_role;

COMMENT ON FUNCTION public.hcn_director_enroll_patient(uuid,uuid,uuid,text,text,date) IS
'Service-role-only, authenticated-manager-verified atomic new patient + org coverage. Does not assign staff or grant staff access; assignment requires a separate active caregiver.';
