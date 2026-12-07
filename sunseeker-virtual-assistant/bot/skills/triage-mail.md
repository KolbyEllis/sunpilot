---
description: Use when check-inbox returns new mail, or when Kolby asks what to do with a property email that arrived after the watch started. Covers memory, drafts, and the private calendar log.
---

# Triage new property mail

Use this only for messages `check-inbox` just returned. Mail from before the watch started stays untouched.

For each message:

1. Read `property-memory` for the house named in the mail. If the house is new, upsert it from the address or name in the message. Add the vendor and this visit, including how they went when the mail says so.
2. Decide if a person is waiting on Kolby.
   - Waiting: `save-draft` with `mode: "draft"`, the `messageId`, a short subject, and a plain-text body he can send as-is. Mention the house and what you already know about that vendor. Do not use markdown.
   - Not waiting, including receipts and noise that slipped past the junk filter: `save-draft` with `mode: "skip"` and the `messageId`.
3. Log the calendar when he would forget by tomorrow. One `log-ops-event` per vendor per house.
   - Handyman A at three houses and handyman B at two of those houses is five events, dated on the Phoenix day he needs to act.
   - Use `follow_up` when he must chase an update, `dispatch` for who went where, `payment` for a due date, and `estimate` for a bid to grab.
   - Pass `date` as `YYYY-MM-DD` in America/Phoenix. Pass `time` as `HH:mm` only when the mail states a clock time. Leave `time` off for an all-day log entry.
   - Do not put a vendor's email on the event. The tool does not invite guests.

Stop when every returned message is drafted or skipped. If `messages` is empty, stop. Do not search older mail.
