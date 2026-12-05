# Chess Project: Code Interview Revision

Use this alongside [the concepts and answer guide](interview-revision.md). That guide explains the project; this one explains where the behavior lives, how the code implements it, and why those choices matter.

For each topic, practice this answer structure:

> “I implemented it in **file/function**. It works by **specific steps**. I chose this because **reason**. Its current limitation is **tradeoff**, which I would improve by **next step**.”

Snippets below are excerpts or shortened versions of the repository code. Follow the file links to read complete implementations. Proposed improvements are explicitly identified; they are not implemented features.

## 1. Find your way around the code

| Responsibility | File and main entry points |
| --- | --- |
| Start server, authenticate connections, route messages | [`server/src/index.ts`](../server/src/index.ts): connection and message callbacks |
| Verify Clerk JWTs | [`server/src/auth.ts`](../server/src/auth.ts): `verifyClerkSessionToken`, `getSigningKey` |
| Represent a player and their current socket | [`server/src/player.ts`](../server/src/player.ts): `Player` |
| Matchmaking, membership, reconnection, completion | [`server/src/gameManager.ts`](../server/src/gameManager.ts): `GameManager` |
| Chess rules, turns, move broadcasts, results | [`server/src/game.ts`](../server/src/game.ts): `Game` |
| Persist and retrieve completed games | [`server/src/gameHistoryStore.ts`](../server/src/gameHistoryStore.ts): `GameHistoryStore` |
| Tables, constraints, indexes | [`server/sql/schema.sql`](../server/sql/schema.sql) |
| Mount React and provide Clerk context | [`frontend/src/main.tsx`](../frontend/src/main.tsx) |
| Browser routes | [`frontend/src/App.tsx`](../frontend/src/App.tsx) |
| Connect, authenticate, retry, clean up sockets | [`frontend/src/hooks/useSocket.tsx`](../frontend/src/hooks/useSocket.tsx): `useSocket` |
| Handle game events and store display state | [`frontend/src/pages/Game.tsx`](../frontend/src/pages/Game.tsx) |
| Render squares, select pieces, request moves | [`frontend/src/components/chessboard.tsx`](../frontend/src/components/chessboard.tsx) |
| List completed games and show moves | [`frontend/src/pages/History.tsx`](../frontend/src/pages/History.tsx) |
| Sign-in controls and display-name editing | [`frontend/src/components/auth.tsx`](../frontend/src/components/auth.tsx) |
| Test helpers and regressions | [`server/test/`](../server/test/) |

## 2. How did you start the WebSocket server?

**Where:** `server/src/index.ts`.

```ts
const httpServer = createServer();
const wss = new WebSocketServer({ server: httpServer });
const gameHistory = new GameHistoryStore();
const gameManager = new GameManager(gameHistory);
```

The HTTP server accepts the initial connection upgrade. The `ws` library handles WebSocket connections attached to that server.

**Why are the manager and history store outside the connection callback?** They are shared across clients. Matchmaking needs to see players from different connections, and games must remain accessible when a socket is replaced.

**Why inject `gameHistory` into `GameManager`?** The manager uses persistence without constructing its own database pool. Tests can supply a history stub instead of connecting to PostgreSQL. This is dependency injection through the constructor.

```ts
void gameHistory.initialize()
  .then(() => httpServer.listen(8080))
```

The server starts listening after schema initialization succeeds. Startup failure is logged and the pool is closed. `void` discards the Promise value; it does not block execution, make a Promise synchronous, or handle rejection by itself. The following `.catch()` handles rejection.

**Say it:** “I create one shared manager and history store at startup, attach WebSockets to the HTTP server, and start listening after database initialization.”

## 3. Why is `player` inside the connection callback?

**Where:** `wss.on("connection", ...)` in `server/src/index.ts`.

```ts
wss.on("connection", (ws) => {
  let player: Player | null = null;
  let authenticating = false;

  ws.on("message", async (data) => {
    // Parse, authenticate, then route the message.
  });
});
```

Each connection gets its own callback scope. Its message handler retains access to that connection's `player` and `authenticating` variables through a closure.

