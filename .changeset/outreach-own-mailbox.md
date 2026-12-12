---
"@launchstack/pipelines": patch
---

Outreach writes only to a prospect's own, quoted mailbox.

- `chooseOutreachMailbox` (new export `distribution/outreach-mailbox`)
  accepts an address only on the organisation's own domain or a subdomain,
  quoted verbatim in evidence the channel cites.
- The dossier grounding step keeps an email address, phone number or
  decision maker's name only if a quote its row cites contains it.
- `emailsInOtherCampaigns` lets drafting skip addresses another campaign has
  sent to or still holds for sending.
