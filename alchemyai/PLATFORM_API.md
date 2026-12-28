# Platform API

What Creatia uses to run Postiz without its panel. It lives under `/public/v1`, next to the public API of upstream, and only exists in this fork.

- [Conventions](#conventions)
- [Organizations](#organizations)
- [Hearing about changes](#hearing-about-changes)
- [Pausing a client](#pausing-a-client)
- [Networks](#networks)
- [Connecting a channel](#connecting-a-channel)
- [Channels](#channels)
- [Posts](#posts)
- [How a post goes out](#how-a-post-goes-out)
- [Tags, sets, signatures, autoposts, webhooks and short links](#tags-sets-signatures-autoposts-webhooks-and-short-links)
- [Parity with the panel](#parity-with-the-panel)
- [Environment variables](#environment-variables)
- [How it is built](#how-it-is-built)

## Conventions

**Address.** `https://social.alchemyai.tech/api/public/v1`. The paths below start after `/public/v1`.

**Authentication.** `Authorization: <api key>` with the key of the super admin organization, and `X-Postiz-Org: <organization id>` to act as a client. The header works on every route, uploads included. Without it the call acts on the super admin organization itself, so send it on everything that is not `/organizations` or `/platform`.

An organization is the super admin one when it has a user with `isSuperAdmin` and no other member with the role `ADMIN` or `SUPERADMIN`. Its key can act as any client: keep it on the server. An application with OAuth (`pos_…`) gets a 403 in the routes that this fork adds: the person who approved it never agreed to them. The ones of upstream (`GET /integrations`, `POST /posts`, `PUT /posts/:id/status`, the uploads…) answer it as always, for its own organization.

**Errors.** `{ "msg": "...", "code": "..." }`. `code` is only there when the caller can do something about it.

| Status | Meaning |
|---|---|
| 400 | The body is not valid, or the network refused the request |
| 401 | No API key, or an unknown one |
| 403 | A key that cannot do it |
| 404 | It does not exist, or it belongs to another organization |
| 409 | It exists, but its state does not allow it |
| 503 | Something of ours did not answer, try again |

**Dates** are ISO 8601 in UTC. Posting times are minutes after midnight, UTC.

## Organizations

One per client. Only organizations created here can be read or changed: one that was made in the panel is a 404, so nobody renames or deletes it by mistake.

The organization has **no users and no API key**. Nothing that connects or publishes needs them: emails go to nobody, and posting times belong to each channel. Never add the super admin user to it, because its key would then get the super admin powers. This instance has no Stripe: with it, every organization would also need a subscription, and this API does not create one.

```json
{ "id": "0b6c…", "externalId": "client-1", "name": "Panadería Luz", "channels": 3, "createdAt": "2026-12-27T20:00:00.000Z", "deletedAt": null }
```

| | Body | Answer |
|---|---|---|
| `POST /organizations` | `{ "name": "…", "externalId": "client-1" }` | 200, the organization and `created`. Idempotent by `externalId`, also when two requests arrive together. An existing one is returned as it is; a deleted one comes back with the new name |
| `GET /organizations` | Query: `page` (from 0), `limit` (50, up to 200), `externalId` | `{ organizations, total }` |
| `GET /organizations/:id` | | The organization |
| `PUT /organizations/:id` | `{ "name": "…" }` | The organization |
| `DELETE /organizations/:id` | | `{ "id": "…", "deleted": true }`. 409 `organization_has_channels` while it has channels: delete them first |

`externalId` takes 1 to 200 letters, numbers, dots, dashes, underscores or colons.

## Hearing about changes

Postiz does not call Creatia: Creatia asks, once a minute, with the platform key and without `X-Postiz-Org`. Two requests cover every client.

### `GET /platform/posts/changes?since=…`

The posts of every organization of Creatia that changed, oldest change first. `since` is a date the first time, and the `cursor` of the last answer from then on. `limit` is 100, up to 200.

```json
{
  "posts": [
    {
      "id": "cm…", "organizationId": "0b6c…", "externalId": "client-1", "deleted": false,
      "state": "ERROR", "publishDate": "2026-12-27T20:00:00.000Z", "updatedAt": "2026-12-27T20:00:04.000Z",
      "releaseURL": null, "error": "The connect user has insufficient permissions to create posts", "errorCode": "rejected",
      "…": "the rest is like in GET /posts/list"
    }
  ],
  "hasMore": false,
  "cursor": "2026-12-27T19:55:10.000Z_"
}
```

1. Save the `cursor` once the posts are handled. It never expires.
2. While `hasMore` is true, ask again right away.
3. **The same change comes several times**, for about five minutes. A change gets its `updatedAt` before the others can see it, so at the end of a reading the cursor stays five minutes behind, and one that took long to be written still comes. Compare `updatedAt` with the one that you have of that `id`, and ignore it when it is the same or older.

What comes is the state of now, not a history: a post that failed and went out in between comes once, as published. The posts of organizations that were made in the panel, like the one that Creatia uses today, are not here: for those, `GET /posts/list` with `X-Postiz-Org`.

### `GET /platform/channels/attention`

The channels of every organization of Creatia that cannot publish until a person does something. It is a list of now, without a cursor: a channel that is not there anymore was fixed.

```json
{ "channels": [{ "id": "cm…", "name": "Panadería Luz", "identifier": "facebook", "organizationId": "0b6c…", "externalId": "client-1", "refreshNeeded": true, "disabled": false }] }
```

With `refreshNeeded` it has to be connected again. Without it, its page was never chosen: `GET /integrations/:id/options`.

## Pausing a client

Postiz has no pause. A channel that is off does not publish: it is asked when the date of each post comes, whatever Temporal was doing meanwhile. So a pause is turning the channels off, and **Creatia keeps the list of what it turned off**. Every call can be repeated.

To pause:

1. `GET /integrations`. Save the ids with `disabled: false`, and `POST /integrations/:id/disable` each one.
2. `GET /autoposts`. Save the ids with `active: true`, and `PUT /autoposts/:id/active` with `{ "active": false }` each one.
3. While it lasts, Creatia does not confirm new channels nor schedule posts for before the end. Connecting again and choosing the page of a channel that is off leave it off.

What was due in the pause ends in `ERROR` with `errorCode: "channel_disabled"`, and nothing goes out. What cannot be taken back: a post that is already going out, the comments that its thread still has to send, and the plugs (automatic reposts and comments) of what is published.

To resume:

1. `GET /posts/list?state=QUEUE&endDate=<now>`. There is something only if the service was down: put each one in draft (`PUT /posts/:id/status` with `{ "status": "draft" }`), or it goes out late as soon as its channel is on.
2. `POST /integrations/:id/enable` the saved channels, and only those: the client had others off.
3. `PUT /autoposts/:id/active` with `{ "active": true }` the saved ones. A 503 means that it did not start: repeat it.
4. `GET /posts/list?state=ERROR&updatedSince=<when it began>`. Not by `startDate`: a post that repeats has the date of its first time. The ones with `channel_disabled` are what did not go out. Each one goes out again with `PUT /posts/:id/date` and `"republish": true`, if the person wants it.
5. One with `intervalInDays` **stopped repeating**, so it always needs step 4, with the next date of its series.

What is scheduled for after the pause needs nothing.

## Networks

### `GET /networks`

```json
{
  "networks": [
    { "identifier": "facebook", "name": "Facebook Page", "type": "oauth", "configured": true, "needsSelection": true },
    {
      "identifier": "wordpress", "name": "WordPress", "type": "fields", "configured": true, "needsSelection": false,
      "fields": [{ "key": "domain", "label": "Domain URL", "validation": "/^https?:…/", "type": "text" }]
    }
  ]
}
```

`oauth` connects with `POST /integrations/authorize`, and `fields` with `POST /integrations/connect-fields` and what `fields` asks for. Offer only what is `configured`: the credentials of its application are in the environment. It does not say that the platform approved the permissions. The ones that need a wallet, the browser extension or the address of an instance are not in the list.

LinkedIn Page is a known case: this fork asks for no organization permissions (see `ALCHEMYAI.md`), so it says `configured` but its list of pages comes empty until the LinkedIn application gets them back.

To turn another network on, uncomment it in `integration.manager.ts` and add its variables to `platform.networks.service.ts`. Each one starts a Temporal worker.

### Networks that are not offered

They are not in the list, and no route of this document connects them. Telegram is still in the panel, for our own organizations.

| | Why |
|---|---|
| `discord` | One bot token serves every client. The provider takes the channel of a post from its settings and never checks that it belongs to the server that was connected, so a client could write in the server of another one |
| `telegram` | One bot, and all its messages come in one list. The code of a connection is matched with whoever writes it in any chat where the bot is, and nothing proves that this person administers the chat |
| `lemmy` | The channel is identified by the number of the account, without its server. Two accounts with the same number in two servers are the same channel for Postiz |

To offer one, its provider has to be fixed first. Then take it out of `unsafeNetworks` in `platform.networks.service.ts`.

## Connecting a channel

The routes of upstream (`POST /integrations/connect`, `GET /social/:integration`) are for our own organizations. For a client use these: they have a state that nobody guesses, and a channel that waits for its confirmation.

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
| `status` | `connected`, `select` (a page or account has to be chosen), `error` or `processing` |
| `state` | The one that Creatia sent |
| `integration` | The network |
| `integrationId` | The channel. **Only with `connected` and `select`** |
| `error` | The code of the error |
| `message` | What the platform or Postiz said, when it is meant for a person |

**Then confirm it, from the server:** `POST /integrations/:id/confirm` with the `state` of the session that is open, before anything else. See below.

`processing` means that the address was loaded twice and the first time still goes on after 25 seconds. There is no `integrationId` yet: ask `GET /integrations` every few seconds, up to a minute, for a channel that was not there before, and confirm that one. If none comes, ask for another link.

Any other parameter that `redirectUrl` already had is kept. Loading the callback twice gives the same result, for a day.

| `error` | |
|---|---|
| `access_denied` | The person cancelled. The link does not work again: ask for another one |
| `link_expired` | An hour passed |
| `wrong_account` | Connecting again with another account |
| `connect_failed` | Anything else, `message` says what, when it is meant for a person |

Errors of the request itself: 400 `redirect_not_allowed`; 400 `network_not_available` when it is not in `GET /networks` with `oauth` and `configured`; 404 when `refresh` is not a channel of the organization.

`redirectUrl` must have one of the exact origins in `CREATIA_REDIRECT_ORIGINS`, without user, password or fragment. Without that variable every address is refused.

### `POST /integrations/:id/confirm`

`{ "state": "the one of the session that is open" }`. Answers the channel, like `GET /integrations/:id`.

The link of `authorize` works in any browser, so somebody can send theirs to another person, who then connects their account to a client that is not theirs. Postiz cannot see it, because the person only signs in on Creatia. So **a new channel does nothing until this call**: it is `disabled` with `confirmed: false`, nothing uses its credentials, and it takes no posts, not even the drafts of an autopost for every channel. One that nobody confirms in 24 hours cannot be confirmed anymore, and is discarded with its tokens the next time that anybody connects.

- Take `state` from the session of the person, never from the address. When it is not the one of the connection, or the day passed, the answer is 409 `state_mismatch`, and there is nothing to clean up.
- Confirming twice is fine.
- Connecting again a channel that was already there only renews its credentials: it stays as it was, and needs no confirmation.
- `connect-fields` needs none either: Creatia makes that call itself.

### `GET /integrations/:id/options`

After `status=select`: the pages, accounts, locations or channels that the login gives access to. They are asked to the network each time.

```json
{
  "options": [
    { "id": "1029…", "name": "Panadería Luz", "username": "panaderialuz", "address": null, "picture": "https://…", "disabledReason": null },
    { "id": "5550…", "name": "Other page", "username": null, "address": null, "picture": null, "disabledReason": "not_granted" }
  ]
}
```

`not_granted` means that the page was left out in the permissions of the platform: connect again and include it. The tokens that the platforms put in these lists are never returned.

Until its page is chosen, a channel takes no posts.

409 `not_confirmed` before `confirm`, 409 `selection_not_needed` when the channel is already finished, 409 `channel_reconnect_needed` when the network refuses the login. An empty list is a person without pages.

### `POST /integrations/:id/options`

`{ "optionId": "1029…" }`. Answers the channel, like `GET /integrations/:id`.

**Use the `id` of the answer from then on.** A page that already was a channel keeps that channel, with its posts and off if it was off, and the one of this connection disappears. Choosing never turns a channel on.

404 when it is not in the list, 400 `option_not_granted`, 400 `network_error` when the platform refuses it or does not give that account (nothing changed, try again), 409 `already_connected` when that account is another channel, of another network, of this organization.

### `POST /integrations/connect-fields`

```json
{
  "integration": "wordpress",
  "fields": { "domain": "https://blog.example", "username": "editor", "password": "…" },
  "timezone": -360,
  "refresh": "id of the channel to connect again, optional"
}
```

Answers the channel. `timezone` is the offset in minutes, for the default posting times of a new channel. 400 when a value does not match its `validation`, 400 `https_required` for an `http://` address (the password would travel in the clear), 409 `connect_failed` when the network refuses the credentials.

## Channels

`GET /integrations` is the list that upstream had, now with `refreshNeeded`, `inBetweenSteps` and `tokenExpiration`. `refreshNeeded` is the one that asks for a person: connect the channel again. `inBetweenSteps` means that the page was never chosen. Many tokens live for an hour and are renewed on their own, so do not warn because of `tokenExpiration` alone; a network without an expiration has a date decades away.

### `GET /integrations/:id`

The same channel, and what can be changed in it. It is the answer of every route below that has none of its own.

```json
{
  "id": "cm…", "name": "My page", "originalName": "Panadería Luz", "identifier": "facebook",
  "internalId": "1029…", "profile": "panaderialuz", "picture": "https://…",
  "disabled": false, "confirmed": true, "refreshNeeded": false, "inBetweenSteps": false, "tokenExpiration": "2027-02-24T20:00:00.000Z",
  "customer": null, "time": [{ "time": 920 }], "additionalSettings": [], "createdAt": "2026-12-27T20:00:00.000Z"
}
```

| | Body | |
|---|---|---|
| `PUT /integrations/:id/name` | `{ "name": "My page" }` | The name inside Creatia. Empty goes back to the one of the network |
| `PUT /integrations/:id/group` | `{ "name": "North" }` or `{}` | Into the group with that name (created if needed), or out of its group |
| `PUT /integrations/:id/times` | `{ "time": [{ "time": 600 }] }` | Used by `GET /find-slot` |
| `PUT /integrations/:id/settings` | `{ "settings": [{ "title": "Verified", "value": true }] }` | Changes the values of `additionalSettings`. 400 for a title that the channel does not have |
| `POST /integrations/:id/enable`, `/disable` | | See [pausing a client](#pausing-a-client) |
| `POST /integrations/:id/mentions` | `{ "query": "luz" }` | `[{ "id", "label", "image" }]`, or `{ "none": true }` |
| `GET /groups` | | `[{ "id", "name" }]` |
| `PUT /groups/:id` | `{ "name": "South" }` | `{ "id", "name" }`. 400 when the name is taken |
| `DELETE /integrations/:id` | | Before. Also deletes its posts |

### Plugs

`GET /plugs` lists what every network can do on its own after publishing, such as reposting when a post gets enough likes. `GET /integrations/:id/plugs` says what one channel has:

```json
{
  "available": [{ "methodName": "autoRepostPost", "title": "Auto Repost Posts", "description": "…", "runEveryMilliseconds": 21600000, "totalRuns": 3, "fields": [{ "name": "likesAmount", "type": "number", "validation": "/^\\d+$/" }] }],
  "internal": [],
  "configured": [{ "id": "…", "func": "autoRepostPost", "activated": true, "fields": [{ "name": "likesAmount", "value": "100" }] }]
}
```

`internal` are the ones that are set in the settings of each post.

`POST /integrations/:id/plugs` with `{ "func": "autoRepostPost", "fields": [{ "name": "likesAmount", "value": "100" }] }` creates it or changes it. 400 for a function that the network does not have, or a value that is not valid. `PUT /integrations/:id/plugs/:plugId/active` with `{ "active": false }` turns it off for the posts that go out from then on.

## Posts

Creating, editing and deleting is the public API of upstream (`POST /posts`, `PUT /posts/:id/settings`, `PUT /posts/:id/attachments`, `PUT /posts/:id/status`, `DELETE /posts/:id`, `DELETE /posts/group/:group`), with three things more:

- `type` has to be `draft`, `schedule`, `now` or `update`, and `update` needs the `id` of a post of that organization. `inter` is a whole number of days.
- A media that belongs to another organization is a 404, in the attachments and in the covers of the settings.
- A channel that cannot take posts is a 400, here and in `POST /posts/validate`: it does not exist, it belongs to another organization, it was deleted, nobody confirmed it, or [its page was not chosen yet](#get-integrationsidoptions).
- **Send one channel per request.** With several, they are written one after the other. The body, the posts and the media are checked before the first one, but if the database fails in the middle, the first ones stay scheduled and their ids are not in the answer.

There is one post per channel. `group` is the post with its thread, and `batchId` joins the ones that were created together.

### `GET /posts/list`

| Query | |
|---|---|
| `state` | `QUEUE`, `PUBLISHED`, `ERROR`, `DRAFT`, separated by commas |
| `integration` | Channel ids, separated by commas |
| `startDate`, `endDate` | By publish date |
| `updatedSince` | What changed since then, such as what failed |
| `group`, `batch` | |
| `page` (from 0), `limit` (50, up to 200) | |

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
  "total": 1
}
```

A post that repeats is one row, with its first date.

| `errorCode` | What to do |
|---|---|
| `rejected` | The network said no, `error` says why |
| `channel_reconnect_needed` | Connect the channel again, then publish the post again |
| `channel_disabled` | Enable the channel |
| `unconfirmed` | The network may have published it. Look at the account before trying again |
| `post_unavailable`, `already_published` | The post was not there, or not in the queue, when its time came |
| `unknown` | The network failed without saying why. The detail is in `GET /debug/posts/:id` (super admin) |

With `state: "ERROR"` and a `releaseURL`, the post is live and what failed came after it: a comment of the thread, a thumbnail. In one with `intervalInDays`, the address can be the one of the last time that it went out.

### The other routes

| | Body | |
|---|---|---|
| `GET /posts/:id` | | The post, with `settings` and `thread`: `[{ id, content, delay, image, releaseURL }]`, first the post and then its comments |
| `PUT /posts/:id/date` | `{ "date": "2027-01-02T15:00:00Z", "republish"?: true }` | The post. A date in the past means now, and a draft stays a draft. See below |
| `POST /posts/validate` | The body of `POST /posts`, whole | `{ "valid": false, "posts": [{ id, identifier, name, valid, settingsError, errors, emptyContent, tooLong, maximumCharacters }] }`. Creates nothing. It makes the checks of `POST /posts`, so what is valid here is accepted there |
| `GET /posts/:id/statistics` | | `{ "clicks": [ … ] }`, of its short links. Only the links that were made for this organization, which only Dub can tell: with another service it is empty |
| `GET /posts/:id/release-url` | | `{ "releaseURL": "…", "pending"?, "unavailable"?, "reconnect"? }`. Some networks give the final address minutes later: this asks for it |
| `GET /posts/:id/comments` | | `{ "comments": [{ id, postId, parentId, content, name, anchorStart, anchorEnd, anchorQuote, resolvedAt, createdAt }] }`. Comments of the review, not of the network |
| `POST /posts/:id/comments` | `{ "content": "…", "displayName": "Ana", "parentId"? }` | The comment. `displayName` is required |
| `PUT /comments/:id/resolve` | `{ "resolved": true }` | `{ id, resolvedAt }` |
| `GET /find-slot` | | `{ "date": "2026-12-28T16:00:00" }`, the next free time of any channel |

`PUT /posts/:id/date` never publishes a second time by accident:

- 409 `republish_required` when the post was already sent (`PUBLISHED` or `ERROR`). With `republish` it is published once more.
- 409 `post_changed` when the post is going out: from two minutes before its date until its result, also with `republish`. And when something else is moving it, or changed its state or its date meanwhile. Read it again and decide with its result.
- 503 when Temporal did not confirm it. The post keeps the date and the state that it had: repeat it. Until then, one that repeats may have lost its next times.
- One that stays in `QUEUE` long after its date has the same answer. Put it in draft first (`PUT /posts/:id/status`), then change its date and schedule it.

The routes of upstream do not have this protection. `PUT /posts/:id/status` with `schedule`, and `POST /posts` with the `id` of a post that was published, **publish it again**.

## How a post goes out

With the engine of upstream (`post.workflow.v1.1.2.ts`), the same for every organization. This is what it does, not what we would like.

1. A workflow of Temporal starts when the post is scheduled, and sleeps until its date. Then it reads the post and its channel again, so an edit before the date counts.
2. **Late.** If the service is down when the date comes, the post goes out when it is back, however late. Every hour it also looks for the ones of the last two days that are in the queue without a workflow. That is why `deploy.sh` refuses to start with posts that are overdue.
3. **Retries.** A network that answers an error 500 or "too many requests" is asked again up to three times. After an error that nobody recognizes, the post is marked `ERROR` and tried again right away, up to five times: an `ERROR` with `unknown` can become `PUBLISHED` a few minutes later, so wait ten before publishing it again. If the network had published it with that error, it is twice.
4. **Without an answer.** When the time runs out and nobody knows if the network has it, it is never repeated: `unconfirmed`.
5. **Repeating.** `intervalInDays` after it went out, it goes out again. **A failure ends the series**: to go on, `PUT /posts/:id/date` with the next date and `republish`.
6. **Deleting and moving** stop the workflow. One that started less than two seconds ago may not be found, and what the network already has cannot be taken back.

## Tags, sets, signatures, autoposts, webhooks and short links

`/tags`, `/sets`, `/signatures`, `/autoposts` and `/webhooks` work the same: `GET` lists, `POST` creates, `PUT /:id` changes, `DELETE /:id` answers `{ "id": "…", "deleted": true }`. The lists come inside a key with the name of the route, and `POST` and `PUT` answer one item with the same shape.

| | Body | |
|---|---|---|
| `/tags` | `{ "name": "News", "color": "#00f" }` | A post takes tags by name: `"tags": [{ "value": "News", "label": "News" }]`. One that does not exist is ignored |
| `/sets` | `{ "name": "Launch", "content": "…" }` | `content` is text that Postiz does not read |
| `/signatures` | `{ "content": "…", "autoAdd": true }` | Only one has `autoAdd`. Postiz does not add it to the posts of the API: Creatia does |
| `/autoposts` | `{ "title", "url", "integrations": [{ "id" }], "active", "content", "onSlot", "syncLast", "addPicture", "generateContent", "lastUrl"? }` | Reads the feed every hour and makes **drafts**. `generateContent` and `addPicture` use the OpenAI key of Postiz. With no `lastUrl`, the newest item of the feed is taken right away. With `active`, a 503 means that it did not start: a new one was not created, and one that was there has the changes, repeat it |
| `PUT /autoposts/:id/active` | `{ "active": true }` | 503 when it did not start: repeat it |
| `POST /autoposts/test-feed` | `{ "url": "https://…" }` | `{ "success": true, "url", "date", "description" }` or `{ "success": false }` |
| `/webhooks` | `{ "name", "url", "integrations": [{ "id" }] }` | For the client: called when a post is published, not signed, and the same one can arrive twice |
| `POST /webhooks/:id/test` | | `{ "delivered": true, "status": 200 }` |
| `GET`, `PUT /settings/shortlink` | `{ "shortlink": "ASK" }`, `YES` or `NO` | Only a preference: `shortLink` in `POST /posts` decides |

`integrations` empty means every channel. 404 when the id, or one of the `integrations`, is not of the organization.

The address of a webhook and of a feed must be `https` and public. Postiz checks it when it is saved and refuses the private ones in every connection, redirects included, and nothing else: how big a feed is, how long it takes and where it redirects are for Creatia to look at before sending it.

## Parity with the panel

Everything that the panel does has its route above or in the public API of upstream, except:

| Panel | Why it is not here |
|---|---|
| `POST /integrations/:id/nickname` | Only Slack and Discord have it, and they are off |
| `POST /integrations/extension-refresh`, `/integrations/moltbook/*`, `GET /integrations/telegram/updates` | The browser extension, and networks that are not offered |
| `POST /posts/should-shortlink` | It only asks the person of the panel |
| `POST /posts/generator`, `/posts/separate-posts`, `/media/generate-image*`, `/copilot/*`, `/public/agent` | Creatia has its own AI |
| `DELETE /media/:id`, `POST /media/information`, `/third-party/*` | The library is the one of Creatia. The alt text and the thumbnail go in each image of `POST /posts` |
| `/settings/team/*`, `/user/*`, `/auth/*`, `/oauth/*`, `/user/oauth-app/*`, `/user/approved-apps/*` | A client organization has no members and no key |
| `/enterprise/*` | Replaced by `/organizations` and `authorize`. It creates users, and hands the key of the organization to an outside address |
| `/billing/*`, `/payment/*`, `/stripe`, `/announcements/*` | Creatia charges its clients and talks to them |

## Environment variables

| Variable | |
|---|---|
| `CREATIA_REDIRECT_ORIGINS` | Origins where the browser may go back, separated by commas: `https://creatia.example`. Without it `POST /integrations/authorize` refuses everything |
| `API_LIMIT` | From upstream. Raise it if a client creates or validates more than 90 posts per hour |

## How it is built

| | |
|---|---|
| `apps/backend/src/public-api/routes/v1/platform.*.controller.ts` | The routes. `PlatformController` gives them the guard and the shape of the errors |
| `apps/backend/src/public-api/platform/` | What needs the panel controllers, and the callback of the platforms |
| `libraries/nestjs-libraries/src/platform/` | Organizations, state of the posts, networks, connecting |
| `libraries/nestjs-libraries/src/dtos/platform/platform.dto.ts` | The bodies |

- Upstream keeps part of its logic inside two panel controllers (`IntegrationsController`, `NoAuthIntegrationsController`). They are also providers of `PublicApiModule`, so this API runs that same code instead of a copy. The ownership of the id is always checked before.
- The callback is wrapped by `PlatformConnectInterceptor`. A connection that Creatia did not start keeps its own flow.
- Nothing here publishes. `GET /platform/posts/changes` reads `Post.updatedAt`, which has an index for it.
- A new route with an id has to be added to the list in `alchemyai/tests/e2e/isolation.e2e.ts`, or that test fails.
