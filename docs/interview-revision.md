# Chess Project: Interview Revision

These notes cover the questions we practiced, with corrected answers based on this repository. Practice the ideas in your own words. Describe scaling proposals as future improvements, not features already implemented.

## 1. Introduce the project in 60–90 seconds

> I built a real-time multiplayer chess application where users can sign in, join a matchmaking queue, and play against another player.
>
> I used React and TypeScript for the frontend, Node.js with WebSockets for real-time communication, Clerk for authentication, and PostgreSQL for completed game history. The chess.js library handles move legality and game-ending conditions.
>
> An important design decision was making the server the source of truth. The frontend requests a move, but the server checks game membership, turn ownership, and move legality before broadcasting the updated position to both players.
>
> The app also supports reconnection. It keeps an active game in memory for 30 seconds after a disconnect. If the player returns within that window, the server restores their connection and sends the current position. A limitation is that unfinished games are lost if the server restarts, so persisting active games would be my next improvement.

## 2. Why WebSockets instead of regular HTTP requests?

> Chess needs real-time, two-way communication. Once connected, the client can send moves and the server can immediately broadcast updates to both players. WebSockets avoid repeatedly polling the server for an opponent's move and reduce the delay in receiving updates.

**Correction to remember:** HTTP does not require a new TCP three-way handshake for every request. HTTP keep-alive allows connections to be reused. The main reason here is bidirectional communication over a persistent connection.

## 3. Why validate moves on the server?

> We cannot trust the client. Someone could modify the frontend or send WebSocket messages directly to bypass frontend validation. The server checks that the user belongs to the game, that it is their turn, and that the move is legal using chess.js. Only accepted moves are broadcast to both players.

Frontend validation can improve feedback and highlight legal moves, but the server makes the final decision.

## 4. What happens when two players click Play?

> Both players already have authenticated WebSocket connections when they click Play. The first player joins the waiting queue. When another player joins, the server finds a connected waiting opponent and creates a game. The waiting player gets White, and the joining player gets Black. Both receive the same game ID, their color, and their opponent's ID.

Flow:

```text
Sign in → open WebSocket → authenticate → click Play → join queue
→ find connected opponent → create game → notify both players
```

Important details:

- Both players share one game ID; they have different player IDs.
- Disconnected waiting players are skipped during matchmaking.
- Duplicate queue entries and joining while already playing are rejected.
- A second live game connection for the same account is rejected.

## 5. How does the server identify the sender and protect another player's game?

> The client sends a Clerk session token when its WebSocket connects. The server verifies the token and uses its subject claim as the player ID. It associates that identity with the socket. For a move, it looks up that player's game and checks that the player is one of its two participants. It then checks turn ownership and move legality.

Remember the sequence:

```text
Authenticate identity → validate message → check game membership
→ check turn → validate chess move → update and broadcast
```

The client does not get to choose a trusted player ID or another game's membership.

## 6. How does reconnection restore a game?

> When a player disconnects, the server keeps the active game in memory and starts a 30-second timer. If the player reconnects, they authenticate again. The server finds their existing player and game using the verified player ID, replaces the old socket, and cancels the timer. It sends the current FEN, their color, game ID, and current turn information so the frontend can restore the position.

If the timer expires:

- The active game is removed and both players' game references are cleared.
- The opponent receives an `opponent-disconnected` message.
- No winner is declared and no forfeit is saved in the current implementation.

**Correction to remember:** Active games are not saved to PostgreSQL when someone disconnects. The reconnect window is 30 seconds, not 90.

## 7. What is FEN? How is it different from a board array or PGN?

> FEN stands for Forsyth–Edwards Notation. It is a compact string describing a chess position and associated state. We send it so the frontend can reconstruct the server's current position.

FEN contains six fields:

1. Piece placement
2. Side to move
3. Castling rights
4. En passant target square
5. Half-move counter
6. Full-move number

| Representation | Purpose |
| --- | --- |
| `chess.fen()` | String representing a position and associated state |
| `chess.board()` | 2D array used to render the pieces |
| PGN | Game notation containing a move sequence and potentially headers |
| SAN | Notation for an individual move, such as `Nf3` or `Qh4#` |

**Correction to remember:** FEN is not a 2D array and does not contain the full move history. It cannot independently restore repetition history.

## 8. What happens if the server restarts? How would you improve it?

> Currently, active games live in server memory. A restart closes the sockets and loses unfinished games. Clients attempt to reconnect, but the restarted server cannot restore those games. I would persist active game state and move history in a shared store so a server can restore the game after reconnection.

For availability, a future design could run multiple server instances behind a load balancer, with shared persistence and coordinated updates.

Important distinctions:

- A second server alone does not solve state loss; it needs access to the saved game state.
- Existing sockets still disconnect when their server stops. The goal is recovery with minimal interruption.
- Save enough move history for rules such as threefold repetition, not just the latest FEN.
- The current frontend does not automatically send both users to the main menu after a server restart.

## 9. How would you prevent conflicting updates across two servers?

