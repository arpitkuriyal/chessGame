const assert = require("node:assert/strict");
const { test } = require("node:test");
const { WebSocket } = require("ws");
const { createManager, connect } = require("./helpers");

function match(overrides) {
  const { manager } = createManager(overrides);
  const white = connect(manager, "white").player;
  const black = connect(manager, "black").player;
  manager.addToQueue(white);
  manager.addToQueue(black);
  return { manager, white, black, game: manager.activeGames.get(white.gameId) };
}

test("invalid moves leave the board and turn unchanged", async () => {
  const { manager, white, game } = match();
  const fen = game.board.fen();
  for (const move of [null, {}, { from: 12, to: "e4" }, { from: "e2", to: "z9" },
    { from: "e2", to: "e4", promotion: "k" }, { from: "e2", to: "e5" }]) {
    await manager.handleMove(white, move);
    assert.equal(game.board.fen(), fen);
    assert.equal(game.currentTurn, white);
    assert.equal(white.ws.messages.at(-1).type, "error");
  }
  await manager.handleMove(white, { from: "e2", to: "e4" });
  assert.notEqual(game.board.fen(), fen);
});

test("all four promotion choices reach both players", async () => {
  for (const promotion of ["q", "r", "b", "n"]) {
    const { manager, white, black, game } = match();
    game.board.load("7k/P7/8/8/8/8/8/7K w - - 0 1");
    await manager.handleMove(white, { from: "a7", to: "a8", promotion });
    assert.equal(game.board.get("a8").type, promotion);
    for (const player of [white, black]) {
      const update = player.ws.messages.find((message) => message.type === "move");
      assert.equal(update.move.promotion, promotion);
      assert.equal(update.fen, game.board.fen());
    }
  }
});

test("matchmaking skips disconnected players and keeps their queue place", () => {
  const { manager } = createManager();
  const offline = connect(manager, "offline").player;
  manager.addToQueue(offline);
  offline.ws.readyState = WebSocket.CLOSED;
  manager.disconnected(offline, offline.ws);
  const next = connect(manager, "next").player;
  manager.addToQueue(next);
  assert.equal(manager.activeGames.size, 0);
  const third = connect(manager, "third").player;
  manager.addToQueue(third);
  assert.equal(next.gameId, third.gameId);
  assert.ok(next.gameId);
  assert.equal(offline.gameId, null);
  const resumed = connect(manager, "offline").player;
  assert.equal(resumed, offline);
  manager.sendConnectionState(resumed);
  assert.equal(resumed.ws.messages.at(-1).type, "waiting");
});

test("duplicate live connections are rejected before joining the queue", () => {
  const { manager } = createManager();
  const first = connect(manager, "same").player;
  assert.equal(connect(manager, "same").player, null);
  first.ws.readyState = WebSocket.CLOSED;
  manager.disconnected(first, first.ws);
  assert.ok(connect(manager, "same").player);
});

test("checkmate frees players for a rematch while history is saving", async () => {
  let finishSave;
  let savedGame;
  const { manager, white, black, game } = match({
    saveCompletedGame(completed) {
      savedGame = completed;
      return new Promise((resolve) => { finishSave = resolve; });
    },
  });
  await manager.handleMove(white, { from: "f2", to: "f3" });
  await manager.handleMove(black, { from: "e7", to: "e5" });
  await manager.handleMove(white, { from: "g2", to: "g4" });
  const completion = manager.handleMove(black, { from: "d8", to: "h4" });
  assert.equal(savedGame, game);
  assert.equal(savedGame.result(), "0-1");
  assert.equal(manager.activeGames.has(game.id), false);
  manager.addToQueue(white);
  manager.addToQueue(black);
  const rematchId = white.gameId;
  assert.ok(rematchId);
  assert.notEqual(rematchId, game.id);
  finishSave();
  await completion;
  assert.equal(white.gameId, rematchId);
  assert.equal(black.gameId, rematchId);
});
