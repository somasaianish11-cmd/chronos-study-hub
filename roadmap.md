# Recovery updates
- [x] Add atomic recovery logging and available-count updates in external-database setup SQL and connect the claim action.
- [x] Keep recovery visible at zero with seven-day countdown and history.
- [x] Test recovery rules and UI states (13 tests passed; build OK).
- [ ] Apply setup to the external database (blocked: no managed access to that database).
- [ ] Verify a signed-in recovery end-to-end (blocked: external database setup and authenticated access unavailable).

# Homework and Dashboard verification
- [x] Run final checks: 8 focused tests, production build, and type check passed.
- [x] Verify both pages in the browser using isolated sample responses: local-date cutoff, upcoming alert, active count, empty states, and manual-only deletion passed. No live rows were changed.
- [x] Confirm implementation was saved in commit `bad7344` (Filtered homework by due date).
# Weekly streak and recovery
- [ ] Replace missed-day increments with automatic, capped freezes and local-day counting.
- [ ] Connect activity completion and streak displays to the shared rule, without schema changes.
- [ ] Test Free/Pro caps, local-day duplicates, weekly boundaries, concurrency, and UI states.
- [ ] Verify in the browser and commit.
- [ ] Confirm calendar week versus rolling seven days (awaiting user choice; Monday reset used provisionally).