- `player === null`: the socket has no verified identity yet.
- `authenticating`: verification is in progress.
- Once verification succeeds, subsequent messages use that socket's authenticated player.

**Why the flag?** JWT verification can await a network request for signing keys. Other messages may arrive while that request is pending. The flag prevents overlapping authentication attempts on the same connection.

**Likely question:** “Why not put `player` at module scope?”

> “That would share one mutable identity across all connections. Each socket needs its own authenticated identity, while the manager needs shared access to all games.”

## 4. How do you parse and route client messages?

**Where:** the message callback in `server/src/index.ts`.

```ts
message = JSON.parse(data.toString());
if (!message || typeof message !== "object" || Array.isArray(message)) {
  throw new Error("Expected a message object");
}
```

Messages are JSON objects with a `type`. Parsing is inside `try/catch` because malformed input can throw. A valid JSON value such as `null` is also rejected because it is not a usable message object.

After authentication, a switch delegates work:

```ts
case "join-queue":
  gameManager.addToQueue(player);
  break;
case "make-move":
  await gameManager.handleMove(player, message.move);
  break;
```

Other cases handle `list-games` and `get-game-history`. Unknown types receive an error.

**Why delegate?** The transport layer parses and routes messages. The manager owns game coordination. The `Game` owns chess behavior. The history store owns SQL. This keeps responsibilities understandable and testable.

**Does the TypeScript message type validate network data?** No. Types disappear at runtime. Actual input still needs runtime checks. The current implementation has basic checks; a full message schema validator would be a future improvement.

## 5. How did you implement authentication?

**Where:** `index.ts` calls `verifyClerkSessionToken()` in `auth.ts`.

```ts
if (message.type !== "authenticate" || typeof message.token !== "string") {
  ws.send(JSON.stringify({ type: "error", message: "Authentication required" }));
  return;
}
```

The token-verification flow is:

1. Split the JWT into three parts.
2. Decode its header and require `RS256` and a key ID, `kid`.
3. Find the public signing key from the configured HTTPS JWKS endpoint.
4. Verify the signature over the encoded header and payload.
5. Check the subject, expected issuer, expiration, and not-before claim when present.
6. Return `claims.sub` as the player ID.

```ts
const validSignature = verifySignature(
  "RSA-SHA256",
  Buffer.from(`${parts[0]}.${parts[1]}`),
  publicKey,
  Buffer.from(parts[2], "base64url")
);
```

**Why is decoding insufficient?** Anyone can create encoded JSON. Signature verification establishes that the signed contents were issued using the corresponding private key and were not modified.

**Why verify the issuer and time claims too?** A valid signature alone does not establish that a token belongs to the configured instance or is currently usable.

**Why cache signing keys?** `getSigningKey()` reuses a matching key for up to five minutes. A missing key or expired cache triggers a fetch. This avoids fetching the keys for every normal authentication while allowing refreshes.

The backend uses public keys; it does not need Clerk's private signing key. The browser's publishable key is not the JWT verification key.

**Limit:** Authentication happens when the socket connects. The current code does not periodically revalidate that established connection after the token expires. Do not claim continuous session verification.

## 6. Why create a `Player` class?

**Where:** `server/src/player.ts`.

```ts
class Player {
  id: string;
  ws: WebSocket;
  gameId: string | null = null;
}
```

It groups identity, the current transport connection, and the current game reference.

```ts
reconnect(ws: WebSocket) {
  this.ws = ws;
}
```

**Why replace the socket instead of always creating a new player?** Games and the queue refer to the existing `Player` object. Reusing it preserves identity checks and turn references after reconnection.

`sendMessage(message: unknown)` serializes a message only if the socket is open. `unknown` does not mean the message has been runtime-validated; it simply accepts an unspecified value for serialization.

**Important JavaScript point:** `player === game.player1` checks object identity. Two separate objects with the same `id` are not equal with `===`.

## 7. Why these arrays and maps in `GameManager`?

**Where:** `server/src/gameManager.ts`.

