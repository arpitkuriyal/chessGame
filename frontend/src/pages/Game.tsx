import { useEffect, useState } from "react";
import { Chess } from "chess.js";
import Chessboard from "../components/chessboard";
import useSocket from "../hooks/useSocket";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@clerk/clerk-react";

export default function Game() {
  const navigate = useNavigate();
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const socket = useSocket(import.meta.env.VITE_WS_URL || "ws://localhost:8080", getToken, "game");

  const [board, setBoard] = useState(() => new Chess().board());
  const [status, setStatus] = useState("Connecting…");
  const [queued, setQueued] = useState(false);

  const [currentTurn, setCurrentTurn] = useState<"w" | "b">("w");
  const [playerColor, setPlayerColor] = useState<"w" | "b" | null>(null);

  const [rotateBoard, setRotateBoard] = useState(false);
  const [gameStarted, setGameStarted] = useState(false);
  const [authenticatedSocket, setAuthenticatedSocket] = useState<WebSocket | null>(null);
  const isAuthenticated = authenticatedSocket === socket && socket?.readyState === WebSocket.OPEN;

  useEffect(() => {
    if (isLoaded && !isSignedIn) navigate("/");
  }, [isLoaded, isSignedIn, navigate]);

  useEffect(() => {
    if (!socket) return;

    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);

      switch (message.type) {
        case "authenticated":
          setAuthenticatedSocket(socket);
          setStatus("Ready to play.");
          setQueued(false);
          setGameStarted(false);
          setPlayerColor(null);
          break;

        case "move": {
          const newChess = new Chess(message.fen);
          setBoard(newChess.board());
          setCurrentTurn(newChess.turn());
          break;
        }

        case "game_started": {
          const newChess = new Chess();

          setBoard(newChess.board());

          setPlayerColor(message.color);
          setCurrentTurn("w");

          setRotateBoard(message.color === "b");
          setQueued(false);

          setGameStarted(true);

          setStatus(`Game started. You are ${message.color === "w" ? "White" : "Black"}.`);
          break;
        }

        case "game-resumed": {
          const resumedChess = new Chess(message.fen);
          setBoard(resumedChess.board());
          setPlayerColor(message.color);
          setCurrentTurn(resumedChess.turn());
          setRotateBoard(message.color === "b");
          setGameStarted(true);
          setQueued(false);
          setStatus("Game resumed.");
          break;
        }

        case "game-over":
          setStatus(`Game over: ${message.message}.`);
          setGameStarted(false);
          setPlayerColor(null);
          break;

        case "opponent-disconnected":
          setStatus("Your opponent did not reconnect in time. You can play again.");
          setPlayerColor(null);
          setGameStarted(false);
          setBoard(new Chess().board());
          break;

        case "waiting":
          setQueued(true);
          setStatus("Waiting for an opponent…");
          break;

        case "not-your-turn":
        case "error":
          setStatus(message.message);
          break;
      }
    };
    return () => { socket.onmessage = null; };
  }, [socket]);

  const handlePlay = () => {
    if (socket?.readyState !== WebSocket.OPEN) {
      setStatus("Connecting to the game server…");
      return;
    }
    if (!isAuthenticated) {
      setStatus("Authenticating your account…");
      return;
    }

    socket.send(
      JSON.stringify({
        type: "join-queue",
      })
    );
  };

  return (
    <div className="mt-24 flex flex-col items-center">
      <Chessboard
        board={board}
        socket={socket}
        currentTurn={gameStarted && isAuthenticated && playerColor === currentTurn}
        rotateBoard={rotateBoard}
      />

      <p role="status" className="mt-4 text-zinc-600" aria-live="polite">{status}</p>

      {(gameStarted || queued) && !isAuthenticated && (
        <p role="status" className="mt-4 text-zinc-600" aria-live="polite">
          Reconnecting to your game…
        </p>
      )}

      {!gameStarted && (
        <button
          onClick={handlePlay}
          disabled={!isAuthenticated || queued}
          className="mt-6 bg-green-500 px-6 py-3 rounded-lg"
        >
          {!isAuthenticated ? "Connecting…" : queued ? "Waiting for opponent…" : "Play"}
        </button>
      )}
    </div>
  );
}
