-- The Personal Service Agents Group, hardened after its review.

-- Who last wrote an agent's instructions: 'user', or the id of the agent that
-- hired or changed it. Only the person's own words are given the last say in
-- the prompt; an agent's are a job description, read as such, so a web page
-- that steered one agent cannot hand its words the person's authority.
alter table psa_agents add column if not exists instructions_by text not null default 'user';
update psa_agents set instructions_by = created_by where created_by <> 'user' and instructions_by = 'user';

-- One chief per person, even when the first-visit form is sent twice at once.
create unique index if not exists psa_agents_one_chief on psa_agents (user_id) where parent_id is null;