```ts
private waitingPlayers: Player[] = [];
private connectedPlayers = new Map<string, Player>();
private disconnectTimers = new Map<Player, ReturnType<typeof setTimeout>>();
public activeGames = new Map<string, Game>();
```

| Structure | Reason |
| --- | --- |
| Waiting array | Preserves queue order and allows finding the first connected opponent |
| Connected-player map | Looks up a live connection by player ID and rejects duplicates |
| Timer map | Tracks which disconnect timer belongs to each retained player object |
| Active-game map | Looks up a game by game ID |

**Complexity follow-up:** Queue searches and removals are linear in queue size. Finding an existing game for a returning player currently scans active games. Map lookups avoid a full scan for the operations keyed directly by ID, but this does not make all matchmaking constant time.

**Future improvement:** Maintain an explicit player-to-game index and use a queue design suited to a larger player population. Multiple servers would also need shared state and coordination.

## 8. How did you implement matchmaking?

**Where:** `addToQueue()` and `startGame()` in `gameManager.ts`.

First reject an account already queued or playing. Then find a connected opponent:

```ts
const opponentIndex = this.waitingPlayers.findIndex(
  (waiting) => waiting.ws.readyState === WebSocket.OPEN
);
const opponent = opponentIndex >= 0
  ? this.waitingPlayers.splice(opponentIndex, 1)[0]
  : undefined;
```

If found, remove that opponent and start a game. Otherwise, append the joining player and send `waiting`.

**Why not simply `shift()`?** The first waiting player might be disconnected but still inside the grace window. Matching against that socket would start a game without a connected opponent. Searching skips them while preserving their place for reconnection.

`startGame()` constructs a `Game`, sets both players' `gameId`, adds it to `activeGames`, and sends `game_started` to each socket. The waiting player is White; the joining player is Black.

**Say it:** “This is simple queue-based matchmaking, with no rating or skill matching. It chooses the first connected waiting opponent.”

## 9. How do you validate a move request before chess rules?

**Where:** `GameManager.handleMove()`.

The method checks:

1. `from` and `to` are valid square strings.
2. An optional promotion value is one of `q`, `r`, `b`, or `n`.
3. The authenticated player has a game ID.
4. That game exists.
5. The player object is one of that game's two participants.

```ts
typeof move?.from !== "string" || !/^[a-h][1-8]$/.test(move.from)
```

The regex anchors require one file letter and one rank digit, such as `e2`. It validates a square's format; it does not establish that moving from it is legal.

```ts
if (player !== game.player1 && player !== game.player2) {
  player.sendMessage({ type: "error", message: "You are not a player in this game" });
  return;
}
```

**Why derive the game from `player.gameId`?** The server uses its own association with the authenticated player, rather than trusting a client to select which game they can modify.

**What does `move as MoveInput` do?** It tells TypeScript to treat the value as that type. It does not perform conversion or validation. The preceding runtime checks are what protect this boundary.

## 10. Where do turns and chess legality get enforced?

**Where:** `Game.makeMove()` in `server/src/game.ts`.

```ts
if (player !== this.currentTurn) {
  player.sendMessage({ type: "not-your-turn", /* message omitted */ });
  return false;
}

let result;
try {
  result = this.board.move(move);
} catch {
  player.sendMessage({ type: "error", message: "Invalid move" });
  return false;
}
```

The method first rejects a finished game and the wrong player. Then chess.js checks and applies the chess move. An invalid move returns early, before changing `currentTurn` or broadcasting.

After success:

```ts
this.currentTurn =
  this.currentTurn === this.player1 ? this.player2 : this.player1;
```

**How do you prevent moving an opponent's piece?** Turn ownership identifies which player may act, and chess.js enforces which side may legally move in the current position. There is no separate ownership record for each individual piece in the manager.

**Why use chess.js?** It handles chess-specific rules, including king safety, castling, en passant, and promotion. The application still owns authentication, game membership, connections, and persistence.

**Why return a boolean?** The manager can distinguish an accepted move from a rejected one before checking whether it needs to save a completed game.

## 11. How do both players receive a valid move?

