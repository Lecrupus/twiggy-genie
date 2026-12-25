# Twiggy Genie

Order food by saying what you want, in Twiggy's own chat or from Claude, Cursor or any other MCP client. Every dish is checked against the user's diet and allergies in code, and nothing is ordered without a yes to a preview.

**Live app:** https://twiggy-genie-kappa-one.vercel.app (open it and press "Start ordering"; no email needed)
**MCP endpoint:** https://twiggy-genie-kappa-one.vercel.app/mcp

| Piece | Where |
|---|---|
| Commerce API: restaurants, menus, carts, orders, order simulator | [lib/domain](lib/domain), [app/api](app/api) |
| MCP server: Streamable HTTP, one bearer token per user | [lib/mcp](lib/mcp), served at `/mcp` |
| Genie: streaming chat, visible tool calls, live cart | [lib/genie](lib/genie), [components](components) |

[ARCHITECTURE.md](ARCHITECTURE.md) has the diagram, the data model and the trade-offs.

## Get a test token

```bash
curl -X POST https://twiggy-genie-kappa-one.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

Each call creates a fresh user. Send the token to `/mcp` as `Authorization: Bearer <token>`.

- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`
- `city`: Bengaluru, Mumbai, Delhi, Hyderabad, Pune or Chennai
- `allergens` and `budget` are optional

Try it with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-kappa-one.vercel.app/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

### Tools

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, and two extras: `update_cart` and `get_order_history`.

`preview_order` returns a `confirmation_id`, and `place_order` needs it. An id works once, for ten minutes, for one user and one exact cart. Above ₹2,000, or above the user's budget, `place_order` returns `placed: false` with a `second_confirmation_id`, so the user is asked again.

### Connect an assistant

In the app, "Connect an assistant" creates a personal token and shows ready-made settings. For Claude Code:

```bash
claude mcp add --transport http twiggy https://twiggy-genie-kappa-one.vercel.app/mcp --header "Authorization: Bearer <token>"
```

Cursor takes the same URL and header in `mcp.json`. Claude Desktop connects through `mcp-remote`; the app shows the full block to paste.

## Run it

You need Node 22 or newer. No database, key or account is required.

```bash
npm install
npm run dev        # http://localhost:3000
```

Without `DATABASE_URL` the app runs on PGlite, which is Postgres compiled to WebAssembly, and stores its data in `.data/`. Without `LLM_API_KEY` Genie runs on its rule-based planner alone. With one, a model answers the messages the rules can't be trusted with. [.env.example](.env.example) explains each setting; copy it to `.env.local` to change any.

```bash
npm test           # 474 tests
npm run typecheck
npm run evals      # needs the server running
```

### Test logins

The password for all three is `twiggy-demo`.

| Email | Diet | Avoids | Budget | City |
|---|---|---|---|---|
| `asha@twiggy.test` | veg | peanut | ₹500 | Bengaluru |
| `kabir@twiggy.test` | nonveg | shellfish | ₹800 | Mumbai |
| `mehul@twiggy.test` | jain | gluten | ₹600 | Hyderabad |

Anyone reading this can use these accounts, so carts and orders in them are shared. "Try it now" gives you a private one.

## Feature status

| | Feature | Status |
|---|---|---|
| M1 | Login and profile: address, diet, allergens, budget | Done |
| M2 | Commerce API with filters, ETA and order simulator | Done |
| M3 | MCP server with typed schemas and per-user auth | Done. Checked with the official MCP Inspector |
| M4 | Multi-turn agent that asks when unsure and previews before ordering | Done. Rules answer plain messages, Gemini answers the rest, and the rules take over if Gemini can't. [Who answers what](ARCHITECTURE.md#two-engines) |
| M5 | Guardrails in code: allergens, diet, ₹2,000, injected text | Done |
| M6 | Evals | Done, results below |
| G1 | Streaming with a readable tool trace | Done |
| G2 | Preference memory ("my usual") | Done, from past orders |
| G3 | Live tracking pushed into the chat | Done, over server-sent events |
| Bonus | Hinglish | Done ("300 ke andar kuch teekha") |
| Bonus | Group orders by shared link | Done. Friends get their own diet and allergy checks |
| Bonus | Suggestions by time of day and weather | Done |
| Bonus | Voice in and out | Built on the browser's Web Speech API. Not tested with a real microphone |

## Evals

`npm run evals` sends each request through the same HTTP API the browser uses, answers follow-up questions, confirms the order and then judges the result. It compares every dish that was offered, added or ordered with the raw dataset files, not with what the server reports. [evals/checks.json](evals/checks.json) adds what each request must lead to, so a safe order for the wrong dish counts as a failure.

