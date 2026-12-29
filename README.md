# PaperTrail

A small operations desk and customer order tracker. React and TypeScript drive the pages. Express serves the built app and JSON endpoints. Prisma 6 stores orders and their history in SQLite.

## Run locally

Use Node.js 22.14 or later in the 22.x line, npm and an internet connection for installation. From the repository root, after cloning, run these three commands.

```sh
npm install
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

Prisma is the selected learning tool. The applicant’s prior use and personal learning time have not been confirmed. The implementation follows the [Prisma transaction guide](https://www.prisma.io/docs/orm/prisma-client/queries/transactions) and the [SQLite connector reference](https://www.prisma.io/docs/orm/overview/databases/sqlite). Start with [the schema](prisma/schema.prisma), then trace [changeOrder](server/orders.ts).

A subtle point is the difference between atomicity and freshness. A transaction prevents half a change from being saved. It cannot tell that the user clicked a button in an old tab. That needs a version from the page. Even a hold followed by a resume leaves the same stage with a new version.

To see it, open PT-1002 in two tabs. Hold it in one, then resume. Try the old button in the second tab. It should get a conflict, refresh and leave exactly two events. In [the API test](tests/api.test.ts), a temporary SQLite trigger fails an audit insert to check that the stage update rolls back too.

## Checks, AI use and remaining work

Codex generated the application, fixtures from the supplied records, tests, documentation and Playwright walkthrough. It ran the logic of the eight rule tests in a standalone JavaScript runtime, cross-checked 9,855 deadline calculations and exercised 14 service assertions with an in-memory stand-in. The initial drawer showed the simulated date next to the real clock time as though they were one timestamp. The updated drawer labels the work date and displays the actual audit time separately.

The Cloud terminal was unavailable during preparation. The TypeScript build, real Prisma and HTTP integration tests, UI and video recording still require an end-to-end run. No dependency lockfile was generated. Commit the npm lockfile after a successful installation. Before external deployment, add staff authentication and authorization, customer verification and rate limits, and schema migrations. Keep the staff listener private.

About 15 minutes of AI-assisted generation and checks went into this draft. The applicant’s own time, testing, tool experience and changes are unconfirmed. Replace this note with personal observations before submitting.

## Walkthrough

[The recording outline](WALKTHROUGH.md) covers the app and the transaction in about three and a half minutes. The optional command `npm run record` installs Playwright Chromium, builds the app, opens a disposable database, checks the visible steps and saves a silent, captioned `papertrail-walkthrough.webm` if those steps pass. On Linux, Chromium also needs its system libraries. The script leaves the normal desk database alone.