**Where:** `Game.broadcast()` and the successful part of `makeMove()`.

```ts
this.broadcast({
  type: "move",
  move: result,
  fen: this.board.fen(),
  board: this.board.board(),
  payload: move,
  currentTurn: this.currentTurn.id,
});
```

`broadcast()` sends to the two players of this game, not every connected user. The current frontend uses the FEN to rebuild its displayed position.

**Why send the turn ID rather than the Player object?** The client needs a small identifier, not server-internal state such as socket references. It also avoids trying to serialize the complete object graph.

**Is every field required?** The current payload includes redundant representations. A future protocol cleanup could keep only the fields clients actually need. Do not claim the current protocol sends only FEN.

**Do both clients receive it simultaneously?** No; network delay can differ. Each receives the same accepted position when delivery succeeds.

## 12. How do you detect and handle game completion?

**Where:** `Game.makeMove()`, `getGameOverMessage()`, `result()`, and `GameManager.handleMove()`.

After a successful move, chess.js checks `isGameOver()`. The game broadcasts `game-over`; helper methods distinguish checkmate, stalemate, and other draws.

For checkmate, the side whose turn it is has lost:

```ts
if (this.board.isCheckmate()) {
  return this.board.turn() === "b" ? "1-0" : "0-1";
}
return "1/2-1/2";
```

`1-0` means White won; `0-1` means Black won; `1/2-1/2` means draw. These results describe completed chess-rule outcomes, not disconnect forfeits.

The manager removes the game, clears disconnect timers, and clears both players' game IDs **before awaiting** the history save.

**Why before the database await?** A player can queue again while the previous game's write is pending. If cleanup happened afterward, completion of that old write could clear references belonging to a newly started game.

**Tradeoff:** The game-over message and memory cleanup happen before database persistence finishes. A successful game-over notification does not guarantee the history write succeeded. Save failures are logged and are not currently retried.

## 13. How did you handle disconnects and stale sockets?

**Where:** `disconnected()` in `gameManager.ts`, called by the socket close handler in `index.ts`.

```ts
if (player.ws !== socket) return;
```

This compares the closing socket with the player's current socket. An old socket can close after a replacement has connected. Without this guard, the old close event could incorrectly disconnect the newly restored player.

For a queued or active player, the server starts a 30-second timer. On expiry it checks the socket identity again, removes the player from the queue, and closes any remaining active game. It notifies the opponent and clears both game references.

```ts
timer.unref();
this.disconnectTimers.set(player, timer);
```

**Why `unref()`?** The timer should not by itself keep the Node.js process alive. It does not cancel the timer or remove it from the map.

**Does play pause immediately when one player disconnects?** There is no explicit pause flag. The game is retained during the grace window, and valid moves are still governed by the existing turn checks.

## 14. How does reconnection preserve the same game?

**Where:** `connectPlayer()` and `sendConnectionState()` in `gameManager.ts`.

The server looks for an existing player among connected players, the queue, or active games. A still-open socket is rejected as a duplicate. For a reconnectable player it:

1. Clears their disconnect timer.
2. Replaces their socket on the same `Player` object.
3. Registers the new connection.
4. Sends `game-resumed` with the game ID, color, FEN, and turn ID, or sends `waiting` if still queued.

**Why preserve the Player object?** `Game.currentTurn` and membership checks use object references. Preserving the object makes those references continue to identify the same player.

**Why can't PostgreSQL restore an active game here?** The current database path stores completed games only. The reconnect implementation depends on the original server process still holding the active game.

## 15. How do database pooling and initialization work?

**Where:** constructor and `initialize()` in `gameHistoryStore.ts`.

```ts
this.pool = new Pool({ connectionString });
```

The store uses a pool to reuse database connections rather than creating a fresh connection for every query. It requires `DATABASE_URL` and registers a pool-error handler.

`initialize()` reads `sql/schema.sql` relative to the compiled server directory and executes it. The schema uses `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`.

**Is this a full migration system?** No. It initializes missing objects, but it does not manage arbitrary changes to existing table definitions. Versioned migrations would be a future improvement.

