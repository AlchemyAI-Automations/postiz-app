-- An instance like the live one before this branch: one organization made in the panel, with its owner, the four
-- networks that publish today, posts in every state, media, a webhook, a tag and a group. `name` is head or base:
-- the fake networks tell the two instances apart by it.
insert into "User" (id, email, "providerName", timezone, "updatedAt") values ('user', 'owner@fake.test', 'LOCAL', 0, now());
insert into "Organization" (id, name, "apiKey", "updatedAt") values ('live', 'Live client', 'live-key', now());
insert into "UserOrganization" (id, "userId", "organizationId", role, "updatedAt") values ('member', 'user', 'live', 'SUPERADMIN', now());
insert into "Customer" (id, name, "orgId", "updatedAt") values ('group', 'North', 'live', now());
insert into "Integration" (id, "internalId", "rootInternalId", "organizationId", name, profile, "providerIdentifier", type, token, "refreshToken", "tokenExpiration", "updatedAt", "customerId") values
  ('facebook', :'name' || '-page', 'fb-login', 'live', 'Page', 'page', 'facebook', 'social', :'name' || '-fb-token', '', now() + interval '50 days', now(), 'group'),
  ('instagram', :'name' || '-ig', 'fb-login', 'live', 'Insta', 'insta', 'instagram', 'social', :'name' || '-ig-token___' || :'name' || '-ig-user', '', now() + interval '50 days', now(), null),
  ('x', :'name' || '-x', :'name' || '-x', 'live', 'X', 'xprofile', 'x', 'social', :'name' || '-x-token:secret', '', now() + interval '50 days', now(), null),
  ('linkedin', :'name' || '-li', :'name' || '-li', 'live', 'LinkedIn', 'li', 'linkedin', 'social', :'name' || '-li-token', :'name' || '-li-refresh', now() + interval '50 days', now(), null);
insert into "Media" (id, name, path, "organizationId", "updatedAt", "isReference") values
  ('media-1', 'own.png', 'https://media.fake.test/own.png', 'live', now(), true),
  ('media-2', 'other.png', 'https://media.fake.test/other.png', 'live', now(), false);
insert into "Post" (id, state, "publishDate", "organizationId", "integrationId", content, "group", settings, image, "updatedAt", "releaseId", "releaseURL", error, "intervalInDays") values
  ('scheduled', 'QUEUE', '2099-01-01', 'live', 'facebook', '<p>scheduled before the deploy</p>', 'group-1', '{"__type":"facebook","post_type":"post"}', '[]', now(), null, null, null, null),
  ('published', 'PUBLISHED', '2026-01-01', 'live', 'x', '<p>published</p>', 'group-2', '{"__type":"x"}', '[]', now(), '99', 'https://twitter.com/xprofile/status/99', null, null),
  ('failed', 'ERROR', '2026-01-02', 'live', 'linkedin', '<p>failed</p>', 'group-3', '{"__type":"linkedin"}', '[]', now(), null, null, 'Refresh channel needed', null),
  ('repeating', 'PUBLISHED', '2026-01-03', 'live', 'facebook', '<p>repeats</p>', 'group-4', '{"__type":"facebook"}', '[]', now(), '98', 'https://facebook.com/98', null, 3650),
  ('draft', 'DRAFT', '2099-01-01', 'live', 'instagram', '<p>draft</p>', 'group-5', '{"__type":"instagram","post_type":"post"}', '[{"id":"media-1","path":"https://media.fake.test/own.png"}]', now(), null, null, null, null);
insert into "Webhooks" (id, name, "organizationId", url, "updatedAt") values
  ('webhook', 'Hook', 'live', 'https://hooks.fake.test/' || :'name', now()),
  ('filtered', 'Only the page', 'live', 'https://hooks.fake.test/' || :'name' || '/page', now());
insert into "IntegrationsWebhooks" ("integrationId", "webhookId") values ('facebook', 'filtered');
insert into "Tags" (id, name, color, "orgId", "updatedAt") values ('tag', 'News', '#00f', 'live', now());
