# Architecture
- Reconcile streaks and automatic weekly freezes through syncUserStreak with compare-and-set writes to existing user_streaks columns; this prevents duplicate counting across devices without schema changes.
- Keep the legacy freeze_count and recovery availability columns synchronized in database setup so existing timer completion and its sanitizer remain unchanged.
- External-database setup SQL is user-applied; never apply it to the unrelated managed Cloud database.
- Keep last_active_day as the latest covered local date (completion or freeze) and freeze_count as its calendar-week balance; this tracks weekly resets without adding columns.