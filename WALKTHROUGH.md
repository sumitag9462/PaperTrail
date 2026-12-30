# PaperTrail walkthrough

Use a fresh sample database. This outline is a guide for a personal screen recording, or run `npm run record` for a captioned, automated demonstration. Check the final recording before sharing.

## 0:00–0:55 · Start with the desk

Show the 12 references on 11 January. Filter to **Late**, then **On hold** in the stage selector. PT-1009 is the only match. Its missing reason is an import warning. Explain why a blocked order is still visible. Clear the filters, select **At risk** and point out the two distinct Priya references.

## 0:55–1:28 · Pick the first ten

Open **Today’s Focus**. Explain the earlier-date rule using PT-1011 and PT-1006. Point out the suggested follow-up on PT-1009. Give one downside of including externally blocked work.

## 1:28–2:01 · Change an order

Return to the full desk. On PT-1002, enter an operator name. Show the disabled confirmation for an empty hold reason. Type a reason, pause, resume and advance. Reopen the order and check the three history entries.

## 2:01–2:34 · Switch to customer tracking

Enter PT-1004 with a wrong email. Retry with lucas.pereira@example.com. The result explains the pause without showing the passport note. Try PT-1003 with mei.tanaka@example.com to show email normalization.

## 2:34–3:18 · Show one code path

Open `server/orders.ts` at `executeOrderAction`. Explain what happens if another tab changed an order and what happens if an audit insert fails. Point out the version predicate and the single transaction. End on Today’s Focus and the question about how many follow-ups to take on each day.
