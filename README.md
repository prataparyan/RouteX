# RouteX

Plan up to 50 deliveries from one depot and simulate the original and optimized routes on an offline Leaflet map. The bundled example covers part of Indiranagar and Domlur in Bengaluru, India.

The [React and Leaflet frontend](src/main.tsx) and [Node.js and Express backend](server.ts) share [TypeScript definitions](shared.ts) for stops, routes and street data. The [C++17 solver](cpp/solver.cpp) computes the paths and visit order.

![RouteX showing a delivery van and live trip statistics on the optimized route](docs/preview.png)

## Run locally

Install Node.js 22.12+ (tested on Node 24), npm and a C++17 compiler. Use Apple's command line tools on macOS, g++ on Linux or MinGW-w64 on Windows. The compiler defaults to `c++`. Set `CXX` to the compiler executable if needed.

```sh
npm ci
npm start
```

Open [localhost:4220](http://localhost:4220). After installing dependencies, the app works without an internet connection or API key. Data is stored in the current browser. Route calculations run on the bundled local Express server. Export the original stops CSV to keep a backup.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Compile C++ and use the Vite development server with Express |
| `npm run typecheck` | Check the frontend, backend, scripts and tests in strict TypeScript mode |
| `npm test` | Type-check the project, compile the solver and run the routing, simulation and HTTP tests |
| `npm run benchmark` | Measure the supplied route and 15 seeded permutations |
| `npm run build` | Type-check the project, build the native solver and bundle the production UI |
| `npm run serve` | Serve an existing build |

Vite reloads client changes during development. Node runs the server and scripts directly from TypeScript using its built-in type stripping. Restart after editing C++ or server files. Set PORT to change the port. The default binding is loopback.

## Try the simulation

1. Choose **Original** or **Optimized** to play that order immediately. **Start simulation** plays the selected order. The sample starts with the optimized route selected.
2. Set the playback speed to **120×** and click **Auto Compare** to watch both sample trips in about one minute. You can pause, resume, restart or change the playback speed at any point. Restart during Auto Compare starts the pair again.
3. Watch the van follow the road vertices. Grey lines show travelled roads. Green markers indicate completed deliveries. The dashboard tracks simulated time, distance, fuel use, cost and the next stop. It sits below the map on narrow screens.
4. Finish both runs in either order to see the comparison. With the default sample, the original trip is 18.63 km and the optimized trip is 8.21 km. Both include eight three-minute deliveries and a return to the hub.

![RouteX comparison in dark mode](docs/comparison.png)

## Customize the plan

- Open the departure and trip type row under **Route stops** to change speed, service duration, departure time, mileage, fuel price or the return leg. Changes to the trip clear earlier simulation results.
- In **Original** mode, reorder deliveries with the arrows. Choose **Add stop** and click a road on the map, or select a stop to edit or remove it. You can also import a CSV or restore the sample with the reset button.
- Select **Compare algorithms** to inspect the greedy, 2-opt and exact distances. Export an itinerary, GeoJSON for a mapping tool or the original stop list.
- The moon or sun button switches themes. The browser remembers the trip and theme locally.

The [simulation](src/simulation.ts) interpolates between actual road vertices using cumulative great-circle distances scaled to each solver leg. Driving time uses the configured average speed. Delivery time is added at each drop, with no fuel charged while stationary. Playback speed only changes how fast the simulated clock advances. The van represents an estimate without a live GPS feed.

## Data and assumptions

[stops.csv](public/stops.csv) has name, lat and lng columns. Row one is the depot. Remaining rows are delivery stops in the input order. The example names and destinations are illustrative. The street geometry comes from OpenStreetMap.

Coordinates are snapped to a vertex in the largest strongly connected part of the directed street graph. The UI displays the snap distance when you edit a stop. Points outside the area or farther than 250 m from a connected vertex are rejected. Two deliveries can share a road vertex. Each still incurs a separate service time.

The app models distance. It omits live traffic, street turn restrictions, some access rules and the final walk from a road vertex to an address. Time and fuel figures are estimates based on the editable settings. Use it for comparing plans. Verify actual driving directions separately.

## How the solver works

1. [Network preparation](network.ts) builds a directed adjacency list using road segment lengths and one-way flags. Kosaraju's algorithm identifies mutually reachable nodes. The included network has 4,017 vertices, 3,554 in the largest such component, and 8,387 directed edges.
2. The [C++ solver](cpp/solver.cpp) runs Dijkstra from each requested stop, keeping predecessor trees for drawing the shortest legs. With k locations the graph phase takes O(k (V + E) log V) time and O(kV + E) memory.
3. Nearest neighbour chooses the closest remaining delivery. Two-opt reverses candidate subsequences from both the input order and the greedy order. Because the matrix can be asymmetric, a reversal may alter every internal arc. Each pass evaluates full path costs in O(k³) time. There are at most 80 improving passes per starting order. The shorter result cannot be worse than the input order.
4. For up to 12 deliveries, Held–Karp dynamic programming finds an exact minimum for the computed distance matrix in O(n² 2ⁿ) time and O(n 2ⁿ) memory, where n excludes the depot. Larger trips use the heuristic without an optimality guarantee. Both approaches support an optional return leg.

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

## Evidence

The [simulation tests](test/simulation.test.ts) check distance interpolation, service stops, repeated coordinates, playback controls, comparison order and consistent totals at all five speeds. The [routing tests](test/routing.test.ts) check visits, one-way edge direction, the optional depot return, disconnected input handling, duplicate coordinates, the 12-delivery threshold and a 50-delivery case. They compare the exact algorithm with exhaustive permutations on small asymmetric graphs. The [HTTP test](test/api.test.ts) checks malformed requests and verifies that a round trip starts and ends at the depot.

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
