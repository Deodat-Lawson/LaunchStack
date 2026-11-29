---
"@launchstack/pipelines": patch
---

The distribution pipeline's fit check after research no longer sends email
addresses or phone numbers to the chat model. `enrichCandidate` asks the fit
judge about each researched company with the company's name and listing
description, the dossier's summary, its risks and up to 20 evidence claims.
With the keyless site reader those claims are sentences from the company's own
website, and they carry its mailboxes and sometimes a phone number. Each of
those texts now passes through `withoutContactDetails` (new, in
`distribution/redact.ts`) before it is joined and cut to length: an email
address becomes `[email]` and a phone number `[phone]`.

What is stored and shown is unchanged: the dossier, its contact channels, the
evidence and the published profile still hold every address and number. No
other call changes.

A phone number is told from the other numbers in a text. Digits are a phone
number when the text says so (a `+` country code, or "tel", "mobil", "fax" in
front of them), or when there are eight or more of them, written the way
phone numbers are, and they do not read as something else. Years, dates,
opening hours, amounts (a currency, a percent sign, thousands in threes),
a street number beside a postcode, and numbers the text calls a registration,
VAT or customs number ("Org.nr.", "MVA", "KvK", "Company No.", "HS") stay. A
number that could be either goes: a bare nine digits in threes is how Spanish,
Portuguese, Polish and Czech phone numbers are written, and also a Norwegian
organisation number with nothing beside it to say so. Not caught: a local
number of fewer than eight digits with no label and no country code, digits
glued to letters, and an address or number spelled out in words.
