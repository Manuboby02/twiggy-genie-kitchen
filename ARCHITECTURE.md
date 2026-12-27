# Twiggy architecture

The app runs as a single Node.js process with three logical components. A remote assistant and Genie's server-side SDK client both use Streamable HTTP. The browser can also use the commerce HTTP API directly for kitchen browsing and cart edits.

```mermaid
flowchart LR
  Browser["Genie web app"] -->|chat request / SSE| Genie["Genie orchestrator"]
  Genie -->|SDK client / bearer| MCP["POST /mcp"]
  Assistant["External assistant"] -->|Streamable HTTP / bearer| MCP
  Browser -->|same-origin cookie| REST["Commerce HTTP routes"]
  MCP --> Commerce["Typed commerce operations"]
  REST --> Commerce
  Commerce --> DB[(SQLite)]
  Commerce --> Catalogue["Seeded catalogue"]
  Genie -. structured search plan .-> Planner["Optional LLM"]
```

## Components

- **Catalogue and safety** in `src/catalog.js`. At startup the service loads 120 restaurants and 3,000 dishes from JSON, preserving every ID. Restaurant descriptions are discarded when constructing public records. The optional planner receives the user's text and a schema. It never receives raw restaurant descriptions, menu prose, credentials or a purchase tool.
- **Commerce** in `src/commerce.js`. Zod schemas define inputs and outputs for all eight operations. The REST facade exposes `POST /api/tools/{name}`. The MCP facade exposes the same operations through the official SDK. Matching applies all filters to one dish before grouping by restaurant. `min_rating` applies to the kitchen. Ranking uses dish rating, ETA, price and ID as successive tie breakers.
- **Transport** in `src/mcp.js`. Each HTTP request gets a fresh stateless SDK server and transport. JSON responses carry both `structuredContent` and text content. Auth validates the bearer on every request. A caller's identity comes exclusively from that bearer. The SDK client uses a loopback URL derived from the local listening port.
- **Genie** in `src/genie.js` and `src/language.js`. Planning makes discovery and editing decisions. Server-side conversation state records proposals, meal constraints and the latest preview. A single active turn per user prevents two chat messages from racing. Model output can describe search filters. Only the controller can select a purchase operation, and only an explicit affirmative turn after a preview reaches it.
- **Web** in `public/`. The browser streams chat events over a POST response, displays actual tool names, arguments, durations and results of execution, and renders the final receipt. A cart revision SSE stream catches changes from another MCP client. Order status SSE events update the chat. Speech input fills the composer for review.

## Data and transactions

| Storage | Contents |
| --- | --- |
| `users` | ID, optional unique email, salted scrypt password verifier, validated profile, cart revision, conversation state |
| `tokens` | SHA-256 digest of an opaque, randomly generated bearer, owner and expiration |
| `cart` | Composite key on user and dish, integer quantity between 1 and 99 |
| `cart_limits` | Meal-specific diet, excluded allergens, maximum total and delivery time. Limits accumulate for the lifetime of a nonempty cart. |
| `previews` | One active preview per user, cart revision, expiry and high-value review state |
| `orders` | ID, owner, creation time, immutable checkout snapshot and optional cancellation time |

SQLite uses foreign keys, WAL and `BEGIN IMMEDIATE` transactions. Cart changes invalidate old previews. Replacing a dish removes the old line and adds the replacement in one transaction. An invalid replacement rolls back both operations. Checkout validates the cart again, inserts an order snapshot, empties the cart and consumes the preview before committing. A concurrent or retried call with the consumed ID cannot create a duplicate order. Older order snapshots remain readable when new optional cart metadata is added.

The deployment model is one server instance per database on a durable filesystem. Read-only catalogue data lives in memory. The free Render blueprint is suitable for a short-lived demo. Durable service requires persistent storage.

## Design trade-offs

| Decision | Benefit | Cost |
| --- | --- | --- |
| One service and SQLite | Checkout, cart clearing and preview consumption commit in one transaction. Local setup needs one process. | A single writable database limits horizontal scaling. The free deployment can lose sessions and orders on restart. |
| Genie calls MCP over HTTP | Genie exercises the same authentication, schemas and guardrails as external clients. | Each tool call adds a local HTTP round trip. |
| Local planner by default | Judges can reproduce ordering and cost measurements without provider credentials. | Unfamiliar phrasing can trigger clarification. The optional model adds a network dependency. |
| Elapsed-time delivery simulation | Status advances across restarts without a background worker. | Status and ETA approximate delivery. They do not incorporate live traffic or courier location. |

## Order rules

1. Scope by the authenticated user's city. Use the dataset's `is_open` as the authoritative simulation flag. Display the supplied opening hours as metadata.
2. Enforce diet and allergen intersection on writes and checkout. Vegetarian excludes egg and non-veg. Eggetarian accepts veg and egg. Jain also requires `jain_friendly`. A meal-specific restriction can tighten a profile rule. Edits from another client inherit the meal's restrictions.
3. Compute travel minutes as the ceiling of great-circle distance in km × 60 / 24 km/h. Dish ETA equals preparation plus travel. A cart uses the slowest item from one restaurant. Explicit address coordinates take precedence over the documented city-centre default. A text address alone uses that city approximation.
4. Sum integer rupees across all portions. The demo charges the displayed dish prices, with no additional checkout fees. The saved budget and meal total cap apply to the full cart.
5. Issue a five-minute, random, owner-bound preview on request. Only the latest preview for the current revision is valid. Above ₹2,000, exchange the first ID for a reviewed preview, then obtain final confirmation. External clients are responsible for displaying the preview and collecting human approval. The server enforces token validity and review sequencing.

## Simulator and HTTP routes

A durable order timestamp drives PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Each step defaults to 30 seconds. `ORDER_STEP_MS` changes the demonstration clock. Status derives from elapsed time on each read, so a process restart catches up without replaying timers. Cancellation is accepted through ACCEPTED. SSE streams poll the derived status, send changes and close on a terminal state.

| Route | Purpose |
| --- | --- |
| `POST /api/eval/token` | Fresh bearer identity from a validated JSON profile |
| `POST /api/guest` | Fresh guest session in an HTTP-only cookie |
| `POST /api/signup` | Email, password of 10–128 characters, and profile |
| `POST /api/login`, `POST /api/logout` | Issue or revoke an individual session |
| `GET /api/profile`, `PUT /api/profile` | Read or replace delivery and food preferences |
| `POST /api/tools/:name` | Authenticated JSON commerce facade |
| `POST /api/chat` | Stream tool starts/completions, reply text and result metadata |
| `GET /api/cart/events` | Push cart revision changes |
| `GET /api/orders`, `GET /api/orders/:id/events` | Read own history or subscribe to own order |
| `POST /mcp` | MCP Streamable HTTP with per-request bearer auth |
| `GET /healthz` | Service liveness |

Browser sessions use HTTP-only, SameSite=Strict cookies and Secure cookies under production HTTPS. The service checks browser origins, limits JSON body size, rate-limits identity creation and chat, and binds database operations with parameterized statements. `PUBLIC_ORIGIN` can pin a deployed browser origin. All external writes are simulated commerce actions.

