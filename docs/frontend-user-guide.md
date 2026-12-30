# Dashboard user guide

Open [LedgerShield](http://127.0.0.1:5173). Sign in with the private local access token issued for your bank and role. An administrator can supply the correct value from the ignored `.env.phase3` file through a private local channel. Keep the token out of screenshots, shared shell history and the browser address bar. Sign out to clear the in-memory session. A reload also requires authentication.

| Role | Browser actions |
| --- | --- |
| Account administrator | Create synthetic accounts at the signed-in bank. |
| Payment operator | Reserve a payment from an owned account. The Bank A operator can prepare curated scenarios when the server demo flag is enabled. |
| Risk assessor | View payments and reports within the bank’s scope. The browser provides no manual score entry. |
| Reviewer | Review a committed hold once per bank, inspect report integrity, and view worker detail. |

All roles can read their bank’s authorized data. Account creation, payment initiation, assessment submission, and review have separate role checks at the API and Fabric. The system gives no review authority through ordinary page access.

## Choose a mode

**Guided Demo** opens by default. Check services and follow the eight steps using the [teacher demo guide](teacher-demo.md). Use the same tab for reviewer role changes or when resuming after refresh. The progress contains only step and request references. **Advanced Dashboard** opens the full workspace and supports independent reviewer sessions in separate browser profiles.

## Workspace

- **Overview** shows authorized payments by current state for the selected reservation dates, settled amount, open alerts, activity, and a score distribution that separates stored ML reports from manual or historical assessments.
- **Accounts** lists owned synthetic accounts and shows projected settled, reserved and available balances. An account administrator can specify an opening amount in INR.
- **Payments** filters by payment or account ID, status, direction, sender, date and sort order. For a cross-bank payment, enter an existing receiver account ID from the opposite bank. The sender’s available balance is a projection. Fabric revalidates it at reservation time.
- A successful write can be committed while the projection catches up. An unknown response offers a reconciliation action that repeats the identical request and key. Keep that view open while reconciling. If leaving it, record the identifiers and inspect the ledger before attempting a new write.

## Investigation and audit

- **Money Flow Explorer** plots directed, individually settled transfers. Select an account to inspect a one-, two- or three-hop neighborhood within the visible graph. The account and date filters limit the queried set. Use the transfer list when navigating by keyboard. The payment-specific route applies the reservation cutoff and shows a participant-visible subset of endpoint edges. The ML worker uses its complete authorized context independently.
- **Fraud Alerts** shows internal simulated compliance holds with the original hold transaction and later resolution. A high risk score is a model observation. Open the linked payment for current report verification.
- **Review Queue** lists indexed holds. Approve or reject with a reason code and explicit confirmation. One approval leaves funds reserved. Use another authenticated bank reviewer for the second approval. Either participating bank can reject an open hold.
- **Ledger Explorer** searches indexed valid events by block, record or transaction ID. From a payment, verify the canonical bytes against the read-back Fabric hash. The tamper check alters a temporary copy in the browser.
- **ML Analytics** uses the local Phase 4A artifacts and identifies model results as synthetic holdout observations. **System Health** shows independent observations and labels missing or stale service data.

On compact screens, open navigation with the header menu. The theme control supports system, light and dark. The color preference is the only dashboard value placed in local storage.
