# RouteX

RouteX plans and simulates last-mile deliveries. A warehouse manager uploads a CSV of destinations and package weights. Riders choose a vehicle, review nearby batches that fit its capacity, and accept or reject a suggestion. After every package gets a first attempt, RouteX plans a new route from the rider’s current position for any customer who needs another visit.

[Run locally](#run-locally) · [Workflow diagram](docs/workflow.svg) · [Match deliveries](#match-deliveries) · [Try a reattempt round](#try-a-reattempt-round) · [Compare routes](#try-the-simulation) · [Inject an event](#replan-a-trip-in-progress) · [Explore the solver](#how-the-solver-works) · [Run the tests](#tests-and-benchmarks)

![RouteX showing the van, completed stops and live estimates during Auto Compare](docs/preview.png)

The bundled map covers part of Indiranagar and Domlur in Bengaluru, India. The [React and Leaflet frontend](src/main.tsx) and [Node.js and Express backend](server.ts) share [TypeScript definitions](shared.ts). A [C++17 solver](cpp/solver.cpp) computes road paths and visit order locally. Once installed, RouteX needs no map API key or internet connection.

## Run locally

Install Node.js 22.13+ with built-in SQLite (tested on Node 24), npm and a C++17 compiler. Use Apple's command line tools on macOS, g++ on Linux or MinGW-w64 on Windows. The compiler defaults to `c++`. Set `CXX` to the compiler executable if needed.

```sh
git clone https://github.com/prataparyan/RouteX.git
cd RouteX
npm ci
npm start
```

Open [localhost:4220](http://localhost:4220). The browser stores the draft, rider profiles and theme. SQLite stores the shared delivery pool. Route calculations run on the bundled local Express server. Export the original stops CSV to keep a backup.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Compile C++ and use the Vite development server with Express |
| `npm run typecheck` | Check the frontend, backend, scripts and tests in strict TypeScript mode |
| `npm test` | Type-check the project, compile the solver and run all tests, including batch matching, handovers and reattempt rounds |
| `npm run benchmark` | Measure the supplied route and 15 seeded permutations |
| `npm run build` | Type-check the project, build the native solver and bundle the production UI |
| `npm run serve` | Serve an existing build |

Vite reloads client changes during development. Node runs the server and scripts directly from TypeScript using its built-in type stripping. Restart after editing C++ or server files. Set PORT to change the port. The default binding is loopback.

## Match deliveries

1. Choose **Warehouse manager → Import CSV → Import packages**. A valid weighted CSV immediately opens a shared pool. To try the bundled 100 kg sample, choose **Use displayed packages** on the initial screen. The manager never needs to select a rider.
2. Open **Delivery partner → Select vehicle**. Enter a rider name, choose a vehicle, check its available capacity in kg and select **Find my batch**. A motorcycle with 50 kg free gets five nearby packages weighing 50 kg on a fresh sample pool.
3. Review the proposed stops, road distance, ETA and weight. **Reject** skips that exact combination for this rider in this tab. Other riders can still claim those packages. **Review rejected batches** resets the list when alternatives run out. **Accept batch** reserves the entire group. Until departure, **Release batch** puts those packages back.
4. Use **Switch rider → New rider** to try another vehicle against the remaining pool. Open a second tab to keep the warehouse dashboard visible. Availability and handovers refresh automatically.
5. Choose **Start deliveries** to follow the optimized route. Every address opens a handover prompt, even at 120×. Closing it leaves the vehicle stationary and the clock running. Use **Confirm delivery** to reopen it.
6. The delivery dashboard shows pending packages, retries and parcels to return. Select that row to see attempt history. The warehouse manager can open **Batch activity** or select an individual package to inspect attempts, timestamps and reasons.

![Nearby motorcycle batch with capacity, route and accept or reject controls](docs/matching.png)

### Delivery outcomes and optimized reattempts

| Action | What happens |
| --- | --- |
| **Delivered** | The rider unloads this parcel, the warehouse delivery count increases and mileage updates. |
| **Reattempt later** | The parcel stays on board for the next round. Each package gets one visit per round and up to three attempts overall. |
| **Not delivered** | Choose a failure reason. The parcel stays on board and changes to **Return pending** until warehouse handover. |

![Delivery actions with a running trip clock, arrival time and remaining load](docs/handover.png)

RouteX completes each round before starting any retries. Deferred packages show **Next round**. Their first-in, first-out (FIFO) order gives a provisional estimate. At the last handover, the [round planner](src/rounds.ts) computes a new route from the rider’s current stop. It keeps the completed path, customer waits, fuel already spent and remaining load.

The C++ solver runs Dijkstra on the directed road network, tests nearest neighbour and 2-opt, then uses exact Held–Karp optimization for up to 12 deferred packages. Larger sets use the heuristic. The solver accounts for the depot return when required, road closures and simulated traffic. If the rider defers the last package and others are waiting, RouteX schedules a different package first. Two parcels at one address still receive separate prompts.

### Try a reattempt round

1. Start with the fresh sample pool. Accept the five-package **Motorcycle** batch with 50 kg available. Keep clear traffic, 22 km/h and the return to the hub enabled.
2. Choose **Optimized** for a preview or **Start deliveries** for a saved trip. Select **Reattempt later** at 80 Feet Road, Indiranagar East and CMH Road. Select **Delivered** at Defence Colony and Double Road.
3. After Double Road, review the next three stops. Both plans start at the rider’s current location and finish at Indiranagar hub.

| Plan | Stops in visit order | Distance | Estimated drive time |
| --- | --- | ---: | ---: |
| FIFO | 80 Feet Road → Indiranagar East → CMH Road | 5.94 km | 16m 13s |
| Optimized | CMH Road → Indiranagar East → 80 Feet Road | 5.62 km | 15m 19s |

This example saves **327 m (5.5%) and about 54 seconds** using unrounded distances. The comparison excludes handover time. Other batches can produce a tie, and congestion can make a longer route faster.

Select **Start reattempt round** to continue, or close the review to inspect the map and reopen it from the dashboard. The clock counts real seconds during review and restores the selected playback speed when driving resumes. Round three is the final round.

![Retry round showing the FIFO comparison and optimized order](docs/reattempts.png)

### Trip clock, returns and report

The clock uses simulated driving time plus elapsed wall time at each stop. At a handover, a second of waiting adds one second to the trip, regardless of playback speed. Distance and fuel stay fixed. Upcoming ETAs reflect the time spent waiting and use the configured average for future stops. Driving resumes at the selected speed. The initial estimate and Auto Compare use the average per drop.

Blue pins mark pending deliveries, orange pins mark retries, green pins mark deliveries and red pins mark returns. Failed packages require a warehouse visit even on a one-way route. **Confirm warehouse return** clears the remaining load and changes those packages to **Returned**. Returned parcels stay separate from delivered and available packages. A one-way trip without failures ends after the final delivery.

The **Trip report** separates driving time, customer waiting and route review. Each round shows distance travelled, estimated fuel, elapsed time and successful handovers. **Planned vs FIFO** compares the two plans at the start of that round. The rider may travel a different distance if another round starts before the return to the hub. Expand a package to see its attempt history or select **Find another batch** for a new trip.

<details>
<summary>View a three-round report with four deliveries and one warehouse return</summary>

![Trip report showing deliveries, attempts, waiting time and results by round](docs/round-report.png)

</details>

Reloading the same tab restores the trip clock, current round, review or handover. The browser keeps playback checkpoints and simulated outcomes in session storage. SQLite stores the accepted batch, recorded visits, failure reasons, round plans, retry legs and warehouse return. A failed save leaves the current package pending. Duplicate or stale submissions cannot advance another visit.

### How matching works

The [matcher](src/matching.ts) removes claimed and delivered rows. Each eligible delivery is tried as a centre. The matcher visits neighbours within 1.5 km of the centre in increasing straight-line distance and adds whole packages that still fit. It skips oversized packages and uses the CSV row index to distinguish repeated names and coordinates.

For each distinct package set, the score combines capacity use (55%), share of eligible stops (30%) and compactness (15%). Compactness falls linearly from one to zero as the farthest included stop approaches the radius. These are adjustable heuristic choices. The existing road solver then finds the driving path and stop order for the suggested batch. The radius measures proximity between delivery addresses, independent of rider GPS.

For preset vehicles, available capacity may be set below the preset limit. A custom vehicle requires a rider-declared available capacity and has no preset ceiling. Packages that fit no vehicle stay available. Each rider profile can hold one unfinished batch at a time.

![Warehouse view of two riders and the remaining pool](docs/warehouse.png)

### Shared state and reservations

The [pool API](pool.ts) serves the current manifest at `GET /api/pool`. Posting a publish, accept, release, start, confirm or `beginRound` operation updates a SQLite snapshot. Acceptance recalculates eligible groups inside a write transaction. If two riders request overlapping packages, one reservation wins and the other receives HTTP 409. Previewing and rejecting do not reserve any rows. Completion updates survive server restarts.

The local server stores one pool in `routex.sqlite` next to the project. Set `ROUTEX_DB` to choose a different database file. The warehouse can replace a pool only once all reservations are released or completed. Replacement clears its outstanding packages and history. Legacy browser assignments remain separate from the shared pool.

This is a local demonstration. Rider profiles are browser-based and the role switcher has no account authentication. Use the same browser profile to resume an accepted batch. Keep the server on loopback and avoid clearing browser storage during a run.

### Package CSV

Use a header followed by one depot row with zero weight and up to 50 delivery rows. Each delivery row represents a package with its own positive weight in kilograms, to the nearest gram. Multiple rows can share a location. The total weight must fit on the selected vehicle at departure.

```csv
name,lat,lng,weight_kg
Indiranagar hub,12.97065,77.6326,0
12th Main,12.97016,77.6465,20
CMH Road,12.9785,77.6353,5
```

[Download the full 100 kg sample](public/stops.csv). When there is no active pool, legacy files with only `name,lat,lng` open as drafts. Enter missing weights before publishing. Invalid rows leave the last usable draft in place.

### Vehicle and fuel model

These values are simulation presets. Use measured mileage and check the actual vehicle rating before planning a load.

| Vehicle | Base km/L | Package limit | No penalty through | Mileage loss per extra 5 kg |
| --- | ---: | ---: | ---: | ---: |
| Scooter | 60 | 30 kg | 10 kg | 5% |
| Motorcycle | 50 | 50 kg | 20 kg | 3% |
| Petrol car | 20 | 200 kg | 75 kg | 2% |
| Diesel car | 25 | 250 kg | 100 kg | 2% |
| Delivery van | 15 | 500 kg | 75 kg | 1.25% |
| Mini truck | 10 | 1,000 kg | 250 kg | 0.75% |
| Custom | Enter mileage | Rider-declared | Enter threshold | Enter percentage |

The [vehicle model](src/manifest.ts) multiplies base mileage by condition, traffic efficiency and a compounding load factor. Excellent, good, average and poor condition retain 100%, 95%, 85% and 75% of base mileage respectively.

| Traffic | Speed retained | Mileage retained |
| --- | ---: | ---: |
| Clear | 100% | 100% |
| Moderate | 70% | 85% |
| Heavy | 40% | 65% |
| Severe | 15% | 45% |
| Blocked | Road removed | Reroute |

Each full 5 kg above the threshold adds one penalty step. The sample van leaves with five steps, giving 15 × 0.9875⁵ ≈ 14.09 km/L in clear traffic. After unloading 15 kg at Domlur it has two steps left. For each road segment RouteX divides kilometres by that segment’s effective km/L, adds the litres and multiplies by the fuel price. It charges no fuel during stops or repairs. Fuel estimates do not affect stop order.

## Try the simulation

1. After accepting the full sample with a delivery van, choose **Original** or **Optimized** to play that order immediately. **Start simulation** plays the selected order. Both interactive previews offer the same three delivery actions as a saved trip. Preview choices stay in this tab and leave warehouse records unchanged.
2. Set the playback speed to **120×** and click **Auto Compare** to watch both sample trips in about one minute. Auto Compare is an unattended benchmark and skips handover prompts. You can pause, resume, restart or change the playback speed at any point. The 1×, 10×, 30×, 60× and 120× settings change only how fast the simulation plays. Restart during Auto Compare starts the pair again.
3. Watch the van follow the road vertices. Grey lines show travelled roads. Green markers indicate completed deliveries. The dashboard tracks simulated time, distance, fuel use, cost and the next stop. It sits below the map on narrow screens.
4. Finish both runs in either order to see the comparison. With the default sample, the original trip is 18.63 km and the optimized trip is 8.21 km. The Auto Compare estimates below include eight three-minute handovers and a return to the hub. Manual runs reflect your own waits and reattempts.

| Sample round trip | Original | Optimized |
| --- | ---: | ---: |
| Distance | 18.63 km | 8.21 km |
| Estimated duration | 1h 14m 49s | 46m 24s |
| Fuel used | 1.25 L | 0.55 L |
| Estimated fuel cost | ₹127.64 | ₹56.40 |

The sample uses the delivery van in excellent condition with clear traffic, 22 km/h, 15 km/L base mileage and ₹102 per litre. Both runs use the same settings. The optimized route saves **55.9% of the distance** for this particular stop order.

<details>
<summary>View the final comparison in dark mode</summary>

![Completed simulations with the original and optimized totals](docs/comparison.png)

</details>

## Replan a trip in progress

1. Start **Optimized** with the sample stops. After three deliveries, click **Inject event** on the simulation dashboard.
2. Select **Prioritize a customer**, choose **Double Road** and click **Apply event**. An exclamation mark identifies the urgent stop on the map.
3. Open **Event history** to see each change in order, most recent first. The dashboard also shows the cumulative change in trip time.

In the run below, Double Road moved from **09:42 to 09:25**. Serving that customer 17 minutes sooner added **10 minutes and 7 seconds** to the full trip. The result depends on where the van is when the request arrives.

![Priority request with the updated customer ETA and completed stops](docs/rerouting.png)

| Event | Effect on the simulation |
| --- | --- |
| Prioritize a customer | Send the driver to an existing pending stop next. The newest request goes first, followed by earlier urgent requests. |
| Add urgent delivery | Enter a weight and destination. The pickup happens at the current position if the vehicle has room. Earlier fuel use stays fixed. |
| Cancel delivery | Skip a pending stop. The package stays on board until the vehicle returns to the depot. |
| Block a road | Close the selected upcoming section in both directions. Red dashes mark the closure. |
| Introduce traffic | Increase congestion on an upcoming section. The worse of local and background traffic applies once. The solver can choose a faster detour. |
| Vehicle breakdown | Hold the van for 1–180 simulated minutes. The clock advances while distance and fuel stay constant. |

For a closure or traffic event, choose an upcoming road from the list or select **Choose on map** and click a highlighted section. You can apply several events in one run. A closed section stays closed for the rest of that run.

<details>
<summary>View the event picker and history for a trip with several changes</summary>

![The six event options in RouteX](docs/events.png)

![Event history showing successive trip time and distance changes](docs/history.png)

</details>

The event picker pauses the clock. It opens during playback or while the van is paused. Wait for an active repair to finish before injecting another event. Applying an event preserves the running or paused state. A moving van finishes its current road segment before changing direction. A driver handing over a package finishes that delivery first. If a closure makes the required connections unreachable, RouteX rejects the change and keeps the previous route.

Events last for the current simulation. Applying one exits Auto Compare because the two runs would have different conditions. Choose **End events** or restart to restore the saved plan. Itinerary and GeoJSON exports reflect the active route. The original stops CSV preserves the saved input.

## Customize the plan

- Before opening the pool, use **Trip settings** under **Packages** for departure time, base speed, minutes per drop and depot return. The rider can adjust speed, fuel price, mileage, condition and traffic in **Vehicle settings** before accepting a batch.
- In the warehouse draft, reorder deliveries with the arrows. Choose **Add stop** and click a road on the map, or select a stop to edit or remove it. You can also import a CSV or restore the sample with the reset button.
- Select **Compare algorithms** to inspect the greedy, 2-opt and exact distances. Export an itinerary, GeoJSON for a mapping tool or the original stop list.
- Use the moon or sun button to switch between light mode and a black background with charcoal panels and grey streets. The theme persists across reloads.

The [simulation](src/simulation.ts) interpolates between actual road vertices using cumulative great-circle distances scaled to each solver leg. Driving time uses the configured average speed. Delivery time is added at each drop, with no fuel charged while stationary. Playback speed only changes how fast the simulated clock advances. The van represents an estimate without a live GPS feed.

## Data and assumptions

[stops.csv](public/stops.csv) has name, lat, lng and weight_kg columns. Row one is the depot. Remaining rows are delivery stops in the input order. The example names and destinations are illustrative. The street geometry comes from OpenStreetMap.

Coordinates are snapped to a vertex in the largest strongly connected part of the directed street graph. The UI displays the snap distance when you edit a stop. Points outside the area or farther than 250 m from a connected vertex are rejected. Two deliveries can share a road vertex. Each has a separate handover.

Traffic and breakdowns are simulated. RouteX has no live traffic or GPS feed and omits turn restrictions, some access rules and the final walk from a road vertex to an address. Time and fuel figures are estimates based on the editable settings. Use it for comparing plans. Verify actual driving directions separately.

## How the solver works

1. [Network preparation](network.ts) builds a directed adjacency list using road segment lengths and one-way flags. Kosaraju's algorithm identifies mutually reachable nodes. The included network has 4,017 vertices, 3,554 in the largest such component, and 8,387 directed edges.
2. The [C++ solver](cpp/solver.cpp) runs Dijkstra from each requested stop, keeping predecessor trees for drawing the shortest legs. With k locations the graph phase takes O(k (V + E) log V) time and O(kV + E) memory.
3. Nearest neighbour chooses the closest remaining delivery. Two-opt reverses candidate subsequences from both the input order and the greedy order. Because the matrix can be asymmetric, a reversal may alter every internal arc. Each pass evaluates full path costs in O(k³) time. There are at most 80 improving passes per starting order. The solver keeps the cheaper feasible result. For reattempts, the first-stop rule applies only to the optimized order so the FIFO comparison stays intact.
4. For up to 12 deliveries, Held–Karp dynamic programming finds an exact minimum for the computed distance matrix in O(n² 2ⁿ) time and O(n 2ⁿ) memory, where n excludes the depot. Larger trips use the heuristic without an optimality guarantee. Both approaches support an optional return leg.

### How live replanning works

The [dispatch logic](src/dispatch.ts) retains the completed route and the portion leading to the next usable junction. Only pending stops, the current junction, the original depot, priority count and road changes go to the server. Each request builds its own road weights. The C++ solver visits the urgent stops in the requested order, then optimizes the remaining visits with the original depot as the optional finish. The exact solver applies when at most 12 stops remain free to reorder. With traffic enabled, the objective is estimated driving time, so the fastest route may be longer.

The [timeline](src/simulation.ts) tracks cumulative travel cost separately from physical distance. Congestion lowers speed and fuel efficiency on the affected section. Distance still uses the physical road lengths. Breakdowns add repair time while the vehicle stays still.

### API

`POST /api/route` accepts one depot and up to 50 delivery locations. The response contains original and optimized orders, distance in metres, legs with vertex IDs, snapped nodes, greedy and 2-opt distances and an exact flag. Vertex IDs index the points array in [streets.json](public/streets.json).

```json
{
  "loop": true,
  "stops": [
    {"name":"Hub","lat":12.97065,"lng":77.6326},
    {"name":"Drop 1","lat":12.97016,"lng":77.6465}
  ]
}
```

For a live update, include an optional `dispatch` object with `origin` (a connected graph vertex), `priority` (number of mandatory first deliveries), and `disruptions` (objects with a road index and a `kind` of `block` or `traffic`). An optional `avoidFirst` excludes one stop index from the first position when there are at least two deliveries and no priority prefix. It leaves the original order available for benchmarking. Use `background` for trip traffic and `level` on a traffic disruption for `Moderate`, `Heavy` or `Severe` congestion. The first stop is still the depot. A live response adds `rerouted: true` and per-edge physical metres, travel weights and optional fuel factors. The route legs cover the remaining journey. The client joins them to the preserved trip history.

## Tests and benchmarks

Run `npm test` for the automated tests and `npm run benchmark` to reproduce the sample and seeded trials. The [GitHub Actions workflow](.github/workflows/check.yml) runs the test suite and production build on pushes and pull requests.

The [round tests](test/rounds.test.ts) cover exact and heuristic reattempts, different start and depot vertices, restart timing, payload and per-round totals. The [handover tests](test/handover.test.ts) cover high-speed playback, same-address packages, pending stops on reload, real-time waits at 120×, unsuccessful handovers, depot returns and preview isolation. The [matching and pool tests](test/pool.test.ts) verify nearby grouping, multiple riders, duplicate destinations, capacity enforcement, concurrent claims, stale visit rejection, reattempt round transitions, mandatory warehouse returns, release, second trips and restart recovery. The [manifest tests](test/manifest.test.ts) cover CSV validation, assignment isolation, vehicle limits, load changes, order enforcement, congestion and fuel across pickups and cancellations. The [dispatch tests](test/dispatch.test.ts) check rerouting mid-segment and during handovers, repeated urgent requests, blocked roads, repairs and recovery from unreachable destinations. The [simulation tests](test/simulation.test.ts) check distance interpolation, service stops, repeated coordinates, playback controls, comparison order and consistent totals at all five speeds. The [routing tests](test/routing.test.ts) check visits, one-way edge direction, the optional depot return, disconnected input handling, duplicate coordinates, the 12-delivery threshold and a 50-delivery case. They compare the exact algorithm with exhaustive permutations on small asymmetric graphs. The [HTTP test](test/api.test.ts) checks malformed requests and verifies that a round trip starts and ends at the depot.

With the included eight delivery points, the sample input order produces a 55.9% distance reduction. Across 15 seeded permutations of those same points the median reduction is 43.6%. This measures sensitivity to visit order on one local network. It cannot establish savings across a fleet. Benchmark timings include snapping, native process startup, graph transfer and decoding.

## Replacing the map

Use [Overpass Turbo](https://overpass-turbo.eu/) to export raw Overpass JSON with node IDs, tags and geometry. Replace the bounding box with another neighbourhood and keep the southern, western, northern and eastern limits in that order.

```text
[out:json][timeout:35][bbox:12.960,77.628,12.985,77.655];
(way[highway];way[leisure=park];way[natural=water];);
out geom;
```

Back up the original files. Build the new extract, replace public/stops.csv with stops inside those bounds, then restart the project.

```sh
npm run map -- map.json 12.960 77.628 12.985 77.655
npm start
```

Use a neighbourhood of comparable size, up to 60,000 vertices. The bundled extract adds display-only district names by hand. Regenerated maps use the street names present in the source. Adjust the zoom limits in [StreetMap](src/StreetMap.tsx) for larger areas.

## Map attribution

Street and park data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The derived database public/streets.json is distributed under that license. It was extracted on 17 December 2026 via the Overpass API, filtered to a compact local road graph, and annotated with neighbourhood labels. The map draws local vectors using [Leaflet](https://leafletjs.com/).
