# Known issues and limits

The app is deployed at https://loan.lskelvin.site. It was deployed before the checks below were done.

## Deployment: what is unchecked

1. **Password hashing is barely measured.** A wrong-password sign-in on the deployed Worker answered correctly, so one hash runs there. CPU time was not read, and under load it may not fit the free plan ([data model](data-model.md#sign-in-and-passwords)). If it does not fit, the owner has to choose again.
2. **Request CPU time is unmeasured.** The lender's Home, the loan lists and the admin totals work out every active loan on each request ([cost](calculation-engine.md#cost-of-the-admin-totals)). Daily row-read limits are also unchecked.
3. **`dist/` holds a copy of the secret.** `npm run build` and `npm run preview` copy `.dev.vars` into `dist/loan_app/`. Do not share or upload `dist/`, and delete it when you are done.
4. **Legal duties are unchecked** (disclosure to borrowers, limits on interest, fees and penalties, data privacy). The app's limits are not legal limits ([loan rules](loan-rules.md)).

## While a local server runs: the database is open without sign-in

The development tool includes a "Local Explorer" at `/cdn-cgi/local/explorer` that exposes the local database **without sign-in**. A request with a foreign `Origin` or `Host` was refused and the server listens on localhost only, but anyone who can use this computer can reach the data while a server runs.

- Do not start a server with `--host`.
- Stop the server when you are not using it.
- To turn the explorer off, set `X_LOCAL_EXPLORER=false` when you start the app. In PowerShell: `$env:X_LOCAL_EXPLORER='false'; npm run dev`. In a POSIX shell: `X_LOCAL_EXPLORER=false npm run dev`. Checked: under `npm run dev` the database listing answers 404 instead of 200. Under `npm run preview` it answers 200 with the app's own page instead of the database data, so the explorer is off there too.

## Open minor issues

| Where | What happens |
| --- | --- |
| Settings, Sign in, Change password | A field's error stays after you correct it, until the next save or submit. |
| Settings | Retyping a saved value in another form, such as `3.5` for `3.50`, counts as a change, so leaving asks to discard. |
| Password reset (admin or lender) | If the same account is reset twice at the same moment, both show a temporary password but only the last one works. Reset again if one fails. |

## Limits of the protection

See [data model, "Limits of this protection"](data-model.md#limits-of-this-protection). In short: an admin can reset a lender's password and then sign in as that lender (logged, and the lender sees when it was last reset), and a lender can do the same with a borrower's password.

## Not tested

- The full journeys of each role on the deployed site.
- Password hashing time and request CPU time on a real Worker.
- Two writes arriving at truly the same moment on remote D1.
- Screen readers, browsers other than Microsoft Edge (headless), and real phones. The 390 px width was emulated.
- Node 22.12, the stated minimum. The final check used Node 26.12.0 on Windows.
- Waiting out the 15 minute lock and the 12 hour session (unit tests cover them).
- There are no automated browser or component tests. Screen behaviour was checked by hand and with throwaway scripts.