## 16. How did you write the transaction for completed history?

**Where:** `saveCompletedGame()` in `gameHistoryStore.ts`.

The structure is:

```ts
const client = await this.pool.connect();
try {
  await client.query("BEGIN");
  // Insert the game, then its moves.
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
}
```

**Why acquire one client?** All statements in a transaction must run on the same database connection. Separate `pool.query()` calls do not guarantee that.

**Why `finally`?** The connection must return to the pool after either success or failure. Otherwise, repeated requests can exhaust the pool.

**Why rethrow?** The manager must know the save failed so it can log that failure.

The game insert saves player IDs, result, reason, timestamps, final FEN, PGN, and move count. `history({ verbose: true })` supplies individual moves for the second insert.

**Why `ON CONFLICT DO NOTHING`?** It avoids duplicate rows for the same primary keys. It does not implement automatic retries or repair inconsistent records, and it is not a replacement for transaction handling.

## 17. How did you safely insert many moves?

**Where:** the bulk move insert in `saveCompletedGame()`.

Each move has seven stored values. The code computes placeholder offsets:

```ts
const offset = index * 7;
values.push(game.id, index + 1, move.color, move.san,
  move.from, move.to, move.promotion ?? null);
```

It builds placeholder groups like:

```sql
VALUES ($1, $2, $3, $4, $5, $6, $7),
       ($8, $9, $10, $11, $12, $13, $14)
```

**Why is constructing this SQL different from concatenating user input?** Only placeholder positions are generated in the SQL text. Actual values are passed separately as parameters, so they are treated as data.

**Why one bulk insert?** It avoids a separate database round trip per move. Extremely large batches could need chunking because query parameters and payloads have limits; this implementation does not add chunking.

## 18. Where is history authorization enforced?

**Where:** `listForPlayer()` and `getForPlayer()` in `gameHistoryStore.ts`.

```sql
WHERE id = $1
  AND (white_player_id = $2 OR black_player_id = $2)
```

The game ID comes from the request; the player ID comes from the verified socket identity. If no authorized game row exists, the store returns `null` and the manager returns `Game not found`.

Only after an authorized game is found does the store load its moves, ordered by `ply`.

**Why not just hide the link in React?** Frontend controls can be bypassed. The database query enforces the actual access boundary.

**Why aliases such as `white_player_id AS "whitePlayerId"`?** They map database snake_case columns to the camelCase objects used by the application.

## 19. Explain the schema and indexes

**Where:** `server/sql/schema.sql`.

- `games.id` is the game's primary key.
- `game_moves.game_id` references that game.
- `(game_id, ply)` is the moves table's composite primary key.
- `ON DELETE CASCADE` removes associated moves if a game is deleted.
- `CHECK (color IN ('w', 'b'))` restricts move colors.
- `TIMESTAMPTZ` stores timestamp instants with timezone-aware handling.

```sql
CREATE INDEX IF NOT EXISTS games_white_player_idx
  ON games(white_player_id, completed_at DESC);
```

There is a corresponding Black-player index. They support the history query's player filters and completion-time ordering; the planner decides the actual execution plan.

**Follow-up:** “How would you prove an index helps?”

> “I would compare query plans and timings with representative data using EXPLAIN ANALYZE. I would not assume an index is always faster, especially for small tables.”

There is no local players table in the schema. Player IDs are Clerk identities stored as text.

## 20. How does the frontend get authentication and routes?

**Where:** `frontend/src/main.tsx`, `App.tsx`, and `components/auth.tsx`.

`main.tsx` reads `VITE_CLERK_PUBLISHABLE_KEY`, checks it exists, and wraps the app with `ClerkProvider`. Components use Clerk hooks and UI controls within that context.

`App.tsx` defines `/`, `/game`, and `/history` using React Router. Game and history pages wait for auth loading and redirect signed-out users home.

**Is the redirect security?** It improves navigation. Server-side token verification and membership checks enforce security.

**Why `StrictMode`?** It enables development checks, including an extra effect setup/cleanup cycle. Effects must clean up correctly; Strict Mode is not a security control.

