# Project overview — DDNet Demo Analyzer

The DDNet Demo Analyzer is a small website that reads a DDNet `.demo` file and
tells you how the run inside it actually went. You drop the recording onto the
page, and it works out who failed the most and for how long, where the team kept
getting stuck, who survived the longest, and who rescued whom along the way. It
can also play the demo back in the real DDNet client, right next to the numbers,
so you can watch the moment a particular fail happened. Everything happens
inside your own browser: the file is read locally, never uploaded, and never
sent anywhere.

It is deliberately plain technology — plain HTML, CSS and JavaScript with no
framework, no build step and no dependencies. That means there is nothing to
install and nothing to compile; you can copy the folder onto any static host and
it simply works. It also means the page stays fast and predictable, because
there is no toolchain between the source and what the browser runs.

## Using it

To try it locally, double-click `serve.bat` and open http://localhost:8000,
then drop a `.demo` file onto the page. Opening `index.html` directly from disk
will not work, because browsers refuse to start the background thread the parser
needs when the page is loaded from `file://` — the small `serve.py` exists purely
to serve the folder over HTTP and to send two headers the replay player requires.
A few sample recordings live in `Examples/`, and `069 best attempt.demo` is a
small one that loads quickly if you just want to see the thing run.

Once a demo is analysed, the page shows a summary strip with the basics — map
name, recording date, analysed length, player count and total saves — followed
by the real content.

## What the analyzer shows

The heart of the tool is the fail table. A "fail" here simply means a period of
freeze longer than a number you choose; the default is one second, and you can
also decide whether deep freeze counts. Because the analyzer records every
freeze exactly as it happened rather than pre-deciding what counts, moving that
threshold re-draws the whole page instantly without touching the file again. The
table itself lists each player's fails, saves, longest and total time in freeze,
and — because averages lie — the median time per fail, so one absurdly long
stuck moment cannot distort the picture. There is also a "last" column for the
times a player was the only one still standing, which is usually the number
people argue about. Everything sorts by clicking its header, players are grouped
by team, and clicking a name opens a detail view: a timeline of their freezes
across the whole demo, a chart of the moments they were last not frozen, and a
list of every individual fail with a button that jumps the replay player to that
exact moment.

Below that sits a time-alive table — longest continuous survival, median time
between freezes and total time alive per player — with the same kind of
click-through timeline for anyone you want to inspect more closely.

The heatmap, headed "Where the team struggled", draws the map that is embedded
in the demo and layers it with either frozen time or time spent, aggregated into
3×3, 6×6 or 12×12 tile areas and isolatable to a single player. You can zoom and
pan it freely, and next to it a ranked chokepoint table lists the spots where
the team lost the most time; hovering outlines the area on the map and clicking
zooms straight to it. This is usually where a run's real problem becomes
obvious — the same corner, over and over.

The last serious section is "Who saved whom", which credits each player with the
rescues they performed. The analyzer recognises three ways a save happens in
DDNet: hammering someone free, holding them with hook long enough for them to
thaw, and the updown technique of repeatedly re-grabbing a frozen teammate's
hook. Each rescue is only counted if the person actually survived afterwards, by
the same threshold you set for fails.

## Watching the replay

The demo can be played back in the real DDNet client — the same WebAssembly
build the official `ddnet.org/watch` page uses — either as an overlay on the
statistics or in a separate tab so the numbers stay visible while you watch. The
client is about 51 MB, but it is downloaded only the first time you press play
and reused afterwards. It is handed the demo locally through `postMessage`, so
even the playback keeps everything on your machine.

## The fun page

A link in the sidebar leads to `fun.html`, a second page for statistics that are
more amusing than useful. It currently counts double jumps — air jumps only, the
first jump off the ground does not qualify — and emotes, in a matrix of all
sixteen emote types per player with icons and sortable columns. Analyzing a demo
on the main page carries the fun results across, so you never have to drop the
file twice, and the same works coming back the other way.

## Themes

Both pages share a design picker in the sidebar offering four looks: Frost, the
built-in dark style, plus Paper, a light editorial one, Terminal, a brutalist
monospace take, and Raven, a purple gradient after ravenkog.com. The chosen
design is written to the page's root element before anything paints, so there is
never a flash of the wrong look, and your choice is remembered and carried
between the two pages.

## How it is built

All of the heavy work happens in a background thread (`js/worker.js`) so the
page never freezes, even on a 165 MB recording. The demo file is a flip-book of
game state: a short header, an embedded copy of the map, and then a stream of
chunks holding snapshots and server messages, each compressed with Huffman
coding. The game runs at 50 ticks per second, so every duration in the code is
counted in ticks and converted to seconds only for display.

What makes the code easy to extend is that the file is parsed exactly once, and
each statistic is a small independent collector listening to that same stream.
Freeze runs, save candidates, team membership, the per-player heat grid, jumps
and emotes are all gathered during the single pass, and the UI merely renders
what they return. Adding a new statistic means writing one collector and one
renderer without ever touching the parser.

Two principles shape the whole design. The first is to collect everything and
decide later: the collectors record raw facts, and what actually counts as a
fail or a successful save is decided at render time from the sliders, which is
exactly why those controls feel instant. The second is to only claim what the
recording could genuinely see. A demo contains what the recording player
received, so a freeze that was never visible is not counted, and some emotes
may be missing when spam protection withheld them; where a counter truly cannot
work — say a server that does not send jump data — the page says "unavailable"
rather than showing a misleading zero.

Two details of DDNet's encoding are worth knowing about, because both caused
real bugs before they were understood. Numbers inside messages are encoded with
DDNet's own variable-length scheme rather than the standard one, and getting it
wrong only shows up for values of 64 and above, which silently corrupted team
numbers. And the game allows 128 player slots rather than the vanilla 64, so
anything assuming the smaller count quietly drops people from big rooms. Team
membership, incidentally, is not in the snapshots at all — it arrives as a
separate server message listing a team per slot, and the most recent state wins.

## The replay client

The player in `client/` boots the official DDNet WebAssembly build and drives it
through the console callbacks that build exports: opening a demo, executing
console commands, and reporting demo position and loading progress. The stats
page embeds it in an iframe, or opens it in its own tab, and keeps it alive
between demos so that neither reopening it nor analysing another file pays for
the download or the boot again. Because the threaded WebAssembly build needs a
`SharedArrayBuffer`, the page must be cross-origin isolated — `serve.py` sends
the two headers that require, and `coi-serviceworker.js` does the same from a
service worker when the site is hosted somewhere that cannot set them.

## Practical notes

Nothing about this project phones home: there are no analytics, no network
calls and no telemetry of any kind, and both pages carry a Content-Security-
Policy that only allows the site's own files to load. The statistics reflect
what the recording client saw, so two recordings of the same run can differ if
they were made from different points of view — the footer says as much. The
project is not affiliated with DDNet; the replay player uses the DDNet client
under the zlib licence with its game assets under CC BY-SA 3.0, both credited in
the page footer.

`features.txt` holds the working checklist of ideas and fixed bugs, including
some features that are planned but not built yet — a playstyle analyzer that
would compare many replays from one player and describe how they tend to play is
the next big idea on it.
