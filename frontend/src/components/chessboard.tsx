import { Square, PieceSymbol, Color } from "chess.js";
import { useState } from "react";
import { unicodePieces } from "./pieces";

type BoardSquare =
  | { square: Square; type: PieceSymbol; color: Color }
  | null;

type Props = {
  board: BoardSquare[][];
  socket: WebSocket | null;
  currentTurn: boolean;
  rotateBoard: boolean;
};

export default function Chessboard({
  board,
  socket,
  currentTurn,
  rotateBoard,
}: Props) {
  const [from, setFrom] = useState<Square | null>(null);
  const [promotionMove, setPromotionMove] = useState<{ from: Square; to: Square } | null>(null);

  const sendMove = (move: { from: Square; to: Square; promotion?: string }) => {
    if (currentTurn && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "make-move", move }));
    }
    setFrom(null);
    setPromotionMove(null);
  };

  const handleSquareClick = (square: Square, piece: BoardSquare) => {
    if (!currentTurn || promotionMove) return;
    const myColor = rotateBoard ? "b" : "w";
    if (piece?.color === myColor) {
      setFrom(from === square ? null : square);
      return;
    }
    if (!from) {
      return;
    }

    const selectedPiece = board.flat().find((candidate) => candidate?.square === from);
    if (selectedPiece?.type === "p" && square[1] === (myColor === "w" ? "8" : "1")) {
      setPromotionMove({ from, to: square });
      return;
    }
    sendMove({ from, to: square });
  };

  const getSquareName = (row: number, col: number): Square => {
    return (String.fromCharCode(97 + col) + (8 - row)) as Square;
  };

  return (
    <div>
      {promotionMove && (
        <div role="group" aria-label="Choose a promotion piece" className="mb-4 flex flex-wrap justify-center gap-2">
          {([ ["q", "Queen"], ["r", "Rook"], ["b", "Bishop"], ["n", "Knight"] ] as const).map(([promotion, label]) => (
            <button key={promotion} onClick={() => sendMove({ ...promotionMove, promotion })} className="rounded bg-green-700 px-3 py-2 text-white">{label}</button>
          ))}
          <button onClick={() => { setPromotionMove(null); setFrom(null); }}>Cancel</button>
        </div>
      )}
      <div className={`${rotateBoard ? "rotate-180" : ""}`}>
        {board.map((row, rowIndex) => (
          <div key={rowIndex} className="flex justify-center">
            {row.map((square, colIndex) => {
              const squareName = getSquareName(rowIndex, colIndex);
              const isLight = (rowIndex + colIndex) % 2 === 0;
              const isSelected = from === squareName;

              const piece =
                square && unicodePieces[square.type + square.color];

              return (
                <button
                  type="button"
                  aria-label={`${squareName}${square ? ` ${square.color === "w" ? "White" : "Black"} ${square.type}` : " empty"}`}
                  aria-pressed={isSelected}
                  key={colIndex}
                  onClick={() => handleSquareClick(squareName, square)}
                  className={`
                    ${isLight ? "bg-green-500" : "bg-green-200"}
                    ${isSelected ? "ring-4 ring-yellow-400" : ""}
                    w-8 h-8 md:w-12 md:h-12 lg:w-20 lg:h-20
                    flex items-center justify-center
                    cursor-pointer
                    transition-all duration-150
                  `}
                >
                  <span className={rotateBoard ? "rotate-180" : ""}>
                    {piece}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