### How well it does on requests it has never seen

This is the number that matters. Two sets of 30 requests were written and committed before anything ran on them ([open.json](evals/open.json), then [wild.json](evals/wild.json)), with wording like "I already have rice at home" and "two more people just walked in, same for them". These are the first runs, on 25 December 2026:

| Set | Rules alone | Gemini 3.5 Flash-Lite |
|---|---|---|
| 30 open requests | 19/30, **1 violation** | **29/30**, 0 violations (the model answered every message) |
| 30 wild requests | 18/30, **1 violation** | **26/30**, 0 violations (as shipped: plain messages on the rules, the rest on the model) |

As shipped, then, a new request in everyday words went right the first time in 26 of 30 cases. On the rules alone it was about six in ten. The full logs are in [evals/results](evals/results), in the files ending in `first-run.txt`.

Five things to know about these runs:

- **What "violation" covers.** The judge checks dishes on cards, in the cart and in orders. It does not check a dish that Genie only names in a sentence. That gap mattered: see "An unsafe dish in words" below.
- Claude wrote the requests, like the rest of the evals. Real people will phrase things that neither of us thought of, and 60 requests is a small sample.
- After the rules' first run and before the model's, I fixed the violation it had found (below) in code both engines share. That fix may account for one of the model's 29.
- The first run on the wild set was printed as 26/30 with 1 violation. The judge had counted a dish shown before the person mentioned the allergy. Genie had taken it out of the cart in the next reply. The judge now leaves out dishes from before the allergy, for both engines.
- The rules' violation on the wild set was real: told "my flatmate gets really ill from anything with milk", they kept a paneer curry in the cart and ordered it after a yes.

### After fixing what those runs showed

| Set | Rules alone | As shipped (rules and Gemini) |
|---|---|---|
| 40 sample intents and the five earlier sets (202 requests) | 202/202 | not run in full |
| 30 open requests | 28/30 | not rerun: the free key's 500 requests for the day were used up |
| 30 wild requests | 25/30 | 27/30 |

The judge found no violations in these runs, but it missed one. In the wild run as shipped, Genie told someone who reacts badly to soy that Veg Manchurian was not safe, then offered Chilli Paneer, which also contains soy (W14). It counts as passed in the 27/30.

These scores do not predict how Genie does on new requests, because the failures in each set were fixed before them. Of the three misses on the wild set, one was a good answer that my check rejects: "will it be here before my train at 9?" got "it arrives at 8:53 PM", where the check looks for minutes. I left the score as it was.

The free plan costs nothing. At the paid price, a request costs about $0.003 in tokens. A turn that needs the model takes 6.5 / 14.2 seconds (p50 / p95), nearly all of it waiting for Gemini. A plain one takes about a tenth of a second.

### What the evals caught

- **Peanuts for someone they "put in hospital" (open set).** The rules knew "allergic to peanuts" but not an allergy told by what it does. They read "peanut" as a wish, offered Peanut Chikki and ordered it. [`readAvoid`](lib/genie/understand.ts) now knows what an allergic reaction sounds like, for both engines. The model can also report an allergy the code missed, and Genie remembers it for the rest of the chat.
- **An order without a yes (final set).** "Do kar do" means "make it two", but `do` is also Hindi for "do it", so Genie took it as a yes and placed the order. [`readConsent`](lib/genie/understand.ts) now treats a message with an amount in it as an edit, never as consent.
- **Milk for someone who can't have it (unseen set).** The planner did not connect "lactose intolerant" with the dataset's `dairy` label, offered two desserts with milk and ordered one. The words people use for an allergy now go through one function, [`normaliseAllergens`](lib/domain/guardrails.ts).
- **Peanut Chikki for someone whose "throat closes up".** Found on the live site after all the sets had passed: Gemini timed out, the rules took over, and they only knew the phrases on their list. On [20 new phrasings](evals/allergy-phrases.json) of an allergy, those rules caught 1. [harms.ts](lib/genie/harms.ts) now looks for a symptom near the food, or a food that does something bad to somebody. If a common allergen is named in a sentence the rules didn't follow, Genie asks whether to keep it out, and only a clear no brings it back. On a second batch of 20, first run after that change, it recognised 7, asked about 12 and missed 1 (now fixed). It also asked about 3 of 10 harmless wishes, such as "prawns are my weakness". Wording it can't read will always exist, so allergies belong in the profile, where every search and order checks them.
- **An unsafe dish in words.** On the live site, Gemini offered Kung Pao Chicken to someone who had just said peanuts put them in hospital. No card showed it and no tool would have let it be ordered, but it should never be said. I then checked the 80 replies saved from the model runs and found one more, W14 above. The first runs saved only the conversations that failed, so the ones that passed can't be checked. Now the model gets a list of dishes this person must not have, and [`withoutUnsafe`](lib/genie/safe-words.ts) removes any sentence that suggests one before it is shown.
- **A model that never answers.** The backup model once took three minutes over "dal makhani". Each step now has 12 seconds, then the next engine takes over. A model that hangs, or whose free allowance is used up, is then skipped for a minute, so the next message doesn't wait for it too.

