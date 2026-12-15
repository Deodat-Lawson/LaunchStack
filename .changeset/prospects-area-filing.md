---
"@launchstack/pipelines": patch
---

A Prospects run files a company under the area its own listing names, and the
fit check after research asks about every area of the run.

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
  among equals the first area in the run's order. A listing that names none of
  the run's areas is filed as before: the first area in its country, else the
  first. The area a company is filed under gives it its area score and is where
  research looks for its places.
- The fit check after research names every area of the run, as the look at the
  listings does, whatever area the company is filed under: research may place
  it in another of them, a listing may name none, and a lead keeps the area an
  earlier run gave it. It still asks about the one kind of buyer the company
  was filed as.
- `researchVerdictKey` takes the areas that check named (`territories`) in
  place of the relationship's one area (`territory`); `enrichCandidate` works
  them out once, for the check and for the key. On a run for one kind of buyer
  the check after research asks the run's own question, so its verdict, yes or
  no, is kept under the run's key and the next run starts from it. On a run for
  several kinds a no stays under the narrower question's key.

A lead that an earlier run filed keeps its area: a run leaves an existing
relationship as it is. No schema change.
