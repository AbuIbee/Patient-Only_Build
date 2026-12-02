import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ANON, SERVICE, rpc, sql } from './_runtime';

it('keeps metered enrollment uncapped and serializes a negotiated cap without cross-tenant adoption', async () => {
  const [owner, otherOwner, director, caregiver, uncapped, capped] =
    Array.from({ length: 6 }, () => randomUUID());
  const patients = Array.from({ length: 19 }, () => randomUUID());
  const identities = [owner, otherOwner, director, caregiver, ...patients];
  sql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES ${identities.map(id => `('${id}', '${id}@example.invalid', '{"role":"patient"}')`).join(',')};
    INSERT INTO organizations (id, name, package_type, created_by, owner_user_id)
    VALUES ('${uncapped}', 'Synthetic census', 'integrated_care', '${owner}', '${owner}'),
           ('${capped}', 'Synthetic negotiated', 'integrated_care', '${otherOwner}', '${otherOwner}');
    INSERT INTO organization_memberships (organization_id, user_id, org_role, status)
    VALUES ('${uncapped}', '${director}', 'director', 'active'),
           ('${uncapped}', '${caregiver}', 'caregiver', 'active');
    INSERT INTO organization_licenses
      (organization_id, status, license_number, license_tier_code, covered_patient_capacity)
    VALUES ('${uncapped}', 'active', 'TEST-${uncapped}', 'complete', NULL),
           ('${capped}', 'active', 'TEST-${capped}', NULL, 2);
  `);
  const args = (org: string, actor: string, patient: string) => ({
    p_org_id: org,
    p_actor_id: actor,
    p_patient_id: patient,
    p_first_name: 'Synthetic',
    p_last_name: 'Enrollment',
  });
  const enroll = (org: string, actor: string, patient: string) =>
    rpc('hcn_director_enroll_patient', args(org, actor, patient), SERVICE);
  const preflight = (org: string) =>
    rpc('hcn_director_patient_capacity_preflight', { p_org_id: org }, SERVICE);

  expect(await preflight(uncapped)).toEqual([200, 'available']);
  const [guestStatus] = await rpc('hcn_director_enroll_patient', args(uncapped, director, patients[0]), ANON);
  expect(guestStatus).toBeGreaterThanOrEqual(400);
  for (const actor of [otherOwner, caregiver]) {
    const [status, body] = await enroll(uncapped, actor, patients[0]);
    expect(status).toBeGreaterThanOrEqual(400);
    expect(body).toMatchObject({ message: expect.stringMatching(/only this organization/i) });
  }
  for (const patient of patients.slice(0, 16)) {
    expect(await enroll(uncapped, director, patient)).toEqual([200, patient]);
  }
  expect(await enroll(uncapped, director, patients[0])).toEqual([200, patients[0]]);
  expect(sql(`SELECT count(*) FROM covered_patient_memberships
    WHERE organization_id='${uncapped}' AND status='active'`)).toBe('16');

  const [duplicateStatus, duplicateBody] = await enroll(capped, otherOwner, patients[0]);
  expect(duplicateStatus).toBeGreaterThanOrEqual(400);
  expect(duplicateBody).toMatchObject({ message: expect.stringMatching(/already registered/i) });
  expect(await enroll(capped, otherOwner, patients[16])).toEqual([200, patients[16]]);
  const race = await Promise.all(patients.slice(17).map(id => enroll(capped, otherOwner, id)));
  expect(race.filter(([status]) => status === 200)).toHaveLength(1);
  expect(race.find(([status]) => status !== 200)?.[1]).toMatchObject({
    message: expect.stringMatching(/patient capacity unavailable/i),
  });
  expect(await preflight(capped)).toEqual([200, 'full']);
  expect(sql(`SELECT count(*) FROM covered_patient_memberships
    WHERE organization_id='${capped}' AND status='active'`)).toBe('2');

  sql(`UPDATE organization_licenses SET covered_patient_capacity=NULL WHERE organization_id='${capped}'`);
  expect(await preflight(capped)).toEqual([200, 'unconfigured']);
  sql(`UPDATE organization_licenses SET covered_patient_capacity=2 WHERE organization_id='${uncapped}'`);
  expect(await preflight(uncapped)).toEqual([200, 'full']);
  expect(await enroll(uncapped, director, patients[0])).toEqual([200, patients[0]]);
  expect(await preflight(randomUUID())).toEqual([200, 'inactive']);

  sql(`UPDATE organization_licenses SET status='expired' WHERE organization_id='${uncapped}'`);
  expect(await preflight(uncapped)).toEqual([200, 'inactive']);
  const [expiredStatus, expiredBody] = await enroll(uncapped, director, patients[0]);
  expect(expiredStatus).toBeGreaterThanOrEqual(400);
  expect(expiredBody).toMatchObject({ message: expect.stringMatching(/active numbered/i) });
});