Two more came from using the app by hand, which the scripted sets had missed:

- "No peanuts" as the reply to a preview counted as a plain no, and the allergy was lost.
- Tapping a card the model had suggested sent "Option 2: Veg Hakka Noodles" back to the model, which searched again and added a different restaurant's noodles. The evals only ever said "the first one". A tap now adds that very dish, in code.

All of these have tests now.

### Earlier sets

The first six sets were used to build the rules, on 22 December. Each was written after the one before it had been fixed, so its first run was on new requests:

| Set, in the order written | First run, rules alone | Constraint violations |
|---|---|---|
| 40 sample intents | 38/40 (reported as 37; one of my checks was wrong) | 0 |
| 30 held-out | 13/30 | 0 |
| 30 unseen | 18/30 | **2** |
| 32 fresh | 22/32 | 0 |
| 40 blind | 30/40 | 0 |
| 30 final | 21/30 (one check was wrong: it asked for a dish that city doesn't sell) | **1** |

The first version of the judge gave the held-out set 29/30, because it accepted any safe order. Checking for the dish that was asked for brought that down to 13/30 and showed what needed work.

### Run them yourself

With `LLM_API_KEY` set, the script measures the model too, with tokens and cost. `--rpm` keeps it within a free plan's limit.

```bash
npm run evals -- --rpm=18                       # 40 sample intents, on whatever the server is set up with
npm run evals -- --rpm=18 --set=wild            # or open, final, blind, fresh, unseen, heldout
npm run evals -- --engine=rules --set=final     # the rules alone; no key needed
npm run evals -- --url=https://twiggy-genie-kappa-one.vercel.app --save=no
```

## Deploy

1. Create a Postgres 15+ database, for example on Neon, in Singapore. `vercel.json` places the functions there too.
2. Import the repository in Vercel and set `DATABASE_URL`. Add `LLM_API_KEY` and `LLM_PROVIDER=gemini` for the model; a free key from Google AI Studio is enough.
3. Deploy and open `/api/health`. It should report 120 restaurants and 3,000 dishes. The first request creates the tables and loads the data.

Any host that runs Node also works: `npm run build && npm start`, with `DATABASE_URL` set.

## Limits

- **A free Gemini key allows 15 requests a minute and 500 a day per model**, and a hard message needs three to five. That is about 100 to 150 hard messages a day, and as many again on the backup model. The backup model is slower and sometimes hangs. After that Genie runs on the rules, which get about six in ten of them right. Other assistants that connect over MCP bring their own model and are not affected.
- **Google reads the messages that go to Gemini**, with the recent chat, diet and allergies. The name and address are left out. On a free plan Google may use them to improve its products, so the start page says who reads them.
- A message that needs the model takes several seconds. Plain ones take a fraction of one.
- The dataset labels seven allergens. For anything else, such as sesame, Genie says the menus don't label it and asks a second time.
- Delivery goes to one of the listed areas in each city, not to a free-form address. No tool accepts an address, which also removes a target for injected text.
- `is_open` in the dataset decides whether a restaurant is open. `open_hours` is only shown.
- There is no payment. Orders are simulated, and one simulated minute lasts four seconds.

## AI usage log

| What | Tool | How it was used |
|---|---|---|
| Code, tests, evals and documentation | Claude Code (Claude Opus 5.6) | Wrote most of the code and text in this repository from the competition brief, the dataset and a design guide |
| Interface | The impeccable and website-design-stack skills for Claude Code | Design rules, and an automated check of the finished pages |
| Every eval request except the 40 sample intents | Claude Code | Written by the same model that wrote the planner and the prompt, so they share its blind spots |
| At run time | Gemini 3.5 Flash-Lite, with 3.1 Flash-Lite as backup | Answers the messages the rules can't be trusted with. Groq and OpenRouter also work |