> I would serialize updates for each game using a shared coordination mechanism. With PostgreSQL, a server could begin a transaction, lock the game's row, read its latest state, validate the move, save the new state, and commit. Another server updating that game would wait and then validate its request against the latest committed state.

An in-memory lock cannot coordinate separate server processes. Locking prevents conflicting updates; failover handles server failure. If a database connection closes before its transaction commits, the database rolls back the transaction and releases its locks.

**This is a proposed improvement.** The current application runs active games in a single server process.

## 10. Why PostgreSQL, and how are games and moves related?

> Games and moves have a clear structure and relationship, which fits a relational database. PostgreSQL provides transactions, constraints, and indexes. Each completed game has one record in `games`, and its individual moves are stored in `game_moves`, linked through the game ID. This is a one-to-many relationship.

| Table | Main data |
| --- | --- |
| `games` | Game ID, White and Black player IDs, result, end reason, timestamps, final FEN, PGN, and move count |
| `game_moves` | Game ID, ply number, color, SAN, source square, destination square, and promotion choice |

`game_moves.game_id` references `games.id`. The composite primary key `(game_id, ply)` gives each half-move a unique position within its game. Player IDs are Clerk identities stored as text; this schema does not have a local players table.

## 11. What is a transaction, and why use one for saving history?

> A transaction groups database operations into one unit. If all operations succeed, we commit. If one fails, we roll back. We insert the completed game and its moves in one transaction so history cannot contain a newly saved game with missing move records because part of the save failed.

```text
BEGIN → insert game → insert moves → COMMIT
                         failure → ROLLBACK
```

**Correction to remember:** This database transaction happens when saving a completed game, not after every live move.

## 12. How do you prevent unauthorized access to saved history?

> The server identifies the user from their verified token. When they request a saved game, the database query checks both the game ID and whether the authenticated user is the White or Black player. If they are neither, the server returns Game not found. Changing the requested game ID alone does not grant access.

The query follows this pattern:

```sql
WHERE id = $1
  AND (white_player_id = $2 OR black_player_id = $2)
```

The game list is also filtered to the authenticated user's games.

**Authentication** answers “Who are you?” **Authorization** answers “Can you access this game?” Saved games contain player IDs, not session tokens.

## 13. Why use the verified token's player ID instead of a frontend player ID?

> A user can change a player ID sent by the frontend and try to impersonate someone else. The server verifies the Clerk token's signature, issuer, expiry, and not-before claim when present, then uses the subject claim as the identity. Modifying the signed token's identity would invalidate its signature.

The server trusts verified claims, not arbitrary identity fields in client messages.

## 14. What happens if someone bypasses the UI and sends an illegal move?

> The server validates the message structure, finds the authenticated player's game, checks membership and turn ownership, and then uses chess.js to validate the move. An illegal move produces an error to the sender. The position and turn remain unchanged, and no move update is broadcast.

The game can continue when the player submits a legal move.

## 15. Why broadcast FEN instead of independently replaying moves in each frontend?

> The server is the single source of truth. Broadcasting its accepted FEN lets each frontend render the same authoritative position. Applying moves to outdated local state could cause errors or inconsistent boards. FEN also makes restoring a reconnecting client's board straightforward.

The two clients may receive updates at different times because their network latency differs. They are not guaranteed to update at exactly the same instant.

FEN supports synchronization. Server-side validation prevents illegal client requests from changing the actual game.

## 16. How would you test an illegal move?

> I would record the starting FEN and current player, submit an illegal move such as e2 to e5, and assert that the FEN and current player are unchanged. I would check that the sender receives an error and neither player receives a move broadcast. Finally, I would submit a legal move to confirm the game still works.

Existing regression coverage checks the unchanged position, unchanged turn, error response, and a successful legal move afterward. Checking that neither socket receives a move broadcast is an additional assertion to add.

Other existing server tests cover:

- Out-of-turn moves and unauthorized game access
- Invalid move structures
- All four promotion choices
- Active-game and queued-player reconnection
- Ignoring a stale socket's close event after replacement
- Skipping disconnected players during matchmaking
- Duplicate live connections
- Starting a rematch while the completed game's save is pending

The tests use fake sockets and a stub history store. They do not test live Clerk verification or real PostgreSQL integration.

## 17. How does React update the board after a valid move?

> The WebSocket message handler reads the server's FEN and creates a new chess.js instance from it. It calls board() to get the 2D array and updates React state using setBoard(). That state update triggers a render, and the Chessboard component displays the pieces at their new positions. We also update whose turn it is.

```text
WebSocket move message → new Chess(fen) → board()
→ setBoard(...) → React renders updated pieces
```

WebSockets deliver the data; React state changes trigger the screen update.

## 18. Why close sockets and clear reconnect timers on unmount?

> When the component unmounts, its screen no longer needs that connection. Cleanup closes the socket, clears any pending reconnect timer, and stops further reconnect attempts. Otherwise, a timer could reconnect after the user leaves, creating unwanted connections and unnecessary background work.

