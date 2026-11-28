-- Personal agents reach out: they send email and WhatsApp messages as the
-- person and work in the platform (api/_psaReach.js). What could do harm in
-- the wrong hands (a message to someone not on the person's trusted list,
-- deleting, anything that goes live at once, publishing, switching on, a test
-- run that reaches outside) is not done by the agent: it becomes a card in the
-- agent's thread, and runs only when the person approves it. This is the list
-- of those cards. A card not answered in a week lapses.

create table if not exists psa_approvals (
  id          text        primary key,
  user_id     text        not null references users(id) on delete cascade,
  agent_id    text        not null references psa_agents(id) on delete cascade,
  -- 'email' | 'whatsapp' | 'platform'
  kind        text        not null,
  summary     text        not null,
  -- What runs on approval: { from, to, cc, subject, body } | { from, to, text } | { tool, title, args }
  payload     jsonb       not null,
  -- 'pending' | 'running' | 'done' | 'declined' | 'failed'
  status      text        not null default 'pending',
  result      text        not null default '',
  -- The card in the agent's thread.
  message_id  bigint,
  -- Approved with "always allow": who was on it (to and cc, on that channel) is trusted from then on.
  trust       boolean     not null default false,
  created_at  timestamptz not null default now(),
  decided_at  timestamptz
);
create index if not exists psa_approvals_user_idx on psa_approvals (user_id, status);
create index if not exists psa_approvals_agent_idx on psa_approvals (agent_id, created_at desc);
