# RouteX

RouteX plans and simulates last-mile deliveries on Bengaluru streets. A warehouse manager uploads a CSV of destinations and package weights. RouteX matches nearby packages to available riders, prioritizes vehicles that can carry a whole batch and plans multiple trips when needed. Each rider can accept or reject an exclusive offer.

During a trip, riders can report traffic, avoid a blocked road or stop for repairs. The warehouse dashboard tracks incidents and progress. Once every package gets a first attempt, RouteX optimizes the next round of visits from the rider’s current position.

[Run locally](#run-locally) · [Workflow diagram](docs/workflow.svg) · [Match deliveries](#match-deliveries) · [Fleet dispatch](#fleet-dispatch) · [Plan multiple trips](#plan-multiple-trips) · [Customer priority](#customer-priority) · [Report an issue](#report-an-issue) · [Try a reattempt round](#try-a-reattempt-round) · [Compare routes](#try-the-simulation) · [Inject an event](#replan-a-trip-in-progress) · [Explore the solver](#how-the-solver-works) · [Run the tests](#tests-and-benchmarks)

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
2. Open **Delivery partner → Select vehicle**. Enter a rider name, choose a vehicle, check its available capacity in kg and select **Find my batch**. This puts the rider online. If this is the only rider on a fresh sample pool, a motorcycle with 50 kg free gets five nearby packages weighing 50 kg.
3. Review the proposed stops, road distance, ETA and weight before the offer expires. **Reject** skips that exact combination for this rider while they stay online. Other eligible riders can still claim those packages. **Review rejected batches** resets the list when alternatives run out. **Accept batch** reserves the entire group. Until departure, **Release batch** puts those packages back.
4. Use **Switch rider → New rider** to try another vehicle against the remaining pool. Open a second tab to keep the warehouse dashboard visible. Availability and handovers refresh automatically.
5. Choose **Start deliveries** to follow the optimized route. Every address opens a handover prompt, even at 120×. Closing it leaves the vehicle stationary and the clock running. Use **Confirm delivery** to reopen it.
6. The delivery dashboard shows pending packages, retries and parcels to return. Select that row to see attempt history. The warehouse manager can open **Batch activity** or select an individual package to inspect attempts, timestamps and reasons.

![Exclusive batch offer with a delivery route, load and countdown](docs/matching.png)

### Fleet dispatch

Try the [two-rider sample CSV](public/two-riders.csv) in a fresh warehouse pool. It contains three 10 kg parcels in Domlur and one 50 kg parcel in Indiranagar East.

1. Open **Warehouse manager → Dispatch overview** after importing the CSV. Keep this screen visible in a separate tab if possible.
2. In the rider view, choose a motorcycle with 50 kg free. Before accepting, use **Switch rider → New rider** and check in a scooter with 30 kg free.
3. Both batches can go out together. The motorcycle gets the 50 kg parcel. The scooter gets the three Domlur parcels. Each rider can accept or reject independently.
4. In the warehouse, watch the countdown change to **Reserved** when a rider accepts, then **On route** after departure. The dashboard also lists waiting riders, paused profiles and unoffered groups. Managers do not assign riders.

![Warehouse dispatch showing separate scooter and motorcycle offers](docs/dispatch.png)

**Decisions and timeouts.** Riders get 45 real seconds per offer. The timer turns orange with 10 seconds left. Opening the multi-trip planner, refreshing, switching profiles or receiving a heartbeat leaves the deadline unchanged. A rejection frees the offer immediately. Expiry skips that exact batch for this rider and triggers fresh matching. An eligible standby rider can then receive their own decision window. If no eligible full-load rider remains, RouteX can suggest smaller loads.

Two consecutive unanswered offers pause the rider. Select **Ready for deliveries** to return. A deliberate rejection or acceptance clears the miss count. Losing an offer because the fleet changed does not count as a miss. When there is only one possible batch, an unanswered offer stays skipped until manual review or a new availability session. The offer clock ends on acceptance. Trip playback and customer waiting time run separately.

To change the defaults, set `ROUTEX_OFFER_SECONDS`, `ROUTEX_WARNING_SECONDS` and `ROUTEX_MISSED_OFFERS` before starting the server. For a short demo use `ROUTEX_OFFER_SECONDS=15 npm start`. Existing offers retain their stored deadlines.

### One-trip priority

RouteX checks **available capacity ≥ batch weight** for each group of nearby packages. The declared space matters. A 500 kg van with only 80 kg free cannot take a 100 kg batch. Only online riders who have no unfinished batch, can receive every parcel and have not declined the group count toward this decision.

Try two riders with the bundled sample.

1. Select a **Motorcycle** with **35 kg** free and open **Plan multiple trips**. Leave the plan unaccepted.
2. In a second tab, use a different rider profile and select a **Delivery van** with exactly **100 kg** free. Choose **Find my batch**. The van receives all eight packages as one offer. The motorcycle sees **One-trip priority** when it returns to matching.
3. Choose **Reject** or **Go offline** on the van. Once the last eligible rider declines, times out or becomes unavailable, the motorcycle can accept a smaller batch or reopen the multi-trip plan. Returning online never takes packages away from a rider who already accepted them.

Switching profiles keeps checked-in riders online. A saved profile alone does not count. Use **Go offline** to stop receiving offers immediately. The browser renews availability every 20 seconds. If the tab closes or loses connection, availability expires 90 seconds after the last renewal.

![A motorcycle rider can see that a van has enough space for the whole batch](docs/one-trip-priority.png)

### Customer priority

An accepted batch has a fixed package list. In **Start deliveries**, optionally choose an existing customer to visit first. During a saved run, select **Prioritize a customer**, choose a later delivery in the current round and tap **Deliver next**. The rider records a request received from a customer. There is no external messaging service.

The [priority planner](src/priority.ts) keeps the travelled path, load and fuel already used. It finishes the current road segment or handover, visits the latest priority customer, honours earlier pending requests, then optimizes the remaining stops. A deferred parcel must wait until its retry round. Open **Priority history** to check the previous and revised arrival estimates, distance and trip time changes. Simulation events stay separate from saved requests.

![A customer priority request during a saved trip](docs/priority.png)

**New arrivals at the warehouse.** When a batch is reserved or on the road, **Warehouse manager → Import CSV → Add to pool** appends packages for other riders. Include the same depot coordinates and only the new rows. The pool can contain up to 50 packages total. Every row represents a separate parcel, even at the same address. Profiles with unfinished batches at intake stay ineligible for those new parcels for the rest of this pool. Another eligible rider can accept them in a separate batch. If no rider is available, they wait in the pool.

### Report an issue

Choose **Start deliveries → Start optimized route**. On the road, open **Report an issue** below the customer priority action. Opening the menu pauses movement so you can inspect the route. The same controls work during reattempts and the drive back to the warehouse.

| Rider action | Effect on the saved trip |
| --- | --- |
| **Road blocked** | Choose a section from the list or tap a highlighted road with **Choose on map**. RouteX marks it in red, excludes both directions and optimizes pending visits from the next legal junction. **Reopen** removes the closure. |
| **Traffic conditions** | Apply congestion to one upcoming section or the remaining trip. RouteX updates speed, estimated mileage and arrival times. The heavier local or trip-wide traffic level wins. Choose **Clear** for a single road to remove its local report. Choose **Remaining trip → Clear** to remove all traffic while keeping closures in place. |
| **Vehicle condition** | Adjust mileage for the remaining distance. Changes begin at the current odometer reading, including partway along a street. |
| **Vehicle breakdown** | Stop immediately. Trip and repair clocks run at **1×**, even at 120× playback. Distance, fuel, cost, position and load stay fixed. Closing the dialog, switching views or refreshing leaves the repair active. Select the vehicle condition after repair and click **Ready to continue** to resume at the previous playback speed. |

Road changes apply only to the reporting rider’s batch. The [incident handler](incidents.ts) checks ownership, visit and route version before accepting a change. It preserves completed visits, priority requests, pending retries, carried weight and fuel already used. If a closure cuts off a destination, RouteX continues with reachable stops and keeps the inaccessible parcel on board. **Manage road closures → Reopen** restores access and recomputes the route. A blocked address never counts as an attempt.

Open **Incident impact** for the trip log. In **Warehouse manager → Dispatch overview**, expand a rider under **Trip incidents** to see progress, changes and repair time. **Batch activity** retains incident history after completion. The trip report compares the departure plan with the finished trip, including time spent at handovers and in repairs. Speeds, arrivals and fuel are simulated estimates.

<details>
<summary>See an active reroute, a repair and the warehouse view</summary>

![A rider avoiding a blocked road during heavy traffic](docs/incident-route.png)

![Repair in progress with a live trip clock and vehicle condition selector](docs/incident-repair.png)

![Warehouse dispatch showing the rider under repair](docs/incident-dispatch.png)

</details>

### Plan multiple trips

1. Start with the sample pool and only one rider online. Choose **Motorcycle** and set available capacity to **35 kg**. Choose **Find my batch → Plan multiple trips**.
2. Expand a trip to see its road map, package weights, stop order and fuel estimate. Return to the plan to compare the combined distance, time and fuel cost. The vehicle comparison uses the smallest preset that can carry the entire load, with the same speed, traffic, condition and price per litre. It illustrates a single route across all addresses. The matching radius still applies when reserving a batch.
3. Select **Accept trip 1**. RouteX reserves just that batch. Other riders can claim any of the remaining eligible packages. Each intermediate trip returns to the warehouse. The final trip follows the warehouse return setting.
4. Complete the deliveries and confirm warehouse return. **Review remaining trips** recalculates the plan from the packages still available to you. After two completed trips, the report includes combined totals for this rider in the current pool. Older trips saved without totals are omitted.

| Sample with eight packages weighing 100 kg | Trips | Driving distance |
| --- | ---: | ---: |
| Accept the highest-ranked batch each time | 4 | 16.77 km |
| Plan trips together | 3 | 14.20 km |

This example saves one trip and 2.57 km (15.3%) with clear traffic, successful first attempts and a return to the hub after every trip. At 50 kg, both strategies take two trips and 11.15 km. Estimates include the configured time per drop and exclude warehouse loading delays.

![Multi-trip plan comparing routes and vehicle capacity](docs/multi-trip.png)

The [planner](planner.ts) first minimizes trip count, then total road distance. It keeps each package intact and applies the same 1.5 km neighbourhood rule as batch matching. Parcels heavier than the available capacity remain in the pool. The C++ solver supplies a directed distance matrix using Dijkstra. For up to 12 eligible packages, Held–Karp computes the cost of each feasible subset, then a second dynamic program partitions those subsets into trips. Its time bound is O(3ⁿ + n² 2ⁿ) after shortest paths. For larger sets, best-fit decreasing and the existing matcher seed a bounded search with relocations and swaps. The planner compares its candidate against sequential matching using actual road routes. The interface labels these results as heuristic.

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

The saved trip clock combines simulated driving time with elapsed wall time at stops, during round reviews and during repairs. At a handover, a second of waiting adds one second to the trip, regardless of playback speed. Distance and fuel stay fixed. Upcoming ETAs reflect the time spent waiting and use the configured average for future stops. Driving resumes at the selected speed. The initial estimate and Auto Compare use the average per drop.

Blue pins mark pending deliveries, orange pins mark retries, green pins mark deliveries and red pins mark returns. Failed packages require a warehouse visit even on a one-way route. **Confirm warehouse return** clears the remaining load and changes those packages to **Returned**. Returned parcels stay separate from delivered and available packages. A one-way trip without failures ends after the final delivery.

The **Trip report** separates driving time, customer waiting, route review and repair time. Each round shows distance travelled, estimated fuel, elapsed time and successful handovers. **Planned vs FIFO** compares the two plans at the start of that round. The rider may travel a different distance if another round starts before the return to the hub. Expand a package to see its attempt history or select **Find another batch** for a new trip.

<details>
<summary>View a three-round report with four deliveries and one warehouse return</summary>

![Trip report showing deliveries, attempts, waiting time and results by round](docs/round-report.png)

</details>

Reloading the same tab restores the trip clock, current round, review or handover. The browser keeps playback checkpoints and simulated outcomes in session storage. SQLite stores the accepted batch, recorded visits, failure reasons, round plans, retry legs and warehouse return. A failed save leaves the current package pending. Duplicate or stale submissions cannot advance another visit.

### How matching works

The [fleet matcher](fleet.ts) first groups unclaimed packages by location, before applying any rider’s capacity. It selects the highest-ranked neighbourhood, removes those rows and repeats until each package belongs to one group. A rider with room for a whole group gets that offer first. If another eligible rider can take it whole, those packages stay out of smaller riders’ suggestions and trip plans. Other neighbourhoods remain open.

The server builds a bipartite graph of free riders and whole batches. An edge requires enough available capacity, eligibility for every package and no prior refusal or timeout for that group. Unit-capacity **minimum-cost maximum flow** maximizes the number of complete batch offers. Reverse edges allow a flexible rider to move to another group if doing so makes an additional assignment possible.

For equal assignment counts, the solver preserves existing offers first. It then prefers older groups, higher capacity utilization and riders who have waited longer. The last tie-break uses a rough duration estimate based on straight-line distances, speed and planned handovers. Road previews and trip plans use the C++ solver. A separate heuristic creates disjoint smaller loads from groups with no eligible whole-load rider. A multi-trip preview can include the rider’s own offer and remaining eligible parcels. It cannot include another rider’s pending offer.

The [matcher](src/matching.ts) uses the combined remaining weight as the capacity when forming neighbourhoods and the rider’s available capacity when suggesting smaller batches. Each eligible delivery is tried as a centre. The matcher visits neighbours within 1.5 km of the centre in increasing straight-line distance and adds whole packages that still fit. It skips oversized packages and uses the CSV row index to distinguish repeated names and coordinates.

For each distinct package set, the score combines capacity use (55%), share of eligible stops (30%) and compactness (15%). Compactness falls linearly from one to zero as the farthest included stop approaches the radius. These are adjustable heuristic choices. The existing road solver then finds the driving path and stop order for the suggested batch. The radius measures proximity between delivery addresses, independent of rider GPS.

For preset vehicles, available capacity may be set below the preset limit. A custom vehicle requires a rider-declared available capacity and has no preset ceiling. Packages that fit no vehicle stay available. Each rider profile can hold one unfinished batch at a time.

![Warehouse view of two riders and the remaining pool](docs/warehouse.png)

### Shared state and reservations

The [offer scheduler](offers.ts) stores IDs, batch membership, rider decisions and absolute deadlines in SQLite. A min-heap schedules the next check and is rebuilt on startup. The database enforces one pending offer per rider and per batch. The server also checks deadlines inside a write transaction, so an expired offer cannot be claimed even if the timer callback is delayed.

Rider requests use the profile key in `X-RouteX-Rider`. Use `match.ticket.offerId` from the latest pool response as `offerId` for accepting, declining and previewing trips. Missing, stale and misdirected IDs receive HTTP 409. On a conflict, refresh the pool before deciding on another offer.

The [pool API](pool.ts) serves the current manifest and rider-specific offers at `GET /api/pool`. `POST /api/availability` records rider check-ins, renewals, departures and decisions separately from the manifest. `POST /api/trips` previews a multi-trip plan without reserving any packages. Posting a publish, append, accept, release, start, priority, `incident`, confirm or `beginRound` operation to `/api/pool` updates a SQLite snapshot. The server computes plans outside the write transaction and rechecks package availability and one-trip priority inside the transaction before reserving the batch. A smaller rider cannot use an old preview to bypass a newly available vehicle. If two riders request overlapping packages, one reservation wins and the other receives HTTP 409. Previewing and rejecting do not reserve any rows. Completion updates survive server restarts.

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

| Traffic | Speed retained | Speed at a 22 km/h baseline | Mileage retained |
| --- | ---: | ---: | ---: |
| Clear | 100% | 22 km/h | 100% |
| Moderate | 70% | 15.4 km/h | 85% |
| Heavy | 40% | 8.8 km/h | 65% |
| Severe | 15% | 3.3 km/h | 45% |
| Blocked | Road excluded | Reroute | — |

**Watch the van slow down.** Start the optimized sample route with clear traffic. Before reaching Domlur, open **Report an issue → Traffic conditions** in a saved trip or **Inject event → Update traffic** in a preview. Choose **One road section**, select the first upcoming section of **Professor UR Rao Road** and apply **Heavy** traffic.

On the sample route, the marker slows from **22 to 8.8 km/h** on that section and returns to **22 km/h** on the next clear road. The rider dashboard shows the traffic level beside the current speed. At 30× playback the same slowdown is visible in less wall time. If another road offers a faster route, the solver can bypass congestion entirely.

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

These instructions cover the **simulation preview**. Its timed breakdown is a what-if scenario. For manual repair and saved incident tracking, use [Report an issue](#report-an-issue) on a delivery run.

1. Start **Optimized** with the sample stops. After three deliveries, click **Inject event** on the simulation dashboard.
2. Select **Prioritize a customer**, choose **Double Road** and click **Apply event**. An exclamation mark identifies the urgent stop on the map.
3. Open **Event history** to see each change in order, most recent first. The dashboard also shows the cumulative change in trip time.

In the run below, Double Road moved from **09:42 to 09:25**. Serving that customer 17 minutes sooner added **10 minutes and 7 seconds** to the full trip. The result depends on where the van is when the request arrives.

![Priority request with the updated customer ETA and completed stops](docs/rerouting.png)

| Event | Effect on the simulation |
| --- | --- |
| Prioritize a customer | Send the driver to an existing pending stop next. The newest request goes first, followed by earlier urgent requests. |
| Cancel delivery | Skip a pending stop. The package stays on board until the vehicle returns to the depot. |
| Block a road | Close the selected upcoming section in both directions. Red dashes mark the closure. |
| Update traffic | Add, reduce or clear traffic on one road or the remaining trip. Active reports remain selectable even after a detour. The heavier of local and trip traffic applies once. |
| Vehicle breakdown | Hold the van for 1–180 simulated minutes. The clock advances while distance and fuel stay constant. |

To undo severe congestion, open **Inject event → Update traffic**. Choose the affected road, set **Congestion → Clear** and select **Apply event**. The trip-wide setting still applies. To remove all congestion, select **Remaining trip → Clear**. This restores both traffic multipliers to 100% and leaves road closures in place. Vehicle condition and load still affect mileage. Time, fuel and distance already recorded stay unchanged.

For a closure or traffic event, choose an upcoming road from the list or select **Choose on map** and click a highlighted section. You can apply several events in one run. A closed section stays closed for the rest of that run.

<details>
<summary>View the event picker and history for a trip with several changes</summary>

![The five event options in RouteX](docs/events.png)

![Event history showing successive trip time and distance changes](docs/history.png)

</details>

The event picker pauses the clock. It opens during playback or while the van is paused. Wait for an active repair to finish before injecting another event. Applying an event preserves the running or paused state. A moving van finishes its current road segment before changing direction. A driver handing over a package finishes that delivery first. If a closure makes the required connections unreachable, RouteX rejects the change and keeps the previous route.

Events last for the current simulation. Applying one exits Auto Compare because the two runs would have different conditions. Choose **End events** or restart to restore the saved plan. Itinerary and GeoJSON exports reflect the active route. The original stops CSV preserves the saved input.

## Customize the plan

- Before opening the pool, use **Trip settings** under **Packages** for departure time, base speed, minutes per drop and depot return. The rider can adjust speed, fuel price, mileage, condition and traffic in **Vehicle settings** before accepting a batch.
- In the warehouse draft, reorder deliveries with the arrows. Choose **Add stop** and click a road on the map, or select a stop to edit or remove it. You can also import a CSV or restore the sample with the reset button.
- Select **Compare algorithms** to inspect the greedy, 2-opt and exact distances. Export an itinerary, GeoJSON for a mapping tool or the original stop list.
- Use the moon or sun button to switch between light mode and a black background with charcoal panels and grey streets. The theme persists across reloads.

The [simulation](src/simulation.ts) interpolates between road vertices using cumulative great-circle distances scaled to each solver leg. Each section’s traffic-adjusted speed determines how far the marker moves per simulated second. Delivery time is added at each drop, with no fuel charged while stationary. The van follows a simulated route without a live GPS feed.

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

The [saved incident tests](test/incidents.test.ts) check speed and mileage changes mid-edge, repeated repairs, isolated customers, blocked reattempts, priorities and the return leg. The [pool tests](test/pool.test.ts) also exercise server restart during repair, simultaneous resume requests and rejected handovers while stopped.

The [fleet tests](test/fleet.test.ts) compare the assignment solver against exhaustive search on 60 small fleets and cover fair tie-breaking, exclusive offers, exact capacity, a one-gram shortfall, nearby groups, declined offers, busy riders, exclusions and expiry. The [trip planning tests](test/planner.test.ts) cover exact grouping, the 50-package heuristic, oversized parcels, one-way final trips and saved priorities during reattempts. The [round tests](test/rounds.test.ts) cover exact and heuristic reattempts, different start and depot vertices, restart timing, payload and per-round totals. The [handover tests](test/handover.test.ts) cover high-speed playback, same-address packages, pending stops on reload, real-time waits at 120×, unsuccessful handovers, depot returns and preview isolation. The [matching and pool tests](test/pool.test.ts) verify nearby grouping, multiple riders, duplicate destinations, capacity enforcement, concurrent claims, stale visit rejection, reattempt round transitions, mandatory warehouse returns, release, second trips and restart recovery. The [manifest tests](test/manifest.test.ts) cover CSV validation, assignment isolation, vehicle limits, load changes, order enforcement, congestion and fuel across priority changes and cancellations. The [dispatch tests](test/dispatch.test.ts) check rerouting mid-segment and during handovers, repeated urgent requests, blocked roads, repairs and recovery from unreachable destinations. The [simulation tests](test/simulation.test.ts) check distance interpolation, service stops, repeated coordinates, playback controls, comparison order and consistent totals at all five speeds. The [routing tests](test/routing.test.ts) check visits, one-way edge direction, the optional depot return, disconnected input handling, duplicate coordinates, the 12-delivery threshold and a 50-delivery case. They compare the exact algorithm with exhaustive permutations on small asymmetric graphs. The [HTTP test](test/api.test.ts) checks malformed requests and verifies that a round trip starts and ends at the depot.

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
