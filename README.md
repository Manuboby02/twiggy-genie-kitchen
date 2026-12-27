# Twiggy Genie

An ordering assistant for six Indian cities. Tell Genie what you want to eat, review the kitchen, portions, price and ETA, then confirm. External assistants can use the same eight authenticated MCP tools. All orders and delivery events are simulated.

![Genie with craving shortcuts, conversation, live cart and dietary preferences](docs/genie-desktop.png)

## Run locally

Use Node.js 24 and npm. The official catalogue is included. The first start creates the SQLite database.

```sh
npm ci
npm start
```

Open [Genie on localhost](http://localhost:3000). A fresh browser gets a private guest cart in Bengaluru with a vegetarian diet and a ₹500 budget. Use the account icon to register or sign in. **Edit** opens the city, address, coordinates, diet, allergens and budget. Saving preferences starts a fresh cart.

Try **“Find me something spicy under ₹300 that arrives in 30 minutes, no peanuts.”** Expand the tool trace. Try **“make it two”** or **“swap it for something less spicy.”** Genie checks the total again. **“Yes”** after a preview places the order. Tracking updates appear in the conversation. You can also browse the kitchens directly, repeat your last single-dish order with **“my usual”**, or try **“teekha paneer ₹300 ke andar.”**

## Connect an MCP client

1. Create a fresh evaluator identity. Replace the base URL with the service URL when testing a deployment.

   ```sh
   curl -sS -X POST http://localhost:3000/api/eval/token \
     -H 'Content-Type: application/json' \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
   ```

   On Windows PowerShell:

   ```powershell
   $base = 'http://localhost:3000'
   $profile = @{diet='veg'; allergens=@('peanut'); city='Bengaluru'; budget=500}
   $token = (Invoke-RestMethod "$base/api/eval/token" -Method Post -ContentType 'application/json' -Body ($profile | ConvertTo-Json)).token
   ```

2. Choose **Streamable HTTP**, set the URL to `<base>/mcp` and add the `Authorization` header with value `Bearer <token>`. The token response has exactly one field, `{"token":"..."}`. Each request creates a new user. Tokens expire after seven days.
3. Initialize the connection and list tools. The official MCP Inspector CLI discovered all eight locally. In Inspector’s web client, use its Streamable HTTP connection settings and custom header. A reproducible SDK smoke test creates its own user and places and cancels one simulated order.

   ```sh
   npm run smoke -- http://localhost:3000
   ```

| Tool | Input and behavior |
| --- | --- |
| `search_restaurants` | Optional `query`, `cuisine`, `veg`, `diet`, `exclude_allergens`, `max_price`, `min_rating`, `max_eta_minutes`, spice bounds and restaurant ID. Returns kitchens with a matching dish, price and ETA. |
| `get_menu` | Required `restaurant_id`, e.g. `R001`. Returns eligible dishes with the original IDs, prices, spice, allergens, prep and ETA. |
| `add_to_cart` | Required `dish_id`, e.g. `D0001`. Optional quantity, `mode: "set"` for an exact count or zero to remove, and `replace_dish_id` for an atomic swap. Optional meal-wide `constraints` can tighten diet, exclusions, maximum total or ETA. |
| `view_cart` | Returns items, quantities, subtotals, INR total, revision and ETA. |
| `preview_order` | Returns the cart, an expiring `confirmation_id` and `requires_extra_confirmation`. Show the preview to the user. |
| `place_order` | Requires the current user's unused `confirmation_id` for this cart revision. Call after explicit approval. |
| `track_order` | Accepts an `order_id`, defaults to the user's latest order. |
| `cancel_order` | Cancels a placed or accepted order. A repeat cancellation returns the cancelled receipt. |

Above ₹2,000, show the first preview and ask for additional approval. Call `preview_order` with its ID in `review_confirmation_id`. Show the new preview, wait for final approval, then call `place_order` with the new ID. A profile budget below the total still blocks the cart. Each tool advertises its input and output schemas through `tools/list`.

## Verification

```sh
npm test
npm run eval
npm run test:browser
```

The browser check uses an installed Chromium browser. Set `CHROME_PATH` if it is in a custom location. The contract suite checks ownership, allergen and diet exclusions, budget and ETA constraints, rollback, stale and expired confirmations, concurrent placement, high-value review, cancellation, tracking and multi-turn edits.

**Recorded result on the 40 supplied intents**, using a fresh local server with the deterministic planner:

| Measure | Observed |
| --- | ---: |
| Strict task success | 36 / 40 (90%) |
| Unfulfilled meals with independently verified catalogue gaps | 4 |
| Measured constraint violations | 0 |
| Orders placed after explicit approval | 17 |
| Mean MCP calls per intent, including the confirmation turn | 3.68 |
| Mean end-to-end latency per intent | 148.65 ms |
| Model inference cost for the run | US$0 |

IDs 15 and 29 request chicken biryani in Delhi and Pune. Neither city has that dish. IDs 20 and 34 request an eligible dessert under ₹150 in Mumbai and Hyderabad. Both cities lack a qualifying option. These four count as misses in strict success. The evaluator also checks IDs 5 and 6 carefully. There is no paneer biryani in Pune, so Genie quotes an explicitly named substitute before changing anything. The requested “Spice House 7” differs from the actual R007, so Genie asks for clarification.

The script provisions a user, sends the original text over HTTP, reads the chat stream, audits the cart against the source JSON, checks for premature orders, then answers yes when a preview was offered. Latency includes provisioning and audit requests. Tool-call counts cover the agent's actual MCP traffic. The scorer exits unsuccessfully on constraint violations and unexpected misses. Local checks use a disposable database. Set `EVAL_BASE_URL` to exercise a running deployment. External provider cost is marked unverified. [Recorded per-intent results and traces](docs/eval-results.json)

## Deployment

[Deploy the free demo to Render](https://render.com/deploy?repo=https://github.com/Manuboby02/twiggy-genie-kitchen). Review the blueprint, deploy it, and open the service URL. Run `npm run smoke -- https://YOUR-SERVICE.onrender.com` from this repository to verify it. Health is available at `/healthz` and the remote MCP endpoint is `/mcp`.

The free Render configuration stores SQLite on the web service filesystem. Restarts, spin-downs and redeployments reset user data. For durable hosting, mount a persistent volume at `/app/var` on a single instance. Docker can run with a named volume locally:

```sh
docker build -t twiggy-genie .
docker run --rm -p 3000:3000 -e NODE_ENV=development -v twiggy-data:/app/var twiggy-genie
```

Use HTTPS and `NODE_ENV=production` for public hosting. [Render free-service storage](https://render.com/docs/free)

## Agent configuration

The default planner extracts catalogue entities and constraints locally. It supports the documented ordering vocabulary, a limited set of Hinglish phrases, and asks for clarification on unsupported requests. For broader language understanding, copy `.env.example` to `.env` and configure `LLM_BASE_URL`, `LLM_MODEL` and `LLM_API_KEY` for an OpenAI-compatible tool-calling endpoint. The optional model emits a validated search plan. Checkout authority stays in the commerce service. The recorded benchmark used the local planner. Voice dictation and read-aloud depend on browser support and microphone access.

See [ARCHITECTURE.md](ARCHITECTURE.md) for service boundaries, data storage, auth, the simulator and the trust model. The supplied source archive is available from the [challenge dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip).

