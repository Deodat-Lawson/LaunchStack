---
"@launchstack/pipelines": patch
---

A Prospects run files a company under the area its own listing names.

- On a segment with two areas in one country (Oslo and Bergen, say) every
  company was filed under the first: `pickTerritory` took the first of the
  run's areas in the company's country. A company in Bergen was then asked
  about as "in Oslo?" by the fit check after research, which turns away a
  company placed elsewhere; its score gave 0 of 20 for area and carried the
  flag "outside the segment's area"; and its research looked for places
  around Oslo.
- `territoryOfListing` (`./locate`) now picks the area. The listing's country
  and city decide when they say; when they do not, a city or region of the
  run's that the company's name or description names does (a company found by
  another area's search has its own city in its description and nowhere else).
  A city goes before the whole country around it, fields before words, and
  among equals the first area in the run's order.
- A listing that names none of the run's areas is filed as before: the first
  area in its country, else the first. That filing says nothing about where
  the company is, so the fit check after research then names every area of
  the run, the question the listings were asked, where it named that one area
  (`listingPlacesIn` decides). The same goes for a relationship with no area
  (it named the segment's areas, also on a run over part of them) and for a
  lead an earlier run filed under an area its listing does not name.
- `researchVerdictKey` takes the areas that check named (`territories`) in
  place of the relationship's one area (`territory`), and `enrichCandidate`
  works them out once for the check and for the key. A verdict on "any area of
  the run" for the run's one kind of buyer is the run's own question, so it is
  kept under the run's key, yes or no.

A lead that an earlier run filed keeps its area: a run leaves an existing
relationship as it is. No schema change.
