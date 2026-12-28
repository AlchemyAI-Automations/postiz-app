# Platform API

What Creatia uses to run Postiz without its panel. It lives under `/public/v1`, next to the public API of upstream, and only exists in this fork.

- [Conventions](#conventions)
- [Parity with the panel](#parity-with-the-panel)
- [Organizations](#organizations)
- [Networks](#networks)
- [Connecting a channel](#connecting-a-channel)
- [Channels](#channels)
- [Posts](#posts)
- [Tags, sets, signatures, autoposts, webhooks and short links](#tags-sets-signatures-autoposts-webhooks-and-short-links)
- [Events](#events)
- [Environment variables](#environment-variables)
- [How it is built](#how-it-is-built)

## Conventions

**Address.** `https://social.alchemyai.tech/api/public/v1`. The paths below start after `/public/v1`.

**Authentication.** `Authorization: <api key>` with the key of the super admin organization, and `X-Postiz-Org: <organization id>` to act as a client. The header works on every route, uploads included. Without it the call acts on the super admin organization itself, so send it on everything that is not `/organizations`.

An organization is the super admin one when it has a user with `isSuperAdmin` and no other member with the role `ADMIN` or `SUPERADMIN`. Its key can act as any client: keep it on the server.

**Errors.** `{ "msg": "...", "code": "..." }`. `code` is only there when the caller can do something about it. A body that is not valid also has `errors`, with one text per problem.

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
| `GET /integrations/social/:integration` | `POST /integrations/authorize` | Added. `GET /social/:integration` was there, without a way back |
| `POST /integrations/social-connect/:integration` | `POST /integrations/connect-fields` | Added for the networks with fields. For OAuth it stays the callback of the platforms |
| `POST /integrations/provider/:id/connect` | `POST /integrations/:id/options` | Added |
| `POST /integrations/public/provider/:id/connect` | `POST /integrations/:id/options` | Added |
| `GET`, `POST /integrations/public/connect/:token` | `POST /integrations/connect` | Before. A Postiz page: Creatia uses `authorize` |
| `POST /integrations/extension-refresh` | Not exposed | Needs the browser extension |
| `GET /integrations/telegram/updates` | `POST /integrations/telegram/start` and `/check` | Added |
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
| `GET /posts/list` | `GET /posts/list` | Added, with failures and more filters |
| `GET /posts/:id`, `GET /posts/group/:group` | `GET /posts/:id`, `GET /posts/list?group=` | Added |
| `POST /posts` | `POST /posts` | Before. It also edits: send the `group` and the `id` of each `value` |
| `POST /posts/valid` | `POST /posts/validate` | Added |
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

- **Nothing goes out.** The publishing activities check it right before calling the network. A post whose time comes during the pause ends in `ERROR` with `errorCode: "organization_paused"`, and Creatia gets the event. The automatic reposts and comments (plugs) are skipped.
- **Nothing goes out late.** Resuming does not publish what was missed. To send one of those posts, `PUT /posts/:id/date` with `republish: true`.
- **Connecting is refused** with 409 `organization_paused`, also through a link that was given before the pause.
- The autoposts stop, and start again on resume.
- Everything else works: posts can be prepared, and those scheduled for after the pause go out normally.

It is a check in the activities and not a change in the workflows, which are frozen once they are on `main`. It does not use "disable channel" because resuming would then turn on the channels that the client had off. A post that the network had already accepted when the pause started can still finish.

## Networks

### `GET /networks`

```json
{
  "networks": [
    { "identifier": "facebook", "name": "Facebook Page", "type": "oauth", "configured": true, "needsSelection": true },
    {
      "identifier": "wordpress", "name": "WordPress", "type": "fields", "configured": true, "needsSelection": false,
      "fields": [
        { "key": "domain", "label": "Domain URL", "validation": "/^https?:…/", "type": "text" },
        { "key": "password", "label": "Password", "validation": "/.+/", "type": "password", "hint": "Application password, create in User->Profile" }
      ]
    },
    { "identifier": "telegram", "name": "Telegram", "type": "code", "configured": false, "needsSelection": false }
  ]
}
```

| `type` | How it connects |
|---|---|
| `oauth` | `POST /integrations/authorize` |
| `fields` | `POST /integrations/connect-fields` with what `fields` asks for |
| `code` | `POST /integrations/telegram/start` |
| `unsupported` | It needs a wallet, the browser extension or the address of an instance. It cannot be connected through the API |

`configured` is true when the credentials of its application are in the environment. It does not say that the platform approved the permissions. `fields` networks have no application, so they are always configured. Discord and Slack are `oauth` in Postiz, not a webhook address.

LinkedIn Page is a known case: this fork asks for no organization permissions (see `ALCHEMYAI.md`), so it says `configured` but its list of pages comes empty until the LinkedIn application gets them back.

### Turning on more networks

`integration.manager.ts` has the networks that the instance uses, and the rest are commented. `EXTRA_NETWORKS="threads,pinterest"` turns on some of the others without a new build. Nothing changes while it is empty.

The reason to have them off is half out of date. Each network whose identifier has no hyphen still starts a Temporal worker, but since upstream made them activity-only, only the `main` worker carries the workflow bundle, which was the heavy part. What is left per network is a poller. Turn them on one by one, when their credentials exist, and look at the memory of the orchestrator.

Accepted: `threads`, `pinterest`, `dribbble`, `discord`, `slack`, `kick`, `twitch`, `mastodon`, `bluesky`, `lemmy`, `tiktok-business`, `vk`, `medium`, `devto`, `hashnode`, `listmonk`, `whop`, `mewe`, `tumblr`.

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
| `status` | `connected`, `select` (a page or account has to be chosen) or `error` |
| `state` | The one that Creatia sent. Compare it with the one of the session before trusting the rest |
| `integration` | The network |
| `integrationId` | The channel, when `status` is not `error` |
| `error` | The code of the error |
| `message` | What the platform or Postiz said, when it is meant for a person |

The query can be changed by whoever has the browser. After checking `state`, read `GET /integrations/:id` with the `X-Postiz-Org` of the session: an id of another client is a 404.

Any other parameter that `redirectUrl` already had is kept. Loading the callback twice gives the same result.

| `error` | |
|---|---|
| `access_denied` | The person cancelled |
| `link_expired` | The link was used, or an hour passed |
| `wrong_account` | Connecting again with another account |
| `organization_paused` | It was paused meanwhile |
| `connect_failed` | Anything else, `message` says what |

Errors of the request itself: 400 `redirect_not_allowed`, `network_not_available`, `network_not_configured`, `wrong_connection_type`; 404 when `refresh` is not a channel of the organization; 409 `organization_paused`.

`redirectUrl` must have one of the exact origins in `CREATIA_REDIRECT_ORIGINS`, without user, password or fragment. Without that variable every address is refused. The route of upstream, `POST /integrations/connect`, follows the same list as soon as there is one.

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

409 `selection_not_needed` when the channel is already finished, 409 `channel_reconnect_needed` when the login does not work anymore.

### `POST /integrations/:id/options`

`{ "optionId": "1029…" }`. Answers the channel, like `GET /integrations/:id`.

**Use the `id` of the answer from then on.** A page that already was a channel keeps that channel, with its posts, and the one of this connection disappears.

404 when it is not in the list, 400 `option_not_granted`, 400 `network_error` when the platform refuses it.

### `POST /integrations/connect-fields`

```json
{
  "integration": "wordpress",
  "fields": { "domain": "https://blog.example", "username": "editor", "password": "…" },
  "timezone": -360,
  "refresh": "id of the channel to connect again, optional"
}
```

Answers the channel. `timezone` is the offset in minutes, for the default posting times of a new channel. 400 with `field` when a value does not match its `validation`, 409 `connect_failed` when the network refuses the credentials.

### `POST /integrations/telegram/start` and `/check`

```json
{ "token": "…", "botName": "creatia_bot", "command": "/connect a8Kd0Qm2Zx", "expiresIn": 900 }
```

`start` takes `{ "timezone"?, "refresh"? }`. The person adds the bot to the channel or group and sends `command` there. Meanwhile, call `check` with `{ "token": "…" }` every few seconds:

```json
{ "status": "waiting" }
{ "status": "connected", "integration": { "id": "…", "identifier": "telegram" } }
```

404 `link_expired` after 15 minutes. All the clients share one bot, and Postiz reads its messages as the panel does: two people connecting Telegram in the same seconds can miss a message, and have to send it again.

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
  "disabled": false, "refreshNeeded": false, "inBetweenSteps": false, "tokenExpiration": null,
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
| `updatedAfter` | Changed after this moment, oldest first. To catch up after losing events |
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
| `organization_paused` | Resume, then publish the post again |
| `unconfirmed` | The network may have published it. Look at the account before trying again |
| `post_unavailable`, `already_published` | The post was not there, or not in the queue, when its time came |
| `unknown` | The detail is in `GET /debug/posts/:id` (super admin) |

With `state: "ERROR"` and a `releaseURL`, the post is live and what failed came after it: a comment of the thread, a thumbnail.

### The other routes

| | Body | |
|---|---|---|
| `GET /posts/:id` | | The post, with `settings` and `thread`: `[{ id, content, delay, image, releaseURL }]`, first the post and then its comments |
| `PUT /posts/:id/date` | `{ "date": "2027-01-02T15:00:00Z", "republish"?: true }` | The post. 409 `republish_required` when it was already sent (published, failed or going out right now): with `republish` it is published once more. A draft stays a draft |
| `POST /posts/validate` | `{ "posts": [ … ] }`, like in `POST /posts` | `{ "posts": [{ id, identifier, name, valid, settingsError, errors, emptyContent, tooLong, maximumCharacters }] }`. Creates nothing |
| `GET /posts/:id/statistics` | | `{ "clicks": [ … ] }`, of its short links |
| `GET /posts/:id/release-url` | | `{ "releaseURL": "…", "pending"?, "unavailable"?, "reconnect"? }`. Some networks give the final address minutes later: this asks for it |
| `GET /posts/:id/comments` | | `{ "comments": [{ id, postId, parentId, content, name, anchorStart, anchorEnd, anchorQuote, resolvedAt, createdAt }] }`. Comments of the review, not of the network |
| `POST /posts/:id/comments` | `{ "content": "…", "displayName": "Ana", "parentId"? }` | The comment. `displayName` is required |
| `PUT /comments/:id/resolve` | `{ "resolved": true }` | `{ id, resolvedAt }` |
| `GET /find-slot` | | `{ "date": "2026-12-28T16:00:00" }`, the next free time of any channel |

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
| `/webhooks` | `{ "name", "url", "integrations": [{ "id" }] }` | For the client: called only when a post is published, not signed and not retried. No integrations means all of them |
| `POST /webhooks/:id/test` | | `{ "delivered": true, "status": 200 }` |
| `GET`, `PUT /settings/shortlink` | `{ "shortlink": "ASK" }`, `YES` or `NO` | Only a preference: `shortLink` in `POST /posts` decides |

The lists come inside a key with the name of the route. `POST` and `PUT` answer one item with the same shape:

```json
{ "tags": [{ "id": "…", "name": "News", "color": "#00f" }] }
{ "sets": [{ "id": "…", "name": "Launch", "content": "…", "createdAt": "…", "updatedAt": "…" }] }
{ "signatures": [{ "id": "…", "content": "…", "autoAdd": true, "createdAt": "…" }] }
{ "autoposts": [{ "id": "…", "title": "Blog", "url": "https://…", "lastUrl": "", "active": true, "content": "New:", "onSlot": false, "syncLast": false, "addPicture": false, "generateContent": false, "integrations": [{ "id": "cm…" }], "createdAt": "…", "updatedAt": "…" }] }
{ "webhooks": [{ "id": "…", "name": "CRM", "url": "https://…", "integrations": [{ "id": "cm…", "name": "My page", "picture": null }], "createdAt": "…" }] }
```

Errors: 404 when the id, or one of the `integrations`, is not of the organization; 400 when the body is not valid. The address of a webhook and of a feed must be `https` and public.

## Events

The webhooks of Postiz only cover published posts. They have no signature, do not retry, and say nothing about failures or disconnections. So there is one more, for the platform, with `CREATIA_EVENTS_URL` and `CREATIA_EVENTS_SECRET`.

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
| `channel.reconnect_needed` | `RECONNECT_NEEDED` | The token stopped working. `postId`, `group`, `releaseURL` and `publishDate` are null |

**Checking the signature.** HMAC-SHA256 in hex of the timestamp, a dot and the raw body, before parsing it. Refuse a timestamp more than five minutes away:

```ts
const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
const isValid =
  signature.length === expected.length &&
  timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
```

**Delivery.** Any 2xx is a delivery. Anything else, a redirect or 15 seconds without an answer is repeated by Temporal: after 10 seconds, then doubling up to once per hour, for 3 days. Each attempt has a new timestamp and signature, and the same `id`.

- It can arrive more than once: ignore an `id` that was already handled.
- Only the last state matters. While an event waits, a newer one of the same post (or channel) replaces it. If two arrive out of order, `occurredAt` decides.
- A failure waits 30 seconds, because the workflow repeats some errors on its own. If the repetition takes longer, a `post.failed` can still be followed by a `post.published`.
- After more than 3 days without answering, ask for `GET /posts/list?updatedAfter=`.

Every organization of the instance sends events. The ones that Creatia did not create have `externalId: null`.

`error` goes through `redactSecrets`, and anything that looks like a credential is removed: Meta, for instance, repeats the token inside its error. The stored failure, with requests and responses, is never sent.

## Environment variables

| Variable | |
|---|---|
| `CREATIA_REDIRECT_ORIGINS` | Origins where the browser may go back, separated by commas: `https://creatia.example`. Without it `POST /integrations/authorize` refuses everything |
| `CREATIA_EVENTS_URL` | Where the events go. The network is not checked: it is an address that we write, and it can be internal |
| `CREATIA_EVENTS_SECRET` | The key of the signature. `openssl rand -hex 32`. Both or none: with only one, no event is sent and the log says so |
| `EXTRA_NETWORKS` | Optional. Networks to turn on, see above |
| `API_LIMIT` | From upstream. Raise it if a client creates or validates more than 90 posts per hour |

## How it is built

| | |
|---|---|
| `apps/backend/src/public-api/routes/v1/platform.*.controller.ts` | The routes |
| `apps/backend/src/public-api/platform/` | What needs the panel controllers, the errors, and the callback of the platforms |
| `libraries/nestjs-libraries/src/platform/` | Organizations, state of the posts, events, networks |
| `libraries/nestjs-libraries/src/dtos/platform/` | The bodies |
| `apps/orchestrator/src/workflows/platform.event.workflow.v1.ts`, `activities/platform.events.activity.ts` | Delivery of the events |

- Upstream keeps part of its logic inside two panel controllers (`IntegrationsController`, `NoAuthIntegrationsController`). They are also providers of `PublicApiModule`, so this API runs that same code instead of a copy. The ownership of the id is always checked before.
- The callback is wrapped by `PlatformConnectInterceptor`. A connection that Creatia did not start keeps its own flow.
- The workflow of the events is frozen like the others once it is on `main`: a change means a `V2`.
- A new route with an id has to be added to the list in `alchemyai/tests/e2e/platform-api.e2e.ts`, or that test fails.

`offload fork` runs everything: types, builds, the schema over a database with rows, the tests of the fork, and this API end to end with fake networks.
