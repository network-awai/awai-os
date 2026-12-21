UPDATE first_unit_grants
SET state = 'stopped'
WHERE origin = ?1 AND device = ?2 AND installed_build = ?3 AND sha256 = ?4
  AND fingerprint = ?5 AND subject = ?6 AND generation = ?7 AND state = 'active'
RETURNING generation, state;
