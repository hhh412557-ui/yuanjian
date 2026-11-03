ALTER TABLE access_grants ADD CONSTRAINT access_grants_plan_code_options CHECK (plan_code IN ('free','paid','internal')) NOT VALID;
