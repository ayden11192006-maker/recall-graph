# Third-party notices

recall-graph itself is MIT-licensed (see LICENSE). The interactive map (`recall serve`, `recall viz`) bundles the following third-party software into the generated HTML page.

## d3 v7.9.0

https://d3js.org · ISC License. The bundled `d3.min.js` includes the d3 modules (ISC), `internmap` (ISC), `delaunator` (ISC) and `robust-predicates` (Unlicense).

```
Copyright 2010-2023 Mike Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

## Other npm dependencies

The rest of d3's dependency tree (`commander`, `iconv-lite`, `rw`, `safer-buffer`) is installed but not bundled into the map. Their licenses are MIT, MIT, BSD-3-Clause and MIT respectively.

## Fonts

None bundled. The map uses your system fonts, and uses Geist / Geist Mono only if you have them installed.
