# Ranking system

How the ranking page turns a demo into a tier for every player.

| | |
|---|---|
| **Version** | v1, built 2026-11-29, last changed 2026-12-07 |
| **Code** | `js/rank-engine.js` (every number below is in the tables `W` and `BANDS` at the top) |
| **Page** | `ranking.html` with `js/ranking.js` |

> Keep this file in sync when the scoring changes.

## Contents

1. [The idea in short](#1-the-idea-in-short)
2. [Who gets ranked](#2-who-gets-ranked)
3. [Marked parts](#3-marked-parts)
4. [Fails and saves](#4-fails-and-saves)
5. [What a fail costs](#5-what-a-fail-costs)
6. [Skips](#6-skips)
7. [What a save is worth](#7-what-a-save-is-worth)
8. [First clears](#8-first-clears)
9. [From events to a score](#9-from-events-to-a-score)
10. [From score to tier and rating](#10-from-score-to-tier-and-rating)
11. [Gates: safety rules against harsh labels](#11-gates-safety-rules-against-harsh-labels)
12. [What the card shows](#12-what-the-card-shows)
13. [How positions are measured](#13-how-positions-are-measured)
14. [Not considered yet](#14-not-considered-yet)
15. [Change log](#15-change-log)

---

## 1. The idea in short

Every **fail costs** the team time and every **save gives** time back, both measured in seconds of team time.

Where it happens matters most. Inside a part you marked as **Hard part** or **Do-or-die**, fails cost more and saves are worth more.

Each player gets a **score per minute** played. The score picks a tier. Then safety rules (the **gates**) can move a player one tier back toward Solid when the evidence isn't strong enough.

```
fails, saves, clears  →  score per minute  →  tier  →  gates  →  final tier + rating
```

---

## 2. Who gets ranked

- Only players who were in the recording for **at least 50%** of its length. Late joiners, spectators and passers-by are left out.
- Players are grouped by their **DDNet team**. Players without a team form one group. Only groups of 2 or more are ranked.
- With several teams, the page shows one tab per team. Teams never affect each other's scores.

---

## 3. Marked parts

This is step 1 on the page.

- The map is split into **6 × 6 tile areas**, the same as the heatmap.
- Each area is one of:

  | Level | Mark | Fail cost | Save value |
  |---|---|---|---|
  | 0 | not marked | × 1 | × 1 |
  | 1 | **Hard part** | × 2.5 | × 3 |
  | 2 | **Do-or-die** | × 5 | × 12 |

- Neighbouring areas with the same mark form one **part**, which matters for [first clears](#8-first-clears).
- Marks are saved in the browser per map (map name + map file size) and reused for every demo of that map.
- **Dashed outlines are only suggestions.** They show areas where a fail was never saved or where someone dropped 10+ tiles while frozen. They don't affect the score until you mark them.

---

## 4. Fails and saves

**Fail:** a freeze longer than **1 second** (50 ticks). Deep freeze counts too. A freeze that only continues one from before spectating doesn't count again.

**Save:** the same rule as the statistics page:
- the freeze lasted over 1 s,
- the saved player then stays alive **2 s** without failing again,
- only the earliest save of a freeze counts.

Saves come from the analyzer's save detection (hammer, a hook held about 3 s in total, updown).

---

## 5. What a fail costs

The cost is taken off the player who failed.

### Formula

```
base = 3
     + 0.4  × seconds frozen         (counted up to 8 s)
     + 0.4  × tiles dropped          (own drop only, minus the first 10 tiles)
     + 0.15 × tiles to the helper    (whoever saved them, or the nearest teammate)
     + 3    × every full 5 s of time dead

cost = base × danger × 1.5           (× 1.3 more for a bad react)
```

| Part | What it means |
|---|---|
| **Base 3** | Every fail costs something, however small. |
| **Seconds frozen** | Capped at 8 s. In a hard part a long freeze mostly measures how long the rescue took, and the rescue is already scored on the saver's side. |
| **Own drop** | How far they fell on their own after freezing, until they first come to rest (staying inside half a tile for 15 ticks, e.g. landing or being caught by a hook). **The first 10 tiles are free.** Being dragged or dropped further down afterwards is someone else's doing and costs nothing. Moving up counts as 0. |
| **Drop near a teammate** | The drop part counts **half** when a teammate was close where they landed, at about the same height: at most 15 tiles to the side and 4 tiles up or down. |
| **Tiles to the helper** | Distance at the moment of the fail to the player who saved them. If nobody saved them, the nearest teammate. |
| **Danger** | × 1 not marked, × 2.5 Hard part, × 5 Do-or-die. It uses the higher of the area where they froze and the area where the freeze ended, so dropping into a marked part counts. |
| **× 1.5** | A fail weighs 1.5 times a save of the same size (kyube: "if you wouldn't have failed it'd be better"). |
| **× 1.3 bad react** | The fail starts within 5 s after the player's previous freeze was saved. |

### Time dead

How long someone stays frozen shows how fatal the fail was.

- The **team median freeze** is the median of all the team's fails in this demo (the "Median" on the statistics page).
- Time dead starts counting at **2 × the team median**. Every **full 5 s** beyond that adds **3** to the base, at most 12 steps (60 s).
- **Outside marked parts**, a second only counts while **no living teammate is within 10 tiles** with a clear line (no wall between). In a skip the team is right there waiting its turn. When someone fails in the back, the time until a rescuer gets there counts.
- **Inside marked parts every second counts**, so a crucial fail is never missed.

> **Example:** team median 6 s, so time dead starts at 12 s. Frozen 20 s = 8 s beyond = 1 step = +3. Frozen 60 s = 48 s beyond = 9 steps = +27 (before danger and × 1.5).

### Worked example

A fail, frozen 6 s, dropped 20 tiles, saver 12 tiles away, not marked, nobody near where they landed:

| | |
|---|---|
| base | 3 + 2.4 + 0.4 × (20 − 10) + 1.8 = **11.2** |
| cost | 11.2 × 1 × 1.5 = **16.8** |
| same fail in a Do-or-die part | 11.2 × 5 × 1.5 = **84** |
| landed next to a teammate | base = 3 + 2.4 + 2 + 1.8 = **9.2** |

---

## 6. Skips

A **skip** is a deliberate freeze next to a teammate, so they can carry you past a part. A fail that looks like a skip costs only the minimum:

```
skip cost = 3 × danger × 1.5
```

No seconds, drop, distance, time dead or bad-react × 1.3. A skip never counts as a costly fail, and **the saver gets full credit for the save.**

### The kinds of skip

| Kind | Card text | What it looks like | Team size |
|---|---|---|---|
| **Jump-in** | *jumped in towards X* | Jumping into the freeze towards a teammate | any |
| **Jump-in with a drop** | *jumped in towards X* | The same, then falling a bit | any |
| **Drop skip** | *let themselves drop to X* | Waiting at a ledge, then letting yourself fall to a teammate below | any |
| **Jumping down** | *jumped down to X* | Jumping or running straight down onto a teammate | 2 or 3 only |
| **In a skip chain** | *…, in a skip chain* | A jump-in or drop skip that only passes the looser limits of a skip chain | 3 or more |

#### Jump-in

All of these must be true:
- the own drop is **1 tile at most**,
- a living teammate is **within 12 tiles** at the moment of the freeze, with no wall between,
- the player was **moving towards** that teammate as they froze (within about 37°),
- **0.5 s later** the frozen player is still flying towards them, at least **2 tiles closer**.

#### Jump-in with a drop

The same as a jump-in, but for **any drop** and with the teammate up to **15 tiles** away. After a fall of **10+ tiles** the player must land **within 9 tiles** of that teammate, and the teammate must **stay put**: move at most 8 tiles in the 3 s after the freeze. Overshooting, falling past them, or a teammate walking off is a failed move (buse Neferios 1:37, Ring of Gores #16161D 1:15:00).

#### Drop skip

All of these must be true:
- the player **stood almost still** (within 3.6 tiles) for the 2.6 s before, i.e. was waiting at the ledge,
- **no jump** in the last 0.5 s and **no aimed hook** (a hook that flies or misses) in the last **0.55 s**. Idly hooking the ceiling while waiting is fine.
- not moving up at the freeze,
- an own fall of **4+ tiles**,
- landing **within 15 tiles** of a teammate who is alive at that moment, with no wall between,
- that teammate was **at least 2 tiles below** the player when they froze. Dropping next to someone at your own height is no drop to them (buse ProTaco 3:11).

#### Jumping down to a teammate

Only in teams of **2 or 3**. In bigger teams somebody is nearly always below you, so landing next to someone says little: in Ring of Gores this rule was right only 1 time in 6.

All of these must be true:
- an own fall of **10+ tiles**,
- the way from the freeze to the landing points **straight at a living teammate** (within about 18°),
- the player covered **at least 40%** of the distance to them,
- landing **within 12 tiles** of them, with a clear line to them at the landing or in the 2 s after (a saver often steps around a ledge first),
- **no teleport or respawn** in the 3 s before,
- **not climbing**: rose less than 5 tiles in the last second. Falling back from a climb is a failed attempt.

#### Skip chains

In teams of 3+, skips come in chains (kyube, 36_5 buse): **everyone skips to the same player** (buse 1:06 – 1:22, all to Hoℓy Bibℓe), or **the one just pulled out becomes the next one skipped to** (buse 2:24 – 2:33). A fail is part of a chain when the player who saved it:
- also saved **someone else who froze within 7 s** of it, or
- was **saved themselves** in the 7 s before (or is still frozen and gets out within 1 s after).

Then the jump-in and drop-skip checks run once more, **against that saver only**, with looser limits:
- heading their way within about **60°** (instead of 45°),
- **1 tile closer** 0.5 s later (instead of 2),
- for a drop skip, standing within **4 tiles** (instead of 3).

Chains alone are a weak sign: in buse 27 of 42 real fails also sit in one, in Ring of Gores 44% of all fails. That's why a chain only loosens the limits and never makes a skip by itself. On its own a fail never counts as a skip back to the teammate who saved you 5 s before.

### Never a skip

- **A teammate who has no tee** (dead or spectating) never counts as alive. The demo stops showing a tee that dies or goes to spectate, while one that is just out of the recording player's view also disappears: so a teammate counts as gone when they vanish within 20 tiles of the frozen player, who is still shown (Ring of Gores 45:53, ProTaco had gone to spectate).

- **Freezing again within 5 s of being saved, towards the teammate who just saved you** (teams of 3+). That's a failed attempt, not a skip back to your own saver (Ring of Gores, Neferios 25:21). In a duo the saver is the only one to skip to, so there it still counts (Ephemeral 6:05).
- **A teammate behind a wall** never counts as close. A straight line between the two tees may not cross a solid or unhookable tile (Ring of Gores, Neferios 21:16).

### Tested on

kyube's labelled skips and fails from Ring of Gores, 069, Exorcism, Ephemeral, 36_5 buse and the Square of Gores 2 practice demo. Known misses: a skip without any movement towards the teammate (069 5:24), and skips to a dummy that wasn't in the run for half its length.

---

## 7. What a save is worth

The value goes to the player who saved.

```
value = ( 2
        + 0.3 × seconds the victim was frozen
        + 0.3 × tiles between saver and victim )
        × danger
        × 2 for a clutch
```

| Part | What it means |
|---|---|
| **Tiles between them** | When the victim froze, or after the last teleport of either of them. |
| **Danger** | × 1 not marked, × 3 Hard part, × 12 Do-or-die. The higher of the fail's level and the area where the victim was at the moment of the save. |
| **× 2 clutch** | The saver was the **last one alive** (everyone else frozen). Only in teams of 3+. In duos one player is always "last" when the other fails, so Last never counts there. |

> **Example:** victim frozen 8 s, saver 15 tiles away, Do-or-die part: (2 + 2.4 + 4.5) × 12 = **106.8**

---

## 8. First clears

A bonus for marked parts only.

- For every marked part, the **first player to reach the map just beyond it** gets **+10** (Hard part) or **+30** (Do-or-die).
- "Beyond" is an area within 2 areas of the part that the team reached for the first time after it had been in every area of the part.
- No bonus if that player failed inside the part in the 15 s before.
- Known weakness: on maps that loop back past a part, this can credit the wrong moment.

---

## 9. From events to a score

Events are split in two kinds:

| Kind | What | How it counts |
|---|---|---|
| **Big** | Anything inside a marked part, plus first clears | Exactly as it is |
| **Ordinary** | Fails and saves outside marked parts | Compared with the team, because on a hard map everyone fails a lot |

```
minutes        = time the player was in the recording (at least 1)
ordinary rate  = (ordinary saves − ordinary fail costs) / minutes
par            = the team's average ordinary rate

SCORE          = (ordinary rate − par) + big events / minutes
```

With no marks at all, a team's scores always average 0, so the ranking is relative to the team. **Marked parts make it absolute:** a whole team can rank high through big plays.

"Gave" and "cost" on the card are the plain totals of all positive and all negative events, before the team comparison.

---

## 10. From score to tier and rating

| Score per minute | Tier | Sub-tiers |
|---|---|---|
| 30 or more | **Carry** (if the gates pass) | none |
| 8 to 30 | **Impact** | low / mid / high |
| −25 to 8 | **Solid** | low / mid / high |
| below −25 | **Underperforming** (if the gates pass) | low / mid / high |
| below −45 | **Deadweight** (if the gates pass) | none |

**Low / mid / high** is the third of its band the score sits in. For the open ends, Carry uses 30 to 60 and Deadweight uses −72 to −45.

These limits were tuned on kyube's hand rankings of Ephemeral, Exorcism and 069 (`tools/rank-check.js`). They aren't final.

### Rating

One number for the whole scale, so two players in the same tier can be compared. Every step is 100:

| Tier | Rating |
|---|---|
| Deadweight | 0 – 99 |
| Underperforming | 100 – 399 (low / mid / high = one 100 each) |
| Solid | 400 – 699 |
| Impact | 700 – 999 |
| Carry | 1000 – 1099 |

Rating = start of the player's tier + where the score sits inside that tier's band. It follows the tier **after** the gates, so a player held at Solid by a gate shows at most 699.

### Distance to the next tier

Under the scale, each card says how far the tiers above and below are, counted in this run's **typical save** and **typical fail**: the median ordinary save and fail of the whole team, outside marked parts.

One ordinary event of value *v* moves the score by:

```
v / minutes × (1 − 1 / team size)
```

That's because ordinary events are compared with the team's average; in a duo, half of each event is "lost" to the average.

- Counts are exact up to 10, then rounded to 5s, then to 10s. Over 150 says "far off".
- When the score is already past the edge but a gate holds the player back, it says **"score is already there"**.
- A tier with gates also lists what else it needs.
- A save in a Hard part counts 3 ×, in a Do-or-die part 12 ×, so far fewer of those are needed.

---

## 11. Gates: safety rules against harsh labels

If any rule of a tier fails, the player moves **one tier toward Solid**, and the card says which rule failed ("Not Carry: …").

**Stable** means the score is calculated again with the fail weight at 1.2 and at 1.8 instead of 1.5, and the tier comes out the same both times.

A **costly fail** is a fail inside a marked part that cost 15+ points. A **big play** is a save or first clear worth 15+ points.

| Tier | Needs |
|---|---|
| **Carry** | **All of:** in the run 10+ minutes · 3+ big plays · best score in the team, at least 2 ahead of the next · stable · score of 8+ (Impact level) in **both** halves of the run |
| **Impact** | **2 of these 4:** made saves and gave 8+ points per minute · a clutch or first clear · no costly fail · score of 24+. **And** stable as Impact or Carry. |
| **Solid** | No gates. Everyone not clearly above or below is Solid. |
| **Underperforming** | 2+ costly fails (many cheap fails alone never are enough) · stable as Underperforming or Deadweight |
| **Deadweight** | **All of:** in the run 10+ minutes · 3+ costly fails · gave less than a quarter of what they cost · stable · score below −25 in **both** halves of the run |

---

## 12. What the card shows

- **Tier**, low / mid / high place, and the **rating**.
- **The scale** from Deadweight to Carry with a marker where the player is, and the distance to the tier above and below.
- Gave / cost totals, fails, saves, first clears, clutches. Hover the line for the score per minute.
- **What decided it:** the 3 events with the largest points, good or bad, each with its time and a replay button (starts 2 s before).
- **Gate notes**, if a gate moved the player.
- **All moments:** every scored event.

### Labels in the moment texts

| Text | Meaning |
|---|---|
| *in a hard part* / *in a do-or-die part* | the marked level used |
| *dropped N tiles* | own drop of 10+ tiles |
| *(landed near X)* | the drop counted half |
| *right after being saved* | the bad-react × 1.3 |
| *frozen N s* | freeze of 10+ s |
| *frozen N s (team median M s)* | time dead counted |
| *looks like a skip (jumped in towards X)* | jump-in, with or without a drop |
| *looks like a skip (let themselves drop to X)* | drop skip |
| *looks like a skip (jumped down to X)* | jumping down to a teammate |
| *looks like a skip (…, in a skip chain)* | found with the looser skip-chain limits |
| *from N tiles away* | save from 12+ tiles away |
| *as the last one alive* | clutch × 2 |

---

## 13. How positions are measured

**Predicted positions.** The server doesn't send every tee's position every tick. It sends position and speed at one tick, and sends again only when the tee does something the game wouldn't predict (or every 3 s). So a falling frozen tee can stay unchanged in the demo for seconds while it really falls 25 tiles.

Like the game client, the analyzer runs DDNet's physics forward from the last update: gravity, friction, walking direction, walls and a hook held on a wall (`js/core-predict.js`). The whole analyzer uses it: statistics, saves, heatmap, fun stats and the ranking. Checked against the next update from the server, 99% of positions are within 0.3 tiles (before, they were off by up to 9). A hook on another player isn't followed.

**Teleporters.** If the frozen player or the helper is teleported during the freeze, the drop and the distance are measured from where they landed, not from where they froze. A teleport is any jump of more than 3 tiles per tick between two position samples, since nobody moves that fast by playing.

**Kills.** A freeze that ends with the team being killed ends with a jump to the spawn. Then the freeze is measured up to the sample just before that jump, so the way to the spawn isn't counted as a drop. At the last sample of a freeze, when samples are missing for more than 10 ticks (the tee was dead for a moment), a jump also counts if it's longer than the tee's last speed plus twice gravity could carry it, plus 4 tiles.

---

## 14. Not considered yet

- **Waiting at a good spot and decision making** leave no trace in a demo. Missing stats never push anyone down, but such play can be underrated.
- **How hard a save was** beyond the marked level. An easy and a heroic Do-or-die save score the same.
- **Fails shorter than 1 s**, and saves the analyzer's detection misses.
- **Players outside the recorder's view.** Client demos only show nearby tees, which matters for very big teams.

---

## 15. Change log

| Date | Change |
|---|---|
| 2026-11-29 | v1 built. "Dangerous" renamed to "Hard part". |
| 2026-12-01 | Saves follow the analyzer's rule (the saved player must survive 2 s). Before, a save counted even if the player failed again right away. |
| 2026-12-01 | **Teleport fix:** distances and drops are measured after the last teleport. Before, a player frozen far away and teleported next to the saver counted as "saved from 150 tiles away". |
| 2026-12-01 | **Kill fix:** a freeze that ends with a team kill is measured up to the moment before the respawn. Before, the way to the spawn counted as a drop (80s, RitterRIP 21:25: "dropped 50 tiles", really about 5). |
| 2026-12-02 | **Drops (kyube):** the first 10 tiles cost nothing, and the rest counts half when a teammate was close at about the same height. The missing-samples jump rule now only applies at the end of a freeze; in the middle it hid real drops (Ephemeral 2:19, brick, 25 tiles). |
| 2026-12-02 | **Own drop only (kyube):** measured until the frozen player first comes to rest. Being dragged or dropped down afterwards costs nothing. |
| 2026-12-02 | **Predicted positions** between server updates, like the game client. Before, a falling tee could look like it stood still and then jumped (Ephemeral 2:19). The whole analyzer uses them; hammer saves are matched better (Exorcism 4:57). |
| 2026-12-02 | **Time dead (kyube):** every full 5 s beyond 2 × the team median costs 3 more (at most 12 steps). Outside marked parts it only counts while no living teammate is within 10 tiles. |
| 2026-12-02 | **Skip detection** (kyube's tell: you jump into the freeze towards your teammate). A skip only costs the base. |
| 2026-12-04 | **Drop skips (kyube):** waiting at a ledge, then letting yourself drop to a living teammate below. The tracker now records jumps and aimed hooks. |
| 2026-12-04 | **Wall check (kyube):** a teammate only counts as close when no solid wall is between the two players. |
| 2026-12-04 | **Not a skip:** freezing within 5 s of a save towards your own saver (teams of 3+; Ring of Gores, Neferios 25:21). |
| 2026-12-04 | Cards show the **distance to the next tier**, in typical saves and fails. |
| 2026-12-04 | **One scale** from Deadweight to Carry with low / mid / high steps (Carry and Deadweight are one step), and a **rating** (0 – 1099) to compare players. |
| 2026-12-07 | **Two more skip kinds** from kyube's practice demo (Square of Gores 2, all 6 skips found, no false ones): jump-ins with a drop, and jumping down to a teammate (teams of 2 or 3 only). |
| 2026-12-07 | **Drop skips** after kyube's Ring of Gores 1:07 – 1:08 skip chain: standing still means within 3 tiles (was 2.5), and the aimed-hook window is 0.55 s (was 0.8 s). ProTaco 1:08:56 is a skip after all. |
| 2026-12-07 | This file moved from `ranking system.txt` to Markdown. |
| 2026-12-07 | **Precision** (kyube: a skip shown as a fail is a small loss, a fail shown as a skip a big one): jump-ins with a 10+ tile fall must land within 7 tiles of the teammate, drop skips need the teammate 2+ tiles below, skip chains look 7 s around a save (was 10 s). Removes all 3 fails that showed as skips (buse 1:37, 3:11, Ring of Gores 1:15:00); all 40 confirmed skips that were found are still found. Ring of Gores 161 -> 140 skips. |
| 2026-12-07 | **Tuned on kyube's Ring of Gores borderline labels** (20 more): jump-ins need a teammate within 12 tiles (was 10) and heading within about 37° (was 45°); drop skips allow 3.6 tiles of movement while waiting (was 3); jump-ins with a 10+ tile fall may land 9 tiles away (was 7) if the teammate stays put. Dead or spectating teammates no longer count as alive. On all labels: fails shown as skips 4 -> 3, skips missed 18 -> 14; calibration unchanged. |
| 2026-12-07 | **Skip chains** (kyube, 36_5 buse): when the saver is a chain's hub or was just saved, the skip checks run against them with looser limits. Teams of 3+. Buse: 2 more labelled skips found (7:18, 8:26); Ring of Gores: 32 more skips, all 7 that kyube checked are right. Duos and calibration unchanged. |
