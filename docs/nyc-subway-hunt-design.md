# Out of Sight · NYC Subway Hide-and-Seek

**Working design for the citywide game**

Out of Sight is an in-person game inspired by *Jet Lag: The Game*. One player hides at a New York City subway station complex. The seeker travels through the subway system and asks questions to narrow down the hiding station. Every three questions give the hider a curse card. The seeker decides how much information to gather before making a move, and the hider decides when to play the cards they earn. [Jet Lag’s NYC Hide + Seek](https://nebula.tv/jetlag/season-135-hide-seek-nyc/)

## The board

The game covers the full NYC subway network. Any subway station complex on the board can be the hiding station, including stations outside Manhattan. Use the checked-in MTA station dataset for station names, coordinates, and service lists. Its current snapshot contains 424 complexes and excludes Staten Island Railway. Whether to add that separate rail system is open.

Treat each complex as one guessing target. A complex can have multiple services and entrances. Keep stations with the same name distinct using their services and complex IDs.

## The round

1. The hider privately locks their hiding station. The seeker starts with the full candidate board.
2. During the search, the seeker can ask **Transit**, **Radar**, or **Direction** questions in any order. Each family can be used as many times as the seeker wants. The server answers automatically and updates the candidate map.
3. At question 3, 6, 9, and each subsequent multiple of three, the hider receives one curse card. All three question families contribute to the same count. The question answer still goes to the seeker when it earns the hider a card.
4. The hider can hold up to **three cards** and chooses when to play them. When the seeker sees a photo or backtrack curse while on a train, they get off at the next station where they can safely exit and follow the card. Hider time bonuses add to the score without requiring action from the seeker.
5. The seeker has **unlimited station guesses**. Each wrong guess adds **five minutes** to the hider’s score. A correct guess identifies the station and stops the demo clock. The players simulate the meetup and confirm the catch.
6. The round has **no time limit**. The hider’s score is elapsed search time, plus played time bonuses, plus five minutes per wrong guess. A 15-minute search with a one-minute bonus and zero wrong guesses scores **16 minutes**.

## Question families

Reuse the current question inputs and the server’s candidate filtering as the baseline. Remove the eight-question limit for this design. The existing Radar and Direction check-in rules carry forward as a starting point.

| Family | What the seeker asks | What the server checks today |
| --- | --- | --- |
| **Transit** | Does a chosen subway service stop at the hiding complex? | Checks the station dataset’s service list, then keeps complexes that match the yes or no answer. No check-in is required. The current answer text includes the hidden complex’s name. Before shipping this version, change it to a plain yes or no about the chosen service so the question preserves the deduction. |
| **Radar** | Is the hiding station within 500 m, 1 km, 2 km, or 5 km of the reference station? | Requires check-in at the reference station. Measures straight-line distance between station coordinates. Answers “Yes” or “No.” The map filters by station pins using the selected radius. |
| **Direction** | Is the hiding station north, south, east, or west of the reference station? | Requires check-in at the reference station. Compares latitude or longitude. An exact boundary returns no. The current map filtering also accounts for the existing 500 m candidate-zone allowance. |

A repeated question is allowed. Count each question the server successfully answers once. A rejected request or a network retry of the same submission earns no additional progress. For example, one Transit, one Radar, and one Direction question earn the first curse. Three Transit questions also earn one.

## Curse cards

The deck has three curse types.

| Type | Effect | Example |
| --- | --- | --- |
| **Seeker challenge** | When played, requires the seeker to complete one of the three photo challenges listed below. | Photograph a painting at a Bilt-integrated restaurant. |
| **Hider time bonus** | Adds time to the hider’s recorded hiding score. | Add one minute to a 15-minute search for a score of 16 minutes. |
| **Go back one stop** | The seeker returns one stop and confirms it in the app. Completion is trust-based. | |

A played time bonus adds its stated value to the hider’s score. A photo upload, explicit photo skip, or backtrack confirmation clears the active curse. Hider time-bonus cards apply immediately. The citywide hunt awards one card every three answered questions when there is room in the hand.

## Seeker challenge cards

Each Seeker Challenge curse requires exactly one of these three challenges.

1. Go to a restaurant integrated with Bilt and take a photo of a painting there.
2. Find a convenience store with a cat and take a photo with the cat.
3. Go to a halal cart and take a photo of its menu.

Each photo challenge shows an **Upload photo** button on the seeker’s screen. A successful upload completes the challenge. The server records completion and discards the image. **Skip photo challenge** clears the curse and records it as skipped.

All three photo challenges connect the hunt to Bilt. Use Member MCP to find venue suggestions near the seeker for the active challenge category. The preview assumes the restaurant, convenience store, and halal cart can participate. A search result alone does not establish whether a particular venue is eligible. Checkout is outside the current flow and could be added later for harder challenges involving a purchase.

## Hider exploration with String

Waiting to be found is part of the physical experience. After locking a hiding station, the hider can open **Explore nearby** to discover hidden gems within **500 m of the locked station complex**. The hider can explore on foot during the search while the game keeps the station fixed as the seeker’s guessing target. The seeker receives the usual clues and curse effects. Nearby recommendations and any places the hider visits stay on the hider’s screen.

**What String does.** The String track asks teams to build with its agentic browser. In Out of Sight, the proposed browser task is to research public places near the locked station and return a short list with a name, a reason to visit, and a source link. The game checks the 500 m limit with the station and place coordinates before displaying a recommendation. The track announcement confirms the browser integration requirement. Venue coverage, location data, and the end-to-end workflow still need validation. [EEG/Hack #string-track](https://discord.com/channels/1579693277765181472/1581108754089513102) · [String hackathon page](https://usestring.ai/eeg-hackathon)

**Hackathon simulation.** Show the hider locking a station, opening **Explore nearby**, and seeing String-derived recommendations that pass the radius check. The seeker continues the separate hunt and guesses the locked complex. Explain that the simulation demonstrates the two player experiences and that walking to the recommended places is part of the physical game. A failed or empty lookup leaves the hunt playable.

**Capture in the simulation.** A correct guess stops the demo clock. The players use the existing capture code to simulate a meetup and confirm the catch.

## Open questions

- **Card draw.** The preview cycles through the deck for reproducible demos and skips a draw when the hider already has three cards. The eventual draw order and full-hand policy can be revisited.
- **Bilt coverage.** Verify that Member MCP has useful results for convenience stores and halal carts. The live lookup previously verified restaurant discovery.
- **String demo.** Validate the live workflow with the station that the hider chooses. The hider can use any station on the board.
- **Physical meetup.** Define how players meet in an in-person session after a correct guess.

## Playable preview

Use **Create Citywide Hunt** on the home screen. Join a second player with the invite link. The host starts the round and the hider locks a station. The older virtual modes and rehearsals have their existing entry points.

- For a photo curse, the seeker can optionally generate a Bilt pairing code in a hosted room. Run `python3 scripts/bilt-member.py --near "Union Square, Manhattan, New York, NY" --challenge restaurant` with the hosted Supabase URL and publishable key configured. Use `cat` or `cart` for the other challenge categories. The operator selects a result and pastes the pairing code. The seeker can complete the challenge by uploading a photo.
- Set `STRING_API_KEY` on the local Node server or in the Supabase Edge Function secrets to enable live **Explore nearby**. The server uses a String browser action to read public Wikipedia geosearch results and filters the results to 500 m before returning them to the hider. [String browser actions](https://docs.usestring.ai/fetch/browser-actions) · [Wikipedia geosearch](https://www.mediawiki.org/wiki/API:Geosearch)
