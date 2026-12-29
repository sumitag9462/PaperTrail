# PaperTrail

A small operations desk and customer order tracker. React and TypeScript drive the pages. Express serves the built app and JSON endpoints. Prisma 6 stores orders and their history in SQLite.

## Run locally

Use Node.js 22.14+ or 24 LTS, npm and an internet connection for installation. The project was tested with Node.js 24.22.3. From the repository root, after cloning, run these three commands.

```sh
npm ci
npm test
npm start
```

Open [the order desk](http://127.0.0.1:3000/) and [customer tracking](http://127.0.0.1:3001/track). The desk also links to a preview of the customer form on the staff listener. Try `PT-1003` with `mei.tanaka@example.com` or `PT-1004` with `lucas.pereira@example.com`. Select an order and type a name to make a change. It stays in the tab for later edits.

Startup builds the UI, applies the Prisma schema and seeds an empty `prisma/papertrail.db` from [orders.json](orders.json). Subsequent runs preserve changes. To start fresh, stop the app and move the database file and any matching sidecar files to a backup folder. Tests use a separate temporary database. Change the ports with `PORT` and `CUSTOMER_PORT`.

## Rules and data choices

- Set the business date in [shared/rules.ts](shared/rules.ts) at `TODAY`. The default is Monday 11 January 2027. Dates are ISO calendar strings. Arithmetic uses UTC to avoid local time shifts. Weekends are skipped and holidays count. A Saturday receipt starts on Monday.
- Each service keeps its original deadline through a hold. This keeps blocked orders visible. Undelivered orders before today are late. Today through the next two weekdays is inclusive for at risk. Delivered orders carry neither flag. The original sample gives **4 late, 4 at risk, 3 on track and 1 delivered**.
- Use the reference as the primary key. Keep PT-1007 and PT-1008. Warn when contact, service and receipt date match, because one person might need two documents. Trim email and match case-insensitively. Normalize lookup references to uppercase. Preserve the supplied JSON.
- PT-1009 has a known prior stage and no reason. Show a staff warning and allow a return to Documents checked. Require a nonblank reason for every new hold. Resuming resets the stage entry date. The prior reason stays in the audit log.
- Only changes made in this app have history. The audit records the real UTC timestamp and simulated business date separately. The server accepts actions and computes destinations. A version check guards against stale tabs. A single transaction writes the stage and audit event.
- The staff desk is a local trusted tool. Typed names are attribution only. The customer listener has no operations routes. The lookup requires a matching reference and email in a POST body, gives one generic mismatch error, and returns only a reference, service, plain-language status and guidance. Internal notes, names, deadlines, history and addresses stay out of the response. Use only the fictional data.

## Which ten orders should the team pick?

At 9 am, open **Morning queue**. It takes the first ten undelivered orders by the earlier of the service deadline and the date the customer needs the document. For ties, take the oldest current stage first, then the reference. Every row shows the deciding date and a suggested action. A hold means follow up or investigate, not advance.

For example, PT-1011 is due on 22 January but needed on 14 January. It ranks above PT-1006, due on 15 January. The official deadline stays visible in the order details.

A case waiting on an outside office could take a slot every morning even when the team cannot act. I’d ask the lead which holds merit another call today and how many of the ten slots she wants to reserve for follow-ups.

## Prisma learning exercise

The learning exercise uses Prisma to model the relationship between an order and its history. The relevant references are the [Prisma transaction guide](https://www.prisma.io/docs/orm/prisma-client/queries/transactions) and the [SQLite connector reference](https://www.prisma.io/docs/orm/overview/databases/sqlite). Start with [the schema](prisma/schema.prisma), then trace [changeOrder](server/orders.ts).

A subtle point is the difference between atomicity and freshness. A transaction prevents half a change from being saved. It cannot tell that the user clicked a button in an old tab. That needs a version from the page. Even a hold followed by a resume leaves the same stage with a new version.

To see it, open PT-1002 in two tabs. Hold it in one, then resume. Try the old button in the second tab. It should get a conflict, refresh and leave exactly two events. In [the API test](tests/api.test.ts), a temporary SQLite trigger fails an audit insert to check that the stage update rolls back too.

## AI use, checks and remaining work

Codex wrote the TypeScript application, automated tests, documentation and Playwright walkthrough from the brief. It verified all 12 records against the supplied JSON. The first version assumed Prisma would create a missing SQLite file. The integration test failed on a clean install. Opening the file in append mode before applying the schema fixed the error without truncating existing data.

The production build and all nine tests passed. The HTTP test uses a real temporary SQLite database, including the rollback check. Separate Chromium checks covered combined filters, ranking, hold and resume, stale edits across tabs, customer privacy and layout at widths from 320 to 1440 pixels.

This local demo uses typed staff names. Before deployment, add staff authentication and authorization, customer verification and rate limits, and schema migrations. Keep the staff listener private.

The AI-assisted implementation and verification took roughly 20 minutes of active work. The applicant’s own practice, prior Prisma experience and time are not included in that estimate.

## Walkthrough

The delivery ZIP includes a silent 3 minute 18 second MP4 made from 18 captioned browser captures, plus a Git bundle containing the development history. The [walkthrough outline](WALKTHROUGH.md) covers the operations desk, the customer experience and the transaction in [server/orders.ts](server/orders.ts).

To make a fresh recording, run `npm run record`. It builds the app, installs Playwright Chromium, opens a disposable database, checks the visible steps and saves a captioned `papertrail-walkthrough.webm`. Linux also needs Chromium’s system libraries. The script leaves the normal desk database alone.
