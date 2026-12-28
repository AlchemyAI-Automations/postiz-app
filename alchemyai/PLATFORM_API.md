# Platform API

What Creatia uses to run Postiz without its panel. It lives under `/public/v1`, next to the public API of upstream, and only exists in this fork.

- [Conventions](#conventions)
- [Parity with the panel](#parity-with-the-panel)
- [Organizations](#organizations)
- [Networks](#networks)
- [Connecting a channel](#connecting-a-channel)
- [Channels](#channels)
- [Posts](#posts)
- [How a post goes out](#how-a-post-goes-out)
- [Organizations that Creatia did not create](#organizations-that-creatia-did-not-create)
- [Tags, sets, signatures, autoposts, webhooks and short links](#tags-sets-signatures-autoposts-webhooks-and-short-links)
- [Events](#events)
- [Environment variables](#environment-variables)
- [How it is built](#how-it-is-built)

## Conventions

**Address.** `https://social.alchemyai.tech/api/public/v1`. The paths below start after `/public/v1`.

**Authentication.** `Authorization: <api key>` with the key of the super admin organization, and `X-Postiz-Org: <organization id>` to act as a client. The header works on every route, uploads included. Without it the call acts on the super admin organization itself, so send it on everything that is not `/organizations`.

An organization is the super admin one when it has a user with `isSuperAdmin` and no other member with the role `ADMIN` or `SUPERADMIN`. Its key can act as any client: keep it on the server.

**Errors.** `{ "msg": "...", "code": "..." }`. `code` is only there when the caller can do something about it. A body with more than one problem also has `errors`, with one text per problem.

| Status | Meaning |
|---|---|
| 400 | The body is not valid, or the network refused the request |
| 401 | No API key, or an unknown one |
| 403 | `/organizations` or `X-Postiz-Org` with a key that is not the one of the super admin organization |
| 404 | It does not exist, or it belongs to another organization |
| 409 | It exists, but its state does not allow it |

The routes of upstream keep their own error shapes (`msg`, or `message` when Nest makes it).

**Limits.** `POST` requests whose path starts with `/posts` share one limit per organization: `API_LIMIT` per hour, 90 when it is not set. That includes `/posts/validate` and `/posts/:id/comments`.

**Dates** are ISO 8601 in UTC. Posting times are minutes after midnight, UTC.

## Parity with the panel

Every route of the panel controllers. "Before" means that the public API of upstream already had it.

### Channels (`/integrations`)

| Panel | Public API | |
|---|---|---|
| `GET /integrations` | `GET /networks` | Added |
| `GET /integrations/list` | `GET /integrations`, `GET /integrations/:id` | Before, now with `refreshNeeded`, `inBetweenSteps` and `tokenExpiration`. The detail is added |
| `GET /integrations/social/:integration` | `POST /integrations/authorize` | Added. `GET /social/:integration` was there, without a way back: an organization of Creatia gets 400 `use_authorize` |
| `POST /integrations/social-connect/:integration` | `POST /integrations/connect-fields` | Added for the networks with fields. For OAuth it stays the callback of the platforms |
| `POST /integrations/provider/:id/connect` | `POST /integrations/:id/options` | Added. `POST /integrations/:id/confirm` goes before it, and the panel has nothing like it |
| `POST /integrations/public/provider/:id/connect` | `POST /integrations/:id/options` | Added |
| `GET`, `POST /integrations/public/connect/:token` | `POST /integrations/connect` | Before. A Postiz page, only for our own organizations: a client gets 400 `use_authorize` |
| `POST /integrations/extension-refresh` | Not exposed | Needs the browser extension |
| `GET /integrations/telegram/updates` | Not exposed | See [networks that are not offered](#networks-that-are-not-offered) |
| `POST /integrations/moltbook/register`, `GET /integrations/moltbook/status` | Not exposed | The network is off, and it is not one that clients use |
| `GET /integrations/customers` | `GET /groups` | Before |
| `PUT /integrations/customers/:id` | `PUT /groups/:id` | Added |
| `PUT /integrations/:id/group`, `PUT /integrations/:id/customer-name` | `PUT /integrations/:id/group` | Added |
| `PUT /integrations/:id/custom-name` | `PUT /integrations/:id/name` | Added |
| `POST /integrations/:id/nickname` | `PUT /integrations/:id/nickname` | Added |
| `POST /integrations/:id/settings` | `PUT /integrations/:id/settings` | Added |
| `POST /integrations/:id/time` | `PUT /integrations/:id/times` | Added |
| `POST /integrations/enable`, `POST /integrations/disable` | `POST /integrations/:id/enable` and `/disable` | Added |
| `DELETE /integrations` | `DELETE /integrations/:id` | Before |
| `POST /integrations/mentions` | `POST /integrations/:id/mentions` | Added |
| `POST /integrations/function` | `POST /integration-trigger/:id`, `GET /integrations/:id/options` | Before for the tools of a network. The rest are the lists of pages, which carry tokens: only the options route gives them, without the tokens |
| `GET /integrations/plug/list` | `GET /plugs` | Added |
| `GET /integrations/:id/plugs`, `GET /integrations/:identifier/internal-plugs` | `GET /integrations/:id/plugs` | Added |
| `POST /integrations/:id/plugs` | `POST /integrations/:id/plugs` | Added |
| `PUT /integrations/plugs/:id/activate` | `PUT /integrations/:id/plugs/:plugId/active` | Added |
| `GET /integrations/:id` | Not exposed | It reads a channel through an order of the old marketplace. `GET /integrations/:id` here is another thing: the channel |

### Posts (`/posts`)

| Panel | Public API | |
|---|---|---|
| `GET /posts` | `GET /posts` | Before |
| `GET /posts/list` | `GET /posts/list`, `GET /posts/changes` | Added, with failures and more filters, and what changed since the last time |
| `GET /posts/:id`, `GET /posts/group/:group` | `GET /posts/:id`, `GET /posts/list?group=` | Added |
| `POST /posts` | `POST /posts` | Before. It also edits: send the `group` and the `id` of each `value` |
| `POST /posts/valid` | `POST /posts/validate` | The body of `POST /posts`, the same | `{ "valid": false, "posts": [{ id, identifier, name, valid, settingsError, errors, emptyContent, tooLong, maximumCharacters }] }`. Creates nothing. It runs the checks of `POST /posts`, so what is valid here is accepted there, and what `POST /posts` refuses before looking at the content (a channel, a post or a media of somebody else, a file from outside, a list that is not one) gets the same error. The body has to be whole: `type`, `date`, `shortLink`, `tags`, and `posts` with `integration`, `value` and `settings` |
| `DELETE /posts/:group` | `DELETE /posts/group/:group`, `DELETE /posts/:id` | Before |
| `PUT /posts/:id/date` | `PUT /posts/:id/date` | Added |
| `GET /posts/:id/statistics` | `GET /posts/:id/statistics` | Added |
| `GET /posts/:id/release-url` | `GET /posts/:id/release-url` | Added |
| `GET /posts/:id/missing`, `PUT /posts/:id/release-id` | The same | Before |
| `GET /posts/find-slot`, `GET /posts/find-slot/:id` | `GET /find-slot`, `GET /find-slot/:id` | Added, before |
| `GET`, `POST /posts/tags`, `PUT`, `DELETE /posts/tags/:id` | `/tags`, `/tags/:id` | Added |
| `POST /posts/:id/comments`, `PUT /posts/comments/:commentId/resolve` | `GET`, `POST /posts/:id/comments`, `PUT /comments/:id/resolve` | Added |
| `GET /posts/old` | `GET /posts/list?endDate=` | Added |
| `GET /posts/group/:group/debug-export` | `GET /debug/posts/:id` | Before, super admin |
| `POST /posts/should-shortlink` | Not exposed | It only asks the person of the panel. `shortLink` in `POST /posts` decides |
| `POST /posts/generator`, `POST /posts/generator/draft`, `POST /posts/separate-posts` | Not exposed | Creatia has its own AI generator |

### The rest

| Panel | Public API | |
|---|---|---|
| `GET /analytics/:integration`, `GET /analytics/post/:postId` | The same | Before |
| `GET /notifications`, `GET /notifications/list` | `GET /notifications` | Before. The unread count is per user, and here there are none |
| `GET`, `POST`, `PUT /sets`, `DELETE /sets/:id` | `/sets`, `/sets/:id` | Added |
| `/signatures`, `/signatures/default`, `/signatures/:id` | The same | Added |
| `/autopost`, `/autopost/:id`, `/autopost/:id/active`, `POST /autopost/send` | `/autoposts`, `/autoposts/:id`, `/autoposts/:id/active`, `POST /autoposts/test-feed` | Added |
| `GET`, `POST`, `PUT /webhooks`, `DELETE /webhooks/:id` | `/webhooks`, `/webhooks/:id` | Added |
| `POST /webhooks/send` | `POST /webhooks/:id/test` | Added, only to a saved webhook |
| `GET`, `POST /settings/shortlink` | `GET`, `PUT /settings/shortlink` | Added |
| `/settings/team`, `/settings/team/add`, `/settings/team/:id` | Not exposed | Creatia has its own team. A client organization has no members |
| `POST /media/upload-server`, `POST /media/upload-simple`, `POST /media/:endpoint`, `POST /media/save-media` | `POST /upload`, `POST /upload-from-url`, `POST /upload-by-reference` | Before |
| `GET /media`, `GET /media/:id/status` | The same | Before |
| `DELETE /media/:id`, `POST /media/information` | Not exposed | The library is the one of Creatia. The alt text and the thumbnail go in each image of `POST /posts` |
| `POST /media/generate-image`, `POST /media/generate-image-with-prompt`, `GET /media/video-options`, `GET /media/generate-video/:type/allowed` | Not exposed | Creatia has its own AI generator |
| `POST /media/generate-video`, `POST /media/video/function` | `POST /generate-video`, `POST /video/function` | Before |
| `/clipping`, `/clipping/:id` | The same | Before |
| `/user/*` | `GET /me` | Before. The rest is about the person who signed in to the panel (profile, password, emails, session, switching organization), and nobody does |
| `POST /user/api-key/rotate` | Not exposed | A client organization has no key: Creatia uses its own with `X-Postiz-Org` |
| `/enterprise/*` | `/organizations`, `POST /integrations/authorize`, `DELETE /integrations/:id` | Replaced. It creates users with addresses in `postiz.com`, and hands the key of the organization to an outside address |
| `/billing/*`, `/payment/*`, `/stripe` | Not exposed | Creatia charges its clients |
| `/copilot/*`, `/public/agent` | Not exposed | Creatia has its own copilot |
| `/third-party/*` | Not exposed | Media from other generators: they enter through the library of Creatia |
| `/oauth/*`, `/user/oauth-app/*`, `/user/approved-apps/*` | Not exposed | Let other people make apps on Postiz |
| `/auth/*` | Not exposed | Signing in to the panel |
| `/admin/*` | `GET /debug/account`, `/debug/channels`, `/debug/activity` | Before, one organization at a time |
| `/announcements/*` | Not exposed | Notices inside the panel |
| `/public/*` (preview of a post, its comments, tracking), `/media-widget/*`, `/clipping-widget/*`, `/monitor/*`, `/` | Not exposed | Already public, or internal. The comments of the preview are `/posts/:id/comments` |

## Organizations

One per client. Only for the super admin organization; `X-Postiz-Org` is not needed. Only organizations created here can be read or changed: one that was made in the panel is a 404, so nobody pauses or deletes it by mistake.

The organization has **no users and no API key**. Nothing that connects or publishes needs them: emails go to nobody, and posting times belong to each channel. Never add the super admin user to it, because its key would then get the super admin powers. When the instance has Stripe, it also gets a lifetime subscription, which the workflows ask for.

```json
{
  "id": "0b6c…",
  "externalId": "client-1",
  "name": "Panadería Luz",
  "paused": false,
  "pausedAt": null,
  "channels": 3,
  "createdAt": "2026-12-27T20:00:00.000Z",
  "deletedAt": null
}
```

| | Body | Answer |
|---|---|---|
| `POST /organizations` | `{ "name": "…", "externalId": "client-1" }` | 200, the organization and `created`. Idempotent by `externalId`, also when two requests arrive together. An existing one is returned as it is; a deleted one comes back with the new name |
| `GET /organizations` | Query: `page` (from 0), `limit` (50, up to 200), `externalId`, `includeDeleted=true` | `{ organizations, total, page, limit, hasMore }` |
| `GET /organizations/:id` | | The organization |
| `PUT /organizations/:id` | `{ "name": "…" }` | The organization |
| `POST /organizations/:id/pause` | | The organization |
| `POST /organizations/:id/resume` | | The organization |
| `DELETE /organizations/:id` | | `{ "id": "…", "deleted": true }`. 409 `organization_has_channels` while it has channels: delete them first |

`externalId` takes 1 to 200 letters, numbers, dots, dashes, underscores or colons.

### What a pause does

- **Nothing goes out.** It is asked when a post starts, before each request that can change something on a network, and before each comment and plug: X, LinkedIn, Instagram and the stories of Facebook prepare a post and publish it seconds or minutes later, and a thread takes as long as its delays. A post that the pause catches ends in `ERROR` with `errorCode: "organization_paused"`, and Creatia gets the event. If the first post of a thread was already out, it keeps its `releaseURL`.
- **Nothing goes out late.** Every pause is kept with its beginning and its end, and what matters is whether the date of the post was inside one. It ends in that same `ERROR` when its date comes or, if the service was down, when it comes back, however many pauses there were meanwhile. To send one of those posts, `PUT /posts/:id/date` with `republish: true`.
- **A post that repeats** loses the dates of the pause and goes on with the next one.
- **Connecting is refused** with 409 `organization_paused`, also through a link that was given before the pause, and also choosing a page.
- The autoposts stop, and start again on resume. One that was reading its feed when the pause came can still leave a draft, never a publication. The plugs (automatic reposts and comments) that had their turn in the pause are not made up for.
- Everything else works: posts can be prepared, and those scheduled for after the pause go out normally.

A request that is already on its way to the network when the pause arrives cannot be taken back.

It is not a change in the workflows of everybody, which are frozen once they are on `main`. It does not use "disable channel" because resuming would then turn on the channels that the client had off.

## Networks

### `GET /networks`

```json
{
  "networks": [
    { "identifier": "facebook", "name": "Facebook Page", "type": "oauth", "available": true, "configured": true, "needsSelection": true },
    {
      "identifier": "wordpress", "name": "WordPress", "type": "fields", "available": true, "configured": true, "needsSelection": false,
      "fields": [
        { "key": "domain", "label": "Domain URL", "validation": "/^https?:…/", "type": "text" },
        { "key": "password", "label": "Password", "validation": "/.+/", "type": "password", "hint": "Application password, create in User->Profile" }
      ]
    },
    { "identifier": "telegram", "name": "Telegram", "type": "unsupported", "available": false, "reason": "One bot serves every client, and nothing proves that who connects a chat administers it", "configured": false, "needsSelection": false }
  ]
}
```

| `type` | How it connects |
|---|---|
| `oauth` | `POST /integrations/authorize` |
| `fields` | `POST /integrations/connect-fields` with what `fields` asks for |
| `unsupported` | It needs a wallet, the browser extension or the address of an instance. It cannot be connected through the API |

Offer only what is `available` and `configured`. `configured` is true when the credentials of its application are in the environment. It does not say that the platform approved the permissions. `fields` networks have no application, so they are always configured. Slack is `oauth` in Postiz, not a webhook address.

LinkedIn Page is a known case: this fork asks for no organization permissions (see `ALCHEMYAI.md`), so it says `configured` but its list of pages comes empty until the LinkedIn application gets them back.

### Turning on more networks

`integration.manager.ts` has the networks that the instance uses, and the rest are commented. `EXTRA_NETWORKS="threads,pinterest"` turns on some of the others without a new build. Nothing changes while it is empty.

The reason to have them off is half out of date. Each network whose identifier has no hyphen still starts a Temporal worker, but since upstream made them activity-only, only the `main` worker carries the workflow bundle, which was the heavy part. What is left per network is a poller. Turn them on one by one, when their credentials exist, and look at the memory of the orchestrator.

Accepted: `threads`, `pinterest`, `dribbble`, `slack`, `kick`, `twitch`, `mastodon`, `bluesky`, `tiktok-business`, `vk`, `medium`, `devto`, `hashnode`, `listmonk`, `whop`, `mewe`, `tumblr`.

### Networks that are not offered

`GET /networks` always lists these three with `available: false` and a `reason`, `EXTRA_NETWORKS` ignores them, and no route of this document connects them. Telegram is still in the list of the panel, for our own organizations.

| | Why |
|---|---|
| `discord` | One bot token serves every client. The provider takes the channel of a post from its settings and never checks that it belongs to the server that was connected, so a client could write in the server of another one |
| `telegram` | One bot, and all its messages come in one list. The code of a connection is matched with whoever writes it in any chat where the bot is, and nothing proves that this person administers the chat |
| `lemmy` | The channel is identified by the number of the account, without its server. Two accounts with the same number in two servers are the same channel for Postiz |

To offer one, its provider has to be fixed first. Then take it out of `unsafeNetworks` in `platform.networks.service.ts`, and add Discord or Lemmy to `extra.networks.ts`.

## Connecting a channel

### `POST /integrations/authorize`

For `oauth` networks, the first time and to connect again.

```json
{
  "integration": "facebook",
  "redirectUrl": "https://creatia.example/postiz/callback",
  "state": "at least 16 characters that only Creatia knows",
  "refresh": "id of the channel to connect again, optional"
}
```

```json
{ "url": "https://www.facebook.com/v20.0/dialog/oauth?…", "expiresIn": 3600 }
```

Send the browser to `url`. The platform returns it to Postiz, which shows a loading screen for a moment (the address registered in the application of each network is the one of Postiz) and sends it to `redirectUrl` with the result in the query:

| Parameter | |
|---|---|
| `status` | `connected`, `select` (a page or account has to be chosen), `error`, or `processing` (the address was loaded twice and the first time still goes on: look at `GET /integrations` in a moment) |
| `state` | The one that Creatia sent |
| `integration` | The network |
| `integrationId` | The channel, when `status` is not `error` |
| `error` | The code of the error |
| `message` | What the platform or Postiz said, when it is meant for a person |

**Then confirm it, from the server:** `POST /integrations/:id/confirm` with the `state` of the session that is open, before anything else. See below.

Any other parameter that `redirectUrl` already had is kept. Loading the callback twice gives the same result, for a day.

| `error` | |
|---|---|
| `access_denied` | The person cancelled. The link does not work again: ask for another one |
| `link_expired` | The link was used, or an hour passed |
| `wrong_account` | Connecting again with another account |
| `organization_paused` | It was paused meanwhile |
| `connect_failed` | Anything else, `message` says what, when it is meant for a person |

Errors of the request itself: 400 `redirect_not_allowed`, `network_not_available`, `network_not_configured`, `wrong_connection_type`; 404 when `refresh` is not a channel of the organization; 409 `organization_paused`; 409 `network_replaced` when `MIGRATE_PROVIDERS` moves that network to another one, which only the panel does: connect the other one as a new channel; 402 `plan_limit` when the instance has Stripe and the plan of the organization has no room for another channel (never when connecting again).

A link is one record in Redis: the organization, the network, the account to connect again and the `state` of Creatia, under a random value of 43 characters. It is never written over, it lasts an hour, and of several callbacks only the first one gets in, before anything else happens, a cancellation included. The callback of another network does not get it. X makes its own value, the token of OAuth 1.

`redirectUrl` must have one of the exact origins in `CREATIA_REDIRECT_ORIGINS`, without user, password or fragment. Without that variable every address is refused. The route of upstream, `POST /integrations/connect`, follows the same list as soon as there is one.

### `POST /integrations/:id/confirm`

`{ "state": "the one of the session that is open" }`. Answers the channel, like `GET /integrations/:id`.

The link of `authorize` works in any browser, so somebody can send theirs to another person, who then connects their account to a client that is not theirs. Postiz cannot see it, because the person only signs in on Creatia. So **a new channel does nothing until this call**: it is `disabled` with `confirmed: false`, its posts end in `channel_disabled`, and choosing its page or enabling it is a 409 `not_confirmed`. One that nobody confirms in 24 hours is discarded, with its tokens.

- Take `state` from the session of the person, never from the address. When it is not the one of the connection the answer is 409 `state_mismatch`, and there is nothing to clean up.
- Confirming twice is fine.
- Connecting again a channel that was already there only renews its credentials: it stays as it was, and needs no confirmation.
- `connect-fields` needs none either: Creatia makes that call itself.

### `GET /integrations/:id/options`

After `status=select`: the pages, accounts, locations or channels that the login gives access to.

```json
{
  "options": [
    { "id": "1029…", "name": "Panadería Luz", "username": "panaderialuz", "address": null, "picture": "https://…", "disabledReason": null },
    { "id": "5550…", "name": "Other page", "username": null, "address": null, "picture": null, "disabledReason": "not_granted" }
  ]
}
```

`not_granted` means that the page was left out in the permissions of the platform: connect again and include it. The tokens that the platforms put in these lists are never returned nor stored with them.

409 `not_confirmed` before `confirm`, 409 `selection_not_needed` when the channel is already finished, 409 `channel_reconnect_needed` when the login does not work anymore.

### `POST /integrations/:id/options`

`{ "optionId": "1029…" }`. Answers the channel, like `GET /integrations/:id`.

**Use the `id` of the answer from then on.** A page that already was a channel keeps that channel, with its posts, and the one of this connection disappears.

404 when it is not in the list, 400 `option_not_granted`, 400 `network_error` when the platform refuses it, 409 `already_connected` when that account is another channel, of another network, of this organization.

### `POST /integrations/connect-fields`

```json
{
  "integration": "wordpress",
  "fields": { "domain": "https://blog.example", "username": "editor", "password": "…" },
  "timezone": -360,
  "refresh": "id of the channel to connect again, optional"
}
```

Answers the channel. `timezone` is the offset in minutes, for the default posting times of a new channel. 400 with `field` when a value does not match its `validation`, 400 `https_required` for an `http://` address (the password would travel in the clear), 409 `connect_failed` when the network refuses the credentials or the address redirects: write the final one, a password never follows a redirect.

## Channels

### `GET /integrations`

The list that upstream had, now with the state of the connection. Query: `group`.

```json
[
  {
    "id": "cm…", "name": "Panadería Luz", "identifier": "facebook", "picture": "https://…", "profile": "panaderialuz",
    "disabled": false, "refreshNeeded": false, "inBetweenSteps": false, "tokenExpiration": "2027-02-24T20:00:00.000Z",
    "customer": { "id": "…", "name": "North" }
  }
]
```

`refreshNeeded` is the one that asks for a person: connect the channel again. `inBetweenSteps` means that the page was never chosen: `GET /integrations/:id/options`. `tokenExpiration` is null when the network does not say. Many tokens live for an hour and are renewed on their own, so do not warn because of it alone.

### `GET /integrations/:id`

The same channel, and what can be changed in it. It is the answer of every route below that has none of its own.

```json
{
  "id": "cm…", "name": "My page", "originalName": "Panadería Luz", "identifier": "facebook",
  "internalId": "1029…", "profile": "panaderialuz", "picture": "https://…",
  "disabled": false, "confirmed": true, "refreshNeeded": false, "inBetweenSteps": false, "tokenExpiration": null,
  "customer": null, "time": [{ "time": 920 }], "additionalSettings": [],
  "canChangeNickname": false, "canChangePicture": false, "createdAt": "2026-12-27T20:00:00.000Z"
}
```

| | Body | |
|---|---|---|
| `PUT /integrations/:id/name` | `{ "name": "My page" }` | The name inside Creatia. Empty goes back to the one of the network |
| `PUT /integrations/:id/nickname` | `{ "name"?, "picture"? }` | The name or picture that the bot shows on the network. 400 when the network has none |
| `PUT /integrations/:id/group` | `{ "group": "id" }`, `{ "name": "North" }` or `{}` | Into a group, into the group with that name (created if needed), or out of its group |
| `PUT /integrations/:id/times` | `{ "time": [{ "time": 600 }] }` | Used by `GET /find-slot` |
| `PUT /integrations/:id/settings` | `{ "settings": [{ "title": "Verified", "value": true }] }` | Changes the values of `additionalSettings`. 400 for a title that the channel does not have |
| `POST /integrations/:id/enable`, `/disable` | | A post of a disabled channel ends in `ERROR`, `channel_disabled` |
| `POST /integrations/:id/mentions` | `{ "query": "luz" }` | `[{ "id", "label", "image" }]`, or `{ "none": true }` |
| `GET /groups` | | `[{ "id", "name" }]` |
| `PUT /groups/:id` | `{ "name": "South" }` | `{ "id", "name" }`. 400 when the name is taken |
| `DELETE /integrations/:id` | | Before. Also deletes its posts |

### Plugs

`GET /plugs` lists what every network can do on its own after publishing, such as reposting when a post gets enough likes.

`GET /integrations/:id/plugs`:

```json
{
  "available": [{ "methodName": "autoRepostPost", "title": "Auto Repost Posts", "description": "…", "runEveryMilliseconds": 21600000, "totalRuns": 3, "fields": [{ "name": "likesAmount", "type": "number", "validation": "/^\\d+$/" }] }],
  "internal": [],
  "configured": [{ "id": "…", "func": "autoRepostPost", "activated": true, "fields": [{ "name": "likesAmount", "value": "100" }] }]
}
```

`internal` are the ones that are set in the settings of each post.

`POST /integrations/:id/plugs` with `{ "func": "autoRepostPost", "fields": [{ "name": "likesAmount", "value": "100" }] }` creates it or changes it, and answers it like in `configured`. 400 for a function that the network does not have, or with `field` for a value that is not valid.

`PUT /integrations/:id/plugs/:plugId/active` with `{ "active": false }`.

## Posts

Creating, editing and deleting is the public API of upstream (`POST /posts`, `PUT /posts/:id/settings`, `PUT /posts/:id/attachments`, `PUT /posts/:id/status`, `DELETE /posts/:id`).

There is one post per channel. `group` is the post with its thread, and `batchId` joins the ones that were created together for several channels.

### `GET /posts/list`

| Query | |
|---|---|
| `state` | `QUEUE`, `PUBLISHED`, `ERROR`, `DRAFT`, separated by commas |
| `integration` | Channel ids, separated by commas |
| `startDate`, `endDate` | By publish date |
| `group`, `batch` | |
| `page` (from 0), `limit` (50, up to 100) | |

```json
{
  "posts": [
    {
      "id": "cm…", "group": "…", "batchId": "…", "state": "ERROR",
      "publishDate": "2026-12-27T20:00:00.000Z", "updatedAt": "2026-12-27T20:00:04.000Z", "intervalInDays": null,
      "releaseId": null, "releaseURL": null, "content": "<p>…</p>",
      "error": "The connect user has insufficient permissions to create posts", "errorCode": "rejected",
      "integration": { "id": "cm…", "identifier": "wordpress", "name": "My blog", "picture": null },
      "tags": [{ "id": "…", "name": "News", "color": "#00f" }]
    }
  ],
  "total": 1, "page": 0, "limit": 50, "hasMore": false
}
```

A post that repeats is one row, with its first date.

| `errorCode` | What to do |
|---|---|
| `rejected` | The network said no, `error` says why |
| `channel_reconnect_needed` | Connect the channel again, then publish the post again |
| `channel_disabled` | Enable the channel |
| `channel_deleted` | The channel was deleted. Make the post again in another one |
| `organization_paused` | Resume, then publish the post again |
| `too_late` | The service was down when its date came, and an hour later it still was. Publish it again if it still makes sense |
| `not_sent` | It could not be prepared after several attempts, and nothing was sent. Publish it again |
| `unconfirmed` | The network may have published it. Look at the account before trying again |
| `post_unavailable`, `already_published` | The post was not there, or not in the queue, when its time came |
| `unknown` | The network failed without saying why. The detail is in `GET /debug/posts/:id` (super admin) |

With `state: "ERROR"` and a `releaseURL`, the post is live and what failed came after it: a comment of the thread, a thumbnail.

### `GET /posts/changes`

What changed since a checkpoint, for keeping a copy up to date without depending on the events. `limit` (50, up to 100), and:

- the first time, `since=2026-12-27T00:00:00Z`;
- from then on, `cursor` with the one of the last answer. It never expires.

```json
{ "posts": [{ "id": "cm…", "state": "PUBLISHED", "…": "…", "deleted": false }], "hasMore": false, "cursor": "WyIyMDI2…" }
```

The posts are like in `/posts/list`, with `deleted`, oldest change first. While `hasMore` is true, ask again right away. There is always a `cursor`, also when nothing changed. A post that changes in the middle of the reading comes again later, and it does not push another one out.

The last minute is left out: it comes the next time. That minute is there because a change gets its date before the others can see it. One that took longer than that to be written would be skipped, so once a day read `/posts/list` of the days that matter and compare.

### Editing a post that is going out

From the moment when a publication starts until its result, the content and the date of its post cannot change: `POST /posts` over it (also with `type: "update"`), `PUT /posts/:id/status` and `/date` answer 409 `post_changed`, and `/settings` and `/attachments` a 400 because its date passed. Read it again and decide with its result. Before that moment the change wins, and what was scheduled is gone: the content and the date are written together or not at all.

A post that is already published is only sent again when it is asked for: `"republish": true`, in `PUT /posts/:id/date` or in `POST /posts` with `type` `schedule` or `now`. Without it, 409 `republish_required`.

This is for the organizations that Creatia creates. In the [others](#organizations-that-creatia-did-not-create) these routes do what they always did.

### The other routes

| | Body | |
|---|---|---|
| `GET /posts/:id` | | The post, with `settings` and `thread`: `[{ id, content, delay, image, releaseURL }]`, first the post and then its comments |
| `PUT /posts/:id/date` | `{ "date": "2027-01-02T15:00:00Z", "republish"?: true }` | The post. 409 `republish_required` when it was already sent (published or failed): with `republish` it is published once more. 409 `post_changed` when it is going out right now, also with `republish`, or when somebody changed it meanwhile. A date in the past means now. A draft stays a draft |
| `POST /posts/validate` | `{ "posts": [ … ] }`, like in `POST /posts` | `{ "posts": [{ id, identifier, name, valid, settingsError, errors, emptyContent, tooLong, maximumCharacters }] }`. Creates nothing |
| `GET /posts/:id/statistics` | | `{ "clicks": [ … ] }`, of its short links. Only the links that were made for this organization, which only Dub can tell: with another service it is empty |
| `GET /posts/:id/release-url` | | `{ "releaseURL": "…", "pending"?, "unavailable"?, "reconnect"? }`. Some networks give the final address minutes later: this asks for it |
| `GET /posts/:id/comments` | | `{ "comments": [{ id, postId, parentId, content, name, anchorStart, anchorEnd, anchorQuote, resolvedAt, createdAt }] }`. Comments of the review, not of the network |
| `POST /posts/:id/comments` | `{ "content": "…", "displayName": "Ana", "parentId"? }` | The comment. `displayName` is required |
| `PUT /comments/:id/resolve` | `{ "resolved": true }` | `{ id, resolvedAt }` |
| `GET /find-slot` | | `{ "date": "2026-12-28T16:00:00" }`, the next free time of any channel |

## How a post goes out

For the organizations that Creatia creates. Every date of a post is one **publication**: another date, or the next time of a post that repeats, is another one.

1. A minute before its date, a cycle of the orchestrator starts it. The cycle looks at the database every two seconds, so a change of date is only a change of rows, and what it could not do while it was down is still there when it comes back.
2. If it comes back late, it sends what is **up to one hour late** (`MAX_LATE_MS` in `platform.publications.repository.ts`). What is later than that does not go out: it ends in `ERROR` with `errorCode: "too_late"`, and Creatia decides.
3. One run takes the publication, before preparing anything, and only that one can send it.
4. Before sending, it is written down that it is about to. If a run dies or the database fails **before** that, it is repeated by itself, up to five times, and then it is `not_sent`. If it dies **after**, nobody knows whether the network got it, so it is never repeated: the provider is asked when it can tell, and otherwise it is `unconfirmed`.
5. The result, the post and its event are written together, as many times as it takes.

If Temporal loses a run, the row stays: every minute the ones that have been quiet for ten are compared with Temporal, whatever their date, and settled with the same rules.

A network that answers an error 500 or "too many requests" is asked again up to three times inside of the same attempt, like for everybody. If it had published it with that error, it would be twice.

## Organizations that Creatia did not create

The ones that were made in the panel, like the one that Creatia uses today with `X-Postiz-Org`. Their posts go out **exactly with the code of upstream**: nothing of the section above applies to them, and neither do pauses nor events.

So for these clients Creatia has to keep asking, as it does today:

| | |
|---|---|
| `GET /posts/list?state=PUBLISHED,ERROR&startDate=…&endDate=…` | The result of every post, with `error` and `errorCode` |
| `GET /posts/:id` | One post |
| `GET /posts/changes?cursor=…` | Only what changed. It works for any organization |
| `GET /posts?startDate=…&endDate=…` | The one of upstream, without the reason of a failure |
| `GET /integrations` | `refreshNeeded` says which channels have to be connected again |

`PUT /posts/:id/status` only changes a post between draft and scheduled: there is no `GET` for it, the state is in the routes above. A post in `QUEUE` whose date passed more than a few minutes ago is either going out or was missed. Upstream looks for the missed ones every hour, and sends them late, up to two days.

Everything else of this document works for them too: networks, connecting (a new channel also has to be confirmed), channels, tags, webhooks. `/organizations` does not list them.

## Tags, sets, signatures, autoposts, webhooks and short links

Each one: `GET` lists, `POST` creates, `PUT /:id` changes, `DELETE /:id` answers `{ "id": "…", "deleted": true }`.

| | Body | |
|---|---|---|
| `/tags` | `{ "name": "News", "color": "#00f" }` | A post takes tags by name: `"tags": [{ "value": "News", "label": "News" }]`. One that does not exist is ignored |
| `/sets` | `{ "name": "Launch", "content": "…" }` | `content` is text that Postiz does not read |
| `/signatures` | `{ "content": "…", "autoAdd": true }` | Only one has `autoAdd`. `GET /signatures/default` answers `{ "signature": … }` or null. Postiz does not add it to the posts of the API: Creatia does |
| `/autoposts` | `{ "title", "url", "integrations": [{ "id" }], "active", "content", "onSlot", "syncLast", "addPicture", "generateContent", "lastUrl"? }` | Reads the feed every hour and makes **drafts**. No integrations means all of them. `generateContent` and `addPicture` use the OpenAI key of Postiz. With no `lastUrl`, the newest item of the feed is taken right away |
| `PUT /autoposts/:id/active` | `{ "active": true }` | |
| `POST /autoposts/test-feed` | `{ "url": "https://…" }` | `{ "success": true, "url", "date", "description" }` or `{ "success": false }` |
| `/webhooks` | `{ "name", "url", "integrations": [{ "id" }] }` | For the client: called only when a post is published, not signed and not retried. No integrations means all of them. The same id twice is a 400 |
| `POST /webhooks/:id/test` | | `{ "delivered": true, "status": 200 }`. 409 `webhook_inconsistent` |
| `GET`, `PUT /settings/shortlink` | `{ "shortlink": "ASK" }`, `YES` or `NO` | Only a preference: `shortLink` in `POST /posts` decides |

The lists come inside a key with the name of the route. `POST` and `PUT` answer one item with the same shape:

```json
{ "tags": [{ "id": "…", "name": "News", "color": "#00f" }] }
{ "sets": [{ "id": "…", "name": "Launch", "content": "…", "createdAt": "…", "updatedAt": "…" }] }
{ "signatures": [{ "id": "…", "content": "…", "autoAdd": true, "createdAt": "…" }] }
{ "autoposts": [{ "id": "…", "title": "Blog", "url": "https://…", "lastUrl": "", "active": true, "content": "New:", "onSlot": false, "syncLast": false, "addPicture": false, "generateContent": false, "integrations": [{ "id": "cm…" }], "createdAt": "…", "updatedAt": "…" }] }
{ "webhooks": [{ "id": "…", "name": "CRM", "url": "https://…", "inconsistent": false, "integrations": [{ "id": "cm…", "name": "My page", "picture": null }], "createdAt": "…" }] }
```

Errors: 404 when the id, or one of the `integrations`, is not of the organization; 400 when the body is not valid. The address of a webhook and of a feed must be `https` and public, and so must every redirect that it gives (up to three). A feed over 10 MB or a minute is refused.

`inconsistent: true` is a webhook that has a channel of another organization, from before this was checked. It is never called, and its foreign channels are not shown. Saving it again with the right ones fixes it.

## Events

The webhooks of Postiz only cover published posts. They have no signature, do not retry, and say nothing about failures or disconnections. So there is one more, for the platform, with `CREATIA_EVENTS_URL` and `CREATIA_EVENTS_SECRET`. **Only for the organizations that Creatia created**: for the [others](#organizations-that-creatia-did-not-create), keep asking.

```
POST <CREATIA_EVENTS_URL>
Content-Type: application/json
X-Postiz-Event: post.failed
X-Postiz-Event-Id: 6f1f…
X-Postiz-Timestamp: 1798400000
X-Postiz-Signature: sha256=49f24e…
```

```json
{
  "id": "6f1f…",
  "version": 4182,
  "occurredAt": "2026-12-27T20:00:04.000Z",
  "type": "post.failed",
  "orgId": "0b6c…",
  "externalId": "client-1",
  "integrationId": "cm…",
  "integration": "wordpress",
  "postId": "cm…",
  "group": "…",
  "state": "ERROR",
  "error": "The connect user has insufficient permissions to create posts",
  "errorCode": "rejected",
  "releaseURL": null,
  "publishDate": "2026-12-27T20:00:00.000Z"
}
```

| `type` | `state` | |
|---|---|---|
| `post.published` | `PUBLISHED` | With `releaseURL` |
| `post.failed` | `ERROR` | `errorCode` is the one of `GET /posts/list` |
| `channel.reconnect_needed` | `RECONNECT_NEEDED` | The token stopped working. Once, until it is connected again. `postId`, `group`, `releaseURL` and `publishDate` are null |

**Checking the signature.** HMAC-SHA256 in hex of the timestamp, a dot and the raw body, before parsing it. Refuse a timestamp more than five minutes away:

```ts
const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
const isValid =
  signature.length === expected.length &&
  timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
```

**Delivery.** The event of a post is written in the database in the same transaction as its result, so there is none without the other, whatever crashes in between. The one of a channel comes from the state of the channel, that is looked at every ten seconds. The orchestrator looks for pending ones every two seconds and sends them. Any 2xx is a delivery. Anything else, a redirect or 15 seconds without an answer is repeated: after 10 seconds, then doubling up to once per hour, for 14 days. Each attempt has a new timestamp and signature, and the same `id` and body.

- It can arrive more than once: ignore an `id` that was already handled. The same result never has two.
- `version` grows with every event of the instance. Keep the highest one of each `postId` (or `integrationId`, for a channel) and ignore a lower one: it is an older state that arrived late.
- Only the last state matters. An event that is waiting is not sent anymore when there is a newer one of the same post or channel, or when it stopped being true: the channel was connected again, or the post has a new date.
- A `post.failed` is final: nothing publishes that post again without being asked.
- To check that nothing is missing, or after more than 14 days without answering, use `GET /posts/changes`.

`error` goes through `redactSecrets`, and anything that looks like a credential is removed: Meta, for instance, repeats the token inside its error. The one of a channel is always the same text. The stored failure, with requests and responses, is never sent.

## Environment variables

| Variable | |
|---|---|
| `CREATIA_REDIRECT_ORIGINS` | Origins where the browser may go back, separated by commas: `https://creatia.example`. Without it `POST /integrations/authorize` refuses everything |
| `CREATIA_EVENTS_URL` | Where the events go. The network is not checked: it is an address that we write, and it can be internal |
| `CREATIA_EVENTS_SECRET` | The key of the signature. `openssl rand -hex 32`. Both or none: with only one, no event is written and the log says so |
| `EXTRA_NETWORKS` | Optional. Networks to turn on, see above |
| `API_LIMIT` | From upstream. Raise it if a client creates or validates more than 90 posts per hour |

## How it is built

| | |
|---|---|
| `apps/backend/src/public-api/routes/v1/platform.*.controller.ts` | The routes |
| `apps/backend/src/public-api/platform/` | What needs the panel controllers, the errors, and the callback of the platforms |
| `libraries/nestjs-libraries/src/platform/` | Organizations, how their posts go out, state of the posts, events, networks, connecting |
| `libraries/nestjs-libraries/src/dtos/platform/` | The bodies |
| `apps/orchestrator/src/workflows/platform.post.workflow.v1.ts`, `activities/platform.post.activity.ts` | One publication |
| `apps/orchestrator/src/platform.cycle.ts` | What happens on its own: starts the publications, settles the abandoned ones, sends the events, discards the channels that nobody confirmed |

- Upstream keeps part of its logic inside two panel controllers (`IntegrationsController`, `NoAuthIntegrationsController`). They are also providers of `PublicApiModule`, so this API runs that same code instead of a copy. The ownership of the id is always checked before.
- The callback is wrapped by `PlatformConnectInterceptor`. A connection that Creatia did not start keeps its own flow.
- **What publishes the posts of everybody is the code of upstream.** Which organizations are of Creatia is known by a row that they have since they exist. For those, `PostsService` writes a publication instead of starting the workflow of upstream, `platform.cycle.ts` starts `platformPostWorkflowV1`, and `platform.post.activity.ts` runs the activities of upstream with the calls to the providers wrapped.
- `platform.publications.service.ts` has the rules, and `platform.publications.repository.ts` the rows: each change of phase is one conditional update, and the database lets one run through.
- `SocialAbstract.fetch` asks before every request that is not a `GET`. A network that uses its own HTTP client (X, YouTube, Bluesky) is asked before each call to its provider, and X also before each automatic repost or comment.
- `platformPostWorkflowV1` is frozen like the others once it is on `main`: a change of its steps means a `V2`. The rules are not in it.
- A new route with an id has to be added to the list in `alchemyai/tests/e2e/isolation.e2e.ts`, or that test fails.

`offload fork` runs everything: types, builds, the schema over a database of `origin/main` with rows, the tests of the fork, an instance like the live one next to one of `origin/main`, and this API end to end with fake networks, and the change of version in both directions with posts half done.