The profile editor uses a controlled input, trims the display name, prevents default form submission, calls `user.update({ firstName: name })`, and shows saving/error state. A display name is profile data; it is not the trusted game identity.

## 21. How did you write the reusable socket hook?

**Where:** `frontend/src/hooks/useSocket.tsx`.

```ts
useSocket(url, getSessionToken, intent)
```

It keeps the current open socket in React state and manages the connection lifecycle inside `useEffect`.

Connection steps:

1. Obtain a session token.
2. Stop if the effect was cleaned up while awaiting it.
3. Create a WebSocket.
4. On open, expose the socket and send the authentication message.
5. On close, clear the current socket and retry unless the close code is `1008`.

```ts
ws.send(JSON.stringify({ type: "authenticate", token: sessionToken, intent }));
```

**Why fetch a token for each connection attempt?** A reconnect should obtain a currently available session token instead of indefinitely reusing an old captured token.

**What does intent do?** `game` goes through the manager's connection/reconnection path. `history` creates a separate authenticated Player wrapper without registering a live game connection. In the current server, intent is not a strict per-message permission boundary; the switch does not restrict message types by intent. Do not describe it as a role or security scope.

**Why effect dependencies `[getSessionToken, intent, url]`?** A changed endpoint, token getter, or purpose should replace the old connection lifecycle. Ordinary board updates should not recreate the socket.

## 22. Explain retries and cleanup line by line

**Where:** `scheduleReconnect()` and the effect cleanup in `useSocket.tsx`.

```ts
if (stopped || retryTimer) return;
const delay = Math.min(1000 * 2 ** retryCount, 10_000);
retryCount += 1;
```

This schedules delays of 1, 2, 4, 8, then 10 seconds for consecutive failed attempts. Opening a socket resets the retry count. There is no random jitter in the current code.

- `stopped` prevents work after cleanup.
- `retryTimer` prevents duplicate scheduled retries.
- `activeSocket` tracks the socket even before it opens.
- A `1008` policy close stops automatic retrying, avoiding repeated rejected authentication or duplicate-account attempts.

```ts
setSocket((current) => current === ws ? null : current);
```

The functional update clears state only if the closing socket is still current. An old close event should not wipe out a replacement socket.

```ts
return () => {
  stopped = true;
  if (retryTimer) clearTimeout(retryTimer);
  activeSocket?.close();
  setSocket(null);
};
```

**Why both stop and clear the timer?** Clearing removes pending work. The flag also protects asynchronous continuations, such as a token request that finishes after unmount.

**Do retries replace the server grace timer?** No. Browser retries try to restore connectivity; the server's 30-second timer determines how long it retains the game.

## 23. Why distinguish an open socket from an authenticated one?

**Where:** `Game.tsx` and `History.tsx`.

```ts
const isAuthenticated =
  authenticatedSocket === socket && socket?.readyState === WebSocket.OPEN;
```

An open WebSocket means the transport is available. It does not mean Clerk verification has completed. The frontend records the specific socket that received `authenticated`.

**Why store the socket instead of just a boolean?** A boolean from an old connection could stay true after reconnection. Comparing socket identity ensures the authentication acknowledgment belongs to the current connection.

Game move controls require an active game, authentication, and the player's color matching the current side to move. These UI conditions improve interaction; the backend still repeats the authoritative checks.

## 24. How does a server move become a React board update?

**Where:** the `move` case in `frontend/src/pages/Game.tsx`.

```ts
const newChess = new Chess(message.fen);
setBoard(newChess.board());
setCurrentTurn(newChess.turn());
```

The page loads the authoritative position instead of applying a move to a possibly outdated local Chess instance. Setting board state triggers a render; the new board becomes a prop of `Chessboard`.

**Why initialize state with a function?**

```ts
const [board, setBoard] = useState(() => new Chess().board());
```

The lazy initializer avoids constructing the initial board expression on every normal render. Development Strict Mode can invoke initializers more than once to check purity.

