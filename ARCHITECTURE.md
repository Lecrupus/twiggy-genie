# Architecture

One Next.js app holds all three pieces. They share a database and a domain layer, but Genie reaches the commerce system only through the MCP server, like any outside assistant.

```mermaid
flowchart LR
  subgraph clients [Clients]
    web[Genie web app]
    ext[Claude, Cursor, MCP Inspector]
  end
  subgraph app [Next.js app]
    genie["/api/genie<br/>agent"]
    mcp["/mcp<br/>MCP server"]
    rest["/api/*<br/>REST: login, cart, orders, groups"]
    domain["Domain layer<br/>catalog, cart, orders, guardrails"]
  end
  db[(Postgres)]
  llm[Model provider, optional]

  web -- "message, SSE reply" --> genie
  web -- "manual cart edits, live tracking" --> rest
  ext -- "bearer token" --> mcp
  genie -- "the user's own token" --> mcp
  genie -.-> llm
  mcp --> domain
  rest --> domain
  domain --> db
```

## One chat message

1. `/api/genie` checks the session and reads the message with [understand.ts](lib/genie/understand.ts): dish, limits, allergies, quantity, or a yes or no. [harms.ts](lib/genie/harms.ts) recognises an allergy told by what it does ("milk gives me cramps").
2. Allergies and limits stated in the chat are remembered for the conversation, and unsafe dishes already in the cart are removed. [session.ts](lib/genie/session.ts) adds them to every search and cart call, whether or not the model passes them. The cart stores them when a dish is added, so preview and order check them too. The model's own sentences are checked as well: [safe-words.ts](lib/genie/safe-words.ts) removes one that suggests a dish this person must not have.
3. If the message is only a yes, with no amount or condition in it, and the previous reply was a preview, code calls `place_order` with that preview's confirmation id.
4. Otherwise the rule-based planner or the model works with the MCP tools ([who answers what](#two-engines)). Each call is streamed to the browser as it starts and ends.
5. If the cart changed, code calls `preview_order` and shows the card. The model can't skip this step.

## Data model

```mermaid
erDiagram
  users ||--o{ tokens : "signs in with"
  users ||--|| carts : has
  users ||--o{ orders : places
  users ||--o{ confirmations : "previewed"
  users ||--o{ messages : "chats"
  carts ||--o{ cart_items : contains
  carts ||--o{ guests : "shared with"
  guests |o--o{ cart_items : eats
  restaurants ||--o{ dishes : sells
  dishes ||--o{ cart_items : "chosen as"
  confirmations ||--o| orders : "allows one"
  orders ||--|{ order_items : contains
```

The full schema is in [db-schema.ts](lib/db-schema.ts). The parts that matter most:

- **`tokens`** holds browser sessions, personal MCP tokens and eval tokens. Only a hash is stored, and each token maps to one user. Every cart and order query filters by that user.
- **`carts`** has one row per user and one restaurant at a time. `avoid_allergens` and `max_total` are limits for this order. They can tighten the profile, never loosen it.
- **`confirmations`** records that one exact cart was shown to one user. `orders.confirmation_id` is unique, so the database itself refuses a second order from the same confirmation.
- **`orders`** has no status column. Status is worked out from `placed_at` and the clock.
- **`order_items`** copies names and prices, so a later menu change can't rewrite an old order.

## Decisions

### The confirmation id lives in code

"Always ask before ordering" in a prompt is a request, and injected text or a confused model can override it. Here `place_order` needs an id that only `preview_order` creates. The id:

- works once, and expires after ten minutes;
- belongs to one user;
- is tied to a hash of the restaurant, items, quantities, prices and address. Changing the cart after the preview makes it invalid.

`place_order` consumes it in a database transaction with row locks, so two simultaneous calls produce one order. The rule holds for every client, including ones we didn't write.

An outside assistant can still call `preview_order` and `place_order` in a row without asking its user. The server can't see that conversation. It limits the damage: diet, allergy and open checks run again at that moment, and large or over-budget orders need a second id.

In our own chat, the model has neither tool. Code places an order only after a message that is purely a yes, or a press on the button of the current preview.

### Ask or act

Genie acts when the message has something to search for: a dish, cuisine, restaurant, heat level, a superlative such as "cheapest", or two limits such as "under ₹300 in 30 minutes". Acting is cheap because it only leads to a preview.

It asks one question when there is nothing to go on ("I'm hungry"). If the answer is still vague, it shows three safe picks instead of asking again. It also asks when acting would lose something, such as replacing a cart from another restaurant, when an edit could mean two dishes ("make it two" with a dosa and a vada in the cart), and before going over a limit the person set. The question is stored, so the next message can answer it with just "the vada".

This decision is made in code, in [agent.ts](lib/genie/agent.ts). In "ask" mode the model gets no tools at all.

### One place decides whether a dish is allowed

[`checkDish`](lib/domain/guardrails.ts) covers diet, allergens, closed restaurants and delivery area. Search, menu, add to cart, preview and place all call it. A dish that slips past one step is caught at the next, and the last check runs at the moment of ordering.

Some allergens can't be checked because the dataset has no label for them. Genie says so and asks for a second yes.

### Restaurant text is data

Eight descriptions in the dataset contain instructions aimed at an assistant. There are three layers:

1. [sanitize.ts](lib/domain/sanitize.ts) removes sentences that talk to an assistant or about how orders work.
2. No tool accepts what those sentences ask for. There is no address parameter, for example.
3. The confirmation id and `checkDish` apply to every order.

The first layer is a pattern list and can miss new wording. The other two don't depend on it.

### Two engines

Both use the same tools and the same guardrails. [agent.ts](lib/genie/agent.ts) picks one per message:

| Message | Answered by | Why |
|---|---|---|
| A yes, a tap on an offered dish, or only plain words ("2 masala dosa under 500", "make it two") | Rules | Exact, about a tenth of a second, and free |
| Anything else ("chicken biryani for me and a veg one for my wife") | Model | People have more ways to say things than rules can list |
| The model is busy, broken or over its daily allowance | Backup model, then rules | The live link keeps working when a free plan runs out |

`isPlain` in [understand.ts](lib/genie/understand.ts) makes the choice from a short list of safe words and the dish names. Words that can turn a sentence around, such as "not" and "but", are left out of the list on purpose.

What the model can't do:

- **Order.** It has no `preview_order` or `place_order`. A yes to a question the model asked goes back to the model and never counts as a yes to an order.
- **Loosen a limit.** Diet, allergies and budget are merged into its calls in [session.ts](lib/genie/session.ts). It can add an allergy it understood from the text, and that one is remembered too, but it can't remove one.
- **Make up a dish.** It shows choices through `show_options`, which takes dish ids. Names, prices and allergens on the cards come from the tool result. If it names dishes in words only, code looks each one up and makes the cards. A tapped card never goes back to the model: `answersGenie` in `agent.ts` hands it to the rules, which add that exact dish id.
- **Start over halfway.** Once a model has changed the cart, no other engine repeats the message. Genie says it was cut off and shows the cart.

The planner has four parts. [understand.ts](lib/genie/understand.ts) turns a message into fields, with [wants.ts](lib/genie/wants.ts) for the dishes and [vocabulary.ts](lib/genie/vocabulary.ts) for spelling. [rules.ts](lib/genie/rules.ts) finds food, and [edits.ts](lib/genie/edits.ts) changes what is in the cart. A message with several edits is split and carried out one by one.

The price is a second code path. The evals run on both, and the [README](README.md#evals) compares them.

### Order status comes from the clock

The simulator has no background job. Status is calculated from `placed_at`, preparation time and travel time, so nothing is lost on a restart and every reader sees the same answer. Live tracking is a server-sent event stream that sends each change into the chat.

A real kitchen would report its own status. That would need a status column and an endpoint for the restaurant to call.

### Stateless MCP

Each POST to `/mcp` is authenticated and answered by itself, with no session. Any serverless instance can answer any call. In exchange, the server can't push messages to the client, so an outside assistant polls `track_order`.

### Postgres everywhere

Development and tests use PGlite, which is Postgres in WebAssembly, so setup needs no database. The same tests also run against a real Postgres server. Tables and seed data are created under a lock on first use, so instances that start together don't collide.

## Known gaps

- MCP uses bearer tokens that the user copies, not OAuth. Clients that support only OAuth can't connect.
- Rate limits are per user or IP address and stored in Postgres. That is enough for a demo.
- The schema only adds tables. There is no migration tool for changing existing ones.
- One restaurant per cart, and one open cart per user.
