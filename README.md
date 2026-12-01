# DDNet Demo Analyzer

A small tool to analyze DDNet `.demo` files.

Drop a demo into the page and it shows some stats about the run, like player fails, freeze times, survival times and where people spent most of their time on the map.

Everything runs locally in the browser. The demo file isn't uploaded anywhere.

## Running

You need to serve the folder over HTTP. Opening `index.html` directly won't work because of browser restrictions.

```bash
python serve.py 8000
```

Then open [http://localhost:8000](http://localhost:8000) and drop a `.demo` file onto the page.

## Features

- **Fails:** Counts freezes longer than the threshold you set. Shows fails and total freeze time per player, split by team. You can click a player to see their individual fails.
- **Heatmap:** Shows where players spent their time on the map. Also marks areas where the team got stuck the most.
- **Survival time:** Shows how long each player stayed alive.
- **Saves:** Tracks who saved whom during the run.
- **Replay:** You can play the demo directly on the page using the DDNet client. The client is around 51 MB and only needs to be downloaded once.
- **Fun stats:** A separate page with double jumps and emotes per player

## Structure

It's just a static HTML/CSS/JS project