**Why is the message effect dependent on `[socket]`?** Its handler loads each position from message FEN and does not need captured board state. It is replaced when the socket changes. Cleanup detaches `onmessage`.

Other event cases:

- `authenticated`: reset connection-related UI state.
- `game_started`: initial board, assigned color, White's turn, orientation.
- `game-resumed`: load current FEN, color, orientation, and turn.
- `waiting`: disable repeat queue requests and display status.
- `game-over`: show result and allow another game.
- `opponent-disconnected`: reset the game UI after grace expiry.
- `error` / `not-your-turn`: show feedback without a blocking browser alert.

## 25. How did you implement clicking squares and pawn promotion?

**Where:** `frontend/src/components/chessboard.tsx`.

`from` stores the selected source square. Clicking a friendly piece selects it; clicking it again clears the selection. Clicking another friendly piece changes the selection. A destination click sends the move request if it is currently the player's turn and the socket is open.

```ts
socket.send(JSON.stringify({
  type: "make-move",
  move: { from, to: square },
}));
```

The board does not optimistically change the displayed position. It waits for the accepted server update.

**How do array coordinates become chess coordinates?**

```ts
String.fromCharCode(97 + col) + (8 - row)
```

Column zero maps to `a`, and row zero maps to rank `8`. Top-left is `a8`; bottom-right is `h1`.

**How does Black's orientation work?** CSS rotates the board 180 degrees and counter-rotates piece contents to keep them upright. Logical square names remain unchanged. The current component also derives player color from the orientation flag; passing color as a separate prop would make future independent rotation controls easier.

**Promotion:** If the selected piece is a pawn and the destination is its final rank, the component stores a pending promotion move. The user chooses Queen, Rook, Bishop, or Knight. It sends that choice as `promotion: "q"`, `"r"`, `"b"`, or `"n"`. The server validates the choice and chess.js validates the complete move.

**Why use buttons for squares?** They provide keyboard activation and semantics. Labels describe the square, and `aria-pressed` communicates selection. This is useful accessibility support, though it is not a complete specialized chess keyboard-navigation system.

## 26. How did you implement the history screen?

**Where:** `frontend/src/pages/History.tsx`.

The page opens a socket with history intent. After receiving `authenticated`, it sends `list-games`. It stores the returned summaries in React state.

When a user selects a game:

1. Check that the current socket is authenticated and open.
2. Clear the previous selection and show a loading message.
3. Send `get-game-history` with the selected game ID.
4. Render the authorized game and its ordered moves from the response.

`outcomeFor()` converts the stored White-oriented result into Won, Lost, or Draw for the current user. A move's `ply` is a half-move; `Math.ceil(ply / 2)` produces its full-move number.

**Could HTTP serve history instead?** Yes. Completed history is request-response data and does not require WebSockets. The current application reuses its message transport, but HTTP endpoints would also be a reasonable design.

**Is this a replay board?** No. The implemented screen shows completed game details and move lists. It does not provide an interactive move-by-move board replay.

## 27. How did you test this code without real users or PostgreSQL?

**Where:** `server/test/helpers.js`, `gameplay.test.js`, `reconnect.test.js`, and `gameAuthorization.test.js`.

The helper creates a fake socket whose `send()` captures parsed messages. A history stub supplies asynchronous methods without touching a database. The real manager and chess engine operate against these substitutes.

**Why is this useful?** Tests can assert positions, turns, messages, and game references quickly and deterministically. They focus on behavior rather than network availability or credentials.

Examples to explain:

| Test | What it establishes |
| --- | --- |
| Invalid moves | FEN and current player stay unchanged, an error is sent, and a later legal move succeeds |
| Promotions | Each of four choices changes the pawn correctly and reaches both sockets |
| Reconnection | The same Player object gets a replacement socket and the current FEN |
| Stale socket close | The old socket's close event cannot remove a restored game |
| Disconnected queue entry | New players match connected opponents while the disconnected player retains their place |
| Duplicate connection | A second live connection is rejected even before queueing |
| Pending save/rematch | Finishing an old history write does not clear a new game's references |
| Unauthorized history | The authenticated player ID reaches the lookup and unauthorized details are not sent |