Remember:

- The reconnect retry timer runs in the browser.
- The 30-second grace timer runs on the server.
- The frontend uses capped exponential retry delays: 1, 2, 4, 8, then 10 seconds. The retry count resets when a socket opens.
- Close code `1008` stops automatic retries for policy failures, such as rejected authentication or a duplicate account connection.
- A game ending does not require closing its socket immediately; the same connection can be used to queue again.

## 19. What is an index, and how does it help fetch a player's games?

> An index is a separate lookup structure that can help PostgreSQL find matching rows without scanning the entire table. History queries filter by the White or Black player ID and sort by completion time. Indexes on those fields can improve these queries as the number of completed games grows.

The actual schema has:

```sql
CREATE INDEX games_white_player_idx
  ON games(white_player_id, completed_at DESC);

CREATE INDEX games_black_player_idx
  ON games(black_player_id, completed_at DESC);
```

The query planner decides whether and how to use indexes. They take extra storage and add maintenance work during writes. An index is not a sequential number assigned to every row or query.

## 20. Which environment variables does the app need?

| Variable | Location | Purpose |
| --- | --- | --- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Frontend | Public key identifying the Clerk instance |
| `VITE_WS_URL` | Frontend | WebSocket address; defaults to `ws://localhost:8080` |
| `DATABASE_URL` | Backend | PostgreSQL connection string |
| `CLERK_ISSUER` | Backend | Expected token issuer |
| `CLERK_JWKS_URL` | Backend | HTTPS endpoint for public token-verification keys |

> Vite embeds variables prefixed with VITE_ in the browser bundle, so users can read them. Clerk's publishable key is intended to be public. Secret keys and database credentials must stay on the backend. This implementation verifies tokens with public signing keys and does not require a Clerk secret key.

The backend reads process environment variables; it does not automatically load a `.env` file.

For deployment, use `wss://` with an HTTPS frontend and configure a proxy that supports WebSocket upgrades. The frontend host needs an `index.html` fallback for routes such as `/game` and `/history`.

## 21. What was the biggest challenge, and what would you improve next?

Use this answer if it matches your experience:

> The biggest challenge was keeping both players' boards consistent during real-time play and reconnection. I addressed this by making the server the source of truth. It checks identity, turn ownership, and move legality, then broadcasts the accepted position as FEN. React uses that position to update the board.
>
> Reconnection added another challenge because the returning player needed to resume the existing game. The server retains the game for 30 seconds, identifies the player through Clerk, replaces their socket, and sends the current position.
>
> My next improvement would be persisting active games so server restarts do not lose them. I would also add integration tests for the complete WebSocket, authentication, and database flow.

Other current limitations worth knowing:

- One server process owns the queue and active games.
- No clocks, resignation controls, or draw-offer controls.
- Failed completed-game saves are logged but not retried.
- Expired disconnections do not record a winner or history entry.

## Code map for revision

| File | What to revise |
| --- | --- |
| [`server/src/index.ts`](../server/src/index.ts) | WebSocket authentication and message routing |
| [`server/src/auth.ts`](../server/src/auth.ts) | Clerk token verification |
| [`server/src/gameManager.ts`](../server/src/gameManager.ts) | Queue, membership checks, reconnect timers, and game lifecycle |
| [`server/src/game.ts`](../server/src/game.ts) | Turn checks, chess.js validation, broadcasts, and results |
| [`server/src/gameHistoryStore.ts`](../server/src/gameHistoryStore.ts) | Transactions and history authorization queries |
| [`server/sql/schema.sql`](../server/sql/schema.sql) | Tables, constraints, and indexes |
| [`frontend/src/hooks/useSocket.tsx`](../frontend/src/hooks/useSocket.tsx) | Authentication message, retries, and cleanup |
| [`frontend/src/pages/Game.tsx`](../frontend/src/pages/Game.tsx) | Message handling, FEN loading, and React state |
| [`frontend/src/components/chessboard.tsx`](../frontend/src/components/chessboard.tsx) | Piece selection, move requests, and promotion UI |
| [`frontend/src/pages/History.tsx`](../frontend/src/pages/History.tsx) | Listing and viewing completed games |
| [`server/test/gameplay.test.js`](../server/test/gameplay.test.js) | Gameplay regression tests |

## Last-minute reminders

- Say **chess.js**, **FEN**, and **TCP three-way handshake**.
- HTTP can reuse connections; WebSockets provide persistent two-way messaging.
- Both players share one game ID and have separate player IDs.
- Connections authenticate before joining the queue.
- The server owns the actual game state; React renders it.
- Active games live in memory; completed games live in PostgreSQL.
- Reconnection grace is **30 seconds**; expiry does **not** award a win.
- FEN is a position string, the board array renders pieces, and PGN records moves.
- Saved history stores player IDs, not tokens.
- Transactions prevent partial saves; indexes can speed up lookups.
- Shared persistence, multiple servers, and distributed locking are proposed improvements.
- Explain test steps and assertions when asked how you would test something.