**How do you simulate a slow database without sleeping?** The rematch test returns an unresolved Promise from the history stub. It starts the rematch while saving is pending, then resolves the Promise and verifies that the rematch survives. This directly controls operation order.

**What do these tests not prove?** They do not verify real token signatures, real SQL execution, transaction rollback against PostgreSQL, browser behavior, actual WebSocket transport, or a real 30-second timer expiry. Those require additional integration or UI tests. The history authorization test uses a stub; the real SQL membership condition is a separate integration-test target.

Commands:

```sh
# From server/
npm test

# From frontend/
npm run build
npm run lint
```

## 28. What implementation weaknesses can you discuss honestly?

Frame these as concrete improvements rather than claiming production readiness:

| Current behavior | Improvement to discuss |
| --- | --- |
| Active games exist only in memory | Persist active state and enough move history to restore rules correctly |
| One process owns matchmaking | Shared state and coordinated per-game updates across instances |
| Basic runtime message checks | Shared protocol types plus complete runtime schema validation |
| Token verified at connection time | Define and implement session expiry/revocation handling for long-lived sockets |
| No explicit heartbeat mechanism | Add ping/pong liveness checks to detect half-open connections promptly |
| No application-level rate limiting | Bound message sizes and request rates, and add authentication timeouts |
| Completed save failure only logged | Durable retry strategy and observable save status |
| History list loads all matching games | Pagination and representative query-plan measurements |
| Repeated payload representations | A smaller, consistent message contract with version or sequence information |
| Current test suite uses stubs | Real database/auth/transport integration tests and browser smoke tests |

The socket hook exposes a connection through React state, while pages attach message handlers in effects. A stronger future design would register inbound handling before authentication starts, or buffer early messages, so fast replies cannot be missed during handler setup. Client handlers could also validate inbound JSON rather than assuming every server message has the expected shape.

Do not say the current app already has Redis, database row locks for active moves, automatic failover, a retry queue, or guaranteed message delivery. These are possible improvements.

## 29. Trace one move through the complete codebase

Practice this aloud while opening the named files:

```text
chessboard.tsx: handleSquareClick()
  → sendMove() sends make-move over the authenticated socket

index.ts: message callback
  → parse message and use the socket's authenticated Player
  → gameManager.handleMove(player, message.move)

gameManager.ts: handleMove()
  → validate fields, game existence, and membership
  → game.makeMove(player, move)

game.ts: makeMove()
  → reject finished game or wrong turn
  → chess.js validates and applies the move
  → change current player
  → broadcast authoritative FEN

Game.tsx: move event
  → new Chess(message.fen)
  → setBoard() and setCurrentTurn()

chessboard.tsx: render
  → display new pieces from the board prop
```

If that move finishes the game, the server also broadcasts completion, clears the active game references, and saves the completed game and moves in a PostgreSQL transaction.

## 30. Final practice prompts

Without reading the explanations, point to the relevant code and answer:

1. Why is the manager shared, but `player` scoped to one connection?
2. Why does asynchronous authentication need an in-progress flag?
3. Why does a TypeScript type not validate a WebSocket message?
4. What is the difference between decoding a JWT and verifying it?
5. Why reuse the same Player object after reconnecting?
6. Why search for an open opponent instead of shifting the queue?
7. Where are membership, turn ownership, and chess legality checked?
8. What prevents an old socket close from disconnecting a new socket?
9. Why clear a finished game's references before awaiting its save?
10. Why must a transaction use one checked-out pool client?
11. Why are generated SQL placeholders safe while interpolated user values are unsafe?
12. Where does the history query enforce authorization?
13. Why is an open socket not necessarily an authenticated socket?
14. How does FEN become React state and visible pieces?
15. Why must effect cleanup stop retries as well as close the socket?
16. How does the pending-save regression test control asynchronous ordering?
17. What is implemented today, and what belongs in a future scaling design?

For your final revision, read the concepts guide first, then trace the code in this guide. Focus on explaining the decisions and following one complete request through the system, rather than memorizing every line.
